mod config;
mod db;
mod error;
mod models;
mod providers;
mod routes;
mod sync;

use axum::{
    Router,
    extract::DefaultBodyLimit,
    http::Method,
    routing::{delete, get, patch, post, put},
};
use std::{collections::HashMap, net::SocketAddr, sync::Arc, time::Instant};
use tokio::sync::RwLock;
use tower_http::{
    cors::{AllowHeaders, Any, CorsLayer},
    services::{ServeDir, ServeFile},
    trace::TraceLayer,
};

use crate::{
    config::Config,
    db::Database,
    providers::{
        deezer::DeezerClient, innertube::InnerTubeClient, spotify::SpotifyResolver,
        ytdlp::YtDlpProvider,
    },
    routes::{discovery::CachedDiscovery, stream::CachedStream},
};

#[derive(Clone)]
pub struct AppState {
    pub config: Config,
    pub db: Database,
    pub http: reqwest::Client,
    pub deezer: DeezerClient,
    pub innertube: InnerTubeClient,
    pub spotify: SpotifyResolver,
    pub ytdlp: YtDlpProvider,
    pub stream_cache: Arc<RwLock<HashMap<String, CachedStream>>>,
    /// Per-track lock so a preresolve and the stream request for the same song share
    /// one upstream lookup instead of racing two.
    pub resolve_locks: Arc<std::sync::Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>>,
    pub discovery_cache: Arc<RwLock<HashMap<String, CachedDiscovery>>>,
    pub started_at: Instant,
}

/// The backend running inside an app, for people without a server.
struct Local {
    addr: SocketAddr,
    token: String,
    runtime: tokio::runtime::Runtime,
}

/// Starts the built-in backend once per app run and returns `{"url", "token"}` for the web UI.
/// Call it again when the app comes back to the front: iOS closes the sockets of a suspended app,
/// and then this opens the same address again, so the page keeps working.
pub fn local_backend(db_path: &str) -> Result<String, String> {
    static LOCAL: std::sync::Mutex<Option<Local>> = std::sync::Mutex::new(None);
    let mut local = LOCAL.lock().map_err(|e| e.to_string())?;
    let timeout = std::time::Duration::from_millis(500);
    let answers = |l: &Local| std::net::TcpStream::connect_timeout(&l.addr, timeout).is_ok();
    if !local.as_ref().is_some_and(answers) {
        let before = local.take().map(|old| {
            old.runtime.shutdown_timeout(timeout);
            (old.addr, old.token)
        });
        *local = Some(start_local(db_path, before)?);
    }
    let Local { addr, token, .. } = local.as_ref().expect("just started");
    Ok(format!(r#"{{"url":"http://{addr}","token":"{token}"}}"#))
}

/// Reachable from this device only, on a free port, signed in as one local account.
/// `before`: the address and token to take over from a run whose socket was closed.
fn start_local(db_path: &str, before: Option<(SocketAddr, String)>) -> Result<Local, String> {
    let db = Database::open(db_path).map_err(|e| e.to_string())?;
    let (addr, token) = match before {
        Some(before) => before,
        None => (
            SocketAddr::from(([127, 0, 0, 1], 0)),
            db.local_session().map_err(|e| e.to_string())?,
        ),
    };
    let listener = std::net::TcpListener::bind(addr).map_err(|e| e.to_string())?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    let config = Config {
        host: addr.ip().to_string(),
        port: addr.port(),
        static_dir: None,
        sync_url: sync::server(),
        db_path: db_path.to_string(),
        ..Config::from_env()
    };
    let runtime = tokio::runtime::Runtime::new().map_err(|e| e.to_string())?;
    runtime.spawn(serve(config, db, listener));
    Ok(Local { addr, token, runtime })
}

/// For the iPhone app: `local_backend` as C. Returns the JSON, or an error text that doesn't
/// start with `{`. The caller frees nothing; the few bytes per call are left behind.
///
/// # Safety
/// `db_path` must be a valid C string.
#[cfg(target_os = "ios")]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn grom_local_backend(db_path: *const std::ffi::c_char) -> *const std::ffi::c_char {
    let path = unsafe { std::ffi::CStr::from_ptr(db_path) }.to_string_lossy();
    let answer = local_backend(&path).unwrap_or_else(|e| e);
    std::ffi::CString::new(answer).unwrap_or_default().into_raw()
}

/// For the Android app: `MainActivity.localBackend(String)`, with the same answer as above.
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_lol_cyril_grom_MainActivity_localBackend<'a>(
    mut env: jni::JNIEnv<'a>,
    _class: jni::objects::JClass<'a>,
    db_path: jni::objects::JString<'a>,
) -> jni::objects::JString<'a> {
    let answer = match env.get_string(&db_path) {
        Ok(path) => local_backend(&String::from(path)).unwrap_or_else(|e| e),
        Err(e) => e.to_string(),
    };
    env.new_string(answer).unwrap_or_default()
}

/// The self-hosted server, configured from the environment.
pub async fn run() {
    let config = Config::from_env();
    let db = Database::open(&config.db_path).expect("Failed to open SQLite database");
    let addr: SocketAddr = format!("{}:{}", config.host, config.port)
        .parse()
        .expect("Invalid bind address");
    let listener = std::net::TcpListener::bind(addr).expect("Failed to bind TCP listener");
    listener.set_nonblocking(true).expect("Failed to set up TCP listener");
    serve(config, db, listener).await;
}

async fn serve(config: Config, db: Database, listener: std::net::TcpListener) {
    let http = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
        .tcp_nodelay(true)
        .pool_max_idle_per_host(16)
        .connect_timeout(std::time::Duration::from_secs(10))
        .build()
        .expect("Failed to build HTTP client");

    let deezer = DeezerClient::new(http.clone());
    let innertube = InnerTubeClient::new(http.clone());
    // In the background: the library and downloads must open right away, also with no internet.
    let warming = innertube.clone();
    tokio::spawn(async move { warming.warm_visitor_data().await });
    let spotify = SpotifyResolver::new(http.clone());
    let ytdlp = YtDlpProvider::new(config.ytdlp_path.clone());

    let state = AppState {
        config: config.clone(),
        db,
        http,
        deezer,
        innertube,
        spotify,
        ytdlp,
        stream_cache: Arc::new(RwLock::new(HashMap::new())),
        resolve_locks: Arc::new(std::sync::Mutex::new(HashMap::new())),
        discovery_cache: Arc::new(RwLock::new(HashMap::new())),
        started_at: Instant::now(),
    };

    // Only these work without signing in, like Jellyfin: everything else needs an account.
    let public = Router::new()
        .route("/health", get(routes::health::health))
        .route("/auth/me", get(routes::auth::me))
        .route("/auth/register", post(routes::auth::register))
        .route("/auth/login", post(routes::auth::login));

    let api = Router::new()
        .route("/auth/logout", post(routes::auth::logout))
        .route("/auth/password", put(routes::auth::change_own_password))
        .route("/users", get(routes::auth::list_users).post(routes::auth::create_user))
        .route(
            "/users/{id}",
            patch(routes::auth::update_user).delete(routes::auth::delete_user),
        )
        .route("/users/{id}/password", put(routes::auth::reset_password))
        .route(
            "/users/{id}/revoke-sessions",
            post(routes::auth::revoke_user_sessions),
        )
        .route("/admin/overview", get(routes::auth::admin_overview))
        .route("/admin/cache/clear", post(routes::auth::clear_caches))
        .route(
            "/auth/onboarding/complete",
            post(routes::auth::complete_onboarding),
        )
        .route("/search", get(routes::search::search))
        .route("/charts", get(routes::search::charts))
        .route("/resolve", get(routes::resolve::resolve_url))
        .route("/spotify/{kind}/{id}", get(routes::resolve::resolve_spotify))
        .route(
            "/deezer/album/{id}",
            get(routes::resolve::resolve_deezer_album),
        )
        .route(
            "/deezer/artist/{id}",
            get(routes::resolve::resolve_deezer_artist),
        )
        .route("/stream", get(routes::stream::stream_audio))
        .route("/stream/preresolve", post(routes::stream::preresolve))
        .route("/stream/warm", post(routes::stream::warm))
        .route("/download", get(routes::stream::download_audio))
        .route("/hls/playlist.m3u8", get(routes::stream::hls_playlist))
        .route("/hls/seg", get(routes::stream::hls_segment))
        .route("/artwork", get(routes::artwork::get_artwork))
        .route("/discovery", get(routes::discovery::get_discovery))
        .route("/discovery/autoplay", post(routes::discovery::autoplay))
        .route("/lyrics", get(routes::lyrics::get_lyrics))
        .route("/credits", get(routes::credits::get_credits))
        .route("/notes", get(routes::notes::list_notes).post(routes::notes::add_note))
        .route("/notes/{id}", delete(routes::notes::delete_note))
        // Library & SQLite persistence
        .route("/library", get(routes::library::get_library))
        .route("/library/sync", post(sync::sync))
        .route("/library/settings", put(routes::library::update_settings))
        .route("/library/likes", post(routes::library::like_track))
        .route("/library/likes/bulk", post(routes::library::bulk_like_tracks))
        .route("/library/likes/{id}", delete(routes::library::unlike_track))
        .route("/library/playlists", post(routes::library::create_playlist))
        .route(
            "/library/playlists/{id}",
            get(routes::library::get_playlist).delete(routes::library::delete_playlist),
        )
        .route(
            "/library/playlists/{id}/pin",
            post(routes::library::toggle_pin_playlist),
        )
        .route(
            "/library/playlists/{id}/tracks",
            post(routes::library::add_playlist_track),
        )
        .route(
            "/library/playlists/{id}/tracks/{track_id}",
            delete(routes::library::remove_playlist_track),
        )
        .route("/library/albums", post(routes::library::save_album))
        .route("/library/albums/{id}", delete(routes::library::remove_album))
        .route("/library/artists", post(routes::library::save_artist))
        .route(
            "/library/artists/{id}",
            delete(routes::library::remove_artist),
        )
        .route("/library/history", post(routes::library::record_history))
        .route_layer(axum::middleware::from_fn_with_state(
            state.clone(),
            routes::auth::require_auth,
        ))
        .merge(public)
        .layer(DefaultBodyLimit::max(16 * 1024 * 1024));

    // Mirror requested headers so `Authorization` is explicitly allowed on CORS preflight
    // (WebKit/Safari rejects `Access-Control-Allow-Headers: *` when `Authorization` is sent).
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
            Method::HEAD,
        ])
        .allow_headers(AllowHeaders::mirror_request());

    let mut app = Router::new()
        .nest("/api", api)
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(state);

    if let Some(static_dir) = &config.static_dir {
        let index_file = format!("{static_dir}/index.html");
        app = app.fallback_service(
            ServeDir::new(static_dir).not_found_service(ServeFile::new(index_file)),
        );
    }

    let listener = tokio::net::TcpListener::from_std(listener).expect("Failed to use TCP listener");
    if let Ok(addr) = listener.local_addr() {
        tracing::info!("Grom backend listening on http://{addr}");
    }
    axum::serve(listener, app)
        .await
        .expect("Server exited with error");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_library_is_kept_and_closed_to_strangers() {
        let dir = std::env::temp_dir().join(format!("grom-local-{}", uuid::Uuid::new_v4()));
        let path = dir.join("library.db");
        let path = path.to_str().unwrap();
        let get = |url: String| async move {
            let res = reqwest::get(url).await.unwrap();
            (res.status().as_u16(), res.text().await.unwrap())
        };
        let rt = tokio::runtime::Runtime::new().unwrap();

        let one = start_local(path, None).unwrap();
        let two = start_local(path, None).unwrap();
        assert!(one.addr.ip().is_loopback());
        let (first, first_token) = (format!("http://{}", one.addr), one.token.clone());
        let (second, second_token) = (format!("http://{}", two.addr), two.token.clone());
        rt.block_on(async {
            let http = reqwest::Client::new();
            // No account form, no guest access: only the app's own token gets in.
            assert_eq!(get(format!("{first}/api/library")).await.0, 401);
            let body = serde_json::json!({ "name": "Eve", "email": "eve@example.com", "password": "secret1" });
            let res = http.post(format!("{first}/api/auth/register")).json(&body).send().await.unwrap();
            assert_eq!(res.status().as_u16(), 403);

            // A playlist made in one run is there in the next, for the same local account.
            let res = http
                .post(format!("{first}/api/library/playlists"))
                .bearer_auth(&first_token)
                .json(&serde_json::json!({ "title": "Night drive" }))
                .send()
                .await
                .unwrap();
            assert!(res.status().is_success());
            let (status, library) = get(format!("{second}/api/library?token={second_token}")).await;
            assert_eq!(status, 200);
            assert!(library.contains("Night drive"));
        });

        // iOS closed the socket: the same address and token work again.
        let before = (one.addr, one.token);
        one.runtime.shutdown_timeout(std::time::Duration::from_secs(1));
        let _back = start_local(path, Some(before)).unwrap();
        let (status, library) =
            rt.block_on(get(format!("{first}/api/library?token={first_token}")));
        assert_eq!(status, 200);
        assert!(library.contains("Night drive"));
        let _ = std::fs::remove_dir_all(dir);
    }
}
