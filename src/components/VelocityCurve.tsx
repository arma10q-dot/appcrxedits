import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, RotateCcw } from 'lucide-react';
import type { ClipSegment, VelocityPoint, VelocityPresetId } from '../types';
import { MAX_SPEED, MIN_SPEED, clamp, evaluateVelocityCurve } from '../lib/timeMath';
import { VELOCITY_PRESETS } from '../lib/presets';

interface VelocityCurveProps {
  segment: ClipSegment | null;
  srcTime: number;
  impactMarkers: number[];
  onChangePoints: (next: VelocityPoint[], preset: VelocityPresetId) => void;
  onApplyPreset: (id: Exclude<VelocityPresetId, 'custom'>) => void;
  compact?: boolean;
}

const SPEED_TICKS = [4.0, 2.0, 1.0, 0.5, 0.25, 0.1, 0.05, 0.01];

function speedToY(speed: number): number {
  const s = clamp(speed, MIN_SPEED, MAX_SPEED);
  const norm = Math.log(s / MIN_SPEED) / Math.log(MAX_SPEED / MIN_SPEED);
  return 1 - norm;
}

function yToSpeed(yNorm: number): number {
  const n = clamp(1 - yNorm, 0, 1);
  return clamp(MIN_SPEED * Math.pow(MAX_SPEED / MIN_SPEED, n), MIN_SPEED, MAX_SPEED);
}

export function VelocityCurve({
  segment,
  srcTime,
  impactMarkers,
  onChangePoints,
  onApplyPreset,
  compact = false,
}: VelocityCurveProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const sorted = useMemo(
    () =>
      segment
        ? [...segment.curvePoints].sort((a, b) => a.t - b.t)
        : [
            { id: 'a', t: 0, speed: 1 },
            { id: 'b', t: 1, speed: 1 },
          ],
    [segment]
  );

  const activeNormTime = useMemo(() => {
    if (!segment) return null;
    if (srcTime < segment.start || srcTime > segment.end) return null;
    return clamp((srcTime - segment.start) / Math.max(0.01, segment.end - segment.start), 0, 1);
  }, [segment, srcTime]);

  const impactNorms = useMemo(() => {
    if (!segment) return [];
    const dur = Math.max(0.01, segment.end - segment.start);
    return impactMarkers
      .filter((m) => m >= segment.start && m <= segment.end)
      .map((m) => clamp((m - segment.start) / dur, 0, 1));
  }, [impactMarkers, segment]);

  const padL = 42;
  const padR = 14;
  const padT = 16;
  const padB = 22;
  const vbW = 640;
  const vbH = compact ? 180 : 240;
  const plotW = vbW - padL - padR;
  const plotH = vbH - padT - padB;

  const toX = (t: number) => padL + clamp(t, 0, 1) * plotW;
  const toY = (s: number) => padT + speedToY(s) * plotH;

  const curvePaths = useMemo(() => {
    const steps = 120;
    let line = '';
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const s = evaluateVelocityCurve(sorted, t);
      const x = toX(t);
      const y = toY(s);
      line += `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)} `;
    }
    const baseY = toY(1.0);
    const area = `${line} L ${toX(1).toFixed(1)} ${baseY.toFixed(1)} L ${toX(0).toFixed(1)} ${baseY.toFixed(1)} Z`;
    return { line, area };
  }, [sorted, plotH]);

  const pointerToPlot = (clientX: number, clientY: number) => {
    const el = svgRef.current;
    if (!el) return { t: 0, speed: 1 };
    const rect = el.getBoundingClientRect();
    const xVb = ((clientX - rect.left) / Math.max(1, rect.width)) * vbW;
    const yVb = ((clientY - rect.top) / Math.max(1, rect.height)) * vbH;
    return {
      t: clamp((xVb - padL) / plotW, 0, 1),
      speed: yToSpeed((yVb - padT) / plotH),
    };
  };

  useEffect(() => {
    if (!draggingId || !segment) return;

    const handleMove = (e: PointerEvent) => {
      const { t, speed } = pointerToPlot(e.clientX, e.clientY);
      const idx = sorted.findIndex((p) => p.id === draggingId);
      if (idx === -1) return;

      const isFirst = idx === 0;
      const isLast = idx === sorted.length - 1;
      const minT = isFirst ? 0 : sorted[idx - 1].t + 0.02;
      const maxT = isLast ? 1 : sorted[idx + 1].t - 0.02;
      const clampedT = isFirst ? 0 : isLast ? 1 : clamp(t, minT, maxT);

      const next = sorted.map((p) =>
        p.id === draggingId
          ? { ...p, t: Number(clampedT.toFixed(4)), speed: Number(speed.toFixed(2)) }
          : p
      );
      onChangePoints(next, 'custom');
    };

    const handleUp = () => setDraggingId(null);
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
  }, [draggingId, sorted, segment, onChangePoints]);

  if (!segment) {
    return (
      <p className="text-xs text-[#94A3B8] py-4">
        Selecciona un clip en la línea de tiempo para editar su curva de velocidad.
      </p>
    );
  }

  const selectedPoint = sorted.find((p) => p.id === selectedId) ?? null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between text-xs text-[#94A3B8]">
        <span>Solo afecta al clip seleccionado. Los demás clips quedan intactos.</span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
        {VELOCITY_PRESETS.map((preset) => {
          const active = segment.useCurve && segment.curvePreset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => onApplyPreset(preset.id)}
              title={preset.description}
              className={`px-2.5 py-2 text-left rounded-md border text-xs transition-colors cursor-pointer ${
                active
                  ? 'border-[#F43F2C] bg-[#F43F2C]/12 text-[#F1F5F9]'
                  : 'border-[#232A35] bg-[#141922] text-[#CBD5E1] hover:border-[#364152] hover:text-white'
              }`}
            >
              <div className="font-medium truncate">{preset.name}</div>
            </button>
          );
        })}
      </div>

      <div className="rounded-lg border border-[#232A35] bg-[#0D1117] p-2">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${vbW} ${vbH}`}
          className="w-full h-auto block select-none touch-none cursor-crosshair"
          onDoubleClick={(e) => {
            const { t, speed } = pointerToPlot(e.clientX, e.clientY);
            if (t <= 0.02 || t >= 0.98) return;
            const newId = `pt-${Date.now()}`;
            setSelectedId(newId);
            onChangePoints(
              [...sorted, { id: newId, t: Number(t.toFixed(4)), speed: Number(speed.toFixed(2)) }],
              'custom'
            );
          }}
        >
          {SPEED_TICKS.map((tick) => {
            const y = toY(tick);
            const isOne = tick === 1.0;
            return (
              <g key={tick}>
                <line
                  x1={padL}
                  y1={y}
                  x2={vbW - padR}
                  y2={y}
                  stroke={isOne ? '#3B4659' : '#1E2530'}
                  strokeWidth={isOne ? 1.2 : 1}
                  strokeDasharray={isOne ? '4 4' : undefined}
                />
                <text
                  x={padL - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  fill={isOne ? '#CBD5E1' : '#64748B'}
                  fontSize="10"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {tick < 1 ? tick.toFixed(tick === 0.25 || tick === 0.05 || tick === 0.01 ? 2 : 1) : tick.toFixed(0)}×
                </text>
              </g>
            );
          })}

          {impactNorms.map((norm, i) => (
            <line
              key={i}
              x1={toX(norm)}
              y1={padT}
              x2={toX(norm)}
              y2={padT + plotH}
              stroke="#F43F2C"
              strokeOpacity={0.5}
              strokeWidth={1.2}
              strokeDasharray="3 3"
            />
          ))}

          {activeNormTime !== null && (
            <line
              x1={toX(activeNormTime)}
              y1={padT}
              x2={toX(activeNormTime)}
              y2={padT + plotH}
              stroke="#E2E8F0"
              strokeOpacity={0.7}
              strokeWidth={1.3}
            />
          )}

          <path d={curvePaths.area} fill="#F43F2C" fillOpacity={0.14} />
          <path
            d={curvePaths.line}
            fill="none"
            stroke="#F43F2C"
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {sorted.map((pt, idx) => {
            const x = toX(pt.t);
            const y = toY(pt.speed);
            const active = selectedId === pt.id || draggingId === pt.id;
            return (
              <g key={pt.id}>
                <circle
                  cx={x}
                  cy={y}
                  r={active ? 8 : 6}
                  fill={active ? '#F43F2C' : '#F1F5F9'}
                  stroke="#090B0E"
                  strokeWidth={2}
                  className="cursor-grab active:cursor-grabbing"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setSelectedId(pt.id);
                    setDraggingId(pt.id);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (sorted.length > 2 && idx !== 0 && idx !== sorted.length - 1) {
                      onChangePoints(
                        sorted.filter((p) => p.id !== pt.id),
                        'custom'
                      );
                      setSelectedId(null);
                    }
                  }}
                />
                {active && (
                  <text
                    x={x}
                    y={y - 12}
                    textAnchor="middle"
                    fill="#F1F5F9"
                    fontSize="10.5"
                    fontWeight="600"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {pt.speed.toFixed(2)}×
                  </text>
                )}
              </g>
            );
          })}
        </svg>

        <div className="mt-2 px-1 flex items-center justify-between gap-2 text-[11px] text-[#94A3B8]">
          <span>Doble clic en la gráfica para añadir punto; doble clic en un punto para borrarlo.</span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                const newId = `pt-${Date.now()}`;
                setSelectedId(newId);
                onChangePoints([...sorted, { id: newId, t: 0.5, speed: 0.25 }], 'custom');
              }}
              className="inline-flex items-center gap-1 text-[#CBD5E1] hover:text-white cursor-pointer"
            >
              <Plus className="w-3 h-3" aria-hidden="true" />
              <span>Punto</span>
            </button>
            <button
              type="button"
              onClick={() => onApplyPreset('normal')}
              className="inline-flex items-center gap-1 text-[#CBD5E1] hover:text-white cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" aria-hidden="true" />
              <span>1×</span>
            </button>
          </div>
        </div>
      </div>

      {selectedPoint && (
        <div className="flex items-center gap-3 px-3 py-2 rounded-md border border-[#232A35] bg-[#121720]">
          <span className="text-xs text-[#94A3B8] whitespace-nowrap">Velocidad</span>
          <input
            type="range"
            min={MIN_SPEED}
            max={MAX_SPEED}
            step={0.01}
            value={selectedPoint.speed}
            onChange={(e) => {
              const v = Number(e.target.value);
              onChangePoints(
                sorted.map((p) => (p.id === selectedPoint.id ? { ...p, speed: v } : p)),
                'custom'
              );
            }}
            className="studio-slider accent-slider flex-1"
          />
          <span className="font-mono text-xs text-[#F1F5F9] tabular-nums w-12 text-right">
            {selectedPoint.speed.toFixed(2)}×
          </span>
        </div>
      )}
    </div>
  );
}
