import http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { nanoid } from 'nanoid';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ClientMessage, MediaSourceType, RoomVisibility } from '../shared/protocol.ts';
import { isValidMediaUrl, RoomManager, sanitizeText, type PeerConnection, type Room } from './roomManager.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3001;
const IS_PROD = process.env.NODE_ENV === 'production';

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const roomManager = new RoomManager();

// Hardened security headers
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'", 'https://www.youtube.com', 'https://s.ytimg.com'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        mediaSrc: ["'self'", 'blob:', 'data:', 'https:', 'http:'],
        frameSrc: ["'self'", 'https://www.youtube.com', 'https://www.youtube-nocookie.com', 'https://drive.google.com', 'https://docs.google.com'],
        connectSrc: ["'self'", 'ws:', 'wss:', 'https:', 'http:'],
      },
    },
    crossOriginEmbedderPolicy: false,
  }),
);

app.use(express.json({ limit: '16kb' }));

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 90,
  standardHeaders: true,
  legacyHeaders: false,
});

const strictRoomLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 25,
  message: { error: 'Too many room requests. Please wait a minute.' },
  standardHeaders: true,
  legacyHeaders: false,
});

app.use('/api', apiLimiter);

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, serverTime: Date.now() });
});

// Range-supporting Google Drive stream proxy
app.get('/api/gdrive/:fileId', async (req, res) => {
  const fileId = String(req.params.fileId);
  if (!/^[a-zA-Z0-9_-]{10,64}$/.test(fileId)) {
    res.status(400).json({ error: 'Invalid Google Drive file ID.' });
    return;
  }

  const rangeHeader = req.headers.range;
  const fetchHeaders: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  };
  if (rangeHeader) {
    fetchHeaders.Range = rangeHeader;
  }

  try {
    let targetUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;
    let upstream = await fetch(targetUrl, { headers: fetchHeaders, redirect: 'follow' });

    const contentType = upstream.headers.get('content-type') || '';
    if (contentType.includes('text/html')) {
      const html = await upstream.text();
      const uuidMatch = html.match(/name="uuid"\s+value="([^"]+)"/);
      const confirmMatch = html.match(/name="confirm"\s+value="([^"]+)"/);
      if (uuidMatch?.[1]) {
        const confirmVal = confirmMatch?.[1] || 't';
        targetUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=${encodeURIComponent(confirmVal)}&uuid=${encodeURIComponent(uuidMatch[1])}`;
        upstream = await fetch(targetUrl, { headers: fetchHeaders, redirect: 'follow' });
      } else {
        res.status(502).json({ error: 'Google Drive file is not publicly accessible or requires sign-in.' });
        return;
      }
    }

    const finalType = upstream.headers.get('content-type') || 'video/mp4';
    if (finalType.includes('text/html') || !upstream.body) {
      res.status(502).json({ error: 'Google Drive did not return a playable video stream.' });
      return;
    }

    res.status(upstream.status);
    res.setHeader('Content-Type', finalType.startsWith('video/') ? finalType : 'video/mp4');
    res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);

    const nodeStream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
    req.on('close', () => nodeStream.destroy());
    nodeStream.pipe(res);
  } catch {
    if (!res.headersSent) {
      res.status(502).json({ error: 'Failed to stream from Google Drive.' });
    }
  }
});

// List public rooms only
app.get('/api/rooms', (_req, res) => {
  res.json({ rooms: roomManager.listPublicRooms() });
});

// Scheduled parties
app.get('/api/scheduled', (_req, res) => {
  res.json({ scheduled: roomManager.listScheduled() });
});

app.post('/api/scheduled', strictRoomLimiter, (req, res) => {
  const { title, hostName, scheduledAt, sourceTitle } = req.body as {
    title?: string;
    hostName?: string;
    scheduledAt?: string;
    sourceTitle?: string;
  };
  const created = roomManager.createScheduled(
    title ?? 'Watch Party',
    hostName ?? 'Host',
    scheduledAt ?? 'Tonight • 8:00 PM',
    sourceTitle,
  );
  res.status(201).json({ party: created });
});

app.post('/api/scheduled/:id/rsvp', (req, res) => {
  const { going } = req.body as { going?: boolean };
  const updated = roomManager.toggleRsvp(String(req.params.id), going ? 1 : -1);
  if (!updated) {
    res.status(404).json({ error: 'Scheduled party not found.' });
    return;
  }
  res.json({ party: updated });
});

app.delete('/api/scheduled/:id', (req, res) => {
  const removed = roomManager.deleteScheduled(String(req.params.id));
  if (!removed) {
    res.status(404).json({ error: 'Scheduled party not found.' });
    return;
  }
  res.json({ ok: true });
});

// Get room metadata
app.get('/api/rooms/:id', (req, res) => {
  const room = roomManager.getRoom(String(req.params.id));
  if (!room) {
    res.status(404).json({ error: 'Room not found or expired.' });
    return;
  }
  res.json({
    id: room.id,
    name: room.name,
    visibility: room.visibility,
    viewerCount: room.peers.size,
    roomLocked: room.settings.roomLocked,
  });
});

// Create a public or private room
app.post('/api/rooms', strictRoomLimiter, (req, res) => {
  try {
    const {
      name,
      visibility,
      authVerifier,
      maxViewers,
      hostOnlyControls,
      startInLobby,
      chatOnly,
      sourceType,
      sourceUrl,
      sourceTitle,
    } = req.body as {
      name?: string;
      visibility?: RoomVisibility;
      authVerifier?: string;
      maxViewers?: number | null;
      hostOnlyControls?: boolean;
      startInLobby?: boolean;
      chatOnly?: boolean;
      sourceType?: MediaSourceType;
      sourceUrl?: string;
      sourceTitle?: string;
    };

    const room = roomManager.createRoom({
      name: name ?? (chatOnly ? 'Private Chat' : 'Watch Party'),
      visibility: chatOnly ? 'private' : visibility === 'private' ? 'private' : 'public',
      authVerifier,
      maxViewers,
      hostOnlyControls,
      startInLobby: chatOnly ? false : startInLobby,
      chatOnly: Boolean(chatOnly),
      sourceType,
      sourceUrl,
      sourceTitle,
    });

    res.status(201).json({
      roomId: room.id,
      name: room.name,
      visibility: room.visibility,
      createdAt: room.createdAt,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create room.' });
  }
});

// Verify private room passphrase verifier
app.post('/api/rooms/:id/verify', strictRoomLimiter, (req, res) => {
  const room = roomManager.getRoom(String(req.params.id));
  if (!room) {
    res.status(404).json({ valid: false, error: 'Room not found.' });
    return;
  }
  const { authVerifier } = req.body as { authVerifier?: string };
  const valid = roomManager.verifyRoomAccess(room.id, authVerifier);
  if (!valid) {
    res.status(403).json({ valid: false, error: 'Invalid room passphrase or invite key.' });
    return;
  }
  res.json({ valid: true, roomName: room.name, visibility: room.visibility });
});

// Serve static frontend in production
if (IS_PROD) {
  const distDir = path.resolve(__dirname, '../dist');
  app.use(express.static(distDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: 10 * 1024 * 1024,
  perMessageDeflate: false,
});

const ALLOWED_SOURCE_TYPES = new Set<MediaSourceType>(['none', 'youtube', 'gdrive', 'url', 'hls', 'local']);

function checkPeerRateLimit(peer: PeerConnection): boolean {
  const now = Date.now();
  peer.msgTimestamps = peer.msgTimestamps.filter((t) => now - t < 5000);
  if (peer.msgTimestamps.length >= 45) {
    return false;
  }
  peer.msgTimestamps.push(now);
  return true;
}

function broadcastParticipants(room: Room, excludePeerId?: string) {
  roomManager.broadcast(
    room,
    {
      type: 'participants:update',
      participants: roomManager.getParticipantList(room),
      hostId: room.hostId,
      partyStarted: room.partyStarted,
      settings: { ...room.settings },
    },
    excludePeerId,
  );
}

function loadMediaIntoRoom(
  room: Room,
  sourceType: MediaSourceType,
  sourceUrl: string,
  sourceTitle: string,
  triggeredBy: string,
) {
  const now = Date.now();
  room.playbackState.sourceType = sourceType;
  room.playbackState.sourceUrl = sourceUrl;
  room.playbackState.sourceTitle = sanitizeText(sourceTitle, 120, 'Shared Media');
  room.playbackState.basePosition = 0;
  room.playbackState.isPlaying = false;
  room.playbackState.playbackRate = 1;
  room.playbackState.updatedAtServerTime = now;
  room.subtitleTrack = null;

  for (const p of room.peers.values()) {
    p.isReady = p.id === room.hostId;
  }

  roomManager.broadcast(room, { type: 'subtitle:update', track: null });
  roomManager.broadcast(room, {
    type: 'playback:state',
    playbackState: { ...room.playbackState },
    triggeredBy,
  });
  broadcastParticipants(room);
}

wss.on('connection', (ws: WebSocket, req) => {
  req.socket?.setNoDelay?.(true);
  let currentRoom: Room | null = null;
  let currentPeer: PeerConnection | null = null;
  let intentionalLeave = false;

  ws.on('message', (raw) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw.toString('utf8')) as ClientMessage;
    } catch {
      return;
    }

    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'sync:ping') {
      if (typeof msg.t0 === 'number' && Number.isFinite(msg.t0)) {
        ws.send(JSON.stringify({ type: 'sync:pong', t0: msg.t0, serverTime: Date.now() }));
      }
      return;
    }

    if (msg.type === 'room:join') {
      if (currentRoom && currentPeer) {
        roomManager.removePeer(currentRoom, currentPeer.id);
      }

      const room = roomManager.getRoom(msg.roomId);
      if (!room) {
        ws.send(JSON.stringify({ type: 'room:error', code: 'NOT_FOUND', message: 'Party code does not exist or has expired.' }));
        return;
      }

      if (!roomManager.verifyRoomAccess(room.id, msg.authVerifier)) {
        ws.send(JSON.stringify({ type: 'room:error', code: 'UNAUTHORIZED', message: 'Invalid passphrase or party key.' }));
        return;
      }

      if (room.settings.roomLocked && room.peers.size > 0) {
        ws.send(JSON.stringify({ type: 'room:error', code: 'LOCKED', message: 'This party is locked by the host.' }));
        return;
      }

      if (room.settings.maxViewers && room.peers.size >= room.settings.maxViewers) {
        ws.send(JSON.stringify({ type: 'room:error', code: 'FULL', message: `Party is full (${room.settings.maxViewers}/${room.settings.maxViewers} joined).` }));
        return;
      }

      const peer = roomManager.addPeer(room, ws, msg.displayName);
      currentRoom = room;
      currentPeer = peer;

      roomManager.sendToPeer(peer, {
        type: 'room:joined',
        roomId: room.id,
        roomName: room.name,
        visibility: room.visibility,
        participantId: peer.id,
        hostId: room.hostId,
        partyStarted: room.partyStarted,
        settings: { ...room.settings },
        playbackState: room.playbackState,
        participants: roomManager.getParticipantList(room),
        queue: [...room.queue],
        subtitleTrack: room.subtitleTrack,
      });

      broadcastParticipants(room, peer.id);

      roomManager.broadcast(room, {
        type: 'system:notice',
        text: `${peer.displayName} joined the party`,
        timestamp: Date.now(),
      });
      return;
    }

    if (!currentRoom || !currentPeer) return;
    if (!checkPeerRateLimit(currentPeer)) {
      roomManager.sendToPeer(currentPeer, {
        type: 'room:error',
        code: 'RATE_LIMIT',
        message: 'Rate limit exceeded. Slow down.',
      });
      return;
    }

    switch (msg.type) {
      case 'playback:heartbeat': {
        const prevStatus = currentPeer.syncStatus;
        currentPeer.rttMs = typeof msg.rttMs === 'number' && Number.isFinite(msg.rttMs) ? Math.round(msg.rttMs) : null;
        currentPeer.driftMs = typeof msg.driftMs === 'number' && Number.isFinite(msg.driftMs) ? Math.round(msg.driftMs) : null;
        currentPeer.syncStatus = msg.syncStatus;
        if (typeof msg.localFileMatch === 'string') {
          currentPeer.localFileMatch = sanitizeText(msg.localFileMatch, 80);
        } else if (msg.localFileMatch === undefined) {
          currentPeer.localFileMatch = undefined;
        }
        if (
          currentRoom.settings.autoPauseOnBuffer &&
          msg.syncStatus === 'buffering' &&
          prevStatus !== 'buffering' &&
          currentRoom.playbackState.isPlaying &&
          Date.now() - currentRoom.playbackState.updatedAtServerTime > 3000
        ) {
          const now = Date.now();
          const st = currentRoom.playbackState;
          const elapsed = Math.max(0, (now - st.updatedAtServerTime) / 1000) * (st.playbackRate || 1);
          st.basePosition = st.basePosition + elapsed;
          st.isPlaying = false;
          st.updatedAtServerTime = now;
          roomManager.broadcast(currentRoom, {
            type: 'playback:state',
            playbackState: { ...st },
            triggeredBy: `${currentPeer.displayName} (Buffering)`,
          });
          roomManager.broadcast(currentRoom, {
            type: 'system:notice',
            text: `Paused briefly while ${currentPeer.displayName} buffers…`,
            timestamp: now,
          });
        }
        broadcastParticipants(currentRoom);
        break;
      }

      case 'playback:update': {
        if (currentRoom.settings.hostOnlyControls && currentPeer.id !== currentRoom.hostId) {
          roomManager.sendToPeer(currentPeer, {
            type: 'room:error',
            code: 'HOST_ONLY',
            message: 'Host has locked playback controls.',
          });
          return;
        }

        const pos = typeof msg.position === 'number' && Number.isFinite(msg.position) && msg.position >= 0 ? msg.position : 0;
        const now = Date.now();
        const state = currentRoom.playbackState;

        if (msg.action === 'media') {
          const nextType = msg.sourceType && ALLOWED_SOURCE_TYPES.has(msg.sourceType) ? msg.sourceType : 'none';
          const nextUrl = sanitizeText(msg.sourceUrl ?? '', 2048);
          if (!isValidMediaUrl(nextType, nextUrl)) {
            roomManager.sendToPeer(currentPeer, {
              type: 'room:error',
              code: 'INVALID_URL',
              message: 'Invalid or unsupported media URL.',
            });
            return;
          }
          loadMediaIntoRoom(currentRoom, nextType, nextUrl, msg.sourceTitle ?? 'Shared Media', currentPeer.displayName);
          roomManager.broadcast(currentRoom, {
            type: 'system:notice',
            text: `${currentPeer.displayName} loaded ${currentRoom.playbackState.sourceTitle}`,
            timestamp: now,
          });
          return;
        } else if (msg.action === 'play') {
          state.basePosition = pos;
          state.isPlaying = true;
          state.updatedAtServerTime = now;
        } else if (msg.action === 'pause') {
          state.basePosition = pos;
          state.isPlaying = false;
          state.updatedAtServerTime = now;
        } else if (msg.action === 'seek') {
          state.basePosition = pos;
          state.updatedAtServerTime = now;
        } else if (msg.action === 'rate') {
          const rate = typeof msg.playbackRate === 'number' && msg.playbackRate >= 0.25 && msg.playbackRate <= 2 ? msg.playbackRate : 1;
          state.basePosition = pos;
          state.playbackRate = rate;
          state.updatedAtServerTime = now;
        }

        roomManager.broadcast(currentRoom, {
          type: 'playback:state',
          playbackState: { ...state },
          triggeredBy: currentPeer.displayName,
        });
        break;
      }

      case 'room:start': {
        if (currentPeer.id !== currentRoom.hostId) return;
        currentRoom.partyStarted = true;
        if (currentRoom.playbackState.sourceType !== 'none') {
          currentRoom.playbackState.isPlaying = true;
          currentRoom.playbackState.updatedAtServerTime = Date.now();
        }
        roomManager.broadcast(currentRoom, {
          type: 'room:started',
          playbackState: { ...currentRoom.playbackState },
        });
        broadcastParticipants(currentRoom);
        roomManager.broadcast(currentRoom, {
          type: 'system:notice',
          text: `${currentPeer.displayName} started the watch party`,
          timestamp: Date.now(),
        });
        break;
      }

      case 'room:force-resync': {
        if (currentPeer.id !== currentRoom.hostId) return;
        const pos = typeof msg.position === 'number' && Number.isFinite(msg.position) && msg.position >= 0 ? msg.position : 0;
        currentRoom.playbackState.basePosition = pos;
        currentRoom.playbackState.updatedAtServerTime = Date.now();
        roomManager.broadcast(currentRoom, {
          type: 'playback:state',
          playbackState: { ...currentRoom.playbackState },
          triggeredBy: currentPeer.displayName,
        });
        roomManager.broadcast(currentRoom, {
          type: 'system:notice',
          text: `${currentPeer.displayName} triggered a global resync`,
          timestamp: Date.now(),
        });
        break;
      }

      case 'chat:send': {
        if (!currentRoom.settings.chatEnabled && currentPeer.id !== currentRoom.hostId) return;
        const env = msg.envelope;
        if (
          !env ||
          typeof env.id !== 'string' ||
          typeof env.iv !== 'string' ||
          typeof env.ciphertext !== 'string' ||
          env.ciphertext.length > 9_000_000
        ) {
          return;
        }

        roomManager.broadcast(currentRoom, {
          type: 'chat:message',
          envelope: {
            id: sanitizeText(env.id, 64),
            senderId: currentPeer.id,
            senderName: currentPeer.displayName,
            timestamp: typeof env.timestamp === 'number' ? env.timestamp : Date.now(),
            iv: env.iv,
            ciphertext: env.ciphertext,
          },
        });
        break;
      }

      case 'room:settings': {
        const s = msg.settings || {};
        const isOnlyRoomMode =
          Object.keys(s).length === 1 && (s.roomMode === 'watch' || s.roomMode === 'chat');
        const allowedForRoomMode =
          isOnlyRoomMode && (!currentRoom.settings.hostOnlyControls || currentPeer.id === currentRoom.hostId);
        if (currentPeer.id !== currentRoom.hostId && !allowedForRoomMode) return;
        const prevLocked = currentRoom.settings.roomLocked;
        const prevBurn = currentRoom.settings.burnAfterMs;
        if (typeof s.hostOnlyControls === 'boolean') currentRoom.settings.hostOnlyControls = s.hostOnlyControls;
        if (typeof s.roomLocked === 'boolean') currentRoom.settings.roomLocked = s.roomLocked;
        if (typeof s.autoCatchUpSync === 'boolean') currentRoom.settings.autoCatchUpSync = s.autoCatchUpSync;
        if (typeof s.autoPauseOnBuffer === 'boolean') currentRoom.settings.autoPauseOnBuffer = s.autoPauseOnBuffer;
        if (s.roomMode === 'watch' || s.roomMode === 'chat') currentRoom.settings.roomMode = s.roomMode;
        if (typeof s.chatEnabled === 'boolean') currentRoom.settings.chatEnabled = s.chatEnabled;
        if (typeof s.syncSubtitles === 'boolean') currentRoom.settings.syncSubtitles = s.syncSubtitles;
        if (typeof s.blockSpoilers === 'boolean') currentRoom.settings.blockSpoilers = s.blockSpoilers;
        if (s.maxViewers === null || (typeof s.maxViewers === 'number' && Number.isFinite(s.maxViewers) && s.maxViewers >= 1)) {
          currentRoom.settings.maxViewers = s.maxViewers === null ? null : Math.floor(s.maxViewers);
        }
        if (s.burnAfterMs === null || (typeof s.burnAfterMs === 'number' && s.burnAfterMs >= 10_000)) {
          currentRoom.settings.burnAfterMs = s.burnAfterMs;
        }

        broadcastParticipants(currentRoom);
        if (typeof s.roomLocked === 'boolean' && s.roomLocked !== prevLocked) {
          roomManager.broadcast(currentRoom, {
            type: 'system:notice',
            text: `${currentPeer.displayName} ${s.roomLocked ? 'locked' : 'unlocked'} the room`,
            timestamp: Date.now(),
          });
        }
        if (s.burnAfterMs !== undefined && s.burnAfterMs !== prevBurn && s.burnAfterMs !== null) {
          const mins = Math.round(s.burnAfterMs / 60_000);
          const label = mins >= 60 ? `${Math.round(mins / 60)}h` : `${mins}m`;
          roomManager.broadcast(currentRoom, {
            type: 'system:notice',
            text: `${currentPeer.displayName} set auto-delete timer to ${label}`,
            timestamp: Date.now(),
          });
        }
        break;
      }

      case 'room:ready': {
        currentPeer.isReady = Boolean(msg.isReady);
        broadcastParticipants(currentRoom);
        break;
      }

      case 'room:ready-reset': {
        if (currentPeer.id !== currentRoom.hostId) return;
        for (const p of currentRoom.peers.values()) {
          p.isReady = p.id === currentRoom.hostId;
        }
        broadcastParticipants(currentRoom);
        break;
      }

      case 'room:transfer-host': {
        if (currentPeer.id !== currentRoom.hostId) return;
        const target = currentRoom.peers.get(msg.targetId);
        if (!target) return;
        currentRoom.hostId = target.id;
        broadcastParticipants(currentRoom);
        roomManager.broadcast(currentRoom, {
          type: 'system:notice',
          text: `${target.displayName} is now the host`,
          timestamp: Date.now(),
        });
        break;
      }

      case 'room:kick': {
        if (currentPeer.id !== currentRoom.hostId) return;
        if (msg.targetId === currentPeer.id) return;
        const target = currentRoom.peers.get(msg.targetId);
        if (!target) return;
        roomManager.sendToPeer(target, {
          type: 'room:kicked',
          reason: 'Removed by the host.',
        });
        target.ws.close(4003, 'Kicked by host');
        break;
      }

      case 'room:end': {
        if (currentPeer.id !== currentRoom.hostId) return;
        const roomToDestroy = currentRoom;
        roomManager.broadcast(roomToDestroy, {
          type: 'room:ended',
          reason: 'The host ended the party. All room data has been wiped.',
        });
        for (const peer of roomToDestroy.peers.values()) {
          peer.ws.close(4000, 'Party ended');
        }
        roomManager.destroyRoom(roomToDestroy.id);
        break;
      }

      case 'room:leave': {
        intentionalLeave = true;
        ws.close(4001, 'Left party');
        break;
      }

      case 'queue:add': {
        if (currentRoom.settings.hostOnlyControls && currentPeer.id !== currentRoom.hostId) return;
        const item = msg.item;
        if (!item || !ALLOWED_SOURCE_TYPES.has(item.sourceType) || !isValidMediaUrl(item.sourceType, item.sourceUrl)) return;
        if (currentRoom.queue.length >= 50) return;

        currentRoom.queue.push({
          id: nanoid(8),
          sourceType: item.sourceType,
          sourceUrl: sanitizeText(item.sourceUrl, 2048),
          sourceTitle: sanitizeText(item.sourceTitle, 120, 'Queued Video'),
          addedBy: currentPeer.displayName,
        });
        roomManager.broadcast(currentRoom, {
          type: 'queue:update',
          queue: [...currentRoom.queue],
        });
        break;
      }

      case 'queue:remove': {
        if (currentRoom.settings.hostOnlyControls && currentPeer.id !== currentRoom.hostId) return;
        currentRoom.queue = currentRoom.queue.filter((q) => q.id !== msg.itemId);
        roomManager.broadcast(currentRoom, {
          type: 'queue:update',
          queue: [...currentRoom.queue],
        });
        break;
      }

      case 'queue:play': {
        if (currentRoom.settings.hostOnlyControls && currentPeer.id !== currentRoom.hostId) return;
        const idx = currentRoom.queue.findIndex((q) => q.id === msg.itemId);
        if (idx === -1) return;
        const [chosen] = currentRoom.queue.splice(idx, 1);
        roomManager.broadcast(currentRoom, {
          type: 'queue:update',
          queue: [...currentRoom.queue],
        });
        loadMediaIntoRoom(currentRoom, chosen.sourceType, chosen.sourceUrl, chosen.sourceTitle, currentPeer.displayName);
        break;
      }

      case 'queue:next': {
        if (currentPeer.id !== currentRoom.hostId) return;
        if (currentRoom.queue.length === 0) return;
        let bestIdx = 0;
        let bestVotes = currentRoom.queue[0].votes?.length ?? 0;
        for (let i = 1; i < currentRoom.queue.length; i++) {
          const v = currentRoom.queue[i].votes?.length ?? 0;
          if (v > bestVotes) {
            bestVotes = v;
            bestIdx = i;
          }
        }
        const [nextItem] = currentRoom.queue.splice(bestIdx, 1);
        roomManager.broadcast(currentRoom, {
          type: 'queue:update',
          queue: [...currentRoom.queue],
        });
        loadMediaIntoRoom(currentRoom, nextItem.sourceType, nextItem.sourceUrl, nextItem.sourceTitle, 'Queue');
        break;
      }

      case 'queue:vote': {
        const item = currentRoom.queue.find((q) => q.id === msg.itemId);
        if (!item) return;
        const votes = new Set(item.votes ?? []);
        if (votes.has(currentPeer.id)) votes.delete(currentPeer.id);
        else votes.add(currentPeer.id);
        item.votes = Array.from(votes);
        roomManager.broadcast(currentRoom, {
          type: 'queue:update',
          queue: [...currentRoom.queue],
        });
        break;
      }

      case 'subtitle:set': {
        if (currentRoom.settings.hostOnlyControls && currentPeer.id !== currentRoom.hostId) return;
        if (!currentRoom.settings.syncSubtitles && currentPeer.id !== currentRoom.hostId) return;
        if (msg.track && msg.track.vttText.length > 500_000) return;
        currentRoom.subtitleTrack = msg.track
          ? { name: sanitizeText(msg.track.name, 80, 'Subtitles'), vttText: msg.track.vttText }
          : null;
        roomManager.broadcast(currentRoom, {
          type: 'subtitle:update',
          track: currentRoom.subtitleTrack,
        });
        break;
      }

      case 'voice:state': {
        currentPeer.voiceActive = Boolean(msg.voiceActive);
        currentPeer.isMuted = Boolean(msg.isMuted);
        broadcastParticipants(currentRoom);
        break;
      }

      case 'voice:signal': {
        const target = currentRoom.peers.get(msg.targetId);
        if (target) {
          roomManager.sendToPeer(target, {
            type: 'voice:signal',
            fromId: currentPeer.id,
            signal: msg.signal,
          });
        }
        break;
      }

      case 'p2p:signal': {
        const target = currentRoom.peers.get(msg.targetId);
        if (target) {
          roomManager.sendToPeer(target, {
            type: 'p2p:signal',
            fromId: currentPeer.id,
            signal: msg.signal,
          });
        }
        break;
      }

      case 'chat:typing': {
        roomManager.broadcast(
          currentRoom,
          {
            type: 'chat:typing',
            senderId: currentPeer.id,
            senderName: currentPeer.displayName,
            isTyping: Boolean(msg.isTyping),
            action: msg.action,
          },
          currentPeer.id,
        );
        break;
      }

      case 'chat:presence': {
        currentPeer.inChat = Boolean(msg.inChat);
        broadcastParticipants(currentRoom);
        break;
      }

      case 'chat:media-opened': {
        if (typeof msg.msgId !== 'string') return;
        roomManager.broadcast(
          currentRoom,
          {
            type: 'chat:media-opened',
            msgId: sanitizeText(msg.msgId, 80),
            viewerId: currentPeer.id,
            viewerName: currentPeer.displayName,
          },
          currentPeer.id,
        );
        break;
      }

      case 'chat:seen': {
        if (typeof msg.msgId !== 'string') return;
        roomManager.broadcast(
          currentRoom,
          {
            type: 'chat:seen',
            msgId: sanitizeText(msg.msgId, 80),
            viewerId: currentPeer.id,
            viewerName: currentPeer.displayName,
          },
          currentPeer.id,
        );
        break;
      }

      case 'chat:delete': {
        if (typeof msg.msgId !== 'string') return;
        const cleanId = sanitizeText(msg.msgId, 80);
        if (!cleanId.startsWith(`${currentPeer.id}-`) && currentPeer.id !== currentRoom.hostId) {
          return;
        }
        roomManager.broadcast(currentRoom, {
          type: 'chat:delete',
          msgId: cleanId,
        });
        break;
      }

      case 'chat:screenshot': {
        roomManager.broadcast(currentRoom, {
          type: 'system:notice',
          text: `${currentPeer.displayName.toUpperCase()} TOOK A SCREENSHOT!`,
          timestamp: Date.now(),
        });
        break;
      }

      case 'chat:clear': {
        roomManager.broadcast(currentRoom, {
          type: 'chat:clear',
        });
        break;
      }
    }
  });

  ws.on('close', () => {
    if (currentRoom && currentPeer) {
      const leftName = currentPeer.displayName;
      const room = currentRoom;
      roomManager.removePeer(room, currentPeer.id, intentionalLeave);
      if (room.peers.size > 0) {
        broadcastParticipants(room);
        roomManager.broadcast(room, {
          type: 'system:notice',
          text: `${leftName} left the party`,
          timestamp: Date.now(),
        });
      }
    }
  });
});

server.listen(PORT, () => {
  console.log(`SyncWave server listening on http://localhost:${PORT}`);
});
