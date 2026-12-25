use std::{
    path::Path,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use uuid::Uuid;

use crate::{
    error::AppError,
    limits::{self, MAX_NAME},
    models::Track,
    secret,
};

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

/// What one account can keep. Far above any real library; it stops one account from filling
/// the disk or the memory of everyone's server.
const MAX_LIKES: i64 = 50_000;
const MAX_PLAYLISTS: i64 = 2_000;
const MAX_PLAYLIST_TRACKS: i64 = 200_000;
const MAX_ALBUMS: i64 = 10_000;
const MAX_ARTISTS: i64 = 10_000;
const MAX_ALBUM_TRACKS: usize = 1_000;
const MAX_NOTES: i64 = 5_000;
const MAX_NOTES_PER_SONG: i64 = 50;
/// Notes sent for one song.
const NOTES_SHOWN: i64 = 200;
/// Songs sent in one library answer, in bytes.
const MAX_SNAPSHOT: usize = 64 * 1024 * 1024;

const SESSION_SECS: i64 = 30 * 24 * 60 * 60;
/// How long a link to a song or cover works.
pub const MEDIA_SECS: i64 = 24 * 60 * 60;
/// Marks a stored session token as hashed. Older versions stored the token itself.
const HASHED: &str = "sha256:";

/// The form a token is stored in: a copy of the database signs nobody in.
fn stored(token: &str) -> String {
    format!("{HASHED}{}", secret::sha256(token.as_bytes()))
}

/// Songs whose video, and covers, are remembered.
const MAX_LOOKUPS: i64 = 100_000;

fn forget_oldest(conn: &Connection, table: &str) -> Result<(), AppError> {
    conn.execute(
        &format!("DELETE FROM {table} WHERE rowid <= (SELECT MAX(rowid) FROM {table}) - ?1"),
        params![MAX_LOOKUPS],
    )
    .map_err(db_err)?;
    Ok(())
}

/// Refuses what the caller just added (in a transaction) if it's more than one account can keep.
fn check_room(conn: &Connection, count: &str, user_id: &str, max: i64, what: &str) -> Result<(), AppError> {
    let n: i64 = conn.query_row(count, params![user_id], |r| r.get(0)).map_err(db_err)?;
    if n > max {
        return Err(AppError::BadRequest(format!("Your library is full: it holds up to {max} {what}")));
    }
    Ok(())
}

const COUNT_LIKES: &str = "SELECT COUNT(*) FROM user_liked_tracks WHERE user_id = ?1";
const COUNT_PLAYLISTS: &str = "SELECT COUNT(*) FROM playlists WHERE user_id = ?1";
const COUNT_PLAYLIST_TRACKS: &str = "SELECT COUNT(*) FROM playlist_tracks pt JOIN playlists p ON p.id = pt.playlist_id
     WHERE p.user_id = ?1";
const COUNT_ALBUMS: &str = "SELECT COUNT(*) FROM saved_albums WHERE user_id = ?1";
const COUNT_ARTISTS: &str = "SELECT COUNT(*) FROM saved_artists WHERE user_id = ?1";

/// How a name looks, so "Alice", "ALICE ", "A-lice" and "\u{0410}lice" (Cyrillic A) count as the same one.
fn name_key(name: &str) -> String {
    let normal = icu_normalizer::ComposingNormalizerBorrowed::new_nfkc().normalize(name).to_lowercase();
    let key: String = normal
        .chars()
        .filter(|c| c.is_alphanumeric())
        .map(|c| match c {
            '\u{430}' | '\u{3b1}' => 'a',
            '\u{435}' | '\u{3b5}' => 'e',
            '\u{43e}' | '\u{3bf}' => 'o',
            '\u{440}' | '\u{3c1}' => 'p',
            '\u{441}' => 'c',
            '\u{445}' | '\u{3c7}' => 'x',
            '\u{443}' | '\u{3c5}' => 'y',
            '\u{456}' | '\u{3b9}' => 'i',
            '\u{455}' => 's',
            '\u{458}' => 'j',
            '\u{43a}' | '\u{3ba}' => 'k',
            '\u{43c}' => 'm',
            '\u{442}' | '\u{3c4}' => 't',
            '\u{43d}' => 'h',
            '\u{432}' => 'b',
            c => c,
        })
        .collect();
    // Only symbols, such as an emoji: compare it as it is.
    if key.is_empty() { normal.split_whitespace().collect() } else { key }
}

/// Names sign notes, so nobody can take one that looks like someone else's.
fn check_name(conn: &Connection, name: &str, user_id: Option<&str>) -> Result<(), AppError> {
    if name.chars().count() < 2 {
        return Err(AppError::BadRequest("Name must be at least 2 characters".into()));
    }
    if name.chars().count() > MAX_NAME {
        return Err(AppError::BadRequest(format!("Name must be at most {MAX_NAME} characters")));
    }
    let key = name_key(name);
    // Control characters, and the invisible ones that turn text around or hide in it.
    let hidden = |c: char| {
        c.is_control()
            || matches!(c, '\u{ad}' | '\u{61c}' | '\u{200b}' | '\u{200e}'..='\u{200f}'
                | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
    };
    if key.is_empty() || name.chars().any(hidden) {
        return Err(AppError::BadRequest("That name has characters that can't be used".into()));
    }
    let mut stmt = conn.prepare("SELECT id, name FROM users").map_err(db_err)?;
    let taken = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(db_err)?
        .flatten()
        .any(|(id, other)| Some(id.as_str()) != user_id && name_key(&other) == key);
    if taken {
        return Err(AppError::BadRequest("Someone on this server already has that name".into()));
    }
    Ok(())
}

/// Only the account the server runs as may read this file or folder.
#[cfg(unix)]
fn owner_only(path: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    let Ok(meta) = std::fs::metadata(path) else { return };
    if meta.permissions().mode() & 0o777 != mode
        && let Err(e) = std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
    {
        tracing::warn!("Could not make {} private: {e}", path.display());
    }
}

/// The library file, and its folder if Grom makes it, are readable by their owner only.
fn prepare_file(path: &str) -> Result<(), AppError> {
    if path == ":memory:" {
        return Ok(());
    }
    let file = Path::new(path);
    let parent = file.parent().filter(|p| !p.as_os_str().is_empty());
    if let Some(parent) = parent.filter(|p| !p.exists()) {
        let mut dir = std::fs::DirBuilder::new();
        dir.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut dir, 0o700);
        dir.create(parent).map_err(db_err)?;
    }
    #[cfg(unix)]
    {
        // SQLite gives its -wal and -shm files the same permissions as the database.
        if !file.exists() {
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
            options.open(file).map(drop).or_else(|e| match e.kind() {
                std::io::ErrorKind::AlreadyExists => Ok(()),
                _ => Err(db_err(e)),
            })?;
        }
        for suffix in ["", "-wal", "-shm"] {
            owner_only(Path::new(&format!("{path}{suffix}")), 0o600);
        }
    }
    Ok(())
}

impl Database {
    /// The library of an app: nobody else uses its folder, so that is closed to others too.
    pub fn open_private(path: &str) -> Result<Self, AppError> {
        let db = Self::open(path)?;
        #[cfg(unix)]
        if let Some(parent) = Path::new(path).parent().filter(|p| !p.as_os_str().is_empty()) {
            owner_only(parent, 0o700);
        }
        Ok(db)
    }

    /// Runs database work away from the threads that answer requests.
    pub async fn run<T: Send + 'static>(
        &self,
        work: impl FnOnce(&Database) -> Result<T, AppError> + Send + 'static,
    ) -> Result<T, AppError> {
        let db = self.clone();
        tokio::task::spawn_blocking(move || work(&db))
            .await
            .map_err(|e| AppError::Internal(format!("Database work failed: {e}")))?
    }

    pub fn open(path: &str) -> Result<Self, AppError> {
        prepare_file(path)?;
        let mut conn = Connection::open(path).map_err(db_err)?;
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

            -- What goes into links to songs and covers instead of the sign-in itself.
            CREATE TABLE IF NOT EXISTS media_tokens (
                token TEXT PRIMARY KEY,
                session TEXT NOT NULL,
                expires_at INTEGER NOT NULL,
                FOREIGN KEY (session) REFERENCES sessions(token) ON DELETE CASCADE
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

        // Likes from before there were accounts wait under 'default' for the first account, which
        // takes them over. After that they are its own, and must not appear here again.
        conn.execute(
            "INSERT OR IGNORE INTO user_liked_tracks (user_id, track_id, track_json, liked_at)
             SELECT 'default', track_id, track_json, liked_at FROM liked_tracks
             WHERE NOT EXISTS (SELECT 1 FROM users)",
            [],
        )
        .map_err(db_err)?;
        conn.execute(
            "DELETE FROM user_liked_tracks WHERE user_id = 'default' AND EXISTS (SELECT 1 FROM users)",
            [],
        )
        .map_err(db_err)?;
        key_by_user(&mut conn)?;
        hash_sessions(&mut conn)?;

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
            return Err(already_set_up());
        }
        // The account of a library inside an app has no name until the person gives it one.
        if email != LOCAL_EMAIL {
            check_name(&conn, name.trim(), None)?;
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

    /// Signs an account in and returns its token, which is not stored: only its hash is.
    pub fn create_session(&self, user_id: &str) -> Result<String, AppError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let token = secret::hex(&secret::random::<32>().map_err(AppError::Internal)?);
        let now = now_ts();
        conn.execute("DELETE FROM sessions WHERE expires_at <= ?1", params![now]).map_err(db_err)?;
        conn.execute(
            "INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)",
            params![stored(&token), user_id, now, now + SESSION_SECS],
        )
        .map_err(db_err)?;
        Ok(token)
    }

    /// A token that only fetches songs and covers, for links, which end up in logs and histories.
    /// It stops working after a day and when `session_token` is signed out.
    pub fn create_media_token(&self, session_token: &str) -> Result<(String, i64), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let token = format!("m_{}", secret::hex(&secret::random::<32>().map_err(AppError::Internal)?));
        let session = stored(session_token);
        let (now, expires) = (now_ts(), now_ts() + MEDIA_SECS);
        conn.execute("DELETE FROM media_tokens WHERE expires_at <= ?1", params![now]).map_err(db_err)?;
        conn.execute(
            "INSERT INTO media_tokens (token, session, expires_at) VALUES (?1, ?2, ?3)",
            params![stored(&token), session, expires],
        )
        .map_err(db_err)?;
        conn.execute(
            "DELETE FROM media_tokens WHERE session = ?1 AND rowid NOT IN
               (SELECT rowid FROM media_tokens WHERE session = ?1 ORDER BY rowid DESC LIMIT 10)",
            params![session],
        )
        .map_err(db_err)?;
        Ok((token, expires))
    }

    pub fn get_user_by_media_token(&self, token: &str) -> Result<Option<AuthUser>, AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.query_row(
            "SELECT u.id, u.name, u.email, u.onboarding_completed, u.created_at, u.is_admin
             FROM media_tokens m
             JOIN sessions s ON s.token = m.session
             JOIN users u ON u.id = s.user_id
             WHERE m.token = ?1 AND m.expires_at > ?2 AND s.expires_at > ?2",
            params![stored(token), now_ts()],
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

    /// Signs in the one account of a library that lives inside the app, creating it on first use.
    /// Its email and password hash are not valid ones, so nobody can sign in to it with a form.
    pub fn local_session(&self) -> Result<String, AppError> {
        let user = match self.get_user_with_hash_by_email(LOCAL_EMAIL)? {
            Some((user, _)) => user,
            None => {
                let user = self.create_user("", LOCAL_EMAIL, "!", true)?;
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
            params![stored(token), now],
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
        // An account that keeps its name can still be edited, whatever that name is.
        if let Some(n) = name.map(str::trim).filter(|n| *n != user.name) {
            check_name(&conn, n, Some(user_id))?;
            user.name = n.to_string();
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
        conn.execute("DELETE FROM sessions WHERE token = ?1", params![stored(token)])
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

    /// Forgets which videos and covers belong to which songs. Returns how many of each.
    pub fn clear_lookups(&self) -> Result<(usize, usize), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let matches = conn.execute("DELETE FROM track_matches", []).map_err(db_err)?;
        let covers = conn.execute("DELETE FROM artwork_cache", []).map_err(db_err)?;
        Ok((matches, covers))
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
        forget_oldest(&conn, "track_matches")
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
        forget_oldest(&conn, "artwork_cache")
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
            .ok_or_else(|| AppError::Unauthorized("Sign in required".into()))?;

        let mut stmt = conn
            .prepare("SELECT track_json FROM user_liked_tracks WHERE user_id = ?1 ORDER BY liked_at DESC")
            .map_err(db_err)?;
        let liked_tracks: Vec<Track> = stmt
            .query_map(params![user_id], |row| row.get::<_, String>(0))
            .map_err(db_err)?
            .filter_map(|r| r.ok())
            .scan(0, |size, json| {
                *size += json.len();
                (*size <= MAX_SNAPSHOT).then_some(json)
            })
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
                "SELECT id, title, artist, cover_url, source, external_url, json_array_length(tracks_json), saved_at
                 FROM saved_albums
                 WHERE user_id = ?1
                 ORDER BY saved_at DESC",
            )
            .map_err(db_err)?;
        let saved_albums: Vec<SavedAlbum> = stmt
            .query_map(params![user_id], |row| {
                let track_count = row.get::<_, i64>(6)? as usize;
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
        let (email, name): (String, String) = conn
            .query_row("SELECT email, name FROM users WHERE id = ?1", params![user_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .map_err(db_err)?
            .ok_or_else(|| AppError::Unauthorized("Sign in required".into()))?;
        // The one account of a library inside an app may also go without a name.
        if trimmed != name && !(email == LOCAL_EMAIL && trimmed.is_empty()) {
            check_name(&conn, trimmed, Some(user_id))?;
        }
        conn.execute("UPDATE users SET name = ?1 WHERE id = ?2", params![trimmed, user_id])
            .map_err(db_err)?;
        Ok(UserSettings {
            display_name: trimmed.to_string(),
        })
    }

    pub fn like_track(&self, user_id: &str, track: &Track) -> Result<(), AppError> {
        let mut conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let tx = conn.transaction().map_err(db_err)?;
        let json = serde_json::to_string(track).map_err(db_err)?;
        tx.execute(
            "INSERT INTO user_liked_tracks (user_id, track_id, track_json, liked_at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(user_id, track_id) DO UPDATE SET track_json = excluded.track_json, liked_at = excluded.liked_at",
            params![user_id, track.id, json, now_ts()],
        )
        .map_err(db_err)?;
        check_room(&tx, COUNT_LIKES, user_id, MAX_LIKES, "liked songs")?;
        tx.commit().map_err(db_err)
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
        check_room(&tx, COUNT_LIKES, user_id, MAX_LIKES, "liked songs")?;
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
        check_room(&tx, COUNT_PLAYLISTS, user_id, MAX_PLAYLISTS, "playlists")?;
        check_room(&tx, COUNT_PLAYLIST_TRACKS, user_id, MAX_PLAYLIST_TRACKS, "songs in playlists")?;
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

    /// Playlists are private: somebody else's is as good as not there.
    pub fn get_playlist(&self, user_id: &str, id: &str) -> Result<PlaylistDetail, AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let row = conn
            .query_row(
                "SELECT id, title, subtitle, description, cover_url, source, external_url, pinned, created_at
                 FROM playlists WHERE id = ?1 AND user_id = ?2",
                params![id, user_id],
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

    pub fn delete_playlist(&self, user_id: &str, id: &str) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let n = conn
            .execute("DELETE FROM playlists WHERE id = ?1 AND user_id = ?2", params![id, user_id])
            .map_err(db_err)?;
        if n == 0 { Err(no_playlist()) } else { Ok(()) }
    }

    pub fn toggle_pin_playlist(&self, user_id: &str, id: &str) -> Result<bool, AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.query_row(
            "UPDATE playlists SET pinned = NOT pinned WHERE id = ?1 AND user_id = ?2 RETURNING pinned",
            params![id, user_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(db_err)?
        .ok_or_else(no_playlist)
    }

    pub fn add_track_to_playlist(&self, user_id: &str, playlist_id: &str, track: &Track) -> Result<(), AppError> {
        let mut conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let tx = conn.transaction().map_err(db_err)?;
        let json = serde_json::to_string(track).map_err(db_err)?;
        let added = tx
            .execute(
                "INSERT INTO playlist_tracks (playlist_id, position, track_id, track_json)
                 SELECT p.id, (SELECT COALESCE(MAX(position), -1) + 1 FROM playlist_tracks WHERE playlist_id = p.id), ?3, ?4
                 FROM playlists p WHERE p.id = ?1 AND p.user_id = ?2",
                params![playlist_id, user_id, track.id, json],
            )
            .map_err(db_err)?;
        if added == 0 {
            return Err(no_playlist());
        }
        check_room(&tx, COUNT_PLAYLIST_TRACKS, user_id, MAX_PLAYLIST_TRACKS, "songs in playlists")?;
        if let Some(cover) = &track.cover_url {
            tx.execute(
                "UPDATE playlists SET cover_url = ?1 WHERE id = ?2 AND (cover_url IS NULL OR cover_url = '')",
                params![cover, playlist_id],
            )
            .map_err(db_err)?;
        }
        tx.commit().map_err(db_err)
    }

    pub fn remove_track_from_playlist(&self, user_id: &str, playlist_id: &str, track_id: &str) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let mine: Option<i64> = conn
            .query_row("SELECT 1 FROM playlists WHERE id = ?1 AND user_id = ?2", params![playlist_id, user_id], |r| r.get(0))
            .optional()
            .map_err(db_err)?;
        mine.ok_or_else(no_playlist)?;
        conn.execute(
            "DELETE FROM playlist_tracks WHERE playlist_id = ?1 AND track_id = ?2",
            params![playlist_id, track_id],
        )
        .map_err(db_err)?;
        Ok(())
    }

    pub fn save_album(&self, user_id: &str, input: SaveAlbumInput) -> Result<(), AppError> {
        let mut conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let tx = conn.transaction().map_err(db_err)?;
        let tracks_json = serde_json::to_string(&input.tracks.unwrap_or_default()).map_err(db_err)?;
        let source = input.source.unwrap_or_else(|| "deezer".to_string());
        tx.execute(
            "INSERT INTO saved_albums (id, user_id, title, artist, cover_url, source, external_url, tracks_json, saved_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(user_id, id) DO UPDATE SET
               title = excluded.title,
               artist = excluded.artist,
               cover_url = excluded.cover_url,
               source = excluded.source,
               external_url = excluded.external_url,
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
        check_room(&tx, COUNT_ALBUMS, user_id, MAX_ALBUMS, "albums")?;
        tx.commit().map_err(db_err)
    }

    pub fn remove_album(&self, user_id: &str, id: &str) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        conn.execute("DELETE FROM saved_albums WHERE user_id = ?1 AND id = ?2", params![user_id, id])
            .map_err(db_err)?;
        Ok(())
    }

    pub fn save_artist(&self, user_id: &str, input: SaveArtistInput) -> Result<(), AppError> {
        let mut conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let tx = conn.transaction().map_err(db_err)?;
        let source = input.source.unwrap_or_else(|| "deezer".to_string());
        tx.execute(
            "INSERT INTO saved_artists (id, user_id, name, image_url, source, saved_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(user_id, id) DO UPDATE SET
               name = excluded.name,
               image_url = excluded.image_url,
               source = excluded.source,
               saved_at = excluded.saved_at",
            params![input.id, user_id, input.name, input.image_url, source, now_ts()],
        )
        .map_err(db_err)?;
        check_room(&tx, COUNT_ARTISTS, user_id, MAX_ARTISTS, "artists")?;
        tx.commit().map_err(db_err)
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
    pub fn set_sync_code(&self, code: Option<&str>, wanted: &dyn Fn() -> bool) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        if !wanted() {
            return Ok(());
        }
        match code {
            Some(code) => conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('sync_code', ?1)", params![code]),
            None => conn
                .execute("DELETE FROM settings WHERE key = 'sync_code'", [])
                .and_then(|_| conn.execute("DELETE FROM sync_base", [])),
        }
        .map_err(db_err)?;
        Ok(())
    }

    pub fn export(&self, user_id: &str) -> Result<Value, AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        export_library(&conn, user_id)
    }

    /// Turns the library from `before` into `after`, if it's still `before`: otherwise the person
    /// changed something meanwhile and nothing happens (`None`). `wanted` is asked at the last
    /// moment whether to go on. Returns the new library and whether it differs.
    pub fn replace_library(
        &self,
        user_id: &str,
        before: &Value,
        after: &Value,
        wanted: &dyn Fn() -> bool,
    ) -> Result<Option<(Value, bool)>, AppError> {
        let mut conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        let tx = conn.transaction().map_err(db_err)?;
        if !wanted() || export_library(&tx, user_id)? != *before {
            return Ok(None);
        }
        import_library(&tx, user_id, before, after)?;
        let now = export_library(&tx, user_id)?;
        tx.commit().map_err(db_err)?;
        let changed = *before != now;
        Ok(Some((now, changed)))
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

    /// Nothing is kept once `wanted` says no.
    pub fn set_sync_base(&self, id: &str, tag: &str, doc: &Value, wanted: &dyn Fn() -> bool) -> Result<(), AppError> {
        let conn = self.conn.lock().map_err(|_| AppError::Internal("DB lock poisoned".into()))?;
        if !wanted() {
            return Ok(());
        }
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
                "SELECT n.id, COALESCE(substr(u.name, 1, ?4), 'Someone'), n.user_id = ?2, n.at_sec, n.body, n.created_at
                 FROM (SELECT * FROM song_notes WHERE song_key = ?1 ORDER BY user_id = ?2 DESC, created_at DESC LIMIT ?3) n
                 LEFT JOIN users u ON u.id = n.user_id
                 ORDER BY n.at_sec IS NULL, n.at_sec, n.created_at",
            )
            .map_err(db_err)?;
        let rows = stmt
            .query_map(params![song_key, viewer_id, NOTES_SHOWN, MAX_NAME as i64], |r| {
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
        let (all, here): (i64, i64) = conn
            .query_row(
                "SELECT COUNT(*), COUNT(*) FILTER (WHERE song_key = ?2) FROM song_notes WHERE user_id = ?1",
                params![user_id, song_key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(db_err)?;
        if all >= MAX_NOTES || here >= MAX_NOTES_PER_SONG {
            return Err(AppError::BadRequest("You have too many notes here. Delete one first".into()));
        }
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
            for part in raw.split([',', '&', ';']).take(MAX_ARTIST_PARTS) {
                let name = part.trim();
                if name.len() < 2 || name.len() > MAX_ARTIST_BYTES {
                    continue;
                }
                let key = name.to_lowercase();
                if scores.len() >= MAX_TASTE && !scores.contains_key(&key) {
                    continue;
                }
                let entry = scores.entry(key).or_insert_with(|| (name.to_string(), 0.0));
                entry.1 += weight;
            }
        };

        // 1. Recent play history (strongest recency signal)
        {
            let mut stmt = conn
                .prepare("SELECT track_json FROM play_history WHERE user_id = ?1 AND length(track_json) < 20000 ORDER BY id DESC LIMIT 120")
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
                .prepare("SELECT track_json FROM user_liked_tracks WHERE user_id = ?1 AND length(track_json) < 20000 ORDER BY liked_at DESC LIMIT 600")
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
                .prepare("SELECT name FROM saved_artists WHERE user_id = ?1 ORDER BY saved_at DESC LIMIT 1000")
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
                     WHERE p.user_id = ?1 AND length(pt.track_json) < 20000 LIMIT 400",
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

/// Bounds on what one library can make the taste profile count.
const MAX_ARTIST_PARTS: usize = 8;
const MAX_ARTIST_BYTES: usize = 200;
const MAX_TASTE: usize = 5_000;

/// The one account of a library inside an app. No real email, so no form signs in to it.
const LOCAL_EMAIL: &str = "local";

pub fn already_set_up() -> AppError {
    AppError::Forbidden("This server is already set up. Ask its admin for an account.".into())
}

fn no_playlist() -> AppError {
    AppError::NotFound("Playlist not found".into())
}

/// Saved albums and artists used to have one row per id for the whole server, so saving one took it
/// away from whoever had it. Now each account has its own row.
fn key_by_user(conn: &mut Connection) -> Result<(), AppError> {
    for (table, columns, create) in [
        (
            "saved_albums",
            "id, user_id, title, artist, cover_url, source, external_url, tracks_json, saved_at",
            "CREATE TABLE saved_albums_new (
                id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                title TEXT NOT NULL,
                artist TEXT NOT NULL,
                cover_url TEXT,
                source TEXT NOT NULL DEFAULT 'deezer',
                external_url TEXT,
                tracks_json TEXT NOT NULL DEFAULT '[]',
                saved_at INTEGER NOT NULL,
                PRIMARY KEY (user_id, id)
            )",
        ),
        (
            "saved_artists",
            "id, user_id, name, image_url, source, saved_at",
            "CREATE TABLE saved_artists_new (
                id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                name TEXT NOT NULL,
                image_url TEXT,
                source TEXT NOT NULL DEFAULT 'deezer',
                saved_at INTEGER NOT NULL,
                PRIMARY KEY (user_id, id)
            )",
        ),
    ] {
        let done: bool = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info(?1) WHERE name = 'user_id' AND pk > 0",
                params![table],
                |r| r.get::<_, i64>(0).map(|n| n > 0),
            )
            .map_err(db_err)?;
        if done {
            continue;
        }
        let tx = conn.transaction().map_err(db_err)?;
        tx.execute_batch(&format!(
            "{create};
             INSERT INTO {table}_new ({columns}) SELECT {columns} FROM {table};
             DROP TABLE {table};
             ALTER TABLE {table}_new RENAME TO {table};"
        ))
        .map_err(db_err)?;
        tx.commit().map_err(db_err)?;
    }
    Ok(())
}

/// Replaces tokens that older versions stored as they are. People stay signed in.
fn hash_sessions(conn: &mut Connection) -> Result<(), AppError> {
    let plain: Vec<String> = conn
        .prepare("SELECT token FROM sessions WHERE substr(token, 1, ?1) != ?2")
        .and_then(|mut stmt| {
            stmt.query_map(params![HASHED.len() as i64, HASHED], |r| r.get(0))?.collect::<Result<_, _>>()
        })
        .map_err(db_err)?;
    if plain.is_empty() {
        return Ok(());
    }
    // Overwrite the old tokens in the file, instead of only marking their space as free.
    conn.execute_batch("PRAGMA secure_delete = ON;").map_err(db_err)?;
    let tx = conn.transaction().map_err(db_err)?;
    for token in plain {
        tx.execute("UPDATE sessions SET token = ?1 WHERE token = ?2", params![stored(&token), token])
            .map_err(db_err)?;
    }
    tx.commit().map_err(db_err)?;
    let _ = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
    conn.execute_batch("PRAGMA secure_delete = OFF;").map_err(db_err)
}

/// Makes what somebody saves fit to store.
impl CreatePlaylistInput {
    pub fn clean(&mut self) -> Result<(), AppError> {
        limits::cut_text(&mut self.title);
        limits::cut_option(&mut self.subtitle);
        if let Some(text) = &mut self.description {
            limits::cut(text, 2000);
        }
        if let Some(source) = &mut self.source {
            limits::cut(source, 32);
        }
        self.cover_url = limits::safe_cover(self.cover_url.take());
        self.external_url = limits::safe_link(self.external_url.take());
        self.tracks.iter_mut().flatten().try_for_each(limits::clean_track)
    }
}

impl SaveAlbumInput {
    pub fn clean(&mut self) -> Result<(), AppError> {
        limits::check_id(&self.id)?;
        limits::cut_text(&mut self.title);
        limits::cut_text(&mut self.artist);
        if let Some(source) = &mut self.source {
            limits::cut(source, 32);
        }
        self.cover_url = limits::safe_cover(self.cover_url.take());
        self.external_url = limits::safe_link(self.external_url.take());
        if let Some(tracks) = &mut self.tracks {
            tracks.truncate(MAX_ALBUM_TRACKS);
        }
        self.tracks.iter_mut().flatten().try_for_each(limits::clean_track)
    }
}

impl SaveArtistInput {
    pub fn clean(&mut self) -> Result<(), AppError> {
        limits::check_id(&self.id)?;
        limits::cut_text(&mut self.name);
        if let Some(source) = &mut self.source {
            limits::cut(source, 32);
        }
        self.image_url = limits::safe_cover(self.image_url.take());
        Ok(())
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
