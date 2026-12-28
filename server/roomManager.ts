import crypto from 'node:crypto';
import type { WebSocket } from 'ws';
import { nanoid } from 'nanoid';
import type {
  MediaSourceType,
  ParticipantInfo,
  PlaybackState,
  PublicRoomSummary,
  QueueItem,
  RoomSettingsPayload,
  RoomVisibility,
  ScheduledParty,
  ServerMessage,
  SubtitleTrackPayload,
  SyncStatus,
} from '../shared/protocol.ts';

export interface PeerConnection {
  id: string;
  ws: WebSocket;
  displayName: string;
  rttMs: number | null;
  driftMs: number | null;
  syncStatus: SyncStatus;
  localFileMatch?: string;
  isReady: boolean;
  voiceActive: boolean;
  isMuted: boolean;
  inChat: boolean;
  joinedAt: number;
  msgTimestamps: number[];
}

export interface Room {
  id: string;
  name: string;
  visibility: RoomVisibility;
  authVerifierHash: string | null;
  createdAt: number;
  hostId: string;
  partyStarted: boolean;
  settings: RoomSettingsPayload;
  playbackState: PlaybackState;
  queue: QueueItem[];
  subtitleTrack: SubtitleTrackPayload | null;
  peers: Map<string, PeerConnection>;
  cleanupTimer?: ReturnType<typeof setTimeout>;
}

const ROOM_EMPTY_GRACE_MS = 3 * 60_000;
const ROOM_NEVER_JOINED_TTL_MS = 30 * 60_000;

export function sanitizeText(input: unknown, maxLen: number, fallback = ''): string {
  if (typeof input !== 'string') return fallback;
  const cleaned = input.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  return cleaned.slice(0, maxLen) || fallback;
}

export function isValidMediaUrl(sourceType: MediaSourceType, url: string): boolean {
  if (sourceType === 'none' || sourceType === 'local') {
    return url.length <= 512;
  }
  if (sourceType === 'gdrive' && /^\/api\/gdrive\/[a-zA-Z0-9_-]{10,64}$/.test(url)) {
    return true;
  }
  if (url.length > 2048) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function hashVerifierForStorage(clientVerifier: string): string {
  return crypto.createHash('sha256').update(clientVerifier).digest('hex');
}

export function timingSafeVerify(storedHash: string, candidateVerifier: string): boolean {
  const candidateHash = hashVerifierForStorage(candidateVerifier);
  const a = Buffer.from(storedHash, 'hex');
  const b = Buffer.from(candidateHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function generatePartyCode(existing: Map<string, Room>): string {
  for (let i = 0; i < 10; i++) {
    const num = Math.floor(1000 + Math.random() * 9000);
    const code = `SYNC-${num}`;
    if (!existing.has(code)) return code;
  }
  return `SYNC-${nanoid(5).toUpperCase()}`;
}

export class RoomManager {
  private rooms = new Map<string, Room>();
  private scheduled: ScheduledParty[] = [];

  createRoom(params: {
    name: string;
    visibility: RoomVisibility;
    authVerifier?: string;
    maxViewers?: number | null;
    hostOnlyControls?: boolean;
    startInLobby?: boolean;
    chatOnly?: boolean;
    sourceType?: MediaSourceType;
    sourceUrl?: string;
    sourceTitle?: string;
  }): Room {
    const id = generatePartyCode(this.rooms);
    const cleanName = sanitizeText(params.name, 60, 'Untitled Watch Party');
    const visibility: RoomVisibility = params.visibility === 'private' ? 'private' : 'public';

    let authVerifierHash: string | null = null;
    if (visibility === 'private') {
      if (!params.authVerifier || params.authVerifier.length < 16) {
        throw new Error('Private rooms require a valid auth verifier.');
      }
      authVerifierHash = hashVerifierForStorage(params.authVerifier);
    }

    const initialType = params.sourceType && isValidMediaUrl(params.sourceType, params.sourceUrl || '')
      ? params.sourceType
      : 'none';

    const room: Room = {
      id,
      name: cleanName,
      visibility,
      authVerifierHash,
      createdAt: Date.now(),
      hostId: '',
      partyStarted: params.startInLobby === false,
      settings: {
        hostOnlyControls: Boolean(params.hostOnlyControls),
        roomLocked: false,
        maxViewers:
          typeof params.maxViewers === 'number' && Number.isFinite(params.maxViewers) && params.maxViewers >= 1
            ? Math.floor(params.maxViewers)
            : null,
        burnAfterMs: params.chatOnly ? 24 * 3600_000 : null,
        autoCatchUpSync: true,
        autoPauseOnBuffer: false,
        roomMode: params.chatOnly ? 'chat' : 'watch',
        chatEnabled: true,
        syncSubtitles: true,
        blockSpoilers: true,
      },
      playbackState: {
        sourceType: initialType,
        sourceUrl: initialType === 'none' ? '' : sanitizeText(params.sourceUrl ?? '', 2048),
        sourceTitle: initialType === 'none' ? 'No media loaded' : sanitizeText(params.sourceTitle ?? 'Shared Media', 120),
        isPlaying: false,
        basePosition: 0,
        updatedAtServerTime: Date.now(),
        playbackRate: 1,
      },
      queue: [],
      subtitleTrack: null,
      peers: new Map(),
    };

    room.cleanupTimer = setTimeout(() => {
      if (room.peers.size === 0) {
        this.rooms.delete(room.id);
      }
    }, ROOM_NEVER_JOINED_TTL_MS);

    this.rooms.set(id, room);
    return room;
  }

  getRoom(roomId: string): Room | undefined {
    return this.rooms.get(roomId.trim().toUpperCase()) ?? this.rooms.get(roomId);
  }

  verifyRoomAccess(roomId: string, authVerifier?: string): boolean {
    const room = this.getRoom(roomId);
    if (!room) return false;
    if (room.visibility === 'public') return true;
    if (!room.authVerifierHash || !authVerifier) return false;
    return timingSafeVerify(room.authVerifierHash, authVerifier);
  }

  listPublicRooms(): PublicRoomSummary[] {
    const now = Date.now();
    const list: PublicRoomSummary[] = [];
    for (const room of this.rooms.values()) {
      if (room.visibility === 'public' && !room.settings.roomLocked) {
        const host = room.peers.get(room.hostId);
        const pos = room.playbackState.isPlaying
          ? room.playbackState.basePosition + Math.max(0, (now - room.playbackState.updatedAtServerTime) / 1000)
          : room.playbackState.basePosition;

        list.push({
          id: room.id,
          name: room.name,
          hostName: host?.displayName || 'Host',
          visibility: 'public',
          viewerCount: room.peers.size,
          maxViewers: room.settings.maxViewers,
          partyStarted: room.partyStarted,
          sourceType: room.playbackState.sourceType,
          sourceTitle: room.playbackState.sourceTitle,
          currentPosition: Math.floor(pos),
          createdAt: room.createdAt,
        });
      }
    }
    return list.sort((a, b) => b.viewerCount - a.viewerCount || b.createdAt - a.createdAt);
  }

  listScheduled(): ScheduledParty[] {
    return [...this.scheduled];
  }

  createScheduled(title: string, hostName: string, scheduledAt: string, sourceTitle?: string): ScheduledParty {
    const item: ScheduledParty = {
      id: nanoid(8),
      title: sanitizeText(title, 60, 'Movie Night'),
      hostName: sanitizeText(hostName, 32, 'Host'),
      scheduledAt: sanitizeText(scheduledAt, 48, 'Tonight • 8:00 PM'),
      rsvpCount: 1,
      sourceTitle: sourceTitle ? sanitizeText(sourceTitle, 60) : undefined,
    };
    this.scheduled.unshift(item);
    if (this.scheduled.length > 20) this.scheduled.pop();
    return item;
  }

  toggleRsvp(id: string, delta: 1 | -1): ScheduledParty | null {
    const item = this.scheduled.find((s) => s.id === id);
    if (!item) return null;
    item.rsvpCount = Math.max(0, item.rsvpCount + delta);
    return item;
  }

  deleteScheduled(id: string): boolean {
    const before = this.scheduled.length;
    this.scheduled = this.scheduled.filter((s) => s.id !== id);
    return this.scheduled.length < before;
  }

  addPeer(room: Room, ws: WebSocket, displayName: string): PeerConnection {
    if (room.cleanupTimer) {
      clearTimeout(room.cleanupTimer);
      room.cleanupTimer = undefined;
    }

    const peerId = nanoid(12);
    const cleanDisplay = sanitizeText(displayName, 32, 'Guest');
    const peer: PeerConnection = {
      id: peerId,
      ws,
      displayName: cleanDisplay,
      rttMs: null,
      driftMs: null,
      syncStatus: room.playbackState.sourceType === 'none' ? 'no-media' : 'synced',
      isReady: false,
      voiceActive: false,
      isMuted: true,
      inChat: true,
      joinedAt: Date.now(),
      msgTimestamps: [],
    };

    room.peers.set(peerId, peer);
    if (!room.hostId || !room.peers.has(room.hostId)) {
      room.hostId = peerId;
      peer.isReady = true;
    }

    return peer;
  }

  removePeer(room: Room, peerId: string, intentionalLeave = false): void {
    const existed = room.peers.delete(peerId);
    if (!existed) return;

    if (room.hostId === peerId) {
      const nextHost = room.peers.values().next().value as PeerConnection | undefined;
      room.hostId = nextHost ? nextHost.id : '';
    }

    if (room.peers.size === 0) {
      if (intentionalLeave) {
        this.destroyRoom(room.id);
      } else {
        room.cleanupTimer = setTimeout(() => {
          if (room.peers.size === 0) {
            this.destroyRoom(room.id);
          }
        }, ROOM_EMPTY_GRACE_MS);
      }
    }
  }

  destroyRoom(roomId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    if (room.cleanupTimer) {
      clearTimeout(room.cleanupTimer);
      room.cleanupTimer = undefined;
    }
    room.authVerifierHash = null;
    room.queue.length = 0;
    room.subtitleTrack = null;
    room.playbackState.sourceUrl = '';
    room.playbackState.sourceTitle = '';
    room.peers.clear();
    this.rooms.delete(roomId);
  }

  getParticipantList(room: Room): ParticipantInfo[] {
    return Array.from(room.peers.values()).map((p) => ({
      id: p.id,
      displayName: p.displayName,
      isHost: p.id === room.hostId,
      rttMs: p.rttMs,
      driftMs: p.driftMs,
      syncStatus: p.syncStatus,
      localFileMatch: p.localFileMatch,
      isReady: p.isReady,
      voiceActive: p.voiceActive,
      isMuted: p.isMuted,
      inChat: p.inChat,
      joinedAt: p.joinedAt,
    }));
  }

  broadcast(room: Room, message: ServerMessage, excludePeerId?: string): void {
    const payload = JSON.stringify(message);
    for (const peer of room.peers.values()) {
      if (excludePeerId && peer.id === excludePeerId) continue;
      if (peer.ws.readyState === 1) {
        peer.ws.send(payload);
      }
    }
  }

  sendToPeer(peer: PeerConnection, message: ServerMessage): void {
    if (peer.ws.readyState === 1) {
      peer.ws.send(JSON.stringify(message));
    }
  }
}
