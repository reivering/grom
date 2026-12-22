import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  api,
  getAuthToken,
  getServerUrl,
  isLocalMode,
  isNativeApp,
  leaveLocalMode,
  probeServer,
  setAuthToken,
  setServerUrl,
  signOutOfPublik,
  startLocalMode,
} from '../api';
import type { AuthUser } from '../types';

interface AuthContextValue {
  user: AuthUser | null;
  hasUsers: boolean;
  serverUrl: string;
  needsServer: boolean;
  /** Playing without a server: the library lives in the app. */
  isLocal: boolean;
  loading: boolean;
  playLocally: () => Promise<void>;
  connectServer: (rawUrl: string) => Promise<string>;
  disconnectServer: () => void;
  register: (name: string, email: string, password: string) => Promise<AuthUser>;
  login: (email: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  completeOnboarding: () => Promise<void>;
  refreshAuth: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const CACHED_USER_KEY = 'grom_cached_user';

/** The local account has no name, email or server to manage. */
const forDisplay = (user: AuthUser | null): AuthUser | null =>
  user && isLocalMode()
    ? { ...user, name: user.name || 'You', email: 'Signed in with publik', is_admin: false }
    : user;

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [hasUsers, setHasUsers] = useState(false);
  const [serverUrl, setServerUrlState] = useState<string>(() => getServerUrl());
  const [needsServer, setNeedsServer] = useState<boolean>(() => isNativeApp() && !getServerUrl());
  const [loading, setLoading] = useState(true);

  const refreshAuth = useCallback(async () => {
    if (isLocalMode()) {
      try {
        await startLocalMode();
      } catch (err) {
        console.error(err);
        setUser(null);
        setNeedsServer(true);
        setLoading(false);
        return;
      }
    }
    if (isNativeApp() && !getServerUrl()) {
      setUser(null);
      setNeedsServer(true);
      setLoading(false);
      return;
    }
    try {
      const res = await api.getAuthMe();
      setUser(forDisplay(res.user));
      setHasUsers(res.has_users);
      setNeedsServer(false);
      if (res.user) localStorage.setItem(CACHED_USER_KEY, JSON.stringify(res.user));
      else localStorage.removeItem(CACHED_USER_KEY);
    } catch (err) {
      // Server unreachable (no network): keep the last signed-in user so downloaded
      // songs and the cached library still work offline.
      const cached = localStorage.getItem(CACHED_USER_KEY);
      const noConnection = !(err as { status?: number }).status;
      if (noConnection && cached && getAuthToken()) {
        try {
          setUser(JSON.parse(cached));
          setNeedsServer(false);
          return;
        } catch {
          // fall through
        }
      }
      setUser(null);
      if (isNativeApp()) {
        setNeedsServer(true);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  const playLocally = useCallback(async () => {
    await startLocalMode(true);
    await refreshAuth();
  }, [refreshAuth]);

  const connectServer = useCallback(async (rawUrl: string) => {
    const verified = await probeServer(rawUrl);
    leaveLocalMode();
    setServerUrl(verified);
    setServerUrlState(verified);
    setNeedsServer(false);
    setAuthToken(null);
    setUser(null);
    try {
      const res = await api.getAuthMe();
      setHasUsers(res.has_users);
    } catch {
      setHasUsers(false);
    }
    return verified;
  }, []);

  const disconnectServer = useCallback(() => {
    if (isLocalMode()) {
      leaveLocalMode();
      setServerUrlState('');
    }
    setAuthToken(null);
    setUser(null);
    setNeedsServer(true);
  }, []);

  const register = useCallback(async (name: string, email: string, password: string) => {
    const res = await api.register({ name, email, password });
    setAuthToken(res.token);
    setUser(res.user);
    setHasUsers(true);
    return res.user;
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const res = await api.login({ email, password });
    setAuthToken(res.token);
    setUser(res.user);
    setHasUsers(true);
    return res.user;
  }, []);

  const logout = useCallback(async () => {
    if (isLocalMode()) {
      if (!window.confirm('Sign out of publik? Your library and downloads stay on this device.')) return;
      await signOutOfPublik();
      localStorage.removeItem(CACHED_USER_KEY);
      disconnectServer();
      return;
    }
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setAuthToken(null);
    localStorage.removeItem(CACHED_USER_KEY);
    setUser(null);
  }, [disconnectServer]);

  const completeOnboarding = useCallback(async () => {
    await api.completeOnboarding();
    setUser((prev) => (prev ? { ...prev, onboarding_completed: true } : null));
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        hasUsers,
        serverUrl,
        needsServer,
        isLocal: user !== null && isLocalMode(),
        loading,
        playLocally,
        connectServer,
        disconnectServer,
        register,
        login,
        logout,
        completeOnboarding,
        refreshAuth,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
