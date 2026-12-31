import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  Ban,
  Bell,
  Calendar,
  CheckCircle2,
  Database,
  Eye,
  Megaphone,
  Power,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  Trash2,
  Unlock,
  UserCheck,
  Users,
  UserX,
  Video,
  WifiOff,
  X,
} from 'lucide-react';
import type { SocialProfile } from '../lib/socialClient';
import type { ScheduledParty } from '../../shared/protocol';

interface AdminOverview {
  serverTime: number;
  uptimeSeconds: number;
  nodeVersion: string;
  memoryUsage: {
    rss: number;
    heapTotal: number;
    heapUsed: number;
  };
  wsClientsTotal: number;
  onlineSocialSocketsTotal: number;
  linkPreviewCacheSize: number;
  roomsSummary: {
    total: number;
    public: number;
    private: number;
    friendChat: number;
    totalPeers: number;
    totalWaiting: number;
    scheduledCount: number;
  };
  socialSummary: {
    totalUsers: number;
    onlineUsersCount: number;
    bannedUsersCount: number;
    friendshipsCount: number;
    blockedPairsCount: number;
    offlineDmsCount: number;
    pushSubscriptionsCount: number;
    pushEnabledUsers: number;
    baserowStatus: {
      enabled: boolean;
      url: string;
      tables: {
        users: boolean;
        friends: boolean;
        messages: boolean;
        push: boolean;
      };
    };
  };
  adminConfig?: {
    registrationsLocked: boolean;
    publicRoomsLocked: boolean;
  };
  auditLog?: Array<{
    ts: string;
    action: string;
    target: string;
    ip: string;
    outcome: string;
  }>;
}

interface AdminPeerItem {
  id: string;
  displayName: string;
  username?: string;
  isHost: boolean;
  rttMs: number | null;
  syncStatus: string;
  joinedAt: number;
}

interface AdminRoomItem {
  id: string;
  name: string;
  visibility: 'public' | 'private';
  roomMode: 'watch' | 'chat';
  isFriendChat: boolean;
  participantUsernames?: string[];
  createdAt: number;
  hostId: string;
  partyStarted: boolean;
  roomLocked: boolean;
  maxViewers: number | null;
  sourceType: string;
  sourceTitle: string;
  isPlaying: boolean;
  viewerCount: number;
  waitingCount: number;
  kickedCount: number;
  peers: AdminPeerItem[];
  waitingPeers: Array<{ id: string; displayName: string; username?: string; reason: string }>;
}

interface AdminUserItem {
  username: string;
  displayName: string;
  online: boolean;
  socketCount: number;
  hasActiveSession: boolean;
  pushSubCount: number;
  friendCount: number;
  banned: boolean;
  lastSeen: number;
  createdAt: number;
}

interface AdminPanelProps {
  socialProfile: SocialProfile;
}

type AdminSubTab = 'overview' | 'rooms' | 'users' | 'broadcast';

function formatBytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function formatUptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${sec % 60}s`;
}

function formatRelativeTime(ts: number): string {
  if (!ts) return 'Never';
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export const AdminPanel: React.FC<AdminPanelProps> = ({ socialProfile }) => {
  const [adminTab, setAdminTab] = useState<AdminSubTab>('overview');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [rooms, setRooms] = useState<AdminRoomItem[]>([]);
  const [scheduled, setScheduled] = useState<ScheduledParty[]>([]);
  const [inspectedRoomId, setInspectedRoomId] = useState<string | null>(null);
  const [roomSearch, setRoomSearch] = useState('');
  const [roomFilter, setRoomFilter] = useState<'all' | 'public' | 'private' | 'friendChat'>('all');

  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [totalUsersCount, setTotalUsersCount] = useState(0);
  const [userSearch, setUserSearch] = useState('');
  const [userFilter, setUserFilter] = useState<'all' | 'online' | 'banned' | 'push'>('all');

  const [broadcastText, setBroadcastText] = useState('');
  const [broadcastTarget, setBroadcastTarget] = useState<'all' | 'rooms' | 'social'>('all');
  const [broadcastSeverity, setBroadcastSeverity] = useState<'info' | 'warning'>('info');
  const [broadcastSending, setBroadcastSending] = useState(false);

  const [confirmAction, setConfirmAction] = useState<{
    type: 'endRoom' | 'kickPeer' | 'disconnectUser' | 'banUser' | 'unbanUser' | 'deleteUser' | 'deleteScheduled';
    targetId: string;
    subId?: string;
    title: string;
    description: string;
  } | null>(null);

  const adminHeaders = useCallback(
    () => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${socialProfile.userToken}`,
      'X-Session-Id': socialProfile.sessionId || '',
    }),
    [socialProfile.userToken, socialProfile.sessionId],
  );

  const adminFetch = useCallback(
    async <T,>(path: string, init?: RequestInit): Promise<T> => {
      const res = await fetch(path, {
        ...init,
        headers: {
          ...adminHeaders(),
          ...(init?.headers || {}),
        },
      });
      const data = (await res.json().catch(() => ({}))) as T & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || `Request failed (${res.status})`);
      }
      return data;
    },
    [adminHeaders],
  );

  const refreshOverviewAndRooms = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ov, rm] = await Promise.all([
        adminFetch<AdminOverview>('/api/admin/overview'),
        adminFetch<{ rooms: AdminRoomItem[]; scheduled: ScheduledParty[] }>('/api/admin/rooms'),
      ]);
      setOverview(ov);
      setRooms(rm.rooms);
      setScheduled(rm.scheduled);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [adminFetch]);

  const refreshUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (userSearch.trim()) params.set('q', userSearch.trim());
      if (userFilter === 'online') params.set('onlineOnly', 'true');
      if (userFilter === 'banned') params.set('bannedOnly', 'true');
      if (userFilter === 'push') params.set('pushOnly', 'true');
      const data = await adminFetch<{ total: number; users: AdminUserItem[] }>(
        `/api/admin/users?${params.toString()}`,
      );
      setUsers(data.users);
      setTotalUsersCount(data.total);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [adminFetch, userFilter, userSearch]);

  useEffect(() => {
    void refreshOverviewAndRooms();
  }, [refreshOverviewAndRooms]);

  useEffect(() => {
    if (adminTab === 'users') {
      const t = setTimeout(() => {
        void refreshUsers();
      }, 180);
      return () => clearTimeout(t);
    }
  }, [adminTab, refreshUsers]);

  const showNotice = (msg: string) => {
    setFeedback(msg);
    setTimeout(() => {
      setFeedback((prev) => (prev === msg ? null : prev));
    }, 4000);
  };

  const handleClearStaleRooms = async () => {
    try {
      const res = await adminFetch<{ clearedCount: number }>('/api/admin/rooms/clear-stale', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      showNotice(`Cleared ${res.clearedCount} stale empty room(s).`);
      void refreshOverviewAndRooms();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleToggleConfig = async (patch: { registrationsLocked?: boolean; publicRoomsLocked?: boolean }) => {
    try {
      await adminFetch('/api/admin/config', {
        method: 'POST',
        body: JSON.stringify(patch),
      });
      showNotice('Updated server maintenance settings.');
      void refreshOverviewAndRooms();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleUnlockRoom = async (roomId: string) => {
    try {
      await adminFetch(`/api/admin/rooms/${encodeURIComponent(roomId)}/unlock`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      showNotice(`Unlocked room ${roomId}.`);
      void refreshOverviewAndRooms();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleTestPush = async (username: string) => {
    try {
      await adminFetch(`/api/admin/users/${encodeURIComponent(username)}/test-push`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      showNotice(`Sent test push to @${username}.`);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const executeConfirmedAction = async () => {
    if (!confirmAction) return;
    const action = confirmAction;
    setConfirmAction(null);
    setError(null);
    try {
      if (action.type === 'endRoom') {
        await adminFetch(`/api/admin/rooms/${encodeURIComponent(action.targetId)}/end`, {
          method: 'POST',
          body: JSON.stringify({}),
        });
        showNotice(`Ended room ${action.targetId}.`);
        void refreshOverviewAndRooms();
      } else if (action.type === 'kickPeer' && action.subId) {
        await adminFetch(
          `/api/admin/rooms/${encodeURIComponent(action.targetId)}/peers/${encodeURIComponent(action.subId)}/kick`,
          { method: 'POST', body: JSON.stringify({}) },
        );
        showNotice('Removed participant from room.');
        void refreshOverviewAndRooms();
      } else if (action.type === 'deleteScheduled') {
        await adminFetch(`/api/admin/scheduled/${encodeURIComponent(action.targetId)}`, {
          method: 'DELETE',
        });
        showNotice('Deleted scheduled party.');
        void refreshOverviewAndRooms();
      } else if (action.type === 'disconnectUser') {
        await adminFetch(`/api/admin/users/${encodeURIComponent(action.targetId)}/disconnect`, {
          method: 'POST',
          body: JSON.stringify({}),
        });
        showNotice(`Disconnected @${action.targetId}.`);
        void refreshUsers();
        void refreshOverviewAndRooms();
      } else if (action.type === 'banUser' || action.type === 'unbanUser') {
        const banned = action.type === 'banUser';
        await adminFetch(`/api/admin/users/${encodeURIComponent(action.targetId)}/ban`, {
          method: 'POST',
          body: JSON.stringify({ banned }),
        });
        showNotice(banned ? `Banned @${action.targetId}.` : `Unbanned @${action.targetId}.`);
        void refreshUsers();
        void refreshOverviewAndRooms();
      } else if (action.type === 'deleteUser') {
        await adminFetch(`/api/admin/users/${encodeURIComponent(action.targetId)}`, {
          method: 'DELETE',
        });
        showNotice(`Deleted @${action.targetId}.`);
        void refreshUsers();
        void refreshOverviewAndRooms();
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleSendBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = broadcastText.trim();
    if (!clean) return;
    setBroadcastSending(true);
    setError(null);
    try {
      const res = await adminFetch<{ roomsReached: number; socketsReached: number }>('/api/admin/broadcast', {
        method: 'POST',
        body: JSON.stringify({
          text: clean,
          target: broadcastTarget,
          severity: broadcastSeverity,
        }),
      });
      setBroadcastText('');
      showNotice(`Broadcast sent (${res.roomsReached} room(s), ${res.socketsReached} online socket(s)).`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBroadcastSending(false);
    }
  };

  const filteredRooms = rooms.filter((r) => {
    if (roomFilter === 'public' && (r.visibility !== 'public' || r.isFriendChat)) return false;
    if (roomFilter === 'private' && (r.visibility !== 'private' || r.isFriendChat)) return false;
    if (roomFilter === 'friendChat' && !r.isFriendChat) return false;
    const q = roomSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      r.id.toLowerCase().includes(q) ||
      r.name.toLowerCase().includes(q) ||
      r.peers.some((p) => p.displayName.toLowerCase().includes(q) || p.username?.toLowerCase().includes(q))
    );
  });

  return (
    <div className="space-y-4">
      {/* Admin Header Banner */}
      <div className="syncwave-hero-border rounded-3xl">
        <div className="syncwave-card rounded-[calc(1.5rem-1px)] p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-[#00E5FF] to-indigo-500 flex items-center justify-center text-[#080C16] shrink-0">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base sm:text-lg font-bold text-white">Admin Console</h2>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-[#00E5FF]/15 text-[#00E5FF] border border-[#00E5FF]/35">
                  @raneesh only
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Server health, live rooms, user moderation &amp; global announcements
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              void refreshOverviewAndRooms();
              if (adminTab === 'users') void refreshUsers();
            }}
            disabled={loading}
            className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-white inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Sub-navigation tabs */}
      <div className="grid grid-cols-4 gap-1.5 p-1 rounded-2xl bg-white/5 border border-white/10">
        {(
          [
            { id: 'overview', label: 'Overview', icon: Activity },
            { id: 'rooms', label: `Rooms (${rooms.length})`, icon: Video },
            { id: 'users', label: `Users (${overview?.socialSummary.totalUsers ?? totalUsersCount})`, icon: Users },
            { id: 'broadcast', label: 'Broadcast', icon: Megaphone },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = adminTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setAdminTab(tab.id)}
              className={`py-2 px-2 rounded-xl text-[11px] sm:text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                active
                  ? 'bg-[#00E5FF]/20 text-[#00E5FF] border border-[#00E5FF]/40'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {error && (
        <div className="rounded-2xl p-3 bg-rose-500/15 border border-rose-500/35 text-xs text-rose-300">
          {error}
        </div>
      )}
      {feedback && (
        <div className="rounded-2xl p-3 bg-emerald-500/15 border border-emerald-500/35 text-xs text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          {feedback}
        </div>
      )}

      {/* TAB 1: OVERVIEW */}
      {adminTab === 'overview' && overview && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="syncwave-card rounded-2xl p-3.5 space-y-1">
              <p className="text-[11px] text-slate-400">Live Rooms</p>
              <p className="text-xl font-bold text-white">{overview.roomsSummary.total}</p>
              <p className="text-[10px] text-slate-400">
                {overview.roomsSummary.public} pub · {overview.roomsSummary.private} priv · {overview.roomsSummary.friendChat} chat
              </p>
            </div>
            <div className="syncwave-card rounded-2xl p-3.5 space-y-1">
              <p className="text-[11px] text-slate-400">Active Viewers</p>
              <p className="text-xl font-bold text-[#00E5FF]">{overview.roomsSummary.totalPeers}</p>
              <p className="text-[10px] text-slate-400">
                {overview.wsClientsTotal} WS · {overview.roomsSummary.totalWaiting} waiting
              </p>
            </div>
            <div className="syncwave-card rounded-2xl p-3.5 space-y-1">
              <p className="text-[11px] text-slate-400">Users Online / Total</p>
              <p className="text-xl font-bold text-emerald-400">
                {overview.socialSummary.onlineUsersCount} / {overview.socialSummary.totalUsers}
              </p>
              <p className="text-[10px] text-slate-400">
                {overview.socialSummary.bannedUsersCount} banned · {overview.onlineSocialSocketsTotal} sockets
              </p>
            </div>
            <div className="syncwave-card rounded-2xl p-3.5 space-y-1">
              <p className="text-[11px] text-slate-400">Push Subscribers</p>
              <p className="text-xl font-bold text-white">{overview.socialSummary.pushEnabledUsers}</p>
              <p className="text-[10px] text-slate-400">
                {overview.socialSummary.pushSubscriptionsCount} devices · {overview.socialSummary.offlineDmsCount} offline DMs
              </p>
            </div>
          </div>

          {/* System Health & Baserow */}
          <div className="syncwave-card rounded-2xl p-4 space-y-3">
            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-[#00E5FF]" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Server &amp; Database Health
              </h3>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
              <div className="rounded-xl bg-white/5 p-2.5">
                <p className="text-[10px] text-slate-400">Uptime</p>
                <p className="font-mono font-semibold text-white">{formatUptime(overview.uptimeSeconds)}</p>
              </div>
              <div className="rounded-xl bg-white/5 p-2.5">
                <p className="text-[10px] text-slate-400">Memory (RSS / Heap)</p>
                <p className="font-mono font-semibold text-white">
                  {formatBytes(overview.memoryUsage.rss)} / {formatBytes(overview.memoryUsage.heapUsed)}
                </p>
              </div>
              <div className="rounded-xl bg-white/5 p-2.5">
                <p className="text-[10px] text-slate-400">Node / Cache</p>
                <p className="font-mono font-semibold text-white">
                  {overview.nodeVersion} · {overview.linkPreviewCacheSize} previews
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10 text-xs">
              <div className="flex items-center gap-2">
                <Database className="w-3.5 h-3.5 text-slate-400" />
                <span className="text-slate-300">Baserow Persistence:</span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                    overview.socialSummary.baserowStatus.enabled
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-amber-500/15 text-amber-300'
                  }`}
                >
                  {overview.socialSummary.baserowStatus.enabled ? 'Connected' : 'In-Memory Only'}
                </span>
              </div>
              <span className="text-[11px] text-slate-400">
                {overview.socialSummary.friendshipsCount} friendships · {overview.roomsSummary.scheduledCount} scheduled
              </span>
            </div>
          </div>

          {/* Quick Actions */}
          <div className="syncwave-card rounded-2xl p-4 space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">Quick Actions</h3>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleClearStaleRooms()}
                className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-white"
              >
                Clear Empty Stale Rooms
              </button>
              <button
                type="button"
                onClick={() => setAdminTab('rooms')}
                className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-white"
              >
                Inspect Live Rooms
              </button>
              <button
                type="button"
                onClick={() => setAdminTab('broadcast')}
                className="px-3.5 py-2 rounded-xl syncwave-cyan-btn text-xs font-semibold"
              >
                Send Global Announcement
              </button>
            </div>
          </div>

          {/* Maintenance Controls */}
          {overview.adminConfig && (
            <div className="syncwave-card rounded-2xl p-4 space-y-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Maintenance &amp; Lock Controls
              </h3>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void handleToggleConfig({
                      registrationsLocked: !overview.adminConfig?.registrationsLocked,
                    })
                  }
                  className={`px-3.5 py-2 rounded-xl text-xs font-semibold border ${
                    overview.adminConfig.registrationsLocked
                      ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                      : 'bg-white/5 border-white/10 text-slate-300 hover:bg-white/10'
                  }`}
                >
                  {overview.adminConfig.registrationsLocked ? 'Registrations Paused (Tap to Resume)' : 'Pause New Registrations'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void handleToggleConfig({
                      publicRoomsLocked: !overview.adminConfig?.publicRoomsLocked,
                    })
                  }
                  className={`px-3.5 py-2 rounded-xl text-xs font-semibold border ${
                    overview.adminConfig.publicRoomsLocked
                      ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                      : 'bg-white/5 border-white/10 text-slate-300 hover:bg-white/10'
                  }`}
                >
                  {overview.adminConfig.publicRoomsLocked ? 'Public Rooms Paused (Tap to Resume)' : 'Pause Public Parties'}
                </button>
              </div>
            </div>
          )}

          {/* Recent Admin Audit Log */}
          {overview.auditLog && overview.auditLog.length > 0 && (
            <div className="syncwave-card rounded-2xl p-4 space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Recent Admin Audit Log
              </h3>
              <div className="max-h-40 overflow-y-auto space-y-1.5 text-[11px] font-mono">
                {overview.auditLog.map((entry, idx) => (
                  <div key={`${entry.ts}-${idx}`} className="flex items-center justify-between gap-2 text-slate-400">
                    <span className="truncate text-slate-200">
                      {entry.action} → {entry.target}
                    </span>
                    <span className="shrink-0 text-[10px]">
                      {new Date(entry.ts).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: ROOMS */}
      {adminTab === 'rooms' && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={roomSearch}
                onChange={(e) => setRoomSearch(e.target.value)}
                placeholder="Search room code, name, or user..."
                className="w-full pl-8 pr-3 py-2 rounded-xl bg-[#0A0F1C] border border-white/10 text-xs text-white outline-none focus:border-[#00E5FF]/50"
              />
            </div>
            <div className="flex gap-1">
              {(['all', 'public', 'private', 'friendChat'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setRoomFilter(f)}
                  className={`px-2.5 py-2 rounded-xl text-[11px] font-semibold ${
                    roomFilter === f
                      ? 'bg-[#00E5FF]/20 text-[#00E5FF] border border-[#00E5FF]/40'
                      : 'bg-white/5 text-slate-400 hover:text-white'
                  }`}
                >
                  {f === 'all' ? 'All' : f === 'friendChat' ? '1-on-1' : f === 'public' ? 'Public' : 'Private'}
                </button>
              ))}
            </div>
          </div>

          {filteredRooms.length === 0 ? (
            <div className="syncwave-card rounded-2xl p-6 text-center text-xs text-slate-400">
              No active rooms match this filter.
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredRooms.map((room) => {
                const expanded = inspectedRoomId === room.id;
                return (
                  <div key={room.id} className="syncwave-card rounded-2xl p-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-bold text-white truncate">{room.name}</span>
                          <span className="text-[11px] font-mono px-2 py-0.5 rounded-lg bg-white/5 text-slate-300">
                            {room.id}
                          </span>
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                              room.isFriendChat
                                ? 'bg-indigo-500/20 text-indigo-300'
                                : room.visibility === 'public'
                                  ? 'bg-[#00E5FF]/15 text-[#00E5FF]'
                                  : 'bg-emerald-500/15 text-emerald-300'
                            }`}
                          >
                            {room.isFriendChat ? '1-on-1 Chat' : room.visibility}
                          </span>
                          {room.roomLocked && (
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300">
                              Locked
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-400 mt-1">
                          {room.viewerCount}/{room.maxViewers ?? '∞'} viewers
                          {room.waitingCount > 0 ? ` · ${room.waitingCount} waiting` : ''}
                          {' · '}
                          {room.sourceType === 'none' ? 'No media' : room.sourceTitle}
                          {' · '}
                          Created {formatRelativeTime(room.createdAt)}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {room.roomLocked && (
                          <button
                            type="button"
                            onClick={() => void handleUnlockRoom(room.id)}
                            className="px-2.5 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-xs font-semibold text-amber-300 inline-flex items-center gap-1"
                            title="Force Unlock Room"
                          >
                            <Unlock className="w-3.5 h-3.5" />
                            Unlock
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setInspectedRoomId(expanded ? null : room.id)}
                          className="px-2.5 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-medium text-slate-200 inline-flex items-center gap-1"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          {expanded ? 'Hide' : 'Inspect'}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmAction({
                              type: 'endRoom',
                              targetId: room.id,
                              title: `End room ${room.id}?`,
                              description: `All ${room.viewerCount} participant(s) in "${room.name}" will be disconnected immediately.`,
                            })
                          }
                          className="px-2.5 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-xs font-semibold text-rose-300 inline-flex items-center gap-1"
                        >
                          <Power className="w-3.5 h-3.5" />
                          End
                        </button>
                      </div>
                    </div>

                    {expanded && (
                      <div className="pt-2 border-t border-white/10 space-y-1.5">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                          Participants ({room.peers.length})
                        </p>
                        {room.peers.length === 0 ? (
                          <p className="text-xs text-slate-500">Empty room</p>
                        ) : (
                          room.peers.map((p) => (
                            <div
                              key={p.id}
                              className="flex items-center justify-between gap-2 rounded-xl bg-white/5 px-2.5 py-1.5 text-xs"
                            >
                              <div className="min-w-0">
                                <span className="font-medium text-white">{p.displayName}</span>
                                {p.username && (
                                  <span className="ml-1.5 font-mono text-[11px] text-[#00E5FF]">@{p.username}</span>
                                )}
                                {p.isHost && (
                                  <span className="ml-1.5 text-[10px] text-amber-300 font-semibold">HOST</span>
                                )}
                              </div>
                              {p.username !== 'raneesh' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setConfirmAction({
                                      type: 'kickPeer',
                                      targetId: room.id,
                                      subId: p.id,
                                      title: `Kick ${p.displayName}?`,
                                      description: `Remove ${p.displayName} from room ${room.id}.`,
                                    })
                                  }
                                  className="px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-[11px] font-semibold text-rose-300 inline-flex items-center gap-1"
                                >
                                  <UserX className="w-3 h-3" />
                                  Kick
                                </button>
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {scheduled.length > 0 && (
            <div className="syncwave-card rounded-2xl p-3.5 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                <Calendar className="w-3.5 h-3.5 text-[#00E5FF]" />
                Scheduled Parties ({scheduled.length})
              </div>
              {scheduled.map((s) => (
                <div key={s.id} className="flex items-center justify-between gap-2 text-xs pt-1.5 border-t border-white/10">
                  <div className="min-w-0">
                    <p className="font-medium text-white truncate">{s.title}</p>
                    <p className="text-[11px] text-slate-400">
                      Host: {s.hostName} · {new Date(s.scheduledAt).toLocaleString()}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setConfirmAction({
                        type: 'deleteScheduled',
                        targetId: s.id,
                        title: 'Delete scheduled party?',
                        description: `Remove "${s.title}" from the public schedule.`,
                      })
                    }
                    className="p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: USERS */}
      {adminTab === 'users' && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Search @username or display name..."
                className="w-full pl-8 pr-3 py-2 rounded-xl bg-[#0A0F1C] border border-white/10 text-xs text-white outline-none focus:border-[#00E5FF]/50"
              />
            </div>
            <div className="flex gap-1">
              {(['all', 'online', 'banned', 'push'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setUserFilter(f)}
                  className={`px-2.5 py-2 rounded-xl text-[11px] font-semibold ${
                    userFilter === f
                      ? 'bg-[#00E5FF]/20 text-[#00E5FF] border border-[#00E5FF]/40'
                      : 'bg-white/5 text-slate-400 hover:text-white'
                  }`}
                >
                  {f === 'all' ? 'All' : f === 'online' ? 'Online' : f === 'banned' ? 'Banned' : 'Push On'}
                </button>
              ))}
            </div>
          </div>

          <div className="syncwave-card rounded-2xl divide-y divide-white/10">
            {users.length === 0 ? (
              <p className="p-5 text-center text-xs text-slate-400">No users match this filter.</p>
            ) : (
              users.map((u) => {
                const isSelf = u.username === 'raneesh';
                return (
                  <div key={u.username} className="p-3.5 flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="relative w-9 h-9 rounded-full bg-gradient-to-br from-indigo-500 to-cyan-400 flex items-center justify-center text-xs font-bold text-white shrink-0">
                        {u.displayName[0]?.toUpperCase() || 'U'}
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-[#0A0F1C] ${
                            u.online ? 'bg-emerald-400' : 'bg-slate-500'
                          }`}
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold text-white truncate">{u.displayName}</span>
                          <span className="text-[11px] font-mono text-[#00E5FF]">@{u.username}</span>
                          {isSelf && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#00E5FF]/15 text-[#00E5FF] font-semibold">
                              ADMIN
                            </span>
                          )}
                          {u.banned && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 font-semibold">
                              BANNED
                            </span>
                          )}
                          {u.pushSubCount > 0 && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 inline-flex items-center gap-0.5">
                              <Bell className="w-2.5 h-2.5" />
                              {u.pushSubCount}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-400">
                          {u.online ? `Online (${u.socketCount} socket)` : `Last seen ${formatRelativeTime(u.lastSeen)}`}
                          {' · '}
                          {u.friendCount} friends
                        </p>
                      </div>
                    </div>

                    {!isSelf && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        {u.pushSubCount > 0 && (
                          <button
                            type="button"
                            onClick={() => void handleTestPush(u.username)}
                            className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-emerald-300"
                            title="Send Test Push"
                          >
                            <Bell className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {u.online && (
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmAction({
                                type: 'disconnectUser',
                                targetId: u.username,
                                title: `Disconnect @${u.username}?`,
                                description: 'Closes all active WebSocket and Watch Party connections for this user.',
                              })
                            }
                            className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300"
                            title="Disconnect"
                          >
                            <WifiOff className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmAction({
                              type: u.banned ? 'unbanUser' : 'banUser',
                              targetId: u.username,
                              title: u.banned ? `Unban @${u.username}?` : `Ban @${u.username}?`,
                              description: u.banned
                                ? 'Allow this @username to log in and register again.'
                                : 'Immediately disconnect and block this @username from logging in.',
                            })
                          }
                          className={`px-2.5 py-1.5 rounded-xl text-[11px] font-semibold inline-flex items-center gap-1 ${
                            u.banned
                              ? 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300'
                              : 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-300'
                          }`}
                        >
                          {u.banned ? <UserCheck className="w-3.5 h-3.5" /> : <Ban className="w-3.5 h-3.5" />}
                          {u.banned ? 'Unban' : 'Ban'}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmAction({
                              type: 'deleteUser',
                              targetId: u.username,
                              title: `Delete @${u.username}?`,
                              description: 'Permanently deletes this account, its friendships, and push subscriptions.',
                            })
                          }
                          className="p-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-300"
                          title="Delete Account"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* TAB 4: BROADCAST */}
      {adminTab === 'broadcast' && (
        <form onSubmit={(e) => void handleSendBroadcast(e)} className="syncwave-card rounded-3xl p-4 sm:p-5 space-y-3.5">
          <div>
            <h3 className="text-sm font-bold text-white">Global System Broadcast</h3>
            <p className="text-xs text-slate-400">
              Send a live announcement to active Watch Parties and/or online users in the Lobby.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {(
              [
                { id: 'all', label: 'All (Rooms + Lobby)' },
                { id: 'rooms', label: 'Active Rooms Only' },
                { id: 'social', label: 'Online Lobby Users' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setBroadcastTarget(opt.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold ${
                  broadcastTarget === opt.id
                    ? 'bg-[#00E5FF]/20 text-[#00E5FF] border border-[#00E5FF]/40'
                    : 'bg-white/5 text-slate-400 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}

            <button
              type="button"
              onClick={() => setBroadcastSeverity((s) => (s === 'info' ? 'warning' : 'info'))}
              className={`ml-auto px-3 py-1.5 rounded-xl text-xs font-semibold ${
                broadcastSeverity === 'warning'
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                  : 'bg-white/5 text-slate-300'
              }`}
            >
              Severity: {broadcastSeverity === 'warning' ? 'Warning' : 'Info'}
            </button>
          </div>

          <div className="space-y-1">
            <textarea
              value={broadcastText}
              onChange={(e) => setBroadcastText(e.target.value.slice(0, 240))}
              rows={3}
              placeholder="Write your announcement (max 240 chars)..."
              className="w-full rounded-2xl bg-[#0A0F1C] border border-white/10 focus:border-[#00E5FF]/60 p-3 text-xs text-white outline-none resize-none"
            />
            <p className="text-[11px] text-slate-400 text-right">{broadcastText.length}/240</p>
          </div>

          <button
            type="submit"
            disabled={!broadcastText.trim() || broadcastSending}
            className="w-full py-2.5 rounded-xl syncwave-cyan-btn disabled:opacity-40 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
          >
            <Megaphone className="w-3.5 h-3.5" />
            {broadcastSending ? 'Sending...' : 'Send Broadcast'}
          </button>
        </form>
      )}

      {/* Confirmation Modal (portaled to document.body so it covers full viewport over header & bottom nav) */}
      {confirmAction &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed inset-0 z-[70] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="w-full max-w-sm syncwave-card rounded-3xl p-6 space-y-5 shadow-2xl border border-[#00E5FF]/35 animate-modal-pop">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#7C3AED] to-[#0284C7] flex items-center justify-center text-white shadow-md shrink-0">
                    <ShieldAlert className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-[#00E5FF]">
                      Admin Action
                    </span>
                    <h3 className="text-base font-extrabold text-white leading-tight mt-0.5">
                      {confirmAction.title}
                    </h3>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setConfirmAction(null)}
                  className="p-1.5 rounded-full hover:bg-white/10 text-slate-400 hover:text-white"
                  aria-label="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">{confirmAction.description}</p>
              <div className="flex gap-2.5">
                <button
                  type="button"
                  onClick={() => void executeConfirmedAction()}
                  className="flex-1 py-3 rounded-2xl bg-rose-500/25 hover:bg-rose-500/35 border border-rose-500/40 text-xs font-bold text-rose-200"
                >
                  Confirm
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmAction(null)}
                  className="px-4 py-3 rounded-2xl bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};
