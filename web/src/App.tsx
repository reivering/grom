import React, { useCallback, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { openArtistByName } from './api';
import { BottomNav } from './components/BottomNav';
import { FullscreenPlayer } from './components/FullscreenPlayer';
import { ImportModal } from './components/ImportModal';
import { PlayerBar } from './components/PlayerBar';
import { QueueDrawer } from './components/QueueDrawer';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { AuthProvider, useAuth } from './context/AuthContext';
import { LibraryProvider } from './context/LibraryContext';
import { PlayerProvider } from './context/PlayerContext';
import type { AppView } from './types';
import { DetailView } from './views/DetailView';
import { HomeView } from './views/HomeView';
import { LibraryView } from './views/LibraryView';
import { LyricsView } from './views/LyricsView';
import { OnboardingView } from './views/OnboardingView';
import { SearchView } from './views/SearchView';

const AppShell: React.FC = () => {
  const [history, setHistory] = useState<AppView[]>([{ kind: 'home' }]);
  const [histIdx, setHistIdx] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);

  const view = history[histIdx];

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

  return (
    <div className="h-screen w-screen bg-black text-white flex flex-col overflow-hidden">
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

            <div className="flex-1 min-w-0 flex flex-col bg-black overflow-hidden">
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
              />

              <main className="flex-1 min-h-0 overflow-y-auto bg-black">
                {view.kind === 'home' && (
                  <HomeView
                    onNavigate={navigate}
                    onOpenImportModal={() => setImportOpen(true)}
                  />
                )}
                {view.kind === 'search' && (
                  <SearchView
                    query={searchQuery}
                    onSelectQuery={(q) => setSearchQuery(q)}
                    onNavigate={navigate}
                  />
                )}
                {view.kind === 'library' && (
                  <LibraryView
                    onNavigate={navigate}
                    onOpenImportModal={() => setImportOpen(true)}
                  />
                )}
                {(view.kind === 'liked' ||
                  view.kind === 'playlist' ||
                  view.kind === 'album' ||
                  view.kind === 'artist') && (
                  <DetailView view={view} onNavigate={navigate} />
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

      {/* Bottom fixed OLED Player Bar (Mini-Player on mobile, full bar on desktop) */}
      <PlayerBar
        queueOpen={queueOpen}
        onToggleQueue={() => setQueueOpen((v) => !v)}
        lyricsActive={view.kind === 'lyrics'}
        onToggleLyrics={handleToggleLyrics}
        onOpenFullscreen={() => setFullscreenOpen(true)}
        onArtistClick={handleArtistClick}
      />

      {/* Mobile Bottom Navigation Bar */}
      {view.kind !== 'lyrics' && <BottomNav view={view} onNavigate={navigate} />}

      {/* Modals & Overlays */}
      <ImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onCreatedPlaylist={(id) => navigate({ kind: 'playlist', id })}
        onImportedLiked={() => navigate({ kind: 'liked' })}
      />
      <FullscreenPlayer
        open={fullscreenOpen}
        onClose={() => setFullscreenOpen(false)}
        onOpenLyrics={() => navigate({ kind: 'lyrics' })}
        onArtistClick={handleArtistClick}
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
