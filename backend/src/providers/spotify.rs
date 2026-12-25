use regex::Regex;
use reqwest::{Client, redirect::Policy};
use serde_json::Value;
use std::sync::OnceLock;
use url::Url;

use crate::{
    error::AppError,
    limits::is_spotify_id,
    models::{LinkResource, ResourceKind, Track},
};

#[derive(Clone)]
pub struct SpotifyResolver {
    http: Client,
    /// For short links: goes where they lead only while that is Spotify.
    short_links: Client,
}

/// An ordinary https address on a host of Spotify's.
fn is_spotifys(url: &Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && (matches!(host, "spotify.link" | "spoti.fi" | "spotify.com") || host.ends_with(".spotify.com"))
}

#[derive(Debug, Clone)]
pub struct ParsedSpotifyUrl {
    pub kind: ResourceKind,
    pub kind_str: String,
    pub id: String,
}

impl SpotifyResolver {
    pub fn new(http: Client) -> Self {
        let policy = Policy::custom(|attempt| {
            if attempt.previous().len() > 5 || !is_spotifys(attempt.url()) {
                attempt.error("not a Spotify link")
            } else {
                attempt.follow()
            }
        });
        let short_links = Client::builder()
            .redirect(policy)
            .timeout(std::time::Duration::from_secs(15))
            .build()
            .expect("Failed to build HTTP client");
        Self { http, short_links }
    }

    pub fn is_spotify_url(input: &str) -> bool {
        let trimmed = input.trim();
        Url::parse(trimmed).is_ok_and(|url| is_spotifys(&url))
    }

    pub async fn parse_url(&self, raw_url: &str) -> Result<ParsedSpotifyUrl, AppError> {
        let mut target = raw_url.trim().to_string();

        // Follow redirects for short links (spotify.link / spoti.fi)
        if let Ok(u) = Url::parse(&target)
            && matches!(u.host_str(), Some("spotify.link" | "spoti.fi"))
        {
            let resp = self
                .short_links
                .get(u)
                .header("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36")
                .send()
                .await
                .map_err(|_| AppError::BadRequest("Could not open this Spotify link".into()))?;
            target = resp.url().to_string();
        }

        let parsed =
            Url::parse(&target).ok().filter(is_spotifys).ok_or_else(|| AppError::BadRequest("Invalid Spotify URL".into()))?;
        let segments: Vec<&str> = parsed
            .path_segments()
            .map(|s| s.filter(|p| !p.is_empty()).collect())
            .unwrap_or_default();

        // Skip optional locale segment like /intl-en/track/... or /embed/track/...
        let mut idx = 0;
        while idx < segments.len()
            && (segments[idx].starts_with("intl-")
                || segments[idx] == "embed"
                || segments[idx] == "user")
        {
            if segments[idx] == "user" {
                idx += 2;
            } else {
                idx += 1;
            }
        }

        let (Some(kind_seg), Some(id_seg)) = (segments.get(idx), segments.get(idx + 1)) else {
            return Err(AppError::BadRequest(
                "Unsupported Spotify link format (expected track, album, playlist, or artist)"
                    .into(),
            ));
        };

        let kind = match *kind_seg {
            "track" => ResourceKind::Track,
            "album" => ResourceKind::Album,
            "playlist" => ResourceKind::Playlist,
            "artist" => ResourceKind::Artist,
            other => {
                return Err(AppError::BadRequest(format!(
                    "Unsupported Spotify resource type: {other}"
                )));
            }
        };

        Ok(ParsedSpotifyUrl {
            kind,
            kind_str: (*kind_seg).to_string(),
            id: (*id_seg).to_string(),
        })
    }

    pub async fn resolve_url(&self, raw_url: &str) -> Result<LinkResource, AppError> {
        let parsed = self.parse_url(raw_url).await?;
        self.resolve_by_kind_id(&parsed.kind_str, &parsed.id).await
    }

    pub async fn resolve_by_kind_id(
        &self,
        kind_str: &str,
        id: &str,
    ) -> Result<LinkResource, AppError> {
        let kind = match kind_str {
            "track" => ResourceKind::Track,
            "album" => ResourceKind::Album,
            "playlist" => ResourceKind::Playlist,
            "artist" => ResourceKind::Artist,
            other => {
                return Err(AppError::BadRequest(format!(
                    "Unsupported Spotify resource type: {other}"
                )));
            }
        };

        if !is_spotify_id(id) {
            return Err(AppError::BadRequest("Invalid Spotify link".into()));
        }

        let embed_url = format!("https://open.spotify.com/embed/{kind_str}/{id}");
        let external_url = format!("https://open.spotify.com/{kind_str}/{id}");

        let html = self
            .http
            .get(&embed_url)
            .header(
                "User-Agent",
                "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            )
            .send()
            .await?
            .text()
            .await?;

        if let Some(entity) = extract_next_data_entity(&html) {
            let mut resource = parse_embed_entity(kind, id, external_url, &entity);
            // The embed page caps playlists at 100 tracks; page the rest through the web player's API.
            if matches!(resource.kind, ResourceKind::Playlist)
                && resource.tracks.len() >= 100
                && let Some(token) = extract_session_token(&html)
            {
                self.append_playlist_tracks(id, &token, &mut resource.tracks).await;
            }
            return Ok(resource);
        }

        // Fallback to oEmbed if __NEXT_DATA__ wasn't found
        let oembed_url = format!(
            "https://open.spotify.com/oembed?url={}",
            urlencoding::encode(&external_url)
        );
        let oembed: Value = self.http.get(&oembed_url).send().await?.json().await?;
        let title = oembed
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("Spotify Item")
            .to_string();
        let cover_url = oembed
            .get("thumbnail_url")
            .and_then(|v| v.as_str())
            .map(String::from);

        let tracks = if matches!(kind, ResourceKind::Track) {
            vec![Track {
                id: format!("sp:{id}"),
                title: title.clone(),
                artist: String::new(),
                album: None,
                duration_sec: None,
                cover_url: cover_url.clone(),
                source: "spotify".to_string(),
                source_url: Some(external_url.clone()),
                youtube_id: None,
                spotify_id: Some(id.to_string()),
            }]
        } else {
            vec![]
        };

        Ok(LinkResource {
            kind,
            source: "spotify".to_string(),
            id: id.to_string(),
            title,
            subtitle: None,
            description: None,
            cover_url,
            external_url: Some(external_url),
            tracks,
            albums: vec![],
            related_artists: vec![],
        })
    }
}

fn next_data(html: &str) -> Option<Value> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r#"(?s)<script\s+id="__NEXT_DATA__"\s+type="application/json">(.*?)</script>"#)
            .expect("valid regex")
    });
    let caps = re.captures(html)?;
    serde_json::from_str(caps.get(1)?.as_str()).ok()
}

fn extract_next_data_entity(html: &str) -> Option<Value> {
    next_data(html)?
        .pointer("/props/pageProps/state/data/entity")
        .cloned()
}

fn extract_session_token(html: &str) -> Option<String> {
    next_data(html)?
        .pointer("/props/pageProps/state/settings/session/accessToken")?
        .as_str()
        .map(String::from)
}

// shortcut: Spotify rotates this persisted-query hash; if it stops working, imports fall back to the first 100 tracks. Grab the new one from open.spotify.com's network tab.
const FETCH_PLAYLIST_HASH: &str = "19ff1327c29e99c208c86d7a9d8f1929cfdf3d3202a0ff4253c821f1901aa94d";

impl SpotifyResolver {
    async fn append_playlist_tracks(&self, id: &str, token: &str, tracks: &mut Vec<Track>) {
        let mut offset = tracks.len();
        loop {
            let body = serde_json::json!({
                "operationName": "fetchPlaylist",
                "variables": {
                    "uri": format!("spotify:playlist:{id}"),
                    "offset": offset,
                    "limit": 100,
                    "enableWatchFeedEntrypoint": false
                },
                "extensions": {"persistedQuery": {"version": 1, "sha256Hash": FETCH_PLAYLIST_HASH}}
            });
            let resp = self
                .http
                .post("https://api-partner.spotify.com/pathfinder/v2/query")
                .bearer_auth(token)
                .json(&body)
                .send()
                .await;
            let Ok(resp) = resp else { return };
            let Ok(page) = resp.json::<Value>().await else { return };
            let Some(items) = page
                .pointer("/data/playlistV2/content/items")
                .and_then(|v| v.as_array())
            else {
                tracing::warn!("spotify playlist paging failed at offset {offset}");
                return;
            };
            if items.is_empty() {
                return;
            }
            offset += items.len();
            tracks.extend(items.iter().filter_map(|it| parse_pathfinder_track(it.pointer("/itemV2/data")?)));
            let total = page
                .pointer("/data/playlistV2/content/totalCount")
                .and_then(|v| v.as_u64())
                .unwrap_or(0) as usize;
            if offset >= total {
                return;
            }
        }
    }
}

fn parse_pathfinder_track(data: &Value) -> Option<Track> {
    let sid = data.get("uri")?.as_str()?.strip_prefix("spotify:track:")?.to_string();
    let artist = data
        .pointer("/artists/items")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.pointer("/profile/name").and_then(|n| n.as_str()))
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();
    Some(Track {
        id: format!("sp:{sid}"),
        title: data.get("name")?.as_str()?.to_string(),
        artist,
        album: None,
        duration_sec: data
            .pointer("/trackDuration/totalMilliseconds")
            .and_then(|v| v.as_u64())
            .map(|ms| ms / 1000),
        cover_url: None,
        source: "spotify".to_string(),
        source_url: Some(format!("https://open.spotify.com/track/{sid}")),
        youtube_id: None,
        spotify_id: Some(sid),
    })
}

fn pick_best_image(entity: &Value) -> Option<String> {
    let sources = entity
        .pointer("/visualIdentity/image")
        .or_else(|| entity.pointer("/coverArt/sources"))
        .and_then(|v| v.as_array())?;

    sources
        .iter()
        .max_by_key(|item| {
            item.get("maxWidth")
                .or_else(|| item.get("width"))
                .and_then(|v| v.as_u64())
                .unwrap_or(0)
        })
        .and_then(|item| item.get("url"))
        .and_then(|v| v.as_str())
        .map(String::from)
}

fn parse_artists_array(val: &Value) -> Option<String> {
    let arr = val.as_array()?;
    let names: Vec<&str> = arr
        .iter()
        .filter_map(|a| a.get("name").and_then(|n| n.as_str()))
        .collect();
    if names.is_empty() {
        None
    } else {
        Some(names.join(", "))
    }
}

fn parse_embed_entity(
    kind: ResourceKind,
    id: &str,
    external_url: String,
    entity: &Value,
) -> LinkResource {
    let title = entity
        .get("name")
        .or_else(|| entity.get("title"))
        .and_then(|v| v.as_str())
        .unwrap_or("Unknown")
        .to_string();

    let subtitle = entity
        .get("subtitle")
        .and_then(|v| v.as_str())
        .map(String::from)
        .or_else(|| entity.get("artists").and_then(parse_artists_array));

    let cover_url = pick_best_image(entity);

    let mut tracks = Vec::new();

    if matches!(kind, ResourceKind::Track) {
        let artist = subtitle.clone().unwrap_or_default();
        let duration_sec = entity
            .get("duration")
            .and_then(|v| v.as_u64())
            .map(|ms| ms / 1000);
        tracks.push(Track {
            id: format!("sp:{id}"),
            title: title.clone(),
            artist,
            album: None,
            duration_sec,
            cover_url: cover_url.clone(),
            source: "spotify".to_string(),
            source_url: Some(external_url.clone()),
            youtube_id: None,
            spotify_id: Some(id.to_string()),
        });
    } else if let Some(list) = entity.get("trackList").and_then(|v| v.as_array()) {
        let album_for_tracks = if matches!(kind, ResourceKind::Album) {
            Some(title.clone())
        } else {
            None
        };
        let track_cover_fallback = if matches!(kind, ResourceKind::Album) {
            cover_url.clone()
        } else {
            None
        };
        for (i, item) in list.iter().enumerate() {
            let t_title = item
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("Unknown Track")
                .to_string();
            let t_artist = item
                .get("subtitle")
                .and_then(|v| v.as_str())
                .map(|s| s.replace('\u{00a0}', " "))
                .unwrap_or_else(|| subtitle.clone().unwrap_or_default());
            let duration_sec = item
                .get("duration")
                .and_then(|v| v.as_u64())
                .map(|ms| ms / 1000);
            let uri = item.get("uri").and_then(|v| v.as_str());
            let sp_track_id = uri
                .and_then(|u| u.strip_prefix("spotify:track:"))
                .map(String::from)
                .or_else(|| item.get("uid").and_then(|v| v.as_str()).map(String::from));

            let track_id = sp_track_id
                .as_ref()
                .map(|sid| format!("sp:{sid}"))
                .unwrap_or_else(|| format!("sp:{id}:{i}"));

            let track_url = sp_track_id
                .as_ref()
                .map(|sid| format!("https://open.spotify.com/track/{sid}"));

            tracks.push(Track {
                id: track_id,
                title: t_title,
                artist: t_artist,
                album: album_for_tracks.clone(),
                duration_sec,
                cover_url: track_cover_fallback.clone(),
                source: "spotify".to_string(),
                source_url: track_url,
                youtube_id: None,
                spotify_id: sp_track_id,
            });
        }
    }

    LinkResource {
        kind,
        source: "spotify".to_string(),
        id: id.to_string(),
        title,
        subtitle,
        description: entity
            .get("description")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(String::from),
        cover_url,
        external_url: Some(external_url),
        tracks,
        albums: vec![],
        related_artists: vec![],
    }
}
