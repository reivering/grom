use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Track {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub duration_sec: Option<u64>,
    pub cover_url: Option<String>,
    pub source: String,
    pub source_url: Option<String>,
    pub youtube_id: Option<String>,
    pub spotify_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AlbumSummary {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub cover_url: Option<String>,
    pub track_count: Option<u64>,
    pub source: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ArtistSummary {
    pub id: String,
    pub name: String,
    pub image_url: Option<String>,
    pub source: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SearchResponse {
    pub query: String,
    pub tracks: Vec<Track>,
    pub albums: Vec<AlbumSummary>,
    pub artists: Vec<ArtistSummary>,
    pub resolved_link: Option<LinkResource>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ResourceKind {
    Track,
    Album,
    Playlist,
    Artist,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LinkResource {
    pub kind: ResourceKind,
    pub source: String,
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub description: Option<String>,
    pub cover_url: Option<String>,
    pub external_url: Option<String>,
    pub tracks: Vec<Track>,
    #[serde(default)]
    pub albums: Vec<AlbumSummary>,
    #[serde(default)]
    pub related_artists: Vec<ArtistSummary>,
}
