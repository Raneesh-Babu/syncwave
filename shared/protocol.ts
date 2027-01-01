export type MediaSourceType = 'none' | 'youtube' | 'gdrive' | 'url' | 'hls' | 'local';

export type RoomVisibility = 'public' | 'private';

export type SyncStatus = 'synced' | 'drifting' | 'buffering' | 'no-media';

export interface PlaybackState {
  sourceType: MediaSourceType;
  sourceUrl: string;
  sourceTitle: string;
  isPlaying: boolean;
  basePosition: number;
  updatedAtServerTime: number;
  playbackRate: number;
}

export interface QueueItem {
  id: string;
  sourceType: MediaSourceType;
  sourceUrl: string;
  sourceTitle: string;
  addedBy: string;
  votes?: string[];
}

export interface SubtitleTrackPayload {
  name: string;
  vttText: string;
}

export interface ParticipantInfo {
  id: string;
  displayName: string;
  username?: string;
  isHost: boolean;
  rttMs: number | null;
  driftMs: number | null;
  syncStatus: SyncStatus;
  localFileMatch?: string;
  isReady: boolean;
  voiceActive: boolean;
  isMuted: boolean;
  inChat?: boolean;
  joinedAt: number;
}

export interface EncryptedChatEnvelope {
  id: string;
  senderId: string;
  senderName: string;
  senderUsername?: string;
  timestamp: number;
  iv: string;
  ciphertext: string;
}

export interface PublicRoomSummary {
  id: string;
  name: string;
  hostName: string;
  visibility: 'public';
  viewerCount: number;
  maxViewers: number | null;
  partyStarted: boolean;
  sourceType: MediaSourceType;
  sourceTitle: string;
  previewImage?: string;
  currentPosition: number;
  createdAt: number;
}

export interface ScheduledParty {
  id: string;
  title: string;
  hostName: string;
  scheduledAt: string;
  rsvpCount: number;
  sourceTitle?: string;
  previewImage?: string;
}

export type PublicKeyJwk = Record<string, unknown>;

export interface FriendEntry {
  username: string;
  displayName: string;
  publicKeyJwk: PublicKeyJwk;
  status: 'accepted' | 'pending_in' | 'pending_out';
  online: boolean;
  lastSeen: number;
}

export interface DirectMessagePayload {
  id: string;
  fromUsername: string;
  toUsername: string;
  timestamp: number;
  iv: string;
  ciphertext: string;
}

export interface RoomInvitePayload {
  fromUsername: string;
  fromDisplayName: string;
  roomId: string;
  roomName: string;
  secret?: string;
  chatOnly?: boolean;
}

export interface RoomSettingsPayload {
  hostOnlyControls: boolean;
  roomLocked: boolean;
  maxViewers: number | null;
  burnAfterMs: number | null;
  autoCatchUpSync: boolean;
  autoPauseOnBuffer?: boolean;
  roomMode?: 'watch' | 'chat';
  audioMode?: boolean;
  chatEnabled: boolean;
  syncSubtitles: boolean;
  blockSpoilers: boolean;
}

export interface VoiceSignalPayload {
  kind: 'offer' | 'answer' | 'ice-candidate';
  sdp?: { type: 'offer' | 'answer' | 'pranswer' | 'rollback'; sdp?: string };
  candidate?: {
    candidate?: string;
    sdpMid?: string | null;
    sdpMLineIndex?: number | null;
    usernameFragment?: string | null;
  };
}

export type ClientMessage =
  | {
      type: 'room:join';
      roomId: string;
      displayName: string;
      authVerifier?: string;
      clientToken?: string;
      kickPin?: string;
    }
  | {
      type: 'sync:ping';
      t0: number;
    }
  | {
      type: 'playback:update';
      action: 'play' | 'pause' | 'seek' | 'rate' | 'media';
      position: number;
      playbackRate?: number;
      sourceType?: MediaSourceType;
      sourceUrl?: string;
      sourceTitle?: string;
    }
  | {
      type: 'playback:heartbeat';
      rttMs: number | null;
      driftMs: number | null;
      syncStatus: SyncStatus;
      localFileMatch?: string;
    }
  | {
      type: 'chat:send';
      envelope: EncryptedChatEnvelope;
    }
  | {
      type: 'room:settings';
      settings: Partial<RoomSettingsPayload>;
    }
  | {
      type: 'room:ready';
      isReady: boolean;
    }
  | {
      type: 'room:ready-reset';
    }
  | {
      type: 'room:start';
    }
  | {
      type: 'room:force-resync';
      position: number;
    }
  | {
      type: 'room:transfer-host';
      targetId: string;
    }
  | {
      type: 'room:kick';
      targetId: string;
      kickPin?: string;
    }
  | {
      type: 'room:admit';
      waitingId: string;
      kickPeerId?: string;
    }
  | {
      type: 'room:decline';
      waitingId: string;
    }
  | {
      type: 'room:end';
    }
  | {
      type: 'room:leave';
    }
  | {
      type: 'queue:add';
      item: Omit<QueueItem, 'id' | 'addedBy'>;
    }
  | {
      type: 'queue:set';
      items: Array<Omit<QueueItem, 'id' | 'addedBy'>>;
    }
  | {
      type: 'queue:add-batch';
      items: Array<Omit<QueueItem, 'id' | 'addedBy'>>;
    }
  | {
      type: 'queue:remove';
      itemId: string;
    }
  | {
      type: 'queue:reorder';
      itemId: string;
      direction: 'up' | 'down' | 'next';
    }
  | {
      type: 'queue:play';
      itemId: string;
    }
  | {
      type: 'queue:next';
    }
  | {
      type: 'queue:vote';
      itemId: string;
    }
  | {
      type: 'subtitle:set';
      track: SubtitleTrackPayload | null;
    }
  | {
      type: 'voice:state';
      voiceActive: boolean;
      isMuted: boolean;
    }
  | {
      type: 'voice:signal';
      targetId: string;
      signal: VoiceSignalPayload;
    }
  | {
      type: 'p2p:signal';
      targetId: string;
      signal: VoiceSignalPayload;
    }
  | {
      type: 'chat:typing';
      isTyping: boolean;
      action?: 'typing' | 'recording' | 'media';
    }
  | {
      type: 'chat:presence';
      inChat: boolean;
    }
  | {
      type: 'chat:media-opened';
      msgId: string;
    }
  | {
      type: 'chat:seen';
      msgId: string;
    }
  | {
      type: 'chat:delete';
      msgId: string;
    }
  | {
      type: 'chat:screenshot';
    }
  | {
      type: 'chat:clear';
    }
  | {
      type: 'social:auth';
      userToken: string;
      username: string;
      sessionId?: string;
    }
  | {
      type: 'dm:send';
      toUsername: string;
      id: string;
      iv: string;
      ciphertext: string;
      timestamp: number;
    }
  | {
      type: 'room:invite';
      toUsername: string;
      roomId: string;
      roomName: string;
      secret?: string;
      chatOnly?: boolean;
    }
  | {
      type: 'room:rename';
      name: string;
    };

export type ServerMessage =
  | {
      type: 'room:joined';
      roomId: string;
      roomName: string;
      visibility: RoomVisibility;
      participantId: string;
      hostId: string;
      partyStarted: boolean;
      settings: RoomSettingsPayload;
      playbackState: PlaybackState;
      participants: ParticipantInfo[];
      queue: QueueItem[];
      subtitleTrack: SubtitleTrackPayload | null;
    }
  | {
      type: 'room:started';
      playbackState: PlaybackState;
    }
  | {
      type: 'room:error';
      code: string;
      message: string;
    }
  | {
      type: 'room:kicked';
      reason: string;
    }
  | {
      type: 'room:ended';
      reason: string;
    }
  | {
      type: 'room:waiting';
      reason: 'full' | 'removed';
      message: string;
      pinRequired?: boolean;
      pinError?: string;
    }
  | {
      type: 'room:knock-request';
      waitingId: string;
      displayName: string;
      reason: 'full' | 'removed';
    }
  | {
      type: 'room:knock-resolved';
      waitingId: string;
    }
  | {
      type: 'sync:pong';
      t0: number;
      serverTime: number;
    }
  | {
      type: 'playback:state';
      playbackState: PlaybackState;
      triggeredBy: string;
    }
  | {
      type: 'participants:update';
      participants: ParticipantInfo[];
      hostId: string;
      partyStarted: boolean;
      settings: RoomSettingsPayload;
    }
  | {
      type: 'queue:update';
      queue: QueueItem[];
    }
  | {
      type: 'subtitle:update';
      track: SubtitleTrackPayload | null;
    }
  | {
      type: 'chat:message';
      envelope: EncryptedChatEnvelope;
    }
  | {
      type: 'system:notice';
      text: string;
      timestamp: number;
    }
  | {
      type: 'voice:signal';
      fromId: string;
      signal: VoiceSignalPayload;
    }
  | {
      type: 'p2p:signal';
      fromId: string;
      signal: VoiceSignalPayload;
    }
  | {
      type: 'chat:typing';
      senderId: string;
      senderName: string;
      isTyping: boolean;
      action?: 'typing' | 'recording' | 'media';
    }
  | {
      type: 'chat:media-opened';
      msgId: string;
      viewerId: string;
      viewerName: string;
    }
  | {
      type: 'chat:seen';
      msgId: string;
      viewerId: string;
      viewerName: string;
    }
  | {
      type: 'chat:delete';
      msgId: string;
    }
  | {
      type: 'chat:screenshot';
    }
  | {
      type: 'chat:clear';
    }
  | {
      type: 'friend:presence';
      username: string;
      online: boolean;
      lastSeen: number;
    }
  | {
      type: 'friend:update';
    }
  | {
      type: 'friend:ping';
      fromUsername: string;
      fromDisplayName: string;
    }
  | {
      type: 'social:kicked';
      reason: string;
    }
  | {
      type: 'room:renamed';
      roomName: string;
    }
  | {
      type: 'dm:receive';
      id: string;
      fromUsername: string;
      toUsername: string;
      timestamp: number;
      iv: string;
      ciphertext: string;
    }
  | {
      type: 'room:invite';
      fromUsername: string;
      fromDisplayName: string;
      roomId: string;
      roomName: string;
      secret?: string;
      chatOnly?: boolean;
    }
  | {
      type: 'admin:toast';
      text: string;
      severity: 'info' | 'warning';
      timestamp: number;
    };
