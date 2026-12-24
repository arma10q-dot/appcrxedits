import type { ClipSegment, SegmentLayout, TimeMap, TimeMapSample, VelocityPoint } from '../types';

export const MIN_SPEED = 0.05;
export const MAX_SPEED = 4.0;

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.000';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 1000);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

export function formatShortTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0.0s';
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const mins = Math.floor(seconds / 60);
  const secs = (seconds % 60).toFixed(1);
  return `${mins}:${secs.padStart(4, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Smooth monotone-clamped cubic interpolation through velocity control points.
 * Always clamped inside [MIN_SPEED, MAX_SPEED].
 */
export function evaluateVelocityCurve(points: VelocityPoint[], tRaw: number): number {
  if (points.length === 0) return 1;
  const sorted = [...points].sort((a, b) => a.t - b.t);
  const t = clamp(tRaw, 0, 1);

  if (sorted.length === 1) return clamp(sorted[0].speed, MIN_SPEED, MAX_SPEED);
  if (t <= sorted[0].t) return clamp(sorted[0].speed, MIN_SPEED, MAX_SPEED);
  if (t >= sorted[sorted.length - 1].t) {
    return clamp(sorted[sorted.length - 1].speed, MIN_SPEED, MAX_SPEED);
  }

  let idx = 0;
  for (let i = 0; i < sorted.length - 1; i++) {
    if (t >= sorted[i].t && t <= sorted[i + 1].t) {
      idx = i;
      break;
    }
  }

  const p0 = sorted[Math.max(0, idx - 1)];
  const p1 = sorted[idx];
  const p2 = sorted[idx + 1];
  const p3 = sorted[Math.min(sorted.length - 1, idx + 2)];

  const span = Math.max(1e-6, p2.t - p1.t);
  const u = (t - p1.t) / span;

  const m1 = ((p2.speed - p0.speed) / Math.max(1e-6, p2.t - p0.t)) * span;
  const m2 = ((p3.speed - p1.speed) / Math.max(1e-6, p3.t - p1.t)) * span;

  const u2 = u * u;
  const u3 = u2 * u;

  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;

  const val = h00 * p1.speed + h10 * m1 * 0.55 + h01 * p2.speed + h11 * m2 * 0.55;
  return clamp(val, MIN_SPEED, MAX_SPEED);
}

/** Evaluates speed strictly inside a single clip segment. */
export function evaluateSegmentSpeed(seg: ClipSegment, normT: number): number {
  if (!seg.useCurve || seg.curvePoints.length === 0) {
    return clamp(seg.speed, MIN_SPEED, MAX_SPEED);
  }
  return evaluateVelocityCurve(seg.curvePoints, normT);
}

/**
 * Checks whether a segment is completely untouched (exact 1.0x constant speed).
 */
export function isSegmentNativeSpeed(seg: ClipSegment): boolean {
  if (!seg.useCurve) return Math.abs(seg.speed - 1.0) < 0.01;
  return seg.curvePoints.every((p) => Math.abs(p.speed - 1.0) < 0.01);
}

/**
 * Builds an exact ripple-packed timeline map across ONLY the remaining segments[].
 * Deleted clips are completely gone — remaining clips sit flush edge-to-edge.
 */
export function buildTimeMap(segments: ClipSegment[], samplesPerSecond = 120): TimeMap {
  if (segments.length === 0) {
    return {
      samples: [{ outTime: 0, srcTime: 0, segmentIndex: 0, segmentId: '', speed: 1 }],
      layouts: [],
      totalOutDuration: 0,
      totalActiveSrcDuration: 0,
    };
  }

  const samples: TimeMapSample[] = [];
  const layouts: SegmentLayout[] = [];
  let cumulativeOut = 0;
  let totalActiveSrcDuration = 0;

  segments.forEach((seg, segIdx) => {
    const segDur = Math.max(0.02, seg.end - seg.start);
    const outStart = cumulativeOut;
    const steps = seg.useCurve ? Math.max(16, Math.ceil(segDur * samplesPerSecond)) : 2;
    const dtSrc = segDur / steps;

    let minSpeedInSeg = seg.speed;
    for (let i = 0; i <= steps; i++) {
      const localSrc = seg.start + i * dtSrc;
      const normT = i / steps;
      const speed = evaluateSegmentSpeed(seg, normT);
      if (speed < minSpeedInSeg) minSpeedInSeg = speed;

      if (i > 0) {
        const prev = samples[samples.length - 1];
        const avgSpeed = Math.max(MIN_SPEED, (prev.speed + speed) * 0.5);
        cumulativeOut += dtSrc / avgSpeed;
      }

      samples.push({
        outTime: cumulativeOut,
        srcTime: localSrc,
        segmentIndex: segIdx,
        segmentId: seg.id,
        speed,
      });
    }

    const outEnd = cumulativeOut;
    layouts.push({
      segmentId: seg.id,
      segmentIndex: segIdx,
      outStart,
      outEnd,
      outDuration: Math.max(0.01, outEnd - outStart),
      srcStart: seg.start,
      srcEnd: seg.end,
      srcDuration: segDur,
      isSlowMo: minSpeedInSeg < 0.99,
    });
    totalActiveSrcDuration += segDur;
  });

  return {
    samples,
    layouts,
    totalOutDuration: cumulativeOut,
    totalActiveSrcDuration,
  };
}

/**
 * Binary-search mapping from ripple output timeline time -> exact source time + segment + speed.
 */
export function mapOutToSrc(timeMap: TimeMap, outTime: number): TimeMapSample {
  const { samples, totalOutDuration } = timeMap;
  if (samples.length === 0) {
    return { outTime: 0, srcTime: 0, segmentIndex: 0, segmentId: '', speed: 1 };
  }
  const t = clamp(outTime, 0, totalOutDuration);
  if (t <= samples[0].outTime) return samples[0];
  if (t >= samples[samples.length - 1].outTime) return samples[samples.length - 1];

  let lo = 0;
  let hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].outTime <= t) lo = mid;
    else hi = mid;
  }

  const a = samples[lo];
  const b = samples[hi];
  if (a.segmentIndex !== b.segmentIndex) return b;

  const span = Math.max(1e-6, b.outTime - a.outTime);
  const f = clamp((t - a.outTime) / span, 0, 1);
  return {
    outTime: t,
    srcTime: a.srcTime + (b.srcTime - a.srcTime) * f,
    segmentIndex: a.segmentIndex,
    segmentId: a.segmentId,
    speed: a.speed + (b.speed - a.speed) * f,
  };
}

/**
 * Maps a source timestamp to the output ripple timeline time if it belongs to a kept segment.
 */
export function mapSrcToOutInSegment(
  timeMap: TimeMap,
  segmentId: string,
  srcTime: number
): number | null {
  const layout = timeMap.layouts.find((l) => l.segmentId === segmentId);
  if (!layout) return null;
  const clampedSrc = clamp(srcTime, layout.srcStart, layout.srcEnd);
  const segSamples = timeMap.samples.filter((s) => s.segmentId === segmentId);
  if (segSamples.length === 0) return layout.outStart;

  for (let i = 0; i < segSamples.length - 1; i++) {
    const a = segSamples[i];
    const b = segSamples[i + 1];
    if (clampedSrc >= a.srcTime && clampedSrc <= b.srcTime) {
      const f = clamp((clampedSrc - a.srcTime) / Math.max(1e-6, b.srcTime - a.srcTime), 0, 1);
      return a.outTime + (b.outTime - a.outTime) * f;
    }
  }
  return segSamples[segSamples.length - 1].outTime;
}

/**
 * Computes a subtle dynamic zoom/impact pulse factor around user-placed headshot markers.
 */
export function computeImpactPulse(
  srcTime: number,
  markers: number[],
  strength: number
): number {
  if (strength <= 0.001 || markers.length === 0) return 0;
  let maxPulse = 0;
  for (const m of markers) {
    const dt = srcTime - m;
    if (dt >= -0.025 && dt <= 0.32) {
      const normalized = dt < 0 ? (dt + 0.025) / 0.025 : Math.exp(-dt * 10);
      if (normalized > maxPulse) maxPulse = normalized;
    }
  }
  return maxPulse * strength;
}
