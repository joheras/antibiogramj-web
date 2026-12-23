// Inhibition-zone measurement: same algorithm, names and thresholds as backend/app/cv/zones.py, which explains it.
import type { Circle, CV } from "./cv";

const ANGLES = 120, MAX_RADIUS = 8, PLATE_FRACTION = 0.45, NO_ZONE_RADIUS = 1.75;
const SMALL_ZONE_EDGE = 0.25, MIN_EDGE = 0.25, MAX_DISAGREEMENT = 0.5, MIN_LAWN_SHARE = 0.8;

/** Zone radius (px; the radius of the disk when there is no zone) and whether it must be checked by eye. */
export interface Zone { r: number; review: boolean }

/** numpy.percentile (linear interpolation) for several percentages. */
function percentiles(values: Float64Array, qs: number[]): number[] {
  const s = values.slice().sort();
  return qs.map((q) => {
    const pos = (q / 100) * (s.length - 1), lo = Math.floor(pos), hi = Math.min(lo + 1, s.length - 1);
    return s[lo] + (s[hi] - s[lo]) * (pos - lo);
  });
}

/** Python's round: halves go to the even number. */
const roundEven = (x: number) => { const f = Math.floor(x); return x - f === 0.5 ? f + (f % 2) : Math.round(x); };

function blur(cv: CV, bright: Uint8Array, w: number, h: number, sigma: number): Uint8Array {
  const src = new cv.Mat(h, w, cv.CV_8UC1), dst = new cv.Mat();
  try {
    src.data.set(bright);
    cv.GaussianBlur(src, dst, new cv.Size(0, 0), sigma, sigma);
    return new Uint8Array(dst.data);
  } finally {
    src.delete();
    dst.delete();
  }
}

export function measureZones(cv: CV, bright: Uint8Array, w: number, h: number, disks: Circle[]): Zone[] {
  if (!disks.length) return [];
  const R = percentiles(Float64Array.from(disks, (d) => d.r), [50])[0];
  const side2 = (PLATE_FRACTION * Math.min(w, h)) ** 2, own2 = (1.35 * R) ** 2;
  // 0: outside the plate; 1: free; otherwise 2 + the number of the disk, or 255 where two disks meet.
  const area = new Uint8Array(w * h);
  const free: number[] = [];
  const smooth = blur(cv, bright, w, h, 0.12 * R);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if ((x - w / 2) ** 2 + (y - h / 2) ** 2 > side2) continue;
      let owner = 1;
      for (let i = 0; i < disks.length; i++) {
        if ((x - disks[i].cx) ** 2 + (y - disks[i].cy) ** 2 <= own2) owner = owner === 1 ? i + 2 : 255;
      }
      area[y * w + x] = owner;
      if (owner === 1) free.push(smooth[y * w + x]);
    }
  }
  if (!free.length) return disks.map((d) => ({ r: d.r, review: true }));
  const [dark, mid, lawn] = percentiles(Float64Array.from(free), [5, 75, 90]);
  return disks.map((d, i) => measure(smooth, area, w, h, d, i + 2, R, dark, mid, lawn));
}

function measure(img: Uint8Array, area: Uint8Array, w: number, h: number, disk: Circle, owner: number,
                 R: number, dark: number, mid: number, bright: number): Zone {
  const n = Math.trunc(MAX_RADIUS * R) + 1;
  const P = new Float64Array(ANGLES * n), M = new Uint8Array(ANGLES * n);
  for (let a = 0; a < ANGLES; a++) {
    const cos = Math.cos((a * 2 * Math.PI) / ANGLES), sin = Math.sin((a * 2 * Math.PI) / ANGLES);
    for (let r = 0; r < n; r++) {
      const px = disk.cx + r * cos, py = disk.cy + r * sin, x = Math.floor(px), y = Math.floor(py);
      if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) continue;
      const fx = px - x, fy = py - y, p = y * w + x;
      const o = area[p + (fy >= 0.5 ? w : 0) + (fx >= 0.5 ? 1 : 0)];
      if (o !== 1 && o !== owner) continue;
      M[a * n + r] = 1;
      P[a * n + r] = (img[p] * (1 - fx) + img[p + 1] * fx) * (1 - fy) + (img[p + w] * (1 - fx) + img[p + w + 1] * fx) * fy;
    }
  }
  const start = Math.ceil(1.15 * R), window = roundEven(1.2 * R);
  const side = Math.max(3, Math.trunc(0.6 * R)), tol = Math.max(1, Math.trunc(0.18 * R));
  const pick = (to: number) => {
    const out: number[] = [];
    for (let a = 0; a < ANGLES; a++) for (let r = start; r < Math.min(n, to); r++) if (M[a * n + r]) out.push(P[a * n + r]);
    return Float64Array.from(out);
  };
  const near = pick(Math.trunc(1.7 * R));
  if (near.length <= 20) return { r: disk.r, review: true }; // outside the area that can be measured
  const [clear, median] = percentiles(near, [30, 50]);
  const lawn = 0.5 * percentiles(pick(Math.trunc(6 * R)), [90])[0] + 0.5 * bright;
  const limit = Math.max(35, 0.8 * (mid - dark));
  const base = Math.min(clear, dark + 0.5 * (lawn - dark)), grownAt = base + 0.4 * (lawn - base);

  // Cumulative sums along every ray: limited brightness, valid pixels and pixels with lawn.
  const N = n + 1, c = new Float64Array(ANGLES * N), k = new Int32Array(ANGLES * N), g = new Int32Array(ANGLES * N);
  for (let a = 0; a < ANGLES; a++) {
    for (let r = 0; r < n; r++) {
      const p = a * n + r, q = a * N + r, v = P[p], m = M[p];
      c[q + 1] = c[q] + (m ? Math.min(clear + limit, Math.max(clear - limit, v)) : 0);
      k[q + 1] = k[q] + m;
      g[q + 1] = g[q] + (m && v > grownAt ? 1 : 0);
    }
  }
  let best = 0, edge = 0, voted = 0, share = 0;
  const votes = new Float64Array(n);
  for (let r = start + 2; r < n - side; r++) {
    const i0 = Math.max(start, r - window), o0 = Math.min(n - 1, r + window), far = Math.min(n - 1, r + tol + side);
    let sum = 0, rays = 0, yes = 0;
    for (let a = 0; a < ANGLES; a++) {
      const q = a * N, ki = k[q + r] - k[q + i0], ko = k[q + o0] - k[q + r];
      if (ki >= 0.8 * (r - i0) && ko >= 0.8 * (o0 - r) && o0 - r >= 0.6 * window) {
        sum += (c[q + o0] - c[q + r]) / ko - (c[q + r] - c[q + i0]) / ki;
        rays++;
      }
      const inner = r - tol > start;
      const seen = inner ? k[q + r - tol] - k[q + start] : 1, grown = inner ? g[q + r - tol] - g[q + start] : 0;
      const out = k[q + far] - k[q + r + tol], lawnOut = g[q + far] - g[q + r + tol];
      if (out >= 0.7 * (far - r - tol) && lawnOut >= 0.75 * out && seen > 0 && grown <= 0.12 * Math.max(seen, 1)) yes++;
    }
    const step = rays >= 0.2 * ANGLES ? sum / rays / limit : 0;
    if (step > edge) { edge = step; best = r; }
    votes[r] = yes / ANGLES;
    if (votes[r] > share) { share = votes[r]; voted = r; }
  }
  const span = Math.max(mid - dark, 1), level = (median - dark) / span;
  const none = { r: disk.r, review: share < MIN_LAWN_SHARE };
  if (best <= R || (edge < 0.2 && (clear - dark) / span > 0.6 && votes[best] < 0.4)) return none;
  // Usually the shadow of the disk on the lawn; with a clear edge it can be a small zone.
  if (best < NO_ZONE_RADIUS * R && level > 0.5) return edge >= SMALL_ZONE_EDGE ? { r: best, review: true } : none;
  return { r: best, review: edge < MIN_EDGE || Math.abs(best - voted) > MAX_DISAGREEMENT * R || (level > 0.45 && best < 2 * R) };
}
