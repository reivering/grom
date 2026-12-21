import React, { useEffect } from 'react';
import {
  Heart,
  Loader2,
  Mic2,
  Minimize2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useLibrary } from '../context/LibraryContext';
import { getTrackCoverUrl } from '../api';
import { usePlayer, usePlayerProgress } from '../context/PlayerContext';
import { useCoverColor } from '../lib/coverColor';
import { formatTime } from '../lib/format';
import { ArtistLinks } from './ArtistLinks';
import { CoverArt } from './CoverArt';

interface FullscreenPlayerProps {
  open: boolean;
  onClose: () => void;
  onOpenLyrics: () => void;
  onArtistClick?: (artistName: string) => void;
}

export const FullscreenPlayer: React.FC<FullscreenPlayerProps> = ({
  open,
  onClose,
  onOpenLyrics,
  onArtistClick,
}) => {
  const {
    currentTrack,
    isPlaying,
    isBuffering,
    volume,
    muted,
    shuffle,
    repeat,
    codecLabel,
    togglePlay,
    next,
    prev,
    seek,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
  } = usePlayer();
  const { currentTime, duration } = usePlayerProgress();
  const { isLiked, toggleLike } = useLibrary();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  const coverColor = useCoverColor(getTrackCoverUrl(currentTrack));

  if (!open) return null;

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const volPct = (muted ? 0 : volume) * 100;
  const liked = currentTrack ? isLiked(currentTrack.id) : false;

  const coverUrl = getTrackCoverUrl(currentTrack);

  return (
    <div className="fixed inset-0 bg-[#0b0b0c] z-50 flex flex-col justify-between p-5 sm:p-12 select-none overflow-hidden">
      {/* Ambient glow in the cover's color, matching LyricsView */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{
          opacity: 0.35,
          background: `radial-gradient(ellipse at 25% 35%, ${coverColor} 0%, transparent 65%), radial-gradient(ellipse at 80% 75%, ${coverColor} 0%, transparent 60%)`,
        }}
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse at 50% 45%, rgba(0,0,0,0.2) 0%, rgba(0,0,0,0.82) 100%)',
        }}
      />

      {/* Top bar */}
      <div className="relative z-10 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="text-[11px] uppercase tracking-[0.2em] text-white/60">Now Playing</span>
          {codecLabel && (
            <span className="text-[10px] font-medium text-white/75 border border-white/25 rounded px-1.5 py-0.5 leading-none">
              {codecLabel}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              onClose();
              onOpenLyrics();
            }}
            title="Open Lyrics"
            className="p-2 text-white/60 hover:text-white transition-colors"
          >
            <Mic2 size={17} />
          </button>
          <button
            onClick={onClose}
            title="Exit fullscreen (Esc)"
            className="p-2 text-white/60 hover:text-white transition-colors"
          >
            <Minimize2 size={18} />
          </button>
        </div>
      </div>

      {/* Center content */}
      {currentTrack ? (
        <div className="relative z-10 flex-1 min-h-0 flex flex-col items-center justify-center my-6">
          <div className="flex flex-col items-center text-center max-w-md shrink-0">
            <CoverArt
              src={coverUrl}
              alt={currentTrack.title}
              className="w-64 h-64 sm:w-96 sm:h-96 rounded-lg shadow-[0_24px_64px_rgba(0,0,0,0.75)] mb-6 sm:mb-7"
              iconSize={64}
            />
            <div className="flex items-center gap-3 max-w-full">
              <h2 className="text-[24px] sm:text-[28px] font-bold tracking-tight text-white truncate">
                {currentTrack.title}
              </h2>
              <button
                onClick={() => toggleLike(currentTrack)}
                className={`p-1 shrink-0 transition-colors ${
                  liked ? 'text-white' : 'text-[#777] hover:text-white'
                }`}
              >
                <Heart size={20} fill={liked ? 'currentColor' : 'none'} />
              </button>
            </div>
            <p className="text-[15px] text-[#8e8e8e] mt-1 truncate max-w-full">
              <ArtistLinks
                artist={currentTrack.artist}
                onArtistClick={
                  onArtistClick
                    ? (name) => {
                        onClose();
                        onArtistClick(name);
                      }
                    : undefined
                }
              />
              {currentTrack.album ? ` — ${currentTrack.album}` : ''}
            </p>
          </div>
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center text-[#666] text-[14px]">
          Nothing playing
        </div>
      )}

      {/* Bottom controls */}
      <div className="relative z-10 max-w-2xl w-full mx-auto flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <span className="text-[12px] text-[#777] tabular-nums w-10 text-right">
            {formatTime(currentTime)}
          </span>
          <input
            type="range"
            min={0}
            max={duration || 1}
            step={0.5}
            value={Math.min(currentTime, duration || 1)}
            disabled={!currentTrack}
            onChange={(e) => seek(Number(e.target.value))}
            style={{
              background: `linear-gradient(to right, #ffffff ${progressPct}%, #2a2a2a ${progressPct}%)`,
            }}
            className="oled-slider flex-1 h-[3px] rounded-full"
          />
          <span className="text-[12px] text-[#777] tabular-nums w-10">
            {formatTime(duration)}
          </span>
        </div>

        <div className="flex items-center justify-center sm:justify-between">
          <div className="hidden sm:block w-28" />

          <div className="flex items-center gap-6 sm:gap-7">
            <button
              onClick={toggleShuffle}
              className={shuffle ? 'text-white' : 'text-[#666] hover:text-white transition-colors'}
            >
              <Shuffle size={18} />
            </button>
            <button
              onClick={prev}
              disabled={!currentTrack}
              className="text-white/80 hover:text-white disabled:opacity-30 transition-colors"
            >
              <SkipBack size={22} fill="currentColor" />
            </button>
            <button
              onClick={togglePlay}
              disabled={!currentTrack}
              className="w-12 h-12 rounded-full bg-white text-black flex items-center justify-center hover:scale-105 active:scale-95 disabled:opacity-30 transition-transform"
            >
              {isBuffering ? (
                <Loader2 size={20} className="animate-spin" />
              ) : isPlaying ? (
                <Pause size={20} fill="currentColor" />
              ) : (
                <Play size={20} fill="currentColor" className="ml-0.5" />
              )}
            </button>
            <button
              onClick={next}
              disabled={!currentTrack}
              className="text-white/80 hover:text-white disabled:opacity-30 transition-colors"
            >
              <SkipForward size={22} fill="currentColor" />
            </button>
            <button
              onClick={cycleRepeat}
              className={
                repeat !== 'off' ? 'text-white' : 'text-[#666] hover:text-white transition-colors'
              }
            >
              {repeat === 'one' ? <Repeat1 size={18} /> : <Repeat size={18} />}
            </button>
          </div>

          <div className="hidden sm:flex items-center gap-2 w-28 justify-end text-[#8e8e8e]">
            <button onClick={toggleMute} className="hover:text-white transition-colors">
              {muted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              style={{
                background: `linear-gradient(to right, #ffffff ${volPct}%, #2a2a2a ${volPct}%)`,
              }}
              className="oled-slider w-20 h-[3px] rounded-full"
            />
          </div>
        </div>
      </div>
    </div>
  );
};
