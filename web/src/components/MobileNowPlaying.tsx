import React, { useEffect, useRef } from 'react';
import {
  ChevronDown,
  Heart,
  ListMusic,
  Loader2,
  Maximize2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import { getTrackCoverUrl } from '../api';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer, usePlayerProgress } from '../context/PlayerContext';
import { useCoverColor } from '../lib/coverColor';
import { formatTime } from '../lib/format';
import { isDeviceTrack } from '../lib/localFiles';
import { useTrackLyrics } from '../views/LyricsView';
import { ArtistLinks } from './ArtistLinks';
import { CoverArt } from './CoverArt';
import { NoteMarkers, SongNotes } from './SongNotes';
import { TrackCredits } from './TrackCredits';

interface MobileNowPlayingProps {
  open: boolean;
  lyricsOpen: boolean;
  onClose: () => void;
  onOpenLyrics: () => void;
  onCloseLyrics: () => void;
  onOpenQueue: () => void;
  onArtistClick?: (artistName: string) => void;
}

const Scrubber: React.FC = () => {
  const { currentTrack, seek } = usePlayer();
  const { currentTime, duration } = usePlayerProgress();
  const pct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  return (
    <div>
      <input
        type="range"
        min={0}
        max={duration || 1}
        step={0.5}
        value={Math.min(currentTime, duration || 1)}
        disabled={!currentTrack}
        onChange={(e) => seek(Number(e.target.value))}
        className="np-slider w-full block"
        style={
          {
            '--np-track': `linear-gradient(to right, #fff ${pct}%, rgba(255,255,255,0.28) ${pct}%)`,
          } as React.CSSProperties
        }
      />
      <div className="relative h-0 -mt-[9px] mb-[9px]">
        <NoteMarkers />
      </div>
      <div className="flex justify-between text-[11px] text-white/65 tabular-nums mt-0.5">
        <span>{formatTime(currentTime)}</span>
        <span>{formatTime(duration)}</span>
      </div>
    </div>
  );
};

const PlayButton: React.FC<{ size?: number; inverted?: boolean }> = ({ size = 64, inverted }) => {
  const { currentTrack, isPlaying, isBuffering, togglePlay } = usePlayer();
  const icon = Math.round(size * 0.42);
  return (
    <button
      onClick={togglePlay}
      disabled={!currentTrack}
      style={{ width: size, height: size }}
      className={`rounded-full flex items-center justify-center active:scale-95 transition-transform disabled:opacity-40 ${
        inverted ? 'bg-black text-white' : 'bg-white text-black'
      }`}
      aria-label={isPlaying ? 'Pause' : 'Play'}
    >
      {isBuffering ? (
        <Loader2 size={icon} className="animate-spin" />
      ) : isPlaying ? (
        <Pause size={icon} fill="currentColor" strokeWidth={0} />
      ) : (
        <Play size={icon} fill="currentColor" strokeWidth={0} className="ml-1" />
      )}
    </button>
  );
};

/** Lyrics lines styled like a karaoke sheet: sung lines bright, upcoming lines dark. */
const LyricsLines: React.FC<{ preview?: boolean }> = ({ preview }) => {
  const { currentTrack, seek } = usePlayer();
  const { lyrics, loading, syncedLines, activeIndex } = useTrackLyrics();
  const boxRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const box = boxRef.current;
    const el = activeRef.current;
    if (!box || !el) return;
    const top = el.offsetTop - box.clientHeight * (preview ? 0.1 : 0.3);
    box.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }, [activeIndex, preview]);

  const textCls = preview ? 'text-[20px] leading-[1.3]' : 'text-[24px] leading-[1.3]';

  if (!currentTrack) return null;
  if (loading) {
    return <div className="text-white/70 text-[15px] font-semibold py-4">Loading lyrics…</div>;
  }
  if (lyrics?.instrumental) {
    return <div className={`${textCls} font-bold text-white py-2`}>♪ Instrumental ♪</div>;
  }

  if (syncedLines.length > 0) {
    return (
      <div
        ref={boxRef}
        className={`overflow-y-auto no-scrollbar ${preview ? 'h-[260px] pointer-events-none' : 'h-full'}`}
      >
        <div className={`flex flex-col gap-3 ${preview ? 'pb-10' : 'pt-4 pb-[45vh]'}`}>
          {syncedLines.map((line, i) => (
            <button
              key={`${line.time}-${i}`}
              ref={i === activeIndex ? (el) => { activeRef.current = el; } : undefined}
              onClick={() => seek(line.time)}
              className={`text-left font-bold tracking-tight transition-colors duration-300 ${textCls} ${
                i <= activeIndex ? 'text-white' : 'text-black/70'
              }`}
            >
              {line.text || '♪'}
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (lyrics?.plain_lyrics) {
    const lines = lyrics.plain_lyrics.split(/\r?\n/);
    return (
      <div className={`overflow-y-auto no-scrollbar ${preview ? 'h-[260px] pointer-events-none' : 'h-full'}`}>
        <div className={`flex flex-col gap-3 ${preview ? '' : 'pt-4 pb-24'}`}>
          {(preview ? lines.slice(0, 8) : lines).map((line, i) =>
            line.trim() ? (
              <p key={i} className={`font-bold tracking-tight text-white ${textCls}`}>
                {line}
              </p>
            ) : (
              <div key={i} className="h-2" />
            )
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="text-white/80 text-[15px] font-semibold py-4">
      No lyrics available for this song.
    </div>
  );
};

/** Full-screen lyrics sheet, tinted with the cover colour. */
const MobileLyrics: React.FC<{ color: string; onClose: () => void }> = ({ color, onClose }) => {
  const { currentTrack } = usePlayer();
  return (
    <div className="fixed inset-0 z-[60] flex flex-col sheet-up" style={{ backgroundColor: color }}>
      <div className="flex items-center gap-2 px-3 pt-3 pb-2 shrink-0">
        <button onClick={onClose} className="w-10 h-10 flex items-center justify-center text-white" aria-label="Close lyrics">
          <ChevronDown size={28} />
        </button>
        <div className="flex-1 min-w-0 text-center">
          <div className="text-[13px] font-bold text-white truncate">{currentTrack?.title}</div>
          <div className="text-[12px] text-white/70 truncate">{currentTrack?.artist}</div>
        </div>
        <div className="w-10" />
      </div>
      <div className="flex-1 min-h-0 px-6">
        <LyricsLines />
      </div>
      <div className="px-6 pt-2 pb-6 shrink-0" style={{ background: `linear-gradient(to top, ${color} 70%, transparent)` }}>
        <Scrubber />
        <div className="flex justify-center mt-2">
          <PlayButton size={60} />
        </div>
      </div>
    </div>
  );
};

export const MobileNowPlaying: React.FC<MobileNowPlayingProps> = ({
  open,
  lyricsOpen,
  onClose,
  onOpenLyrics,
  onCloseLyrics,
  onOpenQueue,
  onArtistClick,
}) => {
  const { currentTrack, shuffle, repeat, codecLabel, next, prev, toggleShuffle, cycleRepeat } = usePlayer();
  const { isLiked, toggleLike } = useLibrary();
  const cover = getTrackCoverUrl(currentTrack);
  const color = useCoverColor(cover);

  // Simple swipe-down-to-dismiss on the header/cover area
  const touchStart = useRef<number | null>(null);

  if (!open) return null;

  const liked = currentTrack ? isLiked(currentTrack.id) : false;
  const device = isDeviceTrack(currentTrack);

  return (
    <>
      <div
        className="fixed inset-0 z-50 overflow-y-auto no-scrollbar sheet-up"
        style={{ background: `linear-gradient(180deg, ${color} 0%, #121212 92%)`, backgroundColor: '#121212' }}
      >
        <div
          className="min-h-full flex flex-col px-6"
          onTouchStart={(e) => (touchStart.current = e.touches[0].clientY)}
          onTouchEnd={(e) => {
            const start = touchStart.current;
            touchStart.current = null;
            if (start == null) return;
            const dy = e.changedTouches[0].clientY - start;
            const scroller = (e.currentTarget.parentElement as HTMLElement | null)?.scrollTop ?? 0;
            if (dy > 120 && scroller <= 0 && start < window.innerHeight * 0.6) onClose();
          }}
        >
          {/* Header */}
          <div className="flex items-center pt-3 pb-2 -mx-2">
            <button onClick={onClose} className="w-10 h-10 flex items-center justify-center text-white" aria-label="Close player">
              <ChevronDown size={28} />
            </button>
            <div className="flex-1 min-w-0 text-center">
              <div className="text-[10.5px] uppercase tracking-[0.14em] text-white/75">
                {device ? 'Playing from this device' : 'Now playing'}
              </div>
              <div className="text-[13px] font-bold text-white truncate">
                {currentTrack?.album || currentTrack?.artist || ''}
              </div>
            </div>
            <button onClick={onOpenQueue} className="w-10 h-10 flex items-center justify-center text-white" aria-label="Queue">
              <ListMusic size={22} />
            </button>
          </div>

          {/* Cover */}
          <div className="flex-1 flex items-center justify-center py-6 min-h-[42vh]">
            <CoverArt
              src={cover}
              alt={currentTrack?.title || ''}
              className="w-full max-w-[420px] aspect-square rounded-lg shadow-[0_18px_50px_rgba(0,0,0,0.5)]"
              iconSize={72}
            />
          </div>

          {/* Title + like */}
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-[22px] font-bold text-white tracking-tight truncate leading-tight">
                {currentTrack?.title || 'Nothing playing'}
              </div>
              <div className="text-[15px] text-white/70 truncate mt-0.5">
                {currentTrack && (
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
                )}
              </div>
            </div>
            {currentTrack && !device && (
              <button
                onClick={() => toggleLike(currentTrack)}
                className="w-11 h-11 -mr-2 flex items-center justify-center text-white"
                aria-label={liked ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
              >
                <Heart size={26} fill={liked ? 'currentColor' : 'none'} strokeWidth={1.8} />
              </button>
            )}
          </div>

          {/* Scrubber */}
          <div className="mt-4">
            <Scrubber />
          </div>

          {/* Transport */}
          <div className="flex items-center justify-between mt-2 -mx-1">
            <button
              onClick={toggleShuffle}
              className={`relative w-11 h-11 flex items-center justify-center ${shuffle ? 'text-white' : 'text-white/70'}`}
              aria-label="Shuffle"
            >
              <Shuffle size={22} />
              {shuffle && <span className="absolute bottom-1 w-1 h-1 rounded-full bg-white" />}
            </button>
            <button onClick={prev} disabled={!currentTrack} className="w-12 h-12 flex items-center justify-center text-white disabled:opacity-40" aria-label="Previous">
              <SkipBack size={32} fill="currentColor" />
            </button>
            <PlayButton size={66} />
            <button onClick={next} disabled={!currentTrack} className="w-12 h-12 flex items-center justify-center text-white disabled:opacity-40" aria-label="Next">
              <SkipForward size={32} fill="currentColor" />
            </button>
            <button
              onClick={cycleRepeat}
              className={`relative w-11 h-11 flex items-center justify-center ${repeat !== 'off' ? 'text-white' : 'text-white/70'}`}
              aria-label="Repeat"
            >
              {repeat === 'one' ? <Repeat1 size={22} /> : <Repeat size={22} />}
              {repeat !== 'off' && <span className="absolute bottom-1 w-1 h-1 rounded-full bg-white" />}
            </button>
          </div>

          {/* Utility row */}
          <div className="flex items-center justify-between mt-3 mb-6 text-white/75">
            <span className="text-[10px] font-semibold tracking-wide border border-white/30 rounded px-1.5 py-0.5 min-w-[1px]">
              {device ? 'LOCAL' : codecLabel || 'STREAM'}
            </span>
            <button onClick={onOpenQueue} className="p-1.5" aria-label="Queue">
              <ListMusic size={20} />
            </button>
          </div>

          {/* Lyrics card */}
          {currentTrack && (
            <div
              onClick={onOpenLyrics}
              className="rounded-xl p-4 mb-8 overflow-hidden active:brightness-95"
              style={{ backgroundColor: color, filter: 'saturate(1.1) brightness(1.15)' }}
            >
              <div className="flex items-center justify-between mb-3">
                <span className="text-[16px] font-bold text-white">Lyrics</span>
                <span className="w-8 h-8 rounded-full bg-black/30 flex items-center justify-center text-white">
                  <Maximize2 size={15} />
                </span>
              </div>
              <LyricsLines preview />
            </div>
          )}

          <SongNotes className="rounded-xl p-4 mb-8 bg-white/10" />
          {currentTrack && <TrackCredits track={currentTrack} className="rounded-xl p-4 mb-8 bg-white/10" />}
        </div>
      </div>

      {lyricsOpen && <MobileLyrics color={color} onClose={onCloseLyrics} />}
    </>
  );
};
