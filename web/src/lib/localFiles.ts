/**
 * On-device music library. Audio files picked by the user are copied into this
 * device's IndexedDB (inside the app / browser profile) and are NEVER uploaded
 * to the Grom server. Tracks get `source: 'device'` and ids like `device:<uuid>`.
 */
import { useEffect, useState } from 'react';
import type { Track } from '../types';

const DB_NAME = 'grom-device-library';
const STORE = 'files';

interface StoredFile {
  id: string;
  blob: Blob;
  cover?: Blob | null;
  title: string;
  artist: string;
  album?: string | null;
  duration_sec?: number | null;
  added_at: number;
  file_name: string;
}

export const DEVICE_SOURCE = 'device';
export const isDeviceTrack = (t?: Track | null) => !!t && t.source === DEVICE_SOURCE;

let dbPromise: Promise<IDBDatabase> | null = null;
function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      })
  );
}

// ---------- change notifications ----------
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

// ---------- object URL cache (per session) ----------
const audioUrls = new Map<string, string>();
const coverUrls = new Map<string, string>();

function coverUrlFor(f: StoredFile): string | null {
  if (!f.cover) return null;
  let u = coverUrls.get(f.id);
  if (!u) {
    u = URL.createObjectURL(f.cover);
    coverUrls.set(f.id, u);
  }
  return u;
}

function toTrack(f: StoredFile): Track {
  return {
    id: f.id,
    title: f.title,
    artist: f.artist,
    album: f.album ?? null,
    duration_sec: f.duration_sec ?? null,
    cover_url: coverUrlFor(f),
    source: DEVICE_SOURCE,
  };
}

export async function listDeviceTracks(): Promise<Track[]> {
  const all = await tx<StoredFile[]>('readonly', (s) => s.getAll() as IDBRequest<StoredFile[]>);
  return all.sort((a, b) => b.added_at - a.added_at).map(toTrack);
}

export async function getDeviceAudioUrl(id: string): Promise<string | null> {
  const cached = audioUrls.get(id);
  if (cached) return cached;
  const f = await tx<StoredFile | undefined>('readonly', (s) => s.get(id) as IDBRequest<StoredFile | undefined>);
  if (!f) return null;
  const url = URL.createObjectURL(f.blob);
  audioUrls.set(id, url);
  return url;
}

export async function removeDeviceTrack(id: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(id));
  for (const m of [audioUrls, coverUrls]) {
    const u = m.get(id);
    if (u) URL.revokeObjectURL(u);
    m.delete(id);
  }
  notify();
}

const AUDIO_EXT = /\.(mp3|m4a|aac|flac|ogg|oga|opus|wav|webm|alac|aiff?)$/i;

export async function addDeviceFiles(
  files: FileList | File[],
  onProgress?: (done: number, total: number) => void
): Promise<number> {
  const list = Array.from(files).filter((f) => f.type.startsWith('audio/') || AUDIO_EXT.test(f.name));
  let added = 0;
  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    try {
      const meta = await readTags(file);
      const fromName = parseFileName(file.name);
      const duration = await probeDuration(file);
      const entry: StoredFile = {
        id: `device:${crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`}`,
        blob: file,
        cover: meta.cover ?? null,
        title: meta.title || fromName.title,
        artist: meta.artist || fromName.artist || 'Unknown Artist',
        album: meta.album ?? null,
        duration_sec: duration,
        added_at: Date.now() + i,
        file_name: file.name,
      };
      await tx('readwrite', (s) => s.put(entry));
      added++;
    } catch {
      // skip unreadable file
    }
    onProgress?.(i + 1, list.length);
  }
  if (added) notify();
  return added;
}

export function useDeviceTracks(): { tracks: Track[]; loading: boolean } {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    const load = () =>
      listDeviceTracks()
        .then((t) => alive && setTracks(t))
        .catch(() => alive && setTracks([]))
        .finally(() => alive && setLoading(false));
    void load();
    listeners.add(load);
    return () => {
      alive = false;
      listeners.delete(load);
    };
  }, []);
  return { tracks, loading };
}

// ---------- metadata helpers ----------
function parseFileName(name: string): { title: string; artist: string } {
  const base = name.replace(/\.[^.]+$/, '').replace(/^\d{1,3}[\s._-]+/, '').trim();
  const parts = base.split(' - ');
  if (parts.length >= 2) return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
  return { artist: '', title: base };
}

function probeDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const a = new Audio();
    const done = (v: number | null) => {
      URL.revokeObjectURL(url);
      resolve(v);
    };
    const timer = setTimeout(() => done(null), 4000);
    a.preload = 'metadata';
    a.onloadedmetadata = () => {
      clearTimeout(timer);
      done(Number.isFinite(a.duration) ? Math.round(a.duration) : null);
    };
    a.onerror = () => {
      clearTimeout(timer);
      done(null);
    };
    a.src = url;
  });
}

interface Tags {
  title?: string;
  artist?: string;
  album?: string;
  cover?: Blob | null;
}

async function readTags(file: File): Promise<Tags> {
  const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
  const magic = String.fromCharCode(head[0], head[1], head[2], head[3]);
  if (magic.startsWith('ID3')) {
    const size = ((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) | ((head[8] & 0x7f) << 7) | (head[9] & 0x7f);
    const buf = new Uint8Array(await file.slice(0, Math.min(size + 10, 8 * 1024 * 1024)).arrayBuffer());
    return parseId3(buf);
  }
  if (magic === 'fLaC') {
    const buf = new Uint8Array(await file.slice(0, 8 * 1024 * 1024).arrayBuffer());
    return parseFlac(buf);
  }
  return {};
}

function decodeText(bytes: Uint8Array, enc: number): string {
  let label = 'latin1';
  if (enc === 1) label = 'utf-16';
  else if (enc === 2) label = 'utf-16be';
  else if (enc === 3) label = 'utf-8';
  try {
    return new TextDecoder(label).decode(bytes).replace(/\u0000+$/g, '').split('\u0000')[0].trim();
  } catch {
    return '';
  }
}

function parseId3(b: Uint8Array): Tags {
  const ver = b[3];
  const tags: Tags = {};
  let p = 10;
  if (b[5] & 0x40) {
    // extended header
    const ext = ver === 4
      ? ((b[10] & 0x7f) << 21) | ((b[11] & 0x7f) << 14) | ((b[12] & 0x7f) << 7) | (b[13] & 0x7f)
      : ((b[10] << 24) | (b[11] << 16) | (b[12] << 8) | b[13]) + 4;
    p += ext;
  }
  const idLen = ver === 2 ? 3 : 4;
  const hdrLen = ver === 2 ? 6 : 10;
  while (p + hdrLen < b.length) {
    const id = String.fromCharCode(...b.subarray(p, p + idLen));
    if (!/^[A-Z0-9]+$/.test(id)) break;
    let size: number;
    if (ver === 2) size = (b[p + 3] << 16) | (b[p + 4] << 8) | b[p + 5];
    else if (ver === 4)
      size = ((b[p + 4] & 0x7f) << 21) | ((b[p + 5] & 0x7f) << 14) | ((b[p + 6] & 0x7f) << 7) | (b[p + 7] & 0x7f);
    else size = ((b[p + 4] << 24) | (b[p + 5] << 16) | (b[p + 6] << 8) | b[p + 7]) >>> 0;
    const start = p + hdrLen;
    const end = Math.min(start + size, b.length);
    const data = b.subarray(start, end);
    if (size <= 0) break;
    if (id === 'TIT2' || id === 'TT2') tags.title = decodeText(data.subarray(1), data[0]);
    else if (id === 'TPE1' || id === 'TP1') tags.artist = decodeText(data.subarray(1), data[0]);
    else if (id === 'TALB' || id === 'TAL') tags.album = decodeText(data.subarray(1), data[0]);
    else if ((id === 'APIC' || id === 'PIC') && !tags.cover && end - start === size) {
      const enc = data[0];
      let q = 1;
      let mime = 'image/jpeg';
      if (id === 'APIC') {
        const z = data.indexOf(0, q);
        mime = String.fromCharCode(...data.subarray(q, z)) || 'image/jpeg';
        q = z + 1;
      } else {
        const fmt = String.fromCharCode(...data.subarray(q, q + 3));
        mime = fmt.toUpperCase() === 'PNG' ? 'image/png' : 'image/jpeg';
        q += 3;
      }
      q += 1; // picture type
      if (enc === 1 || enc === 2) {
        while (q + 1 < data.length && !(data[q] === 0 && data[q + 1] === 0)) q += 2;
        q += 2;
      } else {
        while (q < data.length && data[q] !== 0) q++;
        q += 1;
      }
      if (!mime.includes('/')) mime = `image/${mime.toLowerCase()}`;
      tags.cover = new Blob([data.slice(q)], { type: mime });
    }
    p = start + size;
  }
  return tags;
}

function parseFlac(b: Uint8Array): Tags {
  const tags: Tags = {};
  let p = 4;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  while (p + 4 <= b.length) {
    const last = (b[p] & 0x80) !== 0;
    const type = b[p] & 0x7f;
    const len = (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3];
    const start = p + 4;
    if (start + len > b.length) break;
    if (type === 4) {
      let q = start;
      const vlen = dv.getUint32(q, true);
      q += 4 + vlen;
      const count = dv.getUint32(q, true);
      q += 4;
      const dec = new TextDecoder('utf-8');
      for (let i = 0; i < count && q + 4 <= start + len; i++) {
        const l = dv.getUint32(q, true);
        q += 4;
        const s = dec.decode(b.subarray(q, q + l));
        q += l;
        const eq = s.indexOf('=');
        const k = s.slice(0, eq).toUpperCase();
        const v = s.slice(eq + 1);
        if (k === 'TITLE') tags.title = v;
        else if (k === 'ARTIST' && !tags.artist) tags.artist = v;
        else if (k === 'ALBUM') tags.album = v;
      }
    } else if (type === 6 && !tags.cover) {
      let q = start + 4;
      const ml = dv.getUint32(q, false);
      q += 4;
      const mime = new TextDecoder().decode(b.subarray(q, q + ml)) || 'image/jpeg';
      q += ml;
      const dl = dv.getUint32(q, false);
      q += 4 + dl + 16;
      const pl = dv.getUint32(q, false);
      q += 4;
      tags.cover = new Blob([b.slice(q, q + pl)], { type: mime });
    }
    if (last) break;
    p = start + len;
  }
  return tags;
}
