use axum::{
    Json,
    extract::{Query, State},
};
use serde::{Deserialize, Serialize};

use crate::{AppState, error::AppError, limits::cut_query};

#[derive(Deserialize)]
pub struct LyricsQuery {
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub duration: Option<u64>,
}

#[derive(Serialize)]
pub struct LyricsResponse {
    pub synced_lyrics: Option<String>,
    pub plain_lyrics: Option<String>,
    pub instrumental: bool,
    pub source: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrcLibItem {
    synced_lyrics: Option<String>,
    plain_lyrics: Option<String>,
    instrumental: Option<bool>,
}

pub async fn get_lyrics(
    State(state): State<AppState>,
    Query(mut params): Query<LyricsQuery>,
) -> Result<Json<LyricsResponse>, AppError> {
    cut_query([&mut params.title, &mut params.artist, params.album.get_or_insert_default()]);
    let title = params.title.trim();
    let artist = params.artist.trim();
    if title.is_empty() {
        return Err(AppError::BadRequest("Missing title".into()));
    }

    // 1. Try exact match on LRCLIB
    let mut exact_req = state
        .http
        .get("https://lrclib.net/api/get")
        .query(&[("track_name", title), ("artist_name", artist)]);

    if let Some(album) = params.album.as_deref().filter(|s| !s.trim().is_empty()) {
        exact_req = exact_req.query(&[("album_name", album)]);
    }
    if let Some(dur) = params.duration.filter(|&d| d > 0) {
        exact_req = exact_req.query(&[("duration", &dur.to_string())]);
    }

    if let Ok(resp) = exact_req.send().await
        && resp.status().is_success()
        && let Ok(item) = resp.json::<LrcLibItem>().await
    {
        return Ok(Json(LyricsResponse {
            synced_lyrics: item.synced_lyrics.filter(|s| !s.trim().is_empty()),
            plain_lyrics: item.plain_lyrics.filter(|s| !s.trim().is_empty()),
            instrumental: item.instrumental.unwrap_or(false),
            source: "lrclib".into(),
        }));
    }

    // 2. Fallback to fuzzy search on LRCLIB
    let q = if artist.is_empty() {
        title.to_string()
    } else {
        format!("{artist} {title}")
    };
    if let Ok(resp) = state
        .http
        .get("https://lrclib.net/api/search")
        .query(&[("q", q.as_str())])
        .send()
        .await
        && resp.status().is_success()
        && let Ok(items) = resp.json::<Vec<LrcLibItem>>().await
    {
        // Prefer an entry with synced lyrics
        let best = items
            .iter()
            .find(|i| i.synced_lyrics.as_deref().is_some_and(|s| !s.trim().is_empty()))
            .or_else(|| {
                items
                    .iter()
                    .find(|i| i.plain_lyrics.as_deref().is_some_and(|s| !s.trim().is_empty()))
            })
            .or_else(|| items.first());

        if let Some(item) = best {
            return Ok(Json(LyricsResponse {
                synced_lyrics: item.synced_lyrics.clone().filter(|s| !s.trim().is_empty()),
                plain_lyrics: item.plain_lyrics.clone().filter(|s| !s.trim().is_empty()),
                instrumental: item.instrumental.unwrap_or(false),
                source: "lrclib".into(),
            }));
        }
    }

    Ok(Json(LyricsResponse {
        synced_lyrics: None,
        plain_lyrics: None,
        instrumental: false,
        source: "none".into(),
    }))
}
