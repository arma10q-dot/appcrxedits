import { useEffect, useRef, useState } from 'react';
import type { LightEffect } from '../types';

interface LightGizmoProps {
  light: LightEffect;
  containerW: number;
  containerH: number;
  onChange: (patch: Partial<LightEffect>) => void;
}

/**
 * Interactive CapCut-style on-canvas light gizmo:
 * - Drag the yellow circle to reposition the light source anywhere on the frame
 * - For Directional lights, drag the dashed arrow tip to rotate direction smoothly (0..360°)
 */
export function LightGizmo({ light, containerW, containerH, onChange }: LightGizmoProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [dragMode, setDragMode] = useState<'move' | 'rotate' | null>(null);

  const safeX = Number.isFinite(light.x) ? Math.max(0, Math.min(1, light.x)) : 0.25;
  const safeY = Number.isFinite(light.y) ? Math.max(0, Math.min(1, light.y)) : 0.25;
  const cx = safeX * Math.max(1, containerW);
  const cy = safeY * Math.max(1, containerH);
  const angleRad = ((Number.isFinite(light.angle) ? light.angle : 45) * Math.PI) / 180;
  const arrowLen = Math.max(54, Math.min(88, Math.min(containerW, containerH) * 0.16));
  const tipX = cx + Math.cos(angleRad) * arrowLen;
  const tipY = cy + Math.sin(angleRad) * arrowLen;

  useEffect(() => {
    if (!dragMode) return;

    const onMove = (e: PointerEvent) => {
      const parent = rootRef.current?.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) return;

      if (dragMode === 'move') {
        const nx = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width));
        const ny = Math.max(0.02, Math.min(0.98, (e.clientY - rect.top) / rect.height));
        onChange({ x: Number(nx.toFixed(3)), y: Number(ny.toFixed(3)) });
      } else {
        const originX = rect.left + light.x * rect.width;
        const originY = rect.top + light.y * rect.height;
        const deg = (Math.atan2(e.clientY - originY, e.clientX - originX) * 180) / Math.PI;
        const normalized = Math.round(((deg % 360) + 360) % 360);
        onChange({ angle: normalized });
      }
    };

    const onUp = () => setDragMode(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [dragMode, light.x, light.y, onChange]);

  const headSize = 10;
  const leftHeadX = tipX - Math.cos(angleRad - 0.52) * headSize;
  const leftHeadY = tipY - Math.sin(angleRad - 0.52) * headSize;
  const rightHeadX = tipX - Math.cos(angleRad + 0.52) * headSize;
  const rightHeadY = tipY - Math.sin(angleRad + 0.52) * headSize;

  return (
    <div
      ref={rootRef}
      className="absolute inset-0 z-30 pointer-events-none select-none"
      onClick={(e) => e.stopPropagation()}
    >
      <svg
        className="w-full h-full overflow-visible"
        viewBox={`0 0 ${Math.max(1, containerW)} ${Math.max(1, containerH)}`}
      >
        {light.type === 'directional' && (
          <g>
            {/* Dashed yellow direction shaft */}
            <line
              x1={cx}
              y1={cy}
              x2={tipX}
              y2={tipY}
              stroke="#FACC15"
              strokeWidth="2.5"
              strokeDasharray="6 5"
              strokeLinecap="round"
              style={{ filter: 'drop-shadow(0 1px 3px rgba(0,0,0,0.85))' }}
            />
            {/* Arrow head */}
            <polyline
              points={`${leftHeadX},${leftHeadY} ${tipX},${tipY} ${rightHeadX},${rightHeadY}`}
              fill="none"
              stroke="#FACC15"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ filter: 'drop-shadow(0 1px 3px rgba(0,0,0,0.85))' }}
            />
          </g>
        )}
      </svg>

      {/* Draggable source circle */}
      <button
        type="button"
        onPointerDown={(e) => {
          e.stopPropagation();
          e.preventDefault();
          setDragMode('move');
        }}
        title="Arrastra para mover la luz"
        style={{
          left: `${light.x * 100}%`,
          top: `${light.y * 100}%`,
          transform: 'translate(-50%, -50%)',
        }}
        className="pointer-events-auto absolute w-14 h-14 rounded-full border-[2.5px] border-[#FACC15] bg-black/25 hover:bg-black/15 cursor-move shadow-[0_0_0_1px_rgba(0,0,0,0.6),0_4px_14px_rgba(0,0,0,0.5)] flex items-center justify-center touch-none"
      >
        <span
          className="w-2.5 h-2.5 rounded-full border border-black/50"
          style={{ backgroundColor: light.color || '#FACC15' }}
        />
      </button>

      {/* Draggable arrow tip handle to rotate light direction */}
      {light.type === 'directional' && (
        <button
          type="button"
          onPointerDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
            setDragMode('rotate');
          }}
          title="Arrastra para girar la dirección de la luz"
          style={{
            left: `${(tipX / Math.max(1, containerW)) * 100}%`,
            top: `${(tipY / Math.max(1, containerH)) * 100}%`,
            transform: 'translate(-50%, -50%)',
          }}
          className="pointer-events-auto absolute w-9 h-9 rounded-full cursor-grab active:cursor-grabbing bg-transparent hover:bg-[#FACC15]/20 touch-none"
        />
      )}
    </div>
  );
}
