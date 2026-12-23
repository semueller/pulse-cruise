// Bluetooth FTMS (Fitness Machine Service) encoding and decoding. No browser APIs in here.

export const hex = (v) => {
  const u = v instanceof DataView ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : v;
  return [...u].map((b) => b.toString(16).padStart(2, '0')).join(' ');
};

// Reads optional fields in order; stops cleanly if the bike sends a short packet.
function reader(dv, pos) {
  const take = (n, fn) => {
    if (pos + n > dv.byteLength) { pos = Infinity; return undefined; }
    const v = fn(pos); pos += n; return v;
  };
  return {
    u8: () => take(1, (p) => dv.getUint8(p)),
    u16: () => take(2, (p) => dv.getUint16(p, true)),
    u24: () => take(3, (p) => dv.getUint16(p, true) | (dv.getUint8(p + 2) << 16)),
    s16: () => take(2, (p) => dv.getInt16(p, true)),
    skip: (n) => take(n, () => 0),
  };
}

const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const scale = (v, k) => (v === undefined ? undefined : v * k);

export function parseIndoorBikeData(dv) {
  if (dv.byteLength < 2) return {};
  const f = dv.getUint16(0, true), r = reader(dv, 2), o = {}, has = (b) => f & (1 << b);
  if (!has(0)) o.speed = scale(r.u16(), 0.01); // bit 0 is "more data": 0 means speed is present
  if (has(1)) r.skip(2);
  if (has(2)) o.cadence = scale(r.u16(), 0.5);
  if (has(3)) r.skip(2);
  if (has(4)) o.distance = r.u24();
  if (has(5)) o.resistance = r.s16();
  if (has(6)) o.power = r.s16();
  if (has(7)) r.skip(2);
  if (has(8)) r.skip(5);
  if (has(9)) o.hr = r.u8();
  return compact(o);
}

// The manual files the ET 6 under "Crosstrainer" in Kinomap, so accept that data format too.
export function parseCrossTrainerData(dv) {
  if (dv.byteLength < 3) return {};
  const f = dv.getUint16(0, true) | (dv.getUint8(2) << 16), r = reader(dv, 3), o = {}, has = (b) => f & (1 << b);
  if (!has(0)) o.speed = scale(r.u16(), 0.01);
  if (has(1)) r.skip(2);
  if (has(2)) o.distance = r.u24();
  if (has(3)) { o.cadence = r.u16(); r.skip(2); }
  if (has(4)) r.skip(2);
  if (has(5)) r.skip(4);
  if (has(6)) r.skip(4);
  if (has(7)) o.resistance = r.s16();
  if (has(8)) o.power = r.s16();
  if (has(9)) r.skip(2);
  if (has(10)) r.skip(5);
  if (has(11)) o.hr = r.u8();
  return compact(o);
}

export function parseHeartRate(dv) {
  if (dv.byteLength < 2) return undefined;
  if (dv.getUint8(0) & 1) return dv.byteLength >= 3 ? dv.getUint16(1, true) : undefined;
  return dv.getUint8(1);
}

// Training status: 1 is idle, 15 is after the workout, 2-13 are kinds of running workout.
export function parseTraining(dv) {
  const s = dv.byteLength > 1 ? dv.getUint8(1) : 0;
  return s === 1 || s === 15 ? 'stop' : s >= 2 && s <= 13 ? 'start' : null;
}

// Machine status: some bikes announce console changes here. Returns the new target, if it is one.
export function parseStatus(dv) {
  const op = dv.byteLength ? dv.getUint8(0) : 0;
  if (op === 2 || op === 3) return { kind: 'stop' };
  if (op === 4) return { kind: 'start' };
  if (op === 7 && dv.byteLength >= 2) return { kind: 'level', raw: dv.byteLength >= 3 ? dv.getInt16(1, true) : dv.getUint8(1) };
  if (op === 8 && dv.byteLength >= 3) return { kind: 'W', raw: dv.getInt16(1, true) };
  return null;
}

export const plausibleHr = (hr) => Number.isFinite(hr) && hr >= 35 && hr <= 230;

// Ways a bike may accept effort commands. `watts` is roughly how many watts one unit is worth
// (16 per level on top of `idle`: read from an ET 6 at about 80 rpm).
export const METHODS = {
  power: { name: 'Target power', unit: 'W', step: 5, watts: 1, min: 25, max: 150, start: 50, bit: 3, test: [40, 110],
    encode: (v) => [0x05, v & 255, (v >> 8) & 255] },
  res16: { name: 'Resistance level (format A)', unit: 'level', step: 1, watts: 16, idle: 44, min: 1, max: 16, start: 3, bit: 2, test: [2, 12],
    encode: (v) => [0x04, (v * 10) & 255, ((v * 10) >> 8) & 255] },
  res8: { name: 'Resistance level (format B)', unit: 'level', step: 1, watts: 16, idle: 44, min: 1, max: 16, start: 3, bit: 2, test: [2, 12],
    encode: (v) => [0x04, v & 255] },
  res8x10: { name: 'Resistance level (format C)', unit: 'level', step: 1, watts: 16, idle: 44, min: 1, max: 16, start: 3, bit: 2, test: [2, 12],
    encode: (v) => [0x04, Math.min(255, v * 10)] },
  grade: { name: 'Simulated hill', unit: '%', step: 0.5, watts: 18, min: 0, max: 8, start: 1, bit: 13, test: [0, 6],
    // wind 0, grade in 0.01 %, rolling resistance 0.0040, drag 0.51 kg/m
    encode: (v) => { const g = Math.round(v * 100); return [0x11, 0, 0, g & 255, (g >> 8) & 255, 40, 51]; } },
};

// Methods the bike advertises first, the rest afterwards: cheap consoles often advertise wrongly.
export function methodOrder(targetFlags) {
  const ids = Object.keys(METHODS);
  if (targetFlags === undefined) return ids;
  const yes = (id) => (targetFlags >>> METHODS[id].bit) & 1;
  return [...ids.filter(yes), ...ids.filter((id) => !yes(id))];
}

export const RESULT = { 1: 'ok', 2: 'not supported', 3: 'invalid value', 4: 'failed', 5: 'control not permitted' };
