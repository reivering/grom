//! Keeps the library inside the app the same on a person's devices, for free and with no account.
//!
//! One device makes a sync code, the others are given it. The code decides where the library is on
//! the sync server (sync/worker.js) and the key that encrypts it, so the server only ever holds bytes it can't read.

use std::{
    collections::BTreeSet,
    io::{Read, Write},
    time::Duration,
};

use axum::{
    Json,
    extract::State,
    http::{HeaderMap, header::USER_AGENT},
};
use reqwest::{RequestBuilder, Response, StatusCode};
use ring::{
    aead::{Aad, CHACHA20_POLY1305, LessSafeKey, Nonce, UnboundKey},
    hkdf,
    rand::{SecureRandom, SystemRandom},
};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::{AppState, db::Database, error::AppError, routes::auth::resolve_user_id};

/// First byte of what the sync server holds. A later, different format gets another one.
const FORMAT: u8 = 1;
const TIMEOUT: Duration = Duration::from_secs(30);
/// No I, L, O or U: a code gets read aloud and typed over.
const LETTERS: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LETTERS: usize = 20; // 100 random bits

/// One sync at a time.
static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Where the encrypted libraries are. Built into the apps; without one, nothing syncs.
pub fn server() -> Option<String> {
    let url = std::env::var("GROM_SYNC_URL").ok().or(option_env!("GROM_SYNC_URL").map(String::from))?;
    Some(url.trim_end_matches('/').to_string()).filter(|u| !u.is_empty())
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum Action {
    /// With the code this device has, if any.
    Sync,
    /// Make a code for this library.
    Start,
    /// Use another device's code.
    Join { code: String },
    /// Forget the code. The library stays on this device.
    Stop,
}

/// `POST /library/sync`. `code` is null while this device doesn't sync.
pub async fn sync(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(action): Json<Action>,
) -> Result<Json<Value>, AppError> {
    let uid = resolve_user_id(&state, &headers)?;
    let Some(server) = state.config.sync_url.as_deref() else {
        return Ok(Json(json!({ "available": false, "code": null })));
    };
    let _busy = BUSY.lock().await;
    let saved = state.db.sync_code()?;
    let run = async |code: &str, join: bool| sync_library(&state.http, &state.db, &uid, code, server, join).await;
    let (code, result) = match (action, saved) {
        (Action::Stop, _) => {
            state.db.set_sync_code(None)?;
            (None, Ok(false))
        }
        (Action::Sync, None) => (None, Ok(false)),
        (Action::Sync | Action::Start, Some(code)) => {
            let result = run(&code, false).await;
            (Some(code), result)
        }
        // A new code counts only once the library is really there for the other device to find.
        (Action::Start, None) => {
            let code = random::<CODE_LETTERS>().map_err(AppError::Internal)?;
            let code = code.iter().map(|b| LETTERS[*b as usize % 32] as char).collect::<String>();
            keep(&state.db, code.clone(), None, run(&code, false).await)?
        }
        (Action::Join { code }, saved) => match read_code(&code) {
            Some(code) => keep(&state.db, code.clone(), saved, run(&code, true).await)?,
            None => (saved, Err("A sync code has 20 letters and numbers".into())),
        },
    };
    let code = code.map(|c| show_code(&c));
    // For the QR code: a page that opens the app. What follows # never reaches the server.
    let link = code.as_ref().map(|c| format!("{server}/link#{c}"));
    let mut answer = json!({ "available": true, "code": code, "link": link });
    match result {
        Ok(changed) => answer["changed"] = json!(changed),
        Err(error) => answer["error"] = json!(error),
    }
    Ok(Json(answer))
}

type Outcome = (Option<String>, Result<bool, String>);

/// Saves a code that worked; one that didn't leaves this device as it was.
fn keep(db: &Database, code: String, before: Option<String>, result: Result<bool, String>) -> Result<Outcome, AppError> {
    if result.is_err() {
        return Ok((before, result));
    }
    db.set_sync_code(Some(&code))?;
    Ok((Some(code), result))
}

/// What somebody typed, with or without dashes, spaces and capitals.
fn read_code(typed: &str) -> Option<String> {
    let code: String = typed
        .to_uppercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .map(|c| match c {
            'O' => '0',
            'I' | 'L' => '1',
            c => c,
        })
        .collect();
    (code.len() == CODE_LETTERS && code.bytes().all(|b| LETTERS.contains(&b))).then_some(code)
}

fn show_code(code: &str) -> String {
    code.as_bytes().chunks(4).map(String::from_utf8_lossy).collect::<Vec<_>>().join("-")
}

/// Returns whether the library on this device changed. `join`: there must be a library already.
async fn sync_library(
    http: &reqwest::Client,
    db: &Database,
    uid: &str,
    code: &str,
    server: &str,
    join: bool,
) -> Result<bool, String> {
    let keys = Keys::new(code);
    let url = format!("{server}/api/sync/{}", keys.id);
    let mut changed = false;

    // Another device can save between our read and our write; then read again.
    for _ in 0..5 {
        // What the server held after the last sync: the difference tells who changed what since.
        let last = db.sync_base(&keys.id).map_err(|e| e.to_string())?;
        let last_tag = last.as_ref().map(|(tag, _)| tag.clone()).unwrap_or_default();
        let res = send(http.get(&url).header("If-None-Match", &last_tag)).await?;
        let (tag, remote) = match res.status() {
            StatusCode::NOT_MODIFIED => (last_tag, last.as_ref().map(|(_, doc)| doc.clone())),
            StatusCode::NOT_FOUND if join => return Err("No device uses this code. Check it and try again".into()),
            StatusCode::NOT_FOUND => ("none".to_string(), None),
            StatusCode::OK => {
                let blob = res.bytes().await.map_err(offline)?;
                (tag_of(&blob), keys.open(&blob)?)
            }
            _ => return Err(refused(res).await),
        };
        let revision = |doc: &Option<Value>| doc.as_ref().map_or(0, |d| d["revision"].as_i64().unwrap_or(0));
        // A server that lost data or went back to a backup must not undo anything here: then join
        // both libraries instead of reading what it misses as deleted.
        let base = last.map(|(_, doc)| doc).filter(|b| revision(&remote) >= revision(&Some(b.clone())));
        let next = revision(&remote).max(revision(&base)) + 1;

        let (merged, wrote) = db
            .sync_library(uid, |local| {
                merge(base.as_ref(), Some(local), remote.as_ref()).unwrap_or_else(|| local.clone())
            })
            .map_err(|e| e.to_string())?;
        changed |= wrote;
        if let Some(remote) = &remote {
            db.set_sync_base(&keys.id, &tag, remote).map_err(|e| e.to_string())?;
            if without_revision(remote) == merged {
                return Ok(changed);
            }
        }

        let mut doc = merged;
        doc["revision"] = json!(next);
        let blob = keys.seal(&doc)?;
        let new_tag = tag_of(&blob);
        let res = send(http.put(&url).header("If-Match", &tag).body(blob)).await?;
        match res.status() {
            s if s.is_success() => {
                db.set_sync_base(&keys.id, &new_tag, &doc).map_err(|e| e.to_string())?;
                return Ok(changed);
            }
            StatusCode::PRECONDITION_FAILED => continue,
            _ => return Err(refused(res).await),
        }
    }
    Err("Another device is syncing. Grom tries again soon".into())
}

fn without_revision(doc: &Value) -> Value {
    let mut doc = doc.clone();
    if let Some(fields) = doc.as_object_mut() {
        fields.remove("revision");
    }
    doc
}

/// Three-way merge: `base` is what both sides had last time. Something changed on one side only
/// takes that change; changed here and deleted there (or the reverse) is kept.
fn merge(base: Option<&Value>, local: Option<&Value>, remote: Option<&Value>) -> Option<Value> {
    if local == remote || remote == base {
        return local.cloned();
    }
    if local == base {
        return remote.cloned();
    }
    match (local, remote) {
        (Some(Value::Object(l)), Some(Value::Object(r))) => {
            let keys: BTreeSet<&String> = l.keys().chain(r.keys()).filter(|k| *k != "revision").collect();
            let field = |k: &String| {
                Some((k.clone(), merge(base.and_then(|b| b.get(k)), l.get(k), r.get(k))?))
            };
            Some(Value::Object(keys.into_iter().filter_map(field).collect::<Map<_, _>>()))
        }
        // Songs in order: the other device's list, without what was removed here, then what was added here.
        (Some(Value::Array(l)), Some(Value::Array(r))) => {
            let has = |list: &[Value], song: &Value| list.iter().any(|s| s["id"] == song["id"]);
            let before = base.and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
            let kept = r.iter().filter(|s| has(l, s) || !has(before, s));
            let added = l.iter().filter(|s| !has(r, s) && !has(before, s));
            Some(Value::Array(kept.chain(added).cloned().collect()))
        }
        (Some(l), None) => Some(l.clone()),
        (_, r) => r.cloned(),
    }
}

struct Keys {
    /// Where this library is on the sync server. Unguessable, and says nothing about the person.
    id: String,
    cipher: LessSafeKey,
}

impl Keys {
    fn new(code: &str) -> Self {
        let root = hkdf::Salt::new(hkdf::HKDF_SHA256, b"grom library sync").extract(code.as_bytes());
        let derive = |purpose: &[u8]| {
            let mut out = [0u8; 32];
            root.expand(&[purpose], hkdf::HKDF_SHA256).and_then(|k| k.fill(&mut out)).expect("32 bytes");
            out
        };
        let key = UnboundKey::new(&CHACHA20_POLY1305, &derive(b"key")).expect("32 bytes");
        Self { id: hex(&derive(b"id")), cipher: LessSafeKey::new(key) }
    }

    fn seal(&self, doc: &Value) -> Result<Vec<u8>, String> {
        let mut zip = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        zip.write_all(doc.to_string().as_bytes()).map_err(|e| e.to_string())?;
        let mut data = zip.finish().map_err(|e| e.to_string())?;
        let nonce: [u8; 12] = random()?;
        self.cipher
            .seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::from([FORMAT]), &mut data)
            .map_err(|_| "Could not encrypt the library")?;
        Ok([&[FORMAT], nonce.as_slice(), &data].concat())
    }

    /// `None`: damaged. Nobody can read it any more, so it counts as lost and gets replaced.
    fn open(&self, blob: &[u8]) -> Result<Option<Value>, String> {
        if blob.first().is_some_and(|f| *f > FORMAT) {
            return Err("Update Grom on this device to keep syncing".into());
        }
        let Some((nonce, data)) = blob.get(1..).and_then(|b| b.split_at_checked(12)) else { return Ok(None) };
        let nonce = Nonce::try_assume_unique_for_key(nonce).expect("12 bytes");
        let mut data = data.to_vec();
        let Ok(zipped) = self.cipher.open_in_place(nonce, Aad::from([FORMAT]), &mut data) else { return Ok(None) };
        let mut text = String::new();
        flate2::read::ZlibDecoder::new(&*zipped).read_to_string(&mut text).map_err(|e| e.to_string())?;
        serde_json::from_str(&text).map(Some).map_err(|e| e.to_string())
    }
}

async fn send(req: RequestBuilder) -> Result<Response, String> {
    req.header(USER_AGENT, "Grom").timeout(TIMEOUT).send().await.map_err(offline)
}

fn offline(e: reqwest::Error) -> String {
    // Without the address: it holds the library's id.
    tracing::warn!("sync: {}", e.without_url());
    "No connection. Grom syncs when it's back".into()
}

async fn refused(res: Response) -> String {
    let status = res.status().as_u16();
    let body: Value = res.json().await.unwrap_or_default();
    body["error"].as_str().map(String::from).unwrap_or(format!("The sync server answered {status}"))
}

/// Names one exact version of a stored library.
fn tag_of(blob: &[u8]) -> String {
    hex(ring::digest::digest(&ring::digest::SHA256, blob).as_ref())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn random<const N: usize>() -> Result<[u8; N], String> {
    let mut out = [0; N];
    SystemRandom::new().fill(&mut out).map_err(|_| "No random numbers on this device")?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{db::CreatePlaylistInput, models::Track};
    use axum::{Router, body::Bytes, routing};
    use std::sync::{Arc, Mutex};

    fn song(id: &str) -> Track {
        serde_json::from_value(json!({ "id": id, "title": id, "artist": "A", "source": "deezer" })).unwrap()
    }

    #[test]
    fn lists_and_edits_from_two_devices_join() {
        let list = |ids: &[&str]| json!(ids.iter().map(|id| json!({ "id": id })).collect::<Vec<_>>());
        let doc = |title: &str, ids: &[&str]| json!({ "p": { "title": title, "tracks": list(ids) } });
        let base = doc("Old", &["1", "2", "3"]);
        let local = doc("Old", &["1", "3", "here"]);
        let remote = doc("New", &["1", "2", "there"]);
        let merged = merge(Some(&base), Some(&local), Some(&remote)).unwrap();
        assert_eq!(merged, doc("New", &["1", "there", "here"]));
        // Deleted there, untouched here: gone. Deleted there, changed here: kept.
        let gone = json!({});
        assert_eq!(merge(Some(&base), Some(&base), Some(&gone)).unwrap(), gone);
        assert_eq!(merge(Some(&base), Some(&local), Some(&gone)).unwrap(), local);
        // Nothing in common yet: nothing is lost.
        let both = merge(None, Some(&json!({ "a": 1 })), Some(&json!({ "b": 2 }))).unwrap();
        assert_eq!(both, json!({ "a": 1, "b": 2 }));
    }

    #[test]
    fn only_the_code_opens_a_library() {
        let keys = Keys::new("code");
        let blob = keys.seal(&json!({ "likes": {} })).unwrap();
        assert_eq!(keys.open(&blob).unwrap(), Some(json!({ "likes": {} })));
        assert_eq!(Keys::new("other").open(&blob).unwrap(), None);
        assert_eq!(keys.open(&blob[..5]).unwrap(), None);
        assert!(keys.open(&[FORMAT + 1]).is_err());
    }

    #[test]
    fn a_code_survives_being_typed_over() {
        assert_eq!(read_code("abcd-1234 EFGH-lO56-789Z").unwrap(), "ABCD1234EFGH1056789Z");
        assert_eq!(show_code("ABCD1234EFGH1056789Z"), "ABCD-1234-EFGH-1056-789Z");
        assert_eq!(read_code("ABCD-1234"), None);
        assert_eq!(read_code("ABCD-1234-EFGH-1056-789U"), None);
    }

    #[tokio::test]
    async fn two_devices_stay_the_same() {
        // Like sync/worker.js, for the one library here.
        let store: Arc<Mutex<Option<Bytes>>> = Arc::default();
        let (read, write) = (store.clone(), store.clone());
        let handlers = routing::get(async move |h: HeaderMap| match read.lock().unwrap().clone() {
            None => (StatusCode::NOT_FOUND, Bytes::new()),
            Some(blob) if h["if-none-match"] == *tag_of(&blob) => (StatusCode::NOT_MODIFIED, Bytes::new()),
            Some(blob) => (StatusCode::OK, blob),
        })
        .put(async move |h: HeaderMap, blob: Bytes| {
            let mut held = write.lock().unwrap();
            if h["if-match"] != *held.as_deref().map_or("none".into(), tag_of) {
                return StatusCode::PRECONDITION_FAILED;
            }
            *held = Some(blob);
            StatusCode::NO_CONTENT
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let grom = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().route("/api/sync/{id}", handlers);
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let grom = grom.as_str();
        let http = reqwest::Client::new();
        let code = "ABCD1234EFGH1056789Z";
        let device = || {
            let db = Database::open(":memory:").unwrap();
            let token = db.local_session().unwrap();
            let uid = db.get_user_by_token(&token).unwrap().unwrap().id;
            (db, uid)
        };
        let (a, b) = (device(), device());
        let sync = async |d: &(Database, String)| sync_library(&http, &d.0, &d.1, code, grom, false).await;
        let titles = |d: &(Database, String)| {
            let l = d.0.get_snapshot(&d.1).unwrap();
            let mut likes: Vec<_> = l.liked_tracks.into_iter().map(|t| t.id).collect();
            likes.sort();
            (likes, l.playlists.into_iter().map(|p| (p.title, p.track_count)).collect::<Vec<_>>())
        };

        // A mistyped code must not quietly start a second library.
        let wrong = sync_library(&http, &b.0, &b.1, code, grom, true).await;
        assert!(wrong.unwrap_err().starts_with("No device uses this code"));

        a.0.like_track(&a.1, &song("one")).unwrap();
        a.0.like_track(&a.1, &song("two")).unwrap();
        let list = CreatePlaylistInput {
            title: "Night drive".into(), subtitle: None, description: None, cover_url: None, source: None,
            external_url: None, tracks: Some(vec![song("x"), song("y")]),
        };
        let list = a.0.create_playlist(&a.1, list).unwrap();
        b.0.like_track(&b.1, &song("three")).unwrap();
        assert_eq!(sync(&a).await, Ok(false));
        assert_eq!(sync(&b).await, Ok(true));
        assert_eq!(sync(&a).await, Ok(true));
        assert_eq!(titles(&a), (vec!["one".into(), "three".into(), "two".into()], vec![("Night drive".into(), 2)]));
        assert_eq!(titles(&a), titles(&b));

        // Changes on both sides, one of them a removal, before either syncs.
        a.0.unlike_track(&a.1, "one").unwrap();
        a.0.add_track_to_playlist(&list.id, &song("from a")).unwrap();
        b.0.add_track_to_playlist(&list.id, &song("from b")).unwrap();
        b.0.remove_track_from_playlist(&list.id, "x").unwrap();
        for d in [&a, &b, &a] {
            sync(d).await.unwrap();
        }
        let songs = |d: &(Database, String)| -> Vec<String> {
            d.0.get_playlist(&list.id).unwrap().tracks.into_iter().map(|t| t.id).collect()
        };
        assert_eq!(songs(&a), ["y", "from a", "from b"]);
        assert_eq!(songs(&a), songs(&b));
        assert_eq!(titles(&b).0, ["three", "two"]);
        assert_eq!(sync(&a).await, Ok(false));

        let blob = store.lock().unwrap().clone().unwrap();
        assert!(!String::from_utf8_lossy(&blob).contains("Night"));

        // Deleting everywhere, then a server that lost or damaged the library: nothing comes back or goes missing.
        b.0.delete_playlist(&list.id).unwrap();
        sync(&b).await.unwrap();
        sync(&a).await.unwrap();
        assert!(titles(&a).1.is_empty());
        *store.lock().unwrap() = Some(blob); // an old backup
        a.0.like_track(&a.1, &song("four")).unwrap();
        for d in [&a, &b, &a] {
            sync(d).await.unwrap();
        }
        assert_eq!(titles(&a).0, ["four", "three", "two"]);
        assert_eq!(titles(&a), titles(&b));
        for harm in [None, Some("\u{1}not a library")] {
            *store.lock().unwrap() = harm.map(Bytes::from);
            for d in [&b, &a] {
                sync(d).await.unwrap();
            }
            assert_eq!(titles(&a).0, ["four", "three", "two"]);
            assert_eq!(titles(&a), titles(&b));
        }

        // Out of reach: says so and leaves the library alone.
        let gone = sync_library(&http, &a.0, &a.1, code, "http://127.0.0.1:1", false).await;
        assert!(gone.unwrap_err().starts_with("No connection"));
        assert_eq!(titles(&a).0.len(), 3);
    }
}
