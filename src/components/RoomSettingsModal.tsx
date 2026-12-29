import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  ChevronLeft,
  Copy,
  Crown,
  Link2,
  LogOut,
  RefreshCw,
  RotateCcw,
  UserPlus,
  UserX,
} from 'lucide-react';
import type {
  FriendEntry,
  ParticipantInfo,
  PlaybackState,
  RoomSettingsPayload,
  RoomVisibility,
} from '../../shared/protocol.ts';
import { formatLastSeen } from '../lib/socialClient.ts';
import { VersionHistoryModal } from './VersionHistoryModal.tsx';

declare const __APP_BUILD_ID__: string;
declare const __APP_BUILD_TIME__: string;

interface RoomSettingsModalProps {
  roomId: string;
  roomName: string;
  visibility: RoomVisibility;
  hostName: string;
  myId?: string;
  isHost: boolean;
  audioMode?: boolean;
  onToggleAudioMode?: () => void;
  onTransferHost?: (targetId: string) => void;
  onKickPeer?: (targetId: string) => void;
  settings: RoomSettingsPayload;
  participants: ParticipantInfo[];
  playbackState: PlaybackState;
  copiedInvite: boolean;
  onCopyInvite: () => void;
  onForceResync: () => void;
  onUpdateSettings: (patch: Partial<RoomSettingsPayload>) => void;
  onEndParty: () => void;
  onClose: () => void;
  onLeave: () => void;
  theme?: 'dark' | 'light';
  onToggleTheme?: () => void;
  friends?: FriendEntry[];
  invitedFriends?: Set<string>;
  onInviteFriend?: (username: string) => void;
  onRenameRoom?: (newName: string) => void;
}

const ToggleSwitch: React.FC<{
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}> = ({ checked, disabled, onChange }) => (
  <button
    type="button"
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={`w-11 h-6 rounded-full transition-colors p-0.5 shrink-0 ${
      checked ? 'bg-[#00E5FF]' : 'bg-white/15'
    } ${disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}
  >
    <div
      className={`w-5 h-5 rounded-full bg-white shadow transition-transform ${
        checked ? 'translate-x-5' : 'translate-x-0'
      }`}
    />
  </button>
);

export const RoomSettingsModal: React.FC<RoomSettingsModalProps> = ({
  roomId,
  roomName,
  visibility,
  hostName,
  myId,
  isHost,
  audioMode = false,
  onToggleAudioMode,
  onTransferHost,
  onKickPeer,
  settings,
  participants,
  playbackState,
  copiedInvite,
  onCopyInvite,
  onForceResync,
  onUpdateSettings,
  onEndParty,
  onClose,
  onLeave,
  theme,
  onToggleTheme,
  friends = [],
  invitedFriends,
  onInviteFriend,
  onRenameRoom,
}) => {
  const [showVersionHistory, setShowVersionHistory] = useState(false);
  const [renameDraft, setRenameDraft] = useState(roomName);
  const versionHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setRenameDraft(roomName);
  }, [roomName]);
  return (
    <div className="fixed inset-0 z-50 bg-[#080C16] overflow-y-auto flex flex-col">
      {/* Header */}
      <header className="sticky top-0 z-20 bg-[#080C16]/90 backdrop-blur-xl border-b border-white/[0.06]">
        <div className="max-w-2xl mx-auto px-4 py-3 flex items-center justify-between">
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <div className="text-center">
            <h2 className="text-sm font-bold text-white">Room Settings &amp; Sync</h2>
            <p className="text-[11px] text-slate-400">
              Party: {roomName} • Host: {hostName}
            </p>
          </div>
          <button
            type="button"
            onClick={onForceResync}
            disabled={!isHost}
            className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 disabled:opacity-40"
            title="Force Global Resync"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
        </div>
      </header>

      <main className="max-w-2xl w-full mx-auto px-4 py-5 space-y-5 flex-1">
        {/* Room Info & Sharing */}
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Room Info &amp; Sharing
          </h3>
          {onRenameRoom && (isHost || settings.roomMode === 'chat') && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (renameDraft.trim()) onRenameRoom(renameDraft.trim());
              }}
              className="syncwave-card rounded-2xl p-3 flex items-center gap-2"
            >
              <input
                type="text"
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                maxLength={60}
                placeholder="Rename chat…"
                className="flex-1 bg-[#0A0F1C] border border-white/10 focus:border-[#00E5FF]/60 rounded-xl px-3 py-1.5 text-xs text-white outline-none"
              />
              <button
                type="submit"
                disabled={!renameDraft.trim() || renameDraft.trim() === roomName}
                className="px-3 py-1.5 rounded-xl syncwave-cyan-btn disabled:opacity-40 text-xs font-semibold shrink-0"
              >
                Rename
              </button>
            </form>
          )}
          <div className="syncwave-card rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-[11px] text-slate-400">Party Code</p>
                <p className="text-base font-bold font-mono text-white">{roomId}</p>
              </div>
              <button
                type="button"
                onClick={onCopyInvite}
                className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-medium text-white inline-flex items-center gap-1.5"
              >
                {copiedInvite ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedInvite ? 'Copied!' : 'Copy Code'}
              </button>
            </div>

            <div className="pt-2 border-t border-white/[0.06] flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] text-slate-400">Share Invite Link</p>
                <p className="text-xs font-mono text-slate-300 truncate">
                  {window.location.origin}/?room={roomId}
                </p>
              </div>
              <button
                type="button"
                onClick={onCopyInvite}
                className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 shrink-0"
              >
                <Link2 className="w-4 h-4" />
              </button>
            </div>

            <div className="pt-2 border-t border-white/[0.06] flex items-center justify-between">
              <div>
                <p className="text-xs font-medium text-white">
                  Privacy: {visibility === 'private' ? 'Friends & Invite Only' : 'Public Listed'}
                </p>
                <p className="text-[11px] text-slate-400">
                  Lock room to prevent additional people from joining
                </p>
              </div>
              <ToggleSwitch
                checked={settings.roomLocked}
                disabled={!isHost}
                onChange={(v) => onUpdateSettings({ roomLocked: v })}
              />
            </div>
          </div>
        </section>

        {/* Sync Diagnostic Dashboard */}
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Sync Diagnostic Dashboard
          </h3>
          <div className="syncwave-card rounded-2xl p-4 space-y-3">
            <div>
              <p className="text-xs font-semibold text-white">Sync Diagnostics (Latency &amp; Offsets)</p>
              <p className="text-[11px] text-slate-400">Current sync reference: Host ({hostName})</p>
            </div>

            <div className="space-y-2.5">
              {participants.map((p) => {
                const offsetLabel =
                  p.isHost
                    ? '0ms offset'
                    : p.driftMs !== null
                      ? `${p.driftMs >= 0 ? `+${p.driftMs}` : p.driftMs}ms offset`
                      : 'Measuring…';
                const rttLabel = p.rttMs !== null ? `${p.rttMs}ms` : '—';
                const isCatchingUp = p.syncStatus === 'drifting' || p.syncStatus === 'buffering';

                return (
                  <div key={p.id} className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-full bg-gradient-to-br from-indigo-500 to-cyan-400 flex items-center justify-center text-xs font-bold text-white shrink-0">
                        {p.displayName[0]?.toUpperCase() || 'G'}
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-white truncate">
                          {p.displayName} {p.isHost ? '• Primary Reference' : ''}
                        </p>
                        <p className="text-[11px] font-mono text-slate-400">
                          {offsetLabel} • Latency: {rttLabel}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`text-xs font-medium ${
                          isCatchingUp ? 'text-amber-300' : 'text-emerald-400'
                        }`}
                      >
                        {isCatchingUp ? 'Catching up ⏳' : 'Synced ✓'}
                      </span>
                      {isHost && p.id !== myId && (
                        <>
                          {onTransferHost && (
                            <button
                              type="button"
                              onClick={() => onTransferHost(p.id)}
                              className="p-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300"
                              title="Make Host"
                            >
                              <Crown className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {onKickPeer && (
                            <button
                              type="button"
                              onClick={() => onKickPeer(p.id)}
                              className="p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300"
                              title="Remove from room"
                            >
                              <UserX className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              onClick={onForceResync}
              disabled={!isHost}
              className="w-full py-2.5 rounded-xl syncwave-cyan-btn font-semibold text-xs flex items-center justify-center gap-2 disabled:opacity-40"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Force Global Resync
            </button>
          </div>
        </section>

        {/* Invite Friends Directly (No Link Needed) */}
        {onInviteFriend && friends.filter((f) => f.status === 'accepted').length > 0 && (
          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Add Friends Directly (No Link)
            </h3>
            <div className="syncwave-card rounded-2xl p-4 space-y-2">
              {friends
                .filter((f) => f.status === 'accepted')
                .map((friend) => {
                  const alreadyInChat = participants.some(
                    (p) =>
                      (p.username && p.username === friend.username) ||
                      p.displayName.toLowerCase() === friend.displayName.toLowerCase(),
                  );
                  const wasInvited = invitedFriends?.has(friend.username);
                  return (
                    <div
                      key={friend.username}
                      className="flex items-center justify-between gap-2 text-xs py-1"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            friend.online ? 'bg-emerald-400' : 'bg-slate-500'
                          }`}
                        />
                        <div className="min-w-0">
                          <p className="text-white font-medium truncate">
                            {friend.displayName}{' '}
                            <span className="text-slate-400 font-mono">@{friend.username}</span>
                          </p>
                          <p className="text-[10px] text-slate-400">
                            {formatLastSeen(friend.online, friend.lastSeen)}
                          </p>
                        </div>
                      </div>
                      {alreadyInChat ? (
                        <span className="px-2.5 py-1 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[11px] font-semibold shrink-0">
                          Already in chat
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onInviteFriend(friend.username)}
                          disabled={wasInvited}
                          className={`px-3 py-1.5 rounded-xl text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 ${
                            wasInvited
                              ? 'bg-emerald-500/15 border border-emerald-500/30 text-emerald-300'
                              : 'bg-[#00E5FF]/15 border border-[#00E5FF]/35 text-[#00E5FF] hover:bg-[#00E5FF]/25'
                          }`}
                        >
                          {wasInvited ? (
                            <>
                              <Check className="w-3 h-3" /> Sent
                            </>
                          ) : (
                            <>
                              <UserPlus className="w-3 h-3" /> Invite
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  );
                })}
            </div>
          </section>
        )}

        {/* Party Permissions & Settings */}
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Party Permissions &amp; Settings
          </h3>
          <div className="syncwave-card rounded-2xl p-4 space-y-3.5">
            {onToggleTheme && (
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-medium text-white">Appearance</p>
                  <p className="text-[11px] text-slate-400">
                    {theme === 'light' ? 'Light Mode' : 'Dark Mode'}
                  </p>
                </div>
                <ToggleSwitch
                  checked={theme === 'light'}
                  onChange={() => onToggleTheme()}
                />
              </div>
            )}

            {onToggleAudioMode && (
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-medium text-white">Audio Mode (Background Play)</p>
                  <p className="text-[11px] text-slate-400">Keep audio + lock-screen controls active</p>
                </div>
                <ToggleSwitch
                  checked={audioMode}
                  onChange={() => onToggleAudioMode()}
                />
              </div>
            )}

            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-white">Watch Movie Mode</p>
                <p className="text-[11px] text-slate-400">Toggle video player on/off for this room</p>
              </div>
              <ToggleSwitch
                checked={settings.roomMode !== 'chat'}
                disabled={!isHost}
                onChange={(v) => onUpdateSettings({ roomMode: v ? 'watch' : 'chat' })}
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-white">Max People in Room</p>
                <p className="text-[11px] text-slate-400">Adjust invite capacity</p>
              </div>
              <div className="flex items-center gap-1">
                {[2, 4, 6, 10, null].map((n) => (
                  <button
                    key={n ?? '∞'}
                    type="button"
                    disabled={!isHost}
                    onClick={() => onUpdateSettings({ maxViewers: n })}
                    className={`px-2 py-1 rounded-lg border text-[11px] font-mono disabled:opacity-40 ${
                      settings.maxViewers === n
                        ? 'bg-[#00E5FF]/20 border-[#00E5FF]/40 text-[#00E5FF]'
                        : 'bg-white/5 border-white/10 text-slate-300'
                    }`}
                  >
                    {n ?? '∞'}
                  </button>
                ))}
              </div>
            </div>

            {settings.roomMode === 'chat' && (
              <div className="pt-2 border-t border-white/[0.06] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-medium text-white">Auto-Delete Messages Timer</p>
                    <p className="text-[11px] text-slate-400">
                      Current:{' '}
                      {settings.burnAfterMs
                        ? settings.burnAfterMs < 3_600_000
                          ? `${Math.round(settings.burnAfterMs / 60_000)} min`
                          : `${Math.round(settings.burnAfterMs / 3_600_000)} hr`
                        : '24 hr'}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    {[
                      { label: '1m', ms: 60_000 },
                      { label: '5m', ms: 5 * 60_000 },
                      { label: '1h', ms: 3_600_000 },
                      { label: '24h', ms: 24 * 3_600_000 },
                    ].map((opt) => (
                      <button
                        key={opt.label}
                        type="button"
                        disabled={!isHost}
                        onClick={() => onUpdateSettings({ burnAfterMs: opt.ms })}
                        className={`px-2 py-1 rounded-lg border text-[11px] font-mono disabled:opacity-40 ${
                          settings.burnAfterMs === opt.ms
                            ? 'bg-[#00E5FF]/20 border-[#00E5FF]/40 text-[#00E5FF]'
                            : 'bg-white/5 border-white/10 text-slate-300'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    disabled={!isHost}
                    placeholder="Custom minutes (1–1440)"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const mins = Number((e.target as HTMLInputElement).value);
                        if (Number.isFinite(mins) && mins >= 1 && mins <= 1440) {
                          onUpdateSettings({ burnAfterMs: Math.round(mins) * 60_000 });
                        }
                      }
                    }}
                    onBlur={(e) => {
                      const mins = Number(e.target.value);
                      if (Number.isFinite(mins) && mins >= 1 && mins <= 1440) {
                        onUpdateSettings({ burnAfterMs: Math.round(mins) * 60_000 });
                      }
                    }}
                    className="flex-1 bg-[#0A0F1C] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 outline-none disabled:opacity-40"
                  />
                  <span className="text-[11px] text-slate-400">min</span>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-white">Host Only Playback Controls</p>
                <p className="text-[11px] text-slate-400">Host controls play, pause, seek</p>
              </div>
              <ToggleSwitch
                checked={settings.hostOnlyControls}
                disabled={!isHost}
                onChange={(v) => onUpdateSettings({ hostOnlyControls: v })}
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-white">Allow Guests to Pause/Seek</p>
                <p className="text-[11px] text-slate-400">Collaborative room playback</p>
              </div>
              <ToggleSwitch
                checked={!settings.hostOnlyControls}
                disabled={!isHost}
                onChange={(v) => onUpdateSettings({ hostOnlyControls: !v })}
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-white">Automatic Catch-Up Sync</p>
                <p className="text-[11px] text-slate-400">Smooth playback-rate correction</p>
              </div>
              <ToggleSwitch
                checked={settings.autoCatchUpSync}
                disabled={!isHost}
                onChange={(v) => onUpdateSettings({ autoCatchUpSync: v })}
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-white">Auto-Pause on Peer Buffer</p>
                <p className="text-[11px] text-slate-400">Pause room briefly if someone stalls</p>
              </div>
              <ToggleSwitch
                checked={Boolean(settings.autoPauseOnBuffer)}
                disabled={!isHost}
                onChange={(v) => onUpdateSettings({ autoPauseOnBuffer: v })}
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-white">Live Chat &amp; Reactions Enabled</p>
              </div>
              <ToggleSwitch
                checked={settings.chatEnabled}
                disabled={!isHost}
                onChange={(v) => onUpdateSettings({ chatEnabled: v })}
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-white">Synchronize Subtitles with Host</p>
              </div>
              <ToggleSwitch
                checked={settings.syncSubtitles}
                disabled={!isHost}
                onChange={(v) => onUpdateSettings({ syncSubtitles: v })}
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-white">Block Spoilers in Chat</p>
                <p className="text-[11px] text-slate-400">Blur ||spoiler|| tagged messages</p>
              </div>
              <ToggleSwitch
                checked={settings.blockSpoilers}
                disabled={!isHost}
                onChange={(v) => onUpdateSettings({ blockSpoilers: v })}
              />
            </div>
          </div>
        </section>

        {/* Video Stream Source */}
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Video Stream Source
          </h3>
          <div className="syncwave-card rounded-2xl p-4 text-xs space-y-1">
            <p className="text-white font-medium">
              Stream Source: {playbackState.sourceType.toUpperCase()} • {playbackState.sourceTitle}
            </p>
            <p className="text-slate-400">Chat Privacy: Encrypted</p>
          </div>
        </section>

        <div className="space-y-2.5 pt-2 pb-6">
          <button
            type="button"
            onClick={onClose}
            className="w-full py-3 rounded-xl syncwave-cyan-btn font-bold text-sm"
          >
            Back to Watch Party
          </button>
          {isHost && (
            <button
              type="button"
              onClick={onEndParty}
              className="w-full py-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 font-semibold text-xs inline-flex items-center justify-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" /> End Party &amp; Wipe All Data
            </button>
          )}
          <button
            type="button"
            onClick={onLeave}
            className="w-full py-2.5 rounded-xl text-rose-400 hover:bg-rose-500/10 font-medium text-xs inline-flex items-center justify-center gap-1.5"
          >
            <LogOut className="w-3.5 h-3.5" /> Leave Watch Party
          </button>

          <div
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
            title="Long-press to view update history"
            className="pt-3 flex flex-col items-center justify-center gap-1 text-xs text-slate-400 select-none cursor-pointer"
          >
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#00E5FF]" />
              <span className="font-semibold text-white">SyncWave</span>
              <span className="font-mono text-[11px] px-2 py-0.5 rounded-md bg-white/5 border border-white/10 text-[#00E5FF]">
                {typeof __APP_BUILD_ID__ !== 'undefined' ? __APP_BUILD_ID__ : 'dev'}
              </span>
            </div>
            <span className="text-[11px] font-mono text-slate-400">
              Updated: {typeof __APP_BUILD_TIME__ !== 'undefined' ? __APP_BUILD_TIME__ : 'dev'}
            </span>
          </div>
        </div>
      </main>
      {showVersionHistory && (
        <VersionHistoryModal
          buildId={typeof __APP_BUILD_ID__ !== 'undefined' ? __APP_BUILD_ID__ : 'dev'}
          buildTime={typeof __APP_BUILD_TIME__ !== 'undefined' ? __APP_BUILD_TIME__ : 'dev'}
          onClose={() => setShowVersionHistory(false)}
        />
      )}
    </div>
  );
};

