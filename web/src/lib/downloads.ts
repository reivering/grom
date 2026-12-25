/**
 * Offline downloads. Songs are fetched whole from the server (which pulls them from
 * YouTube in parallel, so a song takes about a second) and kept in this device's
 * IndexedDB. Downloaded songs play from the device with no network at all. They belong to
 * the account that downloaded them (see owner.ts): others who sign in here don't see them.
 *
 * Linux desktop app: WebKitGTK can't play blob: audio, so there the audio goes to files
 * on disk through the app (PUT grom://localhost/__dl/<id>) and plays from the app's
 * private loopback server (window.__GROM_DL_BASE__). IndexedDB keeps only the metadata.
 */
import { useEffect, useState } from 'react';
import { apiUrl, canPlayWebmOpus, getAuthToken, getTrackCoverUrl } from '../api';
import type { Track } from '../types';
import { pictureOnly, pictureUrl } from './covers';
import { isDeviceTrack } from './localFiles';
import { getOwner, onOwnerChange } from './owner';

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
    await writeToDisk(fileOf(d), d.blob);
    await run(STORE, 'readwrite', (s) => s.put({ ...d, blob: null }));
    return true;
  } catch {
    return false;
  }
}

interface StoredDownload {
  id: string; // see keyOf
  /** Missing in downloads from before accounts were kept apart. */
  owner?: string;
  /** Name on disk, if it isn't the id: from before accounts were kept apart. */
  file?: string;
  track: Track;
  blob: Blob | null; // null when the audio lives on disk (Linux desktop app)
  cover?: Blob | null;
  size: number;
  added_at: number;
}

const keyOf = (owner: string, trackId: string) => `${owner}\n${trackId}`;
const fileOf = (d: StoredDownload) => d.file ?? d.id;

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
/** What the signed-in account kept under this name. */
export function kvGet<T>(key: string): Promise<T | undefined> {
  const owner = getOwner();
  if (!owner) return Promise.resolve(undefined);
  return run<T | undefined>(KV, 'readonly', (s) => s.get(keyOf(owner, key))).catch(() => undefined);
}
export function kvSet(key: string, value: unknown): Promise<void> {
  const owner = getOwner();
  if (!owner) return Promise.resolve();
  return run(KV, 'readwrite', (s) => s.put(value, keyOf(owner, key))).then(() => undefined).catch(() => undefined);
}

/** Deletes the copies of an account's library and pages, and those from before they had an owner. */
export async function kvForget(owner: string): Promise<void> {
  const keys = await run(KV, 'readonly', (s) => s.getAllKeys()).catch(() => []);
  for (const key of keys) {
    const name = String(key);
    if (name.startsWith(keyOf(owner, '')) || !name.includes('\n')) {
      await run(KV, 'readwrite', (s) => s.delete(key)).catch(() => {});
    }
  }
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

/** Reads the downloads of the signed-in account, and forgets those of the one before. */
async function load(): Promise<void> {
  const owner = getOwner();
  stopped.abort();
  stopped = new AbortController();
  for (const urls of [audioUrls, coverUrls]) {
    urls.forEach((u) => URL.revokeObjectURL(u));
    urls.clear();
  }
  done.clear();
  pending.clear();
  queue.length = 0;
  loaded = false;
  notify();
  const mine: StoredDownload[] = [];
  try {
    if (owner) {
      const all = await run<StoredDownload[]>(STORE, 'readonly', (s) => s.getAll());
      for (const d of all) {
        if (d.owner === owner) mine.push(d);
        // The first account to open Grom after the update keeps what had no owner.
        else if (!d.owner) mine.push(await claim(owner, d));
      }
    }
  } catch {
    // IndexedDB unavailable: downloads simply stay empty.
  }
  if (getOwner() !== owner) return; // somebody else by now, with a load of their own
  // Blobs aren't held in memory: getAll here only to read ids + metadata once.
  mine.sort((a, b) => a.added_at - b.added_at);
  for (const d of mine) done.set(d.track.id, coverFor(d));
  loaded = true;
  notify();
  if (DISK_BASE) {
    // One by one, so only one song's bytes are in memory at a time.
    for (const { id } of mine) {
      const d = await run<StoredDownload | undefined>(STORE, 'readonly', (s) => s.get(id)).catch(() => undefined);
      if (d?.blob) await migrateToDisk(d);
    }
  }
}

async function claim(owner: string, old: StoredDownload): Promise<StoredDownload> {
  const d = { ...old, id: keyOf(owner, old.id), owner, file: old.id };
  await run(STORE, 'readwrite', (s) => s.put(d));
  await run(STORE, 'readwrite', (s) => s.delete(old.id));
  return d;
}

/** The stored download of a track, if the signed-in account has one. */
function stored(trackId: string): Promise<StoredDownload | undefined> {
  const owner = getOwner();
  if (!owner) return Promise.resolve(undefined);
  return run<StoredDownload | undefined>(STORE, 'readonly', (s) => s.get(keyOf(owner, trackId))).catch(() => undefined);
}

const audioUrls = new Map<string, string>();
const coverUrls = new Map<string, string>();
/** Ends the downloads that are going on when the account changes. */
let stopped = new AbortController();
let ready: Promise<void> = load();
onOwnerChange(() => {
  ready = load();
});

function coverFor(d: StoredDownload): Track {
  if (!d.cover) return d.track;
  let u = coverUrls.get(d.track.id);
  if (!u) {
    u = pictureUrl(d.cover);
    coverUrls.set(d.track.id, u);
  }
  return { ...d.track, cover_url: u };
}

export function getDownloadStatus(id: string): DownloadStatus | undefined {
  if (done.has(id)) return 'done';
  return pending.get(id);
}
export const isDownloaded = (id: string) => done.has(id);

// ---------- playback ----------
export async function getDownloadedAudioUrl(id: string): Promise<string | null> {
  const cached = audioUrls.get(id);
  if (cached) return cached;
  const d = await stored(id);
  if (!d) return null;
  if (DISK_BASE) {
    if (d.blob && !(await migrateToDisk(d))) return null;
    return DISK_BASE + encodeURIComponent(fileOf(d));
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

async function fetchCover(track: Track, signal: AbortSignal): Promise<Blob | null> {
  const url = getTrackCoverUrl(track);
  if (!url) return null;
  try {
    const res = await fetch(url, { signal });
    return res.ok ? await pictureOnly(await res.blob()) : null;
  } catch {
    return null;
  }
}

/** Everything about the account is read once, here at the start: a retry must not go to another server
 * with this one's sign-in, or end up with the next account. */
async function downloadOne(track: Track, owner: string): Promise<void> {
  const { signal } = stopped;
  const url = downloadUrl(track);
  const headers = { Authorization: `Bearer ${getAuthToken()}` };
  let lastErr: unknown;
  for (let failed = 0, waited = 0; failed < 3; ) {
    let wait = 1000 * (failed + 1);
    try {
      const [res, cover] = await Promise.all([fetch(url, { headers, signal }), fetchCover(track, signal)]);
      if (res.status === 429 && waited < 10) {
        // The server is busy, which is no reason to give up on a long playlist.
        waited++;
        failed--;
        wait = 10_000;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (blob.size === 0) throw new Error('empty');
      const dur = Number(res.headers.get('X-Grom-Duration')) || null;
      signal.throwIfAborted();
      const entry: StoredDownload = {
        id: keyOf(owner, track.id),
        owner,
        track: { ...track, duration_sec: track.duration_sec ?? dur },
        blob: DISK_BASE ? null : blob,
        cover,
        size: blob.size,
        added_at: Date.now(),
      };
      if (DISK_BASE) await writeToDisk(fileOf(entry), blob);
      await run(STORE, 'readwrite', (s) => s.put(entry));
      signal.throwIfAborted();
      done.set(track.id, coverFor(entry));
      return;
    } catch (e) {
      if (signal.aborted) throw e;
      failed++;
      lastErr = e;
      await new Promise((r) => setTimeout(r, wait));
      signal.throwIfAborted();
    }
  }
  throw lastErr;
}

function pump() {
  const owner = getOwner();
  const { signal } = stopped;
  while (owner && active < PARALLEL && queue.length > 0) {
    const track = queue.shift()!;
    if (pending.get(track.id) !== 'queued') continue; // cancelled meanwhile
    active++;
    pending.set(track.id, 'downloading');
    notify();
    downloadOne(track, owner)
      .then(() => pending.delete(track.id))
      .catch(() => !signal.aborted && pending.set(track.id, 'failed'))
      .finally(() => {
        active--;
        notify();
        pump();
      });
  }
}

let askedPersist = false;
export async function downloadTracks(tracks: Track[]): Promise<void> {
  const owner = getOwner();
  await ready;
  if (getOwner() !== owner) return; // signed out meanwhile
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
export function autoDownloadKeys(): string[] {
  const owner = getOwner();
  if (!owner) return [];
  const old = localStorage.getItem(AUTO_KEY);
  if (old) {
    // From before accounts were kept apart: like `claim`.
    localStorage.setItem(keyOf(AUTO_KEY, owner), old);
    localStorage.removeItem(AUTO_KEY);
  }
  return JSON.parse(localStorage.getItem(keyOf(AUTO_KEY, owner)) || '[]');
}
export function setAutoDownload(key: string, on: boolean) {
  const keys = autoDownloadKeys().filter((k) => k !== key);
  const owner = getOwner();
  if (owner) localStorage.setItem(keyOf(AUTO_KEY, owner), JSON.stringify(on ? [...keys, key] : keys));
}

export async function removeDownloads(ids: string[]): Promise<void> {
  await ready;
  for (const id of ids) {
    if (pending.get(id) === 'queued' || pending.get(id) === 'failed') pending.delete(id);
    const d = done.has(id) ? await stored(id) : undefined;
    if (!d) continue;
    await run(STORE, 'readwrite', (s) => s.delete(d.id)).catch(() => {});
    if (DISK_BASE) await fetch(diskPath(fileOf(d)), { method: 'DELETE' }).catch(() => {});
    done.delete(id);
    for (const m of [audioUrls, coverUrls]) {
      const u = m.get(id);
      if (u) URL.revokeObjectURL(u);
      m.delete(id);
    }
  }
  notify();
}

/** Total bytes used by the signed-in account's downloads. */
export async function downloadsSize(): Promise<number> {
  const all = await run<StoredDownload[]>(STORE, 'readonly', (s) => s.getAll()).catch(() => []);
  return all.reduce((n, d) => n + (d.owner === getOwner() ? d.size : 0), 0);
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
