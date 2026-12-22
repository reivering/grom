export interface Track {
  id: string;
  title: string;
  artist: string;
  album?: string | null;
  duration_sec?: number | null;
  cover_url?: string | null;
  source: string;
  source_url?: string | null;
  youtube_id?: string | null;
  spotify_id?: string | null;
}

export interface AlbumSummary {
  id: string;
  title: string;
  artist: string;
  cover_url?: string | null;
  track_count?: number | null;
  source: string;
}

export interface ArtistSummary {
  id: string;
  name: string;
  image_url?: string | null;
  source: string;
}

export type ResourceKind = 'track' | 'album' | 'playlist' | 'artist';

export interface LinkResource {
  kind: ResourceKind;
  source: string;
  id: string;
  title: string;
  subtitle?: string | null;
  description?: string | null;
  cover_url?: string | null;
  external_url?: string | null;
  tracks: Track[];
  albums?: AlbumSummary[];
  related_artists?: ArtistSummary[];
}

export interface SearchResponse {
  query: string;
  tracks: Track[];
  albums: AlbumSummary[];
  artists: ArtistSummary[];
  resolved_link?: LinkResource | null;
}

export interface UserSettings {
  display_name: string;
}

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  onboarding_completed: boolean;
  created_at: number;
  is_admin: boolean;
}

export interface AdminUser extends AuthUser {
  active_sessions: number;
  liked_count: number;
  playlist_count: number;
  play_count: number;
}

export interface AdminOverview {
  version: string;
  uptime_secs: number;
  stats: {
    users_count: number;
    admin_count: number;
    active_sessions: number;
    total_likes: number;
    total_playlists: number;
    total_plays: number;
    total_notes: number;
  };
  stream_cache_entries: number;
  discovery_cache_entries: number;
  db_size_bytes: number;
  db_path: string;
  ytdlp_path: string;
  stream_url_ttl_secs: number;
  host: string;
  port: number;
}

export type SettingsTab = 'account' | 'server' | 'admin-overview' | 'admin-users';

export interface PlaylistSummary {
  id: string;
  title: string;
  subtitle?: string | null;
  description?: string | null;
  cover_url?: string | null;
  source: string;
  external_url?: string | null;
  pinned: boolean;
  track_count: number;
  created_at: number;
}

export interface PlaylistDetail extends PlaylistSummary {
  tracks: Track[];
}

export interface SavedAlbum {
  id: string;
  title: string;
  artist: string;
  cover_url?: string | null;
  source: string;
  external_url?: string | null;
  track_count: number;
  saved_at: number;
}

export interface SavedArtist {
  id: string;
  name: string;
  image_url?: string | null;
  source: string;
  saved_at: number;
}

export interface LibrarySnapshot {
  settings: UserSettings;
  liked_tracks: Track[];
  playlists: PlaylistSummary[];
  saved_albums: SavedAlbum[];
  saved_artists: SavedArtist[];
  recently_played: Track[];
}

export interface CreditsResponse {
  lyricists: string[];
  composers: string[];
  producers: string[];
  writers: string[];
}

/** A note someone on this server left on a song, optionally at a moment in it. */
export interface SongNote {
  id: string;
  author: string;
  mine: boolean;
  at_sec?: number | null;
  body: string;
  created_at: number;
}

export interface LyricsResponse {
  synced_lyrics?: string | null;
  plain_lyrics?: string | null;
  instrumental: boolean;
  source: string;
}

export interface TasteArtist {
  id?: string | null;
  name: string;
  image_url?: string | null;
}

export interface BecauseShelf {
  seed_artist: string;
  tracks: Track[];
}

export interface Mix {
  title: string;
  subtitle: string;
  cover_url?: string | null;
  tracks: Track[];
}

export interface DiscoveryResponse {
  top_artists: TasteArtist[];
  mixes?: Mix[];
  made_for_you: Track[];
  because_you_like?: BecauseShelf | null;
  related_artists: ArtistSummary[];
}

export type AppView =
  | { kind: 'home' }
  | { kind: 'search'; initialQuery?: string }
  | { kind: 'library' }
  | { kind: 'liked' }
  | { kind: 'downloads' }
  | { kind: 'playlist'; id: string }
  | { kind: 'album'; id: string; source?: string }
  | { kind: 'artist'; id: string; source?: string }
  | { kind: 'local' }
  | { kind: 'mix'; mix: Mix }
  | { kind: 'lyrics' }
  | { kind: 'settings'; tab?: SettingsTab };
