import React, { useState } from 'react';
import { GripVertical, Infinity as InfinityIcon, Loader2, Trash2, X } from 'lucide-react';
import { getTrackCoverUrl } from '../api';
import { usePlayer } from '../context/PlayerContext';
import { ArtistLinks } from './ArtistLinks';
import { CoverArt } from './CoverArt';

interface QueueDrawerProps {
  open: boolean;
  onClose: () => void;
  onArtistClick?: (artistName: string) => void;
}

export const QueueDrawer: React.FC<QueueDrawerProps> = ({ open, onClose, onArtistClick }) => {
  const {
    currentTrack,
    queue,
    currentIndex,
    autoplay,
    isFetchingAutoplay,
    toggleAutoplay,
    jumpToQueueIndex,
    removeFromQueue,
    moveInQueue,
    clearUpcoming,
  } = usePlayer();
  // Row being dragged by its handle, and the row it would land on.
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);

  if (!open) return null;

  const upcoming = currentIndex >= 0 ? queue.slice(currentIndex + 1) : [];

  return (
    <aside className="fixed inset-0 z-[65] md:z-auto md:static md:w-[310px] shrink-0 h-full bg-black border-l border-white/[0.12] flex flex-col select-none">
      <div className="h-[54px] px-4 flex items-center justify-between border-b border-white/[0.1]">
        <span className="text-[14px] font-semibold text-white">Queue</span>
        <div className="flex items-center gap-2">
          <button
            onClick={toggleAutoplay}
            title={autoplay ? 'Autoplay similar tracks: On' : 'Autoplay similar tracks: Off'}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] border transition-colors ${
              autoplay
                ? 'bg-white text-black border-white font-semibold'
                : 'border-white/15 text-[#8e8e8e] hover:text-white'
            }`}
          >
            {isFetchingAutoplay ? (
              <Loader2 size={11} className="animate-spin" />
            ) : (
              <InfinityIcon size={12} />
            )}
            <span>Autoplay</span>
          </button>
          <button
            onClick={onClose}
            className="p-1 text-[#8e8e8e] hover:text-white transition-colors"
            title="Close queue"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-4">
        {currentTrack && (
          <div className="mb-6">
            <div className="text-[11px] uppercase tracking-wider text-[#777] mb-2.5">
              Now playing
            </div>
            <div className="flex items-center gap-3 p-1.5 rounded bg-white/[0.06]">
              <CoverArt src={getTrackCoverUrl(currentTrack)} alt={currentTrack.title} className="w-10 h-10 rounded" />
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-semibold text-white truncate">
                  {currentTrack.title}
                </div>
                <div className="text-[11px] text-[#8e8e8e] truncate">
                  <ArtistLinks artist={currentTrack.artist} onArtistClick={onArtistClick} />
                </div>
              </div>
            </div>
          </div>
        )}

        <div>
          <div className="flex items-center justify-between mb-2.5">
            <span className="text-[11px] uppercase tracking-wider text-[#777]">
              Next up ({upcoming.length})
            </span>
            {upcoming.length > 0 && (
              <button
                onClick={clearUpcoming}
                className="text-[11px] text-[#777] hover:text-white transition-colors"
              >
                Clear
              </button>
            )}
          </div>

          {upcoming.length === 0 ? (
            <p className="text-[12px] text-[#666] py-4">Queue is empty.</p>
          ) : (
            <div className="flex flex-col gap-0.5">
              {upcoming.map((track, offset) => {
                const absIndex = currentIndex + 1 + offset;
                return (
                  <div
                    key={`${track.id}-${absIndex}`}
                    data-qi={absIndex}
                    className={`group flex items-center gap-2 p-1.5 rounded hover:bg-white/[0.06] transition-colors ${
                      drag?.from === absIndex ? 'opacity-40' : ''
                    } ${
                      drag && drag.to === absIndex && drag.from !== absIndex
                        ? drag.to > drag.from
                          ? 'shadow-[inset_0_-2px_0_#fff]'
                          : 'shadow-[inset_0_2px_0_#fff]'
                        : ''
                    }`}
                  >
                    <button
                      aria-label={`Drag to reorder ${track.title}`}
                      title="Drag to reorder"
                      className="p-1 -ml-1 text-[#666] hover:text-white cursor-grab active:cursor-grabbing touch-none"
                      onPointerDown={(e) => {
                        e.currentTarget.setPointerCapture(e.pointerId);
                        setDrag({ from: absIndex, to: absIndex });
                      }}
                      onPointerMove={(e) => {
                        if (!drag) return;
                        const row = document
                          .elementFromPoint(e.clientX, e.clientY)
                          ?.closest<HTMLElement>('[data-qi]');
                        if (row) setDrag({ ...drag, to: Number(row.dataset.qi) });
                      }}
                      onPointerUp={() => {
                        if (drag) moveInQueue(drag.from, drag.to);
                        setDrag(null);
                      }}
                      onPointerCancel={() => setDrag(null)}
                      onKeyDown={(e) => {
                        // Keyboard reorder for accessibility.
                        if (e.key === 'ArrowUp' && absIndex > currentIndex + 1) moveInQueue(absIndex, absIndex - 1);
                        if (e.key === 'ArrowDown' && absIndex < queue.length - 1) moveInQueue(absIndex, absIndex + 1);
                      }}
                    >
                      <GripVertical size={14} />
                    </button>
                    <button
                      onClick={() => jumpToQueueIndex(absIndex)}
                      className="flex items-center gap-3 min-w-0 flex-1 text-left"
                    >
                      <CoverArt src={getTrackCoverUrl(track)} alt={track.title} className="w-9 h-9 rounded" />
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-medium text-white truncate">
                          {track.title}
                        </div>
                        <div className="text-[11px] text-[#8e8e8e] truncate">
                          <ArtistLinks artist={track.artist} onArtistClick={onArtistClick} />
                        </div>
                      </div>
                    </button>
                    <button
                      onClick={() => removeFromQueue(absIndex)}
                      title="Remove from queue"
                      className="p-1 text-[#666] hover:text-white md:opacity-0 md:group-hover:opacity-100 transition-opacity"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};
