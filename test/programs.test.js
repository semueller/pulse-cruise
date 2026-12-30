import test from 'node:test';
import assert from 'node:assert/strict';
import { PROGRAMS, planAt, barBpm, nextChange } from '../programs.js';
import { StepController } from '../steps.js';
import { Rider } from '../simulator.js';
import { METHODS } from '../protocol.js';
const rng = (s) => () => ((s = (s * 16807) % 2147483647) / 2147483647);

test('12 programs of 16 bars, 1 to 5 high', () => {
  assert.equal(Object.keys(PROGRAMS).length, 12);
  for (const [k, b] of Object.entries(PROGRAMS)) { assert.equal(b.length, 16, k); assert.ok(b.every((x) => x >= 1 && x <= 5), k); }
  assert.equal(Math.max(...PROGRAMS.P3), 3);
});
test('bars map to heart rates and times', () => {
  assert.deepEqual([1, 3, 5].map((b) => barBpm('P2', b, 105, 135)), [105, 120, 135]);
  assert.deepEqual([1, 2, 3].map((b) => barBpm('P3', b, 130, 150)), [130, 140, 150]); // only 3 heights
  assert.deepEqual(planAt('P12', 0, 1920, 105, 135), { done: false, bpm: 105, bar: 1, of: 16, cycle: 1, left: 120 });
  assert.equal(planAt('P12', 120, 1920, 105, 135).bpm, 135);
  assert.deepEqual(planAt('P5', 1920, 1920, 105, 135), { done: true, bpm: 105 });
});
test('every program spans the whole range', () => {
  for (const id of Object.keys(PROGRAMS)) { const b = PROGRAMS[id].map((_, i) => planAt(id, i * 100, 1600, 130, 150).bpm); assert.deepEqual([Math.min(...b), Math.max(...b)], [130, 150], id); }
});
test('cycles repeat the shape', () => {
  assert.deepEqual(planAt('P2', 1920 + 1919, 1920, 105, 135, 2), { done: false, bpm: 135, bar: 16, of: 16, cycle: 2, left: 1 });
  assert.equal(planAt('P2', 1920, 1920, 105, 135, 2).bpm, 105); assert.equal(planAt('P2', 3840, 1920, 105, 135, 2).done, true);
});
const riders = { fit: { rest: 60, gain: 0.35, tau: 35 }, average: {}, unfit: { rest: 80, gain: 0.7, tau: 60 }, laggy: { gain: 0.5, tau: 70, delay: 25 }, noisy: { noise: 3 } };
for (const [name, cfg] of Object.entries(riders)) test(`${name} rider follows every program`, () => {
  const line = [];
  for (const id of Object.keys(PROGRAMS)) for (const m of ['power', 'res16']) {
    const at = (t) => planAt(id, t, 1920, 105, 135), rider = new Rider({ ...cfg, rand: rng(11) });
    const c = new StepController({ ...METHODS[m], max: m === 'power' ? 240 : 24, target: at(0).bpm, ceiling: 150, lo: 105, hi: 135 });
    let key, w = 0, peak = 0, off = [], tripped = false;
    for (let t = 0; t < 1920; t++) {
      const hr = rider.step(w), p = at(t); if (p.bar !== key) { key = p.bar; c.moveTo(p.bpm); }
      const o = c.update({ t, hr, hrT: t, cadence: 70 }); w = o.output * c.watts;
      peak = Math.max(peak, rider.hr); tripped ||= o.state === 'too-high';
      if (t > 600 && p.left < 40) off.push(Math.abs(rider.hr - p.bpm));
    }
    const mean = off.reduce((a, b) => a + b, 0) / off.length;
    if (m === 'res16') line.push(`${id} ${mean.toFixed(1)}/${peak.toFixed(0)}`);
    assert.ok(!tripped, `${id} ${m} hit the safety limit`); assert.ok(peak < 143, `${id} ${m} peak ${peak}`);
  }
  console.log(`  ${name} (error at end of bar / peak): ${line.join('  ')}`);
});
import { wattsOnTarget, toCsv, fromCsv } from '../history.js';
test('trend ignores short program bars but accepts a long plateau', () => {
  const rows = (id) => Array.from({ length: 384 }, (_, i) => { const t = (i + 1) * 5, b = planAt(id, t - 5, 1920, 105, 135).bpm; return [t, b, b, b - 20, 70, 5, t]; });
  assert.equal(wattsOnTarget(rows('P12')), null); assert.equal(wattsOnTarget(rows('P9')), null);
  assert.equal(wattsOnTarget(rows('P6')).target, 135);
  const c = rows('P6'), back = fromCsv(toCsv([{ id: 1e12, seconds: 1920, metres: 1920, power: 100, level: 5, program: 'P6' }], new Map([[1e12, { unit: 'level', rows: c }]])))[0];
  assert.equal(back.ride.program, 'P6'); assert.deepEqual(back.curve.rows, c);
});
test('exports from before programs still load', () => {
  const old = 'ride_start,elapsed_s,heart_rate_bpm,target_bpm,power_w,cadence_rpm,effort_set,distance_m,effort_unit\n2026-12-22T10:00:00.000Z,900,,,80,,4,5000,level\n';
  assert.equal(fromCsv(old)[0].ride.metres, 5000); assert.equal('program' in fromCsv(old)[0].ride, false);
});
test('next change of goal: merges equal bars, crosses cycles, ends in the cooldown', () => {
  const n = (t, cycles = 1) => nextChange('P3', t, 1600, 130, 150, cycles, 127); // 100 s per bar, 1112223333222111
  assert.deepEqual(n(0), { bpm: 140, left: 300, last: false }); assert.deepEqual(n(650), { bpm: 140, left: 350, last: false });
  assert.deepEqual(n(1350), { bpm: 127, left: 250, last: true }); assert.deepEqual(n(1350, 2), { bpm: 140, left: 550, last: false });
});
