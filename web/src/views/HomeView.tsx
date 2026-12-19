import React, { useCallback, useEffect, useState } from 'react';
import { Heart, Play, Plus, RefreshCw, Search } from 'lucide-react';
import { api, getTrackCoverUrl, openArtistByName } from '../api';
import { ArtistLinks } from '../components/ArtistLinks';
import { CardPlayButton } from '../components/CardPlayButton';
import { CoverArt } from '../components/CoverArt';
import { Avatar } from '../components/ProfileSheet';
import { prewarmHandlers, prewarmMany } from '../lib/prewarm';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { getTimeGreeting } from '../lib/format';
import type { AppView, DiscoveryResponse } from '../types';

interface HomeViewProps {
  onNavigate: (view: AppView) => void;
  onOpenImportModal: () => void;
  onOpenProfile?: () => void;
}

type HomeFilter = 'all' | 'music' | 'playlists' | 'artists';

export const HomeView: React.FC<HomeViewProps> = ({ onNavigate, onOpenImportModal, onOpenProfile }) => {
  const [filter, setFilter] = useState<HomeFilter>('all');
  const show = (...kinds: HomeFilter[]) => filter === 'all' || kinds.includes(filter);
  const { library } = useLibrary();
  const { playTrack, playList } = usePlayer();
  const [discovery, setDiscovery] = useState<DiscoveryResponse | null>(null);
  const [refreshingDiscovery, setRefreshingDiscovery] = useState(false);

  // Prepare every song shown on Home so any card starts instantly.
  useEffect(() => {
    prewarmMany([
      ...library.recently_played.slice(0, 16),
      ...(discovery?.made_for_you.slice(0, 8) ?? []),
      ...(discovery?.because_you_like?.tracks.slice(0, 8) ?? []),
    ]);
  }, [library.recently_played, discovery]);

  const loadDiscovery = useCallback(async (force = false) => {
    if (force) setRefreshingDiscovery(true);
    try {
      const data = await api.getDiscovery(force);
      setDiscovery(data);
    } catch {
      // ignore offline/transient discovery failure
    } finally {
      setRefreshingDiscovery(false);
    }
  }, []);

  useEffect(() => {
    void loadDiscovery(false);
  }, [loadDiscovery, library.liked_tracks.length, library.playlists.length]);

  const mixes = discovery?.mixes ?? [];
  const greeting = getTimeGreeting();
  const name = library.settings.display_name?.trim();

  // Build up to 8 quick-access items matching the 4x2 frameless grid in the screenshot
  type QuickItem =
    | { key: string; title: string; kind: 'liked'; cover?: string | null }
    | { key: string; title: string; kind: 'playlist'; id: string; cover?: string | null }
    | { key: string; title: string; kind: 'album'; id: string; source: string; cover?: string | null }
    | { key: string; title: string; kind: 'track'; trackIdx: number; cover?: string | null };

  const quickItems: QuickItem[] = [];
  if (library.liked_tracks.length > 0) {
    quickItems.push({ key: 'liked', title: 'Liked Songs', kind: 'liked' });
  }
  for (const pl of library.playlists) {
    if (quickItems.length >= 8) break;
    quickItems.push({
      key: `pl-${pl.id}`,
      title: pl.title,
      kind: 'playlist',
      id: pl.id,
      cover: pl.cover_url,
    });
  }
  for (const alb of library.saved_albums) {
    if (quickItems.length >= 8) break;
    quickItems.push({
      key: `alb-${alb.id}`,
      title: alb.title,
      kind: 'album',
      id: alb.id,
      source: alb.source,
      cover: alb.cover_url,
    });
  }
  for (let i = 0; i < library.recently_played.length && quickItems.length < 8; i++) {
    const t = library.recently_played[i];
    quickItems.push({
      key: `trk-${t.id}-${i}`,
      title: t.title,
      kind: 'track',
      trackIdx: i,
      cover: getTrackCoverUrl(t),
    });
  }

  const handleQuickPlay = async (e: React.MouseEvent, item: QuickItem) => {
    e.stopPropagation();
    if (item.kind === 'liked') {
      playList(library.liked_tracks, 0);
    } else if (item.kind === 'playlist') {
      try {
        const detail = await api.getPlaylist(item.id);
        if (detail.tracks.length > 0) playList(detail.tracks, 0);
      } catch {
        // ignore
      }
    } else if (item.kind === 'album') {
      try {
        const res = await api.getDeezerAlbum(item.id);
        if (res.tracks.length > 0) playList(res.tracks, 0);
      } catch {
        // ignore
      }
    } else if (item.kind === 'track') {
      playTrack(library.recently_played[item.trackIdx], library.recently_played, item.trackIdx);
    }
  };

  const isEmpty =
    library.liked_tracks.length === 0 &&
    library.playlists.length === 0 &&
    library.recently_played.length === 0 &&
    library.saved_albums.length === 0 &&
    library.saved_artists.length === 0;

  return (
    <div className="px-4 md:px-6 pt-0 md:pt-3 pb-8 md:pb-14 select-none">
      {/* Phone header: avatar + filter chips */}
      <div className="md:hidden sticky top-0 z-10 -mx-4 px-4 pt-3 pb-3 bg-[#121212] flex items-center gap-2 overflow-x-auto no-scrollbar">
        <Avatar onClick={onOpenProfile} />
        {(
          [
            ['all', 'All'],
            ['music', 'Music'],
            ['playlists', 'Playlists'],
            ['artists', 'Artists'],
          ] as [HomeFilter, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setFilter(key)}
            className={`h-8 px-4 rounded-full text-[13px] shrink-0 transition-colors ${
              filter === key ? 'bg-white text-black font-semibold' : 'bg-white/[0.1] text-white'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Desktop greeting */}
      <h1 className="hidden md:block text-[28px] font-bold tracking-tight text-white mb-5">
        {name ? `${greeting} ${name}` : greeting}
      </h1>

      {/* Frameless Quick-access grid */}
      {quickItems.length > 0 && show('playlists') && (
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-2 md:gap-x-6 md:gap-y-2.5 mb-7 md:mb-9">
          {quickItems.map((item) => (
            <div
              key={item.key}
              onClick={() => {
                if (item.kind === 'liked') onNavigate({ kind: 'liked' });
                else if (item.kind === 'playlist') onNavigate({ kind: 'playlist', id: item.id });
                else if (item.kind === 'album')
                  onNavigate({ kind: 'album', id: item.id, source: item.source });
                else playTrack(library.recently_played[item.trackIdx], library.recently_played, item.trackIdx);
              }}
              className="group flex items-center gap-2.5 md:gap-3.5 h-14 md:h-auto rounded md:rounded-md bg-white/[0.1] md:bg-transparent active:bg-white/[0.16] md:hover:bg-white/[0.08] pr-2 md:pr-3 cursor-pointer transition-colors overflow-hidden"
            >
              {item.kind === 'liked' ? (
                <div className="w-14 h-14 md:w-12 md:h-12 md:rounded bg-gradient-to-br from-[#4a2fd6] to-[#9fd4d0] md:bg-none md:bg-[#141414] md:border md:border-white/[0.08] flex items-center justify-center shrink-0">
                  <Heart size={19} className="text-white" fill="currentColor" />
                </div>
              ) : (
                <CoverArt src={item.cover} alt={item.title} className="w-14 h-14 md:w-12 md:h-12 rounded-none md:rounded shrink-0" />
              )}

              <span className="text-[13px] font-bold md:font-semibold text-white line-clamp-2 md:truncate flex-1 min-w-0 leading-tight">
                {item.title}
              </span>

              <button
                onClick={(e) => handleQuickPlay(e, item)}
                title="Play"
                className="hidden md:flex w-8 h-8 rounded-full bg-white text-black items-center justify-center opacity-0 group-hover:opacity-100 hover:scale-105 transition-all shrink-0"
              >
                <Play size={14} fill="currentColor" className="ml-0.5" />
              </button>
            </div>
          ))}
        </section>
      )}

      {/* Clean OLED empty state when library has no items yet */}
      {isEmpty && (
        <section className="py-12 border-t border-white/[0.1]">
          <p className="text-[15px] text-white font-medium mb-1">Your library is empty</p>
          <p className="text-[13px] text-[#8e8e8e] mb-6 max-w-md">
            Import any Spotify or YouTube playlist, or search for tracks, albums, and artists to start building your library.
          </p>
          <div className="flex items-center gap-3">
            <button
              onClick={onOpenImportModal}
              className="inline-flex items-center gap-2 bg-white text-black text-[13px] font-semibold px-4 py-2 rounded-full hover:opacity-90 transition-opacity"
            >
              <Plus size={15} strokeWidth={2.2} />
              <span>Import Spotify / YouTube</span>
            </button>
            <button
              onClick={() => onNavigate({ kind: 'search' })}
              className="inline-flex items-center gap-2 border border-white/20 text-white text-[13px] font-medium px-4 py-2 rounded-full hover:border-white/50 transition-colors"
            >
              <Search size={14} />
              <span>Search music</span>
            </button>
          </div>
        </section>
      )}

      {/* Shelf: Made for you (Discovery & Taste) */}
      {show('music') && discovery && discovery.made_for_you.length > 0 && (
        <section className="mb-9">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3 min-w-0">
              <h2 className="text-[22px] md:text-[16px] font-bold text-white tracking-tight truncate">
                {name ? `Made for ${name}` : 'Made for you'}
              </h2>
              {discovery.top_artists.length > 0 && (
                <div className="hidden md:flex items-center gap-1.5 overflow-hidden">
                  {discovery.top_artists.slice(0, 4).map((a) => (
                    <button
                      key={a.name}
                      onClick={() =>
                        a.id
                          ? onNavigate({ kind: 'artist', id: a.id, source: 'deezer' })
                          : onNavigate({ kind: 'search', initialQuery: a.name })
                      }
                      className="text-[11px] text-[#8e8e8e] hover:text-white border border-white/[0.1] hover:border-white/30 rounded-full px-2.5 py-0.5 transition-colors truncate max-w-[130px]"
                    >
                      {a.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <button
                onClick={() => playList(discovery.made_for_you, 0)}
                className="text-[12px] text-[#8e8e8e] hover:text-white transition-colors"
              >
                Play mix
              </button>
              <button
                onClick={() => void loadDiscovery(true)}
                disabled={refreshingDiscovery}
                title="Refresh recommendations"
                className="p-1 text-[#777] hover:text-white disabled:opacity-40 transition-colors"
              >
                <RefreshCw size={13} className={refreshingDiscovery ? 'animate-spin' : ''} />
              </button>
            </div>
          </div>

          <div className="shelf">
            {mixes.length > 0
              ? mixes.map((mix) => (
                  <div
                    key={`mix-${mix.title}`}
                    onClick={() => onNavigate({ kind: 'mix', mix })}
                    className="group cursor-pointer flex flex-col"
                  >
                    <div className="relative mb-2.5 aspect-square w-full overflow-hidden rounded-md">
                      <CoverArt
                        src={mix.cover_url}
                        alt={mix.title}
                        className="w-full h-full rounded-md transition-transform duration-300 group-hover:scale-[1.03]"
                        iconSize={28}
                      />
                      <CardPlayButton track={mix.tracks[0]} onPlay={() => playList(mix.tracks, 0)} />
                    </div>
                    <div className="text-[13px] font-semibold text-white truncate leading-snug">{mix.title}</div>
                    <div className="text-[12px] text-[#8e8e8e] line-clamp-2 mt-0.5 leading-snug">{mix.subtitle}</div>
                  </div>
                ))
              : discovery.made_for_you.slice(0, 8).map((track, idx) => (
              <div
                key={`mfy-${track.id}-${idx}`}
                {...prewarmHandlers(track)}
                onClick={() => playTrack(track, discovery.made_for_you, idx)}
                className="group cursor-pointer flex flex-col"
              >
                <div className="relative mb-2.5 aspect-square w-full overflow-hidden rounded-md">
                  <CoverArt
                    src={getTrackCoverUrl(track)}
                    alt={track.title}
                    className="w-full h-full rounded-md transition-transform duration-300 group-hover:scale-[1.03]"
                    iconSize={28}
                  />
                  <CardPlayButton track={track} onPlay={() => playTrack(track, discovery.made_for_you, idx)} />
                </div>
                <div className="text-[13px] font-semibold text-white truncate leading-snug">
                  {track.title}
                </div>
                <div className="text-[12px] text-[#8e8e8e] line-clamp-2 mt-0.5 leading-snug">
                  <ArtistLinks
                    artist={track.artist}
                    onArtistClick={(a) => void openArtistByName(a, onNavigate)}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Shelf: Because you listen to {Top Artist} */}
      {show('music') && discovery?.because_you_like && discovery.because_you_like.tracks.length > 0 && (
        <section className="mb-9">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-[22px] md:text-[16px] font-bold text-white tracking-tight">
              Because you listen to {discovery.because_you_like.seed_artist}
            </h2>
            <button
              onClick={() => playList(discovery.because_you_like!.tracks, 0)}
              className="text-[12px] text-[#8e8e8e] hover:text-white transition-colors"
            >
              Play radio
            </button>
          </div>
          <div className="shelf">
            {discovery.because_you_like.tracks.slice(0, 8).map((track, idx) => (
              <div
                key={`byl-${track.id}-${idx}`}
                {...prewarmHandlers(track)}
                onClick={() => playTrack(track, discovery.because_you_like!.tracks, idx)}
                className="group cursor-pointer flex flex-col"
              >
                <div className="relative mb-2.5 aspect-square w-full overflow-hidden rounded-md">
                  <CoverArt
                    src={getTrackCoverUrl(track)}
                    alt={track.title}
                    className="w-full h-full rounded-md transition-transform duration-300 group-hover:scale-[1.03]"
                    iconSize={28}
                  />
                  <CardPlayButton track={track} onPlay={() => playTrack(track, discovery.because_you_like!.tracks, idx)} />
                </div>
                <div className="text-[13px] font-semibold text-white truncate leading-snug">
                  {track.title}
                </div>
                <div className="text-[12px] text-[#8e8e8e] line-clamp-2 mt-0.5 leading-snug">
                  <ArtistLinks
                    artist={track.artist}
                    onArtistClick={(a) => void openArtistByName(a, onNavigate)}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Shelf: Artists you might like */}
      {show('artists') && discovery && discovery.related_artists.length > 0 && (
        <section className="mb-9">
          <h2 className="text-[22px] md:text-[16px] font-bold text-white tracking-tight mb-4">
            Artists you might like
          </h2>
          <div className="shelf">
            {discovery.related_artists.slice(0, 8).map((art) => (
              <div
                key={`rel-${art.id}`}
                onClick={() => onNavigate({ kind: 'artist', id: art.id, source: art.source })}
                className="group cursor-pointer flex flex-col"
              >
                <div className="relative mb-2.5 aspect-square w-full overflow-hidden rounded-full">
                  <CoverArt
                    src={art.image_url}
                    alt={art.name}
                    variant="artist"
                    className="w-full h-full rounded-full transition-transform duration-300 group-hover:scale-[1.03]"
                    iconSize={28}
                  />
                </div>
                <div className="text-[13px] font-semibold text-white truncate text-center leading-snug">
                  {art.name}
                </div>
                <div className="text-[11px] text-[#8e8e8e] text-center mt-0.5">Artist</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Shelf: Recently played */}
      {show('music') && library.recently_played.length > 0 && (
        <section className="mb-9">
          <h2 className="text-[22px] md:text-[16px] font-bold text-white tracking-tight mb-4">
            Recently played
          </h2>
          <div className="shelf">
            {library.recently_played.slice(0, 16).map((track, idx) => (
              <div
                key={`${track.id}-${idx}`}
                {...prewarmHandlers(track)}
                onClick={() => playTrack(track, library.recently_played, idx)}
                className="group cursor-pointer flex flex-col"
              >
                <div className="relative mb-2.5 aspect-square w-full overflow-hidden rounded-md">
                  <CoverArt
                    src={getTrackCoverUrl(track)}
                    alt={track.title}
                    className="w-full h-full rounded-md transition-transform duration-300 group-hover:scale-[1.03]"
                    iconSize={28}
                  />
                  <CardPlayButton track={track} onPlay={() => playTrack(track, library.recently_played, idx)} />
                </div>
                <div className="text-[13px] font-semibold text-white truncate leading-snug">
                  {track.title}
                </div>
                <div className="text-[12px] text-[#8e8e8e] line-clamp-2 mt-0.5 leading-snug">
                  <ArtistLinks
                    artist={track.artist}
                    onArtistClick={(a) => void openArtistByName(a, onNavigate)}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Shelf: Your playlists */}
      {show('playlists') && library.playlists.length > 0 && (
        <section className="mb-9">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-[22px] md:text-[16px] font-bold text-white tracking-tight">Your playlists</h2>
            <button
              onClick={onOpenImportModal}
              className="text-[12px] text-[#8e8e8e] hover:text-white transition-colors"
            >
              + Import / Create
            </button>
          </div>
          <div className="shelf">
            {library.playlists.map((pl) => (
              <div
                key={pl.id}
                onClick={() => onNavigate({ kind: 'playlist', id: pl.id })}
                className="group cursor-pointer flex flex-col"
              >
                <div className="relative mb-2.5 aspect-square w-full overflow-hidden rounded-md">
                  <CoverArt
                    src={pl.cover_url}
                    alt={pl.title}
                    className="w-full h-full rounded-md transition-transform duration-300 group-hover:scale-[1.03]"
                    iconSize={28}
                  />
                  <button
                    onClick={async (e) => {
                      e.stopPropagation();
                      const detail = await api.getPlaylist(pl.id);
                      if (detail.tracks.length > 0) playList(detail.tracks, 0);
                    }}
                    className="absolute bottom-2 right-2 w-9 h-9 rounded-full bg-white text-black flex items-center justify-center opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 transition-all shadow-xl"
                  >
                    <Play size={15} fill="currentColor" className="ml-0.5" />
                  </button>
                </div>
                <div className="text-[13px] font-semibold text-white truncate leading-snug">
                  {pl.title}
                </div>
                <div className="text-[12px] text-[#8e8e8e] line-clamp-2 mt-0.5 leading-snug">
                  {pl.subtitle ? `${pl.subtitle} • ` : ''}
                  {pl.track_count} {pl.track_count === 1 ? 'song' : 'songs'}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Shelf: Saved albums */}
      {show('playlists') && library.saved_albums.length > 0 && (
        <section className="mb-9">
          <h2 className="text-[22px] md:text-[16px] font-bold text-white tracking-tight mb-4">Saved albums</h2>
          <div className="shelf">
            {library.saved_albums.map((alb) => (
              <div
                key={alb.id}
                onClick={() => onNavigate({ kind: 'album', id: alb.id, source: alb.source })}
                className="group cursor-pointer flex flex-col"
              >
                <div className="relative mb-2.5 aspect-square w-full overflow-hidden rounded-md">
                  <CoverArt
                    src={alb.cover_url}
                    alt={alb.title}
                    variant="album"
                    className="w-full h-full rounded-md transition-transform duration-300 group-hover:scale-[1.03]"
                    iconSize={28}
                  />
                </div>
                <div className="text-[13px] font-semibold text-white truncate leading-snug">
                  {alb.title}
                </div>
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

      {/* Shelf: Your artists */}
      {show('artists') && library.saved_artists.length > 0 && (
        <section className="mb-9">
          <h2 className="text-[22px] md:text-[16px] font-bold text-white tracking-tight mb-4">Your artists</h2>
          <div className="shelf">
            {library.saved_artists.map((art) => (
              <div
                key={art.id}
                onClick={() => onNavigate({ kind: 'artist', id: art.id, source: art.source })}
                className="group cursor-pointer flex flex-col"
              >
                <div className="relative mb-2.5 aspect-square w-full overflow-hidden rounded-full">
                  <CoverArt
                    src={art.image_url}
                    alt={art.name}
                    variant="artist"
                    className="w-full h-full rounded-full transition-transform duration-300 group-hover:scale-[1.03]"
                    iconSize={28}
                  />
                </div>
                <div className="text-[13px] font-semibold text-white truncate text-center leading-snug">
                  {art.name}
                </div>
                <div className="text-[11px] text-[#8e8e8e] text-center mt-0.5">Artist</div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
