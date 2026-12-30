// Training programs: one steady effort per bar.
//
// The bars stand for how hard to work, and heart rate only has to stay between min and max. So the
// effort is chosen when a bar starts and then held. It changes within a bar only if heart rate is
// about to leave the range. Safety limit, pauses and lost signals work as in cruise control.
import { CruiseController } from './controller.js';

const S = {
  gain: 0.87,     // bpm per watt once settled \
  tau: 55,        // s to get about 2/3 there   } first estimate, from one recorded ride
  delay: 20,      // s before anything happens  /
  trackHr: 0.05,  // how fast the expected heart rate follows the measured one, per s
  trackBase: 0.03, // how fast the rider's offset (form, drift, heat) is learned, per s
  base: 65,       // bpm at zero watts, until learned
  margin: 1,      // bpm to stay below max when choosing an effort
  ahead: 40,      // s to look ahead when guarding the range
  wait: 40,       // s between two corrections within a bar
  warmup: 240,    // s before a heart rate below min counts as too low
  warmStep: 90,   // s before the warm-up gets harder, if it will not reach the first bar
  warmMax: 600,   // s after which the program starts anyway
  recheck: 180,   // s between choices once the program has ended
  up: 3, down: 4, // W/s on the way to a new effort
};

export class StepController extends CruiseController {
  constructor(o) {
    super(o);
    this.lo = o.lo; this.hi = o.hi;
    const r = o.rider ?? {};
    this.gain = r.gain ?? S.gain; this.tau = r.tau ?? S.tau; this.delay = r.delay ?? S.delay;
    this.prior = (r.base ?? S.base) + this.gain * (o.idle ?? 0);
    this.forget(); this.age = 0; this.warming = !!o.warmup; this.warm = 0;
  }

  // Start over with learning the rider.
  forget() { this.offset = this.prior; this.pick = this.first = true; this.held = false; }
  range(lo, hi) { this.lo = lo; this.hi = hi; }
  // A new bar (also one of the same height: time to correct for drift, unless the rider set the level).
  moveTo(target) {
    if (this.held && target === this.target) return;
    this.target = target; this.pick = true; this.held = false;
  }
  setTarget(target, ceiling) { this.ceiling = ceiling; this.target = target; this.pick = true; this.held = false; }
  resume() { super.resume(); this.model = null; this.pick = true; this.held = false; }
  // The rider's choice holds until the goal changes. Only the guard at max may still ease it.
  adopt(value) { super.adopt(value); this.pick = false; this.held = true; }
  // End the warm-up: at the first bar, after too long, or because the rider says so.
  begin() { this.warming = this.first = false; this.pick = !this.held; }

  settled(w) { return this.offset + this.gain * w; }

  // The step whose settled heart rate is closest to the bar without going over max.
  choose(lo, hi) {
    const size = this.step * this.watts, exact = (this.target - this.offset) / this.gain;
    // Same height again: stay unless another step is clearly better.
    if (this.goal !== undefined && this.target === this.chosenFor && Math.abs(exact - this.goal) < 0.65 * size && this.settled(this.goal) <= this.hi + S.margin) return this.goal;
    let w = Math.round(exact / size) * size;
    while (w > lo && this.settled(w) > this.hi - S.margin) w -= size;
    // A higher bar is never easier than the one before it, nor a lower bar harder, unless that would go well over max.
    if (this.goal !== undefined && this.target > this.chosenFor && this.settled(this.goal) <= this.hi + 2) w = Math.max(w, this.goal);
    if (this.goal !== undefined && this.target < this.chosenFor) w = Math.min(w, this.goal);
    if (this.first) w = Math.min(w, this.start * this.watts); // never open harder than the start setting
    this.chosenFor = this.target; this.first = false;
    return clamp(w, lo, hi);
  }

  drive(t, dt, lo, hi) {
    const size = this.step * this.watts;
    if (this.base === null) { // first reading, or back from a pause, the safety limit or a change on the bike
      this.base = 0; this.goal = clamp(Math.round(this.u / size) * size, lo, hi); this.changed = t;
      this.model = this.filtered; this.past = [];
    }
    // Expected heart rate, corrected by what is measured; the lasting difference is the rider's offset.
    this.age += dt; this.past.push(this.out * this.watts);
    const w = this.past.length > this.delay ? this.past.shift() : this.past[0], miss = this.filtered - this.model;
    this.model += ((this.settled(w) - this.model) / this.tau + S.trackHr * miss) * dt;
    this.offset += S.trackBase * miss * dt;

    let state = 'holding';
    if (this.warming) {
      this.warm += dt;
      if (this.filtered >= this.target - 2 || this.warm > S.warmMax) this.begin();
      else {
        this.pick = false;
        if (!this.held && t - this.changed >= S.warmStep && this.settled(this.goal) < this.target && this.goal < hi) {
          const need = Math.ceil((this.target - this.offset) / this.gain / size) * size;
          this.goal = Math.min(hi, this.goal + clamp(need - this.goal, size, 20)); this.changed = t;
        }
      }
    }
    if (this.ended && !this.held && t - this.changed > S.recheck) this.pick = true;
    if (this.pick) { this.pick = false; this.goal = this.choose(lo, hi); this.changed = t; }
    else if (!this.warming && t - this.changed >= S.wait) {
      const soon = this.model + (this.settled(this.goal) - this.model) * (1 - Math.exp(-S.ahead / this.tau));
      if (soon > this.hi + S.margin && this.goal > lo) { this.goal = Math.max(lo, this.goal - size); this.changed = t; this.eased = t; }
      else if (!this.held && this.age > S.warmup && soon < this.lo - this.gain * size / 2 - 2 && this.settled(this.goal + size) < this.hi - S.margin && this.goal < hi) { this.goal = Math.min(hi, this.goal + size); this.changed = t; this.raised = t; }
    }
    this.goal = clamp(this.goal, lo, hi);
    this.u = clamp(this.u + clamp(this.goal - this.u, -S.down * dt, S.up * dt), lo, hi);
    if (this.warming) state = 'warming'; else if (t - this.eased < 20) state = 'guard-high'; else if (t - this.raised < 20) state = 'guard-low';
    if (this.goal >= hi - 1e-6 && this.settled(hi) < this.target - 5) state = 'at-max-step';
    if (this.goal <= lo + 1e-6 && this.settled(lo) > this.hi) state = 'at-min';
    return this.emit(this.u, state);
  }
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
