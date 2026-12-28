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
import { safeCover } from './lib/covers';

/** For new passwords; ones from before may be shorter. The server checks it too. */
export const MIN_PASSWORD = 10;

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

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

const isThisDevice = (host: string) => host === 'localhost' || host === '[::1]' || /^127\.[\d.]+$/.test(host);

/** Only a real address counts: a name like 10.example.com can be anywhere. */
function isPrivateHost(host: string): boolean {
  if (isThisDevice(host)) return true;
  return (
    /^\d+\.\d+\.\d+\.\d+$/.test(host) &&
    // At home, or on Tailscale (100.64.0.0 to 100.127.255.255).
    /^(10|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(host)
  );
}

/** Whether others on the network could read what goes to this server, the password included. */
export function isReadableByOthers(serverUrl: string): boolean {
  const url = serverUrl || window.location.origin;
  return url.startsWith('http://') && !isThisDevice(hostOf(url));
}

const PLAIN_OK_KEY = 'grom_unencrypted_ok';

/** The person was told that this server's connection isn't encrypted, and wants it anyway. */
export const isPlainAccepted = (serverUrl: string) =>
  localStorage.getItem(PLAIN_OK_KEY) === (serverUrl || window.location.origin);
export const acceptPlain = (serverUrl: string) =>
  localStorage.setItem(PLAIN_OK_KEY, serverUrl || window.location.origin);

export function isIOS(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1); // iPadOS reports itself as a Mac
}

export function normalizeServerUrl(raw: string): string {
  let s = raw.trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = `${isPrivateHost(hostOf(`http://${s}`)) ? 'http' : 'https'}://${s}`;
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

/** The apps act on these addresses only with this header: a picture or a link can't send one. */
const FROM_GROM = { 'X-Grom': '1' };

function openLocalBackend({ url, token }: { url: string; token: string }) {
  localStorage.setItem(LOCAL_MODE_KEY, '1');
  localStorage.setItem(SERVER_URL_KEY, url);
  setAuthToken(token);
}

// iPhone: iOS closes the built-in backend while the app is away. It comes back at a new address
// with a new token, which the app hands over here.
if (isNativeApp()) {
  (window as unknown as { __gromLocal?: unknown }).__gromLocal = async (backend: { url: string; token: string }) => {
    if (!isLocalMode() || getServerUrl() === backend.url) return;
    openLocalBackend(backend);
    await renewMediaToken();
    window.dispatchEvent(new Event('online'));
  };
}

/** Start the built-in backend and point the app at it. Its port and token change on every launch.
 * It needs a publik account: with `signIn`, someone who has none yet gets the app's own sign-in
 * screens (/__publik), which open Grom again when they are done or go back. */
export async function startLocalMode(signIn = false): Promise<void> {
  const res = await fetch('/__local');
  if (res.status === 401 && signIn) {
    localStorage.setItem(LOCAL_MODE_KEY, '1');
    const { ipc } = window as unknown as { ipc?: { postMessage(message: string): void } };
    if (ipc) ipc.postMessage('__publik_start__'); // the desktop app
    else window.location.href = '/__publik';
    return new Promise(() => {}); // this page is going away
  }
  if (!res.ok) throw new Error(`Could not open the library on this device: ${await res.text()}`);
  openLocalBackend(await res.json());
}

/** The app forgets its publik key. The library and downloads stay on the device. */
export async function signOutOfPublik(): Promise<void> {
  const res = await fetch('/__signout', { method: 'POST', headers: FROM_GROM });
  if (!res.ok) throw new Error(`Could not sign out: ${await res.text()}`);
}

export function leaveLocalMode() {
  localStorage.removeItem(LOCAL_MODE_KEY);
  setServerUrl(null);
}

export function apiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  return `${getServerUrl()}${path.startsWith('/') ? path : `/${path}`}`;
}

const MEDIA_TOKEN_KEY = 'grom_media_token';
interface MediaToken {
  token: string;
  /** Seconds since 1970. */
  expires_at: number;
}

function savedMediaToken(): MediaToken | null {
  try {
    return JSON.parse(localStorage.getItem(MEDIA_TOKEN_KEY) ?? 'null');
  } catch {
    return null;
  }
}

/** <audio> and <img> can't send headers, so a token rides along in the address, where proxies and
 * logs see it. Hence not the sign-in, but a token that opens songs and covers for a day. */
function mediaUrl(path: string): string {
  const url = apiUrl(path);
  const token = savedMediaToken()?.token;
  return token ? `${url}&token=${encodeURIComponent(token)}` : url;
}

/** Get a token for songs and covers, unless the one here still lasts a while. */
export async function renewMediaToken(): Promise<void> {
  const session = getAuthToken();
  if (!session) return;
  if ((savedMediaToken()?.expires_at ?? 0) > Date.now() / 1000 + 12 * 3600) return;
  const save = (token: MediaToken) => {
    // Somebody else may have signed in by now.
    if (getAuthToken() === session) localStorage.setItem(MEDIA_TOKEN_KEY, JSON.stringify(token));
  };
  try {
    save(await request<MediaToken>('/api/auth/media-token', { method: 'POST', signal: AbortSignal.timeout(8000) }));
  } catch (err) {
    // A server from before these tokens takes only the sign-in.
    if ((err as { status?: number }).status === 404) save({ token: session, expires_at: 0 });
  }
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
    const hint =
      base.startsWith('https://') && !/^https:/i.test(rawUrl.trim())
        ? ' Grom tried https. If your server has none, put http:// in front of the address.'
        : '';
    throw new Error(`Could not reach server. Verify the URL and that Grom is running.${hint}`);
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
    if (token !== getAuthToken()) localStorage.removeItem(MEDIA_TOKEN_KEY);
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
  // Pictures kept on this device: covers of downloads and of on-device files.
  if (track.cover_url?.startsWith('blob:')) return track.cover_url;
  // On-device files never ask the server for anything
  if (track.source === 'device') return null;
  const cover = safeCover(track.cover_url);
  if (cover) return cover;
  const params = new URLSearchParams();
  if (track.id) params.set('id', track.id);
  if (track.spotify_id) params.set('spotify_id', track.spotify_id);
  if (track.artist) params.set('artist', track.artist);
  if (track.title) params.set('title', track.title);
  return mediaUrl(`/api/artwork?${params.toString()}`);
}

export function buildHlsUrl(track: Track): string {
  const params = new URLSearchParams();
  params.set('id', track.id);
  params.set('title', track.title);
  if (track.artist) params.set('artist', track.artist);
  if (track.duration_sec) params.set('duration', String(track.duration_sec));
  if (track.youtube_id) params.set('youtube_id', track.youtube_id);
  return mediaUrl(`/api/hls/playlist.m3u8?${params.toString()}`);
}

let _webmOpus: boolean | null = null;
/** True if this browser's <audio> plays Opus in WebM well. Newer iPhones say they can, but skipping
 * ahead in it is unreliable there; AAC goes through the system's own player. */
export function canPlayWebmOpus(): boolean {
  if (_webmOpus !== null) return _webmOpus;
  if (typeof document === 'undefined') return true;
  if (isIOS()) return (_webmOpus = false);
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
  return mediaUrl(`/api/stream?${params.toString()}`);
}

/** The server never hears of on-device files, not even their names. */
const staysHere = (track: Track) => track.source === 'device';

export const api = {
  // Timeout: on a phone with no data (or a VPN up with no network) this can hang for minutes.
  getAuthMe: () =>
    request<{ user: AuthUser | null; has_users: boolean; setup_code_required?: boolean }>('/api/auth/me', {
      signal: AbortSignal.timeout(8000),
    }),

  register: (payload: { name: string; email: string; password: string; setup_code?: string }) =>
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
    request<{
      stream_entries_cleared: number;
      discovery_entries_cleared: number;
      matches_cleared?: number;
      covers_cleared?: number;
    }>('/api/admin/cache/clear', { method: 'POST' }),

  login: (payload: { email: string; password: string }) =>
    request<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: () =>
    request<void>('/api/auth/logout', {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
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
      // The server looks at this many.
      body: JSON.stringify({
        ...payload,
        exclude_ids: payload.exclude_ids?.slice(-5000),
        exclude_titles: payload.exclude_titles?.slice(-5000),
      }),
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

  getLyrics: async (track: Track): Promise<LyricsResponse> => {
    if (staysHere(track)) return { synced_lyrics: null, plain_lyrics: null, instrumental: false, source: 'none' };
    const params = new URLSearchParams({
      title: track.title,
      artist: track.artist,
    });
    if (track.album) params.set('album', track.album);
    if (track.duration_sec) params.set('duration', String(track.duration_sec));
    return request<LyricsResponse>(`/api/lyrics?${params.toString()}`);
  },

  getCredits: async (track: Track): Promise<CreditsResponse | null> =>
    staysHere(track)
      ? null
      : request<CreditsResponse>(
          `/api/credits?${new URLSearchParams({ title: track.title, artist: track.artist })}`
        ),

  getNotes: async (track: Track): Promise<SongNote[]> =>
    staysHere(track) ? [] : request<SongNote[]>(`/api/notes?${new URLSearchParams({ title: track.title, artist: track.artist })}`),
  addNote: (track: Track, body: string, atSec: number | null) =>
    request<SongNote[]>('/api/notes', {
      method: 'POST',
      body: JSON.stringify({ title: track.title, artist: track.artist, body, at_sec: atSec }),
    }),
  deleteNote: (id: string) => request<void>(`/api/notes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};
