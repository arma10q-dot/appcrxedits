import express from 'express';
import multer from 'multer';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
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

interface ClipKeyframe {
  id: string;
  t: number;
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
  keyframes?: ClipKeyframe[];
  serverSourceId?: string;
}

interface OverlayInput {
  serverSourceId: string;
  timelineStart: number;
  srcStart: number;
  srcEnd: number;
  x: number;
  y: number;
  scale: number;
  opacity: number;
  volume: number;
  muted: boolean;
}

interface AudioTrackInput {
  serverSourceId: string;
  timelineStart: number;
  srcStart: number;
  srcEnd: number;
  volume: number;
  muted: boolean;
}

interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface AspectSettings {
  mode: 'original' | 'free' | '1:1' | '9:16' | '16:9' | '4:5' | '4:3' | '3:4' | '2:3';
  blurFill: boolean;
  cropOffsetX?: number;
  cropOffsetY?: number;
  zoom: number;
  cropRect?: CropRect;
}

interface LightEffect {
  id: string;
  name?: string;
  preset: 'sun';
  type: 'point' | 'directional';
  color: string;
  intensity: number;
  radius: number;
  distance: number;
  ambient: number;
  brightness: number;
  target: 'both' | 'subject' | 'background';
  x: number;
  y: number;
  angle: number;
}

interface ColorSettings {
  brightness: number;
  contrast: number;
  saturation: number;
  vignette: number;
  sharpen: number;
  clarity?: number;
  ultraDetail?: number;
  lights?: LightEffect[];
  motionBlur: number;
}

interface RenderRequestBody {
  sourceId: string;
  segments: ClipSegment[];
  engine: 'optical_flow' | 'frame_blend' | 'exact';
  blendStyle?: 'seda' | 'nitida' | 'cine';
  flowQuality: 'fast' | 'balanced' | 'ultra';
  outFps: 30 | 60 | 120 | 240;
  resolution: 'original' | '720p' | '1080p' | '1440p' | '2160p';
  bitrateMbps: number;
  aspect: AspectSettings;
  color: ColorSettings;
  includeAudio?: boolean;
  overlays?: OverlayInput[];
  audioTracks?: AudioTrackInput[];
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
  hasVideo: boolean;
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

const ALLOWED_MEDIA_EXTS = new Set([
  '.mp4', '.mov', '.webm', '.mkv', '.avi',
  '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac',
]);

function pickSafeMediaExt(filename: string | undefined): string {
  const ext = path.extname(filename || '').toLowerCase() || '.mp4';
  return ALLOWED_MEDIA_EXTS.has(ext) ? ext : '.mp4';
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, SOURCES_DIR),
  filename: (_req, file, cb) => {
    cb(null, `${crypto.randomUUID()}${pickSafeMediaExt(file.originalname)}`);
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
  hasVideo: boolean;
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
        const aStream = streams.find((s) => s.codec_type === 'audio');
        const hasAudio = Boolean(aStream);
        if (!vStream && !hasAudio) {
          reject(new Error('El archivo no contiene pista de video ni audio.'));
          return;
        }
        if (!vStream) {
          const duration = Number(aStream?.duration) || Number(json.format?.duration) || 0;
          resolve({
            width: 0,
            height: 0,
            duration: Number.isFinite(duration) ? duration : 0,
            detectedFps: 0,
            hasAudio: true,
            hasVideo: false,
            codec: aStream?.codec_name || 'audio',
          });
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
          hasVideo: true,
          codec: vStream.codec_name || 'unknown',
        });
      } catch (err) {
        reject(err);
      }
    });
  });
}

function isFullCropRect(crop?: CropRect | null): boolean {
  if (!crop) return true;
  const x = Number(crop.x) || 0;
  const y = Number(crop.y) || 0;
  const w = Number.isFinite(Number(crop.w)) ? Number(crop.w) : 1;
  const h = Number.isFinite(Number(crop.h)) ? Number(crop.h) : 1;
  return x <= 0.004 && y <= 0.004 && w >= 0.992 && h >= 0.992;
}

function resolveCropPixels(srcW: number, srcH: number, crop?: CropRect | null) {
  const safeW = Math.max(16, srcW);
  const safeH = Math.max(16, srcH);
  if (isFullCropRect(crop)) return null;
  const wNorm = clamp(Number.isFinite(Number(crop?.w)) ? Number(crop?.w) : 1, 0.08, 1);
  const hNorm = clamp(Number.isFinite(Number(crop?.h)) ? Number(crop?.h) : 1, 0.08, 1);
  const xNorm = clamp(Number.isFinite(Number(crop?.x)) ? Number(crop?.x) : 0, 0, Math.max(0, 1 - wNorm));
  const yNorm = clamp(Number.isFinite(Number(crop?.y)) ? Number(crop?.y) : 0, 0, Math.max(0, 1 - hNorm));
  const cx = Math.max(0, Math.min(safeW - 16, Math.round((safeW * xNorm) / 2) * 2));
  const cy = Math.max(0, Math.min(safeH - 16, Math.round((safeH * yNorm) / 2) * 2));
  const cw = Math.max(16, Math.min(safeW - cx, Math.round((safeW * wNorm) / 2) * 2));
  const ch = Math.max(16, Math.min(safeH - cy, Math.round((safeH * hNorm) / 2) * 2));
  return { cx, cy, cw, ch };
}

function computeTargetDimensions(
  srcW: number,
  srcH: number,
  mode: AspectSettings['mode'],
  resolution: RenderRequestBody['resolution'],
  cropRect?: CropRect | null
): { width: number; height: number } {
  const cropPx = resolveCropPixels(srcW, srcH, cropRect);
  const effW = cropPx ? cropPx.cw : Math.max(16, srcW);
  const effH = cropPx ? cropPx.ch : Math.max(16, srcH);

  let targetAspect = effW / Math.max(1, effH);
  if (mode === '9:16') targetAspect = 9 / 16;
  else if (mode === '16:9') targetAspect = 16 / 9;
  else if (mode === '1:1') targetAspect = 1;
  else if (mode === '4:5') targetAspect = 4 / 5;
  else if (mode === '4:3') targetAspect = 4 / 3;
  else if (mode === '3:4') targetAspect = 3 / 4;
  else if (mode === '2:3') targetAspect = 2 / 3;

  let baseShort = Math.min(effW, effH);
  if (resolution === '720p') baseShort = 720;
  else if (resolution === '1080p') baseShort = 1080;
  else if (resolution === '1440p') baseShort = 1440;
  else if (resolution === '2160p') baseShort = 2160;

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
  if (Math.abs(width - 3840) <= 4 && height === 2160) width = 3840;
  if (Math.abs(height - 1920) <= 4 && width === 1080) height = 1920;
  if (Math.abs(height - 3840) <= 4 && width === 2160) height = 3840;
  return { width, height };
}

function evaluateCurve(points: VelocityPoint[], tRaw: number): number {
  if (points.length === 0) return 1;
  const sorted = [...points].sort((a, b) => a.t - b.t);
  const t = clamp(tRaw, 0, 1);
  if (t <= sorted[0].t) return clamp(sorted[0].speed, 0.01, 4);
  if (t >= sorted[sorted.length - 1].t) return clamp(sorted[sorted.length - 1].speed, 0.01, 4);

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
  return clamp(p1.speed + (p2.speed - p1.speed) * s, 0.01, 4);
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
  source: SourceRecord;
}

function evaluateKeyframesServer(
  keyframes: ClipKeyframe[] | undefined,
  normT: number
): Omit<ClipKeyframe, 'id' | 't'> | null {
  if (!keyframes || keyframes.length === 0) return null;
  const sorted = [...keyframes].sort((a, b) => a.t - b.t);
  const t = clamp(normT, 0, 1);
  const pick = (k: ClipKeyframe) => ({
    zoom: clamp(Number.isFinite(Number(k.zoom)) ? Number(k.zoom) : 1, 1, 2),
    cropOffsetX: clamp(Number.isFinite(Number(k.cropOffsetX)) ? Number(k.cropOffsetX) : 0, -1, 1),
    cropOffsetY: clamp(Number.isFinite(Number(k.cropOffsetY)) ? Number(k.cropOffsetY) : 0, -1, 1),
    brightness: clamp(Number.isFinite(Number(k.brightness)) ? Number(k.brightness) : 0, -0.35, 0.35),
    contrast: clamp(Number.isFinite(Number(k.contrast)) ? Number(k.contrast) : 1, 0.6, 1.6),
    saturation: clamp(Number.isFinite(Number(k.saturation)) ? Number(k.saturation) : 1, 0, 1.8),
    clarity: clamp(Number.isFinite(Number(k.clarity)) ? Number(k.clarity) : 0, 0, 1),
    vignette: clamp(Number.isFinite(Number(k.vignette)) ? Number(k.vignette) : 0, 0, 1),
    sharpen: clamp(Number.isFinite(Number(k.sharpen)) ? Number(k.sharpen) : 0, 0, 1),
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
  const u = clamp((t - sorted[idx].t) / span, 0, 1);
  const s = u * u * (3 - 2 * u);
  const lerp = (x: number, y: number) => x + (y - x) * s;
  return {
    zoom: lerp(a.zoom, b.zoom),
    cropOffsetX: lerp(a.cropOffsetX, b.cropOffsetX),
    cropOffsetY: lerp(a.cropOffsetY, b.cropOffsetY),
    brightness: lerp(a.brightness, b.brightness),
    contrast: lerp(a.contrast, b.contrast),
    saturation: lerp(a.saturation, b.saturation),
    clarity: lerp(a.clarity, b.clarity),
    vignette: lerp(a.vignette, b.vignette),
    sharpen: lerp(a.sharpen, b.sharpen),
  };
}

/**
 * Expands user segments into crisp constant-speed slices carrying each segment's
 * own source video, zoom, crop offset, color adjustments, and animated keyframes.
 */
function expandSegmentsToSlices(
  segments: ClipSegment[],
  primarySrc: SourceRecord,
  defaultAspect: AspectSettings,
  defaultColor: ColorSettings
): SubSlice[] {
  const slices: SubSlice[] = [];
  for (const seg of segments) {
    const segSrc = (seg.serverSourceId ? sources.get(seg.serverSourceId) : primarySrc) || primarySrc;
    if (!segSrc.hasVideo) continue;
    const srcDuration = segSrc.duration;
    const start = clamp(Number(seg.start) || 0, 0, Math.max(0, srcDuration - 0.02));
    const end = clamp(Number(seg.end) || srcDuration, start + 0.02, srcDuration);
    const dur = end - start;
    const baseZoom = clamp(Number(seg.zoom ?? defaultAspect.zoom ?? 1), 1, 2);
    const baseOffsetX = clamp(Number(seg.cropOffsetX ?? defaultAspect.cropOffsetX ?? 0), -1, 1);
    const baseOffsetY = clamp(Number(seg.cropOffsetY ?? defaultAspect.cropOffsetY ?? 0), -1, 1);
    const rawLights = Array.isArray(seg.color?.lights)
      ? seg.color!.lights
      : Array.isArray(defaultColor.lights)
        ? defaultColor.lights
        : [];
    const baseColor: ColorSettings = {
      brightness: Number(seg.color?.brightness ?? defaultColor.brightness ?? 0),
      contrast: Number(seg.color?.contrast ?? defaultColor.contrast ?? 1),
      saturation: Number(seg.color?.saturation ?? defaultColor.saturation ?? 1),
      vignette: Number(seg.color?.vignette ?? defaultColor.vignette ?? 0),
      sharpen: Number(seg.color?.sharpen ?? defaultColor.sharpen ?? 0),
      clarity: Number(seg.color?.clarity ?? defaultColor.clarity ?? 0),
      ultraDetail: Number(seg.color?.ultraDetail ?? defaultColor.ultraDetail ?? 0),
      lights: rawLights.map((l) => ({ ...l })),
      motionBlur: Number(seg.color?.motionBlur ?? defaultColor.motionBlur ?? 0),
    };

    const hasCurve = Boolean(seg.useCurve && seg.curvePoints && seg.curvePoints.length >= 2);
    const hasKeyframes = Boolean(Array.isArray(seg.keyframes) && seg.keyframes.length >= 2);
    const singleKf = !hasKeyframes && seg.keyframes?.length === 1
      ? evaluateKeyframesServer(seg.keyframes, 0)
      : null;

    if (!hasCurve && !hasKeyframes) {
      const speed = clamp(Number(seg.speed) || 1, 0.01, 4);
      const color: ColorSettings = singleKf
        ? {
            ...baseColor,
            brightness: singleKf.brightness,
            contrast: singleKf.contrast,
            saturation: singleKf.saturation,
            clarity: singleKf.clarity,
            vignette: singleKf.vignette,
            sharpen: singleKf.sharpen,
          }
        : baseColor;
      slices.push({
        start,
        end,
        speed,
        outDuration: dur / speed,
        zoom: singleKf ? singleKf.zoom : baseZoom,
        cropOffsetX: singleKf ? singleKf.cropOffsetX : baseOffsetX,
        cropOffsetY: singleKf ? singleKf.cropOffsetY : baseOffsetY,
        color,
        source: segSrc,
      });
      continue;
    }

    // Divide curve / keyframed clip into smooth sub-slices (max 16 per segment)
    const count = hasKeyframes
      ? Math.max(6, Math.min(16, Math.round(dur / 0.16)))
      : Math.max(4, Math.min(10, Math.round(dur / 0.25)));
    const dt = dur / count;
    for (let i = 0; i < count; i++) {
      const s0 = start + i * dt;
      const s1 = i === count - 1 ? end : start + (i + 1) * dt;
      const midT = (i + 0.5) / count;
      const speed = hasCurve
        ? evaluateCurve(seg.curvePoints, midT)
        : clamp(Number(seg.speed) || 1, 0.01, 4);
      const kf = hasKeyframes ? evaluateKeyframesServer(seg.keyframes, midT) : null;
      const color: ColorSettings = kf
        ? {
            ...baseColor,
            brightness: kf.brightness,
            contrast: kf.contrast,
            saturation: kf.saturation,
            clarity: kf.clarity,
            vignette: kf.vignette,
            sharpen: kf.sharpen,
          }
        : baseColor;
      slices.push({
        start: s0,
        end: s1,
        speed,
        outDuration: (s1 - s0) / speed,
        zoom: kf ? kf.zoom : baseZoom,
        cropOffsetX: kf ? kf.cropOffsetX : baseOffsetX,
        cropOffsetY: kf ? kf.cropOffsetY : baseOffsetY,
        color,
        source: segSrc,
      });
    }
  }
  return slices;
}

// Pure-Node PNG encoder & lighting overlay generator (zero external dependencies)
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRgbPng(width: number, height: number, rgb: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB (smaller & faster for screen blend)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowSize = width * 3;
  const raw = Buffer.alloc((rowSize + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (rowSize + 1)] = 0; // filter None
    const srcOff = y * rowSize;
    const dstOff = y * (rowSize + 1) + 1;
    Buffer.from(rgb.buffer, rgb.byteOffset + srcOff, rowSize).copy(raw, dstOff);
  }
  const idat = zlib.deflateSync(raw, { level: 3 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function parseHexRgbServer(hex: string): [number, number, number] {
  const clean = (hex || '#FFFFFF').trim().replace('#', '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
  }
  return [255, 255, 255];
}

async function generateLightOverlayPng(
  targetW: number,
  targetH: number,
  lights: LightEffect[],
  outPath: string
): Promise<boolean> {
  if (!lights || lights.length === 0) return false;
  const maxSide = 480;
  const ratio = Math.max(1, targetW) / Math.max(1, targetH);
  const w = ratio >= 1 ? maxSide : Math.max(64, Math.round((maxSide * ratio) / 2) * 2);
  const h = ratio >= 1 ? Math.max(64, Math.round((maxSide / ratio) / 2) * 2) : maxSide;
  const out = new Uint8Array(w * h * 3);

  const maxDim = Math.max(w, h);
  const halfW = w * 0.5;
  const halfH = h * 0.5;
  const invDiag = 1 / Math.max(1, Math.hypot(halfW, halfH));
  const c01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

  const s01 = (v: unknown, fb: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? c01(n) : fb;
  };

  for (const light of lights) {
    if (!light) continue;
    const intensity = s01(light.intensity, 0.5);
    const brightness = s01(light.brightness, 0.6);
    const ambient = s01(light.ambient, 0.35);
    if (intensity <= 0.005 && ambient <= 0.005) continue;

    const [lr, lg, lb] = parseHexRgbServer(light.color);
    const lx = s01(light.x, 0.25) * w;
    const ly = s01(light.y, 0.25) * h;
    const radVal = s01(light.radius, 0.55);
    const distVal = s01(light.distance, 0.7);
    const radPx = Math.max(0.12, 0.14 + radVal * 0.85) * maxDim;
    const distPx = Math.max(0.22, 0.28 + distVal * 1.15) * maxDim;
    const angleNum = Number(light.angle);
    const radAngle = ((Number.isFinite(angleNum) ? angleNum : 45) * Math.PI) / 180;
    const dirX = Math.cos(radAngle);
    const dirY = Math.sin(radAngle);
    const isDirectional = light.type === 'directional';
    const target = light.target || 'both';

    const mainGain = (0.28 + intensity * 0.72) * (0.45 + brightness * 0.65);
    const ambientGain = ambient * (0.08 + intensity * 0.16);
    const spreadRad = 0.32 + radVal * 0.52;
    const invRadSq = 1 / (radPx * radPx);

    for (let y = 0; y < h; y++) {
      const dy = y - ly;
      const nyC = (y - halfH) * invDiag;
      const rowOff = y * w * 3;
      for (let x = 0; x < w; x++) {
        const dx = x - lx;
        const dSq = dx * dx + dy * dy;

        let targetW = 1.0;
        if (target !== 'both') {
          const nxC = (x - halfW) * invDiag;
          const centerDist = Math.sqrt(nxC * nxC + nyC * nyC);
          targetW =
            target === 'subject'
              ? c01(1.15 - centerDist * 1.15)
              : c01(0.18 + centerDist * 1.05);
        }

        let e = 0;
        if (!isDirectional) {
          const glow = Math.exp(-dSq * invRadSq * 2.1);
          const core = Math.exp(-dSq * invRadSq * 10.5) * (0.35 + brightness * 0.65);
          const theta = Math.atan2(dy, dx);
          const sunRays = 0.86 + 0.14 * Math.sin(theta * 9 + radAngle);
          e = (glow * 0.88 * sunRays + core * 0.82) * mainGain;
        } else {
          const along = dx * dirX + dy * dirY;
          const perp = -dx * dirY + dy * dirX;
          const originGlow = Math.exp(-dSq * invRadSq * 5.2) * (0.45 + brightness * 0.45);
          let shaft = 0;
          if (along > -radPx * 0.28) {
            const forward = Math.max(0, along + radPx * 0.28);
            const coneW = radPx * 0.18 + forward * Math.tan(spreadRad);
            const acrossNorm = Math.abs(perp) / Math.max(1, coneW);
            const lateralFalloff = Math.exp(-acrossNorm * acrossNorm * 1.75);
            const lenNorm = forward / distPx;
            const axialFalloff = Math.exp(-lenNorm * lenNorm * 1.45);
            const rayCoord = perp / Math.max(18, forward * 0.25 + radPx * 0.32);
            const rayMod = 0.62 + 0.38 * Math.pow(0.5 + 0.5 * Math.sin(rayCoord * 2.4 + 0.8), 1.6);
            shaft = lateralFalloff * axialFalloff * rayMod * 1.05;
          }
          e = (originGlow + shaft) * mainGain;
        }

        const total = (e + ambientGain) * targetW;
        if (total <= 0.002) continue;

        const idx = rowOff + x * 3;
        const whiteLift = brightness > 0.35 && e > 0.45 ? c01((e - 0.45) * brightness * 0.45) : 0;
        const sr = (lr + (255 - lr) * whiteLift) * total;
        const sg = (lg + (255 - lg) * whiteLift) * total;
        const sb = (lb + (255 - lb) * whiteLift) * total;

        const nr = 255 - ((255 - out[idx]) * (255 - Math.min(255, sr))) / 255;
        const ng = 255 - ((255 - out[idx + 1]) * (255 - Math.min(255, sg))) / 255;
        const nb = 255 - ((255 - out[idx + 2]) * (255 - Math.min(255, sb))) / 255;
        out[idx] = nr > 255 ? 255 : nr | 0;
        out[idx + 1] = ng > 255 ? 255 : ng | 0;
        out[idx + 2] = nb > 255 ? 255 : nb | 0;
      }
    }
  }

  await fsp.writeFile(outPath, encodeRgbPng(w, h, out));
  return true;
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
  const clarity = clamp(color.clarity ?? 0, 0, 1);
  const ultraDetail = clamp(color.ultraDetail ?? 0, 0, 1);
  if (!skipTmix && color.motionBlur > 0.08) {
    const wCenter = (1 + (1 - clamp(color.motionBlur, 0, 1)) * 3).toFixed(2);
    parts.push(`tmix=frames=3:weights='1 ${wCenter} 1'`);
  }
  // Remove compression blocking/mosquito noise BEFORE sharpening so zoom reveals clean textures instead of blocks!
  if (ultraDetail > 0.04) {
    const lumaS = (0.8 + ultraDetail * 1.6).toFixed(2);
    const chromaS = (0.9 + ultraDetail * 1.8).toFixed(2);
    const lumaT = (1.0 + ultraDetail * 2.2).toFixed(2);
    const chromaT = (1.1 + ultraDetail * 2.4).toFixed(2);
    parts.push(`hqdn3d=${lumaS}:${chromaS}:${lumaT}:${chromaT}`);
    // Contrast Adaptive Sharpening (CAS) brings out razor micro-detail without ugly ringing halos
    parts.push(`cas=strength=${clamp(0.2 + ultraDetail * 0.72, 0, 1).toFixed(2)}`);
  }
  if (color.sharpen > 0.02 || clarity > 0.02) {
    const amt = clamp(color.sharpen * 1.4 + clarity * 0.55, 0.1, 2.0).toFixed(2);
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
  if (clarity > 0.02) {
    const y1 = clamp(0.25 - clarity * 0.065, 0.12, 0.25).toFixed(3);
    const y2 = clamp(0.75 + clarity * 0.075, 0.75, 0.88).toFixed(3);
    parts.push(`curves=all='0/0 0.25/${y1} 0.5/0.5 0.75/${y2} 1/1'`);
  }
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

  // Optional optical flow mode (use fast frame blend on ultra-slow preview < 0.08x so it stays snappy)
  if (isPreview && speed < 0.08) {
    return `framerate=fps=${outFps}:interp_start=0:interp_end=255:scene=100,unsharp=5:5:0.4:5:5:0.0`;
  }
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
    resolution,
    body.aspect.cropRect
  );

  // Fast preview cap: keeps preview crisp and responsive even on 1440p 120/240fps BlueStacks clips
  const targetW = isPreview ? Math.min(width, width >= height ? 854 : 480) : width;
  const targetH = isPreview ? Math.min(height, height > width ? 854 : 480) : height;
  const finalW = Math.max(64, Math.round(targetW / 2) * 2);
  const finalH = Math.max(64, Math.round(targetH / 2) * 2);

  // Preserve full megapixels with tuned CRF & headroom; avoid OOM on 4K 240 FPS
  const maxDim = Math.max(finalW, finalH);
  const isHeavyEncode = !isPreview && (maxDim >= 1900 || outFps >= 120);
  const isUltraHeavyEncode = !isPreview && maxDim >= 1900 && outFps >= 120;
  const preset = isPreview ? 'ultrafast' : isUltraHeavyEncode ? 'superfast' : 'veryfast';
  const exportThreads = String(Math.max(1, Math.min(maxDim >= 1900 ? 2 : 3, os.cpus().length)));
  const reqBitrate = Math.max(4, Math.min(100, body.bitrateMbps || 32));
  const exportCrf =
    reqBitrate >= 70 ? '12' : reqBitrate >= 45 ? '14' : reqBitrate >= 28 ? '16' : '18';
  const maxRateStr =
    reqBitrate >= 70 ? '160M' : `${Math.min(120, Math.round(reqBitrate * 1.8))}M`;

  const slices = expandSegmentsToSlices(body.segments, src, body.aspect, body.color);
  if (slices.length === 0) {
    throw new Error('No hay clips para renderizar.');
  }

  const totalOutDuration = slices.reduce((a, s) => a + s.outDuration, 0);
  const maxAllowedDuration = isPreview ? 180 : 600;
  if (!Number.isFinite(totalOutDuration) || totalOutDuration > maxAllowedDuration) {
    throw new Error(
      isPreview
        ? 'El tramo a 0.01×–0.05× es demasiado largo para vista previa (máx. 3 min). Recórtalo un poco.'
        : 'La duración final supera los 10 minutos. Recorta el tramo en velocidades 0.01×–0.05×.'
    );
  }
  const sliceProgressUs = new Array<number>(slices.length).fill(0);
  const startWall = Date.now();

  const updateJobProgress = (phase: string) => {
    const doneSec = sliceProgressUs.reduce((a, v) => a + v / 1_000_000, 0);
    const pct = Math.min(88, Math.max(2, Math.round((doneSec / Math.max(0.1, totalOutDuration)) * 86) + 2));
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

  // Resolve valid overlays & extra audio tracks
  const resolvedOverlays = (body.overlays || [])
    .map((ov) => {
      const ovSrc = sources.get(ov.serverSourceId);
      if (!ovSrc) return null;
      const srcStart = clamp(Number(ov.srcStart) || 0, 0, Math.max(0, ovSrc.duration - 0.02));
      const srcEnd = clamp(Number(ov.srcEnd) || ovSrc.duration, srcStart + 0.02, ovSrc.duration);
      const timelineStart = clamp(Number(ov.timelineStart) || 0, 0, Math.max(0, totalOutDuration - 0.02));
      const dur = Math.min(srcEnd - srcStart, totalOutDuration - timelineStart);
      if (dur <= 0.02) return null;
      const scale = clamp(Number(ov.scale) || 0.35, 0.08, 2.5);
      const ovW = ovSrc.hasVideo ? Math.max(16, Math.round((finalW * scale) / 2) * 2) : 0;
      const ovH = ovSrc.hasVideo
        ? Math.max(16, Math.round((ovW * (ovSrc.height / Math.max(1, ovSrc.width))) / 2) * 2)
        : 0;
      const x = Number.isFinite(Number(ov.x)) ? Number(ov.x) : 0.5;
      const y = Number.isFinite(Number(ov.y)) ? Number(ov.y) : 0.5;
      const ovX = Math.round(x * finalW - ovW / 2);
      const ovY = Math.round(y * finalH - ovH / 2);
      const opacity = clamp(Number(ov.opacity) ?? 1, 0, 1);
      const isVisible =
        ovSrc.hasVideo &&
        opacity > 0.02 &&
        ovX + ovW > 0 &&
        ovX < finalW &&
        ovY + ovH > 0 &&
        ovY < finalH;
      return {
        src: ovSrc,
        timelineStart,
        timelineEnd: timelineStart + dur,
        srcStart,
        srcEnd: srcStart + dur,
        dur,
        ovW,
        ovH,
        ovX,
        ovY,
        opacity,
        volume: clamp(Number(ov.volume) ?? 1, 0, 2),
        muted: Boolean(ov.muted),
        isVisible,
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  const resolvedAudioTracks = (body.audioTracks || [])
    .map((at) => {
      const atSrc = sources.get(at.serverSourceId);
      if (!atSrc || !atSrc.hasAudio) return null;
      const srcStart = clamp(Number(at.srcStart) || 0, 0, Math.max(0, atSrc.duration - 0.02));
      const srcEnd = clamp(Number(at.srcEnd) || atSrc.duration, srcStart + 0.02, atSrc.duration);
      const timelineStart = clamp(Number(at.timelineStart) || 0, 0, Math.max(0, totalOutDuration - 0.02));
      const dur = Math.min(srcEnd - srcStart, totalOutDuration - timelineStart);
      if (dur <= 0.02) return null;
      return {
        src: atSrc,
        timelineStart,
        srcStart,
        srcEnd: srcStart + dur,
        dur,
        volume: clamp(Number(at.volume) ?? 1, 0, 2),
        muted: Boolean(at.muted),
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x && !x.muted && x.volume > 0.005));

  const visibleOverlays = resolvedOverlays.filter((o) => o.isVisible);
  const audibleOverlays = resolvedOverlays.filter(
    (o) => o.src.hasAudio && !o.muted && o.volume > 0.005
  );

  // Encode video-only MPEG-TS slices (exact 90kHz timescale, zero B-frame DTS glitches)
  // and sample-accurate PCM WAV audio slices, then composite overlays & mix audio into a rock-solid MP4.
  const slicePaths: string[] = new Array(slices.length);
  const audioSlicePaths: string[] = new Array(slices.length);
  const hasAnyMainAudio = slices.some((s) => s.source.hasAudio);
  const keepMainAudio = Boolean(body.includeAudio && !isPreview && hasAnyMainAudio);
  // Only cap H.264 level for <=1080p 120 FPS; omit for 4K/240 FPS so libx264 auto-picks valid Level 6.0/6.1/6.2
  const levelArgs: string[] = isPreview
    ? ['-level:v', '4.2']
    : maxDim <= 1920 && outFps <= 120
      ? ['-level:v', outFps >= 95 ? '5.1' : '4.2']
      : [];

  // Run 1 encoder at a time for heavy 1080p+ / 120+ FPS renders to prevent OOM crashes in 4 GB containers
  const concurrency = isHeavyEncode ? 1 : Math.min(2, slices.length);
  let cursor = 0;

  const renderSliceWorker = async () => {
    while (cursor < slices.length) {
      if (job.status === 'cancelled') return;
      const idx = cursor++;
      const sl = slices[idx];
      const slSrc = sl.source;
      const outPath = path.join(jobDir, `slice_${String(idx).padStart(3, '0')}.ts`);
      slicePaths[idx] = outPath;

      const ptsMult = (1 / sl.speed).toFixed(5);
      const motionFilter = buildMotionFilter(
        body.engine,
        body.blendStyle,
        body.flowQuality,
        outFps,
        sl.speed,
        slSrc.detectedFps,
        isPreview
      );
      const alreadyHasTmix = motionFilter.includes('tmix=');
      const colorFilter = buildColorFilter(sl.color, alreadyHasTmix);
      const scaleSimple = buildScaleFilter(finalW, finalH, sl.zoom, sl.cropOffsetX, sl.cropOffsetY);

      const cropPx = resolveCropPixels(slSrc.width, slSrc.height, body.aspect.cropRect);
      const preCropFilter = cropPx ? `crop=${cropPx.cw}:${cropPx.ch}:${cropPx.cx}:${cropPx.cy}` : '';
      const effSrcW = cropPx ? cropPx.cw : slSrc.width;
      const effSrcH = cropPx ? cropPx.ch : slSrc.height;

      const useBlurFill =
        body.aspect.mode !== 'original' &&
        body.aspect.mode !== 'free' &&
        body.aspect.blurFill &&
        Math.abs(effSrcW / Math.max(1, effSrcH) - finalW / finalH) > 0.08;

      // Pad input read slightly so `framerate` / `minterpolate` ALWAYS has the real next source frame
      // to interpolate against (eliminating frozen tail frames & stutter across curve slices!), then
      // trim strictly to the exact output duration.
      const baseTailPad = Math.min(0.25, Math.max(0.06, 3 / Math.max(15, slSrc.detectedFps)));
      const availableAfter = Math.max(0, slSrc.duration - sl.end);
      const inputDur = (sl.end - sl.start) + Math.min(baseTailPad, availableAfter);

      // Optional per-slice lighting PNG generated cleanly in pure Node and screen-blended in RGB (gbrp)
      const lightPngPath = path.join(jobDir, `light_${String(idx).padStart(3, '0')}.png`);
      const hasLights = await generateLightOverlayPng(
        finalW,
        finalH,
        sl.color.lights ?? [],
        lightPngPath
      );

      const postFiltersCore = [
        ...(isPreview && body.engine === 'optical_flow' && sl.speed < 0.99 && slSrc.detectedFps > 65 ? ['fps=60'] : []),
        `setpts=${ptsMult}*(PTS-STARTPTS)`,
        'format=yuv420p',
        motionFilter,
        `trim=duration=${sl.outDuration.toFixed(5)}`,
        'setpts=PTS-STARTPTS',
        ...(colorFilter ? [colorFilter] : []),
      ].join(',');

      let extraInputs: string[] = [];
      let filterArgs: string[];
      if (hasLights) {
        extraInputs = ['-loop', '1', '-i', lightPngPath];
        if (useBlurFill) {
          const fgScale = sl.zoom > 1.01
            ? `scale=${Math.round((finalW * sl.zoom) / 2) * 2}:${Math.round((finalH * sl.zoom) / 2) * 2}:force_original_aspect_ratio=decrease:flags=lanczos`
            : `scale=${finalW}:${finalH}:force_original_aspect_ratio=decrease:flags=lanczos`;
          const prePrefix = preCropFilter ? `${preCropFilter},` : '';
          const fc =
            `[0:v]${prePrefix}split=2[bg][fg];` +
            `[bg]scale=${finalW}:${finalH}:force_original_aspect_ratio=increase,crop=${finalW}:${finalH},boxblur=20:3,eq=brightness=-0.12:saturation=1.1[bgout];` +
            `[fg]${fgScale}[fgout];` +
            `[bgout][fgout]overlay=(W-w)/2:(H-h)/2,${postFiltersCore},format=gbrp[vbase];` +
            `[1:v]scale=${finalW}:${finalH}:flags=bilinear,fps=${outFps},setpts=PTS-STARTPTS,format=gbrp[vlight];` +
            `[vbase][vlight]blend=all_mode=screen:shortest=1,format=yuv420p,setsar=1[vout]`;
          filterArgs = ['-filter_complex', fc, '-map', '[vout]'];
        } else {
          const cropPrefix = preCropFilter ? `${preCropFilter},` : '';
          const fc =
            `[0:v]${cropPrefix}${scaleSimple},${postFiltersCore},format=gbrp[vbase];` +
            `[1:v]scale=${finalW}:${finalH}:flags=bilinear,fps=${outFps},setpts=PTS-STARTPTS,format=gbrp[vlight];` +
            `[vbase][vlight]blend=all_mode=screen:shortest=1,format=yuv420p,setsar=1[vout]`;
          filterArgs = ['-filter_complex', fc, '-map', '[vout]'];
        }
      } else if (useBlurFill) {
        const fgScale = sl.zoom > 1.01
          ? `scale=${Math.round((finalW * sl.zoom) / 2) * 2}:${Math.round((finalH * sl.zoom) / 2) * 2}:force_original_aspect_ratio=decrease:flags=lanczos`
          : `scale=${finalW}:${finalH}:force_original_aspect_ratio=decrease:flags=lanczos`;
        const prePrefix = preCropFilter ? `${preCropFilter},` : '';
        const fc =
          `[0:v]${prePrefix}split=2[bg][fg];` +
          `[bg]scale=${finalW}:${finalH}:force_original_aspect_ratio=increase,crop=${finalW}:${finalH},boxblur=20:3,eq=brightness=-0.12:saturation=1.1[bgout];` +
          `[fg]${fgScale}[fgout];` +
          `[bgout][fgout]overlay=(W-w)/2:(H-h)/2,${postFiltersCore},format=yuv420p,setsar=1[vout]`;
        filterArgs = ['-filter_complex', fc, '-map', '[vout]'];
      } else {
        const cropPrefix = preCropFilter ? `${preCropFilter},` : '';
        filterArgs = ['-vf', `${cropPrefix}${scaleSimple},${postFiltersCore},format=yuv420p,setsar=1`];
      }

      const vArgs: string[] = [
        '-y',
        '-hide_banner',
        '-loglevel', 'error',
        '-progress', 'pipe:1',
        '-ss', sl.start.toFixed(4),
        '-t', inputDur.toFixed(4),
        '-i', slSrc.filePath,
        ...extraInputs,
        ...filterArgs,
        '-an',
        '-r', String(outFps),
        ...CFR_ARGS,
        '-c:v', 'libx264',
        '-profile:v', 'high',
        ...levelArgs,
        '-threads', exportThreads,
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

      if (keepMainAudio && job.status !== 'cancelled') {
        const audioPath = path.join(jobDir, `audio_${String(idx).padStart(3, '0')}.wav`);
        audioSlicePaths[idx] = audioPath;
        const durStr = sl.outDuration.toFixed(4);
        const aArgs: string[] =
          slSrc.hasAudio && sl.speed >= 0.5 && sl.speed <= 2.0
            ? [
                '-y',
                '-hide_banner',
                '-loglevel', 'error',
                '-ss', sl.start.toFixed(4),
                '-t', (sl.end - sl.start).toFixed(4),
                '-i', slSrc.filePath,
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

  const vListPath = path.join(jobDir, 'vconcat.txt');
  await fsp.writeFile(
    vListPath,
    slicePaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'),
    'utf-8'
  );

  // Build video base path (either directly concatenated or composited with visible overlays)
  let videoSourcePath = '';
  let videoSourceArgs: string[] = [];

  if (visibleOverlays.length > 0 && !isPreview) {
    job.phase = `Aplicando superposiciones (${visibleOverlays.length})...`;
    job.percent = 91;
    const baseVideoPath = path.join(jobDir, 'base_video.mp4');
    await runFfmpeg(
      [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-f', 'concat', '-safe', '0', '-i', vListPath,
        '-map', '0:v:0', '-c:v', 'copy', '-an', baseVideoPath,
      ],
      job,
      () => {}
    );

    const compPath = path.join(jobDir, 'composited_video.mp4');
    const compArgs: string[] = ['-y', '-hide_banner', '-loglevel', 'error', '-i', baseVideoPath];
    const fcParts: string[] = [];
    let prevLabel = '0:v';

    visibleOverlays.forEach((ov, i) => {
      const inpIdx = i + 1;
      compArgs.push(
        '-ss', ov.srcStart.toFixed(4),
        '-t', ov.dur.toFixed(4),
        '-i', ov.src.filePath
      );
      const ovLabel = `ov${i}`;
      const nextLabel = i === visibleOverlays.length - 1 ? 'vout' : `vx${i}`;
      const alphaPart = ov.opacity < 0.99
        ? `,colorchannelmixer=aa=${ov.opacity.toFixed(3)}`
        : '';
      fcParts.push(
        `[${inpIdx}:v]setpts=PTS-STARTPTS+${ov.timelineStart.toFixed(4)}/TB,scale=${ov.ovW}:${ov.ovH}:flags=lanczos,format=yuva420p${alphaPart}[${ovLabel}]`
      );
      fcParts.push(
        `[${prevLabel}][${ovLabel}]overlay=x=${ov.ovX}:y=${ov.ovY}:eof_action=pass:shortest=0:enable='between(t,${ov.timelineStart.toFixed(4)},${ov.timelineEnd.toFixed(4)})'[${nextLabel}]`
      );
      prevLabel = nextLabel;
    });

    compArgs.push(
      '-filter_complex', fcParts.join(';'),
      '-map', '[vout]',
      '-an',
      '-r', String(outFps),
      ...CFR_ARGS,
      '-c:v', 'libx264',
      '-profile:v', 'high',
      ...levelArgs,
      '-threads', exportThreads,
      '-bf', '0',
      '-preset', preset,
      '-pix_fmt', 'yuv420p',
      '-color_range', 'tv',
      '-colorspace', 'bt709',
      '-color_primaries', 'bt709',
      '-color_trc', 'bt709',
      '-crf', exportCrf,
      '-maxrate', maxRateStr,
      '-bufsize', maxRateStr,
      compPath
    );
    await runFfmpeg(compArgs, job, () => {});
    videoSourcePath = compPath;
    videoSourceArgs = ['-i', compPath];
  } else {
    videoSourcePath = vListPath;
    videoSourceArgs = ['-f', 'concat', '-safe', '0', '-i', vListPath];
  }

  const finalPath = path.join(JOBS_DIR, `${job.id}.mp4`);
  job.phase = 'Empaquetando video MP4 final...';
  job.percent = 96;

  // Build mixed audio track if main audio, overlay audio (even if off-frame!), or extra audio tracks exist
  const hasAnyExtraAudio = !isPreview && (audibleOverlays.length > 0 || resolvedAudioTracks.length > 0);
  const muxArgs: string[] = ['-y', '-hide_banner', '-loglevel', 'error', ...videoSourceArgs];

  if (hasAnyExtraAudio) {
    job.phase = 'Mezclando pistas de audio...';
    let mainAudioFile: string | null = null;
    if (keepMainAudio && audioSlicePaths.every(Boolean)) {
      const aListPath = path.join(jobDir, 'aconcat.txt');
      await fsp.writeFile(
        aListPath,
        audioSlicePaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'),
        'utf-8'
      );
      mainAudioFile = aListPath;
    }

    const mixArgs: string[] = ['-y', '-hide_banner', '-loglevel', 'error'];
    const mixFc: string[] = [];
    const mixLabels: string[] = [];
    let nextInputIdx = 0;

    // Input 0: anchor silence matching exact totalOutDuration so amix duration=first never cuts short or overruns
    mixArgs.push(
      '-f', 'lavfi',
      '-t', totalOutDuration.toFixed(4),
      '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000'
    );
    const anchorIdx = nextInputIdx++;
    mixFc.push(`[${anchorIdx}:a]aformat=sample_rates=48000:channel_layouts=stereo[abase]`);
    mixLabels.push('[abase]');

    if (mainAudioFile) {
      mixArgs.push('-f', 'concat', '-safe', '0', '-i', mainAudioFile);
      const mIdx = nextInputIdx++;
      mixFc.push(
        `[${mIdx}:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:${totalOutDuration.toFixed(4)},asetpts=PTS-STARTPTS[amain]`
      );
      mixLabels.push('[amain]');
    }

    const addDelayedAudio = (
      filePath: string,
      srcStart: number,
      dur: number,
      timelineStart: number,
      volume: number,
      tag: string
    ) => {
      mixArgs.push(
        '-ss', srcStart.toFixed(4),
        '-t', dur.toFixed(4),
        '-i', filePath
      );
      const aIdx = nextInputIdx++;
      const delayMs = Math.max(0, Math.round(timelineStart * 1000));
      const delayPart = delayMs > 0 ? `,adelay=${delayMs}|${delayMs}` : '';
      mixFc.push(
        `[${aIdx}:a]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,volume=${volume.toFixed(3)}${delayPart}[${tag}]`
      );
      mixLabels.push(`[${tag}]`);
    };

    audibleOverlays.forEach((ov, i) => {
      addDelayedAudio(ov.src.filePath, ov.srcStart, ov.dur, ov.timelineStart, ov.volume, `aov${i}`);
    });
    resolvedAudioTracks.forEach((at, i) => {
      addDelayedAudio(at.src.filePath, at.srcStart, at.dur, at.timelineStart, at.volume, `atr${i}`);
    });

    // Scale inputs explicitly only if amix normalize isn't set; FFmpeg 4.4+ supports normalize=0
    const mixedWavPath = path.join(jobDir, 'mixed_audio.wav');
    mixFc.push(
      `${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]`
    );
    mixArgs.push(
      '-filter_complex', mixFc.join(';'),
      '-map', '[aout]',
      '-ac', '2',
      '-ar', '48000',
      '-c:a', 'pcm_s16le',
      mixedWavPath
    );
    await runFfmpeg(mixArgs, job, () => {});

    muxArgs.push('-i', mixedWavPath);
    muxArgs.push('-map', '0:v:0', '-map', '1:a:0');
    muxArgs.push('-c:v', 'copy');
    muxArgs.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-ar', '48000');
    muxArgs.push('-shortest');
  } else if (keepMainAudio && audioSlicePaths.every(Boolean)) {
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

  void videoSourcePath;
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
      const safeExt = pickSafeMediaExt(filename);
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
      fsp.rm(path.join(JOBS_DIR, job.id), { recursive: true, force: true }).catch(() => {});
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
    // Vite 8 still injects @vite/client with an unconditional WebSocket connect even when ws/hmr are false.
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const mod = await vite.transformRequest('/@vite/client');
        if (!mod?.code) return next();
        const patched = mod.code.replace(
          'transport.connect(createHMRHandler(handleMessage));',
          '/* HMR WebSocket disabled */',
        );
        res.setHeader('Cache-Control', 'no-cache');
        res.type('application/javascript').send(patched);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, HOST, () => {
    console.log(`Smooth Editing Crxz server listening on http://${HOST}:${PORT}`);
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('[server] unhandledRejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[server] uncaughtException:', err);
});

void createServer();
