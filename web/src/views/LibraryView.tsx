import React, { useState } from 'react';
import { ArrowDownCircle, HardDrive, Heart, Pin, Plus } from 'lucide-react';
import { CoverArt } from '../components/CoverArt';
import { Avatar } from '../components/ProfileSheet';
import { useDeviceTracks } from '../lib/localFiles';
import { useDownloadedTracks } from '../lib/downloads';
import { useLibrary } from '../context/LibraryContext';
import type { AppView } from '../types';

interface LibraryViewProps {
  onNavigate: (view: AppView) => void;
  onOpenImportModal: () => void;
  onOpenProfile?: () => void;
}

type Filter = 'playlists' | 'albums' | 'artists';

export const LibraryView: React.FC<LibraryViewProps> = ({ onNavigate, onOpenImportModal, onOpenProfile }) => {
  const { library } = useLibrary();
  const { tracks: deviceTracks } = useDeviceTracks();
  const { tracks: downloaded } = useDownloadedTracks();
  const [filter, setFilter] = useState<Filter>('playlists');

  return (
    <div className="px-4 pb-8 select-none">
      <div className="sticky top-0 z-10 -mx-4 px-4 pt-3 pb-3 bg-[#121212] md:bg-black">
        <div className="flex items-center gap-3 mb-3.5">
          <Avatar onClick={onOpenProfile} />
          <h1 className="flex-1 text-[22px] font-bold tracking-tight text-white">Your Library</h1>
          <button
            onClick={onOpenImportModal}
            className="w-10 h-10 -mr-2 flex items-center justify-center text-white"
            aria-label="Import or create"
          >
            <Plus size={26} strokeWidth={1.8} />
          </button>
        </div>

        {/* Filter chips */}
        <div className="flex items-center gap-2">
          {(['playlists', 'albums', 'artists'] as Filter[]).map((tab) => (
            <button
              key={tab}
              onClick={() => setFilter(tab)}
              className={`h-8 px-4 rounded-full text-[13px] capitalize transition-colors ${
                filter === tab ? 'bg-white text-black font-semibold' : 'bg-white/[0.1] text-white'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {/* List */}
      <div className="flex flex-col gap-1 -mx-2">
        {filter === 'playlists' && (
          <>
            <button
              onClick={() => onNavigate({ kind: 'liked' })}
              className="flex items-center gap-3.5 p-2 rounded-lg active:bg-white/[0.08] text-left w-full"
            >
              <div className="w-16 h-16 rounded bg-gradient-to-br from-[#4a2fd6] to-[#9fd4d0] flex items-center justify-center shrink-0">
                <Heart size={24} className="text-white" fill="currentColor" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[16px] font-semibold text-white truncate">Liked Songs</div>
                <div className="text-[13px] text-[#a7a7a7] mt-0.5 flex items-center gap-1">
                  <Pin size={11} className="rotate-45 text-white/70" />
                  <span>
                    Playlist • {library.liked_tracks.length}{' '}
                    {library.liked_tracks.length === 1 ? 'song' : 'songs'}
                  </span>
                </div>
              </div>
            </button>

            {downloaded.length > 0 && (
              <button
                onClick={() => onNavigate({ kind: 'downloads' })}
                className="flex items-center gap-3.5 p-2 rounded-lg active:bg-white/[0.08] text-left w-full"
              >
                <div className="w-16 h-16 rounded bg-gradient-to-br from-[#1ed760] to-[#0b3d22] flex items-center justify-center shrink-0">
                  <ArrowDownCircle size={26} className="text-white" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[16px] font-semibold text-white truncate">Downloaded</div>
                  <div className="text-[13px] text-[#a7a7a7] mt-0.5 truncate">
                    Offline • {downloaded.length} {downloaded.length === 1 ? 'song' : 'songs'}
                  </div>
                </div>
              </button>
            )}

            <button
              onClick={() => onNavigate({ kind: 'local' })}
              className="flex items-center gap-3.5 p-2 rounded-lg active:bg-white/[0.08] text-left w-full"
            >
              <div className="w-16 h-16 rounded bg-gradient-to-br from-[#3c8f79] to-[#123a30] flex items-center justify-center shrink-0">
                <HardDrive size={24} className="text-white" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[16px] font-semibold text-white truncate">Local files</div>
                <div className="text-[13px] text-[#a7a7a7] mt-0.5 truncate">
                  On this device • {deviceTracks.length} {deviceTracks.length === 1 ? 'song' : 'songs'}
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
                  className="w-16 h-16 rounded shrink-0"
                  iconSize={22}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-[16px] font-semibold text-white truncate">{pl.title}</div>
                  <div className="text-[13px] text-[#a7a7a7] mt-0.5 truncate flex items-center gap-1">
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
                    className="w-16 h-16 rounded shrink-0"
                    iconSize={22}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-[16px] font-semibold text-white truncate">{alb.title}</div>
                    <div className="text-[13px] text-[#a7a7a7] mt-0.5 truncate">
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
                    className="w-16 h-16 rounded-full shrink-0"
                    iconSize={22}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-[16px] font-semibold text-white truncate">{art.name}</div>
                    <div className="text-[13px] text-[#a7a7a7] mt-0.5">Artist</div>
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
