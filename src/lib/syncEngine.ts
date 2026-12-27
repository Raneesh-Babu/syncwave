import type { PlaybackState } from '../../shared/protocol.ts';

export interface ClockSample {
  rttMs: number;
  offsetMs: number;
}

export class ClockSyncTracker {
  private samples: ClockSample[] = [];
  private readonly maxSamples = 7;

  addSample(t0: number, t1: number, serverTime: number): { rttMs: number; offsetMs: number } {
    const rttMs = Math.max(0, t1 - t0);
    const offsetMs = serverTime - (t0 + rttMs / 2);

    this.samples.push({ rttMs, offsetMs });
    if (this.samples.length > this.maxSamples) {
      this.samples.shift();
    }

    return { rttMs, offsetMs: this.getBestOffsetMs() };
  }

  /**
   * Uses the median of the lowest-RTT half of samples to reject network jitter spikes.
   */
  getBestOffsetMs(): number {
    if (this.samples.length === 0) return 0;
    const sortedByRtt = [...this.samples].sort((a, b) => a.rttMs - b.rttMs);
    const bestCount = Math.max(1, Math.ceil(sortedByRtt.length / 2));
    const bestOffsets = sortedByRtt
      .slice(0, bestCount)
      .map((s) => s.offsetMs)
      .sort((a, b) => a - b);

    const mid = Math.floor(bestOffsets.length / 2);
    return bestOffsets[mid];
  }

  getLatestRttMs(): number | null {
    if (this.samples.length === 0) return null;
    return Math.round(this.samples[this.samples.length - 1].rttMs);
  }

  getEstimatedServerNow(): number {
    return Date.now() + this.getBestOffsetMs();
  }
}

export function computeTargetPosition(state: PlaybackState, serverNowMs: number): number {
  if (!state.isPlaying) {
    return Math.max(0, state.basePosition);
  }
  const elapsedSec = Math.max(0, (serverNowMs - state.updatedAtServerTime) / 1000);
  return Math.max(0, state.basePosition + elapsedSec * state.playbackRate);
}

export type SyncCorrection =
  | { kind: 'none'; driftMs: number }
  | { kind: 'rate-nudge'; driftMs: number; rate: number }
  | { kind: 'hard-seek'; driftMs: number; seekTo: number };

/**
 * Decides whether to leave playback alone, gently nudge playbackRate, or hard-seek.
 * - |drift| <= 120ms: synced (no action, prevents audio/buffer jitter)
 * - 120ms < |drift| <= 2500ms (when playing & supported): smooth rate nudge (0.95x or 1.05x) — zero re-buffering
 * - |drift| > 2500ms: immediate hard seek
 */
export function evaluateSyncCorrection(
  localTimeSec: number,
  targetTimeSec: number,
  isPlaying: boolean,
  baseRate: number,
  supportsRateNudge: boolean,
): SyncCorrection {
  const driftSec = targetTimeSec - localTimeSec; // positive => local is behind target
  const absDriftSec = Math.abs(driftSec);
  const driftMs = Math.round(driftSec * 1000);

  if (!isPlaying) {
    if (absDriftSec > 0.35) {
      return { kind: 'hard-seek', driftMs, seekTo: targetTimeSec };
    }
    return { kind: 'none', driftMs };
  }

  if (absDriftSec <= 0.12) {
    return { kind: 'none', driftMs };
  }

  const hardSeekThreshold = 2.5;

  if (supportsRateNudge && absDriftSec <= hardSeekThreshold) {
    const nudge = driftSec > 0 ? 1.05 : 0.95;
    return { kind: 'rate-nudge', driftMs, rate: Number((baseRate * nudge).toFixed(3)) };
  }

  if (absDriftSec > hardSeekThreshold) {
    return { kind: 'hard-seek', driftMs, seekTo: targetTimeSec };
  }

  return { kind: 'none', driftMs };
}
