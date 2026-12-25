export type EngineMode = 'optical_flow' | 'frame_blend' | 'exact';

export type BlendStyle = 'seda' | 'nitida' | 'cine';

export type FlowQuality = 'fast' | 'balanced' | 'ultra';

export type SourceFpsOption = 0 | 30 | 60 | 120 | 240; // 0 = auto

export type OutputFpsOption = 30 | 60 | 120 | 240;

export type AspectRatioMode =
  | 'original'
  | 'free'
  | '1:1'
  | '9:16'
  | '16:9'
  | '4:5'
  | '4:3'
  | '3:4'
  | '2:3';

export interface CropRect {
  /** Normalized left edge [0..1] of the source frame */
  x: number;
  /** Normalized top edge [0..1] of the source frame */
  y: number;
  /** Normalized width [0.05..1] of the source frame */
  w: number;
  /** Normalized height [0.05..1] of the source frame */
  h: number;
}

export type ColorPresetId =
  | 'natural'
  | 'ultra4k'
  | 'calidad4k'
  | 'ccpro'
  | 'montaje'
  | 'noche'
  | 'contraste'
  | 'custom';

export type LightPresetId = 'sun';
export type LightType = 'point' | 'directional';
export type LightTarget = 'both' | 'subject' | 'background';

export interface LightEffect {
  id: string;
  name: string;
  preset: LightPresetId;
  type: LightType;
  color: string;       // Hex color e.g. '#FFE4A3' or '#FFFFFF'
  intensity: number;   // 0..1
  radius: number;      // 0..1 (beam/glow spread)
  distance: number;    // 0..1 (how far directional beam travels)
  ambient: number;     // 0..1 ("Iluminación" overall ambient fill)
  brightness: number;  // 0..1 ("Brillo" highlight core boost)
  target: LightTarget; // 'both' | 'subject' | 'background'
  x: number;           // Normalized [0..1] X anchor on frame
  y: number;           // Normalized [0..1] Y anchor on frame
  angle: number;       // Degrees [0..360] (0 = right, 90 = down, 45 = down-right)
}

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
  /** Playback speed multiplier [0.01..4.0] */
  speed: number;
}

export interface ClipKeyframe {
  id: string;
  /** Normalized position inside THIS clip segment [0..1] */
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
  /** Optional automatic keyframes (◇+) for smooth zoom/pan/color animation */
  keyframes?: ClipKeyframe[];
  /** Optional ID referencing a specific uploaded source video (for multi-clip timelines) */
  sourceClipId?: string;
}

export interface ColorSettings {
  preset: ColorPresetId;
  brightness: number; // -0.4 to 0.4
  contrast: number;   // 0.6 to 1.6
  saturation: number; // 0.0 to 1.8
  vignette: number;   // 0 to 1
  sharpen: number;    // 0 to 1
  clarity?: number;   // 0 to 1 (4K HDR clarity / crisp highlights & deep blacks)
  ultraDetail?: number; // 0 to 1 (denoise + adaptive micro-detail sharpening)
  lights?: LightEffect[]; // Per-clip interactive lighting layers
  motionBlur: number; // 0 to 1 (opt-in directional blur, default 0)
  impactPulse: number;// 0 to 1 (opt-in punch zoom on headshot markers)
}

export interface OverlayItem {
  id: string;
  name: string;
  url: string;
  file?: File;
  serverSourceId?: string;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  /** Start time on the main output timeline (seconds) */
  timelineStart: number;
  /** Trim start in the overlay video (seconds) */
  srcStart: number;
  /** Trim end in the overlay video (seconds) */
  srcEnd: number;
  /** Normalized center X relative to canvas width (0.5 = center). Can go outside [0..1] to hide video while keeping audio! */
  x: number;
  /** Normalized center Y relative to canvas height (0.5 = center). Can go outside [0..1] to hide video while keeping audio! */
  y: number;
  /** Width relative to canvas width (0.15..1.5) */
  scale: number;
  /** Opacity (0..1) */
  opacity: number;
  /** Audio volume multiplier (0..2) */
  volume: number;
  muted: boolean;
}

export interface AudioTrackItem {
  id: string;
  name: string;
  url: string;
  file?: File;
  serverSourceId?: string;
  duration: number;
  /** Start time on the main output timeline (seconds) */
  timelineStart: number;
  /** Trim start in the audio file (seconds) */
  srcStart: number;
  /** Trim end in the audio file (seconds) */
  srcEnd: number;
  /** Audio volume multiplier (0..2) */
  volume: number;
  muted: boolean;
}

export interface AspectSettings {
  mode: AspectRatioMode;
  blurFill: boolean;
  cropOffsetX: number; // -1 to 1
  cropOffsetY: number; // -1 to 1
  zoom: number;        // 1 to 2
  cropRect?: CropRect;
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
  resolution: 'original' | '720p' | '1080p' | '1440p' | '2160p';
  bitrateMbps: 18 | 32 | 50 | 80;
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
