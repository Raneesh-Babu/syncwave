import type { MediaSourceType } from '../../shared/protocol.ts';

export interface ParsedMediaInput {
  sourceType: MediaSourceType;
  sourceUrl: string;
  sourceTitle: string;
}

export function extractYouTubeVideoId(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl.trim());
    const host = url.hostname.replace(/^www\./, '').toLowerCase();

    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0];
      return id && /^[\w-]{11}$/.test(id) ? id : null;
    }

    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      if (url.pathname === '/watch') {
        const v = url.searchParams.get('v');
        return v && /^[\w-]{11}$/.test(v) ? v : null;
      }
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && ['shorts', 'live', 'embed', 'v'].includes(parts[0])) {
        return /^[\w-]{11}$/.test(parts[1]) ? parts[1] : null;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function extractYouTubePlaylistId(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl.trim());
    const host = url.hostname.replace(/^www\./, '').toLowerCase();
    if (
      host !== 'youtube.com' &&
      host !== 'm.youtube.com' &&
      host !== 'music.youtube.com' &&
      host !== 'youtu.be'
    ) {
      return null;
    }
    const listId = url.searchParams.get('list')?.trim();
    if (!listId || !/^[a-zA-Z0-9_-]{10,64}$/.test(listId)) {
      return null;
    }
    return listId;
  } catch {
    return null;
  }
}

export async function resolveYouTubeTitle(url: string, fallbackTitle: string): Promise<string> {
  try {
    const res = await fetch(`/api/link-preview?url=${encodeURIComponent(url)}`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return fallbackTitle;
    const data = (await res.json()) as { title?: string };
    const title = data.title?.trim();
    if (title && title !== 'YouTube Video') {
      return title;
    }
    return fallbackTitle;
  } catch {
    return fallbackTitle;
  }
}

export function extractGoogleDriveFileId(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl.trim());
    const host = url.hostname.replace(/^www\./, '').toLowerCase();
    if (host !== 'drive.google.com' && host !== 'docs.google.com') {
      return null;
    }

    const match = url.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/);
    if (match?.[1]) {
      return match[1];
    }

    const idParam = url.searchParams.get('id');
    if (idParam && /^[a-zA-Z0-9_-]{10,}$/.test(idParam)) {
      return idParam;
    }
    return null;
  } catch {
    return null;
  }
}

export function extractGoogleDriveFolderId(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl.trim());
    const host = url.hostname.replace(/^www\./, '').toLowerCase();
    if (host !== 'drive.google.com') return null;
    const match = url.pathname.match(/\/folders\/([a-zA-Z0-9_-]{10,})/);
    return match?.[1] || null;
  } catch {
    return null;
  }
}

export function isAudioTitleOrUrl(titleOrUrl: string): boolean {
  const clean = titleOrUrl.split('?')[0].split('#')[0].toLowerCase().trim();
  return /\.(mp3|m4a|wav|ogg|aac|flac|opus|weba)$/.test(clean);
}

export function parseMediaUrl(rawInput: string): ParsedMediaInput | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const ytId = extractYouTubeVideoId(trimmed);
  if (ytId) {
    return {
      sourceType: 'youtube',
      sourceUrl: `https://www.youtube.com/watch?v=${ytId}`,
      sourceTitle: `YouTube (${ytId})`,
    };
  }

  const gdriveId = extractGoogleDriveFileId(trimmed);
  if (gdriveId) {
    return {
      sourceType: 'gdrive',
      sourceUrl: `/api/gdrive/${gdriveId}`,
      sourceTitle: `Google Drive (${gdriveId.slice(0, 8)}…)`,
    };
  }

  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return null;
    }
    const lowerPath = url.pathname.toLowerCase();
    const isHls = lowerPath.endsWith('.m3u8') || url.search.toLowerCase().includes('.m3u8');
    const fileName = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || url.hostname);

    return {
      sourceType: isHls ? 'hls' : 'url',
      sourceUrl: url.toString(),
      sourceTitle: fileName.slice(0, 80),
    };
  } catch {
    return null;
  }
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatFileMatchTag(file: File): string {
  const mb = (file.size / (1024 * 1024)).toFixed(1);
  return `${file.name.slice(0, 28)} (${mb} MB)`;
}
