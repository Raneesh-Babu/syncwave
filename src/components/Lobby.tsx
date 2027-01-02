import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Ban,
  Bell,
  Bookmark,
  Calendar,
  Check,
  ClipboardPaste,
  Compass,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileVideo,
  Globe,
  HardDrive,
  ImagePlus,
  KeyRound,
  Lock,
  LogOut,
  MessageSquare,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  Shield,
  ShieldAlert,
  Sparkles,
  Sun,
  Trash2,
  User,
  UserMinus,
  UserPlus,
  Users,
  X,
  Youtube,
} from 'lucide-react';
import type {
  FriendEntry,
  PublicRoomSummary,
  RoomInvitePayload,
  RoomVisibility,
  ScheduledParty,
  ServerMessage,
} from '../../shared/protocol.ts';
import {
  deriveAuthVerifier,
  deriveFriendRoomSecret,
  generateSecureSecret,
  getOrCreateIdentityKeyPair,
} from '../lib/crypto.ts';
import { formatTime, parseMediaUrl } from '../lib/mediaUtils.ts';
const AdminPanel = React.lazy(() =>
  import('./AdminPanel.tsx').then((m) => ({ default: m.AdminPanel })),
);
import {
  appendDmHistory,
  claimUniqueUsername,
  clearSocialAccountLocal,
  decryptIncomingDirectMessage,
  encryptDirectMessageForFriend,
  formatLastSeen,
  generateAndBindRecoveryKey,
  getSavedRecoveryKey,
  getSavedSocialProfile,
  isPushPreferenceEnabled,
  logoutSocialAccount,
  recoverAccountWithKey,
  subscribeToWebPush,
  unsubscribeFromWebPush,
  type DecryptedDm,
  type SocialProfile,
} from '../lib/socialClient.ts';
import { compressImageToDataUrl } from '../lib/subtitleUtils.ts';
import { playReceivePing } from '../lib/soundUtils.ts';
import { SYNCWAVE_CHANGELOG } from '../lib/changelog.ts';
import { useTheme } from '../lib/theme.ts';
import { VersionHistoryModal } from './VersionHistoryModal.tsx';
import { WelcomeAuthModal } from './WelcomeAuthModal.tsx';

declare const __APP_BUILD_ID__: string;
declare const __APP_BUILD_TIME__: string;

export interface JoinSessionPayload {
  roomId: string;
  displayName: string;
  secret?: string;
  chatWith?: string;
}

interface LobbyProps {
  initialRoomId?: string;
  initialSecret?: string;
  notice?: string | null;
  isOnline?: boolean;
  onDismissNotice?: () => void;
  onJoinRoom: (payload: JoinSessionPayload) => void;
}

type NavTab = 'discover' | 'parties' | 'friends' | 'notifications' | 'settings' | 'admin';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const Lobby: React.FC<LobbyProps> = ({
  initialRoomId = '',
  initialSecret = '',
  notice = null,
  isOnline = true,
  onDismissNotice,
  onJoinRoom,
}) => {
  const [theme, toggleTheme] = useTheme();
  const [activeNav, setActiveNav] = useState<NavTab>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('tab') === 'friends' || params.get('chatWith') ? 'friends' : 'discover';
  });
  const [pendingChatWith, setPendingChatWith] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('chatWith');
  });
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
  const [previewImage, setPreviewImage] = useState<string | undefined>(undefined);
  const [maxViewers, setMaxViewers] = useState<number | null>(6);
  const [startInLobby, setStartInLobby] = useState(true);
  const [chatOnlyMode, setChatOnlyMode] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Schedule Party Modal
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [schedTitle, setSchedTitle] = useState('');
  const [schedTime, setSchedTime] = useState('Tonight • 8:00 PM');
  const [schedPreviewImage, setSchedPreviewImage] = useState<string | undefined>(undefined);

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
      return JSON.parse(localStorage.getItem('syncwave:history') || '[]');
    } catch {
      return [];
    }
  });

  // Baserow Social Identity, Friends, Presence, DMs & Push
  const [socialProfile, setSocialProfile] = useState<SocialProfile | null>(() => getSavedSocialProfile());
  const [usernameInput, setUsernameInput] = useState('');
  const [usernameError, setUsernameError] = useState<string | null>(null);
  const [claimingUsername, setClaimingUsername] = useState(false);
  const [socialFriends, setSocialFriends] = useState<FriendEntry[]>([]);
  const [blockedUsers, setBlockedUsers] = useState<string[]>([]);
  const [confirmFriendAction, setConfirmFriendAction] = useState<{
    type: 'unfriend' | 'block';
    username: string;
    displayName?: string;
  } | null>(null);
  const [settingsAccountMsg, setSettingsAccountMsg] = useState<string | null>(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState<string | null>(() => getSavedRecoveryKey());
  const [showRecoveryKey, setShowRecoveryKey] = useState(false);
  const [copiedRecoveryKey, setCopiedRecoveryKey] = useState(false);
  const [recoverUsernameInput, setRecoverUsernameInput] = useState('');
  const [recoverKeyInput, setRecoverKeyInput] = useState('');
  const [recovering, setRecovering] = useState(false);
  const [showRecoveryBanner, setShowRecoveryBanner] = useState(false);
  const [userSearch, setUserSearch] = useState('');
  const [searchResults, setSearchResults] = useState<
    Array<{ username: string; displayName: string; online: boolean; lastSeen: number }>
  >([]);
  const [socialFeedback, setSocialFeedback] = useState<string | null>(null);
  const [showVersionHistory, setShowVersionHistory] = useState(false);
  const [isNewUpdateModal, setIsNewUpdateModal] = useState(false);
  const [pushActive, setPushActive] = useState<boolean>(
    () =>
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted' &&
      isPushPreferenceEnabled(),
  );
  const [pushToggling, setPushToggling] = useState(false);
  const [autoRefreshLobby, setAutoRefreshLobby] = useState<boolean>(
    () => localStorage.getItem('syncwave:autoRefresh') !== 'false',
  );
  const [refreshingApp, setRefreshingApp] = useState(false);
  const versionHoldTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [unreadDmMap, setUnreadDmMap] = useState<Record<string, number>>({});
  const [inAppInvites, setInAppInvites] = useState<RoomInvitePayload[]>([]);
  const [incomingInviteModal, setIncomingInviteModal] = useState<RoomInvitePayload | null>(null);
  const [showWelcomeAuth, setShowWelcomeAuth] = useState<boolean>(
    () =>
      !getSavedSocialProfile() &&
      !initialRoomId &&
      !sessionStorage.getItem('syncwave:guestSkipped'),
  );
  const displayNameSyncTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [activeDmFriend, setActiveDmFriend] = useState<FriendEntry | null>(null);
  const [dmMessages, setDmMessages] = useState<DecryptedDm[]>([]);
  const [dmInput, setDmInput] = useState('');
  const socialWsRef = React.useRef<WebSocket | null>(null);
  const pendingDmQueueRef = React.useRef<string[]>([]);
  const [adminToast, setAdminToast] = useState<{ text: string; severity: 'info' | 'warning' } | null>(null);
  const isAdmin = socialProfile?.username?.toLowerCase() === 'raneesh';

  useEffect(() => {
    if (activeNav === 'admin' && !isAdmin) {
      setActiveNav('discover');
    }
  }, [activeNav, isAdmin]);

  const refreshSocialFriends = useCallback(async () => {
    if (!socialProfile) return;
    try {
      const sessionQuery = socialProfile.sessionId
        ? `&sessionId=${encodeURIComponent(socialProfile.sessionId)}`
        : '';
      const res = await fetch(
        `/api/friends?userToken=${encodeURIComponent(socialProfile.userToken)}${sessionQuery}`,
      );
      if (res.ok) {
        const data = (await res.json()) as { friends?: FriendEntry[]; blocked?: string[] };
        if (data.friends) setSocialFriends(data.friends);
        if (data.blocked) setBlockedUsers(data.blocked);
      } else if (res.status === 401) {
        clearSocialAccountLocal();
        setSocialProfile(null);
        setRecoveryKey(null);
        setSocialFriends([]);
        setShowWelcomeAuth(true);
      }
    } catch {
      // ignore
    }
  }, [socialProfile]);

  useEffect(() => {
    if (showWelcomeAuth || initialRoomId) return;
    const latest = SYNCWAVE_CHANGELOG[0]?.version;
    if (!latest) return;
    try {
      const seen = localStorage.getItem('syncwave:lastSeenVersion');
      if (seen !== latest) {
        localStorage.setItem('syncwave:lastSeenVersion', latest);
        setIsNewUpdateModal(true);
        setShowVersionHistory(true);
      }
    } catch {
      // ignore
    }
  }, [showWelcomeAuth, initialRoomId]);

  useEffect(() => {
    const clearBadge = () => {
      if (document.visibilityState === 'visible') {
        void (navigator as Navigator & { clearAppBadge?: () => Promise<void> }).clearAppBadge?.().catch(() => {});
      }
    };
    clearBadge();
    document.addEventListener('visibilitychange', clearBadge);
    return () => document.removeEventListener('visibilitychange', clearBadge);
  }, []);

  useEffect(() => {
    const total =
      Object.values(unreadDmMap).reduce((a, b) => a + b, 0) +
      socialFriends.filter((f) => f.status === 'pending_in').length +
      inAppInvites.length;
    const nav = navigator as Navigator & {
      setAppBadge?: (count?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    if (total > 0 && document.visibilityState !== 'visible') {
      void nav.setAppBadge?.(total).catch(() => {});
    } else if (total === 0) {
      void nav.clearAppBadge?.().catch(() => {});
    }
  }, [unreadDmMap, socialFriends, inAppInvites.length]);

  useEffect(() => {
    if (!socialProfile) return;

    // Ensure Baserow / server has our saved profile & push subscription
    void (async () => {
      try {
        const meRes = await fetch(`/api/users/me?userToken=${encodeURIComponent(socialProfile.userToken)}`);
        const meData = meRes.ok ? ((await meRes.json()) as { publicKeyJwk?: Record<string, unknown> }) : null;
        if (meRes.status === 404 || !meData?.publicKeyJwk?.x) {
          const { publicKeyJwk } = await getOrCreateIdentityKeyPair();
          await fetch('/api/users/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              username: socialProfile.username,
              userToken: socialProfile.userToken,
              displayName: socialProfile.displayName,
              publicKeyJwk,
            }),
          });
        }
      } catch {
        // ignore
      }
      if (
        isPushPreferenceEnabled() &&
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted'
      ) {
        const pushRes = await subscribeToWebPush(socialProfile.userToken);
        if (pushRes.ok) setPushActive(true);
      }
      void refreshSocialFriends();
    })();

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    socialWsRef.current = ws;

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: 'social:auth',
          userToken: socialProfile.userToken,
          username: socialProfile.username,
          sessionId: socialProfile.sessionId,
        }),
      );
      if (pendingDmQueueRef.current.length > 0) {
        const queued = pendingDmQueueRef.current.splice(0);
        for (const payload of queued) {
          ws.send(payload);
        }
      }
    };

    ws.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data as string) as ServerMessage;
        if (msg.type === 'social:kicked') {
          clearSocialAccountLocal();
          sessionStorage.removeItem('syncwave:guestSkipped');
          setSocialProfile(null);
          setRecoveryKey(null);
          setSocialFriends([]);
          setBlockedUsers([]);
          setInAppInvites([]);
          setUnreadDmMap({});
          setIncomingInviteModal(null);
          setConfirmLogout(false);
          setShowWelcomeAuth(true);
          setSocialFeedback(msg.reason || 'Signed out because this account is active on another device.');
          return;
        }
        if (msg.type === 'admin:toast') {
          setAdminToast({ text: msg.text, severity: msg.severity });
          setTimeout(() => {
            setAdminToast((prev) => (prev?.text === msg.text ? null : prev));
          }, 8000);
          return;
        }
        if (msg.type === 'friend:presence') {
          setSocialFriends((prev) =>
            prev.map((f) =>
              f.username === msg.username ? { ...f, online: msg.online, lastSeen: msg.lastSeen } : f,
            ),
          );
        } else if (msg.type === 'friend:update') {
          playReceivePing();
          void refreshSocialFriends();
        } else if (msg.type === 'room:invite') {
          setInAppInvites((prev) => [
            msg,
            ...prev.filter((inv) => !(inv.roomId === msg.roomId && inv.fromUsername === msg.fromUsername)),
          ]);
          setIncomingInviteModal(msg);
          playReceivePing();
        } else if (msg.type === 'dm:receive') {
          const peerName = msg.fromUsername === socialProfile.username ? msg.toUsername : msg.fromUsername;
          const sessionQuery = socialProfile.sessionId
        ? `&sessionId=${encodeURIComponent(socialProfile.sessionId)}`
        : '';
      const res = await fetch(
        `/api/friends?userToken=${encodeURIComponent(socialProfile.userToken)}${sessionQuery}`,
      );
          let list = socialFriends;
          if (res.ok) {
            const data = (await res.json()) as { friends?: FriendEntry[] };
            if (data.friends) {
              list = data.friends;
              setSocialFriends(data.friends);
            }
          }
          const friendObj = list.find((f) => f.username === peerName);
          if (friendObj) {
            const decrypted = await decryptIncomingDirectMessage(socialProfile.username, friendObj, msg);
            const updated = appendDmHistory(peerName, decrypted);
            setActiveDmFriend((cur) => {
              if (cur && cur.username === peerName) {
                setDmMessages(updated);
              } else if (msg.fromUsername !== socialProfile.username) {
                playReceivePing();
                setUnreadDmMap((prev) => ({ ...prev, [peerName]: (prev[peerName] || 0) + 1 }));
              }
              return cur;
            });
          }
        }
      } catch {
        // ignore
      }
    };

    return () => {
      ws.close();
      socialWsRef.current = null;
    };
  }, [socialProfile, refreshSocialFriends]);

  const handleClaimUsername = async (e: React.FormEvent) => {
    e.preventDefault();
    setUsernameError(null);
    setClaimingUsername(true);
    try {
      const res = await claimUniqueUsername(usernameInput, displayName.trim() || usernameInput);
      if (!res.ok) {
        setUsernameError(res.error);
      } else {
        setSocialProfile(res.profile);
        if (res.recoveryKey) {
          setRecoveryKey(res.recoveryKey);
          setShowRecoveryBanner(true);
        }
        setUsernameInput('');
      }
    } finally {
      setClaimingUsername(false);
    }
  };

  const handleSearchUsers = async (q: string) => {
    setUserSearch(q);
    if (!q.trim()) {
      setSearchResults([]);
      return;
    }
    try {
      const res = await fetch(
        `/api/users/search?q=${encodeURIComponent(q.trim())}&me=${encodeURIComponent(socialProfile?.username || '')}`,
      );
      if (res.ok) {
        const data = (await res.json()) as {
          users?: Array<{ username: string; displayName: string; online: boolean; lastSeen: number }>;
        };
        setSearchResults(data.users || []);
      }
    } catch {
      // ignore
    }
  };

  const handleSendFriendRequest = async (toUsername: string) => {
    if (!socialProfile) return;
    setSocialFeedback(null);
    const res = await fetch('/api/friends/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userToken: socialProfile.userToken, toUsername }),
    });
    const data = (await res.json()) as { error?: string; status?: string };
    if (!res.ok) {
      setSocialFeedback(data.error || 'Could not send request.');
    } else {
      setSocialFeedback(data.status === 'accepted' ? `You and @${toUsername} are now friends!` : `Request sent to @${toUsername}.`);
      void refreshSocialFriends();
    }
  };

  const handleRespondFriend = async (fromUsername: string, accept: boolean) => {
    if (!socialProfile) return;
    await fetch('/api/friends/respond', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userToken: socialProfile.userToken, fromUsername, accept }),
    });
    void refreshSocialFriends();
  };

  const handleUnfriend = async (targetUsername: string) => {
    if (!socialProfile) return;
    await fetch('/api/friends/unfriend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userToken: socialProfile.userToken, targetUsername }),
    });
    setSocialFeedback(`Removed @${targetUsername} from friends.`);
    void refreshSocialFriends();
  };

  const handleBlockUser = async (targetUsername: string, block = true) => {
    if (!socialProfile) return;
    await fetch('/api/friends/block', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userToken: socialProfile.userToken, targetUsername, block }),
    });
    setSocialFeedback(block ? `Blocked @${targetUsername}.` : `Unblocked @${targetUsername}.`);
    void refreshSocialFriends();
  };

  const handleLogoutSocialAccount = async () => {
    if (!socialProfile) return;
    await logoutSocialAccount(socialProfile.userToken);
    socialWsRef.current?.close();
    socialWsRef.current = null;
    sessionStorage.removeItem('syncwave:guestSkipped');
    setSocialProfile(null);
    setRecoveryKey(null);
    setSocialFriends([]);
    setBlockedUsers([]);
    setInAppInvites([]);
    setUnreadDmMap({});
    setIncomingInviteModal(null);
    setConfirmLogout(false);
    setSettingsAccountMsg(null);
    setShowWelcomeAuth(true);
  };

  const handleDeleteSocialAccount = async () => {
    if (!socialProfile) return;
    setSettingsAccountMsg(null);
    setUsernameError(null);
    try {
      const res = await fetch(`/api/users/me?userToken=${encodeURIComponent(socialProfile.userToken)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userToken: socialProfile.userToken }),
      });
      if (res.ok || res.status === 404) {
        clearSocialAccountLocal();
        setSocialProfile(null);
        setRecoveryKey(null);
        setSocialFriends([]);
        setBlockedUsers([]);
        setConfirmDeleteAccount(false);
        setSettingsAccountMsg('Account deleted.');
      } else {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setUsernameError(data.error || 'Could not delete account.');
      }
    } catch {
      setUsernameError('Network error while deleting account.');
    }
  };

  const handleOpenFriendPrivateChat = useCallback(async (friend: FriendEntry) => {
    if (!socialProfile) return;
    let targetFriend = friend;
    try {
      const sessionQuery = socialProfile.sessionId
        ? `&sessionId=${encodeURIComponent(socialProfile.sessionId)}`
        : '';
      const freshRes = await fetch(
        `/api/friends?userToken=${encodeURIComponent(socialProfile.userToken)}${sessionQuery}`,
      );
      if (freshRes.ok) {
        const freshData = (await freshRes.json()) as { friends?: FriendEntry[] };
        if (freshData.friends) {
          setSocialFriends(freshData.friends);
          const found = freshData.friends.find((f) => f.username === friend.username);
          if (found) targetFriend = found;
        }
      }
    } catch {
      // fall back to cached friend entry
    }
    if (!targetFriend.publicKeyJwk?.x || !targetFriend.publicKeyJwk?.y) {
      setSocialFeedback(`@${targetFriend.username} needs to open SyncWave once to sync their encryption key.`);
      return;
    }
    setUnreadDmMap((prev) => {
      if (!prev[targetFriend.username]) return prev;
      const next = { ...prev };
      delete next[targetFriend.username];
      return next;
    });
    try {
      const { privateKey } = await getOrCreateIdentityKeyPair();
      const secret = await deriveFriendRoomSecret(privateKey, targetFriend.publicKeyJwk);
      const authVerifier = await deriveAuthVerifier(secret);
      const res = await fetch('/api/friends/chat-room', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userToken: socialProfile.userToken,
          friendUsername: targetFriend.username,
          authVerifier,
        }),
      });
      const data = (await res.json()) as { roomId?: string; roomName?: string; error?: string };
      if (!res.ok || !data.roomId) {
        setSocialFeedback(data.error || 'Could not open private chat.');
        return;
      }
      socialWsRef.current?.send(
        JSON.stringify({
          type: 'room:invite',
          toUsername: friend.username,
          roomId: data.roomId,
          roomName: data.roomName || `${friend.displayName} Private Chat`,
          secret,
          chatOnly: true,
        }),
      );
      onJoinRoom({
        roomId: data.roomId,
        displayName: displayName.trim() || socialProfile.displayName,
        secret,
        chatWith: friend.username,
      });
    } catch {
      setSocialFeedback('Could not start private chat.');
    }
  }, [socialProfile, displayName, onJoinRoom]);

  useEffect(() => {
    if (!pendingChatWith || !socialProfile) return;
    const target = pendingChatWith.toLowerCase().trim();
    const match = socialFriends.find((f) => f.username === target && f.status === 'accepted');
    if (match) {
      setPendingChatWith(null);
      if (window.location.search.includes('chatWith=')) {
        window.history.replaceState({}, '', window.location.pathname);
      }
      void handleOpenFriendPrivateChat(match);
    }
  }, [pendingChatWith, socialProfile, socialFriends, handleOpenFriendPrivateChat]);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | null;
      if (data?.type !== 'SYNCWAVE_NAVIGATE' || !data.url) return;
      try {
        const parsed = new URL(data.url, window.location.origin);
        const tab = parsed.searchParams.get('tab');
        const chatWith = parsed.searchParams.get('chatWith');
        if (tab === 'friends') {
          setActiveNav('friends');
          void refreshSocialFriends();
        }
        if (chatWith) {
          setActiveNav('friends');
          setPendingChatWith(chatWith);
          void refreshSocialFriends();
        }
      } catch {
        // ignore
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onSwMessage);
  }, [refreshSocialFriends]);

  const handleSendDm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || !socialProfile || !activeDmFriend || !dmInput.trim()) return;
    const text = dmInput.trim();
    setDmInput('');
    const encrypted = await encryptDirectMessageForFriend(socialProfile.username, activeDmFriend, text);
    const payload = JSON.stringify({
      type: 'dm:send',
      toUsername: activeDmFriend.username,
      ...encrypted,
    });
    if (socialWsRef.current?.readyState === WebSocket.OPEN) {
      socialWsRef.current.send(payload);
    } else if (pendingDmQueueRef.current.length < 50) {
      pendingDmQueueRef.current.push(payload);
    }
    const updated = appendDmHistory(activeDmFriend.username, {
      id: encrypted.id,
      fromUsername: socialProfile.username,
      toUsername: activeDmFriend.username,
      text,
      timestamp: encrypted.timestamp,
    });
    setDmMessages(updated);
  };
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
    if (socialProfile) {
      const updatedProfile = { ...socialProfile, displayName: name.trim() || socialProfile.displayName };
      setSocialProfile(updatedProfile);
      localStorage.setItem('syncwave:socialProfile', JSON.stringify(updatedProfile));
      if (displayNameSyncTimerRef.current) clearTimeout(displayNameSyncTimerRef.current);
      const trimmed = name.trim();
      if (trimmed) {
        displayNameSyncTimerRef.current = setTimeout(() => {
          void fetch('/api/users/display-name', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              userToken: socialProfile.userToken,
              displayName: trimmed,
            }),
          }).catch(() => {});
        }, 600);
      }
    }
  };

  useEffect(() => {
    return () => {
      if (displayNameSyncTimerRef.current) clearTimeout(displayNameSyncTimerRef.current);
    };
  }, []);

  const recordRecentParty = (id: string, name: string) => {
    const next = [{ id, name, at: Date.now() }, ...recentParties.filter((p) => p.id !== id)].slice(0, 10);
    setRecentParties(next);
    localStorage.setItem('syncwave:history', JSON.stringify(next));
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
    if (activeNav !== 'discover' && activeNav !== 'parties') return;
    fetchLobbyData();
    if (!autoRefreshLobby) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchLobbyData();
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [fetchLobbyData, activeNav, autoRefreshLobby]);

  useEffect(() => {
    if (!initialRoomId) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`/api/rooms/${encodeURIComponent(initialRoomId)}`);
        if (!r.ok || cancelled) return;
        const meta = (await r.json()) as {
          name?: string;
          visibility?: RoomVisibility;
          roomLocked?: boolean;
        };
        if (cancelled) return;
        if (meta.roomLocked) {
          setJoinError('This party is locked by the host.');
          return;
        }
        if (meta.visibility === 'private' && !initialSecret) {
          setJoinNeedsKey(true);
          return;
        }
        if (meta.visibility === 'private' && initialSecret) {
          const authVerifier = await deriveAuthVerifier(initialSecret.trim());
          const verifyRes = await fetch(`/api/rooms/${encodeURIComponent(initialRoomId)}/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ authVerifier }),
          });
          if (!verifyRes.ok || cancelled) {
            setJoinNeedsKey(true);
            setJoinError('Incorrect passphrase or party key.');
            return;
          }
        }
        const cleanName =
          displayName.trim() || socialProfile?.displayName || 'Guest';
        recordRecentParty(initialRoomId, meta.name || initialRoomId);
        onJoinRoom({
          roomId: initialRoomId,
          displayName: cleanName,
          secret: meta.visibility === 'private' ? initialSecret.trim() : undefined,
        });
      } catch {
        // fall back to manual join form
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
          const extractedKey =
            parsed.searchParams.get('key') ||
            (parsed.hash.startsWith('#key=') ? decodeURIComponent(parsed.hash.slice(5)) : '');
          if (extractedKey) {
            setJoinSecret(extractedKey);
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
          previewImage: chatOnlyMode ? undefined : previewImage,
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
        previewImage: schedPreviewImage,
      }),
    });
    if (res.ok) {
      const data = (await res.json().catch(() => ({}))) as {
        party?: ScheduledParty;
        hostToken?: string;
      };
      if (data.party?.id && data.hostToken) {
        localStorage.setItem(`syncwave:schedToken:${data.party.id}`, data.hostToken);
      }
      setSchedTitle('');
      setSchedPreviewImage(undefined);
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
      const schedToken = localStorage.getItem(`syncwave:schedToken:${sp.id}`) || '';
      await fetch(`/api/scheduled/${encodeURIComponent(sp.id)}`, {
        method: 'DELETE',
        headers: schedToken ? { 'X-Schedule-Token': schedToken } : {},
      });
      localStorage.removeItem(`syncwave:schedToken:${sp.id}`);
      recordRecentParty(data.roomId, data.name || sp.title);
      onJoinRoom({ roomId: data.roomId, displayName: cleanName });
    }
  };

  const handleDeleteScheduled = async (id: string) => {
    const schedToken = localStorage.getItem(`syncwave:schedToken:${id}`) || '';
    await fetch(`/api/scheduled/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: schedToken ? { 'X-Schedule-Token': schedToken } : {},
    });
    localStorage.removeItem(`syncwave:schedToken:${id}`);
    fetchLobbyData();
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
              onClick={() => setShowSearch((v) => !v)}
              className="p-2 rounded-full hover:bg-white/10 text-slate-300 transition-colors"
              aria-label="Search parties"
            >
              <Search className="w-5 h-5" />
            </button>
            {(() => {
              const pendingRequestsCount = socialFriends.filter((f) => f.status === 'pending_in').length;
              const unreadDmCount = Object.values(unreadDmMap).reduce((sum, n) => sum + (n || 0), 0);
              const totalAlerts = inAppInvites.length + pendingRequestsCount + unreadDmCount;
              return (
                <button
                  type="button"
                  onClick={() =>
                    setActiveNav((prev) => (prev === 'notifications' ? 'discover' : 'notifications'))
                  }
                  className={`relative p-2 rounded-full transition-colors ${
                    activeNav === 'notifications'
                      ? 'bg-[#00E5FF]/15 text-[#00E5FF]'
                      : 'hover:bg-white/10 text-slate-300'
                  }`}
                  aria-label="Notifications and invites"
                  title="Notifications & Invites"
                >
                  <Bell className="w-5 h-5" />
                  {totalAlerts > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center">
                      {totalAlerts > 9 ? '9+' : totalAlerts}
                    </span>
                  )}
                </button>
              );
            })()}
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
          <div className="space-y-6 animate-tab-enter">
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
                        {room.previewImage ? (
                          <img
                            src={room.previewImage}
                            alt={room.name}
                            className="w-14 h-14 rounded-xl object-cover border border-white/10 shrink-0 bg-black/40"
                          />
                        ) : (
                          <div className="w-12 h-14 rounded-xl bg-gradient-to-br from-indigo-500/25 to-cyan-500/20 border border-white/10 flex flex-col items-center justify-center shrink-0 text-lg">
                            🎬
                          </div>
                        )}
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
                        <div className="flex items-center gap-3 min-w-0">
                          {sp.previewImage && (
                            <img
                              src={sp.previewImage}
                              alt={sp.title}
                              className="w-12 h-12 rounded-xl object-cover border border-white/10 shrink-0 bg-black/40"
                            />
                          )}
                          <div className="min-w-0">
                            <h3 className="text-sm font-semibold text-white truncate">
                              {sp.scheduledAt} • {sp.title}
                            </h3>
                            <p className="text-xs text-slate-400 mt-0.5">
                              Hosted by {sp.hostName} • {sp.rsvpCount} going
                            </p>
                          </div>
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
          </div>
        )}

        {activeNav === 'parties' && (
          <section className="space-y-5 animate-tab-enter">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-white">My Parties &amp; History</h2>
              {recentParties.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setRecentParties([]);
                    localStorage.removeItem('syncwave:history');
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
          <section className="space-y-4 animate-tab-enter">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <h2 className="text-lg font-bold text-white">Watch Friends</h2>
                {socialProfile && (
                  <p className="text-xs text-[#00E5FF] font-mono">@{socialProfile.username}</p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(true)}
                  className="px-3.5 py-1.5 rounded-xl syncwave-cyan-btn font-semibold text-xs inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Private Party
                </button>
              </div>
            </div>

            {showRecoveryBanner && recoveryKey && (
              <div className="syncwave-card rounded-2xl p-3.5 border border-[#00E5FF]/35 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-[#00E5FF]">Save Your Recovery Key</p>
                    <p className="text-[11px] text-slate-300 mt-0.5">
                      Keep this key safe to restore @{socialProfile?.username} if you ever uninstall SyncWave.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowRecoveryBanner(false)}
                    className="p-1 text-slate-400 hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(recoveryKey);
                        setCopiedRecoveryKey(true);
                        setTimeout(() => setCopiedRecoveryKey(false), 1800);
                      } catch {
                        // ignore
                      }
                    }}
                    className="px-3 py-1.5 rounded-xl syncwave-cyan-btn text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    {copiedRecoveryKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedRecoveryKey ? 'Copied!' : 'Copy Recovery Key'}
                  </button>
                </div>
              </div>
            )}

            {!socialProfile ? (
              <form onSubmit={handleClaimUsername} className="syncwave-card rounded-2xl p-4 space-y-3 border border-[#00E5FF]/25">
                <div>
                  <h3 className="text-sm font-bold text-white">Claim Your Unique @username</h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Set once (never duplicated) so friends can find you, see online status, send 1-on-1 encrypted messages, and invite you without links.
                  </p>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={usernameInput}
                    onChange={(e) => setUsernameInput(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                    placeholder="e.g. alex_99"
                    maxLength={20}
                    required
                    className="flex-1 bg-[#0A0F1C] border border-white/10 focus:border-[#00E5FF]/60 rounded-xl px-3 py-2 text-xs font-mono text-white placeholder:text-slate-500 outline-none"
                  />
                  <button
                    type="submit"
                    disabled={claimingUsername || usernameInput.length < 3}
                    className="px-4 py-2 rounded-xl syncwave-cyan-btn disabled:opacity-40 text-xs font-semibold shrink-0"
                  >
                    {claimingUsername ? 'Claiming…' : 'Claim @'}
                  </button>
                </div>
                {usernameError && <p className="text-xs text-rose-400">{usernameError}</p>}
                <button
                  type="button"
                  onClick={() => setActiveNav('settings')}
                  className="text-[11px] text-[#00E5FF] hover:underline"
                >
                  Already have a @username? Recover in Settings →
                </button>
              </form>
            ) : (
              <div className="space-y-3">
                {/* Search users by @username */}
                <div className="syncwave-card rounded-2xl p-3.5 space-y-2.5">
                  <div className="flex items-center gap-2">
                    <Search className="w-4 h-4 text-slate-400 shrink-0" />
                    <input
                      type="text"
                      value={userSearch}
                      onChange={(e) => void handleSearchUsers(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          setUserSearch('');
                          setSearchResults([]);
                          setSocialFeedback(null);
                        }
                      }}
                      placeholder="Find friend by @username…"
                      className="flex-1 bg-transparent text-xs text-white placeholder:text-slate-500 outline-none"
                    />
                    {(userSearch || searchResults.length > 0) && (
                      <button
                        type="button"
                        onClick={() => {
                          setUserSearch('');
                          setSearchResults([]);
                          setSocialFeedback(null);
                        }}
                        className="p-1 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white"
                        title="Close search"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  {socialFeedback && <p className="text-[11px] text-[#00E5FF]">{socialFeedback}</p>}
                  {(() => {
                    const filteredResults = searchResults.filter(
                      (u) => !socialFriends.some((f) => f.username === u.username && f.status === 'accepted'),
                    );
                    if (userSearch.trim() && filteredResults.length === 0) {
                      return (
                        <p className="text-[11px] text-slate-500 pt-1 border-t border-white/10">
                          No new users found for &ldquo;{userSearch.trim()}&rdquo;
                        </p>
                      );
                    }
                    if (filteredResults.length === 0) return null;
                    return (
                      <div className="space-y-1.5 pt-1 border-t border-white/10">
                        {filteredResults.map((u) => {
                          const existing = socialFriends.find((f) => f.username === u.username);
                          return (
                            <div key={u.username} className="flex items-center justify-between gap-2 text-xs py-1">
                              <div>
                                <span className="font-semibold text-white">{u.displayName}</span>{' '}
                                <span className="font-mono text-slate-400">@{u.username}</span>
                              </div>
                              {existing?.status === 'pending_out' ? (
                                <span className="px-2.5 py-1 rounded-lg bg-white/5 text-slate-400 text-[11px]">
                                  Requested
                                </span>
                              ) : existing?.status === 'pending_in' ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    void handleRespondFriend(u.username, true);
                                    setUserSearch('');
                                    setSearchResults([]);
                                  }}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-500/35 text-emerald-300 font-semibold text-[11px]"
                                >
                                  Accept
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    void handleSendFriendRequest(u.username);
                                    setUserSearch('');
                                    setSearchResults([]);
                                  }}
                                  className="px-2.5 py-1 rounded-lg bg-[#00E5FF]/15 border border-[#00E5FF]/35 text-[#00E5FF] font-semibold text-[11px] inline-flex items-center gap-1"
                                >
                                  <UserPlus className="w-3 h-3" /> Add
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>

                {/* Incoming Requests */}
                {socialFriends.filter((f) => f.status === 'pending_in').length > 0 && (
                  <div className="syncwave-card rounded-2xl p-3.5 space-y-2 border border-amber-500/25">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                      Friend Requests
                    </p>
                    {socialFriends
                      .filter((f) => f.status === 'pending_in')
                      .map((req) => (
                        <div key={req.username} className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-white font-medium">
                            {req.displayName}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleRespondFriend(req.username, true)}
                              className="px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-500/35 text-emerald-300 font-semibold"
                            >
                              Accept
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleRespondFriend(req.username, false)}
                              className="px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 font-semibold"
                            >
                              Decline
                            </button>
                          </div>
                        </div>
                      ))}
                  </div>
                )}

                {/* Accepted Friends */}
                {socialFriends.filter((f) => f.status === 'accepted').length === 0 ? (
                  <div className="syncwave-card rounded-2xl p-6 text-center space-y-2">
                    <Users className="w-9 h-9 text-[#00E5FF] mx-auto" />
                    <p className="text-sm font-medium text-white">No friends added yet</p>
                    <p className="text-xs text-slate-400 max-w-md mx-auto">
                      Search by @username above to send a friend request. Once accepted, you can chat offline/online and invite them straight into any room!
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {socialFriends
                      .filter((f) => f.status === 'accepted')
                      .map((friend) => (
                        <div
                          key={friend.username}
                          className="syncwave-card rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="relative w-9 h-9 rounded-full bg-gradient-to-br from-violet-500 to-cyan-400 flex items-center justify-center text-xs font-bold text-white shrink-0">
                              {friend.displayName[0]?.toUpperCase() || friend.username[0]?.toUpperCase()}
                              <span
                                className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-[#0A0F1C] ${
                                  friend.online ? 'bg-emerald-400 animate-ping-ring' : 'bg-slate-500'
                                }`}
                              />
                            </div>
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-white truncate">
                                {friend.displayName}
                              </p>
                              <p className="text-[11px] text-slate-400">
                                {formatLastSeen(friend.online, friend.lastSeen)}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => void handleOpenFriendPrivateChat(friend)}
                              className="relative px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 text-xs font-semibold inline-flex items-center gap-1"
                            >
                              <MessageSquare className="w-3.5 h-3.5 text-[#00E5FF]" /> Chat
                              {(unreadDmMap[friend.username] || 0) > 0 && (
                                <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-rose-500 text-white text-[10px] font-bold">
                                  {unreadDmMap[friend.username]}
                                </span>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRoomName(`${friend.displayName} & ${displayName.trim() || 'Me'}`);
                                setVisibility('private');
                                setShowCreateModal(true);
                              }}
                              className="px-2.5 py-1.5 rounded-xl bg-[#00E5FF]/15 border border-[#00E5FF]/35 text-[#00E5FF] text-xs font-semibold"
                            >
                              Party
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmFriendAction({
                                  type: 'unfriend',
                                  username: friend.username,
                                  displayName: friend.displayName,
                                })
                              }
                              className="p-1.5 rounded-xl bg-white/5 hover:bg-amber-500/20 text-slate-400 hover:text-amber-300"
                              title="Unfriend"
                            >
                              <UserMinus className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmFriendAction({
                                  type: 'block',
                                  username: friend.username,
                                  displayName: friend.displayName,
                                })
                              }
                              className="p-1.5 rounded-xl bg-white/5 hover:bg-rose-500/20 text-slate-400 hover:text-rose-400"
                              title="Block user"
                            >
                              <Ban className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                  </div>
                )}

                {blockedUsers.length > 0 && (
                  <div className="syncwave-card rounded-2xl p-3.5 space-y-2 border border-rose-500/20">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-rose-300">
                      Blocked Users
                    </p>
                    {blockedUsers.map((uname) => (
                      <div key={uname} className="flex items-center justify-between text-xs">
                        <span className="font-mono text-slate-300">@{uname}</span>
                        <button
                          type="button"
                          onClick={() => void handleBlockUser(uname, false)}
                          className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-slate-200 text-[11px] font-semibold"
                        >
                          Unblock
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {activeNav === 'settings' && (
          <section className="space-y-5 animate-tab-enter">
            {isAdmin && (
              <div className="syncwave-hero-border rounded-3xl">
                <div className="syncwave-card rounded-[calc(1.5rem-1px)] p-4 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#00E5FF] to-indigo-500 flex items-center justify-center text-[#080C16] shrink-0">
                      <ShieldAlert className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-white truncate">Admin Console</p>
                      <p className="text-[11px] text-slate-400 truncate">
                        Manage live rooms, users, bans &amp; broadcasts
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveNav('admin')}
                    className="px-3.5 py-2 rounded-xl syncwave-cyan-btn text-xs font-semibold shrink-0"
                  >
                    Open →
                  </button>
                </div>
              </div>
            )}
            {/* Premium Profile Hero Card */}
            <div className="syncwave-hero-border rounded-3xl p-5 space-y-4 shadow-lg">
              <div className="flex items-center gap-4">
                <div className="relative w-14 h-14 rounded-2xl bg-gradient-to-br from-[#7C3AED] to-[#0284C7] flex items-center justify-center text-xl font-extrabold text-white shadow-md shrink-0">
                  {(displayName.trim()[0] || socialProfile?.username[0] || 'G').toUpperCase()}
                  <span
                    className={`absolute -bottom-1 -right-1 w-3.5 h-3.5 rounded-full border-2 border-white ${
                      socialProfile ? 'bg-emerald-500' : 'bg-slate-400'
                    }`}
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-lg font-extrabold tracking-tight text-white truncate">
                      {displayName.trim() || socialProfile?.displayName || 'Guest'}
                    </h2>
                    {socialProfile ? (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-semibold text-emerald-300">
                        Active today
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full bg-white/10 border border-white/15 text-[10px] font-semibold text-slate-300">
                        Guest Session
                      </span>
                    )}
                  </div>
                  <p className="text-xs font-mono text-[#00E5FF] mt-0.5 truncate">
                    {socialProfile ? `@${socialProfile.username}` : 'No @username registered yet'}
                  </p>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                  Display Name
                </label>
                <div className="flex items-center gap-2.5 bg-[#0A0F1C]/80 border border-white/10 focus-within:border-[#00E5FF] rounded-2xl px-3.5 py-2.5 transition-colors">
                  <User className="w-4 h-4 text-slate-400 shrink-0" />
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => saveDisplayName(e.target.value)}
                    placeholder="Enter your nickname…"
                    maxLength={32}
                    className="flex-1 bg-transparent text-sm font-medium text-white outline-none"
                  />
                </div>
              </div>
            </div>

            {/* Section 1: Identity & @username */}
            <div className="space-y-2">
              <p className="px-1 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Identity &amp; Handle
              </p>
              <div className="syncwave-card rounded-3xl p-4 sm:p-5 space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-bold text-white">
                      {socialProfile ? 'Change @username' : 'Claim Unique @username'}
                    </p>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Friends find and add you using this handle.
                    </p>
                  </div>
                </div>

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setSettingsAccountMsg(null);
                    setUsernameError(null);
                    const targetHandle = usernameInput.trim() || socialProfile?.username || '';
                    if (!targetHandle) return;
                    setClaimingUsername(true);
                    try {
                      const res = await claimUniqueUsername(targetHandle, displayName.trim() || targetHandle);
                      if (!res.ok) {
                        setUsernameError(res.error);
                      } else {
                        setSocialProfile(res.profile);
                        if (res.recoveryKey) setRecoveryKey(res.recoveryKey);
                        setUsernameInput('');
                        setSettingsAccountMsg(`Saved @${res.profile.username}`);
                      }
                    } finally {
                      setClaimingUsername(false);
                    }
                  }}
                  className="flex gap-2"
                >
                  <input
                    type="text"
                    value={usernameInput}
                    onChange={(e) => setUsernameInput(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                    placeholder={socialProfile ? 'New @username…' : 'Choose @username…'}
                    maxLength={20}
                    className="flex-1 bg-[#0A0F1C] border border-white/10 focus:border-[#00E5FF]/60 rounded-2xl px-3.5 py-2.5 text-xs font-mono text-white placeholder:text-slate-500 outline-none"
                  />
                  <button
                    type="submit"
                    disabled={claimingUsername || usernameInput.length < 3}
                    className="px-4 py-2.5 rounded-2xl syncwave-cyan-btn disabled:opacity-40 text-xs font-bold shrink-0"
                  >
                    {socialProfile ? 'Update' : 'Register'}
                  </button>
                </form>

                {usernameError && (
                  <p className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-xl px-3 py-2">
                    {usernameError}
                  </p>
                )}
                {settingsAccountMsg && (
                  <p className="text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 rounded-xl px-3 py-2">
                    {settingsAccountMsg}
                  </p>
                )}

                <p className="text-[11px] text-slate-400 leading-relaxed">
                  {socialProfile
                    ? 'Active today • Accounts with no activity for 30 days are automatically deleted and their @username is released.'
                    : 'Inactivity policy: Registered @username accounts inactive for 30 days are automatically deleted.'}
                </p>
              </div>
            </div>

            {/* Section 2: Security & Recovery */}
            <div className="space-y-2">
              <p className="px-1 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Security &amp; Recovery
              </p>
              <div className="syncwave-card rounded-3xl p-4 sm:p-5 space-y-4">
                {socialProfile ? (
                  <>
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 text-xs font-bold text-white">
                          <KeyRound className="w-4 h-4 text-[#00E5FF]" />
                          Recovery Key
                        </span>
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
                          SHA-256 Protected
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400">
                        Save this key to restore @{socialProfile.username} if you reinstall SyncWave.
                      </p>
                      {recoveryKey ? (
                        <div className="flex items-center gap-2 p-2 rounded-2xl bg-[#0A0F1C] border border-white/10">
                          <code className="flex-1 text-[11px] font-mono text-emerald-300 px-2 py-1 truncate">
                            {showRecoveryKey
                              ? recoveryKey
                              : 'SWK-••••-••••-••••-••••-••••-••••-••••-••••'}
                          </code>
                          <button
                            type="button"
                            onClick={() => setShowRecoveryKey((v) => !v)}
                            className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300"
                            title={showRecoveryKey ? 'Hide key' : 'View key'}
                          >
                            {showRecoveryKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(recoveryKey);
                                setCopiedRecoveryKey(true);
                                setTimeout(() => setCopiedRecoveryKey(false), 1800);
                              } catch {
                                // ignore
                              }
                            }}
                            className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-[#00E5FF]"
                            title="Copy recovery key"
                          >
                            {copiedRecoveryKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await generateAndBindRecoveryKey(socialProfile);
                            if (res.ok) {
                              setSocialProfile(res.profile);
                              setRecoveryKey(res.recoveryKey);
                              setSettingsAccountMsg('Recovery key generated & linked.');
                            } else {
                              setUsernameError(res.error);
                            }
                          }}
                          className="px-3.5 py-2 rounded-xl bg-[#00E5FF]/15 border border-[#00E5FF]/35 text-[#00E5FF] text-xs font-semibold"
                        >
                          Generate &amp; Link Recovery Key
                        </button>
                      )}
                    </div>

                    <div className="pt-3 border-t border-white/10 flex items-center justify-between gap-3">
                      {!confirmLogout ? (
                        <>
                          <div>
                            <p className="text-xs font-semibold text-white">Log Out</p>
                            <p className="text-[11px] text-slate-400">
                              Sign out on this device (keeps @{socialProfile.username})
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setConfirmLogout(true)}
                            className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
                          >
                            <LogOut className="w-3.5 h-3.5" /> Log Out
                          </button>
                        </>
                      ) : (
                        <div className="w-full space-y-2">
                          <p className="text-[11px] text-amber-300 font-medium">
                            Save your SWK-... Recovery Key before logging out so you can log back in.
                          </p>
                          <div className="flex items-center gap-2 flex-wrap">
                            {recoveryKey && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await navigator.clipboard.writeText(recoveryKey);
                                  } catch {
                                    // ignore
                                  }
                                  void handleLogoutSocialAccount();
                                }}
                                className="px-3 py-1.5 rounded-xl syncwave-cyan-btn text-xs font-bold"
                              >
                                Copy Key &amp; Log Out
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleLogoutSocialAccount()}
                              className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white text-xs font-semibold"
                            >
                              Log Out
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmLogout(false)}
                              className="px-3 py-1.5 rounded-xl bg-white/5 text-slate-300 text-xs"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="pt-3 border-t border-white/10 flex items-center justify-between gap-3">
                      {!confirmDeleteAccount ? (
                        <>
                          <div>
                            <p className="text-xs font-semibold text-white">Delete Account</p>
                            <p className="text-[11px] text-slate-400">Release @{socialProfile.username} permanently</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteAccount(true)}
                            className="px-3 py-1.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-400 text-xs font-semibold shrink-0"
                          >
                            Delete
                          </button>
                        </>
                      ) : (
                        <div className="w-full flex items-center justify-between gap-2">
                          <span className="text-rose-300 text-xs font-semibold">Delete @{socialProfile.username}?</span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleDeleteSocialAccount()}
                              className="px-3 py-1.5 rounded-xl bg-rose-500/20 border border-rose-500/40 text-rose-300 font-semibold text-xs"
                            >
                              Yes, Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteAccount(false)}
                              className="px-3 py-1.5 rounded-xl bg-white/5 text-slate-300 text-xs"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setSettingsAccountMsg(null);
                      setUsernameError(null);
                      setRecovering(true);
                      try {
                        const res = await recoverAccountWithKey(recoverUsernameInput, recoverKeyInput);
                        if (!res.ok) {
                          setUsernameError(res.error);
                        } else {
                          setSocialProfile(res.profile);
                          setRecoveryKey(res.recoveryKey);
                          setDisplayName(res.profile.displayName);
                          localStorage.setItem('syncwave:name', res.profile.displayName);
                          setRecoverUsernameInput('');
                          setRecoverKeyInput('');
                          setSettingsAccountMsg(`Recovered @${res.profile.username}!`);
                        }
                      } finally {
                        setRecovering(false);
                      }
                    }}
                    className="space-y-2.5"
                  >
                    <div>
                      <p className="text-xs font-bold text-white">Reinstalled? Recover Account</p>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Enter your @username and saved SWK-... recovery key.
                      </p>
                    </div>
                    <input
                      type="text"
                      value={recoverUsernameInput}
                      onChange={(e) =>
                        setRecoverUsernameInput(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))
                      }
                      placeholder="@username"
                      maxLength={20}
                      required
                      className="w-full bg-[#0A0F1C] border border-white/10 focus:border-[#00E5FF]/60 rounded-2xl px-3.5 py-2.5 text-xs font-mono text-white placeholder:text-slate-500 outline-none"
                    />
                    <div className="flex gap-2">
                      <input
                        type="password"
                        value={recoverKeyInput}
                        onChange={(e) => setRecoverKeyInput(e.target.value)}
                        placeholder="Recovery Key (SWK-...)"
                        required
                        className="flex-1 bg-[#0A0F1C] border border-white/10 focus:border-[#00E5FF]/60 rounded-2xl px-3.5 py-2.5 text-xs font-mono text-white placeholder:text-slate-500 outline-none"
                      />
                      <button
                        type="submit"
                        disabled={recovering || recoverUsernameInput.length < 3 || !recoverKeyInput.trim()}
                        className="px-4 py-2.5 rounded-2xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 disabled:opacity-40 text-xs font-bold shrink-0"
                      >
                        {recovering ? 'Recovering…' : 'Recover'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>

            {/* Section 3: Notifications (all notification settings live here) */}
            <div className="space-y-2">
              <p className="px-1 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Notifications
              </p>
              <div className="syncwave-card rounded-3xl divide-y divide-white/10 overflow-hidden">
                <div className="p-4 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-[#00E5FF]/15 border border-[#00E5FF]/30 flex items-center justify-center text-[#00E5FF] shrink-0">
                      <Bell className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="font-bold text-white">Push Notifications</p>
                      <p className="text-[11px] text-slate-400 mt-0.5 truncate">
                        {typeof Notification !== 'undefined' && Notification.permission === 'denied'
                          ? 'Blocked in browser settings'
                          : !socialProfile
                            ? 'Sign in with @username to enable'
                            : pushActive
                              ? 'Enabled — alerts arrive even when closed'
                              : 'Off — alerts muted on this device'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={pushActive}
                    disabled={!socialProfile || pushToggling}
                    onClick={async () => {
                      if (!socialProfile || pushToggling) return;
                      setPushToggling(true);
                      setSettingsAccountMsg(null);
                      try {
                        if (pushActive) {
                          await unsubscribeFromWebPush(socialProfile.userToken);
                          setPushActive(false);
                          setSettingsAccountMsg('Push notifications turned off.');
                        } else {
                          const res = await subscribeToWebPush(socialProfile.userToken);
                          if (res.ok) {
                            setPushActive(true);
                            setSettingsAccountMsg('Push notifications enabled!');
                          } else {
                            setSettingsAccountMsg(res.error || 'Could not enable push notifications.');
                          }
                        }
                      } finally {
                        setPushToggling(false);
                      }
                    }}
                    className={`relative w-11 h-6 rounded-full transition-colors shrink-0 disabled:opacity-40 ${
                      pushActive ? 'bg-emerald-500' : 'bg-slate-600'
                    }`}
                    title={pushActive ? 'Turn notifications off' : 'Turn notifications on'}
                  >
                    <span
                      className={`block w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                        pushActive ? 'translate-x-5.5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>

              </div>
            </div>

            {/* Section 4: App & Privacy */}
            <div className="space-y-2">
              <p className="px-1 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                App &amp; Privacy
              </p>
              <div className="syncwave-card rounded-3xl divide-y divide-white/10 overflow-hidden">
                <div className="p-4 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-violet-500/15 border border-violet-500/30 flex items-center justify-center text-violet-300 shrink-0">
                      {theme === 'light' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                    </div>
                    <div className="min-w-0">
                      <p className="font-bold text-white">Appearance</p>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        {theme === 'light' ? 'Light Mode' : 'Dark Mode'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={toggleTheme}
                    className="px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 text-xs font-bold text-white inline-flex items-center gap-1.5 shrink-0"
                  >
                    {theme === 'light' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
                    {theme === 'light' ? 'Dark' : 'Light'}
                  </button>
                </div>

                <div className="p-4 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-300 shrink-0">
                      <RefreshCw className={`w-4 h-4 ${refreshingApp ? 'animate-spin' : ''}`} />
                    </div>
                    <div className="min-w-0">
                      <p className="font-bold text-white">Refresh App &amp; Updates</p>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Check for new updates and reload SyncWave
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={refreshingApp}
                    onClick={async () => {
                      if (refreshingApp) return;
                      setRefreshingApp(true);
                      try {
                        if ('serviceWorker' in navigator) {
                          const reg = await navigator.serviceWorker.getRegistration('/sw.js');
                          await reg?.update().catch(() => {});
                        }
                      } catch {
                        // ignore
                      }
                      window.location.reload();
                    }}
                    className="px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 text-xs font-bold text-white inline-flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${refreshingApp ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                </div>

                <div className="p-4 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                      <Activity className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="font-bold text-white">Auto-Refresh Live Parties</p>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        {autoRefreshLobby ? 'Updates every 5s in Discover & Parties' : 'Paused to save battery & data'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoRefreshLobby}
                    onClick={() => {
                      const next = !autoRefreshLobby;
                      setAutoRefreshLobby(next);
                      localStorage.setItem('syncwave:autoRefresh', next ? 'true' : 'false');
                    }}
                    className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${
                      autoRefreshLobby ? 'bg-emerald-500' : 'bg-slate-600'
                    }`}
                    title={autoRefreshLobby ? 'Turn off auto-refresh' : 'Turn on auto-refresh'}
                  >
                    <span
                      className={`block w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                        autoRefreshLobby ? 'translate-x-5.5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>

                <div className="p-4 flex items-center gap-3 text-xs">
                  <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                    <Shield className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="font-bold text-white">End-to-End Encrypted</p>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Private party keys stay on your device and never reach the server.
                    </p>
                  </div>
                </div>

                <div className="p-4 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-[#00E5FF]/15 border border-[#00E5FF]/30 flex items-center justify-center text-[#00E5FF] shrink-0">
                      <Download className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="font-bold text-white">SyncWave App (PWA)</p>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        {isInstalled
                          ? 'Installed on this device'
                          : installPrompt
                            ? 'Ready to install for full-screen mode'
                            : 'Use Chrome menu → Install App or Safari Share → Add to Home Screen'}
                      </p>
                    </div>
                  </div>
                  {installPrompt && !isInstalled && (
                    <button
                      type="button"
                      onClick={handleInstallApp}
                      className="px-3.5 py-2 rounded-xl syncwave-cyan-btn font-bold text-xs inline-flex items-center gap-1.5 shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" /> Install
                    </button>
                  )}
                </div>

                <div
                  onClick={() => setShowVersionHistory(true)}
                  onTouchStart={() => {
                    versionHoldTimerRef.current = setTimeout(() => setShowVersionHistory(true), 450);
                  }}
                  onTouchEnd={() => {
                    if (versionHoldTimerRef.current) clearTimeout(versionHoldTimerRef.current);
                  }}
                  onTouchMove={() => {
                    if (versionHoldTimerRef.current) clearTimeout(versionHoldTimerRef.current);
                  }}
                  onMouseDown={() => {
                    versionHoldTimerRef.current = setTimeout(() => setShowVersionHistory(true), 450);
                  }}
                  onMouseUp={() => {
                    if (versionHoldTimerRef.current) clearTimeout(versionHoldTimerRef.current);
                  }}
                  onMouseLeave={() => {
                    if (versionHoldTimerRef.current) clearTimeout(versionHoldTimerRef.current);
                  }}
                  onContextMenu={(e) => e.preventDefault()}
                  title="Tap or long-press to view update history"
                  className="p-4 flex items-center justify-between gap-3 text-xs select-none cursor-pointer hover:bg-white/[0.03] transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <img src="/icon.svg" alt="SyncWave" className="w-9 h-9 rounded-xl shrink-0" />
                    <div>
                      <p className="font-bold text-white">SyncWave Build &amp; Changelog</p>
                      <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                        Updated: {typeof __APP_BUILD_TIME__ !== 'undefined' ? __APP_BUILD_TIME__ : 'dev'}
                      </p>
                    </div>
                  </div>
                  <span className="font-mono text-[11px] px-2.5 py-1 rounded-full bg-white/5 border border-white/10 text-[#00E5FF] shrink-0">
                    {typeof __APP_BUILD_ID__ !== 'undefined' ? __APP_BUILD_ID__ : 'dev'}
                  </span>
                </div>
              </div>
            </div>
          </section>
        )}

        {activeNav === 'notifications' && (() => {
          const pendingRequests = socialFriends.filter((f) => f.status === 'pending_in');
          const unreadFriends = socialFriends.filter(
            (f) => f.status === 'accepted' && (unreadDmMap[f.username] || 0) > 0,
          );
          const hasAny = inAppInvites.length > 0 || pendingRequests.length > 0 || unreadFriends.length > 0;
          const totalCount =
            inAppInvites.length +
            pendingRequests.length +
            unreadFriends.reduce((sum, f) => sum + (unreadDmMap[f.username] || 0), 0);
          return (
            <section className="space-y-4 animate-tab-enter">
              <div className="flex items-center justify-between gap-3 px-1">
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-bold text-white">Notifications</h2>
                  {totalCount > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-[#00E5FF]/15 border border-[#00E5FF]/35 text-[10px] font-bold text-[#00E5FF]">
                      {totalCount}
                    </span>
                  )}
                </div>
                {inAppInvites.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setInAppInvites([])}
                    className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-300"
                  >
                    Clear
                  </button>
                )}
              </div>

              {!hasAny ? (
                <div className="syncwave-card rounded-3xl py-14 px-6 text-center space-y-2.5">
                  <div className="w-14 h-14 rounded-2xl bg-[#00E5FF]/10 border border-[#00E5FF]/25 flex items-center justify-center text-[#00E5FF] mx-auto">
                    <Bell className="w-6 h-6" />
                  </div>
                  <p className="text-sm font-bold text-white">You&apos;re all caught up</p>
                  <p className="text-xs text-slate-400 max-w-xs mx-auto leading-relaxed">
                    Incoming party invites will pop up automatically, and all requests or unread messages appear here.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {inAppInvites.length > 0 && (
                    <div className="space-y-2">
                      <p className="px-1 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        Party &amp; Chat Invites
                      </p>
                      <div className="space-y-2.5">
                        {inAppInvites.map((inv) => (
                          <div
                            key={`${inv.roomId}-${inv.fromUsername}`}
                            className="syncwave-card rounded-3xl p-4 border border-[#00E5FF]/35 space-y-3"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-center gap-3 min-w-0">
                                <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-[#7C3AED] to-[#0284C7] flex items-center justify-center text-sm font-bold text-white shrink-0">
                                  {(inv.fromDisplayName[0] || 'P').toUpperCase()}
                                </div>
                                <div className="min-w-0">
                                  <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-[#00E5FF]">
                                    {inv.chatOnly ? 'Private Chat Invite' : 'Direct Party Invite'}
                                  </span>
                                  <p className="text-xs text-white mt-0.5">
                                    <strong>{inv.fromDisplayName}</strong> invited you to{' '}
                                    <strong>{inv.roomName}</strong>
                                  </p>
                                </div>
                              </div>
                            </div>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setInAppInvites((prev) =>
                                    prev.filter(
                                      (x) => !(x.roomId === inv.roomId && x.fromUsername === inv.fromUsername),
                                    ),
                                  );
                                  onJoinRoom({
                                    roomId: inv.roomId,
                                    displayName: displayName.trim() || socialProfile?.displayName || 'Guest',
                                    secret: inv.secret,
                                    chatWith: inv.fromUsername,
                                  });
                                }}
                                className="flex-1 py-2.5 rounded-2xl syncwave-cyan-btn text-xs font-bold"
                              >
                                Join Now
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setInAppInvites((prev) =>
                                    prev.filter(
                                      (x) => !(x.roomId === inv.roomId && x.fromUsername === inv.fromUsername),
                                    ),
                                  )
                                }
                                className="px-4 py-2.5 rounded-2xl bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300"
                              >
                                Dismiss
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {pendingRequests.length > 0 && (
                    <div className="space-y-2">
                      <p className="px-1 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        Friend Requests
                      </p>
                      <div className="syncwave-card rounded-3xl divide-y divide-white/10 overflow-hidden">
                        {pendingRequests.map((req) => (
                          <div
                            key={`req-${req.username}`}
                            className="p-4 flex items-center justify-between gap-3"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <div className="w-10 h-10 rounded-2xl bg-violet-500/15 border border-violet-500/30 flex items-center justify-center text-sm font-bold text-violet-300 shrink-0">
                                {(req.displayName[0] || req.username[0] || 'U').toUpperCase()}
                              </div>
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-white truncate">{req.displayName}</p>
                                <p className="text-[11px] font-mono text-slate-400">@{req.username}</p>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => void handleRespondFriend(req.username, true)}
                                className="px-3.5 py-2 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-xs font-bold"
                              >
                                Accept
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleRespondFriend(req.username, false)}
                                className="px-3 py-2 rounded-xl bg-white/5 text-slate-300 text-xs font-semibold"
                              >
                                Reject
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {unreadFriends.length > 0 && (
                    <div className="space-y-2">
                      <p className="px-1 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        Unread Messages
                      </p>
                      <div className="syncwave-card rounded-3xl divide-y divide-white/10 overflow-hidden">
                        {unreadFriends.map((friend) => (
                          <div
                            key={`dm-${friend.username}`}
                            className="p-4 flex items-center justify-between gap-3"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-sm font-bold text-emerald-300 shrink-0">
                                {(friend.displayName[0] || friend.username[0] || 'F').toUpperCase()}
                              </div>
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-white truncate">{friend.displayName}</p>
                                <p className="text-[11px] text-emerald-300 font-semibold">
                                  {unreadDmMap[friend.username]} unread message{unreadDmMap[friend.username] > 1 ? 's' : ''}
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleOpenFriendPrivateChat(friend)}
                              className="px-3.5 py-2 rounded-xl syncwave-cyan-btn text-xs font-bold shrink-0"
                            >
                              Open Chat
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          );
        })()}

        {activeNav === 'admin' && isAdmin && socialProfile && (
          <section className="animate-tab-enter">
            <React.Suspense
              fallback={
                <div className="syncwave-card rounded-2xl p-6 text-center text-xs text-slate-400">
                  Loading Admin Console…
                </div>
              }
            >
              <AdminPanel socialProfile={socialProfile} />
            </React.Suspense>
          </section>
        )}
      </main>

      {adminToast && (
        <div className="fixed top-16 inset-x-0 z-40 px-4 pointer-events-none">
          <div
            className={`max-w-lg mx-auto rounded-2xl px-4 py-3 shadow-2xl border backdrop-blur-xl flex items-center justify-between gap-3 pointer-events-auto ${
              adminToast.severity === 'warning'
                ? 'bg-amber-500/20 border-amber-500/45 text-amber-100'
                : 'bg-[#0B1220]/95 border-[#00E5FF]/40 text-white'
            }`}
          >
            <p className="text-xs font-medium leading-snug">{adminToast.text}</p>
            <button
              type="button"
              onClick={() => setAdminToast(null)}
              className="p-1 rounded-lg hover:bg-white/10 text-slate-300 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Bottom Navigation Bar */}
      <nav className="fixed bottom-0 inset-x-0 z-30 bg-[#0B101D]/95 backdrop-blur-xl border-t border-white/[0.08] pb-[env(safe-area-inset-bottom)]">
        <div className={`max-w-3xl mx-auto grid ${isAdmin ? 'grid-cols-5' : 'grid-cols-4'} py-2`}>
          {[
            { id: 'discover' as const, label: 'Discover', icon: Compass },
            { id: 'parties' as const, label: 'My Parties', icon: Calendar },
            { id: 'friends' as const, label: 'Friends', icon: Users },
            { id: 'settings' as const, label: 'Settings', icon: Settings },
            ...(isAdmin ? [{ id: 'admin' as const, label: 'Admin', icon: ShieldAlert }] : []),
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeNav === tab.id;
            const friendsAlertCount =
              tab.id === 'friends'
                ? Object.values(unreadDmMap).reduce((a, b) => a + b, 0) +
                  socialFriends.filter((f) => f.status === 'pending_in').length
                : 0;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveNav(tab.id)}
                className={`relative flex flex-col items-center gap-1 py-1 text-[11px] font-medium transition-colors ${
                  active ? 'text-[#00E5FF]' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <div className="relative">
                  <Icon className="w-5 h-5" />
                  {friendsAlertCount > 0 && (
                    <span className="absolute -top-1.5 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center">
                      {friendsAlertCount}
                    </span>
                  )}
                </div>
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
            className="w-full max-w-md syncwave-card rounded-3xl p-6 space-y-5 shadow-2xl border border-[#00E5FF]/35 animate-modal-pop"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3.5">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#7C3AED] to-[#0284C7] flex items-center justify-center text-white shadow-md shrink-0">
                  {chatOnlyMode ? <MessageSquare className="w-5 h-5" /> : <Sparkles className="w-5 h-5" />}
                </div>
                <div>
                  <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-[#00E5FF]">
                    {chatOnlyMode ? 'Encrypted Chat' : 'Watch Party'}
                  </span>
                  <h3 className="text-base font-extrabold text-white leading-tight mt-0.5">
                    {chatOnlyMode ? 'Start Private Chat' : 'Create New Party'}
                  </h3>
                  {chatOnlyMode && (
                    <p className="text-[11px] text-emerald-300 mt-0.5">
                      Invite-only • Zero storage • 24h auto-delete • View-once media
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1.5 rounded-full hover:bg-white/10 text-slate-400 hover:text-white"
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
                      onChange={(e) => {
                        const val = e.target.value;
                        setInitialMediaUrl(val);
                        const ytMatch = val.match(
                          /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/,
                        );
                        if (ytMatch?.[1]) {
                          setPreviewImage(`https://img.youtube.com/vi/${ytMatch[1]}/hqdefault.jpg`);
                        } else if (/^https?:\/\//i.test(val.trim())) {
                          fetch(`/api/link-preview?url=${encodeURIComponent(val.trim())}`)
                            .then((r) => (r.ok ? r.json() : null))
                            .then((d: { image?: string } | null) => {
                              if (d?.image) setPreviewImage(d.image);
                            })
                            .catch(() => {});
                        }
                      }}
                      placeholder="Paste URL now or load inside party…"
                      className="w-full bg-[#0A0F1C] border border-white/10 focus:border-[#00E5FF]/60 rounded-xl px-3.5 py-2.5 text-sm text-white outline-none"
                    />
                    <div className="mt-2 flex items-center gap-2.5">
                      {previewImage && (
                        <div className="relative w-16 h-10 rounded-lg overflow-hidden border border-white/10 shrink-0 bg-black">
                          <img src={previewImage} alt="Preview" className="w-full h-full object-cover" />
                          <button
                            type="button"
                            onClick={() => setPreviewImage(undefined)}
                            className="absolute top-0.5 right-0.5 p-0.5 rounded bg-black/70 text-white hover:text-rose-400"
                            title="Remove cover"
                          >
                            <Trash2 className="w-2.5 h-2.5" />
                          </button>
                        </div>
                      )}
                      <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] text-slate-300 cursor-pointer">
                        <ImagePlus className="w-3.5 h-3.5 text-[#00E5FF]" />
                        {previewImage ? 'Change Cover Image' : 'Upload Cover Image'}
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            if (!file) return;
                            try {
                              const dataUrl = await compressImageToDataUrl(file, 480, 0.72);
                              setPreviewImage(dataUrl);
                            } catch {
                              // ignore invalid image
                            }
                            e.target.value = '';
                          }}
                        />
                      </label>
                    </div>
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
            className="w-full max-w-sm syncwave-card rounded-3xl p-6 space-y-5 shadow-2xl border border-[#00E5FF]/35 animate-modal-pop"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3.5">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#7C3AED] to-[#0284C7] flex items-center justify-center text-white shadow-md shrink-0">
                  <Calendar className="w-5 h-5" />
                </div>
                <div>
                  <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-[#00E5FF]">
                    Upcoming Event
                  </span>
                  <h3 className="text-base font-extrabold text-white leading-tight mt-0.5">
                    Schedule Watch Party
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowScheduleModal(false)}
                className="p-1.5 rounded-full hover:bg-white/10 text-slate-400 hover:text-white"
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
            <div className="flex items-center gap-2.5">
              {schedPreviewImage && (
                <div className="relative w-14 h-10 rounded-lg overflow-hidden border border-white/10 shrink-0 bg-black">
                  <img src={schedPreviewImage} alt="Cover" className="w-full h-full object-cover" />
                  <button
                    type="button"
                    onClick={() => setSchedPreviewImage(undefined)}
                    className="absolute top-0.5 right-0.5 p-0.5 rounded bg-black/70 text-white hover:text-rose-400"
                  >
                    <Trash2 className="w-2.5 h-2.5" />
                  </button>
                </div>
              )}
              <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] text-slate-300 cursor-pointer">
                <ImagePlus className="w-3.5 h-3.5 text-[#00E5FF]" />
                {schedPreviewImage ? 'Change Cover' : 'Add Cover Image'}
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    try {
                      const dataUrl = await compressImageToDataUrl(file, 480, 0.72);
                      setSchedPreviewImage(dataUrl);
                    } catch {
                      // ignore
                    }
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
            <button
              type="submit"
              className="w-full py-2.5 rounded-xl syncwave-cyan-btn font-semibold text-sm"
            >
              Publish Schedule
            </button>
          </form>
        </div>
      )}

      {/* 1-on-1 Direct E2EE Chat Modal */}
      {activeDmFriend && socialProfile && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md syncwave-card rounded-3xl flex flex-col max-h-[82vh] shadow-2xl border border-[#00E5FF]/35 overflow-hidden animate-modal-pop">
            <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between">
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                    activeDmFriend.online ? 'bg-emerald-400' : 'bg-slate-500'
                  }`}
                />
                <div className="min-w-0">
                  <p className="text-sm font-bold text-white truncate">{activeDmFriend.displayName}</p>
                  <p className="text-[11px] text-slate-400">
                    @{activeDmFriend.username} • {formatLastSeen(activeDmFriend.online, activeDmFriend.lastSeen)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveDmFriend(null)}
                className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
              {dmMessages.length === 0 ? (
                <p className="text-center text-xs text-slate-500 py-8">
                  End-to-end encrypted direct chat. Messages deliver immediately or queue if offline.
                </p>
              ) : (
                dmMessages.map((m) => {
                  const mine = m.fromUsername === socialProfile.username;
                  return (
                    <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                      <div
                        className={`max-w-[80%] rounded-2xl px-3.5 py-2 text-xs ${
                          mine
                            ? 'bg-[#00E5FF]/20 border border-[#00E5FF]/35 text-white'
                            : 'bg-white/10 border border-white/10 text-slate-200'
                        }`}
                      >
                        <p className="break-words">{m.text}</p>
                        <p className="text-[9px] text-slate-400 mt-0.5 text-right">
                          {new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
            <form onSubmit={handleSendDm} className="p-3 border-t border-white/10 flex gap-2">
              <input
                type="text"
                value={dmInput}
                onChange={(e) => setDmInput(e.target.value)}
                disabled={!isOnline}
                placeholder={!isOnline ? 'No internet — unable to send' : `Message @${activeDmFriend.username}…`}
                className="flex-1 bg-[#0A0F1C] border border-white/10 focus:border-[#00E5FF]/60 disabled:opacity-50 rounded-xl px-3 py-2 text-xs text-white outline-none"
              />
              <button
                type="submit"
                disabled={!dmInput.trim() || !isOnline}
                className="px-3.5 py-2 rounded-xl syncwave-cyan-btn disabled:opacity-40 text-xs font-semibold inline-flex items-center gap-1"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Live Incoming Invite Modal */}
      {incomingInviteModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm syncwave-card rounded-3xl p-6 space-y-5 shadow-2xl border border-[#00E5FF]/35 animate-modal-pop">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3.5">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#7C3AED] to-[#0284C7] flex items-center justify-center text-white shadow-md shrink-0">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div>
                  <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-[#00E5FF]">
                    {incomingInviteModal.chatOnly ? 'Private Chat Invite' : 'Party Invite'}
                  </span>
                  <h3 className="text-base font-extrabold text-white leading-tight mt-0.5">
                    {incomingInviteModal.roomName}
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIncomingInviteModal(null)}
                className="p-1.5 rounded-full hover:bg-white/10 text-slate-400 hover:text-white"
                aria-label="Dismiss invite"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              <strong>{incomingInviteModal.fromDisplayName}</strong> invited you to join{' '}
              {incomingInviteModal.chatOnly ? 'a private encrypted chat.' : 'this watch party.'}
            </p>

            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => {
                  const inv = incomingInviteModal;
                  setIncomingInviteModal(null);
                  setInAppInvites((prev) =>
                    prev.filter((x) => !(x.roomId === inv.roomId && x.fromUsername === inv.fromUsername)),
                  );
                  onJoinRoom({
                    roomId: inv.roomId,
                    displayName: displayName.trim() || socialProfile?.displayName || 'Guest',
                    secret: inv.secret,
                    chatWith: inv.fromUsername,
                  });
                }}
                className="flex-1 py-3 rounded-2xl syncwave-cyan-btn text-xs font-bold"
              >
                Join Now
              </button>
              <button
                type="button"
                onClick={() => setIncomingInviteModal(null)}
                className="px-4 py-3 rounded-2xl bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300"
              >
                Later
              </button>
            </div>
          </div>
        </div>
      )}
      {showWelcomeAuth && (
        <WelcomeAuthModal
          initialDisplayName={displayName}
          onAuthenticated={(profile, key) => {
            setSocialProfile(profile);
            setRecoveryKey(key);
            setDisplayName(profile.displayName);
            localStorage.setItem('syncwave:name', profile.displayName);
            if (SYNCWAVE_CHANGELOG[0]?.version) {
              localStorage.setItem('syncwave:lastSeenVersion', SYNCWAVE_CHANGELOG[0].version);
            }
            setShowWelcomeAuth(false);
            void refreshSocialFriends();
          }}
          onContinueAsGuest={(guestName) => {
            if (guestName && guestName !== 'Guest') {
              saveDisplayName(guestName);
            }
            if (SYNCWAVE_CHANGELOG[0]?.version) {
              localStorage.setItem('syncwave:lastSeenVersion', SYNCWAVE_CHANGELOG[0].version);
            }
            sessionStorage.setItem('syncwave:guestSkipped', '1');
            setShowWelcomeAuth(false);
          }}
        />
      )}
      {confirmFriendAction && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm syncwave-card rounded-3xl p-6 space-y-5 shadow-2xl border border-[#00E5FF]/35 animate-modal-pop">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3.5">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#7C3AED] to-[#0284C7] flex items-center justify-center text-white shadow-md shrink-0">
                  {confirmFriendAction.type === 'block' ? <Ban className="w-5 h-5" /> : <UserMinus className="w-5 h-5" />}
                </div>
                <div>
                  <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-[#00E5FF]">
                    {confirmFriendAction.type === 'block' ? 'Safety Action' : 'Manage Friend'}
                  </span>
                  <h3 className="text-base font-extrabold text-white leading-tight mt-0.5">
                    {confirmFriendAction.type === 'block'
                      ? `Block ${confirmFriendAction.displayName || `@${confirmFriendAction.username}`}?`
                      : `Unfriend ${confirmFriendAction.displayName || `@${confirmFriendAction.username}`}?`}
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setConfirmFriendAction(null)}
                className="p-1.5 rounded-full hover:bg-white/10 text-slate-400 hover:text-white"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              {confirmFriendAction.type === 'block'
                ? `Blocking @${confirmFriendAction.username} will remove them from your friends list and prevent them from sending you messages, friend requests, or party invites.`
                : `Removing @${confirmFriendAction.username} will clear any active 1-on-1 chat kick/PIN locks. If you add each other as friends again later, everything will work like normal.`}
            </p>
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => {
                  const action = confirmFriendAction;
                  setConfirmFriendAction(null);
                  if (action.type === 'block') {
                    void handleBlockUser(action.username, true);
                  } else {
                    void handleUnfriend(action.username);
                  }
                }}
                className={`flex-1 py-3 rounded-2xl text-xs font-bold border ${
                  confirmFriendAction.type === 'block'
                    ? 'bg-rose-500/25 hover:bg-rose-500/35 border-rose-500/40 text-rose-200'
                    : 'bg-amber-500/25 hover:bg-amber-500/35 border-amber-500/40 text-amber-200'
                }`}
              >
                {confirmFriendAction.type === 'block' ? 'Block User' : 'Unfriend'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmFriendAction(null)}
                className="px-4 py-3 rounded-2xl bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      {showVersionHistory && (
        <VersionHistoryModal
          buildId={typeof __APP_BUILD_ID__ !== 'undefined' ? __APP_BUILD_ID__ : 'dev'}
          buildTime={typeof __APP_BUILD_TIME__ !== 'undefined' ? __APP_BUILD_TIME__ : 'dev'}
          isNewUpdate={isNewUpdateModal}
          onClose={() => {
            setShowVersionHistory(false);
            setIsNewUpdateModal(false);
          }}
        />
      )}
    </div>
  );
};
