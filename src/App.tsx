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
    return () => navigator.serviceWorker.removeEventListener('message', onSwMessage);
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
    <Lobby
      initialRoomId={initialInvite.roomId}
      initialSecret={initialInvite.secret}
      notice={homeNotice}
      onDismissNotice={() => setHomeNotice(null)}
      onJoinRoom={handleJoinRoom}
    />
  );
}

export default App;
