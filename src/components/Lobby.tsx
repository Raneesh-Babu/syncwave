import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Bell,
  Bookmark,
  Calendar,
  Check,
  ClipboardPaste,
  Compass,
  Download,
  FileVideo,
  Globe,
  HardDrive,
  KeyRound,
  Lock,
  Moon,
  Plus,
  Search,
  Settings,
  Shield,
  Sparkles,
  Sun,
  User,
  Users,
  X,
  Youtube,
} from 'lucide-react';
import type {
  PublicRoomSummary,
  RoomVisibility,
  ScheduledParty,
} from '../../shared/protocol.ts';
import { deriveAuthVerifier, generateSecureSecret } from '../lib/crypto.ts';
import { formatTime, parseMediaUrl } from '../lib/mediaUtils.ts';
import { useTheme } from '../lib/theme.ts';

declare const __APP_BUILD_ID__: string;
declare const __APP_BUILD_TIME__: string;

export interface JoinSessionPayload {
  roomId: string;
  displayName: string;
  secret?: string;
}

interface LobbyProps {
  initialRoomId?: string;
  initialSecret?: string;
  notice?: string | null;
  onDismissNotice?: () => void;
  onJoinRoom: (payload: JoinSessionPayload) => void;
}

type NavTab = 'discover' | 'parties' | 'friends' | 'settings';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const Lobby: React.FC<LobbyProps> = ({
  initialRoomId = '',
  initialSecret = '',
  notice = null,
  onDismissNotice,
  onJoinRoom,
}) => {
  const [theme, toggleTheme] = useTheme();
  const [activeNav, setActiveNav] = useState<NavTab>('discover');
  const [displayName, setDisplayName] = useState(
    () => localStorage.getItem('syncwave:name') || '',
  );

  // Quick Join state
  const [joinCode, setJoinCode] = useState(initialRoomId);
  const [joinSecret, setJoinSecret] = useState(initialSecret);
  const [joinNeedsKey, setJoinNeedsKey] = useState(false);
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  // Search & Notifications
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Create Party Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [lastRoom, setLastRoom] = useState<{
    roomId: string;
    roomName: string;
    secret?: string;
    joinedAt: number;
  } | null>(() => {
    try {
      const raw = localStorage.getItem('syncwave:lastRoom');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed?.roomId && Date.now() - (parsed.joinedAt || 0) < 6 * 3600_000) {
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  });
  const [watchlist, setWatchlist] = useState<
    { sourceType: string; sourceUrl: string; sourceTitle: string; savedAt: number }[]
  >(() => {
    try {
      return JSON.parse(localStorage.getItem('syncwave:watchlist') || '[]');
    } catch {
      return [];
    }
  });
  const [roomName, setRoomName] = useState('');
  const [visibility, setVisibility] = useState<RoomVisibility>('private');
  const [passphrase, setPassphrase] = useState(() => generateSecureSecret(10));
  const [initialMediaUrl, setInitialMediaUrl] = useState('');
  const [maxViewers, setMaxViewers] = useState<number | null>(6);
  const [startInLobby, setStartInLobby] = useState(true);
  const [chatOnlyMode, setChatOnlyMode] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Schedule Party Modal
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [schedTitle, setSchedTitle] = useState('');
  const [schedTime, setSchedTime] = useState('Tonight • 8:00 PM');

  // Live data
  const [publicRooms, setPublicRooms] = useState<PublicRoomSummary[]>([]);
  const [scheduledParties, setScheduledParties] = useState<ScheduledParty[]>([]);
  const [rsvpedIds, setRsvpedIds] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem('syncwave:rsvps') || '[]'));
    } catch {
      return new Set();
    }
  });
  const [loadingRooms, setLoadingRooms] = useState(true);

  const [recentParties, setRecentParties] = useState<Array<{ id: string; name: string; at: number }>>(() => {
    try {
      return JSON.parse(sessionStorage.getItem('syncwave:history') || '[]');
    } catch {
      return [];
    }
  });

  const [friendNames, setFriendNames] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('syncwave:friends') || '[]');
    } catch {
      return [];
    }
  });
  const [newFriendInput, setNewFriendInput] = useState('');
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(display-mode: standalone)').matches,
  );

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setIsInstalled(true);
      setInstallPrompt(null);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const handleInstallApp = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const { outcome } = await installPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
    }
    setInstallPrompt(null);
  };

  const saveDisplayName = (name: string) => {
    setDisplayName(name);
    localStorage.setItem('syncwave:name', name);
  };

  const recordRecentParty = (id: string, name: string) => {
    const next = [{ id, name, at: Date.now() }, ...recentParties.filter((p) => p.id !== id)].slice(0, 10);
    setRecentParties(next);
    sessionStorage.setItem('syncwave:history', JSON.stringify(next));
  };

  const fetchLobbyData = useCallback(async () => {
    try {
      const [roomsRes, schedRes] = await Promise.all([
        fetch('/api/rooms'),
        fetch('/api/scheduled'),
      ]);
      if (roomsRes.ok) {
        const data = (await roomsRes.json()) as { rooms: PublicRoomSummary[] };
        setPublicRooms(data.rooms);
      }
      if (schedRes.ok) {
        const sData = (await schedRes.json()) as { scheduled: ScheduledParty[] };
        setScheduledParties(sData.scheduled);
      }
    } catch {
      // ignore transient error
    } finally {
      setLoadingRooms(false);
    }
  }, []);

  useEffect(() => {
    fetchLobbyData();
    const timer = setInterval(fetchLobbyData, 5000);
    return () => clearInterval(timer);
  }, [fetchLobbyData]);

  useEffect(() => {
    if (initialRoomId) {
      fetch(`/api/rooms/${encodeURIComponent(initialRoomId)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((meta: { visibility?: RoomVisibility } | null) => {
          if (meta?.visibility === 'private' && !initialSecret) {
            setJoinNeedsKey(true);
          }
        })
        .catch(() => {});
    }
  }, [initialRoomId, initialSecret]);

  const handleJoinCodeChange = (val: string) => {
    setJoinError(null);
    const trimmed = val.trim();
    if (trimmed.includes('room=')) {
      try {
        const parsed = new URL(
          trimmed.startsWith('http')
            ? trimmed
            : `${window.location.origin}${trimmed.startsWith('/') ? '' : '/'}${trimmed}`,
        );
        const extractedId = parsed.searchParams.get('room');
        if (extractedId) {
          setJoinCode(extractedId);
          if (parsed.hash.startsWith('#key=')) {
            setJoinSecret(decodeURIComponent(parsed.hash.slice(5)));
            setJoinNeedsKey(true);
          }
          return;
        }
      } catch {
        // fall through
      }
    }
    setJoinCode(val);
  };

  const handlePasteCode = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) handleJoinCodeChange(text);
    } catch {
      setJoinError('Clipboard permission denied. Paste manually.');
    }
  };

  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setJoinError(null);
    const cleanId = joinCode.trim().toUpperCase();
    const cleanName = displayName.trim() || 'Guest';
    if (!cleanId) {
      setJoinError('Enter a Party Code (e.g. SYNC-8492).');
      return;
    }
    saveDisplayName(cleanName);
    setJoining(true);

    try {
      const metaRes = await fetch(`/api/rooms/${encodeURIComponent(cleanId)}`);
      if (!metaRes.ok) {
        setJoinError('Party not found or expired.');
        return;
      }
      const meta = (await metaRes.json()) as { name: string; visibility: RoomVisibility; roomLocked?: boolean };
      if (meta.roomLocked) {
        setJoinError('This party is locked by the host.');
        return;
      }

      if (meta.visibility === 'private') {
        setJoinNeedsKey(true);
        if (!joinSecret.trim()) {
          setJoinError('Private party: enter its passphrase or invite key.');
          return;
        }
        const authVerifier = await deriveAuthVerifier(joinSecret.trim());
        const verifyRes = await fetch(`/api/rooms/${encodeURIComponent(cleanId)}/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ authVerifier }),
        });
        if (!verifyRes.ok) {
          setJoinError('Incorrect passphrase or party key.');
          return;
        }
      }

      recordRecentParty(cleanId, meta.name);
      onJoinRoom({
        roomId: cleanId,
        displayName: cleanName,
        secret: meta.visibility === 'private' ? joinSecret.trim() : undefined,
      });
    } catch {
      setJoinError('Failed to connect to party.');
    } finally {
      setJoining(false);
    }
  };

  const handleCreateParty = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    const cleanName = displayName.trim() || 'Host';
    saveDisplayName(cleanName);

    if (visibility === 'private' && passphrase.trim().length < 4) {
      setCreateError('Passphrase must be at least 4 characters.');
      return;
    }

    let parsedMedia = null;
    if (!chatOnlyMode && initialMediaUrl.trim()) {
      parsedMedia = parseMediaUrl(initialMediaUrl.trim());
      if (!parsedMedia) {
        setCreateError('Invalid media URL. Use YouTube, Google Drive, MP4, or HLS.');
        return;
      }
    }

    setCreating(true);
    try {
      const effectiveVis: RoomVisibility = chatOnlyMode ? 'private' : visibility;
      const authVerifier =
        effectiveVis === 'private' ? await deriveAuthVerifier(passphrase.trim()) : undefined;

      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: roomName.trim() || `${cleanName}'s ${chatOnlyMode ? 'Private Chat' : 'Party'}`,
          visibility: effectiveVis,
          authVerifier,
          maxViewers,
          startInLobby: chatOnlyMode ? false : startInLobby,
          chatOnly: chatOnlyMode,
          sourceType: parsedMedia?.sourceType,
          sourceUrl: parsedMedia?.sourceUrl,
          sourceTitle: parsedMedia?.sourceTitle,
        }),
      });

      const data = (await res.json()) as { roomId?: string; name?: string; error?: string };
      if (!res.ok || !data.roomId) {
        setCreateError(data.error || 'Could not create party.');
        return;
      }

      if (!chatOnlyMode) {
        recordRecentParty(data.roomId, data.name || 'Watch Party');
      }
      setShowCreateModal(false);
      onJoinRoom({
        roomId: data.roomId,
        displayName: cleanName,
        secret: effectiveVis === 'private' ? passphrase.trim() : undefined,
      });
    } catch {
      setCreateError('Network error while creating party.');
    } finally {
      setCreating(false);
    }
  };

  const handleCreateSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!schedTitle.trim()) return;
    const res = await fetch('/api/scheduled', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: schedTitle.trim(),
        hostName: displayName.trim() || 'Host',
        scheduledAt: schedTime.trim() || 'Tonight • 8:00 PM',
      }),
    });
    if (res.ok) {
      setSchedTitle('');
      setShowScheduleModal(false);
      fetchLobbyData();
    }
  };

  const handleToggleRsvp = async (id: string) => {
    const currentlyGoing = rsvpedIds.has(id);
    const next = new Set(rsvpedIds);
    if (currentlyGoing) next.delete(id);
    else next.add(id);
    setRsvpedIds(next);
    localStorage.setItem('syncwave:rsvps', JSON.stringify(Array.from(next)));

    await fetch(`/api/scheduled/${encodeURIComponent(id)}/rsvp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ going: !currentlyGoing }),
    });
    fetchLobbyData();
  };

  const handleLaunchScheduled = async (sp: ScheduledParty) => {
    const cleanName = displayName.trim() || sp.hostName || 'Host';
    saveDisplayName(cleanName);
    const res = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: sp.title,
        visibility: 'public',
        startInLobby: true,
      }),
    });
    const data = (await res.json()) as { roomId?: string; name?: string };
    if (res.ok && data.roomId) {
      await fetch(`/api/scheduled/${encodeURIComponent(sp.id)}`, { method: 'DELETE' });
      recordRecentParty(data.roomId, data.name || sp.title);
      onJoinRoom({ roomId: data.roomId, displayName: cleanName });
    }
  };

  const handleDeleteScheduled = async (id: string) => {
    await fetch(`/api/scheduled/${encodeURIComponent(id)}`, { method: 'DELETE' });
    fetchLobbyData();
  };

  const handleAddFriend = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newFriendInput.trim().slice(0, 32);
    if (!clean || friendNames.includes(clean)) return;
    const next = [clean, ...friendNames].slice(0, 20);
    setFriendNames(next);
    localStorage.setItem('syncwave:friends', JSON.stringify(next));
    setNewFriendInput('');
  };

  const handleRemoveFriend = (name: string) => {
    const next = friendNames.filter((f) => f !== name);
    setFriendNames(next);
    localStorage.setItem('syncwave:friends', JSON.stringify(next));
  };

  const filteredRooms = publicRooms.filter((r) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      r.name.toLowerCase().includes(q) ||
      r.id.toLowerCase().includes(q) ||
      r.sourceTitle.toLowerCase().includes(q)
    );
  });

  return (
    <div className="min-h-screen bg-[#080C16] text-slate-100 flex flex-col pb-24">
      {/* Top App Header */}
      <header className="sticky top-0 z-30 bg-[#080C16]/90 backdrop-blur-xl border-b border-white/[0.06]">
        <div className="max-w-3xl mx-auto px-4 py-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Activity className="w-6 h-6 text-[#00E5FF]" />
            <span className="text-lg font-bold tracking-tight text-white">SyncWave</span>
            <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
              <Shield className="w-2.5 h-2.5" /> Private &amp; Secure
            </span>
          </div>

          <div className="flex items-center gap-2">
            {installPrompt && !isInstalled && (
              <button
                type="button"
                onClick={handleInstallApp}
                className="px-2.5 py-1.5 rounded-full bg-[#00E5FF]/15 hover:bg-[#00E5FF]/25 border border-[#00E5FF]/40 text-[#00E5FF] text-xs font-semibold inline-flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5" /> Install App
              </button>
            )}
            <button
              type="button"
              onClick={toggleTheme}
              className="p-2 rounded-full hover:bg-white/10 text-slate-300 transition-colors"
              aria-label="Toggle light/dark theme"
              title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            >
              {theme === 'dark' ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
            </button>
            <button
              type="button"
              onClick={() => setShowSearch((v) => !v)}
              className="p-2 rounded-full hover:bg-white/10 text-slate-300 transition-colors"
              aria-label="Search parties"
            >
              <Search className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => setActiveNav('parties')}
              className="relative p-2 rounded-full hover:bg-white/10 text-slate-300 transition-colors"
              aria-label="Scheduled notifications"
            >
              <Bell className="w-5 h-5" />
              {scheduledParties.length > 0 && (
                <span className="w-2 h-2 rounded-full bg-amber-400 absolute top-2 right-2" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveNav('settings')}
              className="inline-flex items-center gap-1.5 pl-1.5 pr-2.5 py-1 rounded-full bg-white/5 hover:bg-white/10 border border-white/10 text-xs text-slate-200 transition-colors"
            >
              <div className="w-6 h-6 rounded-full bg-gradient-to-br from-violet-500 to-cyan-400 flex items-center justify-center text-[11px] font-bold text-white">
                {(displayName.trim()[0] || 'G').toUpperCase()}
              </div>
              <span className="hidden sm:inline max-w-[90px] truncate">
                {displayName.trim() || 'Set Name'}
              </span>
            </button>
          </div>
        </div>

        {showSearch && (
          <div className="max-w-3xl mx-auto px-4 pb-3">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search live parties, titles, or SYNC-code…"
              autoFocus
              className="w-full bg-[#111827] border border-white/10 focus:border-[#00E5FF]/60 rounded-xl px-3.5 py-2 text-sm text-white placeholder:text-slate-500 outline-none"
            />
          </div>
        )}
      </header>

      <main className="max-w-3xl w-full mx-auto px-4 py-5 space-y-6 flex-1">
        {notice && (
          <div className="px-4 py-2.5 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-xs flex items-center justify-between gap-2">
            <span>{notice}</span>
            {onDismissNotice && (
              <button type="button" onClick={onDismissNotice} className="p-1 rounded hover:bg-white/10">
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}
        {activeNav === 'discover' && (
          <>
            {/* Quick Rejoin Last Room Banner */}
            {lastRoom && (
              <div className="rounded-2xl bg-indigo-500/15 border border-indigo-400/35 px-4 py-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
                    Rejoin Last Room
                  </p>
                  <p className="text-xs font-medium text-white truncate">
                    {lastRoom.roomName} ({lastRoom.roomId})
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      onJoinRoom({
                        roomId: lastRoom.roomId,
                        displayName: displayName.trim() || 'Guest',
                        secret: lastRoom.secret,
                      })
                    }
                    className="px-3 py-1.5 rounded-xl syncwave-cyan-btn text-xs font-semibold"
                  >
                    Rejoin
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      localStorage.removeItem('syncwave:lastRoom');
                      setLastRoom(null);
                    }}
                    className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400"
                    title="Dismiss"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* Quick Join Party */}
            <section className="space-y-2.5">
              <h2 className="text-base font-semibold text-white">Quick Join Party</h2>
              <form onSubmit={handleJoinSubmit} className="syncwave-card rounded-2xl p-4 space-y-3">
                <label className="block text-xs font-medium text-slate-300">
                  Join with Party Code
                </label>
                <div className="flex items-center gap-2 bg-[#0A0F1C] border border-white/10 focus-within:border-[#00E5FF]/60 rounded-xl px-3 py-2">
                  <input
                    type="text"
                    value={joinCode}
                    onChange={(e) => handleJoinCodeChange(e.target.value)}
                    placeholder="SYNC-8492 or paste invite link"
                    className="flex-1 bg-transparent text-sm font-mono text-white placeholder:text-slate-500 outline-none min-w-0"
                  />
                  <button
                    type="button"
                    onClick={handlePasteCode}
                    className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-medium text-slate-200 inline-flex items-center gap-1 shrink-0"
                  >
                    <ClipboardPaste className="w-3 h-3" /> Paste
                  </button>
                </div>

                {(joinNeedsKey || joinSecret.length > 0) && (
                  <div className="flex items-center gap-2 bg-[#0A0F1C] border border-emerald-500/30 rounded-xl px-3 py-2">
                    <KeyRound className="w-4 h-4 text-emerald-400 shrink-0" />
                    <input
                      type="password"
                      value={joinSecret}
                      onChange={(e) => setJoinSecret(e.target.value)}
                      placeholder="Enter private party passphrase…"
                      className="flex-1 bg-transparent text-sm font-mono text-white placeholder:text-slate-500 outline-none"
                    />
                  </div>
                )}

                {joinError && (
                  <p className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-xl px-3 py-2">
                    {joinError}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={joining}
                  className="w-full py-3 rounded-xl syncwave-cyan-btn font-semibold text-sm flex items-center justify-center gap-2 transition-all disabled:opacity-50"
                >
                  {joining ? 'Joining Party…' : 'Join Watch Party'}
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>
            </section>

            {/* Host a Watch Party Hero Card */}
            <section className="syncwave-hero-border rounded-2xl p-5 space-y-4">
              <div className="flex items-start gap-3.5">
                <div className="w-12 h-12 rounded-2xl bg-white/10 border border-white/15 flex items-center justify-center text-2xl shrink-0">
                  🍿
                </div>
                <div>
                  <h2 className="text-lg font-bold text-white">Host a Watch Party</h2>
                  <p className="text-xs text-slate-300 mt-0.5 leading-relaxed">
                    Stream perfectly synced videos with friends. End-to-end encrypted chat, zero drift.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setChatOnlyMode(false);
                    setShowCreateModal(true);
                  }}
                  className="w-full py-3 rounded-xl syncwave-gradient-btn font-semibold text-sm flex items-center justify-center gap-2 transition-all"
                >
                  <Plus className="w-4 h-4" />
                  Create Watch Party
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setChatOnlyMode(true);
                    setVisibility('private');
                    setMaxViewers(2);
                    setShowCreateModal(true);
                  }}
                  className="w-full py-3 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 font-semibold text-sm flex items-center justify-center gap-2 transition-all"
                >
                  <Lock className="w-4 h-4" />
                  Start Private Chat
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0B101D]/80 border border-white/10 text-[11px] text-slate-300">
                  <Youtube className="w-3 h-3 text-rose-400" /> YouTube
                </span>
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0B101D]/80 border border-white/10 text-[11px] text-slate-300">
                  <HardDrive className="w-3 h-3 text-amber-400" /> Google Drive
                </span>
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0B101D]/80 border border-white/10 text-[11px] text-slate-300">
                  <Globe className="w-3 h-3 text-sky-400" /> MP4 / HLS
                </span>
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0B101D]/80 border border-white/10 text-[11px] text-slate-300">
                  <FileVideo className="w-3 h-3 text-emerald-400" /> Local File
                </span>
              </div>
            </section>

            {/* Saved Watchlist */}
            {watchlist.length > 0 && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-semibold text-white flex items-center gap-1.5">
                    <Bookmark className="w-4 h-4 text-amber-300" /> Saved Watchlist
                  </h2>
                  <span className="text-xs text-slate-400">{watchlist.length} saved</span>
                </div>
                <div className="space-y-2">
                  {watchlist.slice(0, 5).map((item) => (
                    <div
                      key={item.sourceUrl}
                      className="syncwave-card rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-white truncate">{item.sourceTitle}</p>
                        <p className="text-[10px] text-slate-400 uppercase">{item.sourceType}</p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setInitialMediaUrl(item.sourceUrl);
                            setRoomName(item.sourceTitle.slice(0, 40));
                            setShowCreateModal(true);
                          }}
                          className="px-2.5 py-1 rounded-lg bg-[#00E5FF]/15 hover:bg-[#00E5FF]/25 text-[#00E5FF] text-[11px] font-semibold"
                        >
                          Host
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const next = watchlist.filter((w) => w.sourceUrl !== item.sourceUrl);
                            setWatchlist(next);
                            localStorage.setItem('syncwave:watchlist', JSON.stringify(next));
                          }}
                          className="p-1 rounded-lg hover:bg-white/10 text-slate-400"
                          title="Remove from watchlist"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Active Parties */}
            <section className="space-y-3">
              <div className="flex items-end justify-between">
                <div>
                  <h2 className="text-base font-semibold text-white">Active Parties</h2>
                  <p className="text-xs text-slate-400">Live Public Watch Parties</p>
                </div>
                <span className="text-xs font-medium text-[#00E5FF]">
                  Live ({filteredRooms.length})
                </span>
              </div>

              {loadingRooms ? (
                <div className="syncwave-card rounded-2xl p-6 text-center text-xs text-slate-500">
                  Loading live parties…
                </div>
              ) : filteredRooms.length === 0 ? (
                <div className="syncwave-card rounded-2xl p-6 text-center text-xs text-slate-400">
                  No active public parties right now. Tap <strong className="text-white">+ Create New Party</strong> to host one!
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredRooms.map((room) => (
                    <div
                      key={room.id}
                      className="syncwave-card rounded-2xl p-3.5 flex items-center justify-between gap-3 hover:border-[#00E5FF]/35 transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-12 h-14 rounded-xl bg-gradient-to-br from-indigo-500/25 to-cyan-500/20 border border-white/10 flex flex-col items-center justify-center shrink-0 text-lg">
                          🎬
                        </div>
                        <div className="min-w-0">
                          <h3 className="text-sm font-semibold text-white truncate">
                            {room.name}
                          </h3>
                          <p className="text-xs text-slate-400 truncate mt-0.5">
                            {room.sourceType === 'none' ? 'In Lobby' : room.sourceTitle} •{' '}
                            {room.viewerCount}
                            {room.maxViewers ? `/${room.maxViewers}` : ''} watching •{' '}
                            {room.partyStarted ? 'Synced' : 'Lobby'}
                          </p>
                          <div className="flex items-center gap-2 mt-1 text-[11px] font-mono text-slate-500">
                            <span>{room.id}</span>
                            {room.currentPosition > 0 && (
                              <span>• {formatTime(room.currentPosition)}</span>
                            )}
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          const name = displayName.trim() || 'Guest';
                          saveDisplayName(name);
                          recordRecentParty(room.id, room.name);
                          onJoinRoom({ roomId: room.id, displayName: name });
                        }}
                        className="px-4 py-2 rounded-xl syncwave-cyan-btn font-semibold text-xs shrink-0"
                      >
                        Join
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Scheduled Parties */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold text-white">Scheduled Parties</h2>
                  <p className="text-xs text-slate-400">Upcoming Watch Parties</p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowScheduleModal(true)}
                  className="text-xs font-medium text-[#00E5FF] hover:underline inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Schedule
                </button>
              </div>

              {scheduledParties.length === 0 ? (
                <div className="syncwave-card rounded-2xl p-5 text-center text-xs text-slate-400">
                  No scheduled parties yet. Click <strong className="text-white">+ Schedule</strong> to plan one!
                </div>
              ) : (
                <div className="space-y-2.5">
                  {scheduledParties.map((sp) => {
                    const going = rsvpedIds.has(sp.id);
                    return (
                      <div
                        key={sp.id}
                        className="syncwave-card rounded-2xl p-3.5 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <h3 className="text-sm font-semibold text-white truncate">
                            {sp.scheduledAt} • {sp.title}
                          </h3>
                          <p className="text-xs text-slate-400 mt-0.5">
                            Hosted by {sp.hostName} • {sp.rsvpCount} going
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleToggleRsvp(sp.id)}
                            className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors inline-flex items-center gap-1 ${
                              going
                                ? 'bg-[#00E5FF]/15 border-[#00E5FF]/40 text-[#00E5FF]'
                                : 'bg-white/5 border-white/10 text-slate-300 hover:bg-white/10'
                            }`}
                          >
                            RSVP {going && <Check className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleLaunchScheduled(sp)}
                            className="px-3 py-1.5 rounded-xl syncwave-cyan-btn text-xs font-semibold"
                          >
                            Start
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}

        {activeNav === 'parties' && (
          <section className="space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-white">My Parties &amp; History</h2>
              {recentParties.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setRecentParties([]);
                    sessionStorage.removeItem('syncwave:history');
                  }}
                  className="text-xs text-rose-400 hover:underline"
                >
                  Clear History
                </button>
              )}
            </div>

            {recentParties.length === 0 ? (
              <div className="syncwave-card rounded-2xl p-8 text-center text-xs text-slate-400">
                Parties you join in this session appear here.
              </div>
            ) : (
              <div className="space-y-2.5">
                {recentParties.map((p) => {
                  const isLive = publicRooms.some((r) => r.id === p.id);
                  return (
                    <div
                      key={p.id}
                      className="syncwave-card rounded-2xl p-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-semibold text-white truncate">{p.name}</p>
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full border ${
                              isLive
                                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                                : 'bg-white/5 border-white/10 text-slate-400'
                            }`}
                          >
                            {isLive ? 'Live' : 'Recent'}
                          </span>
                        </div>
                        <p className="text-xs font-mono text-slate-400 mt-0.5">
                          {p.id} • {new Date(p.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (isLive) {
                            const name = displayName.trim() || 'Guest';
                            saveDisplayName(name);
                            onJoinRoom({ roomId: p.id, displayName: name });
                          } else {
                            setJoinCode(p.id);
                            setActiveNav('discover');
                          }
                        }}
                        className="px-3.5 py-1.5 rounded-xl syncwave-cyan-btn text-xs font-semibold shrink-0"
                      >
                        {isLive ? 'Rejoin' : 'Open'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="space-y-2.5 pt-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">Upcoming Scheduled</h3>
                <button
                  type="button"
                  onClick={() => setShowScheduleModal(true)}
                  className="text-xs text-[#00E5FF] hover:underline inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Schedule
                </button>
              </div>
              {scheduledParties.length === 0 ? (
                <div className="syncwave-card rounded-2xl p-5 text-center text-xs text-slate-400">
                  No upcoming scheduled parties.
                </div>
              ) : (
                scheduledParties.map((sp) => (
                  <div
                    key={sp.id}
                    className="syncwave-card rounded-2xl p-3.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-white truncate">
                        {sp.scheduledAt} • {sp.title}
                      </p>
                      <p className="text-xs text-slate-400">
                        Hosted by {sp.hostName} • {sp.rsvpCount} going
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleLaunchScheduled(sp)}
                        className="px-3 py-1.5 rounded-xl syncwave-cyan-btn text-xs font-semibold"
                      >
                        Start
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteScheduled(sp.id)}
                        className="p-1.5 rounded-xl hover:bg-rose-500/15 text-slate-400 hover:text-rose-400"
                        title="Cancel schedule"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        )}

        {activeNav === 'friends' && (
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-white">Watch Friends</h2>
              <button
                type="button"
                onClick={() => setShowCreateModal(true)}
                className="px-3.5 py-1.5 rounded-xl syncwave-cyan-btn font-semibold text-xs inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> Private Party
              </button>
            </div>

            <form onSubmit={handleAddFriend} className="syncwave-card rounded-2xl p-3.5 flex gap-2">
              <input
                type="text"
                value={newFriendInput}
                onChange={(e) => setNewFriendInput(e.target.value)}
                placeholder="Save friend's nickname…"
                maxLength={32}
                className="flex-1 bg-[#0A0F1C] border border-white/10 focus:border-[#00E5FF]/60 rounded-xl px-3 py-2 text-xs text-white placeholder:text-slate-500 outline-none"
              />
              <button
                type="submit"
                disabled={!newFriendInput.trim()}
                className="px-4 py-2 rounded-xl syncwave-cyan-btn disabled:opacity-40 text-xs font-semibold shrink-0"
              >
                Add
              </button>
            </form>

            {friendNames.length === 0 ? (
              <div className="syncwave-card rounded-2xl p-6 text-center space-y-2">
                <Users className="w-9 h-9 text-[#00E5FF] mx-auto" />
                <p className="text-sm font-medium text-white">No saved friends yet</p>
                <p className="text-xs text-slate-400 max-w-md mx-auto">
                  Add your regular watch buddies above or create a Private Party to share an invite link.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {friendNames.map((friend) => (
                  <div
                    key={friend}
                    className="syncwave-card rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-full bg-gradient-to-br from-violet-500 to-cyan-400 flex items-center justify-center text-xs font-bold text-white">
                        {friend[0]?.toUpperCase()}
                      </div>
                      <span className="text-sm font-medium text-white">{friend}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setRoomName(`${friend} & ${displayName.trim() || 'Me'}`);
                          setVisibility('private');
                          setShowCreateModal(true);
                        }}
                        className="px-3 py-1.5 rounded-xl bg-[#00E5FF]/15 border border-[#00E5FF]/35 text-[#00E5FF] text-xs font-semibold"
                      >
                        Invite
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveFriend(friend)}
                        className="p-1.5 rounded-lg hover:bg-rose-500/15 text-slate-400 hover:text-rose-400"
                        title="Remove"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {activeNav === 'settings' && (
          <section className="space-y-4">
            <h2 className="text-lg font-bold text-white">Profile &amp; Security Settings</h2>
            <div className="syncwave-card rounded-2xl p-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Your Display Name
                </label>
                <div className="flex items-center gap-2 bg-[#0A0F1C] border border-white/10 rounded-xl px-3.5 py-2.5">
                  <User className="w-4 h-4 text-slate-400" />
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => saveDisplayName(e.target.value)}
                    placeholder="Enter your nickname…"
                    maxLength={32}
                    className="flex-1 bg-transparent text-sm text-white outline-none"
                  />
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-200 flex items-start gap-2.5">
                <Shield className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">Private &amp; Encrypted</p>
                  <p className="text-emerald-300/80 mt-0.5">
                    Private party keys stay on your device and are never shared with the server.
                  </p>
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-white/[0.04] border border-white/10 text-xs flex items-center justify-between gap-3">
                <div>
                  <p className="font-semibold text-white">Install SyncWave App (PWA)</p>
                  <p className="text-slate-400 mt-0.5">
                    {isInstalled
                      ? 'Already installed on this device.'
                      : installPrompt
                        ? 'Install for full-screen app experience.'
                        : 'On iOS/Safari tap Share → Add to Home Screen, or use Chrome menu → Install App.'}
                  </p>
                </div>
                {installPrompt && !isInstalled && (
                  <button
                    type="button"
                    onClick={handleInstallApp}
                    className="px-3 py-2 rounded-xl syncwave-cyan-btn font-semibold text-xs inline-flex items-center gap-1.5 shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" /> Install
                  </button>
                )}
              </div>

              <div className="p-3.5 rounded-xl bg-white/[0.04] border border-white/10 text-xs flex items-center justify-between gap-3">
                <div>
                  <p className="font-semibold text-white">Appearance</p>
                  <p className="text-slate-400 mt-0.5">
                    Currently using {theme === 'dark' ? 'Dark Mode' : 'Light Mode'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={toggleTheme}
                  className="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 text-xs font-semibold text-white inline-flex items-center gap-1.5 shrink-0"
                >
                  {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                  {theme === 'dark' ? 'Light Mode' : 'Dark Mode'}
                </button>
              </div>

              <div className="p-3.5 rounded-xl bg-white/[0.04] border border-white/10 text-xs flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Activity className="w-4 h-4 text-[#00E5FF]" />
                  <div>
                    <span className="font-semibold text-white">SyncWave</span>
                    <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                      Updated: {typeof __APP_BUILD_TIME__ !== 'undefined' ? __APP_BUILD_TIME__ : 'dev'}
                    </p>
                  </div>
                </div>
                <span className="font-mono text-[11px] px-2 py-0.5 rounded-md bg-white/5 border border-white/10 text-[#00E5FF] shrink-0">
                  {typeof __APP_BUILD_ID__ !== 'undefined' ? __APP_BUILD_ID__ : 'dev'}
                </span>
              </div>
            </div>
          </section>
        )}
      </main>

      {/* Bottom Navigation Bar */}
      <nav className="fixed bottom-0 inset-x-0 z-30 bg-[#0B101D]/95 backdrop-blur-xl border-t border-white/[0.08] pb-[env(safe-area-inset-bottom)]">
        <div className="max-w-3xl mx-auto grid grid-cols-4 py-2">
          {[
            { id: 'discover' as const, label: 'Discover', icon: Compass },
            { id: 'parties' as const, label: 'My Parties', icon: Calendar },
            { id: 'friends' as const, label: 'Friends', icon: Users },
            { id: 'settings' as const, label: 'Settings', icon: Settings },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeNav === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveNav(tab.id)}
                className={`flex flex-col items-center gap-1 py-1 text-[11px] font-medium transition-colors ${
                  active ? 'text-[#00E5FF]' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Create New Party Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateParty}
            className="w-full max-w-md syncwave-card rounded-2xl p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-white">
                  {chatOnlyMode ? 'Start Private Chat' : 'Create New Party'}
                </h3>
                {chatOnlyMode && (
                  <p className="text-[11px] text-emerald-300 mt-0.5">
                    Invite-only • Zero storage • 24h auto-delete • View-once media
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  {chatOnlyMode ? 'Private Chat Name' : 'Party Name'}
                </label>
                <input
                  type="text"
                  value={roomName}
                  onChange={(e) => setRoomName(e.target.value)}
                  placeholder={chatOnlyMode ? 'Secret Chat, Squad Room…' : 'Interstellar Rewatch, Anime Night…'}
                  maxLength={60}
                  className="w-full bg-[#0A0F1C] border border-white/10 focus:border-[#00E5FF]/60 rounded-xl px-3.5 py-2.5 text-sm text-white outline-none"
                />
              </div>

              {!chatOnlyMode && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Video Link (Optional — YouTube, Google Drive, MP4, HLS)
                    </label>
                    <input
                      type="text"
                      value={initialMediaUrl}
                      onChange={(e) => setInitialMediaUrl(e.target.value)}
                      placeholder="Paste URL now or load inside party…"
                      className="w-full bg-[#0A0F1C] border border-white/10 focus:border-[#00E5FF]/60 rounded-xl px-3.5 py-2.5 text-sm text-white outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setVisibility('private')}
                      className={`py-2.5 px-3 rounded-xl border text-xs font-medium flex items-center justify-center gap-1.5 ${
                        visibility === 'private'
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                          : 'bg-[#0A0F1C] border-white/10 text-slate-400'
                      }`}
                    >
                      <Lock className="w-3.5 h-3.5" /> Private Room
                    </button>
                    <button
                      type="button"
                      onClick={() => setVisibility('public')}
                      className={`py-2.5 px-3 rounded-xl border text-xs font-medium flex items-center justify-center gap-1.5 ${
                        visibility === 'public'
                          ? 'bg-[#00E5FF]/15 border-[#00E5FF]/40 text-[#00E5FF]'
                          : 'bg-[#0A0F1C] border-white/10 text-slate-400'
                      }`}
                >
                  <Globe className="w-3.5 h-3.5" /> Public Listed
                </button>
              </div>
              </>
              )}

              {visibility === 'private' && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-medium text-slate-300">Secret Passphrase</label>
                    <button
                      type="button"
                      onClick={() => setPassphrase(generateSecureSecret(10))}
                      className="text-[11px] text-[#00E5FF] inline-flex items-center gap-1"
                    >
                      <Sparkles className="w-3 h-3" /> Generate
                    </button>
                  </div>
                  <input
                    type="text"
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    className="w-full bg-[#0A0F1C] border border-white/10 rounded-xl px-3.5 py-2 text-sm font-mono text-emerald-300 outline-none"
                  />
                </div>
              )}

              <div className="space-y-2 text-xs">
                <div className="flex flex-col gap-1.5 text-slate-400">
                  <span>Max Viewers</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[
                      { label: '2', val: 2 },
                      { label: '6', val: 6 },
                      { label: '10', val: 10 },
                      { label: '25', val: 25 },
                      { label: '50', val: 50 },
                      { label: '∞', val: null },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => setMaxViewers(preset.val)}
                        className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                          maxViewers === preset.val
                            ? 'bg-[#00E5FF]/20 border-[#00E5FF]/50 text-[#00E5FF]'
                            : 'bg-[#0A0F1C] border-white/10 text-slate-300 hover:border-white/25'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                    <input
                      type="number"
                      min={1}
                      value={maxViewers ?? ''}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (!raw) {
                          setMaxViewers(null);
                        } else {
                          const parsed = parseInt(raw, 10);
                          if (!Number.isNaN(parsed) && parsed >= 1) setMaxViewers(parsed);
                        }
                      }}
                      placeholder="Custom"
                      className="w-20 bg-[#0A0F1C] border border-white/10 focus:border-[#00E5FF]/60 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 outline-none"
                    />
                  </div>
                </div>

                {!chatOnlyMode && (
                  <label className="flex flex-col gap-1 text-slate-400">
                    Start Mode
                    <select
                      value={startInLobby ? 'lobby' : 'direct'}
                      onChange={(e) => setStartInLobby(e.target.value === 'lobby')}
                      className="bg-[#0A0F1C] border border-white/10 rounded-xl px-3 py-2 text-white outline-none"
                    >
                      <option value="lobby">Party Lobby (Wait &amp; Ready)</option>
                      <option value="direct">Direct to Player</option>
                    </select>
                  </label>
                )}
              </div>
            </div>

            {createError && (
              <p className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-xl px-3 py-2">
                {createError}
              </p>
            )}

            <button
              type="submit"
              disabled={creating}
              className="w-full py-3 rounded-xl syncwave-cyan-btn font-semibold text-sm transition-all disabled:opacity-50"
            >
              {creating ? 'Creating Party…' : 'Launch Party Room →'}
            </button>
          </form>
        </div>
      )}

      {/* Schedule Party Modal */}
      {showScheduleModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateSchedule}
            className="w-full max-w-sm syncwave-card rounded-2xl p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">Schedule Watch Party</h3>
              <button
                type="button"
                onClick={() => setShowScheduleModal(false)}
                className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              value={schedTitle}
              onChange={(e) => setSchedTitle(e.target.value)}
              placeholder="Movie or Show Title…"
              required
              className="w-full bg-[#0A0F1C] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white outline-none"
            />
            <input
              type="text"
              value={schedTime}
              onChange={(e) => setSchedTime(e.target.value)}
              placeholder="Friday, Dec 25 • 8:00 PM"
              required
              className="w-full bg-[#0A0F1C] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white outline-none"
            />
            <button
              type="submit"
              className="w-full py-2.5 rounded-xl syncwave-cyan-btn font-semibold text-sm"
            >
              Publish Schedule
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
