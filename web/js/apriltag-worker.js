/**
 * AprilTag tag36h11 Web Worker Detector (optimized for matte printed A4 paper + LCD)
 *
 * Pipeline:
 * 1. Receives native-aspect camera frame (up to 960px wide, no squashing).
 * 2. Light 5-tap denoise + local adaptive thresholding (box-mean via integral image)
 *    so low-contrast matte dark-grey ink on white paper binarizes cleanly.
 * 3. Connected-component labeling of dark blobs with quad corner extraction (handles 0° & 45°).
 * 4. Exact 3x3 projective homography from unit square -> quad corners so 8x8 cell sampling
 *    stays strictly centered inside every cell (5-point inner-cell average, never on borders).
 * 5. Per-quad Otsu thresholding + black-border (0) / white-quiet-zone (1) polarity check.
 * 6. Hamming distance matching (<= 2 bits) across all 4 rotations against all 49 tag36h11 IDs.
 * 7. Emits both valid detections AND rejected candidate quads (with reasons) for Debug Overlay.
 */
import { TAG36H11_CODES } from './tag36h11-codes.js';

const MAX_HAMMING = 2;

function rotate6x6CW(bits) {
  let out = '';
  for (let c = 0; c < 6; c++) {
    for (let r = 5; r >= 0; r--) {
      out += bits[r * 6 + c];
    }
  }
  return out;
}

const MATCH_TABLE = [];
for (const [idStr, bits] of Object.entries(TAG36H11_CODES)) {
  const id = Number(idStr);
  let cur = bits;
  for (let rot = 0; rot < 4; rot++) {
    MATCH_TABLE.push({ id, rot, bits: cur });
    cur = rotate6x6CW(cur);
  }
}

let busy = false;
let lastProcessTs = 0;
const MIN_INTERVAL_MS = 60; // ~16 Hz at 960px

function lightDenoise(src, w, h) {
  const dst = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y + 1 < h ? y + 1 : h - 1;
    const r0 = ym * w;
    const r1 = y * w;
    const r2 = yp * w;
    for (let x = 0; x < w; x++) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x + 1 < w ? x + 1 : w - 1;
      dst[r1 + x] = (
        (src[r1 + x] << 2) + src[r0 + x] + src[r2 + x] + src[r1 + xm] + src[r1 + xp]
      ) >> 3;
    }
  }
  return dst;
}

function computeIntegral(gray, w, h) {
  const stride = w + 1;
  const sat = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const rowOff = y * w;
    const curOff = (y + 1) * stride;
    const prevOff = y * stride;
    for (let x = 0; x < w; x++) {
      rowSum += gray[rowOff + x];
      sat[curOff + x + 1] = sat[prevOff + x + 1] + rowSum;
    }
  }
  return sat;
}

function adaptiveThreshold(gray, w, h) {
  const sat = computeIntegral(gray, w, h);
  const stride = w + 1;
  const bin = new Uint8Array(w * h); // 1 = dark, 0 = light
  const r = Math.max(12, Math.round(Math.min(w, h) * 0.05));
  const bias = 5; // Gentle bias so matte dark-grey printed ink is cleanly captured

  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h - 1, y + r);
    const ro0 = y0 * stride;
    const ro1 = (y1 + 1) * stride;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w - 1, x + r);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum = sat[ro1 + x1 + 1] - sat[ro0 + x1 + 1] - sat[ro1 + x0] + sat[ro0 + x0];
      bin[y * w + x] = gray[y * w + x] * area < (sum - bias * area) ? 1 : 0;
    }
  }
  return bin;
}

function bilinearSample(gray, w, h, x, y) {
  const cx = Math.max(0, Math.min(w - 1.001, x));
  const cy = Math.max(0, Math.min(h - 1.001, y));
  const x0 = cx | 0;
  const y0 = cy | 0;
  const fx = cx - x0;
  const fy = cy - y0;
  const i00 = gray[y0 * w + x0];
  const i10 = gray[y0 * w + x0 + 1];
  const i01 = gray[(y0 + 1) * w + x0];
  const i11 = gray[(y0 + 1) * w + x0 + 1];
  return (i00 * (1 - fx) + i10 * fx) * (1 - fy) + (i01 * (1 - fx) + i11 * fx) * fy;
}

/**
 * Compute 3x3 projective homography mapping unit square (0,0),(1,0),(1,1),(0,1)
 * to quad corners [TL, TR, BR, BL] using closed-form projective transform.
 */
function computeUnitSquareHomography(corners) {
  const [x0, y0] = corners[0];
  const [x1, y1] = corners[1];
  const [x2, y2] = corners[2];
  const [x3, y3] = corners[3];

  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const dy3 = y0 - y1 + y2 - y3;

  const det = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(det) < 1e-6) return null;

  const g = (dx3 * dy2 - dx2 * dy3) / det;
  const h = (dx1 * dy3 - dx3 * dy1) / det;
  const a = x1 - x0 + g * x1;
  const b = x3 - x0 + h * x3;
  const c = x0;
  const d = y1 - y0 + g * y1;
  const e = y3 - y0 + h * y3;
  const f = y0;

  return [a, b, c, d, e, f, g, h];
}

function projectH(H, u, v) {
  const denom = H[6] * u + H[7] * v + 1;
  if (Math.abs(denom) < 1e-6) return [0, 0];
  return [(H[0] * u + H[1] * v + H[2]) / denom, (H[3] * u + H[4] * v + H[5]) / denom];
}

/**
 * Per-quad Otsu threshold over 64 cell intensities (0..255) for robust matte-ink binarization.
 */
function computeOtsuThreshold(vals) {
  const hist = new Int32Array(256);
  let minV = 255, maxV = 0;
  for (let i = 0; i < vals.length; i++) {
    const v = Math.max(0, Math.min(255, Math.round(vals[i])));
    hist[v]++;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const total = vals.length;
  let sumAll = 0;
  for (let t = minV; t <= maxV; t++) sumAll += t * hist[t];

  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let bestT = (minV + maxV) * 0.5;

  for (let t = minV; t < maxV; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const diff = mB - mF;
    const betweenVar = wB * wF * diff * diff;
    if (betweenVar > maxVar) {
      maxVar = betweenVar;
      bestT = t + 0.5;
    }
  }
  return { thresh: bestT, minV, maxV };
}

/**
 * Sample center of an 8x8 cell using a 5-point inner-cell stencil (stays strictly inside
 * the middle 50% of the cell, never touching cell borders).
 */
function sampleCell5(gray, w, h, H, r, c) {
  const u0 = (c + 0.5) / 8;
  const v0 = (r + 0.5) / 8;
  const d = 0.22 / 8;
  let acc = 0;
  const pts = [
    [u0, v0],
    [u0 - d, v0 - d],
    [u0 + d, v0 - d],
    [u0 - d, v0 + d],
    [u0 + d, v0 + d]
  ];
  for (let i = 0; i < 5; i++) {
    const [px, py] = projectH(H, pts[i][0], pts[i][1]);
    acc += bilinearSample(gray, w, h, px, py);
  }
  return acc * 0.2;
}

function evaluateQuad(gray, w, h, corners) {
  const H = computeUnitSquareHomography(corners);
  if (!H) return { ok: false, reason: 'geom' };

  const vals = new Float32Array(64);
  let borderSum = 0;
  let borderCount = 0;

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const val = sampleCell5(gray, w, h, H, r, c);
      vals[r * 8 + c] = val;
      if (r === 0 || r === 7 || c === 0 || c === 7) {
        borderSum += val;
        borderCount++;
      }
    }
  }

  const { thresh, minV, maxV } = computeOtsuThreshold(vals);
  const contrast = maxV - minV;
  if (contrast < 20) {
    return { ok: false, reason: 'contrast' };
  }

  // Verify bit polarity: outer 8x8 black border must be dark (0) and surrounding quiet zone brighter (1)
  const borderMean = borderSum / borderCount;
  if (borderMean > thresh + 8) {
    return { ok: false, reason: 'border' };
  }

  // Sample 8 points on the white quiet zone ring just outside the 8x8 marker
  let qzSum = 0;
  const qzCoords = [
    [-0.08, 0.25], [-0.08, 0.75], [1.08, 0.25], [1.08, 0.75],
    [0.25, -0.08], [0.75, -0.08], [0.25, 1.08], [0.75, 1.08]
  ];
  for (let i = 0; i < qzCoords.length; i++) {
    const [px, py] = projectH(H, qzCoords[i][0], qzCoords[i][1]);
    qzSum += bilinearSample(gray, w, h, px, py);
  }
  const qzMean = qzSum / qzCoords.length;
  if (qzMean < borderMean + 10) {
    return { ok: false, reason: 'quiet-zone' };
  }

  // Extract 6x6 interior payload (1 = white >= thresh, 0 = black < thresh)
  let bits = '';
  for (let r = 1; r <= 6; r++) {
    for (let c = 1; c <= 6; c++) {
      bits += vals[r * 8 + c] >= thresh ? '1' : '0';
    }
  }

  let best = null;
  let bestDist = 37;
  for (let i = 0; i < MATCH_TABLE.length; i++) {
    const entry = MATCH_TABLE[i];
    let dist = 0;
    const target = entry.bits;
    for (let k = 0; k < 36; k++) {
      if (bits[k] !== target[k]) {
        dist++;
        if (dist >= bestDist) break;
      }
    }
    if (dist < bestDist) {
      bestDist = dist;
      best = entry;
      if (dist === 0) break;
    }
  }

  if (!best || bestDist > MAX_HAMMING) {
    return {
      ok: false,
      reason: bestDist <= 6 ? `hamming(${bestDist})` : 'unknown id'
    };
  }

  const edgeAngle = Math.atan2(corners[1][1] - corners[0][1], corners[1][0] - corners[0][0]);
  const totalAngleRad = edgeAngle - best.rot * (Math.PI / 2);
  const cx = (corners[0][0] + corners[1][0] + corners[2][0] + corners[3][0]) * 0.25;
  const cy = (corners[0][1] + corners[1][1] + corners[2][1] + corners[3][1]) * 0.25;
  const sidePx =
    (Math.hypot(corners[1][0] - corners[0][0], corners[1][1] - corners[0][1]) +
     Math.hypot(corners[2][0] - corners[1][0], corners[2][1] - corners[1][1])) * 0.5;

  const degNorm = ((totalAngleRad * 180) / Math.PI + 360) % 360;
  const rested = (degNorm > 45 && degNorm < 135) || (degNorm > 225 && degNorm < 315);

  return {
    ok: true,
    marker: {
      id: best.id,
      hamming: bestDist,
      rot: best.rot,
      rested,
      angleRad: Number.isFinite(totalAngleRad) ? totalAngleRad : 0,
      cx: cx / w,
      cy: cy / h,
      tagW: sidePx / w,
      tagH: sidePx / h,
      sizeNorm: sidePx / Math.min(w, h),
      cornersNorm: corners.map(([x, y]) => [x / w, y / h])
    }
  };
}

function orderCornersCW(pts) {
  const cx = (pts[0][0] + pts[1][0] + pts[2][0] + pts[3][0]) * 0.25;
  const cy = (pts[0][1] + pts[1][1] + pts[2][1] + pts[3][1]) * 0.25;
  const sorted = pts.slice().sort(
    (a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx)
  );
  // Rotate so top-left (smallest x+y) is index 0
  let bestIdx = 0;
  let bestSum = Infinity;
  for (let i = 0; i < 4; i++) {
    const s = sorted[i][0] + sorted[i][1];
    if (s < bestSum) { bestSum = s; bestIdx = i; }
  }
  return [
    sorted[bestIdx],
    sorted[(bestIdx + 1) % 4],
    sorted[(bestIdx + 2) % 4],
    sorted[(bestIdx + 3) % 4]
  ];
}

function detectTags(rgba, w, h, wantDebug) {
  const rawGray = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < rawGray.length; i++, j += 4) {
    rawGray[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  }

  const gray = lightDenoise(rawGray, w, h);
  const bin = adaptiveThreshold(gray, w, h);
  const visited = new Uint8Array(w * h);

  const minArea = 140;
  const maxArea = Math.round(w * h * 0.35);

  const detections = new Map();
  const debugQuads = [];
  const stackX = new Int32Array(w * h);
  const stackY = new Int32Array(w * h);

  for (let sy = 2; sy < h - 2; sy += 2) {
    for (let sx = 2; sx < w - 2; sx += 2) {
      const sidx = sy * w + sx;
      if (bin[sidx] !== 1 || visited[sidx]) continue;

      let sp = 0;
      stackX[sp] = sx;
      stackY[sp] = sy;
      sp++;
      visited[sidx] = 1;

      let area = 0;
      let minX = sx, maxX = sx, minY = sy, maxY = sy;
      // Track both axis-aligned extremes (for rotated ~45° quads) and diagonal extremes (for 0° quads)
      let minSum = 1e9, maxSum = -1e9, minDiff = 1e9, maxDiff = -1e9;
      let tl = [sx, sy], br = [sx, sy], tr = [sx, sy], bl = [sx, sy];
      let pMinX = [sx, sy], pMaxX = [sx, sy], pMinY = [sx, sy], pMaxY = [sx, sy];

      while (sp > 0) {
        sp--;
        const x = stackX[sp];
        const y = stackY[sp];
        area++;

        if (x < minX) { minX = x; pMinX = [x, y]; }
        if (x > maxX) { maxX = x; pMaxX = [x, y]; }
        if (y < minY) { minY = y; pMinY = [x, y]; }
        if (y > maxY) { maxY = y; pMaxY = [x, y]; }

        const sum = x + y;
        const diff = x - y;
        if (sum < minSum) { minSum = sum; tl = [x, y]; }
        if (sum > maxSum) { maxSum = sum; br = [x, y]; }
        if (diff > maxDiff) { maxDiff = diff; tr = [x, y]; }
        if (diff < minDiff) { minDiff = diff; bl = [x, y]; }

        if (x > 0) {
          const ni = y * w + (x - 1);
          if (bin[ni] === 1 && !visited[ni]) { visited[ni] = 1; stackX[sp] = x - 1; stackY[sp] = y; sp++; }
        }
        if (x + 1 < w) {
          const ni = y * w + (x + 1);
          if (bin[ni] === 1 && !visited[ni]) { visited[ni] = 1; stackX[sp] = x + 1; stackY[sp] = y; sp++; }
        }
        if (y > 0) {
          const ni = (y - 1) * w + x;
          if (bin[ni] === 1 && !visited[ni]) { visited[ni] = 1; stackX[sp] = x; stackY[sp] = y - 1; sp++; }
        }
        if (y + 1 < h) {
          const ni = (y + 1) * w + x;
          if (bin[ni] === 1 && !visited[ni]) { visited[ni] = 1; stackX[sp] = x; stackY[sp] = y + 1; sp++; }
        }
      }

      if (area < minArea || area > maxArea) continue;
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw < 22 || bh < 22) continue;
      const aspect = bw / bh;
      if (aspect < 0.45 || aspect > 2.2) continue;

      // Bounding-box fill ratio for an 8x8 AprilTag is typically 0.25..0.85
      const fillRatio = area / (bw * bh);
      if (fillRatio < 0.20 || fillRatio > 0.90) continue;

      // Try diagonal-extreme quad first (best for 0°/90°), then axis-extreme quad (best for ~45° tilt)
      const q1 = orderCornersCW([tl, tr, br, bl]);
      let res = evaluateQuad(gray, w, h, q1);
      let usedQuad = q1;

      if (!res.ok) {
        const q2 = orderCornersCW([pMinY, pMaxX, pMaxY, pMinX]);
        const res2 = evaluateQuad(gray, w, h, q2);
        if (res2.ok) {
          res = res2;
          usedQuad = q2;
        }
      }

      if (res.ok) {
        const hit = res.marker;
        const prev = detections.get(hit.id);
        if (!prev || hit.hamming < prev.hamming) {
          detections.set(hit.id, hit);
        }
        if (wantDebug) {
          debugQuads.push({
            ok: true,
            label: `#${hit.id} (h=${hit.hamming})`,
            cornersNorm: hit.cornersNorm
          });
        }
      } else if (wantDebug && debugQuads.length < 36) {
        debugQuads.push({
          ok: false,
          label: res.reason,
          cornersNorm: usedQuad.map(([x, y]) => [x / w, y / h])
        });
      }
    }
  }

  return { markers: Array.from(detections.values()), debugQuads };
}

self.addEventListener('message', (ev) => {
  const { type, buffer, width, height, ts, debug } = ev.data || {};
  if (type !== 'frame') return;

  const now = ts || performance.now();
  if (busy || now - lastProcessTs < MIN_INTERVAL_MS) return;

  busy = true;
  lastProcessTs = now;
  const t0 = performance.now();

  try {
    const rgba = new Uint8ClampedArray(buffer);
    const { markers, debugQuads } = detectTags(rgba, width, height, Boolean(debug));
    self.postMessage({
      type: 'detections',
      markers,
      debugQuads,
      frameW: width,
      frameH: height,
      elapsedMs: Math.round((performance.now() - t0) * 10) / 10,
      ts: now
    });
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err) });
  } finally {
    busy = false;
  }
});

self.postMessage({ type: 'ready', tagCount: Object.keys(TAG36H11_CODES).length });
