import { describe, expect, it } from 'vitest';
import {
  computeKeyFingerprint,
  decryptChatMessage,
  decryptChatPayload,
  deriveAuthVerifier,
  deriveRoomKey,
  encryptChatMessage,
  encryptChatPayload,
} from '../src/lib/crypto.ts';
import { srtToVtt } from '../src/lib/subtitleUtils.ts';
import {
  ClockSyncTracker,
  computeTargetPosition,
  evaluateSyncCorrection,
} from '../src/lib/syncEngine.ts';
import {
  extractGoogleDriveFileId,
  extractYouTubePlaylistId,
  extractYouTubeVideoId,
  parseMediaUrl,
} from '../src/lib/mediaUtils.ts';
import { RoomManager } from '../server/roomManager.ts';
import { SocialStore } from '../server/socialStore.ts';

describe('E2EE Cryptography', () => {
  it('derives matching keys and fingerprints for identical passphrases and encrypts/decrypts with AAD', async () => {
    const roomId = 'room_abc123';
    const passphrase = 'correct-horse-battery-staple';

    const verifierA = await deriveAuthVerifier(passphrase);
    const verifierB = await deriveAuthVerifier(passphrase);
    expect(verifierA).toBe(verifierB);
    expect(verifierA).toHaveLength(64);

    const keyA = await deriveRoomKey(roomId, passphrase);
    const keyB = await deriveRoomKey(roomId, passphrase);
    const fpA = await computeKeyFingerprint(keyA);
    const fpB = await computeKeyFingerprint(keyB);
    expect(fpA).toBe(fpB);

    const timestamp = 1700000000000;
    const { iv, ciphertext } = await encryptChatMessage(keyA, roomId, 'peer1', timestamp, 'Hello secret world!');
    const decrypted = await decryptChatMessage(keyB, roomId, 'peer1', timestamp, iv, ciphertext);
    expect(decrypted).toBe('Hello secret world!');

    // Tampering with senderId (AAD) must fail
    await expect(
      decryptChatMessage(keyB, roomId, 'attacker', timestamp, iv, ciphertext),
    ).rejects.toThrow();

    // Wrong passphrase must fail
    const wrongKey = await deriveRoomKey(roomId, 'wrong-passphrase');
    await expect(
      decryptChatMessage(wrongKey, roomId, 'peer1', timestamp, iv, ciphertext),
    ).rejects.toThrow();
  });
});

describe('Precision Sync Engine', () => {
  it('rejects high-RTT jitter spikes in clock offset estimation', () => {
    const tracker = new ClockSyncTracker();
    // True offset = +500ms
    tracker.addSample(1000, 1020, 1510); // rtt 20, offset 500
    tracker.addSample(2000, 2024, 2512); // rtt 24, offset 500
    tracker.addSample(3000, 3400, 3500); // rtt 400 (spike!), offset 300
    tracker.addSample(4000, 4018, 4509); // rtt 18, offset 500

    expect(tracker.getBestOffsetMs()).toBe(500);
  });

  it('computes target playback position and adaptive corrections', () => {
    const state = {
      sourceType: 'url' as const,
      sourceUrl: 'https://example.com/video.mp4',
      sourceTitle: 'Sample',
      isPlaying: true,
      basePosition: 10,
      updatedAtServerTime: 10000,
      playbackRate: 1,
    };

    expect(computeTargetPosition(state, 15000)).toBe(15);

    expect(evaluateSyncCorrection(14.92, 15.0, true, 1, true).kind).toBe('none');
    const nudge = evaluateSyncCorrection(14.3, 15.0, true, 1, true);
    expect(nudge.kind).toBe('rate-nudge');
    if (nudge.kind === 'rate-nudge') {
      expect(nudge.rate).toBeGreaterThan(1);
    }

    const seek = evaluateSyncCorrection(12.0, 15.0, true, 1, true);
    expect(seek.kind).toBe('hard-seek');
  });
});

describe('Media URL Parser', () => {
  it('parses YouTube, HLS, and direct URLs and rejects unsafe schemes', () => {
    expect(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('https://youtube.com/shorts/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');

    expect(parseMediaUrl('https://cdn.example.com/live/stream.m3u8')?.sourceType).toBe('hls');
    expect(parseMediaUrl('https://cdn.example.com/movie.mp4')?.sourceType).toBe('url');
    expect(extractGoogleDriveFileId('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view?usp=sharing')).toBe('1AbCdEfGhIjKlMnOpQrStUvWxYz');
    expect(parseMediaUrl('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view')).toEqual({
      sourceType: 'gdrive',
      sourceUrl: '/api/gdrive/1AbCdEfGhIjKlMnOpQrStUvWxYz',
      sourceTitle: 'Google Drive (1AbCdEfG…)',
    });
    expect(parseMediaUrl('javascript:alert(1)')).toBeNull();

    expect(extractYouTubePlaylistId('https://www.youtube.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI')).toBe(
      'PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI',
    );
    expect(
      extractYouTubePlaylistId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI'),
    ).toBe('PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI');
    expect(extractYouTubePlaylistId('https://example.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI')).toBeNull();
  });
});

describe('RoomManager Access Control', () => {
  it('keeps private rooms unlisted and enforces timing-safe verifier checks', async () => {
    const rm = new RoomManager();
    const verifier = await deriveAuthVerifier('my-secret-pass');
    const priv = rm.createRoom({ name: 'Secret Club', visibility: 'private', authVerifier: verifier });
    const pub = rm.createRoom({ name: 'Open Lounge', visibility: 'public' });

    const publicList = rm.listPublicRooms();
    expect(publicList.map((r) => r.id)).toEqual([pub.id]);

    expect(rm.verifyRoomAccess(priv.id, verifier)).toBe(true);
    expect(rm.verifyRoomAccess(priv.id, 'wrong-verifier')).toBe(false);
    expect(rm.verifyRoomAccess(pub.id)).toBe(true);

    rm.destroyRoom(priv.id);
    expect(rm.getRoom(priv.id)).toBeUndefined();
  });
});

describe('Subtitles & E2EE Attachments', () => {
  it('converts SRT timestamps to WebVTT and encrypts/decrypts image payloads', async () => {
    const vtt = srtToVtt('1\n00:00:01,500 --> 00:00:04,000\nHello world\n');
    expect(vtt.startsWith('WEBVTT')).toBe(true);
    expect(vtt).toContain('00:00:01.500 --> 00:00:04.000');

    const key = await deriveRoomKey('room_img', 'secret-pass');
    const ts = Date.now();
    const { iv, ciphertext } = await encryptChatPayload(key, 'room_img', 'p1', ts, {
      text: 'Look at this',
      imageDataUrl: 'data:image/webp;base64,AAAA',
      imageName: 'snap.webp',
    });
    const decoded = await decryptChatPayload(key, 'room_img', 'p1', ts, iv, ciphertext);
    expect(decoded.text).toBe('Look at this');
    expect(decoded.imageDataUrl).toBe('data:image/webp;base64,AAAA');
    expect(decoded.imageName).toBe('snap.webp');
  });
});

describe('Admin Panel (@raneesh) Security & Snapshots', () => {
  it('redacts sensitive room fields in listAdminRooms and clears empty stale rooms', async () => {
    const rm = new RoomManager();
    const verifier = await deriveAuthVerifier('top-secret-room-pass');
    const priv = rm.createRoom({ name: 'Private Test', visibility: 'private', authVerifier: verifier });
    priv.kickedPins.set('tok_1', '1234');
    priv.kickedTokens.add('tok_1');

    const snapshots = rm.listAdminRooms();
    expect(snapshots).toHaveLength(1);
    const snap = snapshots[0] as Record<string, unknown>;
    expect(snap.id).toBe(priv.id);
    expect(snap.authVerifierHash).toBeUndefined();
    expect(snap.kickedPins).toBeUndefined();
    expect(snap.kickedTokens).toBeUndefined();
    expect(snap.recentFeed).toBeUndefined();
    expect(snap.recentEnvelopes).toBeUndefined();

    const cleared = rm.clearStaleRooms();
    expect(cleared).toEqual([priv.id]);
    expect(rm.getRoom(priv.id)).toBeUndefined();
  });

  it('enforces strict @raneesh session validation, self-ban protection, and user redaction', async () => {
    const store = new SocialStore();
    const dummyJwk = { kty: 'EC', crv: 'P-256', x: 'a', y: 'b' };
    const raneeshReg = await store.registerUser({
      username: 'raneesh',
      userToken: 'tok_raneesh_1234567890',
      displayName: 'Raneesh',
      publicKeyJwk: dummyJwk,
    });
    const bobReg = await store.registerUser({
      username: 'bob_user',
      userToken: 'tok_bob_1234567890',
      displayName: 'Bob',
      publicKeyJwk: dummyJwk,
    });
    expect(raneeshReg.ok && bobReg.ok).toBe(true);
    if (!raneeshReg.ok || !bobReg.ok) return;

    // validateAdminSession must fail closed when sessionId is missing or mismatched
    expect(store.validateAdminSession(raneeshReg.user, undefined)).toBe(false);
    expect(store.validateAdminSession(raneeshReg.user, 'wrong-session')).toBe(false);
    expect(store.validateAdminSession(raneeshReg.user, raneeshReg.user.activeSessionId)).toBe(true);

    // Self-ban protection for @raneesh
    expect(store.setBanned('raneesh', true)).toBe(false);
    expect(store.isBanned('raneesh')).toBe(false);

    // Can ban and block registration for normal users
    expect(store.setBanned('bob_user', true)).toBe(true);
    expect(store.isBanned('bob_user')).toBe(true);
    const blockedReg = await store.registerUser({
      username: 'bob_user',
      userToken: 'tok_bob_new_1234567890',
      displayName: 'Bob',
      publicKeyJwk: dummyJwk,
    });
    expect(blockedReg.ok).toBe(false);

    // Admin user listing must never leak userToken or activeSessionId
    const list = store.listAdminUsers();
    for (const u of list.users as Array<Record<string, unknown>>) {
      expect(u.userToken).toBeUndefined();
      expect(u.activeSessionId).toBeUndefined();
    }

    // purgeInactiveUsers must exempt @raneesh
    raneeshReg.user.lastSeen = Date.now() - 40 * 24 * 60 * 60 * 1000;
    bobReg.user.lastSeen = Date.now() - 40 * 24 * 60 * 60 * 1000;
    const purged = await store.purgeInactiveUsers(30 * 24 * 60 * 60 * 1000);
    expect(purged.map((p) => p.username)).toEqual(['bob_user']);
    expect(store.getUserByUsername('raneesh')).toBeDefined();
  });

  it('deduplicates ghost peers in 1-on-1 friend rooms and resets kick state on unfriend', async () => {
    const rm = new RoomManager();
    const verifier = await deriveAuthVerifier('friend-chat-secret');
    const room = rm.getOrCreateFriendRoom({
      id: 'CHAT-TEST1234',
      name: 'Alice & Bob',
      authVerifier: verifier,
      participantUsernames: ['alice', 'bob'],
    });

    const fakeWs = () => ({ readyState: 1, close: () => {}, send: () => {} }) as never;
    const p1 = rm.addPeer(room, fakeWs(), 'Alice', 'tok_alice');
    p1.username = 'alice';
    expect(room.peers.size).toBe(1);

    // Reconnecting Alice with same username/token must remove the old stale peer first
    const removed = rm.deduplicatePeer(room, 'tok_alice', 'alice');
    expect(removed).toBe(true);
    expect(room.peers.size).toBe(0);

    const p1New = rm.addPeer(room, fakeWs(), 'Alice', 'tok_alice');
    p1New.username = 'alice';
    const p2 = rm.addPeer(room, fakeWs(), 'Bob', 'tok_bob');
    p2.username = 'bob';
    expect(room.peers.size).toBe(2);

    // Kick state resets cleanly on unfriend
    room.kickedTokens.add('tok_bob');
    room.kickedUsernames.add('bob');
    room.kickedPins.set('tok_bob', '1234');
    rm.resetFriendChatKickState('alice', 'bob');
    expect(room.kickedTokens.size).toBe(0);
    expect(room.kickedUsernames.size).toBe(0);
    expect(room.kickedPins.size).toBe(0);
  });
});
