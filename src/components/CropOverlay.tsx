import { useEffect, useRef, useState } from 'react';
import type { AspectRatioMode, CropRect } from '../types';
import { getAspectRatioNumeric, normalizeCropRect } from '../lib/presets';
import { clamp } from '../lib/timeMath';

type DragHandle = 'move' | 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se';

interface CropOverlayProps {
  crop: CropRect;
  mode: AspectRatioMode;
  srcWidth: number;
  srcHeight: number;
  onChange: (next: CropRect) => void;
}

const MIN_SIZE = 0.08;

export function CropOverlay({
  crop,
  mode,
  srcWidth,
  srcHeight,
  onChange,
}: CropOverlayProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{
    handle: DragHandle;
    startClientX: number;
    startClientY: number;
    startRect: CropRect;
  } | null>(null);

  const safeCrop = normalizeCropRect(crop);

  useEffect(() => {
    if (!drag) return;

    const srcAspect = Math.max(1, srcWidth) / Math.max(1, srcHeight);
    const fixedRatio = getAspectRatioNumeric(mode);
    // Required w/h in normalized [0..1] source coordinates to match target aspect ratio
    const normRatio = fixedRatio !== null ? fixedRatio / srcAspect : null;

    const onMove = (e: PointerEvent) => {
      const el = rootRef.current;
      if (!el) return;
      const bounds = el.getBoundingClientRect();
      const dx = (e.clientX - drag.startClientX) / Math.max(1, bounds.width);
      const dy = (e.clientY - drag.startClientY) / Math.max(1, bounds.height);
      const s = drag.startRect;

      if (drag.handle === 'move') {
        const x = clamp(s.x + dx, 0, Math.max(0, 1 - s.w));
        const y = clamp(s.y + dy, 0, Math.max(0, 1 - s.h));
        onChange({
          x: Number(x.toFixed(4)),
          y: Number(y.toFixed(4)),
          w: s.w,
          h: s.h,
        });
        return;
      }

      let left = s.x;
      let right = s.x + s.w;
      let top = s.y;
      let bottom = s.y + s.h;

      if (normRatio === null) {
        // Freeform resize: every edge & corner moves independently
        if (drag.handle.includes('w')) left = clamp(s.x + dx, 0, right - MIN_SIZE);
        if (drag.handle.includes('e')) right = clamp(s.x + s.w + dx, left + MIN_SIZE, 1);
        if (drag.handle.includes('n')) top = clamp(s.y + dy, 0, bottom - MIN_SIZE);
        if (drag.handle.includes('s')) bottom = clamp(s.y + s.h + dy, top + MIN_SIZE, 1);

        onChange({
          x: Number(left.toFixed(4)),
          y: Number(top.toFixed(4)),
          w: Number((right - left).toFixed(4)),
          h: Number((bottom - top).toFixed(4)),
        });
        return;
      }

      // Locked aspect ratio resize
      const cx = (s.x + s.x + s.w) * 0.5;
      const cy = (s.y + s.y + s.h) * 0.5;

      const applyHeightAnchored = (nextH: number, anchorTop: number | null, anchorBottom: number | null) => {
        let h = clamp(nextH, MIN_SIZE, 1);
        let w = h * normRatio;
        if (w > 1) {
          w = 1;
          h = w / normRatio;
        }
        if (anchorTop !== null) {
          const maxH = 1 - anchorTop;
          if (h > maxH) {
            h = maxH;
            w = h * normRatio;
          }
          const x = clamp(cx - w * 0.5, 0, Math.max(0, 1 - w));
          onChange({ x: Number(x.toFixed(4)), y: Number(anchorTop.toFixed(4)), w: Number(w.toFixed(4)), h: Number(h.toFixed(4)) });
        } else if (anchorBottom !== null) {
          const maxH = anchorBottom;
          if (h > maxH) {
            h = maxH;
            w = h * normRatio;
          }
          const x = clamp(cx - w * 0.5, 0, Math.max(0, 1 - w));
          const y = clamp(anchorBottom - h, 0, Math.max(0, 1 - h));
          onChange({ x: Number(x.toFixed(4)), y: Number(y.toFixed(4)), w: Number(w.toFixed(4)), h: Number(h.toFixed(4)) });
        }
      };

      const applyWidthAnchored = (nextW: number, anchorLeft: number | null, anchorRight: number | null) => {
        let w = clamp(nextW, MIN_SIZE, 1);
        let h = w / normRatio;
        if (h > 1) {
          h = 1;
          w = h * normRatio;
        }
        if (anchorLeft !== null) {
          const maxW = 1 - anchorLeft;
          if (w > maxW) {
            w = maxW;
            h = w / normRatio;
          }
          const y = clamp(cy - h * 0.5, 0, Math.max(0, 1 - h));
          onChange({ x: Number(anchorLeft.toFixed(4)), y: Number(y.toFixed(4)), w: Number(w.toFixed(4)), h: Number(h.toFixed(4)) });
        } else if (anchorRight !== null) {
          const maxW = anchorRight;
          if (w > maxW) {
            w = maxW;
            h = w / normRatio;
          }
          const x = clamp(anchorRight - w, 0, Math.max(0, 1 - w));
          const y = clamp(cy - h * 0.5, 0, Math.max(0, 1 - h));
          onChange({ x: Number(x.toFixed(4)), y: Number(y.toFixed(4)), w: Number(w.toFixed(4)), h: Number(h.toFixed(4)) });
        }
      };

      if (drag.handle === 'n') {
        applyHeightAnchored(s.h - dy, null, bottom);
        return;
      }
      if (drag.handle === 's') {
        applyHeightAnchored(s.h + dy, top, null);
        return;
      }
      if (drag.handle === 'w') {
        applyWidthAnchored(s.w - dx, null, right);
        return;
      }
      if (drag.handle === 'e') {
        applyWidthAnchored(s.w + dx, left, null);
        return;
      }

      // Corner handles anchor the opposite corner
      const anchorX = drag.handle.includes('w') ? right : left;
      const anchorY = drag.handle.includes('n') ? bottom : top;
      const rawW = drag.handle.includes('w') ? right - (left + dx) : (right + dx) - left;
      const rawH = drag.handle.includes('n') ? bottom - (top + dy) : (bottom + dy) - top;

      // Drive scale from whichever axis moved further relative to ratio
      let w = rawW;
      let h = w / normRatio;
      if (Math.abs(rawH - s.h) > Math.abs(rawW - s.w) / normRatio) {
        h = rawH;
        w = h * normRatio;
      }

      const maxW = drag.handle.includes('w') ? anchorX : 1 - anchorX;
      const maxH = drag.handle.includes('n') ? anchorY : 1 - anchorY;
      w = Math.min(w, maxW);
      h = w / normRatio;
      if (h > maxH) {
        h = maxH;
        w = h * normRatio;
      }
      const minW = Math.max(MIN_SIZE, MIN_SIZE * normRatio);
      if (w < minW && maxW >= minW && maxH >= minW / normRatio) {
        w = minW;
        h = w / normRatio;
      }
      w = clamp(w, 0.04, maxW);
      h = clamp(h, 0.04, maxH);

      const x = drag.handle.includes('w') ? anchorX - w : anchorX;
      const y = drag.handle.includes('n') ? anchorY - h : anchorY;

      onChange({
        x: Number(clamp(x, 0, Math.max(0, 1 - w)).toFixed(4)),
        y: Number(clamp(y, 0, Math.max(0, 1 - h)).toFixed(4)),
        w: Number(w.toFixed(4)),
        h: Number(h.toFixed(4)),
      });
    };

    const onUp = () => setDrag(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [drag, mode, srcWidth, srcHeight, onChange]);

  const startDrag = (handle: DragHandle) => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setDrag({
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startRect: safeCrop,
    });
  };

  return (
    <div
      ref={rootRef}
      onClick={(e) => e.stopPropagation()}
      className="absolute inset-0 z-30 select-none touch-none"
    >
      {/* Inner clipped layer for the dimmed mask outside the crop rectangle */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-lg">
        <div
          style={{
            left: `${safeCrop.x * 100}%`,
            top: `${safeCrop.y * 100}%`,
            width: `${safeCrop.w * 100}%`,
            height: `${safeCrop.h * 100}%`,
            boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.68)',
          }}
          className="absolute"
        />
      </div>

      {/* Active interactive crop frame with unclipped corner circles & edge pill handles */}
      <div
        onPointerDown={startDrag('move')}
        style={{
          left: `${safeCrop.x * 100}%`,
          top: `${safeCrop.y * 100}%`,
          width: `${safeCrop.w * 100}%`,
          height: `${safeCrop.h * 100}%`,
        }}
        className="absolute border-2 border-white cursor-move"
      >
        {/* Center dashed crosshairs */}
        <div
          className="pointer-events-none absolute top-0 bottom-0 left-1/2 -translate-x-1/2 border-l border-dashed border-white/85"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute left-0 right-0 top-1/2 -translate-y-1/2 border-t border-dashed border-white/85"
          aria-hidden="true"
        />

        {/* Corner circles */}
        <button
          type="button"
          aria-label="Ajustar esquina superior izquierda"
          onPointerDown={startDrag('nw')}
          className="absolute -top-2.5 -left-2.5 w-5 h-5 rounded-full bg-white shadow-md cursor-nwse-resize touch-none"
        />
        <button
          type="button"
          aria-label="Ajustar esquina superior derecha"
          onPointerDown={startDrag('ne')}
          className="absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full bg-white shadow-md cursor-nesw-resize touch-none"
        />
        <button
          type="button"
          aria-label="Ajustar esquina inferior izquierda"
          onPointerDown={startDrag('sw')}
          className="absolute -bottom-2.5 -left-2.5 w-5 h-5 rounded-full bg-white shadow-md cursor-nesw-resize touch-none"
        />
        <button
          type="button"
          aria-label="Ajustar esquina inferior derecha"
          onPointerDown={startDrag('se')}
          className="absolute -bottom-2.5 -right-2.5 w-5 h-5 rounded-full bg-white shadow-md cursor-nwse-resize touch-none"
        />

        {/* Edge pill handles */}
        <button
          type="button"
          aria-label="Ajustar borde superior"
          onPointerDown={startDrag('n')}
          className="absolute -top-2 left-1/2 -translate-x-1/2 w-10 h-3.5 rounded-full bg-white shadow-md cursor-ns-resize touch-none"
        />
        <button
          type="button"
          aria-label="Ajustar borde inferior"
          onPointerDown={startDrag('s')}
          className="absolute -bottom-2 left-1/2 -translate-x-1/2 w-10 h-3.5 rounded-full bg-white shadow-md cursor-ns-resize touch-none"
        />
        <button
          type="button"
          aria-label="Ajustar borde izquierdo"
          onPointerDown={startDrag('w')}
          className="absolute -left-2 top-1/2 -translate-y-1/2 w-3.5 h-10 rounded-full bg-white shadow-md cursor-ew-resize touch-none"
        />
        <button
          type="button"
          aria-label="Ajustar borde derecho"
          onPointerDown={startDrag('e')}
          className="absolute -right-2 top-1/2 -translate-y-1/2 w-3.5 h-10 rounded-full bg-white shadow-md cursor-ew-resize touch-none"
        />
      </div>
    </div>
  );
}
