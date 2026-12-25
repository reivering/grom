import React, { useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ListMusic,
  LogOut,
  Maximize2,
  Mic2,
  Search,
  Server,
  Settings,
  Shield,
  User,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLibrary } from '../context/LibraryContext';
import type { SettingsTab } from '../types';

interface TopBarProps {
  canGoBack: boolean;
  canGoForward: boolean;
  onBack: () => void;
  onForward: () => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onSearchSubmit: (q: string) => void;
  queueOpen: boolean;
  onToggleQueue: () => void;
  lyricsActive: boolean;
  onToggleLyrics: () => void;
  onOpenFullscreen: () => void;
  onOpenSettings: (tab?: SettingsTab) => void;
  settingsActive?: boolean;
}

export const TopBar: React.FC<TopBarProps> = ({
  canGoBack,
  canGoForward,
  onBack,
  onForward,
  searchQuery,
  onSearchChange,
  onSearchSubmit,
  queueOpen,
  onToggleQueue,
  lyricsActive,
  onToggleLyrics,
  onOpenFullscreen,
  onOpenSettings,
  settingsActive,
}) => {
  const { user, serverUrl, isLocal, disconnectServer, logout } = useAuth();
  const { library, updateDisplayName } = useLibrary();
  const [editingProfile, setEditingProfile] = useState(false);
  const [nameInput, setNameInput] = useState(library.settings.display_name);
  const [nameError, setNameError] = useState<string | null>(null);

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await updateDisplayName(nameInput);
      setNameError(null);
      setEditingProfile(false);
    } catch (err) {
      setNameError(err instanceof Error ? err.message : 'Could not save the name');
    }
  };

  return (
    <header className="hidden md:flex h-[52px] shrink-0 bg-black items-center justify-between px-3.5 md:px-6 gap-2 select-none relative z-20">
      {/* Left: history arrows (desktop) + borderless inline search */}
      <div className="flex items-center gap-2 md:gap-4 flex-1 min-w-0 max-w-xl">
        <div className="hidden md:flex items-center gap-2">
          <button
            onClick={onBack}
            disabled={!canGoBack}
            title="Back"
            className="p-1 text-[#8e8e8e] hover:text-white disabled:opacity-30 disabled:hover:text-[#8e8e8e] transition-colors"
          >
            <ChevronLeft size={18} strokeWidth={1.8} />
          </button>
          <button
            onClick={onForward}
            disabled={!canGoForward}
            title="Forward"
            className="p-1 text-[#8e8e8e] hover:text-white disabled:opacity-30 disabled:hover:text-[#8e8e8e] transition-colors"
          >
            <ChevronRight size={18} strokeWidth={1.8} />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSearchSubmit(searchQuery);
          }}
          className="flex items-center gap-2.5 flex-1 group"
        >
          <Search size={15} className="text-[#8e8e8e] group-focus-within:text-white transition-colors shrink-0" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="What do you want to play?"
            className="w-full bg-transparent text-[13px] text-white placeholder-[#777] focus:outline-none py-1.5"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              className="text-[#777] hover:text-white transition-colors"
            >
              <X size={14} />
            </button>
          )}
        </form>
      </div>

      {/* Right utility controls */}
      <div className="flex items-center gap-2 md:gap-3.5 text-[#8e8e8e] shrink-0">
        <button
          onClick={onToggleLyrics}
          title="Lyrics"
          className={`hidden md:inline-flex p-1.5 rounded hover:text-white transition-colors ${lyricsActive ? 'text-white' : ''}`}
        >
          <Mic2 size={16} strokeWidth={1.8} />
        </button>
        <button
          onClick={onToggleQueue}
          title="Queue"
          className={`hidden md:inline-flex p-1.5 rounded hover:text-white transition-colors ${queueOpen ? 'text-white' : ''}`}
        >
          <ListMusic size={16} strokeWidth={1.8} />
        </button>
        <button
          onClick={onOpenFullscreen}
          title="Fullscreen Now Playing"
          className="hidden md:inline-flex p-1.5 rounded hover:text-white transition-colors"
        >
          <Maximize2 size={15} strokeWidth={1.8} />
        </button>
        <button
          onClick={() => onOpenSettings('account')}
          title="Settings"
          className={`hidden md:inline-flex p-1.5 rounded hover:text-white transition-colors ${settingsActive ? 'text-white' : ''}`}
        >
          <Settings size={16} strokeWidth={1.8} />
        </button>

        {/* User profile pill / greeting name editor */}
        <div className="relative">
          <button
            onClick={() => {
              setNameInput(library.settings.display_name);
              setEditingProfile((v) => !v);
            }}
            title="Profile & greeting name"
            className="w-7 h-7 rounded-full bg-white text-black flex items-center justify-center text-[11px] font-bold hover:opacity-90 transition-opacity"
          >
            {library.settings.display_name?.trim()
              ? library.settings.display_name.trim()[0].toUpperCase()
              : <User size={14} />}
          </button>

          {editingProfile && (
            <div className="absolute right-0 mt-2 w-64 bg-[#0a0a0a] border border-white/15 rounded-md p-3.5 shadow-2xl z-50">
              {user && (
                <div className="pb-3 mb-3 border-b border-white/[0.1]">
                  <div className="text-[13px] font-semibold text-white truncate">{user.name}</div>
                  <div className="text-[11px] text-[#777] truncate">{user.email}</div>
                </div>
              )}
              <form onSubmit={handleSaveName}>
                <div className="text-[11px] uppercase tracking-wider text-[#8e8e8e] mb-2">
                  Display Name
                </div>
                <input
                  type="text"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder="Your name"
                  autoFocus
                  className="w-full bg-black border border-white/15 rounded px-2.5 py-1.5 text-[13px] text-white focus:outline-none focus:border-white/40 mb-2.5"
                />
                {nameError && <p className="text-[12px] text-red-400 mb-2.5">{nameError}</p>}
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingProfile(false)}
                    className="px-2.5 py-1 text-[12px] text-[#8e8e8e] hover:text-white"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-3 py-1 text-[12px] font-semibold bg-white text-black rounded-full hover:opacity-90"
                  >
                    Save
                  </button>
                </div>
              </form>
              {user && (
                <div className="mt-3 pt-2.5 border-t border-white/[0.1] flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingProfile(false);
                      onOpenSettings('account');
                    }}
                    className="w-full flex items-center gap-2 text-[12px] text-[#8e8e8e] hover:text-white transition-colors"
                  >
                    <Settings size={13} />
                    <span>Settings</span>
                  </button>
                  {user.is_admin && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingProfile(false);
                          onOpenSettings('admin-overview');
                        }}
                        className="w-full flex items-center gap-2 text-[12px] text-[#8e8e8e] hover:text-white transition-colors"
                      >
                        <Shield size={13} />
                        <span>Admin panel</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingProfile(false);
                          onOpenSettings('admin-users');
                        }}
                        className="w-full flex items-center gap-2 text-[12px] text-[#8e8e8e] hover:text-white transition-colors"
                      >
                        <Users size={13} />
                        <span>Manage users</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setEditingProfile(false);
                      disconnectServer();
                    }}
                    className="w-full flex items-center justify-between gap-2 text-[12px] text-[#8e8e8e] hover:text-white transition-colors"
                  >
                    <span className="flex items-center gap-2 truncate">
                      <Server size={13} className="shrink-0" />
                      <span className="truncate">
                        {isLocal
                          ? 'Use your own server'
                          : serverUrl
                            ? serverUrl.replace(/^https?:\/\//, '')
                            : 'Change server'}
                      </span>
                    </span>
                    <span className="text-[11px] text-[#666] shrink-0">{isLocal ? 'Connect' : 'Switch'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingProfile(false);
                      void logout();
                    }}
                    className="w-full flex items-center gap-2 text-[12px] text-[#8e8e8e] hover:text-white transition-colors"
                  >
                    <LogOut size={13} />
                    <span>Sign out</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
