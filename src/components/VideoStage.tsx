import React, { useEffect, useRef, useState } from 'react';
import type Hls from 'hls.js';
import {
  AlertCircle,
  Captions,
  FileVideo,
  Globe,
  HardDrive,
  Lock,
  Maximize2,
  MessageSquare,
  Minimize2,
  Music,
  Pause,
  PictureInPicture2,
  Play,
  Radio,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  Sparkles,
  Upload,
  Volume2,
  VolumeX,
  X,
  Youtube,
} from 'lucide-react';
import type { PlaybackState, SubtitleTrackPayload, SyncStatus } from '../../shared/protocol.ts';
import { extractYouTubeVideoId, isAudioTitleOrUrl } from '../lib/mediaUtils.ts';
import { srtToVtt, shiftVttTimestamps } from '../lib/subtitleUtils.ts';
import {
  ClockSyncTracker,
  computeTargetPosition,
  evaluateSyncCorrection,
} from '../lib/syncEngine.ts';
import type { DecryptedChatItem } from './ChatPanel.tsx';

declare global {
  interface Window {
    YT?: {
      Player: new (
        element: HTMLElement | string,
        options: {
          videoId: string;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: (event: { target: YTPlayer }) => void;
            onStateChange?: (event: { data: number; target: YTPlayer }) => void;
          };
        },
      ) => YTPlayer;
      PlayerState: {
        ENDED: number;
        PLAYING: number;
        PAUSED: number;
        BUFFERING: number;
        CUED: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
    documentPictureInPicture?: {
      requestWindow: (opts?: { width?: number; height?: number }) => Promise<Window>;
      window?: Window | null;
    };
  }
}

interface YTPlayer {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  getCurrentTime: () => number;
  getPlayerState: () => number;
  setPlaybackRate: (rate: number) => void;
  loadVideoById: (videoId: string, startSeconds?: number) => void;
  cueVideoById: (videoId: string, startSeconds?: number) => void;
  stopVideo?: () => void;
  isMuted?: () => boolean;
  mute?: () => void;
  unMute?: () => void;
  destroy: () => void;
}

let ytApiPromise: Promise<void> | null = null;
function loadYouTubeIframeApi(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise<void>((resolve) => {
    const existing = document.querySelector('script[src*="youtube.com/iframe_api"]');
    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prevReady?.();
      resolve();
    };
    if (!existing) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      document.head.appendChild(tag);
    }
  });

  return ytApiPromise;
}

export interface FloatingReaction {
  id: string;
  emoji: string;
  senderName: string;
}

export interface FloatingChatToast {
  id: string;
  senderName: string;
  text: string;
}

interface VideoStageProps {
  playbackState: PlaybackState;
  clockSync: ClockSyncTracker;
  canControl: boolean;
  autoCatchUpSync?: boolean;
  localFileUrl: string | null;
  subtitleTrack: SubtitleTrackPayload | null;
  floatingReactions: FloatingReaction[];
  floatingChatToasts?: FloatingChatToast[];
  recentMessages: DecryptedChatItem[];
  bufferingPeerNames?: string[];
  isSomeoneSpeaking?: boolean;
  audioMode?: boolean;
  roomName?: string;
  pipTrigger?: number;
  hasPrev?: boolean;
  hasNext?: boolean;
  onPrevTrack?: () => void;
  onNextTrack?: () => void;
  onProgressUpdate?: (currentTime: number, duration: number) => void;
  onLocalFileSelected: (file: File) => void;
  onSubtitleSelected: (track: SubtitleTrackPayload | null) => void;
  onPlaybackAction: (action: 'play' | 'pause' | 'seek' | 'rate', position: number, playbackRate?: number) => void;
  onVideoEnded: () => void;
  onTelemetryUpdate: (driftMs: number | null, syncStatus: SyncStatus) => void;
  onSendFullscreenChat: (text: string) => void;
}

export const VideoStage: React.FC<VideoStageProps> = ({
  playbackState,
  clockSync,
  canControl,
  autoCatchUpSync = true,
  localFileUrl,
  subtitleTrack,
  floatingReactions,
  floatingChatToasts = [],
  recentMessages,
  bufferingPeerNames = [],
  isSomeoneSpeaking = false,
  audioMode = false,
  roomName = 'SyncWave',
  pipTrigger = 0,
  hasPrev = false,
  hasNext = false,
  onPrevTrack,
  onNextTrack,
  onProgressUpdate,
  onLocalFileSelected,
  onSubtitleSelected,
  onPlaybackAction,
  onVideoEnded,
  onTelemetryUpdate,
  onSendFullscreenChat,
}) => {
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const ytContainerRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<YTPlayer | null>(null);
  const hlsRef = useRef<Hls | null>(null);

  const suppressUntilRef = useRef<number>(0);
  const ignorePlayUntilRef = useRef<number>(0);
  const ignorePauseUntilRef = useRef<number>(0);
  const ignoreSeekUntilRef = useRef<number>(0);
  const lastYtPosRef = useRef<number>(0);
  const lastAutoSeekAtRef = useRef<number>(0);
  const lastUserActionAtRef = useRef<number>(0);
  const lastEndedAtRef = useRef<number>(0);
  const isBufferingRef = useRef<boolean>(false);
  const playbackStateRef = useRef<PlaybackState>(playbackState);
  playbackStateRef.current = playbackState;
  const onVideoEndedRef = useRef(onVideoEnded);
  onVideoEndedRef.current = onVideoEnded;
  const onPlaybackActionRef = useRef(onPlaybackAction);
  onPlaybackActionRef.current = onPlaybackAction;
  const canControlRef = useRef(canControl);
  canControlRef.current = canControl;

  const [ytReady, setYtReady] = useState(false);
  const [ytControlsVisible, setYtControlsVisible] = useState(true);
  const ytHideTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [ytTime, setYtTime] = useState<{ cur: number; dur: number }>({ cur: 0, dur: 0 });
  const [ytMuted, setYtMuted] = useState(false);
  const [ytSeekFeedback, setYtSeekFeedback] = useState<string | null>(null);
  const lastTapRef = useRef<{ time: number; side: 'left' | 'right' } | null>(null);
  const tapToggleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [gdriveFallbackPreview, setGdriveFallbackPreview] = useState(false);
  const [showGdriveBanner, setShowGdriveBanner] = useState(true);
  const [isPipActive, setIsPipActive] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showFullscreenChat, setShowFullscreenChat] = useState(false);
  const [fsChatDraft, setFsChatDraft] = useState('');
  const [muteReactions, setMuteReactions] = useState(false);
  const [subtitleBlobUrl, setSubtitleBlobUrl] = useState<string | null>(null);
  const [subtitleOffsetSec, setSubtitleOffsetSec] = useState<number>(0);
  const [subtitleSize, setSubtitleSize] = useState<'sm' | 'md' | 'lg'>('md');
  const [hlsLevels, setHlsLevels] = useState<{ index: number; label: string }[]>([]);
  const [selectedHlsLevel, setSelectedHlsLevel] = useState<number>(-1);

  // Draggable, resizable PiP state + 2s auto-hide controls
  const [pipPos, setPipPos] = useState<{ x: number; y: number } | null>(null);
  const [pipSize, setPipSize] = useState<'sm' | 'md' | 'lg'>('md');
  const [pipControlsVisible, setPipControlsVisible] = useState(true);
  const pipHideTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pipDragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);

  const suppressOutgoing = (ms = 650) => {
    const until = Date.now() + ms;
    suppressUntilRef.current = until;
    ignorePlayUntilRef.current = Math.max(ignorePlayUntilRef.current, until);
    ignorePauseUntilRef.current = Math.max(ignorePauseUntilRef.current, until);
    ignoreSeekUntilRef.current = Math.max(ignoreSeekUntilRef.current, until);
  };
  const suppressPlay = (ms = 450) => {
    ignorePlayUntilRef.current = Math.max(ignorePlayUntilRef.current, Date.now() + ms);
  };
  const suppressPause = (ms = 450) => {
    ignorePauseUntilRef.current = Math.max(ignorePauseUntilRef.current, Date.now() + ms);
  };
  const suppressSeek = (ms = 550) => {
    ignoreSeekUntilRef.current = Math.max(ignoreSeekUntilRef.current, Date.now() + ms);
  };

  // Background Lock-Screen & Notification Controls (Media Session API)
  useEffect(() => {
    if (!('mediaSession' in navigator) || playbackState.sourceType === 'none') return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: playbackState.sourceTitle || 'Synced Media',
        artist: `SyncWave • ${roomName}`,
        album: audioMode ? 'Audio Mode' : 'Watch Party',
      });
      navigator.mediaSession.playbackState = playbackState.isPlaying ? 'playing' : 'paused';

      const safeSetHandler = (
        action: MediaSessionAction,
        handler: MediaSessionActionHandler | null,
      ) => {
        try {
          navigator.mediaSession.setActionHandler(action, handler);
        } catch {
          // unsupported action on this browser
        }
      };

      if (canControl) {
        safeSetHandler('play', () => {
          const pos = computeTargetPosition(playbackStateRef.current, clockSync.getEstimatedServerNow());
          lastUserActionAtRef.current = Date.now();
          if (playbackStateRef.current.sourceType === 'youtube' && ytPlayerRef.current) {
            suppressPlay(550);
            ytPlayerRef.current.playVideo();
          } else if (videoRef.current) {
            suppressPlay(500);
            videoRef.current.play().catch(() => {});
          }
          onPlaybackAction('play', pos);
        });
        safeSetHandler('pause', () => {
          const pos = computeTargetPosition(playbackStateRef.current, clockSync.getEstimatedServerNow());
          lastUserActionAtRef.current = Date.now();
          if (playbackStateRef.current.sourceType === 'youtube' && ytPlayerRef.current) {
            suppressPause(550);
            ytPlayerRef.current.pauseVideo();
          } else if (videoRef.current) {
            suppressPause(500);
            videoRef.current.pause();
          }
          onPlaybackAction('pause', pos);
        });
        safeSetHandler('seekbackward', (details) => {
          const offset = details.seekOffset ?? 10;
          const cur = computeTargetPosition(playbackStateRef.current, clockSync.getEstimatedServerNow());
          const next = Math.max(0, cur - offset);
          lastUserActionAtRef.current = Date.now();
          if (playbackStateRef.current.sourceType === 'youtube' && ytPlayerRef.current) {
            suppressSeek(700);
            ytPlayerRef.current.seekTo(next, true);
          } else if (videoRef.current) {
            suppressSeek(650);
            videoRef.current.currentTime = next;
          }
          onPlaybackAction('seek', next);
        });
        safeSetHandler('seekforward', (details) => {
          const offset = details.seekOffset ?? 10;
          const cur = computeTargetPosition(playbackStateRef.current, clockSync.getEstimatedServerNow());
          const next = cur + offset;
          lastUserActionAtRef.current = Date.now();
          if (playbackStateRef.current.sourceType === 'youtube' && ytPlayerRef.current) {
            suppressSeek(700);
            ytPlayerRef.current.seekTo(next, true);
          } else if (videoRef.current) {
            suppressSeek(650);
            videoRef.current.currentTime = next;
          }
          onPlaybackAction('seek', next);
        });
        safeSetHandler('seekto', (details) => {
          if (typeof details.seekTime !== 'number' || !Number.isFinite(details.seekTime)) return;
          const next = Math.max(0, details.seekTime);
          lastUserActionAtRef.current = Date.now();
          if (playbackStateRef.current.sourceType === 'youtube' && ytPlayerRef.current) {
            suppressSeek(700);
            ytPlayerRef.current.seekTo(next, true);
          } else if (videoRef.current) {
            suppressSeek(650);
            videoRef.current.currentTime = next;
          }
          onPlaybackAction('seek', next);
        });
        safeSetHandler('previoustrack', canControl && onPrevTrack ? () => onPrevTrack() : null);
        safeSetHandler('nexttrack', canControl && onNextTrack ? () => onNextTrack() : null);
      } else {
        safeSetHandler('play', null);
        safeSetHandler('pause', null);
        safeSetHandler('seekbackward', null);
        safeSetHandler('seekforward', null);
        safeSetHandler('seekto', null);
        safeSetHandler('previoustrack', null);
        safeSetHandler('nexttrack', null);
      }
    } catch {
      // ignore if MediaSession unavailable
    }
  }, [
    playbackState.sourceType,
    playbackState.sourceTitle,
    playbackState.isPlaying,
    audioMode,
    roomName,
    canControl,
    clockSync,
    onPlaybackAction,
    onPrevTrack,
    onNextTrack,
  ]);

  // Update MediaSession position state + Audio Mini-Bar progress every 1s
  useEffect(() => {
    if (playbackState.sourceType === 'none') return;
    const timer = setInterval(() => {
      let cur = 0;
      let dur = 0;
      if (playbackState.sourceType === 'youtube' && ytPlayerRef.current) {
        cur = ytPlayerRef.current.getCurrentTime?.() ?? 0;
        const player = ytPlayerRef.current as YTPlayer & { getDuration?: () => number };
        dur = player.getDuration?.() ?? 0;
      } else if (videoRef.current) {
        cur = videoRef.current.currentTime || 0;
        dur = Number.isFinite(videoRef.current.duration) ? videoRef.current.duration : 0;
      }
      onProgressUpdate?.(cur, dur);
      if (playbackState.sourceType === 'youtube') {
        setYtTime((prev) =>
          Math.abs(prev.cur - cur) < 0.8 && Math.abs(prev.dur - dur) < 0.8 ? prev : { cur, dur },
        );
      }
      if ('mediaSession' in navigator && typeof navigator.mediaSession.setPositionState === 'function' && dur > 0 && Number.isFinite(dur)) {
        try {
          navigator.mediaSession.setPositionState({
            duration: dur,
            playbackRate: playbackState.playbackRate || 1,
            position: Math.min(dur, Math.max(0, cur)),
          });
        } catch {
          // ignore
        }
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [playbackState.sourceType, playbackState.playbackRate, onProgressUpdate]);

  // Convert subtitleTrack VTT text (with optional delay offset) to a Blob URL for HTML5 <track>
  useEffect(() => {
    if (!subtitleTrack) {
      setSubtitleBlobUrl(null);
      return;
    }
    const shifted = shiftVttTimestamps(subtitleTrack.vttText, subtitleOffsetSec);
    const blob = new Blob([shifted], { type: 'text/vtt' });
    const url = URL.createObjectURL(blob);
    setSubtitleBlobUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [subtitleTrack, subtitleOffsetSec]);

  // Voice auto-ducking: gently lower video volume while someone is speaking in voice
  useEffect(() => {
    const video = videoRef.current;
    if (video) {
      video.volume = isSomeoneSpeaking ? 0.45 : 1.0;
    }
    const player = ytPlayerRef.current as (YTPlayer & { setVolume?: (v: number) => void }) | null;
    if (player?.setVolume && ytReady) {
      try {
        player.setVolume(isSomeoneSpeaking ? 45 : 100);
      } catch {
        // ignore if YT iframe not ready
      }
    }
  }, [isSomeoneSpeaking, ytReady]);

  // Listen for Picture-in-Picture & Fullscreen state changes
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onEnter = () => setIsPipActive(true);
    const onLeave = () => setIsPipActive(false);
    video.addEventListener('enterpictureinpicture', onEnter);
    video.addEventListener('leavepictureinpicture', onLeave);
    return () => {
      video.removeEventListener('enterpictureinpicture', onEnter);
      video.removeEventListener('leavepictureinpicture', onLeave);
    };
  }, [playbackState.sourceType, gdriveFallbackPreview]);

  useEffect(() => {
    const onFsChange = () => {
      const active = document.fullscreenElement === stageContainerRef.current;
      setIsFullscreen(active);
      if (!active) setShowFullscreenChat(false);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // 1. Setup YouTube Player when sourceType === 'youtube'
  useEffect(() => {
    if (playbackState.sourceType !== 'youtube') {
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {
          // ignore
        }
        ytPlayerRef.current = null;
      }
      setYtReady(false);
      return;
    }

    const videoId = extractYouTubeVideoId(playbackState.sourceUrl);
    if (!videoId) {
      setMediaError('Invalid YouTube video ID.');
      return;
    }

    let cancelled = false;
    setMediaError(null);

    loadYouTubeIframeApi().then(() => {
      if (cancelled || !ytContainerRef.current || !window.YT?.Player) return;

      if (ytPlayerRef.current) {
        lastAutoSeekAtRef.current = Date.now();
        const state = playbackStateRef.current;
        const targetPos = computeTargetPosition(
          state,
          clockSync.getEstimatedServerNow(),
        );
        if (state.isPlaying) {
          suppressOutgoing(1500);
          suppressSeek(4000);
          ytPlayerRef.current.loadVideoById(videoId, targetPos);
        } else {
          ignorePlayUntilRef.current = 0;
          suppressPause(1200);
          suppressSeek(2500);
          ytPlayerRef.current.stopVideo?.();
          ytPlayerRef.current.cueVideoById(videoId, targetPos);
        }
        return;
      }

      ytContainerRef.current.innerHTML = '';
      const mountEl = document.createElement('div');
      mountEl.className = 'w-full h-full';
      ytContainerRef.current.appendChild(mountEl);

      ytPlayerRef.current = new window.YT.Player(mountEl, {
        videoId,
        playerVars: {
          autoplay: playbackStateRef.current.isPlaying ? 1 : 0,
          controls: 0,
          disablekb: 1,
          fs: 0,
          iv_load_policy: 3,
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
        },
        events: {
          onReady: (e) => {
            if (cancelled) return;
            setYtReady(true);
            const state = playbackStateRef.current;
            const targetPos = computeTargetPosition(state, clockSync.getEstimatedServerNow());
            if (state.isPlaying) {
              suppressOutgoing(1200);
            } else {
              ignorePlayUntilRef.current = 0;
              suppressPause(1200);
              suppressSeek(1200);
            }
            if (targetPos > 1.0) {
              e.target.seekTo(targetPos, true);
            }
            if (state.isPlaying) {
              e.target.playVideo();
            } else {
              e.target.pauseVideo();
            }
          },
          onStateChange: (e) => {
            if (cancelled) return;
            const YTState = window.YT?.PlayerState;
            if (!YTState) return;
            if (e.data === YTState.ENDED) {
              const nowEnd = Date.now();
              if (nowEnd - lastEndedAtRef.current < 1500) return;
              lastEndedAtRef.current = nowEnd;
              onVideoEndedRef.current();
              return;
            }
            const state = playbackStateRef.current;
            const currentPos = e.target.getCurrentTime();
            const expectedPos = computeTargetPosition(state, clockSync.getEstimatedServerNow());

            if (e.data === YTState.PLAYING) {
              if (Date.now() < ignorePlayUntilRef.current) {
                lastYtPosRef.current = currentPos;
                return;
              }
              if (!canControlRef.current) {
                if (!state.isPlaying) {
                  suppressPause(600);
                  e.target.pauseVideo();
                }
                return;
              }
              if (!state.isPlaying) {
                lastUserActionAtRef.current = Date.now();
                lastYtPosRef.current = currentPos;
                onPlaybackActionRef.current('play', currentPos);
              } else if (
                Date.now() > ignoreSeekUntilRef.current &&
                !(currentPos < 2 && expectedPos < 6) &&
                Math.abs(currentPos - expectedPos) > 1.5
              ) {
                lastUserActionAtRef.current = Date.now();
                lastYtPosRef.current = currentPos;
                onPlaybackActionRef.current('seek', currentPos);
              }
            } else if (e.data === YTState.PAUSED) {
              if (Date.now() < ignorePauseUntilRef.current) return;
              if (!canControlRef.current) {
                if (state.isPlaying) {
                  suppressPlay(600);
                  e.target.playVideo();
                }
                return;
              }
              if (state.isPlaying) {
                lastUserActionAtRef.current = Date.now();
                lastYtPosRef.current = currentPos;
                onPlaybackActionRef.current('pause', currentPos);
              }
            }
          },
        },
      });
    });

    return () => {
      cancelled = true;
    };
  }, [playbackState.sourceType, playbackState.sourceUrl]);

  // 2. Setup HTML5 / HLS / Google Drive / Local Video Source
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    setHlsLevels([]);
    setSelectedHlsLevel(-1);
    setMediaError(null);
    setGdriveFallbackPreview(false);
    setShowGdriveBanner(true);
    isBufferingRef.current = false;
    lastAutoSeekAtRef.current = Date.now();
    suppressOutgoing(2000);

    if (playbackState.sourceType === 'none' || playbackState.sourceType === 'youtube') {
      video.pause();
      video.removeAttribute('src');
      video.srcObject = null;
      video.load();
      return;
    }

    if (playbackState.sourceType === 'gdrive') {
      video.pause();
      video.srcObject = null;
      video.src = playbackState.sourceUrl;
      video.load();
      return;
    }

    if (playbackState.sourceType === 'local') {
      video.pause();
      video.srcObject = null;
      if (localFileUrl) {
        video.src = localFileUrl;
        video.load();
      } else {
        video.removeAttribute('src');
      }
      return;
    }

    if (playbackState.sourceType === 'hls') {
      video.pause();
      video.srcObject = null;
      let hlsCancelled = false;
      void import('hls.js')
        .then(({ default: HlsLib }) => {
          if (hlsCancelled) return;
          if (HlsLib.isSupported()) {
            const hls = new HlsLib({
              enableWorker: true,
              maxBufferLength: 30,
              maxMaxBufferLength: 60,
              startLevel: -1,
            });
            hls.loadSource(playbackState.sourceUrl);
            hls.attachMedia(video);
            hls.on(HlsLib.Events.MANIFEST_PARSED, (_evt, data) => {
              const levels = (data.levels || []).map((lvl, idx) => ({
                index: idx,
                label: lvl.height ? `${lvl.height}p` : `${Math.round((lvl.bitrate || 0) / 1000)}k`,
              }));
              setHlsLevels(levels);
            });
            hls.on(HlsLib.Events.ERROR, (_evt, data) => {
              if (data.fatal) {
                setMediaError('Failed to load HLS stream. Check URL or CORS headers.');
              }
            });
            hlsRef.current = hls;
          } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
            video.src = playbackState.sourceUrl;
          } else {
            setMediaError('HLS playback is not supported in this browser.');
          }
        })
        .catch(() => {
          if (!hlsCancelled) setMediaError('Could not load HLS player.');
        });
      return () => {
        hlsCancelled = true;
        if (hlsRef.current) {
          hlsRef.current.destroy();
          hlsRef.current = null;
        }
      };
    }

    if (playbackState.sourceType === 'url') {
      video.pause();
      video.srcObject = null;
      video.src = playbackState.sourceUrl;
      video.load();
    }
  }, [playbackState.sourceType, playbackState.sourceUrl, localFileUrl]);

  // 2b. YouTube scrub/forward watcher (YT IFrame API has no onSeeked event)
  useEffect(() => {
    if (playbackState.sourceType !== 'youtube' || !ytReady) return;
    const player = ytPlayerRef.current;
    if (!player) return;
    lastYtPosRef.current = player.getCurrentTime?.() ?? 0;

    const timer = setInterval(() => {
      const state = playbackStateRef.current;
      if (state.sourceType !== 'youtube' || !ytPlayerRef.current) return;
      const cur = ytPlayerRef.current.getCurrentTime?.() ?? 0;
      const prev = lastYtPosRef.current;
      lastYtPosRef.current = cur;

      if (!canControl || Date.now() < ignoreSeekUntilRef.current) return;
      // Normal 400ms advance is ~0.4s * rate; > 1.6s jump means user scrubbed/forwarded
      const expectedStep = state.isPlaying ? 0.4 * (state.playbackRate || 1) : 0;
      if (Math.abs(cur - prev - expectedStep) > 1.5) {
        const expectedPos = computeTargetPosition(state, clockSync.getEstimatedServerNow());
        if (Math.abs(cur - expectedPos) > 1.2) {
          lastUserActionAtRef.current = Date.now();
          onPlaybackAction('seek', cur);
        }
      }
    }, 400);

    return () => clearInterval(timer);
  }, [playbackState.sourceType, ytReady, canControl, clockSync, onPlaybackAction]);

  // 3. Immediate sync when authoritative playbackState changes
  useEffect(() => {
    const targetPos = computeTargetPosition(playbackState, clockSync.getEstimatedServerNow());

    if (playbackState.sourceType === 'youtube' && ytPlayerRef.current && ytReady) {
      const player = ytPlayerRef.current;
      const ytState = player.getPlayerState?.();
      const YTState = window.YT?.PlayerState;
      const localPos = player.getCurrentTime();
      if (
        ytState !== YTState?.ENDED &&
        ytState !== -1 &&
        Math.abs(localPos - targetPos) > 0.8
      ) {
        suppressSeek(700);
        lastAutoSeekAtRef.current = Date.now();
        lastYtPosRef.current = targetPos;
        player.seekTo(targetPos, true);
      }
      if (playbackState.playbackRate) {
        player.setPlaybackRate(playbackState.playbackRate);
      }
      if (playbackState.isPlaying) {
        if (ytState !== YTState?.PLAYING) {
          suppressPlay(550);
          player.playVideo();
        }
      } else {
        if (ytState === YTState?.PLAYING || ytState === YTState?.BUFFERING) {
          suppressPause(550);
          player.pauseVideo();
        }
      }
      return;
    }

    const video = videoRef.current;
    if (
      !video ||
      playbackState.sourceType === 'none' ||
      playbackState.sourceType === 'youtube' ||
      (playbackState.sourceType === 'gdrive' && gdriveFallbackPreview)
    ) {
      return;
    }

    if (video.readyState >= 1 && Math.abs(video.currentTime - targetPos) > 0.8 && Number.isFinite(targetPos)) {
      suppressSeek(650);
      lastAutoSeekAtRef.current = Date.now();
      video.currentTime = targetPos;
    }
    video.playbackRate = playbackState.playbackRate || 1;
    if (playbackState.isPlaying) {
      if (video.paused) {
        suppressPlay(500);
        video.play().catch(() => {});
      }
    } else if (!video.paused) {
      suppressPause(500);
      video.pause();
    }
  }, [
    playbackState.isPlaying,
    playbackState.basePosition,
    playbackState.updatedAtServerTime,
    playbackState.playbackRate,
    playbackState.sourceType,
    playbackState.sourceUrl,
    ytReady,
    gdriveFallbackPreview,
    clockSync,
  ]);

  // 4. Continuous adaptive drift correction loop (every 1000ms with 8s seek cooldown)
  useEffect(() => {
    const SEEK_COOLDOWN_MS = 8000;
    const interval = setInterval(() => {
      const state = playbackStateRef.current;
      if (state.sourceType === 'none') {
        onTelemetryUpdate(null, 'no-media');
        return;
      }

      const now = Date.now();
      if (now - lastUserActionAtRef.current < 1200) {
        return;
      }
      const targetPos = computeTargetPosition(state, clockSync.getEstimatedServerNow());

      if (state.sourceType === 'gdrive' && gdriveFallbackPreview) {
        onTelemetryUpdate(0, 'synced');
        return;
      }

      if (state.sourceType === 'youtube') {
        const player = ytPlayerRef.current;
        if (!player || !ytReady) return;
        const ytState = player.getPlayerState?.();
        if (
          ytState === window.YT?.PlayerState.BUFFERING ||
          ytState === window.YT?.PlayerState.CUED ||
          ytState === window.YT?.PlayerState.ENDED ||
          ytState === -1
        ) {
          onTelemetryUpdate(null, state.isPlaying ? 'buffering' : 'synced');
          return;
        }
        if (!state.isPlaying && ytState === window.YT?.PlayerState.PLAYING) {
          suppressOutgoing(1500);
          player.pauseVideo();
        }
        const localPos = player.getCurrentTime();
        if (state.isPlaying && localPos < 1 && targetPos < 6) {
          onTelemetryUpdate(0, 'synced');
          return;
        }
        const correction = evaluateSyncCorrection(localPos, targetPos, state.isPlaying, state.playbackRate, false);

        if (correction.kind === 'hard-seek' && now - lastAutoSeekAtRef.current > SEEK_COOLDOWN_MS) {
          lastAutoSeekAtRef.current = now;
          suppressOutgoing(1500);
          player.seekTo(correction.seekTo, true);
          onTelemetryUpdate(correction.driftMs, 'drifting');
        } else {
          onTelemetryUpdate(correction.driftMs, Math.abs(correction.driftMs) > 600 ? 'drifting' : 'synced');
        }
        return;
      }

      const video = videoRef.current;
      if (!video || (state.sourceType === 'local' && !localFileUrl)) {
        onTelemetryUpdate(null, 'no-media');
        return;
      }

      if (video.readyState < 2 || video.seeking || isBufferingRef.current) {
        onTelemetryUpdate(null, 'buffering');
        return;
      }

      if (!state.isPlaying && !video.paused) {
        suppressPause(450);
        video.pause();
      } else if (state.isPlaying && video.paused) {
        suppressPlay(450);
        video.play().catch(() => {});
      }

      const correction = evaluateSyncCorrection(
        video.currentTime,
        targetPos,
        state.isPlaying,
        state.playbackRate,
        autoCatchUpSync,
      );

      if (correction.kind === 'hard-seek' && now - lastAutoSeekAtRef.current > SEEK_COOLDOWN_MS) {
        lastAutoSeekAtRef.current = now;
        suppressOutgoing(1500);
        video.currentTime = correction.seekTo;
        video.playbackRate = state.playbackRate;
        onTelemetryUpdate(correction.driftMs, 'drifting');
      } else if (correction.kind === 'rate-nudge') {
        video.playbackRate = correction.rate;
        onTelemetryUpdate(correction.driftMs, 'drifting');
      } else {
        if (Math.abs(video.playbackRate - state.playbackRate) > 0.001) {
          video.playbackRate = state.playbackRate;
        }
        onTelemetryUpdate(correction.driftMs, 'synced');
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [clockSync, ytReady, localFileUrl, gdriveFallbackPreview, autoCatchUpSync, onTelemetryUpdate]);

  // 5. Keyboard Shortcuts (Space, ArrowLeft/Right, M, P, F)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      const state = playbackStateRef.current;
      if (state.sourceType === 'none') return;

      if (e.code === 'Space') {
        e.preventDefault();
        if (!canControl) return;
        const nextPlaying = !state.isPlaying;
        const pos = computeTargetPosition(state, clockSync.getEstimatedServerNow());
        lastUserActionAtRef.current = Date.now();
        if (state.sourceType === 'youtube' && ytPlayerRef.current) {
          if (nextPlaying) { suppressPlay(550); ytPlayerRef.current.playVideo(); }
          else { suppressPause(550); ytPlayerRef.current.pauseVideo(); }
        } else if (videoRef.current) {
          if (nextPlaying) { suppressPlay(500); videoRef.current.play().catch(() => {}); }
          else { suppressPause(500); videoRef.current.pause(); }
        }
        onPlaybackAction(nextPlaying ? 'play' : 'pause', pos);
      } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
        if (!canControl) return;
        e.preventDefault();
        const delta = e.code === 'ArrowRight' ? 5 : -5;
        const pos = Math.max(0, computeTargetPosition(state, clockSync.getEstimatedServerNow()) + delta);
        lastUserActionAtRef.current = Date.now();
        if (state.sourceType === 'youtube' && ytPlayerRef.current) {
          suppressSeek(700);
          lastYtPosRef.current = pos;
          ytPlayerRef.current.seekTo(pos, true);
        } else if (videoRef.current) {
          suppressSeek(650);
          videoRef.current.currentTime = pos;
        }
        onPlaybackAction('seek', pos);
      } else if (e.key.toLowerCase() === 'm') {
        const video = videoRef.current;
        if (video) {
          video.muted = !video.muted;
        } else if (ytPlayerRef.current?.isMuted) {
          if (ytPlayerRef.current.isMuted()) ytPlayerRef.current.unMute?.();
          else ytPlayerRef.current.mute?.();
        }
      } else if (e.key.toLowerCase() === 'p') {
        handleTogglePip();
      } else if (e.key.toLowerCase() === 'f') {
        handleToggleFullscreen();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canControl, clockSync, onPlaybackAction]);

  // HTML5 Video event handlers
  const handleHtml5Play = () => {
    const video = videoRef.current;
    if (!video || Date.now() < ignorePlayUntilRef.current || video.readyState < 2) return;
    if (!canControl) {
      if (!playbackStateRef.current.isPlaying) {
        suppressPause(600);
        video.pause();
      }
      return;
    }
    if (!playbackStateRef.current.isPlaying) {
      lastUserActionAtRef.current = Date.now();
      onPlaybackAction('play', video.currentTime);
    }
  };

  const handleHtml5Pause = () => {
    const video = videoRef.current;
    if (!video || Date.now() < ignorePauseUntilRef.current || video.seeking || video.readyState < 2) return;
    if (!canControl) {
      if (playbackStateRef.current.isPlaying) {
        suppressPlay(600);
        video.play().catch(() => {});
      }
      return;
    }
    if (playbackStateRef.current.isPlaying) {
      lastUserActionAtRef.current = Date.now();
      onPlaybackAction('pause', video.currentTime);
    }
  };

  const handleHtml5Seeked = () => {
    const video = videoRef.current;
    if (!video || Date.now() < ignoreSeekUntilRef.current || video.readyState < 2) return;
    const expectedPos = computeTargetPosition(playbackStateRef.current, clockSync.getEstimatedServerNow());
    if (!canControl) {
      suppressSeek(600);
      video.currentTime = expectedPos;
      return;
    }
    if (Math.abs(video.currentTime - expectedPos) > 0.5) {
      lastUserActionAtRef.current = Date.now();
      onPlaybackAction('seek', video.currentTime);
    }
    if (video.paused && playbackStateRef.current.isPlaying) {
      lastUserActionAtRef.current = Date.now();
      onPlaybackAction('pause', video.currentTime);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (/\.(srt|vtt)$/i.test(file.name)) {
      const text = await file.text();
      onSubtitleSelected({ name: file.name, vttText: srtToVtt(text) });
      return;
    }
    if (file.type.startsWith('video/') || /\.(mp4|webm|mkv|mov|ogg)$/i.test(file.name)) {
      onLocalFileSelected(file);
    }
  };

  const docPipWindowRef = useRef<Window | null>(null);
  const stagePlaceholderRef = useRef<HTMLDivElement | null>(null);
  const handleTogglePipRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (pipTrigger > 0) {
      handleTogglePipRef.current();
    }
  }, [pipTrigger]);

  const handleTogglePip = async () => {
    // 1. If a Document PiP OS window is open, close it and restore stage
    if (docPipWindowRef.current && !docPipWindowRef.current.closed) {
      docPipWindowRef.current.close();
      docPipWindowRef.current = null;
      setIsPipActive(false);
      return;
    }

    // 2. Try native OS Picture-in-Picture for HTML5 <video> (works outside app on Desktop & Android/iOS)
    if (playbackState.sourceType !== 'youtube') {
      const video = videoRef.current as (HTMLVideoElement & {
        webkitSupportsPresentationMode?: (mode: string) => boolean;
        webkitSetPresentationMode?: (mode: string) => void;
        webkitPresentationMode?: string;
      }) | null;
      if (video) {
        try {
          if (document.pictureInPictureElement) {
            await document.exitPictureInPicture();
            setIsPipActive(false);
            return;
          }
          if (typeof video.requestPictureInPicture === 'function') {
            await video.requestPictureInPicture();
            setIsPipActive(true);
            return;
          }
          if (video.webkitSupportsPresentationMode?.('picture-in-picture')) {
            const nextMode = video.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture';
            video.webkitSetPresentationMode?.(nextMode);
            setIsPipActive(nextMode === 'picture-in-picture');
            return;
          }
        } catch {
          // Fall through to Document PiP or in-app mini-player
        }
      }
    }

    // 3. Try Document Picture-in-Picture API (OS-level floating window outside app for YouTube & all sources)
    if (window.documentPictureInPicture?.requestWindow && stageContainerRef.current) {
      try {
        const pipWin = await window.documentPictureInPicture.requestWindow({
          width: 440,
          height: 250,
        });
        docPipWindowRef.current = pipWin;
        pipWin.document.body.style.margin = '0';
        pipWin.document.body.style.background = '#000';
        pipWin.document.body.style.display = 'flex';
        pipWin.document.body.style.alignItems = 'center';
        pipWin.document.body.style.justifyContent = 'center';
        pipWin.document.body.style.height = '100vh';

        const stageEl = stageContainerRef.current;
        const parent = stageEl.parentElement;
        if (parent) {
          const placeholder = document.createElement('div');
          placeholder.className = 'w-full aspect-video max-h-[28vh] sm:max-h-none rounded-2xl bg-black/40 border border-white/10 flex items-center justify-center text-xs text-slate-400';
          placeholder.textContent = 'Playing in Picture-in-Picture window';
          stagePlaceholderRef.current = placeholder;
          parent.insertBefore(placeholder, stageEl);
        }
        pipWin.document.body.appendChild(stageEl);
        setIsPipActive(true);

        pipWin.addEventListener('pagehide', () => {
          if (stagePlaceholderRef.current?.parentElement) {
            stagePlaceholderRef.current.parentElement.insertBefore(stageEl, stagePlaceholderRef.current);
            stagePlaceholderRef.current.remove();
          }
          docPipWindowRef.current = null;
          setIsPipActive(false);
        });
        return;
      } catch {
        // Fall through to in-app draggable mini-player
      }
    }

    // 4. Universal In-App Draggable/Resizable Floating Mini-Player PiP fallback
    setIsPipActive((prev) => !prev);
  };
  handleTogglePipRef.current = () => {
    void handleTogglePip();
  };

  const handleToggleFullscreen = async () => {
    const el = stageContainerRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen();
      }
    } catch {
      // ignore
    }
  };

  const canUsePip =
    playbackState.sourceType !== 'none' &&
    !(playbackState.sourceType === 'gdrive' && gdriveFallbackPreview) &&
    !(playbackState.sourceType === 'local' && !localFileUrl);

  const needsLocalFile = playbackState.sourceType === 'local' && !localFileUrl;

  const isInAppMiniPip =
    isPipActive &&
    (typeof document === 'undefined' || !document.pictureInPictureElement) &&
    !docPipWindowRef.current;

  const revealPipControls = () => {
    setPipControlsVisible(true);
    if (pipHideTimerRef.current) clearTimeout(pipHideTimerRef.current);
    pipHideTimerRef.current = setTimeout(() => {
      setPipControlsVisible(false);
    }, 2000);
  };

  useEffect(() => {
    if (playbackState.sourceType !== 'none') {
      revealPipControls();
    } else {
      setPipControlsVisible(true);
      if (pipHideTimerRef.current) clearTimeout(pipHideTimerRef.current);
    }
    if (isInAppMiniPip && !pipPos && typeof window !== 'undefined') {
      const w = pipSize === 'sm' ? 176 : pipSize === 'lg' ? 320 : 256;
      setPipPos({
        x: Math.max(12, window.innerWidth - w - 12),
        y: Math.max(60, window.innerHeight - 210),
      });
    }
    return () => {
      if (pipHideTimerRef.current) clearTimeout(pipHideTimerRef.current);
    };
  }, [isInAppMiniPip, playbackState.sourceType, playbackState.sourceUrl]);

  const handlePipPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    revealPipControls();
    if (!isInAppMiniPip) return;
    if ((e.target as HTMLElement).closest('button, label, input')) return;
    const rect = stageContainerRef.current?.getBoundingClientRect();
    const curX = pipPos?.x ?? rect?.left ?? 16;
    const curY = pipPos?.y ?? rect?.top ?? 80;
    pipDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: curX,
      origY: curY,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePipPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isInAppMiniPip || !pipDragRef.current) return;
    const dx = e.clientX - pipDragRef.current.startX;
    const dy = e.clientY - pipDragRef.current.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      pipDragRef.current.moved = true;
    }
    const rect = stageContainerRef.current?.getBoundingClientRect();
    const w = rect?.width || 256;
    const h = rect?.height || 144;
    const nextX = Math.max(8, Math.min(window.innerWidth - w - 8, pipDragRef.current.origX + dx));
    const nextY = Math.max(8, Math.min(window.innerHeight - h - 8, pipDragRef.current.origY + dy));
    setPipPos({ x: nextX, y: nextY });
  };

  const handlePipPointerUp = () => {
    pipDragRef.current = null;
  };

  useEffect(() => {
    if (!isInAppMiniPip || !pipPos || typeof window === 'undefined') return;
    const w = pipSize === 'sm' ? 176 : pipSize === 'lg' ? 320 : 256;
    const h = Math.round((w * 9) / 16);
    setPipPos((prev) => {
      if (!prev) return prev;
      const clampedX = Math.max(8, Math.min(window.innerWidth - w - 8, prev.x));
      const clampedY = Math.max(8, Math.min(window.innerHeight - h - 8, prev.y));
      if (clampedX === prev.x && clampedY === prev.y) return prev;
      return { x: clampedX, y: clampedY };
    });
  }, [pipSize, isInAppMiniPip]);

  const pipWidthClass =
    pipSize === 'sm' ? 'w-44' : pipSize === 'lg' ? 'w-80' : 'w-64';

  return (
    <div
      ref={stageContainerRef}
      onPointerDown={handlePipPointerDown}
      onPointerMove={handlePipPointerMove}
      onPointerUp={handlePipPointerUp}
      onPointerCancel={handlePipPointerUp}
      onMouseMove={() => {
        if (playbackState.sourceType !== 'none') revealPipControls();
      }}
      style={
        isInAppMiniPip && pipPos
          ? { left: `${pipPos.x}px`, top: `${pipPos.y}px`, touchAction: 'none' }
          : undefined
      }
      className={
        audioMode
          ? 'video-stage-surface fixed -left-[9999px] top-0 w-px h-px overflow-hidden opacity-0 pointer-events-none'
          : isInAppMiniPip
            ? `video-stage-surface fixed ${pipWidthClass} aspect-video bg-[#05070B] rounded-xl overflow-hidden border border-[#00E5FF]/50 shadow-2xl z-50 cursor-grab active:cursor-grabbing select-none`
            : `video-stage-surface relative w-full aspect-video max-h-[28vh] sm:max-h-none bg-[#05070B] rounded-2xl overflow-hidden border transition-colors ${
                dragOver ? 'border-indigo-400 bg-indigo-950/20' : 'border-white/10'
              } shadow-2xl`
      }
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      {/* Empty State */}
      {playbackState.sourceType === 'none' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center p-3 sm:p-6 text-center bg-gradient-to-b from-slate-900/40 to-[#05070B] overflow-y-auto">
          <div className="w-10 h-10 sm:w-16 sm:h-16 rounded-xl sm:rounded-2xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center mb-2 sm:mb-4 shrink-0">
            <Radio className="w-5 h-5 sm:w-8 sm:h-8 text-indigo-400" />
          </div>
          <h3 className="text-sm sm:text-lg font-semibold text-white mb-1">Ready for Synchronized Playback</h3>
          <p className="text-[11px] sm:text-sm text-slate-400 max-w-md mb-2.5 sm:mb-6 leading-snug">
            Tap Media above to paste a YouTube, Google Drive, or stream URL, or drop a local video/subtitle here.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-3 text-[10px] sm:text-xs text-slate-300">
            <span className="inline-flex items-center gap-1 px-2 sm:px-3 py-1 sm:py-1.5 rounded-full bg-white/5 border border-white/10">
              <Youtube className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-rose-400" /> YouTube
            </span>
            <span className="inline-flex items-center gap-1 px-2 sm:px-3 py-1 sm:py-1.5 rounded-full bg-white/5 border border-white/10">
              <HardDrive className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-amber-400" /> Google Drive
            </span>
            <span className="inline-flex items-center gap-1 px-2 sm:px-3 py-1 sm:py-1.5 rounded-full bg-white/5 border border-white/10">
              <Globe className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-sky-400" /> MP4 / HLS
            </span>
            <span className="inline-flex items-center gap-1 px-2 sm:px-3 py-1 sm:py-1.5 rounded-full bg-white/5 border border-white/10">
              <FileVideo className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-emerald-400" /> Local + CC
            </span>
          </div>
        </div>
      )}

      {/* YouTube Container with Modern Normal-Player Overlay */}
      {playbackState.sourceType === 'youtube' && (
        <>
          <div ref={ytContainerRef} className="w-full h-full pointer-events-none" />
          {!audioMode && !isInAppMiniPip && (() => {
            const pct = ytTime.dur > 0 ? Math.min(100, Math.max(0, (ytTime.cur / ytTime.dur) * 100)) : 0;
            const showUi = !playbackState.isPlaying || ytControlsVisible;
            const bumpControlsTimer = () => {
              setYtControlsVisible(true);
              if (ytHideTimerRef.current) clearTimeout(ytHideTimerRef.current);
              if (playbackState.isPlaying) {
                ytHideTimerRef.current = setTimeout(() => setYtControlsVisible(false), 2600);
              }
            };
            const triggerTogglePlay = () => {
              if (!canControl) return;
              const player = ytPlayerRef.current;
              const cur =
                player?.getCurrentTime?.() ??
                computeTargetPosition(playbackState, clockSync.getEstimatedServerNow());
              lastUserActionAtRef.current = Date.now();
              const action = playbackState.isPlaying ? 'pause' : 'play';
              if (player) {
                if (action === 'play') {
                  suppressPlay(600);
                  player.playVideo();
                } else {
                  suppressPause(600);
                  player.pauseVideo();
                }
              }
              onPlaybackAction(action, cur);
            };
            const triggerSeekBy = (delta: number) => {
              if (!canControl) return;
              const cur = ytPlayerRef.current?.getCurrentTime?.() ?? ytTime.cur;
              const nextPos = Math.max(0, ytTime.dur > 0 ? Math.min(ytTime.dur, cur + delta) : cur + delta);
              lastUserActionAtRef.current = Date.now();
              setYtTime((prev) => ({ ...prev, cur: nextPos }));
              if (ytPlayerRef.current) {
                suppressSeek(700);
                ytPlayerRef.current.seekTo(nextPos, true);
              }
              onPlaybackAction('seek', nextPos);
              setYtSeekFeedback(delta > 0 ? `+${delta}s` : `${delta}s`);
              setTimeout(() => setYtSeekFeedback(null), 650);
            };

            return (
              <div
                className={`absolute inset-0 z-20 flex flex-col justify-between select-none transition-colors duration-200 ${
                  !playbackState.isPlaying ? 'bg-black/50 backdrop-blur-[2px]' : 'bg-transparent'
                }`}
                onMouseMove={bumpControlsTimer}
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = e.clientX - rect.left;
                  const side: 'left' | 'right' = x < rect.width / 2 ? 'left' : 'right';
                  const now = Date.now();
                  if (lastTapRef.current && now - lastTapRef.current.time < 280 && lastTapRef.current.side === side) {
                    if (tapToggleTimerRef.current) clearTimeout(tapToggleTimerRef.current);
                    lastTapRef.current = null;
                    triggerSeekBy(side === 'left' ? -10 : 10);
                    bumpControlsTimer();
                    return;
                  }
                  lastTapRef.current = { time: now, side };
                  if (tapToggleTimerRef.current) clearTimeout(tapToggleTimerRef.current);
                  tapToggleTimerRef.current = setTimeout(() => {
                    if (playbackState.isPlaying && ytControlsVisible) {
                      if (ytHideTimerRef.current) clearTimeout(ytHideTimerRef.current);
                      setYtControlsVisible(false);
                    } else {
                      bumpControlsTimer();
                    }
                  }, 260);
                }}
              >
                {/* Top Vignette Header */}
                <div
                  onClick={(e) => e.stopPropagation()}
                  className={`bg-gradient-to-b from-black/80 via-black/30 to-transparent px-3.5 pt-3 pb-6 flex items-center justify-between gap-3 transition-opacity duration-200 ${
                    showUi ? 'opacity-100' : 'opacity-0 pointer-events-none'
                  }`}
                >
                  <p className="text-xs sm:text-sm font-semibold text-white truncate drop-shadow">
                    {playbackState.sourceTitle}
                  </p>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setMuteReactions((v) => !v)}
                      className={`p-1.5 rounded-full backdrop-blur-md transition-colors ${
                        muteReactions ? 'bg-black/45 text-slate-400' : 'bg-black/55 hover:bg-black/75 text-amber-300'
                      }`}
                      title={muteReactions ? 'Show floating reactions' : 'Hide floating reactions'}
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Center Modern Transport Cluster */}
                <div
                  className={`flex items-center justify-center gap-5 sm:gap-7 transition-opacity duration-200 ${
                    showUi || ytSeekFeedback ? 'opacity-100' : 'opacity-0 pointer-events-none'
                  }`}
                >
                  {ytSeekFeedback ? (
                    <div className="px-4 py-2 rounded-full bg-black/75 backdrop-blur-md border border-white/20 text-sm font-bold text-[#00E5FF] shadow-xl">
                      {ytSeekFeedback}
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={!canControl}
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerSeekBy(-10);
                          bumpControlsTimer();
                        }}
                        className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-black/50 hover:bg-black/75 border border-white/15 backdrop-blur-md flex items-center justify-center text-white shadow-lg transition-transform active:scale-90 disabled:opacity-35"
                        title="Back 10s"
                        aria-label="Back 10s"
                      >
                        <RotateCcw className="w-4 h-4 sm:w-5 sm:h-5" />
                      </button>

                      <button
                        type="button"
                        disabled={!canControl}
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerTogglePlay();
                          bumpControlsTimer();
                        }}
                        className="w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-black/60 hover:bg-black/80 border border-white/25 backdrop-blur-md flex items-center justify-center text-white shadow-2xl transition-transform active:scale-95 disabled:opacity-40"
                        title={playbackState.isPlaying ? 'Pause' : 'Play'}
                        aria-label={playbackState.isPlaying ? 'Pause' : 'Play'}
                      >
                        {playbackState.isPlaying ? (
                          <Pause className="w-6 h-6 sm:w-7 sm:h-7" />
                        ) : (
                          <Play className="w-6 h-6 sm:w-7 sm:h-7 ml-0.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={!canControl}
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerSeekBy(10);
                          bumpControlsTimer();
                        }}
                        className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-black/50 hover:bg-black/75 border border-white/15 backdrop-blur-md flex items-center justify-center text-white shadow-lg transition-transform active:scale-90 disabled:opacity-35"
                        title="Forward 10s"
                        aria-label="Forward 10s"
                      >
                        <RotateCw className="w-4 h-4 sm:w-5 sm:h-5" />
                      </button>
                    </>
                  )}
                </div>

                {/* Bottom Sleek Scrubber & Unified Control Bar */}
                <div
                  onClick={(e) => e.stopPropagation()}
                  className={`bg-gradient-to-t from-black/90 via-black/55 to-transparent px-3.5 pt-7 pb-2.5 space-y-2 transition-opacity duration-200 ${
                    showUi ? 'opacity-100' : 'opacity-0 pointer-events-none'
                  }`}
                >
                  {ytTime.dur > 0 && (
                    <input
                      type="range"
                      min={0}
                      max={Math.max(1, Math.floor(ytTime.dur))}
                      value={Math.min(ytTime.dur, Math.floor(ytTime.cur))}
                      disabled={!canControl}
                      onChange={(e) => {
                        const nextPos = Number(e.target.value);
                        lastUserActionAtRef.current = Date.now();
                        setYtTime((prev) => ({ ...prev, cur: nextPos }));
                        if (ytPlayerRef.current) {
                          suppressSeek(700);
                          ytPlayerRef.current.seekTo(nextPos, true);
                        }
                        onPlaybackAction('seek', nextPos);
                        bumpControlsTimer();
                      }}
                      style={{
                        background: `linear-gradient(to right, #00E5FF ${pct}%, rgba(255,255,255,0.28) ${pct}%)`,
                      }}
                      className="w-full h-1 hover:h-1.5 rounded-full appearance-none cursor-pointer accent-[#00E5FF] transition-all disabled:opacity-40"
                    />
                  )}

                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 sm:gap-2">
                      <button
                        type="button"
                        disabled={!canControl}
                        onClick={() => {
                          triggerTogglePlay();
                          bumpControlsTimer();
                        }}
                        className="p-1.5 rounded-full hover:bg-white/15 text-white disabled:opacity-35"
                        title={playbackState.isPlaying ? 'Pause' : 'Play'}
                      >
                        {playbackState.isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                      </button>
                      {(hasPrev || hasNext) && (
                        <>
                          <button
                            type="button"
                            disabled={!canControl || !hasPrev}
                            onClick={() => onPrevTrack?.()}
                            className="p-1.5 rounded-full hover:bg-white/15 text-white disabled:opacity-35"
                            title="Previous"
                          >
                            <SkipBack className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={!canControl || !hasNext}
                            onClick={() => onNextTrack?.()}
                            className="p-1.5 rounded-full hover:bg-white/15 text-white disabled:opacity-35"
                            title="Next"
                          >
                            <SkipForward className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          const p = ytPlayerRef.current;
                          if (!p) return;
                          if (ytMuted) {
                            p.unMute?.();
                            setYtMuted(false);
                          } else {
                            p.mute?.();
                            setYtMuted(true);
                          }
                        }}
                        className="p-1.5 rounded-full hover:bg-white/15 text-white"
                        title={ytMuted ? 'Unmute' : 'Mute'}
                      >
                        {ytMuted ? <VolumeX className="w-4 h-4 text-rose-400" /> : <Volume2 className="w-4 h-4" />}
                      </button>
                      {ytTime.dur > 0 && (
                        <span className="text-[11px] font-mono text-slate-200 tabular-nums">
                          {Math.floor(ytTime.cur / 60)}:{String(Math.floor(ytTime.cur % 60)).padStart(2, '0')}
                          <span className="text-slate-400">
                            {' / '}
                            {Math.floor(ytTime.dur / 60)}:{String(Math.floor(ytTime.dur % 60)).padStart(2, '0')}
                          </span>
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1">
                      {canUsePip && (
                        <button
                          type="button"
                          onClick={handleTogglePip}
                          className={`p-1.5 rounded-full hover:bg-white/15 ${
                            isPipActive ? 'text-[#00E5FF]' : 'text-white'
                          }`}
                          title="Picture-in-Picture (P)"
                        >
                          <PictureInPicture2 className="w-4 h-4" />
                        </button>
                      )}
                      {isFullscreen && (
                        <button
                          type="button"
                          onClick={() => setShowFullscreenChat((v) => !v)}
                          className={`p-1.5 rounded-full hover:bg-white/15 ${
                            showFullscreenChat ? 'text-[#00E5FF]' : 'text-white'
                          }`}
                          title="Toggle Fullscreen Chat"
                        >
                          <MessageSquare className="w-4 h-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleToggleFullscreen}
                        className="p-1.5 rounded-full hover:bg-white/15 text-white"
                        title="Fullscreen (F)"
                      >
                        {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}
        </>
      )}

      {/* Google Drive Fallback Preview Embed */}
      {playbackState.sourceType === 'gdrive' && gdriveFallbackPreview && (
        <div className="w-full h-full flex flex-col bg-black">
          <iframe
            src={`https://drive.google.com/file/d/${playbackState.sourceUrl.split('/').pop()}/preview`}
            className="w-full flex-1 border-0"
            allow="autoplay; fullscreen"
            allowFullScreen
            title="Google Drive Video Player"
          />
          {showGdriveBanner && (
            <div className="px-3 py-1.5 bg-[#0E121B] border-t border-white/10 flex items-center justify-between gap-2 text-xs text-amber-300">
              <div className="flex items-center gap-2 min-w-0">
                <HardDrive className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Using Google Drive Preview fallback (direct stream unavailable for this file)</span>
              </div>
              <button
                type="button"
                onClick={() => setShowGdriveBanner(false)}
                className="p-1 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white shrink-0"
                aria-label="Close notice"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* HTML5 / HLS / Google Drive Stream / Local Video Element */}
      {playbackState.sourceType !== 'none' &&
        playbackState.sourceType !== 'youtube' &&
        !(playbackState.sourceType === 'gdrive' && gdriveFallbackPreview) && (
          <video
            ref={videoRef}
            className="w-full h-full object-contain bg-black"
            controls={canControl || playbackState.sourceType === 'local'}
            preload="auto"
            playsInline
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              const state = playbackStateRef.current;
              const target = computeTargetPosition(state, clockSync.getEstimatedServerNow());
              if (Math.abs(v.currentTime - target) > 1.0 && Number.isFinite(target)) {
                suppressSeek(650);
                v.currentTime = target;
              }
              if (state.isPlaying && v.paused) {
                suppressPlay(500);
                v.play().catch(() => {});
              }
            }}
            onPlay={() => {
              isBufferingRef.current = false;
              handleHtml5Play();
            }}
            onPlaying={() => {
              isBufferingRef.current = false;
            }}
            onCanPlay={() => {
              isBufferingRef.current = false;
              const v = videoRef.current;
              if (v && playbackStateRef.current.isPlaying && v.paused) {
                suppressPlay(500);
                v.play().catch(() => {});
              }
            }}
            onWaiting={() => {
              isBufferingRef.current = true;
            }}
            onPause={handleHtml5Pause}
            onSeeked={handleHtml5Seeked}
            onEnded={() => {
              onVideoEnded();
            }}
            onError={() => {
              if (playbackState.sourceType === 'url') {
                setMediaError('Could not play this video URL (CORS or unsupported format).');
              } else if (playbackState.sourceType === 'gdrive') {
                setGdriveFallbackPreview(true);
              }
            }}
          >
          {subtitleBlobUrl && (
            <track
              kind="subtitles"
              src={subtitleBlobUrl}
              srcLang="en"
              label={subtitleTrack?.name || 'Subtitles'}
              default
            />
          )}
          </video>
        )}

      {/* Dynamic Subtitle Font Size */}
      {subtitleBlobUrl && (
        <style>{`video::cue { font-size: ${subtitleSize === 'sm' ? '0.85rem' : subtitleSize === 'lg' ? '1.35rem' : '1.05rem'}; }`}</style>
      )}

      {/* Adaptive Peer Buffering Pill */}
      {bufferingPeerNames.length > 0 && (
        <div className="absolute top-3 right-3 z-20 px-2.5 py-1 rounded-full bg-amber-500/20 border border-amber-400/40 text-amber-200 text-[11px] font-medium backdrop-blur-md">
          {bufferingPeerNames[0]} {bufferingPeerNames.length > 1 ? `+${bufferingPeerNames.length - 1}` : ''} buffering…
        </div>
      )}

      {/* Audio Track Visualizer Overlay (when playing an audio file/URL outside collapsed Audio Mode) */}
      {!audioMode &&
        playbackState.sourceType !== 'none' &&
        playbackState.sourceType !== 'youtube' &&
        (isAudioTitleOrUrl(playbackState.sourceTitle) || isAudioTitleOrUrl(playbackState.sourceUrl)) && (() => {
          const dur = videoRef.current?.duration && Number.isFinite(videoRef.current.duration) ? videoRef.current.duration : 0;
          const cur = computeTargetPosition(playbackState, clockSync.getEstimatedServerNow());
          const fmtSec = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
          return (
            <div className="absolute inset-0 z-[5] bg-gradient-to-br from-[#0B1222] via-[#101B33] to-[#080C16] flex flex-col items-center justify-center p-4 sm:p-6 text-center">
              <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-[#00E5FF]/15 border border-[#00E5FF]/35 flex items-center justify-center mb-2">
                <Music className={`w-6 h-6 sm:w-7 sm:h-7 text-[#00E5FF] ${playbackState.isPlaying ? 'animate-pulse' : ''}`} />
              </div>
              <p className="text-xs sm:text-sm font-bold text-white max-w-md truncate px-2">
                {playbackState.sourceTitle}
              </p>
              <p className="text-[10px] text-slate-400 mt-0.5 font-mono">
                {fmtSec(cur)}{dur > 0 ? ` / ${fmtSec(dur)}` : ''}
              </p>
              {dur > 0 && (
                <input
                  type="range"
                  min={0}
                  max={Math.max(1, Math.floor(dur))}
                  value={Math.min(dur, Math.floor(cur))}
                  disabled={!canControl}
                  onChange={(e) => {
                    const nextPos = Number(e.target.value);
                    lastUserActionAtRef.current = Date.now();
                    if (videoRef.current) {
                      suppressSeek(650);
                      videoRef.current.currentTime = nextPos;
                    }
                    onPlaybackAction('seek', nextPos);
                  }}
                  className="w-full max-w-xs h-1 accent-[#00E5FF] mt-2"
                />
              )}
              <div className="flex items-center gap-2 mt-3">
                {(hasPrev || hasNext) && (
                  <button
                    type="button"
                    disabled={!canControl || !hasPrev}
                    onClick={() => onPrevTrack?.()}
                    className="p-2 rounded-xl bg-white/10 hover:bg-white/15 text-white disabled:opacity-35"
                    title="Previous Track"
                  >
                    <SkipBack className="w-4 h-4" />
                  </button>
                )}
                <button
                  type="button"
                  disabled={!canControl}
                  onClick={() => {
                    const nextPos = Math.max(0, cur - 10);
                    lastUserActionAtRef.current = Date.now();
                    if (videoRef.current) {
                      suppressSeek(650);
                      videoRef.current.currentTime = nextPos;
                    }
                    onPlaybackAction('seek', nextPos);
                  }}
                  className="p-2 rounded-xl bg-white/10 hover:bg-white/15 text-white disabled:opacity-35"
                  title="Back 10s"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={!canControl}
                  onClick={() => {
                    lastUserActionAtRef.current = Date.now();
                    const action = playbackState.isPlaying ? 'pause' : 'play';
                    if (videoRef.current) {
                      if (action === 'play') {
                        suppressPlay(500);
                        videoRef.current.play().catch(() => {});
                      } else {
                        suppressPause(500);
                        videoRef.current.pause();
                      }
                    }
                    onPlaybackAction(action, cur);
                  }}
                  className="p-2.5 rounded-xl bg-[#00E5FF] text-slate-950 font-bold disabled:opacity-35"
                  title={playbackState.isPlaying ? 'Pause' : 'Play'}
                >
                  {playbackState.isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  disabled={!canControl}
                  onClick={() => {
                    const nextPos = cur + 10;
                    lastUserActionAtRef.current = Date.now();
                    if (videoRef.current) {
                      suppressSeek(650);
                      videoRef.current.currentTime = nextPos;
                    }
                    onPlaybackAction('seek', nextPos);
                  }}
                  className="p-2 rounded-xl bg-white/10 hover:bg-white/15 text-white disabled:opacity-35"
                  title="Forward 10s"
                >
                  <RotateCw className="w-4 h-4" />
                </button>
                {(hasPrev || hasNext) && (
                  <button
                    type="button"
                    disabled={!canControl || !hasNext}
                    onClick={() => onNextTrack?.()}
                    className="p-2 rounded-xl bg-white/10 hover:bg-white/15 text-white disabled:opacity-35"
                    title="Next Track"
                  >
                    <SkipForward className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          );
        })()}

      {/* Local File Match Prompt for Peers */}
      {needsLocalFile && (
        <div className="absolute inset-0 bg-slate-950/90 backdrop-blur-md flex flex-col items-center justify-center p-6 text-center z-10">
          <FileVideo className="w-12 h-12 text-emerald-400 mb-3" />
          <h3 className="text-base font-semibold text-white mb-1">Local Media Sync Active</h3>
          <p className="text-sm text-slate-300 mb-1">
            Room is playing: <span className="font-mono text-emerald-300">{playbackState.sourceTitle}</span>
          </p>
          <p className="text-xs text-slate-400 mb-5 max-w-sm">
            Select or drop your matching local video or audio file to play in zero-upload sync.
          </p>
          <label className="cursor-pointer inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-medium text-sm transition-colors">
            <Upload className="w-4 h-4" />
            Choose Local Video / Audio
            <input
              type="file"
              accept="video/*,audio/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onLocalFileSelected(file);
              }}
            />
          </label>
        </div>
      )}

      {/* Top-left floating toolbar (hidden when full YouTube overlay is active; shown in mini-PiP) */}
      {playbackState.sourceType !== 'none' &&
        !(playbackState.sourceType === 'youtube' && !audioMode && !isInAppMiniPip) &&
        pipControlsVisible && (
        <div className="absolute top-3 left-3 flex items-center gap-1.5 z-20 transition-opacity duration-200">
          {canUsePip && (
            <button
              type="button"
              onClick={handleTogglePip}
              className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-medium flex items-center gap-1.5 backdrop-blur-md transition-colors ${
                isPipActive
                  ? 'bg-indigo-600/90 border-indigo-400/50 text-white'
                  : 'bg-black/65 hover:bg-black/85 border-white/15 text-slate-200'
              }`}
              title="Picture-in-Picture (P)"
            >
              <PictureInPicture2 className="w-3.5 h-3.5" />
              {isPipActive ? 'Exit PiP' : 'PiP'}
            </button>
          )}

          {isInAppMiniPip && (
            <button
              type="button"
              onClick={() => {
                revealPipControls();
                setPipSize((s) => (s === 'sm' ? 'md' : s === 'md' ? 'lg' : 'sm'));
              }}
              className="px-2 py-1.5 rounded-xl border bg-black/65 hover:bg-black/85 border-white/15 text-slate-200 text-[10px] font-mono backdrop-blur-md"
              title="Resize PiP window"
            >
              {pipSize.toUpperCase()}
            </button>
          )}

          {canControl && (hasPrev || hasNext) && (
            <>
              <button
                type="button"
                disabled={!hasPrev}
                onClick={() => {
                  revealPipControls();
                  onPrevTrack?.();
                }}
                className="px-2 py-1.5 rounded-xl border bg-black/65 hover:bg-black/85 border-white/15 text-slate-200 disabled:opacity-35 backdrop-blur-md"
                title="Previous Track"
              >
                <SkipBack className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={!hasNext}
                onClick={() => {
                  revealPipControls();
                  onNextTrack?.();
                }}
                className="px-2 py-1.5 rounded-xl border bg-black/65 hover:bg-black/85 border-white/15 text-slate-200 disabled:opacity-35 backdrop-blur-md"
                title="Next Track"
              >
                <SkipForward className="w-3.5 h-3.5" />
              </button>
            </>
          )}

          {playbackState.sourceType !== 'youtube' && (
            <label
              className={`cursor-pointer px-2.5 py-1.5 rounded-xl border text-[11px] font-medium flex items-center gap-1.5 backdrop-blur-md transition-colors ${
                subtitleTrack
                  ? 'bg-emerald-600/80 border-emerald-400/50 text-white'
                  : 'bg-black/65 hover:bg-black/85 border-white/15 text-slate-200'
              }`}
              title="Load .srt or .vtt subtitles for the room"
            >
              <Captions className="w-3.5 h-3.5" />
              {subtitleTrack ? 'CC On' : 'CC'}
              <input
                type="file"
                accept=".srt,.vtt"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    const text = await file.text();
                    setSubtitleOffsetSec(0);
                    onSubtitleSelected({ name: file.name, vttText: srtToVtt(text) });
                  }
                  e.target.value = '';
                }}
              />
            </label>
          )}

          {playbackState.sourceType !== 'youtube' && subtitleTrack && (
            <div className="flex items-center gap-1 px-1.5 py-1 rounded-xl border bg-black/70 border-white/15 text-[10px] font-mono text-slate-200 backdrop-blur-md">
              <button
                type="button"
                onClick={() => setSubtitleOffsetSec((v) => Math.max(-5, Number((v - 0.5).toFixed(1))))}
                className="px-1 hover:text-cyan-300"
                title="Delay subtitles -0.5s"
              >
                -0.5s
              </button>
              <span className="text-emerald-300">{subtitleOffsetSec >= 0 ? `+${subtitleOffsetSec}s` : `${subtitleOffsetSec}s`}</span>
              <button
                type="button"
                onClick={() => setSubtitleOffsetSec((v) => Math.min(5, Number((v + 0.5).toFixed(1))))}
                className="px-1 hover:text-cyan-300"
                title="Advance subtitles +0.5s"
              >
                +0.5s
              </button>
              <button
                type="button"
                onClick={() => setSubtitleSize((s) => (s === 'sm' ? 'md' : s === 'md' ? 'lg' : 'sm'))}
                className="ml-1 px-1 border-l border-white/15 hover:text-cyan-300"
                title="Subtitle font size"
              >
                {subtitleSize.toUpperCase()}
              </button>
            </div>
          )}

          {playbackState.sourceType === 'hls' && hlsLevels.length > 1 && (
            <select
              value={selectedHlsLevel}
              onChange={(e) => {
                const lvl = Number(e.target.value);
                setSelectedHlsLevel(lvl);
                if (hlsRef.current) hlsRef.current.currentLevel = lvl;
              }}
              className="px-2 py-1.5 rounded-xl border bg-black/75 border-white/15 text-[11px] font-mono text-slate-200 backdrop-blur-md outline-none"
              title="Stream quality"
            >
              <option value={-1}>Auto</option>
              {hlsLevels.map((l) => (
                <option key={l.index} value={l.index}>{l.label}</option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => setMuteReactions((v) => !v)}
            className={`px-2 py-1.5 rounded-xl border text-[11px] font-medium flex items-center gap-1 backdrop-blur-md transition-colors ${
              muteReactions
                ? 'bg-black/65 border-white/15 text-slate-500'
                : 'bg-black/65 hover:bg-black/85 border-white/15 text-amber-300'
            }`}
            title={muteReactions ? 'Show floating reactions' : 'Hide floating reactions'}
          >
            <Sparkles className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={handleToggleFullscreen}
            className="px-2 py-1.5 rounded-xl border bg-black/65 hover:bg-black/85 border-white/15 text-slate-200 backdrop-blur-md transition-colors"
            title="Fullscreen (F)"
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>

          {isFullscreen && (
            <button
              type="button"
              onClick={() => setShowFullscreenChat((v) => !v)}
              className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-medium flex items-center gap-1 backdrop-blur-md transition-colors ${
                showFullscreenChat
                  ? 'bg-indigo-600/90 border-indigo-400/50 text-white'
                  : 'bg-black/65 hover:bg-black/85 border-white/15 text-slate-200'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              Chat
            </button>
          )}
        </div>
      )}

      {/* Floating Theater Reactions */}
      {!muteReactions && floatingReactions.length > 0 && (
        <div className="pointer-events-none absolute bottom-14 right-4 flex flex-col items-end gap-1.5 z-20">
          {floatingReactions.map((r) => (
            <div
              key={r.id}
              className="px-2.5 py-1 rounded-full bg-black/65 backdrop-blur-md border border-white/10 text-sm flex items-center gap-1.5 animate-bounce shadow-lg"
            >
              <span>{r.emoji}</span>
              <span className="text-[10px] text-slate-300">{r.senderName}</span>
            </div>
          ))}
        </div>
      )}

      {/* Over-Screen Incoming Message Toasts (shown in Fullscreen, Focus, or when Chat tab is closed) */}
      {floatingChatToasts.length > 0 && (
        <div className="pointer-events-none absolute bottom-12 left-3 max-w-[78%] flex flex-col gap-1.5 z-30">
          {floatingChatToasts.map((t) => (
            <div
              key={t.id}
              className="px-3 py-1.5 rounded-xl bg-black/75 backdrop-blur-md border border-white/15 text-xs text-white shadow-xl"
            >
              <span className="font-semibold text-[#00E5FF]">{t.senderName}: </span>
              <span className="!text-white break-words" style={{ color: '#FFFFFF' }}>{t.text}</span>
            </div>
          ))}
        </div>
      )}

      {/* Fullscreen Translucent Chat Overlay */}
      {isFullscreen && showFullscreenChat && (
        <div className="absolute top-14 right-4 bottom-16 w-80 bg-black/75 backdrop-blur-xl border border-white/15 rounded-2xl flex flex-col overflow-hidden z-30 shadow-2xl">
          <div className="px-3 py-2 border-b border-white/10 text-xs font-semibold text-white">
            Encrypted Chat (Fullscreen)
          </div>
          <div className="flex-1 overflow-y-auto p-3 space-y-2 text-xs">
            {recentMessages.slice(-20).map((m) => (
              <div key={m.id} className="text-slate-200 break-words">
                {m.kind === 'system' ? (
                  <span className="text-slate-400 italic">{m.text}</span>
                ) : (
                  <>
                    <span className="font-semibold text-indigo-300">{m.senderName}: </span>
                    <span>{m.text}</span>
                  </>
                )}
              </div>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!fsChatDraft.trim()) return;
              onSendFullscreenChat(fsChatDraft.trim());
              setFsChatDraft('');
            }}
            className="p-2 border-t border-white/10 flex gap-1.5"
          >
            <input
              type="text"
              value={fsChatDraft}
              onChange={(e) => setFsChatDraft(e.target.value)}
              placeholder="Encrypted message…"
              className="flex-1 bg-white/10 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none"
            />
            <button
              type="submit"
              className="px-2.5 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-medium"
            >
              Send
            </button>
          </form>
        </div>
      )}

      {/* Error Banner */}
      {mediaError && (
        <div className="absolute bottom-14 left-4 right-4 bg-rose-950/90 border border-rose-500/40 text-rose-200 px-4 py-2.5 rounded-xl text-xs flex items-center gap-2 z-20">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{mediaError}</span>
        </div>
      )}

      {/* Host-only lock indicator */}
      {!canControl && playbackState.sourceType !== 'none' && (
        <div className="absolute top-3 right-3 px-2.5 py-1 rounded-full bg-black/70 border border-white/10 text-[11px] text-amber-300 flex items-center gap-1.5 pointer-events-none z-20">
          <Lock className="w-3 h-3" /> Host Controls Locked
        </div>
      )}
    </div>
  );
};
