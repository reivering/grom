import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { api } from '../api';
import { getOwner } from './owner';
import type { SongNote, Track } from '../types';

// One shared copy per song, so the progress bar and the notes panel make one request.
const notesBySong = new Map<string, SongNote[]>();
const listeners = new Set<() => void>();
const loading = new Set<string>();

// By account too: another server's notes are none of the next account's business.
const songKey = (t: Track) => `${getOwner()}::${t.artist}::${t.title}`;
const set = (key: string, notes: SongNote[]) => {
  notesBySong.set(key, notes);
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const NONE: SongNote[] = [];

/** Notes everyone on this server left on `track`, kept fresh while it's on screen. */
export function useSongNotes(track: Track | null) {
  const key = track ? songKey(track) : '';
  const notes = useSyncExternalStore(subscribe, () => notesBySong.get(key) ?? NONE);

  useEffect(() => {
    if (!track || notesBySong.has(key) || loading.has(key)) return;
    loading.add(key);
    api
      .getNotes(track)
      .then((n) => set(key, n))
      .catch(() => {}) // offline or signed out: just no notes
      .finally(() => loading.delete(key));
  }, [track, key]);

  const add = useCallback(
    async (body: string, atSec: number | null) => {
      if (track) set(key, await api.addNote(track, body, atSec));
    },
    [track, key]
  );
  const remove = useCallback(
    async (id: string) => {
      await api.deleteNote(id);
      set(key, (notesBySong.get(key) ?? []).filter((n) => n.id !== id));
    },
    [key]
  );

  return { notes, add, remove };
}
