import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { openArtistByName } from './api';
import { BottomNav } from './components/BottomNav';
import { FullscreenPlayer } from './components/FullscreenPlayer';
import { ImportModal } from './components/ImportModal';
import { InstallBanner } from './components/InstallBanner';
import { UpdateBanner } from './components/UpdateBanner';
import { MiniPlayer } from './components/MiniPlayer';
import { MobileNowPlaying } from './components/MobileNowPlaying';
import { ProfileSheet } from './components/ProfileSheet';
import { PlayerBar } from './components/PlayerBar';
import { QueueDrawer } from './components/QueueDrawer';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { AuthProvider, useAuth } from './context/AuthContext';
import { LibraryProvider } from './context/LibraryContext';
import { PlayerProvider } from './context/PlayerContext';
import { popBackLayer } from './lib/backStack';
import { forgetScannedCode, onScannedCode } from './lib/syncLink';
import { useIsMobile } from './lib/useIsMobile';
import type { AppView, SettingsTab } from './types';
import { DetailView } from './views/DetailView';
import { HomeView } from './views/HomeView';
import { LibraryView } from './views/LibraryView';
import { LocalFilesView } from './views/LocalFilesView';
import { LyricsView } from './views/LyricsView';
import { OnboardingView } from './views/OnboardingView';
import { SearchView } from './views/SearchView';
import { SettingsView } from './views/SettingsView';

const AppShell: React.FC = () => {
  const { isLocal } = useAuth();
  const [history, setHistory] = useState<AppView[]>([{ kind: 'home' }]);
  const [histIdx, setHistIdx] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [mobileLyricsOpen, setMobileLyricsOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const isMobile = useIsMobile();
  const mainRef = useRef<HTMLElement | null>(null);

  const view = history[histIdx];

  // Scroll to top whenever the page changes
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [histIdx, view]);

  const navigate = useCallback(
    (nextView: AppView) => {
      setHistory((prev) => {
        const sliced = prev.slice(0, histIdx + 1);
        return [...sliced, nextView];
      });
      setHistIdx((i) => i + 1);
    },
    [histIdx]
  );

  const goBack = useCallback(() => {
    setHistIdx((i) => Math.max(0, i - 1));
  }, []);

  const goForward = useCallback(() => {
    setHistIdx((i) => Math.min(history.length - 1, i + 1));
  }, [history.length]);

  const handleSearchChange = useCallback(
    (q: string) => {
      setSearchQuery(q);
      if (q.trim() && view.kind !== 'search') {
        navigate({ kind: 'search', initialQuery: q });
      }
    },
    [view.kind, navigate]
  );

  const handleSearchSubmit = useCallback(
    (q: string) => {
      setSearchQuery(q);
      if (view.kind !== 'search') {
        navigate({ kind: 'search', initialQuery: q });
      }
    },
    [view.kind, navigate]
  );

  const handleArtistClick = useCallback(
    (artistName: string) => {
      void openArtistByName(artistName, navigate);
    },
    [navigate]
  );

  const handleToggleLyrics = useCallback(() => {
    if (view.kind === 'lyrics') {
      if (histIdx > 0) goBack();
      else navigate({ kind: 'home' });
    } else {
      navigate({ kind: 'lyrics' });
    }
  }, [view.kind, histIdx, goBack, navigate]);

  // System back (Android gesture / button): close the top-most layer first,
  // then walk back through page history. Returns false only at the root.
  const backRef = useRef<() => boolean>(() => false);
  backRef.current = () => {
    if (popBackLayer()) return true;
    if (profileOpen) return setProfileOpen(false), true;
    if (importOpen) return setImportOpen(false), true;
    if (mobileLyricsOpen) return setMobileLyricsOpen(false), true;
    if (queueOpen) return setQueueOpen(false), true;
    if (fullscreenOpen) return setFullscreenOpen(false), true;
    if (histIdx > 0) return goBack(), true;
    if (view.kind !== 'home') return navigate({ kind: 'home' }), true;
    return false;
  };
  useEffect(() => {
    const w = window as unknown as { __gromBack?: () => boolean };
    w.__gromBack = () => backRef.current();
    return () => {
      delete w.__gromBack;
    };
  }, []);

  const openSettings = useCallback(
    (tab?: SettingsTab) => navigate({ kind: 'settings', tab }),
    [navigate]
  );

  // A scanned sync code: show it in Settings, where the person says yes to it.
  const openSettingsRef = useRef(openSettings);
  openSettingsRef.current = openSettings;
  useEffect(
    () => onScannedCode(() => (isLocal ? openSettingsRef.current('server') : forgetScannedCode())),
    [isLocal]
  );

  const openNowPlaying = useCallback(() => setFullscreenOpen(true), []);

  return (
    <div className="h-[100dvh] w-screen bg-[#121212] md:bg-black text-white flex flex-col overflow-hidden">
      <InstallBanner />
      <UpdateBanner />
      {/* Main body: Full-stage Lyrics OR Sidebar + Center Viewport + Optional Queue Drawer */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {view.kind === 'lyrics' ? (
          <div className="flex-1 min-w-0 h-full flex overflow-hidden">
            <div className="flex-1 min-w-0 h-full">
              <LyricsView onClose={handleToggleLyrics} onArtistClick={handleArtistClick} />
            </div>
            <QueueDrawer
              open={queueOpen}
              onClose={() => setQueueOpen(false)}
              onArtistClick={handleArtistClick}
            />
          </div>
        ) : (
          <>
            <Sidebar
              view={view}
              collapsed={sidebarCollapsed}
              onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
              onNavigate={navigate}
              onOpenImportModal={() => setImportOpen(true)}
            />

            <div className="flex-1 min-w-0 flex flex-col bg-[#121212] md:bg-black overflow-hidden relative">
              <TopBar
                canGoBack={histIdx > 0}
                canGoForward={histIdx < history.length - 1}
                onBack={goBack}
                onForward={goForward}
                searchQuery={searchQuery}
                onSearchChange={handleSearchChange}
                onSearchSubmit={handleSearchSubmit}
                queueOpen={queueOpen}
                onToggleQueue={() => setQueueOpen((v) => !v)}
                lyricsActive={false}
                onToggleLyrics={handleToggleLyrics}
                onOpenFullscreen={() => setFullscreenOpen(true)}
                onOpenSettings={openSettings}
                settingsActive={view.kind === 'settings'}
              />

              <main
                ref={mainRef}
                className="flex-1 min-h-0 overflow-y-auto bg-[#121212] md:bg-black pb-[150px] md:pb-0"
              >
                {view.kind === 'home' && (
                  <HomeView
                    onNavigate={navigate}
                    onOpenImportModal={() => setImportOpen(true)}
                    onOpenProfile={() => setProfileOpen(true)}
                  />
                )}
                {view.kind === 'search' && (
                  <SearchView
                    query={searchQuery}
                    onSelectQuery={(q) => setSearchQuery(q)}
                    onNavigate={navigate}
                    onOpenProfile={() => setProfileOpen(true)}
                  />
                )}
                {view.kind === 'library' && (
                  <LibraryView
                    onNavigate={navigate}
                    onOpenImportModal={() => setImportOpen(true)}
                    onOpenProfile={() => setProfileOpen(true)}
                  />
                )}
                {(view.kind === 'liked' ||
                  view.kind === 'downloads' ||
                  view.kind === 'playlist' ||
                  view.kind === 'album' ||
                  view.kind === 'artist' ||
                  view.kind === 'mix') && (
                  <DetailView view={view} onNavigate={navigate} onBack={goBack} />
                )}
                {view.kind === 'local' && <LocalFilesView onNavigate={navigate} onBack={goBack} />}
                {view.kind === 'settings' && (
                  <SettingsView initialTab={view.tab} onNavigate={navigate} onBack={goBack} />
                )}
              </main>
            </div>

            <QueueDrawer
              open={queueOpen}
              onClose={() => setQueueOpen(false)}
              onArtistClick={handleArtistClick}
            />
          </>
        )}
      </div>

      {/* Desktop player bar */}
      <PlayerBar
        queueOpen={queueOpen}
        onToggleQueue={() => setQueueOpen((v) => !v)}
        lyricsActive={view.kind === 'lyrics'}
        onToggleLyrics={handleToggleLyrics}
        onOpenFullscreen={openNowPlaying}
        onArtistClick={handleArtistClick}
      />

      {/* Phone: floating mini-player + bottom tabs, overlaid on the page */}
      {view.kind !== 'lyrics' && (
        <div className="md:hidden fixed inset-x-0 bottom-0 z-30 pointer-events-none">
          <div className="pointer-events-auto">
            <MiniPlayer onOpen={openNowPlaying} />
          </div>
          <div className="pointer-events-auto">
            <BottomNav view={view} onNavigate={navigate} onCreate={() => setImportOpen(true)} />
          </div>
        </div>
      )}

      {/* Modals & Overlays */}
      <ImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onCreatedPlaylist={(id) => navigate({ kind: 'playlist', id })}
        onImportedLiked={() => navigate({ kind: 'liked' })}
      />
      {isMobile ? (
        <MobileNowPlaying
          open={fullscreenOpen}
          lyricsOpen={mobileLyricsOpen}
          onClose={() => {
            setMobileLyricsOpen(false);
            setFullscreenOpen(false);
          }}
          onOpenLyrics={() => setMobileLyricsOpen(true)}
          onCloseLyrics={() => setMobileLyricsOpen(false)}
          onOpenQueue={() => setQueueOpen(true)}
          onArtistClick={handleArtistClick}
        />
      ) : (
        <FullscreenPlayer
          open={fullscreenOpen}
          onClose={() => setFullscreenOpen(false)}
          onOpenLyrics={() => navigate({ kind: 'lyrics' })}
          onArtistClick={handleArtistClick}
        />
      )}
      <ProfileSheet
        open={profileOpen}
        onClose={() => setProfileOpen(false)}
        onOpenLocalFiles={() => navigate({ kind: 'local' })}
        onOpenSettings={openSettings}
      />
    </div>
  );
};

const AuthGate: React.FC = () => {
  const { user, needsServer, loading } = useAuth();
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);

  if (loading) {
    return (
      <div className="h-screen w-screen bg-black text-white flex items-center justify-center">
        <Loader2 size={20} className="animate-spin text-white/60" />
      </div>
    );
  }

  if (needsServer || !user || (!user.onboarding_completed && !onboardingDismissed)) {
    return <OnboardingView onFinished={() => setOnboardingDismissed(true)} />;
  }

  return (
    <LibraryProvider key={user.id}>
      <PlayerProvider>
        <AppShell />
      </PlayerProvider>
    </LibraryProvider>
  );
};

export const App: React.FC = () => (
  <AuthProvider>
    <AuthGate />
  </AuthProvider>
);

export default App;
