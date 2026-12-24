import { useState } from 'react';
import { Trash2, Loader2, Sparkles, ArrowUp, ArrowDown, ChevronsUp, RotateCcw, Copy } from 'lucide-react';
import type {
  AspectRatioMode,
  AspectSettings,
  BlendStyle,
  ClipInfo,
  ClipSegment,
  ColorSettings,
  EngineMode,
  FlowQuality,
  OutputFpsOption,
  SourceFpsOption,
} from '../types';
import { COLOR_PRESETS, getSegmentAspect, getSegmentColor } from '../lib/presets';
import { formatShortTime, formatTimecode, isSegmentNativeSpeed } from '../lib/timeMath';

interface InspectorProps {
  clip: ClipInfo;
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
  cachedSegmentIds: Set<string>;
  onChangeEngine: (e: EngineMode) => void;
  onChangeBlendStyle: (b: BlendStyle) => void;
  onChangeFlowQuality: (q: FlowQuality) => void;
  onChangeSourceFps: (fps: SourceFpsOption) => void;
  onChangeOutputFps: (fps: OutputFpsOption) => void;
  onChangeAspect: (a: AspectSettings) => void;
  onChangeSegmentAspect: (segId: string, patch: { zoom?: number; cropOffsetX?: number; cropOffsetY?: number }) => void;
  onChangeSegmentColor: (segId: string, c: ColorSettings) => void;
  onResetSegmentImage: (segId: string) => void;
  onCopyImageToAllSegments: (segId: string) => void;
  onSelectSegment: (id: string) => void;
  onDeleteSegment: (id: string) => void;
  onMoveSegment: (fromIndex: number, toIndex: number) => void;
  onChangeSegmentSpeed: (id: string, speed: number) => void;
  onPreCacheSegment: () => void;
  onOpenCurveTab: () => void;
}

type InspectorTab = 'motor' | 'imagen' | 'cortes';

const SPEED_BUTTONS = [1.0, 0.5, 0.35, 0.25, 0.15, 0.1];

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

const ASPECT_OPTIONS: { value: AspectRatioMode; label: string }[] = [
  { value: 'original', label: 'Original' },
  { value: '9:16', label: '9:16' },
  { value: '16:9', label: '16:9' },
  { value: '1:1', label: '1:1' },
];

export function Inspector({
  clip,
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
  cachedSegmentIds,
  onChangeEngine,
  onChangeBlendStyle,
  onChangeFlowQuality,
  onChangeSourceFps,
  onChangeOutputFps,
  onChangeAspect,
  onChangeSegmentAspect,
  onChangeSegmentColor,
  onResetSegmentImage,
  onCopyImageToAllSegments,
  onSelectSegment,
  onDeleteSegment,
  onMoveSegment,
  onChangeSegmentSpeed,
  onPreCacheSegment,
  onOpenCurveTab,
}: InspectorProps) {
  const [tab, setTab] = useState<InspectorTab>('motor');
  const effectiveFps = sourceFpsOverride > 0 ? sourceFpsOverride : clip.detectedFps;
  const selectedIndex = selectedSegment
    ? segments.findIndex((s) => s.id === selectedSegment.id)
    : -1;
  const isSelectedSlow = selectedSegment ? !isSegmentNativeSpeed(selectedSegment) : false;
  const needsFpsBoost = outputFps > effectiveFps + 4;
  const needsProcessing = isSelectedSlow || needsFpsBoost;
  const previewFps = Math.min(outputFps, 120);
  const isSelectedCached = selectedSegment ? cachedSegmentIds.has(selectedSegment.id) : false;
  const segAspect = getSegmentAspect(selectedSegment, aspect);
  const segColor = getSegmentColor(selectedSegment, color);

  return (
    <aside className="w-full lg:w-[320px] xl:w-[340px] shrink-0 border-t lg:border-t-0 lg:border-l border-[#232A35] bg-[#10141A] flex flex-col min-h-0">
      <div className="h-10 shrink-0 px-3 border-b border-[#1D232E] flex items-center gap-1">
        {(
          [
            { id: 'motor', label: 'Velocidad' },
            { id: 'imagen', label: 'Imagen' },
            { id: 'cortes', label: `Clips (${segments.length})` },
          ] as { id: InspectorTab; label: string }[]
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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

                <div className="grid grid-cols-3 gap-1.5">
                  {SPEED_BUTTONS.map((spd) => {
                    const active =
                      !selectedSegment.useCurve &&
                      Math.abs(selectedSegment.speed - spd) < 0.01;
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
                    min={0.05}
                    max={2.0}
                    step={0.01}
                    value={selectedSegment.speed}
                    onChange={(e) =>
                      onChangeSegmentSpeed(selectedSegment.id, Number(e.target.value))
                    }
                    className="studio-slider accent-slider"
                  />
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
                          {isSelectedCached
                            ? `Actualizar vista (${previewFps} FPS)`
                            : isSelectedSlow
                              ? `Suavizar este clip (${previewFps} FPS)`
                              : `Subir clip a ${previewFps} FPS`}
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
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-[#E2E8F0]">Formato del video (global)</span>
              <div className="grid grid-cols-4 gap-1 p-1 rounded-md bg-[#0B0E13] border border-[#202733]">
                {ASPECT_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onChangeAspect({ ...aspect, mode: opt.value })}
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

              {aspect.mode !== 'original' && (
                <label className="mt-1 flex items-center justify-between text-xs text-[#CBD5E1] cursor-pointer">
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
                      { key: 'brightness', label: 'Brillo', min: -0.35, max: 0.35, step: 0.01 },
                      { key: 'contrast', label: 'Contraste', min: 0.6, max: 1.6, step: 0.02 },
                      { key: 'saturation', label: 'Saturación', min: 0, max: 1.8, step: 0.02 },
                      { key: 'vignette', label: 'Viñeta', min: 0, max: 1, step: 0.02 },
                      { key: 'sharpen', label: 'Enfoque nítido', min: 0, max: 1, step: 0.02 },
                      { key: 'motionBlur', label: 'Desenfoque de movimiento', min: 0, max: 1, step: 0.02 },
                      { key: 'impactPulse', label: 'Pulso en impacto', min: 0, max: 1, step: 0.02 },
                    ] as const
                  ).map((s) => (
                    <div key={s.key} className="flex flex-col gap-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-[#CBD5E1]">{s.label}</span>
                        <span className="font-mono text-[#94A3B8] tabular-nums">
                          {s.key === 'brightness'
                            ? `${segColor.brightness >= 0 ? '+' : ''}${Math.round(segColor.brightness * 100)}%`
                            : `${Math.round(segColor[s.key] * 100)}%`}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={s.min}
                        max={s.max}
                        step={s.step}
                        value={segColor[s.key]}
                        onChange={(e) =>
                          onChangeSegmentColor(selectedSegment.id, {
                            ...segColor,
                            preset:
                              s.key === 'brightness' ||
                              s.key === 'contrast' ||
                              s.key === 'saturation' ||
                              s.key === 'vignette'
                                ? 'custom'
                                : segColor.preset,
                            [s.key]: Number(e.target.value),
                          })
                        }
                        className="studio-slider"
                      />
                    </div>
                  ))}
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => onResetSegmentImage(selectedSegment.id)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-md border border-[#2A3342] text-[11px] font-medium text-[#CBD5E1] hover:text-white hover:bg-[#1A212D] cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" aria-hidden="true" />
                    <span>Restablecer clip</span>
                  </button>
                  {segments.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onCopyImageToAllSegments(selectedSegment.id)}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-md border border-[#2A3342] text-[11px] font-medium text-[#CBD5E1] hover:text-white hover:bg-[#1A212D] cursor-pointer"
                    >
                      <Copy className="w-3 h-3" aria-hidden="true" />
                      <span>Copiar a todos</span>
                    </button>
                  )}
                </div>
              </>
            )}
          </>
        )}

        {tab === 'cortes' && (
          <div className="flex flex-col gap-2">
            <p className="text-[11px] leading-relaxed text-[#94A3B8]">
              Usa las flechas (o arrastra en la línea de tiempo) para mover cualquier clip al
              primero o al orden que quieras. Deshacer: <span className="font-mono text-[#E2E8F0]">Ctrl+Z</span>.
            </p>
            {segments.map((seg, idx) => {
              const selected = selectedSegment?.id === seg.id;
              const slow = !isSegmentNativeSpeed(seg);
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
                  <div className="mt-1 font-mono text-[11px] text-[#94A3B8] tabular-nums">
                    {formatTimecode(seg.start)} → {formatTimecode(seg.end)}
                    {(seg.zoom ?? 1) > 1.01 ? ` · ${(seg.zoom ?? 1).toFixed(2)}× zoom` : ''}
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
