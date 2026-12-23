import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Bike } from '../ble.js';
import { parseStatus, parseTraining, METHODS } from '../protocol.js';
import { CruiseController } from '../controller.js';
const dv = (...b) => new DataView(Uint8Array.from(b).buffer);
test('start and stop messages', () => {
  assert.equal(parseStatus(dv(2, 1)).kind, 'stop'); assert.equal(parseStatus(dv(2, 2)).kind, 'stop'); assert.equal(parseStatus(dv(4)).kind, 'start');
  assert.equal(parseTraining(dv(0, 1)), 'stop'); assert.equal(parseTraining(dv(0, 13)), 'start'); assert.equal(parseTraining(dv(0, 0)), null);
});
test('echo of our own command is ignored, a later press is not', () => {
  const got = [], b = new Bike({ onRun: (k) => got.push(k) });
  b.own.start = Date.now(); b.run('start'); assert.deepEqual(got, []);
  b.own.start -= 4000; b.run('start'); assert.deepEqual(got, ['start']);
});
test('start on the bike right after a stop in the app counts', () => {
  const got = [], b = new Bike({ onRun: (k) => got.push(k) });
  b.own.stop = Date.now(); b.run('stop'); b.run('start'); assert.deepEqual(got, ['start']);
});
test('taking control while stopped does not start the bike; pause falls back to stop', async () => {
  const b = new Bike({}), w = []; b.command = async (x) => { w.push(x); return x[0] === 8 && x[1] === 2 ? 'invalid value' : 'ok'; };
  await b.pause(); await b.takeControl(); assert.deepEqual(w, [[8, 2], [8, 1], [0]]);
});
test('continuing starts easier and ignores old readings', () => {
  const c = new CruiseController({ ...METHODS.power, target: 135, ceiling: 150 }); let r;
  for (let t = 0; t < 100; t++) r = c.update({ t, hr: 115, hrT: t, cadence: 70 });
  const before = r.output; c.resume(); r = c.update({ t: 400, hr: 90, hrT: 400, cadence: 70 });
  assert.ok(r.output < before && r.output > before * 0.7);
});

test('the version shown in the app matches the offline copy', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  assert.equal(read('app.js').match(/VERSION = (\d+)/)[1], read('sw.js').match(/pulse-cruise-(\d+)/)[1]);
});
