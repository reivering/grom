mod config;
mod db;
mod error;
mod models;
mod providers;
mod routes;

use axum::{
    Router,
    extract::DefaultBodyLimit,
    routing::{delete, get, post, put},
};
use std::{collections::HashMap, net::SocketAddr, sync::Arc};
use tokio::sync::RwLock;
use tower_http::{
    cors::{Any, CorsLayer},
    services::{ServeDir, ServeFile},
    trace::TraceLayer,
};
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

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
}

#[tokio::main]
async fn main() {
    tracing_subscriber::registry()
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "grom_backend=debug,tower_http=info".into()),
        )
        .with(tracing_subscriber::fmt::layer())
        .init();

    let config = Config::from_env();
    let db = Database::open(&config.db_path).expect("Failed to open SQLite database");

    let http = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
        .tcp_nodelay(true)
        .pool_max_idle_per_host(16)
        .connect_timeout(std::time::Duration::from_secs(10))
        .build()
        .expect("Failed to build HTTP client");

    let deezer = DeezerClient::new(http.clone());
    let innertube = InnerTubeClient::new(http.clone());
    innertube.warm_visitor_data().await;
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
    };

    // Only these work without signing in, like Jellyfin: everything else needs an account.
    let public = Router::new()
        .route("/health", get(routes::health::health))
        .route("/auth/me", get(routes::auth::me))
        .route("/auth/register", post(routes::auth::register))
        .route("/auth/login", post(routes::auth::login));

    let api = Router::new()
        .route("/auth/logout", post(routes::auth::logout))
        .route("/users", get(routes::auth::list_users).post(routes::auth::create_user))
        .route("/users/{id}", delete(routes::auth::delete_user))
        .route("/users/{id}/password", put(routes::auth::reset_password))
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

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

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

    let addr: SocketAddr = format!("{}:{}", config.host, config.port)
        .parse()
        .expect("Invalid bind address");
    tracing::info!("Grom backend listening on http://{addr}");

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("Failed to bind TCP listener");
    axum::serve(listener, app)
        .await
        .expect("Server exited with error");
}
