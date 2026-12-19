import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownCircle, Clock, Heart, ListPlus, MoreVertical, Pause, Play, Plus, Radio, Trash2, User } from 'lucide-react';
import { getTrackCoverUrl } from '../api';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { observeVisibleTracks, prewarmHandlers } from '../lib/prewarm';
import { formatTime } from '../lib/format';
import { useBackLayer } from '../lib/backStack';
import { isDeviceTrack } from '../lib/localFiles';
import { downloadTracks, getDownloadStatus, removeDownloads, useDownloadsVersion, type DownloadStatus } from '../lib/downloads';
import type { Track } from '../types';
import { ArtistLinks } from './ArtistLinks';
import { CoverArt } from './CoverArt';

interface TrackListProps {
  tracks: Track[];
  showAlbum?: boolean;
  showCover?: boolean;
  singleTrackPlay?: boolean;
  onRemoveTrack?: (trackId: string) => void;
  onArtistClick?: (artistName: string) => void;
}

interface RowActions {
  play: (idx: number) => void;
  toggle: () => void;
  like: (t: Track) => void;
  enqueue: (t: Track) => void;
  radio: (t: Track) => void;
  addToPlaylist: (playlistId: string, t: Track) => Promise<unknown> | void;
  remove: (id: string) => void;
  menu: (key: string | null) => void;
  sheet: (t: Track) => void;
  artistClick?: (name: string) => void;
  download: (t: Track) => void;
  undownload: (id: string) => void;
}

interface TrackRowProps {
  track: Track;
  idx: number;
  isCurrent: boolean;
  playingNow: boolean;
  liked: boolean;
  menuOpen: boolean;
  showAlbum: boolean;
  showCover: boolean;
  canRemove: boolean;
  playlists: { id: string; title: string }[];
  dl?: DownloadStatus;
  a: RowActions;
}

const TrackRow = React.memo(function TrackRow({
  track,
  idx,
  isCurrent,
  playingNow,
  liked,
  menuOpen,
  showAlbum,
  showCover,
  canRemove,
  playlists,
  dl,
  a,
}: TrackRowProps) {
  return (
    <div
      data-warm-idx={idx}
      {...prewarmHandlers(track)}
      onClick={() => {
        if (typeof window !== 'undefined' && window.innerWidth < 768) {
          if (isCurrent) a.toggle();
          else a.play(idx);
        }
      }}
      onDoubleClick={() => a.play(idx)}
      // Skip layout/paint for off-screen rows (big win for 1000+ song lists on phones).
      // Off while the dropdown is open, since this containment would clip it.
      style={menuOpen ? undefined : { contentVisibility: 'auto', containIntrinsicSize: 'auto 64px' }}
      className={`group relative flex items-center gap-3 px-2 py-2 md:grid md:gap-4 md:px-3 rounded transition-colors hover:bg-white/[0.06] active:bg-white/[0.08] ${
        isCurrent ? 'bg-white/[0.05]' : ''
      } ${
        showAlbum
          ? 'md:grid-cols-[28px_minmax(0,4fr)_minmax(0,2.2fr)_110px]'
          : 'md:grid-cols-[28px_minmax(0,1fr)_110px]'
      }`}
    >
      {/* Index / Playing equalizer / Play-Pause button on hover (desktop only) */}
      <div className="hidden md:flex items-center justify-end text-[13px] tabular-nums">
        <span
          className={`group-hover:hidden flex items-center justify-end ${
            isCurrent ? 'text-white font-semibold' : 'text-[#777]'
          }`}
        >
          {playingNow ? (
            <span className="grom-eq" aria-label="Playing">
              <span />
              <span />
              <span />
            </span>
          ) : (
            idx + 1
          )}
        </span>
        <button
          onClick={() => (isCurrent ? a.toggle() : a.play(idx))}
          className="hidden group-hover:flex items-center justify-center text-white"
          title={playingNow ? 'Pause' : 'Play'}
        >
          {playingNow ? (
            <Pause size={14} fill="currentColor" />
          ) : (
            <Play size={14} fill="currentColor" />
          )}
        </button>
      </div>

      {/* Cover + Title + Artist */}
      <div className="flex items-center gap-3 min-w-0 flex-1">
        {showCover && (
          <CoverArt
            src={getTrackCoverUrl(track)}
            alt={track.title}
            className="w-12 h-12 md:w-10 md:h-10 rounded-sm md:rounded shrink-0"
          />
        )}
        <div className="min-w-0 flex-1">
          <div
            className={`text-[15px] md:text-[13px] truncate ${
              isCurrent ? 'text-white font-semibold' : 'text-white font-medium'
            }`}
          >
            {track.title}
          </div>
          <div className="text-[13px] md:text-[12px] text-[#a7a7a7] md:text-[#8e8e8e] truncate mt-0.5 md:mt-0">
            {dl === 'done' && (
              <ArrowDownCircle size={13} className="inline -mt-0.5 mr-1.5 text-[#1ed760]" fill="#1ed760" stroke="#121212" />
            )}
            {(dl === 'queued' || dl === 'downloading') && (
              <ArrowDownCircle size={13} className={`inline -mt-0.5 mr-1.5 text-[#1ed760] ${dl === 'downloading' ? 'animate-pulse' : 'opacity-50'}`} />
            )}
            <ArtistLinks artist={track.artist} onArtistClick={a.artistClick} />
          </div>
        </div>
      </div>

      {/* Album (desktop only) */}
      {showAlbum && (
        <div className="hidden md:block text-[12px] text-[#8e8e8e] truncate">
          {track.album || '—'}
        </div>
      )}

      {/* Actions + Duration */}
      <div className="flex items-center justify-end gap-1.5 md:gap-2 shrink-0">
        <button
          onClick={(e) => {
            e.stopPropagation();
            a.like(track);
          }}
          title={liked ? 'Unlike' : 'Like'}
          className={`hidden md:inline-flex p-1 transition-opacity ${
            liked
              ? 'text-white opacity-100'
              : 'text-[#8e8e8e] hover:text-white md:opacity-0 md:group-hover:opacity-100'
          }`}
        >
          <Heart size={15} className="md:w-3.5 md:h-3.5" fill={liked ? 'currentColor' : 'none'} />
        </button>

        <button
          onClick={(e) => {
            e.stopPropagation();
            a.enqueue(track);
          }}
          title="Add to queue"
          className="hidden md:inline-flex p-1 text-[#8e8e8e] hover:text-white opacity-0 group-hover:opacity-100 transition-opacity"
        >
          <ListPlus size={14} />
        </button>

        {!isDeviceTrack(track) && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              a.radio(track);
            }}
            title="Start radio"
            aria-label={`Start radio from ${track.title}`}
            className="hidden md:inline-flex p-1 text-[#8e8e8e] hover:text-white opacity-0 group-hover:opacity-100 transition-opacity"
          >
            <Radio size={14} />
          </button>
        )}

        {!isDeviceTrack(track) && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              if (dl === 'done') a.undownload(track.id);
              else if (dl !== 'queued' && dl !== 'downloading') a.download(track);
            }}
            title={dl === 'done' ? 'Remove download' : dl === 'queued' || dl === 'downloading' ? 'Downloading…' : 'Download'}
            className={`hidden md:inline-flex p-1 transition-opacity ${
              dl === 'done'
                ? 'text-[#1ed760] opacity-100'
                : 'text-[#8e8e8e] hover:text-white opacity-0 group-hover:opacity-100'
            }`}
          >
            <ArrowDownCircle size={14} />
          </button>
        )}

        {playlists.length > 0 && (
          <div className="hidden md:block relative">
            <button
              onClick={(e) => {
                e.stopPropagation();
                a.menu(menuOpen ? null : `${track.id}-${idx}`);
              }}
              title="Add to playlist"
              className="p-1 text-[#8e8e8e] hover:text-white opacity-0 group-hover:opacity-100 transition-opacity"
            >
              <Plus size={14} />
            </button>
            {menuOpen && (
              <div className="absolute right-0 mt-1 w-48 bg-[#0b0b0b] border border-white/15 rounded-md py-1 shadow-2xl z-40">
                <div className="px-2.5 py-1 text-[10px] uppercase tracking-wider text-[#777]">
                  Add to playlist
                </div>
                {playlists.map((pl) => (
                  <button
                    key={pl.id}
                    onClick={async (e) => {
                      e.stopPropagation();
                      a.menu(null);
                      await a.addToPlaylist(pl.id, track);
                    }}
                    className="w-full text-left px-2.5 py-1.5 text-[12px] text-white/90 hover:bg-white/10 truncate"
                  >
                    {pl.title}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {canRemove && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              a.remove(track.id);
            }}
            title="Remove from playlist"
            className="hidden md:inline-flex p-1 text-[#8e8e8e] hover:text-white opacity-0 group-hover:opacity-100 transition-opacity"
          >
            <Trash2 size={13} />
          </button>
        )}

        <button
          onClick={(e) => {
            e.stopPropagation();
            a.sheet(track);
          }}
          className="md:hidden w-9 h-9 -mr-1 flex items-center justify-center text-[#a7a7a7]"
          aria-label="More options"
        >
          <MoreVertical size={20} />
        </button>

        <span className="hidden md:inline text-[12px] text-[#777] tabular-nums w-10 text-right">
          {formatTime(track.duration_sec)}
        </span>
      </div>
    </div>
  );
});

export const TrackList: React.FC<TrackListProps> = ({
  tracks,
  showAlbum = true,
  showCover = true,
  singleTrackPlay = false,
  onRemoveTrack,
  onArtistClick,
}) => {
  const { currentTrack, isPlaying, playTrack, togglePlay, enqueue, playNext, startRadio } = usePlayer();
  const { library, isLiked, toggleLike, addTrackToPlaylist } = useLibrary();
  const [menuTrackId, setMenuTrackId] = useState<string | null>(null);
  const [sheetTrack, setSheetTrack] = useState<Track | null>(null);
  const [sheetPlaylists, setSheetPlaylists] = useState(false);
  useBackLayer(!!sheetTrack, () => (sheetPlaylists ? setSheetPlaylists(false) : setSheetTrack(null)));

  // Stable callbacks for memoized rows (they read the latest props/state through a ref), so a
  // 1000-song list doesn't re-render every row on each player tick or when a song starts.
  const latest = useRef({ tracks, singleTrackPlay, playTrack, togglePlay, enqueue, startRadio, toggleLike, addTrackToPlaylist, onRemoveTrack, onArtistClick });
  latest.current = { tracks, singleTrackPlay, playTrack, togglePlay, enqueue, startRadio, toggleLike, addTrackToPlaylist, onRemoveTrack, onArtistClick };
  const actions = useMemo<RowActions>(
    () => ({
      play: (idx) => {
        const l = latest.current;
        const t = l.tracks[idx];
        if (!t) return;
        if (l.singleTrackPlay) l.playTrack(t);
        else l.playTrack(t, l.tracks, idx);
      },
      toggle: () => latest.current.togglePlay(),
      like: (t) => void latest.current.toggleLike(t),
      enqueue: (t) => latest.current.enqueue(t),
      radio: (t) => latest.current.startRadio(t),
      addToPlaylist: (id, t) => latest.current.addTrackToPlaylist(id, t),
      remove: (id) => latest.current.onRemoveTrack?.(id),
      menu: (key) => setMenuTrackId(key),
      sheet: (t) => {
        setSheetPlaylists(false);
        setSheetTrack(t);
      },
      artistClick: onArtistClick ? (name) => latest.current.onArtistClick?.(name) : undefined,
      download: (t) => void downloadTracks([t]),
      undownload: (id) => void removeDownloads([id]),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [!!onArtistClick]
  );

  useDownloadsVersion();

  // Prepare the songs that are on screen so tapping any of them starts instantly.
  const rowsRef = useRef<HTMLDivElement>(null);
  const hasTracks = tracks.length > 0;
  useEffect(() => {
    const el = rowsRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    return observeVisibleTracks(el, () => latest.current.tracks);
  }, [hasTracks]);

  if (tracks.length === 0) {
    return (
      <div className="py-12 text-[13px] text-[#777]">
        No tracks here yet.
      </div>
    );
  }

  return (
    <div className="w-full select-none">
      {/* Minimal table header (desktop only) */}
      <div
        className={`hidden md:grid items-center gap-4 px-3 pb-2 mb-1 border-b border-white/[0.1] text-[11px] uppercase tracking-wider text-[#777] ${
          showAlbum
            ? 'grid-cols-[28px_minmax(0,4fr)_minmax(0,2.2fr)_110px]'
            : 'grid-cols-[28px_minmax(0,1fr)_110px]'
        }`}
      >
        <div className="text-right">#</div>
        <div>Title</div>
        {showAlbum && <div>Album</div>}
        <div className="flex justify-end pr-1">
          <Clock size={13} />
        </div>
      </div>

      {/* Rows */}
      <div ref={rowsRef} className="flex flex-col">
        {tracks.map((track, idx) => {
          const isCurrent = currentTrack?.id === track.id;
          return (
            <TrackRow
              key={`${track.id}-${idx}`}
              track={track}
              idx={idx}
              isCurrent={isCurrent}
              playingNow={isCurrent && isPlaying}
              liked={isLiked(track.id)}
              menuOpen={menuTrackId === `${track.id}-${idx}`}
              showAlbum={showAlbum}
              showCover={showCover}
              canRemove={!!onRemoveTrack}
              playlists={library.playlists}
              dl={getDownloadStatus(track.id)}
              a={actions}
            />
          );
        })}
      </div>

      {/* Phone: track action sheet */}
      {sheetTrack && (
        <div className="md:hidden fixed inset-0 z-[70] flex flex-col justify-end fade-in" onClick={() => setSheetTrack(null)}>
          <div className="absolute inset-0 bg-black/60" />
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative bg-[#242424] rounded-t-2xl pt-3 pb-5 max-h-[80vh] overflow-y-auto sheet-up"
          >
            <div className="w-10 h-1 rounded-full bg-white/30 mx-auto mb-4" />
            <div className="flex items-center gap-3 px-5 pb-4 mb-1 border-b border-white/10">
              <CoverArt src={getTrackCoverUrl(sheetTrack)} alt={sheetTrack.title} className="w-12 h-12 rounded-sm shrink-0" />
              <div className="min-w-0">
                <div className="text-[15px] font-semibold text-white truncate">{sheetTrack.title}</div>
                <div className="text-[13px] text-[#a7a7a7] truncate">{sheetTrack.artist}</div>
              </div>
            </div>
            {sheetPlaylists ? (
              <>
                <div className="px-5 pt-2 pb-1 text-[12px] font-semibold text-[#a7a7a7]">Add to playlist</div>
                {library.playlists.map((pl) => (
                  <button
                    key={pl.id}
                    onClick={async () => {
                      const t = sheetTrack;
                      setSheetTrack(null);
                      await addTrackToPlaylist(pl.id, t);
                    }}
                    className="w-full flex items-center gap-3 px-5 py-2.5 text-left active:bg-white/10"
                  >
                    <CoverArt src={pl.cover_url} alt={pl.title} className="w-10 h-10 rounded-sm shrink-0" />
                    <span className="text-[15px] text-white truncate">{pl.title}</span>
                  </button>
                ))}
              </>
            ) : (
              <div className="flex flex-col">
                {!isDeviceTrack(sheetTrack) && (
                  <button
                    onClick={() => {
                      toggleLike(sheetTrack);
                      setSheetTrack(null);
                    }}
                    className="flex items-center gap-4 px-5 py-3.5 text-left text-white active:bg-white/10"
                  >
                    <Heart size={22} fill={isLiked(sheetTrack.id) ? 'currentColor' : 'none'} />
                    <span className="text-[15px]">{isLiked(sheetTrack.id) ? 'Remove from Liked Songs' : 'Add to Liked Songs'}</span>
                  </button>
                )}
                {!isDeviceTrack(sheetTrack) && (
                  <button
                    onClick={() => {
                      startRadio(sheetTrack);
                      setSheetTrack(null);
                    }}
                    className="flex items-center gap-4 px-5 py-3.5 text-left text-white active:bg-white/10"
                  >
                    <Radio size={22} />
                    <span className="text-[15px]">Start radio</span>
                  </button>
                )}
                <button
                  onClick={() => {
                    playNext(sheetTrack);
                    setSheetTrack(null);
                  }}
                  className="flex items-center gap-4 px-5 py-3.5 text-left text-white active:bg-white/10"
                >
                  <ListPlus size={22} />
                  <span className="text-[15px]">Play next</span>
                </button>
                <button
                  onClick={() => {
                    enqueue(sheetTrack);
                    setSheetTrack(null);
                  }}
                  className="flex items-center gap-4 px-5 py-3.5 text-left text-white active:bg-white/10"
                >
                  <ListPlus size={22} />
                  <span className="text-[15px]">Add to queue</span>
                </button>
                {!isDeviceTrack(sheetTrack) && (
                  <button
                    onClick={() => {
                      const t = sheetTrack;
                      setSheetTrack(null);
                      if (getDownloadStatus(t.id) === 'done') void removeDownloads([t.id]);
                      else void downloadTracks([t]);
                    }}
                    className="flex items-center gap-4 px-5 py-3.5 text-left text-white active:bg-white/10"
                  >
                    <ArrowDownCircle size={22} className={getDownloadStatus(sheetTrack.id) === 'done' ? 'text-[#1ed760]' : ''} />
                    <span className="text-[15px]">
                      {getDownloadStatus(sheetTrack.id) === 'done'
                        ? 'Remove download'
                        : getDownloadStatus(sheetTrack.id) === 'queued' || getDownloadStatus(sheetTrack.id) === 'downloading'
                          ? 'Downloading…'
                          : 'Download'}
                    </span>
                  </button>
                )}
                {library.playlists.length > 0 && !isDeviceTrack(sheetTrack) && (
                  <button
                    onClick={() => setSheetPlaylists(true)}
                    className="flex items-center gap-4 px-5 py-3.5 text-left text-white active:bg-white/10"
                  >
                    <Plus size={22} />
                    <span className="text-[15px]">Add to playlist</span>
                  </button>
                )}
                {onArtistClick && (
                  <button
                    onClick={() => {
                      const a = sheetTrack.artist.split(/,|&| feat\.? | x /i)[0].trim();
                      setSheetTrack(null);
                      onArtistClick(a);
                    }}
                    className="flex items-center gap-4 px-5 py-3.5 text-left text-white active:bg-white/10"
                  >
                    <User size={22} />
                    <span className="text-[15px]">Go to artist</span>
                  </button>
                )}
                {onRemoveTrack && (
                  <button
                    onClick={() => {
                      const id = sheetTrack.id;
                      setSheetTrack(null);
                      onRemoveTrack(id);
                    }}
                    className="flex items-center gap-4 px-5 py-3.5 text-left text-white active:bg-white/10"
                  >
                    <Trash2 size={22} />
                    <span className="text-[15px]">Remove</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
