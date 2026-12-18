use reqwest::Client;
use serde::Deserialize;

use crate::{
    error::AppError,
    models::{AlbumSummary, ArtistSummary, LinkResource, ResourceKind, Track},
};

#[derive(Clone)]
pub struct DeezerClient {
    http: Client,
}

impl DeezerClient {
    pub fn new(http: Client) -> Self {
        Self { http }
    }

    pub async fn search_tracks(&self, query: &str, limit: usize) -> Result<Vec<Track>, AppError> {
        let url = format!(
            "https://api.deezer.com/search/track?q={}&limit={}",
            urlencoding::encode(query),
            limit
        );
        let resp: DzList<DzTrack> = self.http.get(&url).send().await?.json().await?;
        Ok(resp.data.into_iter().map(Into::into).collect())
    }

    pub async fn search_albums(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<AlbumSummary>, AppError> {
        let url = format!(
            "https://api.deezer.com/search/album?q={}&limit={}",
            urlencoding::encode(query),
            limit
        );
        let resp: DzList<DzAlbumSearch> = self.http.get(&url).send().await?.json().await?;
        Ok(resp
            .data
            .into_iter()
            .map(|a| AlbumSummary {
                id: a.id.to_string(),
                title: a.title,
                artist: a.artist.map(|ar| ar.name).unwrap_or_default(),
                cover_url: a.cover_big.or(a.cover_medium).or(a.cover),
                track_count: a.nb_tracks,
                source: "deezer".to_string(),
            })
            .collect())
    }

    pub async fn search_artists(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<ArtistSummary>, AppError> {
        let url = format!(
            "https://api.deezer.com/search/artist?q={}&limit={}",
            urlencoding::encode(query),
            limit
        );
        let resp: DzList<DzArtist> = self.http.get(&url).send().await?.json().await?;
        Ok(resp
            .data
            .into_iter()
            .map(|a| ArtistSummary {
                id: a.id.to_string(),
                name: a.name,
                image_url: a.picture_big.or(a.picture_medium).or(a.picture),
                source: "deezer".to_string(),
            })
            .collect())
    }

    pub async fn get_artist_radio(&self, id: &str, limit: usize) -> Result<Vec<Track>, AppError> {
        let url = format!(
            "https://api.deezer.com/artist/{}/radio?limit={limit}",
            urlencoding::encode(id)
        );
        let resp: DzList<DzTrack> = self.http.get(&url).send().await?.json().await?;
        Ok(resp.data.into_iter().map(Into::into).collect())
    }

    pub async fn get_related_artists(
        &self,
        id: &str,
        limit: usize,
    ) -> Result<Vec<ArtistSummary>, AppError> {
        let url = format!(
            "https://api.deezer.com/artist/{}/related?limit={limit}",
            urlencoding::encode(id)
        );
        let resp: DzList<DzArtist> = self.http.get(&url).send().await?.json().await?;
        Ok(resp
            .data
            .into_iter()
            .map(|a| ArtistSummary {
                id: a.id.to_string(),
                name: a.name,
                image_url: a.picture_big.or(a.picture_medium).or(a.picture),
                source: "deezer".to_string(),
            })
            .collect())
    }

    pub async fn get_artist_top_tracks(
        &self,
        id: &str,
        limit: usize,
    ) -> Result<Vec<Track>, AppError> {
        let url = format!(
            "https://api.deezer.com/artist/{}/top?limit={limit}",
            urlencoding::encode(id)
        );
        let resp: DzList<DzTrack> = self.http.get(&url).send().await?.json().await?;
        Ok(resp.data.into_iter().map(Into::into).collect())
    }

    pub async fn get_chart_tracks(&self, limit: usize) -> Result<Vec<Track>, AppError> {
        let url = format!("https://api.deezer.com/chart/0/tracks?limit={limit}");
        let resp: DzList<DzTrack> = self.http.get(&url).send().await?.json().await?;
        Ok(resp.data.into_iter().map(Into::into).collect())
    }

    pub async fn get_album(&self, id: &str) -> Result<LinkResource, AppError> {
        let url = format!("https://api.deezer.com/album/{}", urlencoding::encode(id));
        let album: DzAlbumDetail = self.http.get(&url).send().await?.json().await?;
        if album.id.is_none() {
            return Err(AppError::NotFound(format!("Deezer album {id} not found")));
        }
        let cover = album.cover_big.or(album.cover_medium).or(album.cover);
        let album_title = album.title.unwrap_or_else(|| "Unknown Album".to_string());
        let artist_name = album
            .artist
            .as_ref()
            .map(|a| a.name.clone())
            .unwrap_or_else(|| "Unknown Artist".to_string());

        let tracks = album
            .tracks
            .map(|t| t.data)
            .unwrap_or_default()
            .into_iter()
            .map(|t| Track {
                id: format!("dz:{}", t.id),
                title: t.title,
                artist: t
                    .artist
                    .map(|a| a.name)
                    .unwrap_or_else(|| artist_name.clone()),
                album: Some(album_title.clone()),
                duration_sec: t.duration,
                cover_url: cover.clone(),
                source: "deezer".to_string(),
                source_url: t.link,
                youtube_id: None,
                spotify_id: None,
            })
            .collect();

        Ok(LinkResource {
            kind: ResourceKind::Album,
            source: "deezer".to_string(),
            id: id.to_string(),
            title: album_title,
            subtitle: Some(artist_name),
            description: album.release_date.map(|d| format!("Released {d}")),
            cover_url: cover,
            external_url: album.link,
            tracks,
            albums: vec![],
            related_artists: vec![],
        })
    }

    pub async fn get_artist(&self, id: &str) -> Result<LinkResource, AppError> {
        let enc_id = urlencoding::encode(id);
        let artist_url = format!("https://api.deezer.com/artist/{enc_id}");
        let top_url = format!("https://api.deezer.com/artist/{enc_id}/top?limit=50");
        let albums_url = format!("https://api.deezer.com/artist/{enc_id}/albums?limit=50");
        let related_url = format!("https://api.deezer.com/artist/{enc_id}/related?limit=12");

        let (artist_res, top_res, albums_res, related_res) = tokio::join!(
            self.http.get(&artist_url).send(),
            self.http.get(&top_url).send(),
            self.http.get(&albums_url).send(),
            self.http.get(&related_url).send(),
        );

        let artist: DzArtistDetail = artist_res?.json().await?;
        if artist.id.is_none() {
            return Err(AppError::NotFound(format!("Deezer artist {id} not found")));
        }
        let top: DzList<DzTrack> = match top_res {
            Ok(r) => r.json().await.unwrap_or_default(),
            Err(_) => DzList::default(),
        };
        let raw_albums: DzList<DzAlbumSearch> = match albums_res {
            Ok(r) => r.json().await.unwrap_or_default(),
            Err(_) => DzList::default(),
        };
        let raw_related: DzList<DzArtist> = match related_res {
            Ok(r) => r.json().await.unwrap_or_default(),
            Err(_) => DzList::default(),
        };

        let name = artist.name.unwrap_or_else(|| "Unknown Artist".to_string());
        let cover = artist
            .picture_big
            .or(artist.picture_medium)
            .or(artist.picture);

        let mut seen_albums = std::collections::HashSet::new();
        let albums: Vec<AlbumSummary> = raw_albums
            .data
            .into_iter()
            .filter(|a| seen_albums.insert(a.title.to_lowercase()))
            .map(|a| AlbumSummary {
                id: a.id.to_string(),
                title: a.title,
                artist: name.clone(),
                cover_url: a.cover_big.or(a.cover_medium).or(a.cover),
                track_count: a.nb_tracks,
                source: "deezer".to_string(),
            })
            .collect();

        let related_artists: Vec<ArtistSummary> = raw_related
            .data
            .into_iter()
            .map(|a| ArtistSummary {
                id: a.id.to_string(),
                name: a.name,
                image_url: a.picture_big.or(a.picture_medium).or(a.picture),
                source: "deezer".to_string(),
            })
            .collect();

        Ok(LinkResource {
            kind: ResourceKind::Artist,
            source: "deezer".to_string(),
            id: id.to_string(),
            title: name,
            subtitle: artist.nb_fan.map(|n| format!("{n} fans")),
            description: None,
            cover_url: cover,
            external_url: artist.link,
            tracks: top.data.into_iter().map(Into::into).collect(),
            albums,
            related_artists,
        })
    }
}

#[derive(Deserialize)]
struct DzList<T> {
    #[serde(default = "Vec::new")]
    data: Vec<T>,
}

impl<T> Default for DzList<T> {
    fn default() -> Self {
        Self { data: Vec::new() }
    }
}

#[derive(Deserialize)]
struct DzTrack {
    id: u64,
    title: String,
    duration: Option<u64>,
    link: Option<String>,
    artist: Option<DzArtistBrief>,
    album: Option<DzAlbumBrief>,
}

#[derive(Deserialize)]
struct DzArtistBrief {
    name: String,
}

#[derive(Deserialize)]
struct DzAlbumBrief {
    title: String,
    cover: Option<String>,
    cover_medium: Option<String>,
    cover_big: Option<String>,
}

#[derive(Deserialize)]
struct DzAlbumSearch {
    id: u64,
    title: String,
    cover: Option<String>,
    cover_medium: Option<String>,
    cover_big: Option<String>,
    nb_tracks: Option<u64>,
    artist: Option<DzArtistBrief>,
}

#[derive(Deserialize)]
struct DzArtist {
    id: u64,
    name: String,
    picture: Option<String>,
    picture_medium: Option<String>,
    picture_big: Option<String>,
}

#[derive(Deserialize)]
struct DzAlbumDetail {
    id: Option<u64>,
    title: Option<String>,
    cover: Option<String>,
    cover_medium: Option<String>,
    cover_big: Option<String>,
    release_date: Option<String>,
    link: Option<String>,
    artist: Option<DzArtistBrief>,
    tracks: Option<DzList<DzTrack>>,
}

#[derive(Deserialize)]
struct DzArtistDetail {
    id: Option<u64>,
    name: Option<String>,
    picture: Option<String>,
    picture_medium: Option<String>,
    picture_big: Option<String>,
    nb_fan: Option<u64>,
    link: Option<String>,
}

impl From<DzTrack> for Track {
    fn from(t: DzTrack) -> Self {
        let cover = t
            .album
            .as_ref()
            .and_then(|a| a.cover_big.clone().or(a.cover_medium.clone()).or(a.cover.clone()));
        let album_title = t.album.map(|a| a.title);
        Track {
            id: format!("dz:{}", t.id),
            title: t.title,
            artist: t
                .artist
                .map(|a| a.name)
                .unwrap_or_else(|| "Unknown Artist".to_string()),
            album: album_title,
            duration_sec: t.duration,
            cover_url: cover,
            source: "deezer".to_string(),
            source_url: t.link,
            youtube_id: None,
            spotify_id: None,
        }
    }
}
