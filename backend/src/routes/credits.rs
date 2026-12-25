use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
};

use axum::{
    Json,
    extract::{Query, State},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{AppState, error::AppError, limits::cut_query};

#[derive(Deserialize)]
pub struct CreditsQuery {
    pub title: String,
    pub artist: String,
}

#[derive(Serialize, Clone, Default)]
pub struct CreditsResponse {
    pub lyricists: Vec<String>,
    pub composers: Vec<String>,
    pub producers: Vec<String>,
    /// Wrote both music and words (MusicBrainz "writer").
    pub writers: Vec<String>,
}

const MB: &str = "https://musicbrainz.org/ws/2";
// MusicBrainz asks for an identifying user agent and allows ~1 request/s.
const UA: &str = "Grom/0.1";

const MAX_CACHED: usize = 5_000;

// shortcut: in memory and emptied when full, move to the database if that happens often.
fn cache() -> &'static Mutex<HashMap<String, CreditsResponse>> {
    static C: OnceLock<Mutex<HashMap<String, CreditsResponse>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

pub async fn get_credits(
    State(state): State<AppState>,
    Query(mut params): Query<CreditsQuery>,
) -> Result<Json<CreditsResponse>, AppError> {
    cut_query([&mut params.title, &mut params.artist]);
    let title = params.title.trim();
    let artist = params.artist.trim();
    if title.is_empty() {
        return Err(AppError::BadRequest("Missing title".into()));
    }
    let key = format!("{}\n{}", title.to_lowercase(), artist.to_lowercase());
    if let Some(hit) = cache().lock().unwrap().get(&key) {
        return Ok(Json(hit.clone()));
    }

    let credits = fetch(&state.http, title, artist).await;
    // Only cache real answers, so a MusicBrainz hiccup can be retried.
    if let Some(c) = &credits {
        let mut cache = cache().lock().unwrap();
        if cache.len() >= MAX_CACHED {
            cache.clear();
        }
        cache.insert(key, c.clone());
    }
    Ok(Json(credits.unwrap_or_default()))
}

/// None means MusicBrainz could not be reached; Some(empty) means it has no credits.
async fn fetch(http: &reqwest::Client, title: &str, artist: &str) -> Option<CreditsResponse> {
    let clean = |s: &str| s.replace(['"', '\\'], " ");
    // First listed artist only: "A, B feat. C" rarely matches as a whole.
    let main_artist = artist
        .split([',', '&'])
        .next()
        .unwrap_or(artist)
        .split(" feat")
        .next()
        .unwrap_or(artist)
        .trim();
    let mut query = format!("recording:\"{}\"", clean(title));
    if !main_artist.is_empty() {
        query += &format!(" AND artist:\"{}\"", clean(main_artist));
    }
    let search: Value = http
        .get(format!("{MB}/recording"))
        .header("User-Agent", UA)
        .query(&[("query", query.as_str()), ("limit", "5"), ("fmt", "json")])
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()?;

    let ids: Vec<&str> = search["recordings"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter(|r| r["score"].as_u64().unwrap_or(0) >= 90)
                .filter_map(|r| r["id"].as_str())
                .collect()
        })
        .unwrap_or_default();

    // The top hit often lacks relationships while another release of the same song has them.
    for id in ids.into_iter().take(3) {
        let rec: Value = http
            .get(format!("{MB}/recording/{id}"))
            .header("User-Agent", UA)
            .query(&[("inc", "artist-rels+work-rels+work-level-rels"), ("fmt", "json")])
            .send()
            .await
            .ok()?
            .error_for_status()
            .ok()?
            .json()
            .await
            .ok()?;
        let c = parse(&rec);
        if !(c.lyricists.is_empty() && c.composers.is_empty() && c.producers.is_empty() && c.writers.is_empty()) {
            return Some(c);
        }
    }
    Some(CreditsResponse::default())
}

fn parse(rec: &Value) -> CreditsResponse {
    let mut c = CreditsResponse::default();
    let push = |list: &mut Vec<String>, rel: &Value| {
        if let Some(name) = rel["artist"]["name"].as_str()
            && !list.iter().any(|n| n == name)
        {
            list.push(name.to_string());
        }
    };
    for rel in rec["relations"].as_array().into_iter().flatten() {
        match rel["type"].as_str() {
            Some("producer") => push(&mut c.producers, rel),
            Some("performance") => {
                for wrel in rel["work"]["relations"].as_array().into_iter().flatten() {
                    match wrel["type"].as_str() {
                        Some("composer") => push(&mut c.composers, wrel),
                        Some("lyricist") => push(&mut c.lyricists, wrel),
                        Some("writer") => push(&mut c.writers, wrel),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    c
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_producers_and_work_credits() {
        let rec = serde_json::json!({
            "relations": [
                { "type": "producer", "artist": { "name": "P" } },
                { "type": "performance", "work": { "relations": [
                    { "type": "composer", "artist": { "name": "C" } },
                    { "type": "lyricist", "artist": { "name": "L" } },
                    { "type": "writer", "artist": { "name": "W" } },
                    { "type": "writer", "artist": { "name": "W" } }
                ]}}
            ]
        });
        let c = parse(&rec);
        assert_eq!(c.producers, ["P"]);
        assert_eq!(c.composers, ["C"]);
        assert_eq!(c.lyricists, ["L"]);
        assert_eq!(c.writers, ["W"]);
    }
}
