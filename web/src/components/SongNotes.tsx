import React, { useState } from 'react';
import { MessageSquare, Trash2 } from 'lucide-react';
import { usePlayer, usePlayerProgress } from '../context/PlayerContext';
import { formatTime } from '../lib/format';
import { isDeviceTrack } from '../lib/localFiles';
import { useSongNotes } from '../lib/notes';

/** Notes friends on this server left on the playing song, and a box to add one. */
export const SongNotes: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { currentTrack, seek } = usePlayer();
  const { currentTime } = usePlayerProgress();
  const { notes, add, remove } = useSongNotes(currentTrack);
  const [body, setBody] = useState('');
  // The moment the note is about: taken when you start writing, not when you finish.
  const [atSec, setAtSec] = useState<number | null>(null);
  const [timed, setTimed] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  // Notes go to the server, and on-device files stay on this device, their names included.
  if (!currentTrack || isDeviceTrack(currentTrack)) return null;

  const submit = async () => {
    const text = body.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    try {
      await add(text, timed ? Math.floor(atSec ?? currentTime) : null);
      setBody('');
      setAtSec(null);
    } catch (e) {
      // TypeError = no answer at all: offline, or a server too old to know about notes.
      setError(
        e instanceof TypeError
          ? "Couldn't reach the server. If you're online, it may need updating to support notes."
          : e instanceof Error
            ? e.message
            : 'Could not save the note'
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <section className={className} aria-label="Notes on this song">
      <div className="flex items-center gap-2 mb-2 text-[13px] font-semibold text-white">
        <MessageSquare size={14} />
        Notes {notes.length > 0 && <span className="text-white/50 font-normal">{notes.length}</span>}
      </div>

      <ul className="flex flex-col gap-1.5 max-h-[220px] overflow-y-auto">
        {notes.map((n) => {
          const live = n.at_sec != null && currentTime >= n.at_sec && currentTime < n.at_sec + 8;
          return (
            <li
              key={n.id}
              className={`group rounded-md px-2.5 py-1.5 text-[13px] transition-colors ${live ? 'bg-white/20' : 'bg-white/[0.07]'}`}
            >
              <div className="flex items-center gap-2 text-[11px] text-white/55">
                <span className="font-semibold text-white/80">{n.author || 'You'}</span>
                {n.at_sec != null && (
                  <button onClick={() => seek(n.at_sec!)} className="tabular-nums hover:text-white underline-offset-2 hover:underline">
                    {formatTime(n.at_sec)}
                  </button>
                )}
                {n.mine && (
                  <button
                    onClick={() => void remove(n.id)}
                    aria-label="Delete note"
                    className="ml-auto p-0.5 hover:text-white md:opacity-0 md:group-hover:opacity-100"
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
              <p className="text-white/90 whitespace-pre-wrap break-words">{n.body}</p>
            </li>
          );
        })}
      </ul>

      <form
        className="mt-2"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <textarea
          value={body}
          maxLength={500}
          rows={2}
          placeholder="What do you think about this song?"
          aria-label="Write a note"
          onFocus={() => atSec == null && setAtSec(currentTime)}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void submit();
            }
          }}
          className="w-full resize-none rounded-md bg-black/30 border border-white/15 px-2.5 py-1.5 text-[13px] text-white placeholder:text-white/40 outline-none focus:border-white/40"
        />
        <div className="flex items-center justify-between text-[11px] text-white/60">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={timed} onChange={(e) => setTimed(e.target.checked)} />
            at {formatTime(Math.floor(atSec ?? currentTime))}
          </label>
          <button
            type="submit"
            disabled={!body.trim() || sending}
            className="px-3 py-1 rounded-full bg-white text-black font-semibold disabled:opacity-40"
          >
            Post
          </button>
        </div>
        {error && <p className="text-[11px] text-red-300 mt-1">{error}</p>}
      </form>
    </section>
  );
};

/** Dots on a progress bar where friends left timed notes. */
export const NoteMarkers: React.FC = () => {
  const { currentTrack } = usePlayer();
  const { duration } = usePlayerProgress();
  const { notes } = useSongNotes(currentTrack);
  if (!duration) return null;
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0">
      {notes
        .filter((n) => n.at_sec != null && n.at_sec <= duration)
        .map((n) => (
          <span
            key={n.id}
            className="absolute top-1/2 w-1.5 h-1.5 -mt-[3px] -ml-[3px] rounded-full bg-[#ffd54a]"
            style={{ left: `${(n.at_sec! / duration) * 100}%` }}
          />
        ))}
    </div>
  );
};
