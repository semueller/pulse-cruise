// Web Bluetooth connections to the bike and, optionally, straight to the watch.
import { METHODS, RESULT, hex, parseIndoorBikeData, parseCrossTrainerData, parseHeartRate, parseStatus, parseTraining, plausibleHr } from './protocol.js';

const u16 = (n) => `0000${n.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb`;
const FTMS = u16(0x1826), HR = u16(0x180d), INFO = u16(0x180a);
// Services some exercise consoles use instead of the standard. Browsers only reveal services
// named in advance; these are listed so that Diagnostics can show what the bike really speaks.
const OTHER = [0x1816, 0x1818, 0xfff0, 0xffe0, 0xffe5, 0xffb0, 0xff00, 0xfe00, 0xfee7, 0xae00].map(u16).concat([
  '49535343-fe7d-4ae5-8fa9-9fafd205e455', // iConsole and similar serial bridges
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e', // Nordic serial bridge
]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (uuid) => (uuid.endsWith('-0000-1000-8000-00805f9b34fb') ? uuid.slice(4, 8) : uuid);
const timeout = (p, ms, what) => {
  let id;
  return Promise.race([p, new Promise((_, no) => { id = setTimeout(() => no(new Error(`${what} timed out`)), ms); })]).finally(() => clearTimeout(id));
};

class Link {
  constructor({ log = () => {}, onStatus = () => {} } = {}) { this.log = log; this.onStatus = onStatus; this.wanted = false; this.ops = Promise.resolve(); }
  // Browsers reject overlapping Bluetooth operations, so run them one at a time.
  op(fn) { const p = this.ops.then(fn); this.ops = p.catch(() => {}); return p; }

  async open(device) {
    this.device = device; this.wanted = true;
    device.addEventListener('gattserverdisconnected', () => { if (this.wanted) this.reconnect(); });
    try { await this.attach(); } catch (e) { this.close(); throw e; }
    this.onStatus('connected');
  }
  async attach() {
    this.server = await timeout(this.device.gatt.connect(), 15000, 'Connecting');
    await this.setup();
  }
  async reconnect() {
    if (this.reconnecting) return;
    this.reconnecting = true; this.onStatus('reconnecting'); this.log('connection lost');
    for (let n = 0; this.wanted; n++) {
      await sleep(Math.min(1000 * 2 ** n, 10000));
      if (!this.wanted) break;
      try { await this.attach(); this.log('reconnected'); this.onStatus('connected'); break; } catch (e) { this.log(`reconnect: ${e.message}`); }
    }
    this.reconnecting = false;
  }
  close() { this.wanted = false; if (this.device?.gatt.connected) this.device.gatt.disconnect(); this.onStatus('off'); }
  async listen(ch, fn) {
    ch.addEventListener('characteristicvaluechanged', (e) => fn(e.target.value));
    await this.op(() => ch.startNotifications());
  }
}

export class Bike extends Link {
  constructor(opts = {}) { super(opts); this.passive = !!opts.passive; this.onData = opts.onData ?? (() => {}); this.onTarget = opts.onTarget ?? (() => {}); this.onRun = opts.onRun ?? (() => {}); this.own = {}; this.seen = {}; }
  // The advertised name is not documented. By default list only devices that announce a service
  // used by exercise equipment (or a known console name); `all` lists everything nearby.
  async connect(all = false) {
    const filters = [FTMS, ...OTHER].map((s) => ({ services: [s] }))
      .concat(['FS-', 'iConsole', 'i-Console', 'ICONSOLE', 'I-CONSOLE', 'Christopeit', 'CHRISTOPEIT', 'ET6', 'ET 6', 'ET-6'].map((namePrefix) => ({ namePrefix })));
    await this.open(await navigator.bluetooth.requestDevice({ ...(all ? { acceptAllDevices: true } : { filters }), optionalServices: [FTMS, HR, INFO, ...OTHER] }));
  }
  get name() { return this.device?.name || 'Bike'; }

  async setup() {
    this.cp = null; this.pending = null; this.targetFlags = undefined; this.ranges = {}; this.log(`device "${this.name}"`);
    const services = await this.op(() => timeout(this.server.getPrimaryServices(), 15000, 'Reading services'));
    for (const s of services) {
      let chars = [];
      try { chars = await this.op(() => s.getCharacteristics()); } catch (e) { this.log(`${short(s.uuid)}: ${e.message}`); }
      for (const c of chars) {
        const p = c.properties, id = short(c.uuid);
        this.log(`${short(s.uuid)}/${id} ${['read', 'write', 'writeWithoutResponse', 'notify', 'indicate'].filter((k) => p[k]).join(',')}`);
        try { await this.handle(s.uuid, id, c); } catch (e) { this.log(`${id}: ${e.message}`); }
      }
    }
    this.standard = !!this.cp;
    if (this.cp && !this.passive) await this.takeControl();
  }

  async handle(service, id, c) {
    const p = c.properties;
    if (service === FTMS) {
      if (id === '2acc') {
        const v = await this.op(() => c.readValue()); this.log(`features ${hex(v)}`);
        if (v.byteLength >= 8) this.targetFlags = v.getUint32(4, true);
      } else if (id === '2ad6' || id === '2ad8') {
        const v = await this.op(() => c.readValue()), k = id === '2ad6' ? 0.1 : 1; this.log(`range ${id} ${hex(v)}`);
        if (v.byteLength >= 4) {
          const r = { min: v.getInt16(0, true) * k, max: v.getInt16(2, true) * k };
          if (r.max > r.min) this.ranges[id === '2ad6' ? 'level' : 'W'] = r;
        }
      } else if (id === '2ad9') {
        await this.listen(c, (v) => this.answer(v)); this.cp = c;
      } else if (id === '2ad2' || id === '2ace') {
        await this.listen(c, (v) => { this.sample(id, v); this.onData((id === '2ad2' ? parseIndoorBikeData : parseCrossTrainerData)(v)); });
      } else if (id === '2ada') {
        await this.listen(c, (v) => { this.log(`<- 2ada ${hex(v)}`); const s = parseStatus(v); if (s?.kind === 'start' || s?.kind === 'stop') this.run(s.kind); else if (s) this.onTarget(s); });
      } else if (id === '2ad3') {
        let before = null;
        await this.listen(c, (v) => { const s = parseTraining(v); if (s !== before) this.log(`<- 2ad3 ${hex(v)}`); if (s && before && s !== before) this.run(s); if (s) before = s; });
      } else if (p.notify || p.indicate) await this.listen(c, (v) => this.sample(id, v));
    } else if (id === '2a37') {
      await this.listen(c, (v) => { this.sample(id, v); const hr = parseHeartRate(v); if (plausibleHr(hr)) this.onData({ hr }); });
    } else if (service === INFO) {
      // Maker, model and versions only; the serial number is deliberately not read.
      if (['2a24', '2a26', '2a27', '2a28', '2a29'].includes(id) && p.read) {
        this.log(`info ${id} "${new TextDecoder().decode(await this.op(() => c.readValue())).replace(/\0/g, '')}"`);
      }
    } else if (p.notify || p.indicate) await this.listen(c, (v) => this.sample(id, v));
  }

  // Log the first few packets of each kind, then one every 30 s.
  sample(id, v) {
    const s = (this.seen[id] ??= { n: 0, t: 0 }), now = Date.now();
    if (s.n++ < 5 || now - s.t > 30000) { s.t = now; this.log(`<- ${id} ${hex(v)}`); }
  }
  // A start or stop on the console. The echo of our own command is not passed
  // on, but the opposite of it is: that can only be the rider.
  run(kind) {
    if (Date.now() - (this.own[kind] ?? -Infinity) < 3000) return;
    this.log(`console: ${kind}`); this.onRun(kind);
  }
  answer(v) {
    this.log(`<- 2ad9 ${hex(v)}`);
    if (v.byteLength >= 3 && v.getUint8(0) === 0x80 && this.pending?.op === v.getUint8(1)) this.pending.done(v.getUint8(2));
  }

  // Sends one control command and returns the bike's verdict ('ok', 'not supported', ...).
  command(bytes) {
    return this.op(async () => {
      if (!this.cp || !this.device.gatt.connected) throw new Error('Bike is not connected');
      if (bytes[0] === 0x07) this.own.start = Date.now();
      if (bytes[0] === 0x08) this.own.stop = Date.now();
      this.log(`-> 2ad9 ${hex(Uint8Array.from(bytes))}`);
      const reply = new Promise((done) => { this.pending = { op: bytes[0], done }; });
      const data = Uint8Array.from(bytes);
      await timeout(this.cp.writeValueWithResponse ? this.cp.writeValueWithResponse(data) : this.cp.writeValue(data), 4000, 'Sending');
      const code = await Promise.race([reply, sleep(1500)]);
      this.pending = null;
      return code === undefined ? 'no answer' : RESULT[code] ?? `code ${code}`;
    });
  }
  async takeControl() { const r = await this.command([0x00]); if (this.riding !== false) await this.command([0x07]); return r; }
  async start() {
    this.riding = true;
    const r = await this.command([0x07]);
    return r === 'control not permitted' ? this.takeControl() : r;
  }
  // Pause rather than stop where possible, so the console keeps its totals.
  async pause() {
    this.riding = false;
    const r = await this.command([0x08, 0x02]);
    return r === 'ok' || r === 'no answer' ? r : this.command([0x08, 0x01]);
  }
  async setEffort(method, value) {
    const bytes = METHODS[method].encode(value);
    let r = await this.command(bytes);
    if (r === 'control not permitted') { await this.takeControl(); r = await this.command(bytes); }
    return r;
  }
}

export class Watch extends Link {
  constructor(opts) { super(opts); this.onHr = opts.onHr; }
  async connect() {
    await this.open(await navigator.bluetooth.requestDevice({ filters: [{ services: [HR] }], optionalServices: [HR] }));
  }
  async setup() {
    const s = await this.op(() => this.server.getPrimaryService(HR));
    await this.listen(await this.op(() => s.getCharacteristic(u16(0x2a37))), (v) => { const hr = parseHeartRate(v); if (plausibleHr(hr)) this.onHr(hr); });
  }
}
