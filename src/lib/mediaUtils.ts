import type { AspectSettings, ClipInfo, CropRect } from '../types';
import { getAspectRatioNumeric, isFullCrop, normalizeCropRect } from './presets';

export interface FilmstripFrame {
  time: number;
  dataUrl: string;
}

/**
 * Waits for a video element to finish seeking cleanly.
 */
export function seekVideo(video: HTMLVideoElement, time: number): Promise<void> {
  if (!Number.isFinite(time) || video.readyState < 1) {
    return Promise.resolve();
  }
  const maxDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Math.max(0, time);
  const target = Math.max(0, Math.min(maxDur, time));
  return new Promise((resolve) => {
    if (Math.abs(video.currentTime - target) < 0.0008 && video.readyState >= 2) {
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener('seeked', finish);
      clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(finish, 900);
    video.addEventListener('seeked', finish, { once: true });
    try {
      video.currentTime = target;
    } catch {
      finish();
    }
  });
}

/**
 * Computes destination canvas dimensions given source dimensions, aspect ratio mode,
 * optional resolution preset, and optional normalized crop rectangle.
 */
export function computeAspectDimensions(
  srcW: number,
  srcH: number,
  mode: AspectSettings['mode'],
  resolution: 'original' | '720p' | '1080p' | '1440p' | '2160p' = 'original',
  cropRect?: CropRect
): { width: number; height: number } {
  const hasCrop = !isFullCrop(cropRect);
  const norm = hasCrop ? normalizeCropRect(cropRect) : null;
  const effW = norm ? Math.max(16, srcW * norm.w) : Math.max(16, srcW);
  const effH = norm ? Math.max(16, srcH * norm.h) : Math.max(16, srcH);

  const fixedRatio = getAspectRatioNumeric(mode);
  const targetAspect =
    fixedRatio !== null
      ? fixedRatio
      : effW / Math.max(1, effH);

  let baseShort = Math.min(effW, effH);
  if (resolution === '720p') baseShort = 720;
  else if (resolution === '1080p') baseShort = 1080;
  else if (resolution === '1440p') baseShort = 1440;
  else if (resolution === '2160p') baseShort = 2160;

  let width: number;
  let height: number;
  if (targetAspect >= 1) {
    height = baseShort;
    width = Math.round(height * targetAspect);
  } else {
    width = baseShort;
    height = Math.round(width / targetAspect);
  }

  // Ensure even dimensions for H.264 / VP9 encoding compatibility and snap near-standard dimensions (3838 -> 3840)
  width = Math.max(16, Math.round(width / 2) * 2);
  height = Math.max(16, Math.round(height / 2) * 2);
  if (Math.abs(width - 1280) <= 6 && height === 720) width = 1280;
  if (Math.abs(width - 1920) <= 6 && height === 1080) width = 1920;
  if (Math.abs(width - 2560) <= 6 && height === 1440) width = 2560;
  if (Math.abs(width - 3840) <= 8 && height === 2160) width = 3840;
  if (Math.abs(height - 1280) <= 6 && width === 720) height = 1280;
  if (Math.abs(height - 1920) <= 6 && width === 1080) height = 1920;
  if (Math.abs(height - 2560) <= 6 && width === 1440) height = 2560;
  if (Math.abs(height - 3840) <= 8 && width === 2160) height = 3840;
  return { width, height };
}

/**
 * Draws a video/canvas frame onto destination ctx honoring cropRect, aspect ratio crop/blur-fill,
 * zoom, pan offset, and optional impact pulse zoom.
 */
export function drawFramedSource(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  aspect: AspectSettings,
  impactPulseZoom = 0
): void {
  const totalZoom = Math.max(1, aspect.zoom) + impactPulseZoom * 0.085;
  ctx.fillStyle = '#050608';
  ctx.fillRect(0, 0, dstW, dstH);

  const hasCrop = !isFullCrop(aspect.cropRect);
  const norm = hasCrop ? normalizeCropRect(aspect.cropRect) : null;
  const sx = norm ? norm.x * srcW : 0;
  const sy = norm ? norm.y * srcH : 0;
  const sw = norm ? Math.max(1, norm.w * srcW) : srcW;
  const sh = norm ? Math.max(1, norm.h * srcH) : srcH;

  const srcRatio = sw / Math.max(1, sh);
  const dstRatio = dstW / Math.max(1, dstH);

  if (aspect.blurFill && Math.abs(srcRatio - dstRatio) > 0.08) {
    // Background blurred cover fill (classic TikTok / Reels montage look)
    ctx.save();
    ctx.filter = 'blur(18px) brightness(0.55) saturate(1.15)';
    let bgW = dstW;
    let bgH = dstH;
    if (srcRatio > dstRatio) {
      bgH = dstH * 1.15;
      bgW = bgH * srcRatio;
    } else {
      bgW = dstW * 1.15;
      bgH = bgW / srcRatio;
    }
    ctx.drawImage(source, sx, sy, sw, sh, (dstW - bgW) / 2, (dstH - bgH) / 2, bgW, bgH);
    ctx.restore();

    // Foreground fit with zoom
    let fgW = dstW;
    let fgH = dstH;
    if (srcRatio > dstRatio) {
      fgW = dstW * totalZoom;
      fgH = fgW / srcRatio;
    } else {
      fgH = dstH * totalZoom;
      fgW = fgH * srcRatio;
    }
    const maxShiftX = Math.max(0, (fgW - dstW) / 2);
    const maxShiftY = Math.max(0, (fgH - dstH) / 2);
    const x = (dstW - fgW) / 2 - aspect.cropOffsetX * maxShiftX;
    const y = (dstH - fgH) / 2 - aspect.cropOffsetY * maxShiftY;
    ctx.drawImage(source, sx, sy, sw, sh, x, y, fgW, fgH);
  } else {
    // Cover fill + user crop pan & zoom
    let drawW: number;
    let drawH: number;
    if (srcRatio > dstRatio) {
      drawH = dstH * totalZoom;
      drawW = drawH * srcRatio;
    } else {
      drawW = dstW * totalZoom;
      drawH = drawW / srcRatio;
    }
    const maxShiftX = Math.max(0, (drawW - dstW) / 2);
    const maxShiftY = Math.max(0, (drawH - dstH) / 2);
    const x = (dstW - drawW) / 2 - aspect.cropOffsetX * maxShiftX;
    const y = (dstH - drawH) / 2 - aspect.cropOffsetY * maxShiftY;
    ctx.drawImage(source, sx, sy, sw, sh, x, y, drawW, drawH);
  }
}

/**
 * Extracts crisp evenly-spaced thumbnails across the clip for the timeline strip.
 */
export async function extractFilmstrip(
  url: string,
  duration: number,
  count = 16,
  onPartial?: (frames: FilmstripFrame[]) => void
): Promise<FilmstripFrame[]> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  video.src = url;

  await new Promise<void>((resolve, reject) => {
    const onLoad = () => resolve();
    const onErr = () => reject(new Error('No se pudo cargar el video'));
    video.addEventListener('loadeddata', onLoad, { once: true });
    video.addEventListener('error', onErr, { once: true });
  });

  const thumbH = 64;
  const ratio = (video.videoWidth || 16) / Math.max(1, video.videoHeight || 9);
  const thumbW = Math.max(36, Math.round(thumbH * ratio));
  const canvas = document.createElement('canvas');
  canvas.width = thumbW;
  canvas.height = thumbH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];

  const frames: FilmstripFrame[] = [];
  const safeDur = Math.max(0.05, duration - 0.04);

  for (let i = 0; i < count; i++) {
    const time = (i / Math.max(1, count - 1)) * safeDur;
    await seekVideo(video, time);
    ctx.drawImage(video, 0, 0, thumbW, thumbH);
    frames.push({ time, dataUrl: canvas.toDataURL('image/jpeg', 0.62) });
    if (onPartial && (i % 3 === 2 || i === count - 1)) {
      onPartial([...frames]);
    }
  }

  video.src = '';
  video.load();
  return frames;
}

/**
 * Returns the closest extracted thumbnail dataUrl for a given source timestamp.
 */
export function findClosestThumbnail(
  filmstrip: FilmstripFrame[],
  time: number
): string | null {
  if (filmstrip.length === 0) return null;
  let best = filmstrip[0];
  let bestDiff = Math.abs(filmstrip[0].time - time);
  for (let i = 1; i < filmstrip.length; i++) {
    const d = Math.abs(filmstrip[i].time - time);
    if (d < bestDiff) {
      bestDiff = d;
      best = filmstrip[i];
    }
  }
  return best.dataUrl;
}

/**
 * Decodes real audio waveform peaks from the clip using Web Audio API.
 */
export async function extractWaveformPeaks(
  fileOrUrl: File | string,
  buckets = 240
): Promise<{ peaks: Float32Array; hasAudio: boolean }> {
  try {
    const arrayBuffer =
      typeof fileOrUrl === 'string'
        ? await fetch(fileOrUrl).then((r) => r.arrayBuffer())
        : await fileOrUrl.arrayBuffer();

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return { peaks: new Float32Array(buckets), hasAudio: false };

    const audioCtx = new AudioCtx();
    try {
      const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
      const ch0 = audioBuffer.getChannelData(0);
      const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : ch0;
      const peaks = new Float32Array(buckets);
      const blockSize = Math.max(1, Math.floor(ch0.length / buckets));

      let maxPeak = 0.001;
      for (let i = 0; i < buckets; i++) {
        const start = i * blockSize;
        const end = Math.min(ch0.length, start + blockSize);
        let m = 0;
        for (let j = start; j < end; j += 2) {
          const v = (Math.abs(ch0[j]) + Math.abs(ch1[j])) * 0.5;
          if (v > m) m = v;
        }
        peaks[i] = m;
        if (m > maxPeak) maxPeak = m;
      }
      for (let i = 0; i < buckets; i++) {
        peaks[i] = Math.min(1, peaks[i] / maxPeak);
      }
      return { peaks, hasAudio: maxPeak > 0.005 };
    } finally {
      audioCtx.close().catch(() => {});
    }
  } catch {
    return { peaks: new Float32Array(buckets), hasAudio: false };
  }
}

/**
 * Probes the clip's true framerate using requestVideoFrameCallback over a quick burst.
 * Snaps cleanly to standard Free Fire recording rates (30, 60, 120, 240 FPS) when close.
 */
export async function detectVideoFps(url: string): Promise<number> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.src = url;

  const snap = (raw: number): number => {
    if (raw >= 180) return 240;
    if (raw >= 95) return 120;
    if (raw >= 48) return 60;
    return 30;
  };

  try {
    await new Promise<void>((resolve, reject) => {
      video.addEventListener('loadeddata', () => resolve(), { once: true });
      video.addEventListener('error', () => reject(new Error('error')), { once: true });
      setTimeout(resolve, 1500);
    });

    const hasRvfc = 'requestVideoFrameCallback' in video;
    if (!hasRvfc) return 60;

    const deltas: number[] = [];
    let lastMediaTime: number | null = null;
    let frames = 0;

    await new Promise<void>((resolve) => {
      const done = () => {
        video.pause();
        resolve();
      };
      const timeout = setTimeout(done, 900);

      type RvfcCallback = (now: number, meta: { mediaTime: number }) => void;
      const vWithRvfc = video as HTMLVideoElement & {
        requestVideoFrameCallback: (callback: RvfcCallback) => number;
      };

      const cb: RvfcCallback = (_now, meta) => {
        if (lastMediaTime !== null) {
          const dt = meta.mediaTime - lastMediaTime;
          if (dt > 0.002 && dt < 0.08) {
            deltas.push(dt);
          }
        }
        lastMediaTime = meta.mediaTime;
        frames++;
        if (frames >= 18 || deltas.length >= 12) {
          clearTimeout(timeout);
          done();
          return;
        }
        vWithRvfc.requestVideoFrameCallback(cb);
      };

      vWithRvfc.requestVideoFrameCallback(cb);

      video.play().catch(() => {
        clearTimeout(timeout);
        done();
      });
    });

    if (deltas.length >= 3) {
      deltas.sort((a, b) => a - b);
      const medianDt = deltas[Math.floor(deltas.length * 0.5)];
      return snap(1 / medianDt);
    }
    return 60;
  } catch {
    return 60;
  } finally {
    video.pause();
    video.src = '';
    video.load();
  }
}

/**
 * Generates a real playable high-motion Free Fire-style practice clip (1280x720, 60 FPS WebM)
 * featuring a fast camera flick, moving target silhouette, dynamic crosshair drag ("levantar mira"),
 * red headshot damage pop (-186), muzzle flash, and subtle impact hit sound so users can test
 * trimming, optical flow, velocity curves, and MP4 export immediately.
 */
export async function generateDemoClip(onProgress?: (pct: number) => void): Promise<ClipInfo> {
  const width = 960;
  const height = 540;
  const fps = 60;
  const duration = 3.2; // 192 crisp frames
  const totalFrames = Math.round(fps * duration);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const stream = canvas.captureStream(fps);
  const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
    ? 'video/webm;codecs=vp9'
    : 'video/webm';
  const recorder = new MediaRecorder(stream, {
    mimeType: mime,
    videoBitsPerSecond: 10_000_000,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  const stopPromise = new Promise<Blob>((resolve) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mime }));
  });

  const renderScene = (t: number) => {
    // Camera pan / flick to simulate lifting aim ("levantar mira")
    const flickStart = 1.1;
    const flickPeak = 1.55;
    const cameraX =
      Math.sin(t * 2.1) * 45 +
      (t > flickStart ? Math.min(1, (t - flickStart) / 0.35) * -90 : 0) +
      (t > 1.75 ? Math.sin((t - 1.75) * 4.5) * 28 : 0);
    const cameraY =
      t < flickStart
        ? 0
        : t < flickPeak
          ? ((t - flickStart) / (flickPeak - flickStart)) * 68
          : 68 - Math.min(1, (t - flickPeak) / 0.8) * 18;

    // Sky & atmospheric sunset arena
    const sky = ctx.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, '#131d2c');
    sky.addColorStop(0.45, '#2b3948');
    sky.addColorStop(0.68, '#7a4b3d');
    sky.addColorStop(1, '#1a1e24');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);

    // Distant ridge silhouette
    ctx.fillStyle = '#18202b';
    ctx.beginPath();
    ctx.moveTo(0, height * 0.65);
    for (let x = 0; x <= width + 80; x += 80) {
      const rx = x + cameraX * 0.35;
      const ry = height * 0.52 + Math.sin(rx * 0.008) * 28 + Math.cos(rx * 0.017) * 14 + cameraY * 0.25;
      ctx.lineTo(x, ry);
    }
    ctx.lineTo(width, height);
    ctx.lineTo(0, height);
    ctx.closePath();
    ctx.fill();

    // Arena ground with perspective grid for crisp optical-flow texture
    const horizon = height * 0.62 + cameraY * 0.6;
    ctx.fillStyle = '#25282f';
    ctx.fillRect(0, horizon, width, height - horizon);

    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1.5;
    for (let i = 1; i <= 10; i++) {
      const y = horizon + Math.pow(i / 10, 1.85) * (height - horizon);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    for (let i = -8; i <= 8; i++) {
      const topX = width * 0.5 + i * 52 + cameraX * 0.6;
      const botX = width * 0.5 + i * 195 + cameraX * 1.45;
      ctx.beginPath();
      ctx.moveTo(topX, horizon);
      ctx.lineTo(botX, height);
      ctx.stroke();
    }

    // Crates / cover blocks
    const drawCrate = (wx: number, wy: number, size: number, color: string) => {
      const x = width * 0.5 + wx + cameraX;
      const y = horizon + wy + cameraY * 0.65;
      ctx.fillStyle = color;
      ctx.fillRect(x - size * 0.5, y - size, size, size);
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 2;
      ctx.strokeRect(x - size * 0.5, y - size, size, size);
      ctx.beginPath();
      ctx.moveTo(x - size * 0.5, y - size);
      ctx.lineTo(x + size * 0.5, y);
      ctx.stroke();
    };
    drawCrate(-240, 26, 78, '#363d48');
    drawCrate(230, 34, 88, '#2d3540');
    drawCrate(-350, 95, 110, '#2a3038');

    // Moving opponent character (high-contrast silhouette)
    const enemyRun = Math.sin(t * 3.1) * 140 - 30;
    const enemyJump = t > 1.0 && t < 1.8 ? Math.sin(((t - 1.0) / 0.8) * Math.PI) * 32 : 0;
    const ex = width * 0.5 + enemyRun + cameraX * 0.9;
    const ey = horizon + 42 + cameraY * 0.62 - enemyJump;

    // Shadow
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.beginPath();
    ctx.ellipse(ex, horizon + 46 + cameraY * 0.62, 24, 7, 0, 0, Math.PI * 2);
    ctx.fill();

    const isHit = t >= 1.52 && t <= 2.35;
    // Legs
    const stride = Math.sin(t * 14) * 12;
    ctx.strokeStyle = '#151921';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(ex - 6, ey - 32);
    ctx.lineTo(ex - 8 + stride, ey);
    ctx.moveTo(ex + 6, ey - 32);
    ctx.lineTo(ex + 8 - stride, ey);
    ctx.stroke();

    // Torso
    ctx.fillStyle = isHit ? '#431a1a' : '#232a36';
    ctx.beginPath();
    ctx.roundRect(ex - 16, ey - 72, 32, 42, 6);
    ctx.fill();
    ctx.strokeStyle = isHit ? '#f43f2c' : '#e2e8f0';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Tactical scarf accent
    ctx.strokeStyle = '#f43f2c';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(ex - 10, ey - 70);
    ctx.quadraticCurveTo(ex - 28 - Math.sin(t * 12) * 8, ey - 60, ex - 38, ey - 46);
    ctx.stroke();

    // Head (target)
    const headY = ey - 84;
    ctx.fillStyle = isHit ? '#ff6550' : '#f1d3bd';
    ctx.beginPath();
    ctx.arc(ex, headY, 12, 0, Math.PI * 2);
    ctx.fill();
    // Bandana/helmet
    ctx.fillStyle = '#1a1f28';
    ctx.beginPath();
    ctx.arc(ex, headY - 3, 12.5, Math.PI, Math.PI * 2);
    ctx.fill();

    // Gun muzzle flash & bullet tracer right on headshot frame (t = 1.52s)
    if (t >= 1.48 && t <= 1.68) {
      const p = (t - 1.48) / 0.2;
      const alpha = Math.max(0, 1 - p);

      // Tracer line from lower right to head
      ctx.save();
      ctx.strokeStyle = `rgba(255, 224, 150, ${alpha})`;
      ctx.lineWidth = 3.5 * alpha + 1;
      ctx.beginPath();
      ctx.moveTo(width * 0.72, height * 0.78);
      ctx.lineTo(ex, headY);
      ctx.stroke();

      // Headshot impact ring & sparks
      const ringR = 14 + p * 68;
      ctx.strokeStyle = `rgba(244, 63, 44, ${alpha})`;
      ctx.lineWidth = 4 * alpha + 1;
      ctx.beginPath();
      ctx.arc(ex, headY, ringR, 0, Math.PI * 2);
      ctx.stroke();

      for (let s = 0; s < 12; s++) {
        const ang = (s / 12) * Math.PI * 2 + 0.3;
        const r1 = 10 + p * 28;
        const r2 = 24 + p * 76;
        ctx.strokeStyle = s % 2 === 0 ? `rgba(255,100,70,${alpha})` : `rgba(255,230,130,${alpha})`;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(ex + Math.cos(ang) * r1, headY + Math.sin(ang) * r1);
        ctx.lineTo(ex + Math.cos(ang) * r2, headY + Math.sin(ang) * r2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Floating red headshot damage number (-186)
    if (t >= 1.52 && t <= 2.35) {
      const dt = t - 1.52;
      const alpha = dt < 0.12 ? dt / 0.12 : Math.max(0, 1 - (dt - 0.12) / 0.7);
      const pop = dt < 0.12 ? 0.65 + (dt / 0.12) * 0.55 : 1.05;
      ctx.save();
      ctx.translate(ex + 28, headY - 18 - dt * 52);
      ctx.scale(pop, pop);
      ctx.globalAlpha = alpha;
      ctx.font = '700 32px "Plus Jakarta Sans", sans-serif';
      ctx.strokeStyle = 'rgba(0,0,0,0.85)';
      ctx.lineWidth = 5;
      ctx.strokeText('-186', 0, 0);
      ctx.fillStyle = '#ff3b2f';
      ctx.fillText('-186', 0, 0);
      ctx.restore();
    }

    // Player weapon silhouette (bottom-right)
    const recoil = t >= 1.48 && t <= 1.66 ? Math.sin(((t - 1.48) / 0.18) * Math.PI) * 18 : 0;
    ctx.save();
    ctx.translate(width * 0.72 + recoil * 0.4, height * 0.8 + recoil);
    ctx.rotate(-0.18 - recoil * 0.008);
    ctx.fillStyle = '#11151b';
    ctx.beginPath();
    ctx.roundRect(-24, -18, 180, 32, 6);
    ctx.fill();
    ctx.fillStyle = '#f43f2c';
    ctx.fillRect(10, -14, 62, 5);
    ctx.fillStyle = '#252c36';
    ctx.fillRect(-10, -28, 44, 14);
    ctx.restore();

    // Dynamic crosshair
    const cx = width * 0.5;
    const cy = height * 0.5 - (t > 1.48 && t < 1.65 ? 10 : 0);
    const spread = t > 1.48 && t < 1.65 ? 18 : 11;
    ctx.save();
    ctx.strokeStyle = isHit ? '#ff3b2f' : 'rgba(255,255,255,0.92)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - spread - 10, cy);
    ctx.lineTo(cx - spread, cy);
    ctx.moveTo(cx + spread, cy);
    ctx.lineTo(cx + spread + 10, cy);
    ctx.moveTo(cx, cy - spread - 10);
    ctx.lineTo(cx, cy - spread);
    ctx.moveTo(cx, cy + spread);
    ctx.lineTo(cx, cy + spread + 10);
    ctx.stroke();
    ctx.fillStyle = isHit ? '#ff3b2f' : '#ffffff';
    ctx.beginPath();
    ctx.arc(cx, cy, 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Subtle HUD watermark for demo clarity (clean, no fake metrics)
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.font = '500 13px "JetBrains Mono", monospace';
    ctx.fillText('CLIP DE PRÁCTICA', 20, 30);
  };

  recorder.start();
  const frameMs = 1000 / fps;
  for (let i = 0; i < totalFrames; i++) {
    renderScene(i / fps);
    if (onProgress && i % 8 === 0) {
      onProgress(Math.round((i / totalFrames) * 100));
    }
    await new Promise((r) => setTimeout(r, frameMs));
  }
  recorder.stop();
  const blob = await stopPromise;
  const url = URL.createObjectURL(blob);

  return {
    id: `demo-${Date.now()}`,
    name: 'Clip de práctica — Headshot.webm',
    url,
    duration,
    width,
    height,
    detectedFps: fps,
    sourceFpsOverride: 60,
    isDemo: true,
    hasAudio: false,
  };
}
