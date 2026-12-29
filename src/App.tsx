import { useEffect, useRef, useState } from 'react';
import { Lobby, type JoinSessionPayload } from './components/Lobby.tsx';
import { WatchRoom } from './components/WatchRoom.tsx';
import { useTheme } from './lib/theme.ts';

function parseUrlInvite(): { roomId: string; secret: string } {
  const params = new URLSearchParams(window.location.search);
  const roomId = params.get('room') || '';
  const hash = window.location.hash;
  let secret = '';
  if (hash.startsWith('#key=')) {
    secret = decodeURIComponent(hash.slice(5));
  }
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
          const key = parsed.searchParams.get('key') || undefined;
          if (roomId && sessionRef.current?.roomId === roomId) {
            return;
          }
          if (roomId) {
            setSession({
              roomId,
              displayName: localStorage.getItem('syncwave:name') || 'Guest',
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
    return () => {
      navigator.serviceWorker.removeEventListener('message', onSwMessage);
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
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

  if (session) {
    return (
      <WatchRoom
        roomId={session.roomId}
        displayName={session.displayName}
        secret={session.secret}
        onLeave={handleLeaveRoom}
      />
    );
  }

  return (
    <>
      <Lobby
        initialRoomId={initialInvite.roomId}
        initialSecret={initialInvite.secret}
        notice={homeNotice}
        onDismissNotice={() => setHomeNotice(null)}
        onJoinRoom={handleJoinRoom}
      />
      {swUpdateReady && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-[80] flex items-center gap-3 px-4 py-2.5 rounded-2xl bg-[#0F172A] border border-[#00E5FF]/40 shadow-2xl text-xs text-white">
          <span>New SyncWave update ready</span>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-2.5 py-1 rounded-lg bg-[#00E5FF] text-[#050811] font-bold"
          >
            Reload
          </button>
        </div>
      )}
    </>
  );
}

export default App;
