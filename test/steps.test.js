import test from 'node:test';
import assert from 'node:assert/strict';
import { StepController } from '../steps.js';
import { StuckConsole } from '../sync.js';
import { planAt } from '../programs.js';
import { METHODS } from '../protocol.js';

// A rider and bike fitted to a recorded ride on an ET 6, with heart rate wandering as it did there.
function ride({ id = 'P7', lo = 126, hi = 150, secs = 1760, ceiling = 200, gain = 0.87, base = 63, seed = 1, extra = () => 0, cadence = () => 80, stuck = () => false } = {}) {
  let s = seed * 7919 + 1; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647), gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(6.2832 * rnd());
  const c = new StepController({ ...METHODS.res16, target: lo, ceiling, lo, hi }), queue = Array(20).fill(0), log = []; let hr = 90, x = 0, out = 0, key;
  for (let t = 0; t < secs; t++) {
    const p = planAt(id, t, secs, lo, hi); if (p.bar !== key) { key = p.bar; c.moveTo(p.bpm); }
    queue.push(out ? 44 + 16.2 * out : 0); hr += (base + gain * queue.shift() + (4.9 * t) / 600 + extra(t) - hr) / 55; x = x * 0.95 + gauss() * 0.78;
    const r = c.update({ t, hr: Math.round(hr + x), hrT: t, cadence: cadence(t), stuck: stuck(t) }); out = r.output; log.push({ t, hr: hr + x, out, state: r.state });
  }
  return log;
}
const changes = (log) => log.filter((r, i) => i && r.out !== log[i - 1].out).length;

test('steady effort: few changes, and heart rate stays in the range', () => {
  for (const o of [{}, { gain: 0.6, base: 90 }, { gain: 1.2, base: 35 }]) for (let seed = 1; seed <= 10; seed++) {
    const log = ride({ ...o, seed }).slice(300);
    assert.ok(changes(log) <= 8, `${changes(log)} changes`); assert.ok(log.filter((r) => r.hr > 153).length < 110); assert.ok(Math.max(...log.map((r) => r.hr)) < 162);
  }
});
test('eases off within a bar when heart rate climbs above max', () => {
  const log = ride({ id: 'P6', extra: (t) => (t > 700 ? 15 : 0) }), after = log.slice(700, 1000);
  assert.ok(after.some((r) => r.state === 'guard-high')); assert.ok(after.at(-1).out < log[699].out);
});
test('safety limit goes to the easiest level at once', () => {
  const log = ride({ ceiling: 160, extra: (t) => (t > 600 ? 60 : 0) }), i = log.findIndex((r) => r.state === 'too-high');
  assert.ok(i > 600); assert.equal(log[i].out, 1);
});
test('a pause is easy, and the ride goes on afterwards', () => {
  const log = ride({ cadence: (t) => (t > 800 && t < 860 ? 0 : 80) }); assert.equal(log[830].state, 'not-pedalling'); assert.ok(log[830].out <= 4); assert.ok(log.at(-300).out > 1);
});
test('a stuck console gets the easiest level, then a gentle restart', () => {
  const log = ride({ stuck: (t) => t > 600 && t < 700 }); assert.ok(log.slice(602, 699).every((r) => r.out === 1 && r.state === 'stuck')); assert.ok(log.slice(700, 740).every((r) => r.out <= 4));
});
test('a level set on the bike holds until the next bar', () => {
  const c = new StepController({ ...METHODS.res16, target: 140, ceiling: 200, lo: 120, hi: 150 }); let r; const go = (a, b) => { for (let t = a; t < b; t++) r = c.update({ t, hr: 135, hrT: t, cadence: 80 }); };
  go(0, 60); const before = r.output; c.adopt(before - 1); go(60, 90); assert.equal(r.output, before - 1); c.moveTo(150); go(90, 120); assert.ok(r.output >= before - 1);
});
test('frozen cadence means stuck; real pedalling does not', () => {
  const s = new StuckConsole(); for (let t = 0; t < 29; t++) assert.equal(s.report(78, t), false); s.report(78, 29); assert.equal(s.report(78, 30), true); assert.equal(s.report(78.5, 31), false);
  for (let t = 40; t < 200; t++) assert.equal(s.report(t % 14 ? 80 : 80.5, t), false);
  for (let t = 200; t < 300; t++) assert.equal(s.report(0, t), false); // standing still is not stuck
});
