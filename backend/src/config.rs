use std::{env, net::IpAddr};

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
    /// Certificate chain and key files, to answer over https without a proxy.
    pub tls: Option<(String, String)>,
    /// Websites besides the server's own that may use it, and the apps.
    pub allowed_origins: Vec<String>,
    /// Reverse proxies on other machines that say who they speak for.
    pub trusted_proxies: Vec<IpAddr>,
}

/// Where the pages inside the desktop, iPhone and Android apps are from.
const APP_ORIGINS: [&str; 3] = ["grom://localhost", "http://grom.localhost", "https://appassets.androidplatform.net"];

fn list(name: &str) -> Vec<String> {
    let value = env::var(name).unwrap_or_default();
    value.split(',').map(|v| v.trim().trim_end_matches('/').to_string()).filter(|v| !v.is_empty()).collect()
}

impl Config {
    pub fn from_env() -> Self {
        Self {
            host: env::var("GROM_HOST").unwrap_or_else(|_| "127.0.0.1".to_string()),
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
            tls: env::var("GROM_TLS_CERT").ok().zip(env::var("GROM_TLS_KEY").ok()),
            allowed_origins: APP_ORIGINS.map(String::from).into_iter().chain(list("GROM_ALLOWED_ORIGINS")).collect(),
            trusted_proxies: list("GROM_TRUSTED_PROXIES").iter().filter_map(|ip| ip.parse().ok()).collect(),
        }
    }
}
