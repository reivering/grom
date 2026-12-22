use axum::{
    Json,
    body::{Body, Bytes},
    extract::{Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::Response,
};
use futures_util::{StreamExt, TryStreamExt};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{
    sync::{Arc, OnceLock},
    time::{Duration, Instant},
};
use url::Url;

use crate::{
    AppState,
    error::AppError,
    providers::innertube::{DirectAudioStream, VISIONOS_USER_AGENT},
};

#[derive(Clone, Debug)]
pub struct CachedStream {
    pub stream: DirectAudioStream,
    pub expires_at: Instant,
    /// First bytes of the audio keyed by upstream URL, prefetched on preresolve so playback
    /// starts in <1 ms without waiting on the upstream CDN.
    pub head: Option<(String, Bytes)>,
}

/// ~15 s of audio at typical bitrates: enough to start instantly while the rest streams.
const HEAD_BYTES: u64 = 256 * 1024;
/// Smaller first chunk on cold (uncached) starts so the first audio frame arrives faster.
const FIRST_CHUNK_SIZE: u64 = 256 * 1024;

#[derive(Deserialize)]
pub struct StreamParams {
    pub id: Option<String>,
    pub title: String,
    pub artist: Option<String>,
    pub duration: Option<u64>,
    pub youtube_id: Option<String>,
    pub compat: Option<String>,
}

#[derive(Serialize)]
pub struct PreResolveResponse {
    pub cache_key: String,
    pub cached: bool,
    pub content_type: String,
    pub duration_sec: Option<u64>,
}

impl StreamParams {
    fn wants_mp4(&self) -> bool {
        self.compat.as_deref() == Some("mp4")
    }

    fn cache_key(&self) -> String {
        let artist = self.artist.as_deref().unwrap_or("");
        self.id
            .clone()
            .filter(|s| !s.is_empty())
            .or_else(|| self.youtube_id.as_ref().map(|y| format!("yt:{y}")))
            .unwrap_or_else(|| format!("q:{}:{}", artist.to_lowercase(), self.title.to_lowercase()))
    }
}

async fn resolve_direct(
    state: &AppState,
    params: &StreamParams,
    force_refresh: bool,
) -> Result<(DirectAudioStream, bool), AppError> {
    let key = params.cache_key();

    let cached = || async {
        let cache = state.stream_cache.read().await;
        cache
            .get(&key)
            .filter(|e| e.expires_at > Instant::now())
            .map(|e| e.stream.clone())
    };

    if !force_refresh && let Some(hit) = cached().await {
        return Ok((hit, true));
    }

    // Wait for any in-flight lookup of the same track, then re-check the cache.
    let lock = {
        let mut locks = state.resolve_locks.lock().expect("resolve_locks poisoned");
        locks.retain(|_, l| Arc::strong_count(l) > 1);
        locks.entry(key.clone()).or_default().clone()
    };
    let _guard = lock.lock().await;
    if !force_refresh && let Some(hit) = cached().await {
        return Ok((hit, true));
    }

    if force_refresh {
        state.innertube.reset_visitor().await;
    }
    let direct = if let Some(yt_id) = params.youtube_id.as_ref().filter(|s| !s.is_empty()) {
        state.innertube.get_direct_audio(yt_id).await?
    } else {
        let artist = params.artist.as_deref().unwrap_or("");
        // A song we've matched before: skip the search and go straight to its video.
        let mkey = match_key(artist, &params.title);
        let remembered = match state.db.get_track_match(&mkey).ok().flatten() {
            Some(vid) => state.innertube.get_direct_audio(&vid).await.ok(),
            None => None,
        };
        match remembered {
            Some(direct) => direct,
            None => {
                let direct = state
                    .innertube
                    .resolve_playable_audio(artist, &params.title, params.duration)
                    .await?;
                if let Err(e) = state.db.save_track_match(&mkey, &direct.youtube_id) {
                    tracing::warn!(error = %e, "failed to remember track match");
                }
                direct
            }
        }
    };
    let ttl = Duration::from_secs(state.config.stream_url_ttl_secs);
    {
        let mut cache = state.stream_cache.write().await;
        cache.insert(
            key,
            CachedStream {
                stream: direct.clone(),
                expires_at: Instant::now() + ttl,
                head: None,
            },
        );
    }

    Ok((direct, false))
}

async fn cached_head(state: &AppState, key: &str, url: &str) -> Option<Bytes> {
    let cache = state.stream_cache.read().await;
    cache
        .get(key)
        .filter(|e| e.expires_at > Instant::now())
        .and_then(|e| e.head.as_ref().filter(|(u, _)| u == url).map(|(_, b)| b.clone()))
}

/// Download and remember the first HEAD_BYTES of a resolved track.
/// Returns false if YouTube refused the URL past the start (the cache entry is then dropped).
async fn prefetch_head(state: AppState, key: String, resolved: DirectAudioStream) -> bool {
    if cached_head(&state, &key, &resolved.url).await.is_some() {
        return true;
    }
    let end = match resolved.content_length {
        Some(total) if total > 0 => HEAD_BYTES.min(total) - 1,
        _ => return true,
    };
    // Also check the end of the file: some YouTube sessions hand out URLs that are
    // refused after the first ~1 MB. Catch that now, not mid-song.
    let total = resolved.content_length.unwrap_or(0);
    let head_req = state
        .http
        .get(&resolved.url)
        .header(header::USER_AGENT, &resolved.user_agent)
        .header(header::RANGE, format!("bytes=0-{end}"))
        .send();
    let tail_req = state
        .http
        .get(&resolved.url)
        .header(header::USER_AGENT, &resolved.user_agent)
        .header(header::RANGE, format!("bytes={}-{}", total.saturating_sub(1024), total - 1))
        .send();
    let (head_res, tail_res) = tokio::join!(head_req, tail_req);
    if let Ok(t) = &tail_res
        && t.status() == StatusCode::FORBIDDEN
    {
        tracing::info!(key = %key, "stream URL refused past the start; starting a fresh YouTube session");
        state.stream_cache.write().await.remove(&key);
        state.innertube.reset_visitor().await;
        return false;
    }
    let Ok(resp) = head_res else {
        return true;
    };
    if resp.status() != StatusCode::PARTIAL_CONTENT {
        return true;
    }
    let Ok(body) = resp.bytes().await else { return true };
    if body.len() as u64 != end + 1 {
        return true;
    }
    let mut cache = state.stream_cache.write().await;
    if let Some(entry) = cache.get_mut(&key)
        && (entry.stream.url == resolved.url
            || entry.stream.mp4_fallback.as_ref().is_some_and(|m| m.url == resolved.url))
    {
        entry.head = Some((resolved.url, body));
    } else {
        return true;
    }
    // Bound memory: keep heads for at most MAX_HEADS tracks, dropping the oldest first.
    let mut with_head: Vec<(Instant, String)> = cache
        .iter()
        .filter(|(k, e)| e.head.is_some() && **k != key)
        .map(|(k, e)| (e.expires_at, k.clone()))
        .collect();
    if with_head.len() >= MAX_HEADS {
        with_head.sort();
        for (_, k) in with_head.into_iter().take(64) {
            if let Some(e) = cache.get_mut(&k) {
                e.head = None;
            }
        }
    }
    true
}

/// At most this many tracks keep their first bytes in memory (~256 KB each).
const MAX_HEADS: usize = 400;

fn match_key(artist: &str, title: &str) -> String {
    format!(
        "{}\u{1f}{}",
        artist.trim().to_lowercase(),
        title.trim().to_lowercase()
    )
}

/// Resolve a track and fetch its first bytes; if YouTube refuses the URL, try once more
/// with a fresh session.
async fn prepare(
    state: AppState,
    params: StreamParams,
    permit: Option<tokio::sync::OwnedSemaphorePermit>,
) {
    let key = params.cache_key();
    let mp4 = params.wants_mp4();
    for _ in 0..2 {
        let Ok((resolved, _)) = resolve_direct(&state, &params, false).await else {
            return;
        };
        if prefetch_head(state.clone(), key.clone(), resolved.for_compat(mp4)).await {
            break;
        }
    }
    drop(permit);
}

const MAX_NEW_SONGS: usize = 6;

/// Its YouTube video is known, so preparing it takes no search.
fn is_matched(state: &AppState, params: &StreamParams) -> bool {
    let artist = params.artist.as_deref().unwrap_or("");
    params.youtube_id.as_ref().is_some_and(|y| !y.is_empty())
        || matches!(state.db.get_track_match(&match_key(artist, &params.title)), Ok(Some(_)))
}

#[derive(Deserialize)]
pub struct WarmRequest {
    pub tracks: Vec<StreamParams>,
}

/// Prepare a batch of tracks in the background (e.g. the ones visible on screen) so
/// tapping any of them starts instantly. Returns immediately. A newer batch replaces
/// whatever an older one still had waiting, so the songs on screen now go first.
/// Only the first few songs never matched before are prepared: each needs a YouTube search,
/// and YouTube refuses all searches for a while after too many (seen after about 100).
pub async fn warm(
    State(state): State<AppState>,
    Json(req): Json<WarmRequest>,
) -> StatusCode {
    use std::sync::atomic::{AtomicU64, Ordering};
    static LIMIT: OnceLock<Arc<tokio::sync::Semaphore>> = OnceLock::new();
    static GENERATION: AtomicU64 = AtomicU64::new(0);
    let limit = LIMIT
        .get_or_init(|| Arc::new(tokio::sync::Semaphore::new(6)))
        .clone();
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let mut new_songs = 0;
    for params in req.tracks.into_iter().take(60) {
        if !is_matched(&state, &params) {
            new_songs += 1;
            if new_songs > MAX_NEW_SONGS {
                continue;
            }
        }
        let state = state.clone();
        let limit = limit.clone();
        tokio::spawn(async move {
            let Ok(permit) = limit.acquire_owned().await else { return };
            if GENERATION.load(Ordering::SeqCst) != generation {
                return; // superseded by a newer batch
            }
            prepare(state, params, Some(permit)).await;
        });
    }
    StatusCode::ACCEPTED
}

pub async fn preresolve(
    State(state): State<AppState>,
    Json(params): Json<StreamParams>,
) -> Result<Json<PreResolveResponse>, AppError> {
    let key = params.cache_key();
    let mp4 = params.wants_mp4();
    let (resolved, was_cached) = resolve_direct(&state, &params, false).await?;
    let selected = resolved.for_compat(mp4);
    let key2 = key.clone();
    let state2 = state.clone();
    let first = selected.clone();
    tokio::spawn(async move {
        if !prefetch_head(state2.clone(), key2, first).await {
            prepare(state2, params, None).await;
        }
    });
    Ok(Json(PreResolveResponse {
        cache_key: key,
        cached: was_cached,
        content_type: selected.content_type,
        duration_sec: selected.duration_sec,
    }))
}

pub async fn stream_audio(
    State(state): State<AppState>,
    Query(params): Query<StreamParams>,
    req_headers: HeaderMap,
) -> Result<Response, AppError> {
    let mp4 = params.wants_mp4();
    let (resolved_raw, was_cached) = resolve_direct(&state, &params, false).await?;
    let mut resolved = resolved_raw.for_compat(mp4);

    // "Give me the rest of the song": answer with all of it, fetched upstream in 1 MB
    // ranges (YouTube throttles big ones). Answering with a single chunk instead makes
    // WebKit/GStreamer (desktop app) treat the chunk's end as the song's end.
    if let Some(start) = open_range_start(&req_headers)
        && let Some(mut total) = resolved.content_length.filter(|t| start < *t)
    {
        let head = if start == 0 {
            cached_head(&state, &params.cache_key(), &resolved.url)
                .await
                .filter(|h| (h.len() as u64) < total)
        } else {
            None
        };

        // Fast path: head is already in RAM (and tail-verified by prefetch_head).
        // Return 206 immediately (<1 ms TTFB) and stream the rest from upstream in parallel.
        if let Some(head_bytes) = head {
            let next_from = start + head_bytes.len() as u64;
            let (st, rs) = (state.clone(), resolved.clone());
            let rest = futures_util::stream::iter((next_from..total).step_by(MAX_CHUNK_SIZE as usize))
                .map(move |from| {
                    let (st, rs) = (st.clone(), rs.clone());
                    async move {
                        let r = fetch_chunk(&st, &rs, from, MAX_CHUNK_SIZE, total)
                            .await
                            .map_err(std::io::Error::other)?;
                        if r.status() != StatusCode::PARTIAL_CONTENT {
                            return Err(std::io::Error::other(format!("upstream HTTP {}", r.status())));
                        }
                        Ok(r.bytes_stream().map_err(std::io::Error::other))
                    }
                })
                .buffered(3)
                .try_flatten();
            let body = futures_util::stream::once(async move { Ok::<_, std::io::Error>(head_bytes) })
                .chain(rest);
            return Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_TYPE, resolved.content_type.as_str())
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CACHE_CONTROL, "no-store")
                .header(header::CONTENT_LENGTH, total - start)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{}/{total}", total - 1))
                .body(Body::from_stream(body))
                .map_err(|e| AppError::Internal(e.to_string()));
        }

        // Cold path: fetch a smaller first chunk (256 KB) for faster time-to-first-audio,
        // then 1 MB chunks with 3x parallel prefetch.
        let mut first = fetch_chunk(&state, &resolved, start, FIRST_CHUNK_SIZE, total).await?;
        if matches!(first.status(), StatusCode::FORBIDDEN | StatusCode::GONE) {
            resolved = resolve_direct(&state, &params, true).await?.0.for_compat(mp4);
            if start == 0 {
                if let Some(new_total) = resolved.content_length.filter(|t| *t > 0) {
                    total = new_total;
                }
            } else if resolved.content_length != Some(total) {
                return Err(AppError::Upstream("Audio changed while refreshing".into()));
            }
            first = fetch_chunk(&state, &resolved, start, FIRST_CHUNK_SIZE, total).await?;
        }
        if first.status() != StatusCode::PARTIAL_CONTENT {
            return Err(AppError::Upstream(format!("Audio stream returned HTTP {}", first.status())));
        }
        let next_from = start + FIRST_CHUNK_SIZE;
        let (st, rs) = (state.clone(), resolved.clone());
        let rest = futures_util::stream::iter((next_from..total).step_by(MAX_CHUNK_SIZE as usize))
            .map(move |from| {
                let (st, rs) = (st.clone(), rs.clone());
                async move {
                    let r = fetch_chunk(&st, &rs, from, MAX_CHUNK_SIZE, total)
                        .await
                        .map_err(std::io::Error::other)?;
                    if r.status() != StatusCode::PARTIAL_CONTENT {
                        return Err(std::io::Error::other(format!("upstream HTTP {}", r.status())));
                    }
                    Ok(r.bytes_stream().map_err(std::io::Error::other))
                }
            })
            .buffered(3)
            .try_flatten();
        let body = first
            .bytes_stream()
            .map_err(std::io::Error::other)
            .chain(rest);
        return Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_TYPE, resolved.content_type.as_str())
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::CONTENT_LENGTH, total - start)
            .header(header::CONTENT_RANGE, format!("bytes {start}-{}/{total}", total - 1))
            .body(Body::from_stream(body))
            .map_err(|e| AppError::Internal(e.to_string()));
    }

    let mut upstream = fetch_upstream(&state, &resolved, &req_headers).await?;

    // If a cached URL expired early (403/410), refresh once immediately
    let _ = was_cached;
    if matches!(upstream.status(), StatusCode::FORBIDDEN | StatusCode::GONE) {
        let (fresh, _) = resolve_direct(&state, &params, true).await?;
        resolved = fresh.for_compat(mp4);
        upstream = fetch_upstream(&state, &resolved, &req_headers).await?;
    }

    let status = upstream.status();
    if !status.is_success() && status != StatusCode::PARTIAL_CONTENT {
        return Err(AppError::Upstream(format!(
            "Audio stream returned HTTP {status}"
        )));
    }

    let mut builder = Response::builder().status(status);
    let headers_mut = builder
        .headers_mut()
        .ok_or_else(|| AppError::Internal("Failed to build response headers".into()))?;

    let content_type = upstream
        .headers()
        .get(header::CONTENT_TYPE)
        .cloned()
        .unwrap_or_else(|| {
            HeaderValue::from_str(&resolved.content_type)
                .unwrap_or_else(|_| HeaderValue::from_static("audio/mp4"))
        });

    headers_mut.insert(header::CONTENT_TYPE, content_type);
    headers_mut.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    headers_mut.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));

    if let Some(len) = upstream.headers().get(header::CONTENT_LENGTH) {
        headers_mut.insert(header::CONTENT_LENGTH, len.clone());
    }
    if let Some(range) = upstream.headers().get(header::CONTENT_RANGE) {
        headers_mut.insert(header::CONTENT_RANGE, range.clone());
    }

    let byte_stream = upstream.bytes_stream().map_err(std::io::Error::other);
    builder
        .body(Body::from_stream(byte_stream))
        .map_err(|e| AppError::Internal(e.to_string()))
}

/// Whole-file download for offline playback. The server pulls the file from YouTube in
/// several parallel ranges (one connection is throttled), then sends it in one response.
pub async fn download_audio(
    State(state): State<AppState>,
    Query(params): Query<StreamParams>,
) -> Result<Response, AppError> {
    let mp4 = params.wants_mp4();
    let (resolved_raw, _) = resolve_direct(&state, &params, false).await?;
    let mut resolved = resolved_raw.for_compat(mp4);
    let mut attempt = 0;
    let body = loop {
        match fetch_whole(&state, &resolved).await {
            Ok(b) => break b,
            Err(e) if attempt >= 2 => return Err(e),
            Err(_) => {
                attempt += 1;
                resolved = resolve_direct(&state, &params, true).await?.0.for_compat(mp4);
            }
        }
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, resolved.content_type.as_str())
        .header(header::CONTENT_LENGTH, body.len())
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Grom-Duration", resolved.duration_sec.unwrap_or(0))
        .header("Access-Control-Expose-Headers", "X-Grom-Duration")
        .body(Body::from(body))
        .map_err(|e| AppError::Internal(e.to_string()))
}

async fn fetch_whole(state: &AppState, resolved: &DirectAudioStream) -> Result<Bytes, AppError> {
    const PART: u64 = 512 * 1024;
    let total = resolved
        .content_length
        .filter(|t| *t > 0)
        .ok_or_else(|| AppError::Upstream("Unknown audio size".into()))?;
    let ranges: Vec<(u64, u64)> = (0..total)
        .step_by(PART as usize)
        .map(|start| (start, (start + PART).min(total) - 1))
        .collect();
    let parts = futures_util::stream::iter(ranges.into_iter().map(|(start, end)| {
        let req = state
            .http
            .get(&resolved.url)
            .header(header::USER_AGENT, &resolved.user_agent)
            .header(header::RANGE, format!("bytes={start}-{end}"));
        async move {
            for attempt in 0..3 {
                let res = async {
                    let resp = req.try_clone().expect("no body").send().await?;
                    if resp.status() != StatusCode::PARTIAL_CONTENT {
                        return Err(AppError::Upstream(format!(
                            "Audio download returned HTTP {}",
                            resp.status()
                        )));
                    }
                    let b = resp.bytes().await?;
                    if b.len() as u64 != end - start + 1 {
                        return Err(AppError::Upstream("Short audio chunk".into()));
                    }
                    Ok(b)
                }
                .await;
                match res {
                    Ok(b) => return Ok(b),
                    Err(e) if attempt == 2 => return Err(e),
                    Err(_) => tokio::time::sleep(Duration::from_millis(300)).await,
                }
            }
            unreachable!()
        }
    }))
    .buffered(8);
    let chunks: Vec<Bytes> = parts.try_collect().await?;
    let mut out = Vec::with_capacity(total as usize);
    for c in chunks {
        out.extend_from_slice(&c);
    }
    Ok(Bytes::from(out))
}

const MAX_CHUNK_SIZE: u64 = 1024 * 1024; // 1 MB bounded chunks

/// Start byte of a request for "everything from here on" (no Range, or `bytes=N-`).
fn open_range_start(headers: &HeaderMap) -> Option<u64> {
    let Some(range) = headers.get(header::RANGE) else {
        return Some(0);
    };
    let (start, end) = range.to_str().ok()?.trim().strip_prefix("bytes=")?.split_once('-')?;
    if end.is_empty() { start.parse().ok() } else { None }
}

async fn fetch_chunk(
    state: &AppState,
    resolved: &DirectAudioStream,
    from: u64,
    size: u64,
    total: u64,
) -> Result<reqwest::Response, AppError> {
    let end = (from + size).min(total) - 1;
    Ok(state
        .http
        .get(&resolved.url)
        .header(header::USER_AGENT, &resolved.user_agent)
        .header(header::RANGE, format!("bytes={from}-{end}"))
        .send()
        .await?)
}

async fn fetch_upstream(
    state: &AppState,
    resolved: &DirectAudioStream,
    req_headers: &HeaderMap,
) -> Result<reqwest::Response, AppError> {
    let mut req = state
        .http
        .get(&resolved.url)
        .header(header::USER_AGENT, &resolved.user_agent);

    let bounded = build_bounded_range(
        req_headers.get(header::RANGE).and_then(|v| v.to_str().ok()),
        resolved.content_length,
    );
    req = req.header(header::RANGE, bounded);

    Ok(req.send().await?)
}

fn build_bounded_range(range_hdr: Option<&str>, content_length: Option<u64>) -> String {
    let mut start: u64 = 0;
    let mut requested_end: Option<u64> = None;

    if let Some(hdr) = range_hdr
        && let Some(spec) = hdr.strip_prefix("bytes=")
        && let Some(first) = spec.split(',').next()
        && let Some((s, e)) = first.trim().split_once('-')
    {
        if !s.is_empty() {
            start = s.parse().unwrap_or(0);
            if !e.is_empty() {
                requested_end = e.parse().ok();
            }
        } else if !e.is_empty()
            && let (Ok(suffix), Some(total)) = (e.parse::<u64>(), content_length)
        {
            start = total.saturating_sub(suffix);
            requested_end = Some(total.saturating_sub(1));
        }
    }

    let max_end = match content_length {
        Some(total) if total > 0 => total - 1,
        _ => start + MAX_CHUNK_SIZE - 1,
    };

    let end = match requested_end {
        Some(e) => e.min(start + MAX_CHUNK_SIZE - 1).min(max_end),
        None => (start + MAX_CHUNK_SIZE - 1).min(max_end),
    };

    let safe_start = start.min(end);
    format!("bytes={safe_start}-{end}")
}

#[derive(Deserialize)]
pub struct HlsSegQuery {
    pub u: String,
}

/// Serves a rewritten audio-only HLS media playlist (`m3u8`) for instant, zero-403 playback & seeking.
pub async fn hls_playlist(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(params): Query<StreamParams>,
) -> Result<Response, AppError> {
    // Segment requests can't send headers, so each segment URL carries the caller's sign-in.
    let auth = crate::routes::auth::extract_bearer_token(&headers)
        .map(|t| format!("&token={}", urlencoding::encode(&t)))
        .unwrap_or_default();
    let (mut resolved, was_cached) = resolve_direct(&state, &params, false).await?;

    let mut hls_url = resolved.hls_manifest_url.clone();
    if hls_url.is_none() && was_cached {
        let (fresh, _) = resolve_direct(&state, &params, true).await?;
        resolved = fresh;
        hls_url = resolved.hls_manifest_url.clone();
    }

    let master_url = hls_url
        .ok_or_else(|| AppError::Upstream("Track has no HLS manifest available".into()))?;

    let master_resp = state
        .http
        .get(&master_url)
        .header(header::USER_AGENT, VISIONOS_USER_AGENT)
        .send()
        .await?;

    let master_text = if matches!(master_resp.status(), StatusCode::FORBIDDEN | StatusCode::GONE)
        && was_cached
    {
        let (fresh, _) = resolve_direct(&state, &params, true).await?;
        let fresh_url = fresh
            .hls_manifest_url
            .ok_or_else(|| AppError::Upstream("Track has no HLS manifest available".into()))?;
        state
            .http
            .get(&fresh_url)
            .header(header::USER_AGENT, VISIONOS_USER_AGENT)
            .send()
            .await?
            .text()
            .await?
    } else {
        master_resp.text().await?
    };

    // Pick the highest-quality TYPE=AUDIO variant from the master manifest
    static URI_RE: OnceLock<Regex> = OnceLock::new();
    let uri_re = URI_RE.get_or_init(|| Regex::new(r#"URI="([^"]+)""#).expect("valid"));

    let audio_uri = master_text
        .lines()
        .filter(|l| l.contains("TYPE=AUDIO"))
        .filter_map(|l| uri_re.captures(l).and_then(|c| c.get(1)).map(|m| m.as_str()))
        .last()
        .ok_or_else(|| AppError::Upstream("No audio variant found in HLS manifest".into()))?;

    let media_text = state
        .http
        .get(audio_uri)
        .header(header::USER_AGENT, VISIONOS_USER_AGENT)
        .send()
        .await?
        .text()
        .await?;

    // Rewrite segment & init-map URLs so they proxy cleanly through /api/hls/seg
    let mut rewritten = String::with_capacity(media_text.len() + 1024);
    for line in media_text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
            rewritten.push_str("/api/hls/seg?u=");
            rewritten.push_str(&urlencoding::encode(trimmed));
            rewritten.push_str(&auth);
            rewritten.push('\n');
        } else if trimmed.starts_with("#EXT-X-MAP:") {
            let replaced = uri_re.replace_all(trimmed, |caps: &regex::Captures| {
                let raw = &caps[1];
                format!(r#"URI="/api/hls/seg?u={}{auth}""#, urlencoding::encode(raw))
            });
            rewritten.push_str(&replaced);
            rewritten.push('\n');
        } else {
            rewritten.push_str(line);
            rewritten.push('\n');
        }
    }

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(rewritten))
        .map_err(|e| AppError::Internal(e.to_string()))
}

/// Proxies an individual HLS audio segment from YouTube's CDN.
pub async fn hls_segment(
    State(state): State<AppState>,
    Query(params): Query<HlsSegQuery>,
) -> Result<Response, AppError> {
    let parsed = Url::parse(&params.u)
        .map_err(|_| AppError::BadRequest("Invalid segment URL".into()))?;
    let host = parsed.host_str().unwrap_or("");
    let allowed = host.ends_with(".googlevideo.com")
        || host == "googlevideo.com"
        || host.ends_with(".youtube.com");
    if parsed.scheme() != "https" || !allowed {
        return Err(AppError::BadRequest("Segment host not allowed".into()));
    }

    let upstream = state
        .http
        .get(&params.u)
        .header(header::USER_AGENT, VISIONOS_USER_AGENT)
        .send()
        .await?;

    let status = upstream.status();
    if !status.is_success() {
        return Err(AppError::Upstream(format!(
            "HLS segment returned HTTP {status}"
        )));
    }

    let content_type = upstream
        .headers()
        .get(header::CONTENT_TYPE)
        .cloned()
        .unwrap_or_else(|| HeaderValue::from_static("video/mp2t"));

    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CACHE_CONTROL, "public, max-age=3600");

    if let Some(len) = upstream.headers().get(header::CONTENT_LENGTH) {
        builder = builder.header(header::CONTENT_LENGTH, len.clone());
    }

    let byte_stream = upstream.bytes_stream().map_err(std::io::Error::other);
    builder
        .body(Body::from_stream(byte_stream))
        .map_err(|e| AppError::Internal(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_range_start_reads_open_ranges_only() {
        let mut h = HeaderMap::new();
        assert_eq!(open_range_start(&h), Some(0));
        h.insert(header::RANGE, HeaderValue::from_static("bytes=0-"));
        assert_eq!(open_range_start(&h), Some(0));
        h.insert(header::RANGE, HeaderValue::from_static("bytes=5000-"));
        assert_eq!(open_range_start(&h), Some(5000));
        h.insert(header::RANGE, HeaderValue::from_static("bytes=0-1"));
        assert_eq!(open_range_start(&h), None);
        h.insert(header::RANGE, HeaderValue::from_static("bytes=-500"));
        assert_eq!(open_range_start(&h), None);
    }
}
