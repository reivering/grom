import React from 'react';
import {
  Heart,
  Infinity as InfinityIcon,
  ListMusic,
  Loader2,
  Maximize2,
  Mic2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { getTrackCoverUrl } from '../api';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { formatTime } from '../lib/format';
import { ArtistLinks } from './ArtistLinks';
import { CoverArt } from './CoverArt';

interface PlayerBarProps {
  queueOpen: boolean;
  onToggleQueue: () => void;
  lyricsActive: boolean;
  onToggleLyrics: () => void;
  onOpenFullscreen: () => void;
  onArtistClick: (artistName: string) => void;
}

export const PlayerBar: React.FC<PlayerBarProps> = ({
  queueOpen,
  onToggleQueue,
  lyricsActive,
  onToggleLyrics,
  onOpenFullscreen,
  onArtistClick,
}) => {
  const {
    currentTrack,
    isPlaying,
    isBuffering,
    currentTime,
    duration,
    volume,
    muted,
    shuffle,
    repeat,
    autoplay,
    codecLabel,
    error,
    togglePlay,
    next,
    prev,
    seek,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    toggleAutoplay,
  } = usePlayer();

  const { isLiked, toggleLike } = useLibrary();

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const volPct = (muted ? 0 : volume) * 100;
  const liked = currentTrack ? isLiked(currentTrack.id) : false;

  const VolumeIcon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  return (
    <>
      {/* Mobile Mini-Player (hidden on md+) */}
      {currentTrack && (
        <div
          onClick={onOpenFullscreen}
          className="md:hidden relative shrink-0 h-[62px] bg-[#0e0e10] border-t border-white/[0.1] px-3 flex items-center gap-3 select-none z-30 active:bg-[#16161a]"
        >
          {/* Thin top progress hairline */}
          <div className="absolute top-0 left-0 right-0 h-[2px] bg-white/[0.12]">
            <div
              className="h-full bg-white transition-[width] duration-200"
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <CoverArt
            src={getTrackCoverUrl(currentTrack)}
            alt={currentTrack.title}
            className="w-11 h-11 rounded shrink-0"
          />

          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold text-white truncate leading-tight">
              {currentTrack.title}
            </div>
            <div className="text-[11px] text-[#9a9a9a] truncate mt-0.5">
              {error ? (
                <span className="text-red-400">{error}</span>
              ) : (
                <ArtistLinks artist={currentTrack.artist} onArtistClick={onArtistClick} />
              )}
            </div>
          </div>

          <button
            onClick={(e) => {
              e.stopPropagation();
              toggleLike(currentTrack);
            }}
            className={`p-2 shrink-0 ${liked ? 'text-white' : 'text-[#8e8e8e]'}`}
            aria-label="Like"
          >
            <Heart size={18} fill={liked ? 'currentColor' : 'none'} strokeWidth={1.8} />
          </button>

          <button
            onClick={(e) => {
              e.stopPropagation();
              togglePlay();
            }}
            className="p-2 shrink-0 text-white"
            aria-label={isPlaying ? 'Pause' : 'Play'}
          >
            {isBuffering ? (
              <Loader2 size={20} className="animate-spin" />
            ) : isPlaying ? (
              <Pause size={21} fill="currentColor" strokeWidth={1.5} />
            ) : (
              <Play size={21} fill="currentColor" strokeWidth={1.5} />
            )}
          </button>
        </div>
      )}

      {/* Desktop Player Bar (hidden on mobile) */}
      <footer className="hidden md:flex h-[78px] shrink-0 bg-black border-t border-white/[0.15] px-4 items-center justify-between select-none z-30">
      {/* Left: Now Playing track */}
      <div className="flex items-center gap-3 w-[30%] min-w-[180px]">
        {currentTrack ? (
          <>
            <button
              onClick={onOpenFullscreen}
              className="shrink-0 group relative rounded overflow-hidden"
              title="Open fullscreen"
            >
              <CoverArt src={getTrackCoverUrl(currentTrack)} alt={currentTrack.title} className="w-12 h-12 rounded" />
            </button>
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-white truncate leading-tight">
                {currentTrack.title}
              </div>
              <div className="text-[11px] text-[#8e8e8e] truncate mt-0.5">
                {error ? (
                  <span className="text-white/70">{error}</span>
                ) : (
                  <ArtistLinks artist={currentTrack.artist} onArtistClick={onArtistClick} />
                )}
              </div>
            </div>
            <button
              onClick={() => toggleLike(currentTrack)}
              title={liked ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
              className={`ml-1 p-1 transition-colors shrink-0 ${
                liked ? 'text-white' : 'text-[#8e8e8e] hover:text-white'
              }`}
            >
              <Heart size={15} fill={liked ? 'currentColor' : 'none'} strokeWidth={1.8} />
            </button>
          </>
        ) : (
          <div className="flex items-center gap-3 opacity-40">
            <div className="w-12 h-12 rounded bg-[#111] border border-white/[0.06]" />
            <div className="text-[12px] text-[#8e8e8e]">Nothing playing</div>
          </div>
        )}
      </div>

      {/* Center: Transport controls + thin monochrome progress bar */}
      <div className="flex flex-col items-center justify-center w-[40%] max-w-[580px] gap-1.5">
        <div className="flex items-center gap-5">
          <button
            onClick={toggleShuffle}
            title="Shuffle"
            className={`relative p-1 transition-colors ${
              shuffle ? 'text-white' : 'text-[#777] hover:text-white'
            }`}
          >
            <Shuffle size={15} strokeWidth={1.8} />
            {shuffle && (
              <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-white" />
            )}
          </button>

          <button
            onClick={prev}
            disabled={!currentTrack}
            title="Previous"
            className="p-1 text-[#b3b3b3] hover:text-white disabled:opacity-30 transition-colors"
          >
            <SkipBack size={17} fill="currentColor" strokeWidth={1.5} />
          </button>

          <button
            onClick={togglePlay}
            disabled={!currentTrack}
            title={isPlaying ? 'Pause' : 'Play'}
            className="w-8 h-8 rounded-full bg-white text-black flex items-center justify-center hover:scale-105 active:scale-95 disabled:opacity-30 transition-transform"
          >
            {isBuffering ? (
              <Loader2 size={16} className="animate-spin" />
            ) : isPlaying ? (
              <Pause size={15} fill="currentColor" strokeWidth={1.5} />
            ) : (
              <Play size={15} fill="currentColor" strokeWidth={1.5} className="ml-0.5" />
            )}
          </button>

          <button
            onClick={next}
            disabled={!currentTrack}
            title="Next"
            className="p-1 text-[#b3b3b3] hover:text-white disabled:opacity-30 transition-colors"
          >
            <SkipForward size={17} fill="currentColor" strokeWidth={1.5} />
          </button>

          <button
            onClick={cycleRepeat}
            title={`Repeat: ${repeat}`}
            className={`relative p-1 transition-colors ${
              repeat !== 'off' ? 'text-white' : 'text-[#777] hover:text-white'
            }`}
          >
            {repeat === 'one' ? (
              <Repeat1 size={15} strokeWidth={1.8} />
            ) : (
              <Repeat size={15} strokeWidth={1.8} />
            )}
            {repeat !== 'off' && (
              <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-white" />
            )}
          </button>
        </div>

        {/* Progress slider */}
        <div className="w-full flex items-center gap-2.5">
          <span className="text-[11px] text-[#777] tabular-nums w-9 text-right">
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
          <span className="text-[11px] text-[#777] tabular-nums w-9">
            {formatTime(duration)}
          </span>
        </div>
      </div>

      {/* Right: Codec badge, Lyrics, Queue, Volume, Fullscreen */}
      <div className="flex items-center justify-end gap-3 w-[30%] min-w-[180px] text-[#8e8e8e]">
        {codecLabel && (
          <span className="text-[10px] font-medium tracking-wide text-white/80 border border-white/25 rounded px-1.5 py-0.5 leading-none">
            {codecLabel}
          </span>
        )}

        <button
          onClick={toggleAutoplay}
          title={autoplay ? 'Autoplay similar tracks: On' : 'Autoplay similar tracks: Off'}
          className={`relative p-1 hover:text-white transition-colors ${autoplay ? 'text-white' : ''}`}
        >
          <InfinityIcon size={16} strokeWidth={1.8} />
          {autoplay && (
            <span className="absolute -bottom-0.5 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-white" />
          )}
        </button>

        <button
          onClick={onToggleLyrics}
          title="Lyrics"
          className={`p-1 hover:text-white transition-colors ${lyricsActive ? 'text-white' : ''}`}
        >
          <Mic2 size={15} strokeWidth={1.8} />
        </button>

        <button
          onClick={onToggleQueue}
          title="Queue"
          className={`p-1 hover:text-white transition-colors ${queueOpen ? 'text-white' : ''}`}
        >
          <ListMusic size={16} strokeWidth={1.8} />
        </button>

        <div className="flex items-center gap-2">
          <button onClick={toggleMute} title={muted ? 'Unmute' : 'Mute'} className="p-1 hover:text-white transition-colors">
            <VolumeIcon size={16} strokeWidth={1.8} />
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
            className="oled-slider w-24 h-[3px] rounded-full"
          />
        </div>

        <button
          onClick={onOpenFullscreen}
          title="Fullscreen Now Playing"
          className="p-1 hover:text-white transition-colors"
        >
          <Maximize2 size={14} strokeWidth={1.8} />
        </button>
      </div>
    </footer>
    </>
  );
};
