import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import type {
  AspectSettings,
  ClipInfo,
  ClipSegment,
  ColorSettings,
  ExportConfig,
  ExportProgress,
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
import { getSegmentAspect, getSegmentColor } from './presets';

export interface ExportJobParams {
  clip: ClipInfo;
  segments: ClipSegment[];
  timeMap: TimeMap;
  aspect: AspectSettings;
  color: ColorSettings;
  impactMarkers: number[];
  config: ExportConfig;
  signal: AbortSignal;
  onProgress: (p: ExportProgress) => void;
}

export function supportsWebCodecsMp4(): boolean {
  return (
    typeof window !== 'undefined' &&
    'VideoEncoder' in window &&
    'VideoFrame' in window
  );
}

async function pickH264Codec(
  width: number,
  height: number,
  bitrate: number,
  framerate: number
): Promise<string | null> {
  if (!supportsWebCodecsMp4()) return null;
  const candidates = [
    'avc1.640033',
    'avc1.640032',
    'avc1.64002a',
    'avc1.4d002a',
    'avc1.42002a',
    'avc1.42001f',
  ];
  for (const codec of candidates) {
    try {
      const support = await VideoEncoder.isConfigSupported({
        codec,
        width,
        height,
        bitrate,
        framerate,
      });
      if (support.supported) return codec;
    } catch {
      // try next
    }
  }
  return null;
}

interface CachedSrcFrame {
  index: number;
  data: Uint8ClampedArray;
}

/**
 * Deterministic offline frame-by-frame exporter.
 * Untouched 1.0x clips copy exact native frames cleanly; slow-motion clips
 * use the upgraded 3-level hierarchical forward-backward optical flow engine.
 */
export async function exportSlowMoVideo(params: ExportJobParams): Promise<void> {
  const { clip, segments, timeMap, aspect, color, impactMarkers, config, signal, onProgress } = params;

  if (timeMap.totalOutDuration <= 0.05) {
    onProgress({
      phase: 'error',
      currentFrame: 0,
      totalFrames: 0,
      percent: 0,
      etaSeconds: null,
      message: 'No hay clips en la línea de tiempo.',
    });
    return;
  }

  onProgress({
    phase: 'preparing',
    currentFrame: 0,
    totalFrames: 0,
    percent: 2,
    etaSeconds: null,
    message: 'Preparando decodificador de video...',
  });

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  video.src = clip.url;

  try {
    await new Promise<void>((resolve, reject) => {
      const onLoad = () => resolve();
      const onErr = () => reject(new Error('No se pudo leer el archivo de video.'));
      video.addEventListener('loadeddata', onLoad, { once: true });
      video.addEventListener('error', onErr, { once: true });
    });
  } catch (err) {
    onProgress({
      phase: 'error',
      currentFrame: 0,
      totalFrames: 0,
      percent: 0,
      etaSeconds: null,
      message: err instanceof Error ? err.message : 'Error cargando video.',
    });
    return;
  }

  const effectiveSrcFps =
    clip.sourceFpsOverride > 0 ? clip.sourceFpsOverride : clip.detectedFps || 60;
  const { width, height } = computeAspectDimensions(
    video.videoWidth || clip.width,
    video.videoHeight || clip.height,
    aspect.mode,
    config.resolution,
    aspect.cropRect
  );

  const outFps = config.fps;
  const totalFrames = Math.max(2, Math.round(timeMap.totalOutDuration * outFps));
  const bitrate = config.bitrateMbps * 1_000_000;

  const workCanvas = document.createElement('canvas');
  workCanvas.width = width;
  workCanvas.height = height;
  const workCtx = workCanvas.getContext('2d', { willReadFrequently: true })!;

  const frameCanvas = document.createElement('canvas');
  frameCanvas.width = width;
  frameCanvas.height = height;
  const frameCtx = frameCanvas.getContext('2d', { willReadFrequently: true })!;

  const outImgData = workCtx.createImageData(width, height);
  const scratchBuf = new Uint8ClampedArray(width * height * 4);

  const cache = new Map<number, CachedSrcFrame>();
  const flowCache = new Map<string, MotionField>();
  const maxSrcFrameIdx = Math.max(0, Math.floor((video.duration - 0.005) * effectiveSrcFps));

  const getSrcFrame = async (
    idx: number,
    pulseZoom: number,
    frameAspect: AspectSettings
  ): Promise<Uint8ClampedArray> => {
    const safeIdx = Math.max(0, Math.min(maxSrcFrameIdx, idx));
    const hasCustomAspect =
      frameAspect.zoom > 1.01 ||
      Math.abs(frameAspect.cropOffsetX) > 0.01 ||
      Math.abs(frameAspect.cropOffsetY) > 0.01;
    const cacheKey = pulseZoom > 0.02 || hasCustomAspect ? -1 : safeIdx;
    if (cacheKey >= 0 && cache.has(cacheKey)) {
      return cache.get(cacheKey)!.data;
    }

    const srcTime = Math.min(video.duration - 0.004, safeIdx / effectiveSrcFps);
    await seekVideo(video, srcTime);
    drawFramedSource(
      frameCtx,
      video,
      video.videoWidth || clip.width,
      video.videoHeight || clip.height,
      width,
      height,
      frameAspect,
      pulseZoom
    );
    const data = new Uint8ClampedArray(frameCtx.getImageData(0, 0, width, height).data);

    if (cacheKey >= 0) {
      cache.set(cacheKey, { index: safeIdx, data });
      if (cache.size > 6) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey !== undefined) cache.delete(oldestKey);
      }
    }
    return data;
  };

  const getFlow = (
    idxA: number,
    idxB: number,
    dataA: Uint8ClampedArray,
    dataB: Uint8ClampedArray
  ): MotionField => {
    const key = `${idxA}_${idxB}`;
    const existing = flowCache.get(key);
    if (existing) return existing;
    const field = computeMotionFromRGBA(dataA, dataB, width, height, config.flowQuality);
    flowCache.set(key, field);
    if (flowCache.size > 4) {
      const oldest = flowCache.keys().next().value;
      if (oldest !== undefined) flowCache.delete(oldest);
    }
    return field;
  };

  const baseName = clip.name.replace(/\.[^/.]+$/, '');
  const codec = await pickH264Codec(width, height, bitrate, outFps);

  const renderFrameAt = async (outTime: number) => {
    const sample = mapOutToSrc(timeMap, outTime);
    const seg = segments.find((s) => s.id === sample.segmentId) ?? null;
    const frameAspect = getSegmentAspect(seg, aspect);
    const frameColor = getSegmentColor(seg, color);

    const exactSrcFrame = sample.srcTime * effectiveSrcFps;
    const idxA = Math.floor(exactSrcFrame);
    const idxB = Math.min(maxSrcFrameIdx, idxA + 1);
    const alpha = exactSrcFrame - idxA;

    const pulse = computeImpactPulse(sample.srcTime, impactMarkers, frameColor.impactPulse);
    const isSlowNow = sample.speed < 0.99;

    // Only interpolate frames on actual slow-motion clips — untouched 1.0x clips stay razor sharp!
    if (isSlowNow && alpha > 0.02 && alpha < 0.98 && idxA !== idxB && config.engine !== 'exact') {
      const dataA = await getSrcFrame(idxA, pulse, frameAspect);
      const dataB = await getSrcFrame(idxB, pulse, frameAspect);
      let flow: MotionField | null = null;
      if (config.engine === 'optical_flow') {
        flow = getFlow(idxA, idxB, dataA, dataB);
      }
      synthesizeFrame(
        dataA,
        dataB,
        width,
        height,
        alpha,
        config.engine,
        flow,
        outImgData.data,
        frameColor.motionBlur
      );
    } else {
      const chosenIdx = alpha >= 0.5 && idxA !== idxB ? idxB : idxA;
      const data = await getSrcFrame(chosenIdx, pulse, frameAspect);
      outImgData.data.set(data);
    }

    const hasFx =
      frameColor.sharpen > 0.02 ||
      (frameColor.clarity ?? 0) > 0.02 ||
      Math.abs(frameColor.contrast - 1) > 0.01 ||
      Math.abs(frameColor.brightness) > 0.005 ||
      Math.abs(frameColor.saturation - 1) > 0.01 ||
      frameColor.vignette > 0.02 ||
      pulse > 0.005;

    if (hasFx) {
      applyPostFxInPlace(outImgData.data, width, height, frameColor, pulse, scratchBuf);
    }
    workCtx.putImageData(outImgData, 0, 0);
  };

  if (codec) {
    const target = new ArrayBufferTarget();
    const muxer = new Muxer({
      target,
      video: { codec: 'avc', width, height },
      fastStart: 'in-memory',
    });

    let encoderError: Error | null = null;
    const encoder = new VideoEncoder({
      output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
      error: (err) => {
        encoderError = err instanceof Error ? err : new Error(String(err));
      },
    });

    encoder.configure({
      codec,
      width,
      height,
      bitrate,
      framerate: outFps,
      avc: { format: 'avc' },
    });

    const startWall = performance.now();
    const frameDurationUs = Math.round(1_000_000 / outFps);

    try {
      for (let f = 0; f < totalFrames; f++) {
        if (signal.aborted) {
          encoder.close();
          video.src = '';
          onProgress({
            phase: 'cancelled',
            currentFrame: f,
            totalFrames,
            percent: Math.round((f / totalFrames) * 100),
            etaSeconds: null,
            message: 'Exportación cancelada.',
          });
          return;
        }
        if (encoderError) throw encoderError;

        await renderFrameAt(f / outFps);

        const vf = new VideoFrame(workCanvas, {
          timestamp: f * frameDurationUs,
          duration: frameDurationUs,
        });
        encoder.encode(vf, { keyFrame: f % outFps === 0 });
        vf.close();

        if (encoder.encodeQueueSize > 8) {
          await new Promise((r) => setTimeout(r, 8));
        }

        if (f % 2 === 0 || f === totalFrames - 1) {
          const elapsedSec = (performance.now() - startWall) / 1000;
          const rate = (f + 1) / Math.max(0.05, elapsedSec);
          const remaining = (totalFrames - f - 1) / Math.max(0.1, rate);
          onProgress({
            phase: 'rendering',
            currentFrame: f + 1,
            totalFrames,
            percent: Math.min(96, Math.round(((f + 1) / totalFrames) * 94) + 2),
            etaSeconds: remaining,
            message: 'Renderizando video sin pérdida de fotogramas...',
          });
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      onProgress({
        phase: 'encoding',
        currentFrame: totalFrames,
        totalFrames,
        percent: 98,
        etaSeconds: 0.5,
        message: 'Empaquetando archivo MP4...',
      });

      await encoder.flush();
      encoder.close();
      muxer.finalize();

      const blob = new Blob([target.buffer], { type: 'video/mp4' });
      onProgress({
        phase: 'done',
        currentFrame: totalFrames,
        totalFrames,
        percent: 100,
        etaSeconds: 0,
        message: 'Video MP4 exportado.',
        outputUrl: URL.createObjectURL(blob),
        outputFormat: 'MP4 (H.264)',
        outputSizeBytes: blob.size,
        outputFilename: `${baseName}_slowmo_${outFps}fps.mp4`,
      });
    } catch (err) {
      try {
        encoder.close();
      } catch {
        // ignore
      }
      onProgress({
        phase: 'error',
        currentFrame: 0,
        totalFrames,
        percent: 0,
        etaSeconds: null,
        message: err instanceof Error ? err.message : 'Error durante la exportación.',
      });
    } finally {
      video.src = '';
      video.load();
    }
    return;
  }

  // Fallback WebM VP9
  const stream = workCanvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as MediaStreamTrack & { requestFrame?: () => void };
  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
    ? 'video/webm;codecs=vp9'
    : 'video/webm';
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: bitrate,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  const stopped = new Promise<Blob>((resolve) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
  });

  recorder.start();
  const startWall = performance.now();

  try {
    for (let f = 0; f < totalFrames; f++) {
      if (signal.aborted) {
        recorder.stop();
        video.src = '';
        onProgress({
          phase: 'cancelled',
          currentFrame: f,
          totalFrames,
          percent: Math.round((f / totalFrames) * 100),
          etaSeconds: null,
          message: 'Exportación cancelada.',
        });
        return;
      }

      await renderFrameAt(f / outFps);

      if (typeof track.requestFrame === 'function') track.requestFrame();
      await new Promise((r) => setTimeout(r, Math.max(4, Math.round(1000 / Math.min(outFps, 60)))));

      if (f % 2 === 0 || f === totalFrames - 1) {
        const elapsedSec = (performance.now() - startWall) / 1000;
        const rate = (f + 1) / Math.max(0.05, elapsedSec);
        const remaining = (totalFrames - f - 1) / Math.max(0.1, rate);
        onProgress({
          phase: 'rendering',
          currentFrame: f + 1,
          totalFrames,
          percent: Math.min(96, Math.round(((f + 1) / totalFrames) * 94) + 2),
          etaSeconds: remaining,
          message: 'Renderizando video WebM...',
        });
      }
    }

    recorder.stop();
    const blob = await stopped;
    onProgress({
      phase: 'done',
      currentFrame: totalFrames,
      totalFrames,
      percent: 100,
      etaSeconds: 0,
      message: 'Video WebM exportado.',
      outputUrl: URL.createObjectURL(blob),
      outputFormat: 'WebM (VP9)',
      outputSizeBytes: blob.size,
      outputFilename: `${baseName}_slowmo_${outFps}fps.webm`,
    });
  } catch (err) {
    onProgress({
      phase: 'error',
      currentFrame: 0,
      totalFrames,
      percent: 0,
      etaSeconds: null,
      message: err instanceof Error ? err.message : 'Error durante la exportación.',
    });
  } finally {
    video.src = '';
    video.load();
  }
}
