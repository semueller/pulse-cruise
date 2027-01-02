import test from 'node:test';
import assert from 'node:assert/strict';
import { Totals, describe, saveRide, pending, clockText } from '../totals.js';
import { parseIndoorBikeData } from '../protocol.js';
const near = (a, b, e) => assert.ok(Math.abs(a - b) <= e, `${a} vs ${b}`);
test('distance from speed, averages over time', () => {
  const x = new Totals(); for (let t = 0; t <= 3600; t++) x.bike({ speed: 25, power: t < 1800 ? 100 : 200 }, t);
  near(x.metres, 25000, 1); near(x.average('power'), 150, 0.1); assert.equal(x.average('level'), null);
});
test('the bike\'s own counter wins; resets and breaks are not counted', () => {
  const x = new Totals();
  for (let t = 0; t <= 100; t++) x.bike({ speed: 99, distance: 1000 + t * 7 }, t);
  x.bike({ distance: 0 }, 101); x.bike({ distance: 7 }, 102); assert.equal(x.metres, 707);
  x.resume(); x.bike({ distance: 300, speed: 30 }, 400); x.bike({ distance: 310, speed: 30 }, 401); assert.equal(x.metres, 717);
});
test('a counter stuck at zero falls back to speed', () => {
  const x = new Totals(); for (let t = 0; t <= 60; t++) x.bike({ speed: 36, distance: 0 }, t); near(x.metres, 600, 0.01);
});
test('numbers use the phone\'s decimal sign', () => {
  const r = { seconds: 1800, metres: 12345, power: 111.6, level: 5.25 };
  assert.deepEqual(describe(r, 'de-DE'), { km: '12,35', line: '30:00 · 24,7 km/h · 112 W · level 5,3', note: 'Average power 112 W, average resistance level 5,3' });
  assert.equal(describe(r, 'en-GB').km, '12.35');
  assert.equal(describe({ ...r, mode: 'record' }, 'en-GB').line, 'Recorded · 30:00 · 24.7 km/h · 112 W · level 5.3');
  assert.deepEqual(describe({ seconds: 90, metres: 0, power: null, level: null }, 'en'), { km: null, line: '1:30', note: '' });
});
test('rides: short ones dropped, continued ones replaced, entered ones leave the list', () => {
  let l = saveRide([], { id: 1, seconds: 30 }); assert.equal(l.length, 0);
  l = saveRide(l, { id: 1, seconds: 100, entered: false }); l = saveRide(l, { id: 1, seconds: 200, entered: false }); l = saveRide(l, { id: 2, seconds: 90, entered: true });
  assert.deepEqual(pending(l).map((r) => [r.id, r.seconds]), [[1, 200]]);
});
test('distance field is read', () => assert.deepEqual(parseIndoorBikeData(new DataView(Uint8Array.from([0x11, 0, 0x10, 0x27, 1]).buffer)), { distance: 75536 }));
test('time', () => { assert.equal(clockText(65), '1:05'); assert.equal(clockText(3725), '1:02:05'); });
