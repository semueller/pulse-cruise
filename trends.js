// Fitness and volume trend analysis across all saved rides (HR programs, P1, and wattage rides).
// No browser APIs in here.
import { T, HR, WATTS } from './history.js';
import { cleanCurve, filterWatts, fitRider, DEFAULT_RIDER } from './fit.js';
import { validZones, zoneOf } from './zones.js';

const WARM_SKIP = 180; // skip first 3 min (warm-up and initial HR ramp)
const SETTLE_GAP = 60; // skip 1 min after any pause or dropped stretch > 15 s
const MAX_WINDOW = 1200; // cap fitness comparison at 20 active min so long rides are not penalized by late drift
const MIN_ACTIVE = 180; // need at least 3 active min for efficiency / normalized power
const MIN_DRIFT_SPAN = 600; // need at least 10 active min for cardiac drift
const MAX_REF_DIFF = 40; // avoid extrapolating normalized watts more than 40 bpm from actual average HR
const DAY_MS = 86400000;

const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;
const signed = (v, d = 0) => `${v > 0 ? '+' : ''}${d ? v.toFixed(d) : Math.round(v)}`;

// Extracts active-window heart rate, lag-filtered power, efficiency, drift, and zone time for one ride.
export function analyzeRide(ride, curve, { model = DEFAULT_RIDER, refHr = null, zones = null } = {}) {
  const base = {
    id: ride.id,
    seconds: ride.seconds ?? 0,
    km: (ride.metres ?? 0) / 1000,
    power: ride.power ?? null,
    program: ride.mode === 'record' ? 'Recorded' : (ride.program ?? 'P1'),
    mode: ride.mode ?? 'hr',
    feel: ride.feel ?? null,
    activeSec: 0,
    avgHr: null,
    avgW: null,
    avgWf: null,
    peakHr: null,
    ef: null,
    wAtRef: null,
    drift: null,
    zoneSecs: validZones(zones) ? [0, 0, 0, 0, 0, 0] : null,
  };
  const rows = Array.isArray(curve) ? curve : curve?.rows;
  if (!rows?.length) return base;

  const clean = cleanCurve(rows);
  if (clean.length < 2) return base;

  // Peak HR and time in zones across the clean ride.
  let peak = 0;
  for (let i = 0; i < clean.length; i++) {
    const hr = clean[i][HR];
    if (hr > peak) peak = hr;
    if (base.zoneSecs && i > 0) {
      const dt = clean[i][T] - clean[i - 1][T];
      if (dt > 0 && dt <= 15) base.zoneSecs[zoneOf(hr, zones)] += dt;
    }
  }
  base.peakHr = peak ? Math.round(peak) : null;

  if (clean.length < 30) return base;

  const wf = filterWatts(clean, model.tau, model.delay);
  const active = [];
  let segStart = clean[0][T];
  for (let i = 0; i < clean.length; i++) {
    if (i && clean[i][T] - clean[i - 1][T] > 15) segStart = clean[i][T];
    if (clean[i][T] >= WARM_SKIP && clean[i][T] - segStart >= SETTLE_GAP) active.push(i);
  }
  if (active.length < 20) return base;

  // Capped active window (up to 20 min) for apples-to-apples efficiency & watts-at-reference-HR.
  let wSum = 0, wfSum = 0, hrSum = 0, dtSum = 0;
  for (let k = 1; k < active.length; k++) {
    const i = active[k], ip = active[k - 1], dt = clean[i][T] - clean[ip][T];
    if (dt <= 0 || dt > 15) continue;
    const take = Math.min(dt, MAX_WINDOW - dtSum);
    if (take <= 0) break;
    wSum += clean[i][WATTS] * take;
    wfSum += wf[i] * take;
    hrSum += clean[i][HR] * take;
    dtSum += take;
  }
  if (dtSum < MIN_ACTIVE) return base;

  const avgW = wSum / dtSum, avgWf = wfSum / dtSum, avgHr = hrSum / dtSum;
  base.activeSec = Math.round(dtSum);
  base.avgW = round1(avgW);
  base.avgWf = round1(avgWf);
  base.avgHr = round1(avgHr);
  if (avgHr >= 70 && avgWf > 0) {
    base.ef = round2(avgWf / avgHr);
    if (refHr !== null && Math.abs(refHr - avgHr) <= MAX_REF_DIFF) {
      const projected = avgWf + (refHr - avgHr) / model.gain;
      if (projected >= 10) base.wAtRef = round1(projected);
    }
  }

  // Cardiac drift across the full active ride: slope of (HR - gain * wf) in bpm per 10 min.
  const activeSpan = clean[active.at(-1)][T] - clean[active[0]][T];
  if (activeSpan >= MIN_DRIFT_SPAN && active.length >= 60) {
    let st = 0, st2 = 0, sr = 0, str = 0;
    const n = active.length, tStart = clean[active[0]][T];
    for (const i of active) {
      const t10 = (clean[i][T] - tStart) / 600;
      const res = clean[i][HR] - model.gain * wf[i];
      st += t10; st2 += t10 * t10; sr += res; str += t10 * res;
    }
    const det = n * st2 - st * st;
    if (det > 1e-6) {
      const drift = (n * str - st * sr) / det;
      if (Math.abs(drift) <= 25) base.drift = round1(drift);
    }
  }
  return base;
}

// Ordinary least-squares trend line over [{ id, value }], oldest first.
export function linearTrend(points) {
  const n = points.length;
  if (n < 2) return null;
  const t0 = points[0].id, t1 = points.at(-1).id;
  const useTime = t1 > t0;
  const xs = points.map((p, i) => (useTime ? (p.id - t0) / DAY_MS : i));
  const xSpan = xs.at(-1) || 1;
  let sx = 0, sx2 = 0, sy = 0, sxy = 0;
  for (let i = 0; i < n; i++) {
    const x = xs[i], y = points[i].value;
    sx += x; sx2 += x * x; sy += y; sxy += x * y;
  }
  const det = n * sx2 - sx * sx;
  if (Math.abs(det) < 1e-9) return null;
  const slope = (n * sxy - sx * sy) / det;
  const y0 = (sy - slope * sx) / n;
  const y1 = y0 + slope * xSpan;
  const delta = y1 - y0;
  const pct = y0 > 0 ? (delta / y0) * 100 : 0;
  let sse = 0;
  for (let i = 0; i < n; i++) {
    const err = points[i].value - (y0 + slope * xs[i]);
    sse += err * err;
  }
  const rmse = Math.sqrt(sse / n);
  return { x0: t0, x1: t1, y0, y1, delta, pct, rmse };
}

function verdictFor(metric, points, line, refHr) {
  const n = points.length;
  if (!n) return null;
  if (n === 1) {
    const v = points[0].value;
    if (metric === 'fitness') return { tone: 'neutral', title: `${Math.round(v)} W at ${refHr} bpm`, detail: 'Baseline from 1 ride. Save another ride to start seeing a trend.' };
    if (metric === 'efficiency') return { tone: 'neutral', title: `${v.toFixed(2)} W/bpm`, detail: 'Baseline from 1 ride. Save another ride to start seeing a trend.' };
    return { tone: 'neutral', title: `${signed(v, 1)} bpm / 10 min`, detail: 'Baseline from 1 ride. Lower drift means stronger aerobic endurance.' };
  }
  if (n === 2) {
    const diff = points[1].value - points[0].value;
    if (metric === 'fitness') return { tone: 'neutral', title: `${Math.round(points[1].value)} W at ${refHr} bpm (${signed(diff)} W)`, detail: 'Early look from 2 rides — a few more will smooth out daily swings.' };
    if (metric === 'efficiency') return { tone: 'neutral', title: `${points[1].value.toFixed(2)} W/bpm (${signed(diff, 2)})`, detail: 'Early look from 2 rides — a few more will smooth out daily swings.' };
    return { tone: 'neutral', title: `${signed(points[1].value, 1)} bpm / 10 min`, detail: 'Early look from 2 rides — lower drift means stronger endurance.' };
  }
  if (!line) return null;
  const { y0, y1, delta, pct, rmse } = line;
  const clear = Math.abs(delta) >= rmse * 1.5;
  if (metric === 'fitness') {
    if (clear && delta >= 3 && pct >= 3) return { tone: 'up', title: 'Getting fitter', detail: `Up ${Math.round(delta)} W (+${Math.round(pct)}%) at ${refHr} bpm across ${n} rides (${Math.round(y0)} → ${Math.round(y1)} W).` };
    if (clear && delta <= -3 && pct <= -3) return { tone: 'down', title: 'Lower than earlier', detail: `Down ${Math.abs(Math.round(delta))} W (${Math.round(pct)}%) at ${refHr} bpm across ${n} rides — can reflect fatigue, time of day, or a break.` };
    return { tone: 'neutral', title: 'Holding steady', detail: `Around ${Math.round((y0 + y1) / 2)} W at ${refHr} bpm across ${n} rides (${signed(delta)} W).` };
  }
  if (metric === 'efficiency') {
    if (clear && pct >= 3) return { tone: 'up', title: 'More efficient', detail: `Up +${delta.toFixed(2)} W/bpm (+${Math.round(pct)}%) across ${n} rides (${y0.toFixed(2)} → ${y1.toFixed(2)}).` };
    if (clear && pct <= -3) return { tone: 'down', title: 'Lower efficiency', detail: `Down ${delta.toFixed(2)} W/bpm (${Math.round(pct)}%) across ${n} rides (${y0.toFixed(2)} → ${y1.toFixed(2)}).` };
    return { tone: 'neutral', title: 'Efficiency steady', detail: `Around ${((y0 + y1) / 2).toFixed(2)} W/bpm across ${n} rides.` };
  }
  // drift: lower is better
  if (clear && delta <= -1) return { tone: 'up', title: 'Stronger endurance', detail: `HR drift fell by ${Math.abs(delta).toFixed(1)} bpm/10 min across ${n} rides (${signed(y0, 1)} → ${signed(y1, 1)}).` };
  if (clear && delta >= 1) return { tone: 'down', title: 'More HR drift', detail: `HR drift rose by ${delta.toFixed(1)} bpm/10 min across ${n} rides (${signed(y0, 1)} → ${signed(y1, 1)}).` };
  return { tone: 'neutral', title: 'Endurance steady', detail: `Average drift around ${signed((y0 + y1) / 2, 1)} bpm/10 min across ${n} rides.` };
}

// Local Monday 00:00 of the week containing timestamp `ms`.
function weekStart(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  const diff = (d.getDay() + 6) % 7; // Monday = 0
  d.setDate(d.getDate() - diff);
  return d.getTime();
}

function buildWeeks(rides, maxWeeks = 12) {
  if (!rides.length) return [];
  const byWeek = new Map();
  for (const r of rides) {
    const ws = weekStart(r.id);
    const w = byWeek.get(ws) ?? { start: ws, rides: 0, seconds: 0, km: 0 };
    w.rides++;
    w.seconds += r.seconds ?? 0;
    w.km += (r.metres ?? 0) / 1000;
    byWeek.set(ws, w);
  }
  const starts = [...byWeek.keys()].sort((a, b) => a - b);
  const last = starts.at(-1);
  // Fill any empty weeks between first and last ride, keeping at most `maxWeeks` recent weeks.
  const out = [];
  const d = new Date(starts[0]);
  while (d.getTime() <= last) {
    const t = d.getTime();
    out.push(byWeek.get(t) ?? { start: t, rides: 0, seconds: 0, km: 0 });
    d.setDate(d.getDate() + 7);
  }
  return out.slice(-maxWeeks).map((w) => ({
    ...w,
    minutes: Math.round(w.seconds / 60),
    km: round1(w.km),
  }));
}

function pickRefHr(analyzed, zones) {
  const hrs = analyzed.map((a) => a.avgHr).filter((v) => v !== null).sort((a, b) => a - b);
  if (hrs.length) {
    const mid = hrs.length % 2 ? hrs[(hrs.length - 1) >> 1] : (hrs[hrs.length / 2 - 1] + hrs[hrs.length / 2]) / 2;
    return Math.round(mid / 5) * 5;
  }
  if (validZones(zones)) return Math.round(((zones[1] + zones[2]) / 2) / 5) * 5;
  return 140;
}

// Summarizes all rides and curves into trend series, verdicts, weekly volume, and zone time.
export function summarizeTrends(rides, curves = new Map(), { riderFit = null, zones = null, days = null, now = Date.now() } = {}) {
  const ordered = [...rides].sort((a, b) => a.id - b.id);
  const spanDays = ordered.length >= 2 ? (ordered.at(-1).id - ordered[0].id) / DAY_MS : 0;

  // Use learned rider model if available; otherwise fit from saved curves, or fall back to default.
  const orderedCurves = ordered.map((r) => curves.get(r.id)).filter(Boolean);
  const learned = riderFit ?? (orderedCurves.length ? fitRider(orderedCurves) : null);
  const model = learned ?? DEFAULT_RIDER;

  // Pick a consistent reference HR across all rides so switching date ranges keeps the same scale.
  const prelim = ordered.map((r) => analyzeRide(r, curves.get(r.id), { model, refHr: null, zones }));
  const refHr = pickRefHr(prelim, zones);

  const cutoff = days ? now - days * DAY_MS : -Infinity;
  const inRange = ordered.filter((r) => r.id >= cutoff);
  const analyzed = inRange.map((r) => analyzeRide(r, curves.get(r.id), { model, refHr, zones }));
  const byId = new Map(analyzed.map((a) => [a.id, a]));

  const series = (metric, pick) => {
    const points = analyzed
      .map((a) => ({ id: a.id, value: pick(a), ride: a }))
      .filter((p) => p.value !== null);
    const line = points.length >= 3 ? linearTrend(points) : null;
    const verdict = verdictFor(metric, points, line, refHr);
    return { points, line, verdict };
  };

  const fitness = series('fitness', (a) => a.wAtRef);
  const efficiency = series('efficiency', (a) => a.ef);
  const drift = series('drift', (a) => a.drift);

  // Totals and zone distribution across the selected range.
  let seconds = 0, km = 0, pSum = 0, pTime = 0, hrSum = 0, hrTime = 0;
  const zoneSecs = validZones(zones) ? [0, 0, 0, 0, 0, 0] : null;
  for (const a of analyzed) {
    seconds += a.seconds;
    km += a.km;
    if (a.power !== null && a.seconds > 0) { pSum += a.power * a.seconds; pTime += a.seconds; }
    if (a.avgHr !== null && a.activeSec > 0) { hrSum += a.avgHr * a.activeSec; hrTime += a.activeSec; }
    if (zoneSecs && a.zoneSecs) for (let z = 0; z < 6; z++) zoneSecs[z] += a.zoneSecs[z];
  }

  return {
    count: analyzed.length,
    totalCount: ordered.length,
    spanDays: round1(spanDays),
    model,
    learned: !!learned,
    refHr,
    fitness,
    efficiency,
    drift,
    weeks: buildWeeks(inRange),
    zoneSecs,
    totals: {
      rides: analyzed.length,
      seconds: Math.round(seconds),
      km: round1(km),
      avgPower: pTime ? Math.round(pSum / pTime) : null,
      avgHr: hrTime ? Math.round(hrSum / hrTime) : null,
    },
    byId,
  };
}
