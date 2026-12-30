// Wattage training controller: holds target power in watts while enforcing the heart-rate safety limit.
// Works directly on power-controlled bikes, and estimates + gently nudges resistance on level/grade bikes.
// No browser APIs in here.
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const W = {
  hrStale: 10,
  minCadence: 30,
  nudgeWait: 8,   // s between closed-loop level nudges on non-power bikes
  warmSecs: 180,  // s of timed warm-up for wattage programs
  recoverDrop: 10, // bpm below safety limit before resuming after a trip
};

export class WattController {
  constructor({ target, ceiling, min, max, start, step, watts, idle = 0, unit = 'W', warmup = false, warmSecs = W.warmSecs }) {
    Object.assign(this, { target, ceiling, min, max, start: clamp(start, min, max), step, watts, idle, unit, warmSecs });
    this.out = this.start;
    this.filtered = null; this.pFilt = null;
    this.lastT = null; this.lastHrT = null;
    this.tripped = false; this.stopped = false; this.held = false;
    this.warming = !!warmup; this.warm = 0;
    this.pick = !this.warming; this.changed = -Infinity; this.state = 'starting';
  }

  quantize(v) { return clamp(Math.round(v / this.step) * this.step, this.min, this.max); }
  estimate(targetW) { return this.quantize(this.unit === 'W' ? targetW : (targetW - this.idle) / this.watts); }

  setTarget(target, ceiling) {
    this.ceiling = ceiling;
    if (target !== this.target) { this.target = target; this.pick = true; this.held = false; }
  }
  moveTo(target) {
    if (this.held && target === this.target) return;
    this.target = target; this.pick = true; this.held = false;
  }
  range() { /* kept for interface parity with StepController */ }
  begin() { this.warming = false; this.pick = !this.held; }
  adopt(value) {
    const v = this.quantize(value);
    if (this.tripped || this.stopped) { this.resumeOut = Math.min(this.resumeOut, v); return; }
    this.out = v; this.held = true; this.pick = false;
  }
  resume() {
    this.out = this.quantize(Math.max(this.min, this.out * 0.85));
    this.filtered = this.pFilt = this.lastT = this.lastHrT = null;
    this.stopped = false; this.held = false; this.pick = !this.warming;
  }

  update({ t, hr, hrT, power, cadence, stuck }) {
    const dt = this.lastT === null ? 1 : clamp(t - this.lastT, 0, 5);
    this.lastT = t;
    if (hrT !== undefined && hrT !== null && hr && (this.lastHrT === null || hrT > this.lastHrT - 1e-9)) this.lastHrT = hrT;
    const haveHr = !!hr && this.lastHrT !== null && t - this.lastHrT <= W.hrStale;
    if (haveHr) {
      const a = 1 - Math.exp(-dt / 4);
      this.filtered = this.filtered === null ? hr : this.filtered + a * (hr - this.filtered);
    }
    if (power !== undefined && power !== null && power > 0) {
      const a = 1 - Math.exp(-dt / 4);
      this.pFilt = this.pFilt === null ? power : this.pFilt + a * (power - this.pFilt);
    } else if (power === 0) this.pFilt = 0;

    // Safety ceiling always wins whenever heart rate is available.
    if (haveHr && !this.tripped && this.filtered >= this.ceiling) {
      this.tripped = true; this.resumeOut = this.quantize(Math.max(this.min, this.out - this.step));
    }
    if (this.tripped) {
      if (haveHr && this.filtered <= this.ceiling - W.recoverDrop) {
        this.tripped = false; this.out = clamp(this.resumeOut, this.min, this.max); this.changed = t; this.pick = false;
      } else { this.out = this.min; this.state = 'too-high'; return { output: this.out, state: this.state }; }
    }

    if (stuck) { this.out = this.min; this.state = 'stuck'; return { output: this.out, state: this.state }; }

    if (cadence !== undefined && cadence < W.minCadence) {
      if (!this.stopped) { this.stopped = true; this.resumeOut = this.out; }
      this.out = Math.min(this.out, this.start); this.state = 'not-pedalling';
      return { output: this.out, state: this.state };
    }
    if (this.stopped) { this.stopped = false; this.out = clamp(this.resumeOut, this.min, this.max); this.changed = t; }

    if (this.warming) {
      this.warm += dt;
      if (this.warm >= this.warmSecs) this.begin();
      else { if (!this.held) this.out = this.start; this.state = 'warming'; return { output: this.out, state: this.state }; }
    }

    if (this.held) { this.state = 'holding'; return { output: this.out, state: this.state }; }

    if (this.unit === 'W') {
      this.out = this.estimate(this.target);
      this.state = this.target > this.max + this.step / 2 ? 'at-max-step' : this.target < this.min - this.step / 2 ? 'at-min' : 'on-target';
      return { output: this.out, state: this.state };
    }

    // Level or grade bike: open-loop estimate on target change, then gentle closed-loop nudge from bike power.
    if (this.pick) { this.pick = false; this.out = this.estimate(this.target); this.changed = t; }
    else if (this.pFilt !== null && t - this.changed >= W.nudgeWait) {
      const band = 0.55 * this.step * this.watts;
      if (this.target - this.pFilt > band && this.out < this.max) { this.out = this.quantize(this.out + this.step); this.changed = t; }
      else if (this.pFilt - this.target > band && this.out > this.min) { this.out = this.quantize(this.out - this.step); this.changed = t; }
    }
    const band = 0.55 * this.step * this.watts;
    this.state = this.out >= this.max && this.pFilt !== null && this.pFilt < this.target - band ? 'at-max-step'
      : this.out <= this.min && this.pFilt !== null && this.pFilt > this.target + band ? 'at-min' : 'holding';
    return { output: this.out, state: this.state };
  }
}
