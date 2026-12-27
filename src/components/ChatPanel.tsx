import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Crown,
  ImagePlus,
  ListVideo,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  PhoneOff,
  Play,
  Plus,
  RotateCcw,
  Send,
  ShieldCheck,
  Trash2,
  Unlock,
  UserCheck,
  UserX,
  Users,
  Volume2,
  VolumeX,
  PhoneCall,
} from 'lucide-react';
import type {
  ParticipantInfo,
  QueueItem,
  RoomSettingsPayload,
} from '../../shared/protocol.ts';
import { parseMediaUrl } from '../lib/mediaUtils.ts';
import { isChatSoundEnabled, setChatSoundEnabled } from '../lib/soundUtils.ts';
import { compressImageToDataUrl } from '../lib/subtitleUtils.ts';

export interface DecryptedChatItem {
  id: string;
  kind: 'chat' | 'system';
  senderId?: string;
  senderName?: string;
  text: string;
  imageDataUrl?: string;
  imageName?: string;
  timestamp: number;
  verifiedE2ee?: boolean;
}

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
  onActiveTabChange?: (tab: 'chat' | 'queue' | 'people') => void;
  onUnlockVoiceAudio?: () => void;
  onTogglePrivateVoice?: () => void;
  onSendMessage: (text: string, image?: { dataUrl: string; name: string }) => void;
  onJumpToTimestamp: (seconds: number) => void;
  onUpdateSettings: (patch: Partial<RoomSettingsPayload>) => void;
  onToggleReady: (ready: boolean) => void;
  onResetReady: () => void;
  onTransferHost: (targetId: string) => void;
  onKickPeer: (targetId: string) => void;
  onAddQueueItem: (item: Omit<QueueItem, 'id' | 'addedBy'>) => void;
  onRemoveQueueItem: (itemId: string) => void;
  onPlayQueueItem: (itemId: string) => void;
  onToggleVoice: () => void;
  onToggleMute: () => void;
}

const QUICK_REACTIONS = ['🍿', '😂', '😮', '❤️', '🚀', '🔥', '👍'];

function parseTimestampToken(token: string): number | null {
  const m = token.match(/^@?(?:(\d+):)?(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = m[1] ? Number(m[1]) : 0;
  const min = Number(m[2]);
  const sec = Number(m[3]);
  if (min >= 60 || sec >= 60) return null;
  return h * 3600 + min * 60 + sec;
}

export const ChatPanel: React.FC<ChatPanelProps> = ({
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
  onActiveTabChange,
  onUnlockVoiceAudio,
  onTogglePrivateVoice,
  onSendMessage,
  onJumpToTimestamp,
  onUpdateSettings,
  onToggleReady,
  onResetReady,
  onTransferHost,
  onKickPeer,
  onAddQueueItem,
  onRemoveQueueItem,
  onPlayQueueItem,
  onToggleVoice,
  onToggleMute,
}) => {
  const [activeTab, setActiveTab] = useState<'chat' | 'queue' | 'people'>('chat');
  const [draft, setDraft] = useState('');
  const [queueUrlInput, setQueueUrlInput] = useState('');
  const [queueError, setQueueError] = useState<string | null>(null);
  const chatInputRef = useRef<HTMLInputElement | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);

  const me = participants.find((p) => p.id === myId);
  const amReady = me?.isReady ?? false;

  useEffect(() => {
    if (activeTab === 'chat' && feedRef.current) {
      feedRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [messages.length, activeTab, compactMobile]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed) return;
    onSendMessage(trimmed);
    setDraft('');
    chatInputRef.current?.focus({ preventScroll: true });
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await compressImageToDataUrl(file);
      onSendMessage(draft.trim() || '', { dataUrl, name: file.name });
      setDraft('');
    } catch {
      // ignore invalid image
    }
  };

  const handleQueueAdd = (e: React.FormEvent) => {
    e.preventDefault();
    setQueueError(null);
    const parsed = parseMediaUrl(queueUrlInput);
    if (!parsed) {
      setQueueError('Enter a valid YouTube, Google Drive, MP4, or HLS URL.');
      return;
    }
    onAddQueueItem(parsed);
    setQueueUrlInput('');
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

    const parts = cleanedText.split(/(@?(?:\d+:)?\d{1,2}:\d{2})/g);
    const rendered = parts.map((part, idx) => {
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
    return rendered;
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

  return (
    <aside className="flex flex-col h-full bg-[#0E121B] border border-white/10 rounded-2xl overflow-hidden shadow-xl">
      {/* Tabs */}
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

      {/* Security Status Strip (auto-hidden when mobile keyboard is open to maximize chat space) */}
      {!compactMobile && (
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
        </div>
      )}

      {/* TAB 1: CHAT (Input at top like Queue, newest messages at top, Enter to send) */}
      {activeTab === 'chat' && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="p-3 border-b border-white/10 space-y-2 bg-white/[0.01]">
            <form onSubmit={handleSubmit} className="flex items-center gap-1.5">
              <label
                className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 cursor-pointer transition-colors shrink-0"
                title="Send encrypted image"
              >
                <ImagePlus className="w-4 h-4" />
                <input type="file" accept="image/*" className="hidden" onChange={handleImageUpload} />
              </label>
              <input
                ref={chatInputRef}
                type="text"
                enterKeyHint="send"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSubmit(e);
                  }
                }}
                disabled={!settings.chatEnabled && !isHost}
                placeholder={
                  !settings.chatEnabled && !isHost
                    ? 'Chat paused by host…'
                    : 'Message party or @12:30…'
                }
                maxLength={1000}
                className="flex-1 bg-[#090B10] border border-white/10 focus:border-[#00E5FF]/60 disabled:opacity-50 rounded-xl px-3 py-2 text-xs sm:text-sm text-white placeholder:text-slate-500 outline-none transition-colors min-w-0"
              />
              <button
                type="submit"
                disabled={!draft.trim()}
                onMouseDown={(e) => e.preventDefault()}
                onTouchStart={(e) => {
                  if (draft.trim()) {
                    e.preventDefault();
                    handleSubmit(e);
                  }
                }}
                className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs font-medium inline-flex items-center gap-1 transition-colors shrink-0"
                aria-label="Send message"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            </form>

            {!compactMobile && (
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
          </div>

          <div ref={feedRef} className="flex-1 overflow-y-auto p-3.5 space-y-3 min-h-0">
            {messages.length === 0 && (
              <div className="py-10 flex flex-col items-center justify-center text-center px-4 text-slate-500">
                <Lock className="w-6 h-6 mb-2 text-slate-600" />
                <p className="text-xs font-medium text-slate-400">Private Party Chat</p>
                <p className="text-[11px] mt-1">
                  Messages and images are encrypted before leaving your device.
                </p>
              </div>
            )}

            {[...messages].reverse().map((m) => {
              if (m.kind === 'system') {
                return (
                  <div key={m.id} className="flex justify-center">
                    <span className="text-[11px] text-slate-400 bg-white/5 px-2.5 py-0.5 rounded-full border border-white/5">
                      {m.text}
                    </span>
                  </div>
                );
              }

              const isMe = m.senderId === myId;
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
                    {m.imageDataUrl && (
                      <img
                        src={m.imageDataUrl}
                        alt={m.imageName || 'Encrypted attachment'}
                        className="max-h-48 rounded-lg object-contain bg-black/30"
                      />
                    )}
                    {m.text && <div>{renderMessageText(m.id, m.text)}</div>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 2: WATCH QUEUE */}
      {activeTab === 'queue' && (
        <div className="flex-1 flex flex-col overflow-hidden">
          {canControl && (
            <form onSubmit={handleQueueAdd} className="p-3 border-b border-white/10 space-y-2">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={queueUrlInput}
                  onChange={(e) => {
                    setQueueUrlInput(e.target.value);
                    setQueueError(null);
                  }}
                  placeholder="Queue YouTube, Drive, or MP4 URL…"
                  className="flex-1 bg-[#090B10] border border-white/10 focus:border-indigo-500/60 rounded-xl px-3 py-2 text-xs text-white placeholder:text-slate-500 outline-none min-w-0"
                />
                <button
                  type="submit"
                  disabled={!queueUrlInput.trim()}
                  className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs font-medium inline-flex items-center gap-1 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" /> Add
                </button>
              </div>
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
              queue.map((item, idx) => (
                <div
                  key={item.id}
                  className="p-2.5 rounded-xl bg-white/[0.03] border border-white/10 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] font-mono text-slate-500">#{idx + 1}</span>
                      <span className="text-xs font-medium text-white truncate">{item.sourceTitle}</span>
                    </div>
                    <p className="text-[10px] text-slate-400 mt-0.5">
                      {item.sourceType.toUpperCase()} • Added by {item.addedBy}
                    </p>
                  </div>
                  {canControl && (
                    <div className="flex items-center gap-1 shrink-0">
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
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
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
                className="p-2.5 rounded-xl bg-white/[0.03] border border-white/5 flex items-center justify-between gap-2"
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
        </div>
      )}
    </aside>
  );
};
