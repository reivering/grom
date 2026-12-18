use axum::{
    extract::{Query, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::Value;

use crate::{AppState, error::AppError};

#[derive(Deserialize)]
pub struct ArtworkQuery {
    pub id: Option<String>,
    pub spotify_id: Option<String>,
    pub artist: Option<String>,
    pub title: Option<String>,
}

pub async fn get_artwork(
    State(state): State<AppState>,
    Query(params): Query<ArtworkQuery>,
) -> Result<Response, AppError> {
    let spotify_id = params
        .spotify_id
        .as_deref()
        .filter(|s| !s.is_empty())
        .or_else(|| {
            params
                .id
                .as_deref()
                .and_then(|id| id.strip_prefix("sp:"))
                .filter(|s| !s.is_empty())
        });

    let cache_key = params
        .id
        .clone()
        .filter(|s| !s.is_empty())
        .or_else(|| spotify_id.map(|s| format!("sp:{s}")))
        .unwrap_or_else(|| {
            format!(
                "q:{}:{}",
                params.artist.as_deref().unwrap_or("").to_lowercase(),
                params.title.as_deref().unwrap_or("").to_lowercase()
            )
        });

    // 1. Check permanent SQLite cache first
    if let Ok(Some(cached_url)) = state.db.get_cached_artwork(&cache_key) {
        return Ok(redirect_to(&cached_url));
    }

    // 2. Try Spotify oEmbed (fast, official album art, zero API key)
    if let Some(sp_id) = spotify_id {
        let oembed_url = format!(
            "https://open.spotify.com/oembed?url=https://open.spotify.com/track/{}",
            urlencoding::encode(sp_id)
        );
        if let Ok(resp) = state.http.get(&oembed_url).send().await
            && resp.status().is_success()
            && let Ok(json) = resp.json::<Value>().await
            && let Some(thumb) = json
                .get("thumbnail_url")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
        {
            let _ = state.db.save_cached_artwork(&cache_key, thumb);
            return Ok(redirect_to(thumb));
        }
    }

    // 3. Fallback: Deezer track search for album cover
    let title = params.title.as_deref().unwrap_or("").trim();
    let artist = params.artist.as_deref().unwrap_or("").trim();
    if !title.is_empty() {
        let primary_artist = artist.split([',', '&', ';']).next().unwrap_or(artist).trim();
        let query = if primary_artist.is_empty() {
            title.to_string()
        } else {
            format!("{primary_artist} {title}")
        };
        if let Ok(tracks) = state.deezer.search_tracks(&query, 1).await
            && let Some(cover) = tracks.into_iter().next().and_then(|t| t.cover_url)
        {
            let _ = state.db.save_cached_artwork(&cache_key, &cover);
            return Ok(redirect_to(&cover));
        }
    }

    Err(AppError::NotFound("No artwork found".into()))
}

fn redirect_to(url: &str) -> Response {
    (
        StatusCode::FOUND,
        [
            (header::LOCATION, url.to_string()),
            (
                header::CACHE_CONTROL,
                "public, max-age=86400, immutable".to_string(),
            ),
        ],
    )
        .into_response()
}
