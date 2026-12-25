use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde::Deserialize;

use crate::{
    AppState,
    db::{
        CreatePlaylistInput, Database, LibrarySnapshot, PlaylistDetail, SaveAlbumInput, SaveArtistInput,
        UserSettings,
    },
    error::AppError,
    limits::clean_track,
    models::Track,
    routes::auth::User,
};

pub async fn get_library(
    State(state): State<AppState>,
    User(user): User,
) -> Result<Json<LibrarySnapshot>, AppError> {
    Ok(Json(state.db.run(move |db| db.get_snapshot(&user.id)).await?))
}

#[derive(Deserialize)]
pub struct UpdateSettingsBody {
    pub display_name: String,
}

pub async fn update_settings(
    State(state): State<AppState>,
    User(user): User,
    Json(body): Json<UpdateSettingsBody>,
) -> Result<Json<UserSettings>, AppError> {
    Ok(Json(state.db.update_display_name(&user.id, &body.display_name)?))
}

pub async fn like_track(
    State(state): State<AppState>,
    User(user): User,
    Json(mut track): Json<Track>,
) -> Result<StatusCode, AppError> {
    clean_track(&mut track)?;
    state.db.like_track(&user.id, &track)?;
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
    User(user): User,
    Json(body): Json<BulkLikeBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    let mut pairs: Vec<(Track, Option<i64>)> = body.items.into_iter().map(|i| (i.track, i.liked_at)).collect();
    let count = state
        .db
        .run(move |db| {
            pairs.iter_mut().try_for_each(|(track, _)| clean_track(track))?;
            db.like_tracks_bulk(&user.id, &pairs)
        })
        .await?;
    Ok(Json(serde_json::json!({ "imported": count })))
}

pub async fn unlike_track(
    State(state): State<AppState>,
    User(user): User,
    Path(id): Path<String>,
) -> Result<StatusCode, AppError> {
    state.db.unlike_track(&user.id, &id)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn create_playlist(
    State(state): State<AppState>,
    User(user): User,
    Json(mut input): Json<CreatePlaylistInput>,
) -> Result<Json<PlaylistDetail>, AppError> {
    let work = move |db: &Database| {
        input.clean()?;
        db.create_playlist(&user.id, input)
    };
    Ok(Json(state.db.run(work).await?))
}

pub async fn get_playlist(
    State(state): State<AppState>,
    User(user): User,
    Path(id): Path<String>,
) -> Result<Json<PlaylistDetail>, AppError> {
    Ok(Json(state.db.run(move |db| db.get_playlist(&user.id, &id)).await?))
}

pub async fn delete_playlist(
    State(state): State<AppState>,
    User(user): User,
    Path(id): Path<String>,
) -> Result<StatusCode, AppError> {
    state.db.delete_playlist(&user.id, &id)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn toggle_pin_playlist(
    State(state): State<AppState>,
    User(user): User,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, AppError> {
    let pinned = state.db.toggle_pin_playlist(&user.id, &id)?;
    Ok(Json(serde_json::json!({ "pinned": pinned })))
}

pub async fn add_playlist_track(
    State(state): State<AppState>,
    User(user): User,
    Path(id): Path<String>,
    Json(mut track): Json<Track>,
) -> Result<StatusCode, AppError> {
    clean_track(&mut track)?;
    state.db.add_track_to_playlist(&user.id, &id, &track)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn remove_playlist_track(
    State(state): State<AppState>,
    User(user): User,
    Path((id, track_id)): Path<(String, String)>,
) -> Result<StatusCode, AppError> {
    state.db.remove_track_from_playlist(&user.id, &id, &track_id)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn save_album(
    State(state): State<AppState>,
    User(user): User,
    Json(mut input): Json<SaveAlbumInput>,
) -> Result<StatusCode, AppError> {
    input.clean()?;
    state.db.save_album(&user.id, input)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn remove_album(
    State(state): State<AppState>,
    User(user): User,
    Path(id): Path<String>,
) -> Result<StatusCode, AppError> {
    state.db.remove_album(&user.id, &id)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn save_artist(
    State(state): State<AppState>,
    User(user): User,
    Json(mut input): Json<SaveArtistInput>,
) -> Result<StatusCode, AppError> {
    input.clean()?;
    state.db.save_artist(&user.id, input)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn remove_artist(
    State(state): State<AppState>,
    User(user): User,
    Path(id): Path<String>,
) -> Result<StatusCode, AppError> {
    state.db.remove_artist(&user.id, &id)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn record_history(
    State(state): State<AppState>,
    User(user): User,
    Json(mut track): Json<Track>,
) -> Result<StatusCode, AppError> {
    clean_track(&mut track)?;
    state.db.record_play(&user.id, &track)?;
    Ok(StatusCode::NO_CONTENT)
}
