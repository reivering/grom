import React from 'react';
import { Pause, Play } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { prewarmHandlers } from '../lib/prewarm';
import type { Track } from '../types';

/**
 * Round play button shown on track cards. Shows Pause (and stays visible) while this
 * card's track is the one playing; clicking it then pauses/resumes instead of restarting.
 */
export const CardPlayButton: React.FC<{ track: Track; onPlay: () => void; title?: string }> = ({
  track,
  onPlay,
  title,
}) => {
  const { currentTrack, isPlaying, togglePlay } = usePlayer();
  const isCurrent = currentTrack?.id === track.id;
  const showPause = isCurrent && isPlaying;

  return (
    <button
      {...prewarmHandlers(track)}
      onClick={(e) => {
        e.stopPropagation();
        if (isCurrent) togglePlay();
        else onPlay();
      }}
      title={showPause ? 'Pause' : title ?? 'Play'}
      aria-label={showPause ? 'Pause' : 'Play'}
      className={`absolute bottom-2 right-2 w-9 h-9 rounded-full bg-white text-black flex items-center justify-center transition-all shadow-xl ${
        isCurrent
          ? 'opacity-100 translate-y-0'
          : 'opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0'
      }`}
    >
      {showPause ? (
        <Pause size={15} fill="currentColor" />
      ) : (
        <Play size={15} fill="currentColor" className="ml-0.5" />
      )}
    </button>
  );
};
