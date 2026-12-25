import { useState } from 'react';
import {
  Trash2,
  Loader2,
  Sparkles,
  ArrowUp,
  ArrowDown,
  ChevronsUp,
  RotateCcw,
  Copy,
  Plus,
  Layers,
  Music2,
  Volume2,
  VolumeX,
  EyeOff,
  Crosshair,
  Crop,
  SlidersHorizontal,
  Sun,
  ChevronDown,
  Ban,
  Diamond,
} from 'lucide-react';
import type {
  AspectSettings,
  AudioTrackItem,
  BlendStyle,
  ClipInfo,
  ClipKeyframe,
  ClipSegment,
  ColorSettings,
  EngineMode,
  FlowQuality,
  LightEffect,
  LightPresetId,
  LightTarget,
  OutputFpsOption,
  OverlayItem,
  SourceFpsOption,
} from '../types';
import {
  ASPECT_PRESETS,
  COLOR_PRESETS,
  DEFAULT_CROP_RECT,
  LIGHT_COLOR_SWATCHES,
  computeCenteredCrop,
  createLightFromPreset,
  getSegmentAspect,
  getSegmentColor,
  isFullCrop,
} from '../lib/presets';
import { formatShortTime, formatTimecode, isSegmentNativeSpeed } from '../lib/timeMath';

interface InspectorProps {
  clip: ClipInfo;
  mediaSources?: Record<string, ClipInfo>;
  engine: EngineMode;
  blendStyle: BlendStyle;
  flowQuality: FlowQuality;
  sourceFpsOverride: SourceFpsOption;
  outputFps: OutputFpsOption;
  aspect: AspectSettings;
  color: ColorSettings;
  segments: ClipSegment[];
  selectedSegment: ClipSegment | null;
  isCachingSegment: boolean;
  cacheProgress: number;
  cacheLabel?: string;
  smoothableCount?: number;
  cachedSegmentIds: Set<string>;
  overlays?: OverlayItem[];
  selectedOverlayId?: string | null;
  audioTracks?: AudioTrackItem[];
  onAddClip?: () => void;
  onDuplicateSegment?: (id: string) => void;
  onAddOverlay?: () => void;
  onSelectOverlay?: (id: string | null) => void;
  onUpdateOverlay?: (id: string, patch: Partial<OverlayItem>) => void;
  onDeleteOverlay?: (id: string) => void;
  onAddAudio?: () => void;
  onUpdateAudio?: (id: string, patch: Partial<AudioTrackItem>) => void;
  onDeleteAudio?: (id: string) => void;
  onChangeEngine: (e: EngineMode) => void;
  onChangeBlendStyle: (b: BlendStyle) => void;
  onChangeFlowQuality: (q: FlowQuality) => void;
  onChangeSourceFps: (fps: SourceFpsOption) => void;
  onChangeOutputFps: (fps: OutputFpsOption) => void;
  onChangeAspect: (a: AspectSettings) => void;
  isCropping?: boolean;
  onToggleCropMode?: (open: boolean) => void;
  editingLightId?: string | null;
  onChangeEditingLightId?: (id: string | null) => void;
  onChangeSegmentAspect: (segId: string, patch: { zoom?: number; cropOffsetX?: number; cropOffsetY?: number }) => void;
  onChangeSegmentColor: (segId: string, c: ColorSettings) => void;
  onResetSegmentImage: (segId: string) => void;
  currentNormT?: number;
  nearKeyframe?: ClipKeyframe | null;
  onToggleKeyframe?: () => void;
  onJumpToKeyframe?: (segId: string, kf: ClipKeyframe) => void;
  onDeleteKeyframe?: (segId: string, kfId: string) => void;
  onApplyAutoKeyframes?: (segId: string, preset: 'in' | 'pulse') => void;
  onSelectSegment: (id: string) => void;
  onDeleteSegment: (id: string) => void;
  onMoveSegment: (fromIndex: number, toIndex: number) => void;
  onChangeSegmentSpeed: (id: string, speed: number) => void;
  onPreCacheSegment: () => void;
  onOpenCurveTab: () => void;
}

type InspectorTab = 'motor' | 'imagen' | 'capas' | 'cortes';

const SPEED_BUTTONS = [1.0, 0.5, 0.35, 0.25, 0.15, 0.1, 0.05, 0.01];

const ENGINE_OPTIONS: { id: EngineMode; label: string; desc: string }[] = [
  {
    id: 'frame_blend',
    label: 'Mezcla suave (Recomendado)',
    desc: 'Funde fotogramas vecinos con enfoque nítido. Cero efecto agua ni deformaciones en bordes o HUD.',
  },
  {
    id: 'optical_flow',
    label: 'Flujo óptico (Opcional)',
    desc: 'Compensación de movimiento. Puede generar efecto agua en giros rápidos o texto del HUD.',
  },
  {
    id: 'exact',
    label: 'Sin interpolación',
    desc: 'Mantiene solo fotogramas originales. Si bajas la velocidad por debajo de los FPS reales, se verán cuadros repetidos.',
  },
];

const BLEND_STYLE_OPTIONS: { id: BlendStyle; label: string; desc: string }[] = [
  {
    id: 'seda',
    label: 'Seda',
    desc: 'Mezcla continua ultra fluida con enfoque limpio. Ideal para 120 y 240 FPS.',
  },
  {
    id: 'nitida',
    label: 'Nítida',
    desc: 'Conserva más detalle de cada cuadro real para evitar doble imagen en giros bruscos.',
  },
  {
    id: 'cine',
    label: 'Cine',
    desc: 'Funde tres cuadros consecutivos para un movimiento suave tipo película.',
  },
];

const FPS_OPTIONS: { value: SourceFpsOption; label: string }[] = [
  { value: 0, label: 'Auto' },
  { value: 60, label: '60' },
  { value: 120, label: '120' },
  { value: 240, label: '240' },
];

const OUTPUT_FPS_OPTIONS: { value: OutputFpsOption; label: string }[] = [
  { value: 60, label: '60 FPS' },
  { value: 120, label: '120 FPS' },
  { value: 240, label: '240 FPS' },
];

export function Inspector({
  clip,
  mediaSources,
  engine,
  blendStyle,
  flowQuality,
  sourceFpsOverride,
  outputFps,
  aspect,
  color,
  segments,
  selectedSegment,
  isCachingSegment,
  cacheProgress,
  cacheLabel,
  smoothableCount = 1,
  cachedSegmentIds,
  overlays = [],
  selectedOverlayId = null,
  audioTracks = [],
  onAddClip,
  onDuplicateSegment,
  onAddOverlay,
  onSelectOverlay,
  onUpdateOverlay,
  onDeleteOverlay,
  onAddAudio,
  onUpdateAudio,
  onDeleteAudio,
  onChangeEngine,
  onChangeBlendStyle,
  onChangeFlowQuality,
  onChangeSourceFps,
  onChangeOutputFps,
  onChangeAspect,
  isCropping = false,
  onToggleCropMode,
  editingLightId = null,
  onChangeEditingLightId,
  onChangeSegmentAspect,
  onChangeSegmentColor,
  onResetSegmentImage,
  currentNormT = 0,
  nearKeyframe = null,
  onToggleKeyframe,
  onJumpToKeyframe,
  onDeleteKeyframe,
  onApplyAutoKeyframes,
  onSelectSegment,
  onDeleteSegment,
  onMoveSegment,
  onChangeSegmentSpeed,
  onPreCacheSegment,
  onOpenCurveTab,
}: InspectorProps) {
  const [tab, setTab] = useState<InspectorTab>('motor');
  const [lightPanelOpen, setLightPanelOpen] = useState(false);
  const effectiveFps = sourceFpsOverride > 0 ? sourceFpsOverride : clip.detectedFps;
  const selectedIndex = selectedSegment
    ? segments.findIndex((s) => s.id === selectedSegment.id)
    : -1;
  const isSelectedSlow = selectedSegment ? !isSegmentNativeSpeed(selectedSegment) : false;
  const needsFpsBoost = outputFps > effectiveFps + 4;
  const needsProcessing = isSelectedSlow || needsFpsBoost || smoothableCount > 0;
  const previewFps = Math.min(outputFps, 120);
  const isSelectedCached = selectedSegment ? cachedSegmentIds.has(selectedSegment.id) : false;
  const segAspect = getSegmentAspect(selectedSegment, aspect);
  const segColor = getSegmentColor(selectedSegment, color);
  const segLights = segColor.lights ?? [];
  const activeLight =
    (editingLightId ? segLights.find((l) => l.id === editingLightId) : null) ??
    segLights[0] ??
    null;
  const layersCount = overlays.length + audioTracks.length;
  const hasMultipleSources = mediaSources ? Object.keys(mediaSources).length > 1 : false;

  const updateSegmentLights = (nextLights: LightEffect[]) => {
    if (!selectedSegment) return;
    onChangeSegmentColor(selectedSegment.id, {
      ...segColor,
      lights: nextLights,
    });
  };

  const handleSelectLightPreset = (preset: LightPresetId, openPanel = false) => {
    if (!selectedSegment) return;
    const existing = segLights.find((l) => l.preset === preset);
    if (existing) {
      onChangeEditingLightId?.(existing.id);
      if (openPanel) setLightPanelOpen(true);
      return;
    }
    const created = createLightFromPreset(preset, segLights.length + 1);
    updateSegmentLights([...segLights, created]);
    onChangeEditingLightId?.(created.id);
    if (openPanel) setLightPanelOpen(true);
  };

  const handleAddLight = () => {
    if (!selectedSegment) return;
    const preset: LightPresetId = 'sun';
    const created = createLightFromPreset(preset, segLights.length + 1);
    created.x = Math.min(0.85, 0.25 + (segLights.length % 4) * 0.18);
    created.y = Math.min(0.75, 0.24 + (segLights.length % 3) * 0.16);
    updateSegmentLights([...segLights, created]);
    onChangeEditingLightId?.(created.id);
    setLightPanelOpen(true);
  };

  const handleUpdateActiveLight = (patch: Partial<LightEffect>) => {
    if (!activeLight) return;
    updateSegmentLights(segLights.map((l) => (l.id === activeLight.id ? { ...l, ...patch } : l)));
  };

  const handleDeleteLight = (lightId: string) => {
    const next = segLights.filter((l) => l.id !== lightId);
    updateSegmentLights(next);
    if (editingLightId === lightId) {
      onChangeEditingLightId?.(next[0]?.id ?? null);
    }
    if (next.length === 0) setLightPanelOpen(false);
  };

  const handleResetActiveLight = () => {
    if (!activeLight) return;
    const fresh = createLightFromPreset(activeLight.preset, 1);
    handleUpdateActiveLight({
      type: fresh.type,
      color: fresh.color,
      intensity: fresh.intensity,
      radius: fresh.radius,
      distance: fresh.distance,
      ambient: fresh.ambient,
      brightness: fresh.brightness,
      target: fresh.target,
      x: fresh.x,
      y: fresh.y,
      angle: fresh.angle,
    });
  };

  return (
    <aside className="w-full lg:w-[320px] xl:w-[340px] shrink-0 border-t lg:border-t-0 lg:border-l border-[#232A35] bg-[#10141A] flex flex-col min-h-0">
      <div className="h-10 shrink-0 px-2.5 border-b border-[#1D232E] flex items-center gap-0.5 overflow-x-auto">
        {(
          [
            { id: 'motor', label: 'Velocidad' },
            { id: 'imagen', label: 'Imagen' },
            { id: 'capas', label: layersCount > 0 ? `Capas (${layersCount})` : 'Capas' },
            { id: 'cortes', label: `Clips (${segments.length})` },
          ] as { id: InspectorTab; label: string }[]
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              tab === item.id
                ? 'bg-[#1D2531] text-[#F1F5F9]'
                : 'text-[#94A3B8] hover:text-[#E2E8F0]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-5">
        {tab === 'motor' && (
          <>
            {/* Per-clip speed selector — ONLY affects selected clip! */}
            {selectedSegment && (
              <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#F1F5F9]">
                    Clip {selectedIndex + 1} · {formatShortTime(selectedSegment.end - selectedSegment.start)}
                  </span>
                  <span className="font-mono text-[#F43F2C] font-semibold tabular-nums">
                    {selectedSegment.useCurve
                      ? 'Curva'
                      : `${selectedSegment.speed.toFixed(2)}×`}
                  </span>
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  {SPEED_BUTTONS.map((spd) => {
                    const active =
                      !selectedSegment.useCurve &&
                      Math.abs(selectedSegment.speed - spd) < 0.004;
                    return (
                      <button
                        key={spd}
                        type="button"
                        onClick={() => onChangeSegmentSpeed(selectedSegment.id, spd)}
                        className={`py-2 rounded-md border text-xs font-mono font-medium tabular-nums transition-colors cursor-pointer ${
                          active
                            ? 'border-[#F43F2C] bg-[#F43F2C]/14 text-white'
                            : 'border-[#232A35] bg-[#141922] text-[#CBD5E1] hover:border-[#344052]'
                        }`}
                      >
                        {spd === 1 ? '1×' : `${spd}×`}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-col gap-1.5 mt-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[#CBD5E1]">Ajuste fino de velocidad</span>
                    <span className="font-mono text-[#94A3B8] tabular-nums">
                      {selectedSegment.speed.toFixed(2)}×
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.01}
                    max={2.0}
                    step={0.01}
                    value={selectedSegment.speed}
                    onChange={(e) =>
                      onChangeSegmentSpeed(selectedSegment.id, Number(e.target.value))
                    }
                    className="studio-slider accent-slider"
                  />
                  {!selectedSegment.useCurve && selectedSegment.speed <= 0.05 && (
                    <p className="text-[11px] leading-snug text-[#FBBF24]">
                      Ultra lenta ({selectedSegment.speed.toFixed(2)}×): este clip durará{' '}
                      <span className="font-mono font-semibold">
                        {formatShortTime(
                          (selectedSegment.end - selectedSegment.start) /
                            Math.max(0.01, selectedSegment.speed)
                        )}
                      </span>
                      . Ideal para tramos cortos de headshot.
                    </p>
                  )}
                </div>

                {needsProcessing && (
                  <button
                    type="button"
                    onClick={onPreCacheSegment}
                    disabled={isCachingSegment}
                    className="w-full py-2 px-3 rounded-md bg-[#F43F2C] text-white hover:bg-[#FF5542] disabled:opacity-65 text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    {isCachingSegment ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        <span className="tabular-nums">
                          {cacheLabel ? `${cacheLabel} ${cacheProgress}%` : `Generando vista fluida ${cacheProgress}%`}
                        </span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>
                          {smoothableCount > 1
                            ? `Suavizar todos (${smoothableCount} · ${outputFps === 240 ? '120 vista / 240 exp' : `${previewFps} FPS`})`
                            : isSelectedCached
                              ? `Actualizar vista (${previewFps} FPS)`
                              : isSelectedSlow
                                ? `Suavizar este clip (${outputFps === 240 ? '120 vista / 240 exp' : `${previewFps} FPS`})`
                                : `Subir clip a ${outputFps} FPS`}
                        </span>
                      </>
                    )}
                  </button>
                )}

                <button
                  type="button"
                  onClick={onOpenCurveTab}
                  className="text-left text-[11px] font-medium text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
                >
                  ¿Prefieres una rampa? Abre la pestaña Curva →
                </button>
                <p className="text-[11px] leading-relaxed text-[#64748B]">
                  La cámara lenta solo se aplica al clip seleccionado. Los demás clips quedan
                  exactamente como los importaste.
                </p>
              </div>
            )}

            <div className="h-px bg-[#1D232E]" />

            {/* Source FPS & Output FPS booster right inside editor */}
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#E2E8F0]">FPS de grabación</span>
                  <span className="font-mono text-[#94A3B8] tabular-nums">{effectiveFps} FPS</span>
                </div>
                <div className="grid grid-cols-4 gap-1 p-1 rounded-md bg-[#0B0E13] border border-[#202733]">
                  {FPS_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => onChangeSourceFps(opt.value)}
                      className={`py-1.5 text-xs font-medium rounded tabular-nums cursor-pointer ${
                        sourceFpsOverride === opt.value
                          ? 'bg-[#1D2531] text-white'
                          : 'text-[#94A3B8] hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#E2E8F0]">Subir video a más FPS</span>
                  <span className="font-mono text-[#F43F2C] font-semibold tabular-nums">
                    {outputFps} FPS
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-md bg-[#0B0E13] border border-[#202733]">
                  {OUTPUT_FPS_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => onChangeOutputFps(opt.value)}
                      className={`py-1.5 text-xs font-medium rounded tabular-nums cursor-pointer ${
                        outputFps === opt.value
                          ? 'bg-[#F43F2C] text-white'
                          : 'text-[#94A3B8] hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] leading-snug text-[#64748B]">
                  {outputFps === 240
                    ? 'Vista previa hasta 120 FPS; al exportar sale en 240 FPS reales con mezcla suave.'
                    : outputFps > effectiveFps + 4
                      ? `Interpola cuadros intermedios para subir de ${effectiveFps} a ${outputFps} FPS incluso a 1×.`
                      : 'Exportará y previsualizará usando exactamente esta fluidez.'}
                </p>
              </div>
            </div>

            {/* Engine selection */}
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-[#E2E8F0]">Motor de interpolación</span>
              <div className="flex flex-col gap-1.5">
                {ENGINE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onChangeEngine(opt.id)}
                    className={`p-2.5 text-left rounded-md border transition-colors cursor-pointer ${
                      engine === opt.id
                        ? 'border-[#F43F2C] bg-[#F43F2C]/10'
                        : 'border-[#232A35] bg-[#141922] hover:border-[#344052]'
                    }`}
                  >
                    <div className="text-xs font-semibold text-[#F1F5F9]">{opt.label}</div>
                    <p className="mt-0.5 text-[11px] leading-snug text-[#94A3B8]">{opt.desc}</p>
                  </button>
                ))}
              </div>
            </div>

            {engine === 'frame_blend' && (
              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-[#E2E8F0]">Estilo de mezcla</span>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-md bg-[#0B0E13] border border-[#202733]">
                  {BLEND_STYLE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onChangeBlendStyle(opt.id)}
                      className={`py-1.5 text-xs font-medium rounded cursor-pointer ${
                        blendStyle === opt.id
                          ? 'bg-[#1D2531] text-white'
                          : 'text-[#94A3B8] hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] leading-snug text-[#64748B]">
                  {BLEND_STYLE_OPTIONS.find((o) => o.id === blendStyle)?.desc}
                </p>
              </div>
            )}

            {engine === 'optical_flow' && (
              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-[#E2E8F0]">Precisión del flujo</span>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-md bg-[#0B0E13] border border-[#202733]">
                  {(
                    [
                      { id: 'fast', label: 'Rápida' },
                      { id: 'balanced', label: 'Alta' },
                      { id: 'ultra', label: 'Máxima' },
                    ] as { id: FlowQuality; label: string }[]
                  ).map((q) => (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => onChangeFlowQuality(q.id)}
                      className={`py-1.5 text-xs font-medium rounded cursor-pointer ${
                        flowQuality === q.id
                          ? 'bg-[#1D2531] text-white'
                          : 'text-[#94A3B8] hover:text-white'
                      }`}
                    >
                      {q.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {tab === 'imagen' && (
          <>
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#E2E8F0]">Recorte y formato</span>
                {onToggleCropMode && (
                  <button
                    type="button"
                    onClick={() => onToggleCropMode(!isCropping)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                      isCropping
                        ? 'bg-white text-[#090B0E]'
                        : 'bg-[#F43F2C]/15 text-[#FF8575] hover:bg-[#F43F2C]/25'
                    }`}
                  >
                    <Crop className="w-3 h-3" aria-hidden="true" />
                    <span>{isCropping ? 'Aplicar recorte' : 'Recorte visual'}</span>
                  </button>
                )}
              </div>

              <div className="grid grid-cols-3 gap-1 p-1 rounded-md bg-[#0B0E13] border border-[#202733]">
                {ASPECT_PRESETS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      if (opt.value === 'original') {
                        onChangeAspect({
                          ...aspect,
                          mode: 'original',
                          cropRect: { ...DEFAULT_CROP_RECT },
                        });
                      } else if (opt.value === 'free') {
                        onChangeAspect({
                          ...aspect,
                          mode: 'free',
                          cropRect: aspect.cropRect ?? { ...DEFAULT_CROP_RECT },
                        });
                        onToggleCropMode?.(true);
                      } else {
                        onChangeAspect({
                          ...aspect,
                          mode: opt.value,
                          cropRect: computeCenteredCrop(clip.width, clip.height, opt.value),
                        });
                      }
                    }}
                    className={`py-1.5 text-xs font-medium rounded cursor-pointer ${
                      aspect.mode === opt.value
                        ? 'bg-[#1D2531] text-white'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {!isFullCrop(aspect.cropRect) && (
                <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                  <span>Recorte activo aplicado al video</span>
                  <button
                    type="button"
                    onClick={() =>
                      onChangeAspect({
                        ...aspect,
                        mode: 'original',
                        cropRect: { ...DEFAULT_CROP_RECT },
                      })
                    }
                    className="inline-flex items-center gap-1 text-[#CBD5E1] hover:text-white cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" aria-hidden="true" />
                    <span>Quitar</span>
                  </button>
                </div>
              )}

              {aspect.mode !== 'original' && aspect.mode !== 'free' && (
                <label className="mt-0.5 flex items-center justify-between text-xs text-[#CBD5E1] cursor-pointer">
                  <span>Fondo desenfocado (TikTok / Reels)</span>
                  <input
                    type="checkbox"
                    checked={aspect.blurFill}
                    onChange={(e) =>
                      onChangeAspect({ ...aspect, blurFill: e.target.checked })
                    }
                    className="accent-[#F43F2C] w-4 h-4 cursor-pointer"
                  />
                </label>
              )}
            </div>

            <div className="h-px bg-[#1D232E]" />

            {selectedSegment && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="text-xs font-semibold text-[#F1F5F9]">
                      Clip {selectedIndex + 1} · Solo este clip
                    </span>
                    <p className="text-[11px] text-[#64748B] mt-0.5">
                      Zoom, encuadre y color aplican únicamente al clip seleccionado.
                    </p>
                  </div>
                </div>

                {/* CapCut-style automatic keyframes panel */}
                {onToggleKeyframe && (
                  <div className="rounded-lg border border-[#232A35] bg-[#141922] p-2.5 flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Diamond
                          className={`w-3.5 h-3.5 shrink-0 ${
                            (selectedSegment.keyframes?.length ?? 0) > 0
                              ? 'text-[#22D3EE] fill-[#22D3EE]/30'
                              : 'text-[#94A3B8]'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="text-[11px] font-semibold text-[#F1F5F9] truncate">
                          Fotogramas clave (Auto)
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={onToggleKeyframe}
                        title={
                          nearKeyframe
                            ? 'Quitar fotograma clave en este punto'
                            : 'Marcar fotograma clave aquí'
                        }
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold transition-colors cursor-pointer shrink-0 ${
                          nearKeyframe
                            ? 'bg-[#22D3EE]/20 text-[#67E8F9] border border-[#22D3EE]/45'
                            : 'bg-[#1F2734] text-[#F1F5F9] border border-[#344052] hover:bg-[#2A3445]'
                        }`}
                      >
                        <svg
                          viewBox="0 0 24 24"
                          className="w-3.5 h-3.5"
                          fill="none"
                          aria-hidden="true"
                        >
                          <path
                            d="M12.5 4.5 19.5 12l-7 7.5L5.5 12l7-7.5Z"
                            stroke="currentColor"
                            strokeWidth="2"
                            fill={nearKeyframe ? 'currentColor' : 'none'}
                            fillOpacity={nearKeyframe ? 0.35 : 0}
                          />
                          {!nearKeyframe && (
                            <path
                              d="M5 3v4M3 5h4"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                            />
                          )}
                        </svg>
                        <span>{nearKeyframe ? 'Quitar ◇' : 'Marcar ◇+'}</span>
                      </button>
                    </div>

                    {onApplyAutoKeyframes && (
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() => onApplyAutoKeyframes(selectedSegment.id, 'in')}
                          className="py-1 px-2 rounded border border-[#2A3342] bg-[#10141A] hover:border-[#22D3EE]/50 text-[10px] font-medium text-[#CBD5E1] hover:text-white cursor-pointer"
                        >
                          Auto: Zoom entrada
                        </button>
                        <button
                          type="button"
                          onClick={() => onApplyAutoKeyframes(selectedSegment.id, 'pulse')}
                          className="py-1 px-2 rounded border border-[#2A3342] bg-[#10141A] hover:border-[#22D3EE]/50 text-[10px] font-medium text-[#CBD5E1] hover:text-white cursor-pointer"
                        >
                          Auto: Pulso suave
                        </button>
                      </div>
                    )}

                    {(selectedSegment.keyframes?.length ?? 0) > 0 ? (
                      <div className="flex flex-col gap-1 pt-0.5">
                        {([...(selectedSegment.keyframes ?? [])].sort((a, b) => a.t - b.t)).map(
                          (kf, idx) => {
                            const isCurrent = Math.abs(kf.t - currentNormT) < 0.035;
                            const sec =
                              selectedSegment.start +
                              kf.t * (selectedSegment.end - selectedSegment.start);
                            return (
                              <div
                                key={kf.id}
                                onClick={() => onJumpToKeyframe?.(selectedSegment.id, kf)}
                                className={`flex items-center justify-between gap-2 px-2 py-1 rounded text-[10px] cursor-pointer transition-colors ${
                                  isCurrent
                                    ? 'bg-[#22D3EE]/15 text-[#CFFAFE] border border-[#22D3EE]/35'
                                    : 'bg-[#0F131A] text-[#CBD5E1] border border-transparent hover:border-[#2A3342]'
                                }`}
                              >
                                <span className="inline-flex items-center gap-1.5 font-mono tabular-nums truncate">
                                  <Diamond className="w-2.5 h-2.5 text-[#22D3EE] fill-[#22D3EE]" aria-hidden="true" />
                                  <span>#{idx + 1}</span>
                                  <span className="text-[#94A3B8]">{formatShortTime(sec)}</span>
                                  <span className="text-white/90">{kf.zoom.toFixed(2)}×</span>
                                </span>
                                {onDeleteKeyframe && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onDeleteKeyframe(selectedSegment.id, kf.id);
                                    }}
                                    title="Eliminar este fotograma clave"
                                    className="text-[#64748B] hover:text-[#F87171] cursor-pointer"
                                  >
                                    <Trash2 className="w-3 h-3" aria-hidden="true" />
                                  </button>
                                )}
                              </div>
                            );
                          }
                        )}
                        <p className="text-[10px] text-[#64748B] leading-snug pt-0.5">
                          Cambia zoom, movimiento o color en otro punto y se anima solo.
                        </p>
                      </div>
                    ) : (
                      <p className="text-[10px] text-[#64748B] leading-snug">
                        Marca 2 o más puntos ◇+ para que el zoom y color cambien solos entre ellos.
                      </p>
                    )}
                  </div>
                )}

                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-[#CBD5E1]">Zoom</span>
                      <span className="font-mono text-[#94A3B8] tabular-nums">
                        {segAspect.zoom.toFixed(2)}×
                      </span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={2}
                      step={0.02}
                      value={segAspect.zoom}
                      onChange={(e) =>
                        onChangeSegmentAspect(selectedSegment.id, { zoom: Number(e.target.value) })
                      }
                      className="studio-slider accent-slider"
                    />
                  </div>

                  {segAspect.zoom > 1.01 && (
                    <div className="grid grid-cols-2 gap-3">
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-[#CBD5E1]">Mover X</span>
                          <span className="font-mono text-[#94A3B8] tabular-nums">
                            {Math.round(segAspect.cropOffsetX * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={-1}
                          max={1}
                          step={0.02}
                          value={segAspect.cropOffsetX}
                          onChange={(e) =>
                            onChangeSegmentAspect(selectedSegment.id, {
                              cropOffsetX: Number(e.target.value),
                            })
                          }
                          className="studio-slider"
                        />
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-[#CBD5E1]">Mover Y</span>
                          <span className="font-mono text-[#94A3B8] tabular-nums">
                            {Math.round(segAspect.cropOffsetY * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={-1}
                          max={1}
                          step={0.02}
                          value={segAspect.cropOffsetY}
                          onChange={(e) =>
                            onChangeSegmentAspect(selectedSegment.id, {
                              cropOffsetY: Number(e.target.value),
                            })
                          }
                          className="studio-slider"
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex flex-col gap-2">
                  <span className="text-xs font-medium text-[#E2E8F0]">Color del clip</span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {COLOR_PRESETS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() =>
                          onChangeSegmentColor(selectedSegment.id, {
                            ...segColor,
                            preset: p.id,
                            ...p.values,
                          })
                        }
                        className={`py-2 px-3 rounded-md border text-xs font-medium cursor-pointer ${
                          segColor.preset === p.id
                            ? 'border-[#F43F2C] bg-[#F43F2C]/12 text-white'
                            : 'border-[#232A35] bg-[#141922] text-[#CBD5E1] hover:border-[#344052]'
                        }`}
                      >
                        {p.name}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-col gap-3.5">
                  {(
                    [
                      { key: 'ultraDetail', label: 'Ultra Detalle (Textura)', min: 0, max: 1, step: 0.02 },
                      { key: 'clarity', label: 'Claridad 4K / HDR', min: 0, max: 1, step: 0.02 },
                      { key: 'brightness', label: 'Brillo', min: -0.35, max: 0.35, step: 0.01 },
                      { key: 'contrast', label: 'Contraste', min: 0.6, max: 1.6, step: 0.02 },
                      { key: 'saturation', label: 'Saturación', min: 0, max: 1.8, step: 0.02 },
                      { key: 'vignette', label: 'Viñeta', min: 0, max: 1, step: 0.02 },
                      { key: 'sharpen', label: 'Enfoque nítido', min: 0, max: 1, step: 0.02 },
                      { key: 'motionBlur', label: 'Desenfoque de movimiento', min: 0, max: 1, step: 0.02 },
                      { key: 'impactPulse', label: 'Pulso en impacto', min: 0, max: 1, step: 0.02 },
                    ] as const
                  ).map((s) => {
                    const val =
                      s.key === 'clarity'
                        ? (segColor.clarity ?? 0)
                        : s.key === 'ultraDetail'
                          ? (segColor.ultraDetail ?? 0)
                          : segColor[s.key];
                    const isAccent = s.key === 'clarity' || s.key === 'ultraDetail';
                    return (
                      <div key={s.key} className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-[#CBD5E1]">{s.label}</span>
                          <span className="font-mono text-[#94A3B8] tabular-nums">
                            {s.key === 'brightness'
                              ? `${val >= 0 ? '+' : ''}${Math.round(val * 100)}%`
                              : `${Math.round(val * 100)}%`}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={s.min}
                          max={s.max}
                          step={s.step}
                          value={val}
                          onChange={(e) =>
                            onChangeSegmentColor(selectedSegment.id, {
                              ...segColor,
                              preset:
                                s.key === 'brightness' ||
                                s.key === 'contrast' ||
                                s.key === 'saturation' ||
                                s.key === 'vignette' ||
                                s.key === 'clarity' ||
                                s.key === 'ultraDetail'
                                  ? 'custom'
                                  : segColor.preset,
                              [s.key]: Number(e.target.value),
                            })
                          }
                          className={`studio-slider ${isAccent ? 'accent-slider' : ''}`}
                        />
                      </div>
                    );
                  })}
                </div>

                <div className="h-px bg-[#1D232E]" />

                {/* Interactive Lighting (Iluminación): Ninguna / Luz del sol */}
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#F1F5F9]">Iluminación</span>
                    {segLights.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const nextOpen = !lightPanelOpen;
                          setLightPanelOpen(nextOpen);
                          if (nextOpen && !editingLightId && segLights[0]) {
                            onChangeEditingLightId?.(segLights[0].id);
                          }
                          if (!nextOpen) {
                            onChangeEditingLightId?.(null);
                          }
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-[#22D3EE] hover:text-[#67E8F9] cursor-pointer"
                      >
                        <SlidersHorizontal className="w-3 h-3" aria-hidden="true" />
                        <span>{lightPanelOpen ? 'Ocultar ajustes' : 'Ajustar luz'}</span>
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    {/* Ninguna */}
                    <button
                      type="button"
                      onClick={() => {
                        updateSegmentLights([]);
                        onChangeEditingLightId?.(null);
                        setLightPanelOpen(false);
                      }}
                      className="flex flex-col items-center gap-1 cursor-pointer group"
                    >
                      <div
                        className={`w-full aspect-square rounded-lg border-2 flex items-center justify-center bg-[#141922] transition-colors ${
                          segLights.length === 0
                            ? 'border-[#22D3EE] text-[#F1F5F9]'
                            : 'border-[#232A35] text-[#64748B] group-hover:border-[#3A4558]'
                        }`}
                      >
                        <Ban className="w-5 h-5" aria-hidden="true" />
                      </div>
                      <span className="text-[10px] font-medium text-[#CBD5E1] text-center leading-tight">
                        Ninguna
                      </span>
                    </button>

                    {/* Luz del sol */}
                    {(() => {
                      const hasSun = segLights.some((l) => l.preset === 'sun');
                      const isSunActive = activeLight?.preset === 'sun' && lightPanelOpen;
                      return (
                        <button
                          type="button"
                          onClick={() => handleSelectLightPreset('sun', true)}
                          className="flex flex-col items-center gap-1 cursor-pointer group"
                        >
                          <div
                            className={`relative w-full aspect-square rounded-lg border-2 overflow-hidden flex items-center justify-center transition-colors ${
                              hasSun
                                ? 'border-[#22D3EE]'
                                : 'border-[#232A35] group-hover:border-[#3A4558]'
                            }`}
                            style={{
                              background:
                                'radial-gradient(circle at 75% 22%, rgba(255,214,102,0.85) 0%, rgba(245,158,11,0.35) 38%, #16181F 85%)',
                            }}
                          >
                            {isSunActive ? (
                              <SlidersHorizontal className="w-5 h-5 text-white drop-shadow" aria-hidden="true" />
                            ) : (
                              <Sun className="w-5 h-5 text-[#FDE68A] drop-shadow" aria-hidden="true" />
                            )}
                            {hasSun && !isSunActive && (
                              <span
                                className="absolute bottom-1 right-1 w-4 h-4 rounded bg-black/65 flex items-center justify-center"
                                aria-hidden="true"
                              >
                                <SlidersHorizontal className="w-2.5 h-2.5 text-[#22D3EE]" />
                              </span>
                            )}
                          </div>
                          <span className="text-[10px] font-medium text-[#CBD5E1] text-center leading-tight">
                            Luz del sol
                          </span>
                        </button>
                      );
                    })()}

                  </div>

                  {/* Full lighting adjustment panel */}
                  {lightPanelOpen && activeLight && (
                    <div className="mt-1 rounded-xl border border-[#2A3342] bg-[#14171D] p-3 flex flex-col gap-3.5">
                      {/* Panel top bar */}
                      <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#232A35]">
                        <button
                          type="button"
                          onClick={handleResetActiveLight}
                          className="inline-flex items-center gap-1 text-[11px] text-[#CBD5E1] hover:text-white cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" aria-hidden="true" />
                          <span>Restablecer</span>
                        </button>
                        <span className="text-[11px] font-semibold text-[#F1F5F9] truncate">
                          Luz del sol
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setLightPanelOpen(false);
                            onChangeEditingLightId?.(null);
                          }}
                          title="Cerrar ajustes de luz"
                          className="w-6 h-6 rounded-full border border-[#344052] flex items-center justify-center text-[#CBD5E1] hover:text-white hover:bg-[#1F2734] cursor-pointer"
                        >
                          <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>

                      {/* Multi-light tabs: Iluminación 1 + */}
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {segLights.map((l, idx) => {
                          const isCurrent = l.id === activeLight.id;
                          return (
                            <div
                              key={l.id}
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border cursor-pointer ${
                                isCurrent
                                  ? 'border-[#22D3EE]/70 bg-[#22D3EE]/12 text-white'
                                  : 'border-[#232A35] bg-[#1B2029] text-[#94A3B8] hover:text-white'
                              }`}
                              onClick={() => onChangeEditingLightId?.(l.id)}
                            >
                              <Sun className="w-3 h-3 text-[#22D3EE]" aria-hidden="true" />
                              <span>Iluminación {idx + 1}</span>
                              {segLights.length > 0 && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleDeleteLight(l.id);
                                  }}
                                  title="Eliminar esta luz"
                                  className="ml-0.5 text-[#64748B] hover:text-[#F87171] cursor-pointer"
                                >
                                  <Trash2 className="w-2.5 h-2.5" aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          );
                        })}
                        <button
                          type="button"
                          onClick={handleAddLight}
                          title="Agregar otra luz"
                          className="w-6 h-6 rounded-full bg-[#232A35] hover:bg-[#334155] text-[#E2E8F0] flex items-center justify-center cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>

                      {/* Tipo: Punto / Direccional */}
                      <div className="flex flex-col gap-1.5">
                        <span className="text-[11px] text-[#94A3B8]">Tipo</span>
                        <div className="grid grid-cols-2 gap-1.5">
                          {(
                            [
                              { id: 'point', label: 'Punto' },
                              { id: 'directional', label: 'Direccional' },
                            ] as const
                          ).map((t) => (
                            <button
                              key={t.id}
                              type="button"
                              onClick={() => handleUpdateActiveLight({ type: t.id })}
                              className={`py-1.5 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                                activeLight.type === t.id
                                  ? 'border-[#22D3EE] bg-[#22D3EE]/12 text-white'
                                  : 'border-[#2B3340] bg-[#1E232B] text-[#CBD5E1] hover:border-[#3E4A5E]'
                              }`}
                            >
                              {t.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Color swatches + custom rainbow color picker */}
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[11px] text-[#94A3B8] mr-1">Color</span>
                        <label
                          title="Elegir cualquier color"
                          className="relative w-6 h-6 rounded-full cursor-pointer shrink-0 border border-white/25 overflow-hidden"
                          style={{
                            background:
                              'conic-gradient(#FF3B30, #FFD60A, #34C759, #00C7BE, #007AFF, #AF52DE, #FF2D55, #FF3B30)',
                          }}
                        >
                          <input
                            type="color"
                            value={activeLight.color}
                            onChange={(e) => handleUpdateActiveLight({ color: e.target.value })}
                            className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                          />
                        </label>
                        {LIGHT_COLOR_SWATCHES.map((sw) => {
                          const selected =
                            activeLight.color.toUpperCase() === sw.hex.toUpperCase();
                          return (
                            <button
                              key={sw.hex}
                              type="button"
                              title={sw.label}
                              onClick={() => handleUpdateActiveLight({ color: sw.hex })}
                              style={{ backgroundColor: sw.hex }}
                              className={`w-6 h-6 rounded-full cursor-pointer transition-transform ${
                                selected
                                  ? 'ring-2 ring-white ring-offset-2 ring-offset-[#14171D] scale-105'
                                  : 'border border-white/15 hover:scale-105'
                              }`}
                            />
                          );
                        })}
                      </div>

                      {/* Sliders: Intensidad, Radio, Distancia, Iluminación, Brillo */}
                      <div className="flex flex-col gap-2.5">
                        {(
                          [
                            { key: 'intensity', label: 'Intensidad' },
                            { key: 'radius', label: 'Radio' },
                            ...(activeLight.type === 'directional'
                              ? [{ key: 'distance' as const, label: 'Distancia' }]
                              : []),
                            { key: 'ambient', label: 'Iluminación' },
                            { key: 'brightness', label: 'Brillo' },
                          ] as {
                            key: 'intensity' | 'radius' | 'distance' | 'ambient' | 'brightness';
                            label: string;
                          }[]
                        ).map((sl) => {
                          const rawVal = Number(activeLight[sl.key]);
                          const safeVal = Number.isFinite(rawVal) ? rawVal : 0;
                          return (
                          <div key={sl.key} className="flex flex-col gap-1">
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="text-[#CBD5E1]">{sl.label}</span>
                              <span className="font-mono text-[#94A3B8] tabular-nums">
                                {Math.round(safeVal * 100)}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={1}
                              step={0.01}
                              value={safeVal}
                              onChange={(e) =>
                                handleUpdateActiveLight({ [sl.key]: Number(e.target.value) })
                              }
                              className="studio-slider cyan-slider"
                            />
                          </div>
                          );
                        })}
                      </div>

                      {/* Objeto: Ambos / Personas / Fondo */}
                      <div className="flex flex-col gap-1.5">
                        <span className="text-[11px] text-[#94A3B8]">Objeto</span>
                        <div className="grid grid-cols-3 gap-1.5">
                          {(
                            [
                              { id: 'both', label: 'Ambos' },
                              { id: 'subject', label: 'Personas' },
                              { id: 'background', label: 'Fondo' },
                            ] as { id: LightTarget; label: string }[]
                          ).map((obj) => (
                            <button
                              key={obj.id}
                              type="button"
                              onClick={() => handleUpdateActiveLight({ target: obj.id })}
                              className={`py-1.5 rounded-md border text-[11px] font-medium cursor-pointer transition-colors ${
                                activeLight.target === obj.id
                                  ? 'border-[#22D3EE] bg-[#22D3EE]/12 text-white'
                                  : 'border-[#2B3340] bg-[#1E232B] text-[#CBD5E1] hover:border-[#3E4A5E]'
                              }`}
                            >
                              {obj.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <p className="text-[10px] leading-snug text-[#64748B]">
                        Arrastra el círculo amarillo en el video para mover la luz
                        {activeLight.type === 'directional'
                          ? ' y la punta de la flecha para cambiar su dirección.'
                          : '.'}
                      </p>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      onResetSegmentImage(selectedSegment.id);
                      onChangeEditingLightId?.(null);
                      setLightPanelOpen(false);
                    }}
                    className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-md border border-[#2A3342] text-[11px] font-medium text-[#CBD5E1] hover:text-white hover:bg-[#1A212D] cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" aria-hidden="true" />
                    <span>Restablecer clip</span>
                  </button>
                </div>
              </>
            )}
          </>
        )}

        {tab === 'capas' && (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-1 gap-2">
              {onAddOverlay && (
                <button
                  type="button"
                  onClick={onAddOverlay}
                  className="w-full py-2.5 px-3 rounded-md border border-[#22D3EE]/35 bg-[#0E7490]/15 hover:bg-[#0E7490]/25 text-[#CFFAFE] text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>+ Superposición (video encima)</span>
                </button>
              )}
              {onAddAudio && (
                <button
                  type="button"
                  onClick={onAddAudio}
                  className="w-full py-2.5 px-3 rounded-md border border-[#34D399]/35 bg-[#059669]/15 hover:bg-[#059669]/25 text-[#D1FAE5] text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Music2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>+ Agregar audio / sonido</span>
                </button>
              )}
            </div>

            <p className="text-[11px] leading-relaxed text-[#64748B]">
              Arrastra cualquier superposición en la vista previa. Si la sacas fuera del cuadro,
              el video queda oculto pero su audio sigue sonando.
            </p>

            {/* Video Overlays list */}
            <div className="flex flex-col gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[#94A3B8]">
                Superposiciones ({overlays.length})
              </span>
              {overlays.length === 0 ? (
                <p className="text-[11px] text-[#64748B]">No has agregado videos encima.</p>
              ) : (
                overlays.map((ov) => {
                  const isSel = selectedOverlayId === ov.id;
                  const offFrame = ov.x < -0.1 || ov.x > 1.1 || ov.y < -0.1 || ov.y > 1.1;
                  return (
                    <div
                      key={ov.id}
                      onClick={() => onSelectOverlay?.(ov.id)}
                      className={`p-3 rounded-md border flex flex-col gap-2.5 ${
                        isSel
                          ? 'border-[#22D3EE] bg-[#131C26]'
                          : 'border-[#232A35] bg-[#141922]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#F1F5F9] truncate">
                          {ov.name}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onUpdateOverlay?.(ov.id, { muted: !ov.muted });
                            }}
                            title={ov.muted ? 'Activar audio' : 'Silenciar'}
                            className="w-6 h-6 rounded flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1F2734] cursor-pointer"
                          >
                            {ov.muted ? (
                              <VolumeX className="w-3.5 h-3.5 text-[#F87171]" aria-hidden="true" />
                            ) : (
                              <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteOverlay?.(ov.id);
                            }}
                            title="Eliminar superposición"
                            className="w-6 h-6 rounded flex items-center justify-center text-[#94A3B8] hover:text-[#FF7766] hover:bg-[#1F2734] cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onUpdateOverlay?.(ov.id, { x: 2.0, y: 0.5 });
                          }}
                          className={`flex-1 inline-flex items-center justify-center gap-1 py-1 px-2 rounded border text-[10px] font-medium cursor-pointer ${
                            offFrame
                              ? 'border-[#22D3EE] bg-[#0891B2]/25 text-[#CFFAFE]'
                              : 'border-[#2A3342] text-[#CBD5E1] hover:bg-[#1A212D]'
                          }`}
                        >
                          <EyeOff className="w-3 h-3" aria-hidden="true" />
                          <span>Solo audio</span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onUpdateOverlay?.(ov.id, { x: 0.5, y: 0.5 });
                          }}
                          className="flex-1 inline-flex items-center justify-center gap-1 py-1 px-2 rounded border border-[#2A3342] text-[10px] font-medium text-[#CBD5E1] hover:bg-[#1A212D] cursor-pointer"
                        >
                          <Crosshair className="w-3 h-3" aria-hidden="true" />
                          <span>Centrar</span>
                        </button>
                      </div>

                      <div className="flex flex-col gap-1.5 text-[11px]">
                        <div className="flex justify-between">
                          <span className="text-[#CBD5E1]">Inicio en línea</span>
                          <span className="font-mono text-[#94A3B8] tabular-nums">
                            {formatShortTime(ov.timelineStart)}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={Math.max(0.5, segments.reduce((a, s) => a + (s.end - s.start) / Math.max(0.01, s.speed), 0))}
                          step={0.05}
                          value={ov.timelineStart}
                          onChange={(e) =>
                            onUpdateOverlay?.(ov.id, { timelineStart: Number(e.target.value) })
                          }
                          className="studio-slider"
                        />

                        <div className="flex justify-between mt-0.5">
                          <span className="text-[#CBD5E1]">Volumen</span>
                          <span className="font-mono text-[#94A3B8] tabular-nums">
                            {Math.round(ov.volume * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={1.5}
                          step={0.05}
                          value={ov.volume}
                          onChange={(e) =>
                            onUpdateOverlay?.(ov.id, { volume: Number(e.target.value) })
                          }
                          className="studio-slider"
                        />

                        <div className="grid grid-cols-2 gap-2 mt-0.5">
                          <div>
                            <div className="flex justify-between">
                              <span className="text-[#CBD5E1]">Tamaño</span>
                              <span className="font-mono text-[#94A3B8] tabular-nums">
                                {Math.round(ov.scale * 100)}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0.15}
                              max={1.2}
                              step={0.02}
                              value={ov.scale}
                              onChange={(e) =>
                                onUpdateOverlay?.(ov.id, { scale: Number(e.target.value) })
                              }
                              className="studio-slider mt-1"
                            />
                          </div>
                          <div>
                            <div className="flex justify-between">
                              <span className="text-[#CBD5E1]">Opacidad</span>
                              <span className="font-mono text-[#94A3B8] tabular-nums">
                                {Math.round(ov.opacity * 100)}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={1}
                              step={0.02}
                              value={ov.opacity}
                              onChange={(e) =>
                                onUpdateOverlay?.(ov.id, { opacity: Number(e.target.value) })
                              }
                              className="studio-slider mt-1"
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="h-px bg-[#1D232E]" />

            {/* Audio Tracks list */}
            <div className="flex flex-col gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[#94A3B8]">
                Audios extra ({audioTracks.length})
              </span>
              {audioTracks.length === 0 ? (
                <p className="text-[11px] text-[#64748B]">Sin pistas de música o sonido extra.</p>
              ) : (
                audioTracks.map((tr) => (
                  <div
                    key={tr.id}
                    className="p-3 rounded-md border border-[#232A35] bg-[#141922] flex flex-col gap-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#F1F5F9] truncate">
                        {tr.name}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => onUpdateAudio?.(tr.id, { muted: !tr.muted })}
                          title={tr.muted ? 'Activar audio' : 'Silenciar'}
                          className="w-6 h-6 rounded flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1F2734] cursor-pointer"
                        >
                          {tr.muted ? (
                            <VolumeX className="w-3.5 h-3.5 text-[#F87171]" aria-hidden="true" />
                          ) : (
                            <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteAudio?.(tr.id)}
                          title="Eliminar audio"
                          className="w-6 h-6 rounded flex items-center justify-center text-[#94A3B8] hover:text-[#FF7766] hover:bg-[#1F2734] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5 text-[11px]">
                      <div className="flex justify-between">
                        <span className="text-[#CBD5E1]">Inicio en línea</span>
                        <span className="font-mono text-[#94A3B8] tabular-nums">
                          {formatShortTime(tr.timelineStart)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(0.5, segments.reduce((a, s) => a + (s.end - s.start) / Math.max(0.01, s.speed), 0))}
                        step={0.05}
                        value={tr.timelineStart}
                        onChange={(e) =>
                          onUpdateAudio?.(tr.id, { timelineStart: Number(e.target.value) })
                        }
                        className="studio-slider"
                      />

                      <div className="flex justify-between mt-0.5">
                        <span className="text-[#CBD5E1]">Volumen</span>
                        <span className="font-mono text-[#94A3B8] tabular-nums">
                          {Math.round(tr.volume * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1.5}
                        step={0.05}
                        value={tr.volume}
                        onChange={(e) =>
                          onUpdateAudio?.(tr.id, { volume: Number(e.target.value) })
                        }
                        className="studio-slider"
                      />
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {tab === 'cortes' && (
          <div className="flex flex-col gap-2">
            {onAddClip && (
              <button
                type="button"
                onClick={onAddClip}
                className="w-full py-2 px-3 rounded-md bg-[#F43F2C]/15 hover:bg-[#F43F2C]/25 text-[#FF8575] text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Agregar otro clip de video</span>
              </button>
            )}
            <p className="text-[11px] leading-relaxed text-[#94A3B8]">
              Usa las flechas (o arrastra en la línea de tiempo) para reordenar, o duplica
              cualquier clip. Deshacer: <span className="font-mono text-[#E2E8F0]">Ctrl+Z</span>.
            </p>
            {segments.map((seg, idx) => {
              const selected = selectedSegment?.id === seg.id;
              const slow = !isSegmentNativeSpeed(seg);
              const segClip = (seg.sourceClipId && mediaSources?.[seg.sourceClipId]) || clip;
              return (
                <div
                  key={seg.id}
                  onClick={() => onSelectSegment(seg.id)}
                  className={`p-3 rounded-md border transition-colors cursor-pointer ${
                    selected
                      ? 'border-[#F43F2C] bg-[#161C26]'
                      : 'border-[#232A35] bg-[#141922] hover:border-[#344052]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#F1F5F9]">
                      #{idx + 1}{' '}
                      <span
                        className={`font-mono font-normal ${
                          slow ? 'text-[#FF8575]' : 'text-[#94A3B8]'
                        }`}
                      >
                        · {seg.useCurve ? 'Curva' : `${seg.speed.toFixed(seg.speed % 1 === 0 ? 0 : 2)}×`}
                      </span>
                    </span>
                    <div className="flex items-center gap-0.5">
                      {onDuplicateSegment && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDuplicateSegment(seg.id);
                          }}
                          title="Duplicar clip"
                          className="w-6 h-6 rounded flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1F2734] cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                      {segments.length > 1 && (
                        <>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={(e) => {
                              e.stopPropagation();
                              onMoveSegment(idx, 0);
                            }}
                            title="Mover de primero"
                            className="w-6 h-6 rounded flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1F2734] disabled:text-[#3E4859] disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed"
                          >
                            <ChevronsUp className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={(e) => {
                              e.stopPropagation();
                              onMoveSegment(idx, idx - 1);
                            }}
                            title="Subir posición"
                            className="w-6 h-6 rounded flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1F2734] disabled:text-[#3E4859] disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed"
                          >
                            <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === segments.length - 1}
                            onClick={(e) => {
                              e.stopPropagation();
                              onMoveSegment(idx, idx + 1);
                            }}
                            title="Bajar posición"
                            className="w-6 h-6 rounded flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1F2734] disabled:text-[#3E4859] disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed"
                          >
                            <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        disabled={segments.length <= 1}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteSegment(seg.id);
                        }}
                        title="Eliminar clip"
                        className="w-6 h-6 rounded flex items-center justify-center text-[#94A3B8] hover:text-[#FF7766] hover:bg-[#1F2734] disabled:text-[#3E4859] disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-[#94A3B8] tabular-nums truncate">
                    {formatTimecode(seg.start)} → {formatTimecode(seg.end)}
                    {(seg.zoom ?? 1) > 1.01 ? ` · ${(seg.zoom ?? 1).toFixed(2)}× zoom` : ''}
                    {hasMultipleSources ? ` · ${segClip.name}` : ''}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
