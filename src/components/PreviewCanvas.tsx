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
} from 'lucide-react';
import type {
  AspectSettings,
  BlendStyle,
  ClipInfo,
  ClipSegment,
  ColorSettings,
  EngineMode,
  FlowQuality,
  OutputFpsOption,
} from '../types';
import type { CachedSegmentFrames } from '../lib/segmentCache';
import {
  applyPostFxInPlace,
  computeMotionFromRGBA,
  synthesizeFrame,
  type MotionField,
} from '../lib/opticalFlow';
import { computeAspectDimensions, drawFramedSource, seekVideo } from '../lib/mediaUtils';
import { computeImpactPulse, formatTimecode, isSegmentNativeSpeed } from '../lib/timeMath';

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
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const liveVideoRef = useRef<HTMLVideoElement | null>(null);
  const videoARef = useRef<HTMLVideoElement | null>(null);
  const videoBRef = useRef<HTMLVideoElement | null>(null);

  const frameCacheRef = useRef<Map<number, Uint8ClampedArray>>(new Map());
  const flowCacheRef = useRef<Map<string, MotionField>>(new Map());
  const workCanvasARef = useRef<HTMLCanvasElement | null>(null);
  const workCanvasBRef = useRef<HTMLCanvasElement | null>(null);
  const scratchBufRef = useRef<Uint8ClampedArray | null>(null);
  const outImgRef = useRef<ImageData | null>(null);
  const rawImgRef = useRef<ImageData | null>(null);
  const bufferSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const renderTokenRef = useRef(0);

  const [comparePos, setComparePos] = useState(0.5);
  const [draggingSplit, setDraggingSplit] = useState(false);

  const isNative = currentSegment ? isSegmentNativeSpeed(currentSegment) : true;
  const hasColorFx =
    color.sharpen > 0.02 ||
    Math.abs(color.contrast - 1) > 0.01 ||
    Math.abs(color.brightness) > 0.005 ||
    Math.abs(color.saturation - 1) > 0.01 ||
    color.vignette > 0.02;

  const hasServerPreview = Boolean(previewVideoUrl && !compareEnabled);
  const hasValidRamCache = Boolean(
    !hasServerPreview &&
      segmentCache &&
      currentSegment &&
      segmentCache.segmentId === currentSegment.id &&
      segmentCache.frames.length > 0
  );

  // Use native GPU <video> playback for untouched 1.0x clips AND for server-rendered ffmpeg slow-mo MP4 previews!
  const useDirectVideo =
    hasServerPreview || (isPlaying && isNative && !compareEnabled && !hasColorFx);
  const directVideoSrc = hasServerPreview && previewVideoUrl ? previewVideoUrl : clip.url;

  // Create decoding elements once per clip
  useEffect(() => {
    const vA = document.createElement('video');
    vA.muted = true;
    vA.playsInline = true;
    vA.preload = 'auto';
    vA.crossOrigin = 'anonymous';
    vA.src = clip.url;

    const vB = document.createElement('video');
    vB.muted = true;
    vB.playsInline = true;
    vB.preload = 'auto';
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
  }, [aspect.mode, aspect.blurFill, aspect.cropOffsetX, aspect.cropOffsetY, aspect.zoom]);

  // Sync hardware-accelerated live <video> for native playback or server-rendered slow-mo MP4
  useEffect(() => {
    const vid = liveVideoRef.current;
    if (!vid) return;

    const targetTime = hasServerPreview ? Math.max(0, outTime - previewOutStart) : srcTime;
    vid.muted = hasServerPreview ? true : muted;

    if (!useDirectVideo) {
      if (!vid.paused) vid.pause();
      if (Math.abs(vid.currentTime - targetTime) > 0.04) {
        vid.currentTime = targetTime;
      }
      return;
    }

    if (!isPlaying) {
      if (!vid.paused) vid.pause();
      if (Math.abs(vid.currentTime - targetTime) > 0.02) {
        vid.currentTime = targetTime;
      }
      return;
    }

    vid.playbackRate = 1.0;
    if (Math.abs(vid.currentTime - targetTime) > 0.22) {
      vid.currentTime = targetTime;
    }
    if (vid.paused) {
      vid.play().catch(() => {});
    }
  }, [useDirectVideo, hasServerPreview, isPlaying, srcTime, outTime, previewOutStart, muted]);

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

    const dims = computeAspectDimensions(clip.width, clip.height, aspect.mode, 'original');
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

    void run();
  }, [
    useDirectVideo,
    hasValidRamCache,
    segmentCache,
    clip,
    srcTime,
    outTime,
    effectiveFps,
    engine,
    flowQuality,
    aspect,
    color,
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
    <section className="flex flex-col flex-1 min-h-0 bg-[#090B0E]">
      {/* Clean top info bar */}
      <div className="h-10 shrink-0 px-4 border-b border-[#1A202A] flex items-center justify-between gap-4">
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
                    {isNative ? `Subir FPS (${previewFps} FPS)` : `Suavizar clip (${previewFps} FPS)`}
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

          <button
            type="button"
            onClick={onReplaceClip}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#94A3B8] hover:text-[#F1F5F9] transition-colors whitespace-nowrap cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Cambiar clip</span>
          </button>
        </div>
      </div>

      {/* Main viewport stage */}
      <div className="flex-1 min-h-[260px] flex items-center justify-center p-4 lg:p-5 overflow-hidden">
        <div
          ref={containerRef}
          className="relative max-w-full max-h-full flex items-center justify-center rounded-lg overflow-hidden border border-[#232A35] bg-[#050608] select-none"
          style={{
            aspectRatio:
              aspect.mode === '9:16'
                ? '9 / 16'
                : aspect.mode === '16:9'
                  ? '16 / 9'
                  : aspect.mode === '1:1'
                    ? '1 / 1'
                    : `${clip.width} / ${clip.height}`,
            height: aspect.mode === '9:16' ? '100%' : 'auto',
            width: aspect.mode === '9:16' ? 'auto' : '100%',
            maxHeight: '100%',
            maxWidth: aspect.mode === '9:16' ? '360px' : '960px',
          }}
        >
          {/* Hardware-accelerated native video for silky 1.0x original playback AND ffmpeg slow-mo MP4 preview */}
          <video
            ref={liveVideoRef}
            src={directVideoSrc}
            playsInline
            muted={hasServerPreview ? true : muted}
            onClick={onTogglePlay}
            style={
              !hasServerPreview && aspect.zoom > 1.01
                ? {
                    transform: `translate(${-aspect.cropOffsetX * (aspect.zoom - 1) * 50}%, ${-aspect.cropOffsetY * (aspect.zoom - 1) * 50}%) scale(${aspect.zoom})`,
                    transformOrigin: 'center center',
                  }
                : undefined
            }
            className={`w-full h-full object-contain cursor-pointer ${
              useDirectVideo ? 'block' : 'hidden'
            }`}
          />

          {/* Processed canvas for optical-flow slow-mo, scrubbing, and A/B compare */}
          <canvas
            ref={canvasRef}
            onClick={onTogglePlay}
            className={`w-full h-full object-contain cursor-pointer ${
              useDirectVideo ? 'hidden' : 'block'
            }`}
          />

          {compareEnabled && !useDirectVideo && (
            <>
              <div
                className="absolute inset-y-0 w-[2px] bg-white cursor-ew-resize z-10"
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
              <span className="pointer-events-none absolute top-3 left-3 text-[11px] font-medium text-white bg-black/65 px-2 py-0.5 rounded">
                Sin interpolación
              </span>
              <span className="pointer-events-none absolute top-3 right-3 text-[11px] font-medium text-white bg-black/65 px-2 py-0.5 rounded">
                {engine === 'optical_flow'
                  ? 'Flujo óptico'
                  : engine === 'frame_blend'
                    ? `Mezcla · ${blendStyle === 'seda' ? 'Seda' : blendStyle === 'nitida' ? 'Nítida' : 'Cine'}`
                    : 'Original'}
              </span>
            </>
          )}

          {nearImpact && !compareEnabled && (
            <span className="pointer-events-none absolute top-3 right-3 text-[11px] font-semibold text-white bg-[#F43F2C]/90 px-2 py-0.5 rounded">
              Impacto marcado
            </span>
          )}
        </div>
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
        </div>
      </div>
    </section>
  );
}
