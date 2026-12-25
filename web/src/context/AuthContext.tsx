import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  api,
  getAuthToken,
  getServerUrl,
  isLocalMode,
  isNativeApp,
  leaveLocalMode,
  probeServer,
  renewMediaToken,
  setAuthToken,
  setServerUrl,
  signOutOfPublik,
  startLocalMode,
} from '../api';
import { kvForget } from '../lib/downloads';
import { setOwner } from '../lib/owner';
import { forgetRecentSearches } from '../lib/recentSearches';
import type { AuthUser } from '../types';

interface AuthContextValue {
  user: AuthUser | null;
  hasUsers: boolean;
  /** The first account of a new server takes a code that only whoever runs it can see. */
  needsSetupCode: boolean;
  serverUrl: string;
  needsServer: boolean;
  /** Playing without a server: the library lives in the app. */
  isLocal: boolean;
  loading: boolean;
  playLocally: () => Promise<void>;
  connectServer: (rawUrl: string) => Promise<string>;
  disconnectServer: () => void;
  register: (name: string, email: string, password: string, setupCode: string) => Promise<AuthUser>;
  login: (email: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  completeOnboarding: () => Promise<void>;
  refreshAuth: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const CACHED_USER_KEY = 'grom_cached_user';

const currentServer = () => (isLocalMode() ? 'local' : getServerUrl() || window.location.origin);

/** Who was signed in last, for starting with no connection. Only on the server it was on. */
function cachedUser(): AuthUser | null {
  try {
    const { server, user } = JSON.parse(localStorage.getItem(CACHED_USER_KEY) ?? '{}');
    return server === currentServer() && user?.id ? user : null;
  } catch {
    return null;
  }
}

/** What this device keeps from now on belongs to this account. */
function remember(user: AuthUser) {
  localStorage.setItem(CACHED_USER_KEY, JSON.stringify({ server: currentServer(), user }));
  setOwner(ownerOf(user));
}

const ownerOf = (user: AuthUser) => (isLocalMode() ? 'local' : `${currentServer()} ${user.id}`);

/** Ends the session, also on the server, and deletes what the account left on this device. The
 * library in the app stays, and so do downloads: only the same account sees those again. */
function forgetAccount() {
  const user = cachedUser();
  if (!isLocalMode()) {
    // Reads the address and token before they go, below.
    if (getAuthToken()) void api.logout().catch(() => {});
    if (user) {
      void kvForget(ownerOf(user));
      forgetRecentSearches(user.id);
    }
  }
  setAuthToken(null);
  localStorage.removeItem(CACHED_USER_KEY);
  setOwner(null);
}

/** The local account has no name, email or server to manage. */
const forDisplay = (user: AuthUser | null): AuthUser | null =>
  user && isLocalMode()
    ? { ...user, name: user.name || 'You', email: 'Signed in with publik', is_admin: false }
    : user;

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [hasUsers, setHasUsers] = useState(false);
  const [needsSetupCode, setNeedsSetupCode] = useState(false);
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
      if (res.user) {
        await renewMediaToken();
        remember(res.user);
      } else {
        forgetAccount();
      }
      setUser(forDisplay(res.user));
      setHasUsers(res.has_users);
      setNeedsSetupCode(Boolean(res.setup_code_required));
      setNeedsServer(false);
    } catch (err) {
      // Server unreachable (no network): keep the last signed-in user so downloaded
      // songs and the cached library still work offline.
      const cached = cachedUser();
      const noConnection = !(err as { status?: number }).status;
      if (noConnection && cached && getAuthToken()) {
        remember(cached);
        setUser(forDisplay(cached));
        setHasUsers(true);
        setNeedsServer(false);
        return;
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

  // Before the token for songs and covers runs out.
  useEffect(() => {
    if (!user) return;
    const renew = () => void (document.hidden || renewMediaToken());
    const timer = window.setInterval(renew, 3600_000);
    document.addEventListener('visibilitychange', renew);
    window.addEventListener('online', renew);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', renew);
      window.removeEventListener('online', renew);
    };
  }, [user]);

  const playLocally = useCallback(async () => {
    forgetAccount();
    await startLocalMode(true);
    await refreshAuth();
  }, [refreshAuth]);

  const connectServer = useCallback(async (rawUrl: string) => {
    const verified = await probeServer(rawUrl);
    forgetAccount();
    leaveLocalMode();
    setServerUrl(verified);
    setServerUrlState(verified);
    setNeedsServer(false);
    setUser(null);
    try {
      const res = await api.getAuthMe();
      setHasUsers(res.has_users);
      setNeedsSetupCode(Boolean(res.setup_code_required));
    } catch {
      setHasUsers(false);
      setNeedsSetupCode(false);
    }
    return verified;
  }, []);

  const disconnectServer = useCallback(() => {
    forgetAccount();
    if (isLocalMode()) {
      leaveLocalMode();
      setServerUrlState('');
    }
    setUser(null);
    setNeedsServer(true);
  }, []);

  const signedIn = useCallback(async (res: { token: string; user: AuthUser }) => {
    setAuthToken(res.token);
    await renewMediaToken();
    remember(res.user);
    setUser(res.user);
    setHasUsers(true);
    return res.user;
  }, []);

  const register = useCallback(
    async (name: string, email: string, password: string, setupCode: string) =>
      signedIn(await api.register({ name, email, password, setup_code: setupCode || undefined })),
    [signedIn]
  );

  const login = useCallback(
    async (email: string, password: string) => signedIn(await api.login({ email, password })),
    [signedIn]
  );

  const logout = useCallback(async () => {
    if (isLocalMode()) {
      if (!window.confirm('Sign out of publik? Your library and downloads stay on this device.')) return;
      await signOutOfPublik();
      disconnectServer();
      return;
    }
    forgetAccount();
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
        needsSetupCode,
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
