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

// Heart rate against the goal, with the level ridden below it on the same time axis. `lo` and `hi` are
// the bpm the scale is made for; it leaves room on both sides and stretches when heart rate goes further.
export function courseScale(lo, hi, curve) {
  const seen = curve.map((p) => p[1]).filter((v) => v !== null), span = Math.max(8, hi - lo);
  return { bottom: Math.max(lo - span, Math.min(lo - span * 0.28, ...seen.map((v) => v - 2))), top: Math.max(hi + span * 0.28, ...seen.map((v) => v + 2)) };
}
// Averages the readings over `size` seconds, so that single beats do not blur the line.
export function smooth(curve, size) {
  const out = []; let from = null, sum = 0, n = 0, end = 0;
  const flush = () => { if (n) out.push([end, sum / n]); from = null; sum = n = 0; };
  for (const [t, v] of curve) {
    if (v === null) { flush(); if (out.length && out.at(-1)[1] !== null) out.push([t, null]); continue; }
    if (from !== null && t - from >= size) flush();
    from ??= t; sum += v; n++; end = t;
  }
  flush(); return out;
}
// goals: [{ from, to, bpm }], curve: [[seconds, bpm or null, goal, level]], both in program time.
// band: [low, high] is shaded, marks: bpm written at the left.
export function drawCourse(c, { goals, total, curve, lo, hi, band, marks, running, unit }) {
  const w = c.clientWidth, h = c.clientHeight, k = devicePixelRatio || 1;
  if (!w || !h) return;
  if (c.width !== Math.round(w * k) || c.height !== Math.round(h * k)) { c.width = Math.round(w * k); c.height = Math.round(h * k); }
  const g = c.getContext('2d'), s = courseScale(lo, hi, curve), left = 36, low = h >= 100 ? Math.min(44, h * 0.18) : 0, plot = h - (low ? low + 10 : 0);
  const X = (t) => left + (t / total) * (w - left - 1), Y = (v) => plot - ((Math.max(s.bottom, v) - s.bottom) / (s.top - s.bottom)) * plot;
  g.setTransform(k, 0, 0, k, 0, 0); g.clearRect(0, 0, w, h); g.textBaseline = 'middle'; g.lineJoin = 'round';
  g.fillStyle = '#ffc8571f'; g.beginPath(); g.roundRect(left, Y(band[1]), w - left, Y(band[0]) - Y(band[1]), 4); g.fill();
  g.fillStyle = '#ffc857'; g.font = '600 15px system-ui, sans-serif'; for (const m of marks) g.fillText(m, 0, Math.min(plot - 8, Math.max(8, Y(m))));
  g.strokeStyle = '#ffc857'; g.lineWidth = 1.5; g.setLineDash([5, 4]); g.beginPath();
  goals.forEach((b, i) => { g[i ? 'lineTo' : 'moveTo'](X(b.from), Y(b.bpm)); g.lineTo(X(b.to), Y(b.bpm)); }); g.stroke(); g.setLineDash([]);
  if (low) {
    g.fillStyle = '#a3bab4'; g.font = '13px system-ui, sans-serif'; g.fillText(unit, 0, h - 7); g.fillStyle = '#35504c'; g.fillRect(left, h - 1, w - left, 1);
    const most = Math.max(6, ...curve.map((p) => p[3])), L = (v) => h - 1 - (v / most) * (low - 1);
    if (curve.length) { g.fillStyle = '#4c7a72'; g.beginPath(); g.moveTo(X(curve[0][0]), h - 1); curve.forEach((p, i) => { g.lineTo(X(p[0]), L((curve[i - 1] ?? p)[3])); g.lineTo(X(p[0]), L(p[3])); }); g.lineTo(X(curve.at(-1)[0]), h - 1); g.fill(); }
  }
  if (!curve.length) return;
  const line = new Path2D(); let pen = false, last = null;
  for (const [t, v] of smooth(curve, Math.max(10, (total / w) * 2))) { if (v === null) { pen = false; continue; } line[pen ? 'lineTo' : 'moveTo'](X(t), Y(v)); pen = true; last = [t, v]; }
  g.lineCap = 'round'; g.strokeStyle = '#10201f'; g.lineWidth = 7; g.stroke(line); g.strokeStyle = '#eef5f1'; g.lineWidth = 3; g.stroke(line);
  if (!running || !last) return;
  g.beginPath(); g.arc(Math.min(w - 7, X(last[0])), Math.max(7, Math.min(plot - 7, Y(last[1]))), 6.5, 0, 7);
  g.fillStyle = '#eef5f1'; g.fill(); g.strokeStyle = '#10201f'; g.lineWidth = 3; g.stroke();
}
