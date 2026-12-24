import express from 'express';
import multer from 'multer';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production' || process.argv.includes('--prod');

const WORK_DIR = path.join(os.tmpdir(), 'camara-lenta-ff');
const SOURCES_DIR = path.join(WORK_DIR, 'sources');
const JOBS_DIR = path.join(WORK_DIR, 'jobs');

fs.mkdirSync(SOURCES_DIR, { recursive: true });
fs.mkdirSync(JOBS_DIR, { recursive: true });

// Detect whether installed ffmpeg supports `-fps_mode cfr` (FFmpeg 5.1+ / 6 / 7 / 8)
// or legacy `-vsync cfr` (FFmpeg 4.x). Avoids `-h full` which overflows execFileSync's
// default 1 MB buffer on Windows FFmpeg 7/8 and wrongly fell back to removed `-vsync`!
function detectCfrArgs(): string[] {
  const probeFlag = (flag: '-fps_mode' | '-vsync'): boolean => {
    try {
      execFileSync(
        'ffmpeg',
        ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'nullsrc=s=16x16:d=0.01', flag, 'cfr', '-f', 'null', '-'],
        { stdio: 'ignore', timeout: 5000 }
      );
      return true;
    } catch {
      return false;
    }
  };

  if (probeFlag('-fps_mode')) return ['-fps_mode', 'cfr'];
  if (probeFlag('-vsync')) return ['-vsync', 'cfr'];

  // Fallback by major version if nullsrc/lavfi is unavailable in a custom build
  try {
    const ver = execFileSync('ffmpeg', ['-hide_banner', '-version'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 4000,
    });
    const m = /ffmpeg version n?(\d+)\./i.exec(ver);
    if (m && Number(m[1]) >= 6) return ['-fps_mode', 'cfr'];
  } catch {
    // ignore
  }

  return [];
}
const CFR_ARGS = detectCfrArgs();

interface VelocityPoint {
  id: string;
  t: number;
  speed: number;
}

interface ClipSegment {
  id: string;
  start: number;
  end: number;
  speed: number;
  useCurve: boolean;
  curvePoints: VelocityPoint[];
  zoom?: number;
  cropOffsetX?: number;
  cropOffsetY?: number;
  color?: ColorSettings;
}

interface AspectSettings {
  mode: 'original' | '9:16' | '16:9' | '1:1';
  blurFill: boolean;
  cropOffsetX?: number;
  cropOffsetY?: number;
  zoom: number;
}

interface ColorSettings {
  brightness: number;
  contrast: number;
  saturation: number;
  vignette: number;
  sharpen: number;
  motionBlur: number;
}

interface RenderRequestBody {
  sourceId: string;
  segments: ClipSegment[];
  engine: 'optical_flow' | 'frame_blend' | 'exact';
  blendStyle?: 'seda' | 'nitida' | 'cine';
  flowQuality: 'fast' | 'balanced' | 'ultra';
  outFps: 30 | 60 | 120 | 240;
  resolution: 'original' | '720p' | '1080p' | '1440p';
  bitrateMbps: number;
  aspect: AspectSettings;
  color: ColorSettings;
  includeAudio?: boolean;
  isPreview?: boolean;
  filenameBase?: string;
}

interface UploadSession {
  id: string;
  filePath: string;
  originalName: string;
  totalSize: number;
  receivedBytes: number;
  createdAt: number;
}

interface SourceRecord {
  id: string;
  filePath: string;
  originalName: string;
  width: number;
  height: number;
  duration: number;
  detectedFps: number;
  hasAudio: boolean;
  codec: string;
  createdAt: number;
}

interface JobRecord {
  id: string;
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  percent: number;
  phase: string;
  etaSeconds: number | null;
  error?: string;
  outputPath?: string;
  outputSizeBytes?: number;
  outputFilename?: string;
  createdAt: number;
  procs: ChildProcess[];
}

const sources = new Map<string, SourceRecord>();
const jobs = new Map<string, JobRecord>();
const uploadSessions = new Map<string, UploadSession>();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getJobMetaPath(jobId: string): string {
  return path.join(JOBS_DIR, `${jobId}.json`);
}

function getJobVideoPath(jobId: string): string {
  return path.join(JOBS_DIR, `${jobId}.mp4`);
}

interface PersistedJobMeta {
  id: string;
  outputFilename: string;
  outputSizeBytes: number;
  createdAt: number;
  isPreview: boolean;
}

async function readJobMetaFromDisk(jobId: string): Promise<PersistedJobMeta | null> {
  if (!UUID_RE.test(jobId)) return null;
  const videoPath = getJobVideoPath(jobId);
  try {
    const stat = await fsp.stat(videoPath);
    if (!stat.isFile() || stat.size < 1024) return null;
    try {
      const raw = await fsp.readFile(getJobMetaPath(jobId), 'utf-8');
      const parsed = JSON.parse(raw) as Partial<PersistedJobMeta>;
      return {
        id: jobId,
        outputFilename: parsed.outputFilename || `camara_lenta_${jobId.slice(0, 8)}.mp4`,
        outputSizeBytes: stat.size,
        createdAt: parsed.createdAt || stat.mtimeMs,
        isPreview: Boolean(parsed.isPreview),
      };
    } catch {
      return {
        id: jobId,
        outputFilename: `camara_lenta_${jobId.slice(0, 8)}.mp4`,
        outputSizeBytes: stat.size,
        createdAt: stat.mtimeMs,
        isPreview: stat.size < 15 * 1024 * 1024,
      };
    }
  } catch {
    return null;
  }
}

// Periodic cleanup of stale temp files older than 30 minutes
setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, src] of sources) {
    if (src.createdAt < cutoff) {
      fsp.unlink(src.filePath).catch(() => {});
      sources.delete(id);
    }
  }
  for (const [id, s] of uploadSessions) {
    if (s.createdAt < cutoff) {
      fsp.unlink(s.filePath).catch(() => {});
      uploadSessions.delete(id);
    }
  }
  for (const [id, job] of jobs) {
    if (job.createdAt < cutoff && job.status !== 'running') {
      if (job.outputPath) fsp.unlink(job.outputPath).catch(() => {});
      fsp.unlink(getJobMetaPath(id)).catch(() => {});
      jobs.delete(id);
    }
  }
}, 5 * 60 * 1000).unref();

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, SOURCES_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase() || '.mp4';
    const safeExt = ['.mp4', '.mov', '.webm', '.mkv', '.avi'].includes(ext) ? ext : '.mp4';
    cb(null, `${crypto.randomUUID()}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 600 * 1024 * 1024 },
});

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function parseFraction(raw: string | undefined): number {
  if (!raw || raw === '0/0') return 0;
  const parts = raw.split('/');
  if (parts.length === 2) {
    const n = Number(parts[0]);
    const d = Number(parts[1]);
    if (Number.isFinite(n) && Number.isFinite(d) && d > 0) return n / d;
  }
  const v = Number(raw);
  return Number.isFinite(v) ? v : 0;
}

function probeVideo(filePath: string): Promise<{
  width: number;
  height: number;
  duration: number;
  detectedFps: number;
  hasAudio: boolean;
  codec: string;
}> {
  return new Promise((resolve, reject) => {
    const args = [
      '-v', 'error',
      '-show_entries', 'stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,duration',
      '-show_entries', 'format=duration',
      '-of', 'json',
      filePath,
    ];
    const p = spawn('ffprobe', args);
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += String(d)));
    p.stderr.on('data', (d) => (stderr += String(d)));
    p.on('error', reject);
    p.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffprobe falló: ${stderr.slice(0, 200)}`));
        return;
      }
      try {
        const json = JSON.parse(stdout) as {
          streams?: Array<{
            codec_type?: string;
            codec_name?: string;
            width?: number;
            height?: number;
            r_frame_rate?: string;
            avg_frame_rate?: string;
            duration?: string;
          }>;
          format?: { duration?: string };
        };
        const streams = json.streams || [];
        const vStream = streams.find((s) => s.codec_type === 'video');
        const hasAudio = streams.some((s) => s.codec_type === 'audio');
        if (!vStream) {
          reject(new Error('El archivo no contiene pista de video.'));
          return;
        }
        const avgFps = parseFraction(vStream.avg_frame_rate);
        const rFps = parseFraction(vStream.r_frame_rate);
        const rawFps = avgFps > 5 && avgFps <= 300 ? avgFps : rFps > 5 && rFps <= 300 ? rFps : 60;
        const duration =
          Number(vStream.duration) || Number(json.format?.duration) || 0;

        resolve({
          width: vStream.width || 1280,
          height: vStream.height || 720,
          duration: Number.isFinite(duration) ? duration : 0,
          detectedFps: Math.round(rawFps * 100) / 100,
          hasAudio,
          codec: vStream.codec_name || 'unknown',
        });
      } catch (err) {
        reject(err);
      }
    });
  });
}

function computeTargetDimensions(
  srcW: number,
  srcH: number,
  mode: AspectSettings['mode'],
  resolution: RenderRequestBody['resolution']
): { width: number; height: number } {
  let targetAspect = srcW / Math.max(1, srcH);
  if (mode === '9:16') targetAspect = 9 / 16;
  else if (mode === '16:9') targetAspect = 16 / 9;
  else if (mode === '1:1') targetAspect = 1;

  let baseShort = Math.min(srcW, srcH);
  if (resolution === '720p') baseShort = 720;
  else if (resolution === '1080p') baseShort = 1080;
  else if (resolution === '1440p') baseShort = 1440;

  // Keep dimensions even for H.264 yuv420p, and snap near-standard widths/heights (e.g. 1918 -> 1920)
  let width: number;
  let height: number;
  if (targetAspect >= 1) {
    height = baseShort;
    width = Math.round(height * targetAspect);
  } else {
    width = baseShort;
    height = Math.round(width / targetAspect);
  }
  width = Math.max(64, Math.round(width / 2) * 2);
  height = Math.max(64, Math.round(height / 2) * 2);
  if (Math.abs(width - 1920) <= 4 && height === 1080) width = 1920;
  if (Math.abs(width - 1280) <= 4 && height === 720) width = 1280;
  if (Math.abs(width - 2560) <= 4 && height === 1440) width = 2560;
  if (Math.abs(height - 1920) <= 4 && width === 1080) height = 1920;
  return { width, height };
}

function evaluateCurve(points: VelocityPoint[], tRaw: number): number {
  if (points.length === 0) return 1;
  const sorted = [...points].sort((a, b) => a.t - b.t);
  const t = clamp(tRaw, 0, 1);
  if (t <= sorted[0].t) return clamp(sorted[0].speed, 0.05, 4);
  if (t >= sorted[sorted.length - 1].t) return clamp(sorted[sorted.length - 1].speed, 0.05, 4);

  let idx = 0;
  for (let i = 0; i < sorted.length - 1; i++) {
    if (t >= sorted[i].t && t <= sorted[i + 1].t) {
      idx = i;
      break;
    }
  }
  const p1 = sorted[idx];
  const p2 = sorted[idx + 1];
  const u = (t - p1.t) / Math.max(1e-6, p2.t - p1.t);
  // Smoothstep curve for natural ramp transitions without overshoot
  const s = u * u * (3 - 2 * u);
  return clamp(p1.speed + (p2.speed - p1.speed) * s, 0.05, 4);
}

interface SubSlice {
  start: number;
  end: number;
  speed: number;
  outDuration: number;
  zoom: number;
  cropOffsetX: number;
  cropOffsetY: number;
  color: ColorSettings;
}

/**
 * Expands user segments into crisp constant-speed slices carrying each segment's
 * own zoom, crop offset, and color adjustments.
 */
function expandSegmentsToSlices(
  segments: ClipSegment[],
  srcDuration: number,
  defaultAspect: AspectSettings,
  defaultColor: ColorSettings
): SubSlice[] {
  const slices: SubSlice[] = [];
  for (const seg of segments) {
    const start = clamp(Number(seg.start) || 0, 0, Math.max(0, srcDuration - 0.02));
    const end = clamp(Number(seg.end) || srcDuration, start + 0.02, srcDuration);
    const dur = end - start;
    const zoom = clamp(Number(seg.zoom ?? defaultAspect.zoom ?? 1), 1, 2);
    const cropOffsetX = clamp(Number(seg.cropOffsetX ?? defaultAspect.cropOffsetX ?? 0), -1, 1);
    const cropOffsetY = clamp(Number(seg.cropOffsetY ?? defaultAspect.cropOffsetY ?? 0), -1, 1);
    const color: ColorSettings = {
      brightness: Number(seg.color?.brightness ?? defaultColor.brightness ?? 0),
      contrast: Number(seg.color?.contrast ?? defaultColor.contrast ?? 1),
      saturation: Number(seg.color?.saturation ?? defaultColor.saturation ?? 1),
      vignette: Number(seg.color?.vignette ?? defaultColor.vignette ?? 0),
      sharpen: Number(seg.color?.sharpen ?? defaultColor.sharpen ?? 0),
      motionBlur: Number(seg.color?.motionBlur ?? defaultColor.motionBlur ?? 0),
    };

    if (!seg.useCurve || !seg.curvePoints || seg.curvePoints.length < 2) {
      const speed = clamp(Number(seg.speed) || 1, 0.05, 4);
      slices.push({ start, end, speed, outDuration: dur / speed, zoom, cropOffsetX, cropOffsetY, color });
      continue;
    }

    // Divide curve clip into smooth sub-slices (~0.25s each, 4..10 slices)
    const count = Math.max(4, Math.min(10, Math.round(dur / 0.25)));
    const dt = dur / count;
    for (let i = 0; i < count; i++) {
      const s0 = start + i * dt;
      const s1 = i === count - 1 ? end : start + (i + 1) * dt;
      const midT = (i + 0.5) / count;
      const speed = evaluateCurve(seg.curvePoints, midT);
      slices.push({
        start: s0,
        end: s1,
        speed,
        outDuration: (s1 - s0) / speed,
        zoom,
        cropOffsetX,
        cropOffsetY,
        color,
      });
    }
  }
  return slices;
}

function buildScaleFilter(
  width: number,
  height: number,
  zoomRaw: number,
  cropOffsetXRaw: number,
  cropOffsetYRaw: number
): string {
  const zoom = clamp(zoomRaw || 1, 1, 2);
  const ox = clamp(cropOffsetXRaw || 0, -1, 1);
  const oy = clamp(cropOffsetYRaw || 0, -1, 1);
  const zW = Math.max(width, Math.round((width * zoom) / 2) * 2);
  const zH = Math.max(height, Math.round((height * zoom) / 2) * 2);
  const cropX = `(iw-${width})*${((1 + ox) * 0.5).toFixed(4)}`;
  const cropY = `(ih-${height})*${((1 + oy) * 0.5).toFixed(4)}`;
  return `scale=${zW}:${zH}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height}:x='${cropX}':y='${cropY}'`;
}

function buildColorFilter(color: ColorSettings, skipTmix: boolean): string {
  const parts: string[] = [];
  if (!skipTmix && color.motionBlur > 0.08) {
    const wCenter = (1 + (1 - clamp(color.motionBlur, 0, 1)) * 3).toFixed(2);
    parts.push(`tmix=frames=3:weights='1 ${wCenter} 1'`);
  }
  if (color.sharpen > 0.02) {
    const amt = clamp(color.sharpen * 1.4, 0.1, 1.5).toFixed(2);
    parts.push(`unsharp=5:5:${amt}:5:5:0.0`);
  }
  const eqParts: string[] = [];
  if (Math.abs(color.brightness) > 0.005) {
    eqParts.push(`brightness=${clamp(color.brightness, -0.4, 0.4).toFixed(3)}`);
  }
  if (Math.abs(color.contrast - 1) > 0.01) {
    eqParts.push(`contrast=${clamp(color.contrast, 0.5, 1.8).toFixed(3)}`);
  }
  if (Math.abs(color.saturation - 1) > 0.01) {
    eqParts.push(`saturation=${clamp(color.saturation, 0, 2.0).toFixed(3)}`);
  }
  if (eqParts.length > 0) parts.push(`eq=${eqParts.join(':')}`);
  if (color.vignette > 0.02) {
    const angle = (0.3 + clamp(color.vignette, 0, 1) * 0.75).toFixed(3);
    parts.push(`vignette=angle=${angle}`);
  }
  return parts.join(',');
}

function buildMotionFilter(
  engine: RenderRequestBody['engine'],
  blendStyle: RenderRequestBody['blendStyle'],
  quality: RenderRequestBody['flowQuality'],
  outFps: number,
  speed: number,
  srcFps: number,
  isPreview: boolean
): string {
  // Interpolate when slowing down OR when user boosts output FPS above source FPS (e.g. 60 -> 120 / 240 FPS)
  const needsUpsample = speed < 0.99 || outFps > srcFps + 4;
  if (!needsUpsample || engine === 'exact') {
    return `fps=${outFps}`;
  }

  if (engine === 'frame_blend') {
    const style = blendStyle || 'seda';
    // Use scene=100 so fast Free Fire flicks, flashes, and red damage numbers NEVER
    // disable interpolation and snap into choppy duplicate frames!
    if (style === 'nitida') {
      return `framerate=fps=${outFps}:interp_start=64:interp_end=192:scene=100,unsharp=5:5:0.55:5:5:0.0`;
    }
    if (style === 'cine') {
      return `framerate=fps=${outFps}:interp_start=0:interp_end=255:scene=100,tmix=frames=3:weights='1 2.2 1',unsharp=5:5:0.35:5:5:0.0`;
    }
    // 'seda' (default): full continuous blend with crisp anti-blur luma sharpening
    return `framerate=fps=${outFps}:interp_start=0:interp_end=255:scene=100,unsharp=5:5:0.42:5:5:0.0`;
  }

  // Optional optical flow mode
  if (isPreview || quality === 'fast') {
    return `minterpolate=fps=${outFps}:mi_mode=mci:mc_mode=obmc:me_mode=bilat:vsbmc=0:mb_size=16:search_param=16:scd=none`;
  }
  if (quality === 'ultra') {
    return `minterpolate=fps=${outFps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1:mb_size=8:search_param=32:me=umh:scd=none`;
  }
  return `minterpolate=fps=${outFps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1:mb_size=16:search_param=24:scd=none`;
}

function runFfmpeg(
  args: string[],
  job: JobRecord,
  onProgressUs: (outTimeUs: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (job.status === 'cancelled') {
      reject(new Error('Cancelado'));
      return;
    }
    const p = spawn('ffmpeg', args);
    job.procs.push(p);

    let stderrTail = '';
    p.stdout.on('data', (chunk) => {
      const lines = String(chunk).split('\n');
      for (const line of lines) {
        if (line.startsWith('out_time_us=')) {
          const val = Number(line.slice('out_time_us='.length).trim());
          if (Number.isFinite(val) && val >= 0) onProgressUs(val);
        }
      }
    });
    p.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + String(chunk)).slice(-1500);
    });
    p.on('error', reject);
    p.on('close', (code) => {
      job.procs = job.procs.filter((cp) => cp !== p);
      if (job.status === 'cancelled') {
        reject(new Error('Cancelado'));
        return;
      }
      if (code === 0) resolve();
      else reject(new Error(`Error de ffmpeg (${code}): ${stderrTail.slice(-300)}`));
    });
  });
}

async function renderJobAsync(job: JobRecord, src: SourceRecord, body: RenderRequestBody) {
  const isPreview = Boolean(body.isPreview);
  const rawFps = Number(body.outFps) || 60;
  const requestedFps: 30 | 60 | 120 | 240 =
    rawFps >= 200 ? 240 : rawFps >= 95 ? 120 : rawFps >= 48 ? 60 : 30;
  const outFps = isPreview ? Math.min(requestedFps, 120) : requestedFps;
  const resolution = isPreview ? '720p' : body.resolution;
  const { width, height } = computeTargetDimensions(
    src.width,
    src.height,
    body.aspect.mode,
    resolution
  );

  // Fast preview cap: keeps preview crisp and responsive even on 1440p 120/240fps BlueStacks clips
  const targetW = isPreview ? Math.min(width, width >= height ? 854 : 480) : width;
  const targetH = isPreview ? Math.min(height, height > width ? 854 : 480) : height;
  const finalW = Math.max(64, Math.round(targetW / 2) * 2);
  const finalH = Math.max(64, Math.round(targetH / 2) * 2);

  // Use smooth quality-targeted VBR instead of rigid CBR so 1080p/1440p 120/240 FPS plays smoothly everywhere
  const preset = isPreview ? 'ultrafast' : 'veryfast';
  const reqBitrate = Math.max(4, Math.min(80, body.bitrateMbps || 32));
  const exportCrf = reqBitrate >= 45 ? '15' : reqBitrate >= 28 ? '17' : '19';
  const maxRateStr = `${Math.min(80, Math.round(reqBitrate * 1.8))}M`;

  const slices = expandSegmentsToSlices(body.segments, src.duration, body.aspect, body.color);
  if (slices.length === 0) {
    throw new Error('No hay clips para renderizar.');
  }

  const totalOutDuration = slices.reduce((a, s) => a + s.outDuration, 0);
  const sliceProgressUs = new Array<number>(slices.length).fill(0);
  const startWall = Date.now();

  const updateJobProgress = (phase: string) => {
    const doneSec = sliceProgressUs.reduce((a, v) => a + v / 1_000_000, 0);
    const pct = Math.min(94, Math.max(2, Math.round((doneSec / Math.max(0.1, totalOutDuration)) * 92) + 2));
    const elapsedSec = (Date.now() - startWall) / 1000;
    const rate = doneSec / Math.max(0.2, elapsedSec);
    const eta = rate > 0.01 ? Math.max(1, Math.round((totalOutDuration - doneSec) / rate)) : null;
    job.percent = Math.max(job.percent, pct);
    job.phase = phase;
    job.etaSeconds = eta;
  };

  job.status = 'running';
  job.phase =
    body.engine === 'frame_blend'
      ? `Aplicando mezcla suave (${outFps} FPS)...`
      : slices.some((s) => s.speed < 0.99)
        ? `Interpolando fotogramas con flujo óptico (${outFps} FPS)...`
        : 'Procesando clips originales...';

  const jobDir = path.join(JOBS_DIR, job.id);
  await fsp.mkdir(jobDir, { recursive: true });

  const useBlurFill =
    body.aspect.mode !== 'original' &&
    body.aspect.blurFill &&
    Math.abs(src.width / src.height - finalW / finalH) > 0.08;

  // Encode video-only MPEG-TS slices (exact 90kHz timescale, zero B-frame DTS glitches)
  // and sample-accurate PCM WAV audio slices, then mux ONCE into a rock-solid MP4.
  const slicePaths: string[] = new Array(slices.length);
  const audioSlicePaths: string[] = new Array(slices.length);
  const keepAudio = Boolean(body.includeAudio && !isPreview && src.hasAudio);
  const maxDim = Math.max(finalW, finalH);
  const h264Level = isPreview ? '4.2' : outFps >= 200 || maxDim > 1920 ? '5.2' : outFps >= 95 ? '5.1' : '4.2';

  // Render slices in parallel (up to 3 concurrent ffmpeg processes)
  const concurrency = Math.min(3, slices.length);
  let cursor = 0;

  const renderSliceWorker = async () => {
    while (cursor < slices.length) {
      if (job.status === 'cancelled') return;
      const idx = cursor++;
      const sl = slices[idx];
      const outPath = path.join(jobDir, `slice_${String(idx).padStart(3, '0')}.ts`);
      slicePaths[idx] = outPath;

      const ptsMult = (1 / sl.speed).toFixed(5);
      const motionFilter = buildMotionFilter(
        body.engine,
        body.blendStyle,
        body.flowQuality,
        outFps,
        sl.speed,
        src.detectedFps,
        isPreview
      );
      const alreadyHasTmix = motionFilter.includes('tmix=');
      const colorFilter = buildColorFilter(sl.color, alreadyHasTmix);
      const scaleSimple = buildScaleFilter(finalW, finalH, sl.zoom, sl.cropOffsetX, sl.cropOffsetY);

      // Pad input read slightly so `framerate` / `minterpolate` ALWAYS has the real next source frame
      // to interpolate against (eliminating frozen tail frames & stutter across curve slices!), then
      // trim strictly to the exact output duration.
      const baseTailPad = Math.min(0.25, Math.max(0.06, 3 / Math.max(15, src.detectedFps)));
      const availableAfter = Math.max(0, src.duration - sl.end);
      const inputDur = (sl.end - sl.start) + Math.min(baseTailPad, availableAfter);

      const postFilters = [
        ...(isPreview && body.engine === 'optical_flow' && sl.speed < 0.99 && src.detectedFps > 65 ? ['fps=60'] : []),
        `setpts=${ptsMult}*(PTS-STARTPTS)`,
        'format=yuv420p',
        motionFilter,
        `trim=duration=${sl.outDuration.toFixed(5)}`,
        'setpts=PTS-STARTPTS',
        ...(colorFilter ? [colorFilter] : []),
        'format=yuv420p',
        'setsar=1',
      ].join(',');

      // Build exact filter_complex so blur-fill vertical 9:16 works seamlessly with per-clip zoom too
      let filterArgs: string[];
      if (useBlurFill) {
        const fgScale = sl.zoom > 1.01
          ? `scale=${Math.round((finalW * sl.zoom) / 2) * 2}:${Math.round((finalH * sl.zoom) / 2) * 2}:force_original_aspect_ratio=decrease:flags=lanczos`
          : `scale=${finalW}:${finalH}:force_original_aspect_ratio=decrease:flags=lanczos`;
        const fc =
          `[0:v]split=2[bg][fg];` +
          `[bg]scale=${finalW}:${finalH}:force_original_aspect_ratio=increase,crop=${finalW}:${finalH},boxblur=20:3,eq=brightness=-0.12:saturation=1.1[bgout];` +
          `[fg]${fgScale}[fgout];` +
          `[bgout][fgout]overlay=(W-w)/2:(H-h)/2,${postFilters}[vout]`;
        filterArgs = ['-filter_complex', fc, '-map', '[vout]'];
      } else {
        filterArgs = ['-vf', `${scaleSimple},${postFilters}`];
      }

      const vArgs: string[] = [
        '-y',
        '-hide_banner',
        '-loglevel', 'error',
        '-progress', 'pipe:1',
        '-ss', sl.start.toFixed(4),
        '-t', inputDur.toFixed(4),
        '-i', src.filePath,
        ...filterArgs,
        '-an',
        '-r', String(outFps),
        ...CFR_ARGS,
        '-c:v', 'libx264',
        '-profile:v', 'high',
        '-level:v', h264Level,
        '-bf', '0',
        '-preset', preset,
        '-pix_fmt', 'yuv420p',
        '-color_range', 'tv',
        '-colorspace', 'bt709',
        '-color_primaries', 'bt709',
        '-color_trc', 'bt709',
        ...(isPreview
          ? ['-crf', '22']
          : ['-crf', exportCrf, '-maxrate', maxRateStr, '-bufsize', maxRateStr]),
        '-f', 'mpegts',
        outPath,
      ];

      await runFfmpeg(vArgs, job, (us) => {
        sliceProgressUs[idx] = Math.min(us, sl.outDuration * 1_000_000);
        updateJobProgress(
          body.engine === 'frame_blend'
            ? `Aplicando mezcla suave (${outFps} FPS)...`
            : sl.speed < 0.99
              ? `Procesando flujo óptico (${outFps} FPS)...`
              : `Procesando clip (${outFps} FPS)...`
        );
      });

      if (keepAudio && job.status !== 'cancelled') {
        const audioPath = path.join(jobDir, `audio_${String(idx).padStart(3, '0')}.wav`);
        audioSlicePaths[idx] = audioPath;
        const durStr = sl.outDuration.toFixed(4);
        const aArgs: string[] =
          sl.speed >= 0.5 && sl.speed <= 2.0
            ? [
                '-y',
                '-hide_banner',
                '-loglevel', 'error',
                '-ss', sl.start.toFixed(4),
                '-t', (sl.end - sl.start).toFixed(4),
                '-i', src.filePath,
                '-vn',
                '-af', `atempo=${sl.speed.toFixed(3)},aresample=48000,apad`,
                '-t', durStr,
                '-ac', '2',
                '-ar', '48000',
                '-c:a', 'pcm_s16le',
                audioPath,
              ]
            : [
                '-y',
                '-hide_banner',
                '-loglevel', 'error',
                '-f', 'lavfi',
                '-t', durStr,
                '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
                '-ac', '2',
                '-ar', '48000',
                '-c:a', 'pcm_s16le',
                audioPath,
              ];
        await runFfmpeg(aArgs, job, () => {});
      }

      sliceProgressUs[idx] = sl.outDuration * 1_000_000;
      updateJobProgress('Procesando clips...');
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => renderSliceWorker()));
  if (job.status === 'cancelled') return;

  const finalPath = path.join(JOBS_DIR, `${job.id}.mp4`);
  job.phase = 'Empaquetando video MP4 final...';
  job.percent = 96;

  const vListPath = path.join(jobDir, 'vconcat.txt');
  await fsp.writeFile(
    vListPath,
    slicePaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'),
    'utf-8'
  );

  const muxArgs: string[] = [
    '-y',
    '-hide_banner',
    '-loglevel', 'error',
    '-f', 'concat',
    '-safe', '0',
    '-i', vListPath,
  ];

  if (keepAudio && audioSlicePaths.every(Boolean)) {
    const aListPath = path.join(jobDir, 'aconcat.txt');
    await fsp.writeFile(
      aListPath,
      audioSlicePaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'),
      'utf-8'
    );
    muxArgs.push('-f', 'concat', '-safe', '0', '-i', aListPath);
    muxArgs.push('-map', '0:v:0', '-map', '1:a:0');
    muxArgs.push('-c:v', 'copy');
    muxArgs.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-ar', '48000');
    muxArgs.push('-shortest');
  } else {
    muxArgs.push('-map', '0:v:0', '-c:v', 'copy', '-an');
  }

  muxArgs.push('-brand', 'isom', '-movflags', '+faststart', finalPath);
  await runFfmpeg(muxArgs, job, () => {});

  // Clean up intermediate slices
  fsp.rm(jobDir, { recursive: true, force: true }).catch(() => {});

  const stat = await fsp.stat(finalPath);
  const safeBase = (body.filenameBase || src.originalName || 'clip')
    .replace(/\.[^/.]+$/, '')
    .replace(/[^\w\-áéíóúñÁÉÍÓÚÑ]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 60);

  job.status = 'done';
  job.percent = 100;
  job.etaSeconds = 0;
  job.phase = isPreview ? 'Vista fluida lista.' : 'Video MP4 exportado y verificado.';
  job.outputPath = finalPath;
  job.outputSizeBytes = stat.size;
  job.outputFilename = `${safeBase || 'clip'}_slowmo_${outFps}fps.mp4`;

  // Persist lightweight metadata sidecar so downloads survive dev server restarts!
  await fsp
    .writeFile(
      getJobMetaPath(job.id),
      JSON.stringify({
        id: job.id,
        outputFilename: job.outputFilename,
        outputSizeBytes: stat.size,
        createdAt: job.createdAt,
        isPreview,
      } satisfies PersistedJobMeta),
      'utf-8'
    )
    .catch(() => {});
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  // Chunked upload flow bypasses reverse-proxy request body limits (supports 500MB+ BlueStacks clips!)
  app.post('/api/upload/init', async (req, res) => {
    try {
      const { filename, totalSize } = (req.body || {}) as { filename?: string; totalSize?: number };
      const ext = path.extname(filename || '').toLowerCase() || '.mp4';
      const safeExt = ['.mp4', '.mov', '.webm', '.mkv', '.avi'].includes(ext) ? ext : '.mp4';
      const uploadId = crypto.randomUUID();
      const filePath = path.join(SOURCES_DIR, `${uploadId}${safeExt}`);
      await fsp.writeFile(filePath, Buffer.alloc(0));
      uploadSessions.set(uploadId, {
        id: uploadId,
        filePath,
        originalName: filename || 'clip.mp4',
        totalSize: Number(totalSize) || 0,
        receivedBytes: 0,
        createdAt: Date.now(),
      });
      res.json({ uploadId });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo iniciar la subida.',
      });
    }
  });

  app.post(
    '/api/upload/chunk/:uploadId',
    express.raw({ type: 'application/octet-stream', limit: '8mb' }),
    async (req, res) => {
      try {
        const session = uploadSessions.get(req.params.uploadId);
        if (!session) {
          res.status(404).json({ error: 'Sesión de subida no encontrada.' });
          return;
        }
        const buf = req.body as Buffer;
        if (!Buffer.isBuffer(buf) || buf.length === 0) {
          res.status(400).json({ error: 'Fragmento vacío.' });
          return;
        }
        await fsp.appendFile(session.filePath, buf);
        session.receivedBytes += buf.length;
        res.json({ receivedBytes: session.receivedBytes });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Error guardando fragmento.',
        });
      }
    }
  );

  app.post('/api/upload/complete/:uploadId', async (req, res) => {
    const session = uploadSessions.get(req.params.uploadId);
    if (!session) {
      res.status(404).json({ error: 'Sesión de subida no encontrada.' });
      return;
    }
    uploadSessions.delete(req.params.uploadId);
    try {
      const meta = await probeVideo(session.filePath);
      const id = crypto.randomUUID();
      sources.set(id, {
        id,
        filePath: session.filePath,
        originalName: session.originalName,
        ...meta,
        createdAt: Date.now(),
      });
      res.json({ sourceId: id, ...meta });
    } catch (err) {
      fsp.unlink(session.filePath).catch(() => {});
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo analizar el video.',
      });
    }
  });

  // Single-request fallback for small files
  app.post('/api/upload', upload.single('video'), async (req, res) => {
    try {
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'No se recibió ningún video.' });
        return;
      }
      const meta = await probeVideo(file.path);
      const id = crypto.randomUUID();
      sources.set(id, {
        id,
        filePath: file.path,
        originalName: file.originalname || 'clip.mp4',
        ...meta,
        createdAt: Date.now(),
      });
      res.json({ sourceId: id, ...meta });
    } catch (err) {
      if (req.file?.path) fsp.unlink(req.file.path).catch(() => {});
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo analizar el video.',
      });
    }
  });

  app.post('/api/render', (req, res) => {
    const body = req.body as RenderRequestBody;
    if (!body?.sourceId || !Array.isArray(body.segments) || body.segments.length === 0) {
      res.status(400).json({ error: 'Faltan datos del clip o los segmentos.' });
      return;
    }
    const src = sources.get(body.sourceId);
    if (!src) {
      res.status(404).json({ error: 'El video ya no está en el servidor. Vuelve a seleccionarlo.' });
      return;
    }

    const jobId = crypto.randomUUID();
    const job: JobRecord = {
      id: jobId,
      status: 'queued',
      percent: 1,
      phase:
        body.engine === 'optical_flow'
          ? 'Preparando motor de flujo óptico...'
          : 'Preparando motor de mezcla suave...',
      etaSeconds: null,
      createdAt: Date.now(),
      procs: [],
    };
    jobs.set(jobId, job);

    renderJobAsync(job, src, body).catch((err) => {
      if (job.status !== 'cancelled') {
        job.status = 'error';
        job.error = err instanceof Error ? err.message : 'Error renderizando el video.';
        job.phase = job.error;
      }
    });

    res.json({ jobId });
  });

  app.get('/api/recent-exports', async (_req, res) => {
    try {
      const files = await fsp.readdir(JOBS_DIR);
      const mp4Ids = files
        .filter((f) => f.endsWith('.mp4'))
        .map((f) => f.slice(0, -4))
        .filter((id) => UUID_RE.test(id));
      const metas = (await Promise.all(mp4Ids.map((id) => readJobMetaFromDisk(id)))).filter(
        (m): m is PersistedJobMeta => Boolean(m && !m.isPreview && m.outputSizeBytes > 100_000)
      );
      metas.sort((a, b) => b.createdAt - a.createdAt);
      res.json({
        exports: metas.slice(0, 4).map((m) => ({
          id: m.id,
          filename: m.outputFilename,
          sizeBytes: m.outputSizeBytes,
          createdAt: m.createdAt,
          fileUrl: `/api/jobs/${m.id}/file`,
        })),
      });
    } catch {
      res.json({ exports: [] });
    }
  });

  app.get('/api/jobs/:jobId', async (req, res) => {
    const job = jobs.get(req.params.jobId);
    if (job) {
      res.json({
        id: job.id,
        status: job.status,
        percent: job.percent,
        phase: job.phase,
        etaSeconds: job.etaSeconds,
        error: job.error,
        outputSizeBytes: job.outputSizeBytes,
        outputFilename: job.outputFilename,
        fileUrl: job.status === 'done' ? `/api/jobs/${job.id}/file` : undefined,
      });
      return;
    }

    const diskMeta = await readJobMetaFromDisk(req.params.jobId);
    if (diskMeta) {
      res.json({
        id: diskMeta.id,
        status: 'done',
        percent: 100,
        phase: 'Video MP4 listo para descargar.',
        etaSeconds: 0,
        outputSizeBytes: diskMeta.outputSizeBytes,
        outputFilename: diskMeta.outputFilename,
        fileUrl: `/api/jobs/${diskMeta.id}/file`,
      });
      return;
    }

    res.status(404).json({ error: 'Trabajo no encontrado.' });
  });

  app.post('/api/jobs/:jobId/cancel', (req, res) => {
    const job = jobs.get(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Trabajo no encontrado.' });
      return;
    }
    job.status = 'cancelled';
    job.phase = 'Cancelado.';
    for (const p of job.procs) {
      try {
        p.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
    job.procs = [];
    res.json({ ok: true });
  });

  // Stream rendered MP4 with strict HTTP Range support (and disk fallback across restarts)
  app.get('/api/jobs/:jobId/file', async (req, res) => {
    const jobId = req.params.jobId;
    if (!UUID_RE.test(jobId)) {
      res.status(400).json({ error: 'Identificador inválido.' });
      return;
    }

    const memJob = jobs.get(jobId);
    let outputPath: string | undefined;
    let outputFilename = `slowmo_${jobId.slice(0, 8)}.mp4`;

    if (memJob && memJob.status === 'done' && memJob.outputPath) {
      outputPath = memJob.outputPath;
      outputFilename = memJob.outputFilename || outputFilename;
    } else {
      const diskMeta = await readJobMetaFromDisk(jobId);
      if (diskMeta) {
        outputPath = getJobVideoPath(jobId);
        outputFilename = diskMeta.outputFilename;
      }
    }

    if (!outputPath) {
      res.status(404).json({ error: 'Video no disponible.' });
      return;
    }

    try {
      const stat = await fsp.stat(outputPath);
      const total = stat.size;
      const download = req.query.download === '1';
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');
      if (download) {
        const name = outputFilename.replace(/"/g, '');
        res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
      }

      const range = req.headers.range;
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
        if (!match) {
          res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
          return;
        }
        const start = match[1] ? parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(total - 1, parseInt(match[2], 10)) : total - 1;
        if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start >= total || end < start) {
          res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
          return;
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(end - start + 1));
        fs.createReadStream(outputPath, { start, end }).pipe(res);
      } else {
        res.setHeader('Content-Length', String(total));
        fs.createReadStream(outputPath).pipe(res);
      }
    } catch {
      res.status(404).json({ error: 'No se encontró el archivo.' });
    }
  });

  if (IS_PROD) {
    const distDir = path.join(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, host: HOST, port: PORT, allowedHosts: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, HOST, () => {
    console.log(`Cámara Lenta FF server listening on http://${HOST}:${PORT}`);
  });
}

void createServer();
