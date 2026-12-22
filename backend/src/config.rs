use std::env;

#[derive(Clone, Debug)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub ytdlp_path: String,
    pub stream_url_ttl_secs: u64,
    pub static_dir: Option<String>,
    /// Where the library inside an app syncs. A server's own library is already shared.
    pub sync_url: Option<String>,
    pub db_path: String,
}

impl Config {
    pub fn from_env() -> Self {
        Self {
            host: env::var("GROM_HOST").unwrap_or_else(|_| "0.0.0.0".to_string()),
            port: env::var("GROM_PORT")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(3002),
            ytdlp_path: env::var("GROM_YTDLP_PATH").unwrap_or_else(|_| "yt-dlp".to_string()),
            stream_url_ttl_secs: env::var("GROM_STREAM_TTL_SECS")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(4 * 60 * 60), // 4 hours
            static_dir: env::var("GROM_STATIC_DIR").ok(),
            sync_url: None,
            db_path: env::var("GROM_DB_PATH").unwrap_or_else(|_| "grom.db".to_string()),
        }
    }
}
