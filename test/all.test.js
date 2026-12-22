import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIndoorBikeData, parseCrossTrainerData, parseHeartRate, METHODS, methodOrder } from '../protocol.js';
import { CruiseController } from '../controller.js';
import { Rider } from '../simulator.js';

const dv = (...b) => new DataView(Uint8Array.from(b).buffer);
const rng = (s) => () => ((s = (s * 16807) % 2147483647) / 2147483647);

test('indoor bike data: speed, cadence, resistance, power, heart rate', () => {
  // flags: cadence(2) resistance(5) power(6) hr(9)
  assert.deepEqual(parseIndoorBikeData(dv(0x64, 0x02, 0xC4, 0x09, 0x78, 0x00, 0x08, 0x00, 0x7D, 0x00, 0x8C)),
    { speed: 25, cadence: 60, resistance: 8, power: 125, hr: 140 });
});
test('indoor bike data: skipped fields keep offsets right', () => {
  // no speed; avg speed, avg cadence, distance, avg power, energy, hr
  const f = 1 | 2 | 8 | 16 | 128 | 256 | 512;
  assert.deepEqual(parseIndoorBikeData(dv(f & 255, f >> 8, 1, 1, 2, 2, 3, 3, 3, 4, 4, 5, 5, 5, 5, 5, 133)), { distance: 0x030303, hr: 133 });
});
test('truncated packets do not throw or invent values', () => {
  assert.deepEqual(parseIndoorBikeData(dv(0x44, 0x02, 0xC4, 0x09, 0x78)), { speed: 25 });
  assert.deepEqual(parseIndoorBikeData(dv(1)), {});
});
test('cross trainer data', () => {
  const f = 8 | 128 | 256 | 2048;
  assert.deepEqual(parseCrossTrainerData(dv(f & 255, f >> 8, 0, 0xC4, 0x09, 60, 0, 0, 0, 5, 0, 100, 0, 120)),
    { speed: 25, cadence: 60, resistance: 5, power: 100, hr: 120 });
});
test('heart rate 8 and 16 bit', () => {
  assert.equal(parseHeartRate(dv(0, 142)), 142);
  assert.equal(parseHeartRate(dv(1, 142, 0)), 142);
});
test('command encoding', () => {
  assert.deepEqual(METHODS.power.encode(300), [5, 0x2C, 1]);
  assert.deepEqual(METHODS.res16.encode(24), [4, 240, 0]);
  assert.deepEqual(METHODS.res8.encode(24), [4, 24]);
  assert.deepEqual(METHODS.grade.encode(3), [0x11, 0, 0, 0x2C, 1, 40, 51]);
  assert.equal(methodOrder(1 << 13)[0], 'grade');
  assert.equal(methodOrder(1 << 13).length, 5);
});

const make = (m, o = {}) => new CruiseController({ ...METHODS[m], target: 135, ceiling: 150, ...o });
// Physical bike: turns the command into watts, with an error in the assumed watts per unit.
function ride(ctl, rider, secs, { real = ctl.watts } = {}) {
  let hr, log = [], w = 0;
  for (let t = 0; t < secs; t++) {
    hr = rider.step(w);
    const r = ctl.update({ t, hr, hrT: t, cadence: 70 });
    w = r.output * real;
    log.push({ t, hr: rider.hr, out: r.output, state: r.state });
  }
  return log;
}
const riders = {
  fit: { rest: 60, gain: 0.35, tau: 35 },
  average: {},
  unfit: { rest: 85, gain: 0.7, tau: 60 },
  laggy: { gain: 0.5, tau: 70, delay: 25 },
  noisy: { noise: 3 },
};
for (const [name, cfg] of Object.entries(riders)) for (const m of Object.keys(METHODS)) {
  test(`${name} rider settles on target using ${m}`, () => {
    const log = ride(make(m, { max: m === 'power' ? 260 : m === 'grade' ? 15 : 24 }), new Rider({ ...cfg, rand: rng(7) }), 2700);
    const peak = Math.max(...log.map((l) => l.hr));
    const late = log.slice(1200), off = late.map((l) => Math.abs(l.hr - 135));
    const mean = off.reduce((a, b) => a + b) / off.length;
    const reach = log.findIndex((l) => l.hr >= 132);
    const moves = late.filter((l, i) => i && l.out !== late[i - 1].out).length / (late.length / 60);
    console.log(`  ${name}/${m}: reach ${(reach / 60).toFixed(1)} min, peak ${peak.toFixed(1)}, mean error ${mean.toFixed(1)}, worst ${Math.max(...off).toFixed(1)}, ${moves.toFixed(1)} changes/min`);
    assert.ok(reach > 0 && reach < 1200, `reach ${reach}`);
    assert.ok(peak < 143, `overshoot ${peak}`);
    assert.ok(mean < 3, `mean error ${mean}`);
    assert.ok(Math.max(...off) < 7);
  });
}
test('still stable when a level is worth twice or half the assumed watts', () => {
  for (const real of [5, 20]) {
    const late = ride(make('res16', { max: 24 }), new Rider({ rest: 85, rand: rng(3) }), 2700, { real }).slice(1200);
    assert.ok(late.every((l) => Math.abs(l.hr - 135) < 9), `real ${real}`);
  }
});
test('safety limit drops to minimum at once and recovers later', () => {
  const c = make('power'); let r;
  for (let t = 0; t < 60; t++) r = c.update({ t, hr: 120, hrT: t, cadence: 70 });
  for (let t = 60; t < 80; t++) r = c.update({ t, hr: 165, hrT: t, cadence: 70 });
  assert.deepEqual(r, { output: 25, state: 'too-high' });
  for (let t = 80; t < 110; t++) r = c.update({ t, hr: 130, hrT: t, cadence: 70 });
  assert.notEqual(r.state, 'too-high');
});
test('lost heart rate: never raises, then eases to start level', () => {
  const c = make('power'); let r;
  for (let t = 0; t < 120; t++) r = c.update({ t, hr: 110, hrT: t, cadence: 70 });
  const before = r.output; assert.ok(before > 60);
  for (let t = 120; t < 220; t++) { r = c.update({ t, hr: 110, hrT: 119, cadence: 70 }); if (t > 130) assert.ok(r.output <= before + 5); }
  assert.deepEqual(r, { output: 50, state: 'no-hr' });
});
test('never any heart rate: stays at start level', () => {
  const c = make('power'); let r;
  for (let t = 0; t < 100; t++) r = c.update({ t, cadence: 70 });
  assert.deepEqual(r, { output: 50, state: 'no-hr' });
});
test('stopping pedalling releases load and does not wind up', () => {
  const c = make('power'); let r;
  for (let t = 0; t < 120; t++) r = c.update({ t, hr: 110, hrT: t, cadence: 70 });
  const before = r.output;
  for (let t = 120; t < 300; t++) r = c.update({ t, hr: 100, hrT: t, cadence: 0 });
  assert.deepEqual(r, { output: 50, state: 'not-pedalling' });
  r = c.update({ t: 300, hr: 95, hrT: 300, cadence: 70 });
  assert.ok(r.output <= before);
});
test('output always inside limits', () => {
  const log = ride(make('res16', { target: 180, ceiling: 195 }), new Rider({ rest: 60, gain: 0.35, rand: rng(5) }), 1500);
  assert.ok(log.every((l) => l.out >= 1 && l.out <= 16));
  assert.equal(log.at(-1).state, 'at-max');
});
