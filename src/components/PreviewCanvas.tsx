import { useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  ChevronLeft,
  ChevronRight,
  Scissors,
  Crosshair,
  Volume2,
  VolumeX,
  Repeat,
  SplitSquareVertical,
  FolderOpen,
  Trash2,
  Loader2,
  Sparkles,
  Maximize2,
  Minimize2,
  Crop,
  RotateCcw,
  Check,
} from 'lucide-react';
import type {
  AspectRatioMode,
  AspectSettings,
  AudioTrackItem,
  BlendStyle,
  ClipInfo,
  ClipSegment,
  ColorSettings,
  CropRect,
  EngineMode,
  FlowQuality,
  LightEffect,
  OutputFpsOption,
  OverlayItem,
} from '../types';
import type { CachedSegmentFrames } from '../lib/segmentCache';
import {
  applyPostFxInPlace,
  computeMotionFromRGBA,
  synthesizeFrame,
  type MotionField,
} from '../lib/opticalFlow';
import { renderLightsToCanvas } from '../lib/lighting';
import { computeAspectDimensions, drawFramedSource, seekVideo } from '../lib/mediaUtils';
import {
  ASPECT_PRESETS,
  DEFAULT_CROP_RECT,
  computeCenteredCrop,
  isFullCrop,
  normalizeCropRect,
} from '../lib/presets';
import { computeImpactPulse, formatTimecode, isSegmentNativeSpeed } from '../lib/timeMath';
import { CropOverlay } from './CropOverlay';
import { LightGizmo } from './LightGizmo';

interface PreviewCanvasProps {
  clip: ClipInfo;
  srcTime: number;
  outTime: number;
  currentSpeed: number;
  currentSegment: ClipSegment | null;
  effectiveFps: number;
  outputFps?: OutputFpsOption;
  needsFpsBoost?: boolean;
  isPlaying: boolean;
  loopEnabled: boolean;
  muted: boolean;
  engine: EngineMode;
  blendStyle?: BlendStyle;
  flowQuality: FlowQuality;
  aspect: AspectSettings;
  color: ColorSettings;
  impactMarkers: number[];
  compareEnabled: boolean;
  canDeleteSegment: boolean;
  segmentCache: CachedSegmentFrames | null;
  previewVideoUrl?: string | null;
  previewOutStart?: number;
  isCachingSegment: boolean;
  cacheProgress: number;
  cacheLabel?: string;
  smoothableCount?: number;
  overlays?: OverlayItem[];
  selectedOverlayId?: string | null;
  audioTracks?: AudioTrackItem[];
  onSelectOverlay?: (id: string | null) => void;
  onUpdateOverlay?: (id: string, patch: Partial<OverlayItem>) => void;
  isCropping?: boolean;
  onToggleCropMode?: (open: boolean) => void;
  onChangeCrop?: (patch: { mode?: AspectRatioMode; cropRect?: CropRect }) => void;
  editingLightId?: string | null;
  onUpdateLight?: (lightId: string, patch: Partial<LightEffect>) => void;
  nearKeyframe?: boolean;
  hasKeyframes?: boolean;
  onToggleKeyframe?: () => void;
  onPreCacheSegment: () => void;
  onTogglePlay: () => void;
  onStepFrames: (delta: number) => void;
  onSplit: () => void;
  onDeleteSelected: () => void;
  onToggleImpact: () => void;
  onToggleLoop: () => void;
  onToggleMute: () => void;
  onToggleCompare: () => void;
  onReplaceClip: () => void;
}

export function PreviewCanvas({
  clip,
  srcTime,
  outTime,
  currentSpeed,
  currentSegment,
  effectiveFps,
  outputFps = 60,
  needsFpsBoost = false,
  isPlaying,
  loopEnabled,
  muted,
  engine,
  blendStyle = 'seda',
  flowQuality,
  aspect,
  color,
  impactMarkers,
  compareEnabled,
  canDeleteSegment,
  segmentCache,
  previewVideoUrl = null,
  previewOutStart = 0,
  isCachingSegment,
  cacheProgress,
  cacheLabel,
  smoothableCount = 1,
  overlays = [],
  selectedOverlayId = null,
  audioTracks = [],
  onSelectOverlay,
  onUpdateOverlay,
  isCropping = false,
  onToggleCropMode,
  onChangeCrop,
  editingLightId = null,
  onUpdateLight,
  nearKeyframe = false,
  hasKeyframes = false,
  onToggleKeyframe,
  onPreCacheSegment,
  onTogglePlay,
  onStepFrames,
  onSplit,
  onDeleteSelected,
  onToggleImpact,
  onToggleLoop,
  onToggleMute,
  onToggleCompare,
  onReplaceClip,
}: PreviewCanvasProps) {
  const sectionRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lightCanvasRef = useRef<HTMLCanvasElement>(null);
  const liveVideoRef = useRef<HTMLVideoElement | null>(null);
  const videoARef = useRef<HTMLVideoElement | null>(null);
  const videoBRef = useRef<HTMLVideoElement | null>(null);
  const overlayVideoRefs = useRef<Map<string, HTMLVideoElement>>(new Map());
  const audioRefs = useRef<Map<string, HTMLAudioElement>>(new Map());

  const frameCacheRef = useRef<Map<number, Uint8ClampedArray>>(new Map());
  const flowCacheRef = useRef<Map<string, MotionField>>(new Map());
  const workCanvasARef = useRef<HTMLCanvasElement | null>(null);
  const workCanvasBRef = useRef<HTMLCanvasElement | null>(null);
  const scratchBufRef = useRef<Uint8ClampedArray | null>(null);
  const outImgRef = useRef<ImageData | null>(null);
  const rawImgRef = useRef<ImageData | null>(null);
  const bufferSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const renderTokenRef = useRef(0);

  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 960, h: 520 });
  const [comparePos, setComparePos] = useState(0.5);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [draggingOverlay, setDraggingOverlay] = useState<{
    id: string;
    startClientX: number;
    startClientY: number;
    startX: number;
    startY: number;
  } | null>(null);

  const isNative = currentSegment ? isSegmentNativeSpeed(currentSegment) : true;
  const activeLights = color.lights ?? [];
  const lightsKey = activeLights
    .map(
      (l) =>
        `${l.id}:${l.preset}:${l.type}:${l.color}:${(l.intensity ?? 0).toFixed(2)}:${(l.radius ?? 0).toFixed(2)}:${(l.distance ?? 0).toFixed(2)}:${(l.ambient ?? 0).toFixed(2)}:${(l.brightness ?? 0).toFixed(2)}:${l.target}:${(l.x ?? 0).toFixed(3)}:${(l.y ?? 0).toFixed(3)}:${Math.round(l.angle ?? 0)}`
    )
    .join('|');
  const colorKey = `${color.preset}:${color.brightness.toFixed(3)}:${color.contrast.toFixed(3)}:${color.saturation.toFixed(3)}:${color.vignette.toFixed(3)}:${color.sharpen.toFixed(3)}:${(color.clarity ?? 0).toFixed(3)}:${(color.ultraDetail ?? 0).toFixed(3)}:${color.motionBlur.toFixed(3)}:${color.impactPulse.toFixed(3)}`;
  const aspectKey = `${aspect.mode}:${aspect.blurFill ? 1 : 0}:${aspect.zoom.toFixed(3)}:${aspect.cropOffsetX.toFixed(3)}:${aspect.cropOffsetY.toFixed(3)}:${aspect.cropRect?.x ?? 0}:${aspect.cropRect?.y ?? 0}:${aspect.cropRect?.w ?? 1}:${aspect.cropRect?.h ?? 1}`;
  const hasColorFx =
    color.sharpen > 0.02 ||
    (color.clarity ?? 0) > 0.02 ||
    (color.ultraDetail ?? 0) > 0.02 ||
    Math.abs(color.contrast - 1) > 0.01 ||
    Math.abs(color.brightness) > 0.005 ||
    Math.abs(color.saturation - 1) > 0.01 ||
    color.vignette > 0.02;

  const hasCustomCrop = !isFullCrop(aspect.cropRect);
  const activeCrop = normalizeCropRect(aspect.cropRect);
  const previewDims = computeAspectDimensions(
    clip.width,
    clip.height,
    aspect.mode,
    'original',
    aspect.cropRect
  );
  const croppedRatio = (clip.width * activeCrop.w) / Math.max(1, clip.height * activeCrop.h);
  const targetRatio = previewDims.width / Math.max(1, previewDims.height);
  const needsBlurCanvas =
    !isCropping &&
    aspect.mode !== 'original' &&
    aspect.mode !== 'free' &&
    aspect.blurFill &&
    Math.abs(croppedRatio - targetRatio) > 0.08;

  const hasServerPreview = Boolean(previewVideoUrl && !compareEnabled && !isCropping);
  const hasValidRamCache = Boolean(
    !hasServerPreview &&
      !isCropping &&
      segmentCache &&
      currentSegment &&
      segmentCache.segmentId === currentSegment.id &&
      segmentCache.frames.length > 0
  );

  // Use native GPU <video> playback for untouched 1.0x clips, interactive crop mode, AND server-rendered slow-mo MP4 previews!
  const useDirectVideo =
    hasServerPreview ||
    isCropping ||
    (isPlaying && isNative && !compareEnabled && !hasColorFx && !needsBlurCanvas);
  const directVideoSrc = hasServerPreview && previewVideoUrl ? previewVideoUrl : clip.url;

  // Create decoding elements once per clip
  useEffect(() => {
    const vA = document.createElement('video');
    vA.muted = true;
    vA.playsInline = true;
    vA.preload = 'metadata';
    vA.crossOrigin = 'anonymous';
    vA.src = clip.url;

    const vB = document.createElement('video');
    vB.muted = true;
    vB.playsInline = true;
    vB.preload = 'metadata';
    vB.crossOrigin = 'anonymous';
    vB.src = clip.url;

    videoARef.current = vA;
    videoBRef.current = vB;
    frameCacheRef.current.clear();
    flowCacheRef.current.clear();

    return () => {
      vA.src = '';
      vB.src = '';
      videoARef.current = null;
      videoBRef.current = null;
    };
  }, [clip.url]);

  useEffect(() => {
    frameCacheRef.current.clear();
    flowCacheRef.current.clear();
  }, [
    aspect.mode,
    aspect.blurFill,
    aspect.cropOffsetX,
    aspect.cropOffsetY,
    aspect.zoom,
    aspect.cropRect?.x,
    aspect.cropRect?.y,
    aspect.cropRect?.w,
    aspect.cropRect?.h,
  ]);

  // Measure the preview stage tightly so the video frame hugs its EXACT aspect ratio with ZERO black pillarbox bars
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    let rafId = 0;
    const measure = () => {
      try {
        const rect = el.getBoundingClientRect();
        const nextW = Math.round(rect.width);
        const nextH = Math.round(rect.height);
        if (nextW > 10 && nextH > 10) {
          setStageSize((prev) =>
            Math.abs(prev.w - nextW) < 2 && Math.abs(prev.h - nextH) < 2
              ? prev
              : { w: nextW, h: nextH }
          );
        }
      } catch {
        // ignore detached layout reads
      }
    };
    const scheduleMeasure = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(measure);
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(scheduleMeasure);
      ro.observe(el);
      return () => {
        if (rafId) cancelAnimationFrame(rafId);
        ro.disconnect();
      };
    }
    window.addEventListener('resize', scheduleMeasure);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', scheduleMeasure);
    };
  }, [isFullscreen, isCropping]);

  // Compute exact pixel dimensions hugging the cropped/selected aspect ratio inside stage padding
  const padX = isFullscreen ? 24 : 36;
  const padY = isCropping ? 84 : isFullscreen ? 24 : 36;
  const maxBoxW = Math.max(120, Math.min(isFullscreen ? 9999 : 1100, stageSize.w - padX));
  const maxBoxH = Math.max(120, stageSize.h - padY);
  const activeBoxRatio = isCropping
    ? Math.max(0.1, clip.width) / Math.max(1, clip.height)
    : Math.max(0.1, previewDims.width) / Math.max(1, previewDims.height);
  let fittedW = maxBoxW;
  let fittedH = fittedW / activeBoxRatio;
  if (fittedH > maxBoxH) {
    fittedH = maxBoxH;
    fittedW = fittedH * activeBoxRatio;
  }
  fittedW = Math.max(80, Math.round(fittedW));
  fittedH = Math.max(80, Math.round(fittedH));

  // Render live lighting overlay canvas ONLY when light settings or fitted dimensions actually change!
  useEffect(() => {
    const lc = lightCanvasRef.current;
    if (!lc || hasServerPreview || isCropping || activeLights.length === 0) return;
    try {
      renderLightsToCanvas(lc, fittedW, fittedH, activeLights);
    } catch {
      // ignore transient canvas allocation error
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lightsKey, fittedW, fittedH, hasServerPreview, isCropping]);

  const activeGizmoLight =
    editingLightId && !isCropping && !isFullscreen
      ? activeLights.find((l) => l.id === editingLightId) ?? null
      : null;

  const safeSeek = (media: HTMLMediaElement, targetTime: number, threshold: number) => {
    if (!Number.isFinite(targetTime) || targetTime < 0 || media.readyState < 1) return;
    const maxDur = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : targetTime;
    const clamped = Math.max(0, Math.min(maxDur, targetTime));
    if (Math.abs(media.currentTime - clamped) > threshold) {
      try {
        media.currentTime = clamped;
      } catch {
        // ignore InvalidStateError while media is still loading
      }
    }
  };

  // Sync hardware-accelerated live <video> for native playback or server-rendered slow-mo MP4
  useEffect(() => {
    const vid = liveVideoRef.current;
    if (!vid) return;

    const targetTime = hasServerPreview ? Math.max(0, outTime - previewOutStart) : srcTime;
    vid.muted = hasServerPreview ? true : muted;

    if (!useDirectVideo) {
      if (!vid.paused) vid.pause();
      safeSeek(vid, targetTime, 0.04);
      return;
    }

    if (!isPlaying) {
      if (!vid.paused) vid.pause();
      safeSeek(vid, targetTime, 0.02);
      return;
    }

    vid.playbackRate = 1.0;
    safeSeek(vid, targetTime, 0.22);
    if (vid.paused && vid.readyState >= 2) {
      vid.play().catch(() => {});
    }
  }, [useDirectVideo, hasServerPreview, isPlaying, srcTime, outTime, previewOutStart, muted]);

  // Sync video overlays (even when dragged outside the frame, their audio keeps playing!)
  useEffect(() => {
    for (const ov of overlays) {
      const vid = overlayVideoRefs.current.get(ov.id);
      if (!vid) continue;
      const dur = Math.max(0.05, ov.srcEnd - ov.srcStart);
      const active = outTime >= ov.timelineStart && outTime < ov.timelineStart + dur;
      vid.muted = muted || ov.muted;
      vid.volume = Math.max(0, Math.min(1, Number.isFinite(ov.volume) ? ov.volume : 1));

      if (!active) {
        if (!vid.paused) vid.pause();
        continue;
      }

      const targetTime = ov.srcStart + Math.max(0, outTime - ov.timelineStart);
      if (!isPlaying) {
        if (!vid.paused) vid.pause();
        safeSeek(vid, targetTime, 0.04);
      } else {
        safeSeek(vid, targetTime, 0.22);
        if (vid.paused && vid.readyState >= 2) {
          vid.play().catch(() => {});
        }
      }
    }
  }, [overlays, outTime, isPlaying, muted]);

  // Sync extra audio tracks
  useEffect(() => {
    for (const tr of audioTracks) {
      const aud = audioRefs.current.get(tr.id);
      if (!aud) continue;
      const dur = Math.max(0.05, tr.srcEnd - tr.srcStart);
      const active = outTime >= tr.timelineStart && outTime < tr.timelineStart + dur;
      aud.muted = muted || tr.muted;
      aud.volume = Math.max(0, Math.min(1, Number.isFinite(tr.volume) ? tr.volume : 1));

      if (!active) {
        if (!aud.paused) aud.pause();
        continue;
      }

      const targetTime = tr.srcStart + Math.max(0, outTime - tr.timelineStart);
      if (!isPlaying) {
        if (!aud.paused) aud.pause();
        safeSeek(aud, targetTime, 0.05);
      } else {
        safeSeek(aud, targetTime, 0.22);
        if (aud.paused && aud.readyState >= 2) {
          aud.play().catch(() => {});
        }
      }
    }
  }, [audioTracks, outTime, isPlaying, muted]);

  // Handle overlay free dragging (intentionally NOT clamped so user can drag video off-frame while keeping audio!)
  useEffect(() => {
    if (!draggingOverlay || !onUpdateOverlay) return;
    const onMove = (e: PointerEvent) => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const dx = (e.clientX - draggingOverlay.startClientX) / Math.max(1, rect.width);
      const dy = (e.clientY - draggingOverlay.startClientY) / Math.max(1, rect.height);
      const nextX = Math.max(-2.2, Math.min(3.2, draggingOverlay.startX + dx));
      const nextY = Math.max(-2.2, Math.min(3.2, draggingOverlay.startY + dy));
      onUpdateOverlay(draggingOverlay.id, {
        x: Number(nextX.toFixed(3)),
        y: Number(nextY.toFixed(3)),
      });
    };
    const onUp = () => setDraggingOverlay(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [draggingOverlay, onUpdateOverlay]);

  // Track native Fullscreen changes and Escape key fallback
  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement && isFullscreen) {
        setIsFullscreen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullscreen) {
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        }
        setIsFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      window.removeEventListener('keydown', onKey);
    };
  }, [isFullscreen]);

  const toggleFullscreen = () => {
    if (!isFullscreen) {
      setIsFullscreen(true);
      const el = sectionRef.current;
      if (el && typeof el.requestFullscreen === 'function') {
        el.requestFullscreen().catch(() => {
          // Iframe may block Fullscreen API — CSS fixed overlay fallback stays active!
        });
      }
    } else {
      if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        document.exitFullscreen().catch(() => {});
      }
      setIsFullscreen(false);
    }
  };

  // Instant 60 FPS canvas draw from RAM pre-cache OR exact scrubbing / optical flow
  useEffect(() => {
    if (useDirectVideo) return;

    const canvas = canvasRef.current;
    if (!canvas) return;

    // FAST PATH 1: Pre-cached hierarchical optical flow frames -> locked 60 FPS zero lag!
    if (hasValidRamCache && segmentCache && !compareEnabled) {
      const localOut = Math.max(0, outTime - segmentCache.outStart);
      const frameIdx = Math.max(
        0,
        Math.min(segmentCache.frames.length - 1, Math.round(localOut * segmentCache.fps))
      );
      const cached = segmentCache.frames[frameIdx];
      if (cached) {
        if (canvas.width !== cached.width || canvas.height !== cached.height) {
          canvas.width = cached.width;
          canvas.height = cached.height;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(cached, 0, 0);
        }
        return;
      }
    }

    const vA = videoARef.current;
    const vB = videoBRef.current;
    if (!vA || !vB) return;

    const token = ++renderTokenRef.current;

    const dims = computeAspectDimensions(clip.width, clip.height, aspect.mode, 'original', aspect.cropRect);
    const maxShort = isPlaying ? 380 : 540;
    const shortSide = Math.min(dims.width, dims.height);
    const scale = shortSide > maxShort ? maxShort / shortSide : 1;
    const w = Math.max(64, Math.round((dims.width * scale) / 2) * 2);
    const h = Math.max(64, Math.round((dims.height * scale) / 2) * 2);

    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    if (bufferSizeRef.current.w !== w || bufferSizeRef.current.h !== h) {
      bufferSizeRef.current = { w, h };
      frameCacheRef.current.clear();
      flowCacheRef.current.clear();

      const wcA = document.createElement('canvas');
      wcA.width = w;
      wcA.height = h;
      workCanvasARef.current = wcA;

      const wcB = document.createElement('canvas');
      wcB.width = w;
      wcB.height = h;
      workCanvasBRef.current = wcB;

      scratchBufRef.current = new Uint8ClampedArray(w * h * 4);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        outImgRef.current = ctx.createImageData(w, h);
        rawImgRef.current = ctx.createImageData(w, h);
      }
    }

    const ctx = canvas.getContext('2d');
    const wcA = workCanvasARef.current;
    const wcB = workCanvasBRef.current;
    const outImg = outImgRef.current;
    const rawImg = rawImgRef.current;
    if (!ctx || !wcA || !wcB || !outImg || !rawImg) return;

    const ctxA = wcA.getContext('2d', { willReadFrequently: true });
    const ctxB = wcB.getContext('2d', { willReadFrequently: true });
    if (!ctxA || !ctxB) return;

    const pulse = computeImpactPulse(srcTime, impactMarkers, color.impactPulse);
    const exactFrame = srcTime * effectiveFps;
    const maxIdx = Math.max(0, Math.floor((clip.duration - 0.005) * effectiveFps));
    const idxA = Math.max(0, Math.min(maxIdx, Math.floor(exactFrame)));
    const idxB = Math.min(maxIdx, idxA + 1);
    const alpha = Math.max(0, Math.min(1, exactFrame - idxA));

    const run = async () => {
      if (vA.readyState < 2) {
        await new Promise<void>((resolve) => {
          vA.addEventListener('loadeddata', () => resolve(), { once: true });
          setTimeout(resolve, 600);
        });
      }
      if (token !== renderTokenRef.current) return;

      const fetchFrame = async (
        idx: number,
        video: HTMLVideoElement,
        workCtx: CanvasRenderingContext2D
      ): Promise<Uint8ClampedArray> => {
        const useCache = pulse < 0.02;
        if (useCache && frameCacheRef.current.has(idx)) {
          return frameCacheRef.current.get(idx)!;
        }
        const t = Math.min(clip.duration - 0.004, idx / effectiveFps);
        await seekVideo(video, t);
        drawFramedSource(
          workCtx,
          video,
          video.videoWidth || clip.width,
          video.videoHeight || clip.height,
          w,
          h,
          aspect,
          pulse
        );
        const buf = new Uint8ClampedArray(workCtx.getImageData(0, 0, w, h).data);
        if (useCache) {
          frameCacheRef.current.set(idx, buf);
          if (frameCacheRef.current.size > 24) {
            const oldest = frameCacheRef.current.keys().next().value;
            if (oldest !== undefined) frameCacheRef.current.delete(oldest);
          }
        }
        return buf;
      };

      const shouldInterpolate =
        !isNative && alpha > 0.02 && alpha < 0.98 && idxA !== idxB;

      // Exact native frame path (zero blur, untouched!)
      if (!shouldInterpolate || (engine === 'exact' && !compareEnabled)) {
        const data = await fetchFrame(alpha >= 0.5 && idxA !== idxB ? idxB : idxA, vA, ctxA);
        if (token !== renderTokenRef.current) return;
        outImg.data.set(data);
        if (hasColorFx || pulse > 0.005) {
          applyPostFxInPlace(outImg.data, w, h, color, pulse, scratchBufRef.current);
        }
        ctx.putImageData(outImg, 0, 0);
        return;
      }

      const [dataA, dataB] = await Promise.all([
        fetchFrame(idxA, vA, ctxA),
        fetchFrame(idxB, vB, ctxB),
      ]);
      if (token !== renderTokenRef.current) return;

      let flow: MotionField | null = null;
      if (engine === 'optical_flow') {
        const flowKey = `${idxA}_${idxB}_${flowQuality}`;
        flow = flowCacheRef.current.get(flowKey) ?? null;
        if (!flow) {
          // Use fast pyramid while live-dragging uncached frames; full quality when paused or pre-cached
          const liveQ: FlowQuality = isPlaying ? 'fast' : flowQuality;
          flow = computeMotionFromRGBA(dataA, dataB, w, h, liveQ);
          flowCacheRef.current.set(flowKey, flow);
          if (flowCacheRef.current.size > 16) {
            const oldest = flowCacheRef.current.keys().next().value;
            if (oldest !== undefined) flowCacheRef.current.delete(oldest);
          }
        }
      }

      synthesizeFrame(
        dataA,
        dataB,
        w,
        h,
        alpha,
        engine,
        flow,
        outImg.data,
        color.motionBlur
      );

      if (hasColorFx || pulse > 0.005) {
        applyPostFxInPlace(outImg.data, w, h, color, pulse, scratchBufRef.current);
      }

      if (compareEnabled) {
        const splitX = Math.round(w * comparePos);
        rawImg.data.set(alpha < 0.5 ? dataA : dataB);
        ctx.putImageData(rawImg, 0, 0);
        ctx.save();
        ctx.beginPath();
        ctx.rect(splitX, 0, w - splitX, h);
        ctx.clip();
        ctx.putImageData(outImg, 0, 0);
        ctx.restore();
      } else {
        ctx.putImageData(outImg, 0, 0);
      }
    };

    void run().catch(() => {
      // Prevent unhandled promise rejections during rapid scrubbing or clip switches
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    useDirectVideo,
    hasValidRamCache,
    segmentCache,
    clip.url,
    clip.width,
    clip.height,
    clip.duration,
    srcTime,
    outTime,
    effectiveFps,
    engine,
    flowQuality,
    aspectKey,
    colorKey,
    hasColorFx,
    impactMarkers,
    compareEnabled,
    comparePos,
    isPlaying,
    isNative,
  ]);

  const handleSplitPointer = (clientX: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setComparePos(Math.max(0.05, Math.min(0.95, (clientX - rect.left) / Math.max(1, rect.width))));
  };

  useEffect(() => {
    if (!draggingSplit) return;
    const move = (e: PointerEvent) => handleSplitPointer(e.clientX);
    const up = () => setDraggingSplit(false);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, [draggingSplit]);

  const currentFrameIdx = Math.floor(srcTime * effectiveFps);
  const totalClipFrames = Math.max(1, Math.floor(clip.duration * effectiveFps));
  const nearImpact = impactMarkers.some((m) => Math.abs(m - srcTime) < 0.035);
  const previewFps = Math.min(outputFps, 120);
  const needsSmoothCache =
    (!isNative || needsFpsBoost) && !hasServerPreview && !hasValidRamCache && currentSegment !== null;

  return (
    <section
      ref={sectionRef}
      className={
        isFullscreen
          ? 'fixed inset-0 z-50 flex flex-col bg-[#050608]'
          : 'flex flex-col flex-1 min-h-0 bg-[#090B0E]'
      }
    >
      {/* Hidden extra audio elements */}
      {audioTracks.map((tr) => (
        <audio
          key={tr.id}
          ref={(el) => {
            if (el) audioRefs.current.set(tr.id, el);
            else audioRefs.current.delete(tr.id);
          }}
          src={tr.url}
          preload="auto"
          className="hidden"
        />
      ))}

      {/* Clean top info bar */}
      <div className="h-10 shrink-0 px-4 border-b border-[#1A202A] bg-[#090B0E] flex items-center justify-between gap-4">
        <div className="flex items-center gap-2 text-xs text-[#94A3B8] min-w-0">
          <span className="text-[#E2E8F0] font-medium truncate max-w-[260px]">{clip.name}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums whitespace-nowrap">
            {needsFpsBoost ? `${effectiveFps} → ${outputFps} FPS` : `${effectiveFps} FPS`}
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums whitespace-nowrap">
            {clip.width}×{clip.height}
          </span>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {needsSmoothCache && (
            <button
              type="button"
              onClick={onPreCacheSegment}
              disabled={isCachingSegment}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md bg-[#F43F2C]/15 text-[#FF8575] hover:bg-[#F43F2C]/25 transition-colors cursor-pointer disabled:opacity-70 whitespace-nowrap"
            >
              {isCachingSegment ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  <span className="tabular-nums">
                    {cacheLabel ? `${cacheLabel} ${cacheProgress}%` : `Suavizando ${cacheProgress}%`}
                  </span>
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {smoothableCount > 1
                      ? `Suavizar todos (${smoothableCount} · ${previewFps} FPS)`
                      : isNative
                        ? `Subir FPS (${outputFps === 240 ? '120 vista · 240 exp' : `${previewFps} FPS`})`
                        : `Suavizar clip (${outputFps === 240 ? '120 vista · 240 exp' : `${previewFps} FPS`})`}
                  </span>
                </>
              )}
            </button>
          )}

          {(!isNative || needsFpsBoost) && (hasServerPreview || hasValidRamCache) && (
            <span className="text-xs font-medium text-[#22C55E] whitespace-nowrap">
              Vista fluida lista ({previewFps} FPS)
            </span>
          )}

          {!isFullscreen && (
            <button
              type="button"
              onClick={onReplaceClip}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#94A3B8] hover:text-[#F1F5F9] transition-colors whitespace-nowrap cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Cambiar clip</span>
            </button>
          )}

          <button
            type="button"
            onClick={toggleFullscreen}
            title={isFullscreen ? 'Salir de pantalla completa (Esc)' : 'Ver en pantalla completa'}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#CBD5E1] hover:text-white transition-colors whitespace-nowrap cursor-pointer"
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Salir</span>
              </>
            ) : (
              <>
                <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Expandir</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Main viewport stage */}
      <div
        ref={stageRef}
        className="flex-1 min-h-[260px] flex flex-col items-center justify-center gap-3 p-4 lg:p-5 overflow-hidden"
      >
        <div
          ref={containerRef}
          onClick={() => onSelectOverlay?.(null)}
          className={`group relative shrink-0 flex items-center justify-center rounded-lg border border-[#232A35] bg-[#050608] select-none ${
            isCropping ? '' : 'overflow-hidden'
          }`}
          style={{
            width: `${fittedW}px`,
            height: `${fittedH}px`,
          }}
        >
          {/* Hardware-accelerated native video for silky 1.0x original playback, interactive crop mode, AND ffmpeg slow-mo MP4 preview */}
          <video
            ref={liveVideoRef}
            src={directVideoSrc}
            playsInline
            muted={hasServerPreview ? true : muted}
            onClick={isCropping ? undefined : onTogglePlay}
            style={
              !hasServerPreview && !isCropping && hasCustomCrop
                ? {
                    position: 'absolute',
                    width: `${(100 / activeCrop.w).toFixed(4)}%`,
                    height: `${(100 / activeCrop.h).toFixed(4)}%`,
                    left: `${((-activeCrop.x / activeCrop.w) * 100).toFixed(4)}%`,
                    top: `${((-activeCrop.y / activeCrop.h) * 100).toFixed(4)}%`,
                    maxWidth: 'none',
                    maxHeight: 'none',
                    objectFit: 'fill',
                    transform:
                      aspect.zoom > 1.01
                        ? `translate(${-aspect.cropOffsetX * (aspect.zoom - 1) * 50}%, ${-aspect.cropOffsetY * (aspect.zoom - 1) * 50}%) scale(${aspect.zoom})`
                        : undefined,
                    transformOrigin: 'center center',
                  }
                : !hasServerPreview && !isCropping && aspect.zoom > 1.01
                  ? {
                      transform: `translate(${-aspect.cropOffsetX * (aspect.zoom - 1) * 50}%, ${-aspect.cropOffsetY * (aspect.zoom - 1) * 50}%) scale(${aspect.zoom})`,
                      transformOrigin: 'center center',
                    }
                  : undefined
            }
            className={`${isCropping ? 'w-full h-full object-fill rounded-lg' : 'w-full h-full object-cover cursor-pointer'} ${
              useDirectVideo ? 'block' : 'hidden'
            }`}
          />

          {/* Processed canvas for optical-flow slow-mo, scrubbing, and A/B compare */}
          <canvas
            ref={canvasRef}
            onClick={onTogglePlay}
            className={`w-full h-full object-cover cursor-pointer ${
              useDirectVideo ? 'hidden' : 'block'
            }`}
          />

          {/* Live lighting overlay canvas (matches FFmpeg RGB screen blend in exported MP4!) */}
          {!hasServerPreview && !isCropping && activeLights.length > 0 && (
            <canvas
              ref={lightCanvasRef}
              className="pointer-events-none absolute inset-0 w-full h-full z-[5]"
              style={{ mixBlendMode: 'screen' }}
            />
          )}

          {/* Interactive visual crop box (corner circles + edge pills + center dashed crosshairs) */}
          {isCropping && onChangeCrop && (
            <CropOverlay
              crop={activeCrop}
              mode={aspect.mode}
              srcWidth={clip.width}
              srcHeight={clip.height}
              onChange={(nextRect) => onChangeCrop({ cropRect: nextRect })}
            />
          )}

          {/* Interactive on-canvas Light Gizmo (yellow circle + dashed directional arrow) */}
          {activeGizmoLight && onUpdateLight && (
            <LightGizmo
              light={activeGizmoLight}
              containerW={fittedW}
              containerH={fittedH}
              onChange={(patch) => onUpdateLight(activeGizmoLight.id, patch)}
            />
          )}

          {/* Draggable Video Overlays (hidden while cropping so handles stay uncluttered) */}
          {!isCropping && overlays.map((ov) => {
            const dur = Math.max(0.05, ov.srcEnd - ov.srcStart);
            const active = outTime >= ov.timelineStart && outTime < ov.timelineStart + dur;
            const isSel = selectedOverlayId === ov.id;
            return (
              <div
                key={ov.id}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onSelectOverlay?.(ov.id);
                  if (onUpdateOverlay && !isFullscreen) {
                    setDraggingOverlay({
                      id: ov.id,
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      startX: ov.x,
                      startY: ov.y,
                    });
                  }
                }}
                onClick={(e) => e.stopPropagation()}
                style={{
                  left: `${ov.x * 100}%`,
                  top: `${ov.y * 100}%`,
                  width: `${ov.scale * 100}%`,
                  transform: 'translate(-50%, -50%)',
                  opacity: active ? ov.opacity : 0,
                  pointerEvents: active ? 'auto' : 'none',
                }}
                title={isFullscreen ? ov.name : `${ov.name} — arrastra (si lo sacas del cuadro sigue su audio)`}
                className={`absolute z-10 cursor-move rounded overflow-hidden ${
                  isSel && active && !isFullscreen
                    ? 'ring-2 ring-[#22D3EE] shadow-lg'
                    : ''
                }`}
              >
                <video
                  ref={(el) => {
                    if (el) overlayVideoRefs.current.set(ov.id, el);
                    else overlayVideoRefs.current.delete(ov.id);
                  }}
                  src={ov.url}
                  playsInline
                  preload="auto"
                  className="w-full h-auto block pointer-events-none"
                />
              </div>
            );
          })}

          {/* Corner fullscreen expand button */}
          {!isCropping && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggleFullscreen();
              }}
              title={isFullscreen ? 'Salir de pantalla completa (Esc)' : 'Expandir vista previa'}
              className="opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity absolute bottom-3 right-3 z-20 w-8 h-8 rounded-md bg-black/65 hover:bg-black/85 text-white flex items-center justify-center cursor-pointer"
            >
              {isFullscreen ? (
                <Minimize2 className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Maximize2 className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
          )}

          {compareEnabled && !useDirectVideo && (
            <>
              <div
                className="absolute inset-y-0 w-[2px] bg-white cursor-ew-resize z-20"
                style={{ left: `${comparePos * 100}%`, transform: 'translateX(-50%)' }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setDraggingSplit(true);
                }}
              >
                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-white text-[#090B0E] flex items-center justify-center shadow-lg">
                  <SplitSquareVertical className="w-3.5 h-3.5 rotate-90" aria-hidden="true" />
                </div>
              </div>
              <span className="pointer-events-none absolute top-3 left-3 text-[11px] font-medium text-white bg-black/65 px-2 py-0.5 rounded z-20">
                Sin interpolación
              </span>
              <span className="pointer-events-none absolute top-3 right-3 text-[11px] font-medium text-white bg-black/65 px-2 py-0.5 rounded z-20">
                {engine === 'optical_flow'
                  ? 'Flujo óptico'
                  : engine === 'frame_blend'
                    ? `Mezcla · ${blendStyle === 'seda' ? 'Seda' : blendStyle === 'nitida' ? 'Nítida' : 'Cine'}`
                    : 'Original'}
              </span>
            </>
          )}

          {nearImpact && !compareEnabled && (
            <span className="pointer-events-none absolute top-3 right-3 text-[11px] font-semibold text-white bg-[#F43F2C]/90 px-2 py-0.5 rounded z-20">
              Impacto marcado
            </span>
          )}
        </div>

        {/* Interactive crop ratio preset bar */}
        {isCropping && onChangeCrop && (
          <div className="shrink-0 w-full max-w-[920px] flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg border border-[#2A3342] bg-[#10141A]/95 overflow-x-auto">
            <div className="flex items-center gap-1 shrink-0">
              {ASPECT_PRESETS.map((p) => {
                const active = aspect.mode === p.value;
                return (
                  <button
                    key={p.value}
                    type="button"
                    onClick={() => {
                      if (p.value === 'free') {
                        onChangeCrop({ mode: 'free', cropRect: activeCrop });
                      } else if (p.value === 'original') {
                        onChangeCrop({ mode: 'original', cropRect: { ...DEFAULT_CROP_RECT } });
                      } else {
                        onChangeCrop({
                          mode: p.value,
                          cropRect: computeCenteredCrop(clip.width, clip.height, p.value),
                        });
                      }
                    }}
                    className={`px-2.5 py-1 rounded text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                      active
                        ? 'bg-[#F43F2C] text-white'
                        : 'text-[#CBD5E1] hover:text-white hover:bg-[#1D2531]'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-2 shrink-0 pl-2 border-l border-[#232A35]">
              <span className="font-mono text-[11px] text-[#94A3B8] tabular-nums hidden sm:inline">
                {previewDims.width}×{previewDims.height}
              </span>
              <button
                type="button"
                onClick={() =>
                  onChangeCrop({ mode: 'original', cropRect: { ...DEFAULT_CROP_RECT } })
                }
                title="Restablecer recorte"
                className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] text-[#CBD5E1] hover:text-white hover:bg-[#1D2531] cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                <span>Restablecer</span>
              </button>
              <button
                type="button"
                onClick={() => onToggleCropMode?.(false)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white text-[#090B0E] hover:bg-[#E2E8F0] text-[11px] font-semibold cursor-pointer whitespace-nowrap"
              >
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Aplicar</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Transport toolbar */}
      <div className="h-12 shrink-0 px-4 border-t border-[#1D232E] bg-[#0D1117] flex items-center justify-between gap-3 overflow-x-auto">
        <div className="flex items-center gap-2 font-mono text-xs tabular-nums whitespace-nowrap shrink-0">
          <span className="text-[#F1F5F9] font-medium">{formatTimecode(srcTime)}</span>
          <span className="text-[#475569]">·</span>
          <span className="text-[#94A3B8]">
            Cuadro {currentFrameIdx}/{totalClipFrames}
          </span>
          <span className="text-[#475569]">·</span>
          <span
            className={`font-semibold ${
              currentSpeed < 0.99 ? 'text-[#F43F2C]' : 'text-[#CBD5E1]'
            }`}
          >
            {currentSpeed.toFixed(2)}×
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            title="Retroceder 10 fotogramas (Shift+←)"
            onClick={() => onStepFrames(-10)}
            className="w-8 h-8 rounded-md flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1B222D] cursor-pointer"
          >
            <SkipBack className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            title="Anterior fotograma (←)"
            onClick={() => onStepFrames(-1)}
            className="w-8 h-8 rounded-md flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1B222D] cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            title={isPlaying ? 'Pausar (Espacio)' : 'Reproducir (Espacio)'}
            onClick={onTogglePlay}
            className="w-9 h-8 mx-1 rounded-md bg-[#F1F5F9] text-[#090B0E] hover:bg-white flex items-center justify-center cursor-pointer"
          >
            {isPlaying ? (
              <Pause className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Play className="w-4 h-4 ml-0.5" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            title="Siguiente fotograma (→)"
            onClick={() => onStepFrames(1)}
            className="w-8 h-8 rounded-md flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1B222D] cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            title="Avanzar 10 fotogramas (Shift+→)"
            onClick={() => onStepFrames(10)}
            className="w-8 h-8 rounded-md flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1B222D] cursor-pointer"
          >
            <SkipForward className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            title="Dividir clip justo aquí (S)"
            onClick={onSplit}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded text-[#CBD5E1] hover:bg-[#1B222D] hover:text-white cursor-pointer whitespace-nowrap"
          >
            <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Cortar</span>
          </button>
          <button
            type="button"
            title="Borrar clip seleccionado (Supr)"
            onClick={onDeleteSelected}
            disabled={!canDeleteSegment}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded text-[#CBD5E1] hover:bg-[#1B222D] hover:text-[#FF7766] disabled:text-[#475569] disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Eliminar</span>
          </button>
          <button
            type="button"
            title="Marcar punto de impacto / headshot (M)"
            onClick={onToggleImpact}
            className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
              nearImpact
                ? 'bg-[#F43F2C]/20 text-[#FF7766]'
                : 'text-[#CBD5E1] hover:bg-[#1B222D] hover:text-white'
            }`}
          >
            <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Impacto</span>
          </button>
          <button
            type="button"
            title="Recortar video (Libre, 1:1, 9:16, 16:9, 4:5...)"
            onClick={() => onToggleCropMode?.(!isCropping)}
            className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
              isCropping
                ? 'bg-white text-[#090B0E]'
                : hasCustomCrop
                  ? 'bg-[#F43F2C]/20 text-[#FF7766]'
                  : 'text-[#CBD5E1] hover:bg-[#1B222D] hover:text-white'
            }`}
          >
            <Crop className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{isCropping ? 'Listo' : 'Recortar'}</span>
          </button>
          {onToggleKeyframe && (
            <button
              type="button"
              title={
                nearKeyframe
                  ? 'Quitar fotograma clave en este punto'
                  : 'Agregar fotograma clave automático aquí (◇+)'
              }
              onClick={onToggleKeyframe}
              className={`w-8 h-8 rounded-md flex items-center justify-center cursor-pointer transition-colors ${
                nearKeyframe
                  ? 'bg-[#22D3EE]/22 text-[#67E8F9] ring-1 ring-[#22D3EE]/50'
                  : hasKeyframes
                    ? 'bg-[#1D2733] text-[#22D3EE] hover:bg-[#243242]'
                    : 'text-[#CBD5E1] hover:text-white hover:bg-[#1B222D]'
              }`}
            >
              <svg
                viewBox="0 0 24 24"
                className="w-[18px] h-[18px]"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M11.5 5 18 12l-6.5 7L5 12l6.5-7Z"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  fill={nearKeyframe ? 'currentColor' : 'none'}
                  fillOpacity={nearKeyframe ? 0.35 : 0}
                />
                <path
                  d="M17.2 7.5 21 12l-3.8 4.5"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={nearKeyframe ? 0.9 : 0.45}
                />
                {!nearKeyframe && (
                  <path
                    d="M5.5 3.5v4M3.5 5.5h4"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                  />
                )}
              </svg>
            </button>
          )}
          <span className="h-4 w-px bg-[#232A35] mx-0.5" aria-hidden="true" />
          <button
            type="button"
            title="Comparar antes y después (C)"
            onClick={onToggleCompare}
            className={`w-8 h-8 rounded-md flex items-center justify-center cursor-pointer ${
              compareEnabled
                ? 'bg-[#F43F2C]/20 text-[#FF7766]'
                : 'text-[#94A3B8] hover:text-white hover:bg-[#1B222D]'
            }`}
          >
            <SplitSquareVertical className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            title="Repetir (L)"
            onClick={onToggleLoop}
            className={`w-8 h-8 rounded-md flex items-center justify-center cursor-pointer ${
              loopEnabled
                ? 'bg-[#1F2733] text-[#F1F5F9]'
                : 'text-[#94A3B8] hover:text-white hover:bg-[#1B222D]'
            }`}
          >
            <Repeat className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            title={muted ? 'Activar audio' : 'Silenciar audio'}
            onClick={onToggleMute}
            className="w-8 h-8 rounded-md flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1B222D] cursor-pointer"
          >
            {muted ? (
              <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            title={isFullscreen ? 'Salir de pantalla completa (Esc)' : 'Expandir en pantalla completa'}
            onClick={toggleFullscreen}
            className={`w-8 h-8 rounded-md flex items-center justify-center cursor-pointer ${
              isFullscreen
                ? 'bg-[#1F2733] text-white'
                : 'text-[#94A3B8] hover:text-white hover:bg-[#1B222D]'
            }`}
          >
            {isFullscreen ? (
              <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
    </section>
  );
}
