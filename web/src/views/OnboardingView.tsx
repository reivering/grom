import React, { useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Disc3,
  FileSpreadsheet,
  Link2,
  Loader2,
  Play,
  Server,
  ShieldAlert,
} from 'lucide-react';
import {
  acceptPlain,
  api,
  getRecentServers,
  isNativeApp,
  isPlainAccepted,
  isReadableByOthers,
  MIN_PASSWORD,
} from '../api';
import { useAuth } from '../context/AuthContext';
import { parseMusicCsv } from '../lib/csv';

const SETUP_GUIDE_URL = 'https://github.com/reivering/grom/blob/main/SETUP.md';

type Step = 'start' | 'server' | 'auth' | 'import';

interface OnboardingViewProps {
  onFinished: () => void;
}

export const OnboardingView: React.FC<OnboardingViewProps> = ({ onFinished }) => {
  const {
    user,
    hasUsers,
    needsSetupCode,
    serverUrl,
    needsServer,
    playLocally,
    connectServer,
    disconnectServer,
    register,
    login,
    completeOnboarding,
  } = useAuth();

  const initialStep: Step = needsServer
    ? isNativeApp()
      ? 'start'
      : 'server'
    : user
      ? 'import'
      : 'auth';

  const [step, setStep] = useState<Step>(initialStep);
  // Like Jellyfin: only a brand-new server lets you create an account (its admin). Everyone else signs in.
  const mode: 'register' | 'login' = hasUsers ? 'login' : 'register';

  // Step 0: Server address (Jellyfin-style)
  const [serverInput, setServerInput] = useState(
    serverUrl || getRecentServers()[0] || ''
  );
  const [serverError, setServerError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const recentServers = getRecentServers();

  // Step 1: Auth form fields
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [setupCode, setSetupCode] = useState('');
  // Accepted for this address, so another one asks again.
  const [plainOk, setPlainOk] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Step 2: Import state
  const [playlistUrl, setPlaylistUrl] = useState('');
  const [importing, setImporting] = useState(false);
  const [importStatus, setImportStatus] = useState<string[]>([]);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleConnectServer = async (targetUrl?: string) => {
    const raw = (targetUrl ?? serverInput).trim();
    if (!raw) return;
    setServerError(null);
    setConnecting(true);
    try {
      await connectServer(raw);
      setStep('auth');
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Could not connect to server');
    } finally {
      setConnecting(false);
    }
  };

  const handlePlayLocally = async () => {
    setServerError(null);
    setConnecting(true);
    try {
      await playLocally();
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Could not open the library on this device');
      setConnecting(false);
    }
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setSubmitting(true);
    try {
      if (mode === 'register') {
        await register(name, email, password, setupCode);
        setStep('import');
      } else {
        const loggedIn = await login(email, password);
        if (loggedIn.onboarding_completed) {
          onFinished();
        } else {
          setStep('import');
        }
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleImportUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = playlistUrl.trim();
    if (!url) return;
    setImportError(null);
    setImporting(true);
    try {
      const resource = await api.resolveUrl(url);
      if (resource.tracks.length === 0) {
        throw new Error('No tracks found at that link');
      }
      await api.createPlaylist({
        title: resource.title,
        subtitle: resource.subtitle ?? undefined,
        description: resource.description ?? undefined,
        cover_url: resource.cover_url ?? undefined,
        source: resource.source,
        external_url: resource.external_url ?? url,
        tracks: resource.tracks,
      });
      setImportStatus((prev) => [
        ...prev,
        `Imported "${resource.title}" (${resource.tracks.length} tracks)`,
      ]);
      setPlaylistUrl('');
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to import link');
    } finally {
      setImporting(false);
    }
  };

  const handleCsvFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setImportError(null);
    setImporting(true);
    try {
      for (const file of Array.from(files)) {
        const text = await file.text();
        const parsed = parseMusicCsv(file.name, text);
        if (parsed.items.length === 0) continue;

        if (parsed.looksLikeLikedSongs) {
          await api.bulkLikeTracks(
            parsed.items.map((item) => ({
              track: item.track,
              liked_at: item.liked_at,
            }))
          );
          setImportStatus((prev) => [
            ...prev,
            `Imported ${parsed.items.length} tracks into Liked Songs`,
          ]);
        } else {
          await api.createPlaylist({
            title: parsed.suggestedTitle,
            source: 'csv',
            tracks: parsed.items.map((item) => item.track),
          });
          setImportStatus((prev) => [
            ...prev,
            `Imported "${parsed.suggestedTitle}" (${parsed.items.length} tracks)`,
          ]);
        }
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to import CSV');
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleFinish = async () => {
    try {
      await completeOnboarding();
    } catch {
      // ignore
    }
    onFinished();
  };

  const warnPlain = isReadableByOthers(serverUrl) && !isPlainAccepted(serverUrl) && plainOk !== serverUrl;

  /** Which server this is, with a way to another one. */
  const serverPill = (
    <div className="flex items-center justify-between gap-2 mb-5 px-3 py-2 rounded-md border border-white/10 bg-[#0a0a0a]">
      <div className="flex items-center gap-2 min-w-0">
        <Server size={13} className="text-[#8e8e8e] shrink-0" />
        <span className="text-[12px] text-white/80 truncate">
          {serverUrl || window.location.origin}
        </span>
      </div>
      <button
        type="button"
        onClick={() => {
          disconnectServer();
          setStep('server');
        }}
        className="text-[11px] font-medium text-[#8e8e8e] hover:text-white shrink-0 transition-colors"
      >
        Change
      </button>
    </div>
  );

  return (
    <div className="h-screen w-screen bg-black text-white flex flex-col items-center justify-center px-6 select-none overflow-y-auto">
      <div className="w-full max-w-[420px] py-10">
        {/* Brand */}
        <div className="flex items-center gap-2.5 mb-8">
          <div className="w-8 h-8 rounded-full bg-white text-black flex items-center justify-center">
            <Disc3 size={18} strokeWidth={2.2} />
          </div>
          <span className="text-[18px] font-bold tracking-tight">Grom</span>
        </div>

        {/* Step indicator */}
        {step !== 'start' && (
          <div className="flex items-center gap-2 mb-6 text-[11px] uppercase tracking-widest text-[#777]">
            <span className={step === 'server' ? 'text-white font-semibold' : ''}>01 Server</span>
            <span>/</span>
            <span className={step === 'auth' ? 'text-white font-semibold' : ''}>02 Account</span>
            <span>/</span>
            <span className={step === 'import' ? 'text-white font-semibold' : ''}>03 Import</span>
          </div>
        )}

        {step === 'start' ? (
          <div>
            <h1 className="text-[28px] font-bold tracking-tight leading-tight mb-6">
              How do you want to listen?
            </h1>

            <button
              type="button"
              autoFocus
              disabled={connecting}
              onClick={() => void handlePlayLocally()}
              className="w-full bg-white text-black font-semibold text-[14px] py-2.5 rounded-full flex items-center justify-center gap-2 hover:opacity-90 disabled:opacity-50 transition-opacity"
            >
              {connecting ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <>
                  <Play size={15} fill="currentColor" />
                  <span>Sign in with publik</span>
                </>
              )}
            </button>
            <p className="text-[13px] text-[#a3a3a3] mt-3">
              Search, play, download and make playlists right away. A code in Settings keeps
              your playlists and likes the same on your other devices.
            </p>

            {serverError && (
              <div className="mt-4 text-[12px] text-red-400 border border-red-500/30 bg-red-500/10 rounded-md px-3 py-2">
                {serverError}
              </div>
            )}

            <button
              type="button"
              disabled={connecting}
              onClick={() => {
                setServerError(null);
                setStep('server');
              }}
              className="mt-8 w-full border border-white/25 font-semibold text-[14px] py-2.5 rounded-full flex items-center justify-center gap-2 hover:border-white/60 disabled:opacity-50 transition-colors"
            >
              <Server size={15} />
              <span>Use your own server</span>
            </button>
            <p className="text-[13px] text-[#a3a3a3] mt-3">
              Host Grom yourself, for you and the people you share it with. No publik account
              needed.{' '}
              <a
                href={SETUP_GUIDE_URL}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-4 hover:text-white transition-colors"
              >
                How to set one up
              </a>
            </p>
          </div>
        ) : step === 'server' ? (
          <div>
            {isNativeApp() && (
              <button
                type="button"
                onClick={() => {
                  setServerError(null);
                  setStep('start');
                }}
                className="mb-4 flex items-center gap-1.5 text-[13px] text-[#a3a3a3] hover:text-white transition-colors"
              >
                <ArrowLeft size={14} />
                <span>Back</span>
              </button>
            )}
            <h1 className="text-[28px] font-bold tracking-tight leading-tight mb-2">
              Connect to your server
            </h1>
            <p className="text-[13px] text-[#8e8e8e] mb-7">
              Enter the address of your self-hosted Grom server (LAN, Tailscale, or domain).
            </p>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleConnectServer();
              }}
              className="flex flex-col gap-4"
            >
              <div>
                <label className="block text-[11px] uppercase tracking-wider text-[#8e8e8e] mb-1.5">
                  Server Address
                </label>
                <div className="flex items-center gap-2.5 bg-[#0a0a0a] border border-white/15 rounded-md px-3.5 focus-within:border-white/50">
                  <Server size={15} className="text-[#777] shrink-0" />
                  <input
                    type="text"
                    required
                    value={serverInput}
                    onChange={(e) => setServerInput(e.target.value)}
                    placeholder="http://192.168.0.15:3002"
                    autoFocus
                    autoCapitalize="none"
                    autoCorrect="off"
                    className="w-full bg-transparent py-2.5 text-[14px] text-white placeholder-[#555] focus:outline-none"
                  />
                </div>
              </div>

              {serverError && (
                <div className="text-[12px] text-red-400 border border-red-500/30 bg-red-500/10 rounded-md px-3 py-2">
                  {serverError}
                </div>
              )}

              <button
                type="submit"
                disabled={connecting || !serverInput.trim()}
                className="mt-1 w-full bg-white text-black font-semibold text-[14px] py-2.5 rounded-full flex items-center justify-center gap-2 hover:opacity-90 disabled:opacity-50 transition-opacity"
              >
                {connecting ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : (
                  <>
                    <span>Connect</span>
                    <ArrowRight size={15} />
                  </>
                )}
              </button>
            </form>

            {recentServers.length > 0 && (
              <div className="mt-7 pt-5 border-t border-white/[0.1]">
                <div className="text-[11px] uppercase tracking-wider text-[#777] mb-2.5">
                  Recent servers
                </div>
                <div className="flex flex-col gap-1.5">
                  {recentServers.map((url) => (
                    <button
                      key={url}
                      type="button"
                      disabled={connecting}
                      onClick={() => {
                        setServerInput(url);
                        void handleConnectServer(url);
                      }}
                      className="w-full text-left flex items-center justify-between gap-2 px-3 py-2 rounded-md border border-white/10 bg-[#0a0a0a] hover:border-white/30 text-[13px] text-white/90 transition-colors"
                    >
                      <span className="truncate">{url}</span>
                      <ArrowRight size={13} className="text-[#777] shrink-0" />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : step === 'auth' && warnPlain ? (
          <div role="alert">
            {serverPill}

            <h1 className="text-[28px] font-bold tracking-tight leading-tight mb-3 flex items-center gap-2.5">
              <ShieldAlert size={26} className="shrink-0 text-amber-400" />
              This connection isn't encrypted
            </h1>
            <p className="text-[13px] text-[#a3a3a3] mb-3">
              The address starts with http://, so anyone on the same network, or on the way to the
              server, can read your password and use your account.
            </p>
            <p className="text-[13px] text-[#a3a3a3] mb-7">
              Go on only over Tailscale, which encrypts it for you, or at home where you trust
              everyone on the Wi-Fi. Otherwise ask whoever runs the server for an https:// address.
            </p>
            <button
              type="button"
              onClick={() => {
                acceptPlain(serverUrl);
                setPlainOk(serverUrl);
              }}
              className="w-full border border-white/25 font-semibold text-[14px] py-2.5 rounded-full hover:border-white/60 transition-colors"
            >
              Continue without encryption
            </button>
          </div>
        ) : step === 'auth' ? (
          <div>
            {serverPill}

            <h1 className="text-[28px] font-bold tracking-tight leading-tight mb-2">
              {mode === 'register' ? 'Set up your server' : 'Welcome back'}
            </h1>
            <p className="text-[13px] text-[#8e8e8e] mb-7">
              {mode === 'register'
                ? "Create the admin account. You'll add everyone else from your profile menu."
                : "Sign in with the account your server's admin gave you."}
            </p>

            <form onSubmit={handleAuthSubmit} className="flex flex-col gap-4">
              {mode === 'register' && needsSetupCode && (
                <div>
                  <label
                    htmlFor="setup-code"
                    className="block text-[11px] uppercase tracking-wider text-[#8e8e8e] mb-1.5"
                  >
                    Setup code
                  </label>
                  <input
                    id="setup-code"
                    type="text"
                    required
                    value={setupCode}
                    onChange={(e) => setSetupCode(e.target.value)}
                    placeholder="ABCD-EFGH-JKMN"
                    autoFocus
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full bg-[#0a0a0a] border border-white/15 rounded-md px-3.5 py-2.5 text-[14px] text-white placeholder-[#555] focus:outline-none focus:border-white/50"
                  />
                  <p className="text-[12px] text-[#8e8e8e] mt-1.5">
                    Your server printed it when it started. It shows that this server is yours.
                  </p>
                </div>
              )}

              {mode === 'register' && (
                <div>
                  <label className="block text-[11px] uppercase tracking-wider text-[#8e8e8e] mb-1.5">
                    Name
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={80}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Cyril"
                    autoFocus={!needsSetupCode}
                    className="w-full bg-[#0a0a0a] border border-white/15 rounded-md px-3.5 py-2.5 text-[14px] text-white placeholder-[#555] focus:outline-none focus:border-white/50"
                  />
                </div>
              )}

              <div>
                <label className="block text-[11px] uppercase tracking-wider text-[#8e8e8e] mb-1.5">
                  Email
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  autoFocus={mode === 'login'}
                  className="w-full bg-[#0a0a0a] border border-white/15 rounded-md px-3.5 py-2.5 text-[14px] text-white placeholder-[#555] focus:outline-none focus:border-white/50"
                />
              </div>

              <div>
                <label className="block text-[11px] uppercase tracking-wider text-[#8e8e8e] mb-1.5">
                  Password
                </label>
                <input
                  type="password"
                  required
                  minLength={mode === 'register' ? MIN_PASSWORD : undefined}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'register' ? `At least ${MIN_PASSWORD} characters` : 'Your password'}
                  className="w-full bg-[#0a0a0a] border border-white/15 rounded-md px-3.5 py-2.5 text-[14px] text-white placeholder-[#555] focus:outline-none focus:border-white/50"
                />
              </div>

              {authError && (
                <div className="text-[12px] text-red-400 border border-red-500/30 bg-red-500/10 rounded-md px-3 py-2">
                  {authError}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="mt-2 w-full bg-white text-black font-semibold text-[14px] py-2.5 rounded-full flex items-center justify-center gap-2 hover:opacity-90 disabled:opacity-50 transition-opacity"
              >
                {submitting ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : (
                  <>
                    <span>{mode === 'register' ? 'Continue' : 'Sign in'}</span>
                    <ArrowRight size={15} />
                  </>
                )}
              </button>
            </form>
          </div>
        ) : (
          <div>
            <h1 className="text-[28px] font-bold tracking-tight leading-tight mb-2">
              Bring your playlists{user?.name ? `, ${user.name}` : ''}
            </h1>
            <p className="text-[13px] text-[#8e8e8e] mb-7">
              Import a Spotify or YouTube Music link, or drop Exportify CSV files to seed your taste profile right away.
            </p>

            {/* Paste Spotify / YouTube link */}
            <form onSubmit={handleImportUrl} className="mb-5">
              <label className="block text-[11px] uppercase tracking-wider text-[#8e8e8e] mb-1.5">
                Spotify or YouTube Playlist Link
              </label>
              <div className="flex gap-2">
                <div className="flex-1 flex items-center gap-2 bg-[#0a0a0a] border border-white/15 rounded-md px-3">
                  <Link2 size={14} className="text-[#777] shrink-0" />
                  <input
                    type="url"
                    value={playlistUrl}
                    onChange={(e) => setPlaylistUrl(e.target.value)}
                    placeholder="https://open.spotify.com/playlist/..."
                    className="w-full bg-transparent py-2.5 text-[13px] text-white placeholder-[#555] focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={importing || !playlistUrl.trim()}
                  className="px-4 py-2.5 rounded-md border border-white/20 text-[13px] font-medium text-white hover:bg-white hover:text-black disabled:opacity-40 transition-colors"
                >
                  Import
                </button>
              </div>
            </form>

            {/* Drop CSV files */}
            <div className="mb-5">
              <label className="block text-[11px] uppercase tracking-wider text-[#8e8e8e] mb-1.5">
                Or Import Spotify CSV Files
              </label>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                multiple
                onChange={(e) => void handleCsvFiles(e.target.files)}
                className="hidden"
              />
              <button
                type="button"
                disabled={importing}
                onClick={() => fileInputRef.current?.click()}
                className="w-full border border-dashed border-white/20 hover:border-white/50 rounded-md py-5 px-4 flex flex-col items-center gap-1.5 text-[#a3a3a3] hover:text-white transition-colors"
              >
                {importing ? (
                  <Loader2 size={18} className="animate-spin text-white" />
                ) : (
                  <FileSpreadsheet size={18} />
                )}
                <span className="text-[13px] font-medium">
                  Choose Liked_Songs.csv or playlist CSVs
                </span>
                <span className="text-[11px] text-[#666]">Supports multiple files at once</span>
              </button>
            </div>

            {importStatus.length > 0 && (
              <div className="mb-5 flex flex-col gap-1.5">
                {importStatus.map((msg, i) => (
                  <div
                    key={i}
                    className="flex items-center gap-2 text-[12px] text-white bg-white/[0.06] border border-white/10 rounded px-3 py-2"
                  >
                    <Check size={14} className="shrink-0" />
                    <span className="truncate">{msg}</span>
                  </div>
                ))}
              </div>
            )}

            {importError && (
              <div className="mb-5 text-[12px] text-red-400 border border-red-500/30 bg-red-500/10 rounded-md px-3 py-2">
                {importError}
              </div>
            )}

            <button
              type="button"
              onClick={() => void handleFinish()}
              className="w-full bg-white text-black font-semibold text-[14px] py-2.5 rounded-full flex items-center justify-center gap-2 hover:opacity-90 transition-opacity"
            >
              <span>{importStatus.length > 0 ? 'Start listening' : 'Skip for now'}</span>
              <ArrowRight size={15} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
