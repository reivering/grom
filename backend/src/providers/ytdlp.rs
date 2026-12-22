use async_trait::async_trait;
use serde_json::Value;
use std::process::Stdio;
use tokio::process::{Child, Command};
use url::Url;

use crate::{
    error::AppError,
    models::{LinkResource, ResourceKind, Track},
    providers::{ResolvedStream, StreamProvider, StreamQuery},
};

#[derive(Clone)]
pub struct YtDlpProvider {
    binary: String,
}

impl YtDlpProvider {
    pub fn new(binary: String) -> Self {
        Self { binary }
    }

    pub fn spawn_audio_pipe(&self, youtube_id: &str) -> Result<Child, AppError> {
        let url = format!("https://www.youtube.com/watch?v={youtube_id}");
        Command::new(&self.binary)
            .args([
                "--no-playlist",
                "--no-warnings",
                "-q",
                "-f",
                "140/251/bestaudio[ext=m4a]/bestaudio",
                "-o",
                "-",
                &url,
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| AppError::Internal(format!("Failed to spawn yt-dlp: {e}")))
    }

    pub fn is_youtube_url(input: &str) -> bool {
        let trimmed = input.trim();
        let Ok(parsed) = Url::parse(trimmed) else {
            return false;
        };
        let Some(host) = parsed.host_str() else {
            return false;
        };
        matches!(
            host,
            "youtube.com"
                | "www.youtube.com"
                | "m.youtube.com"
                | "music.youtube.com"
                | "youtu.be"
        )
    }

    pub async fn resolve_youtube_url(&self, raw_url: &str) -> Result<LinkResource, AppError> {
        let output = Command::new(&self.binary)
            .args([
                "--flat-playlist",
                "--dump-single-json",
                "--no-warnings",
                "--quiet",
                raw_url.trim(),
            ])
            .output()
            .await
            .map_err(|e| match e.kind() {
                std::io::ErrorKind::NotFound => AppError::Internal(
                    "YouTube links need yt-dlp, which isn't on this device. Spotify links and search work without it.".into(),
                ),
                _ => AppError::Internal(format!("Failed to run yt-dlp: {e}")),
            })?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(AppError::Upstream(format!(
                "yt-dlp failed to resolve URL: {}",
                stderr.trim()
            )));
        }

        let json: Value = serde_json::from_slice(&output.stdout)
            .map_err(|e| AppError::Upstream(format!("Invalid yt-dlp JSON: {e}")))?;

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
                    let vid = e.get("id").and_then(|v| v.as_str())?.to_string();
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
                external_url: Some(raw_url.trim().to_string()),
                tracks,
                albums: vec![],
                related_artists: vec![],
            })
        } else {
            let vid = json
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("video")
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
                external_url: Some(raw_url.trim().to_string()),
                tracks: vec![track],
                albums: vec![],
                related_artists: vec![],
            })
        }
    }
}

#[async_trait]
impl StreamProvider for YtDlpProvider {
    async fn resolve_stream(&self, query: &StreamQuery) -> Result<ResolvedStream, AppError> {
        // Fast path: if we already have a YouTube video ID, no search needed!
        if let Some(yt_id) = &query.youtube_id {
            return Ok(ResolvedStream {
                youtube_id: yt_id.clone(),
                content_type: "audio/mp4".to_string(),
                duration_sec: query.duration_sec,
            });
        }

        let target = if query.artist.is_empty() {
            format!("ytsearch1:{} audio", query.title)
        } else {
            format!("ytsearch1:{} - {} audio", query.artist, query.title)
        };

        let output = Command::new(&self.binary)
            .args([
                "--no-playlist",
                "--no-warnings",
                "--flat-playlist",
                "--quiet",
                "--dump-single-json",
                &target,
            ])
            .output()
            .await
            .map_err(|e| AppError::Internal(format!("Failed to execute yt-dlp: {e}")))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(AppError::Upstream(format!(
                "yt-dlp lookup failed: {}",
                stderr.trim()
            )));
        }

        let root: Value = serde_json::from_slice(&output.stdout)
            .map_err(|e| AppError::Upstream(format!("Invalid yt-dlp JSON: {e}")))?;

        let entry = root
            .get("entries")
            .and_then(|v| v.as_array())
            .and_then(|arr| arr.first())
            .unwrap_or(&root);

        let youtube_id = entry
            .get("id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AppError::NotFound("No matching YouTube track found".into()))?
            .to_string();

        let duration_sec = entry
            .get("duration")
            .and_then(|v| v.as_f64())
            .map(|d| d as u64)
            .or(query.duration_sec);

        Ok(ResolvedStream {
            youtube_id,
            content_type: "audio/mp4".to_string(),
            duration_sec,
        })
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
