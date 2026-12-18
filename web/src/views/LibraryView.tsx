import React, { useState } from 'react';
import { Heart, Pin, Plus } from 'lucide-react';
import { CoverArt } from '../components/CoverArt';
import { useLibrary } from '../context/LibraryContext';
import type { AppView } from '../types';

interface LibraryViewProps {
  onNavigate: (view: AppView) => void;
  onOpenImportModal: () => void;
}

type Filter = 'playlists' | 'albums' | 'artists';

export const LibraryView: React.FC<LibraryViewProps> = ({ onNavigate, onOpenImportModal }) => {
  const { library } = useLibrary();
  const [filter, setFilter] = useState<Filter>('playlists');

  return (
    <div className="px-4 pt-4 pb-8 select-none">
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-[24px] font-bold tracking-tight text-white">Your Library</h1>
        <button
          onClick={onOpenImportModal}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white text-black text-[12px] font-semibold"
        >
          <Plus size={14} strokeWidth={2.3} />
          <span>Import</span>
        </button>
      </div>

      {/* Filter pills */}
      <div className="flex items-center gap-2 mb-5">
        {(['playlists', 'albums', 'artists'] as Filter[]).map((tab) => (
          <button
            key={tab}
            onClick={() => setFilter(tab)}
            className={`px-3.5 py-1.5 rounded-full text-[12px] font-medium capitalize transition-colors ${
              filter === tab
                ? 'bg-white text-black font-semibold'
                : 'bg-white/[0.08] text-white/80'
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      {/* List */}
      <div className="flex flex-col gap-2">
        {filter === 'playlists' && (
          <>
            <button
              onClick={() => onNavigate({ kind: 'liked' })}
              className="flex items-center gap-3.5 p-2 rounded-lg active:bg-white/[0.08] text-left w-full"
            >
              <div className="w-14 h-14 rounded-md bg-[#141414] border border-white/[0.08] flex items-center justify-center shrink-0">
                <Heart size={22} className="text-white" fill="currentColor" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[15px] font-semibold text-white truncate">Liked Songs</div>
                <div className="text-[12px] text-[#8e8e8e] mt-0.5 flex items-center gap-1">
                  <Pin size={11} className="rotate-45 text-white/70" />
                  <span>
                    Playlist • {library.liked_tracks.length}{' '}
                    {library.liked_tracks.length === 1 ? 'song' : 'songs'}
                  </span>
                </div>
              </div>
            </button>

            {library.playlists.map((pl) => (
              <button
                key={pl.id}
                onClick={() => onNavigate({ kind: 'playlist', id: pl.id })}
                className="flex items-center gap-3.5 p-2 rounded-lg active:bg-white/[0.08] text-left w-full"
              >
                <CoverArt
                  src={pl.cover_url}
                  alt={pl.title}
                  className="w-14 h-14 rounded-md shrink-0"
                  iconSize={22}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-[15px] font-semibold text-white truncate">{pl.title}</div>
                  <div className="text-[12px] text-[#8e8e8e] mt-0.5 truncate flex items-center gap-1">
                    {pl.pinned && <Pin size={11} className="rotate-45 text-white/70 shrink-0" />}
                    <span className="truncate">
                      Playlist • {pl.track_count} {pl.track_count === 1 ? 'song' : 'songs'}
                    </span>
                  </div>
                </div>
              </button>
            ))}
          </>
        )}

        {filter === 'albums' && (
          <>
            {library.saved_albums.length === 0 ? (
              <p className="text-[13px] text-[#777] py-8 text-center">No saved albums yet.</p>
            ) : (
              library.saved_albums.map((alb) => (
                <button
                  key={alb.id}
                  onClick={() => onNavigate({ kind: 'album', id: alb.id, source: alb.source })}
                  className="flex items-center gap-3.5 p-2 rounded-lg active:bg-white/[0.08] text-left w-full"
                >
                  <CoverArt
                    src={alb.cover_url}
                    alt={alb.title}
                    variant="album"
                    className="w-14 h-14 rounded-md shrink-0"
                    iconSize={22}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-[15px] font-semibold text-white truncate">{alb.title}</div>
                    <div className="text-[12px] text-[#8e8e8e] mt-0.5 truncate">
                      Album • {alb.artist}
                    </div>
                  </div>
                </button>
              ))
            )}
          </>
        )}

        {filter === 'artists' && (
          <>
            {library.saved_artists.length === 0 ? (
              <p className="text-[13px] text-[#777] py-8 text-center">No followed artists yet.</p>
            ) : (
              library.saved_artists.map((art) => (
                <button
                  key={art.id}
                  onClick={() => onNavigate({ kind: 'artist', id: art.id, source: art.source })}
                  className="flex items-center gap-3.5 p-2 rounded-lg active:bg-white/[0.08] text-left w-full"
                >
                  <CoverArt
                    src={art.image_url}
                    alt={art.name}
                    variant="artist"
                    className="w-14 h-14 rounded-full shrink-0"
                    iconSize={22}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-[15px] font-semibold text-white truncate">{art.name}</div>
                    <div className="text-[12px] text-[#8e8e8e] mt-0.5">Artist</div>
                  </div>
                </button>
              ))
            )}
          </>
        )}
      </div>
    </div>
  );
};
