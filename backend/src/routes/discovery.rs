use axum::{
    Json,
    extract::{Query, State},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    time::{Duration, Instant},
};

use crate::{
    AppState,
    error::AppError,
    limits::{MAX_QUERY, cut, cut_query},
    models::{ArtistSummary, Track},
    routes::auth::User,
};

#[derive(Clone, Debug, Serialize)]
pub struct TasteArtist {
    pub id: Option<String>,
    pub name: String,
    pub image_url: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct BecauseShelf {
    pub seed_artist: String,
    pub tracks: Vec<Track>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Mix {
    pub title: String,
    pub subtitle: String,
    pub cover_url: Option<String>,
    pub tracks: Vec<Track>,
}

#[derive(Clone, Debug, Serialize)]
pub struct DiscoveryResponse {
    pub top_artists: Vec<TasteArtist>,
    pub mixes: Vec<Mix>,
    pub made_for_you: Vec<Track>,
    pub because_you_like: Option<BecauseShelf>,
    pub related_artists: Vec<ArtistSummary>,
}

#[derive(Clone)]
pub struct CachedDiscovery {
    pub data: DiscoveryResponse,
    pub expires_at: Instant,
}

#[derive(Deserialize)]
pub struct DiscoveryQuery {
    pub refresh: Option<bool>,
}

pub async fn get_discovery(
    State(state): State<AppState>,
    User(user): User,
    Query(params): Query<DiscoveryQuery>,
) -> Result<Json<DiscoveryResponse>, AppError> {
    let uid = user.id;
    // Asking for fresh ones too often gets the ones from before.
    let force_refresh = params.refresh.unwrap_or(false) && state.limits.refreshes.take(&uid).is_ok();
    if !force_refresh {
        let guard = state.discovery_cache.read().await;
        if let Some(cached) = guard.get(&uid)
            && cached.expires_at > Instant::now()
        {
            return Ok(Json(cached.data.clone()));
        }
    }

    let who = uid.clone();
    let profile = state.db.run(move |db| db.compute_taste_profile(&who)).await?;
    if profile.top_artists.is_empty() {
        let charts = state.deezer.get_chart_tracks(18).await.unwrap_or_default();
        return Ok(Json(DiscoveryResponse {
            top_artists: vec![],
            mixes: vec![],
            made_for_you: charts,
            because_you_like: None,
            related_artists: vec![],
        }));
    }

    // Resolve top 6 taste artists on Deezer in parallel
    let seed_names: Vec<String> = profile.top_artists.iter().take(6).cloned().collect();
    let mut resolved_seeds: Vec<ArtistSummary> = Vec::new();
    let mut handles = Vec::new();
    for name in &seed_names {
        let dz = state.deezer.clone();
        let q = name.clone();
        handles.push(tokio::spawn(async move {
            dz.search_artists(&q, 1)
                .await
                .ok()
                .and_then(|v| v.into_iter().next())
        }));
    }
    for h in handles {
        // Two taste names can resolve to the same artist ("Future" / "Future & Metro Boomin").
        if let Ok(Some(artist)) = h.await
            && !resolved_seeds.iter().any(|a| a.id == artist.id)
        {
            resolved_seeds.push(artist);
        }
    }

    let top_artists: Vec<TasteArtist> = resolved_seeds
        .iter()
        .map(|a| TasteArtist {
            id: Some(a.id.clone()),
            name: a.name.clone(),
            image_url: a.image_url.clone(),
        })
        .collect();

    // Fetch radio + related artists in parallel for up to 4 seed artists
    let mut radio_handles = Vec::new();
    let mut related_handles = Vec::new();
    for seed in resolved_seeds.iter().take(6) {
        let dz1 = state.deezer.clone();
        let id1 = seed.id.clone();
        radio_handles.push(tokio::spawn(async move {
            dz1.get_artist_radio(&id1, 40).await.unwrap_or_default()
        }));

        let dz2 = state.deezer.clone();
        let id2 = seed.id.clone();
        related_handles.push(tokio::spawn(async move {
            dz2.get_related_artists(&id2, 8).await.unwrap_or_default()
        }));
    }

    let mut radio_lists: Vec<Vec<Track>> = Vec::new();
    for h in radio_handles {
        radio_lists.push(h.await.unwrap_or_default());
    }

    let mut related_pool: Vec<ArtistSummary> = Vec::new();
    let known_artist_set: HashSet<String> = profile
        .top_artists
        .iter()
        .take(10)
        .map(|a| a.to_lowercase())
        .collect();
    let mut seen_related: HashSet<String> = HashSet::new();

    for h in related_handles {
        for artist in h.await.unwrap_or_default() {
            let low = artist.name.to_lowercase();
            if !known_artist_set.contains(&low) && seen_related.insert(low) {
                related_pool.push(artist);
            }
        }
    }
    related_pool.truncate(14);

    // Interleave radio tracks across seeds for a balanced "Made for you" mix,
    // prioritizing tracks the user hasn't already liked/played
    let mut made_for_you: Vec<Track> = Vec::new();
    let mut seen_tracks: HashSet<String> = HashSet::new();
    let max_len = radio_lists.iter().map(|v| v.len()).max().unwrap_or(0);

    for i in 0..max_len {
        for list in &radio_lists {
            if let Some(t) = list.get(i) {
                let sig = format!("{}::{}", t.artist.to_lowercase(), t.title.to_lowercase());
                if !profile.known_titles.contains(&sig) && seen_tracks.insert(sig) {
                    made_for_you.push(t.clone());
                    if made_for_you.len() >= 20 {
                        break;
                    }
                }
            }
        }
        if made_for_you.len() >= 20 {
            break;
        }
    }

    // Fill with familiar radio tracks if everything was already known
    if made_for_you.len() < 12 {
        for list in &radio_lists {
            for t in list {
                let sig = format!("{}::{}", t.artist.to_lowercase(), t.title.to_lowercase());
                if seen_tracks.insert(sig) {
                    made_for_you.push(t.clone());
                    if made_for_you.len() >= 20 {
                        break;
                    }
                }
            }
        }
    }

    // "Because you listen to {Top Artist}" shelf using the #1 seed's radio
    let because_you_like = resolved_seeds.first().and_then(|seed| {
        let mut shelf_tracks = Vec::new();
        let mut shelf_seen = HashSet::new();
        if let Some(first_radio) = radio_lists.first() {
            for t in first_radio {
                let sig = format!("{}::{}", t.artist.to_lowercase(), t.title.to_lowercase());
                if shelf_seen.insert(sig) {
                    shelf_tracks.push(t.clone());
                }
            }
        }
        if shelf_tracks.is_empty() {
            None
        } else {
            shelf_tracks.truncate(14);
            Some(BecauseShelf {
                seed_artist: seed.name.clone(),
                tracks: shelf_tracks,
            })
        }
    });

    // One playlist per taste artist, like a daily mix: that artist's radio, deduped.
    let mixes: Vec<Mix> = resolved_seeds
        .iter()
        .zip(&radio_lists)
        .filter_map(|(seed, radio)| {
            let mut seen = HashSet::new();
            let tracks: Vec<Track> = radio
                .iter()
                .filter(|t| seen.insert(format!("{}::{}", t.artist.to_lowercase(), t.title.to_lowercase())))
                .cloned()
                .collect();
            if tracks.len() < 5 {
                return None;
            }
            let mut others: Vec<&str> = Vec::new();
            for t in &tracks {
                let a = t.artist.split(',').next().unwrap_or("").trim();
                if !a.is_empty() && !a.eq_ignore_ascii_case(&seed.name) && !others.contains(&a) {
                    others.push(a);
                }
            }
            others.truncate(3);
            Some(Mix {
                title: format!("{} Mix", seed.name),
                subtitle: if others.is_empty() {
                    seed.name.clone()
                } else {
                    format!("{}, {} and more", seed.name, others.join(", "))
                },
                cover_url: seed.image_url.clone(),
                tracks,
            })
        })
        .collect();

    let data = DiscoveryResponse {
        top_artists,
        mixes,
        made_for_you,
        because_you_like,
        related_artists: related_pool,
    };

    {
        let mut guard = state.discovery_cache.write().await;
        guard.insert(
            uid,
            CachedDiscovery {
                data: data.clone(),
                expires_at: Instant::now() + Duration::from_secs(20 * 60),
            },
        );
    }

    Ok(Json(data))
}

#[derive(Deserialize)]
pub struct AutoplayRequest {
    pub artist: String,
    pub title: String,
    #[serde(default)]
    pub exclude_ids: Vec<String>,
    #[serde(default)]
    pub exclude_titles: Vec<String>,
    pub limit: Option<usize>,
}

/// Of the songs in the queue, the last ones count.
const MAX_EXCLUDED: usize = 5_000;

/// Returns similar tracks for seamless Spotify-style Autoplay / Endless Radio.
pub async fn autoplay(
    State(state): State<AppState>,
    User(user): User,
    Json(mut req): Json<AutoplayRequest>,
) -> Result<Json<Vec<Track>>, AppError> {
    cut_query([&mut req.artist, &mut req.title]);
    let limit = req.limit.unwrap_or(8).clamp(1, 20);
    let primary_artist = req
        .artist
        .split([',', '&', ';'])
        .next()
        .unwrap_or(&req.artist)
        .trim();

    let mut excluded_ids: HashSet<String> = req.exclude_ids.into_iter().rev().take(MAX_EXCLUDED).collect();
    let mut excluded_sigs: HashSet<String> = req
        .exclude_titles
        .into_iter()
        .rev()
        .take(MAX_EXCLUDED)
        .map(|mut s| {
            cut(&mut s, MAX_QUERY);
            s.to_lowercase()
        })
        .collect();
    excluded_sigs.insert(req.title.to_lowercase());

    let mut pool: Vec<Track> = Vec::new();

    // 1. Find the seed artist on Deezer and pull their Artist Radio + top tracks of top 2 related artists
    if !primary_artist.is_empty()
        && let Ok(artists) = state.deezer.search_artists(primary_artist, 1).await
        && let Some(seed) = artists.into_iter().next()
    {
        let (radio_res, related_res) = tokio::join!(
            state.deezer.get_artist_radio(&seed.id, 25),
            state.deezer.get_related_artists(&seed.id, 4),
        );

        if let Ok(radio) = radio_res {
            pool.extend(radio);
        }

        if let Ok(related) = related_res {
            let mut rel_handles = Vec::new();
            for ra in related.into_iter().take(3) {
                let dz = state.deezer.clone();
                let rid = ra.id;
                rel_handles.push(tokio::spawn(async move {
                    dz.get_artist_top_tracks(&rid, 5).await.unwrap_or_default()
                }));
            }
            for h in rel_handles {
                pool.extend(h.await.unwrap_or_default());
            }
        }
    }

    let profile = state.db.run(move |db| db.compute_taste_profile(&user.id)).await.ok();

    // 2. Fallback to taste profile if seed artist didn't resolve
    if pool.is_empty()
        && let Some(top_artist) = profile.as_ref().and_then(|p| p.top_artists.first())
        && let Ok(artists) = state.deezer.search_artists(top_artist, 1).await
        && let Some(seed) = artists.into_iter().next()
        && let Ok(radio) = state.deezer.get_artist_radio(&seed.id, 20).await
    {
        pool.extend(radio);
    }

    let known_titles = profile.map(|p| p.known_titles).unwrap_or_default();

    // Deduplicate, shuffle for freshness, and prefer tracks NOT already in the user's imported playlists / liked songs
    let mut per_artist: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut selected: Vec<Track> = Vec::new();

    // Deterministic-free lightweight shuffle using current nanosecond clock
    let mut rng_state: u64 = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0x9e3779b97f4a7c15);
    for i in (1..pool.len()).rev() {
        rng_state ^= rng_state << 13;
        rng_state ^= rng_state >> 7;
        rng_state ^= rng_state << 17;
        let j = (rng_state as usize) % (i + 1);
        pool.swap(i, j);
    }

    // Prioritize: (0) fresh tracks by similar artists, (1) fresh tracks by same artist, (2) already-known tracks
    let seed_low = primary_artist.to_lowercase();
    pool.sort_by_key(|t| {
        let sig = format!("{}::{}", t.artist.to_lowercase(), t.title.to_lowercase());
        let is_known = known_titles.contains(&sig);
        let is_same_artist = t.artist.to_lowercase().contains(&seed_low);
        (is_known, is_same_artist)
    });

    for track in pool {
        let title_low = track.title.to_lowercase();
        let artist_low = track.artist.to_lowercase();
        if excluded_ids.contains(&track.id) || excluded_sigs.contains(&title_low) {
            continue;
        }
        let count = per_artist.entry(artist_low).or_insert(0);
        if *count >= 2 {
            continue;
        }
        *count += 1;
        excluded_ids.insert(track.id.clone());
        excluded_sigs.insert(title_low);
        selected.push(track);
        if selected.len() >= limit {
            break;
        }
    }

    Ok(Json(selected))
}
