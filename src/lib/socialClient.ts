import type { DirectMessagePayload, FriendEntry } from '../../shared/protocol.ts';
import {
  decryptDmMessage,
  deriveDmSharedKey,
  deriveUserTokenFromRecoveryKey,
  encryptDmMessage,
  generateRecoveryKey,
  getOrCreateIdentityKeyPair,
} from './crypto.ts';

export interface SocialProfile {
  username: string;
  displayName: string;
  userToken: string;
  sessionId?: string;
  publicKeyJwk: JsonWebKey;
}

export interface DecryptedDm {
  id: string;
  fromUsername: string;
  toUsername: string;
  text: string;
  timestamp: number;
}

const TOKEN_KEY = 'syncwave:userToken';
const PROFILE_KEY = 'syncwave:socialProfile';
const RECOVERY_KEY_STORAGE = 'syncwave:recoveryKey';

export function getSavedRecoveryKey(): string | null {
  try {
    return localStorage.getItem(RECOVERY_KEY_STORAGE);
  } catch {
    return null;
  }
}

export function saveRecoveryKey(key: string): void {
  try {
    localStorage.setItem(RECOVERY_KEY_STORAGE, key);
  } catch {
    // ignore
  }
}

export async function ensureRecoveryKeyAndToken(): Promise<{ recoveryKey: string; userToken: string }> {
  let recoveryKey = getSavedRecoveryKey();
  if (!recoveryKey) {
    recoveryKey = generateRecoveryKey();
    saveRecoveryKey(recoveryKey);
  }
  const userToken = await deriveUserTokenFromRecoveryKey(recoveryKey);
  try {
    localStorage.setItem(TOKEN_KEY, userToken);
  } catch {
    // ignore
  }
  return { recoveryKey, userToken };
}

export function getOrCreateUserToken(): string {
  try {
    const existing = localStorage.getItem(TOKEN_KEY);
    if (existing && existing.length >= 12) return existing;
  } catch {
    // ignore
  }
  const arr = new Uint8Array(18);
  crypto.getRandomValues(arr);
  const token = Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // ignore
  }
  return token;
}

export function getSavedSocialProfile(): SocialProfile | null {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SocialProfile;
    if (parsed?.username && parsed?.userToken) return parsed;
  } catch {
    // ignore
  }
  return null;
}

export function saveSocialProfile(profile: SocialProfile): void {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
  } catch {
    // ignore
  }
}

export function clearSocialAccountLocal(): void {
  try {
    localStorage.removeItem(PROFILE_KEY);
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(RECOVERY_KEY_STORAGE);
    localStorage.removeItem('syncwave:ecdhKeyPair');
  } catch {
    // ignore
  }
}

export async function logoutSocialAccount(userToken: string): Promise<void> {
  try {
    await fetch('/api/users/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userToken }),
    });
  } catch {
    // ignore
  }
  clearSocialAccountLocal();
}

export async function claimUniqueUsername(
  username: string,
  displayName: string,
): Promise<{ ok: true; profile: SocialProfile; recoveryKey: string } | { ok: false; error: string }> {
  const existingProfile = getSavedSocialProfile();
  let userToken: string;
  let recoveryKey = getSavedRecoveryKey() || '';
  if (existingProfile) {
    userToken = existingProfile.userToken;
  } else {
    const generated = await ensureRecoveryKeyAndToken();
    userToken = generated.userToken;
    recoveryKey = generated.recoveryKey;
  }
  const { publicKeyJwk } = await getOrCreateIdentityKeyPair();
  const res = await fetch('/api/users/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: username.toLowerCase().trim().replace(/^@/, ''),
      userToken,
      displayName: displayName.trim() || username.trim(),
      publicKeyJwk,
    }),
  });
  const data = (await res.json()) as {
    username?: string;
    displayName?: string;
    publicKeyJwk?: JsonWebKey;
    sessionId?: string;
    error?: string;
  };
  if (!res.ok || !data.username) {
    return { ok: false, error: data.error || 'Could not claim username.' };
  }
  const profile: SocialProfile = {
    username: data.username,
    displayName: data.displayName || data.username,
    userToken,
    sessionId: data.sessionId,
    publicKeyJwk: data.publicKeyJwk || publicKeyJwk,
  };
  saveSocialProfile(profile);
  return { ok: true, profile, recoveryKey };
}

export async function recoverAccountWithKey(
  username: string,
  recoveryKey: string,
): Promise<{ ok: true; profile: SocialProfile; recoveryKey: string } | { ok: false; error: string }> {
  const cleanKey = recoveryKey.trim().toUpperCase();
  if (!cleanKey || cleanKey.replace(/[^A-Z0-9]/g, '').length < 16) {
    return { ok: false, error: 'Enter a valid Recovery Key (SWK-...).' };
  }
  const userToken = await deriveUserTokenFromRecoveryKey(cleanKey);
  const { publicKeyJwk } = await getOrCreateIdentityKeyPair();
  const res = await fetch('/api/users/recover', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: username.toLowerCase().trim().replace(/^@/, ''),
      userToken,
      publicKeyJwk,
    }),
  });
  const data = (await res.json()) as {
    username?: string;
    displayName?: string;
    publicKeyJwk?: JsonWebKey;
    sessionId?: string;
    error?: string;
  };
  if (!res.ok || !data.username) {
    return { ok: false, error: data.error || 'Invalid username or recovery key.' };
  }
  saveRecoveryKey(cleanKey);
  try {
    localStorage.setItem(TOKEN_KEY, userToken);
  } catch {
    // ignore
  }
  const profile: SocialProfile = {
    username: data.username,
    displayName: data.displayName || data.username,
    userToken,
    sessionId: data.sessionId,
    publicKeyJwk: data.publicKeyJwk || publicKeyJwk,
  };
  saveSocialProfile(profile);
  return { ok: true, profile, recoveryKey: cleanKey };
}

export async function generateAndBindRecoveryKey(
  profile: SocialProfile,
): Promise<{ ok: true; profile: SocialProfile; recoveryKey: string } | { ok: false; error: string }> {
  const recoveryKey = generateRecoveryKey();
  const newUserToken = await deriveUserTokenFromRecoveryKey(recoveryKey);
  const res = await fetch('/api/users/rotate-token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      oldUserToken: profile.userToken,
      newUserToken,
    }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    return { ok: false, error: data.error || 'Could not bind recovery key.' };
  }
  saveRecoveryKey(recoveryKey);
  try {
    localStorage.setItem(TOKEN_KEY, newUserToken);
  } catch {
    // ignore
  }
  const updated: SocialProfile = { ...profile, userToken: newUserToken };
  saveSocialProfile(updated);
  return { ok: true, profile: updated, recoveryKey };
}

export function loadDmHistory(peerUsername: string): DecryptedDm[] {
  try {
    const raw = localStorage.getItem(`syncwave:dms:${peerUsername.toLowerCase()}`);
    return raw ? (JSON.parse(raw) as DecryptedDm[]) : [];
  } catch {
    return [];
  }
}

export function appendDmHistory(peerUsername: string, msg: DecryptedDm): DecryptedDm[] {
  const key = `syncwave:dms:${peerUsername.toLowerCase()}`;
  const existing = loadDmHistory(peerUsername);
  if (existing.some((m) => m.id === msg.id)) return existing;
  const next = [...existing, msg].slice(-100);
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export async function encryptDirectMessageForFriend(
  myUsername: string,
  friend: FriendEntry,
  text: string,
): Promise<{ id: string; timestamp: number; iv: string; ciphertext: string }> {
  const { privateKey } = await getOrCreateIdentityKeyPair();
  const sharedKey = await deriveDmSharedKey(privateKey, friend.publicKeyJwk);
  const timestamp = Date.now();
  const id = `dm-${timestamp}-${Math.random().toString(36).slice(2, 8)}`;
  const { iv, ciphertext } = await encryptDmMessage(sharedKey, myUsername, friend.username, timestamp, text);
  return { id, timestamp, iv, ciphertext };
}

export async function decryptIncomingDirectMessage(
  myUsername: string,
  friend: FriendEntry,
  dm: DirectMessagePayload,
): Promise<DecryptedDm> {
  try {
    const { privateKey } = await getOrCreateIdentityKeyPair();
    const sharedKey = await deriveDmSharedKey(privateKey, friend.publicKeyJwk);
    const text = await decryptDmMessage(
      sharedKey,
      dm.fromUsername,
      dm.toUsername || myUsername,
      dm.timestamp,
      dm.iv,
      dm.ciphertext,
    );
    return {
      id: dm.id,
      fromUsername: dm.fromUsername,
      toUsername: dm.toUsername,
      text,
      timestamp: dm.timestamp,
    };
  } catch {
    return {
      id: dm.id,
      fromUsername: dm.fromUsername,
      toUsername: dm.toUsername,
      text: '[Encrypted message — could not verify key]',
      timestamp: dm.timestamp,
    };
  }
}

export function formatLastSeen(online: boolean, lastSeen: number): string {
  if (online) return 'Online now';
  const diffSec = Math.max(0, Math.floor((Date.now() - lastSeen) / 1000));
  if (diffSec < 60) return 'Last seen just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `Last seen ${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `Last seen ${diffHr}h ago`;
  const d = new Date(lastSeen);
  return `Last seen ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function subscribeToWebPush(userToken: string): Promise<{ ok: boolean; error?: string }> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return { ok: false, error: 'Push notifications are not supported in this browser.' };
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    return { ok: false, error: 'Notification permission was denied.' };
  }
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    const keyRes = await fetch('/api/push/vapid-key');
    const { publicKey } = (await keyRes.json()) as { publicKey?: string };
    if (!publicKey) return { ok: false, error: 'Missing VAPID key.' };

    const appServerKey = urlBase64ToUint8Array(publicKey);
    let sub = await reg.pushManager.getSubscription();
    if (sub && sub.options?.applicationServerKey) {
      const existingBytes = new Uint8Array(sub.options.applicationServerKey);
      const mismatch =
        existingBytes.length !== appServerKey.length ||
        existingBytes.some((b, i) => b !== appServerKey[i]);
      if (mismatch) {
        await sub.unsubscribe().catch(() => {});
        sub = null;
      }
    }
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey as BufferSource,
      });
    }
    const saveRes = await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userToken, subscription: sub.toJSON() }),
    });
    if (!saveRes.ok) return { ok: false, error: 'Failed to save push subscription.' };
    localStorage.setItem('syncwave:pushEnabled', 'true');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Push setup failed.' };
  }
}

export function isPushPreferenceEnabled(): boolean {
  try {
    return localStorage.getItem('syncwave:pushEnabled') !== 'false';
  } catch {
    return true;
  }
}

export async function unsubscribeFromWebPush(userToken: string): Promise<{ ok: boolean }> {
  try {
    localStorage.setItem('syncwave:pushEnabled', 'false');
    let endpoint: string | undefined;
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration('/sw.js');
      const sub = await reg?.pushManager?.getSubscription();
      if (sub) {
        endpoint = sub.endpoint;
        await sub.unsubscribe().catch(() => {});
      }
    }
    await fetch('/api/push/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userToken, endpoint }),
    }).catch(() => {});
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
