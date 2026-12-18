import React, { useRef, useState } from 'react';
import { FileSpreadsheet, Heart, Link2, ListMusic, Loader2, Plus, Trash2, Upload, X } from 'lucide-react';
import { useLibrary } from '../context/LibraryContext';
import { parseMusicCsv, type ParsedCsvFile } from '../lib/csv';

interface ImportModalProps {
  open: boolean;
  onClose: () => void;
  onCreatedPlaylist: (id: string) => void;
  onImportedLiked?: () => void;
}

interface StagedCsv extends ParsedCsvFile {
  id: string;
  title: string;
  target: 'liked' | 'playlist';
}

export const ImportModal: React.FC<ImportModalProps> = ({
  open,
  onClose,
  onCreatedPlaylist,
  onImportedLiked,
}) => {
  const { importFromUrl, createPlaylist, importCsvFiles } = useLibrary();
  const [tab, setTab] = useState<'url' | 'csv' | 'create'>('url');
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [csvFiles, setCsvFiles] = useState<StagedCsv[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  if (!open) return null;

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setError(null);
    const staged: StagedCsv[] = [];
    const errors: string[] = [];

    for (const file of Array.from(fileList)) {
      try {
        const text = await file.text();
        const parsed = parseMusicCsv(file.name, text);
        staged.push({
          ...parsed,
          id: `${file.name}-${Date.now()}-${Math.random()}`,
          title: parsed.suggestedTitle,
          target: parsed.looksLikeLikedSongs ? 'liked' : 'playlist',
        });
      } catch (err) {
        errors.push(err instanceof Error ? err.message : `Failed to parse ${file.name}`);
      }
    }

    if (staged.length > 0) {
      setCsvFiles((prev) => [...prev, ...staged]);
    }
    if (errors.length > 0) {
      setError(errors.join(' '));
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (tab === 'url') {
        if (!url.trim()) {
          setError('Paste a Spotify or YouTube URL.');
          setBusy(false);
          return;
        }
        const created = await importFromUrl(url.trim());
        setUrl('');
        onClose();
        onCreatedPlaylist(created.id);
      } else if (tab === 'csv') {
        if (csvFiles.length === 0) {
          setError('Select one or more .csv files first.');
          setBusy(false);
          return;
        }
        const result = await importCsvFiles(
          csvFiles.map((f) => ({
            title: f.title,
            target: f.target,
            items: f.items,
          }))
        );
        setCsvFiles([]);
        onClose();
        if (result.lastPlaylistId) {
          onCreatedPlaylist(result.lastPlaylistId);
        } else if (result.importedLiked && onImportedLiked) {
          onImportedLiked();
        }
      } else {
        if (!title.trim()) {
          setError('Enter a playlist name.');
          setBusy(false);
          return;
        }
        const created = await createPlaylist(title.trim(), description.trim() || undefined);
        setTitle('');
        setDescription('');
        onClose();
        onCreatedPlaylist(created.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const totalCsvTracks = csvFiles.reduce((acc, f) => acc + f.items.length, 0);

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 bg-black/80 backdrop-blur-xs flex items-center justify-center z-50 p-4 select-none"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg bg-[#080808] border border-white/15 rounded-lg p-6 shadow-2xl"
      >
        {/* Header tabs */}
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-2.5">
            {(
              [
                ['url', 'Import URL'],
                ['csv', 'Import CSV'],
                ['create', 'New Playlist'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setTab(key);
                  setError(null);
                }}
                className={`text-[13px] transition-colors ${
                  tab === key
                    ? 'bg-white text-black font-semibold px-3.5 py-1 rounded-full'
                    : 'text-[#8e8e8e] hover:text-white font-medium px-2 py-1'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            onClick={onClose}
            className="p-1 text-[#8e8e8e] hover:text-white transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {tab === 'url' && (
            <div>
              <label className="block text-[12px] text-[#8e8e8e] mb-2">
                Spotify or YouTube / YouTube Music playlist, album, or track URL
              </label>
              <div className="flex items-center gap-2 bg-black border border-white/15 focus-within:border-white/45 rounded-md px-3 py-2.5">
                <Link2 size={15} className="text-[#777] shrink-0" />
                <input
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://open.spotify.com/playlist/..."
                  autoFocus
                  className="w-full bg-transparent text-[13px] text-white placeholder-[#555] focus:outline-none"
                />
              </div>
            </div>
          )}

          {tab === 'csv' && (
            <div className="flex flex-col gap-3">
              <div
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  handleFilesSelected(e.dataTransfer.files);
                }}
                className={`border border-dashed rounded-md px-4 py-7 flex flex-col items-center justify-center gap-2 cursor-pointer transition-colors ${
                  dragActive
                    ? 'border-white bg-white/[0.06]'
                    : 'border-white/20 hover:border-white/45 bg-black'
                }`}
              >
                <Upload size={20} className="text-white/70" strokeWidth={1.7} />
                <div className="text-[13px] text-white font-medium">
                  Drop Exportify / Spotify CSV files here, or click to browse
                </div>
                <div className="text-[11px] text-[#777]">
                  Supports multiple .csv files at once (e.g. Liked_Songs.csv &amp; playlists)
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,text/csv"
                  multiple
                  onChange={(e) => handleFilesSelected(e.target.files)}
                  className="hidden"
                />
              </div>

              {csvFiles.length > 0 && (
                <div className="max-h-56 overflow-y-auto flex flex-col gap-2 pr-1">
                  {csvFiles.map((file) => (
                    <div
                      key={file.id}
                      className="bg-black border border-white/12 rounded-md p-2.5 flex flex-col gap-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <FileSpreadsheet size={15} className="text-white/60 shrink-0" />
                          <span className="text-[12px] text-white/80 truncate">{file.fileName}</span>
                          <span className="text-[11px] text-[#777] shrink-0">
                            &bull; {file.items.length} {file.items.length === 1 ? 'track' : 'tracks'}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setCsvFiles((prev) => prev.filter((f) => f.id !== file.id))
                          }
                          className="p-1 text-[#777] hover:text-white transition-colors"
                          title="Remove file"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>

                      <div className="flex items-center gap-2">
                        <div className="flex items-center bg-[#0e0e0e] border border-white/12 rounded-full p-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              setCsvFiles((prev) =>
                                prev.map((f) => (f.id === file.id ? { ...f, target: 'liked' } : f))
                              )
                            }
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] transition-colors ${
                              file.target === 'liked'
                                ? 'bg-white text-black font-semibold'
                                : 'text-[#8e8e8e] hover:text-white'
                            }`}
                          >
                            <Heart size={10} fill={file.target === 'liked' ? 'currentColor' : 'none'} />
                            <span>Liked Songs</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setCsvFiles((prev) =>
                                prev.map((f) =>
                                  f.id === file.id ? { ...f, target: 'playlist' } : f
                                )
                              )
                            }
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] transition-colors ${
                              file.target === 'playlist'
                                ? 'bg-white text-black font-semibold'
                                : 'text-[#8e8e8e] hover:text-white'
                            }`}
                          >
                            <ListMusic size={10} />
                            <span>Playlist</span>
                          </button>
                        </div>

                        {file.target === 'playlist' && (
                          <input
                            type="text"
                            value={file.title}
                            onChange={(e) =>
                              setCsvFiles((prev) =>
                                prev.map((f) =>
                                  f.id === file.id ? { ...f, title: e.target.value } : f
                                )
                              )
                            }
                            placeholder="Playlist name"
                            className="flex-1 min-w-0 bg-transparent border-b border-white/15 focus:border-white/50 text-[12px] text-white py-0.5 focus:outline-none"
                          />
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'create' && (
            <>
              <div>
                <label className="block text-[12px] text-[#8e8e8e] mb-1.5">Name</label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Late Night Drive"
                  autoFocus
                  className="w-full bg-black border border-white/15 focus:border-white/45 rounded-md px-3 py-2 text-[13px] text-white placeholder-[#555] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[12px] text-[#8e8e8e] mb-1.5">
                  Description (optional)
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Optional note"
                  className="w-full bg-black border border-white/15 focus:border-white/45 rounded-md px-3 py-2 text-[13px] text-white placeholder-[#555] focus:outline-none"
                />
              </div>
            </>
          )}

          {error && (
            <div className="text-[12px] text-white/85 bg-white/[0.06] px-3 py-2 rounded">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-[13px] text-[#8e8e8e] hover:text-white transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || (tab === 'csv' && csvFiles.length === 0)}
              className="inline-flex items-center gap-2 bg-white text-black text-[13px] font-semibold px-5 py-2 rounded-full hover:opacity-90 disabled:opacity-40 transition-opacity"
            >
              {busy ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  <span>{tab === 'create' ? 'Creating…' : 'Importing…'}</span>
                </>
              ) : (
                <>
                  <Plus size={14} strokeWidth={2.2} />
                  <span>
                    {tab === 'create'
                      ? 'Create'
                      : tab === 'csv' && totalCsvTracks > 0
                        ? `Import ${totalCsvTracks} tracks`
                        : 'Import'}
                  </span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
