use regex::Regex;
use reqwest::Client;
use serde_json::{Value, json};
use std::{
    sync::{Arc, OnceLock},
    time::{Duration, Instant},
};
use tokio::sync::{Mutex, RwLock};

use crate::error::AppError;

pub const VISIONOS_USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
const WEB_USER_AGENT: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

#[derive(Clone, Debug)]
pub struct AudioVariant {
    pub url: String,
    pub content_type: String,
    pub content_length: Option<u64>,
}

#[derive(Clone, Debug)]
pub struct DirectAudioStream {
    pub youtube_id: String,
    pub url: String,
    pub hls_manifest_url: Option<String>,
    pub content_type: String,
    pub content_length: Option<u64>,
    pub user_agent: String,
    pub duration_sec: Option<u64>,
    /// Best `audio/mp4` (AAC) variant for clients that can't play `audio/webm` (e.g. iOS Safari).
    pub mp4_fallback: Option<AudioVariant>,
}

impl DirectAudioStream {
    /// Return an `audio/mp4` view of this stream when requested by a client that can't decode WebM/Opus.
    pub fn for_compat(&self, mp4: bool) -> Self {
        if !mp4 || self.content_type.starts_with("audio/mp4") {
            return self.clone();
        }
        if let Some(alt) = &self.mp4_fallback {
            let mut out = self.clone();
            out.url = alt.url.clone();
            out.content_type = alt.content_type.clone();
            out.content_length = alt.content_length;
            return out;
        }
        self.clone()
    }
}

struct CachedVisitor {
    value: String,
    expires_at: Instant,
}

#[derive(Clone)]
pub struct InnerTubeClient {
    http: Client,
    visitor: Arc<RwLock<Option<CachedVisitor>>>,
    /// Held while finding a new session, so songs looked up together share one.
    new_visitor: Arc<Mutex<()>>,
    searches_paused_until: Arc<RwLock<Option<Instant>>>,
}

/// A song well over 1 MB, to try new sessions on. Not every video will do: YouTube serves
/// some (dQw4w9WgXcQ) whole even to a bad session.
const SESSION_CHECK_VIDEO: &str = "kJQP7kiw5Fk";
/// Up to half of all sessions are bad at times.
const SESSION_TRIES: usize = 6;

/// How long to leave YouTube alone after it refuses a search; asking on keeps the block going.
const SEARCH_PAUSE: Duration = Duration::from_secs(2 * 60);

impl InnerTubeClient {
    pub fn new(http: Client) -> Self {
        Self {
            http,
            visitor: Arc::new(RwLock::new(None)),
            new_visitor: Arc::default(),
            searches_paused_until: Arc::new(RwLock::new(None)),
        }
    }

    /// One YouTube search. After too many, YouTube refuses them for a while (403 or 429).
    async fn search(&self, url: &str, user_agent: &str, payload: &Value) -> Result<Value, AppError> {
        // Short: the player shows it under the song title.
        let refused = || AppError::TooManyRequests("YouTube is busy. Try again soon".into());
        if self.searches_paused_until.read().await.is_some_and(|t| t > Instant::now()) {
            return Err(refused());
        }
        let resp = self
            .http
            .post(url)
            .header("Content-Type", "application/json")
            .header("User-Agent", user_agent)
            .json(payload)
            .send()
            .await?;
        if matches!(resp.status().as_u16(), 403 | 429) {
            tracing::warn!(status = %resp.status(), "YouTube refused a search; pausing searches");
            *self.searches_paused_until.write().await = Some(Instant::now() + SEARCH_PAUSE);
            return Err(refused());
        }
        Ok(resp.json().await?)
    }

    /// Drop the current YouTube session so the next lookup starts a fresh one. Some
    /// sessions get stream URLs that are refused after the first ~1 MB.
    pub async fn reset_visitor(&self) {
        *self.visitor.write().await = None;
    }

    pub async fn warm_visitor_data(&self) {
        if let Err(e) = self.get_visitor_data(false).await {
            tracing::warn!("Failed to pre-warm YouTube visitorData: {e}");
        } else {
            tracing::info!("Pre-warmed YouTube visitorData");
        }
    }

    async fn cached_visitor(&self) -> Option<String> {
        let guard = self.visitor.read().await;
        guard.as_ref().filter(|v| v.expires_at > Instant::now()).map(|v| v.value.clone())
    }

    async fn get_visitor_data(&self, force_refresh: bool) -> Result<String, AppError> {
        let before = self.cached_visitor().await;
        if !force_refresh && let Some(v) = before {
            return Ok(v);
        }
        let _finding = self.new_visitor.lock().await;
        // Another song found one while this one waited.
        if let Some(v) = self.cached_visitor().await
            && Some(&v) != before.as_ref()
        {
            return Ok(v);
        }

        // Every song of a bad session is refused after ~1 MB, so try a session before using it.
        let mut visitor = self.fetch_visitor_data().await?;
        for _ in 1..SESSION_TRIES {
            match self.fetch_visionos_player(SESSION_CHECK_VIDEO, &visitor).await {
                Ok(stream) if self.refuses_end(&stream).await => {
                    tracing::info!("YouTube session refuses the end of songs; trying another");
                    visitor = self.fetch_visitor_data().await?;
                }
                _ => break,
            }
        }

        *self.visitor.write().await = Some(CachedVisitor {
            value: visitor.clone(),
            expires_at: Instant::now() + Duration::from_secs(6 * 60 * 60),
        });
        Ok(visitor)
    }

    /// Whether YouTube refuses the last bytes of this audio (it then stops after ~1 MB).
    pub async fn refuses_end(&self, stream: &DirectAudioStream) -> bool {
        let Some(total) = stream.content_length.filter(|t| *t > 0) else {
            return false;
        };
        self.http
            .get(&stream.url)
            .header("User-Agent", &stream.user_agent)
            .header("Range", format!("bytes={}-{}", total.saturating_sub(1024), total - 1))
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .is_ok_and(|r| r.status() == reqwest::StatusCode::FORBIDDEN)
    }

    async fn fetch_visitor_data(&self) -> Result<String, AppError> {
        let body = self
            .http
            .get("https://www.youtube.com/sw.js_data")
            .header("User-Agent", VISIONOS_USER_AGENT)
            .send()
            .await?
            .text()
            .await?;

        static RE: OnceLock<Regex> = OnceLock::new();
        let re = RE.get_or_init(|| Regex::new(r#""(Cg[a-zA-Z0-9_%-]{15,})""#).expect("valid"));
        re.captures(&body)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().to_string())
            .ok_or_else(|| AppError::Upstream("Could not extract YouTube visitorData".into()))
    }

    pub async fn resolve_playable_audio(
        &self,
        artist: &str,
        title: &str,
        target_duration: Option<u64>,
    ) -> Result<DirectAudioStream, AppError> {
        // 1. Try YouTube Music Songs first (cleanest official audio metadata)
        if let Ok(vid) = self.search_song_video_id(artist, title, target_duration).await {
            if let Ok(stream) = self.get_direct_audio(&vid).await {
                return Ok(stream);
            }
            tracing::info!(
                video_id = %vid,
                "YTMusic match unavailable (likely age-restricted), trying YouTube official audio fallback"
            );
        }

        // 2. Fallback: search regular YouTube for official audio (handles age-restricted explicit tracks)
        let yt_candidates = self
            .search_youtube_videos(artist, title, target_duration)
            .await?;

        let mut last_err = AppError::NotFound(format!("No playable stream for '{artist} - {title}'"));
        for cand in yt_candidates.into_iter().take(4) {
            match self.get_direct_audio(&cand.video_id).await {
                Ok(stream) => {
                    tracing::info!(
                        matched_id = %cand.video_id,
                        matched_title = %cand.title,
                        matched_sub = %cand.subtitle,
                        "Matched playable fallback on YouTube"
                    );
                    return Ok(stream);
                }
                Err(e) => {
                    last_err = e;
                }
            }
        }

        Err(last_err)
    }

    async fn search_youtube_videos(
        &self,
        artist: &str,
        title: &str,
        target_duration: Option<u64>,
    ) -> Result<Vec<SongCandidate>, AppError> {
        let clean_artist = primary_artist(artist);
        let clean_title = strip_symbols(title);
        let query = if clean_artist.is_empty() {
            format!("{clean_title} official audio")
        } else {
            format!("{clean_artist} {clean_title} official audio")
        };

        let payload = json!({
            "context": {
                "client": {
                    "clientName": "WEB",
                    "clientVersion": "2.20250101.00.00",
                    "hl": "en",
                    "gl": "US"
                }
            },
            "query": query
        });

        let resp = self
            .search("https://www.youtube.com/youtubei/v1/search?prettyPrint=false", VISIONOS_USER_AGENT, &payload)
            .await?;

        let mut candidates = Vec::new();
        collect_video_candidates(&resp, &mut candidates);
        rank_candidates(&mut candidates, &clean_artist, &clean_title, target_duration, true);
        Ok(candidates)
    }

    pub async fn search_song_video_id(
        &self,
        artist: &str,
        title: &str,
        target_duration: Option<u64>,
    ) -> Result<String, AppError> {
        let clean_artist = primary_artist(artist);
        let clean_title = strip_symbols(title);
        let query = if clean_artist.is_empty() {
            clean_title.clone()
        } else {
            format!("{clean_artist} {clean_title}")
        };

        let payload = json!({
            "context": {
                "client": {
                    "clientName": "WEB_REMIX",
                    "clientVersion": "1.20250101.01.00",
                    "hl": "en",
                    "gl": "US"
                }
            },
            "query": query,
            "params": "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D"
        });

        let resp = self
            .search("https://music.youtube.com/youtubei/v1/search?prettyPrint=false", WEB_USER_AGENT, &payload)
            .await?;

        let mut candidates = Vec::new();
        collect_song_candidates(&resp, &mut candidates);

        if let Some(best) = pick_best_candidate(&candidates, artist, title, target_duration) {
            tracing::info!(
                query = %query,
                matched_id = %best.video_id,
                matched_title = %best.title,
                matched_sub = %best.subtitle,
                "Matched song on YouTube Music"
            );
            return Ok(best.video_id.clone());
        }

        // Fallback: search without Songs filter
        let fallback_payload = json!({
            "context": {
                "client": {
                    "clientName": "WEB_REMIX",
                    "clientVersion": "1.20250101.01.00",
                    "hl": "en",
                    "gl": "US"
                }
            },
            "query": query
        });

        let resp2 = self
            .search("https://music.youtube.com/youtubei/v1/search?prettyPrint=false", WEB_USER_AGENT, &fallback_payload)
            .await?;

        candidates.clear();
        collect_song_candidates(&resp2, &mut candidates);

        if let Some(best) = pick_best_candidate(&candidates, artist, title, target_duration) {
            tracing::info!(
                query = %query,
                matched_id = %best.video_id,
                matched_title = %best.title,
                matched_sub = %best.subtitle,
                "Matched song on YouTube Music (fallback)"
            );
            return Ok(best.video_id.clone());
        }

        Err(AppError::NotFound(format!(
            "No streamable match for '{query}'"
        )))
    }

    pub async fn get_direct_audio(&self, video_id: &str) -> Result<DirectAudioStream, AppError> {
        let visitor = self.get_visitor_data(false).await?;
        match self.fetch_visionos_player(video_id, &visitor).await {
            Ok(stream) => Ok(stream),
            Err(_) => {
                let visitor = self.get_visitor_data(true).await?;
                self.fetch_visionos_player(video_id, &visitor).await
            }
        }
    }

    async fn fetch_visionos_player(
        &self,
        video_id: &str,
        visitor: &str,
    ) -> Result<DirectAudioStream, AppError> {
        let payload = json!({
            "context": {
                "client": {
                    "clientName": "VISIONOS",
                    "clientVersion": "1.02",
                    "deviceMake": "Apple",
                    "deviceModel": "RealityDevice17,1",
                    "osName": "visionOS",
                    "osVersion": "26.5.23O471",
                    "visitorData": visitor,
                    "hl": "en",
                    "gl": "US"
                }
            },
            "videoId": video_id,
            "contentCheckOk": true,
            "racyCheckOk": true
        });

        let resp: Value = self
            .http
            .post("https://www.youtube.com/youtubei/v1/player?prettyPrint=false")
            .header("Content-Type", "application/json")
            .header("User-Agent", VISIONOS_USER_AGENT)
            .header("X-Goog-Visitor-Id", visitor)
            .header("X-YouTube-Client-Name", "101")
            .header("X-YouTube-Client-Version", "1.02")
            .json(&payload)
            .send()
            .await?
            .json()
            .await?;

        let status = resp
            .pointer("/playabilityStatus/status")
            .and_then(|v| v.as_str())
            .unwrap_or("UNKNOWN");
        if status != "OK" {
            return Err(AppError::Upstream(format!(
                "VISIONOS player returned status={status}"
            )));
        }

        let formats = resp
            .pointer("/streamingData/adaptiveFormats")
            .and_then(|v| v.as_array())
            .ok_or_else(|| AppError::Upstream("No adaptiveFormats in player response".into()))?;

        // Pick the best-sounding audio: highest bitrate (normally Opus ~150 kbps, itag 251,
        // which beats the 128 kbps AAC). Skip DRC/dubbed variants.
        let best = formats
            .iter()
            .filter(|f| {
                f.get("mimeType")
                    .and_then(|m| m.as_str())
                    .is_some_and(|m| m.starts_with("audio/"))
                    && f.get("url").and_then(|u| u.as_str()).is_some()
                    && !f.get("isDrc").and_then(|d| d.as_bool()).unwrap_or(false)
            })
            .max_by_key(|f| {
                let is_original = f
                    .pointer("/audioTrack/audioIsDefault")
                    .and_then(|d| d.as_bool())
                    .unwrap_or(true);
                let bitrate = f
                    .get("averageBitrate")
                    .or_else(|| f.get("bitrate"))
                    .and_then(|b| b.as_u64())
                    .unwrap_or(0);
                (is_original, bitrate)
            })
            .ok_or_else(|| AppError::Upstream("No direct audio format found".into()))?;

        let url = best
            .get("url")
            .and_then(|u| u.as_str())
            .ok_or_else(|| AppError::Upstream("Missing audio URL".into()))?
            .to_string();

        let mime = best
            .get("mimeType")
            .and_then(|m| m.as_str())
            .unwrap_or("audio/mp4");
        let content_type = mime
            .split(';')
            .next()
            .unwrap_or("audio/mp4")
            .trim()
            .to_string();

        let duration_sec = best
            .get("approxDurationMs")
            .and_then(|v| v.as_str())
            .and_then(|s| s.parse::<u64>().ok())
            .map(|ms| ms / 1000)
            .or_else(|| {
                resp.pointer("/videoDetails/lengthSeconds")
                    .and_then(|v| v.as_str())
                    .and_then(|s| s.parse::<u64>().ok())
            });

        let content_length = best
            .get("contentLength")
            .and_then(|v| v.as_str())
            .and_then(|s| s.parse::<u64>().ok())
            .or_else(|| best.get("contentLength").and_then(|v| v.as_u64()));

        let hls_manifest_url = resp
            .pointer("/streamingData/hlsManifestUrl")
            .and_then(|v| v.as_str())
            .map(String::from);

        let mp4_fallback = if content_type.starts_with("audio/mp4") {
            None
        } else {
            formats
                .iter()
                .filter(|f| {
                    f.get("mimeType")
                        .and_then(|m| m.as_str())
                        .is_some_and(|m| m.starts_with("audio/mp4"))
                        && f.get("url").and_then(|u| u.as_str()).is_some()
                        && !f.get("isDrc").and_then(|d| d.as_bool()).unwrap_or(false)
                })
                .max_by_key(|f| {
                    let is_original = f
                        .pointer("/audioTrack/audioIsDefault")
                        .and_then(|d| d.as_bool())
                        .unwrap_or(true);
                    let bitrate = f
                        .get("averageBitrate")
                        .or_else(|| f.get("bitrate"))
                        .and_then(|b| b.as_u64())
                        .unwrap_or(0);
                    (is_original, bitrate)
                })
                .and_then(|f| {
                    let url = f.get("url")?.as_str()?.to_string();
                    let mime = f.get("mimeType")?.as_str()?;
                    let ct = mime.split(';').next().unwrap_or("audio/mp4").trim().to_string();
                    let cl = f
                        .get("contentLength")
                        .and_then(|v| v.as_str())
                        .and_then(|s| s.parse::<u64>().ok())
                        .or_else(|| f.get("contentLength").and_then(|v| v.as_u64()));
                    Some(AudioVariant {
                        url,
                        content_type: ct,
                        content_length: cl,
                    })
                })
        };

        Ok(DirectAudioStream {
            youtube_id: video_id.to_string(),
            url,
            hls_manifest_url,
            content_type,
            content_length,
            user_agent: VISIONOS_USER_AGENT.to_string(),
            duration_sec,
            mp4_fallback,
        })
    }
}

#[derive(Debug)]
struct SongCandidate {
    video_id: String,
    title: String,
    subtitle: String,
    duration_sec: Option<u64>,
    is_explicit: bool,
}

fn strip_symbols(s: &str) -> String {
    s.replace(['®', '™', '©'], "").trim().to_string()
}

fn primary_artist(artist: &str) -> String {
    let cleaned = strip_symbols(artist);
    cleaned
        .split([',', '&', ';'])
        .next()
        .unwrap_or(&cleaned)
        .trim()
        .to_string()
}

fn collect_song_candidates(node: &Value, out: &mut Vec<SongCandidate>) {
    match node {
        Value::Object(map) => {
            if let Some(r) = map.get("musicResponsiveListItemRenderer")
                && let Some(video_id) = r
                    .pointer("/playlistItemData/videoId")
                    .and_then(|v| v.as_str())
                && !video_id.is_empty()
            {
                let cols = r
                    .get("flexColumns")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .map(|c| {
                                c.pointer("/musicResponsiveListItemFlexColumnRenderer/text/runs")
                                    .and_then(|runs| runs.as_array())
                                    .map(|runs| {
                                        runs.iter()
                                            .filter_map(|run| run.get("text").and_then(|t| t.as_str()))
                                            .collect::<String>()
                                    })
                                    .unwrap_or_default()
                            })
                            .collect::<Vec<String>>()
                    })
                    .unwrap_or_default();

                let is_explicit = r
                    .get("badges")
                    .and_then(|b| b.as_array())
                    .is_some_and(|badges| {
                        badges.iter().any(|b| {
                            b.pointer("/musicInlineBadgeRenderer/icon/iconType")
                                .and_then(|v| v.as_str())
                                == Some("MUSIC_EXPLICIT_BADGE")
                        })
                    });

                let title = cols.first().cloned().unwrap_or_default();
                let subtitle = cols.get(1).cloned().unwrap_or_default();
                let duration_sec = parse_duration_from_subtitle(&subtitle);

                if !title.is_empty() {
                    out.push(SongCandidate {
                        video_id: video_id.to_string(),
                        title,
                        subtitle,
                        duration_sec,
                        is_explicit,
                    });
                }
            }
            for v in map.values() {
                collect_song_candidates(v, out);
            }
        }
        Value::Array(arr) => {
            for v in arr {
                collect_song_candidates(v, out);
            }
        }
        _ => {}
    }
}

fn parse_duration_from_subtitle(sub: &str) -> Option<u64> {
    for part in sub.split('•').rev() {
        let p = part.trim();
        let segs: Vec<&str> = p.split(':').collect();
        if segs.len() == 2
            && let (Ok(m), Ok(s)) = (segs[0].parse::<u64>(), segs[1].parse::<u64>())
        {
            return Some(m * 60 + s);
        }
        if segs.len() == 3
            && let (Ok(h), Ok(m), Ok(s)) = (
                segs[0].parse::<u64>(),
                segs[1].parse::<u64>(),
                segs[2].parse::<u64>(),
            )
        {
            return Some(h * 3600 + m * 60 + s);
        }
    }
    None
}

fn normalize_str(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn collect_video_candidates(node: &Value, out: &mut Vec<SongCandidate>) {
    match node {
        Value::Object(map) => {
            if let Some(vr) = map.get("videoRenderer")
                && let Some(video_id) = vr.get("videoId").and_then(|v| v.as_str())
                && !video_id.is_empty()
            {
                let title = vr
                    .pointer("/title/runs")
                    .and_then(|v| v.as_array())
                    .map(|runs| {
                        runs.iter()
                            .filter_map(|r| r.get("text").and_then(|t| t.as_str()))
                            .collect::<String>()
                    })
                    .unwrap_or_default();
                let channel = vr
                    .pointer("/ownerText/runs/0/text")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                let dur_str = vr
                    .pointer("/lengthText/simpleText")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                let duration_sec = parse_duration_from_subtitle(dur_str);
                if !title.is_empty() {
                    out.push(SongCandidate {
                        video_id: video_id.to_string(),
                        title,
                        subtitle: format!("{channel} • {dur_str}"),
                        duration_sec,
                        is_explicit: false,
                    });
                }
            }
            for v in map.values() {
                collect_video_candidates(v, out);
            }
        }
        Value::Array(arr) => {
            for v in arr {
                collect_video_candidates(v, out);
            }
        }
        _ => {}
    }
}

fn rank_candidates(
    candidates: &mut [SongCandidate],
    target_artist: &str,
    target_title: &str,
    target_duration: Option<u64>,
    is_yt_fallback: bool,
) {
    let mut scored: Vec<(usize, i64)> = candidates
        .iter()
        .enumerate()
        .map(|(i, c)| {
            (
                i,
                score_candidate(i, c, target_artist, target_title, target_duration, is_yt_fallback),
            )
        })
        .collect();
    scored.sort_by(|a, b| b.1.cmp(&a.1));

    // Reorder in-place by score descending
    let order: Vec<usize> = scored.into_iter().map(|(i, _)| i).collect();
    let mut result: Vec<Option<SongCandidate>> = (0..candidates.len()).map(|_| None).collect();
    for (new_pos, old_pos) in order.into_iter().enumerate() {
        let placeholder = SongCandidate {
            video_id: String::new(),
            title: String::new(),
            subtitle: String::new(),
            duration_sec: None,
            is_explicit: false,
        };
        result[new_pos] = Some(std::mem::replace(&mut candidates[old_pos], placeholder));
    }
    for (i, item) in result.into_iter().enumerate() {
        if let Some(c) = item {
            candidates[i] = c;
        }
    }
}

fn score_candidate(
    idx: usize,
    cand: &SongCandidate,
    target_artist: &str,
    target_title: &str,
    target_duration: Option<u64>,
    is_yt_fallback: bool,
) -> i64 {
    let norm_title = normalize_str(target_title);
    let norm_artist = normalize_str(target_artist);
    let title_words: Vec<&str> = norm_title.split_whitespace().collect();
    let artist_words: Vec<&str> = norm_artist.split_whitespace().collect();
    let unwanted = [
        "slowed",
        "reverb",
        "sped up",
        "nightcore",
        "instrumental",
        "karaoke",
        "8d audio",
        "clean",
        "radio edit",
        "censored",
    ];

    let mut score: i64 = 0;
    let c_title = normalize_str(&cand.title);
    let c_sub = normalize_str(&cand.subtitle);

    score += (20 - (idx as i64).min(20)) * 2;

    if cand.is_explicit {
        score += 45;
    }

    // On YouTube fallback (after explicit YTMusic Topic was age-restricted),
    // prefer VEVO / Official Audio uploads and penalize remaining "- Topic" uploads (often clean edits)
    if is_yt_fallback {
        let sub_lower = cand.subtitle.to_lowercase();
        let title_lower = cand.title.to_lowercase();
        if sub_lower.contains(" - topic") {
            score -= 60;
        }
        if title_lower.contains("official audio") || sub_lower.contains("vevo") {
            score += 55;
        } else if title_lower.contains("official music video") || title_lower.contains("official video") {
            score += 20;
        }
    }

    let mut title_score: i64 = 0;
    if c_title == norm_title {
        title_score = 120;
    } else if !norm_title.is_empty()
        && (c_title.contains(&norm_title) || norm_title.contains(&c_title))
    {
        title_score = 95;
    } else if !title_words.is_empty() {
        let matched = title_words.iter().filter(|w| c_title.contains(**w)).count();
        if matched * 2 >= title_words.len() {
            title_score = ((matched * 60) / title_words.len()) as i64;
        }
    }
    if !norm_title.is_empty() && title_score == 0 {
        return -10_000;
    }
    score += title_score;

    if !norm_artist.is_empty() {
        if c_sub.contains(&norm_artist) || c_title.contains(&norm_artist) {
            score += 90;
        } else if !artist_words.is_empty() {
            let matched = artist_words
                .iter()
                .filter(|w| w.len() > 1 && (c_sub.contains(**w) || c_title.contains(**w)))
                .count();
            if matched > 0 {
                score += ((matched * 65) / artist_words.len()) as i64;
            } else {
                return -10_000;
            }
        }
    }

    if let (Some(td), Some(cd)) = (target_duration, cand.duration_sec) {
        let diff = td.abs_diff(cd);
        if diff <= 3 {
            score += 50;
        } else if diff <= 10 {
            score += 30;
        } else if diff <= 25 {
            score += 10;
        } else {
            score -= 30;
        }
    }

    for bad in unwanted {
        if (c_title.contains(bad) || c_sub.contains(bad)) && !norm_title.contains(bad) {
            score -= 90;
        }
    }

    score
}

fn pick_best_candidate<'a>(
    candidates: &'a [SongCandidate],
    target_artist: &str,
    target_title: &str,
    target_duration: Option<u64>,
) -> Option<&'a SongCandidate> {
    candidates
        .iter()
        .enumerate()
        .map(|(idx, cand)| {
            (
                cand,
                score_candidate(idx, cand, target_artist, target_title, target_duration, false),
            )
        })
        .filter(|(_, score)| *score >= 120)
        .max_by_key(|(_, score)| *score)
        .map(|(cand, _)| cand)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    #[tokio::test]
    async fn a_refused_search_is_not_asked_again() {
        let youtube = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/search", youtube.local_addr().unwrap());
        let asked = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count = asked.clone();
        std::thread::spawn(move || {
            for mut conn in youtube.incoming().flatten() {
                count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let _ = conn.read(&mut [0; 2048]);
                let _ = conn.write_all(b"HTTP/1.1 403 Forbidden\r\ncontent-length: 5\r\nconnection: close\r\n\r\nSorry");
            }
        });
        let client = InnerTubeClient::new(Client::new());
        for _ in 0..3 {
            let answer = client.search(&url, WEB_USER_AGENT, &json!({})).await;
            assert!(matches!(answer, Err(AppError::TooManyRequests(_))));
        }
        assert_eq!(asked.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn a_session_that_stops_mid_song_is_noticed() {
        let youtube = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", youtube.local_addr().unwrap());
        std::thread::spawn(move || {
            for mut conn in youtube.incoming().flatten() {
                let mut asked = [0; 2048];
                let n = conn.read(&mut asked).unwrap();
                let asked = String::from_utf8_lossy(&asked[..n]).to_lowercase();
                let end = asked.contains("range: bytes=1998976-1999999");
                let status = if asked.starts_with("get /bad") && end { "403 Forbidden" } else { "206 Partial Content" };
                let _ = write!(conn, "HTTP/1.1 {status}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
            }
        });
        let client = InnerTubeClient::new(Client::new());
        for (path, refused) in [("bad", true), ("good", false)] {
            let stream = DirectAudioStream {
                youtube_id: String::new(),
                url: format!("{base}/{path}"),
                hls_manifest_url: None,
                content_type: "audio/webm".into(),
                content_length: Some(2_000_000),
                user_agent: VISIONOS_USER_AGENT.into(),
                duration_sec: None,
                mp4_fallback: None,
            };
            assert_eq!(client.refuses_end(&stream).await, refused, "{path}");
        }
    }
}
