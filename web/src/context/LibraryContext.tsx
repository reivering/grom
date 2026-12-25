import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { autoDownloadKeys, downloadTracks, kvGet, kvSet } from '../lib/downloads';
import { getOwner } from '../lib/owner';
import { useAuth } from './AuthContext';
import { api, type SyncAction, type SyncResult } from '../api';
import type { LibrarySnapshot, PlaylistDetail, Track } from '../types';

interface LibraryContextValue {
  library: LibrarySnapshot;
  loading: boolean;
  refresh: () => Promise<void>;
  /** How the last sync with other devices went; null before the first one and on a server. */
  sync: SyncResult | null;
  syncNow: (action?: SyncAction) => Promise<SyncResult | null>;
  isLiked: (trackId: string) => boolean;
  isAlbumSaved: (albumId: string) => boolean;
  isArtistSaved: (artistId: string) => boolean;
  toggleLike: (track: Track) => Promise<void>;
  createPlaylist: (title: string, description?: string) => Promise<PlaylistDetail>;
  importFromUrl: (url: string) => Promise<PlaylistDetail>;
  importCsvFiles: (
    entries: {
      title: string;
      target: 'liked' | 'playlist';
      items: { track: Track; liked_at?: number }[];
    }[]
  ) => Promise<{ lastPlaylistId: string | null; importedLiked: boolean }>;
  deletePlaylist: (id: string) => Promise<void>;
  togglePinPlaylist: (id: string) => Promise<void>;
  addTrackToPlaylist: (playlistId: string, track: Track) => Promise<void>;
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  toggleSaveAlbum: (album: {
    id: string;
    title: string;
    artist: string;
    cover_url?: string | null;
    source?: string;
    external_url?: string | null;
    tracks?: Track[];
  }) => Promise<void>;
  toggleSaveArtist: (artist: {
    id: string;
    name: string;
    image_url?: string | null;
    source?: string;
  }) => Promise<void>;
  updateDisplayName: (name: string) => Promise<void>;
  recordPlay: (track: Track) => void;
}

const EMPTY_LIBRARY: LibrarySnapshot = {
  settings: { display_name: '' },
  liked_tracks: [],
  playlists: [],
  saved_albums: [],
  saved_artists: [],
  recently_played: [],
};

const LibraryContext = createContext<LibraryContextValue | null>(null);

export const LibraryProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [library, setLibrary] = useState<LibrarySnapshot>(EMPTY_LIBRARY);
  const { isLocal } = useAuth();
  const [loading, setLoading] = useState(true);

  // Show the copy saved on this device right away; the server's answer replaces it.
  useEffect(() => {
    void kvGet<LibrarySnapshot>('library').then((cached) => {
      if (cached) setLibrary((prev) => (prev === EMPTY_LIBRARY ? cached : prev));
    });
  }, []);

  const refresh = useCallback(async () => {
    const owner = getOwner();
    try {
      const snap = await api.getLibrary();
      if (getOwner() !== owner) return; // signed out meanwhile
      setLibrary(snap);
      void kvSet('library', snap);
    } catch (err) {
      console.error('Failed to load library:', err);
      // Offline: show the library as it was last time, so downloads are reachable.
      const cached = await kvGet<LibrarySnapshot>('library');
      if (cached) setLibrary((prev) => (prev === EMPTY_LIBRARY ? cached : prev));
    } finally {
      setLoading(false);
    }
  }, []);

  // Also when the connection is back.
  useEffect(() => {
    void refresh();
    window.addEventListener('online', refresh);
    return () => window.removeEventListener('online', refresh);
  }, [refresh]);

  const [sync, setSync] = useState<SyncResult | null>(null);
  const syncNow = useCallback(async (action: SyncAction = { action: 'sync' }) => {
    const result = await api.syncLibrary(action).catch(() => null); // the app is just waking up
    if (result) setSync(result);
    if (result?.changed) await refresh();
    return result;
  }, [refresh]);

  // Sync when Grom opens or comes back to the front, and every 5 minutes while it's on screen.
  useEffect(() => {
    if (!isLocal) return;
    let timer: number | undefined;
    let stopped = false;
    const run = async () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      await syncNow();
      window.clearTimeout(timer);
      if (!stopped) timer = window.setTimeout(run, 300_000);
    };
    void run();
    document.addEventListener('visibilitychange', run);
    window.addEventListener('online', run);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', run);
      window.removeEventListener('online', run);
    };
  }, [isLocal, syncNow]);

  // And shortly after a change here.
  const { liked_tracks, playlists, saved_albums, saved_artists } = library;
  useEffect(() => {
    if (!isLocal || loading) return;
    const timer = window.setTimeout(() => void syncNow(), 3000);
    return () => window.clearTimeout(timer);
  }, [isLocal, loading, syncNow, liked_tracks, playlists, saved_albums, saved_artists]);

  // Download songs newly added to lists the user downloaded. A playlist is refetched only when its size changes.
  const seenCounts = useRef(new Map<string, number>());
  useEffect(() => {
    const keys = autoDownloadKeys();
    const owner = getOwner();
    if (keys.includes('liked')) void downloadTracks(library.liked_tracks);
    for (const pl of library.playlists) {
      const key = `playlist:${pl.id}`;
      if (!keys.includes(key) || seenCounts.current.get(key) === pl.track_count) continue;
      seenCounts.current.set(key, pl.track_count);
      void api.getPlaylist(pl.id).then((d) => (getOwner() === owner ? downloadTracks(d.tracks) : undefined)).catch(() => seenCounts.current.delete(key));
    }
  }, [library]);

  const likedIds = useMemo(() => new Set(library.liked_tracks.map((t) => t.id)), [library.liked_tracks]);
  const albumIds = useMemo(() => new Set(library.saved_albums.map((a) => a.id)), [library.saved_albums]);
  const artistIds = useMemo(() => new Set(library.saved_artists.map((a) => a.id)), [library.saved_artists]);

  const isLiked = useCallback((id: string) => likedIds.has(id), [likedIds]);
  const isAlbumSaved = useCallback((id: string) => albumIds.has(id), [albumIds]);
  const isArtistSaved = useCallback((id: string) => artistIds.has(id), [artistIds]);

  const toggleLike = useCallback(
    async (track: Track) => {
      const currentlyLiked = likedIds.has(track.id);
      setLibrary((prev) => ({
        ...prev,
        liked_tracks: currentlyLiked
          ? prev.liked_tracks.filter((t) => t.id !== track.id)
          : [track, ...prev.liked_tracks.filter((t) => t.id !== track.id)],
      }));
      try {
        if (currentlyLiked) {
          await api.unlikeTrack(track.id);
        } else {
          await api.likeTrack(track);
        }
      } catch (err) {
        console.error(err);
        refresh();
      }
    },
    [likedIds, refresh]
  );

  const createPlaylist = useCallback(
    async (title: string, description?: string) => {
      const created = await api.createPlaylist({
        title,
        subtitle: library.settings.display_name || 'You',
        description: description || null,
        source: 'local',
        tracks: [],
      });
      await refresh();
      return created;
    },
    [library.settings.display_name, refresh]
  );

  const importFromUrl = useCallback(
    async (url: string) => {
      const resolved = await api.resolveUrl(url);
      const created = await api.createPlaylist({
        title: resolved.title || 'Imported Playlist',
        subtitle: resolved.subtitle || (resolved.source === 'spotify' ? 'Spotify' : 'YouTube'),
        description: resolved.description || null,
        cover_url: resolved.cover_url || resolved.tracks[0]?.cover_url || null,
        source: resolved.source,
        external_url: resolved.external_url || url,
        tracks: resolved.tracks,
      });
      await refresh();
      return created;
    },
    [refresh]
  );

  const importCsvFiles = useCallback(
    async (
      entries: {
        title: string;
        target: 'liked' | 'playlist';
        items: { track: Track; liked_at?: number }[];
      }[]
    ) => {
      let lastPlaylistId: string | null = null;
      let importedLiked = false;

      for (const entry of entries) {
        if (entry.items.length === 0) continue;
        if (entry.target === 'liked') {
          await api.bulkLikeTracks(entry.items);
          importedLiked = true;
        } else {
          const created = await api.createPlaylist({
            title: entry.title.trim() || 'Imported CSV',
            subtitle: 'CSV Import',
            source: 'csv',
            tracks: entry.items.map((i) => i.track),
          });
          lastPlaylistId = created.id;
        }
      }

      await refresh();
      return { lastPlaylistId, importedLiked };
    },
    [refresh]
  );

  const deletePlaylist = useCallback(
    async (id: string) => {
      setLibrary((prev) => ({
        ...prev,
        playlists: prev.playlists.filter((p) => p.id !== id),
      }));
      await api.deletePlaylist(id);
    },
    []
  );

  const togglePinPlaylist = useCallback(
    async (id: string) => {
      await api.togglePinPlaylist(id);
      await refresh();
    },
    [refresh]
  );

  const addTrackToPlaylist = useCallback(
    async (playlistId: string, track: Track) => {
      await api.addTrackToPlaylist(playlistId, track);
      await refresh();
    },
    [refresh]
  );

  const removeTrackFromPlaylist = useCallback(
    async (playlistId: string, trackId: string) => {
      await api.removeTrackFromPlaylist(playlistId, trackId);
      await refresh();
    },
    [refresh]
  );

  const toggleSaveAlbum = useCallback(
    async (album: {
      id: string;
      title: string;
      artist: string;
      cover_url?: string | null;
      source?: string;
      external_url?: string | null;
      tracks?: Track[];
    }) => {
      if (albumIds.has(album.id)) {
        await api.removeAlbum(album.id);
      } else {
        await api.saveAlbum(album);
      }
      await refresh();
    },
    [albumIds, refresh]
  );

  const toggleSaveArtist = useCallback(
    async (artist: { id: string; name: string; image_url?: string | null; source?: string }) => {
      if (artistIds.has(artist.id)) {
        await api.removeArtist(artist.id);
      } else {
        await api.saveArtist(artist);
      }
      await refresh();
    },
    [artistIds, refresh]
  );

  const updateDisplayName = useCallback(async (name: string) => {
    const updated = await api.updateSettings(name);
    setLibrary((prev) => ({ ...prev, settings: updated }));
  }, []);

  const recordPlay = useCallback((track: Track) => {
    setLibrary((prev) => ({
      ...prev,
      recently_played: [track, ...prev.recently_played.filter((t) => t.id !== track.id)].slice(0, 24),
    }));
    api.recordHistory(track).catch(() => {});
  }, []);

  return (
    <LibraryContext.Provider
      value={{
        library,
        loading,
        refresh,
        sync,
        syncNow,
        isLiked,
        isAlbumSaved,
        isArtistSaved,
        toggleLike,
        createPlaylist,
        importFromUrl,
        importCsvFiles,
        deletePlaylist,
        togglePinPlaylist,
        addTrackToPlaylist,
        removeTrackFromPlaylist,
        toggleSaveAlbum,
        toggleSaveArtist,
        updateDisplayName,
        recordPlay,
      }}
    >
      {children}
    </LibraryContext.Provider>
  );
};

export function useLibrary(): LibraryContextValue {
  const ctx = useContext(LibraryContext);
  if (!ctx) throw new Error('useLibrary must be used within LibraryProvider');
  return ctx;
}
