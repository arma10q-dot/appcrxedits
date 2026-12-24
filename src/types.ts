export type EngineMode = 'optical_flow' | 'frame_blend' | 'exact';

export type BlendStyle = 'seda' | 'nitida' | 'cine';

export type FlowQuality = 'fast' | 'balanced' | 'ultra';

export type SourceFpsOption = 0 | 30 | 60 | 120 | 240; // 0 = auto

export type OutputFpsOption = 30 | 60 | 120 | 240;

export type AspectRatioMode = 'original' | '9:16' | '16:9' | '1:1';

export type ColorPresetId = 'natural' | 'montaje' | 'noche' | 'contraste' | 'custom';

export type VelocityPresetId =
  | 'normal'
  | 'headshot_ramp'
  | 'ultra_slow'
  | 'flash_drop'
  | 'bounce'
  | 'double_kill'
  | 'custom';

export type WorkspaceTab = 'editor' | 'curva' | 'efectos' | 'atajos';

export interface VelocityPoint {
  id: string;
  /** Normalized time across THIS clip segment [0..1] */
  t: number;
  /** Playback speed multiplier [0.05..4.0] */
  speed: number;
}

export interface ClipSegment {
  id: string;
  /** Start time in source video seconds */
  start: number;
  /** End time in source video seconds */
  end: number;
  /** Clip speed when useCurve is false (default 1.0 = exact original) */
  speed: number;
  /** Optional smooth velocity curve ONLY inside this clip */
  useCurve: boolean;
  /** Preset name for UI highlighting */
  curvePreset: VelocityPresetId;
  /** Curve points in [0..1] normalized over this clip */
  curvePoints: VelocityPoint[];
  /** Per-clip zoom multiplier (1.0 = no zoom) */
  zoom?: number;
  /** Per-clip horizontal crop/pan offset (-1 to 1) */
  cropOffsetX?: number;
  /** Per-clip vertical crop/pan offset (-1 to 1) */
  cropOffsetY?: number;
  /** Per-clip color & FX settings (defaults to DEFAULT_COLOR_SETTINGS) */
  color?: ColorSettings;
}

export interface ColorSettings {
  preset: ColorPresetId;
  brightness: number; // -0.4 to 0.4
  contrast: number;   // 0.6 to 1.6
  saturation: number; // 0.0 to 1.8
  vignette: number;   // 0 to 1
  sharpen: number;    // 0 to 1
  motionBlur: number; // 0 to 1 (opt-in directional blur, default 0)
  impactPulse: number;// 0 to 1 (opt-in punch zoom on headshot markers)
}

export interface AspectSettings {
  mode: AspectRatioMode;
  blurFill: boolean;
  cropOffsetX: number; // -1 to 1
  cropOffsetY: number; // -1 to 1
  zoom: number;        // 1 to 2
}

export interface ClipInfo {
  id: string;
  name: string;
  url: string;
  file?: File;
  serverSourceId?: string;
  duration: number;
  width: number;
  height: number;
  detectedFps: number;
  sourceFpsOverride: SourceFpsOption;
  isDemo?: boolean;
  hasAudio: boolean;
}

export interface ExportConfig {
  fps: OutputFpsOption;
  resolution: 'original' | '720p' | '1080p' | '1440p';
  bitrateMbps: 18 | 32 | 50;
  includeAudio: boolean;
  engine: EngineMode;
  blendStyle: BlendStyle;
  flowQuality: FlowQuality;
}

export interface ExportProgress {
  phase: 'preparing' | 'rendering' | 'encoding' | 'done' | 'error' | 'cancelled';
  currentFrame: number;
  totalFrames: number;
  percent: number;
  etaSeconds: number | null;
  message: string;
  outputUrl?: string;
  outputFormat?: string;
  outputSizeBytes?: number;
  outputFilename?: string;
}

export interface SegmentLayout {
  segmentId: string;
  segmentIndex: number;
  outStart: number;
  outEnd: number;
  outDuration: number;
  srcStart: number;
  srcEnd: number;
  srcDuration: number;
  isSlowMo: boolean;
}

export interface TimeMapSample {
  /** Cumulative output time in seconds */
  outTime: number;
  /** Source video time in seconds */
  srcTime: number;
  /** Segment index in segments[] */
  segmentIndex: number;
  /** Segment ID */
  segmentId: string;
  /** Effective speed multiplier at this sample */
  speed: number;
}

export interface TimeMap {
  samples: TimeMapSample[];
  layouts: SegmentLayout[];
  totalOutDuration: number;
  totalActiveSrcDuration: number;
}
