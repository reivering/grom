use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use serde::Deserialize;

use crate::{AppState, db::SongNote, error::AppError, limits::cut_query, routes::auth::User};

const MAX_NOTE_CHARS: usize = 500;

#[derive(Deserialize)]
pub struct SongQuery {
    pub artist: String,
    pub title: String,
}

#[derive(Deserialize)]
pub struct NewNote {
    pub artist: String,
    pub title: String,
    /// Seconds into the song the note is about; none for a note on the whole song.
    pub at_sec: Option<u32>,
    pub body: String,
}

/// One key per song whatever service it came from (Spotify, Deezer, YouTube ids differ):
/// main artist + title, lowercased, without "(feat. ...)" / "- Remastered" style suffixes.
pub fn song_key(artist: &str, title: &str) -> String {
    let main_artist = artist.split([',', '&']).next().unwrap_or("").trim().to_lowercase();
    let lower = title.to_lowercase();
    let cut = [" (", " [", " - "].iter().filter_map(|s| lower.find(s)).min().unwrap_or(lower.len());
    format!("{main_artist}::{}", lower[..cut].trim())
}

pub async fn list_notes(
    State(state): State<AppState>,
    User(user): User,
    Query(mut q): Query<SongQuery>,
) -> Result<Json<Vec<SongNote>>, AppError> {
    cut_query([&mut q.artist, &mut q.title]);
    Ok(Json(state.db.list_song_notes(&song_key(&q.artist, &q.title), &user.id)?))
}

pub async fn add_note(
    State(state): State<AppState>,
    User(user): User,
    Json(mut note): Json<NewNote>,
) -> Result<Json<Vec<SongNote>>, AppError> {
    let body = note.body.trim();
    if body.is_empty() || body.chars().count() > MAX_NOTE_CHARS {
        return Err(AppError::BadRequest(format!("A note is 1 to {MAX_NOTE_CHARS} characters")));
    }
    if note.at_sec.is_some_and(|s| s > 24 * 3600) || note.title.trim().is_empty() {
        return Err(AppError::BadRequest("Invalid song or time".into()));
    }
    cut_query([&mut note.artist, &mut note.title]);
    let key = song_key(&note.artist, &note.title);
    state.db.add_song_note(&key, &user.id, note.at_sec, body)?;
    Ok(Json(state.db.list_song_notes(&key, &user.id)?))
}

pub async fn delete_note(
    State(state): State<AppState>,
    User(user): User,
    Path(id): Path<String>,
) -> Result<StatusCode, AppError> {
    if state.db.delete_song_note(&id, &user.id)? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(AppError::NotFound("No note of yours with that id".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::song_key;

    #[test]
    fn same_song_from_different_services_shares_a_key() {
        assert_eq!(song_key("Future, The Weeknd", "Low Life (feat. The Weeknd)"), song_key("Future", "Low Life"));
        assert_eq!(song_key("ABBA", "Slipping Through My Fingers - Remastered 2001"), song_key("abba", "Slipping Through My Fingers"));
        assert_ne!(song_key("Future", "Low Life"), song_key("Future", "Mask Off"));
    }
}
