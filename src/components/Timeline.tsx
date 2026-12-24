import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ZoomIn,
  ZoomOut,
  Trash2,
  Crosshair,
  Scissors,
  Undo2,
  Redo2,
  ChevronsLeft,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import type { ClipInfo, ClipSegment, TimeMap } from '../types';
import { findClosestThumbnail, type FilmstripFrame } from '../lib/mediaUtils';
import { clamp, formatShortTime, mapSrcToOutInSegment } from '../lib/timeMath';
import { hasCustomSegmentImage } from '../lib/presets';

interface TimelineProps {
  clip: ClipInfo;
  outTime: number;
  timeMap: TimeMap;
  segments: ClipSegment[];
  selectedSegmentId: string | null;
  impactMarkers: number[];
  filmstrip: FilmstripFrame[];
  waveform: Float32Array;
  hasAudio: boolean;
  canUndo: boolean;
  canRedo: boolean;
  cachedSegmentIds: Set<string>;
  onSeekOut: (time: number) => void;
  onSelectSegment: (id: string) => void;
  onUpdateSegmentBounds: (id: string, start: number, end: number) => void;
  onMoveSegment: (fromIndex: number, toIndex: number) => void;
  onSplit: () => void;
  onDeleteSelected: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onRemoveImpactMarker: (time: number) => void;
}

export function Timeline({
  clip,
  outTime,
  timeMap,
  segments,
  selectedSegmentId,
  impactMarkers,
  filmstrip,
  waveform,
  hasAudio,
  canUndo,
  canRedo,
  cachedSegmentIds,
  onSeekOut,
  onSelectSegment,
  onUpdateSegmentBounds,
  onMoveSegment,
  onSplit,
  onDeleteSelected,
  onUndo,
  onRedo,
  onRemoveImpactMarker,
}: TimelineProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [draggedIdx, setDraggedIdx] = useState<number | null>(null);
  const [dropTargetIdx, setDropTargetIdx] = useState<number | null>(null);
  const [dragState, setDragState] = useState<
    | null
    | { type: 'playhead' }
    | {
        type: 'trim-start' | 'trim-end';
        segmentId: string;
        initialClientX: number;
        initialStart: number;
        initialEnd: number;
        pxPerSec: number;
      }
  >(null);

  const selectedIndex = selectedSegmentId
    ? segments.findIndex((s) => s.id === selectedSegmentId)
    : -1;

  const totalOut = Math.max(0.1, timeMap.totalOutDuration);

  const clientXToOutTime = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const frac = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    return frac * totalOut;
  };

  useEffect(() => {
    if (!dragState) return;

    const handleMove = (e: PointerEvent) => {
      if (dragState.type === 'playhead') {
        onSeekOut(clientXToOutTime(e.clientX));
        return;
      }

      const deltaPx = e.clientX - dragState.initialClientX;
      const deltaSrcSec = deltaPx / Math.max(10, dragState.pxPerSec);
      const minLen = 0.08;

      if (dragState.type === 'trim-start') {
        const nextStart = clamp(
          dragState.initialStart + deltaSrcSec,
          0,
          dragState.initialEnd - minLen
        );
        onUpdateSegmentBounds(dragState.segmentId, nextStart, dragState.initialEnd);
      } else {
        const nextEnd = clamp(
          dragState.initialEnd + deltaSrcSec,
          dragState.initialStart + minLen,
          clip.duration
        );
        onUpdateSegmentBounds(dragState.segmentId, dragState.initialStart, nextEnd);
      }
    };

    const handleUp = () => setDragState(null);
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
  }, [dragState, clip.duration, totalOut, onSeekOut, onUpdateSegmentBounds]);

  // Ruler ticks based on the RIPPLE output duration (only the video that actually remains!)
  const rulerTicks = useMemo(() => {
    const approxStep = totalOut / (8 * zoom);
    const niceSteps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30];
    const step = niceSteps.find((s) => s >= approxStep) ?? 30;
    const ticks: number[] = [];
    for (let t = 0; t <= totalOut + 0.001; t += step) {
      ticks.push(Number(t.toFixed(2)));
    }
    return ticks;
  }, [totalOut, zoom]);

  // Build visible impact pins only for timestamps inside remaining segments
  const visiblePins = useMemo(() => {
    const pins: { srcTime: number; outTime: number }[] = [];
    for (const m of impactMarkers) {
      for (const seg of segments) {
        if (m >= seg.start && m <= seg.end) {
          const ot = mapSrcToOutInSegment(timeMap, seg.id, m);
          if (ot !== null) pins.push({ srcTime: m, outTime: ot });
          break;
        }
      }
    }
    return pins;
  }, [impactMarkers, segments, timeMap]);

  const startTrimDrag = (
    e: React.PointerEvent,
    type: 'trim-start' | 'trim-end',
    seg: ClipSegment,
    layoutOutDur: number
  ) => {
    e.stopPropagation();
    const el = trackRef.current;
    if (!el) return;
    const totalPx = el.getBoundingClientRect().width;
    const segPx = Math.max(24, (layoutOutDur / totalOut) * totalPx);
    const srcDur = Math.max(0.05, seg.end - seg.start);
    onSelectSegment(seg.id);
    setDragState({
      type,
      segmentId: seg.id,
      initialClientX: e.clientX,
      initialStart: seg.start,
      initialEnd: seg.end,
      pxPerSec: segPx / srcDur,
    });
  };

  return (
    <section className="shrink-0 border-t border-[#232A35] bg-[#0B0E13] flex flex-col select-none">
      {/* Clean toolbar */}
      <div className="h-9 px-4 border-b border-[#1A202A] flex items-center justify-between gap-4 overflow-x-auto">
        <div className="flex items-center gap-3 text-xs whitespace-nowrap shrink-0">
          <span className="font-medium text-[#E2E8F0]">Línea de tiempo</span>
          <span className="text-[#475569]">·</span>
          <span className="font-mono text-[#94A3B8] tabular-nums">
            {formatShortTime(timeMap.totalOutDuration)}
          </span>
          <span className="text-[#475569]">·</span>
          <span className="text-[#94A3B8] tabular-nums">
            {segments.length} {segments.length === 1 ? 'clip' : 'clips'}
          </span>

          <span className="h-3.5 w-px bg-[#232A35]" aria-hidden="true" />

          <button
            type="button"
            onClick={onSplit}
            title="Dividir clip en el cursor (S)"
            className="inline-flex items-center gap-1 text-[#CBD5E1] hover:text-white cursor-pointer"
          >
            <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Dividir</span>
          </button>

          <button
            type="button"
            onClick={onDeleteSelected}
            disabled={!selectedSegmentId || segments.length <= 1}
            title="Borrar clip seleccionado (Supr)"
            className="inline-flex items-center gap-1 text-[#CBD5E1] hover:text-[#FF7766] disabled:text-[#475569] disabled:cursor-not-allowed cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Eliminar clip</span>
          </button>

          {segments.length > 1 && selectedIndex >= 0 && (
            <>
              <span className="h-3.5 w-px bg-[#232A35]" aria-hidden="true" />
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  disabled={selectedIndex === 0}
                  onClick={() => onMoveSegment(selectedIndex, 0)}
                  title="Mover clip de primero"
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[#CBD5E1] hover:text-white hover:bg-[#1B222D] disabled:text-[#3E4859] disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed"
                >
                  <ChevronsLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="text-[11px]">Al 1º</span>
                </button>
                <button
                  type="button"
                  disabled={selectedIndex === 0}
                  onClick={() => onMoveSegment(selectedIndex, selectedIndex - 1)}
                  title="Mover a la izquierda"
                  className="w-6 h-6 rounded flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1B222D] disabled:text-[#3E4859] disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed"
                >
                  <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={selectedIndex >= segments.length - 1}
                  onClick={() => onMoveSegment(selectedIndex, selectedIndex + 1)}
                  title="Mover a la derecha"
                  className="w-6 h-6 rounded flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1B222D] disabled:text-[#3E4859] disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed"
                >
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </>
          )}

          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            title="Deshacer (Ctrl+Z)"
            className="w-6 h-6 rounded flex items-center justify-center text-[#94A3B8] hover:text-white disabled:text-[#3E4859] cursor-pointer disabled:cursor-not-allowed"
          >
            <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo}
            title="Rehacer (Ctrl+Y)"
            className="w-6 h-6 rounded flex items-center justify-center text-[#94A3B8] hover:text-white disabled:text-[#3E4859] cursor-pointer disabled:cursor-not-allowed"
          >
            <Redo2 className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            title="Alejar"
            onClick={() => setZoom((z) => Math.max(1, Number((z / 1.4).toFixed(2))))}
            className="w-6 h-6 rounded flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1B222D] cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          <span className="font-mono text-[11px] text-[#94A3B8] tabular-nums w-9 text-center">
            {zoom.toFixed(1)}×
          </span>
          <button
            type="button"
            title="Acercar"
            onClick={() => setZoom((z) => Math.min(12, Number((z * 1.4).toFixed(2))))}
            className="w-6 h-6 rounded flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1B222D] cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Scrollable clean ripple timeline */}
      <div className="overflow-x-auto overflow-y-hidden px-4 py-3">
        <div
          ref={trackRef}
          className="relative"
          style={{ width: `${Math.max(100, zoom * 100)}%`, minWidth: '100%' }}
        >
          {/* Time ruler */}
          <div
            className="relative h-5 mb-1 cursor-pointer"
            onPointerDown={(e) => {
              onSeekOut(clientXToOutTime(e.clientX));
              setDragState({ type: 'playhead' });
            }}
          >
            {rulerTicks.map((t) => (
              <div
                key={t}
                className="absolute top-0 flex flex-col items-start pointer-events-none"
                style={{ left: `${(t / totalOut) * 100}%` }}
              >
                <span className="font-mono text-[10px] text-[#64748B] tabular-nums -translate-x-1/2 whitespace-nowrap">
                  {formatShortTime(t)}
                </span>
                <div className="w-px h-1.5 bg-[#2A3342] mt-0.5" />
              </div>
            ))}

            {visiblePins.map((pin) => (
              <button
                key={`${pin.srcTime}-${pin.outTime}`}
                type="button"
                title="Impacto marcado — clic para ir, doble clic para quitar"
                onClick={(e) => {
                  e.stopPropagation();
                  onSeekOut(pin.outTime);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onRemoveImpactMarker(pin.srcTime);
                }}
                className="absolute top-0.5 -translate-x-1/2 w-4 h-4 flex items-center justify-center text-[#F43F2C] hover:text-[#FF7766] z-20 cursor-pointer"
                style={{ left: `${(pin.outTime / totalOut) * 100}%` }}
              >
                <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            ))}
          </div>

          {/* Pure ripple-packed clip track — deleted clips are GONE */}
          <div
            className="relative h-[68px] flex gap-[2px] cursor-pointer"
            onPointerDown={(e) => {
              if ((e.target as HTMLElement).dataset.handle) return;
              onSeekOut(clientXToOutTime(e.clientX));
              setDragState({ type: 'playhead' });
            }}
          >
            {timeMap.layouts.map((layout) => {
              const seg = segments[layout.segmentIndex];
              if (!seg) return null;
              const widthPct = (layout.outDuration / totalOut) * 100;
              const isSelected = seg.id === selectedSegmentId;
              const isSlow = layout.isSlowMo;
              const isCached = cachedSegmentIds.has(seg.id);

              // Pick clean evenly-spaced thumbnails matching THIS segment's real source timestamps
              const thumbCount = Math.max(1, Math.min(12, Math.round((widthPct * zoom) / 9)));
              const thumbs = Array.from({ length: thumbCount }, (_, i) => {
                const frac = thumbCount === 1 ? 0.5 : i / (thumbCount - 1);
                const srcT = seg.start + frac * (seg.end - seg.start);
                return findClosestThumbnail(filmstrip, srcT);
              });

              const speedLabel = seg.useCurve
                ? 'Curva'
                : `${seg.speed.toFixed(seg.speed % 1 === 0 ? 0 : 2)}×`;

              const hasFx = hasCustomSegmentImage(seg);
              const isDropTarget = dropTargetIdx === layout.segmentIndex && draggedIdx !== null && draggedIdx !== layout.segmentIndex;
              const isDragging = draggedIdx === layout.segmentIndex;

              return (
                <div
                  key={seg.id}
                  draggable={segments.length > 1 && dragState === null}
                  onDragStart={(e) => {
                    if ((e.target as HTMLElement).dataset.handle) {
                      e.preventDefault();
                      return;
                    }
                    setDraggedIdx(layout.segmentIndex);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', String(layout.segmentIndex));
                    onSelectSegment(seg.id);
                  }}
                  onDragOver={(e) => {
                    if (draggedIdx === null) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (dropTargetIdx !== layout.segmentIndex) {
                      setDropTargetIdx(layout.segmentIndex);
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const fromIdx =
                      draggedIdx !== null
                        ? draggedIdx
                        : parseInt(e.dataTransfer.getData('text/plain'), 10);
                    if (!Number.isNaN(fromIdx) && fromIdx !== layout.segmentIndex) {
                      onMoveSegment(fromIdx, layout.segmentIndex);
                    }
                    setDraggedIdx(null);
                    setDropTargetIdx(null);
                  }}
                  onDragEnd={() => {
                    setDraggedIdx(null);
                    setDropTargetIdx(null);
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectSegment(seg.id);
                  }}
                  title={
                    segments.length > 1
                      ? `Clip #${layout.segmentIndex + 1} — arrastra para reordenar`
                      : undefined
                  }
                  className={`relative h-full rounded-[5px] overflow-hidden bg-[#151B24] transition-all ${
                    isDragging ? 'opacity-45 scale-[0.98]' : ''
                  } ${
                    isDropTarget
                      ? 'ring-2 ring-inset ring-white z-20'
                      : isSelected
                        ? 'ring-2 ring-inset ring-[#F43F2C] z-10'
                        : isSlow
                          ? 'ring-1 ring-inset ring-[#F43F2C]/55'
                          : 'ring-1 ring-inset ring-[#2A3342]'
                  } ${segments.length > 1 ? 'cursor-grab active:cursor-grabbing' : ''}`}
                  style={{ width: `${widthPct}%`, minWidth: '4px' }}
                >
                  {/* Segment thumbnails */}
                  <div className="absolute inset-0 flex pointer-events-none">
                    {thumbs.map((url, idx) =>
                      url ? (
                        <img
                          key={idx}
                          src={url}
                          alt=""
                          draggable={false}
                          className="h-full flex-1 min-w-0 object-cover"
                        />
                      ) : (
                        <div key={idx} className="flex-1 bg-[#18202B]" />
                      )
                    )}
                  </div>

                  {/* Subtle top-left order number + custom image indicator */}
                  {(segments.length > 1 || hasFx) && (
                    <div className="pointer-events-none absolute top-1 left-1.5 flex items-center gap-1">
                      {segments.length > 1 && (
                        <span className="font-mono text-[9px] font-semibold text-white bg-black/70 px-1 rounded tabular-nums">
                          #{layout.segmentIndex + 1}
                        </span>
                      )}
                      {hasFx && (
                        <span className="font-mono text-[9px] font-semibold text-[#FF8575] bg-black/70 px-1 rounded">
                          FX
                        </span>
                      )}
                    </div>
                  )}

                  {/* Subtle bottom scrim & unboxed clip metadata (speed + duration) */}
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-black/80 via-black/35 to-transparent flex items-end justify-between px-1.5 pb-1">
                    <span
                      className={`font-mono text-[10px] font-semibold tabular-nums whitespace-nowrap truncate ${
                        isSlow ? 'text-[#FF8575]' : 'text-white/90'
                      }`}
                    >
                      {speedLabel}
                    </span>
                    {widthPct * zoom > 10 && (
                      <span className="font-mono text-[10px] text-white/75 tabular-nums whitespace-nowrap">
                        {formatShortTime(layout.outDuration)}
                        {isSlow && isCached ? ' · fluida' : ''}
                      </span>
                    )}
                  </div>

                  {/* Slim, clean trim handles ONLY on selected clip */}
                  {isSelected && (
                    <>
                      <div
                        data-handle="start"
                        draggable={false}
                        title="Arrastrar borde izquierdo"
                        onPointerDown={(e) =>
                          startTrimDrag(e, 'trim-start', seg, layout.outDuration)
                        }
                        className="absolute left-0 inset-y-0 w-1.5 bg-[#F43F2C] cursor-ew-resize z-20 hover:w-2 transition-all"
                      />
                      <div
                        data-handle="end"
                        draggable={false}
                        title="Arrastrar borde derecho"
                        onPointerDown={(e) =>
                          startTrimDrag(e, 'trim-end', seg, layout.outDuration)
                        }
                        className="absolute right-0 inset-y-0 w-1.5 bg-[#F43F2C] cursor-ew-resize z-20 hover:w-2 transition-all"
                      />
                    </>
                  )}
                </div>
              );
            })}
          </div>

          {/* Audio waveform synced to remaining segments */}
          <div
            className="relative h-7 mt-1.5 rounded-[5px] bg-[#10141A] border border-[#1E2530] flex gap-[2px] overflow-hidden cursor-pointer"
            onPointerDown={(e) => {
              onSeekOut(clientXToOutTime(e.clientX));
              setDragState({ type: 'playhead' });
            }}
          >
            {hasAudio && waveform.length > 0 ? (
              timeMap.layouts.map((layout) => {
                const widthPct = (layout.outDuration / totalOut) * 100;
                const startBucket = Math.floor(
                  (layout.srcStart / Math.max(0.1, clip.duration)) * waveform.length
                );
                const endBucket = Math.max(
                  startBucket + 1,
                  Math.ceil((layout.srcEnd / Math.max(0.1, clip.duration)) * waveform.length)
                );
                const slice = Array.from(waveform.slice(startBucket, endBucket));
                const step = Math.max(1, Math.floor(slice.length / 80));
                const bars: number[] = [];
                for (let i = 0; i < slice.length; i += step) bars.push(slice[i]);

                return (
                  <div
                    key={layout.segmentId}
                    className="h-full flex items-center gap-[1px] px-0.5 pointer-events-none"
                    style={{ width: `${widthPct}%`, minWidth: '4px' }}
                  >
                    {bars.map((amp, i) => (
                      <div
                        key={i}
                        className="flex-1 bg-[#475569]/70 rounded-full"
                        style={{ height: `${Math.max(10, Math.round(amp * 88))}%` }}
                      />
                    ))}
                  </div>
                );
              })
            ) : (
              <span className="px-3 self-center text-[11px] text-[#64748B] pointer-events-none">
                Sin pista de audio
              </span>
            )}
          </div>

          {/* Crisp vertical playhead */}
          <div
            className="absolute top-0 bottom-0 w-[1.5px] bg-white pointer-events-none z-30"
            style={{
              left: `${(clamp(outTime, 0, totalOut) / totalOut) * 100}%`,
              transform: 'translateX(-50%)',
            }}
          >
            <div className="w-2.5 h-2.5 bg-white rotate-45 -ml-[4px] -mt-0.5 rounded-[1px]" />
          </div>
        </div>
      </div>
    </section>
  );
}
