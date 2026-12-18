import React from 'react';

interface ArtistLinksProps {
  artist: string;
  onArtistClick?: (artistName: string) => void;
  className?: string;
}

export const ArtistLinks: React.FC<ArtistLinksProps> = ({
  artist,
  onArtistClick,
  className = '',
}) => {
  if (!artist) return null;
  if (!onArtistClick) {
    return <span className={className}>{artist}</span>;
  }

  // Split collaborations like "Drake, Rihanna" or "Yeat & BNYX®" into individually clickable links
  const parts = artist.split(/(\s*,\s*|\s*&\s*|\s*;\s*)/);

  return (
    <span className={className}>
      {parts.map((part, idx) => {
        if (/^(\s*[,&;]\s*)$/.test(part)) {
          return <span key={idx}>{part}</span>;
        }
        const trimmed = part.trim();
        if (!trimmed) return null;
        return (
          <button
            key={idx}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onArtistClick(trimmed);
            }}
            className="hover:underline hover:text-white transition-colors cursor-pointer"
          >
            {trimmed}
          </button>
        );
      })}
    </span>
  );
};
