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
const steady = (c, a, b, hr) => { let r; for (let t = a; t < b; t++) r = c.update({ t, hr, hrT: t, cadence: 80 }); return r; };
const bar = (o = {}) => new StepController({ ...METHODS.res16, target: 140, ceiling: 200, lo: 120, hi: 150, ...o });
test('a level set by hand holds through bars of the same height, until the goal changes', () => {
  const c = bar(); steady(c, 0, 60, 135); c.adopt(1);
  for (let k = 0; k < 4; k++) { c.moveTo(140); assert.equal(steady(c, 60 + k * 105, 165 + k * 105, 115).output, 1); }
  c.moveTo(150); assert.ok(steady(c, 480, 560, 115).output > 1);
});
test('a level set by hand is still eased at max, and the safety limit wins', () => {
  const c = bar(); steady(c, 0, 60, 135); c.adopt(9); assert.ok(steady(c, 60, 400, 149).output < 9);
  const d = bar({ ceiling: 160 }); steady(d, 0, 60, 135); d.adopt(9); assert.deepEqual(steady(d, 60, 90, 170), { output: 1, state: 'too-high' });
});
test('a level set by hand holds in the warm-up, and the rider can end the warm-up', () => {
  const c = bar({ warmup: true }); steady(c, 0, 30, 90); c.adopt(2); assert.equal(steady(c, 30, 300, 95).output, 2); assert.ok(c.warming);
  c.begin(); assert.equal(steady(c, 300, 330, 95).output, 2); assert.equal(c.warming, false);
  const d = bar({ warmup: true }); steady(d, 0, 30, 90); d.begin(); assert.ok(steady(d, 30, 90, 100).output >= 1); assert.equal(d.warming, false);
});
test('frozen cadence means stuck; real pedalling does not', () => {
  const s = new StuckConsole(); for (let t = 0; t < 29; t++) assert.equal(s.report(78, t), false); s.report(78, 29); assert.equal(s.report(78, 30), true); assert.equal(s.report(78.5, 31), false);
  for (let t = 40; t < 200; t++) assert.equal(s.report(t % 14 ? 80 : 80.5, t), false);
  for (let t = 200; t < 300; t++) assert.equal(s.report(0, t), false); // standing still is not stuck
});

// The whole ride as the app runs it: warm-up, program clock, cooldown.
function full({ id = 'P7', lo = 135, hi = 153, secs = 1680, cool = 127, gain = 0.9, base = 64, seed = 1, level = 3 } = {}) {
  let s = seed * 7919 + 1; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647), gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(6.2832 * rnd());
  const c = new StepController({ ...METHODS.res16, start: level, target: lo, ceiling: 200, lo, hi, warmup: true }), queue = Array(20).fill(0), log = []; let hr = 88, x = 0, out = 0, key, clock = 0, end = null;
  for (let t = 0; t < 5000 && (end === null || t < end + 600); t++) {
    const q = planAt(id, clock, secs, lo, hi), p = q.done ? { ...q, bpm: cool } : q, k = q.done ? 'done' : q.bar;
    c.range(q.done ? cool - 10 : lo, q.done ? cool + 5 : hi); c.ended = q.done; if (q.done) end ??= t;
    if (k !== key) { key = k; c.moveTo(p.bpm); }
    queue.push(out ? 44 + 16.2 * out : 0); hr += (base + gain * queue.shift() + (3 * t) / 600 - hr) / 55; x = x * 0.95 + gauss() * 0.78;
    const r = c.update({ t, hr: Math.round(hr + x), hrT: t, cadence: 80 }); out = r.output; if (!c.warming) clock++;
    log.push({ t, hr: hr + x, out, state: r.state, clock, warming: c.warming, done: !!q.done, bpm: p.bpm });
  }
  return log;
}
test('warm-up holds the start level, and the clock waits for the first bar', () => {
  for (let seed = 1; seed <= 10; seed++) {
    const log = full({ seed }), i = log.findIndex((r) => !r.warming); assert.ok(i > 60 && i < 300, `warm-up ${i} s`);
    assert.ok(log.slice(5, i).every((r) => r.out === 3 && r.clock === 0)); assert.ok(log[i].hr > 128);
  }
});
test('a warm-up that is too easy gets harder, and never lasts forever', () => {
  const weak = full({ gain: 0.6, base: 70 }), i = weak.findIndex((r) => !r.warming); assert.ok(i > 0 && i < 600); assert.ok(weak[i].out > 3);
  const never = full({ gain: 0.1, base: 60 }); assert.ok(never.findIndex((r) => !r.warming) <= 610);
});
test('cooldown settles near its target and stays easy', () => {
  for (let seed = 1; seed <= 10; seed++) {
    const cd = full({ seed }).filter((r) => r.done), last = cd.slice(-240), mean = last.reduce((a, r) => a + r.hr, 0) / 240;
    assert.ok(Math.abs(mean - 127) < 10, `cooldown ${mean}`); assert.ok(last.every((r) => r.out <= 2));
  }
});
test('a higher bar does not start easier than the one before', () => {
  let wrong = 0, n = 0;
  for (let seed = 1; seed <= 20; seed++) { const log = full({ id: 'P13', seed }).filter((r) => !r.warming && !r.done); for (let i = 20; i < log.length; i++) if (log[i - 1].bpm < log[i].bpm && log[i + 15]) { n++; wrong += log[i + 15].out < log[i - 1].out; } }
  assert.ok(wrong / n < 0.1, `${wrong} of ${n}`); console.log(`  easier at a higher bar: ${wrong} of ${n}`);
});
if (process.env.SPREAD) for (const [n, o] of Object.entries({ P7: {}, P12: { id: 'P12' }, P3: { id: 'P3' }, P6: { id: 'P6' } })) {
  const a = Array.from({ length: 40 }, (_, i) => { const l = full({ ...o, seed: i + 1 }), p = l.filter((r) => !r.warming && !r.done); return [l.findIndex((r) => !r.warming), Math.max(...p.map((r) => r.hr)) - 153, p.filter((r) => r.hr > 156).length, changes(p), p.filter((r) => r.hr < 130).length]; });
  console.log(n, ['warm-up s', 'peak over max', 's >max+3', 'changes', 's <min-5'].map((x, j) => { const v = a.map((r) => r[j]).sort((p, q) => p - q); return `${x}: ${v[20].toFixed(0)} (worst ${v[39].toFixed(0)})`; }).join(' | '), full({ ...o }).filter((r, i) => i % 105 === 60).map((r) => r.out).join(''));
}
