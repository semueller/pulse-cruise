// Fits a rider's heart-rate response (gain, lag tau, delay, baseline) from saved ride curves.
// Model per ride: HR(t) ≈ base + drift * t + gain * filter(watts(t - delay), tau).
// No browser APIs in here.
import { T, HR, WATTS, CADENCE } from './history.js';

export const DEFAULT_RIDER = { gain: 0.87, tau: 55, delay: 20, base: 65 };

const LIMITS = {
  gain: [0.25, 1.4],
  tau: [25, 90],
  delay: [5, 35],
  base: [40, 105],
};
const clamp = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v));

// Drops pauses, invalid rows, and stuck-console stretches (identical non-zero cadence for >= 30 s)
// along with a 60 s recovery window afterwards.
export function cleanCurve(rows) {
  if (!Array.isArray(rows) || rows.length < 40) return [];
  const bad = new Uint8Array(rows.length);
  for (let i = 0; i < rows.length; ) {
    const c = rows[i][CADENCE];
    let j = i + 1;
    if (c > 0) while (j < rows.length && rows[j][CADENCE] === c) j++;
    if (c > 0 && rows[j - 1][T] - rows[i][T] >= 30) {
      const endT = rows[j - 1][T] + 60;
      for (let k = i; k < rows.length && rows[k][T] <= endT; k++) bad[k] = 1;
    }
    i = j;
  }
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!bad[i] && r[HR] !== null && r[WATTS] !== null && r[WATTS] > 0 && (r[CADENCE] === null || r[CADENCE] >= 30)) out.push(r);
  }
  return out;
}

// Delays watts by `delay` s and passes through a first-order low-pass filter with time constant `tau` s.
export function filterWatts(rows, tau, delay) {
  const wAt = (t) => {
    if (t <= rows[0][T]) return rows[0][WATTS];
    let lo = 0, hi = rows.length - 1;
    while (lo + 1 < hi) { const m = (lo + hi) >> 1; if (rows[m][T] <= t) lo = m; else hi = m; }
    const a = rows[lo], b = rows[hi], f = (t - a[T]) / Math.max(1e-6, b[T] - a[T]);
    return a[WATTS] + f * (b[WATTS] - a[WATTS]);
  };
  const wf = new Array(rows.length);
  let y = rows[0][WATTS];
  for (let i = 0; i < rows.length; i++) {
    const dt = i ? rows[i][T] - rows[i - 1][T] : 0;
    const w = wAt(rows[i][T] - delay);
    if (dt > 15) y = w;
    else y += (w - y) * (1 - Math.exp(-dt / tau));
    wf[i] = y;
  }
  return wf;
}

// Valid sample indices: skips the first 60 s of each ride and after any gap > 15 s.
function validIndices(rows) {
  const idx = [];
  let segStart = rows[0]?.[T] ?? 0;
  for (let i = 0; i < rows.length; i++) {
    if (i && rows[i][T] - rows[i - 1][T] > 15) segStart = rows[i][T];
    if (rows[i][T] - segStart >= 60) idx.push(i);
  }
  return idx;
}

// Variable projection over a grid of (tau, delay); for each pair, per-ride (base, drift)
// and shared gain have an exact closed-form least-squares solution.
function solve(usable) {
  // Identifiability check on raw watts (independent of tau/delay so there is no bias toward small tau).
  let rawVar = 0, rawN = 0;
  for (const { rows, idx } of usable) {
    const mean = idx.reduce((a, i) => a + rows[i][WATTS], 0) / idx.length;
    for (const i of idx) rawVar += (rows[i][WATTS] - mean) ** 2;
    rawN += idx.length;
  }
  if (rawN < 60 || Math.sqrt(rawVar / rawN) < 8) return null;

  let best = null;
  for (let tau = LIMITS.tau[0]; tau <= LIMITS.tau[1]; tau += 5) {
    for (let delay = LIMITS.delay[0]; delay <= LIMITS.delay[1]; delay += 5) {
      let sxx = 0, sxy = 0, n = 0;
      const per = usable.map(({ rows, idx }) => {
        const wf = filterWatts(rows, tau, delay), m = idx.length;
        let st = 0, st2 = 0, sy = 0, sty = 0, sx = 0, stx = 0;
        for (const i of idx) {
          const t = (rows[i][T] - rows[0][T]) / 600, y = rows[i][HR], x = wf[i];
          st += t; st2 += t * t; sy += y; sty += t * y; sx += x; stx += t * x;
        }
        const det = m * st2 - st * st;
        if (Math.abs(det) < 1e-6) return null;
        const by0 = (st2 * sy - st * sty) / det, by1 = (m * sty - st * sy) / det;
        const bx0 = (st2 * sx - st * stx) / det, bx1 = (m * stx - st * sx) / det;
        const ry = new Array(m), rx = new Array(m);
        for (let k = 0; k < m; k++) {
          const i = idx[k], t = (rows[i][T] - rows[0][T]) / 600;
          const ey = rows[i][HR] - (by0 + by1 * t), ex = wf[i] - (bx0 + bx1 * t);
          ry[k] = ey; rx[k] = ex; sxx += ex * ex; sxy += ex * ey; n++;
        }
        return { by0, bx0, ry, rx };
      }).filter(Boolean);
      if (!per.length || sxx < 1) continue;
      const gain = clamp(sxy / sxx, LIMITS.gain);
      let sse = 0;
      const bases = [];
      for (const p of per) {
        for (let k = 0; k < p.ry.length; k++) { const e = p.ry[k] - gain * p.rx[k]; sse += e * e; }
        bases.push(p.by0 - gain * p.bx0);
      }
      const rmse = Math.sqrt(sse / n);
      if (!best || rmse < best.rmse) {
        // Use median base across rides to resist an outlier warm-up day.
        const sorted = [...bases].sort((a, b) => a - b), mid = sorted[Math.floor(sorted.length / 2)];
        best = {
          gain: Math.round(gain * 100) / 100,
          tau,
          delay,
          base: Math.round(clamp(mid, LIMITS.base)),
          rmse: Math.round(rmse * 10) / 10,
          rides: per.length,
        };
      }
    }
  }
  return best && best.rmse <= 7.5 ? best : null;
}

// Fits from an array of ride curves (each { rows } or raw rows array), oldest to newest.
// Uses up to the 6 most recent clean rides whose individual fit is plausible.
export function fitRider(curves) {
  const candidates = [];
  for (const c of curves) {
    const rows = cleanCurve(Array.isArray(c) ? c : c?.rows);
    const idx = validIndices(rows);
    if (idx.length < 60) continue;
    const one = solve([{ rows, idx }]);
    // Keep rides that either fit well individually, or have modest power variation (useful when pooled).
    if (!one || one.rmse <= 8.5) candidates.push({ rows, idx });
  }
  if (!candidates.length) return null;
  const recent = candidates.slice(-6);
  return solve(recent);
}
