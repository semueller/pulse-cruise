// Heart rate cruise control. Works internally in watts and is called about once a second.
//
// Heart rate answers a change in effort only after 15-30 s and settles over minutes, so the
// controller moves slowly and acts on where heart rate is heading, not only on where it is.
const T = {
  kp: 1.2,         // W per bpm
  ki: 0.016,       // W per bpm per second
  pMax: 12,        // bpm of error the proportional part reacts to
  iMax: 25,        // bpm of error the integral part reacts to
  lookahead: 15,   // s
  slopeWindow: 15, // s
  up: 0.5,         // max W/s
  down: 1.5,
  hrStale: 10,     // s without a reading: hold
  hrLost: 20,      // s without a reading: ease off
  minCadence: 30,
};
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export class CruiseController {
  // min, max, start and step are in method units; watts converts one unit to watts.
  constructor({ target, ceiling, min, max, start, step, watts }) {
    Object.assign(this, { target, ceiling, min, max, start: clamp(start, min, max), step, watts });
    this.u = this.start * watts;  // effort now
    this.base = null;             // integral part; null = re-seed so that u does not jump
    this.out = this.start;
    this.filtered = null; this.hist = []; this.lastT = null;
    this.lastHrT = null; this.tripped = false; this.stopped = false; this.state = 'starting';
  }

  setTarget(target, ceiling) { this.target = target; this.ceiling = ceiling; }

  // The rider set the effort on the bike: carry on from there instead of overriding it.
  adopt(value) {
    const w = clamp(value, this.min, this.max) * this.watts;
    if (this.tripped || this.stopped) { this.resumeW = Math.min(this.resumeW, w); return; }
    this.u = w; this.out = w / this.watts; this.base = null;
  }

  // Continue after a break: a little easier, and forget readings from before it.
  resume() {
    this.u = Math.max(this.min * this.watts, Math.min(this.u, this.max * this.watts) * 0.8);
    this.base = this.filtered = this.lastT = this.lastHrT = null; this.hist = []; this.stopped = false;
  }

  // t: seconds. hr: latest reading. hrT: time of that reading. cadence: rpm or undefined.
  update({ t, hr, hrT, cadence, stuck }) {
    const dt = this.lastT === null ? 1 : clamp(t - this.lastT, 0, 5);
    this.lastT = t;
    const lo = this.min * this.watts, hi = this.max * this.watts, startW = this.start * this.watts;
    if (this.lastHrT === null) this.lastHrT = t; // start the "no signal" clock
    if (hrT !== undefined && hrT !== null && hrT > this.lastHrT - 1e-9 && hr) this.lastHrT = hrT;
    const age = t - this.lastHrT;
    const have = !!hr && age <= T.hrStale;

    if (have) {
      const a = 1 - Math.exp(-dt / 4);
      this.filtered = this.filtered === null ? hr : this.filtered + a * (hr - this.filtered);
      this.hist.push([t, this.filtered]);
      while (this.hist.length > 2 && this.hist[1][0] <= t - T.slopeWindow) this.hist.shift();
    } else { this.hist = []; this.base = null; }

    // Safety limit first: applies whatever else is going on.
    if (have && !this.tripped && this.filtered >= this.ceiling) { this.tripped = true; this.resumeW = this.u * 0.7; }
    if (this.tripped) {
      if (have && this.filtered <= this.target) { this.tripped = false; this.u = clamp(this.resumeW, lo, hi); this.base = null; }
      else return this.emit(lo, 'too-high', true);
    }

    // The console accepts levels but the brake does not move: ask for the easiest one, so that
    // nothing heavy is waiting when it comes back.
    if (stuck) { this.u = Math.min(this.u, startW); this.base = null; this.forget?.(); return this.emit(lo, 'stuck', true); }

    // Not pedalling: go easy, so restarting never means pushing against a heavy crank.
    if (cadence !== undefined && cadence < T.minCadence) {
      if (!this.stopped) { this.stopped = true; this.resumeW = this.u * 0.8; }
      this.base = null;
      return this.emit(Math.min(this.u, startW), 'not-pedalling', true);
    }
    if (this.stopped) { this.stopped = false; this.u = clamp(this.resumeW, lo, hi); }

    if (!have) {
      if (age > T.hrLost && this.u > startW) this.u = Math.max(startW, this.u - T.down * dt);
      return this.emit(this.u, age > T.hrLost ? 'no-hr' : 'waiting-hr');
    }

    return this.drive(t, dt, lo, hi);
  }

  // Everything is normal: decide the effort from heart rate.
  drive(t, dt, lo, hi) {
    const [t0, f0] = this.hist[0];
    const slope = t - t0 >= 5 ? (this.filtered - f0) / (t - t0) : 0;
    const pred = this.filtered + slope * T.lookahead;
    const e = this.target - pred;
    const p = T.kp * clamp(e, -T.pMax, T.pMax);
    if (this.base === null) this.base = this.u - p;
    const i = Math.abs(e) < 1 ? 0 : T.ki * clamp(e, -T.iMax, T.iMax) * dt;
    const want = this.base + p;
    // Only integrate while the effort can actually follow (no wind-up at the limits).
    if ((i > 0 && want < hi) || (i < 0 && want > lo)) this.base += i;
    this.u = clamp(this.u + clamp(this.base + p - this.u, -T.down * dt, T.up * dt), lo, hi);

    const gap = this.filtered - this.target;
    let state = Math.abs(gap) <= 3 ? 'on-target' : gap < 0 ? 'raising' : 'lowering';
    if (gap < -3 && this.u >= hi - 1e-6) state = 'at-max';
    if (gap > 3 && this.u <= lo + 1e-6) state = 'at-min';
    return this.emit(this.u, state);
  }

  // Quantise with hysteresis so the motor does not hunt between two levels.
  emit(w, state, now = false) {
    const v = w / this.watts;
    if (now || Math.abs(v - this.out) > this.step * 0.7 || v <= this.min || v >= this.max) {
      this.out = clamp(Math.round(v / this.step) * this.step, this.min, this.max);
    }
    this.state = state;
    return { output: this.out, state };
  }
}

// Passive ride recorder: tracks pedalling state and heart-rate safety ceiling without commanding the bike.
export class RecordController {
  constructor({ ceiling }) {
    this.ceiling = ceiling;
    this.passive = true;
    this.warming = false;
    this.out = null;
    this.filtered = null;
    this.lastT = null;
    this.lastHrT = null;
    this.state = 'recording';
  }

  setTarget(_target, ceiling) { this.ceiling = ceiling; }
  adopt(value) { if (value !== null && value !== undefined) this.out = value; }
  resume() { this.filtered = this.lastT = this.lastHrT = null; }

  update({ t, hr, hrT, cadence, level }) {
    const dt = this.lastT === null ? 1 : clamp(t - this.lastT, 0, 5);
    this.lastT = t;
    if (level !== undefined && level !== null) this.out = level;
    if (hrT !== undefined && hrT !== null && hr && (this.lastHrT === null || hrT > this.lastHrT - 1e-9)) this.lastHrT = hrT;
    const have = !!hr && this.lastHrT !== null && t - this.lastHrT <= T.hrStale;
    if (have) {
      const a = 1 - Math.exp(-dt / 4);
      this.filtered = this.filtered === null ? hr : this.filtered + a * (hr - this.filtered);
    }
    if (have && this.filtered >= this.ceiling) this.state = 'too-high';
    else if (cadence !== undefined && cadence < T.minCadence) this.state = 'not-pedalling';
    else this.state = have ? 'recording' : 'no-hr';
    return { output: this.out, state: this.state };
  }
}
