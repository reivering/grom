import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Check,
  Database,
  HardDrive,
  Heart,
  KeyRound,
  ListMusic,
  Loader2,
  LogOut,
  MessageSquare,
  Pencil,
  Play,
  RefreshCw,
  Search,
  Server,
  Shield,
  ShieldCheck,
  ShieldOff,
  Trash2,
  User,
  UserPlus,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import { api, probeServer, setAuthToken } from '../api';
import { useAuth } from '../context/AuthContext';
import { useLibrary } from '../context/LibraryContext';
import { downloadsSize, removeDownloads, useDownloadedTracks } from '../lib/downloads';
import type { AdminOverview, AdminUser, AppView, SettingsTab } from '../types';

interface SettingsViewProps {
  initialTab?: SettingsTab;
  onNavigate: (view: AppView) => void;
  onBack: () => void;
}

const inputClass =
  'w-full h-10 rounded-lg bg-[#1a1a1a] border border-white/10 px-3 text-[14px] text-white placeholder-white/35 focus:outline-none focus:border-white/35 transition-colors';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatUptime(secs: number): string {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function formatDate(ts: number): string {
  if (!ts) return '—';
  return new Date(ts * 1000).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export const SettingsView: React.FC<SettingsViewProps> = ({ initialTab, onNavigate, onBack }) => {
  const { user, serverUrl, isLocal, disconnectServer, logout, refreshAuth } = useAuth();
  const { library, updateDisplayName } = useLibrary();
  const { tracks: downloadedTracks } = useDownloadedTracks();

  const isAdmin = Boolean(user?.is_admin);
  const [tab, setTab] = useState<SettingsTab>(() => {
    if (initialTab && (isAdmin || !initialTab.startsWith('admin-'))) return initialTab;
    return 'account';
  });

  useEffect(() => {
    if (initialTab && (isAdmin || !initialTab.startsWith('admin-'))) {
      setTab(initialTab);
    }
  }, [initialTab, isAdmin]);

  // ---------- Account state ----------
  const [displayName, setDisplayName] = useState(library.settings.display_name);
  const [savingName, setSavingName] = useState(false);
  const [nameSaved, setNameSaved] = useState(false);

  const [pwForm, setPwForm] = useState({ current: '', next: '', confirm: '' });
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwNotice, setPwNotice] = useState<string | null>(null);

  useEffect(() => {
    setDisplayName(library.settings.display_name);
  }, [library.settings.display_name]);

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) return;
    setSavingName(true);
    setNameSaved(false);
    try {
      await updateDisplayName(displayName.trim());
      setNameSaved(true);
      setTimeout(() => setNameSaved(false), 2500);
    } finally {
      setSavingName(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwError(null);
    setPwNotice(null);
    if (pwForm.next.length < 6) {
      setPwError('New password must be at least 6 characters.');
      return;
    }
    if (pwForm.next !== pwForm.confirm) {
      setPwError('New passwords do not match.');
      return;
    }
    setPwBusy(true);
    try {
      const res = await api.changeOwnPassword(pwForm.current, pwForm.next);
      setAuthToken(res.token);
      setPwForm({ current: '', next: '', confirm: '' });
      setPwNotice('Password updated. Other devices have been signed out.');
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Failed to update password');
    } finally {
      setPwBusy(false);
    }
  };

  // ---------- Server & Storage state ----------
  const [dlBytes, setDlBytes] = useState<number>(0);
  const [clearingDl, setClearingDl] = useState(false);
  const [pingState, setPingState] = useState<{ status: 'idle' | 'checking' | 'ok' | 'err'; text?: string }>({
    status: 'idle',
  });

  useEffect(() => {
    void downloadsSize().then(setDlBytes);
  }, [downloadedTracks.length]);

  const checkServer = async () => {
    const target = serverUrl || window.location.origin;
    setPingState({ status: 'checking' });
    const t0 = performance.now();
    try {
      await probeServer(target);
      const ms = Math.round(performance.now() - t0);
      setPingState({ status: 'ok', text: `Reachable (${ms} ms)` });
    } catch (err) {
      setPingState({
        status: 'err',
        text: err instanceof Error ? err.message : 'Server unreachable',
      });
    }
  };

  const handleClearDownloads = async () => {
    if (!downloadedTracks.length) return;
    if (!window.confirm(`Remove all ${downloadedTracks.length} downloaded tracks from this device?`)) return;
    setClearingDl(true);
    try {
      await removeDownloads(downloadedTracks.map((t) => t.id));
      setDlBytes(0);
    } finally {
      setClearingDl(false);
    }
  };

  // ---------- Admin Overview state ----------
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);
  const [clearingCache, setClearingCache] = useState(false);

  const loadOverview = useCallback(async () => {
    if (!isAdmin) return;
    setOverviewLoading(true);
    setOverviewError(null);
    try {
      setOverview(await api.getAdminOverview());
    } catch (err) {
      setOverviewError(err instanceof Error ? err.message : 'Could not load server overview');
    } finally {
      setOverviewLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (tab === 'admin-overview' && isAdmin) {
      void loadOverview();
    }
  }, [tab, isAdmin, loadOverview]);

  const handleClearCaches = async () => {
    setClearingCache(true);
    setCacheNotice(null);
    setOverviewError(null);
    try {
      const res = await api.clearServerCaches();
      setCacheNotice(
        `Cleared ${res.stream_entries_cleared} stream cache entries and ${res.discovery_entries_cleared} discovery cache entries.`
      );
      await loadOverview();
    } catch (err) {
      setOverviewError(err instanceof Error ? err.message : 'Failed to clear caches');
    } finally {
      setClearingCache(false);
    }
  };

  // ---------- Admin Users state ----------
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [usersLoading, setUsersLoading] = useState(false);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [usersNotice, setUsersNotice] = useState<string | null>(null);
  const [userSearch, setUserSearch] = useState('');
  const [userBusy, setUserBusy] = useState(false);

  const [showAddForm, setShowAddForm] = useState(false);
  const [addForm, setAddForm] = useState({ name: '', email: '', password: '' });

  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState({ name: '', email: '', is_admin: false });

  const [resettingUserId, setResettingUserId] = useState<string | null>(null);
  const [resetPasswordInput, setResetPasswordInput] = useState('');

  const loadUsers = useCallback(async () => {
    if (!isAdmin) return;
    setUsersLoading(true);
    setUsersError(null);
    try {
      setUsers(await api.listUsers());
    } catch (err) {
      setUsersError(err instanceof Error ? err.message : 'Could not load accounts');
    } finally {
      setUsersLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (tab === 'admin-users' && isAdmin) {
      void loadUsers();
    }
  }, [tab, isAdmin, loadUsers]);

  const filteredUsers = useMemo(() => {
    if (!users) return [];
    const q = userSearch.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) => u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q)
    );
  }, [users, userSearch]);

  const runUserAction = async (action: () => Promise<unknown>, doneMsg: string) => {
    setUserBusy(true);
    setUsersError(null);
    setUsersNotice(null);
    try {
      await action();
      setUsersNotice(doneMsg);
      await loadUsers();
      return true;
    } catch (err) {
      setUsersError(err instanceof Error ? err.message : 'Something went wrong');
      return false;
    } finally {
      setUserBusy(false);
    }
  };

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = addForm.name.trim();
    const ok = await runUserAction(
      () => api.createUser({ name, email: addForm.email.trim(), password: addForm.password }),
      `Added ${name}. Give them the server address, their email, and password.`
    );
    if (ok) {
      setAddForm({ name: '', email: '', password: '' });
      setShowAddForm(false);
    }
  };

  const startEditUser = (u: AdminUser) => {
    setResettingUserId(null);
    if (editingUserId === u.id) {
      setEditingUserId(null);
      return;
    }
    setEditingUserId(u.id);
    setEditForm({ name: u.name, email: u.email, is_admin: u.is_admin });
  };

  const handleSaveUserEdit = async (e: React.FormEvent, u: AdminUser) => {
    e.preventDefault();
    const ok = await runUserAction(
      () =>
        api.updateUser(u.id, {
          name: editForm.name.trim(),
          email: editForm.email.trim(),
          is_admin: editForm.is_admin,
        }),
      `Updated ${editForm.name.trim()}.`
    );
    if (ok) {
      setEditingUserId(null);
      if (u.id === user?.id) void refreshAuth();
    }
  };

  const handleToggleAdmin = async (u: AdminUser) => {
    if (u.id === user?.id) return;
    const nextAdmin = !u.is_admin;
    const confirmMsg = nextAdmin
      ? `Grant admin privileges to ${u.name}? They will be able to manage all users and server settings.`
      : `Remove admin privileges from ${u.name}?`;
    if (!window.confirm(confirmMsg)) return;
    await runUserAction(
      () => api.updateUser(u.id, { is_admin: nextAdmin }),
      nextAdmin ? `${u.name} is now an admin.` : `Removed admin role from ${u.name}.`
    );
  };

  const handleResetPassword = async (e: React.FormEvent, u: AdminUser) => {
    e.preventDefault();
    const ok = await runUserAction(
      () => api.resetPassword(u.id, resetPasswordInput),
      u.id === user?.id
        ? 'Password changed. Sign in again with the new one.'
        : `Password reset for ${u.name}. They have been signed out everywhere.`
    );
    if (ok) {
      setResettingUserId(null);
      setResetPasswordInput('');
      if (u.id === user?.id) void logout();
    }
  };

  const handleRevokeSessions = async (u: AdminUser) => {
    if (!window.confirm(`Sign ${u.name} out of all devices?`)) return;
    const ok = await runUserAction(
      () => api.revokeUserSessions(u.id),
      `Signed ${u.name} out of all devices.`
    );
    if (ok && u.id === user?.id) void logout();
  };

  const handleDeleteUser = async (u: AdminUser) => {
    if (!window.confirm(`Delete ${u.name}? Their playlists, likes, and play history will be permanently removed.`)) {
      return;
    }
    await runUserAction(() => api.deleteUser(u.id), `Deleted ${u.name}.`);
  };

  const navItems: { id: SettingsTab; label: string; icon: React.FC<{ size?: number; className?: string }>; section: 'settings' | 'admin' }[] = [
    { id: 'account', label: 'Account', icon: User, section: 'settings' },
    { id: 'server', label: 'Server & Storage', icon: Server, section: 'settings' },
    ...(isAdmin
      ? [
          { id: 'admin-overview' as SettingsTab, label: 'Server Overview', icon: Activity, section: 'admin' as const },
          { id: 'admin-users' as SettingsTab, label: 'Users', icon: Users, section: 'admin' as const },
        ]
      : []),
  ];

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-8 pt-4 md:pt-8 pb-12">
      {/* Header */}
      <div className="flex items-center gap-3 mb-6">
        <button
          onClick={onBack}
          aria-label="Back"
          className="md:hidden p-2 -ml-2 rounded-full text-[#a7a7a7] hover:text-white hover:bg-white/10"
        >
          <ArrowLeft size={20} />
        </button>
        <div>
          <h1 className="text-[24px] md:text-[28px] font-bold tracking-tight text-white">
            {tab.startsWith('admin-') ? 'Admin Panel' : 'Settings'}
          </h1>
          <p className="text-[13px] text-[#8e8e8e]">
            {tab.startsWith('admin-')
              ? 'Manage your Grom server, caches, and user accounts.'
              : 'Manage your profile, server connection, and offline storage.'}
          </p>
        </div>
      </div>

      {/* Mobile horizontal tabs */}
      <div className="flex md:hidden gap-2 overflow-x-auto pb-3 mb-5 border-b border-white/[0.08] no-scrollbar">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setTab(item.id)}
              className={`flex items-center gap-2 px-3.5 py-2 rounded-full text-[13px] font-medium whitespace-nowrap transition-colors ${
                active ? 'bg-white text-black' : 'bg-white/[0.06] text-[#b3b3b3] hover:text-white'
              }`}
            >
              <Icon size={15} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Desktop two-column layout */}
      <div className="flex flex-col md:flex-row gap-8">
        {/* Desktop left rail */}
        <aside className="hidden md:flex flex-col w-52 shrink-0 gap-6">
          <div>
            <div className="px-3 mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#6e6e6e]">
              Settings
            </div>
            <nav className="flex flex-col gap-1">
              {navItems
                .filter((i) => i.section === 'settings')
                .map((item) => {
                  const Icon = item.icon;
                  const active = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => setTab(item.id)}
                      className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] font-medium transition-colors text-left ${
                        active
                          ? 'bg-white/12 text-white'
                          : 'text-[#8e8e8e] hover:text-white hover:bg-white/[0.05]'
                      }`}
                    >
                      <Icon size={16} />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
            </nav>
          </div>

          {isAdmin && (
            <div>
              <div className="px-3 mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#6e6e6e] flex items-center gap-1.5">
                <Shield size={11} />
                <span>Admin Panel</span>
              </div>
              <nav className="flex flex-col gap-1">
                {navItems
                  .filter((i) => i.section === 'admin')
                  .map((item) => {
                    const Icon = item.icon;
                    const active = tab === item.id;
                    return (
                      <button
                        key={item.id}
                        onClick={() => setTab(item.id)}
                        className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] font-medium transition-colors text-left ${
                          active
                            ? 'bg-white/12 text-white'
                            : 'text-[#8e8e8e] hover:text-white hover:bg-white/[0.05]'
                        }`}
                      >
                        <Icon size={16} />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
              </nav>
            </div>
          )}
        </aside>

        {/* Main content */}
        <div className="flex-1 min-w-0 flex flex-col gap-6">
          {/* ==================== ACCOUNT TAB ==================== */}
          {tab === 'account' && (
            <>
              <section className="rounded-xl bg-[#161616] border border-white/[0.08] p-5">
                <div className="flex items-center gap-4 mb-5">
                  <div className="w-14 h-14 rounded-full bg-white text-black flex items-center justify-center text-[22px] font-bold shrink-0">
                    {(library.settings.display_name || user?.name || 'U').trim()[0]?.toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <h2 className="text-[18px] font-bold text-white truncate">{user?.name}</h2>
                      {user?.is_admin && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/10 text-[11px] font-medium text-white">
                          <Shield size={11} />
                          Admin
                        </span>
                      )}
                    </div>
                    <div className="text-[13px] text-[#8e8e8e] truncate">{user?.email}</div>
                    {user?.created_at ? (
                      <div className="text-[12px] text-[#666] mt-0.5">
                        Member since {formatDate(user.created_at)}
                      </div>
                    ) : null}
                  </div>
                </div>

                <form onSubmit={handleSaveName} className="pt-4 border-t border-white/[0.08]">
                  <label className="block text-[12px] font-medium text-[#a7a7a7] mb-1.5">
                    Display name
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2.5">
                    <input
                      type="text"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Your display name"
                      className={inputClass}
                    />
                    <button
                      type="submit"
                      disabled={savingName || !displayName.trim()}
                      className="h-10 px-5 rounded-full bg-white text-black text-[13px] font-bold hover:opacity-90 disabled:opacity-40 shrink-0 flex items-center justify-center gap-1.5"
                    >
                      {savingName ? (
                        <Loader2 size={15} className="animate-spin" />
                      ) : nameSaved ? (
                        <>
                          <Check size={15} />
                          Saved
                        </>
                      ) : (
                        'Save'
                      )}
                    </button>
                  </div>
                  <p className="text-[12px] text-[#666] mt-1.5">
                    Shown in greetings and on song notes you leave.
                  </p>
                </form>
              </section>

              {!isLocal && (
                <>
                  <section className="rounded-xl bg-[#161616] border border-white/[0.08] p-5">
                    <div className="flex items-center gap-2 mb-1">
                      <KeyRound size={16} className="text-[#a7a7a7]" />
                      <h2 className="text-[16px] font-semibold text-white">Change password</h2>
                    </div>
                    <p className="text-[13px] text-[#8e8e8e] mb-4">
                      Updating your password signs out all other devices while keeping this session active.
                    </p>

                    {pwError && <p className="mb-3 text-[13px] text-red-400">{pwError}</p>}
                    {pwNotice && <p className="mb-3 text-[13px] text-emerald-400">{pwNotice}</p>}

                    <form onSubmit={handleChangePassword} className="flex flex-col gap-3 max-w-md">
                      <input
                        type="password"
                        autoComplete="current-password"
                        value={pwForm.current}
                        onChange={(e) => setPwForm({ ...pwForm, current: e.target.value })}
                        placeholder="Current password"
                        className={inputClass}
                        required
                      />
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={pwForm.next}
                        onChange={(e) => setPwForm({ ...pwForm, next: e.target.value })}
                        placeholder="New password (6+ characters)"
                        minLength={6}
                        className={inputClass}
                        required
                      />
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={pwForm.confirm}
                        onChange={(e) => setPwForm({ ...pwForm, confirm: e.target.value })}
                        placeholder="Confirm new password"
                        minLength={6}
                        className={inputClass}
                        required
                      />
                      <div className="pt-1">
                        <button
                          type="submit"
                          disabled={pwBusy}
                          className="h-10 px-5 rounded-full bg-white text-black text-[13px] font-bold hover:opacity-90 disabled:opacity-40 inline-flex items-center gap-2"
                        >
                          {pwBusy && <Loader2 size={14} className="animate-spin" />}
                          Update password
                        </button>
                      </div>
                    </form>
                  </section>

                  <section className="rounded-xl bg-[#161616] border border-white/[0.08] p-5 flex items-center justify-between gap-4">
                    <div>
                      <h2 className="text-[15px] font-semibold text-white">Sign out</h2>
                      <p className="text-[13px] text-[#8e8e8e]">
                        End your current session on this device.
                      </p>
                    </div>
                    <button
                      onClick={() => void logout()}
                      className="h-9 px-4 rounded-full bg-white/10 hover:bg-red-500/20 hover:text-red-300 text-white text-[13px] font-medium transition-colors inline-flex items-center gap-2 shrink-0"
                    >
                      <LogOut size={14} />
                      Sign out
                    </button>
                  </section>
                </>
              )}
            </>
          )}

          {/* ==================== SERVER & STORAGE TAB ==================== */}
          {tab === 'server' && (
            <>
              {isLocal ? (
                <section className="rounded-xl bg-[#161616] border border-white/[0.08] p-5">
                  <div className="flex items-center gap-2.5 mb-2">
                    <Server size={18} className="text-[#a7a7a7]" />
                    <h2 className="text-[16px] font-semibold text-white">Playing without a server</h2>
                  </div>
                  <p className="text-[13px] text-[#a7a7a7] mb-4">
                    Your playlists and likes are saved on this computer only. Host your own Grom server
                    to keep them in sync on all your devices. What you have here isn't copied to the
                    server; it stays on this computer.
                  </p>
                  <button
                    onClick={disconnectServer}
                    className="h-9 px-4 rounded-full bg-white/10 hover:bg-white/15 text-white text-[13px] font-medium transition-colors inline-flex items-center gap-2"
                  >
                    <Server size={14} />
                    Connect to your server
                  </button>
                </section>
              ) : (
                <section className="rounded-xl bg-[#161616] border border-white/[0.08] p-5">
                  <div className="flex items-center justify-between gap-3 mb-4">
                    <div className="flex items-center gap-2.5">
                      <Server size={18} className="text-[#a7a7a7]" />
                      <h2 className="text-[16px] font-semibold text-white">Server connection</h2>
                    </div>
                    {pingState.status === 'ok' && (
                      <span className="inline-flex items-center gap-1.5 text-[12px] text-emerald-400">
                        <span className="w-2 h-2 rounded-full bg-emerald-400" />
                        {pingState.text}
                      </span>
                    )}
                    {pingState.status === 'err' && (
                      <span className="inline-flex items-center gap-1.5 text-[12px] text-red-400">
                        <span className="w-2 h-2 rounded-full bg-red-400" />
                        {pingState.text}
                      </span>
                    )}
                  </div>

                  <div className="rounded-lg bg-black/50 border border-white/[0.06] px-3.5 py-3 mb-4 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[11px] uppercase tracking-wider text-[#666]">Address</div>
                      <div className="text-[14px] text-white font-mono truncate">
                        {serverUrl || window.location.origin}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2.5">
                    <button
                      onClick={() => void checkServer()}
                      disabled={pingState.status === 'checking'}
                      className="h-9 px-4 rounded-full bg-white/10 hover:bg-white/15 text-white text-[13px] font-medium transition-colors inline-flex items-center gap-2 disabled:opacity-50"
                    >
                      {pingState.status === 'checking' ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <Wifi size={14} />
                      )}
                      Test connection
                    </button>
                    <button
                      onClick={disconnectServer}
                      className="h-9 px-4 rounded-full bg-white/10 hover:bg-white/15 text-white text-[13px] font-medium transition-colors inline-flex items-center gap-2"
                    >
                      <Server size={14} />
                      Switch server
                    </button>
                  </div>
                </section>
              )}

              <section className="rounded-xl bg-[#161616] border border-white/[0.08] p-5">
                <div className="flex items-center gap-2.5 mb-4">
                  <HardDrive size={18} className="text-[#a7a7a7]" />
                  <h2 className="text-[16px] font-semibold text-white">Offline downloads & local files</h2>
                </div>

                <div className="grid grid-cols-2 gap-3 mb-4">
                  <div className="rounded-lg bg-black/50 border border-white/[0.06] p-3.5">
                    <div className="text-[12px] text-[#8e8e8e]">Downloaded tracks</div>
                    <div className="text-[22px] font-bold text-white mt-0.5">
                      {downloadedTracks.length}
                    </div>
                  </div>
                  <div className="rounded-lg bg-black/50 border border-white/[0.06] p-3.5">
                    <div className="text-[12px] text-[#8e8e8e]">Storage used</div>
                    <div className="text-[22px] font-bold text-white mt-0.5">
                      {formatBytes(dlBytes)}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2.5">
                  <button
                    onClick={() => onNavigate({ kind: 'downloads' })}
                    className="h-9 px-4 rounded-full bg-white/10 hover:bg-white/15 text-white text-[13px] font-medium transition-colors"
                  >
                    View downloads
                  </button>
                  <button
                    onClick={() => onNavigate({ kind: 'local' })}
                    className="h-9 px-4 rounded-full bg-white/10 hover:bg-white/15 text-white text-[13px] font-medium transition-colors"
                  >
                    Local files on this device
                  </button>
                  {downloadedTracks.length > 0 && (
                    <button
                      onClick={() => void handleClearDownloads()}
                      disabled={clearingDl}
                      className="h-9 px-4 rounded-full bg-red-500/15 hover:bg-red-500/25 text-red-300 text-[13px] font-medium transition-colors inline-flex items-center gap-2 disabled:opacity-50"
                    >
                      {clearingDl ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                      Clear all downloads
                    </button>
                  )}
                </div>
              </section>
            </>
          )}

          {/* ==================== ADMIN: OVERVIEW TAB ==================== */}
          {tab === 'admin-overview' && isAdmin && (
            <>
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-[17px] font-semibold text-white">Server Overview</h2>
                <button
                  onClick={() => void loadOverview()}
                  disabled={overviewLoading}
                  className="h-8 px-3.5 rounded-full bg-white/10 hover:bg-white/15 text-white text-[12px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <RefreshCw size={13} className={overviewLoading ? 'animate-spin' : ''} />
                  Refresh
                </button>
              </div>

              {overviewError && (
                <div className="rounded-xl bg-red-500/10 border border-red-500/25 p-4 flex items-center justify-between gap-3">
                  <p className="text-[13px] text-red-300">{overviewError}</p>
                  <button
                    onClick={() => void loadOverview()}
                    className="h-8 px-3 rounded-full bg-red-500/20 hover:bg-red-500/30 text-red-200 text-[12px] font-medium shrink-0"
                  >
                    Retry
                  </button>
                </div>
              )}

              {cacheNotice && (
                <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/25 px-4 py-3 text-[13px] text-emerald-300">
                  {cacheNotice}
                </div>
              )}

              {overviewLoading && !overview && (
                <div className="py-12 flex justify-center text-[#8e8e8e]">
                  <Loader2 size={22} className="animate-spin" />
                </div>
              )}

              {overview && (
                <>
                  {/* Key stat cards */}
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="rounded-xl bg-[#161616] border border-white/[0.08] p-4">
                      <div className="flex items-center justify-between text-[#8e8e8e] text-[12px] mb-1">
                        <span>Users</span>
                        <Users size={14} />
                      </div>
                      <div className="text-[24px] font-bold text-white">{overview.stats.users_count}</div>
                      <div className="text-[11px] text-[#666] mt-0.5">
                        {overview.stats.admin_count} admin{overview.stats.admin_count === 1 ? '' : 's'}
                      </div>
                    </div>

                    <div className="rounded-xl bg-[#161616] border border-white/[0.08] p-4">
                      <div className="flex items-center justify-between text-[#8e8e8e] text-[12px] mb-1">
                        <span>Active Sessions</span>
                        <Activity size={14} />
                      </div>
                      <div className="text-[24px] font-bold text-white">
                        {overview.stats.active_sessions}
                      </div>
                      <div className="text-[11px] text-[#666] mt-0.5">Signed-in devices</div>
                    </div>

                    <div className="rounded-xl bg-[#161616] border border-white/[0.08] p-4">
                      <div className="flex items-center justify-between text-[#8e8e8e] text-[12px] mb-1">
                        <span>Total Plays</span>
                        <Play size={14} />
                      </div>
                      <div className="text-[24px] font-bold text-white">
                        {overview.stats.total_plays.toLocaleString()}
                      </div>
                      <div className="text-[11px] text-[#666] mt-0.5">Recorded plays</div>
                    </div>

                    <div className="rounded-xl bg-[#161616] border border-white/[0.08] p-4">
                      <div className="flex items-center justify-between text-[#8e8e8e] text-[12px] mb-1">
                        <span>Database</span>
                        <Database size={14} />
                      </div>
                      <div className="text-[24px] font-bold text-white">
                        {formatBytes(overview.db_size_bytes)}
                      </div>
                      <div className="text-[11px] text-[#666] mt-0.5 truncate" title={overview.db_path}>
                        {overview.db_path}
                      </div>
                    </div>
                  </div>

                  {/* Library breakdown */}
                  <div className="grid grid-cols-3 gap-3">
                    <div className="rounded-xl bg-[#161616] border border-white/[0.08] p-4 flex items-center gap-3">
                      <Heart size={18} className="text-[#8e8e8e] shrink-0" />
                      <div>
                        <div className="text-[18px] font-bold text-white">
                          {overview.stats.total_likes.toLocaleString()}
                        </div>
                        <div className="text-[12px] text-[#8e8e8e]">Liked songs</div>
                      </div>
                    </div>
                    <div className="rounded-xl bg-[#161616] border border-white/[0.08] p-4 flex items-center gap-3">
                      <ListMusic size={18} className="text-[#8e8e8e] shrink-0" />
                      <div>
                        <div className="text-[18px] font-bold text-white">
                          {overview.stats.total_playlists.toLocaleString()}
                        </div>
                        <div className="text-[12px] text-[#8e8e8e]">Playlists</div>
                      </div>
                    </div>
                    <div className="rounded-xl bg-[#161616] border border-white/[0.08] p-4 flex items-center gap-3">
                      <MessageSquare size={18} className="text-[#8e8e8e] shrink-0" />
                      <div>
                        <div className="text-[18px] font-bold text-white">
                          {overview.stats.total_notes.toLocaleString()}
                        </div>
                        <div className="text-[12px] text-[#8e8e8e]">Song notes</div>
                      </div>
                    </div>
                  </div>

                  {/* Runtime & Configuration */}
                  <section className="rounded-xl bg-[#161616] border border-white/[0.08] p-5">
                    <h3 className="text-[15px] font-semibold text-white mb-4">Runtime & Configuration</h3>
                    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-[13px]">
                      <div className="flex justify-between py-1.5 border-b border-white/[0.06]">
                        <dt className="text-[#8e8e8e]">Backend version</dt>
                        <dd className="text-white font-mono">v{overview.version}</dd>
                      </div>
                      <div className="flex justify-between py-1.5 border-b border-white/[0.06]">
                        <dt className="text-[#8e8e8e]">Uptime</dt>
                        <dd className="text-white font-mono">{formatUptime(overview.uptime_secs)}</dd>
                      </div>
                      <div className="flex justify-between py-1.5 border-b border-white/[0.06]">
                        <dt className="text-[#8e8e8e]">Listen address</dt>
                        <dd className="text-white font-mono">
                          {overview.host}:{overview.port}
                        </dd>
                      </div>
                      <div className="flex justify-between py-1.5 border-b border-white/[0.06]">
                        <dt className="text-[#8e8e8e]">Stream URL TTL</dt>
                        <dd className="text-white font-mono">{formatUptime(overview.stream_url_ttl_secs)}</dd>
                      </div>
                      <div className="flex justify-between py-1.5 border-b border-white/[0.06]">
                        <dt className="text-[#8e8e8e]">yt-dlp binary</dt>
                        <dd className="text-white font-mono truncate max-w-[200px]" title={overview.ytdlp_path}>
                          {overview.ytdlp_path}
                        </dd>
                      </div>
                      <div className="flex justify-between py-1.5 border-b border-white/[0.06]">
                        <dt className="text-[#8e8e8e]">In-memory caches</dt>
                        <dd className="text-white font-mono">
                          {overview.stream_cache_entries} streams · {overview.discovery_cache_entries} discovery
                        </dd>
                      </div>
                    </dl>
                  </section>

                  {/* Maintenance */}
                  <section className="rounded-xl bg-[#161616] border border-white/[0.08] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <h3 className="text-[15px] font-semibold text-white">Clear in-memory caches</h3>
                      <p className="text-[13px] text-[#8e8e8e]">
                        Flushes cached stream URLs and discovery recommendations. Useful if playback URLs go stale.
                      </p>
                    </div>
                    <button
                      onClick={() => void handleClearCaches()}
                      disabled={clearingCache}
                      className="h-9 px-4 rounded-full bg-white text-black text-[13px] font-bold hover:opacity-90 disabled:opacity-50 inline-flex items-center justify-center gap-2 shrink-0"
                    >
                      {clearingCache ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                      Clear caches
                    </button>
                  </section>
                </>
              )}
            </>
          )}

          {/* ==================== ADMIN: USERS TAB ==================== */}
          {tab === 'admin-users' && isAdmin && (
            <>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-[17px] font-semibold text-white">User Accounts</h2>
                  <p className="text-[13px] text-[#8e8e8e]">
                    Nobody can sign up on their own. Add and manage everyone who uses this server.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => void loadUsers()}
                    disabled={usersLoading}
                    title="Refresh users"
                    className="h-9 w-9 rounded-full bg-white/10 hover:bg-white/15 text-white flex items-center justify-center disabled:opacity-50"
                  >
                    <RefreshCw size={14} className={usersLoading ? 'animate-spin' : ''} />
                  </button>
                  <button
                    onClick={() => setShowAddForm((v) => !v)}
                    className="h-9 px-4 rounded-full bg-white text-black text-[13px] font-bold hover:opacity-90 inline-flex items-center gap-1.5"
                  >
                    {showAddForm ? <X size={15} /> : <UserPlus size={15} />}
                    {showAddForm ? 'Cancel' : 'Add user'}
                  </button>
                </div>
              </div>

              {usersError && (
                <div className="rounded-xl bg-red-500/10 border border-red-500/25 p-4 flex items-center justify-between gap-3">
                  <p className="text-[13px] text-red-300">{usersError}</p>
                  <button
                    onClick={() => void loadUsers()}
                    className="h-8 px-3 rounded-full bg-red-500/20 hover:bg-red-500/30 text-red-200 text-[12px] font-medium shrink-0"
                  >
                    Retry
                  </button>
                </div>
              )}

              {usersNotice && (
                <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/25 px-4 py-3 text-[13px] text-emerald-300">
                  {usersNotice}
                </div>
              )}

              {/* Add user panel */}
              {showAddForm && (
                <form
                  onSubmit={handleAddUser}
                  className="rounded-xl bg-[#161616] border border-white/15 p-5 flex flex-col gap-3"
                >
                  <h3 className="text-[14px] font-semibold text-white">Create new account</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <input
                      value={addForm.name}
                      onChange={(e) => setAddForm({ ...addForm, name: e.target.value })}
                      placeholder="Name"
                      aria-label="Name"
                      className={inputClass}
                      required
                    />
                    <input
                      type="email"
                      value={addForm.email}
                      onChange={(e) => setAddForm({ ...addForm, email: e.target.value })}
                      placeholder="Email"
                      aria-label="Email"
                      autoComplete="off"
                      className={inputClass}
                      required
                    />
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={addForm.password}
                      onChange={(e) => setAddForm({ ...addForm, password: e.target.value })}
                      placeholder="Password (6+ chars)"
                      aria-label="Password"
                      minLength={6}
                      className={inputClass}
                      required
                    />
                  </div>
                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowAddForm(false)}
                      className="h-9 px-4 rounded-full text-[13px] text-[#8e8e8e] hover:text-white"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={userBusy}
                      className="h-9 px-5 rounded-full bg-white text-black text-[13px] font-bold hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1.5"
                    >
                      {userBusy ? <Loader2 size={14} className="animate-spin" /> : <UserPlus size={14} />}
                      Create account
                    </button>
                  </div>
                </form>
              )}

              {/* Search bar */}
              <div className="relative">
                <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#777]" />
                <input
                  type="text"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Filter by name or email..."
                  className="w-full h-10 rounded-lg bg-[#161616] border border-white/[0.08] pl-9 pr-3 text-[13px] text-white placeholder-white/35 focus:outline-none focus:border-white/25"
                />
              </div>

              {/* Users list */}
              <div className="rounded-xl bg-[#161616] border border-white/[0.08] divide-y divide-white/[0.07]">
                {usersLoading && users === null && (
                  <div className="py-10 flex justify-center text-[#8e8e8e]">
                    <Loader2 size={20} className="animate-spin" />
                  </div>
                )}

                {users !== null && filteredUsers.length === 0 && (
                  <div className="py-10 text-center text-[13px] text-[#8e8e8e]">
                    No accounts match your filter.
                  </div>
                )}

                {filteredUsers.map((u) => {
                  const isMe = u.id === user?.id;
                  return (
                    <div key={u.id} className="p-4">
                      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <div className="w-10 h-10 rounded-full bg-white/10 text-white flex items-center justify-center text-[14px] font-bold shrink-0">
                            {u.name.trim()[0]?.toUpperCase() || '?'}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-[14px] font-semibold text-white truncate">
                                {u.name}
                              </span>
                              {u.is_admin && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/12 text-[11px] font-medium text-white">
                                  <Shield size={10} />
                                  Admin
                                </span>
                              )}
                              {isMe && (
                                <span className="text-[11px] text-[#8e8e8e]">(you)</span>
                              )}
                            </div>
                            <div className="text-[12px] text-[#8e8e8e] truncate">{u.email}</div>
                            <div className="flex items-center flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[#666] mt-1">
                              <span>Joined {formatDate(u.created_at)}</span>
                              <span>·</span>
                              <span>{u.active_sessions ?? 0} session{(u.active_sessions ?? 0) === 1 ? '' : 's'}</span>
                              <span>·</span>
                              <span>{u.liked_count ?? 0} likes</span>
                              <span>·</span>
                              <span>{u.playlist_count ?? 0} playlists</span>
                              <span>·</span>
                              <span>{u.play_count ?? 0} plays</span>
                            </div>
                          </div>
                        </div>

                        {/* Action buttons */}
                        <div className="flex items-center gap-1 self-end sm:self-center shrink-0">
                          <button
                            disabled={userBusy}
                            onClick={() => startEditUser(u)}
                            title="Edit user"
                            aria-label={`Edit ${u.name}`}
                            className={`p-2 rounded-lg transition-colors disabled:opacity-40 ${
                              editingUserId === u.id
                                ? 'bg-white/15 text-white'
                                : 'text-[#8e8e8e] hover:text-white hover:bg-white/10'
                            }`}
                          >
                            <Pencil size={15} />
                          </button>

                          {!isMe && (
                            <button
                              disabled={userBusy}
                              onClick={() => void handleToggleAdmin(u)}
                              title={u.is_admin ? 'Remove admin role' : 'Make admin'}
                              aria-label={u.is_admin ? `Remove admin from ${u.name}` : `Make ${u.name} admin`}
                              className="p-2 rounded-lg text-[#8e8e8e] hover:text-white hover:bg-white/10 transition-colors disabled:opacity-40"
                            >
                              {u.is_admin ? <ShieldOff size={15} /> : <ShieldCheck size={15} />}
                            </button>
                          )}

                          <button
                            disabled={userBusy}
                            onClick={() => {
                              setEditingUserId(null);
                              setResettingUserId(resettingUserId === u.id ? null : u.id);
                              setResetPasswordInput('');
                            }}
                            title="Reset password"
                            aria-label={`Reset password for ${u.name}`}
                            className={`p-2 rounded-lg transition-colors disabled:opacity-40 ${
                              resettingUserId === u.id
                                ? 'bg-white/15 text-white'
                                : 'text-[#8e8e8e] hover:text-white hover:bg-white/10'
                            }`}
                          >
                            <KeyRound size={15} />
                          </button>

                          <button
                            disabled={userBusy || (u.active_sessions ?? 0) === 0}
                            onClick={() => void handleRevokeSessions(u)}
                            title="Sign out all devices"
                            aria-label={`Revoke sessions for ${u.name}`}
                            className="p-2 rounded-lg text-[#8e8e8e] hover:text-white hover:bg-white/10 transition-colors disabled:opacity-30"
                          >
                            <LogOut size={15} />
                          </button>

                          {!isMe && (
                            <button
                              disabled={userBusy}
                              onClick={() => void handleDeleteUser(u)}
                              title="Delete account"
                              aria-label={`Delete ${u.name}`}
                              className="p-2 rounded-lg text-[#8e8e8e] hover:text-red-400 hover:bg-red-500/10 transition-colors disabled:opacity-40"
                            >
                              <Trash2 size={15} />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Inline Edit Form */}
                      {editingUserId === u.id && (
                        <form
                          onSubmit={(e) => void handleSaveUserEdit(e, u)}
                          className="mt-3 pt-3 border-t border-white/[0.07] flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center"
                        >
                          <input
                            value={editForm.name}
                            onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                            placeholder="Name"
                            className={inputClass}
                            required
                          />
                          <input
                            type="email"
                            value={editForm.email}
                            onChange={(e) => setEditForm({ ...editForm, email: e.target.value })}
                            placeholder="Email"
                            className={inputClass}
                            required
                          />
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="submit"
                              disabled={userBusy}
                              className="h-10 px-4 rounded-full bg-white text-black text-[13px] font-bold disabled:opacity-50"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingUserId(null)}
                              className="h-10 px-3 rounded-full text-[13px] text-[#8e8e8e] hover:text-white"
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      )}

                      {/* Inline Reset Password Form */}
                      {resettingUserId === u.id && (
                        <form
                          onSubmit={(e) => void handleResetPassword(e, u)}
                          className="mt-3 pt-3 border-t border-white/[0.07] flex flex-col sm:flex-row gap-2.5"
                        >
                          <input
                            type="password"
                            autoComplete="new-password"
                            value={resetPasswordInput}
                            onChange={(e) => setResetPasswordInput(e.target.value)}
                            placeholder={`New password for ${u.name} (6+ characters)`}
                            minLength={6}
                            className={inputClass}
                            required
                            autoFocus
                          />
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="submit"
                              disabled={userBusy}
                              className="h-10 px-4 rounded-full bg-white text-black text-[13px] font-bold disabled:opacity-50"
                            >
                              Set password
                            </button>
                            <button
                              type="button"
                              onClick={() => setResettingUserId(null)}
                              className="h-10 px-3 rounded-full text-[13px] text-[#8e8e8e] hover:text-white"
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
