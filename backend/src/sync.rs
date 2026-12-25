//! Keeps the library inside the app the same on a person's devices, for free and with no account.
//!
//! One device makes a sync code, the others are given it. The code decides where the library is on
//! the sync server (sync/worker.js) and the key that encrypts it, so the server only ever holds bytes it can't read.

use std::{
    collections::{BTreeSet, HashSet},
    io::{Read, Write},
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};

use axum::{
    Json,
    extract::State,
    http::header::USER_AGENT,
};
use reqwest::{RequestBuilder, Response, StatusCode};
use ring::{
    aead::{Aad, CHACHA20_POLY1305, LessSafeKey, Nonce, UnboundKey},
    hkdf,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::{
    AppState,
    db::Database,
    error::AppError,
    limits::{cut, safe_cover, safe_link},
    routes::auth::User,
    secret::{self, LETTERS, hex, random, show_code},
};

/// First byte of what the sync server holds. A later, different format gets another one.
const FORMAT: u8 = 1;
const TIMEOUT: Duration = Duration::from_secs(30);
const CODE_LETTERS: usize = 20; // 100 random bits

/// What another device may send: anyone who was given the code can write it.
const MAX_BLOB: u64 = 4 * 1024 * 1024;
const MAX_TEXT: u64 = 32 * 1024 * 1024;
const MAX_LIST: usize = 50_000;
const MAX_SONGS: usize = 200_000;
const MAX_ITEMS: usize = 10_000;
/// Versions a document names as the ones it was made from, and how much of each name.
const MAX_HISTORY: usize = 500;
const SHORT_TAG: usize = 16;

/// One sync at a time.
static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
/// Goes up when the person stops syncing; a sync that began before then changes nothing any more.
static STOPS: AtomicU64 = AtomicU64::new(0);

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
    User(user): User,
    Json(action): Json<Action>,
) -> Result<Json<Value>, AppError> {
    let Some(server) = state.config.sync_url.as_deref() else {
        return Ok(Json(json!({ "available": false, "code": null })));
    };
    // Doesn't wait for a sync that is going on: it ends that one.
    if matches!(action, Action::Stop) {
        STOPS.fetch_add(1, Ordering::SeqCst);
        state.db.set_sync_code(None, &|| true)?;
        return Ok(Json(json!({ "available": true, "code": null, "link": null, "changed": false })));
    }
    let _busy = BUSY.lock().await;
    let stops = STOPS.load(Ordering::SeqCst);
    let wanted = move || STOPS.load(Ordering::SeqCst) == stops;
    let saved = state.db.sync_code()?;
    let run = async |code: &str, join: bool| {
        sync_library(&state.http, &state.db, &user.id, code, server, join, &wanted).await
    };
    let keep = |code, before, result| keep(&state.db, code, before, result, &wanted);
    let (code, result) = match (action, saved) {
        (Action::Stop, _) | (Action::Sync, None) => (None, Ok(false)),
        (Action::Sync | Action::Start, Some(code)) => {
            let result = run(&code, false).await;
            (Some(code), result)
        }
        // A new code counts only once the library is really there for the other device to find.
        (Action::Start, None) => {
            let code = secret::code::<CODE_LETTERS>().map_err(AppError::Internal)?;
            keep(code.clone(), None, run(&code, false).await)?
        }
        (Action::Join { code }, saved) => match read_code(&code) {
            Some(code) => keep(code.clone(), saved, run(&code, true).await)?,
            None => (saved, Err("A sync code has 20 letters and numbers".into())),
        },
    };
    let code = code.filter(|_| wanted()).map(|c| show_code(&c));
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
fn keep(
    db: &Database,
    code: String,
    before: Option<String>,
    result: Result<bool, String>,
    wanted: &dyn Fn() -> bool,
) -> Result<Outcome, AppError> {
    if result.is_err() {
        return Ok((before, result));
    }
    db.set_sync_code(Some(&code), wanted)?;
    Ok((Some(code), result))
}

fn read_code(typed: &str) -> Option<String> {
    let code = secret::read_code(typed);
    (code.len() == CODE_LETTERS && code.bytes().all(|b| LETTERS.contains(&b))).then_some(code)
}

/// Returns whether the library on this device changed. `join`: there must be a library already.
async fn sync_library(
    http: &reqwest::Client,
    db: &Database,
    uid: &str,
    code: &str,
    server: &str,
    join: bool,
    wanted: &(dyn Fn() -> bool + Send + Sync),
) -> Result<bool, String> {
    let keys = Keys::new(code);
    let url = format!("{server}/api/sync/{}", keys.id);
    let mut changed = false;
    let failed = |e: AppError| e.to_string();
    let stopped = || Err("Syncing was stopped".to_string());

    // Another device can save between our read and our write; then read again.
    for _ in 0..5 {
        if !wanted() {
            return stopped();
        }
        // What the server held after the last sync: the difference tells who changed what since.
        let last = db.sync_base(&keys.id).map_err(failed)?;
        let last_tag = last.as_ref().map(|(tag, _)| tag.clone()).unwrap_or_default();
        let res = send(http.get(&url).header("If-None-Match", &last_tag)).await?;
        let (tag, remote) = match res.status() {
            StatusCode::NOT_MODIFIED => (last_tag, last.as_ref().map(|(_, doc)| doc.clone())),
            StatusCode::NOT_FOUND if join => return Err("No device uses this code. Check it and try again".into()),
            StatusCode::NOT_FOUND => ("none".to_string(), None),
            StatusCode::OK => {
                let blob = read_blob(res).await?;
                (tag_of(&blob), keys.open(&blob)?)
            }
            _ => return Err(refused(res).await),
        };
        let before = db.export(uid).map_err(failed)?;
        // Big libraries take a moment to compare, so away from everything else, and without
        // holding the database, which every other request needs.
        let work = Merge { last, tag: tag.clone(), remote, local: before.clone() };
        let merged = tokio::task::spawn_blocking(move || work.run()).await.map_err(|e| e.to_string())??;
        let Some((now, wrote)) = db.replace_library(uid, &before, &merged.library, wanted).map_err(failed)? else {
            continue;
        };
        changed |= wrote;
        if let Some(remote) = &merged.remote {
            db.set_sync_base(&keys.id, &tag, remote, wanted).map_err(failed)?;
            if content(remote) == now {
                return Ok(changed);
            }
        }

        let mut doc = now;
        doc["revision"] = json!(merged.revision);
        doc["history"] = json!(merged.history);
        let blob = keys.seal(&doc)?;
        let new_tag = tag_of(&blob);
        if !wanted() {
            return stopped();
        }
        let res = send(http.put(&url).header("If-Match", &tag).body(blob)).await?;
        match res.status() {
            s if s.is_success() => {
                db.set_sync_base(&keys.id, &new_tag, &doc, wanted).map_err(failed)?;
                return Ok(changed);
            }
            StatusCode::PRECONDITION_FAILED => continue,
            _ => return Err(refused(res).await),
        }
    }
    if !wanted() {
        return stopped();
    }
    Err("Another device is syncing. Grom tries again soon".into())
}

/// This device's library, what the server has, and what both had last time.
struct Merge {
    last: Option<(String, Value)>,
    tag: String,
    remote: Option<Value>,
    local: Value,
}

struct Merged {
    library: Value,
    /// What the server has, made fit to use here.
    remote: Option<Value>,
    revision: i64,
    history: Vec<String>,
}

impl Merge {
    fn run(self) -> Result<Merged, String> {
        let Merge { mut last, tag, mut remote, mut local } = self;
        if let Some(remote) = &mut remote {
            check_size(remote)?;
            clean(remote);
        }
        clean(&mut local);
        if let Some((_, doc)) = &mut last {
            clean(doc);
        }
        let revision = |doc: Option<&Value>| doc.map_or(0, |d| d["revision"].as_i64().unwrap_or(0));
        let known = last.as_ref().map(|(_, doc)| doc);
        let next = revision(remote.as_ref()).max(revision(known)).saturating_add(1);

        // What the server has only says what was deleted if it was made from the version this device
        // saw last. A server can lose data, go back to a backup, or show each device other versions;
        // then both libraries join, and nothing here is taken as deleted.
        let ours = remote.as_ref().map(content);
        let base = match (&last, &remote) {
            (Some((last_tag, doc)), Some(remote)) if *last_tag == tag || made_from(remote, last_tag, doc) => {
                Some(content(doc))
            }
            // An earlier version of what this device has: nothing in it is news.
            (Some((_, doc)), Some(_)) if history(doc).any(|t| t == short(&tag)) => ours.clone(),
            _ => None,
        };
        let library = merge(base.as_ref(), Some(&local), ours.as_ref()).unwrap_or(local);

        // Newest first, from both sides in turn, so the two versions this one is made from are there
        // whatever the limit leaves out.
        let names = |doc: Option<&Value>, tag: &str| -> Vec<String> {
            let Some(doc) = doc else { return vec![] };
            [short(tag)].into_iter().chain(history(doc).rev()).map(String::from).collect()
        };
        let there = names(remote.as_ref(), &tag);
        let here = last.as_ref().map_or(vec![], |(tag, doc)| names(Some(doc), tag));
        let mut seen = HashSet::new();
        let mut history: Vec<String> = (0..there.len().max(here.len()))
            .flat_map(|i| [there.get(i), here.get(i)])
            .flatten()
            .filter(|name| seen.insert(name.as_str()))
            .take(MAX_HISTORY)
            .cloned()
            .collect();
        history.reverse();
        Ok(Merged { library, remote, revision: next, history })
    }
}

fn short(tag: &str) -> &str {
    tag.get(..SHORT_TAG).unwrap_or(tag)
}

fn history(doc: &Value) -> impl DoubleEndedIterator<Item = &str> {
    doc["history"].as_array().into_iter().flatten().filter_map(Value::as_str)
}

/// Whether `remote` was made from the version `tag`, by the names sealed inside it. Versions of
/// Grom that don't write names yet only count up.
fn made_from(remote: &Value, tag: &str, last: &Value) -> bool {
    if remote["history"].is_array() {
        return history(remote).any(|t| t == short(tag));
    }
    remote["revision"].as_i64().unwrap_or(0) > last["revision"].as_i64().unwrap_or(0)
}

/// The library in a document, without what is about the document.
fn content(doc: &Value) -> Value {
    let mut doc = doc.clone();
    if let Some(fields) = doc.as_object_mut() {
        fields.remove("revision");
        fields.remove("history");
    }
    doc
}

/// Refuses more than any library has, before spending time on it.
fn check_size(doc: &Value) -> Result<(), String> {
    let size = |v: &Value| v.as_object().map_or(0, Map::len);
    let lists = ["playlists", "albums"].into_iter().filter_map(|k| doc[k].as_object()).flat_map(Map::values);
    let songs: Vec<usize> = lists.map(|l| l["tracks"].as_array().map_or(0, Vec::len)).collect();
    if size(&doc["likes"]) > MAX_LIST
        || ["playlists", "albums", "artists"].iter().any(|k| size(&doc[*k]) > MAX_ITEMS)
        || songs.iter().any(|n| *n > MAX_LIST)
        || songs.iter().sum::<usize>() > MAX_SONGS
    {
        return Err("The synced library is too big for this device".into());
    }
    Ok(())
}

/// Covers and links from other devices get the same check as ones saved here.
fn clean(value: &mut Value) {
    match value {
        Value::Object(fields) => {
            for (key, value) in fields {
                let fits = match (key.as_str(), value.as_str()) {
                    ("cover_url" | "image_url", Some(text)) => safe_cover(Some(text.into())).is_some(),
                    ("external_url" | "source_url", Some(text)) => safe_link(Some(text.into())).is_some(),
                    _ => true,
                };
                if fits { clean(value) } else { *value = Value::Null }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(clean),
        Value::String(text) => cut(text, 4000),
        _ => {}
    }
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
            let keys: BTreeSet<&String> = l.keys().chain(r.keys()).collect();
            let field = |k: &String| {
                Some((k.clone(), merge(base.and_then(|b| b.get(k)), l.get(k), r.get(k))?))
            };
            Some(Value::Object(keys.into_iter().filter_map(field).collect::<Map<_, _>>()))
        }
        // Songs in order: the other device's list, without what was removed here, then what was added here.
        (Some(Value::Array(l)), Some(Value::Array(r))) => {
            let id = |song: &Value| song["id"].as_str().unwrap_or_default().to_string();
            let ids = |list: &[Value]| list.iter().map(id).collect::<HashSet<String>>();
            let before = ids(base.and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default());
            let (here, there) = (ids(l), ids(r));
            let kept = r.iter().filter(|s| here.contains(&id(s)) || !before.contains(&id(s)));
            let added = l.iter().filter(|s| !there.contains(&id(s)) && !before.contains(&id(s)));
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
        // A few kilobytes can unpack to gigabytes.
        let mut text = Vec::new();
        flate2::read::ZlibDecoder::new(&*zipped).take(MAX_TEXT + 1).read_to_end(&mut text).map_err(|e| e.to_string())?;
        if text.len() as u64 > MAX_TEXT {
            return Err("The synced library is too big for this device".into());
        }
        serde_json::from_slice(&text).map(Some).map_err(|e| e.to_string())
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

async fn read_blob(mut res: Response) -> Result<Vec<u8>, String> {
    let mut blob = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(offline)? {
        blob.extend_from_slice(&chunk);
        if blob.len() as u64 > MAX_BLOB {
            return Err("The synced library is too big for this device".into());
        }
    }
    Ok(blob)
}

/// Names one exact version of a stored library.
fn tag_of(blob: &[u8]) -> String {
    secret::sha256(blob)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{db::CreatePlaylistInput, models::Track};
    use axum::{Router, body::Bytes, http::HeaderMap, routing};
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

    #[test]
    fn a_server_that_shows_each_device_other_versions_deletes_nothing() {
        let doc = |likes: &[&str], revision: i64, history: &[&str]| {
            let likes: Map<_, _> = likes.iter().map(|id| (id.to_string(), json!({ "at": 1 }))).collect();
            json!({ "likes": likes, "revision": revision, "history": history })
        };
        let likes = |m: &Merged| m.library["likes"].as_object().unwrap().keys().cloned().collect::<Vec<_>>();
        // Both devices had version 5; this one added "b" and saved 6b.
        let last = || Some(("6b".to_string(), doc(&["a", "b"], 6, &["5"])));
        let local = || content(&doc(&["a", "b"], 0, &[]));
        let run = |tag: &str, remote| {
            Merge { last: last(), tag: tag.into(), remote: Some(remote), local: local() }.run().unwrap()
        };
        // The server shows 6a, which another device made from 5 as well: not a deletion of "b".
        let fork = run("6a", doc(&["a", "c"], 6, &["5"]));
        assert_eq!(likes(&fork), ["a", "b", "c"]);
        assert_eq!(fork.revision, 7);
        // Everyone who saw either can tell the joined version was made from it.
        for tag in ["5", "6a", "6b"] {
            assert!(fork.history.iter().any(|t| t == tag), "{tag}");
        }
        // Made from 6b: a real deletion.
        assert_eq!(likes(&run("7", doc(&["a"], 7, &["5", "6b"]))), ["a"]);
        // An old version, even one claiming a high number: this device already knows better.
        assert_eq!(likes(&run("5", doc(&["a", "gone"], 99, &[]))), ["a", "b"]);
        // From a Grom that doesn't write names yet: counts up as before.
        let mut plain = doc(&["a"], 7, &[]);
        plain.as_object_mut().unwrap().remove("history");
        assert_eq!(likes(&run("7", plain)), ["a"]);
    }

    #[test]
    fn a_huge_library_is_refused_or_quick() {
        let list = |id: &str, n: usize| json!((0..n).map(|i| json!({ "id": format!("{id}{i}") })).collect::<Vec<_>>());
        let doc = |id: &str, n: usize| json!({ "playlists": { "p": { "title": "x", "tracks": list(id, n) } } });
        let started = std::time::Instant::now();
        let work = Merge { last: None, tag: "t".into(), remote: Some(doc("r", MAX_LIST)), local: doc("l", MAX_LIST) };
        let merged = work.run().unwrap().library;
        assert_eq!(merged["playlists"]["p"]["tracks"].as_array().unwrap().len(), 2 * MAX_LIST);
        assert!(started.elapsed() < Duration::from_secs(20));
        assert!(check_size(&doc("r", MAX_LIST + 1)).is_err());

        let keys = Keys::new("code");
        let bomb = keys.seal(&json!("a".repeat(MAX_TEXT as usize + 1))).unwrap();
        assert!(bomb.len() < 100_000);
        assert!(keys.open(&bomb).unwrap_err().contains("too big"));
    }

    #[test]
    fn covers_from_another_device_are_checked() {
        let mut doc = json!({ "playlists": { "p": {
            "cover_url": "/__signout",
            "external_url": "javascript:alert(1)",
            "tracks": [{ "id": "1", "title": "ok", "cover_url": "https://i.scdn.co/image/1" }],
        } } });
        clean(&mut doc);
        let p = &doc["playlists"]["p"];
        assert_eq!((&p["cover_url"], &p["external_url"]), (&Value::Null, &Value::Null));
        assert_eq!(p["tracks"][0]["cover_url"], "https://i.scdn.co/image/1");
    }

    #[tokio::test]
    async fn stopping_ends_a_running_sync() {
        let db = Database::open(":memory:").unwrap();
        db.set_sync_code(Some("X"), &|| false).unwrap();
        assert_eq!(db.sync_code().unwrap(), None);
        db.set_sync_base("id", "tag", &json!({}), &|| false).unwrap();
        assert!(db.sync_base("id").unwrap().is_none());
        let stopped = sync_library(&reqwest::Client::new(), &db, "u", "code", "http://127.0.0.1:1", false, &|| false).await;
        assert_eq!(stopped, Err("Syncing was stopped".into()));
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
        let sync = async |d: &(Database, String)| sync_library(&http, &d.0, &d.1, code, grom, false, &|| true).await;
        let titles = |d: &(Database, String)| {
            let l = d.0.get_snapshot(&d.1).unwrap();
            let mut likes: Vec<_> = l.liked_tracks.into_iter().map(|t| t.id).collect();
            likes.sort();
            (likes, l.playlists.into_iter().map(|p| (p.title, p.track_count)).collect::<Vec<_>>())
        };

        // A mistyped code must not quietly start a second library.
        let wrong = sync_library(&http, &b.0, &b.1, code, grom, true, &|| true).await;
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
        a.0.add_track_to_playlist(&a.1, &list.id, &song("from a")).unwrap();
        b.0.add_track_to_playlist(&b.1, &list.id, &song("from b")).unwrap();
        b.0.remove_track_from_playlist(&b.1, &list.id, "x").unwrap();
        for d in [&a, &b, &a] {
            sync(d).await.unwrap();
        }
        let songs = |d: &(Database, String)| -> Vec<String> {
            d.0.get_playlist(&d.1, &list.id).unwrap().tracks.into_iter().map(|t| t.id).collect()
        };
        assert_eq!(songs(&a), ["y", "from a", "from b"]);
        assert_eq!(songs(&a), songs(&b));
        assert_eq!(titles(&b).0, ["three", "two"]);
        assert_eq!(sync(&a).await, Ok(false));

        let blob = store.lock().unwrap().clone().unwrap();
        assert!(!String::from_utf8_lossy(&blob).contains("Night"));

        // Deleting everywhere, then a server that lost or damaged the library: nothing comes back or goes missing.
        b.0.delete_playlist(&b.1, &list.id).unwrap();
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
        let gone = sync_library(&http, &a.0, &a.1, code, "http://127.0.0.1:1", false, &|| true).await;
        assert!(gone.unwrap_err().starts_with("No connection"));
        assert_eq!(titles(&a).0.len(), 3);
    }
}
