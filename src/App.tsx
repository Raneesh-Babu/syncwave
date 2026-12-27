import { useEffect, useState } from 'react';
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
