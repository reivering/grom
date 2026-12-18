import React, { useEffect, useState } from 'react';
import { Heart, Loader2, Pin, Play, Shuffle, Trash2 } from 'lucide-react';
import { api, openArtistByName } from '../api';
import { CoverArt } from '../components/CoverArt';
import { TrackList } from '../components/TrackList';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import type { AppView, LinkResource, PlaylistDetail, Track } from '../types';

interface DetailViewProps {
  view: Extract<AppView, { kind: 'liked' | 'playlist' | 'album' | 'artist' }>;
  onNavigate: (view: AppView) => void;
}

export const DetailView: React.FC<DetailViewProps> = ({ view, onNavigate }) => {
  const {
    library,
    isAlbumSaved,
    isArtistSaved,
    deletePlaylist,
    togglePinPlaylist,
    removeTrackFromPlaylist,
    toggleSaveAlbum,
    toggleSaveArtist,
  } = useLibrary();
  const { playList } = usePlayer();

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playlist, setPlaylist] = useState<PlaylistDetail | null>(null);
  const [resource, setResource] = useState<LinkResource | null>(null);
  const [showAllPopular, setShowAllPopular] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setShowAllPopular(false);

    if (view.kind === 'liked') {
      setLoading(false);
      setPlaylist(null);
      setResource(null);
      return;
    }

    setLoading(true);
    const load = async () => {
      try {
        if (view.kind === 'playlist') {
          const data = await api.getPlaylist(view.id);
          if (!cancelled) {
            setPlaylist(data);
            setResource(null);
          }
        } else if (view.kind === 'album') {
          const data = await api.getDeezerAlbum(view.id);
          if (!cancelled) {
            setResource(data);
            setPlaylist(null);
          }
        } else if (view.kind === 'artist') {
          const data = await api.getDeezerArtist(view.id);
          if (!cancelled) {
            setResource(data);
            setPlaylist(null);
          }
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [view]);

  if (loading) {
    return (
      <div className="px-6 py-12 flex items-center gap-2.5 text-[13px] text-[#8e8e8e]">
        <Loader2 size={16} className="animate-spin text-white" />
        <span>Loading…</span>
      </div>
    );
  }

  if (error) {
    return <div className="px-6 py-12 text-[13px] text-white/75">{error}</div>;
  }

  let kindLabel = '';
  let title = '';
  let subtitle = '';
  let coverUrl: string | null | undefined = null;
  let tracks: Track[] = [];
  let isArtist = false;

  if (view.kind === 'liked') {
    kindLabel = 'Playlist';
    title = 'Liked Songs';
    subtitle = `${library.liked_tracks.length} ${library.liked_tracks.length === 1 ? 'song' : 'songs'}`;
    tracks = library.liked_tracks;
  } else if (view.kind === 'playlist' && playlist) {
    kindLabel = playlist.source === 'local' ? 'Playlist' : `${playlist.source} playlist`;
    title = playlist.title;
    subtitle = [
      playlist.subtitle,
      `${playlist.tracks.length} ${playlist.tracks.length === 1 ? 'song' : 'songs'}`,
    ]
      .filter(Boolean)
      .join(' • ');
    coverUrl = playlist.cover_url;
    tracks = playlist.tracks;
  } else if (resource) {
    isArtist = view.kind === 'artist';
    kindLabel = isArtist ? 'Artist' : 'Album';
    title = resource.title;
    subtitle = [
      resource.subtitle,
      `${resource.tracks.length} ${resource.tracks.length === 1 ? 'track' : 'tracks'}`,
    ]
      .filter(Boolean)
      .join(' • ');
    coverUrl = resource.cover_url;
    tracks = resource.tracks;
  }

  const savedAlbum = view.kind === 'album' && resource ? isAlbumSaved(resource.id) : false;
  const savedArtist = view.kind === 'artist' && resource ? isArtistSaved(resource.id) : false;

  const handleRemoveTrack = async (trackId: string) => {
    if (view.kind !== 'playlist' || !playlist) return;
    await removeTrackFromPlaylist(playlist.id, trackId);
    setPlaylist((prev) =>
      prev ? { ...prev, tracks: prev.tracks.filter((t) => t.id !== trackId) } : prev
    );
  };

  return (
    <div className="px-4 md:px-6 pt-3 md:pt-4 pb-10 select-none">
      {/* Frameless OLED header */}
      <div className="flex flex-col items-center text-center sm:text-left sm:flex-row sm:items-end gap-4 sm:gap-6 pb-5 sm:pb-6 mb-5 sm:mb-6 border-b border-white/[0.1]">
        {view.kind === 'liked' ? (
          <div className="w-36 h-36 sm:w-40 sm:h-40 rounded-md bg-[#141414] border border-white/[0.08] flex items-center justify-center shrink-0">
            <Heart size={44} className="text-white" fill="currentColor" />
          </div>
        ) : (
          <CoverArt
            src={coverUrl}
            alt={title}
            variant={isArtist ? 'artist' : view.kind === 'album' ? 'album' : 'track'}
            className={
              isArtist
                ? 'w-36 h-36 sm:w-40 sm:h-40 rounded-full shrink-0'
                : 'w-44 h-44 sm:w-40 sm:h-40 rounded-md shrink-0'
            }
            iconSize={44}
          />
        )}

        <div className="min-w-0 w-full flex-1">
          <div className="text-[11px] uppercase tracking-wider text-[#8e8e8e] mb-1">
            {kindLabel}
          </div>
          <h1 className="text-[26px] sm:text-[32px] font-bold tracking-tight text-white leading-tight truncate">
            {title}
          </h1>
          {subtitle && <div className="text-[13px] text-[#8e8e8e] mt-1.5">{subtitle}</div>}

          {/* Action buttons */}
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5 sm:gap-3 mt-4 sm:mt-5">
            <button
              onClick={() => playList(tracks, 0, false)}
              disabled={tracks.length === 0}
              className="inline-flex items-center gap-2 bg-white text-black text-[13px] font-semibold px-5 py-2 rounded-full hover:opacity-90 disabled:opacity-30 transition-opacity"
            >
              <Play size={14} fill="currentColor" />
              <span>Play</span>
            </button>

            <button
              onClick={() => playList(tracks, 0, true)}
              disabled={tracks.length === 0}
              className="inline-flex items-center gap-2 border border-white/20 text-white text-[13px] font-medium px-4 py-2 rounded-full hover:border-white/50 disabled:opacity-30 transition-colors"
            >
              <Shuffle size={14} />
              <span>Shuffle</span>
            </button>

            {view.kind === 'playlist' && playlist && (
              <>
                <button
                  onClick={async () => {
                    await togglePinPlaylist(playlist.id);
                    setPlaylist((p) => (p ? { ...p, pinned: !p.pinned } : p));
                  }}
                  title={playlist.pinned ? 'Unpin playlist' : 'Pin playlist'}
                  className={`inline-flex items-center gap-1.5 border text-[12px] px-3.5 py-2 rounded-full transition-colors ${
                    playlist.pinned
                      ? 'border-white text-white'
                      : 'border-white/15 text-[#8e8e8e] hover:text-white hover:border-white/40'
                  }`}
                >
                  <Pin size={13} className="rotate-45" />
                  <span>{playlist.pinned ? 'Pinned' : 'Pin'}</span>
                </button>

                <button
                  onClick={async () => {
                    await deletePlaylist(playlist.id);
                    onNavigate({ kind: 'home' });
                  }}
                  title="Delete playlist"
                  className="inline-flex items-center gap-1.5 border border-white/15 text-[#8e8e8e] hover:text-white hover:border-white/40 text-[12px] px-3.5 py-2 rounded-full transition-colors"
                >
                  <Trash2 size={13} />
                  <span>Delete</span>
                </button>
              </>
            )}

            {view.kind === 'album' && resource && (
              <button
                onClick={() =>
                  toggleSaveAlbum({
                    id: resource.id,
                    title: resource.title,
                    artist: resource.subtitle || 'Unknown Artist',
                    cover_url: resource.cover_url,
                    source: resource.source,
                    external_url: resource.external_url,
                    tracks: resource.tracks,
                  })
                }
                className={`inline-flex items-center gap-1.5 border text-[12px] px-4 py-2 rounded-full transition-colors ${
                  savedAlbum
                    ? 'border-white text-white'
                    : 'border-white/20 text-[#a3a3a3] hover:text-white hover:border-white/50'
                }`}
              >
                <Heart size={13} fill={savedAlbum ? 'currentColor' : 'none'} />
                <span>{savedAlbum ? 'Saved' : 'Save album'}</span>
              </button>
            )}

            {view.kind === 'artist' && resource && (
              <button
                onClick={() =>
                  toggleSaveArtist({
                    id: resource.id,
                    name: resource.title,
                    image_url: resource.cover_url,
                    source: resource.source,
                  })
                }
                className={`inline-flex items-center gap-1.5 border text-[12px] px-4 py-2 rounded-full transition-colors ${
                  savedArtist
                    ? 'border-white text-white'
                    : 'border-white/20 text-[#a3a3a3] hover:text-white hover:border-white/50'
                }`}
              >
                <span>{savedArtist ? 'Following' : 'Follow'}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {view.kind === 'artist' && tracks.length > 0 && (
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[16px] font-bold text-white tracking-tight">Popular</h2>
        </div>
      )}

      <TrackList
        tracks={view.kind === 'artist' && !showAllPopular ? tracks.slice(0, 10) : tracks}
        showAlbum={view.kind !== 'album'}
        showCover={view.kind !== 'album'}
        onRemoveTrack={view.kind === 'playlist' ? handleRemoveTrack : undefined}
        onArtistClick={(name) => void openArtistByName(name, onNavigate)}
      />

      {view.kind === 'artist' && tracks.length > 10 && (
        <button
          onClick={() => setShowAllPopular((v) => !v)}
          className="mt-3 px-3 py-1.5 text-[12px] font-semibold text-[#8e8e8e] hover:text-white transition-colors"
        >
          {showAllPopular ? 'Show less' : `See more (${tracks.length} tracks)`}
        </button>
      )}

      {/* Artist Discography (Albums, EPs, Singles) */}
      {view.kind === 'artist' && resource?.albums && resource.albums.length > 0 && (
        <section className="mt-10">
          <h2 className="text-[16px] font-bold text-white tracking-tight mb-4">
            Discography ({resource.albums.length})
          </h2>
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 xl:grid-cols-8 gap-5">
            {resource.albums.map((alb) => (
              <div
                key={alb.id}
                onClick={() => onNavigate({ kind: 'album', id: alb.id, source: alb.source })}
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
                <div className="text-[11px] text-[#8e8e8e] truncate mt-0.5">
                  {alb.track_count ? `${alb.track_count} tracks` : 'Release'}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Fans also like (Related Artists) */}
      {view.kind === 'artist' &&
        resource?.related_artists &&
        resource.related_artists.length > 0 && (
          <section className="mt-10">
            <h2 className="text-[16px] font-bold text-white tracking-tight mb-4">
              Fans also like
            </h2>
            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 xl:grid-cols-8 gap-5">
              {resource.related_artists.map((art) => (
                <div
                  key={art.id}
                  onClick={() => onNavigate({ kind: 'artist', id: art.id, source: art.source })}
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
    </div>
  );
};
