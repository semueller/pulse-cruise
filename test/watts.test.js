import test from 'node:test';
import assert from 'node:assert/strict';
import { WattController } from '../watts.js';
import { METHODS } from '../protocol.js';
import { planAt, nextChange } from '../programs.js';

test('WattController holds direct target watts on power-controlled bikes', () => {
  const c = new WattController({ ...METHODS.power, target: 115, ceiling: 185 });
  const r = c.update({ t: 1, hr: 125, hrT: 1, power: 110, cadence: 80 });
  assert.equal(r.output, 115);
  assert.equal(r.state, 'on-target');
  c.moveTo(140);
  assert.equal(c.update({ t: 2, hr: 135, hrT: 2, power: 115, cadence: 80 }).output, 140);
});

test('WattController estimates level and nudges from bike power on level bikes', () => {
  const c = new WattController({ ...METHODS.res16, target: 125, ceiling: 185 });
  // (125 - 44) / 16 = 5.06 -> level 5
  const r0 = c.update({ t: 0, hr: 120, hrT: 0, power: 120, cadence: 80 });
  assert.equal(r0.output, 5);
  // Suppose pedalling slower so reported power is only 95 W (30 W below 125 W target): nudges up after wait
  let r;
  for (let t = 1; t <= 15; t++) r = c.update({ t, hr: 125, hrT: t, power: 95, cadence: 65 });
  assert.ok(r.output > 5, `expected nudge up, got ${r.output}`);
});

test('WattController enforces HR safety ceiling even in watts mode', () => {
  const c = new WattController({ ...METHODS.res16, target: 160, ceiling: 170 });
  for (let t = 0; t < 20; t++) c.update({ t, hr: 145, hrT: t, power: 155, cadence: 80 });
  let r;
  for (let t = 20; t < 40; t++) r = c.update({ t, hr: 178, hrT: t, power: 155, cadence: 80 });
  assert.deepEqual(r, { output: 1, state: 'too-high' });
  // Recovers once HR drops at least 10 bpm below ceiling
  for (let t = 40; t < 70; t++) r = c.update({ t, hr: 155, hrT: t, power: 60, cadence: 80 });
  assert.notEqual(r.state, 'too-high');
  assert.ok(r.output > 1);
});

test('WattController supports timed warm-up, manual skip, and manual level hold', () => {
  const c = new WattController({ ...METHODS.res16, target: 140, ceiling: 190, warmup: true, warmSecs: 60 });
  let r = c.update({ t: 1, power: 90, cadence: 80 });
  assert.equal(r.state, 'warming'); assert.equal(r.output, 3);
  c.begin();
  r = c.update({ t: 2, power: 90, cadence: 80 });
  assert.equal(c.warming, false); assert.equal(r.output, 6); // (140 - 44)/16 = 6
  c.adopt(4);
  for (let t = 3; t < 30; t++) r = c.update({ t, power: 100, cadence: 80 });
  assert.equal(r.output, 4); assert.equal(c.held, true);
  c.moveTo(160);
  r = c.update({ t: 31, power: 100, cadence: 80 });
  assert.equal(c.held, false); assert.equal(r.output, 7);
});

test('WattController works safely without heart rate, and handles pause / stuck', () => {
  const c = new WattController({ ...METHODS.res16, target: 110, ceiling: 180 });
  assert.equal(c.update({ t: 1, power: 110, cadence: 80 }).output, 4);
  assert.deepEqual(c.update({ t: 2, power: 0, cadence: 0 }), { output: 3, state: 'not-pedalling' });
  assert.deepEqual(c.update({ t: 3, power: 110, cadence: 80, stuck: true }), { output: 1, state: 'stuck' });
});

test('programs map cleanly to 5 W steps for wattage training', () => {
  const p = planAt('P3', 600, 1600, 75, 145, 1, 5);
  assert.equal(p.bpm % 5, 0);
  assert.equal(p.bpm, 145);
  const n = nextChange('P12', 0, 1600, 80, 140, 1, 70, 5);
  assert.equal(n.bpm, 140);
});
