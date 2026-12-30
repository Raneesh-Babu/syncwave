import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  Copy,
  Crown,
  FileVideo,
  Link2,
  Send,
  Share2,
  SlidersHorizontal,
  UserPlus,
} from 'lucide-react';
import type {
  ParticipantInfo,
  PlaybackState,
  RoomSettingsPayload,
} from '../../shared/protocol.ts';
import type { DecryptedChatItem } from './ChatPanel.tsx';

interface PartyLobbyScreenProps {
  roomId: string;
  roomName: string;
  myId: string;
  isHost: boolean;
  canControl: boolean;
  settings: RoomSettingsPayload;
  playbackState: PlaybackState;
  participants: ParticipantInfo[];
  messages: DecryptedChatItem[];
  mediaInput: string;
  onMediaInputChange: (val: string) => void;
  onLoadUrl: (e: React.FormEvent) => void;
  onLocalFileSelected: (file: File) => void;
  onToggleReady: (ready: boolean) => void;
  onStartParty: () => void;
  onSendMessage: (text: string) => void;
  onCopyInvite: () => void;
  copiedInvite: boolean;
  onOpenSettings: () => void;
  onLeave: () => void;
}

export const PartyLobbyScreen: React.FC<PartyLobbyScreenProps> = ({
  roomId,
  roomName,
  myId,
  isHost,
  canControl,
  settings,
  playbackState,
  participants,
  messages,
  mediaInput,
  onMediaInputChange,
  onLoadUrl,
  onLocalFileSelected,
  onToggleReady,
  onStartParty,
  onSendMessage,
  onCopyInvite,
  copiedInvite,
  onOpenSettings,
  onLeave,
}) => {
  const [draft, setDraft] = useState('');
  const [copiedCodeOnly, setCopiedCodeOnly] = useState(false);
  const lobbyInputRef = useRef<HTMLInputElement | null>(null);
  const chatContainerRef = useRef<HTMLDivElement | null>(null);

  const handleCopyCodeOnly = async () => {
    try {
      await navigator.clipboard.writeText(roomId);
      setCopiedCodeOnly(true);
      setTimeout(() => setCopiedCodeOnly(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const me = participants.find((p) => p.id === myId);
  const amReady = me?.isReady ?? false;
  const readyCount = participants.filter((p) => p.isReady).length;
  const maxLabel = settings.maxViewers ? `/${settings.maxViewers}` : '';

  useEffect(() => {
    const el = chatContainerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length]);

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    onSendMessage(draft.trim());
    setDraft('');
    lobbyInputRef.current?.focus({ preventScroll: true });
  };

  return (
    <div className="min-h-screen bg-[#080C16] text-slate-100 flex flex-col">
      {/* Header */}
      <header className="sticky top-0 z-20 bg-[#080C16]/90 backdrop-blur-xl border-b border-white/[0.06]">
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onLeave}
              className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300"
              aria-label="Leave lobby"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <h1 className="text-base font-bold text-white">Party Lobby</h1>
          </div>

          <button
            type="button"
            onClick={onOpenSettings}
            className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300"
            title="Room Settings & Sync"
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>
        </div>
      </header>

      <main className="max-w-3xl w-full mx-auto px-4 py-4 space-y-4 flex-1 pb-28">
        {/* Status Strip */}
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-violet-500/15 border border-violet-500/35 text-[11px] font-semibold tracking-wide text-violet-200 uppercase">
            <span className="w-2 h-2 rounded-full bg-[#00E5FF] animate-pulse" />
            Waiting in Lobby • {participants.length}
            {maxLabel} Joined
          </span>
          <span className="text-xs font-medium text-slate-400 uppercase">
            {playbackState.sourceType === 'none' ? 'No Media' : playbackState.sourceType}
          </span>
        </div>

        {/* Media Preview & Loader Card */}
        <div className="syncwave-card rounded-2xl p-4 space-y-3 bg-gradient-to-br from-[#19233C] to-[#101625]">
          <div>
            <h2 className="text-lg font-bold text-white">
              {playbackState.sourceType === 'none' ? roomName : playbackState.sourceTitle}
            </h2>
            <div className="flex flex-wrap gap-1.5 mt-2">
              <span className="px-2 py-0.5 rounded-md bg-white/10 text-[11px] text-slate-300">
                {playbackState.sourceType === 'none' ? 'Select Video Below' : playbackState.sourceType.toUpperCase()}
              </span>
              {settings.hostOnlyControls && (
                <span className="px-2 py-0.5 rounded-md bg-white/10 text-[11px] text-slate-300">
                  Host Control Only
                </span>
              )}
              <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-[11px] text-emerald-300">
                Private Chat
              </span>
            </div>
          </div>

          <div className="px-3 py-2 rounded-xl bg-[#0A0F1C]/80 border border-white/10 text-xs text-slate-300">
            Waiting for host to start playback. Ready up to sync instantly!
          </div>

          {canControl && (
            <div className="flex flex-col sm:flex-row gap-2 pt-1">
              <form onSubmit={onLoadUrl} className="flex-1 flex gap-2">
                <div className="relative flex-1">
                  <Link2 className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={mediaInput}
                    onChange={(e) => onMediaInputChange(e.target.value)}
                    placeholder="Paste YouTube, Google Drive, MP4, or HLS URL…"
                    className="w-full bg-[#0A0F1C] border border-white/10 focus:border-[#00E5FF]/60 rounded-xl pl-8 pr-3 py-2 text-xs text-white placeholder:text-slate-500 outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={!mediaInput.trim()}
                  className="px-3.5 py-2 rounded-xl bg-[#00E5FF]/20 hover:bg-[#00E5FF]/30 border border-[#00E5FF]/40 text-[#00E5FF] text-xs font-semibold disabled:opacity-40 shrink-0"
                >
                  Load
                </button>
              </form>
              <label className="cursor-pointer inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-medium shrink-0">
                <FileVideo className="w-3.5 h-3.5" /> Local Video
                <input
                  type="file"
                  accept="video/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) onLocalFileSelected(f);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
          )}
        </div>

        {/* Party Code & Invite Card */}
        <div className="syncwave-card rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[11px] text-slate-400">Party Code</p>
            <div className="flex items-center gap-2 mt-0.5">
              <span className="text-base font-bold font-mono tracking-wider text-white">
                {roomId}
              </span>
              <button
                type="button"
                onClick={handleCopyCodeOnly}
                className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300"
                title="Copy Party Code"
              >
                {copiedCodeOnly ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={onCopyInvite}
            className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5"
          >
            <Share2 className="w-3.5 h-3.5" /> {copiedInvite ? 'Link Copied!' : 'Share Invite Link'}
          </button>
        </div>

        {/* Friends in Lobby */}
        <section className="space-y-2.5">
          <h3 className="text-sm font-semibold text-white">
            Friends in Lobby ({participants.length}
            {maxLabel})
          </h3>
          <div className="space-y-2">
            {participants.map((p) => (
              <div
                key={p.id}
                className="syncwave-card rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="relative w-9 h-9 rounded-full bg-gradient-to-br from-indigo-500 to-cyan-400 flex items-center justify-center text-xs font-bold text-white shrink-0">
                    {p.displayName[0]?.toUpperCase() || 'G'}
                    {p.isHost && (
                      <Crown className="w-3.5 h-3.5 text-amber-400 absolute -bottom-1 -right-1 drop-shadow" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-white truncate">
                      {p.displayName} {p.isHost ? '(Host)' : p.id === myId ? '(You)' : ''}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      {p.isReady ? 'Ready to sync' : 'Waiting to ready up'}
                    </p>
                  </div>
                </div>

                <span
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border shrink-0 ${
                    p.isReady
                      ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                      : 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                  }`}
                >
                  {p.isHost && p.isReady ? 'HOST • READY ✓' : p.isReady ? 'READY ✓' : 'IN LOBBY'}
                </span>
              </div>
            ))}

            <button
              type="button"
              onClick={onCopyInvite}
              className="w-full rounded-2xl px-3.5 py-3 border border-dashed border-white/15 hover:border-[#00E5FF]/40 flex items-center gap-3 text-left transition-colors"
            >
              <div className="w-9 h-9 rounded-full bg-white/5 border border-white/10 flex items-center justify-center text-slate-400">
                <UserPlus className="w-4 h-4" />
              </div>
              <div>
                <p className="text-xs font-medium text-slate-200">Open Slot</p>
                <p className="text-[11px] text-slate-500">Tap to copy invite link</p>
              </div>
            </button>
          </div>
        </section>

        {/* Lobby Chat */}
        <section className="syncwave-card rounded-2xl p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-white">Lobby Chat</h3>
            <span className="text-[10px] text-emerald-400">Encrypted</span>
          </div>

          <div ref={chatContainerRef} className="max-h-48 overflow-y-auto space-y-2 text-xs pr-1">
            {messages.map((m) => (
              <div key={m.id}>
                {m.kind === 'system' ? (
                  <p className="text-slate-400 italic">{m.text}</p>
                ) : (
                  <p className="text-slate-200 break-words">
                    <span className="font-semibold text-[#00E5FF]">{m.senderName}: </span>
                    {m.text}
                  </p>
                )}
              </div>
            ))}
          </div>

          <form onSubmit={handleChatSubmit} className="flex gap-2">
            <input
              ref={lobbyInputRef}
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Type message…"
              className="flex-1 bg-[#0A0F1C] border border-white/10 focus:border-[#00E5FF]/60 rounded-xl px-3 py-2 text-xs text-white placeholder:text-slate-500 outline-none"
            />
            <button
              type="submit"
              disabled={!draft.trim()}
              onMouseDown={(e) => e.preventDefault()}
              onTouchStart={(e) => {
                if (draft.trim()) {
                  e.preventDefault();
                  handleChatSubmit(e);
                }
              }}
              className="p-2 rounded-xl bg-white/10 hover:bg-[#00E5FF]/20 text-white disabled:opacity-40"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </section>
      </main>

      {/* Bottom Sticky CTA */}
      <footer className="fixed bottom-0 inset-x-0 z-20 bg-[#080C16]/95 backdrop-blur-xl border-t border-white/[0.08] p-4">
        <div className="max-w-3xl mx-auto space-y-1.5 text-center">
          {isHost ? (
            <button
              type="button"
              onClick={onStartParty}
              className="w-full py-3 rounded-xl syncwave-cyan-btn font-bold text-sm tracking-wide uppercase transition-all"
            >
              Start Watch Party ({readyCount} of {participants.length} ready)
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onToggleReady(!amReady)}
              className={`w-full py-3 rounded-xl font-bold text-sm tracking-wide uppercase transition-all ${
                amReady
                  ? 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-300'
                  : 'syncwave-cyan-btn'
              }`}
            >
              {amReady ? 'Ready ✓ (Waiting for Host)' : 'Ready Up to Sync'}
            </button>
          )}
          <p className="text-[11px] text-slate-400">
            Playback will sync automatically across all joined devices.
          </p>
        </div>
      </footer>
    </div>
  );
};

