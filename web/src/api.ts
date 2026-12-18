import type {
  AuthUser,
  DiscoveryResponse,
  LibrarySnapshot,
  LinkResource,
  LyricsResponse,
  PlaylistDetail,
  SearchResponse,
  Track,
  UserSettings,
} from './types';

export const AUTH_TOKEN_KEY = 'grom_auth_token';

export function getAuthToken(): string | null {
  try {
    return localStorage.getItem(AUTH_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string | null) {
  try {
    if (token) localStorage.setItem(AUTH_TOKEN_KEY, token);
    else localStorage.removeItem(AUTH_TOKEN_KEY);
  } catch {
    // ignore
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  if (init?.headers) {
    Object.assign(headers, init.headers);
  }
  const res = await fetch(path, {
    ...init,
    headers,
  });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      if (body?.error) msg = body.error;
    } catch {
      // ignore json parse error
    }
    throw new Error(msg);
  }
  if (res.status === 204) return undefined as T;
  return res.json();
}

export function getTrackCoverUrl(track?: Track | null): string | null {
  if (!track) return null;
  if (track.cover_url) return track.cover_url;
  const params = new URLSearchParams();
  if (track.id) params.set('id', track.id);
  if (track.spotify_id) params.set('spotify_id', track.spotify_id);
  if (track.artist) params.set('artist', track.artist);
  if (track.title) params.set('title', track.title);
  return `/api/artwork?${params.toString()}`;
}

export function buildHlsUrl(track: Track): string {
  const params = new URLSearchParams();
  params.set('id', track.id);
  params.set('title', track.title);
  if (track.artist) params.set('artist', track.artist);
  if (track.duration_sec) params.set('duration', String(track.duration_sec));
  if (track.youtube_id) params.set('youtube_id', track.youtube_id);
  return `/api/hls/playlist.m3u8?${params.toString()}`;
}

export function buildStreamUrl(track: Track): string {
  const params = new URLSearchParams();
  params.set('id', track.id);
  params.set('title', track.title);
  if (track.artist) params.set('artist', track.artist);
  if (track.duration_sec) params.set('duration', String(track.duration_sec));
  if (track.youtube_id) params.set('youtube_id', track.youtube_id);
  return `/api/stream?${params.toString()}`;
}

export const api = {
  getAuthMe: () => request<{ user: AuthUser | null; has_users: boolean }>('/api/auth/me'),

  register: (payload: { name: string; email: string; password: string }) =>
    request<{ token: string; user: AuthUser }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { email: string; password: string }) =>
    request<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: () =>
    request<void>('/api/auth/logout', {
      method: 'POST',
    }),

  completeOnboarding: () =>
    request<void>('/api/auth/onboarding/complete', {
      method: 'POST',
    }),

  getLibrary: () => request<LibrarySnapshot>('/api/library'),

  updateSettings: (display_name: string) =>
    request<UserSettings>('/api/library/settings', {
      method: 'PUT',
      body: JSON.stringify({ display_name }),
    }),

  likeTrack: (track: Track) =>
    request<void>('/api/library/likes', {
      method: 'POST',
      body: JSON.stringify(track),
    }),

  bulkLikeTracks: (items: { track: Track; liked_at?: number }[]) =>
    request<{ imported: number }>('/api/library/likes/bulk', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),

  unlikeTrack: (id: string) =>
    request<void>(`/api/library/likes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getPlaylist: (id: string) =>
    request<PlaylistDetail>(`/api/library/playlists/${encodeURIComponent(id)}`),

  createPlaylist: (payload: {
    title: string;
    subtitle?: string | null;
    description?: string | null;
    cover_url?: string | null;
    source?: string;
    external_url?: string | null;
    tracks?: Track[];
  }) =>
    request<PlaylistDetail>('/api/library/playlists', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deletePlaylist: (id: string) =>
    request<void>(`/api/library/playlists/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  togglePinPlaylist: (id: string) =>
    request<{ pinned: boolean }>(`/api/library/playlists/${encodeURIComponent(id)}/pin`, {
      method: 'POST',
    }),

  addTrackToPlaylist: (playlistId: string, track: Track) =>
    request<void>(`/api/library/playlists/${encodeURIComponent(playlistId)}/tracks`, {
      method: 'POST',
      body: JSON.stringify(track),
    }),

  removeTrackFromPlaylist: (playlistId: string, trackId: string) =>
    request<void>(
      `/api/library/playlists/${encodeURIComponent(playlistId)}/tracks/${encodeURIComponent(trackId)}`,
      { method: 'DELETE' }
    ),

  saveAlbum: (payload: {
    id: string;
    title: string;
    artist: string;
    cover_url?: string | null;
    source?: string;
    external_url?: string | null;
    tracks?: Track[];
  }) =>
    request<void>('/api/library/albums', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  removeAlbum: (id: string) =>
    request<void>(`/api/library/albums/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  saveArtist: (payload: {
    id: string;
    name: string;
    image_url?: string | null;
    source?: string;
  }) =>
    request<void>('/api/library/artists', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  removeArtist: (id: string) =>
    request<void>(`/api/library/artists/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  recordHistory: (track: Track) =>
    request<void>('/api/library/history', {
      method: 'POST',
      body: JSON.stringify(track),
    }),

  search: (q: string, limit = 25) =>
    request<SearchResponse>(`/api/search?q=${encodeURIComponent(q)}&limit=${limit}`),

  resolveUrl: (url: string) =>
    request<LinkResource>(`/api/resolve?url=${encodeURIComponent(url)}`),

  getDeezerAlbum: (id: string) =>
    request<LinkResource>(`/api/deezer/album/${encodeURIComponent(id)}`),

  getDeezerArtist: (id: string) =>
    request<LinkResource>(`/api/deezer/artist/${encodeURIComponent(id)}`),

  getDiscovery: (refresh = false) =>
    request<DiscoveryResponse>(`/api/discovery${refresh ? '?refresh=true' : ''}`),

  getAutoplay: (payload: {
    artist: string;
    title: string;
    exclude_ids?: string[];
    exclude_titles?: string[];
    limit?: number;
  }) =>
    request<Track[]>('/api/discovery/autoplay', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  preresolve: (track: Track) =>
    request<{ cache_key: string; cached: boolean; content_type: string; duration_sec?: number | null }>(
      '/api/stream/preresolve',
      {
        method: 'POST',
        body: JSON.stringify({
          id: track.id,
          title: track.title,
          artist: track.artist,
          duration: track.duration_sec ?? undefined,
          youtube_id: track.youtube_id ?? undefined,
        }),
      }
    ),

  getLyrics: (track: Track) => {
    const params = new URLSearchParams({
      title: track.title,
      artist: track.artist,
    });
    if (track.album) params.set('album', track.album);
    if (track.duration_sec) params.set('duration', String(track.duration_sec));
    return request<LyricsResponse>(`/api/lyrics?${params.toString()}`);
  },
};
