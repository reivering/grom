use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::Deserialize;

use crate::{
    AppState,
    error::AppError,
    limits::too_many,
    models::LinkResource,
    providers::{spotify::SpotifyResolver, ytdlp::YtDlpProvider},
    routes::auth::User,
};

#[derive(Deserialize)]
pub struct ResolveUrlQuery {
    pub url: String,
}

pub async fn resolve_url(
    State(state): State<AppState>,
    User(user): User,
    Query(params): Query<ResolveUrlQuery>,
) -> Result<Json<LinkResource>, AppError> {
    let url = params.url.trim();
    if url.is_empty() {
        return Err(AppError::BadRequest("Missing url parameter".into()));
    }
    state.limits.links.take(&user.id).map_err(|wait| too_many("Too many links at once", wait))?;

    if SpotifyResolver::is_spotify_url(url) {
        return Ok(Json(state.spotify.resolve_url(url).await?));
    }

    if YtDlpProvider::is_youtube_url(url) {
        return Ok(Json(state.ytdlp.resolve_youtube_url(url).await?));
    }

    Err(AppError::BadRequest(
        "Unsupported URL. Paste a Spotify or YouTube / YouTube Music link.".into(),
    ))
}

pub async fn resolve_spotify(
    State(state): State<AppState>,
    Path((kind, id)): Path<(String, String)>,
) -> Result<Json<LinkResource>, AppError> {
    let resource = state.spotify.resolve_by_kind_id(&kind, &id).await?;
    Ok(Json(resource))
}

pub async fn resolve_deezer_album(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<LinkResource>, AppError> {
    let resource = state.deezer.get_album(&id).await?;
    Ok(Json(resource))
}

pub async fn resolve_deezer_artist(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<LinkResource>, AppError> {
    let resource = state.deezer.get_artist(&id).await?;
    Ok(Json(resource))
}
