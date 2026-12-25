mod config;
mod db;
mod error;
mod limits;
mod models;
mod providers;
mod routes;
mod secret;
mod server;
mod sync;

use axum::{
    Router,
    extract::DefaultBodyLimit,
    http::{HeaderValue, Method, StatusCode},
    routing::{delete, get, patch, post, put},
};
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::RwLock;
use tower_http::{
    cors::{AllowHeaders, CorsLayer},
    services::{ServeDir, ServeFile},
    timeout::TimeoutLayer,
    trace::TraceLayer,
};

use crate::{
    config::Config,
    db::Database,
    limits::Limits,
    providers::{
        deezer::DeezerClient, innertube::InnerTubeClient, spotify::SpotifyResolver,
        ytdlp::YtDlpProvider,
    },
    routes::{discovery::CachedDiscovery, stream::{CachedStream, FailedLookups}},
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
    pub failed_lookups: FailedLookups,
    pub discovery_cache: Arc<RwLock<HashMap<String, CachedDiscovery>>>,
    pub limits: Arc<Limits>,
    /// What creating the first account takes, on a server that has none yet.
    pub setup_code: Option<Arc<str>>,
    pub started_at: Instant,
}

/// The backend running inside an app, for people without a server.
struct Local {
    addr: SocketAddr,
    token: String,
    seen: server::Seen,
    runtime: tokio::runtime::Runtime,
}

/// Starts the built-in backend once per app run and returns `{"url", "token"}` for the web UI.
/// Call it again when the app comes back to the front: iOS closes the sockets of a suspended app.
/// Another app can have taken the port by then, and would be sent the token, so this only keeps an
/// address that still leads here. Otherwise the answer has a new address and token for the page,
/// and the old token no longer opens anything.
pub fn local_backend(db_path: &str) -> Result<String, String> {
    static LOCAL: std::sync::Mutex<Option<Local>> = std::sync::Mutex::new(None);
    let mut local = LOCAL.lock().map_err(|e| e.to_string())?;
    keep_local(&mut local, db_path)?;
    let Local { addr, token, .. } = local.as_ref().expect("just started");
    Ok(format!(r#"{{"url":"http://{addr}","token":"{token}"}}"#))
}

fn keep_local(local: &mut Option<Local>, db_path: &str) -> Result<(), String> {
    if local.as_ref().is_some_and(|l| server::is_ours(l.addr, &l.seen)) {
        return Ok(());
    }
    let old = local.take().map(|old| {
        old.runtime.shutdown_timeout(Duration::from_millis(500));
        old.token
    });
    *local = Some(start_local(db_path, old)?);
    Ok(())
}

/// Reachable from this device only, on a free port, signed in as one local account.
/// `old`: the token of a run whose socket was closed.
fn start_local(db_path: &str, old: Option<String>) -> Result<Local, String> {
    let db = Database::open_private(db_path).map_err(|e| e.to_string())?;
    if let Some(old) = old {
        db.delete_session(&old).map_err(|e| e.to_string())?;
    }
    let token = db.local_session().map_err(|e| e.to_string())?;
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    let config = Config {
        host: addr.ip().to_string(),
        port: addr.port(),
        static_dir: None,
        sync_url: sync::server(),
        db_path: db_path.to_string(),
        tls: None,
        trusted_proxies: vec![],
        ..Config::from_env()
    };
    let runtime = tokio::runtime::Runtime::new().map_err(|e| e.to_string())?;
    let seen = server::Seen::default();
    runtime.spawn(serve(config, db, listener, None, seen.clone()));
    Ok(Local { addr, token, seen, runtime })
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
    if std::env::var_os("GROM_TLS_CERT").is_some() != std::env::var_os("GROM_TLS_KEY").is_some() {
        panic!("Set both GROM_TLS_CERT and GROM_TLS_KEY, or neither");
    }
    let config = Config::from_env();
    let tls = config.tls.as_ref().map(|(cert, key)| server::tls(cert, key).unwrap_or_else(|e| panic!("{e}")));
    let db = Database::open(&config.db_path).expect("Failed to open SQLite database");
    let addr: SocketAddr = format!("{}:{}", config.host, config.port)
        .parse()
        .expect("Invalid bind address");
    let listener = std::net::TcpListener::bind(addr).expect("Failed to bind TCP listener");
    listener.set_nonblocking(true).expect("Failed to set up TCP listener");
    if tls.is_none() && !addr.ip().is_loopback() {
        tracing::warn!(
            "Passwords and sign-ins travel unencrypted to this address. Use Tailscale, an HTTPS proxy, \
             or set GROM_TLS_CERT and GROM_TLS_KEY."
        );
    }
    serve(config, db, listener, tls, server::Seen::default()).await;
}

/// Whoever creates the first account runs the server, so on a new one that takes a code only the
/// person who started it can see. `GROM_SETUP_CODE` sets it ahead of time.
fn setup_code(db: &Database) -> Option<Arc<str>> {
    if db.has_users().expect("Failed to read the database") {
        return None;
    }
    let given = std::env::var("GROM_SETUP_CODE").ok().map(|c| secret::read_code(&c));
    if let Some(code) = &given
        && code.len() < 12
    {
        panic!("GROM_SETUP_CODE needs at least 12 letters and numbers");
    }
    let code = given.unwrap_or_else(|| {
        let code = secret::code::<12>().expect("Failed to make a setup code");
        // Not through the log filter: without it nobody can set the server up.
        println!("Grom setup code: {} (needed to create the admin account)", secret::show_code(&code));
        code
    });
    Some(code.into())
}

async fn serve(
    config: Config,
    db: Database,
    listener: std::net::TcpListener,
    tls: Option<tokio_rustls::TlsAcceptor>,
    seen: server::Seen,
) {
    let scheme = if tls.is_some() { "https" } else { "http" };
    let setup_code = setup_code(&db);
    let app = app(&config, db, setup_code);
    let listener = tokio::net::TcpListener::from_std(listener).expect("Failed to use TCP listener");
    if let Ok(addr) = listener.local_addr() {
        tracing::info!("Grom backend listening on {scheme}://{addr}");
    }
    server::serve(listener, tls, app, config.trusted_proxies, seen).await;
}

/// Sizes of what people send: a form or a song, a list of what is playing, and an import.
const SMALL_BODY: usize = 16 * 1024;
const BODY: usize = 256 * 1024;
const LIST_BODY: usize = 4 * 1024 * 1024;
const IMPORT_BODY: usize = 16 * 1024 * 1024;

/// Must run inside a tokio runtime.
fn app(config: &Config, db: Database, setup_code: Option<Arc<str>>) -> Router {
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
    if !cfg!(test) {
        tokio::spawn(async move { warming.warm_visitor_data().await });
    }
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
        failed_lookups: Arc::default(),
        discovery_cache: Arc::new(RwLock::new(HashMap::new())),
        limits: Arc::default(),
        setup_code,
        started_at: Instant::now(),
    };

    // How long a request may take until its answer starts; songs then stream for as long as they need.
    let within = |secs| TimeoutLayer::with_status_code(StatusCode::REQUEST_TIMEOUT, Duration::from_secs(secs));

    // Only these work without signing in, like Jellyfin: everything else needs an account.
    let public = Router::new()
        .route("/health", get(routes::health::health))
        .route("/auth/me", get(routes::auth::me))
        .route("/auth/register", post(routes::auth::register))
        .route("/auth/login", post(routes::auth::login))
        .layer(DefaultBodyLimit::max(SMALL_BODY))
        .layer(within(30));

    // What <audio> and <img> load. They can't send headers, so these take a token in the address.
    let media = Router::new()
        .route("/stream", get(routes::stream::stream_audio))
        .route("/hls/playlist.m3u8", get(routes::stream::hls_playlist))
        .route("/hls/seg", get(routes::stream::hls_segment))
        .route("/artwork", get(routes::artwork::get_artwork))
        .route_layer(axum::middleware::from_fn_with_state(
            state.clone(),
            routes::auth::require_media_auth,
        ))
        .layer(within(120));

    let imports = || DefaultBodyLimit::max(IMPORT_BODY);
    let api = Router::new()
        .route("/auth/media-token", post(routes::auth::media_token))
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
        .route("/stream/preresolve", post(routes::stream::preresolve))
        .route("/stream/warm", post(routes::stream::warm))
        .route("/download", get(routes::stream::download_audio))
        .route("/discovery", get(routes::discovery::get_discovery))
        .route(
            "/discovery/autoplay",
            post(routes::discovery::autoplay).layer(DefaultBodyLimit::max(LIST_BODY)),
        )
        .route("/lyrics", get(routes::lyrics::get_lyrics))
        .route("/credits", get(routes::credits::get_credits))
        .route("/notes", get(routes::notes::list_notes).post(routes::notes::add_note))
        .route("/notes/{id}", delete(routes::notes::delete_note))
        // Library & SQLite persistence
        .route("/library", get(routes::library::get_library))
        .route("/library/sync", post(sync::sync))
        .route("/library/settings", put(routes::library::update_settings))
        .route("/library/likes", post(routes::library::like_track))
        .route("/library/likes/bulk", post(routes::library::bulk_like_tracks).layer(imports()))
        .route("/library/likes/{id}", delete(routes::library::unlike_track))
        .route("/library/playlists", post(routes::library::create_playlist).layer(imports()))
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
        .route(
            "/library/albums",
            post(routes::library::save_album).layer(DefaultBodyLimit::max(LIST_BODY)),
        )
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
        .layer(DefaultBodyLimit::max(BODY))
        .layer(within(300))
        .merge(media)
        .merge(public);

    // The apps' own pages, and what the operator adds. A server's web app needs none of this.
    // Mirror requested headers so `Authorization` is explicitly allowed on CORS preflight
    // (WebKit/Safari rejects `Access-Control-Allow-Headers: *` when `Authorization` is sent).
    let origins = config.allowed_origins.iter().filter_map(|o| HeaderValue::from_str(o).ok());
    let cors = CorsLayer::new()
        .allow_origin(origins.collect::<Vec<_>>())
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

    app
}

#[cfg(test)]
mod tests;
