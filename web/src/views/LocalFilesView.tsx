import React, { useRef, useState } from 'react';
import { ArrowLeft, FolderOpen, HardDrive, Loader2, Play, Plus, Shuffle } from 'lucide-react';
import { openArtistByName } from '../api';
import { TrackList } from '../components/TrackList';
import { usePlayer } from '../context/PlayerContext';
import { addDeviceFiles, removeDeviceTrack, useDeviceTracks } from '../lib/localFiles';
import type { AppView } from '../types';

interface LocalFilesViewProps {
  onNavigate: (view: AppView) => void;
  onBack?: () => void;
}

export const LocalFilesView: React.FC<LocalFilesViewProps> = ({ onNavigate, onBack }) => {
  const { tracks, loading } = useDeviceTracks();
  const { playList, shuffle, toggleShuffle } = usePlayer();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const folderRef = useRef<HTMLInputElement | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setNote(null);
    setProgress({ done: 0, total: files.length });
    const added = await addDeviceFiles(files, (done, total) => setProgress({ done, total }));
    setProgress(null);
    setNote(added ? `Added ${added} ${added === 1 ? 'song' : 'songs'}` : 'No playable audio files found');
    if (fileRef.current) fileRef.current.value = '';
    if (folderRef.current) folderRef.current.value = '';
  };

  return (
    <div className="select-none pb-10">
      <div
        className="px-4 md:px-6 pt-3 md:pt-6 pb-5"
        style={{ background: 'linear-gradient(180deg, #24584b 0%, rgba(18,18,18,0) 100%)' }}
      >
        {onBack && (
          <button onClick={onBack} className="md:hidden -ml-1 mb-3 p-1 text-white" aria-label="Back">
            <ArrowLeft size={24} />
          </button>
        )}
        <div className="flex flex-col md:flex-row md:items-end gap-4 md:gap-6">
          <div className="w-[150px] h-[150px] md:w-40 md:h-40 mx-auto md:mx-0 rounded-md bg-gradient-to-br from-[#3c8f79] to-[#123a30] flex items-center justify-center shadow-[0_8px_40px_rgba(0,0,0,0.5)] shrink-0">
            <HardDrive size={56} className="text-white" />
          </div>
          <div className="min-w-0">
            <div className="hidden md:block text-[11px] uppercase tracking-wider text-white/70 mb-1">Playlist</div>
            <h1 className="text-[26px] md:text-[40px] font-bold tracking-tight text-white leading-tight">
              Local files
            </h1>
            <p className="text-[13px] text-white/70 mt-1">
              {tracks.length} {tracks.length === 1 ? 'song' : 'songs'} · stored on this device only, never uploaded
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 mt-5">
          <button
            onClick={() => fileRef.current?.click()}
            disabled={!!progress}
            className="inline-flex items-center gap-1.5 h-9 px-4 rounded-full bg-white/[0.12] text-white text-[13px] font-semibold active:scale-95 disabled:opacity-50"
          >
            <Plus size={15} strokeWidth={2.4} /> Add files
          </button>
          <button
            onClick={() => folderRef.current?.click()}
            disabled={!!progress}
            className="hidden md:inline-flex items-center gap-1.5 h-9 px-4 rounded-full bg-white/[0.12] text-white text-[13px] font-semibold disabled:opacity-50"
          >
            <FolderOpen size={15} /> Add folder
          </button>
          <div className="flex-1" />
          <button
            onClick={() => (shuffle ? toggleShuffle() : playList(tracks, 0, true))}
            disabled={tracks.length === 0}
            className={`relative p-2 flex justify-center disabled:opacity-30 ${shuffle ? 'text-white' : 'text-white/60'}`}
            aria-label="Shuffle"
            aria-pressed={shuffle}
          >
            <Shuffle size={22} />
            {shuffle && <span className="absolute bottom-0 w-1 h-1 rounded-full bg-white" />}
          </button>
          <button
            onClick={() => playList(tracks, 0, false)}
            disabled={tracks.length === 0}
            className="w-12 h-12 rounded-full bg-white text-black flex items-center justify-center active:scale-95 disabled:opacity-30"
            aria-label="Play"
          >
            <Play size={22} fill="currentColor" className="ml-0.5" />
          </button>
        </div>

        <input
          ref={fileRef}
          type="file"
          accept="audio/*,.mp3,.m4a,.flac,.ogg,.opus,.wav,.aac"
          multiple
          className="hidden"
          onChange={(e) => void handleFiles(e.target.files)}
        />
        <input
          ref={(el) => {
            folderRef.current = el;
            if (el) el.setAttribute('webkitdirectory', '');
          }}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => void handleFiles(e.target.files)}
        />

        {progress && (
          <div className="mt-4 flex items-center gap-2 text-[13px] text-white/80">
            <Loader2 size={15} className="animate-spin" />
            Adding {progress.done}/{progress.total}…
          </div>
        )}
        {note && !progress && <div className="mt-4 text-[13px] text-white/70">{note}</div>}
      </div>

      <div className="px-2 md:px-6">
        {loading ? null : tracks.length === 0 ? (
          <div className="px-2 py-10 text-center">
            <p className="text-[16px] font-bold text-white">Play music saved on this device</p>
            <p className="text-[13px] text-[#a7a7a7] mt-1.5 max-w-sm mx-auto">
              Add MP3, FLAC, M4A, OGG or WAV files. They're kept in this app's storage on this device and are
              never sent to your server.
            </p>
          </div>
        ) : (
          <TrackList
            tracks={tracks}
            showAlbum
            onRemoveTrack={(id) => void removeDeviceTrack(id)}
            onArtistClick={(name) => void openArtistByName(name, onNavigate)}
          />
        )}
      </div>
    </div>
  );
};
