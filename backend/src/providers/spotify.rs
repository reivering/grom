use regex::Regex;
use reqwest::Client;
use serde_json::Value;
use std::sync::OnceLock;
use url::Url;

use crate::{
    error::AppError,
    models::{LinkResource, ResourceKind, Track},
};

#[derive(Clone)]
pub struct SpotifyResolver {
    http: Client,
}

#[derive(Debug, Clone)]
pub struct ParsedSpotifyUrl {
    pub kind: ResourceKind,
    pub kind_str: String,
    pub id: String,
}

impl SpotifyResolver {
    pub fn new(http: Client) -> Self {
        Self { http }
    }

    pub fn is_spotify_url(input: &str) -> bool {
        let trimmed = input.trim();
        let Ok(parsed) = Url::parse(trimmed) else {
            return false;
        };
        let Some(host) = parsed.host_str() else {
            return false;
        };
        matches!(
            host,
            "open.spotify.com" | "play.spotify.com" | "spotify.link" | "spoti.fi"
        ) || host.ends_with(".spotify.com")
    }

    pub async fn parse_url(&self, raw_url: &str) -> Result<ParsedSpotifyUrl, AppError> {
        let mut target = raw_url.trim().to_string();

        // Follow redirects for short links (spotify.link / spoti.fi)
        if let Ok(u) = Url::parse(&target)
            && matches!(u.host_str(), Some("spotify.link" | "spoti.fi"))
        {
            let resp = self
                .http
                .get(&target)
                .header("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36")
                .send()
                .await?;
            target = resp.url().to_string();
        }

        let parsed =
            Url::parse(&target).map_err(|_| AppError::BadRequest("Invalid Spotify URL".into()))?;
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
            return Ok(parse_embed_entity(kind, id, external_url, &entity));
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

fn extract_next_data_entity(html: &str) -> Option<Value> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r#"(?s)<script\s+id="__NEXT_DATA__"\s+type="application/json">(.*?)</script>"#)
            .expect("valid regex")
    });
    let caps = re.captures(html)?;
    let json_str = caps.get(1)?.as_str();
    let root: Value = serde_json::from_str(json_str).ok()?;
    root.pointer("/props/pageProps/state/data/entity").cloned()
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
