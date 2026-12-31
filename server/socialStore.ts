import crypto from 'node:crypto';
import * as webpush from 'web-push';
import { nanoid } from 'nanoid';
import type { DirectMessagePayload, FriendEntry, PublicKeyJwk } from '../shared/protocol.ts';

export interface StoredUser {
  baserowId?: number;
  username: string; // lowercase unique handle
  userToken: string;
  activeSessionId?: string;
  displayName: string;
  publicKeyJwk: PublicKeyJwk;
  notificationIcon?: string;
  lastSeen: number;
  createdAt: number;
}

interface StoredFriendship {
  baserowId?: number;
  id: string;
  userA: string; // requester
  userB: string; // recipient
  status: 'pending' | 'accepted';
  createdAt: number;
}

interface StoredOfflineDm extends DirectMessagePayload {
  baserowId?: number;
}

export interface StoredPushSub {
  baserowId?: number;
  username: string;
  endpoint: string;
  subscription: webpush.PushSubscription;
}

const BASEROW_URL = (process.env.BASEROW_API_URL || 'https://api.baserow.io').replace(/\/+$/, '');
const BASEROW_TOKEN = process.env.BASEROW_TOKEN || '';
const TABLE_USERS = process.env.BASEROW_USERS_TABLE_ID || '';
const TABLE_FRIENDS = process.env.BASEROW_FRIENDS_TABLE_ID || '';
const TABLE_MESSAGES = process.env.BASEROW_MESSAGES_TABLE_ID || '';
const TABLE_PUSH = process.env.BASEROW_PUSH_TABLE_ID || '';

const BASEROW_ENABLED = Boolean(BASEROW_TOKEN && TABLE_USERS);

// Configure Web Push VAPID
let vapidPublicKey = process.env.VAPID_PUBLIC_KEY || '';
let vapidPrivateKey = process.env.VAPID_PRIVATE_KEY || '';
const vapidSubject = process.env.VAPID_SUBJECT || 'mailto:syncwave@example.com';

if (!vapidPublicKey || !vapidPrivateKey) {
  const generated = webpush.generateVAPIDKeys();
  vapidPublicKey = generated.publicKey;
  vapidPrivateKey = generated.privateKey;
  console.log('[Push] Generated ephemeral VAPID keys for this session (set VAPID_PUBLIC_KEY & VAPID_PRIVATE_KEY in production).');
}

try {
  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
} catch (err) {
  console.warn('[Push] Failed to configure VAPID:', err);
}

async function baserowFetch(path: string, options: RequestInit = {}): Promise<Response | null> {
  if (!BASEROW_TOKEN) return null;
  try {
    return await fetch(`${BASEROW_URL}${path}`, {
      ...options,
      headers: {
        Authorization: `Token ${BASEROW_TOKEN}`,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      signal: AbortSignal.timeout(6000),
    });
  } catch {
    return null;
  }
}

async function loadAllRows<T extends Record<string, unknown>>(tableId: string): Promise<T[]> {
  if (!BASEROW_TOKEN || !tableId) return [];
  const rows: T[] = [];
  let url = `/api/database/rows/table/${tableId}/?user_field_names=true&size=200`;
  for (let page = 0; page < 10 && url; page++) {
    const res = await baserowFetch(url);
    if (!res || !res.ok) break;
    const data = (await res.json()) as { results?: T[]; next?: string | null };
    if (Array.isArray(data.results)) rows.push(...data.results);
    if (data.next) {
      try {
        const parsed = new URL(data.next);
        url = `${parsed.pathname}${parsed.search}`;
      } catch {
        url = '';
      }
    } else {
      url = '';
    }
  }
  return rows;
}

export class SocialStore {
  private usersByUsername = new Map<string, StoredUser>();
  private usersByToken = new Map<string, StoredUser>();
  private friendships: StoredFriendship[] = [];
  private offlineDms = new Map<string, StoredOfflineDm[]>(); // key: toUsername
  private pushSubs = new Map<string, StoredPushSub[]>(); // key: username
  private onlineCounts = new Map<string, number>();
  private lastBaserowTouch = new Map<string, number>();
  private blockedUsers = new Map<string, Set<string>>(); // key: blocker -> Set<blocked>
  private blockedBaserowIds = new Map<string, number>(); // key: "blocker:blocked" -> row id

  async init(): Promise<void> {
    if (!BASEROW_ENABLED) {
      console.log('[SocialStore] Baserow env vars not set — running with in-memory social store.');
      return;
    }
    console.log('[SocialStore] Hydrating social state from Baserow...');
    const userRows = await loadAllRows<Record<string, unknown>>(TABLE_USERS);
    for (const row of userRows) {
      const username = typeof row.username === 'string' ? row.username.toLowerCase().trim() : '';
      const userToken = typeof row.user_token === 'string' ? row.user_token.trim() : '';
      if (!username || !userToken) continue;
      let publicKeyJwk: PublicKeyJwk = {};
      try {
        if (typeof row.public_key === 'string' && row.public_key) {
          publicKeyJwk = JSON.parse(row.public_key) as PublicKeyJwk;
        }
      } catch {
        // ignore invalid JWK
      }
      const user: StoredUser = {
        baserowId: typeof row.id === 'number' ? row.id : undefined,
        username,
        userToken,
        displayName: typeof row.display_name === 'string' && row.display_name ? row.display_name : username,
        publicKeyJwk,
        lastSeen: Number(row.last_seen) || Date.now(),
        createdAt: Number(row.created_at) || Date.now(),
      };
      this.usersByUsername.set(username, user);
      this.usersByToken.set(userToken, user);
    }

    if (TABLE_FRIENDS) {
      const friendRows = await loadAllRows<Record<string, unknown>>(TABLE_FRIENDS);
      for (const row of friendRows) {
        const userA = typeof row.user_a === 'string' ? row.user_a.toLowerCase().trim() : '';
        const userB = typeof row.user_b === 'string' ? row.user_b.toLowerCase().trim() : '';
        if (!userA || !userB) continue;
        if (row.status === 'blocked') {
          let set = this.blockedUsers.get(userA);
          if (!set) {
            set = new Set();
            this.blockedUsers.set(userA, set);
          }
          set.add(userB);
          if (typeof row.id === 'number') this.blockedBaserowIds.set(`${userA}:${userB}`, row.id);
          continue;
        }
        const status = row.status === 'accepted' ? 'accepted' : 'pending';
        this.friendships.push({
          baserowId: typeof row.id === 'number' ? row.id : undefined,
          id: String(row.id || nanoid(8)),
          userA,
          userB,
          status,
          createdAt: Number(row.created_at) || Date.now(),
        });
      }
    }

    if (TABLE_MESSAGES) {
      const msgRows = await loadAllRows<Record<string, unknown>>(TABLE_MESSAGES);
      for (const row of msgRows) {
        const toUsername = typeof row.to_user === 'string' ? row.to_user.toLowerCase().trim() : '';
        const fromUsername = typeof row.from_user === 'string' ? row.from_user.toLowerCase().trim() : '';
        const iv = typeof row.iv === 'string' ? row.iv : '';
        const ciphertext = typeof row.ciphertext === 'string' ? row.ciphertext : '';
        if (!toUsername || !fromUsername || !iv || !ciphertext) continue;
        const list = this.offlineDms.get(toUsername) ?? [];
        list.push({
          baserowId: typeof row.id === 'number' ? row.id : undefined,
          id: typeof row.msg_id === 'string' ? row.msg_id : nanoid(8),
          fromUsername,
          toUsername,
          iv,
          ciphertext,
          timestamp: Number(row.timestamp) || Date.now(),
        });
        this.offlineDms.set(toUsername, list);
      }
    }

    if (TABLE_PUSH) {
      const pushRows = await loadAllRows<Record<string, unknown>>(TABLE_PUSH);
      for (const row of pushRows) {
        const username = typeof row.username === 'string' ? row.username.toLowerCase().trim() : '';
        const subRaw = typeof row.subscription_json === 'string' ? row.subscription_json : '';
        if (!username || !subRaw) continue;
        try {
          const subscription = JSON.parse(subRaw) as webpush.PushSubscription;
          if (!subscription?.endpoint) continue;
          const list = this.pushSubs.get(username) ?? [];
          list.push({
            baserowId: typeof row.id === 'number' ? row.id : undefined,
            username,
            endpoint: subscription.endpoint,
            subscription,
          });
          this.pushSubs.set(username, list);
        } catch {
          // ignore
        }
      }
    }

    console.log(
      `[SocialStore] Loaded ${this.usersByUsername.size} users, ${this.friendships.length} friendships.`,
    );
  }

  getVapidPublicKey(): string {
    return vapidPublicKey;
  }

  getUserByToken(userToken: string): StoredUser | undefined {
    return this.usersByToken.get(userToken);
  }

  getUserByUsername(username: string): StoredUser | undefined {
    return this.usersByUsername.get(username.toLowerCase().trim());
  }

  isOnline(username: string): boolean {
    return (this.onlineCounts.get(username.toLowerCase()) || 0) > 0;
  }

  markOnline(username: string): void {
    const key = username.toLowerCase();
    this.onlineCounts.set(key, (this.onlineCounts.get(key) || 0) + 1);
    const user = this.usersByUsername.get(key);
    if (user) {
      const now = Date.now();
      user.lastSeen = now;
      const lastTouch = this.lastBaserowTouch.get(key) || 0;
      if (BASEROW_ENABLED && user.baserowId && now - lastTouch > 6 * 3600_000) {
        this.lastBaserowTouch.set(key, now);
        void baserowFetch(
          `/api/database/rows/table/${TABLE_USERS}/${user.baserowId}/?user_field_names=true`,
          { method: 'PATCH', body: JSON.stringify({ last_seen: now }) },
        );
      }
    }
  }

  markOffline(username: string): boolean {
    const key = username.toLowerCase();
    const next = Math.max(0, (this.onlineCounts.get(key) || 0) - 1);
    if (next === 0) {
      this.onlineCounts.delete(key);
      const user = this.usersByUsername.get(key);
      if (user) {
        user.lastSeen = Date.now();
        if (BASEROW_ENABLED && user.baserowId) {
          void baserowFetch(`/api/database/rows/table/${TABLE_USERS}/${user.baserowId}/?user_field_names=true`, {
            method: 'PATCH',
            body: JSON.stringify({ last_seen: user.lastSeen }),
          });
        }
      }
      return true;
    }
    this.onlineCounts.set(key, next);
    return false;
  }

  async registerUser(params: {
    username: string;
    userToken: string;
    displayName: string;
    publicKeyJwk: PublicKeyJwk;
  }): Promise<{ ok: true; user: StoredUser } | { ok: false; status: number; error: string }> {
    const cleanUsername = params.username.toLowerCase().trim();
    if (this.bannedUsernames.has(cleanUsername)) {
      return { ok: false, status: 403, error: `@${cleanUsername} has been banned by the administrator.` };
    }
    if (!/^[a-z0-9_]{3,20}$/.test(cleanUsername)) {
      return {
        ok: false,
        status: 400,
        error: 'Username must be 3-20 characters (lowercase letters, numbers, or underscore).',
      };
    }
    if (!params.userToken || params.userToken.length < 12) {
      return { ok: false, status: 400, error: 'Invalid user token.' };
    }

    const existingByName = this.usersByUsername.get(cleanUsername);
    if (existingByName && existingByName.userToken !== params.userToken) {
      return { ok: false, status: 409, error: `@${cleanUsername} is already taken.` };
    }

    const existingByToken = this.usersByToken.get(params.userToken);
    if (existingByToken) {
      const oldUsername = existingByToken.username;
      existingByToken.displayName = params.displayName.trim().slice(0, 32) || cleanUsername;
      if (params.publicKeyJwk && Object.keys(params.publicKeyJwk).length > 0) {
        existingByToken.publicKeyJwk = params.publicKeyJwk;
      }
      if (oldUsername !== cleanUsername) {
        this.usersByUsername.delete(oldUsername);
        existingByToken.username = cleanUsername;
        this.usersByUsername.set(cleanUsername, existingByToken);

        for (const f of this.friendships) {
          let changed = false;
          if (f.userA === oldUsername) {
            f.userA = cleanUsername;
            changed = true;
          }
          if (f.userB === oldUsername) {
            f.userB = cleanUsername;
            changed = true;
          }
          if (changed && BASEROW_ENABLED && TABLE_FRIENDS && f.baserowId) {
            void baserowFetch(
              `/api/database/rows/table/${TABLE_FRIENDS}/${f.baserowId}/?user_field_names=true`,
              { method: 'PATCH', body: JSON.stringify({ user_a: f.userA, user_b: f.userB }) },
            );
          }
        }

        const oldSubs = this.pushSubs.get(oldUsername);
        if (oldSubs) {
          this.pushSubs.delete(oldUsername);
          for (const s of oldSubs) s.username = cleanUsername;
          this.pushSubs.set(cleanUsername, oldSubs);
        }
      }
      if (BASEROW_ENABLED && existingByToken.baserowId) {
        void baserowFetch(
          `/api/database/rows/table/${TABLE_USERS}/${existingByToken.baserowId}/?user_field_names=true`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              username: existingByToken.username,
              display_name: existingByToken.displayName,
              public_key: JSON.stringify(existingByToken.publicKeyJwk),
            }),
          },
        );
      }
      if (!existingByToken.activeSessionId) {
        existingByToken.activeSessionId = nanoid(24);
      }
      return { ok: true, user: existingByToken };
    }

    const user: StoredUser = {
      username: cleanUsername,
      userToken: params.userToken,
      activeSessionId: nanoid(24),
      displayName: params.displayName.trim().slice(0, 32) || cleanUsername,
      publicKeyJwk: params.publicKeyJwk || {},
      lastSeen: Date.now(),
      createdAt: Date.now(),
    };

    this.usersByUsername.set(cleanUsername, user);
    this.usersByToken.set(params.userToken, user);

    if (BASEROW_ENABLED) {
      const res = await baserowFetch(`/api/database/rows/table/${TABLE_USERS}/?user_field_names=true`, {
        method: 'POST',
        body: JSON.stringify({
          username: user.username,
          user_token: user.userToken,
          display_name: user.displayName,
          public_key: JSON.stringify(user.publicKeyJwk),
          last_seen: user.lastSeen,
          created_at: user.createdAt,
        }),
      });
      if (res?.ok) {
        const created = (await res.json()) as { id?: number };
        if (typeof created.id === 'number') user.baserowId = created.id;
      }
    }

    return { ok: true, user };
  }

  searchUsers(query: string, excludeUsername?: string): Array<{
    username: string;
    displayName: string;
    online: boolean;
    lastSeen: number;
  }> {
    const q = query.toLowerCase().trim().replace(/^@/, '');
    if (!q) return [];
    const results: Array<{ username: string; displayName: string; online: boolean; lastSeen: number }> = [];
    for (const user of this.usersByUsername.values()) {
      if (excludeUsername && user.username === excludeUsername.toLowerCase()) continue;
      if (user.username.includes(q) || user.displayName.toLowerCase().includes(q)) {
        results.push({
          username: user.username,
          displayName: user.displayName,
          online: this.isOnline(user.username),
          lastSeen: user.lastSeen,
        });
      }
      if (results.length >= 15) break;
    }
    return results;
  }

  async sendFriendRequest(
    fromUser: StoredUser,
    toUsernameRaw: string,
  ): Promise<{ ok: true; status: 'pending' | 'accepted' } | { ok: false; status: number; error: string }> {
    const toUsername = toUsernameRaw.toLowerCase().trim().replace(/^@/, '');
    if (!toUsername || toUsername === fromUser.username) {
      return { ok: false, status: 400, error: 'Cannot add yourself as a friend.' };
    }
    if (this.isBlocked(fromUser.username, toUsername)) {
      return { ok: false, status: 403, error: 'Cannot send friend request to this user.' };
    }
    const target = this.usersByUsername.get(toUsername);
    if (!target) {
      return { ok: false, status: 404, error: `User @${toUsername} not found.` };
    }

    const existing = this.friendships.find(
      (f) =>
        (f.userA === fromUser.username && f.userB === toUsername) ||
        (f.userA === toUsername && f.userB === fromUser.username),
    );
    if (existing) {
      if (existing.status === 'accepted') {
        return { ok: false, status: 409, error: `You are already friends with @${toUsername}.` };
      }
      // If they already sent us a request, auto-accept!
      if (existing.userA === toUsername && existing.userB === fromUser.username) {
        existing.status = 'accepted';
        if (BASEROW_ENABLED && TABLE_FRIENDS && existing.baserowId) {
          void baserowFetch(
            `/api/database/rows/table/${TABLE_FRIENDS}/${existing.baserowId}/?user_field_names=true`,
            { method: 'PATCH', body: JSON.stringify({ status: 'accepted' }) },
          );
        }
        return { ok: true, status: 'accepted' };
      }
      return { ok: false, status: 409, error: 'Friend request already sent.' };
    }

    const record: StoredFriendship = {
      id: nanoid(8),
      userA: fromUser.username,
      userB: toUsername,
      status: 'pending',
      createdAt: Date.now(),
    };
    this.friendships.push(record);

    if (BASEROW_ENABLED && TABLE_FRIENDS) {
      const res = await baserowFetch(`/api/database/rows/table/${TABLE_FRIENDS}/?user_field_names=true`, {
        method: 'POST',
        body: JSON.stringify({
          user_a: record.userA,
          user_b: record.userB,
          status: 'pending',
          created_at: record.createdAt,
        }),
      });
      if (res?.ok) {
        const created = (await res.json()) as { id?: number };
        if (typeof created.id === 'number') record.baserowId = created.id;
      }
    }

    return { ok: true, status: 'pending' };
  }

  async respondFriendRequest(
    me: StoredUser,
    fromUsernameRaw: string,
    accept: boolean,
  ): Promise<{ ok: boolean; error?: string }> {
    const fromUsername = fromUsernameRaw.toLowerCase().trim().replace(/^@/, '');
    const idx = this.friendships.findIndex(
      (f) => f.userA === fromUsername && f.userB === me.username && f.status === 'pending',
    );
    if (idx === -1) {
      return { ok: false, error: 'Pending friend request not found.' };
    }
    const record = this.friendships[idx];
    if (accept) {
      record.status = 'accepted';
      if (BASEROW_ENABLED && TABLE_FRIENDS && record.baserowId) {
        void baserowFetch(
          `/api/database/rows/table/${TABLE_FRIENDS}/${record.baserowId}/?user_field_names=true`,
          { method: 'PATCH', body: JSON.stringify({ status: 'accepted' }) },
        );
      }
    } else {
      this.friendships.splice(idx, 1);
      if (BASEROW_ENABLED && TABLE_FRIENDS && record.baserowId) {
        void baserowFetch(`/api/database/rows/table/${TABLE_FRIENDS}/${record.baserowId}/`, {
          method: 'DELETE',
        });
      }
    }
    return { ok: true };
  }

  isBlocked(usernameA: string, usernameB: string): boolean {
    const a = usernameA.toLowerCase();
    const b = usernameB.toLowerCase();
    return Boolean(this.blockedUsers.get(a)?.has(b) || this.blockedUsers.get(b)?.has(a));
  }

  getBlockedList(username: string): string[] {
    return Array.from(this.blockedUsers.get(username.toLowerCase()) ?? []);
  }

  async unfriendUser(me: StoredUser, targetRaw: string): Promise<boolean> {
    const target = targetRaw.toLowerCase().trim().replace(/^@/, '');
    const before = this.friendships.length;
    const removed = this.friendships.filter(
      (f) => (f.userA === me.username && f.userB === target) || (f.userA === target && f.userB === me.username),
    );
    this.friendships = this.friendships.filter(
      (f) => !((f.userA === me.username && f.userB === target) || (f.userA === target && f.userB === me.username)),
    );
    for (const r of removed) {
      if (BASEROW_ENABLED && TABLE_FRIENDS && r.baserowId) {
        void baserowFetch(`/api/database/rows/table/${TABLE_FRIENDS}/${r.baserowId}/`, { method: 'DELETE' });
      }
    }
    return this.friendships.length < before;
  }

  async blockUser(me: StoredUser, targetRaw: string, block = true): Promise<void> {
    const target = targetRaw.toLowerCase().trim().replace(/^@/, '');
    if (!target || target === me.username) return;
    const key = `${me.username}:${target}`;
    if (block) {
      let set = this.blockedUsers.get(me.username);
      if (!set) {
        set = new Set();
        this.blockedUsers.set(me.username, set);
      }
      const alreadyBlocked = set.has(target);
      set.add(target);
      await this.unfriendUser(me, target);
      if (!alreadyBlocked && BASEROW_ENABLED && TABLE_FRIENDS) {
        const res = await baserowFetch(`/api/database/rows/table/${TABLE_FRIENDS}/?user_field_names=true`, {
          method: 'POST',
          body: JSON.stringify({
            user_a: me.username,
            user_b: target,
            status: 'blocked',
            created_at: Date.now(),
          }),
        });
        if (res?.ok) {
          const created = (await res.json()) as { id?: number };
          if (typeof created.id === 'number') this.blockedBaserowIds.set(key, created.id);
        }
      }
    } else {
      this.blockedUsers.get(me.username)?.delete(target);
      const rowId = this.blockedBaserowIds.get(key);
      this.blockedBaserowIds.delete(key);
      if (BASEROW_ENABLED && TABLE_FRIENDS && rowId) {
        void baserowFetch(`/api/database/rows/table/${TABLE_FRIENDS}/${rowId}/`, { method: 'DELETE' });
      }
    }
  }

  setNotificationIcon(userToken: string, icon: string): boolean {
    const user = this.usersByToken.get(userToken);
    if (!user) return false;
    user.notificationIcon = icon;
    return true;
  }

  async updateDisplayName(userToken: string, displayName: string): Promise<StoredUser | null> {
    const user = this.usersByToken.get(userToken);
    if (!user) return null;
    const clean = displayName.trim().slice(0, 32) || user.username;
    user.displayName = clean;
    if (BASEROW_ENABLED && user.baserowId) {
      await baserowFetch(
        `/api/database/rows/table/${TABLE_USERS}/${user.baserowId}/?user_field_names=true`,
        {
          method: 'PATCH',
          body: JSON.stringify({ display_name: clean }),
        },
      );
    }
    return user;
  }

  async recoverAccount(params: {
    username: string;
    userToken: string;
    publicKeyJwk: PublicKeyJwk;
  }): Promise<{ ok: true; user: StoredUser } | { ok: false; status: number; error: string }> {
    const cleanUsername = params.username.toLowerCase().trim().replace(/^@/, '');
    if (this.bannedUsernames.has(cleanUsername)) {
      return { ok: false, status: 403, error: `@${cleanUsername} has been banned by the administrator.` };
    }
    const user = this.usersByUsername.get(cleanUsername);
    if (!user || !params.userToken) {
      return { ok: false, status: 403, error: 'Invalid username or recovery key.' };
    }
    const a = Buffer.from(user.userToken, 'utf8');
    const b = Buffer.from(params.userToken, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, status: 403, error: 'Invalid username or recovery key.' };
    }
    if (this.isOnline(user.username)) {
      return {
        ok: false,
        status: 409,
        error: 'This @username is already logged in on another device. Log out from the other device first.',
      };
    }
    if (params.publicKeyJwk && Object.keys(params.publicKeyJwk).length > 0) {
      user.publicKeyJwk = params.publicKeyJwk;
    }
    user.activeSessionId = nanoid(24);
    user.lastSeen = Date.now();
    if (BASEROW_ENABLED && user.baserowId) {
      void baserowFetch(
        `/api/database/rows/table/${TABLE_USERS}/${user.baserowId}/?user_field_names=true`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            public_key: JSON.stringify(user.publicKeyJwk),
            last_seen: user.lastSeen,
          }),
        },
      );
    }
    return { ok: true, user };
  }

  private bannedUsernames = new Set<string>();

  isBanned(username: string): boolean {
    return this.bannedUsernames.has(username.toLowerCase().trim().replace(/^@/, ''));
  }

  setBanned(username: string, banned: boolean): boolean {
    const clean = username.toLowerCase().trim().replace(/^@/, '');
    if (!clean || clean === 'raneesh') return false;
    if (banned) {
      this.bannedUsernames.add(clean);
    } else {
      this.bannedUsernames.delete(clean);
    }
    return true;
  }

  validateAdminSession(user: StoredUser, sessionId?: string): boolean {
    if (!user.activeSessionId || !sessionId) return false;
    const a = Buffer.from(user.activeSessionId, 'utf8');
    const b = Buffer.from(sessionId, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  getBaserowStatus() {
    return {
      enabled: BASEROW_ENABLED,
      url: BASEROW_URL,
      tables: {
        users: Boolean(TABLE_USERS),
        friends: Boolean(TABLE_FRIENDS),
        messages: Boolean(TABLE_MESSAGES),
        push: Boolean(TABLE_PUSH),
      },
    };
  }

  getAdminSummary() {
    let blockedPairsCount = 0;
    for (const set of this.blockedUsers.values()) blockedPairsCount += set.size;
    let offlineDmsCount = 0;
    for (const list of this.offlineDms.values()) offlineDmsCount += list.length;
    let pushSubscriptionsCount = 0;
    let pushEnabledUsers = 0;
    for (const list of this.pushSubs.values()) {
      if (list.length > 0) pushEnabledUsers += 1;
      pushSubscriptionsCount += list.length;
    }
    return {
      totalUsers: this.usersByUsername.size,
      onlineUsersCount: this.onlineCounts.size,
      bannedUsersCount: this.bannedUsernames.size,
      friendshipsCount: this.friendships.length,
      blockedPairsCount,
      offlineDmsCount,
      pushSubscriptionsCount,
      pushEnabledUsers,
      baserowStatus: this.getBaserowStatus(),
    };
  }

  listAdminUsers(opts: {
    q?: string;
    onlineOnly?: boolean;
    bannedOnly?: boolean;
    pushOnly?: boolean;
    limit?: number;
    offset?: number;
  } = {}) {
    const query = (opts.q || '').toLowerCase().trim().replace(/^@/, '');
    const allUsernames = new Set<string>(this.usersByUsername.keys());
    if (opts.bannedOnly) {
      for (const b of this.bannedUsernames) allUsernames.add(b);
    }
    const items: Array<{
      username: string;
      displayName: string;
      online: boolean;
      socketCount: number;
      hasActiveSession: boolean;
      pushSubCount: number;
      friendCount: number;
      banned: boolean;
      lastSeen: number;
      createdAt: number;
    }> = [];

    for (const uname of allUsernames) {
      const user = this.usersByUsername.get(uname);
      const banned = this.bannedUsernames.has(uname);
      const online = this.isOnline(uname);
      const pushSubCount = (this.pushSubs.get(uname) ?? []).length;
      if (opts.onlineOnly && !online) continue;
      if (opts.bannedOnly && !banned) continue;
      if (opts.pushOnly && pushSubCount === 0) continue;
      const displayName = user?.displayName || `@${uname}`;
      if (query && !uname.includes(query) && !displayName.toLowerCase().includes(query)) continue;
      const friendCount = this.friendships.filter(
        (f) => f.status === 'accepted' && (f.userA === uname || f.userB === uname),
      ).length;
      items.push({
        username: uname,
        displayName,
        online,
        socketCount: this.onlineCounts.get(uname) ?? 0,
        hasActiveSession: Boolean(user?.activeSessionId),
        pushSubCount,
        friendCount,
        banned,
        lastSeen: user?.lastSeen ?? 0,
        createdAt: user?.createdAt ?? 0,
      });
    }

    items.sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return (b.lastSeen || b.createdAt) - (a.lastSeen || a.createdAt);
    });

    const offset = Math.max(0, opts.offset ?? 0);
    const limit = Math.min(200, Math.max(1, opts.limit ?? 100));
    return {
      total: items.length,
      users: items.slice(offset, offset + limit),
    };
  }

  validateSession(user: StoredUser, sessionId?: string): boolean {
    if (!user.activeSessionId) {
      if (sessionId) user.activeSessionId = sessionId;
      return true;
    }
    if (!sessionId || user.activeSessionId !== sessionId) {
      return false;
    }
    return true;
  }

  logoutUser(userToken: string): StoredUser | null {
    const user = this.usersByToken.get(userToken);
    if (!user) return null;
    user.activeSessionId = undefined;
    return user;
  }

  async rotateUserToken(oldUserToken: string, newUserToken: string): Promise<boolean> {
    const user = this.usersByToken.get(oldUserToken);
    if (!user || !newUserToken || newUserToken.length < 16) return false;
    this.usersByToken.delete(oldUserToken);
    user.userToken = newUserToken;
    this.usersByToken.set(newUserToken, user);
    if (BASEROW_ENABLED && user.baserowId) {
      await baserowFetch(
        `/api/database/rows/table/${TABLE_USERS}/${user.baserowId}/?user_field_names=true`,
        {
          method: 'PATCH',
          body: JSON.stringify({ user_token: newUserToken }),
        },
      );
    }
    return true;
  }

  async deleteAccount(userToken: string): Promise<string | null> {
    const user = this.usersByToken.get(userToken);
    if (!user) return null;
    const uname = user.username;
    this.usersByToken.delete(userToken);
    this.usersByUsername.delete(uname);
    this.onlineCounts.delete(uname);
    this.offlineDms.delete(uname);
    this.blockedUsers.delete(uname);

    const subs = this.pushSubs.get(uname) ?? [];
    this.pushSubs.delete(uname);
    for (const sub of subs) {
      if (BASEROW_ENABLED && TABLE_PUSH && sub.baserowId) {
        void baserowFetch(`/api/database/rows/table/${TABLE_PUSH}/${sub.baserowId}/`, { method: 'DELETE' });
      }
    }

    const removedFriends = this.friendships.filter((f) => f.userA === uname || f.userB === uname);
    this.friendships = this.friendships.filter((f) => f.userA !== uname && f.userB !== uname);
    for (const r of removedFriends) {
      if (BASEROW_ENABLED && TABLE_FRIENDS && r.baserowId) {
        void baserowFetch(`/api/database/rows/table/${TABLE_FRIENDS}/${r.baserowId}/`, { method: 'DELETE' });
      }
    }

    if (BASEROW_ENABLED && user.baserowId) {
      void baserowFetch(`/api/database/rows/table/${TABLE_USERS}/${user.baserowId}/`, { method: 'DELETE' });
    }
    this.lastBaserowTouch.delete(uname);
    return uname;
  }

  async purgeInactiveUsers(
    maxInactivityMs = 30 * 24 * 60 * 60 * 1000,
  ): Promise<Array<{ username: string; friendUsernames: string[] }>> {
    const now = Date.now();
    const staleTokens: string[] = [];
    for (const user of this.usersByUsername.values()) {
      if (user.username === 'raneesh') continue;
      if (this.isOnline(user.username)) continue;
      const lastActivity = user.lastSeen || user.createdAt || 0;
      if (lastActivity > 0 && now - lastActivity > maxInactivityMs) {
        staleTokens.push(user.userToken);
      }
    }
    const purged: Array<{ username: string; friendUsernames: string[] }> = [];
    for (const token of staleTokens) {
      const user = this.usersByToken.get(token);
      if (!user) continue;
      const friendUsernames = this.friendships
        .filter((f) => f.userA === user.username || f.userB === user.username)
        .map((f) => (f.userA === user.username ? f.userB : f.userA));
      const deletedName = await this.deleteAccount(token);
      if (deletedName) {
        purged.push({ username: deletedName, friendUsernames });
      }
    }
    if (purged.length > 0) {
      console.log(
        `[SocialStore] Purged ${purged.length} inactive account(s) (>30d): ${purged.map((p) => `@${p.username}`).join(', ')}`,
      );
    }
    return purged;
  }

  areFriends(usernameA: string, usernameB: string): boolean {
    if (this.isBlocked(usernameA, usernameB)) return false;
    const a = usernameA.toLowerCase();
    const b = usernameB.toLowerCase();
    return this.friendships.some(
      (f) => f.status === 'accepted' && ((f.userA === a && f.userB === b) || (f.userA === b && f.userB === a)),
    );
  }

  getFriendsForUser(username: string): FriendEntry[] {
    const me = username.toLowerCase();
    const entries: FriendEntry[] = [];
    for (const f of this.friendships) {
      let otherName: string | null = null;
      let status: FriendEntry['status'] | null = null;
      if (f.userA === me) {
        otherName = f.userB;
        status = f.status === 'accepted' ? 'accepted' : 'pending_out';
      } else if (f.userB === me) {
        otherName = f.userA;
        status = f.status === 'accepted' ? 'accepted' : 'pending_in';
      }
      if (!otherName || !status) continue;
      const other = this.usersByUsername.get(otherName);
      if (!other) continue;
      entries.push({
        username: other.username,
        displayName: other.displayName,
        publicKeyJwk: other.publicKeyJwk,
        status,
        online: this.isOnline(other.username),
        lastSeen: other.lastSeen,
      });
    }
    return entries.sort((a, b) => Number(b.online) - Number(a.online) || b.lastSeen - a.lastSeen);
  }

  async queueOfflineDm(dm: DirectMessagePayload): Promise<void> {
    const to = dm.toUsername.toLowerCase();
    const list = this.offlineDms.get(to) ?? [];
    const stored: StoredOfflineDm = { ...dm, toUsername: to };
    list.push(stored);
    if (list.length > 200) list.shift();
    this.offlineDms.set(to, list);

    if (BASEROW_ENABLED && TABLE_MESSAGES) {
      const res = await baserowFetch(`/api/database/rows/table/${TABLE_MESSAGES}/?user_field_names=true`, {
        method: 'POST',
        body: JSON.stringify({
          msg_id: dm.id,
          from_user: dm.fromUsername,
          to_user: to,
          iv: dm.iv,
          ciphertext: dm.ciphertext,
          timestamp: dm.timestamp,
        }),
      });
      if (res?.ok) {
        const created = (await res.json()) as { id?: number };
        if (typeof created.id === 'number') stored.baserowId = created.id;
      }
    }
  }

  popOfflineDms(username: string): DirectMessagePayload[] {
    const key = username.toLowerCase();
    const list = this.offlineDms.get(key) ?? [];
    this.offlineDms.delete(key);
    for (const msg of list) {
      if (BASEROW_ENABLED && TABLE_MESSAGES && msg.baserowId) {
        void baserowFetch(`/api/database/rows/table/${TABLE_MESSAGES}/${msg.baserowId}/`, {
          method: 'DELETE',
        });
      }
    }
    return list;
  }

  async savePushSubscription(username: string, subscription: webpush.PushSubscription): Promise<void> {
    const key = username.toLowerCase();
    const list = this.pushSubs.get(key) ?? [];
    if (list.some((s) => s.endpoint === subscription.endpoint)) return;
    const item: StoredPushSub = {
      username: key,
      endpoint: subscription.endpoint,
      subscription,
    };
    list.push(item);
    this.pushSubs.set(key, list);

    if (BASEROW_ENABLED && TABLE_PUSH) {
      const res = await baserowFetch(`/api/database/rows/table/${TABLE_PUSH}/?user_field_names=true`, {
        method: 'POST',
        body: JSON.stringify({
          username: key,
          endpoint: subscription.endpoint,
          subscription_json: JSON.stringify(subscription),
        }),
      });
      if (res?.ok) {
        const created = (await res.json()) as { id?: number };
        if (typeof created.id === 'number') item.baserowId = created.id;
      }
    }
  }

  async removePushSubscription(username: string, endpoint?: string): Promise<void> {
    const key = username.toLowerCase();
    const list = this.pushSubs.get(key);
    if (!list?.length) return;
    const toDelete = endpoint ? list.filter((s) => s.endpoint === endpoint) : list;
    const remaining = endpoint ? list.filter((s) => s.endpoint !== endpoint) : [];
    if (remaining.length > 0) {
      this.pushSubs.set(key, remaining);
    } else {
      this.pushSubs.delete(key);
    }
    if (BASEROW_ENABLED && TABLE_PUSH) {
      for (const sub of toDelete) {
        if (sub.baserowId) {
          void baserowFetch(`/api/database/rows/table/${TABLE_PUSH}/${sub.baserowId}/`, {
            method: 'DELETE',
          });
        }
      }
    }
  }

  async sendPushToUser(
    username: string,
    payload: { title: string; body: string; url?: string; tag?: string },
  ): Promise<void> {
    const key = username.toLowerCase();
    const list = this.pushSubs.get(key);
    if (!list?.length) return;
    const targetUser = this.usersByUsername.get(key);
    const fullPayload = targetUser?.notificationIcon
      ? { ...payload, icon: targetUser.notificationIcon, badge: targetUser.notificationIcon }
      : payload;
    let json = JSON.stringify(fullPayload);
    if (json.length > 3600) {
      json = JSON.stringify(payload);
    }
    const deadEndpoints = new Set<string>();
    await Promise.all(
      list.map(async (sub) => {
        try {
          await webpush.sendNotification(sub.subscription, json, {
            urgency: 'high',
            TTL: 86400,
          });
        } catch (err: unknown) {
          const statusCode = (err as { statusCode?: number })?.statusCode;
          if (statusCode === 404 || statusCode === 410) {
            deadEndpoints.add(sub.endpoint);
            if (BASEROW_ENABLED && TABLE_PUSH && sub.baserowId) {
              void baserowFetch(`/api/database/rows/table/${TABLE_PUSH}/${sub.baserowId}/`, {
                method: 'DELETE',
              });
            }
          } else {
            console.warn('[Push] sendNotification failed for', key, statusCode || err);
          }
        }
      }),
    );
    if (deadEndpoints.size > 0) {
      this.pushSubs.set(
        key,
        list.filter((s) => !deadEndpoints.has(s.endpoint)),
      );
    }
  }
}

export const socialStore = new SocialStore();
