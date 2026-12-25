use super::*;
use axum::{
    body::Body,
    http::{Request, header},
};
use serde_json::{Value, json};
use tower::ServiceExt;

fn config() -> Config {
    Config { static_dir: None, tls: None, trusted_proxies: vec![], ..Config::from_env() }
}

/// A server with no accounts yet.
fn new_server(code: Option<&str>) -> (Router, Database) {
    let db = Database::open(":memory:").unwrap();
    (app(&config(), db.clone(), code.map(Into::into)), db)
}

struct Ask(axum::http::request::Builder);

fn ask(method: &str, path: &str) -> Ask {
    Ask(Request::builder().method(method).uri(format!("/api{path}")))
}

impl Ask {
    fn with(self, name: &str, value: &str) -> Self {
        Self(self.0.header(name, value))
    }

    fn token(self, token: &str) -> Self {
        self.with("authorization", &format!("Bearer {token}"))
    }

    async fn send(self, app: &Router, body: Value) -> (u16, Value) {
        let body = if body.is_null() { Body::empty() } else { Body::from(body.to_string()) };
        let req = self.0.header(header::CONTENT_TYPE, "application/json").body(body).unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        let status = res.status().as_u16();
        let body = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&body).unwrap_or_default())
    }
}

/// An account and its token.
fn person(db: &Database, name: &str) -> String {
    let user = db.create_user(name, &format!("{name}@example.com"), "!", false).unwrap();
    db.create_session(&user.id).unwrap()
}

fn login(password: &str) -> Value {
    json!({ "email": "ann@example.com", "password": password })
}

fn song(id: &str) -> Value {
    json!({ "id": id, "title": id, "artist": "A", "source": "deezer" })
}

#[test]
fn local_library_is_kept_and_closed_to_strangers() {
    let dir = std::env::temp_dir().join(format!("grom-local-{}", uuid::Uuid::new_v4()));
    let path = dir.join("library.db");
    let path = path.to_str().unwrap();
    let rt = tokio::runtime::Runtime::new().unwrap();
    let http = reqwest::Client::new();
    let get = |url: String, token: String| {
        let req = http.get(url).bearer_auth(token);
        rt.block_on(async move {
            let res = req.send().await.unwrap();
            (res.status().as_u16(), res.text().await.unwrap())
        })
    };

    let one = start_local(path, None).unwrap();
    let two = start_local(path, None).unwrap();
    assert!(one.addr.ip().is_loopback());
    let (first, first_token) = (format!("http://{}", one.addr), one.token.clone());
    let (second, second_token) = (format!("http://{}", two.addr), two.token.clone());
    // No account form, no guest access: only the app's own token gets in, and not in an address.
    assert_eq!(get(format!("{first}/api/library"), String::new()).0, 401);
    assert_eq!(get(format!("{first}/api/library?token={first_token}"), "x".into()).0, 401);
    rt.block_on(async {
        let body = json!({ "name": "Eve", "email": "eve@example.com", "password": "secret12345" });
        let res = http.post(format!("{first}/api/auth/register")).json(&body).send().await.unwrap();
        assert_eq!(res.status().as_u16(), 403);
        // A playlist made in one run is there in the next, for the same local account.
        let res = http
            .post(format!("{first}/api/library/playlists"))
            .bearer_auth(&first_token)
            .json(&json!({ "title": "Night drive" }))
            .send()
            .await
            .unwrap();
        assert!(res.status().is_success());
    });
    let (status, library) = get(format!("{second}/api/library"), second_token);
    assert_eq!(status, 200);
    assert!(library.contains("Night drive"));

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |p: &std::path::Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&dir), 0o700);
        for entry in std::fs::read_dir(&dir).unwrap().flatten() {
            assert_eq!(mode(&entry.path()), 0o600, "{:?}", entry.path());
        }
    }

    // Still there: keeps the address and token.
    let (addr, mut held) = (one.addr, Some(one));
    keep_local(&mut held, path).unwrap();
    assert_eq!(held.as_ref().unwrap().addr, addr);

    // iOS closed the socket and another app took the port: it's not mistaken for Grom, the library
    // is there at a new address, and the token it may have been sent opens nothing.
    let old = held.take().unwrap();
    old.runtime.shutdown_timeout(Duration::from_secs(1));
    let _stranger = std::net::TcpListener::bind(addr).unwrap();
    let mut held = Some(Local { runtime: tokio::runtime::Runtime::new().unwrap(), ..old });
    keep_local(&mut held, path).unwrap();
    let back = held.unwrap();
    assert_ne!(back.addr, addr);
    assert_ne!(back.token, first_token);
    let library = format!("http://{}/api/library", back.addr);
    assert!(get(library.clone(), back.token.clone()).1.contains("Night drive"));
    assert_eq!(get(library, first_token).0, 401);
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn the_first_account_takes_the_setup_code() {
    let (app, db) = new_server(Some("ABCD1234EFGH"));
    let me = ask("GET", "/auth/me").send(&app, Value::Null).await.1;
    assert_eq!((&me["has_users"], &me["setup_code_required"]), (&json!(false), &json!(true)));
    let form = |code: Value| {
        json!({ "name": "Ann", "email": "ann@example.com", "password": "correct horse", "setup_code": code })
    };
    for wrong in [Value::Null, json!(""), json!("ABCD-1234-EFGJ")] {
        assert_eq!(ask("POST", "/auth/register").send(&app, form(wrong)).await.0, 403);
    }
    assert!(!db.has_users().unwrap());
    let (status, answer) = ask("POST", "/auth/register").send(&app, form(json!("abcd-1234-efgh"))).await;
    assert_eq!((status, &answer["user"]["is_admin"]), (200, &json!(true)));
    // Once.
    assert_eq!(ask("POST", "/auth/register").send(&app, form(json!("abcd-1234-efgh"))).await.0, 403);
}

#[tokio::test]
async fn passwords_cannot_be_guessed_quickly() {
    let (app, _) = new_server(None);
    let form = json!({ "name": "Ann", "email": "ann@example.com", "password": "short" });
    assert_eq!(ask("POST", "/auth/register").send(&app, form).await.0, 400);
    let form = json!({ "name": "Ann", "email": "ann@example.com", "password": "correct horse" });
    assert_eq!(ask("POST", "/auth/register").send(&app, form).await.0, 200);
    // Signing in as often as you like, and a typo or two, is fine.
    for _ in 0..3 {
        assert_eq!(ask("POST", "/auth/login").send(&app, login("wrong")).await.0, 401);
        assert_eq!(ask("POST", "/auth/login").send(&app, login("correct horse")).await.0, 200);
    }
    let tries = (0..12).map(|_| ask("POST", "/auth/login").send(&app, login("wrong")));
    let answers = futures_util::future::join_all(tries).await;
    assert_eq!(answers.iter().filter(|(status, _)| *status == 401).count(), 5);
    assert_eq!(answers.iter().filter(|(status, _)| *status == 429).count(), 7);
    // An account that isn't there answers the same way.
    let nobody = json!({ "email": "bob@example.com", "password": "x" });
    let (status, answer) = ask("POST", "/auth/login").send(&app, nobody).await;
    assert_eq!((status, answer["error"].as_str().unwrap()), (401, "Invalid email or password"));
}

#[tokio::test]
async fn an_unknown_email_takes_as_long_as_a_known_one() {
    let (app, _) = new_server(None);
    let form = json!({ "name": "Ann", "email": "ann@example.com", "password": "correct horse" });
    ask("POST", "/auth/register").send(&app, form).await;
    let time = async |email: &str| {
        let start = Instant::now();
        ask("POST", "/auth/login").send(&app, json!({ "email": email, "password": "x" })).await;
        start.elapsed()
    };
    time("warm-up@example.com").await;
    let (known, unknown) = (time("ann@example.com").await, time("bob@example.com").await);
    assert!(unknown > known / 3, "{unknown:?} for nobody, {known:?} for somebody");
}

#[tokio::test]
async fn other_websites_cannot_sign_in_or_read() {
    let (app, _) = new_server(None);
    let from = |origin: &str| ask("POST", "/auth/login").with("host", "music.home:3002").with("origin", origin);
    assert_eq!(from("https://evil.example").send(&app, login("x")).await.0, 403);
    assert_eq!(from("null").send(&app, login("x")).await.0, 403);
    for own in ["http://music.home:3002", "grom://localhost", "https://appassets.androidplatform.net"] {
        assert_eq!(from(own).send(&app, login("x")).await.0, 401, "{own}");
    }
    let allowed = async |origin: &str| {
        let req = Request::get("/api/health").header("origin", origin).body(Body::empty()).unwrap();
        app.clone().oneshot(req).await.unwrap().headers().contains_key("access-control-allow-origin")
    };
    assert!(allowed("grom://localhost").await);
    assert!(!allowed("https://evil.example").await);
}

#[tokio::test]
async fn everyone_has_their_own_library() {
    let (app, db) = new_server(None);
    let (ann, bob) = (person(&db, "Ann"), person(&db, "Bob"));
    let list = json!({ "title": "Ann's", "tracks": [song("1")] });
    let id = ask("POST", "/library/playlists").token(&ann).send(&app, list).await.1["id"].as_str().unwrap().to_string();
    let path = format!("/library/playlists/{id}");
    for (method, path, body) in [
        ("GET", path.clone(), Value::Null),
        ("POST", format!("{path}/pin"), Value::Null),
        ("POST", format!("{path}/tracks"), song("2")),
        ("DELETE", format!("{path}/tracks/1"), Value::Null),
        ("DELETE", path.clone(), Value::Null),
    ] {
        assert_eq!(ask(method, &path).token(&bob).send(&app, body).await.0, 404, "{method} {path}");
    }
    let (status, mine) = ask("GET", &path).token(&ann).send(&app, Value::Null).await;
    assert_eq!((status, mine["tracks"].as_array().unwrap().len(), &mine["pinned"]), (200, 1, &json!(false)));
    assert_eq!(ask("POST", &format!("{path}/pin")).token(&ann).send(&app, Value::Null).await.1["pinned"], true);

    // Both can save the same album and artist, each with their own copy.
    for (who, title) in [(&ann, "One"), (&bob, "Two")] {
        let album = json!({ "id": "7", "title": title, "artist": "A" });
        assert_eq!(ask("POST", "/library/albums").token(who).send(&app, album).await.0, 204);
        let artist = json!({ "id": "9", "name": title });
        assert_eq!(ask("POST", "/library/artists").token(who).send(&app, artist).await.0, 204);
    }
    for (who, title) in [(&ann, "One"), (&bob, "Two")] {
        let library = ask("GET", "/library").token(who).send(&app, Value::Null).await.1;
        assert_eq!(library["saved_albums"][0]["title"], title);
        assert_eq!(library["saved_artists"][0]["name"], title);
    }
}

#[tokio::test]
async fn links_carry_a_token_for_songs_and_covers_only() {
    let (app, db) = new_server(None);
    let ann = person(&db, "Ann");
    let link = ask("POST", "/auth/media-token").token(&ann).send(&app, Value::Null).await.1;
    let link = link["token"].as_str().unwrap();
    // 404: let in, and there is no such cover.
    let cover = |token: &str| ask("GET", &format!("/artwork?token={token}"));
    assert_eq!(cover(link).send(&app, Value::Null).await.0, 404);
    assert_eq!(cover("m_wrong").send(&app, Value::Null).await.0, 401);
    assert_eq!(ask("GET", "/library").token(link).send(&app, Value::Null).await.0, 401);
    assert_eq!(ask("GET", &format!("/library?token={ann}")).send(&app, Value::Null).await.0, 401);
    assert_eq!(ask("POST", "/auth/logout").token(&ann).send(&app, Value::Null).await.0, 204);
    assert_eq!(cover(link).send(&app, Value::Null).await.0, 401);
}

#[tokio::test]
async fn too_much_is_refused() {
    let (app, db) = new_server(None);
    let ann = person(&db, "Ann");
    let big = json!({ "email": "a@b.c", "password": "x".repeat(20_000) });
    assert_eq!(ask("POST", "/auth/login").send(&app, big).await.0, 413);
    let big = json!({ "id": "1", "title": "x".repeat(300_000), "artist": "A", "source": "s" });
    assert_eq!(ask("POST", "/library/likes").token(&ann).send(&app, big.clone()).await.0, 413);
    // An import may be big; its songs are made to fit.
    let import = json!({ "items": [{ "track": big }] });
    assert_eq!(ask("POST", "/library/likes/bulk").token(&ann).send(&app, import).await.0, 200);
    let library = ask("GET", "/library").token(&ann).send(&app, Value::Null).await.1;
    assert_eq!(library["liked_tracks"][0]["title"].as_str().unwrap().len(), 500);

    let note = |n: usize| json!({ "artist": "A", "title": "B", "body": format!("note {n}") });
    for n in 0..50 {
        assert_eq!(ask("POST", "/notes").token(&ann).send(&app, note(n)).await.0, 200);
    }
    assert_eq!(ask("POST", "/notes").token(&ann).send(&app, note(50)).await.0, 400);
}

#[tokio::test]
async fn nobody_can_take_someone_elses_name() {
    let (app, db) = new_server(None);
    person(&db, "Ann");
    let bob = person(&db, "Bob");
    let rename = async |name: &str| {
        ask("PUT", "/library/settings").token(&bob).send(&app, json!({ "display_name": name })).await.0
    };
    // As it is, spaced out, in full-width letters, with a Cyrillic A and with something invisible.
    for name in ["ann", " A n n ", "\u{ff21}\u{ff4e}\u{ff4e}", "\u{410}nn", "An\u{200b}n"] {
        assert_eq!(rename(name).await, 400, "{name:?}");
    }
    assert_eq!(rename(&"x".repeat(81)).await, 400);
    assert_eq!(rename("Bob").await, 200);
    assert_eq!(rename("Robert \u{1f3b5}").await, 200);
}

#[test]
fn an_older_database_is_brought_up_to_date() {
    let dir = std::env::temp_dir().join(format!("grom-old-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&dir).unwrap();
    let path = dir.join("grom.db");
    let path = path.to_str().unwrap();
    let old = rusqlite::Connection::open(path).unwrap();
    let token = "ab".repeat(32);
    old.execute_batch(&format!(
        "CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
           password_hash TEXT NOT NULL, onboarding_completed INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
         INSERT INTO users VALUES ('u', 'Ann', 'ann@example.com', '!', 1, 1);
         CREATE TABLE sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL,
           expires_at INTEGER NOT NULL, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE);
         INSERT INTO sessions VALUES ('{token}', 'u', 1, 99999999999);
         CREATE TABLE liked_tracks (track_id TEXT PRIMARY KEY, track_json TEXT NOT NULL, liked_at INTEGER NOT NULL);
         INSERT INTO liked_tracks VALUES ('1', '{{}}', 1);
         CREATE TABLE saved_albums (id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, cover_url TEXT,
           source TEXT NOT NULL DEFAULT 'deezer', external_url TEXT, tracks_json TEXT NOT NULL DEFAULT '[]',
           saved_at INTEGER NOT NULL, user_id TEXT NOT NULL DEFAULT 'default');
         INSERT INTO saved_albums (id, title, artist, saved_at, user_id) VALUES ('7', 'One', 'A', 1, 'u');"
    ))
    .unwrap();
    drop(old);
    for _ in 0..2 {
        let db = Database::open(path).unwrap();
        // Still signed in, with nothing in the file that signs anybody in.
        assert_eq!(db.get_user_by_token(&token).unwrap().unwrap().id, "u");
        assert_eq!(db.get_snapshot("u").unwrap().saved_albums[0].title, "One");
        db.create_user("Bob", "bob@example.com", "!", false).ok();
        drop(db);
        let conn = rusqlite::Connection::open(path).unwrap();
        let count = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(count("SELECT COUNT(*) FROM sessions WHERE token NOT LIKE 'sha256:%'"), 0);
        assert_eq!(count("SELECT COUNT(*) FROM user_liked_tracks WHERE user_id = 'default'"), 0);
    }
    for entry in std::fs::read_dir(&dir).unwrap().flatten() {
        let bytes = std::fs::read(entry.path()).unwrap();
        assert!(!bytes.windows(token.len()).any(|w| w == token.as_bytes()), "{:?}", entry.path());
    }
    let _ = std::fs::remove_dir_all(dir);
}

/// Speaks to a real listener, as slow and as odd as it likes.
#[tokio::test]
async fn connections_are_looked_after() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let (app, db) = new_server(None);
    person(&db, "Ann");
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(server::serve(listener, None, app, vec![], server::Seen::default()));
    let mut conn = tokio::net::TcpStream::connect(addr).await.unwrap();
    // Two requests on one connection.
    for _ in 0..2 {
        conn.write_all(b"GET /api/health HTTP/1.1\r\nhost: x\r\n\r\n").await.unwrap();
        let mut answer = [0; 1024];
        let n = conn.read(&mut answer).await.unwrap();
        assert!(answer[..n].starts_with(b"HTTP/1.1 200"));
    }
    // Behind a proxy on this machine, one person's wrong passwords don't lock out the others.
    let http = reqwest::Client::new();
    let try_from = async |ip: &str| {
        let req = http.post(format!("http://{addr}/api/auth/login")).header("x-forwarded-for", ip);
        req.json(&login("wrong")).send().await.unwrap().status().as_u16()
    };
    for _ in 0..5 {
        assert_eq!(try_from("1.1.1.1, 192.0.2.1").await, 401);
    }
    assert_eq!(try_from("2.2.2.2, 192.0.2.1").await, 429);
    assert_eq!(try_from("192.0.2.2").await, 401);
}
