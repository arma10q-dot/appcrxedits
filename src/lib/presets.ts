import type {
  AspectRatioMode,
  ColorPresetId,
  ColorSettings,
  CropRect,
  LightEffect,
  LightPresetId,
  VelocityPoint,
  VelocityPresetId,
} from '../types';
import { clamp } from './timeMath';

export const DEFAULT_CROP_RECT: CropRect = { x: 0, y: 0, w: 1, h: 1 };

export interface AspectPresetMeta {
  value: AspectRatioMode;
  label: string;
  /** Width / Height numeric ratio, or null for original/freeform */
  ratio: number | null;
}

export const ASPECT_PRESETS: AspectPresetMeta[] = [
  { value: 'original', label: 'Original', ratio: null },
  { value: 'free', label: 'Libre', ratio: null },
  { value: '1:1', label: '1:1', ratio: 1 },
  { value: '9:16', label: '9:16', ratio: 9 / 16 },
  { value: '16:9', label: '16:9', ratio: 16 / 9 },
  { value: '4:5', label: '4:5', ratio: 4 / 5 },
  { value: '4:3', label: '4:3', ratio: 4 / 3 },
  { value: '3:4', label: '3:4', ratio: 3 / 4 },
  { value: '2:3', label: '2:3', ratio: 2 / 3 },
];

export function isFullCrop(crop?: CropRect | null): boolean {
  if (!crop) return true;
  return crop.x <= 0.004 && crop.y <= 0.004 && crop.w >= 0.992 && crop.h >= 0.992;
}

export function normalizeCropRect(crop?: CropRect | null): CropRect {
  if (!crop) return { ...DEFAULT_CROP_RECT };
  const w = clamp(Number.isFinite(crop.w) ? crop.w : 1, 0.08, 1);
  const h = clamp(Number.isFinite(crop.h) ? crop.h : 1, 0.08, 1);
  const x = clamp(Number.isFinite(crop.x) ? crop.x : 0, 0, Math.max(0, 1 - w));
  const y = clamp(Number.isFinite(crop.y) ? crop.y : 0, 0, Math.max(0, 1 - h));
  return { x, y, w, h };
}

export function getAspectRatioNumeric(mode: AspectRatioMode): number | null {
  switch (mode) {
    case '1:1': return 1;
    case '9:16': return 9 / 16;
    case '16:9': return 16 / 9;
    case '4:5': return 4 / 5;
    case '4:3': return 4 / 3;
    case '3:4': return 3 / 4;
    case '2:3': return 2 / 3;
    default: return null;
  }
}

/**
 * Computes a centered crop rectangle inside the normalized [0..1] source frame
 * matching the chosen target aspect ratio.
 */
export function computeCenteredCrop(
  srcW: number,
  srcH: number,
  mode: AspectRatioMode
): CropRect {
  if (mode === 'original' || mode === 'free') {
    return { x: 0, y: 0, w: 1, h: 1 };
  }
  const targetRatio = getAspectRatioNumeric(mode);
  if (!targetRatio) return { x: 0, y: 0, w: 1, h: 1 };
  const srcRatio = Math.max(1, srcW) / Math.max(1, srcH);
  let w = 1;
  let h = 1;
  if (srcRatio > targetRatio) {
    w = clamp(targetRatio / srcRatio, 0.08, 1);
  } else {
    h = clamp(srcRatio / targetRatio, 0.08, 1);
  }
  return {
    x: Number(((1 - w) * 0.5).toFixed(4)),
    y: Number(((1 - h) * 0.5).toFixed(4)),
    w: Number(w.toFixed(4)),
    h: Number(h.toFixed(4)),
  };
}

export interface VelocityPresetMeta {
  id: Exclude<VelocityPresetId, 'custom'>;
  name: string;
  description: string;
  build: (impactNorm?: number) => VelocityPoint[];
}

function mkPt(id: string, t: number, speed: number): VelocityPoint {
  return { id, t: clamp(t, 0, 1), speed: clamp(speed, 0.01, 4.0) };
}

export const VELOCITY_PRESETS: VelocityPresetMeta[] = [
  {
    id: 'normal',
    name: 'Normal 1×',
    description: 'Velocidad original tal como fue importado',
    build: () => [
      mkPt('p1', 0, 1.0),
      mkPt('p2', 0.5, 1.0),
      mkPt('p3', 1, 1.0),
    ],
  },
  {
    id: 'ultra_slow',
    name: 'Lenta suave 0.25×',
    description: 'Cámara lenta fluida constante para el tramo seleccionado',
    build: () => [
      mkPt('p1', 0, 0.25),
      mkPt('p2', 0.5, 0.25),
      mkPt('p3', 1, 0.25),
    ],
  },
  {
    id: 'headshot_ramp',
    name: 'Rampa Headshot',
    description: 'Entrada natural, caída a 0.15× en el impacto y salida fluida',
    build: (impact = 0.5) => {
      const c = clamp(impact, 0.22, 0.78);
      return [
        mkPt('p1', 0, 1.0),
        mkPt('p2', Math.max(0.05, c - 0.18), 1.0),
        mkPt('p3', Math.max(0.08, c - 0.04), 0.16),
        mkPt('p4', Math.min(0.92, c + 0.12), 0.15),
        mkPt('p5', Math.min(0.95, c + 0.26), 1.0),
        mkPt('p6', 1, 1.0),
      ];
    },
  },
  {
    id: 'flash_drop',
    name: 'Caída extrema 0.1×',
    description: 'Aceleración 1.8× y suspensión limpia a 0.1×',
    build: (impact = 0.45) => {
      const c = clamp(impact, 0.24, 0.76);
      return [
        mkPt('p1', 0, 1.6),
        mkPt('p2', c - 0.12, 1.8),
        mkPt('p3', c - 0.02, 0.1),
        mkPt('p4', c + 0.16, 0.1),
        mkPt('p5', 1, 1.0),
      ];
    },
  },
  {
    id: 'bounce',
    name: 'Rebote veloz',
    description: 'Lenta, impulso central y segunda cámara lenta',
    build: () => [
      mkPt('p1', 0, 0.25),
      mkPt('p2', 0.3, 0.22),
      mkPt('p3', 0.52, 1.9),
      mkPt('p4', 0.72, 0.2),
      mkPt('p5', 1, 0.35),
    ],
  },
  {
    id: 'double_kill',
    name: 'Doble baja',
    description: 'Dos caídas precisas a 0.18× para dos disparos seguidos',
    build: () => [
      mkPt('p1', 0, 1.0),
      mkPt('p2', 0.18, 1.3),
      mkPt('p3', 0.28, 0.18),
      mkPt('p4', 0.4, 0.2),
      mkPt('p5', 0.52, 1.4),
      mkPt('p6', 0.66, 0.18),
      mkPt('p7', 0.78, 0.2),
      mkPt('p8', 1, 1.0),
    ],
  },
];

export interface ColorPresetMeta {
  id: Exclude<ColorPresetId, 'custom'>;
  name: string;
  values: Partial<ColorSettings>;
}

export const COLOR_PRESETS: ColorPresetMeta[] = [
  {
    id: 'natural',
    name: 'Original',
    values: { brightness: 0, contrast: 1, saturation: 1, vignette: 0, sharpen: 0, clarity: 0, ultraDetail: 0 },
  },
  {
    id: 'ultra4k',
    name: 'Ultra 4K Real',
    values: {
      brightness: 0.01,
      contrast: 1.24,
      saturation: 1.28,
      vignette: 0.14,
      sharpen: 0.65,
      clarity: 0.72,
      ultraDetail: 0.88,
    },
  },
  {
    id: 'calidad4k',
    name: 'Calidad 4K',
    values: { brightness: -0.02, contrast: 1.28, saturation: 1.42, vignette: 0.22, sharpen: 0.78, clarity: 0.75, ultraDetail: 0.55 },
  },
  {
    id: 'ccpro',
    name: 'CC Pro Crxz',
    values: { brightness: -0.03, contrast: 1.34, saturation: 1.5, vignette: 0.28, sharpen: 0.9, clarity: 0.95, ultraDetail: 0.65 },
  },
  {
    id: 'montaje',
    name: 'Montaje',
    values: { brightness: 0.02, contrast: 1.15, saturation: 1.2, vignette: 0.22, clarity: 0.25, ultraDetail: 0.2 },
  },
  {
    id: 'noche',
    name: 'Oscuro',
    values: { brightness: -0.04, contrast: 1.24, saturation: 0.94, vignette: 0.42, clarity: 0.3, ultraDetail: 0.2 },
  },
  {
    id: 'contraste',
    name: 'Nítido FF',
    values: { brightness: 0.02, contrast: 1.22, saturation: 1.26, vignette: 0.14, sharpen: 0.45, clarity: 0.4, ultraDetail: 0.45 },
  },
];

export const LIGHT_COLOR_SWATCHES: { hex: string; label: string }[] = [
  { hex: '#FFFFFF', label: 'Blanco' },
  { hex: '#FFD60A', label: 'Amarillo' },
  { hex: '#FF8A00', label: 'Naranja' },
  { hex: '#FF2D6C', label: 'Rosa' },
  { hex: '#B429FF', label: 'Morado' },
  { hex: '#0091FF', label: 'Azul' },
  { hex: '#00D632', label: 'Verde' },
];

export function createLightFromPreset(
  _preset: LightPresetId,
  index = 1
): LightEffect {
  const id = `light-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    id,
    name: `Iluminación ${index}`,
    preset: 'sun',
    type: 'directional',
    color: '#FFE08A',
    intensity: 0.52,
    radius: 0.62,
    distance: 0.86,
    ambient: 0.42,
    brightness: 0.8,
    target: 'both',
    x: 0.78,
    y: 0.18,
    angle: 138,
  };
}

/** Default to completely neutral/original so imported clips keep their exact native quality */
export const DEFAULT_COLOR_SETTINGS: ColorSettings = {
  preset: 'natural',
  brightness: 0,
  contrast: 1,
  saturation: 1,
  vignette: 0,
  sharpen: 0,
  clarity: 0,
  ultraDetail: 0,
  lights: [],
  motionBlur: 0,
  impactPulse: 0,
};

export function cloneColorSettings(c?: ColorSettings): ColorSettings {
  const base = { ...DEFAULT_COLOR_SETTINGS, ...(c ?? {}) };
  return {
    ...base,
    lights: Array.isArray(base.lights) ? base.lights.map((l) => ({ ...l })) : [],
  };
}

export function getSegmentColor(
  seg: { color?: ColorSettings } | null | undefined,
  fallback: ColorSettings = DEFAULT_COLOR_SETTINGS
): ColorSettings {
  const src = seg?.color ?? fallback;
  return cloneColorSettings(src);
}

export function getSegmentAspect<
  T extends { mode: AspectRatioMode; blurFill: boolean; zoom: number; cropOffsetX: number; cropOffsetY: number; cropRect?: CropRect }
>(
  seg: { zoom?: number; cropOffsetX?: number; cropOffsetY?: number } | null | undefined,
  baseAspect: T
): T {
  return {
    ...baseAspect,
    zoom: seg?.zoom ?? 1,
    cropOffsetX: seg?.cropOffsetX ?? 0,
    cropOffsetY: seg?.cropOffsetY ?? 0,
  };
}

export function hasCustomSegmentImage(seg: {
  zoom?: number;
  cropOffsetX?: number;
  cropOffsetY?: number;
  color?: ColorSettings;
}): boolean {
  if ((seg.zoom ?? 1) > 1.01) return true;
  if (Math.abs(seg.cropOffsetX ?? 0) > 0.01) return true;
  if (Math.abs(seg.cropOffsetY ?? 0) > 0.01) return true;
  const c = seg.color;
  if (!c) return false;
  return (
    Math.abs(c.brightness) > 0.005 ||
    Math.abs(c.contrast - 1) > 0.01 ||
    Math.abs(c.saturation - 1) > 0.01 ||
    c.vignette > 0.02 ||
    c.sharpen > 0.02 ||
    (c.clarity ?? 0) > 0.02 ||
    (c.ultraDetail ?? 0) > 0.02 ||
    Boolean(c.lights && c.lights.length > 0) ||
    c.motionBlur > 0.02 ||
    c.impactPulse > 0.02
  );
}
