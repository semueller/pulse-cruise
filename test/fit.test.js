import test from 'node:test';
import assert from 'node:assert/strict';
import { fitRider, cleanCurve } from '../fit.js';
import { StepController } from '../steps.js';
import { METHODS } from '../protocol.js';

// Generates a synthetic 5 s ride curve from a known (gain, tau, delay, base, drift) rider.
function synth({ gain = 0.75, tau = 50, delay = 15, base = 60, drift = 3, secs = 1800, stuckAt = null, noise = 0.6, seed = 1 } = {}) {
  let s = seed * 7919 + 1;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(6.2832 * rnd());
  const q = Array(delay).fill(60);
  const rows = [];
  let hr = base + 30;
  for (let t = 1; t <= secs; t++) {
    const bar = Math.floor((t / secs) * 8);
    const wTrue = [70, 95, 125, 155, 120, 85, 145, 75][bar % 8];
    const stuck = stuckAt && t >= stuckAt[0] && t <= stuckAt[1];
    q.push(stuck ? 70 : wTrue);
    const wDelayed = q.shift();
    hr += (base + gain * wDelayed + (drift * t) / 600 - hr) / tau;
    if (t % 5 === 0) {
      const cad = stuck ? 78 : 80 + ((t / 5) % 3) * 0.5;
      const wRep = stuck ? 190 : wTrue;
      rows.push([t, Math.round((hr + gauss() * noise) * 10) / 10, 140, wRep, cad, 5, t * 8]);
    }
  }
  return rows;
}

test('fitRider recovers gain, tau, delay and base from varied rides', () => {
  const fit = fitRider([
    synth({ gain: 0.62, tau: 40, delay: 15, base: 58, seed: 1 }),
    synth({ gain: 0.62, tau: 40, delay: 15, base: 62, seed: 2 }),
  ]);
  assert.ok(fit, 'expected a fit');
  assert.ok(Math.abs(fit.gain - 0.62) < 0.08, `gain ${fit.gain}`);
  assert.ok(Math.abs(fit.tau - 40) <= 10, `tau ${fit.tau}`);
  assert.ok(Math.abs(fit.delay - 15) <= 10, `delay ${fit.delay}`);
  assert.ok(Math.abs(fit.base - 60) <= 8, `base ${fit.base}`);
  assert.equal(fit.rides, 2);
});

test('cleanCurve drops stuck-console stretches and recovery window', () => {
  const rows = synth({ stuckAt: [50, 350], gain: 0.85, tau: 55, delay: 20, base: 60 });
  const cleaned = cleanCurve(rows);
  assert.ok(cleaned.length < rows.length - 50, 'stuck stretch removed');
  const fit = fitRider([rows]);
  assert.ok(fit, 'still fits after removing stuck stretch');
  assert.ok(Math.abs(fit.gain - 0.85) < 0.1, `gain ${fit.gain}`);
});

test('fitRider returns null when power is flat or ride is too short', () => {
  const flat = Array.from({ length: 200 }, (_, i) => [(i + 1) * 5, 130, 130, 100, 80 + (i % 2), 4, i * 30]);
  assert.equal(fitRider([flat]), null);
  assert.equal(fitRider([synth({ secs: 200 })]), null);
});

test('StepController uses custom rider parameters when provided', () => {
  const fitA = new StepController({ ...METHODS.res16, target: 140, ceiling: 200, lo: 120, hi: 150, rider: { gain: 0.45, tau: 35, delay: 10, base: 55 } });
  const fitB = new StepController({ ...METHODS.res16, target: 140, ceiling: 200, lo: 120, hi: 150, rider: { gain: 1.1, tau: 70, delay: 25, base: 75 } });
  assert.equal(fitA.gain, 0.45); assert.equal(fitA.tau, 35); assert.equal(fitA.delay, 10);
  assert.equal(fitB.gain, 1.1); assert.equal(fitB.tau, 70); assert.equal(fitB.delay, 25);
  assert.ok(fitA.choose(16, 256) > fitB.choose(16, 256), 'fitter rider needs more watts for same HR');
});
