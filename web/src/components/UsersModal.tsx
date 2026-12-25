import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, Loader2, Shield, Trash2, UserPlus, X } from 'lucide-react';
import { api, MIN_PASSWORD } from '../api';
import { useAuth } from '../context/AuthContext';
import { useBackLayer } from '../lib/backStack';
import type { AuthUser } from '../types';

const inputClass =
  'w-full h-11 rounded-md bg-[#3a3a3a] px-3 text-[15px] text-white placeholder-white/40 focus:outline-none focus:ring-2 focus:ring-white/40';

/** Admin-only: add, remove and reset the accounts on this server (there is no self sign-up). */
export const UsersModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { user: me, logout } = useAuth();
  const [users, setUsers] = useState<AuthUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [resetting, setResetting] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  useBackLayer(open, onClose);

  const load = useCallback(async () => {
    try {
      setUsers(await api.listUsers());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load accounts');
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setNotice(null);
    void load();
  }, [open, load]);

  if (!open) return null;

  // Runs one admin action, showing its error or a confirmation, then refreshes the list.
  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(done);
      await load();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const addUser = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = form.name.trim();
    if (await run(() => api.createUser({ ...form, name }), `Added ${name}. Give them the server address, their email and password.`)) {
      setForm({ name: '', email: '', password: '' });
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] bg-black/80 flex items-end md:items-center justify-center md:p-4 fade-in"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Manage users"
        onClick={(e) => e.stopPropagation()}
        className="w-full md:max-w-[480px] max-h-[90dvh] overflow-y-auto bg-[#242424] rounded-t-2xl md:rounded-xl px-5 pt-5 pb-6"
      >
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-[20px] font-bold text-white">Manage users</h2>
          <button onClick={onClose} aria-label="Close" className="p-1 text-[#a7a7a7] hover:text-white">
            <X size={20} />
          </button>
        </div>
        <p className="text-[13px] text-[#a7a7a7] mb-5">
          Nobody can sign up on their own. Add an account here for each person who should use this server.
        </p>

        {error && <p className="mb-4 text-[13px] text-red-400">{error}</p>}
        {notice && <p className="mb-4 text-[13px] text-emerald-400">{notice}</p>}

        <ul className="flex flex-col mb-6">
          {users === null && !error && (
            <li className="py-3 text-[#a7a7a7]"><Loader2 size={18} className="animate-spin" /></li>
          )}
          {users?.map((u) => (
            <li key={u.id} className="py-3 border-b border-white/[0.08] last:border-0">
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-[15px] text-white">
                    <span className="truncate">{u.name}</span>
                    {u.is_admin && <Shield size={13} className="text-[#a7a7a7] shrink-0" aria-label="Admin" />}
                    {u.id === me?.id && <span className="text-[12px] text-[#a7a7a7]">(you)</span>}
                  </div>
                  <div className="text-[12px] text-[#a7a7a7] truncate">{u.email}</div>
                </div>
                <button
                  disabled={busy}
                  onClick={() => {
                    setResetting(resetting === u.id ? null : u.id);
                    setNewPassword('');
                  }}
                  aria-label={`Reset password for ${u.name}`}
                  title="Reset password"
                  className="p-2 rounded-full text-[#a7a7a7] hover:text-white hover:bg-white/10 disabled:opacity-40"
                >
                  <KeyRound size={17} />
                </button>
                {u.id !== me?.id && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (confirm(`Delete ${u.name}? Their playlists, likes and history are deleted too.`)) {
                        void run(() => api.deleteUser(u.id), `Deleted ${u.name}.`);
                      }
                    }}
                    aria-label={`Delete ${u.name}`}
                    title="Delete account"
                    className="p-2 rounded-full text-[#a7a7a7] hover:text-red-400 hover:bg-white/10 disabled:opacity-40"
                  >
                    <Trash2 size={17} />
                  </button>
                )}
              </div>
              {resetting === u.id && (
                <form
                  className="flex gap-2 mt-2"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const ok = await run(
                      () => api.resetPassword(u.id, newPassword),
                      u.id === me?.id
                        ? 'Password changed. Sign in again with the new one.'
                        : `New password set for ${u.name}. They've been signed out everywhere.`,
                    );
                    if (ok) setResetting(null);
                    // The server signed this account out everywhere, this device included.
                    if (ok && u.id === me?.id) void logout();
                  }}
                >
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder={`New password (${MIN_PASSWORD}+ characters)`}
                    aria-label={`New password for ${u.name}`}
                    className={inputClass}
                    minLength={MIN_PASSWORD}
                    required
                    autoFocus
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="h-11 px-4 rounded-full bg-white text-black text-[14px] font-bold shrink-0 disabled:opacity-50"
                  >
                    Set
                  </button>
                </form>
              )}
            </li>
          ))}
        </ul>

        <form onSubmit={addUser} className="flex flex-col gap-2.5">
          <h3 className="text-[14px] font-semibold text-white">Add a user</h3>
          <input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="Name"
            aria-label="Name"
            className={inputClass}
            required
          />
          <input
            type="email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            placeholder="Email (they sign in with this)"
            aria-label="Email"
            autoComplete="off"
            className={inputClass}
            required
          />
          <input
            type="password"
            autoComplete="new-password"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            placeholder={`Password (${MIN_PASSWORD}+ characters)`}
            aria-label="Password"
            className={inputClass}
            minLength={MIN_PASSWORD}
            required
          />
          <button
            type="submit"
            disabled={busy}
            className="h-11 mt-1 rounded-full bg-white text-black text-[14px] font-bold flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {busy ? <Loader2 size={16} className="animate-spin" /> : <UserPlus size={16} />}
            Add user
          </button>
        </form>
      </div>
    </div>
  );
};
