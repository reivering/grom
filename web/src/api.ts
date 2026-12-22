import type {
  AdminOverview,
  AdminUser,
  AppView,
  AuthUser,
  DiscoveryResponse,
  LibrarySnapshot,
  LinkResource,
  CreditsResponse,
  SongNote,
  LyricsResponse,
  PlaylistDetail,
  SearchResponse,
  Track,
  UserSettings,
} from './types';

export const AUTH_TOKEN_KEY = 'grom_auth_token';
export const SERVER_URL_KEY = 'grom_server_url';
export const RECENT_SERVERS_KEY = 'grom_recent_servers';

export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as Record<string, unknown>;
  if (w.__TAURI_INTERNALS__ || w.__TAURI__ || w.GromAndroid) return true;
  const proto = window.location.protocol;
  if (proto === 'tauri:' || proto === 'file:' || proto === 'asset:') return true;
  if (window.location.hostname === 'appassets.androidplatform.net') return true;
  return false;
}

export function normalizeServerUrl(raw: string): string {
  let s = raw.trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) {
    const looksLocal = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.)/i.test(s);
    s = `${looksLocal ? 'http' : 'https'}://${s}`;
  }
  s = s.replace(/\/+$/, '');
  s = s.replace(/\/api$/i, '');
  return s;
}

export function getServerUrl(): string {
  try {
    return localStorage.getItem(SERVER_URL_KEY) ?? '';
  } catch {
    return '';
  }
}

export function getRecentServers(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_SERVERS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function setServerUrl(raw: string | null): string {
  const normalized = raw ? normalizeServerUrl(raw) : '';
  try {
    if (normalized) {
      localStorage.setItem(SERVER_URL_KEY, normalized);
      const prev = getRecentServers().filter((u) => u !== normalized);
      localStorage.setItem(RECENT_SERVERS_KEY, JSON.stringify([normalized, ...prev].slice(0, 5)));
    } else {
      localStorage.removeItem(SERVER_URL_KEY);
    }
  } catch {
    // ignore
  }
  return normalized;
}

export type SyncAction = { action: 'sync' | 'start' | 'stop' } | { action: 'join'; code: string };

export interface SyncResult {
  /** This version of the app can sync. */
  available: boolean;
  /** Typed on another device to sync with this one; null while this device doesn't sync. */
  code: string | null;
  /** The same code as a web address, for the QR code. */
  link?: string | null;
  /** This device got something new. */
  changed?: boolean;
  error?: string;
}

const LOCAL_MODE_KEY = 'grom_local_mode';

/** Playing without a server. Every app has the backend built in; the web page doesn't. */
export function isLocalMode(): boolean {
  try {
    return isNativeApp() && localStorage.getItem(LOCAL_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Start the built-in backend and point the app at it. Its port and token change on every launch.
 * It needs a publik account: with `signIn`, someone who has none yet gets the app's own sign-in
 * screens (/__publik), which open Grom again when they are done or go back. */
export async function startLocalMode(signIn = false): Promise<void> {
  const res = await fetch('/__local');
  if (res.status === 401 && signIn) {
    localStorage.setItem(LOCAL_MODE_KEY, '1');
    window.location.href = '/__publik';
    return new Promise(() => {}); // this page is going away
  }
  if (!res.ok) throw new Error(`Could not open the library on this device: ${await res.text()}`);
  const { url, token } = (await res.json()) as { url: string; token: string };
  localStorage.setItem(LOCAL_MODE_KEY, '1');
  localStorage.setItem(SERVER_URL_KEY, url);
  setAuthToken(token);
}

/** The app forgets its publik key. The library and downloads stay on the device. */
export async function signOutOfPublik(): Promise<void> {
  const res = await fetch('/__signout', { method: 'POST' });
  if (!res.ok) throw new Error(`Could not sign out: ${await res.text()}`);
}

export function leaveLocalMode() {
  localStorage.removeItem(LOCAL_MODE_KEY);
  setServerUrl(null);
}

export function apiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const url = `${getServerUrl()}${path.startsWith('/') ? path : `/${path}`}`;
  // The server needs a sign-in for everything, and <audio>/<img> can't send headers,
  // so the token rides along in the URL (like Jellyfin's api_key).
  const token = getAuthToken();
  if (!token || !url.includes('/api/')) return url;
  return `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
}

export async function probeServer(rawUrl: string): Promise<string> {
  const base = normalizeServerUrl(rawUrl);
  if (!base) {
    throw new Error('Please enter a server address');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(`${base}/api/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Server returned HTTP ${res.status}`);
    }
    const data = (await res.json()) as { status?: string; service?: string };
    if (data?.status !== 'ok') {
      throw new Error('That address did not respond like a Grom server');
    }
    return base;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Connection timed out. Check the server address and network.');
    }
    if (err instanceof Error && err.message.startsWith('Server returned')) {
      throw err;
    }
    if (err instanceof Error && err.message.startsWith('That address')) {
      throw err;
    }
    throw new Error('Could not reach server. Verify the URL and that Grom is running.');
  } finally {
    clearTimeout(timer);
  }
}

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

function isNetworkFetchError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return false;
  const msg = err.message.toLowerCase();
  return msg.includes('load failed') || msg.includes('failed to fetch') || msg.includes('networkerror');
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  if (init?.headers) {
    Object.assign(headers, init.headers);
  }
  const url = apiUrl(path);
  const method = (init?.method ?? 'GET').toUpperCase();
  const doFetch = () =>
    fetch(url, {
      ...init,
      headers,
    });

  let res: Response;
  try {
    res = await doFetch();
  } catch (err) {
    // WebKit/Safari occasionally throws "Load failed" on a stale keep-alive socket; retry idempotent GET once.
    if (method === 'GET' && isNetworkFetchError(err)) {
      try {
        res = await doFetch();
      } catch (retryErr) {
        if (isNetworkFetchError(retryErr)) {
          throw new Error('Could not reach server. Check your connection or make sure your Grom server is up to date.');
        }
        throw retryErr;
      }
    } else if (isNetworkFetchError(err)) {
      throw new Error('Could not reach server. Check your connection or make sure your Grom server is up to date.');
    } else {
      throw err;
    }
  }
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      if (body?.error) msg = body.error;
    } catch {
      // ignore json parse error
    }
    // `status` marks a real server answer, as opposed to no connection.
    throw Object.assign(new Error(msg), { status: res.status });
  }
  if (res.status === 204) return undefined as T;
  return res.json();
}

export async function openArtistByName(
  artistName: string,
  onNavigate: (view: AppView) => void
): Promise<void> {
  const clean = artistName.replace(/[®™©]/g, '').trim();
  if (!clean) return;
  try {
    const res = await api.search(clean, 1);
    const exact =
      res.artists.find((a) => a.name.toLowerCase() === clean.toLowerCase()) ?? res.artists[0];
    if (exact) {
      onNavigate({ kind: 'artist', id: exact.id, source: exact.source });
      return;
    }
  } catch {
    // fallback to search view
  }
  onNavigate({ kind: 'search', initialQuery: clean });
}

export function getTrackCoverUrl(track?: Track | null): string | null {
  if (!track) return null;
  if (track.cover_url) return track.cover_url;
  // On-device files never ask the server for anything
  if (track.source === 'device') return null;
  const params = new URLSearchParams();
  if (track.id) params.set('id', track.id);
  if (track.spotify_id) params.set('spotify_id', track.spotify_id);
  if (track.artist) params.set('artist', track.artist);
  if (track.title) params.set('title', track.title);
  return apiUrl(`/api/artwork?${params.toString()}`);
}

export function buildHlsUrl(track: Track): string {
  const params = new URLSearchParams();
  params.set('id', track.id);
  params.set('title', track.title);
  if (track.artist) params.set('artist', track.artist);
  if (track.duration_sec) params.set('duration', String(track.duration_sec));
  if (track.youtube_id) params.set('youtube_id', track.youtube_id);
  return apiUrl(`/api/hls/playlist.m3u8?${params.toString()}`);
}

let _webmOpus: boolean | null = null;
/** True if this browser's <audio> can decode Opus in WebM (false on iOS Safari / older WebKit). */
export function canPlayWebmOpus(): boolean {
  if (_webmOpus !== null) return _webmOpus;
  if (typeof document === 'undefined') return true;
  try {
    const a = document.createElement('audio');
    _webmOpus = a.canPlayType('audio/webm; codecs="opus"') !== '';
  } catch {
    _webmOpus = true;
  }
  return _webmOpus;
}

export function buildStreamUrl(track: Track): string {
  const params = new URLSearchParams();
  params.set('id', track.id);
  params.set('title', track.title);
  if (track.artist) params.set('artist', track.artist);
  if (track.duration_sec) params.set('duration', String(track.duration_sec));
  if (track.youtube_id) params.set('youtube_id', track.youtube_id);
  if (!canPlayWebmOpus()) params.set('compat', 'mp4');
  return apiUrl(`/api/stream?${params.toString()}`);
}

export const api = {
  // Timeout: on a phone with no data (or a VPN up with no network) this can hang for minutes.
  getAuthMe: () =>
    request<{ user: AuthUser | null; has_users: boolean }>('/api/auth/me', { signal: AbortSignal.timeout(8000) }),

  register: (payload: { name: string; email: string; password: string }) =>
    request<{ token: string; user: AuthUser }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  changeOwnPassword: (current_password: string, new_password: string) =>
    request<{ token: string }>('/api/auth/password', {
      method: 'PUT',
      body: JSON.stringify({ current_password, new_password }),
    }),

  // Account management & server overview, admin only.
  listUsers: () => request<AdminUser[]>('/api/users'),
  createUser: (payload: { name: string; email: string; password: string }) =>
    request<AuthUser>('/api/users', { method: 'POST', body: JSON.stringify(payload) }),
  updateUser: (id: string, payload: { name?: string; email?: string; is_admin?: boolean }) =>
    request<AuthUser>(`/api/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteUser: (id: string) =>
    request<void>(`/api/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  resetPassword: (id: string, password: string) =>
    request<void>(`/api/users/${encodeURIComponent(id)}/password`, {
      method: 'PUT',
      body: JSON.stringify({ password }),
    }),
  revokeUserSessions: (id: string) =>
    request<{ revoked: number }>(`/api/users/${encodeURIComponent(id)}/revoke-sessions`, {
      method: 'POST',
    }),
  getAdminOverview: () => request<AdminOverview>('/api/admin/overview'),
  clearServerCaches: () =>
    request<{ stream_entries_cleared: number; discovery_entries_cleared: number }>(
      '/api/admin/cache/clear',
      { method: 'POST' },
    ),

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

  /** The library in this app: keep it the same on the person's other devices. */
  syncLibrary: (action: SyncAction) =>
    request<SyncResult>('/api/library/sync', { method: 'POST', body: JSON.stringify(action) }),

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
          compat: canPlayWebmOpus() ? undefined : 'mp4',
        }),
      }
    ),

  /** Prepare several tracks in the background; the server returns immediately. */
  warm: (tracks: Track[]) =>
    request<void>('/api/stream/warm', {
      method: 'POST',
      body: JSON.stringify({
        tracks: tracks.map((track) => ({
          id: track.id,
          title: track.title,
          artist: track.artist,
          duration: track.duration_sec ?? undefined,
          youtube_id: track.youtube_id ?? undefined,
          compat: canPlayWebmOpus() ? undefined : 'mp4',
        })),
      }),
    }),

  getLyrics: (track: Track) => {
    const params = new URLSearchParams({
      title: track.title,
      artist: track.artist,
    });
    if (track.album) params.set('album', track.album);
    if (track.duration_sec) params.set('duration', String(track.duration_sec));
    return request<LyricsResponse>(`/api/lyrics?${params.toString()}`);
  },

  getCredits: (track: Track) =>
    request<CreditsResponse>(
      `/api/credits?${new URLSearchParams({ title: track.title, artist: track.artist })}`
    ),

  getNotes: (track: Track) =>
    request<SongNote[]>(`/api/notes?${new URLSearchParams({ title: track.title, artist: track.artist })}`),
  addNote: (track: Track, body: string, atSec: number | null) =>
    request<SongNote[]>('/api/notes', {
      method: 'POST',
      body: JSON.stringify({ title: track.title, artist: track.artist, body, at_sec: atSec }),
    }),
  deleteNote: (id: string) => request<void>(`/api/notes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};
