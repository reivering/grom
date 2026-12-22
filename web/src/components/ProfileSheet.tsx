import React, { useState } from 'react';
import { HardDrive, LogOut, Server, Settings, Shield, User, Users } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLibrary } from '../context/LibraryContext';
import type { SettingsTab } from '../types';

export const Avatar: React.FC<{ onClick?: () => void; size?: number }> = ({ onClick, size = 32 }) => {
  const { library } = useLibrary();
  const initial = library.settings.display_name?.trim()?.[0]?.toUpperCase();
  return (
    <button
      onClick={onClick}
      style={{ width: size, height: size }}
      className="rounded-full bg-[#d58bff] text-black flex items-center justify-center text-[14px] font-bold shrink-0 active:scale-95"
      aria-label="Profile"
    >
      {initial || <User size={16} />}
    </button>
  );
};

interface ProfileSheetProps {
  open: boolean;
  onClose: () => void;
  onOpenLocalFiles: () => void;
  onOpenSettings: (tab?: SettingsTab) => void;
}

export const ProfileSheet: React.FC<ProfileSheetProps> = ({ open, onClose, onOpenLocalFiles, onOpenSettings }) => {
  const { user, serverUrl, isLocal, disconnectServer, logout } = useAuth();
  const { library, updateDisplayName } = useLibrary();
  const [name, setName] = useState(library.settings.display_name);
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[70] flex flex-col justify-end fade-in" onClick={onClose}>
      <div className="absolute inset-0 bg-black/60" />
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative bg-[#242424] rounded-t-2xl px-5 pt-3 pb-6 sheet-up"
      >
        <div className="w-10 h-1 rounded-full bg-white/30 mx-auto mb-5" />
        <div className="flex items-center gap-3 mb-5">
          <Avatar size={52} />
          <div className="min-w-0">
            <div className="text-[18px] font-bold text-white truncate">{user?.name || 'You'}</div>
            <div className="text-[13px] text-[#a7a7a7] truncate">{user?.email}</div>
          </div>
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setSaving(true);
            await updateDisplayName(name);
            setSaving(false);
          }}
          className="mb-4"
        >
          <label className="block text-[12px] font-semibold text-[#a7a7a7] mb-1.5">Display name</label>
          <div className="flex gap-2">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your name"
              className="flex-1 min-w-0 h-11 rounded-md bg-[#3a3a3a] px-3 text-[15px] text-white placeholder-white/40 focus:outline-none focus:ring-2 focus:ring-white/40"
            />
            <button
              type="submit"
              disabled={saving}
              className="h-11 px-4 rounded-full bg-white text-black text-[14px] font-bold disabled:opacity-50"
            >
              Save
            </button>
          </div>
        </form>

        <div className="flex flex-col">
          <button
            onClick={() => {
              onClose();
              onOpenSettings('account');
            }}
            className="flex items-center gap-4 py-3.5 text-left text-white active:opacity-60"
          >
            <Settings size={22} />
            <span className="text-[15px]">Settings</span>
          </button>
          <button
            onClick={() => {
              onClose();
              onOpenLocalFiles();
            }}
            className="flex items-center gap-4 py-3.5 text-left text-white active:opacity-60"
          >
            <HardDrive size={22} />
            <span className="text-[15px]">Local files on this device</span>
          </button>
          {user?.is_admin && (
            <>
              <button
                onClick={() => {
                  onClose();
                  onOpenSettings('admin-overview');
                }}
                className="flex items-center gap-4 py-3.5 text-left text-white active:opacity-60"
              >
                <Shield size={22} />
                <span className="text-[15px]">Admin panel</span>
              </button>
              <button
                onClick={() => {
                  onClose();
                  onOpenSettings('admin-users');
                }}
                className="flex items-center gap-4 py-3.5 text-left text-white active:opacity-60"
              >
                <Users size={22} />
                <span className="text-[15px]">Manage users</span>
              </button>
            </>
          )}
          <button
            onClick={() => {
              onClose();
              disconnectServer();
            }}
            className="flex items-center gap-4 py-3.5 text-left text-white active:opacity-60"
          >
            <Server size={22} />
            <span className="flex-1 min-w-0">
              <span className="block text-[15px]">{isLocal ? 'Connect to your server' : 'Switch server'}</span>
              <span className="block text-[12px] text-[#a7a7a7] truncate">
                {isLocal
                  ? 'Sync playlists and likes on all your devices'
                  : serverUrl
                    ? serverUrl.replace(/^https?:\/\//, '')
                    : 'Not connected'}
              </span>
            </span>
          </button>
          {!isLocal && (
            <button
              onClick={() => {
                onClose();
                void logout();
              }}
              className="flex items-center gap-4 py-3.5 text-left text-white active:opacity-60"
            >
              <LogOut size={22} />
              <span className="text-[15px]">Sign out</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
