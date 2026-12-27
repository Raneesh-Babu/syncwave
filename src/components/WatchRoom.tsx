import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  Columns2,
  Crown,
  EyeOff,
  FileVideo,
  LayoutGrid,
  Link2,
  LogOut,
  MonitorPlay,
  Moon,
  Plus,
  RefreshCw,
  Settings,
  Sliders,
  Sun,
} from 'lucide-react';
import type {
  ClientMessage,
  ParticipantInfo,
  PlaybackState,
  QueueItem,
  RoomSettingsPayload,
  RoomVisibility,
  ServerMessage,
  SubtitleTrackPayload,
  SyncStatus,
} from '../../shared/protocol.ts';
import {
  computeKeyFingerprint,
  decryptChatPayload,
  deriveAuthVerifier,
  deriveRoomKey,
  encryptChatPayload,
} from '../lib/crypto.ts';
import { formatFileMatchTag, parseMediaUrl } from '../lib/mediaUtils.ts';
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
  onLeave: (reason?: string) => void;
}

const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  iceCandidatePoolSize: 4,
};

const REACTION_EMOJIS = new Set(['🍿', '😂', '😮', '❤️', '🚀', '🔥', '👍', '👏', '🤯']);

export const WatchRoom: React.FC<WatchRoomProps> = ({
  roomId,
  displayName,
  secret,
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

  const isHost = myId !== '' && myId === hostId;
  const canControl = !settings.hostOnlyControls || isHost;
  const hostPeer = participants.find((p) => p.id === hostId);
  const hostName = hostPeer?.displayName || 'Host';

  const sendWs = useCallback((msg: ClientMessage) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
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
        } else if (pc.iceConnectionState === 'failed') {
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
        void applyPrivateAudioRouting(audio, privateVoiceMode);
        audio.play().then(() => {
          setVoiceStatus('connected');
        }).catch(() => {
          setVoiceStatus('blocked');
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

          ws.send(
            JSON.stringify({
              type: 'room:join',
              roomId,
              displayName,
              authVerifier,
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
              break;
            }

            case 'room:started': {
              setPartyStarted(true);
              setPlaybackState(msg.playbackState);
              break;
            }

            case 'room:error': {
              if (['NOT_FOUND', 'UNAUTHORIZED', 'LOCKED', 'FULL'].includes(msg.code)) {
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

            case 'playback:state': {
              setPlaybackState(msg.playbackState);
              break;
            }

            case 'participants:update': {
              setParticipants(msg.participants);
              setHostId(msg.hostId);
              setPartyStarted(msg.partyStarted);
              setSettings(msg.settings);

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
              setMessages((prev) => [
                ...prev.slice(-199),
                {
                  id: `sys-${msg.timestamp}-${Math.random()}`,
                  kind: 'system',
                  text: msg.text,
                  timestamp: msg.timestamp,
                },
              ]);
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
                setMessages((prev) => [
                  ...prev.slice(-199),
                  {
                    id: msg.envelope.id,
                    kind: 'chat',
                    senderId: msg.envelope.senderId,
                    senderName: msg.envelope.senderName,
                    text: payload.text,
                    imageDataUrl: payload.imageDataUrl,
                    imageName: payload.imageName,
                    timestamp: msg.envelope.timestamp,
                    verifiedE2ee: true,
                  },
                ]);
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

  // Disappearing messages purge timer
  useEffect(() => {
    if (!settings.burnAfterMs) return;
    const burnMs = settings.burnAfterMs;
    const timer = setInterval(() => {
      const cutoff = Date.now() - burnMs;
      setMessages((prev) => prev.filter((m) => m.timestamp >= cutoff));
    }, 5000);
    return () => clearInterval(timer);
  }, [settings.burnAfterMs]);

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

  useEffect(() => {
    return () => {
      if (localFileUrl) URL.revokeObjectURL(localFileUrl);
    };
  }, [localFileUrl]);

  const handleLoadUrl = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canControl) return;
    const parsed = parseMediaUrl(mediaInput);
    if (!parsed) {
      setErrorMsg('Enter a valid YouTube, Google Drive, MP4/WebM, or HLS (.m3u8) URL.');
      return;
    }
    setErrorMsg(null);
    sendWs({
      type: 'playback:update',
      action: 'media',
      position: 0,
      sourceType: parsed.sourceType,
      sourceUrl: parsed.sourceUrl,
      sourceTitle: parsed.sourceTitle,
    });
    setMediaInput('');
  };

  const handleLocalFileSelected = (file: File) => {
    const objUrl = URL.createObjectURL(file);
    if (localFileUrl) URL.revokeObjectURL(localFileUrl);
    setLocalFileUrl(objUrl);
    setLocalFileMatchTag(formatFileMatchTag(file));
    setErrorMsg(null);

    if (canControl && playbackState.sourceType !== 'local') {
      sendWs({
        type: 'playback:update',
        action: 'media',
        position: 0,
        sourceType: 'local',
        sourceUrl: `local://${file.name}`,
        sourceTitle: file.name,
      });
    }
  };

  const handleSendChat = async (text: string, image?: { dataUrl: string; name: string }) => {
    const key = roomKeyRef.current;
    if (!key || !myId) return;
    playSendPing();
    const timestamp = Date.now();
    const { iv, ciphertext } = await encryptChatPayload(key, roomId, myId, timestamp, {
      text,
      imageDataUrl: image?.dataUrl,
      imageName: image?.name,
    });
    sendWs({
      type: 'chat:send',
      envelope: {
        id: `${myId}-${timestamp}-${Math.random().toString(36).slice(2, 7)}`,
        senderId: myId,
        senderName: displayName,
        timestamp,
        iv,
        ciphertext,
      },
    });
  };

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
        setVoiceStatus('connected');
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
    sendWs({ type: 'room:leave' });
    wipeLocalSessionData();
    wsRef.current?.close();
    onLeave();
  }, [sendWs, wipeLocalSessionData, onLeave]);

  const handleCopyInvite = async () => {
    const base = `${window.location.origin}/?room=${encodeURIComponent(roomId)}`;
    const inviteUrl = secret ? `${base}#key=${encodeURIComponent(secret)}` : base;
    await navigator.clipboard.writeText(inviteUrl);
    setCopiedInvite(true);
    setTimeout(() => setCopiedInvite(false), 2000);
  };

  const handleForceResync = () => {
    const serverNow = clockSync.getEstimatedServerNow();
    const currentPos = computeTargetPosition(playbackState, serverNow);
    if (isHost) {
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
    setDriftMs(nextDrift);
    setSyncStatus(nextStatus);
  }, []);

  // Screen 2: Party Lobby before Host starts the watch party
  if (!partyStarted) {
    return (
      <>
        <PartyLobbyScreen
          roomId={roomId}
          roomName={roomName}
          myId={myId}
          isHost={isHost}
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
      className="min-h-screen xl:min-h-screen bg-[#080C16] text-slate-100 flex flex-col overflow-hidden xl:overflow-visible"
    >
      {/* Top Bar */}
      <header className="shrink-0 z-40 bg-[#080C16]/95 backdrop-blur-xl border-b border-white/[0.06] px-3 sm:px-4 lg:px-6 py-2 sm:py-3">
        <div className="max-w-[1600px] mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={handleLeaveAndWipe}
              className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 shrink-0"
              aria-label="Back"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <h1 className="text-sm font-bold text-white truncate">
                🍿 {roomName}
              </h1>
              <p className="text-[11px] text-slate-400 truncate">
                Hosted by {hostName} • {roomId}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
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
              onClick={toggleTheme}
              className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300"
              title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => setShowSettingsModal(true)}
              className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300"
              title="Room Settings & Sync Diagnostics"
            >
              <Settings className="w-4 h-4" />
            </button>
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

      {/* Main Layout: Video pinned on top on mobile (keyboard-safe), Chat fills rest */}
      <main
        className={`flex-1 min-h-0 max-w-[1600px] w-full mx-auto px-2.5 sm:px-4 lg:px-6 pb-2.5 sm:py-5 pt-2 gap-2.5 sm:gap-5 ${
          viewMode === 'cinema' || viewMode === 'focus'
            ? 'flex flex-col'
            : 'flex flex-col xl:grid xl:grid-cols-12 xl:items-start'
        }`}
        style={
          viewMode === 'custom' && typeof window !== 'undefined' && window.innerWidth >= 1280
            ? {
                display: 'grid',
                gridTemplateColumns: `${customVideoPct}% ${100 - customVideoPct}%`,
              }
            : undefined
        }
      >
        {/* Left / Top: Video Stage Pinned at Top on Mobile */}
        <div
          className={`shrink-0 space-y-2 sm:space-y-3.5 w-full ${
            viewMode === 'split' ? 'xl:col-span-8' : ''
          }`}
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
            onLocalFileSelected={handleLocalFileSelected}
            onSubtitleSelected={(track) => sendWs({ type: 'subtitle:set', track })}
            onPlaybackAction={(action, position, playbackRate) => {
              sendWs({ type: 'playback:update', action, position, playbackRate });
            }}
            onVideoEnded={() => {
              if (isHost && queue.length > 0) {
                sendWs({ type: 'queue:next' });
              }
            }}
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
                accept="video/*"
                className="hidden"
                disabled={!canControl && playbackState.sourceType !== 'local'}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleLocalFileSelected(file);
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

            <button
              type="button"
              onClick={handleCopyInvite}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-medium text-slate-200 shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              {copiedInvite ? 'Copied!' : 'Invite'}
            </button>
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

        {/* Right / Bottom: Chat, Queue & Room Controls (flex-1 min-h-0 fills exact remaining height above keyboard) */}
        {viewMode !== 'focus' && (
          <div
            className={`w-full flex-1 min-h-0 ${
              viewMode === 'cinema'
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
            isHost={isHost}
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
            onJumpToTimestamp={(secs) => sendWs({ type: 'playback:update', action: 'seek', position: secs })}
            onUpdateSettings={(patch) => sendWs({ type: 'room:settings', settings: patch })}
            onToggleReady={(isReady) => sendWs({ type: 'room:ready', isReady })}
            onResetReady={() => sendWs({ type: 'room:ready-reset' })}
            onTransferHost={(targetId) => sendWs({ type: 'room:transfer-host', targetId })}
            onKickPeer={(targetId) => sendWs({ type: 'room:kick', targetId })}
            onAddQueueItem={(item) => sendWs({ type: 'queue:add', item })}
            onRemoveQueueItem={(itemId) => sendWs({ type: 'queue:remove', itemId })}
            onPlayQueueItem={(itemId) => sendWs({ type: 'queue:play', itemId })}
            onToggleVoice={handleToggleVoice}
            onToggleMute={handleToggleMute}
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
    </div>
  );
};
