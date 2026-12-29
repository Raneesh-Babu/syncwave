const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function generateSecureSecret(byteLength = 18): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Derives a server-side authentication verifier from a passphrase.
 * Uses a distinct domain-separation salt so the server never learns the E2EE key.
 */
export async function deriveAuthVerifier(passphrase: string): Promise<string> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: encoder.encode('syncprime:auth-verifier:v1'),
      iterations: 120_000,
      hash: 'SHA-256',
    },
    baseKey,
    256,
  );
  return toHex(new Uint8Array(bits));
}

/**
 * Derives the AES-256-GCM room encryption key.
 * For private rooms, uses the passphrase + roomId.
 * For public rooms, uses a room-scoped key so chat frames are still AES-GCM encrypted in transit.
 */
export async function deriveRoomKey(roomId: string, secret?: string): Promise<CryptoKey> {
  const material = secret && secret.length > 0 ? secret : `public-room:${roomId}`;
  const baseKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(material),
    'PBKDF2',
    false,
    ['deriveKey'],
  );

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: encoder.encode(`syncprime:e2ee-chat:v1:${roomId}`),
      iterations: secret && secret.length > 0 ? 150_000 : 10_000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Computes a human-verifiable Short Authentication String (SAS) fingerprint for the room key.
 */
export async function computeKeyFingerprint(key: CryptoKey): Promise<string> {
  const raw = await crypto.subtle.exportKey('raw', key);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw));
  const hex = toHex(digest.slice(0, 8)).toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

export async function encryptChatMessage(
  key: CryptoKey,
  roomId: string,
  senderId: string,
  timestamp: number,
  plaintext: string,
): Promise<{ iv: string; ciphertext: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = encoder.encode(`${roomId}|${senderId}|${timestamp}`);

  const encrypted = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: aad,
    },
    key,
    encoder.encode(plaintext),
  );

  return {
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(encrypted)),
  };
}

export async function decryptChatMessage(
  key: CryptoKey,
  roomId: string,
  senderId: string,
  timestamp: number,
  ivB64: string,
  ciphertextB64: string,
): Promise<string> {
  const iv = fromBase64(ivB64);
  const ciphertext = fromBase64(ciphertextB64);
  const aad = encoder.encode(`${roomId}|${senderId}|${timestamp}`);

  const decrypted = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: new Uint8Array(iv),
      additionalData: aad,
    },
    key,
    new Uint8Array(ciphertext),
  );

  return decoder.decode(decrypted);
}

export interface ChatPayload {
  text: string;
  imageDataUrl?: string;
  imageName?: string;
  mediaType?: 'image' | 'voice' | 'video';
  mediaDataUrl?: string;
  mediaName?: string;
  viewOnce?: boolean;
  replyTo?: {
    id: string;
    senderName: string;
    textPreview: string;
  };
}

export async function encryptChatPayload(
  key: CryptoKey,
  roomId: string,
  senderId: string,
  timestamp: number,
  payload: ChatPayload,
): Promise<{ iv: string; ciphertext: string }> {
  return encryptChatMessage(key, roomId, senderId, timestamp, JSON.stringify(payload));
}

export async function decryptChatPayload(
  key: CryptoKey,
  roomId: string,
  senderId: string,
  timestamp: number,
  ivB64: string,
  ciphertextB64: string,
): Promise<ChatPayload> {
  const raw = await decryptChatMessage(key, roomId, senderId, timestamp, ivB64, ciphertextB64);
  try {
    const parsed = JSON.parse(raw) as ChatPayload;
    if (parsed && typeof parsed.text === 'string') {
      return parsed;
    }
  } catch {
    // plain text fallback
  }
  return { text: raw };
}

const IDENTITY_KEY_STORAGE = 'syncwave:ecdhKeyPair';

export async function getOrCreateIdentityKeyPair(): Promise<{
  publicKeyJwk: JsonWebKey;
  privateKey: CryptoKey;
}> {
  try {
    const raw = localStorage.getItem(IDENTITY_KEY_STORAGE);
    if (raw) {
      const parsed = JSON.parse(raw) as { pub: JsonWebKey; priv: JsonWebKey };
      if (parsed?.pub && parsed?.priv) {
        const privateKey = await crypto.subtle.importKey(
          'jwk',
          parsed.priv,
          { name: 'ECDH', namedCurve: 'P-256' },
          true,
          ['deriveKey', 'deriveBits'],
        );
        return { publicKeyJwk: parsed.pub, privateKey };
      }
    }
  } catch {
    // regenerate if corrupt
  }

  const pair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits'],
  );
  const publicKeyJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const privateKeyJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  try {
    localStorage.setItem(IDENTITY_KEY_STORAGE, JSON.stringify({ pub: publicKeyJwk, priv: privateKeyJwk }));
  } catch {
    // ignore storage quota
  }
  return { publicKeyJwk, privateKey: pair.privateKey };
}

export async function deriveDmSharedKey(
  myPrivateKey: CryptoKey,
  peerPublicKeyJwk: Record<string, unknown>,
): Promise<CryptoKey> {
  const peerPub = await crypto.subtle.importKey(
    'jwk',
    peerPublicKeyJwk as JsonWebKey,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  return crypto.subtle.deriveKey(
    { name: 'ECDH', public: peerPub },
    myPrivateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptDmMessage(
  key: CryptoKey,
  fromUsername: string,
  toUsername: string,
  timestamp: number,
  text: string,
): Promise<{ iv: string; ciphertext: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const pairId = [fromUsername.toLowerCase(), toUsername.toLowerCase()].sort().join(':');
  const aad = encoder.encode(`${pairId}:${timestamp}`);
  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    key,
    encoder.encode(text),
  );
  return {
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(cipherBuf)),
  };
}

export async function decryptDmMessage(
  key: CryptoKey,
  fromUsername: string,
  toUsername: string,
  timestamp: number,
  ivB64: string,
  ciphertextB64: string,
): Promise<string> {
  const iv = fromBase64(ivB64);
  const cipherBytes = fromBase64(ciphertextB64);
  const pairId = [fromUsername.toLowerCase(), toUsername.toLowerCase()].sort().join(':');
  const aad = encoder.encode(`${pairId}:${timestamp}`);
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad },
    key,
    cipherBytes as BufferSource,
  );
  return decoder.decode(plainBuf);
}

export async function deriveFriendRoomSecret(
  myPrivateKey: CryptoKey,
  peerPublicKeyJwk: Record<string, unknown>,
): Promise<string> {
  const peerPub = await crypto.subtle.importKey(
    'jwk',
    peerPublicKeyJwk as JsonWebKey,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: peerPub },
    myPrivateKey,
    256,
  );
  return toBase64(new Uint8Array(bits)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const BASE32_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateRecoveryKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let raw = '';
  for (let i = 0; i < 32; i++) {
    raw += BASE32_ALPHABET[bytes[i] % BASE32_ALPHABET.length];
  }
  const groups = raw.match(/.{1,4}/g) || [raw];
  return `SWK-${groups.join('-')}`;
}

export async function deriveUserTokenFromRecoveryKey(recoveryKey: string): Promise<string> {
  const normalized = recoveryKey.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const digest = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`syncwave-recovery-v1:${normalized}`),
  );
  return toHex(new Uint8Array(digest));
}
