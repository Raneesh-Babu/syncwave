import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { nanoid } from 'nanoid';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ClientMessage, MediaSourceType, PublicKeyJwk, RoomVisibility } from '../shared/protocol.ts';
import { isValidMediaUrl, RoomManager, sanitizeText, type PeerConnection, type Room } from './roomManager.ts';
import { socialStore } from './socialStore.ts';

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

app.use(express.json({ limit: '350kb' }));

function sanitizePreviewImage(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^https:\/\/[^\s]{4,512}$/i.test(trimmed)) return trimmed;
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]{10,260000}$/i.test(trimmed)) {
    return trimmed;
  }
  return undefined;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(lower.slice(7));
  }
  if (net.isIPv4(lower)) {
    const parts = lower.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(lower)) {
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('fe80') || lower.startsWith('ff')) return true;
    return false;
  }
  return true;
}

interface LinkPreviewData {
  url: string;
  title: string;
  description?: string;
  image?: string;
  siteName?: string;
}

const linkPreviewCache = new Map<string, { data: LinkPreviewData; expiresAt: number }>();

function extractMetaTag(html: string, key: string): string | undefined {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']{1,400})["']`, 'i');
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']{1,400})["'][^>]+(?:property|name)=["']${escaped}["']`, 'i');
  const m = html.match(re1) || html.match(re2);
  if (!m?.[1]) return undefined;
  return m[1]
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  skip: (req) => req.path === '/health' || req.path.startsWith('/admin'),
  standardHeaders: true,
  legacyHeaders: false,
});

const adminLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
});

const strictRoomLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  message: { error: 'Too many room requests. Please wait a minute.' },
  standardHeaders: true,
  legacyHeaders: false,
});

app.use('/api', apiLimiter);

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, serverTime: Date.now() });
});

// Public Google Drive folder playlist parser
app.get('/api/gdrive-folder/:folderId', async (req, res) => {
  const folderId = String(req.params.folderId || '').trim();
  if (!/^[a-zA-Z0-9_-]{10,64}$/.test(folderId)) {
    res.status(400).json({ error: 'Invalid Google Drive folder ID.' });
    return;
  }

  try {
    const viewUrl = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}#list`;
    const response = await fetch(viewUrl, {
      signal: AbortSignal.timeout(7000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; SyncWave/1.0)',
        Accept: 'text/html',
      },
    });
    if (!response.ok) {
      res.status(502).json({ error: 'Could not read Google Drive folder (make sure sharing is "Anyone with the link").' });
      return;
    }
    const html = await response.text();
    const items: Array<{ id: string; title: string; sourceType: 'gdrive'; sourceUrl: string }> = [];
    const seen = new Set<string>();

    // Match embeddedfolderview entry rows: <a href="https://drive.google.com/file/d/<ID>/view..." ...><div class="flip-entry-title">Title</div>
    const entryRegex = /href="https:\/\/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{10,64})\/[^"]*"[^>]*>[\s\S]*?<div[^>]*class="flip-entry-title"[^>]*>([^<]+)<\/div>/gi;
    let match: RegExpExecArray | null;
    while ((match = entryRegex.exec(html)) !== null && items.length < 100) {
      const id = match[1];
      const rawTitle = match[2]
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      items.push({
        id,
        title: sanitizeText(rawTitle, 120, `Drive Track ${items.length + 1}`),
        sourceType: 'gdrive',
        sourceUrl: `/api/gdrive/${id}`,
      });
    }

    // Fallback: match any /file/d/<ID>/ links if class markup differs
    if (items.length === 0) {
      const linkRegex = /https:\/\/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{10,64})\/[^"'\s<>]*/gi;
      while ((match = linkRegex.exec(html)) !== null && items.length < 100) {
        const id = match[1];
        if (!id || seen.has(id)) continue;
        seen.add(id);
        items.push({
          id,
          title: `Drive Media ${items.length + 1}`,
          sourceType: 'gdrive',
          sourceUrl: `/api/gdrive/${id}`,
        });
      }
    }

    if (items.length === 0) {
      res.status(404).json({
        error: 'No playable files found. Ensure the Google Drive folder is shared as "Anyone with the link".',
      });
      return;
    }

    res.json({ folderId, items });
  } catch {
    res.status(502).json({ error: 'Timed out fetching Google Drive folder.' });
  }
});

// YouTube Playlist Parser (supports YOUTUBE_API_KEY, ytInitialData scrape, and RSS fallback)
const ytPlaylistCache = new Map<
  string,
  { items: Array<{ id: string; title: string; sourceType: 'youtube'; sourceUrl: string }>; expiresAt: number }
>();

function extractBalancedJsonObject(source: string, startIdx: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIdx; i < source.length; i++) {
    const ch = source[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}

function collectYouTubePlaylistRenderers(
  node: unknown,
  out: Array<{ id: string; title: string; sourceType: 'youtube'; sourceUrl: string }>,
  seen: Set<string>,
) {
  if (!node || out.length >= 100) return;
  if (Array.isArray(node)) {
    for (const item of node) {
      collectYouTubePlaylistRenderers(item, out, seen);
      if (out.length >= 100) break;
    }
    return;
  }
  if (typeof node !== 'object') return;
  const obj = node as Record<string, unknown>;
  const pvr = obj.playlistVideoRenderer as Record<string, unknown> | undefined;
  if (pvr && typeof pvr.videoId === 'string' && /^[\w-]{11}$/.test(pvr.videoId)) {
    const vid = pvr.videoId;
    if (!seen.has(vid)) {
      seen.add(vid);
      const titleObj = pvr.title as { simpleText?: string; runs?: Array<{ text?: string }> } | undefined;
      const rawTitle =
        titleObj?.simpleText ||
        titleObj?.runs?.map((r) => r.text || '').join('') ||
        `YouTube Video ${out.length + 1}`;
      out.push({
        id: vid,
        title: sanitizeText(rawTitle, 120, `YouTube Video ${out.length + 1}`),
        sourceType: 'youtube',
        sourceUrl: `https://www.youtube.com/watch?v=${vid}`,
      });
    }
    return;
  }
  for (const val of Object.values(obj)) {
    collectYouTubePlaylistRenderers(val, out, seen);
    if (out.length >= 100) break;
  }
}

app.get('/api/youtube-playlist/:listId', async (req, res) => {
  const listId = String(req.params.listId || '').trim();
  if (!/^[a-zA-Z0-9_-]{10,64}$/.test(listId)) {
    res.status(400).json({ error: 'Invalid YouTube playlist ID.' });
    return;
  }
  if (listId.startsWith('RD')) {
    res.status(400).json({ error: 'Auto-generated YouTube Mixes cannot be imported. Use a Public or Unlisted playlist.' });
    return;
  }

  const cached = ytPlaylistCache.get(listId);
  if (cached && cached.expiresAt > Date.now()) {
    res.json({ listId, items: cached.items });
    return;
  }

  const items: Array<{ id: string; title: string; sourceType: 'youtube'; sourceUrl: string }> = [];
  const seen = new Set<string>();

  try {
    const apiKey = process.env.YOUTUBE_API_KEY || '';
    if (apiKey) {
      let pageToken = '';
      for (let page = 0; page < 2 && items.length < 100; page++) {
        const apiUrl = `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&maxResults=50&playlistId=${encodeURIComponent(listId)}&key=${encodeURIComponent(apiKey)}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
        const apiRes = await fetch(apiUrl, { signal: AbortSignal.timeout(6000) });
        if (!apiRes.ok) break;
        const json = (await apiRes.json()) as {
          nextPageToken?: string;
          items?: Array<{ snippet?: { title?: string; resourceId?: { videoId?: string } } }>;
        };
        for (const entry of json.items || []) {
          const vid = entry.snippet?.resourceId?.videoId;
          const title = entry.snippet?.title;
          if (!vid || !/^[\w-]{11}$/.test(vid) || seen.has(vid)) continue;
          if (title === 'Private video' || title === 'Deleted video') continue;
          seen.add(vid);
          items.push({
            id: vid,
            title: sanitizeText(title || '', 120, `YouTube Video ${items.length + 1}`),
            sourceType: 'youtube',
            sourceUrl: `https://www.youtube.com/watch?v=${vid}`,
          });
        }
        if (!json.nextPageToken) break;
        pageToken = json.nextPageToken;
      }
    }

    if (items.length === 0) {
      const pageRes = await fetch(`https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`, {
        signal: AbortSignal.timeout(7000),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      if (pageRes.ok) {
        const html = await pageRes.text();
        const marker = 'var ytInitialData = ';
        const idx = html.indexOf(marker);
        if (idx !== -1) {
          const jsonStr = extractBalancedJsonObject(html, idx + marker.length);
          if (jsonStr) {
            try {
              const initialData = JSON.parse(jsonStr);
              collectYouTubePlaylistRenderers(initialData, items, seen);
            } catch {
              // fallback to RSS below
            }
          }
        }
      }
    }

    if (items.length === 0) {
      const rssRes = await fetch(`https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(listId)}`, {
        signal: AbortSignal.timeout(6000),
      });
      if (rssRes.ok) {
        const xml = await rssRes.text();
        const entryRe = /<entry>[\s\S]*?<yt:videoId>([\w-]{11})<\/yt:videoId>[\s\S]*?<title>([^<]+)<\/title>[\s\S]*?<\/entry>/gi;
        let m: RegExpExecArray | null;
        while ((m = entryRe.exec(xml)) !== null && items.length < 100) {
          const vid = m[1];
          const title = m[2]
            .replace(/&amp;/g, '&')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .trim();
          if (seen.has(vid)) continue;
          seen.add(vid);
          items.push({
            id: vid,
            title: sanitizeText(title, 120, `YouTube Video ${items.length + 1}`),
            sourceType: 'youtube',
            sourceUrl: `https://www.youtube.com/watch?v=${vid}`,
          });
        }
      }
    }

    if (items.length === 0) {
      res.status(502).json({
        error: 'Could not read YouTube playlist. Make sure it is Public or Unlisted.',
      });
      return;
    }

    if (ytPlaylistCache.size > 100) {
      const firstKey = ytPlaylistCache.keys().next().value;
      if (firstKey) ytPlaylistCache.delete(firstKey);
    }
    ytPlaylistCache.set(listId, { items, expiresAt: Date.now() + 5 * 60_000 });
    res.json({ listId, items });
  } catch {
    res.status(502).json({ error: 'Timed out fetching YouTube playlist.' });
  }
});

async function resolveYouTubeTitleServer(sourceUrl: string): Promise<string | null> {
  const cached = linkPreviewCache.get(sourceUrl);
  if (cached && cached.expiresAt > Date.now() && cached.data.title && cached.data.title !== 'YouTube Video') {
    return cached.data.title;
  }
  try {
    const oembedRes = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(sourceUrl)}&format=json`,
      { signal: AbortSignal.timeout(3000) },
    );
    if (!oembedRes.ok) return null;
    const oembed = (await oembedRes.json()) as { title?: string };
    const clean = oembed.title ? sanitizeText(oembed.title, 120) : '';
    if (!clean) return null;
    linkPreviewCache.set(sourceUrl, {
      data: { url: sourceUrl, title: clean, siteName: 'YouTube' },
      expiresAt: Date.now() + 15 * 60_000,
    });
    return clean;
  } catch {
    return null;
  }
}

// SSRF-safe Link Preview metadata endpoint
app.get('/api/link-preview', async (req, res) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  if (!rawUrl || rawUrl.length > 2048) {
    res.status(400).json({ error: 'Invalid URL.' });
    return;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    res.status(400).json({ error: 'Malformed URL.' });
    return;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    res.status(400).json({ error: 'Only HTTP/HTTPS URLs are supported.' });
    return;
  }

  const hostLower = parsed.hostname.toLowerCase();
  if (hostLower === 'localhost' || hostLower.endsWith('.local') || hostLower.endsWith('.internal')) {
    res.status(403).json({ error: 'Blocked host.' });
    return;
  }

  const cached = linkPreviewCache.get(rawUrl);
  if (cached && cached.expiresAt > Date.now()) {
    res.json(cached.data);
    return;
  }

  // Fast-path YouTube URLs without scraping HTML
  const ytMatch = rawUrl.match(
    /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/,
  );
  if (ytMatch?.[1]) {
    const ytId = ytMatch[1];
    const data: LinkPreviewData = {
      url: rawUrl,
      title: 'YouTube Video',
      siteName: 'YouTube',
      image: `https://img.youtube.com/vi/${ytId}/hqdefault.jpg`,
    };
    try {
      const oembedRes = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${ytId}`)}&format=json`,
        { signal: AbortSignal.timeout(3000) },
      );
      if (oembedRes.ok) {
        const oembed = (await oembedRes.json()) as { title?: string; author_name?: string };
        if (oembed.title) data.title = sanitizeText(oembed.title, 120, 'YouTube Video');
        if (oembed.author_name) data.description = `By ${sanitizeText(oembed.author_name, 60)}`;
      }
    } catch {
      // fallback to basic YouTube card
    }
    linkPreviewCache.set(rawUrl, { data, expiresAt: Date.now() + 15 * 60_000 });
    res.json(data);
    return;
  }

  try {
    if (net.isIP(hostLower)) {
      if (isPrivateOrReservedIp(hostLower)) {
        res.status(403).json({ error: 'Private IP blocked.' });
        return;
      }
    } else {
      const records = await dns.lookup(hostLower, { all: true });
      if (!records.length || records.some((r) => isPrivateOrReservedIp(r.address))) {
        res.status(403).json({ error: 'Resolved to private or invalid IP.' });
        return;
      }
    }

    const response = await fetch(rawUrl, {
      redirect: 'manual',
      signal: AbortSignal.timeout(4000),
      headers: {
        'User-Agent': 'SyncWaveLinkPreview/1.0 (+https://syncwave.app)',
        Accept: 'text/html,application/xhtml+xml',
      },
    });

    if (!response.ok || response.status >= 300) {
      const fallback: LinkPreviewData = { url: rawUrl, title: parsed.hostname, siteName: parsed.hostname };
      linkPreviewCache.set(rawUrl, { data: fallback, expiresAt: Date.now() + 5 * 60_000 });
      res.json(fallback);
      return;
    }

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
      const fallback: LinkPreviewData = { url: rawUrl, title: parsed.hostname, siteName: parsed.hostname };
      res.json(fallback);
      return;
    }

    // Read at most 512 KB
    const reader = response.body?.getReader();
    let html = '';
    if (reader) {
      const decoder = new TextDecoder('utf-8', { fatal: false });
      let bytes = 0;
      while (bytes < 512 * 1024) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        html += decoder.decode(value, { stream: true });
        if (html.includes('</head>')) break;
      }
      void reader.cancel();
    }

    const ogTitle = extractMetaTag(html, 'og:title') || extractMetaTag(html, 'twitter:title');
    const titleTagMatch = html.match(/<title[^>]*>([^<]{1,200})<\/title>/i);
    const title = sanitizeText(ogTitle || titleTagMatch?.[1] || parsed.hostname, 120, parsed.hostname);
    const description = sanitizeText(
      extractMetaTag(html, 'og:description') || extractMetaTag(html, 'description') || '',
      200,
    ) || undefined;
    const rawImg = extractMetaTag(html, 'og:image') || extractMetaTag(html, 'twitter:image');
    let image: string | undefined;
    if (rawImg) {
      try {
        const resolvedImg = new URL(rawImg, parsed.origin);
        if (resolvedImg.protocol === 'https:' || resolvedImg.protocol === 'http:') {
          image = resolvedImg.toString();
        }
      } catch {
        // ignore invalid og:image
      }
    }
    const siteName = sanitizeText(extractMetaTag(html, 'og:site_name') || parsed.hostname, 60) || parsed.hostname;

    const data: LinkPreviewData = { url: rawUrl, title, description, image, siteName };
    if (linkPreviewCache.size > 500) {
      const firstKey = linkPreviewCache.keys().next().value;
      if (firstKey) linkPreviewCache.delete(firstKey);
    }
    linkPreviewCache.set(rawUrl, { data, expiresAt: Date.now() + 15 * 60_000 });
    res.json(data);
  } catch {
    res.json({ url: rawUrl, title: parsed.hostname, siteName: parsed.hostname });
  }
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
const scheduledHostTokens = new Map<string, string>();

app.get('/api/scheduled', (_req, res) => {
  res.json({ scheduled: roomManager.listScheduled() });
});

app.post('/api/scheduled', strictRoomLimiter, (req, res) => {
  const { title, hostName, scheduledAt, sourceTitle, previewImage } = req.body as {
    title?: string;
    hostName?: string;
    scheduledAt?: string;
    sourceTitle?: string;
    previewImage?: string;
  };
  const created = roomManager.createScheduled(
    title ?? 'Watch Party',
    hostName ?? 'Host',
    scheduledAt ?? 'Tonight • 8:00 PM',
    sourceTitle,
    sanitizePreviewImage(previewImage),
  );
  const hostToken = nanoid(24);
  scheduledHostTokens.set(created.id, hostToken);
  res.status(201).json({ party: created, hostToken });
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
  const id = String(req.params.id);
  const expectedToken = scheduledHostTokens.get(id);
  const providedToken = (req.header('x-schedule-token') || '').trim();
  if (expectedToken && providedToken !== expectedToken) {
    res.status(403).json({ error: 'Only the creator can delete this scheduled party.' });
    return;
  }
  const removed = roomManager.deleteScheduled(id);
  if (!removed) {
    res.status(404).json({ error: 'Scheduled party not found.' });
    return;
  }
  scheduledHostTokens.delete(id);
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
      previewImage,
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
      previewImage?: string;
    };

    if (adminConfig.publicRoomsLocked && (visibility === 'public' || !visibility)) {
      res.status(503).json({ error: 'Public party creation is temporarily paused by the administrator.' });
      return;
    }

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
      previewImage: sanitizePreviewImage(previewImage),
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

// ---------------------------------------------------------------------------
// Social, Friends & Web Push APIs (Baserow-backed via socialStore)
// ---------------------------------------------------------------------------
app.get('/api/users/me', (req, res) => {
  const userToken = typeof req.query.userToken === 'string' ? req.query.userToken : '';
  const user = socialStore.getUserByToken(userToken);
  if (!user) {
    res.status(404).json({ error: 'Not registered.' });
    return;
  }
  res.json({
    username: user.username,
    displayName: user.displayName,
    publicKeyJwk: user.publicKeyJwk,
    lastSeen: user.lastSeen,
  });
});

app.post('/api/users/register', strictRoomLimiter, async (req, res) => {
  const { username, userToken, displayName, publicKeyJwk } = req.body as {
    username?: string;
    userToken?: string;
    displayName?: string;
    publicKeyJwk?: PublicKeyJwk;
  };
  const cleanCheck = (username || '').toLowerCase().trim();
  if (adminConfig.registrationsLocked && cleanCheck !== 'raneesh' && !socialStore.getUserByToken(userToken || '')) {
    res.status(503).json({ error: 'New account registrations are temporarily paused by the administrator.' });
    return;
  }
  const result = await socialStore.registerUser({
    username: username || '',
    userToken: userToken || '',
    displayName: displayName || '',
    publicKeyJwk: publicKeyJwk || {},
  });
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  // Notify accepted online friends so they receive the recovered device's new publicKeyJwk immediately
  for (const f of socialStore.getFriendsForUser(result.user.username)) {
    if (f.status === 'accepted') {
      sendToSocialUser(f.username, { type: 'friend:update' });
    }
  }
  res.json({
    username: result.user.username,
    displayName: result.user.displayName,
    publicKeyJwk: result.user.publicKeyJwk,
    sessionId: result.user.activeSessionId,
  });
});

app.post('/api/users/recover', strictRoomLimiter, async (req, res) => {
  const { username, userToken, publicKeyJwk } = req.body as {
    username?: string;
    userToken?: string;
    publicKeyJwk?: PublicKeyJwk;
  };
  const result = await socialStore.recoverAccount({
    username: username || '',
    userToken: userToken || '',
    publicKeyJwk: publicKeyJwk || {},
  });
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  // Notify accepted online friends so they receive the recovered device's new publicKeyJwk immediately
  for (const f of socialStore.getFriendsForUser(result.user.username)) {
    if (f.status === 'accepted') {
      sendToSocialUser(f.username, { type: 'friend:update' });
    }
  }
  res.json({
    username: result.user.username,
    displayName: result.user.displayName,
    publicKeyJwk: result.user.publicKeyJwk,
    sessionId: result.user.activeSessionId,
  });
});

app.post('/api/users/logout', (req, res) => {
  const { userToken } = req.body as { userToken?: string };
  const user = socialStore.logoutUser(userToken || '');
  if (!user) {
    res.status(401).json({ error: 'Not signed in.' });
    return;
  }
  const sockets = onlineSocialSockets.get(user.username);
  if (sockets) {
    for (const sock of sockets) {
      try {
        sock.close(1000, 'Logged out');
      } catch {
        // ignore
      }
    }
    onlineSocialSockets.delete(user.username);
  }
  if (socialStore.markOffline(user.username)) {
    broadcastPresenceToFriends(user.username, false);
  }
  res.json({ ok: true });
});

app.post('/api/users/rotate-token', strictRoomLimiter, async (req, res) => {
  const { oldUserToken, newUserToken } = req.body as {
    oldUserToken?: string;
    newUserToken?: string;
  };
  const ok = await socialStore.rotateUserToken(oldUserToken || '', newUserToken || '');
  if (!ok) {
    res.status(400).json({ error: 'Could not rotate recovery key.' });
    return;
  }
  res.json({ ok: true });
});

app.get('/api/users/search', (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const me = typeof req.query.me === 'string' ? req.query.me : undefined;
  res.json({ users: socialStore.searchUsers(q, me) });
});

app.get('/api/friends', (req, res) => {
  const userToken = typeof req.query.userToken === 'string' ? req.query.userToken : '';
  const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : undefined;
  const me = socialStore.getUserByToken(userToken);
  if (!me || (sessionId && !socialStore.validateSession(me, sessionId))) {
    res.status(401).json({ error: 'Register a username first.' });
    return;
  }
  res.json({
    friends: socialStore.getFriendsForUser(me.username),
    blocked: socialStore.getBlockedList(me.username),
  });
});

app.delete('/api/users/me', async (req, res) => {
  const userToken =
    (typeof req.query.userToken === 'string' ? req.query.userToken : '') ||
    ((req.body as { userToken?: string } | undefined)?.userToken ?? '');
  const deleted = await socialStore.deleteAccount(userToken);
  if (!deleted) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  onlineSocialSockets.delete(deleted);
  res.json({ ok: true });
});

app.post('/api/users/notification-icon', (req, res) => {
  const { userToken, icon } = req.body as { userToken?: string; icon?: string };
  if (!userToken || typeof icon !== 'string' || icon.length > 2800) {
    res.status(400).json({ error: 'Notification thumbnail must be under 2.8 KB.' });
    return;
  }
  const ok = socialStore.setNotificationIcon(userToken, icon);
  if (!ok) {
    res.status(404).json({ error: 'Register a username first.' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/users/display-name', async (req, res) => {
  const { userToken, displayName } = req.body as { userToken?: string; displayName?: string };
  if (!userToken || typeof displayName !== 'string' || !displayName.trim()) {
    res.status(400).json({ error: 'Invalid display name.' });
    return;
  }
  const updated = await socialStore.updateDisplayName(userToken, displayName);
  if (!updated) {
    res.status(404).json({ error: 'Register a username first.' });
    return;
  }
  for (const f of socialStore.getFriendsForUser(updated.username)) {
    if (f.status === 'accepted') {
      sendToSocialUser(f.username, { type: 'friend:update' });
    }
  }
  res.json({ ok: true, displayName: updated.displayName });
});

app.post('/api/friends/ping', strictRoomLimiter, (_req, res) => {
  res.status(410).json({ error: 'Ping feature is temporarily disabled.' });
});

app.post('/api/friends/unfriend', async (req, res) => {
  const { userToken, targetUsername } = req.body as { userToken?: string; targetUsername?: string };
  const me = socialStore.getUserByToken(userToken || '');
  if (!me) {
    res.status(401).json({ error: 'Register a username first.' });
    return;
  }
  const cleanTarget = (targetUsername || '').toLowerCase().trim().replace(/^@/, '');
  await socialStore.unfriendUser(me, cleanTarget);
  roomManager.resetFriendChatKickState(me.username, cleanTarget);
  sendToSocialUser(me.username, { type: 'friend:update' });
  sendToSocialUser(cleanTarget, { type: 'friend:update' });
  res.json({ ok: true });
});

app.post('/api/friends/block', async (req, res) => {
  const { userToken, targetUsername, block } = req.body as {
    userToken?: string;
    targetUsername?: string;
    block?: boolean;
  };
  const me = socialStore.getUserByToken(userToken || '');
  if (!me) {
    res.status(401).json({ error: 'Register a username first.' });
    return;
  }
  const cleanTarget = (targetUsername || '').toLowerCase().trim().replace(/^@/, '');
  await socialStore.blockUser(me, cleanTarget, block !== false);
  sendToSocialUser(me.username, { type: 'friend:update' });
  sendToSocialUser(cleanTarget, { type: 'friend:update' });
  res.json({ ok: true });
});

app.post('/api/friends/request', async (req, res) => {
  const { userToken, toUsername } = req.body as { userToken?: string; toUsername?: string };
  const me = socialStore.getUserByToken(userToken || '');
  if (!me) {
    res.status(401).json({ error: 'Register a username first.' });
    return;
  }
  const result = await socialStore.sendFriendRequest(me, toUsername || '');
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  const cleanTarget = (toUsername || '').toLowerCase().trim().replace(/^@/, '');
  sendToSocialUser(cleanTarget, { type: 'friend:update' });
  sendToSocialUser(me.username, { type: 'friend:update' });
  void socialStore.sendPushToUser(cleanTarget, {
    title: 'SyncWave Friend Request',
    body: `@${me.username} sent you a friend request`,
    url: '/?tab=friends',
    tag: `friend-req-${me.username}`,
  });
  res.json({ ok: true, status: result.status });
});

app.post('/api/friends/respond', async (req, res) => {
  const { userToken, fromUsername, accept } = req.body as {
    userToken?: string;
    fromUsername?: string;
    accept?: boolean;
  };
  const me = socialStore.getUserByToken(userToken || '');
  if (!me) {
    res.status(401).json({ error: 'Register a username first.' });
    return;
  }
  const result = await socialStore.respondFriendRequest(me, fromUsername || '', Boolean(accept));
  if (!result.ok) {
    res.status(404).json({ error: result.error });
    return;
  }
  const cleanFrom = (fromUsername || '').toLowerCase().trim().replace(/^@/, '');
  sendToSocialUser(cleanFrom, { type: 'friend:update' });
  sendToSocialUser(me.username, { type: 'friend:update' });
  res.json({ ok: true });
});

app.post('/api/friends/chat-room', (req, res) => {
  const { userToken, friendUsername, authVerifier } = req.body as {
    userToken?: string;
    friendUsername?: string;
    authVerifier?: string;
  };
  const me = socialStore.getUserByToken(userToken || '');
  if (!me) {
    res.status(401).json({ error: 'Register a username first.' });
    return;
  }
  const cleanFriend = (friendUsername || '').toLowerCase().trim().replace(/^@/, '');
  const friend = socialStore.getUserByUsername(cleanFriend);
  if (!friend || !socialStore.areFriends(me.username, cleanFriend)) {
    res.status(403).json({ error: 'You must be accepted friends to open a private chat.' });
    return;
  }
  if (!authVerifier || authVerifier.length < 16) {
    res.status(400).json({ error: 'Invalid auth verifier.' });
    return;
  }
  const pairKey = [me.username, cleanFriend].sort().join(':');
  const hash = crypto.createHash('sha256').update(pairKey).digest('hex').slice(0, 8).toUpperCase();
  const roomId = `CHAT-${hash}`;
  const room = roomManager.getOrCreateFriendRoom({
    id: roomId,
    name: `${me.displayName} & ${friend.displayName}`,
    authVerifier,
    participantUsernames: [me.username, cleanFriend],
  });
  res.json({ roomId: room.id, roomName: room.name });
});

app.get('/api/push/vapid-key', (_req, res) => {
  res.json({ publicKey: socialStore.getVapidPublicKey() });
});

app.post('/api/push/subscribe', async (req, res) => {
  const { userToken, subscription } = req.body as {
    userToken?: string;
    subscription?: { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  };
  const me = socialStore.getUserByToken(userToken || '');
  if (!me) {
    res.status(401).json({ error: 'Register a username first.' });
    return;
  }
  if (!subscription?.endpoint || !subscription.keys?.p256dh || !subscription.keys?.auth) {
    res.status(400).json({ error: 'Invalid push subscription.' });
    return;
  }
  await socialStore.savePushSubscription(me.username, {
    endpoint: subscription.endpoint,
    keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth },
  });
  res.json({ ok: true });
});

app.post('/api/push/unsubscribe', async (req, res) => {
  const { userToken, endpoint } = req.body as {
    userToken?: string;
    endpoint?: string;
  };
  const me = socialStore.getUserByToken(userToken || '');
  if (!me) {
    res.status(401).json({ error: 'Register a username first.' });
    return;
  }
  await socialStore.removePushSubscription(me.username, endpoint);
  res.json({ ok: true });
});

// ==========================================
// Admin Panel API (@raneesh only)
// ==========================================
const adminConfig = {
  registrationsLocked: false,
  publicRoomsLocked: false,
};

interface AdminAuditEntry {
  ts: string;
  action: string;
  target: string;
  ip: string;
  outcome: string;
}
const adminAuditLog: AdminAuditEntry[] = [];

function adminAudit(action: string, target: string, ip: string | undefined, outcome: string) {
  const entry: AdminAuditEntry = {
    ts: new Date().toISOString(),
    action,
    target,
    ip: ip || 'unknown',
    outcome,
  };
  adminAuditLog.unshift(entry);
  if (adminAuditLog.length > 100) adminAuditLog.length = 100;
  console.log(
    `[ADMIN_AUDIT] ts=${entry.ts} admin=administrator action=${action} target=${target} ip=${entry.ip} outcome=${outcome}`,
  );
}

function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  const authHeader = req.header('authorization') || '';
  const userToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const sessionId = (req.header('x-session-id') || '').trim();
  const user = userToken ? socialStore.getUserByToken(userToken) : undefined;
  if (!user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (user.username !== 'raneesh') {
    res.status(403).json({ error: 'Admin access is restricted to the administrator.' });
    return;
  }
  if (!socialStore.validateAdminSession(user, sessionId)) {
    res.status(401).json({ error: 'Invalid or expired admin session.' });
    return;
  }
  next();
}

function disconnectSocialAndRoomUser(cleanUsername: string, reason: string) {
  let disconnectedSockets = 0;
  const sockets = onlineSocialSockets.get(cleanUsername);
  if (sockets) {
    for (const sock of Array.from(sockets)) {
      if (sock.readyState === 1) {
        sock.send(JSON.stringify({ type: 'social:kicked', reason }));
        sock.close(4003, reason);
      }
      disconnectedSockets += 1;
    }
    onlineSocialSockets.delete(cleanUsername);
  }
  while (socialStore.isOnline(cleanUsername)) {
    socialStore.markOffline(cleanUsername);
  }
  broadcastPresenceToFriends(cleanUsername, false);

  let kickedPeers = 0;
  for (const { room, peer } of roomManager.findPeersByUsername(cleanUsername)) {
    roomManager.sendToPeer(peer, { type: 'room:kicked', reason });
    try {
      peer.ws.close(4003, reason);
    } catch {
      // ignore
    }
    roomManager.removePeer(room, peer.id, true);
    if (roomManager.getRoom(room.id)) {
      broadcastParticipants(room);
    }
    kickedPeers += 1;
  }
  return { disconnectedSockets, kickedPeers };
}

app.use('/api/admin', adminLimiter, requireAdmin);

app.get('/api/admin/overview', (_req, res) => {
  let onlineSocialSocketsTotal = 0;
  for (const set of onlineSocialSockets.values()) onlineSocialSocketsTotal += set.size;
  res.json({
    serverTime: Date.now(),
    uptimeSeconds: Math.floor(process.uptime()),
    nodeVersion: process.version,
    memoryUsage: process.memoryUsage(),
    wsClientsTotal: wss.clients.size,
    onlineSocialSocketsTotal,
    linkPreviewCacheSize: linkPreviewCache.size,
    roomsSummary: roomManager.getRoomsSummary(),
    socialSummary: socialStore.getAdminSummary(),
    adminConfig: { ...adminConfig },
    auditLog: adminAuditLog.slice(0, 30),
  });
});

app.post('/api/admin/config', (req, res) => {
  const { registrationsLocked, publicRoomsLocked } = (req.body || {}) as {
    registrationsLocked?: boolean;
    publicRoomsLocked?: boolean;
  };
  if (typeof registrationsLocked === 'boolean') adminConfig.registrationsLocked = registrationsLocked;
  if (typeof publicRoomsLocked === 'boolean') adminConfig.publicRoomsLocked = publicRoomsLocked;
  adminAudit(
    'update_config',
    `reg=${adminConfig.registrationsLocked},pub=${adminConfig.publicRoomsLocked}`,
    req.ip,
    'ok',
  );
  res.json({ ok: true, adminConfig: { ...adminConfig } });
});

app.post('/api/admin/rooms/:id/unlock', (req, res) => {
  const room = roomManager.getRoom(req.params.id);
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }
  room.settings.roomLocked = false;
  broadcastParticipants(room);
  roomManager.broadcast(room, {
    type: 'system:notice',
    text: 'Room was unlocked by administrator.',
    timestamp: Date.now(),
  });
  adminAudit('unlock_room', req.params.id, req.ip, 'ok');
  res.json({ ok: true });
});

app.post('/api/admin/users/:username/test-push', async (req, res) => {
  const target = req.params.username.toLowerCase().trim().replace(/^@/, '');
  if (!target) {
    res.status(400).json({ error: 'Invalid username.' });
    return;
  }
  await socialStore.sendPushToUser(target, {
    title: 'SyncWave Admin Test',
    body: 'Push notifications are active on this device.',
    url: '/',
    tag: `admin-test-${Date.now()}`,
  });
  adminAudit('test_push', target, req.ip, 'ok');
  res.json({ ok: true });
});

app.get('/api/admin/rooms', (_req, res) => {
  res.json({
    rooms: roomManager.listAdminRooms(),
    scheduled: roomManager.listScheduled(),
  });
});

app.post('/api/admin/rooms/clear-stale', (req, res) => {
  const { maxEmptyAgeMs } = (req.body || {}) as { maxEmptyAgeMs?: number };
  const clearedIds = roomManager.clearStaleRooms(
    typeof maxEmptyAgeMs === 'number' && maxEmptyAgeMs > 0 ? maxEmptyAgeMs : 0,
  );
  adminAudit('clear_stale_rooms', String(clearedIds.length), req.ip, 'ok');
  res.json({ ok: true, clearedCount: clearedIds.length, clearedIds });
});

app.post('/api/admin/rooms/:id/end', (req, res) => {
  const room = roomManager.getRoom(req.params.id);
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }
  const reason = sanitizeText((req.body as { reason?: string } | undefined)?.reason, 120, 'Room closed by administrator.');
  roomManager.broadcast(room, { type: 'room:ended', reason });
  for (const peer of room.peers.values()) {
    try {
      peer.ws.close(4000, reason);
    } catch {
      // ignore
    }
  }
  for (const w of room.waitingPeers.values()) {
    try {
      if (w.ws.readyState === 1) w.ws.close(4000, reason);
    } catch {
      // ignore
    }
  }
  roomManager.destroyRoom(room.id);
  adminAudit('end_room', req.params.id, req.ip, 'ok');
  res.json({ ok: true, roomId: req.params.id });
});

app.post('/api/admin/rooms/:id/peers/:peerId/kick', (req, res) => {
  const room = roomManager.getRoom(req.params.id);
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }
  const peer = room.peers.get(req.params.peerId);
  if (!peer) {
    res.status(404).json({ error: 'Participant not found.' });
    return;
  }
  if (peer.username === 'raneesh') {
    res.status(400).json({ error: 'Cannot perform this action on the administrator account.' });
    return;
  }
  const reason = sanitizeText((req.body as { reason?: string } | undefined)?.reason, 120, 'Removed by administrator.');
  room.kickedTokens.add(peer.clientToken);
  room.admittedTokens.delete(peer.clientToken);
  roomManager.sendToPeer(peer, { type: 'room:kicked', reason });
  try {
    peer.ws.close(4003, reason);
  } catch {
    // ignore
  }
  roomManager.removePeer(room, peer.id, true);
  if (roomManager.getRoom(room.id)) {
    broadcastParticipants(room);
  }
  adminAudit('kick_peer', `${req.params.id}:${req.params.peerId}`, req.ip, 'ok');
  res.json({ ok: true });
});

app.delete('/api/admin/scheduled/:id', (req, res) => {
  const ok = roomManager.deleteScheduled(req.params.id);
  if (!ok) {
    res.status(404).json({ error: 'Scheduled party not found.' });
    return;
  }
  adminAudit('delete_scheduled', req.params.id, req.ip, 'ok');
  res.json({ ok: true });
});

app.get('/api/admin/users', (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const onlineOnly = req.query.onlineOnly === 'true';
  const bannedOnly = req.query.bannedOnly === 'true';
  const pushOnly = req.query.pushOnly === 'true';
  const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 100;
  const offset = typeof req.query.offset === 'string' ? Number(req.query.offset) : 0;
  res.json(
    socialStore.listAdminUsers({
      q,
      onlineOnly,
      bannedOnly,
      pushOnly,
      limit: Number.isFinite(limit) ? limit : 100,
      offset: Number.isFinite(offset) ? offset : 0,
    }),
  );
});

app.post('/api/admin/users/:username/disconnect', (req, res) => {
  const target = req.params.username.toLowerCase().trim().replace(/^@/, '');
  if (!target || target === 'raneesh') {
    res.status(400).json({ error: 'Cannot perform this action on the administrator account.' });
    return;
  }
  const reason = sanitizeText((req.body as { reason?: string } | undefined)?.reason, 120, 'Disconnected by administrator.');
  const result = disconnectSocialAndRoomUser(target, reason);
  adminAudit('disconnect_user', target, req.ip, 'ok');
  res.json({ ok: true, username: target, ...result });
});

app.post('/api/admin/users/:username/ban', (req, res) => {
  const target = req.params.username.toLowerCase().trim().replace(/^@/, '');
  if (!target || target === 'raneesh') {
    res.status(400).json({ error: 'Cannot perform this action on the administrator account.' });
    return;
  }
  const { banned = true, reason } = (req.body || {}) as { banned?: boolean; reason?: string };
  const updated = socialStore.setBanned(target, Boolean(banned));
  if (!updated) {
    res.status(400).json({ error: 'Invalid username.' });
    return;
  }
  if (banned) {
    disconnectSocialAndRoomUser(target, sanitizeText(reason, 120, 'Your account has been suspended by the administrator.'));
  }
  adminAudit(banned ? 'ban_user' : 'unban_user', target, req.ip, 'ok');
  res.json({ ok: true, username: target, banned: Boolean(banned) });
});

app.delete('/api/admin/users/:username', async (req, res) => {
  const target = req.params.username.toLowerCase().trim().replace(/^@/, '');
  if (!target || target === 'raneesh') {
    res.status(400).json({ error: 'Cannot perform this action on the administrator account.' });
    return;
  }
  const user = socialStore.getUserByUsername(target);
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  const friendUsernames = socialStore.getFriendsForUser(target).map((f) => f.username);
  disconnectSocialAndRoomUser(target, 'Account deleted by administrator.');
  const deleted = await socialStore.deleteAccount(user.userToken);
  for (const fName of friendUsernames) {
    sendToSocialUser(fName, { type: 'friend:update' });
  }
  adminAudit('delete_user', target, req.ip, deleted ? 'ok' : 'not_found');
  res.json({ ok: true, deleted });
});

app.post('/api/admin/broadcast', (req, res) => {
  const { text, target = 'all', severity = 'info' } = (req.body || {}) as {
    text?: string;
    target?: 'all' | 'rooms' | 'social';
    severity?: 'info' | 'warning';
  };
  const cleanText = sanitizeText(text, 240);
  if (!cleanText) {
    res.status(400).json({ error: 'Broadcast message cannot be empty.' });
    return;
  }
  const timestamp = Date.now();
  let roomsReached = 0;
  let socketsReached = 0;
  if (target === 'all' || target === 'rooms') {
    for (const room of roomManager.getAllRooms()) {
      roomManager.broadcast(room, { type: 'system:notice', text: cleanText, timestamp });
      roomsReached += 1;
    }
  }
  if (target === 'all' || target === 'social') {
    const payload = JSON.stringify({
      type: 'admin:toast',
      text: cleanText,
      severity: severity === 'warning' ? 'warning' : 'info',
      timestamp,
    });
    for (const set of onlineSocialSockets.values()) {
      for (const sock of set) {
        if (sock.readyState === 1) {
          sock.send(payload);
          socketsReached += 1;
        }
      }
    }
  }
  adminAudit('broadcast', target, req.ip, `rooms=${roomsReached},sockets=${socketsReached}`);
  res.json({ ok: true, roomsReached, socketsReached });
});

// Serve static frontend in production
if (IS_PROD) {
  const distDir = path.resolve(__dirname, '../dist');
  app.use(
    express.static(distDir, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );
  app.get('/{*splat}', (req, res) => {
    if (req.path.startsWith('/assets/') || /\.(js|css|map|mjs)$/i.test(req.path)) {
      res.status(404).end();
      return;
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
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
  if (peer.msgTimestamps.length >= 60) {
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
  autoPlay = false,
) {
  const now = Date.now();
  room.playbackState.sourceType = sourceType;
  room.playbackState.sourceUrl = sourceUrl;
  room.playbackState.sourceTitle = sanitizeText(sourceTitle, 120, 'Shared Media');
  room.playbackState.basePosition = 0;
  room.playbackState.isPlaying = autoPlay;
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

const onlineSocialSockets = new Map<string, Set<WebSocket>>();

function sendToSocialUser(username: string, payload: unknown): boolean {
  const sockets = onlineSocialSockets.get(username.toLowerCase());
  if (!sockets || sockets.size === 0) return false;
  const serialized = JSON.stringify(payload);
  let sent = false;
  for (const sock of sockets) {
    if (sock.readyState === 1) {
      sock.send(serialized);
      sent = true;
    }
  }
  return sent;
}

function broadcastPresenceToFriends(username: string, online: boolean): void {
  const friends = socialStore.getFriendsForUser(username);
  const lastSeen = socialStore.getUserByUsername(username)?.lastSeen || Date.now();
  for (const f of friends) {
    if (f.status === 'accepted') {
      sendToSocialUser(f.username, {
        type: 'friend:presence',
        username,
        online,
        lastSeen,
      });
    }
  }
}

function replayFriendRoomFeed(ws: WebSocket, room: Room, username: string): void {
  if (!room.participantUsernames?.includes(username)) return;
  const now = Date.now();
  const burnMs = room.settings.burnAfterMs;
  const notExpired = (ts: number) => !burnMs || now - ts < burnMs;
  if (room.recentFeed) {
    room.recentFeed = room.recentFeed.filter((item) =>
      notExpired(item.kind === 'chat' ? item.envelope.timestamp : item.timestamp),
    );
  }
  const sentIds = new Set<string>();
  const feed = room.recentFeed ?? [];
  for (const item of feed) {
    if (item.kind === 'chat') {
      sentIds.add(item.envelope.id);
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'chat:message', envelope: item.envelope }));
    } else if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'system:notice', text: item.text, timestamp: item.timestamp }));
    }
  }
  const missed = (room.pendingEnvelopes?.get(username) ?? []).filter((e) => notExpired(e.timestamp));
  room.pendingEnvelopes?.delete(username);
  for (const env of missed) {
    if (sentIds.has(env.id)) continue;
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'chat:message', envelope: env }));
  }
}

wss.on('connection', (ws: WebSocket, req) => {
  req.socket?.setNoDelay?.(true);
  let currentRoom: Room | null = null;
  let currentPeer: PeerConnection | null = null;
  let waitingRoom: Room | null = null;
  let waitingId: string | null = null;
  let socialUsername: string | null = null;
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

    if (msg.type === 'social:auth') {
      const user = socialStore.getUserByToken(msg.userToken);
      if (user && user.username === msg.username.toLowerCase().trim()) {
        if (socialStore.isBanned(user.username)) {
          ws.send(
            JSON.stringify({
              type: 'social:kicked',
              reason: 'Your account has been suspended by the administrator.',
            }),
          );
          return;
        }
        if (!socialStore.validateSession(user, msg.sessionId)) {
          ws.send(
            JSON.stringify({
              type: 'social:kicked',
              reason: 'This @username is logged in on another device.',
            }),
          );
          return;
        }
        socialUsername = user.username;
        if (currentPeer) {
          currentPeer.username = socialUsername;
          if (currentRoom) {
            broadcastParticipants(currentRoom);
            replayFriendRoomFeed(ws, currentRoom, socialUsername);
          }
        }
        let set = onlineSocialSockets.get(socialUsername);
        if (!set) {
          set = new Set();
          onlineSocialSockets.set(socialUsername, set);
        }
        set.add(ws);
        socialStore.markOnline(socialUsername);
        broadcastPresenceToFriends(socialUsername, true);

        const queued = socialStore.popOfflineDms(socialUsername);
        for (const dm of queued) {
          ws.send(JSON.stringify({ type: 'dm:receive', ...dm }));
        }
      }
      return;
    }

    if (msg.type === 'dm:send') {
      if (!socialUsername) return;
      const target = msg.toUsername.toLowerCase().trim();
      if (!socialStore.areFriends(socialUsername, target)) return;
      const dmPayload = {
        id: msg.id,
        fromUsername: socialUsername,
        toUsername: target,
        timestamp: msg.timestamp || Date.now(),
        iv: msg.iv,
        ciphertext: msg.ciphertext,
      };
      const delivered = sendToSocialUser(target, { type: 'dm:receive', ...dmPayload });
      if (!delivered) {
        void socialStore.queueOfflineDm(dmPayload);
      }
      const sender = socialStore.getUserByUsername(socialUsername);
      void socialStore.sendPushToUser(target, {
        title: sender?.displayName || `@${socialUsername}`,
        body: 'Sent you an encrypted direct message',
        url: '/',
        tag: `dm-${socialUsername}`,
      });
      return;
    }

    if (msg.type === 'room:invite') {
      if (!socialUsername) return;
      const target = msg.toUsername.toLowerCase().trim();
      if (!socialStore.areFriends(socialUsername, target)) return;
      const targetRoom = roomManager.getRoom(msg.roomId);
      if (targetRoom?.participantUsernames && !targetRoom.participantUsernames.includes(target)) {
        return;
      }
      const sender = socialStore.getUserByUsername(socialUsername);
      const invitePayload = {
        fromUsername: socialUsername,
        fromDisplayName: sender?.displayName || `@${socialUsername}`,
        roomId: msg.roomId,
        roomName: sanitizeText(msg.roomName, 60, 'SyncWave Party'),
        secret: msg.secret,
        chatOnly: Boolean(msg.chatOnly),
      };
      const delivered = sendToSocialUser(target, { type: 'room:invite', ...invitePayload });
      const joinPath = msg.chatOnly
        ? `/?chatWith=${encodeURIComponent(socialUsername)}`
        : `/?room=${encodeURIComponent(msg.roomId)}${msg.secret ? `&key=${encodeURIComponent(msg.secret)}` : ''}`;
      void socialStore.sendPushToUser(target, {
        title: msg.chatOnly ? invitePayload.fromDisplayName : `${invitePayload.fromDisplayName} invited you!`,
        body: msg.chatOnly ? 'Opened a Private Chat with you' : `Tap to join "${invitePayload.roomName}"`,
        url: joinPath,
        tag: msg.chatOnly ? `chat-${socialUsername}` : `invite-${msg.roomId}`,
      });
      if (!delivered && msg.chatOnly) {
        // already notified via Web Push above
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

      const isAuthorizedFriendMember = Boolean(
        socialUsername &&
          room.participantUsernames?.includes(socialUsername) &&
          socialStore.areFriends(room.participantUsernames[0], room.participantUsernames[1]),
      );

      if (room.participantUsernames && !isAuthorizedFriendMember) {
        ws.send(JSON.stringify({ type: 'room:error', code: 'UNAUTHORIZED', message: 'Only the two friends in this private chat can join.' }));
        return;
      }

      if (!isAuthorizedFriendMember && !roomManager.verifyRoomAccess(room.id, msg.authVerifier)) {
        ws.send(JSON.stringify({ type: 'room:error', code: 'UNAUTHORIZED', message: 'Invalid passphrase or party key.' }));
        return;
      }

      if (room.settings.roomLocked && room.peers.size > 0) {
        ws.send(JSON.stringify({ type: 'room:error', code: 'LOCKED', message: 'This party is locked by the host.' }));
        return;
      }

      const effectiveMaxViewers = room.participantUsernames ? 2 : room.settings.maxViewers;
      const token = sanitizeText(msg.clientToken ?? '', 64) || nanoid(12);

      // Deduplicate any stale/ghost socket for the same clientToken or socialUsername
      // before checking capacity so reconnects never create duplicate peers in 1-on-1 chats.
      if (roomManager.deduplicatePeer(room, token, socialUsername ?? undefined)) {
        broadcastParticipants(room);
      }

      let wasKicked =
        room.kickedTokens.has(token) ||
        Boolean(socialUsername && room.kickedUsernames.has(socialUsername));
      const expectedPin =
        room.kickedPins.get(token) ||
        (socialUsername ? room.kickedPins.get(`user:${socialUsername}`) : undefined);
      const providedPin = typeof msg.kickPin === 'string' ? msg.kickPin.trim() : '';

      if (wasKicked && expectedPin && providedPin === expectedPin) {
        room.kickedTokens.delete(token);
        room.kickedPins.delete(token);
        if (socialUsername) {
          room.kickedUsernames.delete(socialUsername);
          room.kickedPins.delete(`user:${socialUsername}`);
        }
        wasKicked = false;
      }

      const wasAdmitted = room.admittedTokens.has(token);
      const isFull = Boolean(effectiveMaxViewers && room.peers.size >= effectiveMaxViewers);
      const blockedByCapacity = room.participantUsernames ? isFull : !wasAdmitted && isFull;

      if (wasKicked || blockedByCapacity) {
        for (const [existingWId, existingWaiting] of Array.from(room.waitingPeers.entries())) {
          if (existingWaiting.ws === ws || existingWaiting.clientToken === token) {
            room.waitingPeers.delete(existingWId);
          }
        }
        const wId = nanoid(10);
        const reason: 'full' | 'removed' = wasKicked ? 'removed' : 'full';
        room.waitingPeers.set(wId, {
          id: wId,
          ws,
          displayName: sanitizeText(msg.displayName, 24, 'Guest'),
          username: socialUsername ?? undefined,
          clientToken: token,
          reason,
        });
        waitingRoom = room;
        waitingId = wId;
        ws.send(
          JSON.stringify({
            type: 'room:waiting',
            reason,
            message: wasKicked
              ? expectedPin
                ? 'You were removed. Enter the 4-digit PIN to rejoin immediately, or wait for approval.'
                : 'You were removed earlier. Waiting for the host to admit you…'
              : `Party is full (${effectiveMaxViewers}/${effectiveMaxViewers}). Waiting for the host to admit you…`,
            pinRequired: Boolean(wasKicked && expectedPin),
            pinError:
              wasKicked && expectedPin && providedPin
                ? 'Incorrect 4-digit PIN. Try again or wait for approval.'
                : undefined,
          }),
        );
        if (room.participantUsernames) {
          roomManager.broadcast(room, {
            type: 'room:knock-request',
            waitingId: wId,
            displayName: sanitizeText(msg.displayName, 24, 'Guest'),
            reason,
          });
        } else {
          const hostPeer = room.peers.get(room.hostId);
          if (hostPeer) {
            roomManager.sendToPeer(hostPeer, {
              type: 'room:knock-request',
              waitingId: wId,
              displayName: sanitizeText(msg.displayName, 24, 'Guest'),
              reason,
            });
          }
        }
        return;
      }

      for (const [existingWId, existingWaiting] of Array.from(room.waitingPeers.entries())) {
        if (
          existingWaiting.ws === ws ||
          existingWaiting.clientToken === token ||
          (socialUsername && existingWaiting.username === socialUsername)
        ) {
          room.waitingPeers.delete(existingWId);
          roomManager.broadcast(room, { type: 'room:knock-resolved', waitingId: existingWId });
        }
      }
      if (waitingRoom?.id === room.id) {
        waitingRoom = null;
        waitingId = null;
      }

      const peer = roomManager.addPeer(room, ws, msg.displayName, token);
      if (socialUsername) peer.username = socialUsername;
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
      if (socialUsername) {
        replayFriendRoomFeed(ws, room, socialUsername);
      }

      const joinText = `${peer.displayName} joined the party`;
      const joinTs = Date.now();
      if (room.recentFeed) {
        room.recentFeed.push({ kind: 'notice', id: `notice-${joinTs}`, text: joinText, timestamp: joinTs });
        if (room.recentFeed.length > 40) room.recentFeed.shift();
      }
      roomManager.broadcast(room, {
        type: 'system:notice',
        text: joinText,
        timestamp: joinTs,
      });
      return;
    }

    if (!currentRoom || !currentPeer) return;
    const isLightweightSignal =
      msg.type === 'chat:typing' ||
      msg.type === 'chat:seen' ||
      msg.type === 'chat:presence' ||
      msg.type === 'playback:heartbeat' ||
      msg.type === 'voice:signal' ||
      msg.type === 'p2p:signal';
    if (!isLightweightSignal && !checkPeerRateLimit(currentPeer)) {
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
        if (
          currentRoom.settings.hostOnlyControls &&
          currentPeer.id !== currentRoom.hostId &&
          !currentRoom.participantUsernames
        ) {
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
          const rawTitle = msg.sourceTitle ?? 'Shared Media';
          loadMediaIntoRoom(currentRoom, nextType, nextUrl, rawTitle, currentPeer.displayName);
          roomManager.broadcast(currentRoom, {
            type: 'system:notice',
            text: `${currentPeer.displayName} loaded ${currentRoom.playbackState.sourceTitle}`,
            timestamp: now,
          });
          if (nextType === 'youtube' && /^YouTube \([\w-]{11}\)$/i.test(currentRoom.playbackState.sourceTitle)) {
            const targetRoomId = currentRoom.id;
            const triggeredByName = currentPeer.displayName;
            void resolveYouTubeTitleServer(nextUrl).then((realTitle) => {
              const r = roomManager.getRoom(targetRoomId);
              if (r && realTitle && r.playbackState.sourceUrl === nextUrl) {
                r.playbackState.sourceTitle = realTitle;
                roomManager.broadcast(r, {
                  type: 'playback:state',
                  playbackState: { ...r.playbackState },
                  triggeredBy: triggeredByName,
                });
              }
            });
          }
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
        if (currentPeer.id !== currentRoom.hostId && !currentRoom.participantUsernames) return;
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
        if (currentPeer.id !== currentRoom.hostId && !currentRoom.participantUsernames) return;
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
        if (
          !currentRoom.settings.chatEnabled &&
          currentPeer.id !== currentRoom.hostId &&
          !currentRoom.participantUsernames
        ) {
          return;
        }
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

        const chatEnvelope = {
          id: sanitizeText(env.id, 64),
          senderId: currentPeer.id,
          senderName: currentPeer.displayName,
          senderUsername: currentPeer.username || socialUsername || undefined,
          timestamp: typeof env.timestamp === 'number' ? env.timestamp : Date.now(),
          iv: env.iv,
          ciphertext: env.ciphertext,
        };

        roomManager.broadcast(currentRoom, {
          type: 'chat:message',
          envelope: chatEnvelope,
        });

        // If this is a friend Private Chat room, store in ephemeral recent buffer & queue/push if away
        if (currentRoom.participantUsernames) {
          if (currentRoom.recentFeed) {
            currentRoom.recentFeed.push({ kind: 'chat', envelope: chatEnvelope });
            if (currentRoom.recentFeed.length > 40) currentRoom.recentFeed.shift();
          }
          if (currentRoom.recentEnvelopes) {
            currentRoom.recentEnvelopes.push(chatEnvelope);
            if (currentRoom.recentEnvelopes.length > 30) {
              currentRoom.recentEnvelopes.shift();
            }
          }
          const senderName = (currentPeer.username || socialUsername || '').toLowerCase();
          for (const targetUsername of currentRoom.participantUsernames) {
            if (targetUsername === senderName) continue;
            const targetPeer = Array.from(currentRoom.peers.values()).find(
              (p) => p.username === targetUsername,
            );
            if (!targetPeer && currentRoom.pendingEnvelopes) {
              const list = currentRoom.pendingEnvelopes.get(targetUsername) ?? [];
              list.push(chatEnvelope);
              if (list.length > 100) list.shift();
              currentRoom.pendingEnvelopes.set(targetUsername, list);
            }
            if (!targetPeer || !targetPeer.inChat) {
              const chatTargetUrl = senderName
                ? `/?chatWith=${encodeURIComponent(senderName)}`
                : `/?room=${encodeURIComponent(currentRoom.id)}`;
              void socialStore.sendPushToUser(targetUsername, {
                title: currentPeer.displayName,
                body: 'Sent you a message in Private Chat',
                url: chatTargetUrl,
                tag: `chat-${currentRoom.id}`,
              });
            }
          }
        }
        break;
      }

      case 'room:settings': {
        const s = msg.settings || {};
        const isOnlyModeToggle =
          Object.keys(s).length === 1 &&
          (s.roomMode === 'watch' || s.roomMode === 'chat' || typeof s.audioMode === 'boolean');
        const allowedForModeToggle =
          isOnlyModeToggle && (!currentRoom.settings.hostOnlyControls || currentPeer.id === currentRoom.hostId);
        if (
          currentPeer.id !== currentRoom.hostId &&
          !allowedForModeToggle &&
          !currentRoom.participantUsernames
        ) {
          return;
        }
        const prevLocked = currentRoom.settings.roomLocked;
        const prevBurn = currentRoom.settings.burnAfterMs;
        const prevAudioMode = Boolean(currentRoom.settings.audioMode);
        if (typeof s.hostOnlyControls === 'boolean' && !currentRoom.participantUsernames) {
          currentRoom.settings.hostOnlyControls = s.hostOnlyControls;
        }
        if (typeof s.roomLocked === 'boolean') currentRoom.settings.roomLocked = s.roomLocked;
        if (typeof s.autoCatchUpSync === 'boolean') currentRoom.settings.autoCatchUpSync = s.autoCatchUpSync;
        if (typeof s.autoPauseOnBuffer === 'boolean') currentRoom.settings.autoPauseOnBuffer = s.autoPauseOnBuffer;
        if (s.roomMode === 'watch' || s.roomMode === 'chat') currentRoom.settings.roomMode = s.roomMode;
        if (typeof s.audioMode === 'boolean') currentRoom.settings.audioMode = s.audioMode;
        if (typeof s.chatEnabled === 'boolean') currentRoom.settings.chatEnabled = s.chatEnabled;
        if (typeof s.syncSubtitles === 'boolean') currentRoom.settings.syncSubtitles = s.syncSubtitles;
        if (typeof s.blockSpoilers === 'boolean') currentRoom.settings.blockSpoilers = s.blockSpoilers;
        if (currentRoom.participantUsernames) {
          currentRoom.settings.maxViewers = 2;
        } else if (s.maxViewers === null || (typeof s.maxViewers === 'number' && Number.isFinite(s.maxViewers) && s.maxViewers >= 1)) {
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
        if (typeof s.audioMode === 'boolean' && s.audioMode !== prevAudioMode) {
          roomManager.broadcast(currentRoom, {
            type: 'system:notice',
            text: `${currentPeer.displayName} ${s.audioMode ? 'turned on Music Mode' : 'exited Music Mode'}`,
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
        if (currentPeer.id !== currentRoom.hostId && !currentRoom.participantUsernames) return;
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
        if (currentPeer.id !== currentRoom.hostId && !currentRoom.participantUsernames) return;
        if (msg.targetId === currentPeer.id) return;
        const cleanPin = typeof msg.kickPin === 'string' ? msg.kickPin.trim() : '';
        if (!/^\d{4}$/.test(cleanPin)) {
          roomManager.sendToPeer(currentPeer, {
            type: 'room:error',
            code: 'INVALID_PIN',
            message: 'Please enter a valid 4-digit PIN before removing.',
          });
          return;
        }
        const target = currentRoom.peers.get(msg.targetId);
        if (!target) return;
        currentRoom.kickedTokens.add(target.clientToken);
        currentRoom.admittedTokens.delete(target.clientToken);
        currentRoom.kickedPins.set(target.clientToken, cleanPin);
        if (target.username) {
          currentRoom.kickedUsernames.add(target.username);
          currentRoom.kickedPins.set(`user:${target.username}`, cleanPin);
        }
        roomManager.sendToPeer(target, {
          type: 'room:kicked',
          reason: currentRoom.participantUsernames
            ? `Removed by ${currentPeer.displayName}. Enter the 4-digit PIN to rejoin.`
            : 'Removed by the host. Enter the 4-digit PIN to rejoin.',
        });
        target.ws.close(4003, currentRoom.participantUsernames ? 'Removed from chat' : 'Kicked by host');
        break;
      }

      case 'room:admit': {
        if (currentPeer.id !== currentRoom.hostId && !currentRoom.participantUsernames) return;
        const waiting = currentRoom.waitingPeers.get(msg.waitingId);
        if (!waiting) return;

        if (msg.kickPeerId && msg.kickPeerId !== currentPeer.id) {
          const toKick = currentRoom.peers.get(msg.kickPeerId);
          if (toKick) {
            currentRoom.kickedTokens.add(toKick.clientToken);
            currentRoom.admittedTokens.delete(toKick.clientToken);
            roomManager.sendToPeer(toKick, {
              type: 'room:kicked',
              reason: 'Removed by the host to make room.',
            });
            toKick.ws.close(4003, 'Removed by host');
            roomManager.removePeer(currentRoom, toKick.id, true);
          }
        }

        const effectiveMax = currentRoom.participantUsernames ? 2 : currentRoom.settings.maxViewers;
        if (effectiveMax && currentRoom.peers.size >= effectiveMax) {
          roomManager.sendToPeer(currentPeer, {
            type: 'room:error',
            code: 'FULL',
            message: 'Room is still full. Select someone to remove first.',
          });
          return;
        }

        currentRoom.waitingPeers.delete(waiting.id);
        currentRoom.kickedTokens.delete(waiting.clientToken);
        currentRoom.kickedPins.delete(waiting.clientToken);
        if (waiting.username) {
          currentRoom.kickedUsernames.delete(waiting.username);
          currentRoom.kickedPins.delete(`user:${waiting.username}`);
        }
        roomManager.deduplicatePeer(currentRoom, waiting.clientToken, waiting.username);
        const admittedPeer = roomManager.addPeer(
          currentRoom,
          waiting.ws,
          waiting.displayName,
          waiting.clientToken,
        );
        if (waiting.username) admittedPeer.username = waiting.username;
        // Notify host that knock is resolved
        roomManager.sendToPeer(currentPeer, {
          type: 'room:knock-resolved',
          waitingId: waiting.id,
        });
        roomManager.sendToPeer(admittedPeer, {
          type: 'room:joined',
          roomId: currentRoom.id,
          roomName: currentRoom.name,
          visibility: currentRoom.visibility,
          participantId: admittedPeer.id,
          hostId: currentRoom.hostId,
          partyStarted: currentRoom.partyStarted,
          settings: { ...currentRoom.settings },
          playbackState: currentRoom.playbackState,
          participants: roomManager.getParticipantList(currentRoom),
          queue: [...currentRoom.queue],
          subtitleTrack: currentRoom.subtitleTrack,
        });
        broadcastParticipants(currentRoom, admittedPeer.id);
        if (admittedPeer.username) {
          replayFriendRoomFeed(waiting.ws, currentRoom, admittedPeer.username);
        }
        roomManager.broadcast(currentRoom, {
          type: 'system:notice',
          text: `${admittedPeer.displayName} joined the party`,
          timestamp: Date.now(),
        });
        break;
      }

      case 'room:decline': {
        if (currentPeer.id !== currentRoom.hostId && !currentRoom.participantUsernames) return;
        const waiting = currentRoom.waitingPeers.get(msg.waitingId);
        if (!waiting) return;
        currentRoom.waitingPeers.delete(waiting.id);
        if (waiting.ws.readyState === 1) {
          waiting.ws.send(
            JSON.stringify({
              type: 'room:error',
              code: 'UNAUTHORIZED',
              message: 'The host declined your request to join.',
            }),
          );
          waiting.ws.close(4003, 'Declined by host');
        }
        roomManager.sendToPeer(currentPeer, {
          type: 'room:knock-resolved',
          waitingId: waiting.id,
        });
        break;
      }

      case 'room:end': {
        if (currentPeer.id !== currentRoom.hostId && !currentRoom.participantUsernames) return;
        const roomToDestroy = currentRoom;
        roomManager.broadcast(roomToDestroy, {
          type: 'room:ended',
          reason: currentRoom.participantUsernames
            ? 'A member wiped and ended the chat. All room data has been wiped.'
            : 'The host ended the party. All room data has been wiped.',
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
        if (
          currentRoom.settings.hostOnlyControls &&
          currentPeer.id !== currentRoom.hostId &&
          !currentRoom.participantUsernames
        ) {
          return;
        }
        const item = msg.item;
        if (!item || !ALLOWED_SOURCE_TYPES.has(item.sourceType) || !isValidMediaUrl(item.sourceType, item.sourceUrl)) return;
        if (currentRoom.queue.length >= 100) return;

        const qItem = {
          id: nanoid(8),
          sourceType: item.sourceType,
          sourceUrl: sanitizeText(item.sourceUrl, 2048),
          sourceTitle: sanitizeText(item.sourceTitle, 120, 'Queued Media'),
          addedBy: currentPeer.displayName,
        };
        currentRoom.queue.push(qItem);
        roomManager.broadcast(currentRoom, {
          type: 'queue:update',
          queue: [...currentRoom.queue],
        });
        if (qItem.sourceType === 'youtube' && /^YouTube \([\w-]{11}\)$/i.test(qItem.sourceTitle)) {
          const targetRoomId = currentRoom.id;
          void resolveYouTubeTitleServer(qItem.sourceUrl).then((realTitle) => {
            const r = roomManager.getRoom(targetRoomId);
            if (!r || !realTitle) return;
            const found = r.queue.find((q) => q.id === qItem.id);
            if (found) {
              found.sourceTitle = realTitle;
              roomManager.broadcast(r, {
                type: 'queue:update',
                queue: [...r.queue],
              });
            }
          });
        }
        break;
      }

      case 'queue:add-batch': {
        if (
          currentRoom.settings.hostOnlyControls &&
          currentPeer.id !== currentRoom.hostId &&
          !currentRoom.participantUsernames
        ) {
          return;
        }
        if (!Array.isArray(msg.items)) return;
        let addedCount = 0;
        for (const item of msg.items) {
          if (currentRoom.queue.length >= 100) break;
          if (!item || !ALLOWED_SOURCE_TYPES.has(item.sourceType) || !isValidMediaUrl(item.sourceType, item.sourceUrl)) continue;
          const cleanUrl = sanitizeText(item.sourceUrl, 2048);
          if (currentRoom.queue.some((q) => q.sourceUrl === cleanUrl)) continue;
          currentRoom.queue.push({
            id: nanoid(8),
            sourceType: item.sourceType,
            sourceUrl: cleanUrl,
            sourceTitle: sanitizeText(item.sourceTitle, 120, 'Queued Media'),
            addedBy: currentPeer.displayName,
          });
          addedCount += 1;
        }
        if (addedCount > 0) {
          roomManager.broadcast(currentRoom, {
            type: 'queue:update',
            queue: [...currentRoom.queue],
          });
          roomManager.broadcast(currentRoom, {
            type: 'system:notice',
            text: `${currentPeer.displayName} added ${addedCount} item${addedCount === 1 ? '' : 's'} to the queue`,
            timestamp: Date.now(),
          });
        }
        break;
      }

      case 'queue:set': {
        if (
          currentRoom.settings.hostOnlyControls &&
          currentPeer.id !== currentRoom.hostId &&
          !currentRoom.participantUsernames
        ) {
          return;
        }
        if (!Array.isArray(msg.items)) return;
        const nextQueue = [];
        for (const item of msg.items.slice(0, 100)) {
          if (!item || !ALLOWED_SOURCE_TYPES.has(item.sourceType) || !isValidMediaUrl(item.sourceType, item.sourceUrl)) {
            continue;
          }
          nextQueue.push({
            id: nanoid(8),
            sourceType: item.sourceType,
            sourceUrl: sanitizeText(item.sourceUrl, 2048),
            sourceTitle: sanitizeText(item.sourceTitle, 120, 'Queued Media'),
            addedBy: currentPeer.displayName,
          });
        }
        currentRoom.queue = nextQueue;
        roomManager.broadcast(currentRoom, {
          type: 'queue:update',
          queue: [...currentRoom.queue],
        });
        break;
      }

      case 'queue:remove': {
        if (
          currentRoom.settings.hostOnlyControls &&
          currentPeer.id !== currentRoom.hostId &&
          !currentRoom.participantUsernames
        ) {
          return;
        }
        currentRoom.queue = currentRoom.queue.filter((q) => q.id !== msg.itemId);
        roomManager.broadcast(currentRoom, {
          type: 'queue:update',
          queue: [...currentRoom.queue],
        });
        break;
      }

      case 'queue:play': {
        if (
          currentRoom.settings.hostOnlyControls &&
          currentPeer.id !== currentRoom.hostId &&
          !currentRoom.participantUsernames
        ) {
          return;
        }
        const idx = currentRoom.queue.findIndex((q) => q.id === msg.itemId);
        if (idx === -1) return;
        const chosen = currentRoom.queue[idx];
        loadMediaIntoRoom(currentRoom, chosen.sourceType, chosen.sourceUrl, chosen.sourceTitle, currentPeer.displayName, true);
        break;
      }

      case 'queue:reorder': {
        if (
          currentRoom.settings.hostOnlyControls &&
          currentPeer.id !== currentRoom.hostId &&
          !currentRoom.participantUsernames
        ) {
          return;
        }
        const idx = currentRoom.queue.findIndex((q) => q.id === msg.itemId);
        if (idx === -1) return;
        const [item] = currentRoom.queue.splice(idx, 1);
        if (msg.direction === 'up') {
          currentRoom.queue.splice(Math.max(0, idx - 1), 0, item);
        } else if (msg.direction === 'down') {
          currentRoom.queue.splice(Math.min(currentRoom.queue.length, idx + 1), 0, item);
        } else {
          // Move right after currently playing item (or to front if not playing)
          const activeUrl = currentRoom.playbackState.sourceUrl;
          const playingIdx = currentRoom.queue.findIndex(
            (q) => q.sourceUrl === activeUrl,
          );
          const targetIdx = playingIdx >= 0 ? playingIdx + 1 : 0;
          currentRoom.queue.splice(targetIdx, 0, item);
        }
        roomManager.broadcast(currentRoom, {
          type: 'queue:update',
          queue: [...currentRoom.queue],
        });
        break;
      }

      case 'queue:next': {
        if (currentPeer.id !== currentRoom.hostId && !currentRoom.participantUsernames) return;
        if (currentRoom.queue.length === 0) return;
        const activeUrl = currentRoom.playbackState.sourceUrl;
        const playingIdx = currentRoom.queue.findIndex(
          (q) => q.sourceUrl === activeUrl,
        );
        const nextIdx = playingIdx >= 0 && playingIdx + 1 < currentRoom.queue.length ? playingIdx + 1 : 0;
        const nextItem = currentRoom.queue[nextIdx];
        loadMediaIntoRoom(currentRoom, nextItem.sourceType, nextItem.sourceUrl, nextItem.sourceTitle, 'Queue', true);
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
        if (
          currentRoom.settings.hostOnlyControls &&
          currentPeer.id !== currentRoom.hostId &&
          !currentRoom.participantUsernames
        ) {
          return;
        }
        if (
          !currentRoom.settings.syncSubtitles &&
          currentPeer.id !== currentRoom.hostId &&
          !currentRoom.participantUsernames
        ) {
          return;
        }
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
        const openedId = sanitizeText(msg.msgId, 80);
        if (currentRoom.recentFeed) {
          currentRoom.recentFeed = currentRoom.recentFeed.filter(
            (item) => item.kind !== 'chat' || item.envelope.id !== openedId,
          );
        }
        if (currentRoom.recentEnvelopes) {
          currentRoom.recentEnvelopes = currentRoom.recentEnvelopes.filter((e) => e.id !== openedId);
        }
        if (currentRoom.pendingEnvelopes) {
          for (const [u, list] of currentRoom.pendingEnvelopes.entries()) {
            currentRoom.pendingEnvelopes.set(
              u,
              list.filter((e) => e.id !== openedId),
            );
          }
        }
        roomManager.broadcast(
          currentRoom,
          {
            type: 'chat:media-opened',
            msgId: openedId,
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
        if (
          !cleanId.startsWith(`${currentPeer.id}-`) &&
          currentPeer.id !== currentRoom.hostId &&
          !currentRoom.participantUsernames
        ) {
          return;
        }
        if (currentRoom.recentFeed) {
          currentRoom.recentFeed = currentRoom.recentFeed.filter(
            (item) => item.kind !== 'chat' || item.envelope.id !== cleanId,
          );
        }
        if (currentRoom.recentEnvelopes) {
          currentRoom.recentEnvelopes = currentRoom.recentEnvelopes.filter((e) => e.id !== cleanId);
        }
        if (currentRoom.pendingEnvelopes) {
          for (const [u, list] of currentRoom.pendingEnvelopes.entries()) {
            currentRoom.pendingEnvelopes.set(
              u,
              list.filter((e) => e.id !== cleanId),
            );
          }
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
        if (currentRoom.recentFeed) currentRoom.recentFeed.length = 0;
        if (currentRoom.recentEnvelopes) currentRoom.recentEnvelopes.length = 0;
        currentRoom.pendingEnvelopes?.clear();
        roomManager.broadcast(currentRoom, {
          type: 'chat:clear',
        });
        break;
      }

      case 'room:rename': {
        const isFriendChat = Boolean(currentRoom.participantUsernames);
        if (currentPeer.id !== currentRoom.hostId && !isFriendChat) return;
        const newName = sanitizeText(msg.name, 60);
        if (!newName) return;
        currentRoom.name = newName;
        roomManager.broadcast(currentRoom, {
          type: 'room:renamed',
          roomName: newName,
        });
        const renameText = `${currentPeer.displayName} renamed the chat to "${newName}"`;
        const renameTs = Date.now();
        if (currentRoom.recentFeed) {
          currentRoom.recentFeed.push({ kind: 'notice', id: `notice-${renameTs}`, text: renameText, timestamp: renameTs });
          if (currentRoom.recentFeed.length > 40) currentRoom.recentFeed.shift();
        }
        roomManager.broadcast(currentRoom, {
          type: 'system:notice',
          text: renameText,
          timestamp: renameTs,
        });
        break;
      }
    }
  });

  ws.on('close', () => {
    if (socialUsername) {
      const set = onlineSocialSockets.get(socialUsername);
      if (set) {
        set.delete(ws);
        if (set.size === 0) onlineSocialSockets.delete(socialUsername);
      }
      const wentOffline = socialStore.markOffline(socialUsername);
      if (wentOffline) {
        broadcastPresenceToFriends(socialUsername, false);
      }
    }
    if (waitingRoom && waitingId) {
      waitingRoom.waitingPeers.delete(waitingId);
    }
    if (currentRoom && currentPeer) {
      const leftName = currentPeer.displayName;
      const room = currentRoom;
      roomManager.removePeer(room, currentPeer.id, intentionalLeave);
      if (room.peers.size > 0) {
        broadcastParticipants(room);
        const leftText = `${leftName} left the party`;
        const leftTs = Date.now();
        if (room.recentFeed) {
          room.recentFeed.push({ kind: 'notice', id: `notice-${leftTs}`, text: leftText, timestamp: leftTs });
          if (room.recentFeed.length > 40) room.recentFeed.shift();
        }
        roomManager.broadcast(room, {
          type: 'system:notice',
          text: leftText,
          timestamp: leftTs,
        });
      }
    }
  });
});

void socialStore.init().then(() => socialStore.purgeInactiveUsers());

setInterval(() => {
  void socialStore.purgeInactiveUsers().then((purged) => {
    const notifyTargets = new Set<string>();
    for (const entry of purged) {
      for (const friend of entry.friendUsernames) {
        notifyTargets.add(friend);
      }
    }
    for (const friend of notifyTargets) {
      sendToSocialUser(friend, { type: 'friend:update' });
    }
  });
}, 6 * 3600_000).unref();

server.listen(PORT, () => {
  console.log(`SyncWave server listening on http://localhost:${PORT}`);
});
