// Notices when the rider changes the effort on the bike's own console.
//
// Bikes report their level either as is or times ten, some never update it, and the motor takes a
// few seconds to get there. So a report only counts as the rider's doing if it moves away from a
// value that was already seen to match our own command, and then stays put.
export class ConsoleSync {
  constructor() { this.v = null; this.scale = null; this.last = null; this.since = 0; this.settled = false; }

  // We commanded `v` at time t (seconds).
  sent(v, t) { this.v = v; this.t = t; this.settled = false; }

  // The bike reported `raw`. Returns the rider's new value, or null.
  report(raw, t) {
    if (raw !== this.last) { this.last = raw; this.since = t; }
    if (this.v === null || t - this.t < 3) return null;
    if (!this.settled) {
      const s = [1, 10].find((k) => raw === this.v * k);
      if (s) { this.scale = s; this.settled = true; }
      return null;
    }
    const value = raw / this.scale;
    if (value === this.v || t - this.since < 1.5 || !Number.isInteger(value) || value < 0) return null;
    this.v = value;
    return value;
  }
}

// Notices a hung console: it keeps accepting levels and reporting data, but the brake stays put.
// Seen on an ET 6, where cadence read exactly 78 for five minutes. Real pedalling always varies.
export class StuckConsole {
  constructor() { this.reset(); }
  reset() { this.last = null; this.n = 0; this.stuck = false; }
  report(cadence, t) {
    if (cadence !== this.last || !(cadence > 30)) { this.last = cadence; this.since = t; this.n = 0; }
    this.n++;
    this.stuck = t - this.since >= 30 && this.n >= 10;
    return this.stuck;
  }
}
