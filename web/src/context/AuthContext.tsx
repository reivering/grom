import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  api,
  getServerUrl,
  isNativeApp,
  probeServer,
  setAuthToken,
  setServerUrl,
} from '../api';
import type { AuthUser } from '../types';

interface AuthContextValue {
  user: AuthUser | null;
  hasUsers: boolean;
  serverUrl: string;
  needsServer: boolean;
  loading: boolean;
  connectServer: (rawUrl: string) => Promise<string>;
  disconnectServer: () => void;
  register: (name: string, email: string, password: string) => Promise<AuthUser>;
  login: (email: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  completeOnboarding: () => Promise<void>;
  refreshAuth: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [hasUsers, setHasUsers] = useState(false);
  const [serverUrl, setServerUrlState] = useState<string>(() => getServerUrl());
  const [needsServer, setNeedsServer] = useState<boolean>(() => isNativeApp() && !getServerUrl());
  const [loading, setLoading] = useState(true);

  const refreshAuth = useCallback(async () => {
    if (isNativeApp() && !getServerUrl()) {
      setUser(null);
      setNeedsServer(true);
      setLoading(false);
      return;
    }
    try {
      const res = await api.getAuthMe();
      setUser(res.user);
      setHasUsers(res.has_users);
      setNeedsServer(false);
    } catch {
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

  const connectServer = useCallback(async (rawUrl: string) => {
    const verified = await probeServer(rawUrl);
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
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setAuthToken(null);
    setUser(null);
  }, []);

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
        loading,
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
