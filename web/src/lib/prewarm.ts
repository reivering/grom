import { api } from '../api';
import { isDeviceTrack } from './localFiles';
import { isDownloaded } from './downloads';
import type { Track } from '../types';

// Tracks we've already asked the server to resolve recently (server caches the result).
const warmed = new Map<string, number>();
// The same for batches. Apart, because the server skips some songs of a batch: pointing at one still prepares it.
const batched = new Map<string, number>();
const WARM_TTL_MS = 20 * 60 * 1000;

/**
 * Ask the server to look up a track's audio before it's actually played, e.g. when the
 * finger touches a row or the mouse hovers it. The tap then starts in tens of ms.
 */
export function prewarmTrack(track: Track | null | undefined): void {
  if (!track || isDeviceTrack(track) || isDownloaded(track.id)) return;
  const now = Date.now();
  const last = warmed.get(track.id);
  if (last && now - last < WARM_TTL_MS) return;
  warmed.set(track.id, now);
  api.preresolve(track).catch(() => warmed.delete(track.id));
}

/** Props to spread on a clickable track element. */
export function prewarmHandlers(track: Track | null | undefined) {
  return {
    onPointerEnter: () => prewarmTrack(track),
    onPointerDown: () => prewarmTrack(track),
  };
}

/** Prepare many tracks at once (e.g. the rows on screen), skipping ones done recently. */
export function prewarmMany(tracks: Track[]): void {
  const now = Date.now();
  const todo = tracks.filter((t) => {
    if (!t || isDeviceTrack(t) || isDownloaded(t.id)) return false;
    const last = batched.get(t.id);
    return !last || now - last >= WARM_TTL_MS;
  });
  if (todo.length === 0) return;
  for (const t of todo) batched.set(t.id, now);
  api.warm(todo.slice(0, 60)).catch(() => {
    for (const t of todo) batched.delete(t.id);
  });
}

/**
 * Watch rows (elements with data-warm-idx) inside a container and prepare the tracks
 * that are on screen once scrolling settles, so any visible song starts instantly.
 */
export function observeVisibleTracks(
  container: HTMLElement,
  getTracks: () => Track[]
): () => void {
  const visible = new Set<number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let first = true; // the first screenful isn't scrolling: prepare it at once
  const flush = () => {
    const tracks = getTracks();
    prewarmMany([...visible].sort((a, b) => a - b).map((i) => tracks[i]).filter(Boolean));
  };
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const idx = Number((e.target as HTMLElement).dataset.warmIdx);
        if (e.isIntersecting) visible.add(idx);
        else visible.delete(idx);
      }
      clearTimeout(timer);
      timer = setTimeout(flush, first ? 0 : 350);
      first = false;
    },
    { rootMargin: '200px 0px' }
  );
  const observeAll = () =>
    container.querySelectorAll<HTMLElement>('[data-warm-idx]').forEach((el) => io.observe(el));
  observeAll();
  const mo = new MutationObserver(() => {
    io.disconnect();
    visible.clear();
    observeAll();
  });
  mo.observe(container, { childList: true });
  return () => {
    clearTimeout(timer);
    io.disconnect();
    mo.disconnect();
  };
}
