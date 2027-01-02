import test from 'node:test';
import assert from 'node:assert/strict';
import { ConsoleSync, LevelReader } from '../sync.js';
import { CruiseController, RecordController } from '../controller.js';
import { METHODS, parseStatus } from '../protocol.js';

const feed = (s, raw, a, b) => { let hit = null; for (let t = a; t < b; t++) hit = s.report(raw, t) ?? hit; return hit; };
for (const k of [1, 10]) test(`console change is noticed (reports x${k})`, () => {
  const s = new ConsoleSync(); s.sent(4, 0);
  assert.equal(feed(s, 4 * k, 0, 10), null);
  assert.equal(feed(s, 3 * k, 10, 15), 3);
  assert.equal(feed(s, 3 * k, 15, 30), null);
  assert.equal(feed(s, 2 * k, 30, 35), 2);
});
test('a slow motor following our own command is not the rider', () => {
  const s = new ConsoleSync(); s.sent(2, 0); feed(s, 2, 0, 5); s.sent(8, 5);
  for (let i = 2; i <= 8; i++) assert.equal(feed(s, i, 5 + (i - 2) * 3, 5 + (i - 1) * 3), null);
});
test('a bike that never updates its level is ignored', () => {
  const s = new ConsoleSync(); s.sent(4, 0); feed(s, 4, 0, 5); s.sent(6, 5);
  assert.equal(feed(s, 4, 5, 100), null);
});
test('unrelated numbers are ignored', () => {
  const s = new ConsoleSync(); s.sent(4, 0);
  assert.equal(feed(s, 77, 0, 20), null); assert.equal(feed(s, 80, 20, 40), null);
});
test('status messages', () => {
  const dv = (...b) => new DataView(Uint8Array.from(b).buffer);
  assert.deepEqual(parseStatus(dv(7, 30, 0)), { kind: 'level', raw: 30 });
  assert.deepEqual(parseStatus(dv(7, 3)), { kind: 'level', raw: 3 });
  assert.deepEqual(parseStatus(dv(8, 100, 0)), { kind: 'W', raw: 100 });
  assert.equal(parseStatus(dv(9, 0)), null);
});
test('controller carries on from the rider\'s level without jumping back', () => {
  const c = new CruiseController({ ...METHODS.res16, target: 125, ceiling: 155 }); let r, t = 0;
  for (; t < 60; t++) r = c.update({ t, hr: 110, hrT: t, cadence: 70 });
  assert.ok(r.output >= 4); c.adopt(2);
  for (; t < 75; t++) { r = c.update({ t, hr: 122, hrT: t, cadence: 70 }); assert.ok(r.output <= 3, `jumped to ${r.output}`); }
});
test('rider cannot override the safety limit', () => {
  const c = new CruiseController({ ...METHODS.res16, target: 125, ceiling: 155 }); let r;
  for (let t = 0; t < 40; t++) { r = c.update({ t, hr: 165, hrT: t, cadence: 70 }); if (t === 30) c.adopt(10); }
  assert.deepEqual(r, { output: 1, state: 'too-high' });
});
test('a lost level command is noticed, a rider\'s press is not mistaken for one', () => {
  const s = new ConsoleSync(), run = (raw, a, b) => { for (let t = a; t < b; t++) s.report(raw, t); };
  run(2, 0, 5); s.sent(2, 5); run(2, 6, 12); assert.equal(s.lost(12), false); // settled at 2
  s.sent(1, 12); run(2, 13, 17); assert.equal(s.lost(17), false); run(2, 17, 19); assert.equal(s.lost(19), true); assert.equal(s.actual, 2);
  s.sent(1, 19); run(1, 21, 30); assert.equal(s.lost(30), false); assert.equal(s.settled, true);
  s.sent(3, 30); run(1, 31, 32); run(4, 32, 40); assert.equal(s.lost(40), false); // went somewhere else: the rider
});
test('LevelReader decodes 1x and 10x bike resistance reports without sent commands', () => {
  const status = new LevelReader({ max: 24, defaultScale: 10 });
  assert.equal(status.report(20), 2);
  assert.equal(status.report(30), 3);
  const data1x = new LevelReader({ max: 24, defaultScale: 1 });
  assert.equal(data1x.report(3), 3);
  assert.equal(data1x.report(10), 10);
  const data10x = new LevelReader({ max: 24, defaultScale: 1 });
  assert.equal(data10x.report(20, 10), 2); // hinted from 2ada status
  assert.equal(data10x.report(30), 3);     // > 24 locks 10x permanently
  assert.equal(data10x.report(20), 2);
});
test('RecordController tracks pedalling, level, missing HR, and safety limit passively', () => {
  const c = new RecordController({ ceiling: 180 });
  assert.equal(c.passive, true);
  assert.deepEqual(c.update({ t: 1, cadence: 80, level: 3 }), { output: 3, state: 'no-hr' });
  assert.deepEqual(c.update({ t: 2, hr: 135, hrT: 2, cadence: 80 }), { output: 3, state: 'recording' });
  assert.deepEqual(c.update({ t: 3, hr: 135, hrT: 3, cadence: 0 }), { output: 3, state: 'not-pedalling' });
  let r;
  for (let t = 4; t < 25; t++) r = c.update({ t, hr: 190, hrT: t, cadence: 80, level: 5 });
  assert.deepEqual(r, { output: 5, state: 'too-high' });
});
