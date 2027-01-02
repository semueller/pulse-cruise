import test from 'node:test';
import assert from 'node:assert/strict';
import { wattsOnTarget, trends, toCsv, fromCsv } from '../history.js';
import { smooth, courseScale } from '../charts.js';
const rows = (secs, f) => Array.from({ length: secs / 5 }, (_, i) => { const t = (i + 1) * 5, r = { hr: 125, target: 125, w: 100, ...f(t) }; return [t, r.hr, r.target, r.w, 70, 5, t * 7]; });
test('warm-up and settling are left out', () => {
  const r = wattsOnTarget(rows(1200, (t) => (t < 400 ? { hr: 100, w: 60 } : t < 455 ? { w: 150 } : {})));
  assert.equal(r.watts, 100); assert.equal(r.target, 125);
});
test('too little time on target gives nothing', () => assert.equal(wattsOnTarget(rows(350, () => ({}))), null));
test('only the first 20 minutes on target count', () => {
  const r = wattsOnTarget(rows(5400, (t) => ({ w: t <= 1265 ? 100 : 50 }))); assert.equal(r.seconds, 1200); assert.ok(Math.abs(r.watts - 100) < 0.5);
});
test('stops, lost readings and target changes restart settling', () => {
  assert.equal(wattsOnTarget(rows(3000, (t) => (t % 60 === 0 ? { hr: null } : {}))), null);
  assert.equal(wattsOnTarget(rows(3000, (t) => ({ w: t % 60 === 0 ? 0 : 100 }))), null);
  const r = wattsOnTarget(rows(3000, (t) => (t <= 1000 ? { hr: 120, target: 120, w: 80 } : { w: 110 }))); assert.deepEqual([r.target, r.watts], [125, 110]);
});
test('trend groups near targets, oldest first', () => {
  const t = trends([{ id: 3, trend: { target: 126, watts: 9 } }, { id: 1, trend: { target: 124, watts: 8 } }, { id: 2, trend: { target: 140, watts: 7 } }, { id: 4, trend: null }, { id: 5 }]);
  assert.deepEqual([...t.keys()], [125, 140]); assert.deepEqual(t.get(125).map((p) => p.id), [1, 3]);
});
const id = Date.UTC(2026, 11, 22, 14, 33, 12, 345), c = rows(1500, (t) => (t === 50 ? { hr: null, w: null } : { w: 99.5 }));
const ride = { id, seconds: 1500, metres: 10500, power: 99.5, level: 5, trend: wattsOnTarget(c), entered: false }, old = { id: id - 1e9, seconds: 900.4, metres: 6000, power: 88, level: 3.5, entered: true };
test('CSV round trip keeps every value', () => {
  const back = fromCsv(toCsv([ride, old], new Map([[id, { unit: 'level', rows: c }]])));
  assert.deepEqual(back[1].curve.rows, c); assert.deepEqual(back[1].ride, { ...ride, entered: true });
  assert.equal(back[0].curve, null); assert.deepEqual(back[0].ride, { ...old, trend: null });
});
test('CSV saved again by a German Excel still loads', () => {
  const de = toCsv([ride], new Map([[id, { unit: 'level', rows: c }]])).split('\n').map((l) => l.split(',').map((x, i) => (i ? x.replace('.', ',') : x)).join(';')).join('\r\n');
  assert.deepEqual(fromCsv(`\uFEFF${de}`)[0].curve.rows, c);
});
test('other files are refused', () => { assert.throws(() => fromCsv('a,b\n1,2')); assert.throws(() => fromCsv('')); });
test('size of an hour', () => { const n = toCsv([ride], new Map([[id, { unit: 'level', rows: rows(3600, () => ({ hr: 125.4, w: 101.3 })) }]])).length; console.log(`  1 h = ${(n / 1024).toFixed(0)} KB`); assert.ok(n < 60000); });
test('how a ride felt survives export and import; unknown words do not', () => {
  const r = { id: 1e12, seconds: 900, metres: 5000, power: 80, level: 4 };
  assert.equal(fromCsv(toCsv([{ ...r, feel: 'hard' }], new Map()))[0].ride.feel, 'hard');
  for (const feel of ['x', 'toString', undefined]) assert.equal('feel' in fromCsv(toCsv([{ ...r, feel }], new Map()))[0].ride, false);
});
test('wattage ride survives CSV round trip without affecting HR trend', () => {
  const wr = Array.from({ length: 120 }, (_, i) => [(i + 1) * 5, 130, null, 115, 80, 5, (i + 1) * 35, 115]);
  const r = { id: 1.5e12, seconds: 600, metres: 4200, power: 115, level: 5, trend: null, entered: true, program: 'P12', mode: 'watts' };
  const back = fromCsv(toCsv([r], new Map([[r.id, { unit: 'level', rows: wr }]])))[0];
  assert.equal(back.ride.mode, 'watts');
  assert.equal(back.ride.trend, null);
  assert.deepEqual(back.curve.rows, wr);
});
test('recorded ride survives CSV round trip with mode=record and null targets', () => {
  const rr = Array.from({ length: 120 }, (_, i) => [(i + 1) * 5, 138, null, 92, 80, 3, (i + 1) * 35]);
  const r = { id: 1.6e12, seconds: 600, metres: 4200, power: 92, level: 3, trend: null, entered: true, mode: 'record', feel: 'right' };
  const csv = toCsv([r], new Map([[r.id, { unit: 'level', rows: rr }]]));
  assert.ok(csv.includes(',level,record,right,'));
  const back = fromCsv(csv)[0];
  assert.deepEqual(back.ride, r);
  assert.deepEqual(back.curve.rows, rr);
});
test('curve over the program: averaged, gaps kept, scale holds every reading', () => {
  const c = Array.from({ length: 30 }, (_, t) => [t, t % 2 ? 131 : 129]);
  assert.deepEqual(smooth(c, 10), [[9, 130], [19, 130], [29, 130]]); assert.deepEqual(smooth([[0, 130], [1, null], [2, null], [3, 140]], 10), [[0, 130], [1, null], [3, 140]]); assert.deepEqual(smooth([], 10), []);
  assert.deepEqual(courseScale(130, 150, []), { bottom: 124.4, top: 155.6 }); assert.equal(courseScale(130, 150, [[0, 170]]).top, 172);
});
