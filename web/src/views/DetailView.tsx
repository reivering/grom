import React, { useEffect, useState } from 'react';
import { ArrowDownCircle, ArrowLeft, Heart, Loader2, Pin, Play, Radio, Shuffle, Trash2 } from 'lucide-react';
import { api, openArtistByName } from '../api';
import { CoverArt } from '../components/CoverArt';
import { TrackList } from '../components/TrackList';
import { DownloadButton } from '../components/DownloadButton';
import { kvGet, kvSet, useDownloadedTracks } from '../lib/downloads';
import { getOwner } from '../lib/owner';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useCoverColor } from '../lib/coverColor';
import type { AppView, LinkResource, PlaylistDetail, Track } from '../types';

/** Fetch a page and keep a copy on the device, so it still opens with no connection. */
async function withOfflineCopy<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const owner = getOwner();
  try {
    const data = await fetcher();
    if (getOwner() === owner) void kvSet(key, data);
    return data;
  } catch (err) {
    // Only for "no connection"; a real server error (it has a status) still shows.
    const copy = (err as { status?: number }).status ? undefined : await kvGet<T>(key);
    if (copy) return copy;
    throw err;
  }
}


interface DetailViewProps {
  view: Extract<AppView, { kind: 'liked' | 'downloads' | 'playlist' | 'album' | 'artist' | 'mix' }>;
  onNavigate: (view: AppView) => void;
  onBack?: () => void;
}

export const DetailView: React.FC<DetailViewProps> = ({ view, onNavigate, onBack }) => {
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
  const { playList, startRadio, shuffle, toggleShuffle, radioFrom } = usePlayer();
  const { tracks: downloadedTracks } = useDownloadedTracks();

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playlist, setPlaylist] = useState<PlaylistDetail | null>(null);
  const [resource, setResource] = useState<LinkResource | null>(null);
  const [showAllPopular, setShowAllPopular] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setShowAllPopular(false);

    if (view.kind === 'liked' || view.kind === 'downloads' || view.kind === 'mix') {
      setLoading(false);
      setPlaylist(null);
      setResource(null);
      return;
    }

    setLoading(true);
    const load = async () => {
      try {
        if (view.kind === 'playlist') {
          const data = await withOfflineCopy(`page:playlist:${view.id}`, () => api.getPlaylist(view.id));
          if (!cancelled) {
            setPlaylist(data);
            setResource(null);
          }
        } else if (view.kind === 'album') {
          const data = await withOfflineCopy(`page:album:${view.id}`, () => api.getDeezerAlbum(view.id));
          if (!cancelled) {
            setResource(data);
            setPlaylist(null);
          }
        } else if (view.kind === 'artist') {
          const data = await withOfflineCopy(`page:artist:${view.id}`, () => api.getDeezerArtist(view.id));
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

  const headerColor = useCoverColor(
    view.kind === 'liked' || view.kind === 'downloads'
      ? null
      : view.kind === 'mix'
        ? view.mix.cover_url
        : view.kind === 'playlist'
        ? playlist?.cover_url
        : resource?.cover_url
  );

  const backButton = onBack && (
    <button
      onClick={onBack}
      className="md:hidden w-9 h-9 -ml-1 rounded-full bg-black/40 flex items-center justify-center text-white"
      aria-label="Back"
    >
      <ArrowLeft size={22} />
    </button>
  );

  if (loading) {
    return (
      <div className="px-4 md:px-6 py-4 md:py-12 text-[13px] text-[#8e8e8e]">
        <div className="mb-6">{backButton}</div>
        <div className="flex items-center gap-2.5">
        <Loader2 size={16} className="animate-spin text-white" />
        <span>Loading…</span>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="px-4 md:px-6 py-4 md:py-12 text-[13px] text-white/75">
        <div className="mb-6">{backButton}</div>
        {error}
      </div>
    );
  }

  let kindLabel = '';
  let title = '';
  let subtitle = '';
  let description: string | null | undefined = null;
  let coverUrl: string | null | undefined = null;
  let tracks: Track[] = [];
  let isArtist = false;

  if (view.kind === 'liked') {
    kindLabel = 'Playlist';
    title = 'Liked Songs';
    subtitle = `${library.liked_tracks.length} ${library.liked_tracks.length === 1 ? 'song' : 'songs'}`;
    tracks = library.liked_tracks;
  } else if (view.kind === 'downloads') {
    kindLabel = 'Playlist';
    title = 'Downloaded';
    subtitle = `${downloadedTracks.length} ${downloadedTracks.length === 1 ? 'song' : 'songs'} on this device`;
    tracks = downloadedTracks;
  } else if (view.kind === 'mix') {
    kindLabel = 'Mix';
    title = view.mix.title;
    subtitle = `${view.mix.subtitle} • ${view.mix.tracks.length} songs`;
    coverUrl = view.mix.cover_url;
    tracks = view.mix.tracks;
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
    // Spotify descriptions carry HTML (links, &amp;): show them as plain text.
    description = playlist.description && new DOMParser().parseFromString(playlist.description, 'text/html').body.textContent;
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

  const pageKey = view.kind === 'mix' ? `mix:${view.mix.title}` : 'id' in view ? `${view.kind}:${view.id}` : view.kind;
  const radioOn = radioFrom === pageKey;

  const handleRemoveTrack = async (trackId: string) => {
    if (view.kind !== 'playlist' || !playlist) return;
    await removeTrackFromPlaylist(playlist.id, trackId);
    setPlaylist((prev) =>
      prev ? { ...prev, tracks: prev.tracks.filter((t) => t.id !== trackId) } : prev
    );
  };

  return (
    <div className="px-4 md:px-6 pt-3 md:pt-4 pb-10 select-none">
      {/* ---------- Phone header (Spotify-style) ---------- */}
      <div className="md:hidden -mx-4 -mt-3 mb-2">
        {isArtist ? (
          <div className="relative h-[330px] overflow-hidden">
            <CoverArt
              src={coverUrl}
              alt={title}
              variant="artist"
              className="absolute inset-0 w-full h-full rounded-none"
              iconSize={64}
            />
            <div className="absolute inset-0 bg-gradient-to-b from-black/30 via-transparent to-[#121212]" />
            <div className="absolute top-3 left-4">{backButton}</div>
            <h1 className="absolute left-4 right-4 bottom-3 text-[42px] font-extrabold tracking-tight text-white leading-[1.05] line-clamp-2">
              {title}
            </h1>
          </div>
        ) : (
          <div
            className="px-4 pt-3 pb-1"
            style={{
              background:
                view.kind === 'liked'
                  ? 'linear-gradient(180deg, #4a3aa8 0%, #121212 100%)'
                  : view.kind === 'downloads'
                  ? 'linear-gradient(180deg, #13703a 0%, #121212 100%)'
                  : `linear-gradient(180deg, ${headerColor} 0%, #121212 100%)`,
            }}
          >
            <div className="h-9">{backButton}</div>
            <div className="flex justify-center pt-1 pb-5">
              {view.kind === 'liked' ? (
                <div className="w-[230px] h-[230px] rounded bg-gradient-to-br from-[#4a2fd6] to-[#9fd4d0] flex items-center justify-center shadow-[0_10px_40px_rgba(0,0,0,0.5)]">
                  <Heart size={80} className="text-white" fill="currentColor" />
                </div>
              ) : view.kind === 'downloads' ? (
                <div className="w-[230px] h-[230px] rounded bg-gradient-to-br from-[#1ed760] to-[#0b3d22] flex items-center justify-center shadow-[0_10px_40px_rgba(0,0,0,0.5)]">
                  <ArrowDownCircle size={80} className="text-white" />
                </div>
              ) : (
                <CoverArt
                  src={coverUrl}
                  alt={title}
                  variant={view.kind === 'album' ? 'album' : 'track'}
                  className="w-[230px] h-[230px] rounded shadow-[0_10px_40px_rgba(0,0,0,0.5)]"
                  iconSize={64}
                />
              )}
            </div>
            <h1 className="text-[24px] font-bold tracking-tight text-white leading-tight">{title}</h1>
          </div>
        )}

        <div className="px-4">
          {description && <p className="text-[13px] text-[#a7a7a7] mt-2 line-clamp-3 whitespace-pre-line">{description}</p>}
          {subtitle && <div className="text-[13px] text-[#a7a7a7] mt-2">{kindLabel} • {subtitle}</div>}
          <div className="flex items-center gap-1 mt-2">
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
                className="h-8 px-4 rounded-full border border-white/50 text-[13px] font-semibold text-white mr-1"
              >
                {savedArtist ? 'Following' : 'Follow'}
              </button>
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
                className="w-10 h-10 -ml-2 flex items-center justify-center text-white"
                aria-label={savedAlbum ? 'Remove album' : 'Save album'}
              >
                <Heart size={26} fill={savedAlbum ? 'currentColor' : 'none'} strokeWidth={1.7} />
              </button>
            )}
            {view.kind === 'playlist' && playlist && (
              <>
                <button
                  onClick={async () => {
                    await togglePinPlaylist(playlist.id);
                    setPlaylist((p) => (p ? { ...p, pinned: !p.pinned } : p));
                  }}
                  className={`w-10 h-10 -ml-2 flex items-center justify-center ${playlist.pinned ? 'text-white' : 'text-[#a7a7a7]'}`}
                  aria-label={playlist.pinned ? 'Unpin' : 'Pin'}
                >
                  <Pin size={22} className="rotate-45" fill={playlist.pinned ? 'currentColor' : 'none'} />
                </button>
                <button
                  onClick={async () => {
                    if (!window.confirm(`Delete "${playlist.title}"?`)) return;
                    await deletePlaylist(playlist.id);
                    onNavigate({ kind: 'home' });
                  }}
                  className="w-10 h-10 flex items-center justify-center text-[#a7a7a7]"
                  aria-label="Delete playlist"
                >
                  <Trash2 size={21} />
                </button>
              </>
            )}
            {view.kind !== 'artist' && (
              <DownloadButton tracks={tracks} size={26} className="w-10 h-10 justify-center -ml-1" autoKey={view.kind === 'liked' ? 'liked' : view.kind === 'playlist' ? `playlist:${view.id}` : undefined} />
            )}
            <div className="flex-1" />
            <button
              onClick={() => startRadio(tracks, pageKey)}
              disabled={tracks.length === 0}
              className={`relative w-11 h-11 flex items-center justify-center disabled:opacity-30 ${radioOn ? 'text-white' : 'text-[#a7a7a7]'}`}
              aria-label={radioOn ? 'Radio playing, start a new one' : 'Start radio'}
            >
              <Radio size={24} />
              {radioOn && <span className="absolute bottom-1 w-1 h-1 rounded-full bg-white" />}
            </button>
            <button
              onClick={() => (shuffle ? toggleShuffle() : playList(tracks, 0, true))}
              disabled={tracks.length === 0}
              className={`relative w-11 h-11 flex items-center justify-center disabled:opacity-30 ${shuffle ? 'text-white' : 'text-[#a7a7a7]'}`}
              aria-label="Shuffle"
              aria-pressed={shuffle}
            >
              <Shuffle size={24} />
              {shuffle && <span className="absolute bottom-1 w-1 h-1 rounded-full bg-white" />}
            </button>
            <button
              onClick={() => playList(tracks, 0, false)}
              disabled={tracks.length === 0}
              className="w-14 h-14 rounded-full bg-white text-black flex items-center justify-center active:scale-95 transition-transform disabled:opacity-30"
              aria-label="Play"
            >
              <Play size={24} fill="currentColor" strokeWidth={0} className="ml-1" />
            </button>
          </div>
        </div>
      </div>

      {/* Frameless OLED header (desktop) */}
      <div className="hidden md:flex flex-row items-end text-left gap-6 pb-6 mb-6 border-b border-white/[0.1]">
        {view.kind === 'liked' ? (
          <div className="w-36 h-36 sm:w-40 sm:h-40 rounded-md bg-[#141414] border border-white/[0.08] flex items-center justify-center shrink-0">
            <Heart size={44} className="text-white" fill="currentColor" />
          </div>
        ) : view.kind === 'downloads' ? (
          <div className="w-36 h-36 sm:w-40 sm:h-40 rounded-md bg-gradient-to-br from-[#1ed760] to-[#0b3d22] flex items-center justify-center shrink-0">
            <ArrowDownCircle size={44} className="text-white" />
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
          {description && <p className="text-[13px] text-[#a7a7a7] mt-2 max-w-[640px] line-clamp-2 whitespace-pre-line">{description}</p>}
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
              onClick={() => (shuffle ? toggleShuffle() : playList(tracks, 0, true))}
              disabled={tracks.length === 0}
              className={`inline-flex items-center gap-2 border text-white text-[13px] font-medium px-4 py-2 rounded-full disabled:opacity-30 transition-colors ${shuffle ? 'border-white bg-white/20' : 'border-white/20 hover:border-white/50'}`}
              aria-pressed={shuffle}
            >
              <Shuffle size={14} />
              <span>Shuffle</span>
            </button>

            <button
              onClick={() => startRadio(tracks, pageKey)}
              disabled={tracks.length === 0}
              className={`inline-flex items-center gap-2 border text-white text-[13px] font-medium px-4 py-2 rounded-full disabled:opacity-30 transition-colors ${radioOn ? 'border-white bg-white/20' : 'border-white/20 hover:border-white/50'}`}
              aria-label={radioOn ? 'Radio playing, start a new one' : 'Radio'}
            >
              <Radio size={14} />
              <span>Radio</span>
            </button>

            {view.kind !== 'artist' && <DownloadButton tracks={tracks} size={30} className="ml-1" autoKey={view.kind === 'liked' ? 'liked' : view.kind === 'playlist' ? `playlist:${view.id}` : undefined} />}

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
          <h2 className="text-[22px] md:text-[16px] font-bold text-white tracking-tight">Popular</h2>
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
          <h2 className="text-[22px] md:text-[16px] font-bold text-white tracking-tight mb-4">
            Discography ({resource.albums.length})
          </h2>
          <div className="shelf">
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
            <h2 className="text-[22px] md:text-[16px] font-bold text-white tracking-tight mb-4">
              Fans also like
            </h2>
            <div className="shelf">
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
