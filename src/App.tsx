import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { WifiOff, X } from 'lucide-react';
import { Lobby, type JoinSessionPayload } from './components/Lobby.tsx';
import { getSavedSocialProfile, isPushPreferenceEnabled, subscribeToWebPush } from './lib/socialClient.ts';
import { useTheme } from './lib/theme.ts';

const WatchRoom = lazy(() => import('./components/WatchRoom.tsx'));
declare const __APP_BUILD_ID__: string;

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
  const [session, setSession] = useState<JoinSessionPayload | null>(() => {
    if (initialInvite.roomId) return null;
    try {
      const raw = localStorage.getItem('syncwave:activeSession');
      if (!raw) return null;
      const parsed = JSON.parse(raw) as JoinSessionPayload & { joinedAt?: number };
      if (parsed?.roomId && parsed?.displayName && Date.now() - (parsed.joinedAt || 0) < 2 * 3600_000) {
        return {
          roomId: parsed.roomId,
          displayName: parsed.displayName,
          secret: parsed.secret,
          chatWith: parsed.chatWith,
        };
      }
    } catch {
      // ignore
    }
    return null;
  });
  const sessionRef = useRef<JoinSessionPayload | null>(null);
  sessionRef.current = session;
  const [homeNotice, setHomeNotice] = useState<string | null>(null);
  const [swUpdateReady, setSwUpdateReady] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [offlineModalDismissed, setOfflineModalDismissed] = useState(false);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      setOfflineModalDismissed(false);
    };
    const handleOffline = () => {
      setIsOnline(false);
      setOfflineModalDismissed(false);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [session]);

  useEffect(() => {
    const onPreloadError = () => {
      if (!sessionStorage.getItem('syncwave:chunkReloaded')) {
        sessionStorage.setItem('syncwave:chunkReloaded', '1');
        window.location.reload();
      }
    };
    window.addEventListener('vite:preloadError', onPreloadError);
    return () => window.removeEventListener('vite:preloadError', onPreloadError);
  }, []);

  useEffect(() => {
    if (!session) return;
    let release: (() => void) | undefined;
    const locks = (navigator as Navigator & {
      locks?: { request: (name: string, cb: () => Promise<void>) => Promise<void> };
    }).locks;
    if (locks?.request) {
      void locks
        .request('syncwave-active-session', () => new Promise<void>((resolve) => {
          release = resolve;
        }))
        .catch(() => {});
    }
    return () => {
      release?.();
    };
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
    const swVersion = typeof __APP_BUILD_ID__ !== 'undefined' ? __APP_BUILD_ID__ : 'dev';
    void navigator.serviceWorker
      .register(`/sw.js?v=${encodeURIComponent(swVersion)}`)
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
    try {
      localStorage.setItem(
        'syncwave:activeSession',
        JSON.stringify({ ...payload, joinedAt: Date.now() }),
      );
    } catch {
      // ignore
    }
    const nextUrl = payload.secret
      ? `/?room=${encodeURIComponent(payload.roomId)}#key=${encodeURIComponent(payload.secret)}`
      : `/?room=${encodeURIComponent(payload.roomId)}`;
    window.history.pushState({}, '', nextUrl);
    setSession(payload);
  };

  const handleLeaveRoom = (reason?: string) => {
    localStorage.removeItem('syncwave:activeSession');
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
            isOnline={isOnline}
            onLeave={handleLeaveRoom}
          />
        </Suspense>
      ) : (
        <Lobby
          initialRoomId={initialInvite.roomId}
          initialSecret={initialInvite.secret}
          notice={homeNotice}
          isOnline={isOnline}
          onDismissNotice={() => setHomeNotice(null)}
          onJoinRoom={handleJoinRoom}
        />
      )}
      {!isOnline && !offlineModalDismissed && (
        <div className="fixed inset-0 z-[90] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm syncwave-card rounded-3xl p-6 space-y-5 shadow-2xl border border-[#00E5FF]/35 animate-modal-pop">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3.5">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-rose-500 to-amber-500 flex items-center justify-center text-white shadow-md shrink-0">
                  <WifiOff className="w-5 h-5" />
                </div>
                <div>
                  <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-rose-400">
                    Network Lost
                  </span>
                  <h3 className="text-base font-extrabold text-white leading-tight mt-0.5">
                    No Internet Connection
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOfflineModalDismissed(true)}
                className="p-1.5 rounded-full hover:bg-white/10 text-slate-400 hover:text-white"
                aria-label="Dismiss"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Your device is offline. Sending messages is paused until your Wi-Fi or mobile data reconnects.
            </p>
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => {
                  if (navigator.onLine) {
                    setIsOnline(true);
                    setOfflineModalDismissed(false);
                  }
                }}
                className="flex-1 py-3 rounded-2xl syncwave-cyan-btn text-xs font-bold"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => setOfflineModalDismissed(true)}
                className="px-4 py-3 rounded-2xl bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}
      {!isOnline && offlineModalDismissed && (
        <div className="fixed top-3 left-1/2 -translate-x-1/2 z-[85] px-3.5 py-1.5 rounded-full bg-rose-500/20 border border-rose-500/40 backdrop-blur-md text-[11px] font-semibold text-rose-200 flex items-center gap-1.5 shadow-lg">
          <WifiOff className="w-3.5 h-3.5" />
          <span>No Internet — Reconnecting…</span>
        </div>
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
