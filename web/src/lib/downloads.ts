/**
 * Offline downloads. Songs are fetched whole from the server (which pulls them from
 * YouTube in parallel, so a song takes about a second) and kept in this device's
 * IndexedDB. Downloaded songs play from the device with no network at all.
 *
 * Linux desktop app: WebKitGTK can't play blob: audio, so there the audio goes to files
 * on disk through the app (PUT grom://localhost/__dl/<id>) and plays from the app's
 * private loopback server (window.__GROM_DL_BASE__). IndexedDB keeps only the metadata.
 */
import { useEffect, useState } from 'react';
import { apiUrl, canPlayWebmOpus, getAuthToken, getTrackCoverUrl } from '../api';
import type { Track } from '../types';
import { isDeviceTrack } from './localFiles';

const DB_NAME = 'grom-downloads';
const STORE = 'tracks';
const KV = 'kv';
const PARALLEL = 3;

const DISK_BASE: string | undefined = (window as unknown as { __GROM_DL_BASE__?: string }).__GROM_DL_BASE__;
const diskPath = (id: string) => `/__dl/${encodeURIComponent(id)}`;

async function writeToDisk(id: string, blob: Blob): Promise<void> {
  // Send raw bytes: WebKitGTK drops Blob bodies on custom-scheme requests.
  const res = await fetch(diskPath(id), { method: 'PUT', body: new Uint8Array(await blob.arrayBuffer()) });
  if (!res.ok) throw new Error(`disk write failed (${res.status})`);
}

/** Move audio still held in IndexedDB onto disk (downloads made before this existed). */
async function migrateToDisk(d: StoredDownload): Promise<boolean> {
  if (!DISK_BASE || !d.blob) return true;
  try {
    await writeToDisk(d.id, d.blob);
    await run(STORE, 'readwrite', (s) => s.put({ ...d, blob: null }));
    return true;
  } catch {
    return false;
  }
}

interface StoredDownload {
  id: string;
  track: Track;
  blob: Blob | null; // null when the audio lives on disk (Linux desktop app)
  cover?: Blob | null;
  size: number;
  added_at: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;
function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(KV)) db.createObjectStore(KV);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const req = fn(db.transaction(store, mode).objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      })
  );
}

// ---------- small key/value cache (used for offline start-up) ----------
export function kvGet<T>(key: string): Promise<T | undefined> {
  return run<T | undefined>(KV, 'readonly', (s) => s.get(key)).catch(() => undefined);
}
export function kvSet(key: string, value: unknown): Promise<void> {
  return run(KV, 'readwrite', (s) => s.put(value, key)).then(() => undefined).catch(() => undefined);
}

// ---------- state ----------
export type DownloadStatus = 'done' | 'queued' | 'downloading' | 'failed';

const done = new Map<string, Track>(); // id -> track (metadata only)
const pending = new Map<string, DownloadStatus>();
const queue: Track[] = [];
let active = 0;
let loaded = false;
let version = 0;
const listeners = new Set<() => void>();
const notify = () => {
  version++;
  listeners.forEach((l) => l());
};

const ready: Promise<void> = (async () => {
  try {
    const all = await run<StoredDownload[]>(STORE, 'readonly', (s) => s.getAll());
    // Blobs aren't held in memory: getAll here only to read ids + metadata once.
    all.sort((a, b) => a.added_at - b.added_at);
    for (const d of all) done.set(d.id, coverFor(d));
  } catch {
    // IndexedDB unavailable: downloads simply stay empty.
  }
  loaded = true;
  notify();
  if (DISK_BASE) {
    // One by one, so only one song's bytes are in memory at a time.
    const ids = [...done.keys()];
    for (const id of ids) {
      const d = await run<StoredDownload | undefined>(STORE, 'readonly', (s) => s.get(id)).catch(() => undefined);
      if (d?.blob) await migrateToDisk(d);
    }
  }
})();

const coverUrls = new Map<string, string>();
function coverFor(d: StoredDownload): Track {
  if (!d.cover) return d.track;
  let u = coverUrls.get(d.id);
  if (!u) {
    u = URL.createObjectURL(d.cover);
    coverUrls.set(d.id, u);
  }
  return { ...d.track, cover_url: u };
}

export function getDownloadStatus(id: string): DownloadStatus | undefined {
  if (done.has(id)) return 'done';
  return pending.get(id);
}
export const isDownloaded = (id: string) => done.has(id);

// ---------- playback ----------
const audioUrls = new Map<string, string>();
export async function getDownloadedAudioUrl(id: string): Promise<string | null> {
  const cached = audioUrls.get(id);
  if (cached) return cached;
  const d = await run<StoredDownload | undefined>(STORE, 'readonly', (s) => s.get(id)).catch(() => undefined);
  if (!d) return null;
  if (DISK_BASE) {
    if (d.blob && !(await migrateToDisk(d))) return null;
    return DISK_BASE + encodeURIComponent(id);
  }
  if (!d.blob) return null;
  const url = URL.createObjectURL(d.blob);
  audioUrls.set(id, url);
  return url;
}

// ---------- downloading ----------
function downloadUrl(track: Track): string {
  const p = new URLSearchParams();
  p.set('id', track.id);
  p.set('title', track.title);
  if (track.artist) p.set('artist', track.artist);
  if (track.duration_sec) p.set('duration', String(track.duration_sec));
  if (track.youtube_id) p.set('youtube_id', track.youtube_id);
  if (!canPlayWebmOpus()) p.set('compat', 'mp4');
  return apiUrl(`/api/download?${p.toString()}`);
}

async function fetchCover(track: Track): Promise<Blob | null> {
  const url = getTrackCoverUrl(track);
  if (!url) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    return blob.type.startsWith('image/') ? blob : null;
  } catch {
    return null;
  }
}

async function downloadOne(track: Track): Promise<void> {
  const token = getAuthToken();
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const [res, cover] = await Promise.all([fetch(downloadUrl(track), { headers }), fetchCover(track)]);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (blob.size === 0) throw new Error('empty');
      const dur = Number(res.headers.get('X-Grom-Duration')) || null;
      if (DISK_BASE) await writeToDisk(track.id, blob);
      const stored: StoredDownload = {
        id: track.id,
        track: { ...track, duration_sec: track.duration_sec ?? dur },
        blob: DISK_BASE ? null : blob,
        cover,
        size: blob.size,
        added_at: Date.now(),
      };
      await run(STORE, 'readwrite', (s) => s.put(stored));
      done.set(track.id, coverFor(stored));
      return;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  throw lastErr;
}

function pump() {
  while (active < PARALLEL && queue.length > 0) {
    const track = queue.shift()!;
    if (pending.get(track.id) !== 'queued') continue; // cancelled meanwhile
    active++;
    pending.set(track.id, 'downloading');
    notify();
    downloadOne(track)
      .then(() => pending.delete(track.id))
      .catch(() => pending.set(track.id, 'failed'))
      .finally(() => {
        active--;
        notify();
        pump();
      });
  }
}

let askedPersist = false;
export async function downloadTracks(tracks: Track[]): Promise<void> {
  await ready;
  if (!askedPersist) {
    askedPersist = true;
    // Ask the browser not to clear downloads when space runs low.
    navigator.storage?.persist?.().catch(() => {});
  }
  let added = false;
  for (const t of tracks) {
    if (!t || isDeviceTrack(t) || done.has(t.id)) continue;
    const st = pending.get(t.id);
    if (st === 'queued' || st === 'downloading') continue;
    pending.set(t.id, 'queued');
    queue.push(t);
    added = true;
  }
  if (added) {
    notify();
    pump();
  }
}

/** Lists (e.g. "liked", "playlist:<id>") the user downloaded: songs added to them later download too. */
const AUTO_KEY = 'grom_auto_download';
export const autoDownloadKeys = (): string[] => JSON.parse(localStorage.getItem(AUTO_KEY) || '[]');
export function setAutoDownload(key: string, on: boolean) {
  const keys = autoDownloadKeys().filter((k) => k !== key);
  localStorage.setItem(AUTO_KEY, JSON.stringify(on ? [...keys, key] : keys));
}

export async function removeDownloads(ids: string[]): Promise<void> {
  await ready;
  for (const id of ids) {
    if (pending.get(id) === 'queued' || pending.get(id) === 'failed') pending.delete(id);
    if (!done.has(id)) continue;
    await run(STORE, 'readwrite', (s) => s.delete(id)).catch(() => {});
    if (DISK_BASE) await fetch(diskPath(id), { method: 'DELETE' }).catch(() => {});
    done.delete(id);
    for (const m of [audioUrls, coverUrls]) {
      const u = m.get(id);
      if (u) URL.revokeObjectURL(u);
      m.delete(id);
    }
  }
  notify();
}

/** Total bytes used by downloads. */
export async function downloadsSize(): Promise<number> {
  const all = await run<StoredDownload[]>(STORE, 'readonly', (s) => s.getAll()).catch(() => []);
  return all.reduce((n, d) => n + d.size, 0);
}

// ---------- React ----------
/** Re-renders when any download changes. Returns a counter usable as a memo key. */
export function useDownloadsVersion(): number {
  const [v, setV] = useState(version);
  useEffect(() => {
    const l = () => setV(version);
    listeners.add(l);
    l();
    return () => {
      listeners.delete(l);
    };
  }, []);
  return v;
}

export function useDownloadedTracks(): { tracks: Track[]; loading: boolean } {
  useDownloadsVersion();
  return { tracks: [...done.values()].reverse(), loading: !loaded };
}

/** Summary for a list of tracks: how many are downloaded / in progress. */
export function summarize(tracks: Track[]) {
  let downloaded = 0;
  let inProgress = 0;
  let eligible = 0;
  for (const t of tracks) {
    if (isDeviceTrack(t)) continue;
    eligible++;
    if (done.has(t.id)) downloaded++;
    else {
      const st = pending.get(t.id);
      if (st === 'queued' || st === 'downloading') inProgress++;
    }
  }
  return { downloaded, inProgress, eligible };
}
