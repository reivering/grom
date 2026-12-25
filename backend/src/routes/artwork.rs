use axum::{
    extract::{Query, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    AppState,
    error::AppError,
    limits::{cut_query, is_spotify_id, safe_cover},
    secret,
};

#[derive(Deserialize)]
pub struct ArtworkQuery {
    pub id: Option<String>,
    pub spotify_id: Option<String>,
    pub artist: Option<String>,
    pub title: Option<String>,
}

/// Covers are remembered under what they were looked up by, for everybody on this server. So a
/// caller can't have one song's cover saved for another.
pub async fn get_artwork(
    State(state): State<AppState>,
    Query(params): Query<ArtworkQuery>,
) -> Result<Response, AppError> {
    let from_id = params.id.as_deref().and_then(|id| id.strip_prefix("sp:").or(id.strip_prefix("spotify:")));
    let spotify_id = params.spotify_id.as_deref().filter(|s| !s.is_empty()).or(from_id).filter(|s| is_spotify_id(s));

    // 1. Spotify oEmbed (fast, official album art, zero API key)
    if let Some(sp_id) = spotify_id {
        let key = format!("sp:{sp_id}");
        if let Some(cover) = remembered(&state, &key) {
            return Ok(redirect_to(&cover));
        }
        let oembed_url = format!("https://open.spotify.com/oembed?url=https://open.spotify.com/track/{sp_id}");
        if let Ok(resp) = state.http.get(&oembed_url).send().await
            && resp.status().is_success()
            && let Ok(json) = resp.json::<Value>().await
            && let Some(cover) = safe_cover(json["thumbnail_url"].as_str().map(String::from))
        {
            let _ = state.db.save_cached_artwork(&key, &cover);
            return Ok(redirect_to(&cover));
        }
    }

    // 2. Fallback: Deezer track search for album cover
    let (mut artist, mut title) = (params.artist.unwrap_or_default(), params.title.unwrap_or_default());
    cut_query([&mut artist, &mut title]);
    let (artist, title) = (artist.trim(), title.trim());
    if title.is_empty() {
        return Err(AppError::NotFound("No artwork found".into()));
    }
    let primary_artist = artist.split([',', '&', ';']).next().unwrap_or(artist).trim();
    let query = if primary_artist.is_empty() { title.to_string() } else { format!("{primary_artist} {title}") };
    let key = format!("q:{}", secret::sha256(query.to_lowercase().as_bytes()));
    if let Some(cover) = remembered(&state, &key) {
        return Ok(redirect_to(&cover));
    }
    let found = state.deezer.search_tracks(&query, 1).await.unwrap_or_default().into_iter().next();
    let cover = safe_cover(found.and_then(|t| t.cover_url))
        .ok_or_else(|| AppError::NotFound("No artwork found".into()))?;
    let _ = state.db.save_cached_artwork(&key, &cover);
    Ok(redirect_to(&cover))
}

fn remembered(state: &AppState, key: &str) -> Option<String> {
    safe_cover(state.db.get_cached_artwork(key).ok().flatten())
}

fn redirect_to(url: &str) -> Response {
    (
        StatusCode::FOUND,
        [
            (header::LOCATION, url.to_string()),
            (
                header::CACHE_CONTROL,
                "private, max-age=86400, immutable".to_string(),
            ),
        ],
    )
        .into_response()
}
