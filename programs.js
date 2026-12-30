// The ET 6 console's own programs: 16 bars, 1 to 5 high. Here a bar is a heart rate, not a resistance:
// the lowest bar of a program is the easiest heart rate the rider chose, its highest the hardest, even
// where the console's shape uses only some of the 5 heights. P1 holds one steady target.
const P = {
  P2: '1111222333444555', P3: '1112223333222111', P4: '2454245424542454', P5: '5543322112233455',
  P6: '1233444444443321', P7: '1122334455554432', P8: '1122334554332211', P9: '1234512345123451',
  P10: '1543215432154321', P11: '2344554554554432', P12: '1515151515151515', P13: '1112223334445521',
};
export const PROGRAMS = Object.fromEntries(Object.entries(P).map(([k, v]) => [k, [...v].map(Number)]));

export const NAMES = {
  P1: 'Steady', P2: 'Climb', P3: 'Gentle hill', P4: 'Waves', P5: 'Valley', P6: 'Plateau', P7: 'Late peak', P8: 'Peak',
  P9: 'Ramps up', P10: 'Ramps down', P11: 'Long top', P12: 'Intervals', P13: 'Late climb',
};

// How far a bar is between the lowest (0) and the highest (1) bar of its program.
export const share = (id, bar) => { const b = PROGRAMS[id], lo = Math.min(...b); return (bar - lo) / (Math.max(...b) - lo); };
export const barGoal = (id, bar, easy, hard, step = 1) => Math.round((easy + share(id, bar) * (hard - easy)) / step) * step;
export const barBpm = (id, bar, easy, hard) => barGoal(id, bar, easy, hard, 1);

// Where a program stands after `t` seconds, when one pass through its bars takes `seconds` and is
// ridden `cycles` times. After the last bar it stays at the easiest goal.
export function planAt(id, t, seconds, easy, hard, cycles = 1, step = 1) {
  const bars = PROGRAMS[id], len = seconds / bars.length, i = Math.floor(t / len);
  if (i >= bars.length * cycles) return { done: true, bpm: easy };
  return { done: false, bpm: barGoal(id, bars[i % bars.length], easy, hard, step), bar: (i % bars.length) + 1, of: bars.length, cycle: Math.floor(i / bars.length) + 1, left: (i + 1) * len - t };
}

// The next time the goal really changes: bars of the same height count as one. After the last bar
// comes the cooldown at `cool`.
export function nextChange(id, t, seconds, easy, hard, cycles, cool, step = 1) {
  const bars = PROGRAMS[id], len = seconds / bars.length, n = bars.length * cycles, at = (k) => barGoal(id, bars[k % bars.length], easy, hard, step);
  const now = Math.min(n - 1, Math.floor(t / len)); let k = now + 1;
  while (k < n && at(k) === at(now)) k++;
  return { bpm: k < n ? at(k) : cool, left: k * len - t, last: k >= n };
}
