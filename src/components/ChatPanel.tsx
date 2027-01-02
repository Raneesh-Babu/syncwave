import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Camera,
  CheckCircle2,
  Clock,
  Crown,
  ExternalLink,
  Eye,
  EyeOff,
  Headphones,
  ImagePlus,
  ListPlus,
  ListVideo,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  Pause,
  PhoneOff,
  PictureInPicture2,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  RotateCcw,
  RotateCw,
  Send,
  Share2,
  ShieldCheck,
  Shuffle,
  SkipBack,
  SkipForward,
  Square,
  Trash2,
  Unlock,
  UserCheck,
  UserX,
  Users,
  Video,
  Volume2,
  VolumeX,
  PhoneCall,
  X,
} from 'lucide-react';
import type {
  ParticipantInfo,
  PlaybackState,
  QueueItem,
  RoomSettingsPayload,
} from '../../shared/protocol.ts';
import {
  extractGoogleDriveFolderId,
  extractYouTubePlaylistId,
  extractYouTubeVideoId,
  parseMediaUrl,
  resolveYouTubeTitle,
} from '../lib/mediaUtils.ts';
import { isChatSoundEnabled, setChatSoundEnabled } from '../lib/soundUtils.ts';
import { compressImageToDataUrl } from '../lib/subtitleUtils.ts';

export interface DecryptedChatItem {
  id: string;
  kind: 'chat' | 'system';
  senderId?: string;
  senderName?: string;
  senderUsername?: string;
  text: string;
  imageDataUrl?: string;
  imageName?: string;
  mediaType?: 'image' | 'voice' | 'video';
  mediaDataUrl?: string;
  mediaName?: string;
  viewOnce?: boolean;
  viewCount?: number;
  viewOnceConsumed?: boolean;
  watchedBy?: string[];
  seenBy?: string[];
  replyTo?: {
    id: string;
    senderName: string;
    textPreview: string;
  };
  timestamp: number;
  verifiedE2ee?: boolean;
}

interface LinkPreviewData {
  url: string;
  title: string;
  description?: string;
  image?: string;
  siteName?: string;
}

const linkPreviewMemoryCache = new Map<string, LinkPreviewData | null>();
const linkPreviewPending = new Map<string, Promise<LinkPreviewData | null>>();

function fetchLinkPreviewCached(url: string): Promise<LinkPreviewData | null> {
  if (linkPreviewMemoryCache.has(url)) {
    return Promise.resolve(linkPreviewMemoryCache.get(url) ?? null);
  }
  const existing = linkPreviewPending.get(url);
  if (existing) return existing;
  const req = fetch(`/api/link-preview?url=${encodeURIComponent(url)}`)
    .then((res) => (res.ok ? res.json() : null))
    .then((data: LinkPreviewData | null) => {
      const valid = data && data.title ? data : null;
      linkPreviewMemoryCache.set(url, valid);
      linkPreviewPending.delete(url);
      return valid;
    })
    .catch(() => {
      linkPreviewMemoryCache.set(url, null);
      linkPreviewPending.delete(url);
      return null;
    });
  linkPreviewPending.set(url, req);
  return req;
}

const LinkPreviewCard: React.FC<{ url: string; isLight?: boolean }> = React.memo(({ url, isLight }) => {
  const [preview, setPreview] = useState<LinkPreviewData | null>(() =>
    linkPreviewMemoryCache.has(url) ? (linkPreviewMemoryCache.get(url) ?? null) : null,
  );

  useEffect(() => {
    if (linkPreviewMemoryCache.has(url)) {
      const cached = linkPreviewMemoryCache.get(url) ?? null;
      if (preview !== cached) setPreview(cached);
      return;
    }
    let cancelled = false;
    void fetchLinkPreviewCached(url).then((valid) => {
      if (!cancelled) setPreview(valid);
    });
    return () => {
      cancelled = true;
    };
  }, [url]);

  if (!preview) return null;

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      className={`mb-1.5 flex items-center gap-2.5 rounded-xl border p-2 text-left transition-colors ${
        isLight
          ? 'bg-slate-50 border-slate-200 hover:bg-slate-100 text-slate-800'
          : 'bg-[#090D16]/85 border-white/10 hover:border-[#00E5FF]/40 text-slate-200'
      }`}
    >
      {preview.image && (
        <img
          src={preview.image}
          alt={preview.title}
          loading="lazy"
          className="w-14 h-14 rounded-lg object-cover shrink-0 bg-black/30"
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-[#00E5FF] font-semibold">
          <span className="truncate">{preview.siteName || 'Link'}</span>
          <ExternalLink className="w-2.5 h-2.5 shrink-0" />
        </div>
        <p className="text-xs font-semibold truncate">{preview.title}</p>
        {preview.description && (
          <p className={`text-[11px] line-clamp-2 ${isLight ? 'text-slate-500' : 'text-slate-400'}`}>
            {preview.description}
          </p>
        )}
      </div>
    </a>
  );
});

interface ChatPanelProps {
  messages: DecryptedChatItem[];
  participants: ParticipantInfo[];
  queue: QueueItem[];
  myId: string;
  isHost: boolean;
  canControl: boolean;
  settings: RoomSettingsPayload;
  keyFingerprint: string;
  isPrivate: boolean;
  voiceJoined: boolean;
  voiceMuted: boolean;
  privateVoiceMode?: boolean;
  voiceStatus?: 'off' | 'connecting' | 'connected' | 'blocked';
  compactMobile?: boolean;
  unreadCount?: number;
  privateChatProtection?: boolean;
  theme?: 'dark' | 'light';
  myDisplayName?: string;
  typingLabels?: string[];
  inChatPeerNames?: string[];
  onTypingChange?: (isTyping: boolean, action?: 'typing' | 'recording' | 'media') => void;
  onDeleteMessage?: (msgId: string) => void;
  onClearChat?: () => void;
  onScreenshotAttempt?: () => void;
  inviteUrl?: string;
  copiedInvite?: boolean;
  onCopyInvite?: () => void;
  isAloneInRoom?: boolean;
  onActiveTabChange?: (tab: 'chat' | 'queue' | 'people') => void;
  onUnlockVoiceAudio?: () => void;
  onTogglePrivateVoice?: () => void;
  onSendMessage: (
    text: string,
    media?: {
      dataUrl: string;
      name: string;
      mediaType?: 'image' | 'voice' | 'video';
      viewOnce?: boolean;
    },
    replyTo?: { id: string; senderName: string; textPreview: string },
  ) => void;
  onConsumeViewOnce?: (msgId: string) => void;
  onJumpToTimestamp: (seconds: number) => void;
  onUpdateSettings: (patch: Partial<RoomSettingsPayload>) => void;
  onToggleReady: (ready: boolean) => void;
  onResetReady: () => void;
  onTransferHost: (targetId: string) => void;
  onKickPeer: (targetId: string) => void;
  onAddQueueItem: (item: Omit<QueueItem, 'id' | 'addedBy'>) => void;
  onAddQueueBatch?: (items: Array<Omit<QueueItem, 'id' | 'addedBy'>>) => void;
  onRemoveQueueItem: (itemId: string) => void;
  onPlayQueueItem: (itemId: string) => void;
  onReorderQueueItem?: (itemId: string, direction: 'up' | 'down' | 'next') => void;
  onVoteQueueItem?: (itemId: string) => void;
  currentSourceUrl?: string;
  speakingPeerIds?: Set<string>;
  onToggleVoice: () => void;
  onToggleMute: () => void;
  isOnline?: boolean;
  pendingChatCount?: number;
  playbackState?: PlaybackState;
  mediaProgress?: { cur: number; dur: number };
  audioMode?: boolean;
  repeatMode?: 'off' | 'all' | 'one';
  shuffleMode?: boolean;
  autoPlayNext?: boolean;
  onTogglePlayPause?: () => void;
  onSeekBy?: (deltaSec: number) => void;
  onSeekTo?: (posSec: number) => void;
  onPrevTrack?: () => void;
  onNextTrack?: () => void;
  onForceResync?: () => void;
  onTogglePip?: () => void;
  onToggleAudioMode?: () => void;
  onCycleRepeat?: () => void;
  onToggleShuffle?: () => void;
  onToggleAutoPlayNext?: () => void;
}

const QUICK_REACTIONS = ['🍿', '😂', '😮', '❤️', '🚀', '🔥', '👍'];

const TIME_FMT_24H = new Intl.DateTimeFormat([], {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const WAVE_BARS = [4, 7, 11, 8, 14, 10, 6, 13, 15, 9, 12, 7, 14, 11, 6, 10, 13, 8, 5, 11, 9, 6];

const VoiceNotePlayer: React.FC<{
  src: string;
  autoPlay?: boolean;
  isMe?: boolean;
  isLight?: boolean;
  onEnded?: () => void;
  onDone?: () => void;
}> = ({ src, autoPlay = false, isMe = true, isLight = false, onEnded, onDone }) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(autoPlay);
  const [rate, setRate] = useState<1 | 1.5 | 2>(1);
  const [progress, setProgress] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);

  const togglePlay = () => {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) {
      a.play().catch(() => {});
    } else {
      a.pause();
    }
  };

  const cycleRate = () => {
    const next: 1 | 1.5 | 2 = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
    setRate(next);
    if (audioRef.current) audioRef.current.playbackRate = next;
  };

  const fmt = (sec: number) => {
    const s = Math.max(0, Math.floor(sec));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };

  const activeBars = Math.round(progress * WAVE_BARS.length);
  const accentBg = isMe ? 'bg-rose-500' : 'bg-sky-500';
  const accentText = isMe ? 'text-rose-500' : 'text-sky-500';

  return (
    <div
      className={`px-3 py-2 rounded-2xl border flex items-center gap-2.5 max-w-[280px] shadow-sm ${
        isLight ? 'bg-white border-slate-200 text-slate-800' : 'bg-white/[0.06] border-white/15 text-slate-100'
      }`}
    >
      <audio
        ref={audioRef}
        src={src}
        autoPlay={autoPlay}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) {
            setDurationSec(d);
          } else if (d === Infinity && !autoPlay && e.currentTarget.paused) {
            // Workaround for Chrome/Android MediaRecorder WebM Infinity duration (only when paused)
            const a = e.currentTarget;
            const fixDur = () => {
              if (Number.isFinite(a.duration) && a.duration > 0) setDurationSec(a.duration);
              a.currentTime = 0;
              a.removeEventListener('timeupdate', fixDur);
            };
            a.addEventListener('timeupdate', fixDur);
            a.currentTime = 1e101;
          }
        }}
        onTimeUpdate={(e) => {
          const d = e.currentTarget.duration;
          const cur = e.currentTarget.currentTime;
          if (Number.isFinite(cur)) setElapsedSec(cur);
          if (d && Number.isFinite(d) && d > 0) {
            setDurationSec(d);
            setProgress(cur / d);
          }
        }}
        onEnded={() => {
          setPlaying(false);
          setProgress(0);
          setElapsedSec(0);
          onEnded?.();
        }}
      />
      <button
        type="button"
        onClick={togglePlay}
        className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 text-white ${accentBg}`}
        aria-label={playing ? 'Pause voice note' : 'Play voice note'}
      >
        {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
      </button>
      <div
        className="flex items-center gap-[3px] h-5 cursor-pointer flex-1"
        onClick={(e) => {
          const a = audioRef.current;
          if (!a || !a.duration || !Number.isFinite(a.duration)) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          a.currentTime = pct * a.duration;
          setProgress(pct);
        }}
      >
        {WAVE_BARS.map((h, i) => (
          <span
            key={i}
            style={{ height: `${h}px` }}
            className={`w-[2.5px] rounded-full transition-colors ${
              i < activeBars
                ? accentBg
                : isLight
                  ? 'bg-slate-300'
                  : 'bg-white/25'
            }`}
          />
        ))}
      </div>
      <button
        type="button"
        onClick={cycleRate}
        className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold shrink-0 ${
          isLight ? 'bg-slate-100 text-slate-600' : 'bg-white/10 text-slate-300'
        }`}
        title="Playback speed"
      >
        {rate}×
      </button>
      <span className={`text-[10px] font-mono shrink-0 ${accentText}`}>
        {fmt(playing || elapsedSec > 0 ? elapsedSec : durationSec)}
      </span>
      {onDone && (
        <button
          type="button"
          onClick={onDone}
          className={`px-1.5 py-0.5 rounded-md text-[10px] font-semibold shrink-0 ${
            isLight ? 'bg-slate-100 hover:bg-slate-200 text-slate-700' : 'bg-white/10 hover:bg-white/20 text-white'
          }`}
        >
          Done
        </button>
      )}
    </div>
  );
};

function parseTimestampToken(token: string): number | null {
  const m = token.match(/^@?(?:(\d+):)?(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = m[1] ? Number(m[1]) : 0;
  const min = Number(m[2]);
  const sec = Number(m[3]);
  if (min >= 60 || sec >= 60) return null;
  return h * 3600 + min * 60 + sec;
}

export const ChatPanel: React.FC<ChatPanelProps> = React.memo(({
  messages,
  participants,
  queue,
  myId,
  isHost,
  canControl,
  settings,
  keyFingerprint,
  isPrivate,
  voiceJoined,
  voiceMuted,
  privateVoiceMode = false,
  voiceStatus = 'off',
  compactMobile = false,
  unreadCount = 0,
  privateChatProtection = false,
  theme = 'dark',
  myDisplayName = 'Member',
  onTypingChange,
  onDeleteMessage,
  onClearChat,
  onScreenshotAttempt,
  inviteUrl,
  copiedInvite = false,
  onCopyInvite,
  isAloneInRoom = false,
  onActiveTabChange,
  onUnlockVoiceAudio,
  onTogglePrivateVoice,
  onSendMessage,
  onConsumeViewOnce,
  onJumpToTimestamp,
  onUpdateSettings,
  onToggleReady,
  onResetReady,
  onTransferHost,
  onKickPeer,
  onAddQueueItem,
  onAddQueueBatch,
  onRemoveQueueItem,
  onPlayQueueItem,
  onReorderQueueItem,
  onVoteQueueItem,
  currentSourceUrl,
  speakingPeerIds,
  onToggleVoice,
  onToggleMute,
  isOnline = true,
  pendingChatCount = 0,
  playbackState,
  mediaProgress = { cur: 0, dur: 0 },
  audioMode = false,
  repeatMode = 'off',
  shuffleMode = false,
  autoPlayNext = true,
  onTogglePlayPause,
  onSeekBy,
  onSeekTo,
  onPrevTrack,
  onNextTrack,
  onForceResync,
  onTogglePip,
  onToggleAudioMode,
  onCycleRepeat,
  onToggleShuffle,
  onToggleAutoPlayNext,
}) => {
  const [activeTab, setActiveTab] = useState<'chat' | 'queue' | 'people'>('chat');
  const [draft, setDraft] = useState('');
  const [queueUrlInput, setQueueUrlInput] = useState('');
  const [queueError, setQueueError] = useState<string | null>(null);
  const [importingPlaylist, setImportingPlaylist] = useState(false);
  const [playlistFeedback, setPlaylistFeedback] = useState<string | null>(null);
  const [pendingPlaylistChoice, setPendingPlaylistChoice] = useState<{ listId: string; rawUrl: string } | null>(null);
  const chatInputRef = useRef<HTMLInputElement | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const [viewOnceEnabled, setViewOnceEnabled] = useState<boolean>(privateChatProtection);
  const [recordingVoice, setRecordingVoice] = useState(false);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);
  const [activeViewOnceMsg, setActiveViewOnceMsg] = useState<DecryptedChatItem | null>(null);
  const [playingInlineVoiceId, setPlayingInlineVoiceId] = useState<string | null>(null);
  const [pendingVoice, setPendingVoice] = useState<{ dataUrl: string; name: string } | null>(null);
  const [pendingDeleteMsg, setPendingDeleteMsg] = useState<DecryptedChatItem | null>(null);
  const [selectedCmdIdx, setSelectedCmdIdx] = useState<number>(0);
  const [privacyCurtain, setPrivacyCurtain] = useState(false);
  const [hasNewUnreadBelow, setHasNewUnreadBelow] = useState(false);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const isNearLatestRef = useRef(true);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  const triggerHaptic = (ms = 12) => {
    try {
      navigator.vibrate?.(ms);
    } catch {
      // ignore if unsupported
    }
  };

  const [visibleMsgCount, setVisibleMsgCount] = useState(60);
  const myUsername = useMemo(() => {
    try {
      const raw = localStorage.getItem('syncwave:socialProfile');
      return raw ? (JSON.parse(raw) as { username?: string }).username : undefined;
    } catch {
      return undefined;
    }
  }, []);

  const scrollToQuotedMessage = (msgId: string) => {
    const el = document.getElementById(`msg-${msgId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightedMsgId(msgId);
      setTimeout(() => setHighlightedMsgId((cur) => (cur === msgId ? null : cur)), 1600);
    } else if (messages.some((m) => m.id === msgId) && visibleMsgCount < messages.length) {
      setVisibleMsgCount(messages.length);
      setTimeout(() => {
        const expandedEl = document.getElementById(`msg-${msgId}`);
        if (expandedEl) {
          expandedEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
          setHighlightedMsgId(msgId);
          setTimeout(() => setHighlightedMsgId((cur) => (cur === msgId ? null : cur)), 1600);
        }
      }, 60);
    } else {
      setMediaNotice('Original message was deleted or expired.');
      setTimeout(() => setMediaNotice((cur) => (cur === 'Original message was deleted or expired.' ? null : cur)), 2500);
    }
  };

  const startLongPress = (msg: DecryptedChatItem, canDelete: boolean) => {
    if (!canDelete || !onDeleteMessage) return;
    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = setTimeout(() => {
      triggerHaptic(18);
      setPendingDeleteMsg(msg);
    }, 500);
  };

  const cancelLongPress = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = undefined;
    }
  };

  const toggleFullscreenMode = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // Fallback: ignore if browser blocks programmatic fullscreen
    }
  };

  const parseTimerMs = (arg: string): number | null => {
    const m = arg.trim().toLowerCase().match(/^(\d+)\s*(m|min|h|hr)$/);
    if (!m) return null;
    const val = Number(m[1]);
    if (!Number.isFinite(val) || val < 1) return null;
    const ms = m[2].startsWith('h') ? val * 3_600_000 : val * 60_000;
    return Math.min(24 * 3_600_000, Math.max(60_000, ms));
  };

  const CHAT_COMMANDS = [
    {
      cmd: '@delete',
      desc: 'Wipe entire chat for everyone',
      run: () => {
        onClearChat?.();
      },
    },
    {
      cmd: '@fullscreen',
      desc: 'Toggle fullscreen on mobile/desktop',
      run: () => {
        void toggleFullscreenMode();
      },
    },
    {
      cmd: '@voice',
      desc: voiceJoined ? 'Leave voice call' : 'Join voice call',
      run: () => {
        onToggleVoice();
      },
    },
    ...(isHost
      ? [
          {
            cmd: '@lock',
            desc: settings.roomLocked ? 'Unlock room for new joiners' : 'Lock room from new joiners',
            run: () => {
              onUpdateSettings({ roomLocked: !settings.roomLocked });
            },
          },
          {
            cmd: '@timer 1m',
            desc: 'Auto-delete messages after 1 min',
            run: () => onUpdateSettings({ burnAfterMs: 60_000 }),
          },
          {
            cmd: '@timer 5m',
            desc: 'Auto-delete messages after 5 min',
            run: () => onUpdateSettings({ burnAfterMs: 5 * 60_000 }),
          },
          {
            cmd: '@timer 1h',
            desc: 'Auto-delete messages after 1 hour',
            run: () => onUpdateSettings({ burnAfterMs: 3_600_000 }),
          },
          {
            cmd: '@timer 24h',
            desc: 'Auto-delete messages after 24 hours',
            run: () => onUpdateSettings({ burnAfterMs: 24 * 3_600_000 }),
          },
        ]
      : []),
  ];
  const cmdQuery = draft.trim().toLowerCase();
  const showCommandPicker = cmdQuery.startsWith('@') && cmdQuery.length <= 16;
  const filteredCommands = showCommandPicker
    ? CHAT_COMMANDS.filter((c) => c.cmd.toLowerCase().startsWith(cmdQuery))
    : [];

  useEffect(() => {
    setSelectedCmdIdx(0);
  }, [draft]);

  const [replyingTo, setReplyingTo] = useState<{
    id: string;
    senderName: string;
    textPreview: string;
  } | null>(null);

  // Global keyboard shortcuts: '/' focuses chat, 'Escape' closes modals/reply
  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingDeleteMsg) {
          setPendingDeleteMsg(null);
          return;
        }
        if (activeViewOnceMsg) {
          onConsumeViewOnce?.(activeViewOnceMsg.id);
          setActiveViewOnceMsg(null);
          return;
        }
        if (replyingTo) {
          setReplyingTo(null);
          return;
        }
      }
      const target = e.target as HTMLElement | null;
      const inField =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (!inField && e.key === '/' && activeTab === 'chat') {
        e.preventDefault();
        chatInputRef.current?.focus({ preventScroll: true });
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  }, [activeTab, pendingDeleteMsg, activeViewOnceMsg, replyingTo, onConsumeViewOnce]);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const typingStopTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const isTypingSentRef = useRef(false);

  const notifyTyping = (active: boolean, action: 'typing' | 'recording' | 'media' = 'typing') => {
    if (!onTypingChange) return;
    if (active) {
      isTypingSentRef.current = true;
      onTypingChange(true, action);
      if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
      typingStopTimerRef.current = setTimeout(() => {
        isTypingSentRef.current = false;
        onTypingChange(false, action);
      }, 2500);
    } else if (isTypingSentRef.current) {
      if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
      isTypingSentRef.current = false;
      onTypingChange(false, action);
    }
  };

  useEffect(() => {
    if (privateChatProtection) {
      setViewOnceEnabled(true);
      setActiveTab('chat');
      onActiveTabChange?.('chat');
    }
    // Only run when privateChatProtection mode changes; do not reset user's 1x toggle on re-renders
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [privateChatProtection]);

  // Privacy curtain + screenshot/copy deterrents for Private Chat
  useEffect(() => {
    if (!privateChatProtection) {
      setPrivacyCurtain(false);
      return;
    }
    const hideContent = () => {
      setPrivacyCurtain(true);
      if (activeViewOnceMsg) {
        onScreenshotAttempt?.();
        onConsumeViewOnce?.(activeViewOnceMsg.id);
        setActiveViewOnceMsg(null);
      }
    };
    const showContent = () => {
      if (document.visibilityState === 'visible' && document.hasFocus()) {
        setPrivacyCurtain(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const isMacShot = e.metaKey && e.shiftKey && ['3', '4', '5'].includes(e.key);
      if (
        e.key === 'PrintScreen' ||
        isMacShot ||
        ((e.ctrlKey || e.metaKey) && ['c', 'x', 's', 'p'].includes(e.key.toLowerCase()))
      ) {
        e.preventDefault();
        if (e.key === 'PrintScreen' || isMacShot) {
          onScreenshotAttempt?.();
          hideContent();
        }
      }
    };
    const onVis = () => {
      if (document.visibilityState !== 'visible') hideContent();
      else showContent();
    };
    window.addEventListener('blur', hideContent);
    window.addEventListener('focus', showContent);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('blur', hideContent);
      window.removeEventListener('focus', showContent);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [privateChatProtection, activeViewOnceMsg, onConsumeViewOnce, onScreenshotAttempt]);

  // Cleanup timers & active voice recorder on unmount
  useEffect(() => {
    return () => {
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  const me = participants.find((p) => p.id === myId);
  const amReady = me?.isReady ?? false;

  const scrollToLatest = () => {
    isNearLatestRef.current = true;
    setHasNewUnreadBelow(false);
    requestAnimationFrame(() => {
      if (feedRef.current) {
        feedRef.current.scrollTo({
          top: privateChatProtection ? feedRef.current.scrollHeight : 0,
          behavior: 'smooth',
        });
      }
    });
  };

  const lastMsg = messages[messages.length - 1];
  const lastMsgReceiptCount = (lastMsg?.seenBy?.length ?? 0) + (lastMsg?.watchedBy?.length ?? 0);

  // Smart auto-scroll: only scroll if near latest, otherwise show floating "New message" pill
  useEffect(() => {
    if (activeTab === 'chat' && feedRef.current) {
      if (isNearLatestRef.current) {
        requestAnimationFrame(() => {
          feedRef.current?.scrollTo({
            top: privateChatProtection ? feedRef.current.scrollHeight : 0,
            behavior: 'smooth',
          });
        });
        setHasNewUnreadBelow(false);
      } else if (messages.length > 0) {
        setHasNewUnreadBelow(true);
      }
    }
  }, [messages.length, lastMsgReceiptCount, activeTab, compactMobile, privateChatProtection]);

  const handleFeedScroll = () => {
    const el = feedRef.current;
    if (!el) return;
    const near = privateChatProtection
      ? el.scrollHeight - el.scrollTop - el.clientHeight < 90
      : el.scrollTop < 90;
    isNearLatestRef.current = near;
    if (near) setHasNewUnreadBelow(false);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed) return;
    notifyTyping(false);
    if (trimmed.toLowerCase() === '@delete' && onClearChat) {
      onClearChat();
      setDraft('');
      setReplyingTo(null);
      setPendingVoice(null);
      chatInputRef.current?.focus({ preventScroll: true });
      return;
    }
    if (trimmed.toLowerCase() === '@fullscreen') {
      void toggleFullscreenMode();
      setDraft('');
      chatInputRef.current?.focus({ preventScroll: true });
      return;
    }
    if (trimmed.toLowerCase() === '@voice') {
      onToggleVoice();
      setDraft('');
      chatInputRef.current?.focus({ preventScroll: true });
      return;
    }
    if (trimmed.toLowerCase() === '@lock' && isHost) {
      onUpdateSettings({ roomLocked: !settings.roomLocked });
      setDraft('');
      chatInputRef.current?.focus({ preventScroll: true });
      return;
    }
    if (trimmed.toLowerCase().startsWith('@timer ') && isHost) {
      const ms = parseTimerMs(trimmed.slice(7));
      if (ms !== null) {
        onUpdateSettings({ burnAfterMs: ms });
        setDraft('');
        chatInputRef.current?.focus({ preventScroll: true });
        return;
      }
    }
    if (!isOnline) return;
    triggerHaptic(10);
    onSendMessage(trimmed, undefined, replyingTo ?? undefined);
    setDraft('');
    setReplyingTo(null);
    scrollToLatest();
    chatInputRef.current?.focus({ preventScroll: true });
  };

  const handleMediaUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setMediaNotice(null);
    notifyTyping(true, 'media');
    try {
      if (file.type.startsWith('video/')) {
        if (file.size > 6 * 1024 * 1024) {
          setMediaNotice('Video must be 6 MB or smaller for encrypted send.');
          notifyTyping(false, 'media');
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          notifyTyping(false, 'media');
          if (typeof reader.result === 'string') {
            onSendMessage(draft.trim() || '', {
              dataUrl: reader.result,
              name: file.name,
              mediaType: 'video',
              viewOnce: viewOnceEnabled,
            });
            setDraft('');
          }
        };
        reader.readAsDataURL(file);
        return;
      }

      const dataUrl = await compressImageToDataUrl(file);
      notifyTyping(false, 'media');
      onSendMessage(draft.trim() || '', {
        dataUrl,
        name: file.name,
        mediaType: 'image',
        viewOnce: viewOnceEnabled,
      });
      setDraft('');
    } catch {
      notifyTyping(false, 'media');
      setMediaNotice('Could not attach media file.');
    }
  };

  const handleToggleVoiceRecord = async () => {
    setMediaNotice(null);
    if (recordingVoice && recorderRef.current) {
      recorderRef.current.stop();
      setRecordingVoice(false);
      notifyTyping(false, 'recording');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      recordedChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) recordedChunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(recordedChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size > 4 * 1024 * 1024) {
          setMediaNotice('Voice note too long (max 4 MB).');
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') {
            // Stage voice note for user confirmation instead of sending immediately
            setPendingVoice({
              dataUrl: reader.result,
              name: `voice-${Date.now()}.webm`,
            });
          }
        };
        reader.readAsDataURL(blob);
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecordingVoice(true);
      notifyTyping(true, 'recording');
    } catch {
      notifyTyping(false, 'recording');
      setMediaNotice('Microphone access denied.');
    }
  };

  const importYouTubePlaylist = async (listId: string) => {
    setImportingPlaylist(true);
    setQueueError(null);
    setPlaylistFeedback(null);
    try {
      const res = await fetch(`/api/youtube-playlist/${encodeURIComponent(listId)}`);
      const data = (await res.json()) as {
        items?: Array<{ id: string; title: string; sourceType: 'youtube'; sourceUrl: string }>;
        error?: string;
      };
      if (!res.ok || !data.items?.length) {
        setQueueError(data.error || 'Could not load YouTube playlist.');
        return;
      }
      const batch = data.items.map((it) => ({
        sourceType: it.sourceType,
        sourceUrl: it.sourceUrl,
        sourceTitle: it.title,
      }));
      if (onAddQueueBatch) {
        onAddQueueBatch(batch);
      } else {
        for (const it of batch) onAddQueueItem(it);
      }
      setQueueUrlInput('');
      setPendingPlaylistChoice(null);
      setPlaylistFeedback(`Imported ${batch.length} video${batch.length === 1 ? '' : 's'} from playlist.`);
      setTimeout(() => setPlaylistFeedback(null), 4000);
    } catch {
      setQueueError('Network error loading YouTube playlist.');
    } finally {
      setImportingPlaylist(false);
    }
  };

  const addSingleParsedMedia = async (rawUrl: string) => {
    const parsed = parseMediaUrl(rawUrl);
    if (!parsed) {
      setQueueError('Enter a valid YouTube, Google Drive file/folder, MP4/MP3, or HLS URL.');
      return;
    }
    const resolvedTitle =
      parsed.sourceType === 'youtube'
        ? await resolveYouTubeTitle(parsed.sourceUrl, parsed.sourceTitle)
        : parsed.sourceTitle;
    onAddQueueItem({ ...parsed, sourceTitle: resolvedTitle });
    setQueueUrlInput('');
    setPendingPlaylistChoice(null);
  };

  const handleQueueAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setQueueError(null);
    setPlaylistFeedback(null);
    const folderId = extractGoogleDriveFolderId(queueUrlInput);
    if (folderId) {
      try {
        const res = await fetch(`/api/gdrive-folder/${encodeURIComponent(folderId)}`);
        const data = (await res.json()) as {
          items?: Array<{ id: string; title: string; sourceType: 'gdrive'; sourceUrl: string }>;
          error?: string;
        };
        if (!res.ok || !data.items?.length) {
          setQueueError(data.error || 'Could not load Google Drive folder.');
          return;
        }
        const batch = data.items.map((it) => ({
          sourceType: it.sourceType,
          sourceUrl: it.sourceUrl,
          sourceTitle: it.title,
        }));
        if (onAddQueueBatch) {
          onAddQueueBatch(batch);
        } else {
          for (const it of batch) onAddQueueItem(it);
        }
        setQueueUrlInput('');
      } catch {
        setQueueError('Network error loading Google Drive folder.');
      }
      return;
    }

    const ytListId = extractYouTubePlaylistId(queueUrlInput);
    const ytVidId = extractYouTubeVideoId(queueUrlInput);
    if (ytListId) {
      if (ytVidId) {
        setPendingPlaylistChoice({ listId: ytListId, rawUrl: queueUrlInput });
        return;
      }
      await importYouTubePlaylist(ytListId);
      return;
    }

    await addSingleParsedMedia(queueUrlInput);
  };

  const [revealedSpoilers, setRevealedSpoilers] = useState<Set<string>>(() => new Set());
  const [soundOn, setSoundOn] = useState<boolean>(isChatSoundEnabled);

  const handleToggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    setChatSoundEnabled(next);
  };

  const renderMessageText = (msgId: string, text: string) => {
    const isSpoiler = settings.blockSpoilers && /\|\|.+?\|\|/.test(text);
    const cleanedText = isSpoiler ? text.replace(/\|\|(.+?)\|\|/g, '$1') : text;
    const isRevealed = revealedSpoilers.has(msgId);
    const firstUrlMatch = cleanedText.match(/https?:\/\/[^\s<>"']+/i);
    const firstUrl = firstUrlMatch ? firstUrlMatch[0].replace(/[),.!?;:]+$/, '') : null;

    const parts = cleanedText.split(/(https?:\/\/[^\s<>"']+|@?(?:\d+:)?\d{1,2}:\d{2})/gi);
    const rendered = parts.map((part, idx) => {
      if (!part) return null;
      if (/^https?:\/\//i.test(part)) {
        const cleanHref = part.replace(/[),.!?;:]+$/, '');
        const trailing = part.slice(cleanHref.length);
        return (
          <React.Fragment key={idx}>
            <a
              href={cleanHref}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="text-[#00E5FF] underline decoration-[#00E5FF]/60 hover:opacity-80 break-all"
            >
              {cleanHref}
            </a>
            {trailing}
          </React.Fragment>
        );
      }
      const secs = parseTimestampToken(part);
      if (secs !== null && canControl) {
        return (
          <button
            key={idx}
            type="button"
            onClick={() => onJumpToTimestamp(secs)}
            className="font-mono text-[#00E5FF] underline decoration-[#00E5FF]/60 hover:text-white mx-0.5"
            title={`Jump to ${part}`}
          >
            {part}
          </button>
        );
      }
      return <React.Fragment key={idx}>{part}</React.Fragment>;
    });

    const showPreview = Boolean(firstUrl && !(isSpoiler && !isRevealed));
    const content = (
      <>
        {showPreview && firstUrl && <LinkPreviewCard url={firstUrl} isLight={isLightChat} />}
        {rendered}
      </>
    );

    if (isSpoiler && !isRevealed) {
      return (
        <button
          type="button"
          onClick={() => setRevealedSpoilers((prev) => new Set(prev).add(msgId))}
          className="text-left blur-sm hover:blur-none transition-all cursor-pointer"
          title="Click to reveal spoiler"
        >
          {rendered}
        </button>
      );
    }
    return content;
  };

  const syncBadgeColor = (status: ParticipantInfo['syncStatus']) => {
    switch (status) {
      case 'synced':
        return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
      case 'drifting':
        return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
      case 'buffering':
        return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
      default:
        return 'bg-slate-500/15 text-slate-400 border-slate-500/20';
    }
  };

  const isLightChat = privateChatProtection && theme === 'light';

  return (
    <aside
      onContextMenu={privateChatProtection ? (e) => e.preventDefault() : undefined}
      onCopy={privateChatProtection ? (e) => e.preventDefault() : undefined}
      onCut={privateChatProtection ? (e) => e.preventDefault() : undefined}
      className={`relative flex flex-col h-full overflow-hidden ${
        privateChatProtection
          ? isLightChat
            ? 'bg-white text-slate-900 select-none rounded-none sm:rounded-2xl border-0 sm:border sm:border-slate-200 shadow-sm'
            : 'bg-[#0E121B] text-slate-100 select-none rounded-none sm:rounded-2xl border-0 sm:border sm:border-white/10 shadow-xl'
          : 'bg-[#0E121B] border border-white/10 rounded-2xl shadow-xl'
      }`}
    >
      {/* Tabs (hidden in Chat-Only Snapchat-style mode; all other controls live in Settings) */}
      {!privateChatProtection && (
        <div className="flex items-center border-b border-white/10 bg-white/[0.02] p-1.5 gap-1">
          <button
            type="button"
            onClick={() => {
              setActiveTab('chat');
              onActiveTabChange?.('chat');
            }}
            className={`flex-1 flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl text-xs font-medium transition-colors ${
              activeTab === 'chat'
                ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-500/30'
                : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Chat</span>
            {unreadCount > 0 && activeTab !== 'chat' && (
              <span className="px-1.5 py-0.2 rounded-full bg-rose-500 text-white text-[10px] font-bold leading-4">
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('queue');
              onActiveTabChange?.('queue');
            }}
            className={`flex-1 flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl text-xs font-medium transition-colors ${
              activeTab === 'queue'
                ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-500/30'
                : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
            }`}
          >
            <ListVideo className="w-3.5 h-3.5" />
            Queue ({queue.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('people');
              onActiveTabChange?.('people');
            }}
            className={`flex-1 flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl text-xs font-medium transition-colors ${
              activeTab === 'people'
                ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-500/30'
                : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            Room ({participants.length})
          </button>
        </div>
      )}

      {/* Security Status Strip (Watch Party only; Chat-Only uses ultra-clean Snapchat feed) */}
      {!compactMobile && !privateChatProtection && (
        <div className="px-3.5 py-2 bg-emerald-950/25 border-b border-emerald-500/15 flex items-center justify-between text-[11px]">
          <div className="flex items-center gap-1.5 text-emerald-300 font-medium">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>{isPrivate ? 'Private Room' : 'Secured Chat'}</span>
            {settings.burnAfterMs && (
              <span className="inline-flex items-center gap-0.5 text-[10px] text-amber-300 bg-amber-500/15 px-1.5 py-0.5 rounded">
                <Clock className="w-2.5 h-2.5" />
                {Math.round(settings.burnAfterMs / 60000)}m
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleToggleSound}
              className="p-1 rounded-lg hover:bg-white/10 text-emerald-300"
              title={soundOn ? 'Mute chat ping sounds' : 'Enable chat ping sounds'}
            >
              {soundOn ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5 text-slate-400" />}
            </button>
            <span
              className="font-mono text-[10px] text-emerald-400/80 bg-emerald-500/10 px-1.5 py-0.5 rounded"
              title="Room Safety Code"
            >
              {keyFingerprint || '••••-••••'}
            </span>
          </div>

          {hasNewUnreadBelow && (
            <button
              type="button"
              onClick={() => {
                if (feedRef.current) {
                  feedRef.current.scrollTo({
                    top: privateChatProtection ? feedRef.current.scrollHeight : 0,
                    behavior: 'smooth',
                  });
                }
                setHasNewUnreadBelow(false);
              }}
              className="absolute bottom-20 left-1/2 -translate-x-1/2 z-30 px-3.5 py-1.5 rounded-full bg-sky-500 hover:bg-sky-600 text-white text-xs font-semibold shadow-lg"
            >
              ↓ New message
            </button>
          )}
        </div>
      )}

      {/* TAB 1: CHAT */}
      {activeTab === 'chat' && (
        <div className={`flex-1 flex overflow-hidden ${privateChatProtection ? 'flex-col-reverse' : 'flex-col'}`}>
            <div
              className={`shrink-0 px-2.5 pt-2.5 sm:p-3 pb-[max(0.625rem,env(safe-area-inset-bottom))] space-y-1.5 ${
                privateChatProtection
                  ? isLightChat
                    ? 'border-t border-slate-200 bg-white'
                    : 'border-t border-white/10 bg-[#0E121B]'
                  : 'border-b border-white/10 bg-white/[0.01]'
              }`}
            >
              {showCommandPicker && filteredCommands.length > 0 && (
                <div
                  className={`rounded-xl border overflow-hidden divide-y ${
                    isLightChat
                      ? 'bg-white border-slate-200 divide-slate-100 shadow-lg'
                      : 'bg-[#131926] border-white/10 divide-white/5 shadow-xl'
                  }`}
                >
                  {filteredCommands.map((item, idx) => (
                    <button
                      key={item.cmd}
                      type="button"
                      onClick={() => {
                        item.run();
                        setDraft('');
                        notifyTyping(false);
                        chatInputRef.current?.focus({ preventScroll: true });
                      }}
                      className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-xs transition-colors ${
                        idx === selectedCmdIdx
                          ? isLightChat
                            ? 'bg-sky-50 text-slate-900'
                            : 'bg-sky-500/15 text-white'
                          : isLightChat
                            ? 'hover:bg-slate-50 text-slate-900'
                            : 'hover:bg-white/5 text-white'
                      }`}
                    >
                      <span className="font-mono font-bold text-sky-500">{item.cmd}</span>
                      <span className={isLightChat ? 'text-slate-500' : 'text-slate-400'}>{item.desc}</span>
                    </button>
                  ))}
                </div>
              )}
              {recordingVoice && (
                <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs text-rose-500 font-semibold animate-pulse">
                  <span className="inline-flex items-center gap-1.5">
                    <Mic className="w-3.5 h-3.5" /> Recording voice note…
                  </span>
                  <button
                    type="button"
                    onClick={handleToggleVoiceRecord}
                    className="px-2 py-0.5 rounded-lg bg-rose-500 text-white text-[11px]"
                  >
                    Stop
                  </button>
                </div>
              )}
              {pendingVoice && (
                <div
                  className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border ${
                    isLightChat
                      ? 'bg-slate-100 border-slate-200 text-slate-800'
                      : 'bg-white/5 border-white/10 text-slate-100'
                  }`}
                >
                  <audio src={pendingVoice.dataUrl} controls className="h-8 flex-1 min-w-0" />
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic(10);
                      onSendMessage('', {
                        dataUrl: pendingVoice.dataUrl,
                        name: pendingVoice.name,
                        mediaType: 'voice',
                        viewOnce: viewOnceEnabled,
                      }, replyingTo ?? undefined);
                      setPendingVoice(null);
                      setReplyingTo(null);
                      scrollToLatest();
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-600 text-white text-xs font-semibold shrink-0"
                  >
                    Send
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingVoice(null)}
                    className="p-1.5 rounded-lg hover:bg-rose-500/15 text-rose-400 shrink-0"
                    title="Discard voice note"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              {replyingTo && (
                <div
                  className={`flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl text-xs ${
                    privateChatProtection
                      ? 'bg-slate-100 text-slate-700 border-l-2 border-sky-500'
                      : 'bg-white/5 text-slate-200 border-l-2 border-[#00E5FF]'
                  }`}
                >
                  <div className="min-w-0">
                    <span className="font-semibold">Replying to {replyingTo.senderName}: </span>
                    <span className="opacity-75 truncate">{replyingTo.textPreview}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyingTo(null)}
                    className="p-0.5 rounded hover:bg-black/10 shrink-0"
                    aria-label="Cancel reply"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              {pendingChatCount > 0 && (
                <div className="mb-1.5 px-3 py-1 rounded-xl bg-amber-500/15 border border-amber-500/30 text-[11px] font-medium text-amber-300">
                  Slow network — syncing {pendingChatCount} queued message{pendingChatCount === 1 ? '' : 's'}…
                </div>
              )}
              <form
                onSubmit={handleSubmit}
                className="flex items-center gap-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
              >
              <label
                className={`p-2.5 rounded-full cursor-pointer transition-colors shrink-0 ${
                  privateChatProtection
                    ? isLightChat
                      ? 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                      : 'bg-white/10 hover:bg-white/15 text-slate-200'
                    : 'p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300'
                }`}
                title="Take direct camera photo"
              >
                {privateChatProtection ? <Camera className="w-4 h-4" /> : <ImagePlus className="w-4 h-4" />}
                <input
                  type="file"
                  accept="image/*"
                  capture={privateChatProtection ? 'environment' : undefined}
                  className="hidden"
                  onChange={handleMediaUpload}
                />
              </label>

              {privateChatProtection && (
                <label
                  className={`p-2 rounded-full cursor-pointer transition-colors shrink-0 ${
                    isLightChat
                      ? 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                      : 'bg-white/10 hover:bg-white/15 text-slate-200'
                  }`}
                  title="Upload photo or video from gallery (≤ 6 MB)"
                >
                  <ImagePlus className="w-4 h-4" />
                  <input type="file" accept="image/*,video/*" className="hidden" onChange={handleMediaUpload} />
                </label>
              )}

              {privateChatProtection ? (
                <div
                  className={`flex-1 flex items-center rounded-full px-3.5 py-1.5 gap-2 min-w-0 ${
                    isLightChat ? 'bg-slate-100' : 'bg-white/10'
                  }`}
                >
                  <input
                    ref={chatInputRef}
                    type="text"
                    enterKeyHint="send"
                    value={draft}
                    onChange={(e) => {
                      setDraft(e.target.value);
                      notifyTyping(e.target.value.trim().length > 0);
                    }}
                    onKeyDown={(e) => {
                      if (showCommandPicker && filteredCommands.length > 0) {
                        if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          setSelectedCmdIdx((i) => (i + 1) % filteredCommands.length);
                          return;
                        }
                        if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          setSelectedCmdIdx((i) => (i - 1 + filteredCommands.length) % filteredCommands.length);
                          return;
                        }
                        if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                          e.preventDefault();
                          const chosen = filteredCommands[selectedCmdIdx] ?? filteredCommands[0];
                          chosen.run();
                          setDraft('');
                          notifyTyping(false);
                          return;
                        }
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          setDraft('');
                          return;
                        }
                      }
                      if (e.key === 'ArrowUp' && !draft && messages.length > 0) {
                        const latest = [...messages].reverse().find((msg) => msg.kind === 'chat');
                        if (latest) {
                          e.preventDefault();
                          setReplyingTo({
                            id: latest.id,
                            senderName: latest.senderId === myId ? 'You' : latest.senderName || 'Friend',
                            textPreview: latest.text || (latest.mediaType === 'voice' ? 'Voice note' : 'Media'),
                          });
                          return;
                        }
                      }
                      if (e.key === 'Escape' && replyingTo) {
                        e.preventDefault();
                        setReplyingTo(null);
                        return;
                      }
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        handleSubmit(e);
                      }
                    }}
                    disabled={(!settings.chatEnabled && !isHost) || !isOnline}
                    placeholder={
                      !isOnline
                        ? 'No internet — unable to send'
                        : !settings.chatEnabled && !isHost
                          ? 'Chat paused…'
                          : 'Chat'
                    }
                    maxLength={1000}
                    className={`flex-1 bg-transparent text-sm outline-none min-w-0 ${
                      isLightChat
                        ? 'text-slate-900 placeholder:text-slate-500'
                        : 'text-white placeholder:text-slate-400'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={handleToggleVoiceRecord}
                    className={`p-1 rounded-full transition-colors shrink-0 ${
                      recordingVoice ? 'text-rose-500 animate-pulse' : 'text-slate-500 hover:text-slate-800'
                    }`}
                    title={recordingVoice ? 'Stop & send voice note' : 'Record voice note'}
                  >
                    {recordingVoice ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  </button>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={handleToggleVoiceRecord}
                    className={`p-2 rounded-xl border transition-colors shrink-0 ${
                      recordingVoice
                        ? 'bg-rose-500/25 border-rose-400 text-rose-300 animate-pulse'
                        : 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-300'
                    }`}
                    title={recordingVoice ? 'Stop & send voice note' : 'Record voice note'}
                  >
                    {recordingVoice ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  </button>
                  <input
                    ref={chatInputRef}
                    type="text"
                    enterKeyHint="send"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (showCommandPicker && filteredCommands.length > 0) {
                        if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          setSelectedCmdIdx((i) => (i + 1) % filteredCommands.length);
                          return;
                        }
                        if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          setSelectedCmdIdx((i) => (i - 1 + filteredCommands.length) % filteredCommands.length);
                          return;
                        }
                        if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                          e.preventDefault();
                          const chosen = filteredCommands[selectedCmdIdx] ?? filteredCommands[0];
                          chosen.run();
                          setDraft('');
                          notifyTyping(false);
                          return;
                        }
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          setDraft('');
                          return;
                        }
                      }
                      if (e.key === 'ArrowUp' && !draft && messages.length > 0) {
                        const latest = [...messages].reverse().find((msg) => msg.kind === 'chat');
                        if (latest) {
                          e.preventDefault();
                          setReplyingTo({
                            id: latest.id,
                            senderName: latest.senderId === myId ? 'You' : latest.senderName || 'Friend',
                            textPreview: latest.text || (latest.mediaType === 'voice' ? 'Voice note' : 'Media'),
                          });
                          return;
                        }
                      }
                      if (e.key === 'Escape' && replyingTo) {
                        e.preventDefault();
                        setReplyingTo(null);
                        return;
                      }
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        handleSubmit(e);
                      }
                    }}
                    disabled={(!settings.chatEnabled && !isHost) || !isOnline}
                    placeholder={
                      !isOnline
                        ? 'No internet — unable to send…'
                        : !settings.chatEnabled && !isHost
                          ? 'Chat paused by host…'
                          : 'Message party or @12:30…'
                    }
                    maxLength={1000}
                    className="flex-1 bg-[#090B10] border border-white/10 focus:border-[#00E5FF]/60 disabled:opacity-50 rounded-xl px-3 py-2 text-xs sm:text-sm text-white placeholder:text-slate-500 outline-none transition-colors min-w-0"
                  />
                </>
              )}

              <button
                type="button"
                aria-pressed={viewOnceEnabled}
                onClick={() => {
                  triggerHaptic(8);
                  setViewOnceEnabled((v) => !v);
                }}
                className={`px-2.5 py-2 rounded-full text-[10px] font-bold transition-colors shrink-0 ${
                  viewOnceEnabled
                    ? privateChatProtection
                      ? 'bg-rose-500/20 text-rose-500 border border-rose-400/60'
                      : 'bg-emerald-500/20 border border-emerald-400/50 text-emerald-300'
                    : privateChatProtection
                      ? isLightChat
                        ? 'bg-slate-100 text-slate-500 border border-slate-200'
                        : 'bg-white/10 text-slate-400 border border-white/10'
                      : 'bg-white/5 border border-white/10 text-slate-400'
                }`}
                title={viewOnceEnabled ? 'View-Once ON (tap to turn OFF)' : 'View-Once OFF (tap to turn ON)'}
              >
                1×
              </button>

              <button
                type="submit"
                disabled={!draft.trim() || !isOnline}
                onMouseDown={(e) => e.preventDefault()}
                onTouchStart={(e) => {
                  if (draft.trim() && isOnline) {
                    e.preventDefault();
                    handleSubmit(e);
                  }
                }}
                className={`px-3 py-2 rounded-full text-xs font-semibold inline-flex items-center gap-1 transition-colors shrink-0 ${
                  privateChatProtection
                    ? 'bg-sky-500 hover:bg-sky-600 disabled:opacity-40 text-white'
                    : 'bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white rounded-xl'
                }`}
                aria-label="Send message"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            </form>

            {!compactMobile && !privateChatProtection && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                {QUICK_REACTIONS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => onSendMessage(emoji)}
                    className="px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-xs transition-colors shrink-0"
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            )}
              {mediaNotice && (
                <p className="text-[11px] text-amber-500 px-1">{mediaNotice}</p>
              )}
          </div>

          <div
            ref={feedRef}
            onScroll={handleFeedScroll}
            className={`relative flex-1 overflow-y-auto min-h-0 transition-all ${
              privateChatProtection ? 'px-3.5 pt-3.5 pb-8' : 'p-3.5 space-y-3'
            } ${
              privacyCurtain ? 'blur-xl opacity-10 pointer-events-none' : ''
            }`}
          >
            {isAloneInRoom && inviteUrl && onCopyInvite && (
              <div
                className={`p-3.5 rounded-2xl border space-y-2 ${
                  isLightChat
                    ? 'bg-slate-50 border-slate-200 text-slate-800'
                    : 'bg-white/[0.04] border-white/10 text-slate-100'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold">Waiting for someone to join…</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
                      <button
                        type="button"
                        onClick={() => {
                          navigator.share({ title: 'Join Private Chat', url: inviteUrl }).catch(() => {});
                        }}
                        className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1 transition-colors ${
                          isLightChat
                            ? 'bg-slate-200 hover:bg-slate-300 text-slate-800'
                            : 'bg-white/10 hover:bg-white/20 text-white'
                        }`}
                        title="Share via mobile apps"
                      >
                        <Share2 className="w-3.5 h-3.5" /> Share
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onCopyInvite}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                        copiedInvite
                          ? 'bg-emerald-500 text-white'
                          : 'bg-sky-500 hover:bg-sky-600 text-white'
                      }`}
                    >
                      {copiedInvite ? 'Copied!' : 'Copy Invite Link'}
                    </button>
                  </div>
                </div>
                <p
                  className={`text-[11px] font-mono truncate px-2.5 py-1.5 rounded-lg ${
                    isLightChat ? 'bg-white border border-slate-200 text-slate-600' : 'bg-black/30 text-slate-300'
                  }`}
                >
                  {inviteUrl}
                </p>
              </div>
            )}

            {messages.length === 0 && (
              <div className={`py-10 flex flex-col items-center justify-center text-center px-4 ${privateChatProtection ? 'text-slate-400' : 'text-slate-500'}`}>
                {privateChatProtection ? (
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    PRIVATE CHAT • MESSAGES DELETE WITHIN 24H
                  </p>
                ) : (
                  <>
                    <Lock className="w-6 h-6 mb-2 text-slate-600" />
                    <p className="text-xs font-medium text-slate-400">Private Party Chat</p>
                    <p className="text-[11px] mt-1">
                      Messages and images are encrypted before leaving your device.
                    </p>
                  </>
                )}
              </div>
            )}

            {(() => {
              const hiddenCount = Math.max(0, messages.length - visibleMsgCount);
              const windowedMessages = hiddenCount > 0 ? messages.slice(-visibleMsgCount) : messages;
              const orderedMessages = privateChatProtection ? windowedMessages : [...windowedMessages].reverse();
              const isMineFn = (item: DecryptedChatItem) =>
                item.senderId === myId || (Boolean(myUsername) && item.senderUsername === myUsername);
              const lastMyMsgId = [...windowedMessages].reverse().find((x) => x.kind !== 'system' && isMineFn(x))?.id;
              return (
                <>
                  {hiddenCount > 0 && (
                    <div className="flex justify-center pb-2">
                      <button
                        type="button"
                        onClick={() => setVisibleMsgCount((c) => c + 60)}
                        className="px-3 py-1 rounded-full bg-white/10 hover:bg-white/15 border border-white/10 text-[11px] font-medium text-slate-300"
                      >
                        Load older messages ({hiddenCount} more)
                      </button>
                    </div>
                  )}
                  {orderedMessages.map((m, idx, arr) => {
              if (m.kind === 'system') {
                return (
                  <div key={m.id} className="flex justify-center py-0.5">
                    <span
                      className={
                        privateChatProtection
                          ? 'text-[10px] font-semibold uppercase tracking-wider text-slate-400'
                          : 'text-[11px] text-slate-400 bg-white/5 px-2.5 py-0.5 rounded-full border border-white/5'
                      }
                    >
                      {m.text}
                    </span>
                  </div>
                );
              }

              const isMe = isMineFn(m);
              const prevMsg = idx > 0 ? arr[idx - 1] : null;
              const sameSenderAsPrev = Boolean(
                prevMsg &&
                  prevMsg.kind !== 'system' &&
                  (prevMsg.senderId === m.senderId ||
                    (Boolean(prevMsg.senderUsername) && prevMsg.senderUsername === m.senderUsername)),
              );
              const isGroupedWithPrev = Boolean(
                privateChatProtection &&
                  sameSenderAsPrev &&
                  prevMsg &&
                  m.timestamp - prevMsg.timestamp <= 60_000,
              );

              if (privateChatProtection) {
                const startReply = () => {
                  setReplyingTo({
                    id: m.id,
                    senderName: isMe ? 'You' : m.senderName || 'Friend',
                    textPreview:
                      m.text ||
                      (m.mediaType === 'voice'
                        ? 'Voice note'
                        : m.mediaType === 'video'
                          ? 'Video'
                          : 'Photo'),
                  });
                  chatInputRef.current?.focus({ preventScroll: true });
                };

                const canDelete = (isMe || isHost) && Boolean(onDeleteMessage);
                return (
                  <div
                    id={`msg-${m.id}`}
                    key={m.id}
                    onTouchStart={(e) => {
                      startLongPress(m, canDelete);
                      const touch = e.touches[0];
                      if (touch) swipeStartRef.current = { x: touch.clientX, y: touch.clientY };
                    }}
                    onTouchEnd={(e) => {
                      cancelLongPress();
                      const start = swipeStartRef.current;
                      const touch = e.changedTouches[0];
                      swipeStartRef.current = null;
                      if (start && touch) {
                        const dx = touch.clientX - start.x;
                        const dy = Math.abs(touch.clientY - start.y);
                        if (dx > 52 && dx > dy * 1.4) {
                          triggerHaptic(12);
                          startReply();
                        }
                      }
                    }}
                    onTouchMove={cancelLongPress}
                    onMouseDown={() => startLongPress(m, canDelete)}
                    onMouseUp={cancelLongPress}
                    onMouseLeave={cancelLongPress}
                    className={`group transition-colors ${
                      isGroupedWithPrev
                        ? 'mt-0 rounded-none'
                        : `${idx > 0 ? 'mt-3' : ''} space-y-0.5 rounded-xl`
                    } ${
                      highlightedMsgId === m.id ? (isLightChat ? 'bg-sky-50' : 'bg-sky-500/15') : ''
                    }`}
                  >
                    {!isGroupedWithPrev && (
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-[11px] font-bold uppercase tracking-wide ${
                            isMe ? 'text-rose-500' : 'text-sky-500'
                          }`}
                        >
                          {isMe ? 'ME' : m.senderName}
                        </span>
                        <span
                          className={`text-[10px] font-mono ${
                            isLightChat ? 'text-slate-400' : 'text-slate-500'
                          }`}
                        >
                          {TIME_FMT_24H.format(m.timestamp)}
                        </span>
                      </div>
                    )}
                    <div className="flex items-start justify-between gap-2">
                      <div
                        className={`flex-1 min-w-0 pl-2.5 py-[2px] border-l-2 space-y-1 text-[15px] leading-[1.25] ${
                          isLightChat ? 'text-slate-900' : 'text-slate-100'
                        } ${
                          isMe ? 'border-rose-500' : 'border-sky-500'
                        }`}
                      >
                      {m.replyTo && (
                        <button
                          type="button"
                          onClick={() => scrollToQuotedMessage(m.replyTo!.id)}
                          className={`w-full text-left px-2.5 py-1 rounded-lg border-l-2 text-xs transition-opacity hover:opacity-100 ${
                            isLightChat
                              ? 'bg-slate-100 border-slate-400 text-slate-600'
                              : 'bg-white/10 border-sky-400 text-slate-300'
                          }`}
                        >
                          <span className="font-semibold">{m.replyTo.senderName}: </span>
                          <span className="opacity-80">{m.replyTo.textPreview}</span>
                        </button>
                      )}
                      {m.viewOnce && (m.mediaType || m.imageName || m.mediaDataUrl || m.imageDataUrl) ? (
                        isMe ? (
                          <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-500/10 border border-rose-200 text-[12px] text-rose-600 font-medium">
                            <EyeOff className="w-3.5 h-3.5" />
                            Sent {m.mediaType === 'voice' ? 'Voice Note' : m.mediaType === 'video' ? 'Video' : 'Photo'} • Hidden
                          </div>
                        ) : m.viewOnceConsumed ? (
                          <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 text-[12px] text-slate-400 italic">
                            <EyeOff className="w-3.5 h-3.5" />
                            Opened • Wiped
                          </div>
                        ) : playingInlineVoiceId === m.id && m.mediaType === 'voice' && m.mediaDataUrl ? (
                          <VoiceNotePlayer
                            src={m.mediaDataUrl}
                            autoPlay
                            isMe={isMe}
                            isLight={isLightChat}
                            onEnded={() => {
                              setPlayingInlineVoiceId(null);
                              onConsumeViewOnce?.(m.id);
                            }}
                            onDone={() => {
                              setPlayingInlineVoiceId(null);
                              onConsumeViewOnce?.(m.id);
                            }}
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              if (m.mediaType === 'voice') {
                                setPlayingInlineVoiceId(m.id);
                              } else {
                                setActiveViewOnceMsg(m);
                              }
                            }}
                            className="w-full max-w-xs px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 shadow-sm hover:bg-slate-50 flex items-center justify-between gap-3 text-left"
                          >
                            <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800">
                              {m.mediaType === 'voice' ? (
                                <Play className="w-4 h-4 text-rose-500 fill-rose-500" />
                              ) : m.mediaType === 'video' ? (
                                <Video className="w-4 h-4 text-rose-500" />
                              ) : (
                                <Eye className="w-4 h-4 text-rose-500" />
                              )}
                              {m.viewCount === 1
                                ? m.mediaType === 'voice'
                                  ? 'Replay Audio (1 left)'
                                  : m.mediaType === 'video'
                                    ? 'Replay Video (1 left)'
                                    : 'Replay Snap (1 left)'
                                : m.mediaType === 'voice'
                                  ? 'Tap to Listen'
                                  : m.mediaType === 'video'
                                    ? 'Tap to Watch'
                                    : 'Tap to View'}
                            </span>
                            <span className="px-2 py-0.5 rounded-md bg-slate-100 text-[11px] font-bold text-slate-600">
                              {m.viewCount === 1 ? '1/2' : '2×'}
                            </span>
                          </button>
                        )
                      ) : (
                        <>
                          {(m.mediaType === 'image' || m.imageDataUrl) && (m.mediaDataUrl || m.imageDataUrl) && (
                            <img
                              src={m.mediaDataUrl || m.imageDataUrl}
                              alt={m.mediaName || m.imageName || 'Attachment'}
                              draggable={false}
                              className="max-h-56 rounded-xl object-contain bg-slate-100"
                            />
                          )}
                          {m.mediaType === 'voice' && m.mediaDataUrl && (
                            <VoiceNotePlayer
                              src={m.mediaDataUrl}
                              isMe={isMe}
                              isLight={isLightChat}
                            />
                          )}
                          {m.mediaType === 'video' && m.mediaDataUrl && (
                            <video
                              src={m.mediaDataUrl}
                              controls
                              controlsList="nodownload"
                              playsInline
                              className="max-h-56 rounded-xl bg-black"
                            />
                          )}
                        </>
                      )}
                      {m.text && <div className="break-words">{renderMessageText(m.id, m.text)}</div>}
                      {isMe && m.watchedBy && m.watchedBy.length > 0 && (
                        <div className="flex items-center gap-2 pt-0.5 text-[11px] text-rose-600 font-medium">
                          <span>👁️ Watched by {m.watchedBy.join(', ')} • Want to reply?</span>
                          <button
                            type="button"
                            onClick={startReply}
                            className="underline font-bold hover:text-rose-700"
                          >
                            Reply
                          </button>
                        </div>
                      )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 pt-1">
                        <button
                          type="button"
                          onClick={startReply}
                          className="opacity-70 hover:opacity-100 text-[10px] font-semibold text-slate-400 hover:text-slate-700"
                        >
                          Reply
                        </button>
                        {isMe && m.id === lastMyMsgId && (
                          <span
                            className={`text-[11px] font-semibold leading-none ${
                              m.seenBy && m.seenBy.length > 0 ? 'text-sky-500' : 'text-slate-400'
                            }`}
                            title={
                              m.seenBy && m.seenBy.length > 0
                                ? `Seen by ${m.seenBy.join(', ')}`
                                : 'Sent'
                            }
                          >
                            {m.seenBy && m.seenBy.length > 0 ? '✓✓' : '✓'}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              }

              return (
                <div key={m.id} className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                  <div className="flex items-center gap-1.5 mb-1 px-1">
                    <span className="text-[11px] font-medium text-slate-300">
                      {isMe ? 'You' : m.senderName}
                    </span>
                    <span className="text-[10px] text-slate-500">
                      {new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                  <div
                    className={`max-w-[85%] px-3 py-2 rounded-2xl text-sm break-words leading-relaxed space-y-1.5 ${
                      isMe
                        ? 'bg-indigo-600 text-white rounded-br-sm'
                        : 'bg-white/[0.07] text-slate-100 border border-white/10 rounded-bl-sm'
                    }`}
                  >
                    {m.replyTo && (
                      <div className="px-2 py-1 rounded-lg bg-black/25 border-l-2 border-[#00E5FF] text-[11px] text-slate-200">
                        <span className="font-semibold">{m.replyTo.senderName}: </span>
                        <span className="opacity-80">{m.replyTo.textPreview}</span>
                      </div>
                    )}
                    {m.viewOnce && (m.mediaType || m.imageName || m.mediaDataUrl || m.imageDataUrl) ? (
                      isMe ? (
                        <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-black/25 border border-white/15 text-[11px] text-slate-200">
                          <EyeOff className="w-3.5 h-3.5" />
                          Sent {m.mediaType === 'voice' ? 'Voice Note' : m.mediaType === 'video' ? 'Video' : 'Photo'} • Hidden
                        </div>
                      ) : m.viewOnceConsumed ? (
                        <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-black/30 border border-white/10 text-[11px] text-slate-400 italic">
                          <EyeOff className="w-3.5 h-3.5" />
                          Opened • Wiped
                        </div>
                      ) : playingInlineVoiceId === m.id && m.mediaType === 'voice' && m.mediaDataUrl ? (
                        <div className="p-1.5 rounded-xl bg-black/30 border border-white/15 flex items-center gap-2 max-w-xs">
                          <audio
                            src={m.mediaDataUrl}
                            controls
                            autoPlay
                            controlsList="nodownload"
                            onEnded={() => {
                              setPlayingInlineVoiceId(null);
                              onConsumeViewOnce?.(m.id);
                            }}
                            className="h-8 flex-1 min-w-0"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              setPlayingInlineVoiceId(null);
                              onConsumeViewOnce?.(m.id);
                            }}
                            className="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-white shrink-0"
                          >
                            Done
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            if (m.mediaType === 'voice') {
                              setPlayingInlineVoiceId(m.id);
                            } else {
                              setActiveViewOnceMsg(m);
                            }
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-xs font-semibold text-emerald-200"
                        >
                          {m.mediaType === 'voice' ? (
                            <Mic className="w-3.5 h-3.5" />
                          ) : m.mediaType === 'video' ? (
                            <Video className="w-3.5 h-3.5" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                          Tap to{' '}
                          {m.mediaType === 'voice'
                            ? 'Listen Once'
                            : m.mediaType === 'video'
                              ? 'Watch Once'
                              : 'View Once'}
                        </button>
                      )
                    ) : (
                      <>
                        {(m.mediaType === 'image' || m.imageDataUrl) && (m.mediaDataUrl || m.imageDataUrl) && (
                          <img
                            src={m.mediaDataUrl || m.imageDataUrl}
                            alt={m.mediaName || m.imageName || 'Encrypted attachment'}
                            draggable={false}
                            className="max-h-48 rounded-lg object-contain bg-black/30"
                          />
                        )}
                        {m.mediaType === 'voice' && m.mediaDataUrl && (
                          <audio src={m.mediaDataUrl} controls controlsList="nodownload" className="h-9 max-w-[230px]" />
                        )}
                        {m.mediaType === 'video' && m.mediaDataUrl && (
                          <video
                            src={m.mediaDataUrl}
                            controls
                            controlsList="nodownload"
                            playsInline
                            className="max-h-52 rounded-lg bg-black"
                          />
                        )}
                      </>
                    )}
                    {m.text && <div>{renderMessageText(m.id, m.text)}</div>}
                  </div>
                </div>
              );
            })}
                </>
              );
            })()}
          </div>

          {hasNewUnreadBelow && (
            <button
              type="button"
              onClick={() => {
                if (feedRef.current) {
                  feedRef.current.scrollTo({
                    top: privateChatProtection ? feedRef.current.scrollHeight : 0,
                    behavior: 'smooth',
                  });
                }
                setHasNewUnreadBelow(false);
              }}
              className="absolute bottom-20 left-1/2 -translate-x-1/2 z-30 px-3.5 py-1.5 rounded-full bg-sky-500 hover:bg-sky-600 text-white text-xs font-semibold shadow-lg"
            >
              ↓ New message
            </button>
          )}
        </div>
      )}

      {/* TAB 2: WATCH QUEUE */}
      {activeTab === 'queue' && (
        <div className="flex-1 flex flex-col overflow-hidden">
          {playbackState && (
            <div className="p-3 border-b border-white/10 bg-white/[0.03] space-y-2.5 shrink-0">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#00E5FF]">
                    {playbackState.sourceType === 'none'
                      ? 'Ready to Play'
                      : playbackState.isPlaying
                        ? 'Now Playing'
                        : 'Paused'}
                  </p>
                  <p className="text-xs font-semibold text-white truncate">
                    {playbackState.sourceType === 'none' ? 'No media loaded' : playbackState.sourceTitle}
                  </p>
                </div>
                {playbackState.sourceType !== 'none' && (
                  <span className="text-[10px] font-mono text-slate-400 shrink-0">
                    {Math.floor(mediaProgress.cur / 60)}:
                    {String(Math.floor(mediaProgress.cur % 60)).padStart(2, '0')}
                    {mediaProgress.dur > 0
                      ? ` / ${Math.floor(mediaProgress.dur / 60)}:${String(Math.floor(mediaProgress.dur % 60)).padStart(2, '0')}`
                      : ''}
                  </span>
                )}
              </div>

              {playbackState.sourceType !== 'none' && mediaProgress.dur > 0 && onSeekTo && (
                <input
                  type="range"
                  min={0}
                  max={Math.max(1, Math.floor(mediaProgress.dur))}
                  value={Math.min(mediaProgress.dur, Math.floor(mediaProgress.cur))}
                  disabled={!canControl}
                  onChange={(e) => onSeekTo(Number(e.target.value))}
                  className="w-full h-1 accent-[#00E5FF] cursor-pointer disabled:opacity-50"
                />
              )}

              {/* Primary Transport Controls */}
              <div className="flex items-center justify-center gap-1.5">
                <button
                  type="button"
                  disabled={!canControl || queue.length <= 1}
                  onClick={() => onPrevTrack?.()}
                  className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 disabled:opacity-35"
                  title="Previous Track"
                >
                  <SkipBack className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={!canControl || playbackState.sourceType === 'none'}
                  onClick={() => onSeekBy?.(-10)}
                  className="px-2.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-semibold text-slate-200 inline-flex items-center gap-1 disabled:opacity-35"
                  title="Rewind 10s"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  10s
                </button>
                <button
                  type="button"
                  disabled={!canControl || playbackState.sourceType === 'none'}
                  onClick={() => onTogglePlayPause?.()}
                  className="px-4 py-2 rounded-xl syncwave-cyan-btn disabled:opacity-35 text-xs font-bold inline-flex items-center gap-1.5"
                  title={playbackState.isPlaying ? 'Pause' : 'Play'}
                >
                  {playbackState.isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  {playbackState.isPlaying ? 'Pause' : 'Play'}
                </button>
                <button
                  type="button"
                  disabled={!canControl || playbackState.sourceType === 'none'}
                  onClick={() => onSeekBy?.(10)}
                  className="px-2.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-semibold text-slate-200 inline-flex items-center gap-1 disabled:opacity-35"
                  title="Forward 10s"
                >
                  10s
                  <RotateCw className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={!canControl || queue.length <= 1}
                  onClick={() => onNextTrack?.()}
                  className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 disabled:opacity-35"
                  title="Next Track"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Utility Controls: Sync, PiP, Music Mode, Shuffle, Repeat, Auto */}
              <div className="flex flex-wrap items-center justify-center gap-1.5">
                {onForceResync && (
                  <button
                    type="button"
                    disabled={playbackState.sourceType === 'none'}
                    onClick={onForceResync}
                    className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-medium text-slate-200 inline-flex items-center gap-1 disabled:opacity-35"
                    title="Force Sync Now"
                  >
                    <RefreshCw className="w-3 h-3 text-[#00E5FF]" />
                    Sync
                  </button>
                )}
                {onTogglePip && (
                  <button
                    type="button"
                    disabled={playbackState.sourceType === 'none'}
                    onClick={onTogglePip}
                    className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-medium text-slate-200 inline-flex items-center gap-1 disabled:opacity-35"
                    title="Picture-in-Picture"
                  >
                    <PictureInPicture2 className="w-3 h-3" />
                    PiP
                  </button>
                )}
                {onToggleAudioMode && (
                  <button
                    type="button"
                    onClick={onToggleAudioMode}
                    className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 ${
                      audioMode
                        ? 'bg-[#00E5FF]/20 border-[#00E5FF]/50 text-[#00E5FF]'
                        : 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-200'
                    }`}
                    title="Music / Audio Mode"
                  >
                    <Headphones className="w-3 h-3" />
                    Music
                  </button>
                )}
                {onToggleShuffle && (
                  <button
                    type="button"
                    disabled={!canControl}
                    onClick={onToggleShuffle}
                    className={`px-2 py-1.5 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-35 ${
                      shuffleMode
                        ? 'bg-[#00E5FF]/20 border-[#00E5FF]/50 text-[#00E5FF]'
                        : 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-300'
                    }`}
                    title="Shuffle Queue"
                  >
                    <Shuffle className="w-3 h-3" />
                  </button>
                )}
                {onCycleRepeat && (
                  <button
                    type="button"
                    disabled={!canControl}
                    onClick={onCycleRepeat}
                    className={`px-2 py-1.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 disabled:opacity-35 ${
                      repeatMode !== 'off'
                        ? 'bg-[#00E5FF]/20 border-[#00E5FF]/50 text-[#00E5FF]'
                        : 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-300'
                    }`}
                    title={`Repeat: ${repeatMode}`}
                  >
                    <Repeat className="w-3 h-3" />
                    {repeatMode === 'one' ? '1' : repeatMode === 'all' ? 'All' : ''}
                  </button>
                )}
                {onToggleAutoPlayNext && (
                  <button
                    type="button"
                    disabled={!canControl}
                    onClick={onToggleAutoPlayNext}
                    className={`px-2 py-1.5 rounded-lg border text-[11px] font-semibold disabled:opacity-35 ${
                      autoPlayNext
                        ? 'bg-[#00E5FF]/20 border-[#00E5FF]/50 text-[#00E5FF]'
                        : 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-300'
                    }`}
                    title={autoPlayNext ? 'Auto-Play Next: ON' : 'Auto-Play Next: OFF'}
                  >
                    Auto
                  </button>
                )}
              </div>
            </div>
          )}
          {canControl && (
            <form onSubmit={handleQueueAdd} className="p-3 border-b border-white/10 space-y-2">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={queueUrlInput}
                  onChange={(e) => {
                    setQueueUrlInput(e.target.value);
                    setQueueError(null);
                    setPendingPlaylistChoice(null);
                  }}
                  placeholder="Queue YouTube video/playlist, Drive, or MP4…"
                  className="flex-1 bg-[#090B10] border border-white/10 focus:border-indigo-500/60 rounded-xl px-3 py-2 text-xs text-white placeholder:text-slate-500 outline-none min-w-0"
                />
                <button
                  type="submit"
                  disabled={!queueUrlInput.trim() || importingPlaylist}
                  className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs font-medium inline-flex items-center gap-1 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" /> {importingPlaylist ? 'Importing…' : 'Add'}
                </button>
              </div>
              {pendingPlaylistChoice && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <span className="text-[11px] text-slate-300">Playlist detected:</span>
                  <button
                    type="button"
                    disabled={importingPlaylist}
                    onClick={() => void importYouTubePlaylist(pendingPlaylistChoice.listId)}
                    className="px-2.5 py-1 rounded-lg bg-[#00E5FF]/20 hover:bg-[#00E5FF]/30 border border-[#00E5FF]/40 text-[11px] font-semibold text-[#00E5FF]"
                  >
                    Import Full Playlist
                  </button>
                  <button
                    type="button"
                    disabled={importingPlaylist}
                    onClick={() => void addSingleParsedMedia(pendingPlaylistChoice.rawUrl)}
                    className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-[11px] font-semibold text-slate-200"
                  >
                    Add This Video
                  </button>
                </div>
              )}
              {playlistFeedback && <p className="text-[11px] text-emerald-400">{playlistFeedback}</p>}
              {queueError && <p className="text-[11px] text-rose-400">{queueError}</p>}
            </form>
          )}

          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {queue.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500">
                <ListVideo className="w-7 h-7 mx-auto mb-2 text-slate-600" />
                Queue is empty. Add videos to auto-play next!
              </div>
            ) : (
              queue.map((item, idx) => {
                const isPlayingNow = Boolean(currentSourceUrl && item.sourceUrl === currentSourceUrl);
                return (
                  <div
                    key={item.id}
                    className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 ${
                      isPlayingNow
                        ? 'bg-[#00E5FF]/10 border-[#00E5FF]/40'
                        : 'bg-white/[0.03] border-white/10'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[10px] font-mono text-slate-500">#{idx + 1}</span>
                        <span className="text-xs font-medium text-white truncate">{item.sourceTitle}</span>
                        {isPlayingNow && (
                          <span className="px-1.5 py-0.5 rounded-md bg-[#00E5FF]/20 text-[#00E5FF] text-[9px] font-bold uppercase shrink-0">
                            Playing
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-slate-400 mt-0.5">
                        {item.sourceType.toUpperCase()} • Added by {item.addedBy}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {onVoteQueueItem && (
                        <button
                          type="button"
                          onClick={() => onVoteQueueItem(item.id)}
                          className={`px-2 py-1 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 transition-colors ${
                            item.votes?.includes(myId)
                              ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-300'
                              : 'bg-white/5 border-white/10 text-slate-300 hover:bg-white/10'
                          }`}
                          title="Vote to play next"
                        >
                          👍 {item.votes?.length ?? 0}
                        </button>
                      )}
                      {canControl && (
                        <>
                          {onReorderQueueItem && (
                            <>
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => onReorderQueueItem(item.id, 'up')}
                                className="p-1 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 disabled:opacity-30"
                                title="Move up"
                              >
                                <ArrowUp className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === queue.length - 1}
                                onClick={() => onReorderQueueItem(item.id, 'down')}
                                className="p-1 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 disabled:opacity-30"
                                title="Move down"
                              >
                                <ArrowDown className="w-3 h-3" />
                              </button>
                              {!isPlayingNow && (
                                <button
                                  type="button"
                                  onClick={() => onReorderQueueItem(item.id, 'next')}
                                  className="p-1 rounded-lg bg-white/5 hover:bg-white/10 text-[#00E5FF]"
                                  title="Play Next"
                                >
                                  <ListPlus className="w-3 h-3" />
                                </button>
                              )}
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => onPlayQueueItem(item.id)}
                            className="p-1.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/30 text-indigo-300"
                            title="Play now"
                          >
                            <Play className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveQueueItem(item.id)}
                            className="p-1.5 rounded-lg hover:bg-rose-500/15 text-slate-400 hover:text-rose-300"
                            title="Remove from queue"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {hasNewUnreadBelow && (
            <button
              type="button"
              onClick={() => {
                if (feedRef.current) {
                  feedRef.current.scrollTo({
                    top: privateChatProtection ? feedRef.current.scrollHeight : 0,
                    behavior: 'smooth',
                  });
                }
                setHasNewUnreadBelow(false);
              }}
              className="absolute bottom-20 left-1/2 -translate-x-1/2 z-30 px-3.5 py-1.5 rounded-full bg-sky-500 hover:bg-sky-600 text-white text-xs font-semibold shadow-lg"
            >
              ↓ New message
            </button>
          )}
        </div>
      )}

      {/* TAB 3: VIEWERS, VOICE & HOST SETTINGS */}
      {activeTab === 'people' && (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
          {/* Voice Chat & Ready Check Quick Bar */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onToggleReady(!amReady)}
              className={`py-2 px-3 rounded-xl border text-xs font-medium flex items-center justify-center gap-1.5 transition-colors ${
                amReady
                  ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-200'
                  : 'bg-white/5 border-white/10 text-slate-300 hover:bg-white/10'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              {amReady ? 'Ready!' : "I'm Ready"}
            </button>

            <div className="flex gap-1">
              <button
                type="button"
                onClick={onToggleVoice}
                className={`flex-1 py-2 px-2 rounded-xl border text-xs font-medium flex items-center justify-center gap-1 transition-colors ${
                  voiceJoined
                    ? 'bg-rose-500/20 border-rose-500/40 text-rose-200'
                    : 'bg-indigo-500/15 border-indigo-500/30 text-indigo-200 hover:bg-indigo-500/25'
                }`}
              >
                {voiceJoined ? <PhoneOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                {voiceJoined ? 'Leave' : 'Voice'}
              </button>
              {voiceJoined && (
                <>
                  <button
                    type="button"
                    onClick={onToggleMute}
                    className={`px-2.5 rounded-xl border text-xs transition-colors ${
                      voiceMuted
                        ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                        : 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                    }`}
                    title={voiceMuted ? 'Unmute mic' : 'Mute mic'}
                  >
                    {voiceMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                  </button>
                  {onTogglePrivateVoice && (
                    <button
                      type="button"
                      onClick={onTogglePrivateVoice}
                      className={`px-2.5 rounded-xl border text-xs transition-colors ${
                        privateVoiceMode
                          ? 'bg-[#00E5FF]/20 border-[#00E5FF]/45 text-[#00E5FF]'
                          : 'bg-white/5 border-white/10 text-slate-300 hover:bg-white/10'
                      }`}
                      title={
                        privateVoiceMode
                          ? 'Private Call (Earpiece / Low Volume) — Tap for Speaker'
                          : 'Loudspeaker — Tap for Private Phone Call'
                      }
                    >
                      {privateVoiceMode ? (
                        <PhoneCall className="w-3.5 h-3.5" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          {voiceJoined && voiceStatus !== 'off' && (
            <div className="px-3 py-1.5 rounded-xl bg-white/[0.04] border border-white/10 flex items-center justify-between text-[11px]">
              <span className="text-slate-300">
                Voice:{' '}
                <strong
                  className={
                    voiceStatus === 'connected'
                      ? 'text-emerald-400'
                      : voiceStatus === 'blocked'
                        ? 'text-amber-300'
                        : 'text-sky-300'
                  }
                >
                  {voiceStatus === 'connected'
                    ? 'Connected'
                    : voiceStatus === 'blocked'
                      ? 'Audio blocked by browser'
                      : 'Connecting…'}
                </strong>
              </span>
              {voiceStatus === 'blocked' && onUnlockVoiceAudio && (
                <button
                  type="button"
                  onClick={onUnlockVoiceAudio}
                  className="px-2 py-0.5 rounded-lg bg-[#00E5FF]/20 text-[#00E5FF] font-semibold"
                >
                  Enable Audio
                </button>
              )}
            </div>
          )}

          {/* Host Controls */}
          {isHost && (
            <div className="p-3 rounded-xl bg-white/[0.03] border border-white/10 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Host Controls
                </span>
                <button
                  type="button"
                  onClick={onResetReady}
                  className="text-[11px] text-indigo-400 hover:text-indigo-300 inline-flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" /> Reset Ready
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ hostOnlyControls: !settings.hostOnlyControls })}
                  className={`py-1.5 px-2.5 rounded-lg border text-[11px] font-medium flex items-center justify-center gap-1.5 ${
                    settings.hostOnlyControls
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                      : 'bg-white/5 text-slate-300 border-white/10'
                  }`}
                >
                  {settings.hostOnlyControls ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                  {settings.hostOnlyControls ? 'Controls Locked' : 'Open Controls'}
                </button>

                <button
                  type="button"
                  onClick={() => onUpdateSettings({ roomLocked: !settings.roomLocked })}
                  className={`py-1.5 px-2.5 rounded-lg border text-[11px] font-medium flex items-center justify-center gap-1.5 ${
                    settings.roomLocked
                      ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                      : 'bg-white/5 text-slate-300 border-white/10'
                  }`}
                >
                  <Lock className="w-3 h-3" />
                  {settings.roomLocked ? 'Room Locked' : 'Room Open'}
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <label className="flex flex-col gap-1 text-slate-400">
                  Disappearing Chat
                  <select
                    value={settings.burnAfterMs ?? ''}
                    onChange={(e) =>
                      onUpdateSettings({
                        burnAfterMs: e.target.value ? Number(e.target.value) : null,
                      })
                    }
                    className="bg-[#090B10] border border-white/10 rounded-lg px-2 py-1 text-white outline-none"
                  >
                    <option value="">Off</option>
                    <option value={60_000}>1 minute</option>
                    <option value={300_000}>5 minutes</option>
                  </select>
                </label>

                <div className="flex flex-col gap-1 text-slate-400">
                  <span>Max Viewers</span>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={1}
                      value={settings.maxViewers ?? ''}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (!raw) {
                          onUpdateSettings({ maxViewers: null });
                        } else {
                          const parsed = parseInt(raw, 10);
                          if (!Number.isNaN(parsed) && parsed >= 1) {
                            onUpdateSettings({ maxViewers: parsed });
                          }
                        }
                      }}
                      placeholder="∞"
                      className="w-16 bg-[#090B10] border border-white/10 rounded-lg px-2 py-1 text-white outline-none"
                    />
                    {[6, 10, 25].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => onUpdateSettings({ maxViewers: n })}
                        className={`px-1.5 py-1 rounded border text-[10px] ${
                          settings.maxViewers === n
                            ? 'bg-[#00E5FF]/20 border-[#00E5FF]/40 text-[#00E5FF]'
                            : 'bg-[#090B10] border-white/10 text-slate-300'
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Participant List */}
          <div className="space-y-2">
            {participants.map((p) => (
              <div
                key={p.id}
                className={`p-2.5 rounded-xl bg-white/[0.03] border flex items-center justify-between gap-2 transition-colors ${
                  speakingPeerIds?.has(p.id)
                    ? 'border-emerald-400/70 ring-1 ring-emerald-400/40'
                    : 'border-white/5'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-medium text-white truncate">
                      {p.displayName} {p.id === myId ? '(You)' : ''}
                    </span>
                    {p.isHost && <Crown className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
                    {p.isReady && (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    )}
                    {p.voiceActive && (
                      <span className="text-[10px] text-sky-300">
                        {p.isMuted ? '🔇' : '🎙️'}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 mt-1">
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded border capitalize ${syncBadgeColor(
                        p.syncStatus,
                      )}`}
                    >
                      {p.syncStatus}
                    </span>
                    {p.rttMs !== null && (
                      <span className="text-[10px] font-mono text-slate-400">{p.rttMs} ms</span>
                    )}
                    {p.localFileMatch && (
                      <span className="text-[10px] font-mono text-emerald-400 truncate max-w-[110px]">
                        {p.localFileMatch}
                      </span>
                    )}
                  </div>
                </div>

                {isHost && p.id !== myId && (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onTransferHost(p.id)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-amber-300 hover:bg-amber-500/10 transition-colors"
                      title="Make Host"
                    >
                      <UserCheck className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onKickPeer(p.id)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                      title="Remove from room"
                    >
                      <UserX className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>

          {hasNewUnreadBelow && (
            <button
              type="button"
              onClick={() => {
                if (feedRef.current) {
                  feedRef.current.scrollTo({
                    top: privateChatProtection ? feedRef.current.scrollHeight : 0,
                    behavior: 'smooth',
                  });
                }
                setHasNewUnreadBelow(false);
              }}
              className="absolute bottom-20 left-1/2 -translate-x-1/2 z-30 px-3.5 py-1.5 rounded-full bg-sky-500 hover:bg-sky-600 text-white text-xs font-semibold shadow-lg"
            >
              ↓ New message
            </button>
          )}
        </div>
      )}

      {/* Privacy Curtain when app loses focus / enters app switcher */}
      {privacyCurtain && (
        <div className="absolute inset-0 z-40 bg-[#080C16]/95 backdrop-blur-2xl flex flex-col items-center justify-center p-6 text-center select-none">
          <Lock className="w-8 h-8 text-emerald-400 mb-2" />
          <p className="text-sm font-semibold text-white">Private Chat Protected</p>
          <p className="text-xs text-slate-400 mt-1">Return to window to view encrypted messages.</p>
        </div>
      )}

      {/* Long-Press Delete Confirmation Modal */}
      {pendingDeleteMsg && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm syncwave-card rounded-3xl p-6 space-y-5 border border-[#00E5FF]/35 shadow-2xl animate-modal-pop">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3.5">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#7C3AED] to-[#0284C7] flex items-center justify-center text-white shadow-md shrink-0">
                  <Trash2 className="w-5 h-5" />
                </div>
                <div>
                  <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-[#00E5FF]">
                    Chat Action
                  </span>
                  <h4 className="text-base font-extrabold text-white leading-tight mt-0.5">
                    Delete Message?
                  </h4>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPendingDeleteMsg(null)}
                className="p-1.5 rounded-full hover:bg-white/10 text-slate-400 hover:text-white"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              This will remove the message for everyone in the chat.
            </p>
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => {
                  onDeleteMessage?.(pendingDeleteMsg.id);
                  setPendingDeleteMsg(null);
                }}
                className="flex-1 py-3 rounded-2xl bg-rose-500/25 hover:bg-rose-500/35 border border-rose-500/40 text-rose-200 text-xs font-bold"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={() => setPendingDeleteMsg(null)}
                className="px-4 py-3 rounded-2xl bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300"
              >
                Cancel
              </button>
            </div>
          </div>

          {hasNewUnreadBelow && (
            <button
              type="button"
              onClick={() => {
                if (feedRef.current) {
                  feedRef.current.scrollTo({
                    top: privateChatProtection ? feedRef.current.scrollHeight : 0,
                    behavior: 'smooth',
                  });
                }
                setHasNewUnreadBelow(false);
              }}
              className="absolute bottom-20 left-1/2 -translate-x-1/2 z-30 px-3.5 py-1.5 rounded-full bg-sky-500 hover:bg-sky-600 text-white text-xs font-semibold shadow-lg"
            >
              ↓ New message
            </button>
          )}
        </div>
      )}

      {/* Protected View-Once Media Modal */}
      {activeViewOnceMsg && (
        <div
          onContextMenu={(e) => e.preventDefault()}
          className="fixed inset-0 z-50 bg-black/95 backdrop-blur-xl flex flex-col items-center justify-center p-4 select-none"
        >
          <div className="w-full max-w-lg flex items-center justify-between mb-3">
            <span className="text-xs font-semibold text-emerald-300 inline-flex items-center gap-1.5">
              <Eye className="w-4 h-4" /> View-Once • Auto-wipes on close
            </span>
            <button
              type="button"
              onClick={() => {
                onConsumeViewOnce?.(activeViewOnceMsg.id);
                setActiveViewOnceMsg(null);
              }}
              className="px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              aria-label="Close and wipe"
            >
              <X className="w-4 h-4" /> Close
            </button>
          </div>

          <div className="relative w-full max-w-lg rounded-2xl overflow-hidden bg-[#0E121B] border border-white/15 flex items-center justify-center p-3">
            {activeViewOnceMsg.mediaType === 'voice' && activeViewOnceMsg.mediaDataUrl ? (
              <audio
                src={activeViewOnceMsg.mediaDataUrl}
                controls
                autoPlay
                controlsList="nodownload"
                onEnded={() => {
                  onConsumeViewOnce?.(activeViewOnceMsg.id);
                  setActiveViewOnceMsg(null);
                }}
                className="w-full"
              />
            ) : activeViewOnceMsg.mediaType === 'video' && activeViewOnceMsg.mediaDataUrl ? (
              <video
                src={activeViewOnceMsg.mediaDataUrl}
                controls
                autoPlay
                playsInline
                controlsList="nodownload"
                onEnded={() => {
                  onConsumeViewOnce?.(activeViewOnceMsg.id);
                  setActiveViewOnceMsg(null);
                }}
                className="max-h-[70vh] w-full rounded-xl bg-black"
              />
            ) : (
              <img
                src={activeViewOnceMsg.mediaDataUrl || activeViewOnceMsg.imageDataUrl}
                alt="View-once media"
                draggable={false}
                className="max-h-[70vh] w-auto object-contain rounded-xl pointer-events-none"
              />
            )}

            {/* Diagonal viewer watermark deterrent */}
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-15 -rotate-24 overflow-hidden">
              <span className="text-xl font-bold tracking-widest text-white whitespace-nowrap">
                {myDisplayName} • PRIVATE • {myDisplayName}
              </span>
            </div>
          </div>

          {hasNewUnreadBelow && (
            <button
              type="button"
              onClick={() => {
                if (feedRef.current) {
                  feedRef.current.scrollTo({
                    top: privateChatProtection ? feedRef.current.scrollHeight : 0,
                    behavior: 'smooth',
                  });
                }
                setHasNewUnreadBelow(false);
              }}
              className="absolute bottom-20 left-1/2 -translate-x-1/2 z-30 px-3.5 py-1.5 rounded-full bg-sky-500 hover:bg-sky-600 text-white text-xs font-semibold shadow-lg"
            >
              ↓ New message
            </button>
          )}
        </div>
      )}
    </aside>
  );
});
