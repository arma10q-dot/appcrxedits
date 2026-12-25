import type { ClipKeyframe, ClipSegment, ColorSettings } from '../types';
import { clamp } from './timeMath';

export interface AnimatedTransform {
  zoom: number;
  cropOffsetX: number;
  cropOffsetY: number;
  brightness: number;
  contrast: number;
  saturation: number;
  clarity: number;
  vignette: number;
  sharpen: number;
}

export function sortKeyframes(kfs?: ClipKeyframe[]): ClipKeyframe[] {
  if (!kfs || kfs.length === 0) return [];
  return [...kfs].sort((a, b) => a.t - b.t);
}

export function getSegmentNormT(seg: ClipSegment | null | undefined, srcTime: number): number {
  if (!seg) return 0;
  const dur = Math.max(0.01, seg.end - seg.start);
  return clamp((srcTime - seg.start) / dur, 0, 1);
}

export function findNearbyKeyframe(
  seg: ClipSegment | null | undefined,
  normT: number,
  tolerance = 0.035
): ClipKeyframe | null {
  if (!seg?.keyframes || seg.keyframes.length === 0) return null;
  let best: ClipKeyframe | null = null;
  let bestDist = tolerance;
  for (const kf of seg.keyframes) {
    const d = Math.abs(kf.t - normT);
    if (d <= bestDist) {
      bestDist = d;
      best = kf;
    }
  }
  return best;
}

function lerp(a: number, b: number, s: number): number {
  return a + (b - a) * s;
}

function smoothstep(u: number): number {
  const c = clamp(u, 0, 1);
  return c * c * (3 - 2 * c);
}

/**
 * Evaluates smoothly interpolated zoom, pan, and color values at normalized time `normT` [0..1]
 * across a segment's keyframes. Returns null when the segment has no keyframes.
 */
export function evaluateKeyframes(
  seg: ClipSegment | null | undefined,
  normT: number
): AnimatedTransform | null {
  const sorted = sortKeyframes(seg?.keyframes);
  if (sorted.length === 0) return null;
  const t = clamp(normT, 0, 1);

  const pick = (k: ClipKeyframe): AnimatedTransform => ({
    zoom: clamp(Number.isFinite(k.zoom) ? k.zoom : 1, 1, 2),
    cropOffsetX: clamp(Number.isFinite(k.cropOffsetX) ? k.cropOffsetX : 0, -1, 1),
    cropOffsetY: clamp(Number.isFinite(k.cropOffsetY) ? k.cropOffsetY : 0, -1, 1),
    brightness: clamp(Number.isFinite(k.brightness) ? k.brightness : 0, -0.35, 0.35),
    contrast: clamp(Number.isFinite(k.contrast) ? k.contrast : 1, 0.6, 1.6),
    saturation: clamp(Number.isFinite(k.saturation) ? k.saturation : 1, 0, 1.8),
    clarity: clamp(Number.isFinite(k.clarity) ? k.clarity : 0, 0, 1),
    vignette: clamp(Number.isFinite(k.vignette) ? k.vignette : 0, 0, 1),
    sharpen: clamp(Number.isFinite(k.sharpen) ? k.sharpen : 0, 0, 1),
  });

  if (sorted.length === 1 || t <= sorted[0].t) return pick(sorted[0]);
  if (t >= sorted[sorted.length - 1].t) return pick(sorted[sorted.length - 1]);

  let idx = 0;
  for (let i = 0; i < sorted.length - 1; i++) {
    if (t >= sorted[i].t && t <= sorted[i + 1].t) {
      idx = i;
      break;
    }
  }
  const a = pick(sorted[idx]);
  const b = pick(sorted[idx + 1]);
  const span = Math.max(1e-5, sorted[idx + 1].t - sorted[idx].t);
  const s = smoothstep((t - sorted[idx].t) / span);

  return {
    zoom: lerp(a.zoom, b.zoom, s),
    cropOffsetX: lerp(a.cropOffsetX, b.cropOffsetX, s),
    cropOffsetY: lerp(a.cropOffsetY, b.cropOffsetY, s),
    brightness: lerp(a.brightness, b.brightness, s),
    contrast: lerp(a.contrast, b.contrast, s),
    saturation: lerp(a.saturation, b.saturation, s),
    clarity: lerp(a.clarity, b.clarity, s),
    vignette: lerp(a.vignette, b.vignette, s),
    sharpen: lerp(a.sharpen, b.sharpen, s),
  };
}

export function createKeyframeSnapshot(
  seg: ClipSegment,
  normT: number,
  color: ColorSettings
): ClipKeyframe {
  const existingEval = evaluateKeyframes(seg, normT);
  const t = Number(clamp(normT, 0, 1).toFixed(4));
  return {
    id: `kf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    t,
    zoom: existingEval ? Number(existingEval.zoom.toFixed(3)) : (seg.zoom ?? 1),
    cropOffsetX: existingEval
      ? Number(existingEval.cropOffsetX.toFixed(3))
      : (seg.cropOffsetX ?? 0),
    cropOffsetY: existingEval
      ? Number(existingEval.cropOffsetY.toFixed(3))
      : (seg.cropOffsetY ?? 0),
    brightness: existingEval ? Number(existingEval.brightness.toFixed(3)) : color.brightness,
    contrast: existingEval ? Number(existingEval.contrast.toFixed(3)) : color.contrast,
    saturation: existingEval ? Number(existingEval.saturation.toFixed(3)) : color.saturation,
    clarity: existingEval ? Number(existingEval.clarity.toFixed(3)) : (color.clarity ?? 0),
    vignette: existingEval ? Number(existingEval.vignette.toFixed(3)) : color.vignette,
    sharpen: existingEval ? Number(existingEval.sharpen.toFixed(3)) : color.sharpen,
  };
}

export function toggleKeyframeAt(
  seg: ClipSegment,
  normT: number,
  color: ColorSettings
): ClipKeyframe[] {
  const current = sortKeyframes(seg.keyframes);
  const hit = findNearbyKeyframe(seg, normT);
  if (hit) {
    return current.filter((k) => k.id !== hit.id);
  }
  const snap = createKeyframeSnapshot(seg, normT, color);
  return sortKeyframes([...current, snap]);
}

export function upsertKeyframePatch(
  seg: ClipSegment,
  normT: number,
  color: ColorSettings,
  patch: Partial<Omit<ClipKeyframe, 'id' | 't'>>
): ClipKeyframe[] {
  const current = sortKeyframes(seg.keyframes);
  const hit = findNearbyKeyframe(seg, normT);
  if (hit) {
    return current.map((k) => (k.id === hit.id ? { ...k, ...patch } : k));
  }
  const snap = createKeyframeSnapshot(seg, normT, color);
  return sortKeyframes([...current, { ...snap, ...patch }]);
}

export function buildAutoZoomKeyframes(color: ColorSettings, mode: 'in' | 'pulse'): ClipKeyframe[] {
  const base = {
    cropOffsetX: 0,
    cropOffsetY: 0,
    brightness: color.brightness,
    contrast: color.contrast,
    saturation: color.saturation,
    clarity: color.clarity ?? 0,
    vignette: color.vignette,
    sharpen: color.sharpen,
  };
  const now = Date.now();
  if (mode === 'pulse') {
    return [
      { id: `kf-${now}-a`, t: 0, zoom: 1.0, ...base },
      { id: `kf-${now}-b`, t: 0.45, zoom: 1.32, ...base, brightness: clamp(base.brightness + 0.08, -0.35, 0.35) },
      { id: `kf-${now}-c`, t: 1, zoom: 1.0, ...base },
    ];
  }
  return [
    { id: `kf-${now}-a`, t: 0, zoom: 1.0, ...base },
    { id: `kf-${now}-b`, t: 1, zoom: 1.28, ...base },
  ];
}
