import type {
  AspectSettings,
  ClipInfo,
  ClipSegment,
  ColorSettings,
  EngineMode,
  FlowQuality,
  TimeMap,
} from '../types';
import {
  applyPostFxInPlace,
  computeMotionFromRGBA,
  synthesizeFrame,
  type MotionField,
} from './opticalFlow';
import { computeAspectDimensions, drawFramedSource, seekVideo } from './mediaUtils';
import { computeImpactPulse, mapOutToSrc } from './timeMath';

export interface CachedSegmentFrames {
  segmentId: string;
  outStart: number;
  outEnd: number;
  fps: number;
  frames: HTMLCanvasElement[];
}

export interface BuildCacheOptions {
  clip: ClipInfo;
  segment: ClipSegment;
  timeMap: TimeMap;
  aspect: AspectSettings;
  color: ColorSettings;
  engine: EngineMode;
  flowQuality: FlowQuality;
  effectiveFps: number;
  impactMarkers: number[];
  signal: AbortSignal;
  onProgress: (percent: number) => void;
}

/**
 * Pre-renders a selected slow-motion segment into RAM canvas frames using
 * the upgraded 3-level hierarchical forward-backward optical flow engine.
 * Once built, playback runs at a rock-solid, zero-stutter 60 FPS!
 */
export async function buildSegmentPreviewCache(
  opts: BuildCacheOptions
): Promise<CachedSegmentFrames | null> {
  const {
    clip,
    segment,
    timeMap,
    aspect,
    color,
    engine,
    flowQuality,
    effectiveFps,
    impactMarkers,
    signal,
    onProgress,
  } = opts;

  const layout = timeMap.layouts.find((l) => l.segmentId === segment.id);
  if (!layout) return null;

  const outFps = 60;
  // Cap RAM cache cleanly at ~360 output frames (6s at 60fps) for snappy speed & low memory
  const rawTotal = Math.max(2, Math.round(layout.outDuration * outFps));
  const totalOutFrames = Math.min(360, rawTotal);
  const actualCacheFps = totalOutFrames / Math.max(0.05, layout.outDuration);

  // Preview resolution tuned for crispness + fast hierarchical optical flow
  const dims = computeAspectDimensions(clip.width, clip.height, aspect.mode, 'original', aspect.cropRect);
  const maxShort = 480;
  const shortSide = Math.min(dims.width, dims.height);
  const scale = shortSide > maxShort ? maxShort / shortSide : 1;
  const width = Math.max(64, Math.round((dims.width * scale) / 2) * 2);
  const height = Math.max(64, Math.round((dims.height * scale) / 2) * 2);

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  video.src = clip.url;

  try {
    await new Promise<void>((resolve, reject) => {
      video.addEventListener('loadeddata', () => resolve(), { once: true });
      video.addEventListener('error', () => reject(new Error('video error')), { once: true });
    });
  } catch {
    return null;
  }

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = width;
  srcCanvas.height = height;
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true })!;

  const maxSrcIdx = Math.max(0, Math.floor((clip.duration - 0.005) * effectiveFps));
  const srcFrameCache = new Map<number, Uint8ClampedArray>();
  const flowCache = new Map<string, MotionField>();
  const scratchBuf = new Uint8ClampedArray(width * height * 4);

  const getSrcFrame = async (idx: number, pulse: number): Promise<Uint8ClampedArray> => {
    const safeIdx = Math.max(0, Math.min(maxSrcIdx, idx));
    const useCache = pulse < 0.02;
    if (useCache && srcFrameCache.has(safeIdx)) {
      return srcFrameCache.get(safeIdx)!;
    }
    const t = Math.min(clip.duration - 0.004, safeIdx / effectiveFps);
    await seekVideo(video, t);
    drawFramedSource(
      srcCtx,
      video,
      video.videoWidth || clip.width,
      video.videoHeight || clip.height,
      width,
      height,
      aspect,
      pulse
    );
    const data = new Uint8ClampedArray(srcCtx.getImageData(0, 0, width, height).data);
    if (useCache) {
      srcFrameCache.set(safeIdx, data);
      if (srcFrameCache.size > 8) {
        const oldest = srcFrameCache.keys().next().value;
        if (oldest !== undefined) srcFrameCache.delete(oldest);
      }
    }
    return data;
  };

  const getFlow = (
    a: number,
    b: number,
    dataA: Uint8ClampedArray,
    dataB: Uint8ClampedArray
  ): MotionField => {
    const key = `${a}_${b}`;
    const existing = flowCache.get(key);
    if (existing) return existing;
    const field = computeMotionFromRGBA(dataA, dataB, width, height, flowQuality);
    flowCache.set(key, field);
    if (flowCache.size > 6) {
      const oldest = flowCache.keys().next().value;
      if (oldest !== undefined) flowCache.delete(oldest);
    }
    return field;
  };

  const hasFx =
    color.sharpen > 0.02 ||
    (color.clarity ?? 0) > 0.02 ||
    Math.abs(color.contrast - 1) > 0.01 ||
    Math.abs(color.brightness) > 0.005 ||
    Math.abs(color.saturation - 1) > 0.01 ||
    color.vignette > 0.02;

  const frames: HTMLCanvasElement[] = [];

  try {
    for (let f = 0; f < totalOutFrames; f++) {
      if (signal.aborted) return null;

      const outT = layout.outStart + f / actualCacheFps;
      const sample = mapOutToSrc(timeMap, outT);
      const exactSrc = sample.srcTime * effectiveFps;
      const idxA = Math.floor(exactSrc);
      const idxB = Math.min(maxSrcIdx, idxA + 1);
      const alpha = exactSrc - idxA;

      const pulse = computeImpactPulse(sample.srcTime, impactMarkers, color.impactPulse);

      const frameCanvas = document.createElement('canvas');
      frameCanvas.width = width;
      frameCanvas.height = height;
      const fCtx = frameCanvas.getContext('2d')!;
      const imgData = fCtx.createImageData(width, height);

      if (sample.speed < 0.99 && alpha > 0.02 && alpha < 0.98 && idxA !== idxB && engine !== 'exact') {
        const dataA = await getSrcFrame(idxA, pulse);
        const dataB = await getSrcFrame(idxB, pulse);
        const flow = engine === 'optical_flow' ? getFlow(idxA, idxB, dataA, dataB) : null;
        synthesizeFrame(
          dataA,
          dataB,
          width,
          height,
          alpha,
          engine,
          flow,
          imgData.data,
          color.motionBlur
        );
      } else {
        const chosen = alpha >= 0.5 && idxA !== idxB ? idxB : idxA;
        const data = await getSrcFrame(chosen, pulse);
        imgData.data.set(data);
      }

      if (hasFx || pulse > 0.005) {
        applyPostFxInPlace(imgData.data, width, height, color, pulse, scratchBuf);
      }
      fCtx.putImageData(imgData, 0, 0);
      frames.push(frameCanvas);

      if (f % 2 === 0 || f === totalOutFrames - 1) {
        onProgress(Math.round(((f + 1) / totalOutFrames) * 100));
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    return {
      segmentId: segment.id,
      outStart: layout.outStart,
      outEnd: layout.outEnd,
      fps: actualCacheFps,
      frames,
    };
  } finally {
    video.src = '';
    video.load();
  }
}
