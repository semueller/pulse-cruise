import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRide, linearTrend, summarizeTrends } from '../trends.js';
import { Rider } from '../simulator.js';
import { planAt } from '../programs.js';
import { StepController } from '../steps.js';
import { WattController } from '../watts.js';
import { METHODS } from '../protocol.js';

const DAY = 86400000;
const BASE_ID = Date.UTC(2026, 11, 1, 9, 0, 0);
const ZONES = [100, 120, 140, 160, 180, 200];

function simRide({ id, prog = 'P3', mode = 'hr', lo = 125, hi = 145, secs = 1800, riderCfg = {}, seed = 1, feel = null, stuckAt = null }) {
  let s = seed * 7919 + 1;
  const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const rider = new Rider({ rest: 65, gain: 0.75, tau: 50, delay: 15, drift: 0.05, ...riderCfg, rand });
  const m = METHODS.res16;
  const ctl = mode === 'watts'
    ? new WattController({ ...m, target: lo, ceiling: 195 })
    : new StepController({ ...m, target: lo, ceiling: 195, lo, hi });
  const rows = [];
  let key, w = m.idle + m.start * m.watts, dist = 0, wSum = 0;
  for (let t = 1; t <= secs; t++) {
    const stuck = stuckAt && t >= stuckAt[0] && t <= stuckAt[1];
    const hr = rider.step(stuck ? 60 : w);
    const p = prog === 'P1' ? { bar: 1, bpm: hi } : planAt(prog, t, secs, lo, hi);
    if (p.bar !== key) { key = p.bar; if (ctl.moveTo) ctl.moveTo(p.bpm); else ctl.setTarget(p.bpm, 195); }
    const o = ctl.update({ t, hr, hrT: t, power: w, cadence: stuck ? 78 : 80 });
    w = m.idle + o.output * m.watts;
    dist += 8;
    wSum += w;
    if (t % 5 === 0) {
      const row = [t, Math.round(hr * 10) / 10, mode === 'hr' ? p.bpm : null, Math.round(w * 10) / 10, stuck ? 78 : 80 + (t % 3), o.output, dist];
      if (mode === 'watts') row.push(p.bpm);
      rows.push(row);
    }
  }
  const ride = { id, seconds: secs, metres: dist, power: wSum / secs, level: 4, program: prog, ...(mode === 'watts' && { mode }), ...(feel && { feel }) };
  return { ride, curve: { unit: 'level', rows } };
}

test('normalized watts at reference HR stays steady across varied programs and modes when fitness is flat', () => {
  const riderCfg = { rest: 65, gain: 0.75, tau: 50, delay: 15, drift: 0.05 };
  const items = [
    simRide({ id: BASE_ID, prog: 'P3', lo: 125, hi: 145, riderCfg, seed: 1 }),
    simRide({ id: BASE_ID + 3 * DAY, prog: 'P7', lo: 135, hi: 160, riderCfg, seed: 2 }),
    simRide({ id: BASE_ID + 6 * DAY, prog: 'P12', mode: 'watts', lo: 80, hi: 130, riderCfg, seed: 3 }),
    simRide({ id: BASE_ID + 9 * DAY, prog: 'P13', lo: 120, hi: 140, riderCfg, seed: 4 }),
  ];
  const s = summarizeTrends(items.map((x) => x.ride), new Map(items.map((x) => [x.ride.id, x.curve])), { zones: ZONES });
  assert.equal(s.fitness.points.length, 4);
  const vals = s.fitness.points.map((p) => p.value);
  assert.ok(Math.max(...vals) - Math.min(...vals) < 4, `expected flat wAtRef, got ${vals.join(', ')}`);
  assert.equal(s.fitness.verdict.tone, 'neutral');
  assert.equal(s.fitness.verdict.title, 'Holding steady');
});

test('detects improving fitness across mixed HR programs and watts rides', () => {
  const items = [0, 1, 2, 3, 4, 5].map((i) => simRide({
    id: BASE_ID + i * 4 * DAY,
    prog: ['P3', 'P7', 'P13', 'P12', 'P3', 'P7'][i],
    mode: i === 3 ? 'watts' : 'hr',
    lo: i === 3 ? 85 : 128 + (i % 2) * 8,
    hi: i === 3 ? 135 : 148 + (i % 2) * 10,
    riderCfg: { rest: 68 - i * 1.5, gain: 0.90 - i * 0.05, tau: 55 - i * 2, delay: 18, drift: 0.08 - i * 0.01 },
    seed: 10 + i,
    feel: i < 2 ? 'hard' : 'right',
  }));
  const s = summarizeTrends(items.map((x) => x.ride), new Map(items.map((x) => [x.ride.id, x.curve])), { zones: ZONES });
  assert.equal(s.fitness.points.length, 6);
  const vals = s.fitness.points.map((p) => p.value);
  for (let i = 1; i < vals.length; i++) assert.ok(vals[i] > vals[i - 1], `expected monotonic rise: ${vals.join(', ')}`);
  assert.equal(s.fitness.verdict.tone, 'up');
  assert.equal(s.fitness.verdict.title, 'Getting fitter');
  assert.equal(s.efficiency.verdict.tone, 'up');
});

test('detects declining fitness and stays calm on noisy non-trending rides', () => {
  const decl = [0, 1, 2, 3, 4].map((i) => simRide({
    id: BASE_ID + i * 5 * DAY,
    prog: 'P3',
    lo: 130,
    hi: 150,
    riderCfg: { rest: 60 + i * 2, gain: 0.65 + i * 0.06, tau: 45, delay: 15, drift: 0.04 },
    seed: 20 + i,
  }));
  const sd = summarizeTrends(decl.map((x) => x.ride), new Map(decl.map((x) => [x.ride.id, x.curve])), { zones: ZONES });
  assert.equal(sd.fitness.verdict.tone, 'down');
  assert.equal(sd.fitness.verdict.title, 'Lower than earlier');

  // Noisy 3-point set where swing is smaller than scatter should report Holding steady, not a false alarm.
  const noisy = linearTrend([
    { id: BASE_ID, value: 89 },
    { id: BASE_ID + DAY, value: 78 },
    { id: BASE_ID + 8 * DAY, value: 88 },
  ]);
  assert.ok(Math.abs(noisy.delta) < noisy.rmse * 1.5);
});

test('cardiac drift captures positive drift vs flat drift and cleans stuck-console stretches', () => {
  const highDrift = simRide({ id: BASE_ID, prog: 'P7', lo: 130, hi: 155, secs: 1800, riderCfg: { drift: 0.5, gain: 0.8 }, seed: 30, stuckAt: [20, 260] });
  const lowDrift = simRide({ id: BASE_ID + 5 * DAY, prog: 'P7', lo: 130, hi: 155, secs: 1800, riderCfg: { drift: 0.05, gain: 0.8 }, seed: 31 });
  const a1 = analyzeRide(highDrift.ride, highDrift.curve, { model: { gain: 0.8, tau: 50, delay: 15 }, refHr: 140, zones: ZONES });
  const a2 = analyzeRide(lowDrift.ride, lowDrift.curve, { model: { gain: 0.8, tau: 50, delay: 15 }, refHr: 140, zones: ZONES });
  assert.ok(a1.drift !== null && a2.drift !== null);
  assert.ok(a1.drift > a2.drift + 2, `expected high drift (${a1.drift}) >> low drift (${a2.drift})`);
});

test('handles empty, short, HR-less, and summary-only legacy rides gracefully', () => {
  const empty = summarizeTrends([], new Map(), { zones: ZONES });
  assert.equal(empty.count, 0);
  assert.equal(empty.fitness.points.length, 0);
  assert.equal(empty.fitness.verdict, null);

  const shortRide = { id: BASE_ID, seconds: 150, metres: 1000, power: 90, program: 'P1' };
  const shortCurve = { unit: 'level', rows: Array.from({ length: 30 }, (_, i) => [(i + 1) * 5, 130, 130, 90, 80, 3, (i + 1) * 33]) };
  const noHrRide = { id: BASE_ID + DAY, seconds: 900, metres: 6000, power: 110, program: 'P1', mode: 'watts' };
  const noHrCurve = { unit: 'level', rows: Array.from({ length: 180 }, (_, i) => [(i + 1) * 5, null, null, 110, 80, 4, (i + 1) * 33, 110]) };
  const legacyRide = { id: BASE_ID + 2 * DAY, seconds: 1200, metres: 8000, power: 100, program: 'P1' };

  const s = summarizeTrends(
    [shortRide, noHrRide, legacyRide],
    new Map([[shortRide.id, shortCurve], [noHrRide.id, noHrCurve]]),
    { zones: ZONES },
  );
  assert.equal(s.totals.rides, 3);
  assert.equal(s.totals.km, 15);
  assert.equal(s.fitness.points.length, 0);
  assert.equal(s.weeks.length, 1);
  assert.equal(s.weeks[0].rides, 3);
});

test('time in zones, weekly volume, and date range filtering work across multi-month spans', () => {
  const old = simRide({ id: BASE_ID, prog: 'P1', lo: 130, hi: 130, secs: 1200, riderCfg: { gain: 0.9 }, seed: 40 });
  const mid = simRide({ id: BASE_ID + 40 * DAY, prog: 'P1', lo: 130, hi: 130, secs: 1200, riderCfg: { gain: 0.8 }, seed: 41 });
  const recent = simRide({ id: BASE_ID + 60 * DAY, prog: 'P1', lo: 130, hi: 130, secs: 1200, riderCfg: { gain: 0.7 }, seed: 42 });
  const rides = [old.ride, mid.ride, recent.ride];
  const curves = new Map([[old.ride.id, old.curve], [mid.ride.id, mid.curve], [recent.ride.id, recent.curve]]);
  const now = BASE_ID + 62 * DAY;

  const all = summarizeTrends(rides, curves, { zones: ZONES, now });
  assert.ok(all.spanDays >= 59);
  assert.equal(all.totals.rides, 3);
  assert.ok(all.zoneSecs.reduce((a, b) => a + b, 0) > 3000);
  assert.ok(all.zoneSecs[2] > all.zoneSecs[4], 'expected most time in Z2');

  const d30 = summarizeTrends(rides, curves, { zones: ZONES, days: 30, now });
  assert.equal(d30.totals.rides, 2);
  assert.equal(d30.refHr, all.refHr, 'refHr stays consistent across range switches');
});

test('passively recorded rides contribute to fitness, efficiency, drift, and volume trends', () => {
  const rider = new Rider({ rest: 65, gain: 0.8, tau: 50, delay: 15, drift: 0.08 });
  const rows = [];
  let dist = 0, wSum = 0;
  for (let t = 1; t <= 1200; t++) {
    const lvl = t < 600 ? 3 : 4, w = 44 + 16 * lvl, hr = rider.step(w);
    dist += 7.5; wSum += w;
    if (t % 5 === 0) rows.push([t, Math.round(hr * 10) / 10, null, w, 80 + (t % 3), lvl, Math.round(dist)]);
  }
  const recRide = { id: BASE_ID, seconds: 1200, metres: Math.round(dist), power: wSum / 1200, level: 3.5, mode: 'record' };
  const s = summarizeTrends([recRide], new Map([[BASE_ID, { unit: 'level', rows }]]), { zones: ZONES });
  assert.equal(s.totals.rides, 1);
  assert.equal(s.fitness.points.length, 1);
  assert.equal(s.fitness.points[0].ride.program, 'Recorded');
  assert.equal(s.efficiency.points.length, 1);
  assert.equal(s.drift.points.length, 1);
});
