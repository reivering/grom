import { api } from '../api';
import { isDeviceTrack } from './localFiles';
import type { Track } from '../types';

// Tracks we've already asked the server to resolve recently (server caches the result).
const warmed = new Map<string, number>();
const WARM_TTL_MS = 20 * 60 * 1000;

/**
 * Ask the server to look up a track's audio before it's actually played, e.g. when the
 * finger touches a row or the mouse hovers it. The tap then starts in tens of ms.
 */
export function prewarmTrack(track: Track | null | undefined): void {
  if (!track || isDeviceTrack(track)) return;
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
