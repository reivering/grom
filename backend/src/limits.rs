//! What one request, one person or one address may take up: sizes of what gets stored, and how
//! often slow or costly things may be asked for.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use tokio::sync::Semaphore;

use crate::{error::AppError, models::Track};

/// Titles, artists, albums and descriptions, in characters. Longer ones are cut.
const MAX_TEXT: usize = 500;
const MAX_ID: usize = 2048;
const MAX_URL: usize = 2048;
/// Names people see next to notes.
pub const MAX_NAME: usize = 80;
/// Artist, title or search text in a lookup.
pub const MAX_QUERY: usize = 300;

/// Where cover art comes from. Anything else could be a stranger's server that learns who looks.
const COVER_HOSTS: [&str; 7] = [
    "dzcdn.net",
    "api.deezer.com",
    "scdn.co",
    "spotifycdn.com",
    "ytimg.com",
    "googleusercontent.com",
    "ggpht.com",
];

pub fn cut(text: &mut String, max: usize) {
    if let Some((at, _)) = text.char_indices().nth(max) {
        text.truncate(at);
    }
}

pub fn cut_text(text: &mut String) {
    cut(text, MAX_TEXT);
}

pub fn cut_option(text: &mut Option<String>) {
    if let Some(text) = text {
        cut_text(text);
    }
}

pub fn check_id(id: &str) -> Result<(), AppError> {
    if id.is_empty() || id.len() > MAX_ID {
        return Err(AppError::BadRequest("Invalid id".into()));
    }
    Ok(())
}

/// For text that goes into a lookup elsewhere.
pub fn cut_query<const N: usize>(fields: [&mut String; N]) {
    for field in fields {
        cut(field, MAX_QUERY);
    }
}

pub fn is_youtube_id(id: &str) -> bool {
    id.len() == 11 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn is_spotify_id(id: &str) -> bool {
    id.len() == 22 && id.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// A cover only from a known artwork service, over https.
pub fn safe_cover(cover: Option<String>) -> Option<String> {
    cover.filter(|c| {
        c.len() <= MAX_URL
            && url::Url::parse(c).is_ok_and(|u| {
                let host = u.host_str().unwrap_or_default();
                u.scheme() == "https"
                    && u.port().is_none()
                    && u.username().is_empty()
                    && u.password().is_none()
                    && COVER_HOSTS.iter().any(|h| host == *h || host.strip_suffix(h).is_some_and(|s| s.ends_with('.')))
            })
    })
}

/// A web page, never `javascript:` and the like.
pub fn safe_link(link: Option<String>) -> Option<String> {
    link.filter(|l| {
        l.len() <= MAX_URL && url::Url::parse(l).is_ok_and(|u| matches!(u.scheme(), "https" | "http"))
    })
}

/// Makes a song from outside fit to store.
pub fn clean_track(track: &mut Track) -> Result<(), AppError> {
    check_id(&track.id)?;
    cut_text(&mut track.title);
    cut_text(&mut track.artist);
    cut_option(&mut track.album);
    cut(&mut track.source, 32);
    track.cover_url = safe_cover(track.cover_url.take());
    track.source_url = safe_link(track.source_url.take());
    track.youtube_id = track.youtube_id.take().filter(|id| is_youtube_id(id));
    track.spotify_id = track.spotify_id.take().filter(|id| is_spotify_id(id));
    Ok(())
}

/// Lets each key do something `burst` times at once, then once per `every`.
pub struct Limiter {
    burst: f64,
    every: Duration,
    keys: Mutex<HashMap<String, (f64, Instant)>>,
}

/// More keys than this at once and the ones idle longest are forgotten.
const MAX_KEYS: usize = 10_000;

impl Limiter {
    pub fn new(burst: u32, every: Duration) -> Self {
        Self { burst: burst.into(), every, keys: Mutex::default() }
    }

    fn left(&self, (left, at): (f64, Instant), now: Instant) -> f64 {
        (left + now.duration_since(at).as_secs_f64() / self.every.as_secs_f64()).min(self.burst)
    }

    /// Uses one up. `Err`: how long until there is another.
    pub fn take(&self, key: &str) -> Result<(), Duration> {
        let now = Instant::now();
        let mut keys = self.keys.lock().unwrap_or_else(|e| e.into_inner());
        let left = keys.get(key).map_or(self.burst, |k| self.left(*k, now));
        if left < 1.0 {
            return Err(self.every.mul_f64(1.0 - left));
        }
        if keys.len() >= MAX_KEYS && !keys.contains_key(key) {
            keys.retain(|_, k| self.left(*k, now) < self.burst);
            if keys.len() >= MAX_KEYS
                && let Some(oldest) = keys.iter().min_by_key(|(_, (_, at))| *at).map(|(k, _)| k.clone())
            {
                keys.remove(&oldest);
            }
        }
        keys.insert(key.to_string(), (left - 1.0, now));
        Ok(())
    }

    /// Gives one back: it turned out not to count.
    pub fn give_back(&self, key: &str) {
        let now = Instant::now();
        let mut keys = self.keys.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(k) = keys.get_mut(key) {
            *k = ((self.left(*k, now) + 1.0).min(self.burst), now);
        }
    }

    pub fn forget(&self, key: &str) {
        self.keys.lock().unwrap_or_else(|e| e.into_inner()).remove(key);
    }
}

pub fn too_many(what: &str, wait: Duration) -> AppError {
    let secs = wait.as_secs() + 1;
    let wait = if secs < 90 { format!("{secs} seconds") } else { format!("{} minutes", secs.div_ceil(60)) };
    AppError::TooManyRequests(format!("{what}. Try again in {wait}"))
}

/// One for the whole server.
pub struct Limits {
    /// Wrong passwords, by address and account together, by address, and by account.
    pub login_pair: Limiter,
    pub login_address: Limiter,
    pub login_account: Limiter,
    /// Hashing a password takes ~20 MB and a busy core.
    pub hashing: Arc<Semaphore>,
    /// YouTube searches: YouTube refuses them all for a while after about 100.
    pub searches: Limiter,
    pub all_searches: Limiter,
    /// Songs whose audio is looked up, by person: to play, and ahead of time.
    pub lookups: Limiter,
    pub warmups: Limiter,
    /// Pasted links that start yt-dlp, by person.
    pub links: Limiter,
    /// Fresh recommendations, by person.
    pub refreshes: Limiter,
    /// Whole-file downloads at the same time, by person and together.
    downloads: Arc<Mutex<HashMap<String, usize>>>,
    all_downloads: Arc<Semaphore>,
}

const MAX_DOWNLOADS: usize = 12;
const MAX_DOWNLOADS_EACH: usize = 4;

/// A download's place; dropping it lets the next one start.
pub struct Download {
    who: String,
    downloads: Arc<Mutex<HashMap<String, usize>>>,
    _room: tokio::sync::OwnedSemaphorePermit,
}

impl Limits {
    pub fn start_download(&self, who: &str) -> Result<Download, AppError> {
        let full = || AppError::TooManyRequests("Too many downloads at once. Try again soon".into());
        let mut downloads = self.downloads.lock().unwrap_or_else(|e| e.into_inner());
        let mine = downloads.get(who).copied().unwrap_or(0);
        if mine >= MAX_DOWNLOADS_EACH {
            return Err(full());
        }
        let room = self.all_downloads.clone().try_acquire_owned().map_err(|_| full())?;
        downloads.insert(who.to_string(), mine + 1);
        Ok(Download { who: who.to_string(), downloads: self.downloads.clone(), _room: room })
    }
}

impl Drop for Download {
    fn drop(&mut self) {
        let mut downloads = self.downloads.lock().unwrap_or_else(|e| e.into_inner());
        match downloads.get_mut(&self.who) {
            Some(n) if *n > 1 => *n -= 1,
            _ => drop(downloads.remove(&self.who)),
        }
    }
}

impl Default for Limits {
    fn default() -> Self {
        let secs = Duration::from_secs;
        Self {
            login_pair: Limiter::new(5, secs(180)),
            login_address: Limiter::new(20, secs(60)),
            login_account: Limiter::new(50, secs(300)),
            hashing: Arc::new(Semaphore::new(2)),
            searches: Limiter::new(40, secs(8)),
            all_searches: Limiter::new(60, secs(6)),
            lookups: Limiter::new(120, secs(1)),
            warmups: Limiter::new(240, secs(1)),
            links: Limiter::new(15, secs(10)),
            refreshes: Limiter::new(5, secs(60)),
            downloads: Arc::default(),
            all_downloads: Arc::new(Semaphore::new(MAX_DOWNLOADS)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn covers_come_from_artwork_services_only() {
        let ok = |u: &str| safe_cover(Some(u.into())).is_some();
        assert!(ok("https://cdn-images.dzcdn.net/images/cover/x/500x500.jpg"));
        assert!(ok("https://i.scdn.co/image/ab67"));
        for bad in [
            "http://i.scdn.co/image/ab67",
            "https://evil.example/x.jpg",
            "https://notscdn.co/x.jpg",
            "https://i.scdn.co.evil.example/x.jpg",
            "https://i.scdn.co@evil.example/x.jpg",
            "https://i.scdn.co:8443/x.jpg",
            "javascript:alert(1)",
            "grom://localhost/__signout",
            "/__signout",
        ] {
            assert!(!ok(bad), "{bad}");
        }
    }

    #[test]
    fn songs_are_made_to_fit() {
        let mut t: Track = serde_json::from_value(serde_json::json!({
            "id": "x", "title": "é".repeat(5000), "artist": "A", "source": "csv",
            "source_url": "javascript:alert(1)", "youtube_id": "--exec=x", "spotify_id": "../../x",
        }))
        .unwrap();
        clean_track(&mut t).unwrap();
        assert_eq!(t.title.chars().count(), MAX_TEXT);
        assert_eq!((t.source_url, t.youtube_id, t.spotify_id), (None, None, None));
        t.id = "x".repeat(MAX_ID + 1);
        assert!(check_id(&t.id).is_err());
    }

    #[test]
    fn one_person_cannot_take_all_downloads() {
        let limits = Limits::default();
        let mine: Vec<_> = (0..MAX_DOWNLOADS_EACH).map(|_| limits.start_download("a").unwrap()).collect();
        assert!(limits.start_download("a").is_err());
        assert!(limits.start_download("b").is_ok());
        drop(mine);
        assert!(limits.start_download("a").is_ok());
    }

    #[test]
    fn a_limit_runs_out_and_fills_up_again() {
        let l = Limiter::new(2, Duration::from_millis(40));
        assert!(l.take("a").is_ok() && l.take("a").is_ok());
        assert!(l.take("a").is_err());
        assert!(l.take("b").is_ok());
        std::thread::sleep(Duration::from_millis(60));
        assert!(l.take("a").is_ok());
        assert!(l.take("a").is_err());
        l.give_back("a");
        assert!(l.take("a").is_ok());
        l.forget("a");
        assert!(l.take("a").is_ok() && l.take("a").is_ok());
    }
}
