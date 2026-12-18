import React, { useState } from 'react';
import { Clock, Heart, ListPlus, Pause, Play, Plus, Trash2 } from 'lucide-react';
import { getTrackCoverUrl } from '../api';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { formatTime } from '../lib/format';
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

export const TrackList: React.FC<TrackListProps> = ({
  tracks,
  showAlbum = true,
  showCover = true,
  singleTrackPlay = false,
  onRemoveTrack,
  onArtistClick,
}) => {
  const { currentTrack, isPlaying, playTrack, togglePlay, enqueue } = usePlayer();
  const { library, isLiked, toggleLike, addTrackToPlaylist } = useLibrary();
  const [menuTrackId, setMenuTrackId] = useState<string | null>(null);

  if (tracks.length === 0) {
    return (
      <div className="py-12 text-[13px] text-[#777]">
        No tracks here yet.
      </div>
    );
  }

  return (
    <div className="w-full select-none">
      {/* Minimal table header */}
      <div
        className={`grid items-center gap-4 px-3 pb-2 mb-1 border-b border-white/[0.1] text-[11px] uppercase tracking-wider text-[#777] ${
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
      <div className="flex flex-col">
        {tracks.map((track, idx) => {
          const isCurrent = currentTrack?.id === track.id;
          const liked = isLiked(track.id);
          const menuOpen = menuTrackId === `${track.id}-${idx}`;

          return (
            <div
              key={`${track.id}-${idx}`}
              onDoubleClick={() =>
                singleTrackPlay ? playTrack(track) : playTrack(track, tracks, idx)
              }
              className={`group relative grid items-center gap-4 px-3 py-2 rounded transition-colors hover:bg-white/[0.06] ${
                isCurrent ? 'bg-white/[0.04]' : ''
              } ${
                showAlbum
                  ? 'grid-cols-[28px_minmax(0,4fr)_minmax(0,2.2fr)_110px]'
                  : 'grid-cols-[28px_minmax(0,1fr)_110px]'
              }`}
            >
              {/* Index / Playing equalizer / Play-Pause button on hover */}
              <div className="flex items-center justify-end text-[13px] tabular-nums">
                <span
                  className={`group-hover:hidden flex items-center justify-end ${
                    isCurrent ? 'text-white font-semibold' : 'text-[#777]'
                  }`}
                >
                  {isCurrent && isPlaying ? (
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
                  onClick={() =>
                    isCurrent
                      ? togglePlay()
                      : singleTrackPlay
                        ? playTrack(track)
                        : playTrack(track, tracks, idx)
                  }
                  className="hidden group-hover:flex items-center justify-center text-white"
                  title={isCurrent && isPlaying ? 'Pause' : 'Play'}
                >
                  {isCurrent && isPlaying ? (
                    <Pause size={14} fill="currentColor" />
                  ) : (
                    <Play size={14} fill="currentColor" />
                  )}
                </button>
              </div>

              {/* Cover + Title + Artist */}
              <div className="flex items-center gap-3 min-w-0">
                {showCover && (
                  <CoverArt
                    src={getTrackCoverUrl(track)}
                    alt={track.title}
                    className="w-10 h-10 rounded"
                  />
                )}
                <div className="min-w-0">
                  <div
                    className={`text-[13px] truncate ${
                      isCurrent ? 'text-white font-semibold' : 'text-white font-medium'
                    }`}
                  >
                    {track.title}
                  </div>
                  <div className="text-[12px] text-[#8e8e8e] truncate">
                    <ArtistLinks artist={track.artist} onArtistClick={onArtistClick} />
                  </div>
                </div>
              </div>

              {/* Album */}
              {showAlbum && (
                <div className="text-[12px] text-[#8e8e8e] truncate">
                  {track.album || '—'}
                </div>
              )}

              {/* Actions + Duration */}
              <div className="flex items-center justify-end gap-2">
                <button
                  onClick={() => toggleLike(track)}
                  title={liked ? 'Unlike' : 'Like'}
                  className={`p-1 transition-opacity ${
                    liked
                      ? 'text-white opacity-100'
                      : 'text-[#8e8e8e] hover:text-white opacity-0 group-hover:opacity-100'
                  }`}
                >
                  <Heart size={14} fill={liked ? 'currentColor' : 'none'} />
                </button>

                <button
                  onClick={() => enqueue(track)}
                  title="Add to queue"
                  className="p-1 text-[#8e8e8e] hover:text-white opacity-0 group-hover:opacity-100 transition-opacity"
                >
                  <ListPlus size={14} />
                </button>

                {library.playlists.length > 0 && (
                  <div className="relative">
                    <button
                      onClick={() => setMenuTrackId(menuOpen ? null : `${track.id}-${idx}`)}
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
                        {library.playlists.map((pl) => (
                          <button
                            key={pl.id}
                            onClick={async () => {
                              setMenuTrackId(null);
                              await addTrackToPlaylist(pl.id, track);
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

                {onRemoveTrack && (
                  <button
                    onClick={() => onRemoveTrack(track.id)}
                    title="Remove from playlist"
                    className="p-1 text-[#8e8e8e] hover:text-white opacity-0 group-hover:opacity-100 transition-opacity"
                  >
                    <Trash2 size={13} />
                  </button>
                )}

                <span className="text-[12px] text-[#777] tabular-nums w-10 text-right">
                  {formatTime(track.duration_sec)}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
