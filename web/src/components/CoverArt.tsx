import React, { useEffect, useState } from 'react';
import { Disc3, Music2, User } from 'lucide-react';
import { showableCover } from '../lib/covers';

interface CoverArtProps {
  src?: string | null;
  alt: string;
  className?: string;
  variant?: 'track' | 'album' | 'artist';
  iconSize?: number;
}

export const CoverArt: React.FC<CoverArtProps> = ({
  src: given,
  alt,
  className = 'w-10 h-10 rounded',
  variant = 'track',
  iconSize = 18,
}) => {
  const src = showableCover(given);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (src && !failed) {
    return (
      <img
        src={src}
        alt={alt}
        loading="lazy"
        onError={() => setFailed(true)}
        className={`object-cover bg-[#111111] shrink-0 select-none ${className}`}
      />
    );
  }

  const Icon = variant === 'artist' ? User : variant === 'album' ? Disc3 : Music2;

  return (
    <div
      className={`bg-[#111111] border border-white/[0.06] flex items-center justify-center text-white/30 shrink-0 select-none ${className}`}
    >
      <Icon size={iconSize} strokeWidth={1.6} />
    </div>
  );
};
