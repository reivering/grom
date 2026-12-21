import React from 'react';
import { Heart, Loader2, Pause, Play } from 'lucide-react';
import { getTrackCoverUrl } from '../api';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer, usePlayerProgress } from '../context/PlayerContext';
import { useCoverColor } from '../lib/coverColor';
import { isDeviceTrack } from '../lib/localFiles';
import { CoverArt } from './CoverArt';

interface MiniPlayerProps {
  onOpen: () => void;
}

/** Floating, cover-tinted mini player shown above the bottom nav on phones. */
export const MiniPlayer: React.FC<MiniPlayerProps> = ({ onOpen }) => {
  const { currentTrack, isPlaying, isBuffering, error, togglePlay } = usePlayer();
  const { currentTime, duration } = usePlayerProgress();
  const { isLiked, toggleLike } = useLibrary();
  const cover = getTrackCoverUrl(currentTrack);
  const color = useCoverColor(cover);

  if (!currentTrack) return null;

  const pct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const liked = isLiked(currentTrack.id);
  const device = isDeviceTrack(currentTrack);

  return (
    <div className="px-2">
      <div
        onClick={onOpen}
        className="relative h-14 rounded-md flex items-center gap-2.5 pl-1.5 pr-1 overflow-hidden shadow-[0_6px_20px_rgba(0,0,0,0.45)] transition-colors duration-500 active:brightness-90"
        style={{ backgroundColor: color }}
      >
        <CoverArt src={cover} alt={currentTrack.title} className="w-10 h-10 rounded shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold text-white truncate leading-tight">
            {currentTrack.title}
          </div>
          <div className="text-[12.5px] truncate mt-0.5 text-white/70">
            {error ? <span className="text-red-200">{error}</span> : currentTrack.artist}
          </div>
        </div>

        {!device && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              toggleLike(currentTrack);
            }}
            className="w-10 h-10 flex items-center justify-center text-white shrink-0"
            aria-label={liked ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
          >
            <Heart size={22} fill={liked ? 'currentColor' : 'none'} strokeWidth={1.9} />
          </button>
        )}

        <button
          onClick={(e) => {
            e.stopPropagation();
            togglePlay();
          }}
          className="w-10 h-10 flex items-center justify-center text-white shrink-0"
          aria-label={isPlaying ? 'Pause' : 'Play'}
        >
          {isBuffering ? (
            <Loader2 size={22} className="animate-spin" />
          ) : isPlaying ? (
            <Pause size={24} fill="currentColor" strokeWidth={0} />
          ) : (
            <Play size={24} fill="currentColor" strokeWidth={0} />
          )}
        </button>

        {/* Progress hairline along the bottom edge */}
        <div className="absolute left-2 right-2 bottom-0 h-[2px] rounded-full bg-white/25 overflow-hidden">
          <div className="h-full bg-white transition-[width] duration-200" style={{ width: `${pct}%` }} />
        </div>
      </div>
    </div>
  );
};
