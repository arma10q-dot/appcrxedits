import type { LightEffect } from '../types';

export function parseHexRgb(hex: string): [number, number, number] {
  const clean = (hex || '#FFFFFF').trim().replace('#', '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
  }
  return [255, 255, 255];
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function safe01(v: unknown, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return clamp01(n);
}

/**
 * Computes an additive/screen-ready RGB lighting buffer matching both live preview
 * and server-side FFmpeg PNG overlay rendering identically.
 */
export function renderLightsToRgba(
  width: number,
  height: number,
  lights: LightEffect[],
  targetBuf?: Uint8ClampedArray
): Uint8ClampedArray {
  const len = width * height * 4;
  const out = targetBuf && targetBuf.length === len ? targetBuf : new Uint8ClampedArray(len);
  if (targetBuf && targetBuf.length === len) out.fill(0);

  if (!lights || lights.length === 0 || width <= 0 || height <= 0) {
    return out;
  }

  const maxDim = Math.max(width, height);
  const invMax = 1 / Math.max(1, maxDim);
  const halfW = width * 0.5;
  const halfH = height * 0.5;
  const invDiag = 1 / Math.max(1, Math.hypot(halfW, halfH));

  for (const light of lights) {
    if (!light) continue;
    const intensity = safe01(light.intensity, 0.5);
    const brightness = safe01(light.brightness, 0.6);
    const ambient = safe01(light.ambient, 0.35);
    if (intensity <= 0.005 && ambient <= 0.005) continue;

    const [lr, lg, lb] = parseHexRgb(light.color);
    const lx = safe01(light.x, 0.25) * width;
    const ly = safe01(light.y, 0.25) * height;
    const radVal = safe01(light.radius, 0.55);
    const distVal = safe01(light.distance, 0.7);
    const radPx = Math.max(0.12, 0.14 + radVal * 0.85) * maxDim;
    const distPx = Math.max(0.22, 0.28 + distVal * 1.15) * maxDim;
    const angleNum = Number(light.angle);
    const radAngle = ((Number.isFinite(angleNum) ? angleNum : 45) * Math.PI) / 180;
    const dirX = Math.cos(radAngle);
    const dirY = Math.sin(radAngle);
    const isDirectional = light.type === 'directional';
    const target = light.target || 'both';

    // Strength tuned so screen blending gives CapCut-style luminous rays without washing out blacks
    const mainGain = (0.28 + intensity * 0.72) * (0.45 + brightness * 0.65);
    const ambientGain = ambient * (0.08 + intensity * 0.16);
    const spreadRad = 0.32 + radVal * 0.52;
    const invRadSq = 1 / (radPx * radPx);

    for (let y = 0; y < height; y++) {
      const dy = y - ly;
      const nyC = (y - halfH) * invDiag;
      const rowOff = y * width * 4;

      for (let x = 0; x < width; x++) {
        const dx = x - lx;
        const dSq = dx * dx + dy * dy;
        const d = Math.sqrt(dSq);

        // Target zone weighting: both / subject (center focus) / background (edges)
        let targetW = 1.0;
        if (target !== 'both') {
          const nxC = (x - halfW) * invDiag;
          const centerDist = Math.sqrt(nxC * nxC + nyC * nyC);
          if (target === 'subject') {
            targetW = clamp01(1.15 - centerDist * 1.15);
          } else {
            targetW = clamp01(0.18 + centerDist * 1.05);
          }
        }

        let e = 0;

        if (!isDirectional) {
          // Point light: soft solar halo + faint sunbeams
          const glow = Math.exp(-dSq * invRadSq * 2.1);
          const core = Math.exp(-dSq * invRadSq * 10.5) * (0.35 + brightness * 0.65);
          const theta = Math.atan2(dy, dx);
          const sunRays = 0.86 + 0.14 * Math.sin(theta * 9 + radAngle);
          e = (glow * 0.88 * sunRays + core * 0.82) * mainGain;
        } else {
          // Directional light: volumetric golden sunlight god-rays along (dirX, dirY)
          const along = dx * dirX + dy * dirY;
          const perp = -dx * dirY + dy * dirX;
          const originGlow = Math.exp(-dSq * invRadSq * 5.2) * (0.45 + brightness * 0.45);

          let shaft = 0;
          if (along > -radPx * 0.28) {
            const forward = Math.max(0, along + radPx * 0.28);
            const coneW = radPx * 0.18 + forward * Math.tan(spreadRad);
            const acrossNorm = Math.abs(perp) / Math.max(1, coneW);
            const lateralFalloff = Math.exp(-acrossNorm * acrossNorm * 1.75);
            const lenNorm = forward / distPx;
            const axialFalloff = Math.exp(-lenNorm * lenNorm * 1.45);
            const rayCoord = perp / Math.max(18, forward * 0.25 + radPx * 0.32);
            const rayMod = 0.62 + 0.38 * Math.pow(0.5 + 0.5 * Math.sin(rayCoord * 2.4 + 0.8), 1.6);
            shaft = lateralFalloff * axialFalloff * rayMod * 1.05;
          }

          e = (originGlow + shaft) * mainGain;
        }
        void invMax;
        void d;

        // Add subtle ambient illumination wash
        const total = (e + ambientGain) * targetW;
        if (total <= 0.002) continue;

        const idx = rowOff + x * 4;
        // Core highlight gets slightly whiter at high brightness for authentic sunlight/water bloom
        const whiteLift = brightness > 0.35 && e > 0.45 ? clamp01((e - 0.45) * brightness * 0.45) : 0;
        const sr = (lr + (255 - lr) * whiteLift) * total;
        const sg = (lg + (255 - lg) * whiteLift) * total;
        const sb = (lb + (255 - lb) * whiteLift) * total;

        // Screen-accumulate multiple lights safely without harsh clipping
        const curR = out[idx];
        const curG = out[idx + 1];
        const curB = out[idx + 2];
        const nr = 255 - ((255 - curR) * (255 - Math.min(255, sr))) / 255;
        const ng = 255 - ((255 - curG) * (255 - Math.min(255, sg))) / 255;
        const nb = 255 - ((255 - curB) * (255 - Math.min(255, sb))) / 255;

        out[idx] = nr > 255 ? 255 : nr | 0;
        out[idx + 1] = ng > 255 ? 255 : ng | 0;
        out[idx + 2] = nb > 255 ? 255 : nb | 0;
        out[idx + 3] = 255;
      }
    }
  }

  return out;
}

/**
 * Draws active lights onto a 2D canvas element using a fast downscaled buffer
 * scaled smoothly with bilinear filtering (locked 60 FPS live dragging!).
 */
export function renderLightsToCanvas(
  canvas: HTMLCanvasElement,
  displayW: number,
  displayH: number,
  lights: LightEffect[]
): void {
  if (!lights || lights.length === 0) return;
  const maxInternal = 240;
  const ratio = Math.max(1, displayW) / Math.max(1, displayH);
  const iw = ratio >= 1 ? maxInternal : Math.max(64, Math.round(maxInternal * ratio));
  const ih = ratio >= 1 ? Math.max(64, Math.round(maxInternal / ratio)) : maxInternal;

  if (canvas.width !== iw || canvas.height !== ih) {
    canvas.width = iw;
    canvas.height = ih;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const img = ctx.createImageData(iw, ih);
  renderLightsToRgba(iw, ih, lights, img.data);
  ctx.putImageData(img, 0, 0);
}
