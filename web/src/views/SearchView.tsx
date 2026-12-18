import React, { useCallback, useEffect, useState } from 'react';
import { Check, Clock, Loader2, Play, Plus, Search as SearchIcon, X } from 'lucide-react';
import { api, getTrackCoverUrl, openArtistByName } from '../api';
import { ArtistLinks } from '../components/ArtistLinks';
import { CoverArt } from '../components/CoverArt';
import { Avatar } from '../components/ProfileSheet';
import { TrackList } from '../components/TrackList';
import { useAuth } from '../context/AuthContext';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import type { AlbumSummary, AppView, ArtistSummary, SearchResponse, Track } from '../types';

interface SearchViewProps {
  query: string;
  onSelectQuery: (q: string) => void;
  onNavigate: (view: AppView) => void;
  onOpenProfile?: () => void;
}

type RecentSearchItem =
  | { kind: 'query'; key: string; query: string; track?: Track | null; ts: number }
  | { kind: 'album'; key: string; album: AlbumSummary; ts: number }
  | { kind: 'artist'; key: string; artist: ArtistSummary; ts: number };

const MAX_RECENTS = 16;

function storageKeyForUser(userId?: string | null) {
  return `grom_recent_searches_${userId || 'default'}`;
}

function loadRecents(userId?: string | null): RecentSearchItem[] {
  try {
    const raw = localStorage.getItem(storageKeyForUser(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveRecents(userId: string | null | undefined, items: RecentSearchItem[]) {
  try {
    localStorage.setItem(storageKeyForUser(userId), JSON.stringify(items.slice(0, MAX_RECENTS)));
  } catch {
    // ignore
  }
}

export const SearchView: React.FC<SearchViewProps> = ({ query, onSelectQuery, onNavigate, onOpenProfile }) => {
  const { user } = useAuth();
  const { playList, playTrack } = usePlayer();
  const { refresh } = useLibrary();

  const [results, setResults] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedResolved, setSavedResolved] = useState(false);
  const [recents, setRecents] = useState<RecentSearchItem[]>(() => loadRecents(user?.id));

  useEffect(() => {
    setRecents(loadRecents(user?.id));
  }, [user?.id]);

  const pushRecent = useCallback(
    (item: RecentSearchItem) => {
      setRecents((prev) => {
        const filtered = prev.filter((r) => r.key !== item.key);
        const next = [item, ...filtered].slice(0, MAX_RECENTS);
        saveRecents(user?.id, next);
        return next;
      });
    },
    [user?.id]
  );

  const removeRecent = useCallback(
    (key: string) => {
      setRecents((prev) => {
        const next = prev.filter((r) => r.key !== key);
        saveRecents(user?.id, next);
        return next;
      });
    },
    [user?.id]
  );

  const clearRecents = useCallback(() => {
    setRecents([]);
    saveRecents(user?.id, []);
  }, [user?.id]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResults(null);
      setError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setSavedResolved(false);

    const timer = setTimeout(async () => {
      try {
        const res = await api.search(trimmed, 25);
        if (!cancelled) {
          setResults(res);
          const topTrack = res.resolved_link?.tracks[0] ?? res.tracks[0] ?? null;
          if (trimmed.length >= 2 && (topTrack || res.albums.length > 0 || res.artists.length > 0)) {
            pushRecent({
              kind: 'query',
              key: `q:${trimmed.toLowerCase()}`,
              query: res.resolved_link?.title || trimmed,
              track: topTrack,
              ts: Date.now(),
            });
          }
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Search failed');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 320);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, pushRecent]);

  const handleSaveResolved = async () => {
    if (!results?.resolved_link) return;
    const rl = results.resolved_link;
    await api.createPlaylist({
      title: rl.title || 'Imported Playlist',
      subtitle: rl.subtitle || rl.source,
      description: rl.description || null,
      cover_url: rl.cover_url || rl.tracks[0]?.cover_url || null,
      source: rl.source,
      external_url: rl.external_url || query,
      tracks: rl.tracks,
    });
    await refresh();
    setSavedResolved(true);
  };

  // Phone-only header: title + big white search field (desktop uses the top bar)
  const mobileHeader = (
    <div className="md:hidden sticky top-0 z-10 -mx-4 px-4 pt-3 pb-3 bg-[#121212]">
      {!query.trim() && (
        <div className="flex items-center gap-3 mb-3.5">
          <Avatar onClick={onOpenProfile} />
          <h1 className="text-[22px] font-bold tracking-tight text-white">Search</h1>
        </div>
      )}
      <div className="flex items-center gap-2.5 h-12 rounded-md bg-white px-3 text-black">
        <SearchIcon size={22} strokeWidth={2.2} className="shrink-0" />
        <input
          type="search"
          value={query}
          onChange={(e) => onSelectQuery(e.target.value)}
          placeholder="What do you want to listen to?"
          enterKeyHint="search"
          className="flex-1 min-w-0 bg-transparent text-[15px] font-medium placeholder-[#555] focus:outline-none"
        />
        {query && (
          <button onClick={() => onSelectQuery('')} className="p-1 text-black/70" aria-label="Clear">
            <X size={20} />
          </button>
        )}
      </div>
    </div>
  );

  if (!query.trim()) {
    return (
      <div className="px-4 md:px-6 pt-0 md:pt-6 pb-14 select-none">
        {mobileHeader}
        <div className="flex items-center justify-between mb-5 mt-2 md:mt-0">
          <div>
            <h1 className="hidden md:block text-[24px] font-bold tracking-tight text-white">Search</h1>
            <p className="text-[13px] text-[#8e8e8e] mt-1">
              Search songs, artists and albums, or paste a Spotify or YouTube link.
            </p>
          </div>
          {recents.length > 0 && (
            <button
              onClick={clearRecents}
              className="text-[12px] text-[#8e8e8e] hover:text-white transition-colors"
            >
              Clear recent searches
            </button>
          )}
        </div>

        {recents.length > 0 ? (
          <section>
            <div className="flex items-center gap-2 text-[14px] font-bold text-white tracking-tight mb-4">
              <Clock size={14} className="text-[#8e8e8e]" />
              <span>Recent searches</span>
            </div>

            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 xl:grid-cols-7 gap-4 md:gap-5">
              {recents.map((item) => {
                if (item.kind === 'artist') {
                  return (
                    <div
                      key={item.key}
                      onClick={() =>
                        onNavigate({ kind: 'artist', id: item.artist.id, source: item.artist.source })
                      }
                      className="group relative cursor-pointer flex flex-col"
                    >
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          removeRecent(item.key);
                        }}
                        title="Remove"
                        className="absolute top-1.5 right-1.5 z-10 w-6 h-6 rounded-full bg-black/80 text-white/80 hover:text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                      >
                        <X size={12} />
                      </button>
                      <div className="mb-2.5 aspect-square w-full overflow-hidden rounded-full">
                        <CoverArt
                          src={item.artist.image_url}
                          alt={item.artist.name}
                          variant="artist"
                          className="w-full h-full rounded-full transition-transform duration-300 group-hover:scale-[1.03]"
                          iconSize={28}
                        />
                      </div>
                      <div className="text-[13px] font-semibold text-white truncate text-center">
                        {item.artist.name}
                      </div>
                      <div className="text-[11px] text-[#8e8e8e] text-center mt-0.5">Artist</div>
                    </div>
                  );
                }

                if (item.kind === 'album') {
                  return (
                    <div
                      key={item.key}
                      onClick={() =>
                        onNavigate({ kind: 'album', id: item.album.id, source: item.album.source })
                      }
                      className="group relative cursor-pointer flex flex-col"
                    >
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          removeRecent(item.key);
                        }}
                        title="Remove"
                        className="absolute top-1.5 right-1.5 z-10 w-6 h-6 rounded-full bg-black/80 text-white/80 hover:text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                      >
                        <X size={12} />
                      </button>
                      <div className="mb-2.5 aspect-square w-full overflow-hidden rounded-md">
                        <CoverArt
                          src={item.album.cover_url}
                          alt={item.album.title}
                          variant="album"
                          className="w-full h-full rounded-md transition-transform duration-300 group-hover:scale-[1.03]"
                          iconSize={28}
                        />
                      </div>
                      <div className="text-[13px] font-semibold text-white truncate">
                        {item.album.title}
                      </div>
                      <div className="text-[12px] text-[#8e8e8e] truncate mt-0.5">
                        <ArtistLinks
                          artist={item.album.artist}
                          onArtistClick={(a) => void openArtistByName(a, onNavigate)}
                        />
                      </div>
                    </div>
                  );
                }

                // kind === 'query'
                const t = item.track;
                return (
                  <div
                    key={item.key}
                    onClick={() => onSelectQuery(item.query)}
                    className="group relative cursor-pointer flex flex-col"
                  >
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        removeRecent(item.key);
                      }}
                      title="Remove"
                      className="absolute top-1.5 right-1.5 z-10 w-6 h-6 rounded-full bg-black/80 text-white/80 hover:text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                    >
                      <X size={12} />
                    </button>
                    <div className="relative mb-2.5 aspect-square w-full overflow-hidden rounded-md">
                      {t ? (
                        <CoverArt
                          src={getTrackCoverUrl(t)}
                          alt={t.title}
                          className="w-full h-full rounded-md transition-transform duration-300 group-hover:scale-[1.03]"
                          iconSize={28}
                        />
                      ) : (
                        <div className="w-full h-full rounded-md bg-[#111] border border-white/[0.08] flex items-center justify-center text-white/30">
                          <SearchIcon size={24} />
                        </div>
                      )}
                      {t && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            playTrack(t);
                          }}
                          title={`Play ${t.title}`}
                          className="absolute bottom-2 right-2 w-9 h-9 rounded-full bg-white text-black flex items-center justify-center opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 transition-all shadow-xl"
                        >
                          <Play size={15} fill="currentColor" className="ml-0.5" />
                        </button>
                      )}
                    </div>
                    <div className="text-[13px] font-semibold text-white truncate">
                      {t ? t.title : item.query}
                    </div>
                    <div className="text-[12px] text-[#8e8e8e] truncate mt-0.5">
                      {t ? (
                        <ArtistLinks
                          artist={t.artist}
                          onArtistClick={(a) => void openArtistByName(a, onNavigate)}
                        />
                      ) : (
                        'Search'
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}
      </div>
    );
  }

  return (
    <div className="px-4 md:px-6 pt-0 md:pt-3 pb-14 select-none">
      {mobileHeader}
      {loading && (
        <div className="flex items-center gap-2.5 text-[13px] text-[#8e8e8e] py-8">
          <Loader2 size={16} className="animate-spin text-white" />
          <span>Searching…</span>
        </div>
      )}

      {error && !loading && (
        <div className="py-8 text-[13px] text-white/75 border-b border-white/10">{error}</div>
      )}

      {!loading && results?.resolved_link && (
        <section className="mb-8">
          <div className="flex items-end gap-5 mb-6">
            <CoverArt
              src={results.resolved_link.cover_url}
              alt={results.resolved_link.title}
              className="w-36 h-36 rounded-md"
              iconSize={40}
            />
            <div className="min-w-0">
              <div className="text-[11px] uppercase tracking-wider text-[#8e8e8e] mb-1">
                {results.resolved_link.source} {results.resolved_link.kind}
              </div>
              <h1 className="text-[28px] font-bold text-white tracking-tight truncate">
                {results.resolved_link.title}
              </h1>
              {results.resolved_link.subtitle && (
                <p className="text-[13px] text-[#8e8e8e] mt-1">{results.resolved_link.subtitle}</p>
              )}
              <div className="flex items-center gap-3 mt-4">
                <button
                  onClick={() => playList(results.resolved_link!.tracks, 0)}
                  className="inline-flex items-center gap-2 bg-white text-black text-[13px] font-semibold px-5 py-2 rounded-full hover:opacity-90"
                >
                  <Play size={14} fill="currentColor" />
                  <span>Play</span>
                </button>
                <button
                  onClick={handleSaveResolved}
                  disabled={savedResolved}
                  className="inline-flex items-center gap-1.5 border border-white/25 text-white text-[13px] font-medium px-4 py-2 rounded-full hover:border-white/60 disabled:opacity-60"
                >
                  {savedResolved ? <Check size={14} /> : <Plus size={14} />}
                  <span>{savedResolved ? 'Saved to Library' : 'Save to Library'}</span>
                </button>
              </div>
            </div>
          </div>

          <TrackList
            tracks={results.resolved_link.tracks}
            onArtistClick={(name) => void openArtistByName(name, onNavigate)}
          />
        </section>
      )}

      {!loading && results && !results.resolved_link && (
        <>
          {/* Top Result (Artist) + Top Songs hero when an artist matches */}
          {results.artists.length > 0 && (
            <section className="mb-9 grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-6">
              <div>
                <h2 className="text-[16px] font-bold text-white tracking-tight mb-3">Top result</h2>
                {(() => {
                  const topArtist = results.artists[0];
                  return (
                    <div
                      onClick={() => {
                        pushRecent({
                          kind: 'artist',
                          key: `art:${topArtist.id}`,
                          artist: topArtist,
                          ts: Date.now(),
                        });
                        onNavigate({ kind: 'artist', id: topArtist.id, source: topArtist.source });
                      }}
                      className="group relative p-5 rounded-lg bg-[#0d0d0d] hover:bg-white/[0.08] border border-white/[0.08] transition-colors cursor-pointer flex flex-col justify-between min-h-[216px]"
                    >
                      <CoverArt
                        src={topArtist.image_url}
                        alt={topArtist.name}
                        variant="artist"
                        className="w-24 h-24 rounded-full mb-4 shadow-xl"
                        iconSize={36}
                      />
                      <div>
                        <div className="text-[26px] font-bold text-white tracking-tight truncate">
                          {topArtist.name}
                        </div>
                        <div className="mt-1.5 inline-flex items-center gap-2">
                          <span className="text-[11px] font-medium uppercase tracking-wider text-white/80 bg-white/[0.1] rounded-full px-2.5 py-0.5">
                            Artist
                          </span>
                        </div>
                      </div>
                      <button
                        onClick={async (e) => {
                          e.stopPropagation();
                          try {
                            const detail = await api.getDeezerArtist(topArtist.id);
                            if (detail.tracks.length > 0) playList(detail.tracks, 0);
                          } catch {
                            onNavigate({ kind: 'artist', id: topArtist.id, source: topArtist.source });
                          }
                        }}
                        title={`Play ${topArtist.name}`}
                        className="absolute bottom-5 right-5 w-11 h-11 rounded-full bg-white text-black flex items-center justify-center opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 transition-all shadow-2xl"
                      >
                        <Play size={18} fill="currentColor" className="ml-0.5" />
                      </button>
                    </div>
                  );
                })()}
              </div>

              {results.tracks.length > 0 && (
                <div className="min-w-0">
                  <h2 className="text-[16px] font-bold text-white tracking-tight mb-3">Songs</h2>
                  <TrackList
                    tracks={results.tracks.slice(0, 5)}
                    showAlbum={false}
                    singleTrackPlay
                    onArtistClick={(name) => void openArtistByName(name, onNavigate)}
                  />
                </div>
              )}
            </section>
          )}

          {/* Remaining Tracks (or full list if no artist hero) */}
          {results.tracks.length > (results.artists.length > 0 ? 5 : 0) && (
            <section className="mb-9">
              <h2 className="text-[16px] font-bold text-white tracking-tight mb-3">
                {results.artists.length > 0 ? 'More songs' : 'Songs'}
              </h2>
              <TrackList
                tracks={
                  results.artists.length > 0
                    ? results.tracks.slice(5, 15)
                    : results.tracks.slice(0, 12)
                }
                singleTrackPlay
                onArtistClick={(name) => void openArtistByName(name, onNavigate)}
              />
            </section>
          )}

          {/* Albums */}
          {results.albums.length > 0 && (
            <section className="mb-9">
              <h2 className="text-[16px] font-bold text-white tracking-tight mb-4">Albums</h2>
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 xl:grid-cols-8 gap-5">
                {results.albums.map((alb) => (
                  <div
                    key={alb.id}
                    onClick={() => {
                      pushRecent({ kind: 'album', key: `alb:${alb.id}`, album: alb, ts: Date.now() });
                      onNavigate({ kind: 'album', id: alb.id, source: alb.source });
                    }}
                    className="group cursor-pointer flex flex-col"
                  >
                    <div className="mb-2.5 aspect-square w-full overflow-hidden rounded-md">
                      <CoverArt
                        src={alb.cover_url}
                        alt={alb.title}
                        variant="album"
                        className="w-full h-full rounded-md transition-transform duration-300 group-hover:scale-[1.03]"
                        iconSize={28}
                      />
                    </div>
                    <div className="text-[13px] font-semibold text-white truncate">{alb.title}</div>
                    <div className="text-[12px] text-[#8e8e8e] truncate mt-0.5">
                      <ArtistLinks
                        artist={alb.artist}
                        onArtistClick={(a) => void openArtistByName(a, onNavigate)}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Artists */}
          {results.artists.length > 0 && (
            <section className="mb-9">
              <h2 className="text-[16px] font-bold text-white tracking-tight mb-4">Artists</h2>
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 xl:grid-cols-8 gap-5">
                {results.artists.map((art) => (
                  <div
                    key={art.id}
                    onClick={() => {
                      pushRecent({ kind: 'artist', key: `art:${art.id}`, artist: art, ts: Date.now() });
                      onNavigate({ kind: 'artist', id: art.id, source: art.source });
                    }}
                    className="group cursor-pointer flex flex-col"
                  >
                    <div className="mb-2.5 aspect-square w-full overflow-hidden rounded-full">
                      <CoverArt
                        src={art.image_url}
                        alt={art.name}
                        variant="artist"
                        className="w-full h-full rounded-full transition-transform duration-300 group-hover:scale-[1.03]"
                        iconSize={28}
                      />
                    </div>
                    <div className="text-[13px] font-semibold text-white truncate text-center">
                      {art.name}
                    </div>
                    <div className="text-[11px] text-[#8e8e8e] text-center mt-0.5">Artist</div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {results.tracks.length === 0 &&
            results.albums.length === 0 &&
            results.artists.length === 0 && (
              <div className="py-12 text-[13px] text-[#8e8e8e]">
                No results found for "{query}".
              </div>
            )}
        </>
      )}
    </div>
  );
};
