// A pretend rider and bike, used for tests and for the in-app demo.
export class Rider {
  constructor({ rest = 75, gain = 0.45, tau = 45, delay = 12, drift = 0.1, noise = 0.8, hr = rest + 10, rand = Math.random } = {}) {
    Object.assign(this, { rest, gain, tau, delay, drift, noise, hr, rand, queue: [], fatigue: 0 });
  }
  // One second at `watts`; returns measured heart rate.
  step(watts) {
    this.queue.push(watts);
    const w = this.queue.length > this.delay ? this.queue.shift() : this.queue[0];
    this.fatigue += (this.drift * w) / 100 / 60 * 5; // bpm of cardiac drift
    const goal = this.rest + this.gain * w + this.fatigue;
    this.hr += (goal - this.hr) / this.tau;
    return Math.round(this.hr + (this.rand() + this.rand() - 1) * this.noise * 2);
  }
}
