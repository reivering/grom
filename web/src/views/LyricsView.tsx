import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Mic2, Minimize2 } from 'lucide-react';
import { api, getTrackCoverUrl } from '../api';
import { ArtistLinks } from '../components/ArtistLinks';
import { CoverArt } from '../components/CoverArt';
import { SongNotes } from '../components/SongNotes';
import { TrackCredits } from '../components/TrackCredits';
import { usePlayer, usePlayerProgress } from '../context/PlayerContext';
import { useCoverColor } from '../lib/coverColor';
import { parseLrc } from '../lib/format';
import type { LyricsResponse } from '../types';

/** Fetches lyrics for the current track and tracks the active synced line. */
export function useTrackLyrics() {
  const { currentTrack } = usePlayer();
  const { currentTime } = usePlayerProgress();
  const [lyrics, setLyrics] = useState<LyricsResponse | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!currentTrack) {
      setLyrics(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    api
      .getLyrics(currentTrack)
      .then((res) => {
        if (!cancelled) setLyrics(res);
      })
      .catch(() => {
        if (!cancelled) {
          setLyrics({
            synced_lyrics: null,
            plain_lyrics: null,
            instrumental: false,
            source: 'none',
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id]);

  const syncedLines = useMemo(
    () => (lyrics?.synced_lyrics ? parseLrc(lyrics.synced_lyrics) : []),
    [lyrics?.synced_lyrics]
  );

  const activeIndex = useMemo(() => {
    if (syncedLines.length === 0) return -1;
    let idx = 0;
    for (let i = 0; i < syncedLines.length; i++) {
      if (currentTime >= syncedLines[i].time - 0.15) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [syncedLines, currentTime]);

  return { lyrics, loading, syncedLines, activeIndex };
}

interface LyricsViewProps {
  compact?: boolean;
  onClose?: () => void;
  onArtistClick?: (artistName: string) => void;
}

export const LyricsView: React.FC<LyricsViewProps> = ({
  compact = false,
  onClose,
  onArtistClick,
}) => {
  const { currentTrack, seek } = usePlayer();
  // A soft glow in the cover's color. A big CSS blur of the cover glitches and lags in the Linux desktop app.
  const coverColor = useCoverColor(getTrackCoverUrl(currentTrack));
  const { lyrics, loading, syncedLines, activeIndex } = useTrackLyrics();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Keep the active line positioned cleanly near the upper-third (like the reference)
  useEffect(() => {
    const container = scrollContainerRef.current;
    const el = activeRef.current;
    if (!container || !el) return;
    const targetTop = el.offsetTop - container.clientHeight * 0.22;
    container.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
  }, [activeIndex]);

  const renderLyricsBody = () => {
    if (!currentTrack) {
      return (
        <div className="h-full flex flex-col items-center justify-center text-white/45 gap-3">
          <Mic2 size={28} strokeWidth={1.5} />
          <p className="text-[14px]">Play a track to view lyrics.</p>
        </div>
      );
    }

    if (loading) {
      return (
        <div className="h-full flex items-center gap-2.5 text-white/60 text-[14px]">
          <Loader2 size={18} className="animate-spin text-white" />
          <span>Fetching lyrics…</span>
        </div>
      );
    }

    if (lyrics?.instrumental) {
      return (
        <div className="h-full flex flex-col justify-center gap-1.5">
          <p className="text-[26px] font-bold text-white/80 tracking-tight">Instrumental</p>
          <p className="text-[13px] text-white/45">{currentTrack.title}</p>
        </div>
      );
    }

    if (syncedLines.length > 0) {
      return (
        <div
          ref={scrollContainerRef}
          className={`h-full overflow-y-auto no-scrollbar lyrics-fade-mask ${
            compact ? 'py-8' : 'py-16 pr-4'
          }`}
        >
          <div className="flex flex-col gap-5 pb-[40vh]">
            {syncedLines.map((line, i) => {
              const isActive = i === activeIndex;
              const isPast = i < activeIndex;
              return (
                <button
                  key={`${line.time}-${i}`}
                  ref={isActive ? activeRef : null}
                  onClick={() => seek(line.time)}
                  className={`text-left transition-all duration-300 leading-[1.32] tracking-tight font-bold cursor-pointer ${
                    compact ? 'text-[20px]' : 'text-[24px] lg:text-[28px]'
                  } ${
                    isActive
                      ? 'text-white'
                      : isPast
                        ? 'text-white/35 hover:text-white/70'
                        : 'text-white/42 hover:text-white/75'
                  }`}
                >
                  {line.text || '•••'}
                </button>
              );
            })}
          </div>
        </div>
      );
    }

    if (lyrics?.plain_lyrics) {
      return (
        <div
          ref={scrollContainerRef}
          className={`h-full overflow-y-auto no-scrollbar lyrics-fade-mask ${
            compact ? 'py-8' : 'py-16 pr-4'
          }`}
        >
          <div className="flex flex-col gap-4 pb-24">
            {lyrics.plain_lyrics.split(/\r?\n/).map((line, i) => (
              <p
                key={i}
                className={`leading-[1.38] tracking-tight font-bold ${
                  compact ? 'text-[19px]' : 'text-[23px] lg:text-[26px]'
                } ${line.trim() ? 'text-white/75' : 'h-3'}`}
              >
                {line}
              </p>
            ))}
          </div>
        </div>
      );
    }

    return (
      <div className="h-full flex flex-col justify-center gap-2 text-white/50">
        <p className="text-[22px] font-bold text-white/75 tracking-tight">No lyrics found</p>
        <p className="text-[13px] text-white/45">
          {currentTrack.title} &bull; {currentTrack.artist}
        </p>
      </div>
    );
  };

  // Compact mode (used inside FullscreenPlayer side panel)
  if (compact) {
    return <div className="h-full w-full">{renderLyricsBody()}</div>;
  }

  // Full-stage Cinema Lyrics view matching the screenshot
  return (
    <div className="relative w-full h-full overflow-hidden bg-[#1a1a1a] select-none flex flex-col">
      {/* Ambient glow in the cover's color */}
      {getTrackCoverUrl(currentTrack) ? (
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none"
          style={{
            opacity: 0.55,
            background: `radial-gradient(ellipse at 25% 35%, ${coverColor} 0%, transparent 65%), radial-gradient(ellipse at 80% 75%, ${coverColor} 0%, transparent 60%)`,
          }}
        />
      ) : (
        <div className="absolute inset-0 bg-gradient-to-br from-[#2a2a2a] via-[#1c1c1c] to-[#111111] pointer-events-none" />
      )}

      {/* Subtle darkening vignette for guaranteed contrast */}
      <div className="absolute inset-0 bg-black/35 pointer-events-none" />

      {/* Top overlay header: "Lyrics" left, minimize icon right */}
      <div className="relative z-10 flex items-center justify-between px-7 pt-5 pb-2 shrink-0">
        <span className="text-[13px] font-semibold text-white/90 tracking-tight">Lyrics</span>
        {onClose && (
          <button
            onClick={onClose}
            title="Close lyrics (Esc)"
            className="p-1.5 text-white/70 hover:text-white transition-colors"
          >
            <Minimize2 size={16} strokeWidth={1.8} />
          </button>
        )}
      </div>

      {/* Main centered two-column stage */}
      <div className="relative z-10 flex-1 min-h-0 flex items-center justify-center px-8 sm:px-14 lg:px-24 pb-6">
        {currentTrack ? (
          <div className="w-full max-w-[1160px] h-full flex flex-col lg:flex-row items-center justify-center gap-10 lg:gap-16">
            {/* Left column: Crisp square cover art + title & artist underneath */}
            <div className="flex flex-col shrink-0 w-[260px] sm:w-[330px] xl:w-[390px]">
              <CoverArt
                src={getTrackCoverUrl(currentTrack)}
                alt={currentTrack.title}
                className="w-full aspect-square rounded-lg shadow-[0_24px_60px_rgba(0,0,0,0.55)]"
                iconSize={64}
              />
              <div className="mt-4 min-w-0">
                <div className="text-[17px] font-bold text-white tracking-tight truncate">
                  {currentTrack.title}
                </div>
                <div className="text-[13px] text-white/60 truncate mt-0.5">
                  <ArtistLinks artist={currentTrack.artist} onArtistClick={onArtistClick} />
                </div>
              </div>
              <SongNotes className="mt-5" />
              <TrackCredits track={currentTrack} title={false} className="mt-5 hidden lg:block" />
            </div>

            {/* Right column: Scrollable synced/plain lyrics with vertical fade mask */}
            <div className="flex-1 min-w-0 h-full max-h-[76vh] w-full max-w-[580px]">
              {renderLyricsBody()}
            </div>
          </div>
        ) : (
          renderLyricsBody()
        )}
      </div>
    </div>
  );
};
