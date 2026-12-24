import type { ColorPresetId, ColorSettings, VelocityPoint, VelocityPresetId } from '../types';
import { clamp } from './timeMath';

export interface VelocityPresetMeta {
  id: Exclude<VelocityPresetId, 'custom'>;
  name: string;
  description: string;
  build: (impactNorm?: number) => VelocityPoint[];
}

function mkPt(id: string, t: number, speed: number): VelocityPoint {
  return { id, t: clamp(t, 0, 1), speed: clamp(speed, 0.05, 4.0) };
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
  values: Omit<ColorSettings, 'preset' | 'sharpen' | 'motionBlur' | 'impactPulse'>;
}

export const COLOR_PRESETS: ColorPresetMeta[] = [
  {
    id: 'natural',
    name: 'Original',
    values: { brightness: 0, contrast: 1, saturation: 1, vignette: 0 },
  },
  {
    id: 'montaje',
    name: 'Montaje',
    values: { brightness: 0.02, contrast: 1.15, saturation: 1.2, vignette: 0.22 },
  },
  {
    id: 'noche',
    name: 'Oscuro',
    values: { brightness: -0.04, contrast: 1.24, saturation: 0.94, vignette: 0.42 },
  },
  {
    id: 'contraste',
    name: 'Nítido FF',
    values: { brightness: 0.02, contrast: 1.22, saturation: 1.26, vignette: 0.14 },
  },
];

/** Default to completely neutral/original so imported clips keep their exact native quality */
export const DEFAULT_COLOR_SETTINGS: ColorSettings = {
  preset: 'natural',
  brightness: 0,
  contrast: 1,
  saturation: 1,
  vignette: 0,
  sharpen: 0,
  motionBlur: 0,
  impactPulse: 0,
};

export function cloneColorSettings(c?: ColorSettings): ColorSettings {
  return { ...(c ?? DEFAULT_COLOR_SETTINGS) };
}

export function getSegmentColor(
  seg: { color?: ColorSettings } | null | undefined,
  fallback: ColorSettings = DEFAULT_COLOR_SETTINGS
): ColorSettings {
  return seg?.color ? { ...DEFAULT_COLOR_SETTINGS, ...seg.color } : fallback;
}

export function getSegmentAspect<
  T extends { mode: 'original' | '9:16' | '16:9' | '1:1'; blurFill: boolean; zoom: number; cropOffsetX: number; cropOffsetY: number }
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
    c.motionBlur > 0.02 ||
    c.impactPulse > 0.02
  );
}
