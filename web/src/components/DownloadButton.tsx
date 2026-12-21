import React, { useEffect } from 'react';
import { ArrowDown } from 'lucide-react';
import { downloadTracks, removeDownloads, setAutoDownload, summarize, useDownloadsVersion } from '../lib/downloads';
import type { Track } from '../types';

/**
 * Spotify-style download toggle for a whole list: outlined arrow when nothing is
 * downloaded, a progress ring while downloading, solid green when everything is saved.
 */
export const DownloadButton: React.FC<{
  tracks: Track[];
  size?: number;
  className?: string;
  label?: boolean;
  /** Keep this list downloaded: songs added later download too. */
  autoKey?: string;
}> = ({
  tracks,
  autoKey,
  size = 30,
  className = '',
  label = false,
}) => {
  useDownloadsVersion();
  const { downloaded, inProgress, eligible } = summarize(tracks);
  const complete = eligible > 0 && downloaded === eligible;
  // Lists fully downloaded before auto-download existed get it too.
  useEffect(() => {
    if (autoKey && complete) setAutoDownload(autoKey, true);
  }, [autoKey, complete]);
  if (eligible === 0) return null;
  const busy = inProgress > 0;
  const on = complete || busy || downloaded > 0;
  const progress = eligible ? downloaded / eligible : 0;

  const onClick = () => {
    if (on && !busy && complete) {
      if (!window.confirm(`Remove ${downloaded} downloaded ${downloaded === 1 ? 'song' : 'songs'} from this device?`)) return;
      if (autoKey) setAutoDownload(autoKey, false);
      void removeDownloads(tracks.map((t) => t.id));
    } else if (busy) {
      if (!window.confirm('Stop downloading and remove these downloads?')) return;
      if (autoKey) setAutoDownload(autoKey, false);
      void removeDownloads(tracks.map((t) => t.id));
    } else {
      if (autoKey) setAutoDownload(autoKey, true);
      void downloadTracks(tracks);
    }
  };

  const r = size / 2 - 2;
  const c = 2 * Math.PI * r;
  const title = complete
    ? 'Downloaded'
    : busy
      ? `Downloading ${downloaded}/${eligible}`
      : downloaded > 0
        ? `Download remaining ${eligible - downloaded}`
        : 'Download';

  return (
    <button
      onClick={onClick}
      title={title}
      aria-label={title}
      className={`inline-flex items-center gap-2 text-[13px] ${complete ? 'text-[#1ed760]' : 'text-[#a7a7a7] hover:text-white'} ${className}`}
    >
      <span className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="absolute inset-0 -rotate-90">
          {complete ? (
            <circle cx={size / 2} cy={size / 2} r={r + 1} fill="#1ed760" />
          ) : (
            <>
              <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth={2} opacity={busy ? 0.3 : 1} />
              {(busy || downloaded > 0) && (
                <circle
                  cx={size / 2}
                  cy={size / 2}
                  r={r}
                  fill="none"
                  stroke="#1ed760"
                  strokeWidth={2}
                  strokeDasharray={c}
                  strokeDashoffset={c * (1 - Math.max(progress, 0.03))}
                  strokeLinecap="round"
                  style={{ transition: 'stroke-dashoffset 0.3s' }}
                />
              )}
            </>
          )}
        </svg>
        <ArrowDown size={size * 0.5} strokeWidth={2.6} className={`relative ${complete ? 'text-black' : ''}`} />
      </span>
      {label && <span>{complete ? 'Downloaded' : busy ? `${downloaded}/${eligible}` : 'Download'}</span>}
    </button>
  );
};
