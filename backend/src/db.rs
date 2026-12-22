use std::{
    path::Path,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use uuid::Uuid;

use crate::{error::AppError, models::Track};

#[derive(Clone)]
pub struct Database {
    conn: Arc<Mutex<Connection>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct UserSettings {
    pub display_name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AuthUser {
    pub id: String,
    pub name: String,
    pub email: String,
    pub onboarding_completed: bool,
    pub created_at: i64,
    pub is_admin: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AdminUser {
    pub id: String,
    pub name: String,
    pub email: String,
    pub onboarding_completed: bool,
    pub created_at: i64,
    pub is_admin: bool,
    pub active_sessions: i64,
    pub liked_count: i64,
    pub playlist_count: i64,
    pub play_count: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AdminDbStats {
    pub users_count: i64,
    pub admin_count: i64,
    pub active_sessions: i64,
    pub total_likes: i64,
    pub total_playlists: i64,
    pub total_plays: i64,
    pub total_notes: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PlaylistSummary {
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub description: Option<String>,
    pub cover_url: Option<String>,
    pub source: String,
    pub external_url: Option<String>,
    pub pinned: bool,
    pub track_count: usize,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PlaylistDetail {
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub description: Option<String>,
    pub cover_url: Option<String>,
    pub source: String,
    pub external_url: Option<String>,
    pub pinned: bool,
    pub created_at: i64,
    pub tracks: Vec<Track>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SavedAlbum {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub cover_url: Option<String>,
    pub source: String,
    pub external_url: Option<String>,
    pub track_count: usize,
    pub saved_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SavedArtist {
    pub id: String,
    pub name: String,
    pub image_url: Option<String>,
    pub source: String,
    pub saved_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LibrarySnapshot {
    pub settings: UserSettings,
    pub liked_tracks: Vec<Track>,
    pub playlists: Vec<PlaylistSummary>,
    pub saved_albums: Vec<SavedAlbum>,
    pub saved_artists: Vec<SavedArtist>,
    pub recently_played: Vec<Track>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct CreatePlaylistInput {
    pub title: String,
    pub subtitle: Option<String>,
    pub description: Option<String>,
    pub cover_url: Option<String>,
    pub source: Option<String>,
    pub external_url: Option<String>,
    pub tracks: Option<Vec<Track>>,
}

#[derive(Clone, Debug, Serialize)]
pub struct SongNote {
    pub id: String,
    pub author: String,
    pub mine: bool,
    pub at_sec: Option<u32>,
    pub body: String,
    pub created_at: i64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct SaveAlbumInput {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub cover_url: Option<String>,
    pub source: Option<String>,
    pub external_url: Option<String>,
    pub tracks: Option<Vec<Track>>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct SaveArtistInput {
    pub id: String,
    pub name: String,
    pub image_url: Option<String>,
    pub source: Option<String>,
}

fn now_ts() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn db_err(e: impl std::fmt::Display) -> AppError {
    AppError::Internal(format!("Database error: {e}"))
}

impl Database {
    pub fn open(path: &str) -> Result<Self, AppError> {
        if let Some(parent) = Path::new(path).parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(parent).map_err(db_err)?;
        }

        let conn = Connection::open(path).map_err(db_err)?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS liked_tracks (
                track_id TEXT PRIMARY KEY,
                track_json TEXT NOT NULL,
                liked_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS playlists (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                subtitle TEXT,
                description TEXT,
                cover_url TEXT,
                source TEXT NOT NULL DEFAULT 'local',
                external_url TEXT,
                pinned INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS playlist_tracks (
                playlist_id TEXT NOT NULL,
                position INTEGER NOT NULL,
                track_id TEXT NOT NULL,
                track_json TEXT NOT NULL,
                PRIMARY KEY (playlist_id, position),
                FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS saved_albums (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                artist TEXT NOT NULL,
                cover_url TEXT,
                source TEXT NOT NULL DEFAULT 'deezer',
                external_url TEXT,
                tracks_json TEXT NOT NULL DEFAULT '[]',
                saved_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS saved_artists (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                image_url TEXT,
                source TEXT NOT NULL DEFAULT 'deezer',
                saved_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS play_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                track_id TEXT NOT NULL,
                track_json TEXT NOT NULL,
                played_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_play_history_played_at ON play_history(played_at DESC);

            CREATE TABLE IF NOT EXISTS track_matches (
                match_key TEXT PRIMARY KEY,
                video_id TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS artwork_cache (
                track_key TEXT PRIMARY KEY,
                cover_url TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                onboarding_completed INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS song_notes (
                id TEXT PRIMARY KEY,
                song_key TEXT NOT NULL,
                user_id TEXT NOT NULL,
                at_sec INTEGER,
                body TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS song_notes_by_song ON song_notes (song_key);

            CREATE TABLE IF NOT EXISTS sync_base (
                id TEXT PRIMARY KEY,
                tag TEXT NOT NULL,
                doc TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS user_liked_tracks (
                user_id TEXT NOT NULL,
                track_id TEXT NOT NULL,
                track_json TEXT NOT NULL,
                liked_at INTEGER NOT NULL,
                PRIMARY KEY (user_id, track_id)
            );
            ",
        )
        .map_err(db_err)?;

        // Idempotent migrations for existing single-user grom.db
        for alter in [
            "ALTER TABLE playlists ADD COLUMN user_id TEXT NOT NULL DEFAULT 'default'",
            "ALTER TABLE saved_albums ADD COLUMN user_id TEXT NOT NULL DEFAULT 'default'",
            "ALTER TABLE saved_artists ADD COLUMN user_id TEXT NOT NULL DEFAULT 'default'",
            "ALTER TABLE play_history ADD COLUMN user_id TEXT NOT NULL DEFAULT 'default'",
            "ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0",
        ] {
            let _ = conn.execute(alter, []);
        }
        // Servers from before admin accounts: the oldest account becomes the admin.
        conn.execute(
            "UPDATE users SET is_admin = 1
             WHERE id = (SELECT id FROM users ORDER BY created_at LIMIT 1)
               AND NOT EXISTS (SELECT 1 FROM users WHERE is_admin = 1)",
            [],
        )
        .map_err(db_err)?;

        // Migrate any existing rows from legacy liked_tracks into user_liked_tracks once
        let _ = conn.execute(
            "INSERT OR IGNORE INTO user_liked_tracks (user_id, track_id, track_json, liked_at)
             SELECT 'default', track_id, track_json, liked_at FROM liked_tracks",
            [],
        );

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    pub fn has_users(&self) -> Result<bool, AppError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))
            .map_err(db_err)?;
        Ok(count > 0)
    }

    /// `first_only`: refuse unless the server has no accounts yet (first-run setup).
    /// The first account is always the admin.
    pub fn create_user(
        &self,
        name: &str,
        email: &str,
        password_hash: &str,
        first_only: bool,
    ) -> Result<AuthUser, AppError> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let existing_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))
            .map_err(db_err)?;
        if first_only && existing_count > 0 {
            return Err(AppError::Forbidden("This server is already set up. Ask its admin for an account.".into()));
        }
        let is_admin = existing_count == 0;

        let id = Uuid::new_v4().to_string();
        let created_at = now_ts();
        let norm_email = email.trim().to_lowercase();
        let clean_name = name.trim().to_string();

        let tx = conn.transaction().map_err(db_err)?;
        tx.execute(
            "INSERT INTO users (id, name, email, password_hash, onboarding_completed, created_at, is_admin)
             VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6)",
            params![id, clean_name, norm_email, password_hash, created_at, is_admin],
        )
        .map_err(|e| {
            let s = e.to_string();
            if s.contains("UNIQUE") {
                AppError::BadRequest("An account with that email already exists".into())
            } else {
                db_err(e)
            }
        })?;

        // First registered user claims any pre-existing default library data seamlessly
        if existing_count == 0 {
            let _ = tx.execute(
                "UPDATE user_liked_tracks SET user_id = ?1 WHERE user_id = 'default'",
                params![id],
            );
            let _ = tx.execute(
                "UPDATE playlists SET user_id = ?1 WHERE user_id = 'default'",
                params![id],
            );
            let _ = tx.execute(
                "UPDATE saved_albums SET user_id = ?1 WHERE user_id = 'default'",
                params![id],
            );
            let _ = tx.execute(
                "UPDATE saved_artists SET user_id = ?1 WHERE user_id = 'default'",
                params![id],
            );
            let _ = tx.execute(
                "UPDATE play_history SET user_id = ?1 WHERE user_id = 'default'",
                params![id],
            );
        }
        tx.commit().map_err(db_err)?;

        Ok(AuthUser {
            id,
            name: clean_name,
            email: norm_email,
            onboarding_completed: false,
            created_at,
            is_admin,
        })
    }

    pub fn get_user_with_hash_by_email(
        &self,
        email: &str,
    ) -> Result<Option<(AuthUser, String)>, AppError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let norm_email = email.trim().to_lowercase();
        conn.query_row(
            "SELECT id, name, email, onboarding_completed, created_at, is_admin, password_hash
             FROM users WHERE email = ?1",
            params![norm_email],
            |row| {
                Ok((
                    AuthUser {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        email: row.get(2)?,
                        onboarding_completed: row.get::<_, i64>(3)? != 0,
                        created_at: row.get(4)?,
                        is_admin: row.get::<_, i64>(5)? != 0,
                    },
                    row.get::<_, String>(6)?,
                ))
            },
        )
        .optional()
        .map_err(db_err)
    }

    pub fn create_session(&self, user_id: &str) -> Result<String, AppError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let now = now_ts();
        let expires = now + 30 * 24 * 60 * 60; // 30 days
        conn.execute(
            "INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)",
            params![token, user_id, now, expires],
        )
        .map_err(db_err)?;
        Ok(token)
    }

    /// Signs in the one account of a library that lives inside the app, creating it on first use.
    /// Its email and password hash are not valid ones, so nobody can sign in to it with a form.
    pub fn local_session(&self) -> Result<String, AppError> {
        let user = match self.get_user_with_hash_by_email("local")? {
            Some((user, _)) => user,
            None => {
                let user = self.create_user("", "local", "!", true)?;
                self.complete_onboarding(&user.id)?;
                user
            }
        };
        self.create_session(&user.id)
    }

    pub fn get_user_by_token(&self, token: &str) -> Result<Option<AuthUser>, AppError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let now = now_ts();
        conn.query_row(
            "SELECT u.id, u.name, u.email, u.onboarding_completed, u.created_at, u.is_admin
             FROM sessions s
             JOIN users u ON u.id = s.user_id
             WHERE s.token = ?1 AND s.expires_at > ?2",
            params![token, now],
            |row| {
                Ok(AuthUser {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    email: row.get(2)?,
                    onboarding_completed: row.get::<_, i64>(3)? != 0,
                    created_at: row.get(4)?,
                    is_admin: row.get::<_, i64>(5)? != 0,
                })
            },
        )
        .optional()
        .map_err(db_err)
    }

    pub fn get_user_with_hash_by_id(
        &self,
        user_id: &str,
    ) -> Result<Option<(AuthUser, String)>, AppError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.query_row(
            "SELECT id, name, email, onboarding_completed, created_at, is_admin, password_hash
             FROM users WHERE id = ?1",
            params![user_id],
            |row| {
                Ok((
                    AuthUser {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        email: row.get(2)?,
                        onboarding_completed: row.get::<_, i64>(3)? != 0,
                        created_at: row.get(4)?,
                        is_admin: row.get::<_, i64>(5)? != 0,
                    },
                    row.get::<_, String>(6)?,
                ))
            },
        )
        .optional()
        .map_err(db_err)
    }

    pub fn list_users(&self) -> Result<Vec<AdminUser>, AppError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let now = now_ts();
        let mut stmt = conn
            .prepare(
                "SELECT
                    u.id,
                    u.name,
                    u.email,
                    u.onboarding_completed,
                    u.created_at,
                    u.is_admin,
                    (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?1),
                    (SELECT COUNT(*) FROM user_liked_tracks l WHERE l.user_id = u.id),
                    (SELECT COUNT(*) FROM playlists p WHERE p.user_id = u.id),
                    (SELECT COUNT(*) FROM play_history h WHERE h.user_id = u.id)
                 FROM users u
                 ORDER BY u.created_at",
            )
            .map_err(db_err)?;
        stmt.query_map(params![now], |row| {
            Ok(AdminUser {
                id: row.get(0)?,
                name: row.get(1)?,
                email: row.get(2)?,
                onboarding_completed: row.get::<_, i64>(3)? != 0,
                created_at: row.get(4)?,
                is_admin: row.get::<_, i64>(5)? != 0,
                active_sessions: row.get(6)?,
                liked_count: row.get(7)?,
                playlist_count: row.get(8)?,
                play_count: row.get(9)?,
            })
        })
        .map_err(db_err)?
        .collect::<Result<_, _>>()
        .map_err(db_err)
    }

    pub fn update_user(
        &self,
        user_id: &str,
        name: Option<&str>,
        email: Option<&str>,
        is_admin: Option<bool>,
    ) -> Result<Option<AuthUser>, AppError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let existing: Option<AuthUser> = conn
            .query_row(
                "SELECT id, name, email, onboarding_completed, created_at, is_admin
                 FROM users WHERE id = ?1",
                params![user_id],
                |row| {
                    Ok(AuthUser {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        email: row.get(2)?,
                        onboarding_completed: row.get::<_, i64>(3)? != 0,
                        created_at: row.get(4)?,
                        is_admin: row.get::<_, i64>(5)? != 0,
                    })
                },
            )
            .optional()
            .map_err(db_err)?;
        let Some(mut user) = existing else {
            return Ok(None);
        };
        if let Some(n) = name {
            user.name = n.trim().to_string();
        }
        if let Some(e) = email {
            let norm = e.trim().to_lowercase();
            let dup: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM users WHERE email = ?1 AND id != ?2",
                    params![norm, user_id],
                    |r| r.get(0),
                )
                .map_err(db_err)?;
            if dup > 0 {
                return Err(AppError::BadRequest(
                    "An account with this email already exists".into(),
                ));
            }
            user.email = norm;
        }
        if let Some(flag) = is_admin {
            if !flag && user.is_admin {
                let admins: i64 = conn
                    .query_row("SELECT COUNT(*) FROM users WHERE is_admin = 1", [], |r| {
                        r.get(0)
                    })
                    .map_err(db_err)?;
                if admins <= 1 {
                    return Err(AppError::BadRequest(
                        "Cannot remove admin role from the last admin".into(),
                    ));
                }
            }
            user.is_admin = flag;
        }
        conn.execute(
            "UPDATE users SET name = ?1, email = ?2, is_admin = ?3 WHERE id = ?4",
            params![user.name, user.email, user.is_admin, user_id],
        )
        .map_err(db_err)?;
        Ok(Some(user))
    }

    pub fn revoke_user_sessions(&self, user_id: &str) -> Result<usize, AppError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let deleted = conn
            .execute("DELETE FROM sessions WHERE user_id = ?1", params![user_id])
            .map_err(db_err)?;
        Ok(deleted)
    }

    pub fn admin_stats(&self) -> Result<AdminDbStats, AppError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let now = now_ts();
        let users_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))
            .map_err(db_err)?;
        let admin_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM users WHERE is_admin = 1", [], |r| {
                r.get(0)
            })
            .map_err(db_err)?;
        let active_sessions: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sessions WHERE expires_at > ?1",
                params![now],
                |r| r.get(0),
            )
            .map_err(db_err)?;
        let total_likes: i64 = conn
            .query_row("SELECT COUNT(*) FROM user_liked_tracks", [], |r| r.get(0))
            .map_err(db_err)?;
        let total_playlists: i64 = conn
            .query_row("SELECT COUNT(*) FROM playlists", [], |r| r.get(0))
            .map_err(db_err)?;
        let total_plays: i64 = conn
            .query_row("SELECT COUNT(*) FROM play_history", [], |r| r.get(0))
            .map_err(db_err)?;
        let total_notes: i64 = conn
            .query_row("SELECT COUNT(*) FROM song_notes", [], |r| r.get(0))
            .map_err(db_err)?;
        Ok(AdminDbStats {
            users_count,
            admin_count,
            active_sessions,
            total_likes,
            total_playlists,
            total_plays,
            total_notes,
        })
    }

    /// Deletes an account with its library, history and sessions. Returns false if it didn't exist.
    pub fn delete_user(&self, user_id: &str) -> Result<bool, AppError> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let tx = conn.transaction().map_err(db_err)?;
        for table in [
            "user_liked_tracks",
            "playlists",
            "saved_albums",
            "saved_artists",
            "play_history",
            "song_notes",
            "sessions",
        ] {
            tx.execute(&format!("DELETE FROM {table} WHERE user_id = ?1"), params![user_id])
                .map_err(db_err)?;
        }
        let deleted = tx
            .execute("DELETE FROM users WHERE id = ?1", params![user_id])
            .map_err(db_err)?;
        tx.commit().map_err(db_err)?;
        Ok(deleted > 0)
    }

    /// Sets a new password and signs the account out everywhere. Returns false if it didn't exist.
    pub fn set_password(&self, user_id: &str, password_hash: &str) -> Result<bool, AppError> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let tx = conn.transaction().map_err(db_err)?;
        let updated = tx
            .execute(
                "UPDATE users SET password_hash = ?1 WHERE id = ?2",
                params![password_hash, user_id],
            )
            .map_err(db_err)?;
        tx.execute("DELETE FROM sessions WHERE user_id = ?1", params![user_id])
            .map_err(db_err)?;
        tx.commit().map_err(db_err)?;
        Ok(updated > 0)
    }

    pub fn delete_session(&self, token: &str) -> Result<(), AppError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.execute("DELETE FROM sessions WHERE token = ?1", params![token])
            .map_err(db_err)?;
        Ok(())
    }

    pub fn complete_onboarding(&self, user_id: &str) -> Result<(), AppError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.execute(
            "UPDATE users SET onboarding_completed = 1 WHERE id = ?1",
            params![user_id],
        )
        .map_err(db_err)?;
        Ok(())
    }

    /// YouTube video previously matched for a song, so later plays skip the search.
    pub fn get_track_match(&self, key: &str) -> Result<Option<String>, AppError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.query_row(
            "SELECT video_id FROM track_matches WHERE match_key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_err)
    }

    pub fn save_track_match(&self, key: &str, video_id: &str) -> Result<(), AppError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.execute(
            "INSERT INTO track_matches (match_key, video_id) VALUES (?1, ?2)
             ON CONFLICT(match_key) DO UPDATE SET video_id = excluded.video_id",
            params![key, video_id],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn get_cached_artwork(&self, key: &str) -> Result<Option<String>, AppError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.query_row(
            "SELECT cover_url FROM artwork_cache WHERE track_key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_err)
    }

    pub fn save_cached_artwork(&self, key: &str, cover_url: &str) -> Result<(), AppError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.execute(
            "INSERT INTO artwork_cache (track_key, cover_url) VALUES (?1, ?2)
             ON CONFLICT(track_key) DO UPDATE SET cover_url = excluded.cover_url",
            params![key, cover_url],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn get_snapshot(&self, user_id: &str) -> Result<LibrarySnapshot, AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;

        let display_name: String = conn
            .query_row(
                "SELECT name FROM users WHERE id = ?1",
                params![user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_err)?
            .or_else(|| {
                conn.query_row(
                    "SELECT value FROM settings WHERE key = 'display_name'",
                    [],
                    |row| row.get(0),
                )
                .optional()
                .ok()
                .flatten()
            })
            .unwrap_or_else(|| "Cyril".to_string());

        let mut stmt = conn
            .prepare("SELECT track_json FROM user_liked_tracks WHERE user_id = ?1 ORDER BY liked_at DESC")
            .map_err(db_err)?;
        let liked_tracks: Vec<Track> = stmt
            .query_map(params![user_id], |row| row.get::<_, String>(0))
            .map_err(db_err)?
            .filter_map(|r| r.ok())
            .filter_map(|json| serde_json::from_str::<Track>(&json).ok())
            .collect();

        let mut stmt = conn
            .prepare(
                "SELECT p.id, p.title, p.subtitle, p.description, p.cover_url, p.source, p.external_url, p.pinned, p.created_at,
                        (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) AS track_count
                 FROM playlists p
                 WHERE p.user_id = ?1
                 ORDER BY p.pinned DESC, p.created_at DESC",
            )
            .map_err(db_err)?;
        let playlists: Vec<PlaylistSummary> = stmt
            .query_map(params![user_id], |row| {
                Ok(PlaylistSummary {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    subtitle: row.get(2)?,
                    description: row.get(3)?,
                    cover_url: row.get(4)?,
                    source: row.get(5)?,
                    external_url: row.get(6)?,
                    pinned: row.get::<_, i64>(7)? != 0,
                    created_at: row.get(8)?,
                    track_count: row.get::<_, i64>(9)? as usize,
                })
            })
            .map_err(db_err)?
            .filter_map(|r| r.ok())
            .collect();

        let mut stmt = conn
            .prepare(
                "SELECT id, title, artist, cover_url, source, external_url, tracks_json, saved_at
                 FROM saved_albums
                 WHERE user_id = ?1
                 ORDER BY saved_at DESC",
            )
            .map_err(db_err)?;
        let saved_albums: Vec<SavedAlbum> = stmt
            .query_map(params![user_id], |row| {
                let tracks_json: String = row.get(6)?;
                let track_count = serde_json::from_str::<Vec<Track>>(&tracks_json)
                    .map(|v| v.len())
                    .unwrap_or(0);
                Ok(SavedAlbum {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    artist: row.get(2)?,
                    cover_url: row.get(3)?,
                    source: row.get(4)?,
                    external_url: row.get(5)?,
                    track_count,
                    saved_at: row.get(7)?,
                })
            })
            .map_err(db_err)?
            .filter_map(|r| r.ok())
            .collect();

        let mut stmt = conn
            .prepare(
                "SELECT id, name, image_url, source, saved_at
                 FROM saved_artists
                 WHERE user_id = ?1
                 ORDER BY saved_at DESC",
            )
            .map_err(db_err)?;
        let saved_artists: Vec<SavedArtist> = stmt
            .query_map(params![user_id], |row| {
                Ok(SavedArtist {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    image_url: row.get(2)?,
                    source: row.get(3)?,
                    saved_at: row.get(4)?,
                })
            })
            .map_err(db_err)?
            .filter_map(|r| r.ok())
            .collect();

        let mut stmt = conn
            .prepare(
                "SELECT track_id, track_json FROM play_history WHERE user_id = ?1 ORDER BY played_at DESC, id DESC LIMIT 120",
            )
            .map_err(db_err)?;
        let mut seen = std::collections::HashSet::new();
        let mut recently_played = Vec::new();
        let rows = stmt
            .query_map(params![user_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(db_err)?;
        for row in rows.flatten() {
            if seen.insert(row.0)
                && let Ok(track) = serde_json::from_str::<Track>(&row.1)
            {
                recently_played.push(track);
                if recently_played.len() >= 24 {
                    break;
                }
            }
        }

        Ok(LibrarySnapshot {
            settings: UserSettings { display_name },
            liked_tracks,
            playlists,
            saved_albums,
            saved_artists,
            recently_played,
        })
    }

    pub fn update_display_name(&self, user_id: &str, display_name: &str) -> Result<UserSettings, AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let trimmed = display_name.trim();
        let _ = conn.execute(
            "UPDATE users SET name = ?1 WHERE id = ?2",
            params![trimmed, user_id],
        );
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('display_name', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![trimmed],
        )
        .map_err(db_err)?;
        Ok(UserSettings {
            display_name: trimmed.to_string(),
        })
    }

    pub fn like_track(&self, user_id: &str, track: &Track) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let json = serde_json::to_string(track).map_err(db_err)?;
        conn.execute(
            "INSERT INTO user_liked_tracks (user_id, track_id, track_json, liked_at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(user_id, track_id) DO UPDATE SET track_json = excluded.track_json, liked_at = excluded.liked_at",
            params![user_id, track.id, json, now_ts()],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn like_tracks_bulk(&self, user_id: &str, items: &[(Track, Option<i64>)]) -> Result<usize, AppError> {
        let mut conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let tx = conn.transaction().map_err(db_err)?;
        let base_ts = now_ts();
        let total = items.len();
        for (idx, (track, added_ts)) in items.iter().enumerate() {
            let json = serde_json::to_string(track).map_err(db_err)?;
            let ts = added_ts.unwrap_or(base_ts - idx as i64);
            tx.execute(
                "INSERT INTO user_liked_tracks (user_id, track_id, track_json, liked_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(user_id, track_id) DO UPDATE SET track_json = excluded.track_json, liked_at = excluded.liked_at",
                params![user_id, track.id, json, ts],
            )
            .map_err(db_err)?;
        }
        tx.commit().map_err(db_err)?;
        Ok(total)
    }

    pub fn unlike_track(&self, user_id: &str, track_id: &str) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.execute(
            "DELETE FROM user_liked_tracks WHERE user_id = ?1 AND track_id = ?2",
            params![user_id, track_id],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn create_playlist(&self, user_id: &str, input: CreatePlaylistInput) -> Result<PlaylistDetail, AppError> {
        let mut conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let id = Uuid::new_v4().to_string();
        let created_at = now_ts();
        let tracks = input.tracks.unwrap_or_default();
        let cover_url = input
            .cover_url
            .filter(|s| !s.trim().is_empty())
            .or_else(|| tracks.first().and_then(|t| t.cover_url.clone()));
        let source = input.source.unwrap_or_else(|| "local".to_string());
        let title = input.title.trim().to_string();
        if title.is_empty() {
            return Err(AppError::BadRequest("Playlist title cannot be empty".into()));
        }

        let tx = conn.transaction().map_err(db_err)?;
        tx.execute(
            "INSERT INTO playlists (id, user_id, title, subtitle, description, cover_url, source, external_url, pinned, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9)",
            params![
                id,
                user_id,
                title,
                input.subtitle,
                input.description,
                cover_url,
                source,
                input.external_url,
                created_at
            ],
        )
        .map_err(db_err)?;

        for (idx, track) in tracks.iter().enumerate() {
            let json = serde_json::to_string(track).map_err(db_err)?;
            tx.execute(
                "INSERT INTO playlist_tracks (playlist_id, position, track_id, track_json) VALUES (?1, ?2, ?3, ?4)",
                params![id, idx as i64, track.id, json],
            )
            .map_err(db_err)?;
        }
        tx.commit().map_err(db_err)?;

        Ok(PlaylistDetail {
            id,
            title,
            subtitle: input.subtitle,
            description: input.description,
            cover_url,
            source,
            external_url: input.external_url,
            pinned: false,
            created_at,
            tracks,
        })
    }

    pub fn get_playlist(&self, id: &str) -> Result<PlaylistDetail, AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let row = conn
            .query_row(
                "SELECT id, title, subtitle, description, cover_url, source, external_url, pinned, created_at
                 FROM playlists WHERE id = ?1",
                params![id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<String>>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, Option<String>>(6)?,
                        row.get::<_, i64>(7)? != 0,
                        row.get::<_, i64>(8)?,
                    ))
                },
            )
            .optional()
            .map_err(db_err)?
            .ok_or_else(|| AppError::NotFound("Playlist not found".into()))?;

        let mut stmt = conn
            .prepare("SELECT track_json FROM playlist_tracks WHERE playlist_id = ?1 ORDER BY position ASC")
            .map_err(db_err)?;
        let tracks: Vec<Track> = stmt
            .query_map(params![id], |r| r.get::<_, String>(0))
            .map_err(db_err)?
            .filter_map(|r| r.ok())
            .filter_map(|j| serde_json::from_str::<Track>(&j).ok())
            .collect();

        Ok(PlaylistDetail {
            id: row.0,
            title: row.1,
            subtitle: row.2,
            description: row.3,
            cover_url: row.4,
            source: row.5,
            external_url: row.6,
            pinned: row.7,
            created_at: row.8,
            tracks,
        })
    }

    pub fn delete_playlist(&self, id: &str) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.execute("DELETE FROM playlists WHERE id = ?1", params![id])
            .map_err(db_err)?;
        Ok(())
    }

    pub fn toggle_pin_playlist(&self, id: &str) -> Result<bool, AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let current: i64 = conn
            .query_row("SELECT pinned FROM playlists WHERE id = ?1", params![id], |r| r.get(0))
            .optional()
            .map_err(db_err)?
            .ok_or_else(|| AppError::NotFound("Playlist not found".into()))?;
        let next = if current == 0 { 1 } else { 0 };
        conn.execute("UPDATE playlists SET pinned = ?1 WHERE id = ?2", params![next, id])
            .map_err(db_err)?;
        Ok(next != 0)
    }

    pub fn add_track_to_playlist(&self, playlist_id: &str, track: &Track) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let exists: bool = conn
            .query_row("SELECT 1 FROM playlists WHERE id = ?1", params![playlist_id], |_| Ok(true))
            .optional()
            .map_err(db_err)?
            .unwrap_or(false);
        if !exists {
            return Err(AppError::NotFound("Playlist not found".into()));
        }

        let max_pos: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(position), -1) FROM playlist_tracks WHERE playlist_id = ?1",
                params![playlist_id],
                |r| r.get(0),
            )
            .map_err(db_err)?;

        let json = serde_json::to_string(track).map_err(db_err)?;
        conn.execute(
            "INSERT INTO playlist_tracks (playlist_id, position, track_id, track_json) VALUES (?1, ?2, ?3, ?4)",
            params![playlist_id, max_pos + 1, track.id, json],
        )
        .map_err(db_err)?;

        if let Some(cover) = &track.cover_url {
            conn.execute(
                "UPDATE playlists SET cover_url = ?1 WHERE id = ?2 AND (cover_url IS NULL OR cover_url = '')",
                params![cover, playlist_id],
            )
            .map_err(db_err)?;
        }

        Ok(())
    }

    pub fn remove_track_from_playlist(&self, playlist_id: &str, track_id: &str) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.execute(
            "DELETE FROM playlist_tracks WHERE playlist_id = ?1 AND track_id = ?2",
            params![playlist_id, track_id],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn save_album(&self, user_id: &str, input: SaveAlbumInput) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let tracks_json = serde_json::to_string(&input.tracks.unwrap_or_default()).map_err(db_err)?;
        let source = input.source.unwrap_or_else(|| "deezer".to_string());
        conn.execute(
            "INSERT INTO saved_albums (id, user_id, title, artist, cover_url, source, external_url, tracks_json, saved_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET
               user_id = excluded.user_id,
               title = excluded.title,
               artist = excluded.artist,
               cover_url = excluded.cover_url,
               tracks_json = excluded.tracks_json,
               saved_at = excluded.saved_at",
            params![
                input.id,
                user_id,
                input.title,
                input.artist,
                input.cover_url,
                source,
                input.external_url,
                tracks_json,
                now_ts()
            ],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn remove_album(&self, user_id: &str, id: &str) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.execute("DELETE FROM saved_albums WHERE user_id = ?1 AND id = ?2", params![user_id, id])
            .map_err(db_err)?;
        Ok(())
    }

    pub fn save_artist(&self, user_id: &str, input: SaveArtistInput) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let source = input.source.unwrap_or_else(|| "deezer".to_string());
        conn.execute(
            "INSERT INTO saved_artists (id, user_id, name, image_url, source, saved_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET
               user_id = excluded.user_id,
               name = excluded.name,
               image_url = excluded.image_url,
               saved_at = excluded.saved_at",
            params![input.id, user_id, input.name, input.image_url, source, now_ts()],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn remove_artist(&self, user_id: &str, id: &str) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.execute("DELETE FROM saved_artists WHERE user_id = ?1 AND id = ?2", params![user_id, id])
            .map_err(db_err)?;
        Ok(())
    }

    pub fn sync_code(&self) -> Result<Option<String>, AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.query_row("SELECT value FROM settings WHERE key = 'sync_code'", [], |r| r.get(0))
            .optional()
            .map_err(db_err)
    }

    /// Without a code this device also forgets what it last synced: it can go its own way, and
    /// syncing again later then joins both libraries instead of deleting anything.
    pub fn set_sync_code(&self, code: Option<&str>) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        match code {
            Some(code) => conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('sync_code', ?1)", params![code]),
            None => conn
                .execute("DELETE FROM settings WHERE key = 'sync_code'", [])
                .and_then(|_| conn.execute("DELETE FROM sync_base", [])),
        }
        .map_err(db_err)?;
        Ok(())
    }

    /// Replaces the library with what `merge` makes of it, in one step, so nothing the person does
    /// meanwhile is lost. Returns the new library and whether it differs.
    pub fn sync_library(
        &self,
        user_id: &str,
        merge: impl FnOnce(&Value) -> Value,
    ) -> Result<(Value, bool), AppError> {
        let mut conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let tx = conn.transaction().map_err(db_err)?;
        let before = export_library(&tx, user_id)?;
        import_library(&tx, user_id, &before, &merge(&before))?;
        let after = export_library(&tx, user_id)?;
        tx.commit().map_err(db_err)?;
        let changed = before != after;
        Ok((after, changed))
    }

    /// The version and content the sync server held after the last sync with this address.
    pub fn sync_base(&self, id: &str) -> Result<Option<(String, Value)>, AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let row = conn
            .query_row("SELECT tag, doc FROM sync_base WHERE id = ?1", params![id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .optional()
            .map_err(db_err)?;
        Ok(row.and_then(|(tag, doc)| Some((tag, serde_json::from_str(&doc).ok()?))))
    }

    pub fn set_sync_base(&self, id: &str, tag: &str, doc: &Value) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.execute(
            "INSERT OR REPLACE INTO sync_base (id, tag, doc) SELECT ?1, ?2, ?3
             WHERE NOT EXISTS (SELECT 1 FROM sync_base WHERE id = ?1 AND tag = ?2)",
            params![id, tag, doc.to_string()],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn record_play(&self, user_id: &str, track: &Track) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let json = serde_json::to_string(track).map_err(db_err)?;
        conn.execute(
            "INSERT INTO play_history (user_id, track_id, track_json, played_at) VALUES (?1, ?2, ?3, ?4)",
            params![user_id, track.id, json, now_ts()],
        )
        .map_err(db_err)?;
        conn.execute(
            "DELETE FROM play_history WHERE user_id = ?1 AND id NOT IN (SELECT id FROM play_history WHERE user_id = ?1 ORDER BY id DESC LIMIT 500)",
            params![user_id],
        )
        .map_err(db_err)?;
        Ok(())
    }

    /// Notes everyone on this server left on a song, timed ones first in song order.
    pub fn list_song_notes(&self, song_key: &str, viewer_id: &str) -> Result<Vec<SongNote>, AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let mut stmt = conn
            .prepare(
                "SELECT n.id, COALESCE(u.name, 'Someone'), n.user_id = ?2, n.at_sec, n.body, n.created_at
                 FROM song_notes n LEFT JOIN users u ON u.id = n.user_id
                 WHERE n.song_key = ?1
                 ORDER BY n.at_sec IS NULL, n.at_sec, n.created_at",
            )
            .map_err(db_err)?;
        let rows = stmt
            .query_map(params![song_key, viewer_id], |r| {
                Ok(SongNote {
                    id: r.get(0)?,
                    author: r.get(1)?,
                    mine: r.get(2)?,
                    at_sec: r.get(3)?,
                    body: r.get(4)?,
                    created_at: r.get(5)?,
                })
            })
            .map_err(db_err)?;
        rows.collect::<Result<_, _>>().map_err(db_err)
    }

    pub fn add_song_note(&self, song_key: &str, user_id: &str, at_sec: Option<u32>, body: &str) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.execute(
            "INSERT INTO song_notes (id, song_key, user_id, at_sec, body, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![Uuid::new_v4().to_string(), song_key, user_id, at_sec, body, now_ts()],
        )
        .map_err(db_err)?;
        Ok(())
    }

    /// Deletes a note only if `user_id` wrote it; returns whether one was deleted.
    pub fn delete_song_note(&self, id: &str, user_id: &str) -> Result<bool, AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let n = conn
            .execute("DELETE FROM song_notes WHERE id = ?1 AND user_id = ?2", params![id, user_id])
            .map_err(db_err)?;
        Ok(n > 0)
    }

    /// Computes the user's weighted artist affinity & known track set from plays, likes, playlists, and followed artists.
    pub fn compute_taste_profile(&self, user_id: &str) -> Result<TasteProfile, AppError> {
        use std::collections::{HashMap, HashSet};

        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;

        let mut scores: HashMap<String, (String, f64)> = HashMap::new();
        let mut known_titles: HashSet<String> = HashSet::new();
        let mut add_artist = |raw: &str, weight: f64| {
            for part in raw.split([',', '&', ';']) {
                let name = part.trim();
                if name.len() < 2 {
                    continue;
                }
                let key = name.to_lowercase();
                let entry = scores.entry(key).or_insert_with(|| (name.to_string(), 0.0));
                entry.1 += weight;
            }
        };

        // 1. Recent play history (strongest recency signal)
        {
            let mut stmt = conn
                .prepare("SELECT track_json FROM play_history WHERE user_id = ?1 ORDER BY id DESC LIMIT 120")
                .map_err(db_err)?;
            let rows = stmt
                .query_map(params![user_id], |row| row.get::<_, String>(0))
                .map_err(db_err)?;
            for (i, raw) in rows.flatten().enumerate() {
                if let Ok(t) = serde_json::from_str::<Track>(&raw) {
                    let recency = if i < 20 { 3.5 } else { 1.8 };
                    add_artist(&t.artist, recency);
                    known_titles.insert(format!(
                        "{}::{}",
                        t.artist.to_lowercase(),
                        t.title.to_lowercase()
                    ));
                }
            }
        }

        // 2. Liked tracks
        {
            let mut stmt = conn
                .prepare("SELECT track_json FROM user_liked_tracks WHERE user_id = ?1 ORDER BY liked_at DESC LIMIT 600")
                .map_err(db_err)?;
            let rows = stmt
                .query_map(params![user_id], |row| row.get::<_, String>(0))
                .map_err(db_err)?;
            for raw in rows.flatten() {
                if let Ok(t) = serde_json::from_str::<Track>(&raw) {
                    add_artist(&t.artist, 1.5);
                    known_titles.insert(format!(
                        "{}::{}",
                        t.artist.to_lowercase(),
                        t.title.to_lowercase()
                    ));
                }
            }
        }

        // 3. Saved / followed artists
        {
            let mut stmt = conn
                .prepare("SELECT name FROM saved_artists WHERE user_id = ?1")
                .map_err(db_err)?;
            let rows = stmt
                .query_map(params![user_id], |row| row.get::<_, String>(0))
                .map_err(db_err)?;
            for name in rows.flatten() {
                add_artist(&name, 4.5);
            }
        }

        // 4. Playlist tracks
        {
            let mut stmt = conn
                .prepare(
                    "SELECT pt.track_json FROM playlist_tracks pt
                     JOIN playlists p ON p.id = pt.playlist_id
                     WHERE p.user_id = ?1 LIMIT 400",
                )
                .map_err(db_err)?;
            let rows = stmt
                .query_map(params![user_id], |row| row.get::<_, String>(0))
                .map_err(db_err)?;
            for raw in rows.flatten() {
                if let Ok(t) = serde_json::from_str::<Track>(&raw) {
                    add_artist(&t.artist, 1.0);
                }
            }
        }

        let mut ranked: Vec<(String, f64)> = scores.into_values().collect();
        ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

        let top_artists: Vec<String> = ranked.into_iter().take(24).map(|(n, _)| n).collect();

        Ok(TasteProfile {
            top_artists,
            known_titles,
        })
    }
}

#[derive(Clone, Debug)]
pub struct TasteProfile {
    pub top_artists: Vec<String>,
    pub known_titles: std::collections::HashSet<String>,
}

/// The parts of a library that sync, by id. Play history stays on its device.
fn export_library(conn: &Connection, user_id: &str) -> Result<Value, AppError> {
    let section = |sql: &str| -> Result<Map<String, Value>, AppError> {
        let mut stmt = conn.prepare(sql).map_err(db_err)?;
        let rows = stmt
            .query_map(params![user_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(db_err)?;
        rows.map(|row| {
            let (id, json) = row.map_err(db_err)?;
            Ok((id, serde_json::from_str(&json).map_err(db_err)?))
        })
        .collect()
    };
    Ok(json!({
        "likes": section(
            "SELECT track_id, json_object('track', json(track_json), 'at', liked_at)
             FROM user_liked_tracks WHERE user_id = ?1",
        )?,
        "playlists": section(
            "SELECT id, json_object('title', title, 'subtitle', subtitle, 'description', description,
                    'cover_url', cover_url, 'source', source, 'external_url', external_url,
                    'pinned', pinned, 'created_at', created_at,
                    'tracks', (SELECT json_group_array(json(track_json) ORDER BY position)
                               FROM playlist_tracks WHERE playlist_id = p.id))
             FROM playlists p WHERE user_id = ?1",
        )?,
        "albums": section(
            "SELECT id, json_object('title', title, 'artist', artist, 'cover_url', cover_url, 'source', source,
                    'external_url', external_url, 'saved_at', saved_at, 'tracks', json(tracks_json))
             FROM saved_albums WHERE user_id = ?1",
        )?,
        "artists": section(
            "SELECT id, json_object('name', name, 'image_url', image_url, 'source', source, 'saved_at', saved_at)
             FROM saved_artists WHERE user_id = ?1",
        )?,
    }))
}

/// Writes what differs between two exports.
fn import_library(conn: &Connection, user_id: &str, before: &Value, after: &Value) -> Result<(), AppError> {
    let sections = [
        ("likes", "DELETE FROM user_liked_tracks WHERE track_id = ?1 AND user_id = ?2",
         "INSERT INTO user_liked_tracks (track_id, user_id, track_json, liked_at)
          VALUES (?1, ?2, ?3 ->> 'track', ?3 ->> 'at')"),
        // Its songs go with it.
        ("playlists", "DELETE FROM playlists WHERE id = ?1 AND user_id = ?2",
         "INSERT INTO playlists (id, user_id, title, subtitle, description, cover_url, source, external_url, pinned, created_at)
          VALUES (?1, ?2, ?3 ->> 'title', ?3 ->> 'subtitle', ?3 ->> 'description', ?3 ->> 'cover_url', ?3 ->> 'source',
                  ?3 ->> 'external_url', ?3 ->> 'pinned', ?3 ->> 'created_at')"),
        ("albums", "DELETE FROM saved_albums WHERE id = ?1 AND user_id = ?2",
         "INSERT INTO saved_albums (id, user_id, title, artist, cover_url, source, external_url, saved_at, tracks_json)
          VALUES (?1, ?2, ?3 ->> 'title', ?3 ->> 'artist', ?3 ->> 'cover_url', ?3 ->> 'source', ?3 ->> 'external_url',
                  ?3 ->> 'saved_at', ?3 ->> 'tracks')"),
        ("artists", "DELETE FROM saved_artists WHERE id = ?1 AND user_id = ?2",
         "INSERT INTO saved_artists (id, user_id, name, image_url, source, saved_at)
          VALUES (?1, ?2, ?3 ->> 'name', ?3 ->> 'image_url', ?3 ->> 'source', ?3 ->> 'saved_at')"),
    ];
    let none = Map::new();
    for (name, delete, insert) in sections {
        let [before, after] = [before, after].map(|l| l[name].as_object().unwrap_or(&none));
        for id in before.keys().filter(|id| before.get(*id) != after.get(*id)) {
            conn.execute(delete, params![id, user_id]).map_err(db_err)?;
        }
        for (id, item) in after.iter().filter(|(id, item)| before.get(*id) != Some(*item)) {
            conn.execute(insert, params![id, user_id, item.to_string()]).map_err(db_err)?;
            if name == "playlists" {
                conn.execute(
                    "INSERT INTO playlist_tracks (playlist_id, position, track_id, track_json)
                     SELECT ?1, key, value ->> 'id', value FROM json_each(?2, '$.tracks')",
                    params![id, item.to_string()],
                )
                .map_err(db_err)?;
            }
        }
    }
    Ok(())
}
