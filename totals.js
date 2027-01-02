// Adds up a ride. Prefers the bike's own distance counter; if it has none, distance comes from speed.
export class Totals {
  constructor() { this.counter = 0; this.fromSpeed = 0; this.sums = {}; this.last = {}; }

  // Time-weighted average of any value; gaps longer than 5 s (breaks, lost connection) do not count.
  add(key, value, t) {
    const dt = this.last[key] === undefined ? 0 : t - this.last[key];
    this.last[key] = t;
    if (dt <= 0 || dt > 5) return 0;
    const s = (this.sums[key] ??= { total: 0, time: 0 });
    s.total += value * dt; s.time += dt;
    return dt;
  }
  average(key) { const s = this.sums[key]; return s && s.time ? s.total / s.time : null; }

  bike(d, t) {
    if (d.power !== undefined) this.add('power', d.power, t);
    if (d.speed !== undefined) this.fromSpeed += (d.speed / 3.6) * this.add('speed', d.speed, t);
    if (d.distance !== undefined) {
      const step = d.distance - (this.odometer ?? d.distance);
      this.odometer = d.distance;
      if (step > 0 && step < 500) this.counter += step; // anything else is a reset or a glitch
    }
  }
  // After a break: do not count what the bike did in between.
  resume() { this.last = {}; this.odometer = undefined; }
  get metres() { return this.counter > 0 ? this.counter : this.fromSpeed; }
}

export const clockText = (s) => {
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = String(Math.floor(s) % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

// What is shown and copied. Uses the phone's own decimal sign, as Garmin Connect does.
export function describe(ride, locale) {
  const n = (v, d) => v.toLocaleString(locale, { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: false });
  const km = ride.metres > 0 ? n(ride.metres / 1000, 2) : null;
  const speed = km ? `${n((ride.metres / ride.seconds) * 3.6, 1)} km/h` : null;
  const power = ride.power !== null ? `${Math.round(ride.power)} W` : null;
  const level = ride.level !== null ? `level ${n(ride.level, 1)}` : null;
  return {
    km,
    line: [ride.mode === 'record' ? 'Recorded' : ride.program, clockText(ride.seconds), speed, power, level].filter(Boolean).join(' · '),
    note: [power && `Average power ${power}`, level && `average resistance ${level}`].filter(Boolean).join(', '),
  };
}

// Finished rides wait here until the rider has entered them in Garmin Connect.
export function saveRide(rides, ride) {
  return ride.seconds < 60 ? rides : [ride, ...rides.filter((r) => r.id !== ride.id)];
}
export const pending = (rides) => rides.filter((r) => !r.entered);
