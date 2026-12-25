use serde_json::Value;
use std::{
    env,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
    sync::Semaphore,
};
use url::Url;

use crate::{
    error::AppError,
    limits::{is_youtube_id, too_many},
    models::{LinkResource, ResourceKind, Track},
    secret,
};

const TIMEOUT: Duration = Duration::from_secs(90);
/// How many run at once, and how long one waits for its turn.
const AT_ONCE: usize = 2;
const QUEUE: Duration = Duration::from_secs(20);
/// Songs taken from one playlist.
const MAX_ENTRIES: &str = "2000";
const MAX_OUTPUT: u64 = 32 * 1024 * 1024;

#[derive(Clone)]
pub struct YtDlpProvider {
    binary: String,
    running: Arc<Semaphore>,
}

/// The program to start, by its full path. A bare name is looked for in the absolute folders of
/// PATH only: not in the current folder or next to Grom, where a download could have put another.
fn find_program(name: &str) -> Option<PathBuf> {
    let given = Path::new(name);
    if given.components().count() > 1 {
        return given.canonicalize().ok();
    }
    let file = if cfg!(windows) && given.extension().is_none() { format!("{name}.exe") } else { name.to_string() };
    let real = |p: PathBuf| p.canonicalize().ok();
    let here = env::current_dir().ok().and_then(real);
    let own = env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)).and_then(real);
    env::split_paths(&env::var_os("PATH")?)
        .filter(|dir| dir.is_absolute())
        .filter_map(real)
        .filter(|dir| Some(dir) != here.as_ref() && Some(dir) != own.as_ref())
        .map(|dir| dir.join(&file))
        .find(|p| is_program(p))
}

#[cfg(unix)]
fn is_program(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_program(path: &Path) -> bool {
    path.is_file()
}

/// A YouTube address made anew from the ids in what somebody pasted, so what gets opened can only
/// be a video, a playlist or an album on YouTube, however the pasted text is read.
fn clean_url(input: &str) -> Option<String> {
    let url = Url::parse(input.trim()).ok()?;
    let plain = matches!(url.scheme(), "https" | "http")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none();
    let host = url.host_str()?;
    if !plain || !matches!(host, "youtube.com" | "www.youtube.com" | "m.youtube.com" | "music.youtube.com" | "youtu.be") {
        return None;
    }
    let is_id = |id: &str| {
        (2..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    };
    let query = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
    let path: Vec<&str> = url.path_segments()?.filter(|p| !p.is_empty()).collect();
    let video = match path[..] {
        [id] if host == "youtu.be" => Some(id.to_string()),
        ["shorts" | "live" | "embed" | "v", id] => Some(id.to_string()),
        _ => query("v"),
    }
    .filter(|id| is_youtube_id(id));
    let list = query("list").filter(|id| is_id(id));
    let base = if host == "music.youtube.com" { "https://music.youtube.com" } else { "https://www.youtube.com" };
    match (video, list, &path[..]) {
        (Some(v), Some(list), _) => Some(format!("{base}/watch?v={v}&list={list}")),
        (Some(v), None, _) => Some(format!("{base}/watch?v={v}")),
        (None, Some(list), _) => Some(format!("{base}/playlist?list={list}")),
        (None, None, ["browse", id]) if is_id(id) => Some(format!("{base}/browse/{id}")),
        _ => None,
    }
}

/// An empty folder of its own to run in, gone when done.
struct WorkDir(PathBuf);

impl WorkDir {
    fn new() -> Result<Self, AppError> {
        let name = secret::hex(&secret::random::<16>().map_err(AppError::Internal)?);
        let path = env::temp_dir().join(format!("grom-{name}"));
        #[allow(unused_mut)]
        let mut dir = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut dir, 0o700);
        dir.create(&path).map_err(|e| AppError::Internal(format!("Failed to make a working folder: {e}")))?;
        Ok(Self(path))
    }
}

impl Drop for WorkDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn read_up_to(from: Option<impl AsyncRead + Unpin>, max: u64) -> std::io::Result<Vec<u8>> {
    let mut out = Vec::new();
    if let Some(from) = from {
        from.take(max).read_to_end(&mut out).await?;
    }
    Ok(out)
}

impl YtDlpProvider {
    pub fn new(binary: String) -> Self {
        Self { binary, running: Arc::new(Semaphore::new(AT_ONCE)) }
    }

    pub fn is_youtube_url(input: &str) -> bool {
        Url::parse(input.trim()).is_ok_and(|url| {
            matches!(
                url.host_str(),
                Some("youtube.com" | "www.youtube.com" | "m.youtube.com" | "music.youtube.com" | "youtu.be")
            )
        })
    }

    /// What yt-dlp says about a link, as JSON.
    async fn ask(&self, url: &str) -> Result<Vec<u8>, AppError> {
        // What went wrong goes to the log: it can name files and addresses of this server.
        let failed = || AppError::Upstream("Could not open this YouTube link. Check that it's public".into());
        let _turn = tokio::time::timeout(QUEUE, self.running.acquire())
            .await
            .map_err(|_| too_many("Too many YouTube links at once", QUEUE))?
            .map_err(|e| AppError::Internal(e.to_string()))?;
        let program = find_program(&self.binary).ok_or_else(|| {
            AppError::Internal(
                "YouTube links need yt-dlp, which isn't on this device. Spotify links and search work without it.".into(),
            )
        })?;
        let dir = WorkDir::new()?;
        let mut child = Command::new(program)
            .args([
                "--ignore-config",
                "--use-extractors",
                "youtube.*",
                "--flat-playlist",
                "--playlist-end",
                MAX_ENTRIES,
                "--socket-timeout",
                "20",
                "--dump-single-json",
                "--no-warnings",
                "--quiet",
                "--",
                url,
            ])
            .current_dir(&dir.0)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| {
                tracing::warn!("yt-dlp didn't start: {e}");
                failed()
            })?;
        let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
        let work = async {
            let (out, err) = tokio::join!(read_up_to(stdout, MAX_OUTPUT), read_up_to(stderr, 64 * 1024));
            Ok::<_, std::io::Error>((out?, err?, child.wait().await?))
        };
        // Dropping the child, also when the person stops waiting, ends the program.
        let (out, err, status) = match tokio::time::timeout(TIMEOUT, work).await {
            Ok(Ok(done)) => done,
            Ok(Err(e)) => {
                tracing::warn!("yt-dlp: {e}");
                return Err(failed());
            }
            Err(_) => {
                tracing::warn!("yt-dlp took longer than {TIMEOUT:?}");
                return Err(failed());
            }
        };
        if !status.success() {
            let text: String = String::from_utf8_lossy(&err).chars().take(2000).collect();
            tracing::warn!("yt-dlp failed ({status}): {}", text.trim());
            return Err(failed());
        }
        Ok(out)
    }

    pub async fn resolve_youtube_url(&self, raw_url: &str) -> Result<LinkResource, AppError> {
        let url = clean_url(raw_url).ok_or_else(|| {
            AppError::BadRequest("Paste a link to a YouTube song, video, album or playlist".into())
        })?;
        let json: Value = serde_json::from_slice(&self.ask(&url).await?).map_err(|e| {
            tracing::warn!("Invalid yt-dlp JSON: {e}");
            AppError::Upstream("Could not read this YouTube link".into())
        })?;

        let is_playlist = json.get("_type").and_then(|v| v.as_str()) == Some("playlist")
            || json.get("entries").and_then(|v| v.as_array()).is_some();

        if is_playlist {
            let id = json
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("playlist")
                .to_string();
            let title = json
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("YouTube Playlist")
                .to_string();
            let uploader = json
                .get("uploader")
                .or_else(|| json.get("channel"))
                .and_then(|v| v.as_str())
                .map(String::from);
            let cover_url = extract_yt_thumbnail(&json);

            let entries = json
                .get("entries")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();

            let tracks: Vec<Track> = entries
                .into_iter()
                .filter_map(|e| {
                    let vid = e.get("id").and_then(|v| v.as_str()).filter(|id| is_youtube_id(id))?.to_string();
                    let t_title = e
                        .get("title")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Unknown")
                        .to_string();
                    let artist = e
                        .get("artist")
                        .or_else(|| e.get("uploader"))
                        .or_else(|| e.get("channel"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("YouTube")
                        .to_string();
                    let duration_sec = e.get("duration").and_then(|v| v.as_f64()).map(|d| d as u64);
                    let thumb = extract_yt_thumbnail(&e)
                        .or_else(|| Some(format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg")));
                    Some(Track {
                        id: format!("yt:{vid}"),
                        title: t_title,
                        artist,
                        album: None,
                        duration_sec,
                        cover_url: thumb,
                        source: "youtube".to_string(),
                        source_url: Some(format!("https://music.youtube.com/watch?v={vid}")),
                        youtube_id: Some(vid),
                        spotify_id: None,
                    })
                })
                .collect();

            Ok(LinkResource {
                kind: ResourceKind::Playlist,
                source: "youtube".to_string(),
                id,
                title,
                subtitle: uploader,
                description: json
                    .get("description")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .map(String::from),
                cover_url: cover_url
                    .or_else(|| tracks.first().and_then(|t| t.cover_url.clone())),
                external_url: Some(url),
                tracks,
                albums: vec![],
                related_artists: vec![],
            })
        } else {
            let vid = json
                .get("id")
                .and_then(|v| v.as_str())
                .filter(|id| is_youtube_id(id))
                .ok_or_else(|| AppError::NotFound("No song at this YouTube link".into()))?
                .to_string();
            let title = json
                .get("track")
                .or_else(|| json.get("title"))
                .and_then(|v| v.as_str())
                .unwrap_or("Unknown Track")
                .to_string();
            let artist = json
                .get("artist")
                .or_else(|| json.get("uploader"))
                .or_else(|| json.get("channel"))
                .and_then(|v| v.as_str())
                .unwrap_or("YouTube")
                .to_string();
            let album = json.get("album").and_then(|v| v.as_str()).map(String::from);
            let duration_sec = json
                .get("duration")
                .and_then(|v| v.as_f64())
                .map(|d| d as u64);
            let cover_url = extract_yt_thumbnail(&json)
                .or_else(|| Some(format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg")));

            let track = Track {
                id: format!("yt:{vid}"),
                title: title.clone(),
                artist: artist.clone(),
                album,
                duration_sec,
                cover_url: cover_url.clone(),
                source: "youtube".to_string(),
                source_url: Some(format!("https://music.youtube.com/watch?v={vid}")),
                youtube_id: Some(vid.clone()),
                spotify_id: None,
            };

            Ok(LinkResource {
                kind: ResourceKind::Track,
                source: "youtube".to_string(),
                id: vid,
                title,
                subtitle: Some(artist),
                description: None,
                cover_url,
                external_url: Some(url),
                tracks: vec![track],
                albums: vec![],
                related_artists: vec![],
            })
        }
    }
}

fn extract_yt_thumbnail(val: &Value) -> Option<String> {
    if let Some(t) = val.get("thumbnail").and_then(|v| v.as_str()) {
        return Some(t.to_string());
    }
    val.get("thumbnails")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.last())
        .and_then(|t| t.get("url"))
        .and_then(|v| v.as_str())
        .map(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_are_made_anew_from_their_ids() {
        let clean = |u: &str| clean_url(u).unwrap_or_default();
        assert_eq!(clean("https://youtu.be/dQw4w9WgXcQ?si=x"), "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        assert_eq!(clean("https://www.youtube.com/shorts/dQw4w9WgXcQ"), "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        assert_eq!(
            clean("https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVM1&feature=share"),
            "https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVM1"
        );
        assert_eq!(
            clean("https://music.youtube.com/playlist?list=OLAK5uy_abc"),
            "https://music.youtube.com/playlist?list=OLAK5uy_abc"
        );
        // Read as YouTube by one parser and as another host by the next: nothing of it is left.
        assert_eq!(clean(r"http://youtube.com\@10.0.0.5:8080/"), "");
        for bad in [
            "https://youtube.com@10.0.0.5/watch?v=dQw4w9WgXcQ",
            "https://youtube.com:8080/watch?v=dQw4w9WgXcQ",
            "ftp://youtube.com/watch?v=dQw4w9WgXcQ",
            "https://evil.example/watch?v=dQw4w9WgXcQ",
            "https://www.youtube.com/watch?v=--exec",
            "https://www.youtube.com/redirect?q=http://10.0.0.5",
        ] {
            assert_eq!(clean(bad), "", "{bad}");
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_program_gets_only_the_clean_link_and_its_errors_stay_here() {
        use std::os::unix::fs::PermissionsExt;
        let dir = WorkDir::new().unwrap();
        let program = |name: &str, script: &str| {
            let path = dir.0.join(name);
            std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            YtDlpProvider::new(path.to_str().unwrap().into())
        };
        let good = program("good", r#"for last; do :; done; printf '{"id":"dQw4w9WgXcQ","title":"%s"}' "$last""#);
        let song = good.resolve_youtube_url("https://youtu.be/dQw4w9WgXcQ?x=$(id)").await.unwrap();
        assert_eq!(song.title, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        let bad = program("bad", "echo /home/someone/secret 10.0.0.5 refused >&2; exit 1");
        let error = bad.resolve_youtube_url("https://youtu.be/dQw4w9WgXcQ").await.unwrap_err().to_string();
        assert!(!error.contains("secret") && !error.contains("10.0.0.5"), "{error}");
        assert!(find_program("surely-not-a-program").is_none());
        assert!(find_program("sh").unwrap().is_absolute());
    }
}
