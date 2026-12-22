// The two history charts, drawn as SVG. Every value that reaches the markup is a number or a date.
import { T, HR, TARGET, WATTS } from './history.js';
import { clockText } from './totals.js';

const day = (id) => new Date(id).toLocaleDateString([], { day: 'numeric', month: 'short' });
function scale(lo, hi, steps = [5, 10, 20, 25, 50, 100]) {
  const step = steps.find((s) => (hi - lo) / s <= 3) ?? 200, a = Math.floor(lo / step) * step, b = Math.max(a + step, Math.ceil(hi / step) * step);
  const ticks = []; for (let v = a; v <= b; v += step) ticks.push(v);
  return { a, b, ticks };
}
const grid = (s, Y, x0, w) => s.ticks.map((v) => `<line class="grid" x1="${x0}" x2="${w}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${x0 - 6}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`).join('');

// Calls pick(x) while a finger or mouse moves over the chart.
function touch(el, pick) {
  const svg = el.querySelector('svg');
  svg.onpointerdown = svg.onpointermove = (e) => pick(e.clientX - svg.getBoundingClientRect().left);
}

export function drawTrend(el, readout, points) {
  const w = el.clientWidth, h = 170, x0 = 34, pad = 12, base = h - 24;
  if (!w) return;
  const v = points.map((p) => p.watts), s = scale(Math.min(...v) - 3, Math.max(...v) + 3);
  const t0 = points[0].id, t1 = points.at(-1).id, X = (t) => (t1 === t0 ? (x0 + w) / 2 : x0 + pad + ((t - t0) / (t1 - t0)) * (w - x0 - 2 * pad)), Y = (u) => base - ((u - s.a) / (s.b - s.a)) * (base - 10);
  el.innerHTML = `<svg width="${w}" height="${h}" role="img" aria-label="Watts at target heart rate, ride by ride">${grid(s, Y, x0, w)}
    <polyline class="line" points="${points.map((p) => `${X(p.id)},${Y(p.watts)}`).join(' ')}"/>
    ${points.map((p) => `<circle class="dot" cx="${X(p.id)}" cy="${Y(p.watts)}" r="4.5"/>`).join('')}
    ${t1 === t0 ? `<text x="${X(t0)}" y="${h - 4}" text-anchor="middle">${day(t0)}</text>` : `<text x="${x0}" y="${h - 4}">${day(t0)}</text><text x="${w}" y="${h - 4}" text-anchor="end">${day(t1)}</text>`}</svg>`;
  const dots = el.querySelectorAll('circle');
  const select = (i) => {
    dots.forEach((d, j) => d.classList.toggle('on', i === j));
    readout.textContent = `${day(points[i].id)}: ${Math.round(points[i].watts)} W, from ${Math.round(points[i].seconds / 60)} min on target`;
  };
  touch(el, (x) => select(points.reduce((b, p, i) => (Math.abs(X(p.id) - x) < Math.abs(X(points[b].id) - x) ? i : b), 0)));
  select(points.length - 1);
}

export function drawRide(el, readout, rows) {
  const w = el.clientWidth, x0 = 34, end = rows.at(-1)[T] || 1, X = (t) => x0 + (t / end) * (w - x0);
  if (!w) return;
  const path = (i, Y) => { let d = '', pen = false; for (const r of rows) { if (r[i] === null) { pen = false; continue; } d += `${pen ? 'L' : 'M'}${X(r[T]).toFixed(1)} ${Y(r[i]).toFixed(1)}`; pen = true; } return d; };
  const values = (i) => rows.map((r) => r[i]).filter((v) => v !== null);
  const strip = (name, i, extra, top, height) => {
    const v = [...values(i), ...extra]; if (!v.length) return '';
    const s = scale(Math.min(...v), Math.max(...v)), Y = (u) => top + 20 + height - ((u - s.a) / (s.b - s.a)) * height;
    return `<text x="0" y="${top + 8}">${name}</text>${grid(s, Y, x0, w)}${i === HR ? `<path class="goal" d="${path(TARGET, Y)}"/>` : ''}<path class="line" d="${path(i, Y)}"/>`;
  };
  el.innerHTML = `<svg width="${w}" height="282" role="img" aria-label="Heart rate and power during this ride">${strip('Heart rate, bpm (dashed: target)', HR, values(TARGET), 2, 90)}${strip('Power, W', WATTS, [], 138, 90)}
    <line class="cross" y1="14" y2="252" hidden/><text x="${x0}" y="276">0:00</text><text x="${w}" y="276" text-anchor="end">${clockText(end)}</text></svg>`;
  const cross = el.querySelector('.cross');
  touch(el, (x) => {
    const t = ((x - x0) / (w - x0)) * end, r = rows.reduce((b, q) => (Math.abs(q[T] - t) < Math.abs(b[T] - t) ? q : b));
    cross.removeAttribute('hidden'); cross.setAttribute('x1', X(r[T])); cross.setAttribute('x2', X(r[T]));
    readout.textContent = `${clockText(r[T])}: ${r[HR] ?? '--'} bpm, ${r[WATTS] === null ? '--' : Math.round(r[WATTS])} W`;
  });
}
