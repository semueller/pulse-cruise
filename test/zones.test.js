import test from 'node:test';
import assert from 'node:assert/strict';
import { thresholdZones, defaultZones, validZones, zoneOf, zoneText, zoneRange, zoneMiddle } from '../zones.js';
import { NAMES, PROGRAMS, planAt } from '../programs.js';
import { StepController } from '../steps.js';
import { Rider } from '../simulator.js';
import { METHODS } from '../protocol.js';
const z = defaultZones(200);
test('zones', () => {
  assert.deepEqual(z, [100, 120, 140, 160, 180, 200]);
  assert.deepEqual([99, 100, 139, 140, 179, 180, 210].map((b) => zoneOf(b, z)), [0, 1, 2, 3, 4, 5, 5]); assert.equal(zoneText(80, z), 'below zone 1');
  assert.deepEqual(zoneRange(1, 2, z), { min: 100, max: 139 }); assert.deepEqual(zoneRange(5, 2, z), { min: 120, max: 200 }); assert.equal(zoneMiddle(2, z), 130);
  assert.ok(validZones(z)); assert.ok(!validZones(null)); assert.ok(!validZones([100, 90, 140, 160, 180, 200])); assert.ok(!validZones([100, 120, 140, 160, 200, 200]));
});
test('threshold zones: zone 5 starts at the threshold', () => {
  const t = thresholdZones(175); assert.deepEqual(t, [114, 140, 156, 166, 175, 193]); assert.equal(zoneOf(174, t), 4); assert.equal(zoneOf(175, t), 5);
  for (const lt of [100, 209, 210]) assert.ok(validZones(thresholdZones(lt)), String(lt));
});
test('every program has a name', () => assert.deepEqual(Object.keys(NAMES), ['P1', ...Object.keys(PROGRAMS)]));
for (const [name, cfg] of Object.entries({ average: { rest: 65, gain: 0.55 }, unfit: { rest: 80, gain: 0.7, tau: 60 }, laggy: { rest: 65, gain: 0.6, tau: 70, delay: 25 } }))
  test(`zone 2 to 5 intervals stay under the limit, ${name}`, () => {
    let s = 5; const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647), at = (t) => planAt('P12', t, 1920, 120, 195).bpm;
    const r = new Rider({ ...cfg, rand }), c = new StepController({ ...METHODS.res16, max: 24, target: 120, ceiling: 200, lo: 120, hi: 195 }); let key, w = 0, peak = 0, tops = [];
    for (let t = 0; t < 1920; t++) { const hr = r.step(w); const k = Math.floor(t / 120); if (k !== key) { key = k; c.moveTo(at(t)); } w = c.update({ t, hr, hrT: t, cadence: 80 }).output * 16 + 44; peak = Math.max(peak, r.hr); if (t % 240 === 239) tops.push(Math.round(r.hr)); }
    console.log(`  ${name}: peak ${peak.toFixed(0)}, end of hard bars ${tops.join(' ')}`); assert.ok(peak < 200);
  });
