use axum::{
    Json,
    extract::{Query, State},
};
use serde::Deserialize;

use crate::{
    AppState,
    error::AppError,
    limits::{MAX_QUERY, too_many},
    models::SearchResponse,
    providers::{spotify::SpotifyResolver, ytdlp::YtDlpProvider},
    routes::auth::User,
};

#[derive(Deserialize)]
pub struct SearchQuery {
    pub q: String,
    pub limit: Option<usize>,
}

pub async fn search(
    State(state): State<AppState>,
    User(user): User,
    Query(params): Query<SearchQuery>,
) -> Result<Json<SearchResponse>, AppError> {
    let q = params.q.trim();
    if q.is_empty() {
        return Ok(Json(SearchResponse {
            query: String::new(),
            tracks: vec![],
            albums: vec![],
            artists: vec![],
            resolved_link: None,
        }));
    }

    if SpotifyResolver::is_spotify_url(q) || YtDlpProvider::is_youtube_url(q) {
        state.limits.links.take(&user.id).map_err(|wait| too_many("Too many links at once", wait))?;
    } else if q.chars().count() > MAX_QUERY {
        return Err(AppError::BadRequest(format!("Search for at most {MAX_QUERY} characters")));
    }

    // If user pasted a Spotify or YouTube URL straight into the search bar, resolve it natively
    if SpotifyResolver::is_spotify_url(q) {
        let resource = state.spotify.resolve_url(q).await?;
        let tracks = resource.tracks.clone();
        return Ok(Json(SearchResponse {
            query: q.to_string(),
            tracks,
            albums: vec![],
            artists: vec![],
            resolved_link: Some(resource),
        }));
    }

    if YtDlpProvider::is_youtube_url(q) {
        let resource = state.ytdlp.resolve_youtube_url(q).await?;
        let tracks = resource.tracks.clone();
        return Ok(Json(SearchResponse {
            query: q.to_string(),
            tracks,
            albums: vec![],
            artists: vec![],
            resolved_link: Some(resource),
        }));
    }

    let limit = params.limit.unwrap_or(20).clamp(1, 50);
    let (tracks_res, albums_res, artists_res) = tokio::join!(
        state.deezer.search_tracks(q, limit),
        state.deezer.search_albums(q, 8),
        state.deezer.search_artists(q, 8),
    );

    Ok(Json(SearchResponse {
        query: q.to_string(),
        tracks: tracks_res?,
        albums: albums_res.unwrap_or_default(),
        artists: artists_res.unwrap_or_default(),
        resolved_link: None,
    }))
}

pub async fn charts(State(state): State<AppState>) -> Result<Json<Vec<crate::models::Track>>, AppError> {
    let tracks = state.deezer.get_chart_tracks(24).await?;
    Ok(Json(tracks))
}
