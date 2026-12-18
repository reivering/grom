pub mod deezer;
pub mod innertube;
pub mod spotify;
pub mod ytdlp;

use async_trait::async_trait;

use crate::error::AppError;

#[derive(Clone, Debug)]
pub struct StreamQuery {
    pub cache_key: String,
    pub title: String,
    pub artist: String,
    pub duration_sec: Option<u64>,
    pub youtube_id: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ResolvedStream {
    pub youtube_id: String,
    pub content_type: String,
    pub duration_sec: Option<u64>,
}

#[async_trait]
pub trait StreamProvider: Send + Sync {
    async fn resolve_stream(&self, query: &StreamQuery) -> Result<ResolvedStream, AppError>;
}
