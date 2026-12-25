import type { ColorSettings, EngineMode, FlowQuality } from '../types';

export interface MotionField {
  cols: number;
  rows: number;
  blockSize: number;
  /** Forward motion vector X from A -> B in analysis-resolution pixels */
  vx: Float32Array;
  /** Forward motion vector Y from A -> B in analysis-resolution pixels */
  vy: Float32Array;
  /** Backward motion vector X from B -> A in analysis-resolution pixels */
  bvx: Float32Array;
  /** Backward motion vector Y from B -> A in analysis-resolution pixels */
  bvy: Float32Array;
  /** Occlusion/match confidence [0..1] per block (low on disocclusion or scene cut) */
  conf: Float32Array;
  /** Width & height of the analysis frame */
  aw: number;
  ah: number;
}

interface PyramidLevel {
  w: number;
  h: number;
  data: Float32Array;
}

function getQualityParams(quality: FlowQuality) {
  switch (quality) {
    case 'fast':
      return { maxAnalysisDim: 224, blockSize: 8, levels: 2 };
    case 'balanced':
      return { maxAnalysisDim: 320, blockSize: 8, levels: 3 };
    case 'ultra':
      return { maxAnalysisDim: 448, blockSize: 6, levels: 3 };
  }
}

function downsample2x(src: Float32Array, w: number, h: number): PyramidLevel {
  const nw = Math.max(8, Math.floor(w / 2));
  const nh = Math.max(8, Math.floor(h / 2));
  const out = new Float32Array(nw * nh);

  for (let y = 0; y < nh; y++) {
    const sy = Math.min(h - 2, y * 2);
    const row0 = sy * w;
    const row1 = row0 + w;
    const dst = y * nw;
    for (let x = 0; x < nw; x++) {
      const sx = Math.min(w - 2, x * 2);
      out[dst + x] =
        (src[row0 + sx] + src[row0 + sx + 1] + src[row1 + sx] + src[row1 + sx + 1]) * 0.25;
    }
  }
  return { w: nw, h: nh, data: out };
}

function buildLumaPyramid(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  aw: number,
  ah: number,
  levels: number
): PyramidLevel[] {
  const base = new Float32Array(aw * ah);
  if (aw === w && ah === h) {
    for (let i = 0, p = 0; i < base.length; i++, p += 4) {
      base[i] = (rgba[p] * 0.2126 + rgba[p + 1] * 0.7152 + rgba[p + 2] * 0.0722);
    }
  } else {
    const sx = w / aw;
    const sy = h / ah;
    for (let y = 0; y < ah; y++) {
      const y0 = Math.min(h - 1, Math.floor(y * sy));
      const y1 = Math.min(h - 1, y0 + 1);
      const dst = y * aw;
      for (let x = 0; x < aw; x++) {
        const x0 = Math.min(w - 1, Math.floor(x * sx));
        const x1 = Math.min(w - 1, x0 + 1);
        const p00 = (y0 * w + x0) * 4;
        const p10 = (y0 * w + x1) * 4;
        const p01 = (y1 * w + x0) * 4;
        const p11 = (y1 * w + x1) * 4;
        const r = (rgba[p00] + rgba[p10] + rgba[p01] + rgba[p11]) * 0.25;
        const g = (rgba[p00 + 1] + rgba[p10 + 1] + rgba[p01 + 1] + rgba[p11 + 1]) * 0.25;
        const b = (rgba[p00 + 2] + rgba[p10 + 2] + rgba[p01 + 2] + rgba[p11 + 2]) * 0.25;
        base[dst + x] = r * 0.2126 + g * 0.7152 + b * 0.0722;
      }
    }
  }

  // Light 3x3 box pre-blur reduces compression grain so block matching tracks true objects
  const smooth = new Float32Array(aw * ah);
  for (let y = 0; y < ah; y++) {
    const ym = Math.max(0, y - 1) * aw;
    const yc = y * aw;
    const yp = Math.min(ah - 1, y + 1) * aw;
    for (let x = 0; x < aw; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(aw - 1, x + 1);
      smooth[yc + x] =
        (base[yc + x] * 4 +
          base[yc + xm] +
          base[yc + xp] +
          base[ym + x] +
          base[yp + x]) *
        0.125;
    }
  }

  const pyr: PyramidLevel[] = [{ w: aw, h: ah, data: smooth }];
  for (let l = 1; l < levels; l++) {
    const prev = pyr[l - 1];
    pyr.push(downsample2x(prev.data, prev.w, prev.h));
  }
  return pyr;
}

/**
 * Estimates unidirectional hierarchical motion vectors from `src` to `dst`
 * across a Gaussian pyramid (tracks huge Free Fire camera flicks effortlessly).
 */
function estimateHierarchicalField(
  pyrA: PyramidLevel[],
  pyrB: PyramidLevel[],
  finalBlockSize: number
): { vx: Float32Array; vy: Float32Array; err: Float32Array; cols: number; rows: number } {
  const numLevels = pyrA.length;
  let prevVx: Float32Array | null = null;
  let prevVy: Float32Array | null = null;
  let prevCols = 0;
  let prevRows = 0;

  let outVx = new Float32Array(0);
  let outVy = new Float32Array(0);
  let outErr = new Float32Array(0);
  let cols = 0;
  let rows = 0;

  for (let l = numLevels - 1; l >= 0; l--) {
    const levA = pyrA[l];
    const levB = pyrB[l];
    const { w, h, data: gA } = levA;
    const gB = levB.data;

    // Smaller blocks on coarser levels let large camera pans settle cleanly
    const bs = l === 0 ? finalBlockSize : Math.max(4, Math.floor(finalBlockSize * 0.75));
    const searchRadius = l === numLevels - 1 ? 8 : 3;
    cols = Math.ceil(w / bs);
    rows = Math.ceil(h / bs);
    const total = cols * rows;

    const vx = new Float32Array(total);
    const vy = new Float32Array(total);
    const err = new Float32Array(total);

    const sad = (bx: number, by: number, dx: number, dy: number): number => {
      let sum = 0;
      let count = 0;
      const step = bs >= 8 ? 2 : 1;
      const maxY = Math.min(bs, h - by);
      const maxX = Math.min(bs, w - bx);
      for (let y = 0; y < maxY; y += step) {
        const ay = by + y;
        const sy = ay + dy;
        if (sy < 0 || sy >= h) return 1e9;
        const rA = ay * w;
        const rB = sy * w;
        for (let x = 0; x < maxX; x += step) {
          const ax = bx + x;
          const sx = ax + dx;
          if (sx < 0 || sx >= w) return 1e9;
          const d = gA[rA + ax] - gB[rB + sx];
          sum += d < 0 ? -d : d;
          count++;
        }
      }
      return count > 0 ? sum / count : 1e9;
    };

    for (let r = 0; r < rows; r++) {
      const by = r * bs;
      for (let c = 0; c < cols; c++) {
        const bx = c * bs;
        const idx = r * cols + c;

        // Gather candidate predictors (zero, coarse level upscaled, left, top)
        let initX = 0;
        let initY = 0;
        let bestSad = sad(bx, by, 0, 0);

        const tryCandidate = (cx: number, cy: number, penalty: number) => {
          const s = sad(bx, by, cx, cy);
          if (s + penalty < bestSad) {
            bestSad = s;
            initX = cx;
            initY = cy;
          }
        };

        if (prevVx && prevVy) {
          const pr = Math.min(prevRows - 1, Math.floor((r * prevRows) / rows));
          const pc = Math.min(prevCols - 1, Math.floor((c * prevCols) / cols));
          const pIdx = pr * prevCols + pc;
          const ux = Math.round(prevVx[pIdx] * 2);
          const uy = Math.round(prevVy[pIdx] * 2);
          tryCandidate(ux, uy, -0.35);
        }

        if (c > 0) {
          tryCandidate(Math.round(vx[idx - 1]), Math.round(vy[idx - 1]), 0.15);
        }
        if (r > 0) {
          tryCandidate(Math.round(vx[idx - cols]), Math.round(vy[idx - cols]), 0.15);
        }

        // Local search around best predictor
        let bestDx = initX;
        let bestDy = initY;
        const step = searchRadius >= 6 ? 2 : 1;

        for (let dy = -searchRadius; dy <= searchRadius; dy += step) {
          for (let dx = -searchRadius; dx <= searchRadius; dx += step) {
            if (dx === 0 && dy === 0) continue;
            const s = sad(bx, by, initX + dx, initY + dy);
            const distPen = (Math.abs(dx) + Math.abs(dy)) * 0.04;
            if (s + distPen < bestSad) {
              bestSad = s;
              bestDx = initX + dx;
              bestDy = initY + dy;
            }
          }
        }

        // 1-pixel polish if coarse stride was > 1
        if (step > 1) {
          const px = bestDx;
          const py = bestDy;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const s = sad(bx, by, px + dx, py + dy);
              if (s + 0.02 < bestSad) {
                bestSad = s;
                bestDx = px + dx;
                bestDy = py + dy;
              }
            }
          }
        }

        // Sub-pixel parabolic refinement on finest level
        let subX = 0;
        let subY = 0;
        if (l === 0) {
          const sl = sad(bx, by, bestDx - 1, bestDy);
          const sr = sad(bx, by, bestDx + 1, bestDy);
          const su = sad(bx, by, bestDx, bestDy - 1);
          const sd = sad(bx, by, bestDx, bestDy + 1);
          const denX = 2 * (sl - 2 * bestSad + sr);
          const denY = 2 * (su - 2 * bestSad + sd);
          if (Math.abs(denX) > 1e-3 && sl < 1e8 && sr < 1e8) {
            subX = Math.max(-0.5, Math.min(0.5, (sl - sr) / denX));
          }
          if (Math.abs(denY) > 1e-3 && su < 1e8 && sd < 1e8) {
            subY = Math.max(-0.5, Math.min(0.5, (su - sd) / denY));
          }
        }

        vx[idx] = bestDx + subX;
        vy[idx] = bestDy + subY;
        err[idx] = bestSad;
      }
    }

    // Edge-preserving 3x3 weighted median-like smoothing removes stray outlier blocks
    // (stops Free Fire HUD / walls from pulling nearby pixels!)
    const sVx = new Float32Array(total);
    const sVy = new Float32Array(total);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const cx = vx[idx];
        const cy = vy[idx];
        let sumX = 0;
        let sumY = 0;
        let sumW = 0;

        for (let dr = -1; dr <= 1; dr++) {
          const nr = r + dr;
          if (nr < 0 || nr >= rows) continue;
          for (let dc = -1; dc <= 1; dc++) {
            const nc = c + dc;
            if (nc < 0 || nc >= cols) continue;
            const nIdx = nr * cols + nc;
            const diffX = vx[nIdx] - cx;
            const diffY = vy[nIdx] - cy;
            const vecDist = Math.sqrt(diffX * diffX + diffY * diffY);
            // Bilateral vector weight preserves sharp silhouette boundaries!
            const vWeight = Math.exp(-vecDist / 3.5);
            const eWeight = Math.exp(-err[nIdx] / 28);
            const spWeight = dr === 0 && dc === 0 ? 3 : 1;
            const wgt = spWeight * vWeight * (0.2 + eWeight);
            sumX += vx[nIdx] * wgt;
            sumY += vy[nIdx] * wgt;
            sumW += wgt;
          }
        }
        sVx[idx] = sumW > 0 ? sumX / sumW : cx;
        sVy[idx] = sumW > 0 ? sumY / sumW : cy;
      }
    }

    prevVx = sVx;
    prevVy = sVy;
    prevCols = cols;
    prevRows = rows;
    outVx = sVx;
    outVy = sVy;
    outErr = err;
  }

  return { vx: outVx, vy: outVy, err: outErr, cols, rows };
}

export function computeAnalysisSize(
  w: number,
  h: number,
  quality: FlowQuality
): { aw: number; ah: number } {
  const { maxAnalysisDim } = getQualityParams(quality);
  const maxDim = Math.max(w, h);
  if (maxDim <= maxAnalysisDim) return { aw: w, ah: h };
  const s = maxAnalysisDim / maxDim;
  return {
    aw: Math.max(32, Math.round(w * s)),
    ah: Math.max(32, Math.round(h * s)),
  };
}

/**
 * Computes true bidirectional (forward A->B AND backward B->A) hierarchical optical flow
 * with forward-backward consistency checking so occluded edges stay razor sharp instead of ghosting.
 */
export function computeMotionFromRGBA(
  dataA: Uint8ClampedArray,
  dataB: Uint8ClampedArray,
  w: number,
  h: number,
  quality: FlowQuality
): MotionField {
  const { blockSize, levels } = getQualityParams(quality);
  const { aw, ah } = computeAnalysisSize(w, h, quality);

  const pyrA = buildLumaPyramid(dataA, w, h, aw, ah, levels);
  const pyrB = buildLumaPyramid(dataB, w, h, aw, ah, levels);

  const fwd = estimateHierarchicalField(pyrA, pyrB, blockSize);
  const bwd = estimateHierarchicalField(pyrB, pyrA, blockSize);

  const { cols, rows } = fwd;
  const total = cols * rows;
  const conf = new Float32Array(total);

  // Forward-backward consistency occlusion detection
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const fx = fwd.vx[idx];
      const fy = fwd.vy[idx];

      const tc = Math.max(0, Math.min(cols - 1, Math.round(c + fx / blockSize)));
      const tr = Math.max(0, Math.min(rows - 1, Math.round(r + fy / blockSize)));
      const bIdx = tr * cols + tc;

      const bx = bwd.vx[bIdx];
      const by = bwd.vy[bIdx];

      const fbErr = Math.hypot(fx + bx, fy + by);
      const fbConf = Math.exp(-fbErr / 3.2);
      const photoConf = Math.exp(-fwd.err[idx] / 26);

      // Low confidence when occluded or sudden scene cut
      conf[idx] = Math.max(0.05, Math.min(1, fbConf * 0.65 + photoConf * 0.35));
    }
  }

  return {
    cols,
    rows,
    blockSize,
    vx: fwd.vx,
    vy: fwd.vy,
    bvx: bwd.vx,
    bvy: bwd.vy,
    conf,
    aw,
    ah,
  };
}

function sampleBilinear(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  x: number,
  y: number,
  out: [number, number, number]
): void {
  const cx = x < 0 ? 0 : x > w - 1.001 ? w - 1.001 : x;
  const cy = y < 0 ? 0 : y > h - 1.001 ? h - 1.001 : y;
  const x0 = cx | 0;
  const y0 = cy | 0;
  const fx = cx - x0;
  const fy = cy - y0;
  const invFx = 1 - fx;
  const invFy = 1 - fy;

  const w00 = invFx * invFy;
  const w10 = fx * invFy;
  const w01 = invFx * fy;
  const w11 = fx * fy;

  const i00 = (y0 * w + x0) * 4;
  const i10 = i00 + 4;
  const i01 = i00 + w * 4;
  const i11 = i01 + 4;

  out[0] = data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11;
  out[1] = data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11;
  out[2] = data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11;
}

/**
 * Sharp, occlusion-aware bidirectional warp interpolation.
 * Prefers the crispest matching pixel when an object uncovers background,
 * eliminating the blurry "double ghost" look of simple frame blending.
 */
export function warpInterpolateFrame(
  dataA: Uint8ClampedArray,
  dataB: Uint8ClampedArray,
  w: number,
  h: number,
  t: number,
  flow: MotionField,
  outData: Uint8ClampedArray,
  motionBlurAmount: number
): void {
  const scaleX = w / flow.aw;
  const scaleY = h / flow.ah;
  const { cols, rows, blockSize, vx, vy, bvx, bvy, conf } = flow;

  const invT = 1 - t;
  const invScaleBlockX = 1 / (blockSize * scaleX);
  const invScaleBlockY = 1 / (blockSize * scaleY);

  const pA: [number, number, number] = [0, 0, 0];
  const pB: [number, number, number] = [0, 0, 0];
  const pBlur: [number, number, number] = [0, 0, 0];

  const useBlur = motionBlurAmount > 0.04;
  const blurScale = motionBlurAmount * 0.35;

  // Sharper S-curve dominance factor when photometric disagreement happens
  for (let y = 0; y < h; y++) {
    const gy = y * invScaleBlockY - 0.5;
    const r0 = gy < 0 ? 0 : gy >= rows - 1 ? rows - 1 : gy | 0;
    const r1 = r0 + 1 < rows ? r0 + 1 : r0;
    const fr = gy <= 0 ? 0 : gy >= rows - 1 ? 0 : gy - r0;
    const rowOff0 = r0 * cols;
    const rowOff1 = r1 * cols;

    for (let x = 0; x < w; x++) {
      const gx = x * invScaleBlockX - 0.5;
      const c0 = gx < 0 ? 0 : gx >= cols - 1 ? cols - 1 : gx | 0;
      const c1 = c0 + 1 < cols ? c0 + 1 : c0;
      const fc = gx <= 0 ? 0 : gx >= cols - 1 ? 0 : gx - c0;

      const i00 = rowOff0 + c0;
      const i10 = rowOff0 + c1;
      const i01 = rowOff1 + c0;
      const i11 = rowOff1 + c1;

      const invFc = 1 - fc;
      const invFr = 1 - fr;
      const bw00 = invFc * invFr;
      const bw10 = fc * invFr;
      const bw01 = invFc * fr;
      const bw11 = fc * fr;

      // Bidirectional vector blend for rock-solid mid-frame trajectories
      const mvxA = (vx[i00] * bw00 + vx[i10] * bw10 + vx[i01] * bw01 + vx[i11] * bw11) * scaleX;
      const mvyA = (vy[i00] * bw00 + vy[i10] * bw10 + vy[i01] * bw01 + vy[i11] * bw11) * scaleY;
      const mvxB = (bvx[i00] * bw00 + bvx[i10] * bw10 + bvx[i01] * bw01 + bvx[i11] * bw11) * scaleX;
      const mvyB = (bvy[i00] * bw00 + bvy[i10] * bw10 + bvy[i01] * bw01 + bvy[i11] * bw11) * scaleY;
      const mc = conf[i00] * bw00 + conf[i10] * bw10 + conf[i01] * bw01 + conf[i11] * bw11;

      // Forward-warped lookup into A and backward-warped lookup into B
      const ax = x - mvxA * t;
      const ay = y - mvyA * t;
      const bx = x - mvxB * invT;
      const by = y - mvyB * invT;

      sampleBilinear(dataA, w, h, ax, ay, pA);
      sampleBilinear(dataB, w, h, bx, by, pB);

      // Photometric disagreement check (sharp anti-ghosting!)
      const diff =
        (Math.abs(pA[0] - pB[0]) + Math.abs(pA[1] - pB[1]) + Math.abs(pA[2] - pB[2])) * 0.3333;

      let rr: number;
      let gg: number;
      let bb: number;

      if (mc < 0.25 || diff > 55) {
        // Instead of muddy double-exposure blending on fast disocclusions/cuts,
        // snap cleanly toward the closer sharp source frame weighted by t
        const sharpBias = t < 0.5 ? Math.max(0.08, t * 0.5) : Math.min(0.92, 1 - invT * 0.5);
        const invB = 1 - sharpBias;
        rr = pA[0] * invB + pB[0] * sharpBias;
        gg = pA[1] * invB + pB[1] * sharpBias;
        bb = pA[2] * invB + pB[2] * sharpBias;
      } else {
        // Clean motion-compensated blend where both warped frames agree
        rr = pA[0] * invT + pB[0] * t;
        gg = pA[1] * invT + pB[1] * t;
        bb = pA[2] * invT + pB[2] * t;
      }

      if (useBlur && mvxA * mvxA + mvyA * mvyA > 1.5) {
        const bxOff = mvxA * blurScale;
        const byOff = mvyA * blurScale;
        sampleBilinear(dataA, w, h, ax - bxOff, ay - byOff, pBlur);
        let accR = rr * 0.6 + pBlur[0] * 0.2;
        let accG = gg * 0.6 + pBlur[1] * 0.2;
        let accB = bb * 0.6 + pBlur[2] * 0.2;
        sampleBilinear(dataB, w, h, bx + bxOff, by + byOff, pBlur);
        rr = accR + pBlur[0] * 0.2;
        gg = accG + pBlur[1] * 0.2;
        bb = accB + pBlur[2] * 0.2;
      }

      const outIdx = (y * w + x) * 4;
      outData[outIdx] = rr < 0 ? 0 : rr > 255 ? 255 : rr;
      outData[outIdx + 1] = gg < 0 ? 0 : gg > 255 ? 255 : gg;
      outData[outIdx + 2] = bb < 0 ? 0 : bb > 255 ? 255 : bb;
      outData[outIdx + 3] = 255;
    }
  }
}

export function blendFramesLinear(
  dataA: Uint8ClampedArray,
  dataB: Uint8ClampedArray,
  t: number,
  outData: Uint8ClampedArray
): void {
  // Smoothstep perceptual easing: reduces muddy ghosting near real frames
  const s = t * t * (3 - 2 * t);
  const invS = 1 - s;
  const len = outData.length;
  for (let i = 0; i < len; i += 4) {
    outData[i] = dataA[i] * invS + dataB[i] * s;
    outData[i + 1] = dataA[i + 1] * invS + dataB[i + 1] * s;
    outData[i + 2] = dataA[i + 2] * invS + dataB[i + 2] * s;
    outData[i + 3] = 255;
  }
}

export function applyPostFxInPlace(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  color: ColorSettings,
  impactPulse: number,
  scratchBuf?: Uint8ClampedArray | null
): void {
  const clarity = Math.max(0, Math.min(1, color.clarity ?? 0));
  const ultraDetail = Math.max(0, Math.min(1, color.ultraDetail ?? 0));
  const doSharp = color.sharpen > 0.02 || clarity > 0.02 || ultraDetail > 0.02;
  const sharpAmt = color.sharpen * 1.1 + clarity * 0.45 + ultraDetail * 0.85;

  if (doSharp) {
    const src =
      scratchBuf && scratchBuf.length === data.length ? scratchBuf : new Uint8ClampedArray(data);
    if (src === scratchBuf) src.set(data);
    const rowStride = w * 4;

    for (let y = 1; y < h - 1; y++) {
      let idx = (y * w + 1) * 4;
      for (let x = 1; x < w - 1; x++, idx += 4) {
        const up = idx - rowStride;
        const dn = idx + rowStride;
        const lf = idx - 4;
        const rt = idx + 4;

        for (let c = 0; c < 3; c++) {
          const center = src[idx + c];
          const avg = (src[up + c] + src[dn + c] + src[lf + c] + src[rt + c]) * 0.25;
          const v = center + (center - avg) * sharpAmt;
          data[idx + c] = v < 0 ? 0 : v > 255 ? 255 : v;
        }
      }
    }
  }

  const contrast = color.contrast + impactPulse * 0.14;
  const brightness = color.brightness * 255 + impactPulse * 14;
  const sat = color.saturation + impactPulse * 0.18;
  const vignette = Math.min(1, color.vignette + impactPulse * 0.22);
  const doClarity = clarity > 0.02;
  const doColor =
    Math.abs(contrast - 1) > 0.01 ||
    Math.abs(brightness) > 0.5 ||
    Math.abs(sat - 1) > 0.01 ||
    doClarity;
  const doVignette = vignette > 0.02;

  if (!doColor && !doVignette) return;

  let clarityLut: Uint8Array | null = null;
  if (doClarity) {
    clarityLut = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
      const n = i / 255;
      const sCurve = n - Math.sin(n * Math.PI * 2) * (clarity * 0.085);
      const popped =
        sCurve > 0.5
          ? sCurve + (sCurve - 0.5) * clarity * 0.12
          : sCurve - (0.5 - sCurve) * clarity * 0.05;
      clarityLut[i] = Math.max(0, Math.min(255, Math.round(popped * 255)));
    }
  }

  const halfW = w * 0.5;
  const halfH = h * 0.5;
  const invDiagSq = 1 / (halfW * halfW + halfH * halfH);

  for (let y = 0; y < h; y++) {
    const dy = y - halfH;
    const dy2 = dy * dy;
    let idx = y * w * 4;
    for (let x = 0; x < w; x++, idx += 4) {
      let r = data[idx];
      let g = data[idx + 1];
      let b = data[idx + 2];

      if (doColor) {
        r = (r - 128) * contrast + 128 + brightness;
        g = (g - 128) * contrast + 128 + brightness;
        b = (b - 128) * contrast + 128 + brightness;

        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        r = luma + (r - luma) * sat;
        g = luma + (g - luma) * sat;
        b = luma + (b - luma) * sat;

        if (clarityLut) {
          const ri = r < 0 ? 0 : r > 255 ? 255 : r | 0;
          const gi = g < 0 ? 0 : g > 255 ? 255 : g | 0;
          const bi = b < 0 ? 0 : b > 255 ? 255 : b | 0;
          r = clarityLut[ri];
          g = clarityLut[gi];
          b = clarityLut[bi];
        }
      }

      if (doVignette) {
        const dx = x - halfW;
        const d2 = (dx * dx + dy2) * invDiagSq;
        const vig = 1 - Math.max(0, d2 - 0.18) * vignette * 1.15;
        const vFactor = vig < 0.2 ? 0.2 : vig;
        r *= vFactor;
        g *= vFactor;
        b *= vFactor;
      }

      data[idx] = r < 0 ? 0 : r > 255 ? 255 : r;
      data[idx + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
      data[idx + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
    }
  }
}

export function synthesizeFrame(
  dataA: Uint8ClampedArray,
  dataB: Uint8ClampedArray,
  w: number,
  h: number,
  t: number,
  engine: EngineMode,
  flow: MotionField | null,
  outData: Uint8ClampedArray,
  motionBlurAmount: number
): void {
  if (t <= 0.015 || engine === 'exact') {
    outData.set(t < 0.5 ? dataA : dataB);
    return;
  }
  if (t >= 0.985) {
    outData.set(dataB);
    return;
  }
  if (engine === 'frame_blend' || !flow) {
    blendFramesLinear(dataA, dataB, t, outData);
    return;
  }
  warpInterpolateFrame(dataA, dataB, w, h, t, flow, outData, motionBlurAmount);
}
