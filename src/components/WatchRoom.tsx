import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  ChevronLeft,
  Columns2,
  Crown,
  EyeOff,
  FileVideo,
  Headphones,
  LayoutGrid,
  Link2,
  LogOut,
  Mic,
  MicOff,
  MonitorPlay,
  Pause,
  PhoneCall,
  PhoneOff,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  RotateCcw,
  RotateCw,
  Settings,
  ShieldAlert,
  Shuffle,
  SkipBack,
  SkipForward,
  Sliders,
  UserPlus,
  Video,
  Volume2,
  X,
} from 'lucide-react';
import type {
  ClientMessage,
  FriendEntry,
  ParticipantInfo,
  PlaybackState,
  QueueItem,
  RoomSettingsPayload,
  RoomVisibility,
  ServerMessage,
  SubtitleTrackPayload,
  SyncStatus,
} from '../../shared/protocol.ts';
import { getSavedSocialProfile } from '../lib/socialClient.ts';
import {
  computeKeyFingerprint,
  decryptChatPayload,
  deriveAuthVerifier,
  deriveRoomKey,
  encryptChatPayload,
} from '../lib/crypto.ts';
import {
  extractGoogleDriveFolderId,
  extractYouTubePlaylistId,
  extractYouTubeVideoId,
  formatFileMatchTag,
  isAudioTitleOrUrl,
  parseMediaUrl,
  resolveYouTubeTitle,
} from '../lib/mediaUtils.ts';
import { playReceivePing, playSendPing } from '../lib/soundUtils.ts';
import { ClockSyncTracker, computeTargetPosition } from '../lib/syncEngine.ts';
import { useTheme } from '../lib/theme.ts';
import { ChatPanel, type DecryptedChatItem } from './ChatPanel.tsx';
import { PartyLobbyScreen } from './PartyLobbyScreen.tsx';
import { RoomSettingsModal } from './RoomSettingsModal.tsx';
import { VideoStage, type FloatingChatToast, type FloatingReaction } from './VideoStage.tsx';

interface WatchRoomProps {
  roomId: string;
  displayName: string;
  secret?: string;
  isOnline?: boolean;
  onLeave: (reason?: string) => void;
}

const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
    {
      urls: 'turn:openrelay.metered.ca:80',
      username: 'openrelayproject',
      credential: 'openrelayproject',
    },
    {
      urls: 'turn:openrelay.metered.ca:443',
      username: 'openrelayproject',
      credential: 'openrelayproject',
    },
  ],
  iceCandidatePoolSize: 4,
};

const REACTION_EMOJIS = new Set(['🍿', '😂', '😮', '❤️', '🚀', '🔥', '👍', '👏', '🤯']);

export const WatchRoom: React.FC<WatchRoomProps> = ({
  roomId,
  displayName,
  secret,
  isOnline = true,
  onLeave,
}) => {
  const [theme, toggleTheme] = useTheme();
  const wsRef = useRef<WebSocket | null>(null);
  const clockSync = useMemo(() => new ClockSyncTracker(), []);
  const roomKeyRef = useRef<CryptoKey | null>(null);

  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voicePeersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const voicePendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const voiceAudioElsRef = useRef<Map<string, HTMLAudioElement>>(new Map());

  const [connected, setConnected] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showSettingsModal, setShowSettingsModal] = useState(false);

  const [roomName, setRoomName] = useState('Watch Party');
  const [visibility, setVisibility] = useState<RoomVisibility>('public');
  const myIdRef = useRef('');
  const [myId, setMyId] = useState('');
  myIdRef.current = myId;
  const [hostId, setHostId] = useState('');
  const [partyStarted, setPartyStarted] = useState(false);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [partyStarted]);
  const [settings, setSettings] = useState<RoomSettingsPayload>({
    hostOnlyControls: false,
    roomLocked: false,
    maxViewers: null,
    burnAfterMs: null,
    autoCatchUpSync: true,
    chatEnabled: true,
    syncSubtitles: true,
    blockSpoilers: true,
  });
  const [participants, setParticipants] = useState<ParticipantInfo[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [subtitleTrack, setSubtitleTrack] = useState<SubtitleTrackPayload | null>(null);

  const [keyFingerprint, setKeyFingerprint] = useState('');
  const [messages, setMessages] = useState<DecryptedChatItem[]>([]);
  const [floatingReactions, setFloatingReactions] = useState<FloatingReaction[]>([]);
  const [floatingChatToasts, setFloatingChatToasts] = useState<FloatingChatToast[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const activeChatTabRef = useRef<'chat' | 'queue' | 'people'>('chat');
  const viewModeRef = useRef<string>('split');

  const [playbackState, setPlaybackState] = useState<PlaybackState>({
    sourceType: 'none',
    sourceUrl: '',
    sourceTitle: 'No media loaded',
    isPlaying: false,
    basePosition: 0,
    updatedAtServerTime: Date.now(),
    playbackRate: 1,
  });

  const [mediaInput, setMediaInput] = useState('');
  const [localFileUrl, setLocalFileUrl] = useState<string | null>(null);
  const [localFileMatchTag, setLocalFileMatchTag] = useState<string | undefined>(undefined);

  const [driftMs, setDriftMs] = useState<number | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('no-media');
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  const [voiceJoined, setVoiceJoined] = useState(false);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [privateVoiceMode, setPrivateVoiceMode] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<'off' | 'connecting' | 'connected' | 'blocked'>('off');
  const [speakingPeerIds, setSpeakingPeerIds] = useState<Set<string>>(() => new Set());
  const [typingPeers, setTypingPeers] = useState<
    Map<string, { name: string; action: 'typing' | 'recording' | 'media' }>
  >(() => new Map());
  const typingTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const [isBookmarked, setIsBookmarked] = useState(false);
  const [waitingState, setWaitingState] = useState<{
    reason: 'full' | 'removed';
    message: string;
    pinRequired?: boolean;
    pinError?: string;
  } | null>(null);
  const [rejoinPinDraft, setRejoinPinDraft] = useState('');
  const [pendingKickTarget, setPendingKickTarget] = useState<{ id: string; name: string } | null>(null);
  const [kickPinDraft, setKickPinDraft] = useState('');
  const authVerifierRef = useRef<string | undefined>(undefined);
  const [knockRequests, setKnockRequests] = useState<
    Array<{ waitingId: string; displayName: string; reason: 'full' | 'removed' }>
  >([]);
  const [swapPeerId, setSwapPeerId] = useState<string>('');
  const [audioMode, setAudioMode] = useState(false);
  const [autoPlayNext, setAutoPlayNext] = useState(true);
  const audioModeRef = useRef(false);
  audioModeRef.current = audioMode;

  useEffect(() => {
    if (typeof settings.audioMode === 'boolean') {
      setAudioMode(settings.audioMode);
    }
  }, [settings.audioMode]);

  const toggleRoomAudioMode = (next?: boolean) => {
    const target = typeof next === 'boolean' ? next : !audioMode;
    setAudioMode(target);
    if (!settings.hostOnlyControls || isHost || isFriendChat) {
      sendWs({ type: 'room:settings', settings: { audioMode: target } });
    }
  };
  const [mediaProgress, setMediaProgress] = useState<{ cur: number; dur: number }>({ cur: 0, dur: 0 });
  const [repeatMode, setRepeatMode] = useState<'off' | 'all' | 'one'>('off');
  const [shuffleMode, setShuffleMode] = useState(false);
  const [pipTrigger, setPipTrigger] = useState(0);
  const localBlobsRef = useRef<Map<string, string>>(new Map());
  const prevAudioSourceKeyRef = useRef<string>('');

  useEffect(() => {
    const key =
      playbackState.sourceType === 'none'
        ? ''
        : `${playbackState.sourceType}:${playbackState.sourceUrl}`;
    if (playbackState.sourceType === 'local' && localBlobsRef.current.has(playbackState.sourceUrl)) {
      const nextBlob = localBlobsRef.current.get(playbackState.sourceUrl) || null;
      if (nextBlob && nextBlob !== localFileUrl) setLocalFileUrl(nextBlob);
    }
    if (key && prevAudioSourceKeyRef.current !== key) {
      prevAudioSourceKeyRef.current = key;
      if (settings.roomMode === 'chat' || isAudioTitleOrUrl(playbackState.sourceTitle) || isAudioTitleOrUrl(playbackState.sourceUrl)) {
        setAudioMode(true);
      }
    } else if (!key) {
      prevAudioSourceKeyRef.current = '';
    }
  }, [settings.roomMode, playbackState.sourceType, playbackState.sourceUrl, playbackState.sourceTitle, localFileUrl]);
  const [friendsList, setFriendsList] = useState<FriendEntry[]>([]);
  const [invitedFriends, setInvitedFriends] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!showSettingsModal) return;
    const social = getSavedSocialProfile();
    if (!social) return;
    fetch(`/api/friends?userToken=${encodeURIComponent(social.userToken)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { friends?: FriendEntry[] } | null) => {
        if (data?.friends) setFriendsList(data.friends);
      })
      .catch(() => {});
  }, [showSettingsModal]);
  const clientTokenRef = useRef<string>(
    (() => {
      try {
        const existing = localStorage.getItem('syncwave:clientToken');
        if (existing) return existing;
        const created = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
        localStorage.setItem('syncwave:clientToken', created);
        return created;
      } catch {
        return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      }
    })(),
  );
  const p2pPeersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const p2pChannelsRef = useRef<Map<string, RTCDataChannel>>(new Map());
  const p2pPendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const playbackStateRef = useRef<PlaybackState>(playbackState);
  playbackStateRef.current = playbackState;
  const [showMobileMediaBar, setShowMobileMediaBar] = useState(false);
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);
  const [viewportStyle, setViewportStyle] = useState<React.CSSProperties | undefined>(undefined);

  // Lock mobile viewport to visualViewport so Android/iOS soft keyboard never scrolls video off-screen
  useEffect(() => {
    const updateViewport = () => {
      if (window.innerWidth >= 1280) {
        setViewportStyle(undefined);
        setIsKeyboardOpen(false);
        return;
      }
      const vv = window.visualViewport;
      if (vv) {
        setIsKeyboardOpen(vv.height < window.screen.height * 0.72);
        setViewportStyle({
          position: 'fixed',
          top: `${vv.offsetTop}px`,
          left: 0,
          right: 0,
          height: `${vv.height}px`,
        });
      }
    };
    updateViewport();
    window.visualViewport?.addEventListener('resize', updateViewport);
    window.visualViewport?.addEventListener('scroll', updateViewport);
    window.addEventListener('resize', updateViewport);
    return () => {
      window.visualViewport?.removeEventListener('resize', updateViewport);
      window.visualViewport?.removeEventListener('scroll', updateViewport);
      window.removeEventListener('resize', updateViewport);
    };
  }, []);

  type ViewMode = 'split' | 'cinema' | 'focus' | 'custom';
  const [viewMode, setViewMode] = useState<ViewMode>(
    () => (localStorage.getItem('syncwave:viewMode') as ViewMode) || 'split',
  );
  viewModeRef.current = viewMode;
  const [customVideoPct, setCustomVideoPct] = useState<number>(
    () => Number(localStorage.getItem('syncwave:customPct')) || 65,
  );

  const updateViewMode = (mode: ViewMode) => {
    setViewMode(mode);
    localStorage.setItem('syncwave:viewMode', mode);
  };

  const updateCustomPct = (pct: number) => {
    setCustomVideoPct(pct);
    localStorage.setItem('syncwave:customPct', String(pct));
  };

  const isFriendChat = roomId.startsWith('CHAT-');
  const isHost = myId !== '' && myId === hostId;
  const hasHostPowers = isHost || isFriendChat;
  const canControl = isFriendChat || !settings.hostOnlyControls || isHost;
  const hostPeer = participants.find((p) => p.id === hostId);
  const hostName = hostPeer?.displayName || 'Host';

  const pendingChatQueueRef = useRef<ClientMessage[]>([]);
  const [pendingChatCount, setPendingChatCount] = useState(0);

  const sendWs = useCallback((msg: ClientMessage) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
    } else if (msg.type === 'chat:send') {
      if (pendingChatQueueRef.current.length < 50) {
        pendingChatQueueRef.current.push(msg);
        setPendingChatCount(pendingChatQueueRef.current.length);
      }
    }
  }, []);

  const triggerFloatingReaction = useCallback((emoji: string, senderName: string) => {
    const id = `rx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setFloatingReactions((prev) => [...prev.slice(-5), { id, emoji, senderName }]);
    setTimeout(() => {
      setFloatingReactions((prev) => prev.filter((r) => r.id !== id));
    }, 2600);
  }, []);

  const triggerChatToast = useCallback((senderName: string, text: string) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setFloatingChatToasts((prev) => [...prev.slice(-2), { id, senderName, text }]);
    setTimeout(() => {
      setFloatingChatToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const cleanupVoice = useCallback(() => {
    for (const pc of voicePeersRef.current.values()) {
      pc.close();
    }
    voicePeersRef.current.clear();
    voicePendingIceRef.current.clear();
    for (const audio of voiceAudioElsRef.current.values()) {
      audio.srcObject = null;
      audio.remove();
    }
    voiceAudioElsRef.current.clear();
    if (voiceStreamRef.current) {
      voiceStreamRef.current.getTracks().forEach((t) => t.stop());
      voiceStreamRef.current = null;
    }
    setVoiceJoined(false);
    setVoiceMuted(false);
    setVoiceStatus('off');
  }, []);

  const createVoicePeer = useCallback(
    (peerId: string, initiator: boolean) => {
      const existing = voicePeersRef.current.get(peerId);
      if (existing) existing.close();

      const pc = new RTCPeerConnection(ICE_SERVERS);
      voicePeersRef.current.set(peerId, pc);

      if (voiceStreamRef.current) {
        voiceStreamRef.current.getTracks().forEach((t) => pc.addTrack(t, voiceStreamRef.current!));
      }

      pc.onicecandidate = (e) => {
        if (e.candidate) {
          sendWs({
            type: 'voice:signal',
            targetId: peerId,
            signal: { kind: 'ice-candidate', candidate: e.candidate.toJSON() },
          });
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
          setVoiceStatus('connected');
        } else if (pc.iceConnectionState === 'checking' || pc.iceConnectionState === 'new') {
          setVoiceStatus('connecting');
        } else if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'disconnected') {
          setVoiceStatus('connecting');
          pc.restartIce?.();
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected') {
          setVoiceStatus('connected');
        } else if (pc.connectionState === 'failed') {
          pc.restartIce?.();
        }
      };

      pc.ontrack = (e) => {
        const stream = e.streams?.[0] || new MediaStream([e.track]);
        let audio = voiceAudioElsRef.current.get(peerId);
        if (!audio) {
          audio = document.createElement('audio');
          audio.autoplay = true;
          audio.setAttribute('playsinline', 'true');
          audio.style.display = 'none';
          document.body.appendChild(audio);
          voiceAudioElsRef.current.set(peerId, audio);
        }
        audio.srcObject = stream;
        audio.muted = false;
        void applyPrivateAudioRouting(audio, privateVoiceMode);
        audio.play().catch(() => {
          setVoiceStatus('blocked');
          const unlockOnTap = () => {
            for (const el of voiceAudioElsRef.current.values()) {
              el.play().then(() => setVoiceStatus('connected')).catch(() => {});
            }
          };
          window.addEventListener('pointerdown', unlockOnTap, { once: true });
        });
      };

      if (initiator) {
        pc.createOffer()
          .then((offer) => pc.setLocalDescription(offer).then(() => offer))
          .then((offer) => {
            sendWs({
              type: 'voice:signal',
              targetId: peerId,
              signal: { kind: 'offer', sdp: offer },
            });
          })
          .catch(() => {});
      }

      return pc;
    },
    [sendWs],
  );

  // Derive E2EE key and connect WebSocket
  useEffect(() => {
    let cancelled = false;
    let shouldReconnect = true;
    let pingInterval: ReturnType<typeof setInterval> | undefined;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

    async function connect() {
      try {
        if (!roomKeyRef.current) {
          const key = await deriveRoomKey(roomId, secret);
          const fp = await computeKeyFingerprint(key);
          if (cancelled) return;
          roomKeyRef.current = key;
          setKeyFingerprint(fp);
        }

        const authVerifier = secret ? await deriveAuthVerifier(secret) : undefined;
        if (cancelled) return;

        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
        wsRef.current = ws;

        ws.onopen = () => {
          if (cancelled) {
            ws.close();
            return;
          }
          setConnected(true);
          setErrorMsg(null);
          for (let i = 0; i < 3; i++) {
            setTimeout(() => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'sync:ping', t0: Date.now() }));
              }
            }, i * 120);
          }

          const social = getSavedSocialProfile();
          if (social) {
            ws.send(
              JSON.stringify({
                type: 'social:auth',
                userToken: social.userToken,
                username: social.username,
                sessionId: social.sessionId,
              } satisfies ClientMessage),
            );
          }

          authVerifierRef.current = authVerifier;
          ws.send(
            JSON.stringify({
              type: 'room:join',
              roomId,
              displayName,
              authVerifier,
              clientToken: clientTokenRef.current,
            } satisfies ClientMessage),
          );

          if (pingInterval) clearInterval(pingInterval);
          pingInterval = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'sync:ping', t0: Date.now() }));
            }
          }, 15_000);
        };

        ws.onmessage = async (event) => {
          let msg: ServerMessage;
          try {
            msg = JSON.parse(event.data as string) as ServerMessage;
          } catch {
            return;
          }

          switch (msg.type) {
            case 'sync:pong': {
              const { rttMs: latestRtt } = clockSync.addSample(msg.t0, Date.now(), msg.serverTime);
              setRttMs(Math.round(latestRtt));
              break;
            }

            case 'room:joined': {
              setWaitingState(null);
              if (pendingChatQueueRef.current.length > 0 && ws.readyState === WebSocket.OPEN) {
                const queued = pendingChatQueueRef.current.splice(0);
                setPendingChatCount(0);
                for (const qMsg of queued) {
                  ws.send(JSON.stringify(qMsg));
                }
              }
              setRoomName(msg.roomName);
              setVisibility(msg.visibility);
              setMyId(msg.participantId);
              setHostId(msg.hostId);
              setPartyStarted(msg.partyStarted);
              setSettings(msg.settings);
              setPlaybackState(msg.playbackState);
              setParticipants(msg.participants);
              setQueue(msg.queue);
              setSubtitleTrack(msg.subtitleTrack);
              if (msg.settings.roomMode !== 'chat') {
                try {
                  localStorage.setItem(
                    'syncwave:lastRoom',
                    JSON.stringify({
                      roomId,
                      roomName: msg.roomName,
                      secret: secret || undefined,
                      joinedAt: Date.now(),
                    }),
                  );
                } catch {
                  // ignore storage quota errors
                }
              }
              break;
            }

            case 'room:started': {
              setPartyStarted(true);
              setPlaybackState(msg.playbackState);
              break;
            }

            case 'room:error': {
              if (['NOT_FOUND', 'UNAUTHORIZED', 'LOCKED', 'FULL'].includes(msg.code)) {
                localStorage.removeItem('syncwave:lastRoom');
                shouldReconnect = false;
                roomKeyRef.current = null;
                setMessages([]);
                setQueue([]);
                setSubtitleTrack(null);
                setFloatingReactions([]);
                setParticipants([]);
                ws.close();
                onLeave(msg.message);
                return;
              }
              setErrorMsg(msg.message);
              break;
            }

            case 'room:kicked': {
              localStorage.removeItem('syncwave:lastRoom');
              shouldReconnect = false;
              roomKeyRef.current = null;
              setMessages([]);
              setQueue([]);
              setSubtitleTrack(null);
              setFloatingReactions([]);
              setParticipants([]);
              ws.close();
              onLeave(msg.reason || 'You were removed from the party.');
              break;
            }

            case 'room:ended': {
              localStorage.removeItem('syncwave:lastRoom');
              shouldReconnect = false;
              roomKeyRef.current = null;
              setMessages([]);
              setQueue([]);
              setSubtitleTrack(null);
              setFloatingReactions([]);
              setParticipants([]);
              localStorage.removeItem('syncwave:recent');
              ws.close();
              onLeave(msg.reason || 'The party has ended.');
              break;
            }

            case 'room:renamed': {
              setRoomName(msg.roomName);
              break;
            }

            case 'friend:presence': {
              setFriendsList((prev) =>
                prev.map((f) =>
                  f.username === msg.username ? { ...f, online: msg.online, lastSeen: msg.lastSeen } : f,
                ),
              );
              break;
            }

            case 'friend:update': {
              const social = getSavedSocialProfile();
              if (social) {
                fetch(`/api/friends?userToken=${encodeURIComponent(social.userToken)}`)
                  .then((r) => (r.ok ? r.json() : null))
                  .then((data: { friends?: FriendEntry[] } | null) => {
                    if (data?.friends) setFriendsList(data.friends);
                  })
                  .catch(() => {});
              }
              break;
            }

            case 'room:waiting': {
              setWaitingState({
                reason: msg.reason,
                message: msg.message,
                pinRequired: msg.pinRequired,
                pinError: msg.pinError,
              });
              break;
            }

            case 'room:knock-request': {
              setKnockRequests((prev) => [
                ...prev.filter((k) => k.waitingId !== msg.waitingId),
                { waitingId: msg.waitingId, displayName: msg.displayName, reason: msg.reason },
              ]);
              break;
            }

            case 'room:knock-resolved': {
              setKnockRequests((prev) => prev.filter((k) => k.waitingId !== msg.waitingId));
              break;
            }

            case 'playback:state': {
              setPlaybackState(msg.playbackState);
              break;
            }

            case 'participants:update': {
              setParticipants(msg.participants);
              setHostId(msg.hostId);
              setPartyStarted(msg.partyStarted);
              setSettings(msg.settings);

              // Prune typing state for disconnected peers
              const presentIds = new Set(msg.participants.map((p) => p.id));
              setTypingPeers((prev) => {
                let changed = false;
                const next = new Map(prev);
                for (const id of next.keys()) {
                  if (!presentIds.has(id)) {
                    next.delete(id);
                    changed = true;
                    const t = typingTimersRef.current.get(id);
                    if (t) {
                      clearTimeout(t);
                      typingTimersRef.current.delete(id);
                    }
                  }
                }
                return changed ? next : prev;
              });

              // Clean up voice peer connections for users who left voice or left the room
              const activeVoiceIds = new Set(
                msg.participants.filter((p) => p.voiceActive).map((p) => p.id),
              );
              for (const [pid, pc] of voicePeersRef.current.entries()) {
                if (!activeVoiceIds.has(pid)) {
                  pc.close();
                  voicePeersRef.current.delete(pid);
                  const audio = voiceAudioElsRef.current.get(pid);
                  if (audio) {
                    audio.srcObject = null;
                    audio.remove();
                    voiceAudioElsRef.current.delete(pid);
                  }
                }
              }
              break;
            }

            case 'queue:update': {
              setQueue(msg.queue);
              break;
            }

            case 'subtitle:update': {
              setSubtitleTrack(msg.track);
              break;
            }

            case 'system:notice': {
              setMessages((prev) => {
                if (
                  prev.some(
                    (m) =>
                      m.kind === 'system' &&
                      m.text === msg.text &&
                      Math.abs(m.timestamp - msg.timestamp) < 2000,
                  )
                ) {
                  return prev;
                }
                return [
                  ...prev.slice(-199),
                  {
                    id: `sys-${msg.timestamp}-${Math.random()}`,
                    kind: 'system',
                    text: msg.text,
                    timestamp: msg.timestamp,
                  },
                ];
              });
              break;
            }

            case 'chat:message': {
              const activeKey = roomKeyRef.current;
              if (!activeKey) return;
              try {
                const payload = await decryptChatPayload(
                  activeKey,
                  roomId,
                  msg.envelope.senderId,
                  msg.envelope.timestamp,
                  msg.envelope.iv,
                  msg.envelope.ciphertext,
                );
                if (REACTION_EMOJIS.has(payload.text.trim()) && !payload.imageDataUrl) {
                  triggerFloatingReaction(payload.text.trim(), msg.envelope.senderName);
                }
                if (msg.envelope.senderId !== myIdRef.current) {
                  playReceivePing();
                  const isChatHidden =
                    activeChatTabRef.current !== 'chat' ||
                    viewModeRef.current === 'focus' ||
                    Boolean(document.fullscreenElement);
                  if (isChatHidden) {
                    setUnreadCount((c) => c + 1);
                    triggerChatToast(
                      msg.envelope.senderName,
                      payload.text || (payload.imageDataUrl ? '📷 Sent an image' : ''),
                    );
                  }
                }
                const isSenderViewOnce =
                  msg.envelope.senderId === myIdRef.current && Boolean(payload.viewOnce);
                setMessages((prev) => {
                  if (prev.some((existing) => existing.id === msg.envelope.id)) return prev;
                  return [
                    ...prev.slice(-199),
                    {
                      id: msg.envelope.id,
                      kind: 'chat',
                      senderId: msg.envelope.senderId,
                      senderName: msg.envelope.senderName,
                      senderUsername: msg.envelope.senderUsername,
                      text: payload.text,
                      imageDataUrl: isSenderViewOnce ? undefined : payload.imageDataUrl,
                      imageName: payload.imageName,
                      mediaType: payload.mediaType,
                      mediaDataUrl: isSenderViewOnce ? undefined : payload.mediaDataUrl,
                      mediaName: payload.mediaName,
                      viewOnce: payload.viewOnce,
                      replyTo: payload.replyTo,
                      timestamp: msg.envelope.timestamp,
                      verifiedE2ee: true,
                    },
                  ];
                });
              } catch {
                setMessages((prev) => [
                  ...prev.slice(-199),
                  {
                    id: msg.envelope.id,
                    kind: 'system',
                    text: `Could not decrypt message from ${msg.envelope.senderName}`,
                    timestamp: msg.envelope.timestamp,
                  },
                ]);
              }
              break;
            }

            case 'chat:typing': {
              const { senderId, senderName, isTyping, action } = msg;
              const existingTimer = typingTimersRef.current.get(senderId);
              if (existingTimer) {
                clearTimeout(existingTimer);
                typingTimersRef.current.delete(senderId);
              }
              setTypingPeers((prev) => {
                const next = new Map(prev);
                if (isTyping) {
                  next.set(senderId, { name: senderName, action: action || 'typing' });
                } else {
                  next.delete(senderId);
                }
                return next;
              });
              if (isTyping) {
                const timer = setTimeout(() => {
                  setTypingPeers((prev) => {
                    const next = new Map(prev);
                    next.delete(senderId);
                    return next;
                  });
                  typingTimersRef.current.delete(senderId);
                }, 4000);
                typingTimersRef.current.set(senderId, timer);
              }
              break;
            }

            case 'chat:delete': {
              setMessages((prev) => prev.filter((m) => m.id !== msg.msgId));
              break;
            }

            case 'chat:clear': {
              setMessages([]);
              break;
            }

            case 'chat:media-opened': {
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== msg.msgId) return m;
                  const watched = new Set(m.watchedBy ?? []);
                  watched.add(msg.viewerName);
                  return { ...m, watchedBy: Array.from(watched) };
                }),
              );
              break;
            }

            case 'chat:seen': {
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== msg.msgId) return m;
                  const seen = new Set(m.seenBy ?? []);
                  seen.add(msg.viewerName);
                  return { ...m, seenBy: Array.from(seen) };
                }),
              );
              break;
            }

            case 'p2p:signal': {
              const { fromId, signal } = msg;
              const flushP2pIce = async (pc: RTCPeerConnection) => {
                const queued = p2pPendingIceRef.current.get(fromId);
                if (!queued?.length) return;
                p2pPendingIceRef.current.delete(fromId);
                for (const cand of queued) {
                  try {
                    await pc.addIceCandidate(new RTCIceCandidate(cand));
                  } catch {
                    // ignore stale candidate
                  }
                }
              };

              let pc = p2pPeersRef.current.get(fromId);
              if (pc && (pc.connectionState === 'failed' || pc.connectionState === 'closed')) {
                pc.close();
                p2pPeersRef.current.delete(fromId);
                p2pChannelsRef.current.delete(fromId);
                pc = undefined;
              }
              if (!pc) {
                pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
                p2pPeersRef.current.set(fromId, pc);
                pc.onicecandidate = (ev) => {
                  if (ev.candidate) {
                    sendWs({
                      type: 'p2p:signal',
                      targetId: fromId,
                      signal: { kind: 'ice-candidate', candidate: ev.candidate.toJSON() },
                    });
                  }
                };
                pc.ondatachannel = (ev) => {
                  const ch = ev.channel;
                  p2pChannelsRef.current.set(fromId, ch);
                  ch.onmessage = (mEv) => {
                    try {
                      const data = JSON.parse(String(mEv.data));
                      if (data?.type === 'p2p:playback' && typeof data.updatedAtServerTime === 'number') {
                        setPlaybackState((prev) => {
                          if (data.updatedAtServerTime <= prev.updatedAtServerTime) return prev;
                          return {
                            ...prev,
                            basePosition: data.position,
                            isPlaying:
                              data.action === 'play'
                                ? true
                                : data.action === 'pause'
                                  ? false
                                  : prev.isPlaying,
                            playbackRate:
                              data.action === 'rate' && data.playbackRate
                                ? data.playbackRate
                                : prev.playbackRate,
                            updatedAtServerTime: data.updatedAtServerTime,
                          };
                        });
                      }
                    } catch {
                      // ignore malformed P2P message
                    }
                  };
                  ch.onclose = () => {
                    p2pChannelsRef.current.delete(fromId);
                  };
                };
              }

              if (signal.kind === 'offer' && signal.sdp) {
                if (pc.signalingState !== 'stable') {
                  if (myIdRef.current && myIdRef.current < fromId) {
                    // Impolite peer ignores colliding offer
                    break;
                  }
                  await pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
                }
                await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
                await flushP2pIce(pc);
                const answer = await pc.createAnswer();
                await pc.setLocalDescription(answer);
                sendWs({
                  type: 'p2p:signal',
                  targetId: fromId,
                  signal: { kind: 'answer', sdp: answer },
                });
              } else if (signal.kind === 'answer' && signal.sdp) {
                await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
                await flushP2pIce(pc);
              } else if (signal.kind === 'ice-candidate' && signal.candidate) {
                if (pc.remoteDescription) {
                  try {
                    await pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
                  } catch {
                    // ignore
                  }
                } else {
                  const arr = p2pPendingIceRef.current.get(fromId) ?? [];
                  arr.push(signal.candidate);
                  p2pPendingIceRef.current.set(fromId, arr);
                }
              }
              break;
            }

            case 'voice:signal': {
              if (!voiceStreamRef.current) return;
              const { fromId, signal } = msg;
              const flushPendingIce = async (pc: RTCPeerConnection) => {
                const queued = voicePendingIceRef.current.get(fromId);
                if (!queued?.length) return;
                voicePendingIceRef.current.delete(fromId);
                for (const cand of queued) {
                  try {
                    await pc.addIceCandidate(new RTCIceCandidate(cand));
                  } catch {
                    // ignore stale candidate
                  }
                }
              };

              if (signal.kind === 'offer' && signal.sdp) {
                const existing = voicePeersRef.current.get(fromId);
                if (existing && existing.signalingState !== 'stable' && myIdRef.current && myIdRef.current < fromId) {
                  // Impolite peer ignores colliding offer
                  break;
                }
                const pc = createVoicePeer(fromId, false);
                await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
                await flushPendingIce(pc);
                const answer = await pc.createAnswer();
                await pc.setLocalDescription(answer);
                sendWs({
                  type: 'voice:signal',
                  targetId: fromId,
                  signal: { kind: 'answer', sdp: answer },
                });
              } else if (signal.kind === 'answer' && signal.sdp) {
                const pc = voicePeersRef.current.get(fromId);
                if (pc) {
                  await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
                  await flushPendingIce(pc);
                }
              } else if (signal.kind === 'ice-candidate' && signal.candidate) {
                const pc = voicePeersRef.current.get(fromId);
                if (pc && pc.remoteDescription) {
                  try {
                    await pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
                  } catch {
                    // ignore stale candidate
                  }
                } else {
                  const list = voicePendingIceRef.current.get(fromId) || [];
                  list.push(signal.candidate);
                  voicePendingIceRef.current.set(fromId, list);
                }
              }
              break;
            }
          }
        };

        ws.onclose = () => {
          setConnected(false);
          if (pingInterval) clearInterval(pingInterval);
          if (!cancelled && shouldReconnect) {
            reconnectTimer = setTimeout(connect, 1500);
          }
        };
      } catch {
        setErrorMsg('Failed to initialize room encryption.');
      }
    }

    connect();

    return () => {
      cancelled = true;
      shouldReconnect = false;
      if (pingInterval) clearInterval(pingInterval);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
      cleanupVoice();
    };
  }, [roomId, displayName, secret, clockSync, sendWs, cleanupVoice, createVoicePeer, triggerFloatingReaction]);

  // Force immediate reconnect if device comes back online while socket is stuck/closed
  useEffect(() => {
    if (!isOnline) return;
    const ws = wsRef.current;
    if (ws && ws.readyState !== WebSocket.OPEN) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
  }, [isOnline]);

  // Disappearing messages purge timer
  useEffect(() => {
    if (!settings.burnAfterMs) return;
    const burnMs = settings.burnAfterMs;
    const timer = setInterval(() => {
      const cutoff = Date.now() - burnMs;
      setMessages((prev) => {
        if (!prev.some((m) => m.timestamp < cutoff)) return prev;
        return prev.filter((m) => m.timestamp >= cutoff);
      });
    }, 2000);
    return () => clearInterval(timer);
  }, [settings.burnAfterMs]);

  // Emit Seen Receipt for latest visible incoming chat message
  const lastSeenSentIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!connected || !myId) return;
    const emitSeen = () => {
      if (document.visibilityState !== 'visible') return;
      if (settings.roomMode !== 'chat' && activeChatTabRef.current !== 'chat') return;
      for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i];
        if (m.kind === 'chat' && m.senderId && m.senderId !== myId) {
          if (lastSeenSentIdRef.current !== m.id) {
            lastSeenSentIdRef.current = m.id;
            sendWs({ type: 'chat:seen', msgId: m.id });
          }
          break;
        }
      }
    };
    emitSeen();
    document.addEventListener('visibilitychange', emitSeen);
    window.addEventListener('focus', emitSeen);
    window.addEventListener('pointerdown', emitSeen);
    return () => {
      document.removeEventListener('visibilitychange', emitSeen);
      window.removeEventListener('focus', emitSeen);
      window.removeEventListener('pointerdown', emitSeen);
    };
  }, [connected, myId, messages, settings.roomMode, sendWs]);

  // Periodic heartbeat
  useEffect(() => {
    if (!connected || !myId) return;
    const id = setInterval(() => {
      sendWs({
        type: 'playback:heartbeat',
        rttMs,
        driftMs,
        syncStatus,
        localFileMatch: localFileMatchTag,
      });
    }, 2500);
    return () => clearInterval(id);
  }, [connected, myId, rttMs, driftMs, syncStatus, localFileMatchTag, sendWs]);

  // Direct Phone-to-Phone (WebRTC DataChannel) mesh for 15-30ms sync commands
  useEffect(() => {
    if (!connected || !myId) return;
    const activeIds = new Set(participants.map((p) => p.id).filter((id) => id !== myId));

    for (const [pid, pc] of p2pPeersRef.current.entries()) {
      if (!activeIds.has(pid)) {
        pc.close();
        p2pPeersRef.current.delete(pid);
        p2pChannelsRef.current.delete(pid);
      }
    }

    for (const pid of activeIds) {
      if (myId < pid && !p2pPeersRef.current.has(pid)) {
        const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
        p2pPeersRef.current.set(pid, pc);
        const ch = pc.createDataChannel('sync', { ordered: true });
        p2pChannelsRef.current.set(pid, ch);
        ch.onmessage = (mEv) => {
          try {
            const data = JSON.parse(String(mEv.data));
            if (data?.type === 'p2p:playback' && typeof data.updatedAtServerTime === 'number') {
              setPlaybackState((prev) => {
                if (data.updatedAtServerTime <= prev.updatedAtServerTime) return prev;
                return {
                  ...prev,
                  basePosition: data.position,
                  isPlaying: data.action === 'play' ? true : data.action === 'pause' ? false : prev.isPlaying,
                  playbackRate: data.action === 'rate' && data.playbackRate ? data.playbackRate : prev.playbackRate,
                  updatedAtServerTime: data.updatedAtServerTime,
                };
              });
            }
          } catch {
            // ignore
          }
        };
        ch.onclose = () => {
          p2pChannelsRef.current.delete(pid);
        };
        pc.onicecandidate = (ev) => {
          if (ev.candidate) {
            sendWs({
              type: 'p2p:signal',
              targetId: pid,
              signal: { kind: 'ice-candidate', candidate: ev.candidate.toJSON() },
            });
          }
        };
        pc.createOffer()
          .then((offer) => pc.setLocalDescription(offer).then(() => offer))
          .then((offer) => {
            sendWs({ type: 'p2p:signal', targetId: pid, signal: { kind: 'offer', sdp: offer } });
          })
          .catch(() => {});
      }
    }
  }, [connected, myId, participants, sendWs]);

  // Cleanup P2P connections on unmount
  useEffect(() => {
    return () => {
      for (const pc of p2pPeersRef.current.values()) {
        pc.close();
      }
      p2pPeersRef.current.clear();
      p2pChannelsRef.current.clear();
      for (const t of typingTimersRef.current.values()) {
        clearTimeout(t);
      }
      typingTimersRef.current.clear();
    };
  }, []);

  // Instant Re-Sync & In-Chat Presence on App/Tab Return (visibilitychange)
  useEffect(() => {
    const onVisibility = () => {
      if (!connected) return;
      const visible = document.visibilityState === 'visible';
      sendWs({ type: 'chat:presence', inChat: visible });
      if (!visible) return;
      for (let i = 0; i < 3; i++) {
        setTimeout(() => {
          sendWs({ type: 'sync:ping', t0: performance.now() });
        }, i * 120);
      }
      const st = playbackStateRef.current;
      if (st.isPlaying) {
        const nowServer = clockSync.getEstimatedServerNow();
        const pos = computeTargetPosition(st, nowServer);
        setPlaybackState((prev) => ({
          ...prev,
          basePosition: pos,
          updatedAtServerTime: nowServer,
        }));
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [connected, clockSync, sendWs]);

  // Voice Activity Detection (local mic only so remote <audio> WebRTC playback is never affected)
  useEffect(() => {
    if (!voiceJoined || !voiceStreamRef.current || !myId) {
      setSpeakingPeerIds(new Set());
      return;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const stream = voiceStreamRef.current;
    if (stream.getAudioTracks().length === 0) {
      ctx.close().catch(() => {});
      return;
    }
    let analyser: AnalyserNode;
    let data: Uint8Array<ArrayBuffer>;
    try {
      const src = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      data = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    } catch {
      ctx.close().catch(() => {});
      return;
    }

    const timer = setInterval(() => {
      if (voiceMuted) {
        setSpeakingPeerIds((prev) => (prev.size === 0 ? prev : new Set()));
        return;
      }
      analyser.getByteFrequencyData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i];
      const isSpeaking = sum / data.length > 18;
      setSpeakingPeerIds((prev) => {
        if (prev.has(myId) === isSpeaking) return prev;
        return isSpeaking ? new Set([myId]) : new Set();
      });
    }, 250);

    return () => {
      clearInterval(timer);
      ctx.close().catch(() => {});
    };
  }, [voiceJoined, voiceMuted, myId]);

  // Sync bookmark state with loaded media
  useEffect(() => {
    if (!playbackState.sourceUrl) {
      setIsBookmarked(false);
      return;
    }
    try {
      const list = JSON.parse(localStorage.getItem('syncwave:watchlist') || '[]') as { sourceUrl: string }[];
      setIsBookmarked(list.some((x) => x.sourceUrl === playbackState.sourceUrl));
    } catch {
      setIsBookmarked(false);
    }
  }, [playbackState.sourceUrl]);

  const handleToggleBookmark = () => {
    if (!playbackState.sourceUrl || playbackState.sourceType === 'local') return;
    try {
      const list = JSON.parse(localStorage.getItem('syncwave:watchlist') || '[]') as {
        sourceType: string;
        sourceUrl: string;
        sourceTitle: string;
        savedAt: number;
      }[];
      const exists = list.some((x) => x.sourceUrl === playbackState.sourceUrl);
      const next = exists
        ? list.filter((x) => x.sourceUrl !== playbackState.sourceUrl)
        : [
            {
              sourceType: playbackState.sourceType,
              sourceUrl: playbackState.sourceUrl,
              sourceTitle: playbackState.sourceTitle,
              savedAt: Date.now(),
            },
            ...list,
          ].slice(0, 25);
      localStorage.setItem('syncwave:watchlist', JSON.stringify(next));
      setIsBookmarked(!exists);
    } catch {
      // ignore
    }
  };

  const broadcastP2pPlayback = useCallback(
    (action: 'play' | 'pause' | 'seek' | 'rate', position: number, playbackRate?: number) => {
      const payload = JSON.stringify({
        type: 'p2p:playback',
        action,
        position,
        playbackRate,
        updatedAtServerTime: clockSync.getEstimatedServerNow(),
      });
      for (const ch of p2pChannelsRef.current.values()) {
        if (ch.readyState === 'open') {
          try {
            ch.send(payload);
          } catch {
            // ignore closed channel
          }
        }
      }
    },
    [clockSync],
  );

  useEffect(() => {
    return () => {
      if (localFileUrl) URL.revokeObjectURL(localFileUrl);
    };
  }, [localFileUrl]);

  const handleLoadUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canControl) return;

    const folderId = extractGoogleDriveFolderId(mediaInput);
    if (folderId) {
      setErrorMsg(null);
      try {
        const res = await fetch(`/api/gdrive-folder/${encodeURIComponent(folderId)}`);
        const data = (await res.json()) as {
          items?: Array<{ id: string; title: string; sourceType: 'gdrive'; sourceUrl: string }>;
          error?: string;
        };
        if (!res.ok || !data.items?.length) {
          setErrorMsg(data.error || 'Could not load Google Drive folder.');
          return;
        }
        const first = data.items[0];
        sendWs({
          type: 'queue:add-batch',
          items: data.items.map((it) => ({
            sourceType: it.sourceType,
            sourceUrl: it.sourceUrl,
            sourceTitle: it.title,
          })),
        });
        sendWs({
          type: 'playback:update',
          action: 'media',
          position: 0,
          sourceType: first.sourceType,
          sourceUrl: first.sourceUrl,
          sourceTitle: first.title,
        });
        if (isAudioTitleOrUrl(first.title)) {
          setAudioMode(true);
        }
        setMediaInput('');
      } catch {
        setErrorMsg('Network error loading Google Drive folder.');
      }
      return;
    }

    const ytListId = extractYouTubePlaylistId(mediaInput);
    const ytVidId = extractYouTubeVideoId(mediaInput);
    if (ytListId && !ytVidId) {
      setErrorMsg(null);
      try {
        const res = await fetch(`/api/youtube-playlist/${encodeURIComponent(ytListId)}`);
        const data = (await res.json()) as {
          items?: Array<{ id: string; title: string; sourceType: 'youtube'; sourceUrl: string }>;
          error?: string;
        };
        if (!res.ok || !data.items?.length) {
          setErrorMsg(data.error || 'Could not load YouTube playlist.');
          return;
        }
        const first = data.items[0];
        sendWs({
          type: 'queue:add-batch',
          items: data.items.map((it) => ({
            sourceType: it.sourceType,
            sourceUrl: it.sourceUrl,
            sourceTitle: it.title,
          })),
        });
        sendWs({
          type: 'playback:update',
          action: 'media',
          position: 0,
          sourceType: first.sourceType,
          sourceUrl: first.sourceUrl,
          sourceTitle: first.title,
        });
        setMediaInput('');
      } catch {
        setErrorMsg('Network error loading YouTube playlist.');
      }
      return;
    }

    const parsed = parseMediaUrl(mediaInput);
    if (!parsed) {
      setErrorMsg('Enter a valid YouTube, Google Drive file/folder, MP4/MP3, or HLS (.m3u8) URL.');
      return;
    }
    setErrorMsg(null);
    const resolvedTitle =
      parsed.sourceType === 'youtube'
        ? await resolveYouTubeTitle(parsed.sourceUrl, parsed.sourceTitle)
        : parsed.sourceTitle;
    if (!queue.some((q) => q.sourceUrl === parsed.sourceUrl)) {
      sendWs({
        type: 'queue:add',
        item: {
          sourceType: parsed.sourceType,
          sourceUrl: parsed.sourceUrl,
          sourceTitle: resolvedTitle,
        },
      });
    }
    sendWs({
      type: 'playback:update',
      action: 'media',
      position: 0,
      sourceType: parsed.sourceType,
      sourceUrl: parsed.sourceUrl,
      sourceTitle: resolvedTitle,
    });
    if (isAudioTitleOrUrl(resolvedTitle) || isAudioTitleOrUrl(parsed.sourceUrl)) {
      toggleRoomAudioMode(true);
    }
    setMediaInput('');
  };

  const handleLocalFilesSelected = (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (!arr.length) return;

    for (const f of arr) {
      const key = `local://${f.name}`;
      if (!localBlobsRef.current.has(key)) {
        localBlobsRef.current.set(key, URL.createObjectURL(f));
      }
    }

    const first = arr[0];
    const firstKey = `local://${first.name}`;
    const objUrl = localBlobsRef.current.get(firstKey) || URL.createObjectURL(first);
    setLocalFileUrl(objUrl);
    setLocalFileMatchTag(formatFileMatchTag(first));
    setErrorMsg(null);

    const isAudio = first.type.startsWith('audio/') || isAudioTitleOrUrl(first.name);
    if (isAudio) setAudioMode(true);

    if (canControl) {
      if (arr.length > 1) {
        sendWs({
          type: 'queue:set',
          items: arr.map((f) => ({
            sourceType: 'local',
            sourceUrl: `local://${f.name}`,
            sourceTitle: f.name,
          })),
        });
      } else if (!queue.some((q) => q.sourceUrl === firstKey)) {
        sendWs({
          type: 'queue:add',
          item: {
            sourceType: 'local',
            sourceUrl: firstKey,
            sourceTitle: first.name,
          },
        });
      }
      if (playbackState.sourceType !== 'local' || arr.length > 1) {
        sendWs({
          type: 'playback:update',
          action: 'media',
          position: 0,
          sourceType: 'local',
          sourceUrl: firstKey,
          sourceTitle: first.name,
        });
      }
    }
  };

  const handleLocalFileSelected = (file: File) => {
    handleLocalFilesSelected([file]);
  };

  const currentQueueIdx = useMemo(() => {
    if (!queue.length) return -1;
    return queue.findIndex((q) => q.sourceUrl === playbackState.sourceUrl);
  }, [queue, playbackState.sourceUrl]);

  const playQueueAt = useCallback(
    (idx: number) => {
      if (!canControl || idx < 0 || idx >= queue.length) return;
      const item = queue[idx];
      if (item.sourceType === 'local' && localBlobsRef.current.has(item.sourceUrl)) {
        setLocalFileUrl(localBlobsRef.current.get(item.sourceUrl) || null);
      }
      sendWs({ type: 'queue:play', itemId: item.id });
    },
    [canControl, queue, sendWs],
  );

  const handleNextTrack = useCallback(() => {
    if (!canControl || queue.length === 0) return;
    if (shuffleMode && queue.length > 1) {
      let randIdx = Math.floor(Math.random() * queue.length);
      if (randIdx === currentQueueIdx) randIdx = (randIdx + 1) % queue.length;
      playQueueAt(randIdx);
      return;
    }
    if (currentQueueIdx === -1) {
      playQueueAt(0);
    } else if (currentQueueIdx + 1 < queue.length) {
      playQueueAt(currentQueueIdx + 1);
    } else if (repeatMode === 'all') {
      playQueueAt(0);
    }
  }, [canControl, queue.length, shuffleMode, currentQueueIdx, repeatMode, playQueueAt]);

  const handlePrevTrack = useCallback(() => {
    if (!canControl || queue.length === 0) return;
    if (currentQueueIdx > 0) {
      playQueueAt(currentQueueIdx - 1);
    } else if (repeatMode === 'all') {
      playQueueAt(queue.length - 1);
    } else {
      playQueueAt(0);
    }
  }, [canControl, queue.length, currentQueueIdx, repeatMode, playQueueAt]);

  const handleMediaEnded = useCallback(() => {
    if (!canControl) return;
    if (repeatMode === 'one') {
      broadcastP2pPlayback('seek', 0);
      sendWs({ type: 'playback:update', action: 'seek', position: 0 });
      broadcastP2pPlayback('play', 0);
      sendWs({ type: 'playback:update', action: 'play', position: 0 });
      return;
    }
    if (autoPlayNext && queue.length > 0) {
      handleNextTrack();
    }
  }, [canControl, repeatMode, autoPlayNext, queue.length, broadcastP2pPlayback, sendWs, handleNextTrack]);

  const handleSendChat = async (
    text: string,
    media?: {
      dataUrl: string;
      name: string;
      mediaType?: 'image' | 'voice' | 'video';
      viewOnce?: boolean;
    },
    replyTo?: { id: string; senderName: string; textPreview: string },
  ) => {
    if (!isOnline) return;
    const key = roomKeyRef.current;
    if (!key || !myId) return;
    playSendPing();
    const timestamp = Date.now();
    const msgId = `${myId}-${timestamp}-${Math.random().toString(36).slice(2, 7)}`;
    const isSenderViewOnce = Boolean(media?.viewOnce);
    const isImage = media?.mediaType === 'image' || (!media?.mediaType && Boolean(media?.dataUrl));
    const mySocial = getSavedSocialProfile();

    // Optimistic local render so sent messages appear instantly even on slow networks
    if (REACTION_EMOJIS.has(text.trim()) && !media?.dataUrl) {
      triggerFloatingReaction(text.trim(), displayName);
    }
    setMessages((prev) => {
      if (prev.some((existing) => existing.id === msgId)) return prev;
      return [
        ...prev.slice(-199),
        {
          id: msgId,
          kind: 'chat',
          senderId: myId,
          senderName: displayName,
          senderUsername: mySocial?.username,
          text,
          imageDataUrl: isSenderViewOnce || !isImage ? undefined : media?.dataUrl,
          imageName: isImage ? media?.name : undefined,
          mediaType: media?.mediaType,
          mediaDataUrl: isSenderViewOnce ? undefined : media?.dataUrl,
          mediaName: media?.name,
          viewOnce: media?.viewOnce,
          replyTo,
          timestamp,
          verifiedE2ee: true,
        },
      ];
    });

    const { iv, ciphertext } = await encryptChatPayload(key, roomId, myId, timestamp, {
      text,
      imageDataUrl: media?.mediaType === 'image' || !media?.mediaType ? media?.dataUrl : undefined,
      imageName: media?.mediaType === 'image' || !media?.mediaType ? media?.name : undefined,
      mediaType: media?.mediaType,
      mediaDataUrl: media?.dataUrl,
      mediaName: media?.name,
      viewOnce: media?.viewOnce,
      replyTo,
    });
    sendWs({
      type: 'chat:send',
      envelope: {
        id: msgId,
        senderId: myId,
        senderName: displayName,
        timestamp,
        iv,
        ciphertext,
      },
    });
  };

  const handleConsumeViewOnce = useCallback(
    (msgId: string) => {
      sendWs({ type: 'chat:media-opened', msgId });
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== msgId) return m;
          const nextCount = (m.viewCount ?? 0) + 1;
          const wiped = nextCount >= 2;
          return {
            ...m,
            viewCount: nextCount,
            imageDataUrl: wiped ? undefined : m.imageDataUrl,
            mediaDataUrl: wiped ? undefined : m.mediaDataUrl,
            viewOnceConsumed: wiped,
          };
        }),
      );
    },
    [sendWs],
  );

  const applyPrivateAudioRouting = useCallback(async (audio: HTMLAudioElement, isPrivate: boolean) => {
    const audioWithSink = audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    audio.volume = isPrivate ? 0.45 : 1.0;
    if (typeof audioWithSink.setSinkId !== 'function') return;

    try {
      if (!isPrivate) {
        await audioWithSink.setSinkId('');
        return;
      }
      const devices = await navigator.mediaDevices.enumerateDevices();
      const outputs = devices.filter((d) => d.kind === 'audiooutput');
      const earpiece = outputs.find((d) =>
        /earpiece|handset|headset|headphone|communications|bluetooth/i.test(d.label),
      );
      if (earpiece?.deviceId) {
        await audioWithSink.setSinkId(earpiece.deviceId);
      }
    } catch {
      // Browser/OS restricted setSinkId; volume reduction still applies
    }
  }, []);

  const handleTogglePrivateVoice = async () => {
    const next = !privateVoiceMode;
    setPrivateVoiceMode(next);
    for (const audio of voiceAudioElsRef.current.values()) {
      await applyPrivateAudioRouting(audio, next);
    }
  };

  const handleToggleVoice = async () => {
    if (voiceJoined) {
      cleanupVoice();
      sendWs({ type: 'voice:state', voiceActive: false, isMuted: true });
      return;
    }
    try {
      // Unlock audio playback on mobile inside user gesture
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        ctx.resume().then(() => ctx.close()).catch(() => {});
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      voiceStreamRef.current = stream;
      setVoiceJoined(true);
      setVoiceMuted(false);
      setVoiceStatus('connecting');
      sendWs({ type: 'voice:state', voiceActive: true, isMuted: false });

      const activeVoicePeers = participants.filter((p) => p.id !== myId && p.voiceActive);
      if (activeVoicePeers.length === 0) {
        setVoiceStatus('connecting');
      } else {
        for (const p of activeVoicePeers) {
          createVoicePeer(p.id, true);
        }
      }
    } catch {
      setErrorMsg('Microphone permission denied or unavailable.');
    }
  };

  const handleToggleMute = () => {
    if (!voiceStreamRef.current) return;
    const nextMuted = !voiceMuted;
    voiceStreamRef.current.getAudioTracks().forEach((t) => {
      t.enabled = !nextMuted;
    });
    setVoiceMuted(nextMuted);
    sendWs({ type: 'voice:state', voiceActive: true, isMuted: nextMuted });
  };

  const wipeLocalSessionData = useCallback(() => {
    roomKeyRef.current = null;
    setMessages([]);
    setQueue([]);
    setSubtitleTrack(null);
    setFloatingReactions([]);
    setParticipants([]);
    localStorage.removeItem('syncwave:recent');
    if (localFileUrl) {
      URL.revokeObjectURL(localFileUrl);
      setLocalFileUrl(null);
    }
    cleanupVoice();
  }, [localFileUrl, cleanupVoice]);

  const handleLeaveAndWipe = useCallback(() => {
    localStorage.removeItem('syncwave:lastRoom');
    sendWs({ type: 'room:leave' });
    wipeLocalSessionData();
    wsRef.current?.close();
    onLeave();
  }, [sendWs, wipeLocalSessionData, onLeave]);

  // Ensure browser/mobile Back button cleanly sends room:leave and wipes session
  useEffect(() => {
    const onPop = () => {
      if (!new URLSearchParams(window.location.search).get('room')) {
        handleLeaveAndWipe();
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [handleLeaveAndWipe]);

  const handleCopyInvite = async () => {
    const base = `${window.location.origin}/?room=${encodeURIComponent(roomId)}`;
    const inviteUrl = secret ? `${base}#key=${encodeURIComponent(secret)}` : base;
    try {
      await navigator.clipboard.writeText(inviteUrl);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = inviteUrl;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopiedInvite(true);
    setTimeout(() => setCopiedInvite(false), 2000);
  };

  const handleForceResync = () => {
    const serverNow = clockSync.getEstimatedServerNow();
    const currentPos = computeTargetPosition(playbackState, serverNow);
    if (hasHostPowers) {
      sendWs({ type: 'room:force-resync', position: currentPos });
    } else {
      setPlaybackState((prev) => ({
        ...prev,
        basePosition: currentPos,
        updatedAtServerTime: serverNow,
      }));
    }
  };

  const handleTelemetryUpdate = useCallback((nextDrift: number | null, nextStatus: SyncStatus) => {
    setDriftMs((prev) =>
      prev === nextDrift || (prev !== null && nextDrift !== null && Math.abs(prev - nextDrift) < 25)
        ? prev
        : nextDrift,
    );
    setSyncStatus((prev) => (prev === nextStatus ? prev : nextStatus));
  }, []);

  const handleProgressUpdate = useCallback((cur: number, dur: number) => {
    if (!audioModeRef.current) return;
    setMediaProgress((prev) =>
      Math.abs(prev.cur - cur) < 0.8 && Math.abs(prev.dur - dur) < 0.8 ? prev : { cur, dur },
    );
  }, []);

  if (waitingState) {
    return (
      <div className="min-h-screen bg-[#080C16] text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-sm syncwave-card rounded-2xl p-6 text-center space-y-4 border border-white/10">
          <div className="w-12 h-12 rounded-full bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center mx-auto animate-pulse">
            <RefreshCw className="w-5 h-5 text-[#00E5FF] animate-spin" />
          </div>
          <div>
            <h2 className="text-base font-bold text-white">
              {waitingState.reason === 'removed' ? 'Waiting for Approval' : 'Party is Currently Full'}
            </h2>
            <p className="text-xs text-slate-400 mt-1">{waitingState.message}</p>
          </div>
          {waitingState.reason === 'removed' && waitingState.pinRequired && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!/^\d{4}$/.test(rejoinPinDraft.trim())) return;
                sendWs({
                  type: 'room:join',
                  roomId,
                  displayName,
                  authVerifier: authVerifierRef.current,
                  clientToken: clientTokenRef.current,
                  kickPin: rejoinPinDraft.trim(),
                });
              }}
              className="space-y-2.5 text-left"
            >
              <label className="block text-[11px] font-medium text-slate-300">
                Have the 4-digit Safe PIN? Enter it to rejoin immediately:
              </label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={4}
                value={rejoinPinDraft}
                onChange={(e) => setRejoinPinDraft(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="••••"
                className="w-full text-center tracking-[0.5em] font-mono text-base bg-[#0A0F1C] border border-white/15 focus:border-[#00E5FF]/60 rounded-xl px-3 py-2.5 text-white outline-none"
              />
              {waitingState.pinError && (
                <p className="text-[11px] text-rose-400">{waitingState.pinError}</p>
              )}
              <button
                type="submit"
                disabled={!/^\d{4}$/.test(rejoinPinDraft)}
                className="w-full py-2.5 rounded-xl syncwave-cyan-btn disabled:opacity-40 text-xs font-semibold"
              >
                Rejoin with PIN
              </button>
            </form>
          )}
          <button
            type="button"
            onClick={handleLeaveAndWipe}
            className="w-full py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold text-white"
          >
            Cancel &amp; Go Back
          </button>
        </div>
      </div>
    );
  }

  // Screen 2: Party Lobby before Host starts the watch party
  if (!partyStarted) {
    return (
      <>
        <PartyLobbyScreen
          roomId={roomId}
          roomName={roomName}
          myId={myId}
          isHost={hasHostPowers}
          canControl={canControl}
          settings={settings}
          playbackState={playbackState}
          participants={participants}
          messages={messages}
          mediaInput={mediaInput}
          onMediaInputChange={setMediaInput}
          onLoadUrl={handleLoadUrl}
          onLocalFileSelected={handleLocalFileSelected}
          onToggleReady={(isReady) => sendWs({ type: 'room:ready', isReady })}
          onStartParty={() => sendWs({ type: 'room:start' })}
          onSendMessage={(text) => handleSendChat(text)}
          onCopyInvite={handleCopyInvite}
          copiedInvite={copiedInvite}
          onOpenSettings={() => setShowSettingsModal(true)}
          onLeave={handleLeaveAndWipe}
        />

        {showSettingsModal && (
          <RoomSettingsModal
            roomId={roomId}
            roomName={roomName}
            visibility={visibility}
            hostName={hostName}
            isHost={isHost}
            settings={settings}
            participants={participants}
            playbackState={playbackState}
            copiedInvite={copiedInvite}
            onCopyInvite={handleCopyInvite}
            onForceResync={handleForceResync}
            onUpdateSettings={(patch) => sendWs({ type: 'room:settings', settings: patch })}
            onEndParty={() => sendWs({ type: 'room:end' })}
            onClose={() => setShowSettingsModal(false)}
            onLeave={handleLeaveAndWipe}
          />
        )}
      </>
    );
  }

  // Screen 3: Active Watch Party
  return (
    <div
      style={viewportStyle}
      className={`h-dvh xl:h-auto xl:min-h-screen flex flex-col overflow-hidden xl:overflow-visible ${
        settings.roomMode === 'chat' && theme === 'light'
          ? 'bg-white text-slate-900'
          : 'bg-[#080C16] text-slate-100'
      }`}
    >
      {/* Top Bar */}
      <header
        className={`sticky top-0 shrink-0 z-40 px-3 sm:px-4 lg:px-6 py-2 sm:py-3 ${
          settings.roomMode === 'chat' && theme === 'light'
            ? 'bg-white border-b border-slate-200'
            : 'bg-[#080C16]/95 backdrop-blur-xl border-b border-white/[0.06]'
        }`}
      >
        <div className="max-w-[1600px] mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={handleLeaveAndWipe}
              className={`p-2 rounded-full shrink-0 ${
                settings.roomMode === 'chat' && theme === 'light'
                  ? 'hover:bg-slate-100 text-slate-700'
                  : 'rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300'
              }`}
              aria-label="Back"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            {settings.roomMode === 'chat' && (
              <div className="w-9 h-9 rounded-full bg-orange-500/15 border border-orange-400/30 flex items-center justify-center text-sm font-bold text-orange-500 shrink-0">
                {(roomName[0] || 'P').toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <h1
                className={`text-sm sm:text-base font-bold truncate ${
                  settings.roomMode === 'chat' && theme === 'light' ? 'text-slate-900' : 'text-white'
                }`}
              >
                {settings.roomMode === 'chat' ? roomName : `🍿 ${roomName}`}
              </h1>
              {settings.roomMode !== 'chat' && (
                <p className="text-[11px] truncate text-slate-400">
                  Hosted by {hostName} • {roomId}
                </p>
              )}
              {settings.roomMode === 'chat' &&
                (typingPeers.size > 0 || participants.some((p) => p.id !== myId && p.inChat !== false)) && (
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <span className="w-2 h-2 rounded-full bg-sky-500 animate-pulse shrink-0" />
                    <span className="text-[11px] font-medium text-sky-500 truncate">
                      {(() => {
                        if (typingPeers.size > 0) {
                          const first = Array.from(typingPeers.values())[0];
                          const verb =
                            first.action === 'recording'
                              ? 'recording voice…'
                              : first.action === 'media'
                                ? 'sending media…'
                                : 'typing…';
                          return typingPeers.size === 1
                            ? `${first.name} is ${verb}`
                            : `${Array.from(typingPeers.values())
                                .map((v) => v.name)
                                .join(', ')} are active…`;
                        }
                        const names = participants
                          .filter((p) => p.id !== myId && p.inChat !== false)
                          .map((p) => p.displayName);
                        return `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} in chat`;
                      })()}
                    </span>
                  </div>
                )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {settings.roomMode === 'chat' ? (
              <>
                <button
                  type="button"
                  onClick={() => toggleRoomAudioMode()}
                  className={`p-2.5 rounded-full transition-colors ${
                    audioMode
                      ? 'bg-[#00E5FF] text-slate-900'
                      : theme === 'light'
                        ? 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                        : 'bg-white/10 hover:bg-white/15 text-slate-100'
                  }`}
                  title={audioMode ? 'Exit Audio Mode' : 'Background Audio Mode'}
                >
                  <Headphones className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleToggleVoice}
                  className={`p-2.5 rounded-full transition-colors ${
                    voiceJoined
                      ? 'bg-emerald-500 text-white'
                      : theme === 'light'
                        ? 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                        : 'bg-white/10 hover:bg-white/15 text-slate-100'
                  }`}
                  title={voiceJoined ? 'Leave Voice Call' : 'Start Voice Call'}
                >
                  <PhoneCall className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!canControl) return;
                    setSettings((prev) => ({ ...prev, roomMode: 'watch' }));
                    if (playbackState.sourceType === 'none') setShowMobileMediaBar(true);
                    sendWs({ type: 'room:settings', settings: { roomMode: 'watch' } });
                  }}
                  disabled={!canControl}
                  className={`p-2.5 rounded-full disabled:opacity-40 transition-colors ${
                    theme === 'light'
                      ? 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                      : 'bg-white/10 hover:bg-white/15 text-slate-100'
                  }`}
                  title="Watch Movie Together"
                >
                  <Video className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowSettingsModal(true)}
                  className={`p-2.5 rounded-full transition-colors ${
                    theme === 'light'
                      ? 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                      : 'bg-white/10 hover:bg-white/15 text-slate-100'
                  }`}
                  title="Room Settings"
                >
                  <Settings className="w-4 h-4" />
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setShowMobileMediaBar((v) => !v)}
                  className="xl:hidden px-2.5 py-1.5 rounded-xl bg-[#00E5FF]/15 border border-[#00E5FF]/35 text-[#00E5FF] text-[11px] font-semibold inline-flex items-center gap-1"
                  title="Load Video URL or Local File"
                >
                  <Link2 className="w-3.5 h-3.5" /> Media
                </button>
                <button
                  type="button"
                  onClick={handleForceResync}
                  title="Tap to Resync Playback"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-[11px] font-semibold font-mono transition-colors ${
                    syncStatus === 'synced'
                      ? 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/35 text-emerald-300'
                      : syncStatus === 'drifting' || syncStatus === 'buffering'
                        ? 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/35 text-amber-300'
                        : 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-300'
                  }`}
                >
                  <RefreshCw
                    className={`w-3 h-3 ${
                      syncStatus === 'drifting' || syncStatus === 'buffering' ? 'animate-spin' : ''
                    }`}
                  />
                  <span>{syncStatus === 'no-media' ? 'SYNC' : syncStatus.toUpperCase()}</span>
                  {rttMs !== null && <span className="hidden sm:inline">• {rttMs}ms</span>}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!canControl) return;
                    setSettings((prev) => ({ ...prev, roomMode: 'chat' }));
                    sendWs({ type: 'room:settings', settings: { roomMode: 'chat' } });
                  }}
                  disabled={!canControl}
                  className="px-2.5 py-1.5 rounded-xl border text-[11px] font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50 bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-400/40 text-emerald-300"
                  title="Switch to Chat-Only mode"
                >
                  <MonitorPlay className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Chat Only</span>
                </button>
                {playbackState.sourceType !== 'none' && playbackState.sourceType !== 'local' && (
                  <button
                    type="button"
                    onClick={handleToggleBookmark}
                    className={`p-2 rounded-xl border transition-colors ${
                      isBookmarked
                        ? 'bg-amber-500/20 border-amber-400/40 text-amber-300'
                        : 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-300'
                    }`}
                    title={isBookmarked ? 'Saved in Watchlist' : 'Save to Watchlist'}
                  >
                    <Bookmark className="w-4 h-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => toggleRoomAudioMode()}
                  className={`p-2 rounded-xl border transition-colors ${
                    audioMode
                      ? 'bg-[#00E5FF]/20 border-[#00E5FF]/50 text-[#00E5FF]'
                      : 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-300'
                  }`}
                  title={audioMode ? 'Exit Audio Mode' : 'Background Audio Mode'}
                >
                  <Headphones className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowSettingsModal(true)}
                  className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300"
                  title="Room Settings & Sync Diagnostics"
                >
                  <Settings className="w-4 h-4" />
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {errorMsg && (
        <div className="mx-4 lg:mx-6 mt-3 px-4 py-2.5 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-xs flex items-center justify-between">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)} className="underline ml-4">
            Dismiss
          </button>
        </div>
      )}

      {/* Dedicated Audio Mode Mini-Bar (works in Watch Party & Chat-Only) */}
      {audioMode && playbackState.sourceType !== 'none' && (
        <div
          className={`shrink-0 px-3 sm:px-4 py-2 border-b flex items-center justify-between gap-2.5 text-xs ${
            settings.roomMode === 'chat' && theme === 'light'
              ? 'bg-indigo-50 border-indigo-200 text-slate-900'
              : 'bg-[#10182A] border-white/10 text-slate-100'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <Headphones className="w-4 h-4 text-[#00E5FF] shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold truncate">
                  {playbackState.sourceTitle}
                  {currentQueueIdx >= 0 && queue.length > 1 && (
                    <span className="ml-1.5 text-[10px] font-mono opacity-70">
                      ({currentQueueIdx + 1}/{queue.length})
                    </span>
                  )}
                </span>
                <span className="font-mono text-[10px] opacity-75 shrink-0">
                  {Math.floor(mediaProgress.cur / 60)}:{String(Math.floor(mediaProgress.cur % 60)).padStart(2, '0')}
                  {mediaProgress.dur > 0
                    ? ` / ${Math.floor(mediaProgress.dur / 60)}:${String(Math.floor(mediaProgress.dur % 60)).padStart(2, '0')}`
                    : ''}
                </span>
              </div>
              {mediaProgress.dur > 0 && (
                <input
                  type="range"
                  min={0}
                  max={Math.max(1, Math.floor(mediaProgress.dur))}
                  value={Math.min(mediaProgress.dur, Math.floor(mediaProgress.cur))}
                  disabled={!canControl}
                  onChange={(e) => {
                    const nextPos = Number(e.target.value);
                    const nowServer = clockSync.getEstimatedServerNow();
                    setPlaybackState((prev) => ({
                      ...prev,
                      basePosition: nextPos,
                      updatedAtServerTime: nowServer,
                    }));
                    broadcastP2pPlayback('seek', nextPos);
                    sendWs({ type: 'playback:update', action: 'seek', position: nextPos });
                  }}
                  className="w-full h-1 accent-[#00E5FF] mt-1"
                />
              )}
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {queue.length > 1 && (
              <button
                type="button"
                disabled={!canControl}
                onClick={handlePrevTrack}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/15 disabled:opacity-40"
                title="Previous Track"
              >
                <SkipBack className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              disabled={!canControl}
              onClick={() => {
                const cur = computeTargetPosition(playbackState, clockSync.getEstimatedServerNow());
                const nextPos = Math.max(0, cur - 10);
                broadcastP2pPlayback('seek', nextPos);
                sendWs({ type: 'playback:update', action: 'seek', position: nextPos });
              }}
              className="p-1.5 rounded-lg bg-white/10 hover:bg-white/15 disabled:opacity-40"
              title="Back 10s"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={!canControl}
              onClick={() => {
                const cur = computeTargetPosition(playbackState, clockSync.getEstimatedServerNow());
                const action = playbackState.isPlaying ? 'pause' : 'play';
                broadcastP2pPlayback(action, cur);
                sendWs({ type: 'playback:update', action, position: cur });
              }}
              className="p-1.5 rounded-lg bg-[#00E5FF] text-slate-900 disabled:opacity-40"
              title={playbackState.isPlaying ? 'Pause' : 'Play'}
            >
              {playbackState.isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              disabled={!canControl}
              onClick={() => {
                const cur = computeTargetPosition(playbackState, clockSync.getEstimatedServerNow());
                const nextPos = cur + 10;
                broadcastP2pPlayback('seek', nextPos);
                sendWs({ type: 'playback:update', action: 'seek', position: nextPos });
              }}
              className="p-1.5 rounded-lg bg-white/10 hover:bg-white/15 disabled:opacity-40"
              title="Forward 10s"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
            {queue.length > 1 && (
              <>
                <button
                  type="button"
                  disabled={!canControl}
                  onClick={handleNextTrack}
                  className="p-1.5 rounded-lg bg-white/10 hover:bg-white/15 disabled:opacity-40"
                  title="Next Track"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setShuffleMode((s) => !s)}
                  className={`p-1.5 rounded-lg ${shuffleMode ? 'bg-[#00E5FF]/25 text-[#00E5FF]' : 'bg-white/10 opacity-70'}`}
                  title={shuffleMode ? 'Shuffle On' : 'Shuffle Off'}
                >
                  <Shuffle className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() =>
                setRepeatMode((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'))
              }
              className={`px-1.5 py-1 rounded-lg text-[10px] font-bold inline-flex items-center gap-0.5 ${
                repeatMode !== 'off' ? 'bg-[#00E5FF]/25 text-[#00E5FF]' : 'bg-white/10 opacity-70'
              }`}
              title={`Repeat: ${repeatMode}`}
            >
              <Repeat className="w-3 h-3" />
              {repeatMode === 'one' ? '1' : repeatMode === 'all' ? 'A' : ''}
            </button>
            <button
              type="button"
              onClick={() => setAutoPlayNext((v) => !v)}
              className={`px-1.5 py-1 rounded-lg text-[10px] font-bold ${
                autoPlayNext ? 'bg-[#00E5FF]/25 text-[#00E5FF]' : 'bg-white/10 opacity-70'
              }`}
              title={autoPlayNext ? 'Auto-Play Next: ON' : 'Auto-Play Next: OFF'}
            >
              Auto
            </button>
            <button
              type="button"
              onClick={() => toggleRoomAudioMode(false)}
              className="p-1.5 rounded-lg hover:bg-white/10 opacity-75"
              title="Exit Audio Mode"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Voice Call Bar in Chat-Only Mode (or when another peer is in Voice) */}
      {settings.roomMode === 'chat' &&
        (voiceJoined || participants.some((p) => p.id !== myId && p.voiceActive)) && (
          <div
            className={`shrink-0 px-3 sm:px-4 py-2 border-b flex items-center justify-between gap-2 text-xs ${
              theme === 'light'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-emerald-950/40 border-emerald-500/25 text-emerald-200'
            }`}
          >
            {voiceJoined ? (
              <>
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                  <span className="font-semibold truncate">
                    {voiceStatus === 'blocked'
                      ? 'Audio blocked — tap Enable'
                      : voiceStatus === 'connecting'
                        ? participants.some((p) => p.id !== myId && p.voiceActive)
                          ? 'Connecting voice…'
                          : 'Waiting for friend to join…'
                        : 'Voice Call Connected'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {voiceStatus === 'blocked' && (
                    <button
                      type="button"
                      onClick={() => {
                        for (const audio of voiceAudioElsRef.current.values()) {
                          audio.play().then(() => setVoiceStatus('connected')).catch(() => {});
                        }
                      }}
                      className="px-2.5 py-1 rounded-lg bg-amber-500 text-white font-semibold text-[11px]"
                    >
                      Enable Audio
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleToggleMute}
                    className={`p-1.5 rounded-lg border ${
                      voiceMuted
                        ? 'bg-rose-500/20 border-rose-400/50 text-rose-400'
                        : 'bg-emerald-500/20 border-emerald-400/40 text-emerald-400'
                    }`}
                    title={voiceMuted ? 'Unmute Mic' : 'Mute Mic'}
                  >
                    {voiceMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={handleTogglePrivateVoice}
                    className={`p-1.5 rounded-lg border ${
                      privateVoiceMode
                        ? 'bg-sky-500/20 border-sky-400/50 text-sky-400'
                        : 'bg-white/10 border-white/15'
                    }`}
                    title={privateVoiceMode ? 'Private Earpiece Mode' : 'Speaker Mode'}
                  >
                    {privateVoiceMode ? <PhoneCall className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleVoice}
                    className="p-1.5 rounded-lg bg-rose-500 text-white"
                    title="End Voice Call"
                  >
                    <PhoneOff className="w-3.5 h-3.5" />
                  </button>
                </div>
              </>
            ) : (
              <>
                <span className="font-medium truncate">
                  📞 {participants.find((p) => p.id !== myId && p.voiceActive)?.displayName} is in a voice call
                </span>
                <button
                  type="button"
                  onClick={handleToggleVoice}
                  className="px-3 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white font-semibold text-[11px] shrink-0"
                >
                  Join Call
                </button>
              </>
            )}
          </div>
        )}

      {/* Main Layout: Pure Private Chat OR Video + Chat */}
      <main
        className={`flex-1 min-h-0 overflow-hidden max-w-[1600px] w-full mx-auto px-2.5 sm:px-4 lg:px-6 pb-2.5 sm:py-5 pt-2 gap-2.5 sm:gap-5 ${
          settings.roomMode === 'chat' || viewMode === 'cinema' || viewMode === 'focus'
            ? 'flex flex-col'
            : 'flex flex-col xl:grid xl:grid-cols-12 xl:items-start'
        }`}
        style={
          settings.roomMode !== 'chat' &&
          viewMode === 'custom' &&
          typeof window !== 'undefined' &&
          window.innerWidth >= 1280
            ? {
                display: 'grid',
                gridTemplateColumns: `${customVideoPct}% ${100 - customVideoPct}%`,
              }
            : undefined
        }
      >
        {/* Left / Top: Video Stage (also kept mounted in collapsed Audio Mode when in Chat-Only) */}
        {(settings.roomMode !== 'chat' || (audioMode && playbackState.sourceType !== 'none')) && (
          <div
            className={
              settings.roomMode === 'chat' || audioMode
                ? 'w-0 h-0 overflow-hidden'
                : `shrink-0 space-y-2 sm:space-y-3.5 w-full ${
                    viewMode === 'split' ? 'xl:col-span-8' : ''
                  }`
            }
          >
            <VideoStage
              playbackState={playbackState}
              clockSync={clockSync}
              canControl={canControl}
              autoCatchUpSync={settings.autoCatchUpSync}
              localFileUrl={localFileUrl}
              subtitleTrack={subtitleTrack}
              floatingReactions={floatingReactions}
              floatingChatToasts={floatingChatToasts}
              recentMessages={messages}
              bufferingPeerNames={participants
                .filter((p) => p.id !== myId && p.syncStatus === 'buffering')
                .map((p) => p.displayName)}
              isSomeoneSpeaking={speakingPeerIds.size > 0}
              audioMode={audioMode || settings.roomMode === 'chat'}
              roomName={roomName}
              pipTrigger={pipTrigger}
              hasPrev={queue.length > 1 && (currentQueueIdx > 0 || repeatMode === 'all')}
              hasNext={queue.length > 1 && (currentQueueIdx === -1 || currentQueueIdx + 1 < queue.length || repeatMode === 'all' || shuffleMode)}
              onPrevTrack={handlePrevTrack}
              onNextTrack={handleNextTrack}
              onProgressUpdate={handleProgressUpdate}
              onLocalFileSelected={handleLocalFileSelected}
              onSubtitleSelected={(track) => sendWs({ type: 'subtitle:set', track })}
              onPlaybackAction={(action, position, playbackRate) => {
                if (canControl) {
                  const nowServer = clockSync.getEstimatedServerNow();
                  setPlaybackState((prev) => ({
                    ...prev,
                    basePosition: position,
                    isPlaying: action === 'play' ? true : action === 'pause' ? false : prev.isPlaying,
                    playbackRate: action === 'rate' && playbackRate ? playbackRate : prev.playbackRate,
                    updatedAtServerTime: nowServer,
                  }));
                  broadcastP2pPlayback(action, position, playbackRate);
                }
                sendWs({ type: 'playback:update', action, position, playbackRate });
              }}
              onVideoEnded={handleMediaEnded}
            onTelemetryUpdate={handleTelemetryUpdate}
            onSendFullscreenChat={(text) => handleSendChat(text)}
          />

          {/* Live Synced Status (compact on mobile) */}
          <div className="hidden sm:flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#131A29] border border-white/10 text-[11px] font-semibold text-slate-200">
              <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
              LIVE SYNCED • HOST {hostName.toUpperCase()} • {playbackState.sourceType.toUpperCase()}
            </span>

            <span className="text-[11px] text-emerald-400 font-mono">
              {connected ? 'Connected' : 'Reconnecting…'}
              {driftMs !== null ? ` (${driftMs >= 0 ? `+${driftMs}` : driftMs}ms)` : ''}
            </span>
          </div>

          <div
            className={`${
              showMobileMediaBar ? 'flex' : 'hidden xl:flex'
            } syncwave-card rounded-2xl p-2.5 flex-col sm:flex-row items-stretch sm:items-center gap-2`}
          >
            <form onSubmit={handleLoadUrl} className="flex-1 flex items-center gap-2">
              <div className="relative flex-1">
                <Link2 className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={mediaInput}
                  onChange={(e) => setMediaInput(e.target.value)}
                  disabled={!canControl}
                  placeholder={
                    canControl
                      ? 'Paste YouTube, Google Drive, MP4/WebM, or HLS (.m3u8)…'
                      : 'Host has locked media controls'
                  }
                  className="w-full bg-[#0A0F1C] border border-white/10 focus:border-[#00E5FF]/60 disabled:opacity-50 rounded-xl pl-9 pr-3 py-2 text-xs text-white placeholder:text-slate-500 outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={!canControl || !mediaInput.trim()}
                className="px-4 py-2 rounded-xl syncwave-cyan-btn disabled:opacity-40 text-xs font-bold shrink-0"
              >
                Load
              </button>
            </form>

            <label
              className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-medium shrink-0 ${
                canControl || playbackState.sourceType === 'local'
                  ? 'cursor-pointer bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/30 text-emerald-200'
                  : 'opacity-40 cursor-not-allowed bg-white/5 border-white/10 text-slate-400'
              }`}
            >
              <FileVideo className="w-3.5 h-3.5" />
              Local Sync
              <input
                type="file"
                accept="video/*,audio/*"
                multiple
                className="hidden"
                disabled={!canControl && playbackState.sourceType !== 'local'}
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    handleLocalFilesSelected(e.target.files);
                  }
                  e.target.value = '';
                }}
              />
            </label>
          </div>

          {/* Horizontal Participant Pills Strip (hidden on very small mobile to save space for chat) */}
          <div className="hidden sm:flex items-center gap-2 overflow-x-auto pb-1">
            {participants.map((p) => (
              <div
                key={p.id}
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#131A29] border border-white/10 text-xs shrink-0"
              >
                <div className="w-5 h-5 rounded-full bg-gradient-to-br from-indigo-500 to-cyan-400 flex items-center justify-center text-[10px] font-bold text-white">
                  {p.displayName[0]?.toUpperCase() || 'G'}
                </div>
                <span className="font-medium text-white">
                  {p.displayName} {p.isHost ? '(Host)' : ''}
                </span>
                {p.isHost && <Crown className="w-3 h-3 text-amber-400" />}
                <span
                  className={`text-[11px] font-medium ${
                    p.syncStatus === 'synced'
                      ? 'text-emerald-400'
                      : p.syncStatus === 'drifting' || p.syncStatus === 'buffering'
                        ? 'text-amber-300'
                        : 'text-slate-400'
                  }`}
                >
                  • {p.isHost && playbackState.isPlaying ? 'Playing' : p.syncStatus === 'synced' ? 'Synced ✓' : p.syncStatus}
                </span>
              </div>
            ))}

            {!isFriendChat && (
              <button
                type="button"
                onClick={handleCopyInvite}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-medium text-slate-200 shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                {copiedInvite ? 'Copied!' : 'Invite'}
              </button>
            )}
          </div>

          {/* Bottom Quick Action Bar (hidden on tiny mobile when keyboard is open? compact single row) */}
          <div className="hidden sm:flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 pt-0.5">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={handleForceResync}
                className="px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-xl bg-[#131A29] hover:bg-white/10 border border-white/10 text-[11px] sm:text-xs font-medium text-slate-200 inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5 text-[#00E5FF]" />
                Resync
              </button>

              {/* View Mode Switcher */}
              <div className="inline-flex items-center bg-[#131A29] border border-white/10 rounded-xl p-0.5 gap-0.5">
                {[
                  { id: 'split' as const, label: 'Split', icon: Columns2 },
                  { id: 'cinema' as const, label: 'Cinema', icon: MonitorPlay },
                  { id: 'focus' as const, label: 'Focus', icon: EyeOff },
                  { id: 'custom' as const, label: 'Custom', icon: Sliders },
                ].map((v) => {
                  const Icon = v.icon;
                  const active = viewMode === v.id;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => updateViewMode(v.id)}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 transition-colors ${
                        active
                          ? 'bg-[#00E5FF]/20 text-[#00E5FF]'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Icon className="w-3 h-3" />
                      {v.label}
                    </button>
                  );
                })}
              </div>

              {viewMode === 'custom' && (
                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#131A29] border border-white/10 text-[11px] text-slate-300">
                  <LayoutGrid className="w-3 h-3 text-[#00E5FF]" />
                  <span>{customVideoPct}%</span>
                  <input
                    type="range"
                    min={45}
                    max={82}
                    value={customVideoPct}
                    onChange={(e) => updateCustomPct(Number(e.target.value))}
                    className="w-20 accent-[#00E5FF]"
                    aria-label="Custom video width percentage"
                  />
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handleLeaveAndWipe}
              className="px-3 sm:px-4 py-1.5 sm:py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 text-[11px] sm:text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              Leave
            </button>
          </div>
        </div>
        )}

        {/* Right / Bottom: Chat, Queue & Room Controls (flex-1 min-h-0 fills exact remaining height above keyboard) */}
        {(settings.roomMode === 'chat' || viewMode !== 'focus') && (
          <div
            className={`w-full flex-1 min-h-0 ${
              settings.roomMode === 'chat'
                ? 'max-w-3xl mx-auto'
                : viewMode === 'cinema'
                  ? 'xl:h-[420px]'
                  : viewMode === 'split'
                    ? 'xl:col-span-4 xl:h-[calc(100vh-120px)]'
                    : 'xl:h-[calc(100vh-120px)]'
            }`}
          >
            <ChatPanel
            messages={messages}
            participants={participants}
            queue={queue}
            myId={myId}
            isHost={hasHostPowers}
            canControl={canControl}
            settings={settings}
            keyFingerprint={keyFingerprint}
            isPrivate={visibility === 'private'}
            voiceJoined={voiceJoined}
            voiceMuted={voiceMuted}
            privateVoiceMode={privateVoiceMode}
            voiceStatus={voiceStatus}
            compactMobile={isKeyboardOpen}
            unreadCount={unreadCount}
            privateChatProtection={settings.roomMode === 'chat'}
            theme={theme}
            myDisplayName={displayName}
            typingLabels={Array.from(typingPeers.values()).map((v) =>
              v.action === 'recording'
                ? `${v.name} is recording voice…`
                : v.action === 'media'
                  ? `${v.name} is sending media…`
                  : `${v.name} is typing…`,
            )}
            inChatPeerNames={participants
              .filter((p) => p.id !== myId && p.inChat !== false)
              .map((p) => p.displayName)}
            onTypingChange={(isTyping, action) => sendWs({ type: 'chat:typing', isTyping, action })}
            onDeleteMessage={(msgId) => sendWs({ type: 'chat:delete', msgId })}
            onClearChat={() => sendWs({ type: 'chat:clear' })}
            onScreenshotAttempt={() => sendWs({ type: 'chat:screenshot' })}
            inviteUrl={isFriendChat ? undefined : `${window.location.origin}/?room=${encodeURIComponent(roomId)}${secret ? `#key=${encodeURIComponent(secret)}` : ''}`}
            copiedInvite={copiedInvite}
            onCopyInvite={isFriendChat ? undefined : handleCopyInvite}
            isAloneInRoom={participants.length <= 1}
            onActiveTabChange={(tab) => {
              activeChatTabRef.current = tab;
              if (tab === 'chat') setUnreadCount(0);
            }}
            onUnlockVoiceAudio={() => {
              for (const audio of voiceAudioElsRef.current.values()) {
                audio.play().then(() => setVoiceStatus('connected')).catch(() => {});
              }
            }}
            onTogglePrivateVoice={handleTogglePrivateVoice}
            onSendMessage={handleSendChat}
            onConsumeViewOnce={handleConsumeViewOnce}
            onJumpToTimestamp={(secs) => {
              if (canControl) {
                const nowServer = clockSync.getEstimatedServerNow();
                setPlaybackState((prev) => ({
                  ...prev,
                  basePosition: secs,
                  updatedAtServerTime: nowServer,
                }));
                broadcastP2pPlayback('seek', secs);
              }
              sendWs({ type: 'playback:update', action: 'seek', position: secs });
            }}
            onUpdateSettings={(patch) => sendWs({ type: 'room:settings', settings: patch })}
            onToggleReady={(isReady) => sendWs({ type: 'room:ready', isReady })}
            onResetReady={() => sendWs({ type: 'room:ready-reset' })}
            onTransferHost={(targetId) => sendWs({ type: 'room:transfer-host', targetId })}
            onKickPeer={(targetId) => {
              const target = participants.find((p) => p.id === targetId);
              setKickPinDraft('');
              setPendingKickTarget({ id: targetId, name: target?.displayName || 'User' });
            }}
            onAddQueueItem={(item) => sendWs({ type: 'queue:add', item })}
            onAddQueueBatch={(items) => sendWs({ type: 'queue:add-batch', items })}
            onRemoveQueueItem={(itemId) => sendWs({ type: 'queue:remove', itemId })}
            onPlayQueueItem={(itemId) => sendWs({ type: 'queue:play', itemId })}
            onReorderQueueItem={(itemId, direction) => sendWs({ type: 'queue:reorder', itemId, direction })}
            onVoteQueueItem={(itemId) => sendWs({ type: 'queue:vote', itemId })}
            currentSourceUrl={playbackState.sourceUrl}
            speakingPeerIds={speakingPeerIds}
            onToggleVoice={handleToggleVoice}
            onToggleMute={handleToggleMute}
            isOnline={isOnline}
            pendingChatCount={pendingChatCount}
            playbackState={playbackState}
            mediaProgress={mediaProgress}
            audioMode={audioMode}
            repeatMode={repeatMode}
            shuffleMode={shuffleMode}
            autoPlayNext={autoPlayNext}
            onTogglePlayPause={() => {
              if (!canControl) return;
              const cur = computeTargetPosition(playbackState, clockSync.getEstimatedServerNow());
              const action = playbackState.isPlaying ? 'pause' : 'play';
              broadcastP2pPlayback(action, cur);
              sendWs({ type: 'playback:update', action, position: cur });
            }}
            onSeekBy={(delta) => {
              if (!canControl) return;
              const cur = computeTargetPosition(playbackState, clockSync.getEstimatedServerNow());
              const nextPos = Math.max(0, cur + delta);
              const nowServer = clockSync.getEstimatedServerNow();
              setPlaybackState((prev) => ({
                ...prev,
                basePosition: nextPos,
                updatedAtServerTime: nowServer,
              }));
              broadcastP2pPlayback('seek', nextPos);
              sendWs({ type: 'playback:update', action: 'seek', position: nextPos });
            }}
            onSeekTo={(pos) => {
              if (!canControl) return;
              const nowServer = clockSync.getEstimatedServerNow();
              setPlaybackState((prev) => ({
                ...prev,
                basePosition: pos,
                updatedAtServerTime: nowServer,
              }));
              broadcastP2pPlayback('seek', pos);
              sendWs({ type: 'playback:update', action: 'seek', position: pos });
            }}
            onPrevTrack={handlePrevTrack}
            onNextTrack={handleNextTrack}
            onForceResync={handleForceResync}
            onTogglePip={() => setPipTrigger((n) => n + 1)}
            onToggleAudioMode={() => toggleRoomAudioMode()}
            onCycleRepeat={() => setRepeatMode((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'))}
            onToggleShuffle={() => setShuffleMode((s) => !s)}
            onToggleAutoPlayNext={() => setAutoPlayNext((v) => !v)}
          />
          </div>
        )}
      </main>

      {showSettingsModal && (
        <RoomSettingsModal
          roomId={roomId}
          roomName={roomName}
          visibility={visibility}
          hostName={hostName}
          myId={myId}
          isHost={hasHostPowers}
          isFriendChat={isFriendChat}
          audioMode={audioMode}
          onToggleAudioMode={() => toggleRoomAudioMode()}
          onTransferHost={(targetId) => sendWs({ type: 'room:transfer-host', targetId })}
          onKickPeer={(targetId) => {
            const target = participants.find((p) => p.id === targetId);
            setKickPinDraft('');
            setPendingKickTarget({ id: targetId, name: target?.displayName || 'User' });
          }}
          settings={settings}
          participants={participants}
          playbackState={playbackState}
          copiedInvite={copiedInvite}
          onCopyInvite={handleCopyInvite}
          onForceResync={handleForceResync}
          onUpdateSettings={(patch) => sendWs({ type: 'room:settings', settings: patch })}
          onEndParty={() => sendWs({ type: 'room:end' })}
          onClose={() => setShowSettingsModal(false)}
          onLeave={handleLeaveAndWipe}
          theme={theme}
          onToggleTheme={toggleTheme}
          friends={friendsList}
          invitedFriends={invitedFriends}
          onInviteFriend={isFriendChat ? undefined : (toUsername) => {
            sendWs({
              type: 'room:invite',
              toUsername,
              roomId,
              roomName,
              secret,
              chatOnly: settings.roomMode === 'chat',
            });
            setInvitedFriends((prev) => new Set(prev).add(toUsername));
          }}
          onRenameRoom={(newName) => sendWs({ type: 'room:rename', name: newName })}
        />
      )}

      {/* Safe 4-Digit Kick PIN Modal */}
      {pendingKickTarget && (
        <div className="fixed inset-0 z-[60] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!/^\d{4}$/.test(kickPinDraft)) return;
              sendWs({
                type: 'room:kick',
                targetId: pendingKickTarget.id,
                kickPin: kickPinDraft,
              });
              setPendingKickTarget(null);
              setKickPinDraft('');
            }}
            className="w-full max-w-sm syncwave-card rounded-3xl p-6 space-y-5 shadow-2xl border border-[#00E5FF]/35 animate-modal-pop"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3.5">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#7C3AED] to-[#0284C7] flex items-center justify-center text-white shadow-md shrink-0">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-[#00E5FF]">
                    Safe PIN Kick
                  </span>
                  <h3 className="text-base font-extrabold text-white leading-tight mt-0.5">
                    Remove {pendingKickTarget.name}?
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPendingKickTarget(null);
                  setKickPinDraft('');
                }}
                className="p-1.5 rounded-full hover:bg-white/10 text-slate-400 hover:text-white"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Set a safe 4-digit PIN. If {pendingKickTarget.name} knows this PIN, they can rejoin without waiting for approval.
            </p>
            <input
              type="password"
              inputMode="numeric"
              maxLength={4}
              autoFocus
              value={kickPinDraft}
              onChange={(e) => setKickPinDraft(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="Enter 4-digit PIN"
              className="w-full text-center tracking-[0.4em] font-mono text-base bg-[#0A0F1C] border border-white/15 focus:border-[#00E5FF]/60 rounded-2xl px-3 py-3 text-white outline-none"
            />
            <div className="flex gap-2.5">
              <button
                type="submit"
                disabled={!/^\d{4}$/.test(kickPinDraft)}
                className="flex-1 py-3 rounded-2xl bg-rose-500/25 hover:bg-rose-500/35 border border-rose-500/40 disabled:opacity-40 text-xs font-bold text-rose-200"
              >
                Remove
              </button>
              <button
                type="button"
                onClick={() => {
                  setPendingKickTarget(null);
                  setKickPinDraft('');
                }}
                className="px-4 py-3 rounded-2xl bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Host Admit / Swap-to-Admit Modal */}
      {hasHostPowers && knockRequests.length > 0 && (() => {
        const req = knockRequests[0];
        const isFull = Boolean(settings.maxViewers && participants.length >= settings.maxViewers);
        const removablePeers = participants.filter((p) => p.id !== myId);
        const chosenSwapId = swapPeerId && removablePeers.some((p) => p.id === swapPeerId)
          ? swapPeerId
          : removablePeers[0]?.id || '';

        return (
          <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="w-full max-w-sm syncwave-card rounded-3xl p-6 space-y-5 shadow-2xl border border-[#00E5FF]/35 animate-modal-pop">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#7C3AED] to-[#0284C7] flex items-center justify-center text-white shadow-md shrink-0">
                    <UserPlus className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-[#00E5FF]">
                      Knock Request
                    </span>
                    <h3 className="text-base font-extrabold text-white leading-tight mt-0.5">
                      Join Request
                    </h3>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => sendWs({ type: 'room:decline', waitingId: req.waitingId })}
                  className="p-1.5 rounded-full hover:bg-white/10 text-slate-400 hover:text-white"
                  aria-label="Decline"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <p className="text-xs text-slate-300 leading-relaxed">
                <strong>{req.displayName}</strong> wants to join{' '}
                {req.reason === 'removed' ? '(was removed earlier)' : '(party is full)'}.
              </p>

              {isFull && removablePeers.length > 0 && (
                <div className="space-y-1.5">
                  <label className="block text-[11px] font-medium text-amber-300">
                    Party is full ({participants.length}/{settings.maxViewers}). Select someone to remove &amp; admit:
                  </label>
                  <select
                    value={chosenSwapId}
                    onChange={(e) => setSwapPeerId(e.target.value)}
                    className="w-full bg-[#0A0F1C] border border-white/10 rounded-xl px-3 py-2 text-xs text-white outline-none"
                  >
                    {removablePeers.map((p) => (
                      <option key={p.id} value={p.id}>
                        Remove {p.displayName}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex gap-2.5">
                <button
                  type="button"
                  onClick={() =>
                    sendWs({
                      type: 'room:admit',
                      waitingId: req.waitingId,
                      kickPeerId: isFull ? chosenSwapId : undefined,
                    })
                  }
                  className="flex-1 py-3 rounded-2xl syncwave-cyan-btn text-xs font-bold"
                >
                  {isFull ? 'Remove & Admit' : 'Admit'}
                </button>
                <button
                  type="button"
                  onClick={() => sendWs({ type: 'room:decline', waitingId: req.waitingId })}
                  className="px-4 py-3 rounded-2xl bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300"
                >
                  Decline
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

export default WatchRoom;
