use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use serde::Deserialize;

use crate::{
    AppState,
    db::{
        CreatePlaylistInput, LibrarySnapshot, PlaylistDetail, SaveAlbumInput, SaveArtistInput,
        UserSettings,
    },
    error::AppError,
    models::Track,
    routes::auth::resolve_user_id,
};

pub async fn get_library(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<LibrarySnapshot>, AppError> {
    let uid = resolve_user_id(&state, &headers)?;
    Ok(Json(state.db.get_snapshot(&uid)?))
}

#[derive(Deserialize)]
pub struct UpdateSettingsBody {
    pub display_name: String,
}

pub async fn update_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<UpdateSettingsBody>,
) -> Result<Json<UserSettings>, AppError> {
    let uid = resolve_user_id(&state, &headers)?;
    Ok(Json(state.db.update_display_name(&uid, &body.display_name)?))
}

pub async fn like_track(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(track): Json<Track>,
) -> Result<StatusCode, AppError> {
    let uid = resolve_user_id(&state, &headers)?;
    state.db.like_track(&uid, &track)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct BulkLikeItem {
    pub track: Track,
    pub liked_at: Option<i64>,
}

#[derive(Deserialize)]
pub struct BulkLikeBody {
    pub items: Vec<BulkLikeItem>,
}

pub async fn bulk_like_tracks(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<BulkLikeBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    let uid = resolve_user_id(&state, &headers)?;
    let pairs: Vec<(Track, Option<i64>)> = body
        .items
        .into_iter()
        .map(|i| (i.track, i.liked_at))
        .collect();
    let count = state.db.like_tracks_bulk(&uid, &pairs)?;
    Ok(Json(serde_json::json!({ "imported": count })))
}

pub async fn unlike_track(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode, AppError> {
    let uid = resolve_user_id(&state, &headers)?;
    state.db.unlike_track(&uid, &id)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn create_playlist(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<CreatePlaylistInput>,
) -> Result<Json<PlaylistDetail>, AppError> {
    let uid = resolve_user_id(&state, &headers)?;
    Ok(Json(state.db.create_playlist(&uid, input)?))
}

pub async fn get_playlist(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<PlaylistDetail>, AppError> {
    Ok(Json(state.db.get_playlist(&id)?))
}

pub async fn delete_playlist(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, AppError> {
    state.db.delete_playlist(&id)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn toggle_pin_playlist(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, AppError> {
    let pinned = state.db.toggle_pin_playlist(&id)?;
    Ok(Json(serde_json::json!({ "pinned": pinned })))
}

pub async fn add_playlist_track(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(track): Json<Track>,
) -> Result<StatusCode, AppError> {
    state.db.add_track_to_playlist(&id, &track)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn remove_playlist_track(
    State(state): State<AppState>,
    Path((id, track_id)): Path<(String, String)>,
) -> Result<StatusCode, AppError> {
    state.db.remove_track_from_playlist(&id, &track_id)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn save_album(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<SaveAlbumInput>,
) -> Result<StatusCode, AppError> {
    let uid = resolve_user_id(&state, &headers)?;
    state.db.save_album(&uid, input)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn remove_album(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode, AppError> {
    let uid = resolve_user_id(&state, &headers)?;
    state.db.remove_album(&uid, &id)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn save_artist(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<SaveArtistInput>,
) -> Result<StatusCode, AppError> {
    let uid = resolve_user_id(&state, &headers)?;
    state.db.save_artist(&uid, input)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn remove_artist(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode, AppError> {
    let uid = resolve_user_id(&state, &headers)?;
    state.db.remove_artist(&uid, &id)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn record_history(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(track): Json<Track>,
) -> Result<StatusCode, AppError> {
    let uid = resolve_user_id(&state, &headers)?;
    state.db.record_play(&uid, &track)?;
    Ok(StatusCode::NO_CONTENT)
}
