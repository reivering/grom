import React, { useEffect, useState } from 'react';
import { api } from '../api';
import type { CreditsResponse, Track } from '../types';

const ROWS: [keyof CreditsResponse, string][] = [
  ['writers', 'Written by'],
  ['composers', 'Composer'],
  ['lyricists', 'Lyricist'],
  ['producers', 'Producer'],
];

/** Songwriting and production credits from MusicBrainz; renders nothing when none are known. */
export const TrackCredits: React.FC<{ track: Track; className?: string; title?: boolean }> = ({
  track,
  className = '',
  title = true,
}) => {
  const [credits, setCredits] = useState<CreditsResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    setCredits(null);
    api
      .getCredits(track)
      .then((c) => !cancelled && setCredits(c))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [track.id]);

  const rows = ROWS.filter(([key]) => credits?.[key]?.length);
  if (rows.length === 0) return null;

  return (
    <div className={className}>
      {title && <div className="text-[16px] font-bold text-white mb-3">Credits</div>}
      <dl className="flex flex-col gap-2.5">
        {rows.map(([key, label]) => (
          <div key={key}>
            <dt className="text-[12px] text-white/55">{label}</dt>
            <dd className="text-[14px] font-semibold text-white/90">{credits![key].join(', ')}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
};
