import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Lobby, type JoinSessionPayload } from './components/Lobby.tsx';
import { getSavedSocialProfile, isPushPreferenceEnabled, subscribeToWebPush } from './lib/socialClient.ts';
import { useTheme } from './lib/theme.ts';

const WatchRoom = lazy(() => import('./components/WatchRoom.tsx'));

function extractKeyFromUrl(parsed: URL): string {
  const queryKey = parsed.searchParams.get('key');
  if (queryKey) return queryKey;
  if (parsed.hash.startsWith('#key=')) {
    return decodeURIComponent(parsed.hash.slice(5));
  }
  return '';
}

function parseUrlInvite(): { roomId: string; secret: string } {
  const parsed = new URL(window.location.href);
  const roomId = parsed.searchParams.get('room') || '';
  const secret = extractKeyFromUrl(parsed);
  return { roomId, secret };
}

export function App() {
  useTheme();
  const initialInvite = parseUrlInvite();
  const [session, setSession] = useState<JoinSessionPayload | null>(null);
  const sessionRef = useRef<JoinSessionPayload | null>(null);
  sessionRef.current = session;
  const [homeNotice, setHomeNotice] = useState<string | null>(null);
  const [swUpdateReady, setSwUpdateReady] = useState(false);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [session]);

  useEffect(() => {
    const handlePop = () => {
      const { roomId } = parseUrlInvite();
      if (!roomId) {
        setSession(null);
      }
    };
    window.addEventListener('popstate', handlePop);
    return () => window.removeEventListener('popstate', handlePop);
  }, []);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | null;
      if (data?.type !== 'SYNCWAVE_NAVIGATE' || !data.url) return;
      if (data.url.includes('tab=friends')) {
        window.history.replaceState({}, '', data.url);
        setSession(null);
      } else if (data.url.includes('chatWith=')) {
        try {
          const parsed = new URL(data.url, window.location.origin);
          const chatWith = (parsed.searchParams.get('chatWith') || '').toLowerCase().trim();
          const current = sessionRef.current;
          if (current && current.chatWith?.toLowerCase() === chatWith) {
            // Already inside this friend's Private Chat Room — keep existing messages intact!
            return;
          }
        } catch {
          // ignore
        }
        window.history.replaceState({}, '', data.url);
        setSession(null);
      } else if (data.url.includes('room=')) {
        try {
          const parsed = new URL(data.url, window.location.origin);
          const roomId = parsed.searchParams.get('room');
          const key = extractKeyFromUrl(parsed) || undefined;
          if (roomId && sessionRef.current?.roomId === roomId) {
            return;
          }
          if (roomId) {
            const savedProfile = getSavedSocialProfile();
            const name =
              localStorage.getItem('syncwave:name') ||
              savedProfile?.displayName ||
              'Guest';
            handleJoinRoom({
              roomId,
              displayName: name,
              secret: key,
            });
          }
        } catch {
          // ignore
        }
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    let hadController = Boolean(navigator.serviceWorker.controller);
    const onControllerChange = () => {
      if (hadController) setSwUpdateReady(true);
      hadController = true;
    };
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);

    let activeReg: ServiceWorkerRegistration | null = null;
    void navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        activeReg = reg;
        if (reg.waiting && hadController) {
          setSwUpdateReady(true);
        }
        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && hadController) {
              setSwUpdateReady(true);
            }
          });
        });
      })
      .catch(() => {});

    const onVisUpdate = () => {
      if (document.visibilityState === 'visible') {
        void activeReg?.update().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onVisUpdate);

    // Ensure Web Push stays synced even if the app was launched straight into a room
    const saved = getSavedSocialProfile();
    if (
      saved &&
      isPushPreferenceEnabled() &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted'
    ) {
      void subscribeToWebPush(saved.userToken);
    }

    return () => {
      navigator.serviceWorker.removeEventListener('message', onSwMessage);
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      document.removeEventListener('visibilitychange', onVisUpdate);
    };
  }, []);

  const handleJoinRoom = (payload: JoinSessionPayload) => {
    setHomeNotice(null);
    const nextUrl = payload.secret
      ? `/?room=${encodeURIComponent(payload.roomId)}#key=${encodeURIComponent(payload.secret)}`
      : `/?room=${encodeURIComponent(payload.roomId)}`;
    window.history.pushState({}, '', nextUrl);
    setSession(payload);
  };

  const handleLeaveRoom = (reason?: string) => {
    window.history.replaceState({}, '', '/');
    setSession(null);
    if (reason) {
      setHomeNotice(reason);
    }
  };

  return (
    <>
      {session ? (
        <Suspense
          fallback={
            <div className="min-h-screen bg-[#080C16] text-slate-300 flex items-center justify-center text-xs">
              Loading room…
            </div>
          }
        >
          <WatchRoom
            roomId={session.roomId}
            displayName={session.displayName}
            secret={session.secret}
            onLeave={handleLeaveRoom}
          />
        </Suspense>
      ) : (
        <Lobby
          initialRoomId={initialInvite.roomId}
          initialSecret={initialInvite.secret}
          notice={homeNotice}
          onDismissNotice={() => setHomeNotice(null)}
          onJoinRoom={handleJoinRoom}
        />
      )}
      {swUpdateReady && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-[80] syncwave-card flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl border border-[#00E5FF]/40 shadow-2xl text-xs text-white max-w-[92vw]">
          <span className="truncate">New SyncWave update ready</span>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-2.5 py-1 rounded-lg syncwave-cyan-btn font-bold shrink-0"
          >
            Reload
          </button>
          <button
            type="button"
            onClick={() => setSwUpdateReady(false)}
            className="px-1.5 py-1 rounded-lg text-slate-400 hover:text-white shrink-0"
            aria-label="Dismiss update banner"
          >
            ✕
          </button>
        </div>
      )}
    </>
  );
}

export default App;
