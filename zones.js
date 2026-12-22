// Five heart rate zones, as Garmin has them. Stored as the first bpm of each zone plus the maximum.
export const defaultZones = (max) => [0.5, 0.6, 0.7, 0.8, 0.9].map((k) => Math.round(max * k)).concat(max);
// From the lactate threshold: zone 5 starts at it. The top only bounds zone 5 (threshold is roughly 90 % of maximum).
export const thresholdZones = (lt) => [0.65, 0.8, 0.89, 0.95, 1, 1.1].map((k) => Math.min(230, Math.round(lt * k)));
export const BASES = {
  lt: { from: thresholdZones, min: 100, max: 210, name: 'lactate threshold', hint: 'Your watch estimates this. Zone 5 starts at your threshold.' },
  max: { from: defaultZones, min: 120, max: 230, name: 'maximum heart rate', hint: 'Zones start at 50, 60, 70, 80 and 90 % of it, as on Garmin watches by default.' },
};
export const validZones = (z) => Array.isArray(z) && z.length === 6 && z.every((v, i) => Number.isFinite(v) && v >= 40 && v <= 230 && (!i || v > z[i - 1]));

// 1 to 5, or 0 below zone 1.
export const zoneOf = (bpm, z) => z.slice(0, 5).filter((lo) => bpm >= lo).length;
export const zoneText = (bpm, z) => (zoneOf(bpm, z) ? `zone ${zoneOf(bpm, z)}` : 'below zone 1');

// Heart rates covered by zones a to b, in either order.
export function zoneRange(a, b, z) {
  const lo = Math.min(a, b), hi = Math.max(a, b);
  return { min: z[lo - 1], max: hi === 5 ? z[5] : z[hi] - 1 };
}
export const zoneMiddle = (n, z) => { const r = zoneRange(n, n, z); return Math.round((r.min + r.max) / 2); };
