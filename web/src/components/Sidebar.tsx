import React, { useCallback, useMemo, useState } from 'react';
import {
  ArrowDownCircle,
  ChevronDown,
  Heart,
  Home,
  LayoutGrid,
  Library,
  List,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  Plus,
  Search,
  X, HardDrive,
  CircleMinus,
  ExternalLink,
  Link,
  Play,
  PinOff,
  Radio,
  Shuffle,
} from 'lucide-react';
import { api } from '../api';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useDownloadedTracks } from '../lib/downloads';
import type { AppView, PlaylistSummary, SavedAlbum, SavedArtist, Track } from '../types';
import { ContextMenu, type MenuItem, type MenuState } from './ContextMenu';
import { CoverArt } from './CoverArt';

interface SidebarProps {
  view: AppView;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onNavigate: (view: AppView) => void;
  onOpenImportModal: () => void;
}

type LibraryFilter = 'playlists' | 'albums' | 'artists';
type SortMode = 'recent' | 'alpha';

/** Copies text; falls back to execCommand where the Clipboard API isn't allowed (desktop app's grom:// page). */
function copyText(text: string) {
  navigator.clipboard?.writeText(text).catch(() => fallbackCopy(text)) ?? fallbackCopy(text);
}
function fallbackCopy(text: string) {
  const el = document.createElement('textarea');
  el.value = text;
  document.body.appendChild(el);
  el.select();
  document.execCommand('copy');
  el.remove();
}

export const Sidebar: React.FC<SidebarProps> = ({
  view,
  collapsed,
  onToggleCollapse,
  onNavigate,
  onOpenImportModal,
}) => {
  const { library, deletePlaylist, togglePinPlaylist, toggleSaveAlbum, toggleSaveArtist } = useLibrary();
  const { playList, startRadio } = usePlayer();
  const { tracks: downloaded } = useDownloadedTracks();
  const [menu, setMenu] = useState<MenuState | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  type MenuTarget =
    | { kind: 'liked' }
    | { kind: 'playlist'; item: PlaylistSummary }
    | { kind: 'album'; item: SavedAlbum }
    | { kind: 'artist'; item: SavedArtist };

  const tracksOf = async (t: MenuTarget): Promise<Track[]> => {
    if (t.kind === 'liked') return library.liked_tracks;
    if (t.kind === 'playlist') return (await api.getPlaylist(t.item.id)).tracks;
    if (t.kind === 'album') return (await api.getDeezerAlbum(t.item.id)).tracks;
    return (await api.getDeezerArtist(t.item.id)).tracks;
  };
  const withTracks = (t: MenuTarget, use: (tracks: Track[]) => void) => () =>
    void tracksOf(t)
      .then((tracks) => tracks.length > 0 && use(tracks))
      .catch(() => {});

  const openMenu = (e: React.MouseEvent, t: MenuTarget) => {
    e.preventDefault();
    const radioLabel =
      t.kind === 'artist' ? 'Go to artist radio' : t.kind === 'album' ? 'Go to album radio' : 'Go to playlist radio';
    const items: MenuItem[] = [
      { label: 'Play', icon: Play, onSelect: withTracks(t, (tr) => playList(tr, 0)) },
      { label: 'Shuffle play', icon: Shuffle, onSelect: withTracks(t, (tr) => playList(tr, 0, true)) },
    ];
    const name = t.kind === 'liked' ? '' : 'title' in t.item ? t.item.title : t.item.name;
    if (t.kind === 'playlist') {
      items.push({
        label: 'Remove from Your Library',
        icon: CircleMinus,
        onSelect: () => window.confirm(`Remove "${name}" from your library?`) && void deletePlaylist(t.item.id),
      });
    } else if (t.kind === 'album') {
      items.push({ label: 'Remove from Your Library', icon: CircleMinus, onSelect: () => void toggleSaveAlbum(t.item) });
    } else if (t.kind === 'artist') {
      items.push({ label: 'Unfollow', icon: CircleMinus, onSelect: () => void toggleSaveArtist(t.item) });
    }
    items.push('divider', { label: radioLabel, icon: Radio, onSelect: withTracks(t, (tr) => startRadio(tr, t.kind === 'liked' ? 'liked' : `${t.kind}:${t.item.id}`)) });
    const link = t.kind === 'playlist' || t.kind === 'album' ? t.item.external_url : null;
    if (link?.startsWith('https://')) {
      items.push({ label: 'Copy link', icon: Link, onSelect: () => copyText(link) });
      const service = link.includes('spotify.com') ? 'Spotify' : link.includes('deezer.com') ? 'Deezer' : link.includes('youtube.com') ? 'YouTube' : 'browser';
      items.push({ label: `Open in ${service}`, icon: ExternalLink, onSelect: () => window.open(link, '_blank', 'noopener') });
    }
    if (t.kind === 'playlist') {
      items.push({
        label: t.item.pinned ? 'Unpin' : 'Pin to top',
        icon: t.item.pinned ? PinOff : Pin,
        onSelect: () => void togglePinPlaylist(t.item.id),
      });
    }
    setMenu({ x: e.clientX, y: e.clientY, items });
  };
  // A <span>, not a <button>: it sits inside the row's button.
  const playOverlay = (get: () => Promise<Track[]>, round = false) => (
    <span
      role="button"
      aria-label="Play"
      onClick={(e) => {
        e.stopPropagation();
        void get().then((tr) => tr.length > 0 && playList(tr, 0)).catch(() => {});
      }}
      className={`absolute inset-0 flex items-center justify-center bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity ${round ? 'rounded-full' : 'rounded'}`}
    >
      <Play size={16} fill="currentColor" className="text-white" />
    </span>
  );
  const [filter, setFilter] = useState<LibraryFilter>('playlists');
  const [sortMode, setSortMode] = useState<SortMode>('recent');
  const [gridMode, setGridMode] = useState(false);
  const [showFilterInput, setShowFilterInput] = useState(false);
  const [query, setQuery] = useState('');

  const q = query.trim().toLowerCase();

  const playlists = useMemo(() => {
    let items = [...library.playlists];
    if (q) items = items.filter((p) => p.title.toLowerCase().includes(q));
    if (sortMode === 'alpha') {
      items.sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.title.localeCompare(b.title));
    }
    return items;
  }, [library.playlists, q, sortMode]);

  const albums = useMemo(() => {
    let items = [...library.saved_albums];
    if (q) {
      items = items.filter(
        (a) => a.title.toLowerCase().includes(q) || a.artist.toLowerCase().includes(q)
      );
    }
    if (sortMode === 'alpha') items.sort((a, b) => a.title.localeCompare(b.title));
    return items;
  }, [library.saved_albums, q, sortMode]);

  const artists = useMemo(() => {
    let items = [...library.saved_artists];
    if (q) items = items.filter((a) => a.name.toLowerCase().includes(q));
    if (sortMode === 'alpha') items.sort((a, b) => a.name.localeCompare(b.name));
    return items;
  }, [library.saved_artists, q, sortMode]);

  if (collapsed) {
    return (
      <aside className="hidden md:flex w-[72px] shrink-0 h-full bg-black flex-col items-center py-3 select-none border-r border-white/[0.08]">
        {menu && <ContextMenu menu={menu} onClose={closeMenu} />}
        <div className="flex flex-col items-center gap-3 w-full px-2">
          <button
            onClick={() => onNavigate({ kind: 'home' })}
            title="Home"
            className={`w-10 h-10 rounded-md flex items-center justify-center transition-colors ${
              view.kind === 'home' ? 'text-white' : 'text-[#8e8e8e] hover:text-white'
            }`}
          >
            <Home size={20} strokeWidth={view.kind === 'home' ? 2.2 : 1.7} />
          </button>
          <button
            onClick={() => onNavigate({ kind: 'search' })}
            title="Search"
            className={`w-10 h-10 rounded-md flex items-center justify-center transition-colors ${
              view.kind === 'search' ? 'text-white' : 'text-[#8e8e8e] hover:text-white'
            }`}
          >
            <Search size={20} strokeWidth={view.kind === 'search' ? 2.2 : 1.7} />
          </button>
        </div>

        <div className="w-8 h-px bg-white/[0.12] my-3" />

        <button
          onClick={onToggleCollapse}
          title="Expand Library"
          className="w-10 h-10 rounded-md flex items-center justify-center text-[#8e8e8e] hover:text-white transition-colors mb-2"
        >
          <PanelLeftOpen size={18} strokeWidth={1.7} />
        </button>

        <div className="flex-1 w-full overflow-y-auto flex flex-col items-center gap-2.5 py-1">
          <button
            onClick={() => onNavigate({ kind: 'liked' })}
                onContextMenu={(e) => openMenu(e, { kind: 'liked' })}
            title={`Liked Songs (${library.liked_tracks.length})`}
            className={`group relative w-10 h-10 rounded flex items-center justify-center bg-[#141414] border transition-colors ${
              view.kind === 'liked' ? 'border-white/50 text-white' : 'border-white/[0.08] text-white/80 hover:border-white/25'
            }`}
          >
            <Heart size={16} fill="currentColor" />
            {playOverlay(() => tracksOf({ kind: 'liked' }))}
          </button>
          {library.playlists.map((pl) => (
            <button
              key={pl.id}
              onClick={() => onNavigate({ kind: 'playlist', id: pl.id })}
                  onContextMenu={(e) => openMenu(e, { kind: 'playlist', item: pl })}
              title={pl.title}
              className={`group relative rounded overflow-hidden ring-1 transition-all ${
                view.kind === 'playlist' && view.id === pl.id
                  ? 'ring-white'
                  : 'ring-transparent hover:ring-white/30'
              }`}
            >
              <CoverArt src={pl.cover_url} alt={pl.title} className="w-10 h-10 rounded" />
              {playOverlay(() => tracksOf({ kind: 'playlist', item: pl }))}
            </button>
          ))}
        </div>
      </aside>
    );
  }

  return (
    <aside className="hidden md:flex w-[248px] shrink-0 h-full bg-black flex-col select-none pr-2 pl-4 pt-3">
      {menu && <ContextMenu menu={menu} onClose={closeMenu} />}
      {/* Top primary navigation */}
      <nav className="flex flex-col gap-1 pb-3">
        <button
          onClick={() => onNavigate({ kind: 'home' })}
          className={`flex items-center gap-3.5 py-2 text-[14px] transition-colors text-left ${
            view.kind === 'home'
              ? 'text-white font-semibold'
              : 'text-[#8e8e8e] hover:text-white font-medium'
          }`}
        >
          <Home size={19} strokeWidth={view.kind === 'home' ? 2.2 : 1.7} />
          <span>Home</span>
        </button>
        <button
          onClick={() => onNavigate({ kind: 'search' })}
          className={`flex items-center gap-3.5 py-2 text-[14px] transition-colors text-left ${
            view.kind === 'search'
              ? 'text-white font-semibold'
              : 'text-[#8e8e8e] hover:text-white font-medium'
          }`}
        >
          <Search size={19} strokeWidth={view.kind === 'search' ? 2.2 : 1.7} />
          <span>Search</span>
        </button>
      </nav>

      {/* Hairline divider matching screenshot */}
      <div className="h-px bg-white/[0.12] mr-2 mb-3" />

      {/* Library header */}
      <div className="flex items-center justify-between pr-2 mb-3">
        <div className="flex items-center gap-2.5 text-white text-[14px] font-semibold">
          <Library size={18} strokeWidth={1.8} />
          <span>Library</span>
        </div>
        <div className="flex items-center gap-2 text-[#8e8e8e]">
          <button
            onClick={() => {
              setShowFilterInput((v) => !v);
              if (showFilterInput) setQuery('');
            }}
            title="Filter library"
            className={`p-1 rounded hover:text-white transition-colors ${showFilterInput ? 'text-white' : ''}`}
          >
            <Search size={15} strokeWidth={1.8} />
          </button>
          <button
            onClick={onOpenImportModal}
            title="Create or import playlist"
            className="p-1 rounded hover:text-white transition-colors"
          >
            <Plus size={16} strokeWidth={1.9} />
          </button>
          <button
            onClick={() => setGridMode((g) => !g)}
            title={gridMode ? 'List view' : 'Grid view'}
            className={`p-1 rounded hover:text-white transition-colors ${gridMode ? 'text-white' : ''}`}
          >
            {gridMode ? <List size={15} strokeWidth={1.8} /> : <LayoutGrid size={15} strokeWidth={1.8} />}
          </button>
          <button
            onClick={onToggleCollapse}
            title="Collapse sidebar"
            className="p-1 rounded hover:text-white transition-colors"
          >
            <PanelLeftClose size={15} strokeWidth={1.8} />
          </button>
        </div>
      </div>

      {/* Inline library filter input */}
      {showFilterInput && (
        <div className="flex items-center gap-2 mr-2 mb-2.5 pb-1.5 border-b border-white/15">
          <Search size={13} className="text-[#8e8e8e] shrink-0" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter in Library"
            autoFocus
            className="w-full bg-transparent text-[12px] text-white placeholder-[#666] focus:outline-none"
          />
          {query && (
            <button onClick={() => setQuery('')} className="text-[#8e8e8e] hover:text-white">
              <X size={13} />
            </button>
          )}
        </div>
      )}

      {/* Filter pills — exact screenshot style: pure white pill when active, plain muted text when inactive */}
      <div className="flex items-center gap-3.5 mb-3 pr-2">
        {(['playlists', 'albums', 'artists'] as LibraryFilter[]).map((tab) => {
          const active = filter === tab;
          const label = tab.charAt(0).toUpperCase() + tab.slice(1);
          return (
            <button
              key={tab}
              onClick={() => setFilter(tab)}
              className={`text-[12px] transition-colors ${
                active
                  ? 'bg-white text-black font-semibold px-3 py-1 rounded-full'
                  : 'text-[#a3a3a3] hover:text-white font-medium py-1'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {/* Sort row */}
      <div className="flex items-center justify-between pr-2 mb-2.5 text-[12px] text-[#8e8e8e]">
        <button
          onClick={() => setSortMode((s) => (s === 'recent' ? 'alpha' : 'recent'))}
          className="flex items-center gap-1 hover:text-white transition-colors"
        >
          <ChevronDown size={13} />
          <span>{sortMode === 'recent' ? 'Recently added' : 'Alphabetical'}</span>
        </button>
      </div>

      {/* Scrollable Library items */}
      <div className="flex-1 overflow-y-auto pr-1 pb-4">
        {filter === 'playlists' && (
          <div className={gridMode ? 'grid grid-cols-2 gap-2.5 pr-1' : 'flex flex-col gap-0.5'}>
            {/* Pinned Liked Songs */}
            {(!q || 'liked songs'.includes(q)) && (
              <button
                onClick={() => onNavigate({ kind: 'liked' })}
                onContextMenu={(e) => openMenu(e, { kind: 'liked' })}
                className={
                  gridMode
                    ? `group flex flex-col gap-1.5 p-1.5 rounded text-left transition-colors ${
                        view.kind === 'liked' ? 'bg-white/[0.08]' : 'hover:bg-white/[0.05]'
                      }`
                    : `group flex items-center gap-3 px-1.5 py-1.5 rounded text-left transition-colors ${
                        view.kind === 'liked' ? 'bg-white/[0.08]' : 'hover:bg-white/[0.05]'
                      }`
                }
              >
                <div
                  className={`${
                    gridMode ? 'w-full aspect-square' : 'w-10 h-10'
                  } relative rounded bg-[#151515] border border-white/[0.08] flex items-center justify-center shrink-0`}
                >
                  <Heart size={gridMode ? 24 : 16} className="text-white" fill="currentColor" />
                  {playOverlay(() => tracksOf({ kind: 'liked' }))}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-white truncate">Liked Songs</div>
                  <div className="text-[11px] text-[#8e8e8e] truncate">
                    Playlist &bull; {library.liked_tracks.length}{' '}
                    {library.liked_tracks.length === 1 ? 'song' : 'songs'}
                  </div>
                </div>
                {!gridMode && <Pin size={12} className="text-[#666] shrink-0 rotate-45" />}
              </button>
            )}

            {/* Downloaded for offline */}
            {downloaded.length > 0 && (!q || 'downloaded'.includes(q)) && (
              <button
                onClick={() => onNavigate({ kind: 'downloads' })}
                className={
                  gridMode
                    ? `group flex flex-col gap-1.5 p-1.5 rounded text-left transition-colors ${
                        view.kind === 'downloads' ? 'bg-white/[0.08]' : 'hover:bg-white/[0.05]'
                      }`
                    : `group flex items-center gap-3 px-1.5 py-1.5 rounded text-left transition-colors ${
                        view.kind === 'downloads' ? 'bg-white/[0.08]' : 'hover:bg-white/[0.05]'
                      }`
                }
              >
                <div
                  className={`${
                    gridMode ? 'w-full aspect-square' : 'w-10 h-10'
                  } relative rounded bg-gradient-to-br from-[#1ed760] to-[#0b3d22] flex items-center justify-center shrink-0`}
                >
                  <ArrowDownCircle size={gridMode ? 24 : 16} className="text-white" />
                  {playOverlay(async () => downloaded)}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-white truncate">Downloaded</div>
                  <div className="text-[11px] text-[#8e8e8e] truncate">
                    Offline &bull; {downloaded.length} {downloaded.length === 1 ? 'song' : 'songs'}
                  </div>
                </div>
              </button>
            )}

            {/* On-device local files (never uploaded) */}
            {(!q || 'local files'.includes(q)) && (
              <button
                onClick={() => onNavigate({ kind: 'local' })}
                className={
                  gridMode
                    ? `group flex flex-col gap-1.5 p-1.5 rounded text-left transition-colors ${
                        view.kind === 'local' ? 'bg-white/[0.08]' : 'hover:bg-white/[0.05]'
                      }`
                    : `group flex items-center gap-3 px-1.5 py-1.5 rounded text-left transition-colors ${
                        view.kind === 'local' ? 'bg-white/[0.08]' : 'hover:bg-white/[0.05]'
                      }`
                }
              >
                <div
                  className={`${
                    gridMode ? 'w-full aspect-square' : 'w-10 h-10'
                  } rounded bg-gradient-to-br from-[#2f6f5e] to-[#123a30] flex items-center justify-center shrink-0`}
                >
                  <HardDrive size={gridMode ? 24 : 16} className="text-white" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-white truncate">Local files</div>
                  <div className="text-[11px] text-[#8e8e8e] truncate">On this device only</div>
                </div>
              </button>
            )}

            {/* User & imported playlists */}
            {playlists.map((pl) => {
              const active = view.kind === 'playlist' && view.id === pl.id;
              return (
                <button
                  key={pl.id}
                  onClick={() => onNavigate({ kind: 'playlist', id: pl.id })}
                  onContextMenu={(e) => openMenu(e, { kind: 'playlist', item: pl })}
                  className={
                    gridMode
                      ? `group flex flex-col gap-1.5 p-1.5 rounded text-left transition-colors ${
                          active ? 'bg-white/[0.08]' : 'hover:bg-white/[0.05]'
                        }`
                      : `group flex items-center gap-3 px-1.5 py-1.5 rounded text-left transition-colors ${
                          active ? 'bg-white/[0.08]' : 'hover:bg-white/[0.05]'
                        }`
                  }
                >
                  <div className={`relative shrink-0 ${gridMode ? 'w-full' : ''}`}>
                    <CoverArt
                      src={pl.cover_url}
                      alt={pl.title}
                      className={gridMode ? 'w-full aspect-square rounded' : 'w-10 h-10 rounded'}
                    />
                    {playOverlay(() => tracksOf({ kind: 'playlist', item: pl }))}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-white truncate">{pl.title}</div>
                    <div className="text-[11px] text-[#8e8e8e] truncate">
                      Playlist &bull; {pl.subtitle || `${pl.track_count} songs`}
                    </div>
                  </div>
                  {!gridMode && pl.pinned && (
                    <Pin size={12} className="text-[#666] shrink-0 rotate-45" />
                  )}
                </button>
              );
            })}

            {playlists.length === 0 && !q && (
              <button
                onClick={onOpenImportModal}
                className="mt-3 mx-1.5 py-2.5 px-3 rounded border border-dashed border-white/15 hover:border-white/35 text-[12px] text-[#8e8e8e] hover:text-white transition-colors text-left"
              >
                + Import Spotify / YouTube playlist
              </button>
            )}
          </div>
        )}

        {filter === 'albums' && (
          <div className={gridMode ? 'grid grid-cols-2 gap-2.5 pr-1' : 'flex flex-col gap-0.5'}>
            {albums.map((alb) => {
              const active = view.kind === 'album' && view.id === alb.id;
              return (
                <button
                  key={alb.id}
                  onClick={() => onNavigate({ kind: 'album', id: alb.id, source: alb.source })}
                  onContextMenu={(e) => openMenu(e, { kind: 'album', item: alb })}
                  className={
                    gridMode
                      ? `group flex flex-col gap-1.5 p-1.5 rounded text-left transition-colors ${
                          active ? 'bg-white/[0.08]' : 'hover:bg-white/[0.05]'
                        }`
                      : `group flex items-center gap-3 px-1.5 py-1.5 rounded text-left transition-colors ${
                          active ? 'bg-white/[0.08]' : 'hover:bg-white/[0.05]'
                        }`
                  }
                >
                  <div className={`relative shrink-0 ${gridMode ? 'w-full' : ''}`}>
                    <CoverArt
                      src={alb.cover_url}
                      alt={alb.title}
                      variant="album"
                      className={gridMode ? 'w-full aspect-square rounded' : 'w-10 h-10 rounded'}
                    />
                    {playOverlay(() => tracksOf({ kind: 'album', item: alb }))}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-white truncate">{alb.title}</div>
                    <div className="text-[11px] text-[#8e8e8e] truncate">Album &bull; {alb.artist}</div>
                  </div>
                </button>
              );
            })}
            {albums.length === 0 && (
              <p className="text-[12px] text-[#666] px-2 py-4">No saved albums yet.</p>
            )}
          </div>
        )}

        {filter === 'artists' && (
          <div className={gridMode ? 'grid grid-cols-2 gap-2.5 pr-1' : 'flex flex-col gap-0.5'}>
            {artists.map((art) => {
              const active = view.kind === 'artist' && view.id === art.id;
              return (
                <button
                  key={art.id}
                  onClick={() => onNavigate({ kind: 'artist', id: art.id, source: art.source })}
                  onContextMenu={(e) => openMenu(e, { kind: 'artist', item: art })}
                  className={
                    gridMode
                      ? `group flex flex-col gap-1.5 p-1.5 rounded text-left transition-colors ${
                          active ? 'bg-white/[0.08]' : 'hover:bg-white/[0.05]'
                        }`
                      : `group flex items-center gap-3 px-1.5 py-1.5 rounded text-left transition-colors ${
                          active ? 'bg-white/[0.08]' : 'hover:bg-white/[0.05]'
                        }`
                  }
                >
                  <div className={`relative shrink-0 ${gridMode ? 'w-full' : ''}`}>
                    <CoverArt
                      src={art.image_url}
                      alt={art.name}
                      variant="artist"
                      className={gridMode ? 'w-full aspect-square rounded-full' : 'w-10 h-10 rounded-full'}
                    />
                    {playOverlay(() => tracksOf({ kind: 'artist', item: art }), true)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-white truncate">{art.name}</div>
                    <div className="text-[11px] text-[#8e8e8e] truncate">Artist</div>
                  </div>
                </button>
              );
            })}
            {artists.length === 0 && (
              <p className="text-[12px] text-[#666] px-2 py-4">No followed artists yet.</p>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
