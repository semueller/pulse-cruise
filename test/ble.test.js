import test from 'node:test';
import assert from 'node:assert/strict';
import { Bike } from '../ble.js';

const full = (n) => `0000${n}-0000-1000-8000-00805f9b34fb`;
class Char extends EventTarget {
  constructor(id, props, value) { super(); this.uuid = full(id); this.properties = props; this.v = value; }
  async readValue() { return new DataView(Uint8Array.from(this.v).buffer); }
  async startNotifications() {}
  emit(...b) { this.value = new DataView(Uint8Array.from(b).buffer); this.dispatchEvent(new Event('characteristicvaluechanged')); }
}
function fake({ needControlAgain = false } = {}) {
  const writes = []; let deny = needControlAgain, busy = false;
  const cp = new Char('2ad9', { write: true, indicate: true });
  cp.writeValueWithResponse = async (d) => {
    assert.ok(!busy, 'overlapping writes'); busy = true; writes.push([...d]); await 0; busy = false;
    const code = d[0] === 5 && deny ? 5 : 1; if (d[0] === 5) deny = false;
    setTimeout(() => cp.emit(0x80, d[0], code), 5);
  };
  const data = new Char('2ad2', { notify: true });
  const chars = [new Char('2acc', { read: true }, [0, 0, 0, 0, 8, 0, 0, 0]), new Char('2ad8', { read: true }, [10, 0, 44, 1, 5, 0]), cp, data];
  const device = new EventTarget(); device.name = 'TEST';
  device.gatt = { connected: false, async connect() { this.connected = true; return { getPrimaryServices: async () => [{ uuid: full('1826'), getCharacteristics: async () => chars }] }; }, disconnect() { this.connected = false; } };
  Object.defineProperty(globalThis, 'navigator', { value: { bluetooth: { requestDevice: async () => device } }, configurable: true });
  return { writes, data, device };
}
test('connects, takes control, reads ranges and data, sends effort', async () => {
  const f = fake(), got = []; const b = new Bike({ onData: (d) => got.push(d) });
  await b.connect();
  assert.ok(b.standard); assert.equal(b.targetFlags, 8); assert.deepEqual(b.ranges.W, { min: 10, max: 300 });
  assert.deepEqual(await Promise.all([b.setEffort('power', 100), b.setEffort('power', 105)]), ['ok', 'ok']);
  assert.deepEqual(f.writes, [[0], [7], [5, 100, 0], [5, 105, 0]]);
  f.data.emit(0x44, 0, 0xC4, 9, 120, 0, 90, 0); assert.deepEqual(got, [{ speed: 25, cadence: 60, power: 90 }]);
  b.close();
});
test('asks for control again when the bike withdraws it', async () => {
  const f = fake({ needControlAgain: true }); const b = new Bike({}); await b.connect();
  assert.equal(await b.setEffort('power', 80), 'ok');
  assert.deepEqual(f.writes, [[0], [7], [5, 80, 0], [0], [7], [5, 80, 0]]); b.close();
});
test('reconnects by itself and takes control again', async () => {
  const f = fake(), st = []; const b = new Bike({ onStatus: (s) => st.push(s) }); await b.connect();
  f.device.gatt.connected = false; f.device.dispatchEvent(new Event('gattserverdisconnected'));
  await new Promise((r) => setTimeout(r, 1300));
  assert.deepEqual(st, ['connected', 'reconnecting', 'connected']); assert.equal(f.writes.length, 4); b.close();
});
test('passive mode listens to bike data without taking control, even across reconnects', async () => {
  const f = fake(), got = []; const b = new Bike({ passive: true, onData: (d) => got.push(d) });
  await b.connect();
  assert.equal(f.writes.length, 0);
  f.data.emit(0x64, 0x02, 0xC4, 0x09, 0xA0, 0x00, 0x03, 0x00, 0x5A, 0x00, 0x8A);
  assert.deepEqual(got, [{ speed: 25, cadence: 80, resistance: 3, power: 90, hr: 138 }]);
  f.device.gatt.connected = false; f.device.dispatchEvent(new Event('gattserverdisconnected'));
  await new Promise((r) => setTimeout(r, 1300));
  assert.equal(f.writes.length, 0);
  b.close();
});
