// The two history charts, drawn as SVG. Every value that reaches the markup is a number or a date.
import { T, HR, TARGET, WATTS, EFFORT, TARGET_W } from './history.js';
import { clockText } from './totals.js';

const day = (id) => new Date(id).toLocaleDateString([], { day: 'numeric', month: 'short' });
function scale(lo, hi, steps = [5, 10, 20, 25, 50, 100]) {
  const step = steps.find((s) => (hi - lo) / s <= 3) ?? steps.at(-1) * 2;
  const a = Math.floor(lo / step) * step, b = Math.max(a + step, Math.ceil(hi / step) * step);
  const ticks = []; for (let v = a; v <= b + step * 1e-6; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return { a, b, ticks };
}
const grid = (s, Y, x0, w, fmt = (v) => v) => s.ticks.map((v) => `<line class="grid" x1="${x0}" x2="${w}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${x0 - 6}" y="${Y(v) + 4}" text-anchor="end">${fmt(v)}</text>`).join('');

// Calls pick(x) while a finger or mouse moves over the chart.
function touch(el, pick) {
  const svg = el.querySelector('svg');
  svg.onpointerdown = svg.onpointermove = (e) => pick(e.clientX - svg.getBoundingClientRect().left);
}

export function drawMetricTrend(el, readout, { points, line = null, label = 'Trend', format, steps = [5, 10, 20, 25, 50, 100], decimals = 0, tone = 'neutral', padY = null }) {
  const w = el.clientWidth, h = 176, x0 = decimals > 1 ? 40 : 36, pad = 12, base = h - 24;
  if (!w || !points.length) return;
  const vals = points.map((p) => p.value);
  if (line) vals.push(line.y0, line.y1);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const margin = padY ?? Math.max(steps[0] * 0.4, (hi - lo) * 0.12);
  const s = scale(lo - margin, hi + margin, steps);
  const t0 = points[0].id, t1 = points.at(-1).id;
  const X = (t, i) => (t1 === t0
    ? (points.length === 1 ? (x0 + w) / 2 : x0 + pad + (i / (points.length - 1)) * (w - x0 - 2 * pad))
    : x0 + pad + ((t - t0) / (t1 - t0)) * (w - x0 - 2 * pad));
  const Y = (u) => base - ((u - s.a) / (s.b - s.a)) * (base - 10);
  const fmtTick = (v) => (decimals ? v.toFixed(decimals) : String(Math.round(v)));
  const trendMarkup = line
    ? `<line class="trendLine ${tone}" x1="${X(line.x0, 0).toFixed(1)}" y1="${Y(line.y0).toFixed(1)}" x2="${X(line.x1, points.length - 1).toFixed(1)}" y2="${Y(line.y1).toFixed(1)}"/>`
    : '';
  el.innerHTML = `<svg width="${w}" height="${h}" role="img" aria-label="${label}">${grid(s, Y, x0, w, fmtTick)}${trendMarkup}
    <polyline class="line" points="${points.map((p, i) => `${X(p.id, i).toFixed(1)},${Y(p.value).toFixed(1)}`).join(' ')}"/>
    ${points.map((p, i) => `<circle class="dot" cx="${X(p.id, i).toFixed(1)}" cy="${Y(p.value).toFixed(1)}" r="4.5"/>`).join('')}
    ${t1 === t0 ? `<text x="${X(t0, 0)}" y="${h - 4}" text-anchor="middle">${day(t0)}</text>` : `<text x="${x0}" y="${h - 4}">${day(t0)}</text><text x="${w}" y="${h - 4}" text-anchor="end">${day(t1)}</text>`}</svg>`;
  const dots = el.querySelectorAll('circle');
  const select = (i) => {
    dots.forEach((d, j) => d.classList.toggle('on', i === j));
    readout.textContent = format(points[i]);
  };
  touch(el, (x) => select(points.reduce((b, p, i) => (Math.abs(X(p.id, i) - x) < Math.abs(X(points[b].id, b) - x) ? i : b), 0)));
  select(points.length - 1);
}

export function drawWeeklyBars(el, readout, weeks) {
  const w = el.clientWidth, h = 148, x0 = 36, base = h - 24;
  if (!w || !weeks.length) return;
  const maxMin = Math.max(30, ...weeks.map((wk) => wk.minutes));
  const s = scale(0, maxMin, [15, 30, 60, 120, 180, 300]);
  const Y = (u) => base - ((u - s.a) / (s.b - s.a)) * (base - 10);
  const plotW = w - x0 - 4, slot = plotW / weeks.length, bw = Math.min(34, Math.max(8, slot * 0.65));
  const cx = (i) => x0 + 4 + (i + 0.5) * slot;
  const bars = weeks.map((wk, i) => {
    const bh = wk.minutes > 0 ? Math.max(4, base - Y(wk.minutes)) : 2;
    const y = base - bh;
    return `<rect class="bar${wk.minutes ? '' : ' zero'}" x="${(cx(i) - bw / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="3"/>`;
  }).join('');
  const firstLabel = day(weeks[0].start), lastLabel = day(weeks.at(-1).start);
  const xLabels = weeks.length === 1
    ? `<text x="${cx(0).toFixed(1)}" y="${h - 4}" text-anchor="middle">${firstLabel}</text>`
    : weeks.length <= 4
      ? weeks.map((wk, i) => `<text x="${cx(i).toFixed(1)}" y="${h - 4}" text-anchor="middle">${day(wk.start)}</text>`).join('')
      : `<text x="${x0}" y="${h - 4}">${firstLabel}</text><text x="${w}" y="${h - 4}" text-anchor="end">${lastLabel}</text>`;
  el.innerHTML = `<svg width="${w}" height="${h}" role="img" aria-label="Minutes ridden per week">${grid(s, Y, x0, w, (v) => `${v}m`)}${bars}${xLabels}</svg>`;
  const rects = el.querySelectorAll('rect.bar');
  const select = (i) => {
    rects.forEach((r, j) => r.classList.toggle('on', i === j));
    const wk = weeks[i];
    readout.textContent = wk.rides
      ? `Week of ${day(wk.start)}: ${wk.minutes} min · ${wk.km.toFixed(1)} km · ${wk.rides} ${wk.rides === 1 ? 'ride' : 'rides'}`
      : `Week of ${day(wk.start)}: no rides`;
  };
  touch(el, (x) => select(weeks.reduce((b, _, i) => (Math.abs(cx(i) - x) < Math.abs(cx(b) - x) ? i : b), 0)));
  select(weeks.length - 1);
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
  const path = (i, Y) => { let d = '', pen = false; for (const r of rows) { if (r[i] === null || r[i] === undefined) { pen = false; continue; } d += `${pen ? 'L' : 'M'}${X(r[T]).toFixed(1)} ${Y(r[i]).toFixed(1)}`; pen = true; } return d; };
  const values = (i) => rows.map((r) => r[i]).filter((v) => v !== null && v !== undefined);
  const wGoal = values(TARGET_W).length > 0, hrGoal = !wGoal && values(TARGET).length > 0;
  const strip = (name, i, goalCol, top, height) => {
    const extra = goalCol !== null ? values(goalCol) : [];
    const v = [...values(i), ...extra]; if (!v.length) return '';
    const s = scale(Math.min(...v), Math.max(...v)), Y = (u) => top + 20 + height - ((u - s.a) / (s.b - s.a)) * height;
    return `<text x="0" y="${top + 8}">${name}</text>${grid(s, Y, x0, w)}${goalCol !== null ? `<path class="goal" d="${path(goalCol, Y)}"/>` : ''}<path class="line" d="${path(i, Y)}"/>`;
  };
  el.innerHTML = `<svg width="${w}" height="282" role="img" aria-label="Heart rate and power during this ride">${strip(hrGoal ? 'Heart rate, bpm (dashed: target)' : 'Heart rate, bpm', HR, hrGoal ? TARGET : null, 2, 90)}${strip(wGoal ? 'Power, W (dashed: target)' : 'Power, W', WATTS, wGoal ? TARGET_W : null, 138, 90)}
    <line class="cross" y1="14" y2="252" hidden/><text x="${x0}" y="276">0:00</text><text x="${w}" y="276" text-anchor="end">${clockText(end)}</text></svg>`;
  const cross = el.querySelector('.cross');
  touch(el, (x) => {
    const t = ((x - x0) / (w - x0)) * end, r = rows.reduce((b, q) => (Math.abs(q[T] - t) < Math.abs(b[T] - t) ? q : b));
    cross.removeAttribute('hidden'); cross.setAttribute('x1', X(r[T])); cross.setAttribute('x2', X(r[T]));
    const eff = r[EFFORT] !== null && r[EFFORT] !== undefined ? `, level ${r[EFFORT]}` : '';
    readout.textContent = `${clockText(r[T])}: ${r[HR] ?? '--'} bpm, ${r[WATTS] === null ? '--' : Math.round(r[WATTS])} W${eff}`;
  });
}

// Heart rate against the goal, with the level ridden below it on the same time axis. `lo` and `hi` are
// the bpm (or watts) the scale is made for; it leaves room on both sides and stretches when readings go further.
export function courseScale(lo, hi, curve, col = 1) {
  const seen = curve.map((p) => p[col]).filter((v) => v !== null && v !== undefined), span = Math.max(8, hi - lo);
  return { bottom: Math.max(lo - span, Math.min(lo - span * 0.28, ...seen.map((v) => v - 2))), top: Math.max(hi + span * 0.28, ...seen.map((v) => v + 2)) };
}
// Averages the readings over `size` seconds, so that single beats do not blur the line.
export function smooth(curve, size, col = 1) {
  const out = []; let from = null, sum = 0, n = 0, end = 0;
  const flush = () => { if (n) out.push([end, sum / n]); from = null; sum = n = 0; };
  for (const row of curve) {
    const t = row[0], v = row[col];
    if (v === null || v === undefined) { flush(); if (out.length && out.at(-1)[1] !== null) out.push([t, null]); continue; }
    if (from !== null && t - from >= size) flush();
    from ??= t; sum += v; n++; end = t;
  }
  flush(); return out;
}
// goals: [{ from, to, bpm }], curve: [[seconds, bpm or null, goal, effort, watts or null]], both in program time.
// band: [low, high] is shaded, marks: axis labels written at the left.
// In watts mode (`mode === 'watts'`), the left y-axis is watts (yellow goal + mint power curve) and the
// right y-axis is heart rate (white curve, with headroom below min and above max).
export function drawCourse(c, { goals, total, curve, lo, hi, band, marks, running, unit, mode = 'hr', ceiling = null, maxEffort = null, nowAt = null, hrBounds = null }) {
  const w = c.clientWidth, h = c.clientHeight, k = devicePixelRatio || 1;
  if (!w || !h) return;
  if (c.width !== Math.round(w * k) || c.height !== Math.round(h * k)) { c.width = Math.round(w * k); c.height = Math.round(h * k); }
  const g = c.getContext('2d');
  g.setTransform(k, 0, 0, k, 0, 0); g.clearRect(0, 0, w, h); g.textBaseline = 'middle'; g.lineJoin = 'round';
  const left = 36, wattsMode = mode === 'watts', recMode = mode === 'record';
  const right = wattsMode || recMode ? 36 : 1, plotW = w - left - right;
  const low = !wattsMode && h >= 100 ? Math.min(recMode ? 38 : 44, h * 0.18) : 0;
  const foot = (wattsMode || (recMode && !low)) && h >= 90 ? 16 : 0;
  const plot = h - (low ? low + 10 : foot);
  const X = (t) => left + (t / total) * plotW;

  if (recMode) {
    const stepSize = Math.max(10, (total / Math.max(1, plotW)) * 2);
    const curT = nowAt ?? curve.at(-1)?.[0];
    if (running && curT !== undefined && curT > 0 && curT < total) {
      const nx = X(curT);
      g.strokeStyle = '#eef5f133'; g.lineWidth = 1; g.setLineDash([2, 3]); g.beginPath();
      g.moveTo(nx, 2); g.lineTo(nx, h - (foot ? foot + 2 : 2)); g.stroke(); g.setLineDash([]);
    }

    // Left axis: Heart rate (white)
    const hrSeen = curve.map((p) => p[1]).filter((v) => v !== null && v !== undefined);
    let hrLo = hrSeen.length ? Math.min(...hrSeen) : (hrBounds ? hrBounds[0] : 100);
    let hrHi = hrSeen.length ? Math.max(...hrSeen) : (hrBounds ? hrBounds[1] : 150);
    if (hrHi - hrLo < 16) { const mid = (hrLo + hrHi) / 2; hrLo = mid - 8; hrHi = mid + 8; }
    const hs = courseScale(hrLo, hrHi, curve, 1);
    if (ceiling && hrSeen.length && Math.max(...hrSeen) >= ceiling - 12) hs.top = Math.max(hs.top, ceiling + 4);
    const YH = (v) => plot - ((Math.max(hs.bottom, v) - hs.bottom) / (hs.top - hs.bottom)) * plot;

    const hrTop = Math.round(hrHi / 5) * 5, hrBot = Math.round(hrLo / 5) * 5;
    g.fillStyle = '#eef5f1'; g.font = '600 13px system-ui, sans-serif'; g.textAlign = 'left';
    g.fillText(hrTop, 0, Math.min(plot - 8, Math.max(8, YH(hrTop))));
    if (hrTop - hrBot >= 10) g.fillText(hrBot, 0, Math.min(plot - 8, Math.max(8, YH(hrBot))));

    if (ceiling && ceiling <= hs.top && ceiling >= hs.bottom) {
      const cy = YH(ceiling);
      g.strokeStyle = '#ff8f70aa'; g.lineWidth = 1.25; g.setLineDash([3, 4]); g.beginPath();
      g.moveTo(left, cy); g.lineTo(left + plotW, cy); g.stroke(); g.setLineDash([]);
    }

    // Right axis: Power in watts (mint)
    const wSeen = curve.map((p) => p[4]).filter((v) => v !== null && v !== undefined);
    let wLo = wSeen.length ? Math.min(...wSeen) : 60;
    let wHi = wSeen.length ? Math.max(...wSeen) : 120;
    if (wHi - wLo < 20) { const mid = Math.max(20, (wLo + wHi) / 2); wLo = Math.max(0, mid - 10); wHi = mid + 10; }
    const ws = courseScale(wLo, wHi, curve, 4);
    const YW = (v) => plot - ((Math.max(ws.bottom, v) - ws.bottom) / (ws.top - ws.bottom)) * plot;

    const wTop = Math.round(wHi / 5) * 5, wBot = Math.round(wLo / 5) * 5;
    g.fillStyle = '#6fe0a5'; g.font = '600 13px system-ui, sans-serif'; g.textAlign = 'right';
    g.fillText(`${wTop}`, w, Math.min(plot - 8, Math.max(8, YW(wTop))));
    if (wTop - wBot >= 15) g.fillText(`${wBot}`, w, Math.min(plot - 8, Math.max(8, YW(wBot))));

    const wPts = smooth(curve, stepSize, 4);
    if (wPts.length) {
      const wLine = new Path2D(); let pen = false, lastW = null;
      for (const [t, v] of wPts) { if (v === null) { pen = false; continue; } wLine[pen ? 'lineTo' : 'moveTo'](X(t), YW(v)); pen = true; lastW = [t, v]; }
      g.lineCap = 'round'; g.strokeStyle = '#10201f'; g.lineWidth = 4.5; g.stroke(wLine);
      g.strokeStyle = '#6fe0a5'; g.lineWidth = 2.25; g.stroke(wLine);
      if (running && lastW) {
        g.beginPath(); g.arc(Math.min(left + plotW - 6, X(lastW[0])), Math.max(6, Math.min(plot - 6, YW(lastW[1]))), 4.5, 0, 7);
        g.fillStyle = '#6fe0a5'; g.fill(); g.strokeStyle = '#10201f'; g.lineWidth = 2; g.stroke();
      }
    }

    const hrPts = smooth(curve, stepSize, 1);
    if (hrPts.length) {
      const hLine = new Path2D(); let pen = false, lastH = null;
      for (const [t, v] of hrPts) { if (v === null) { pen = false; continue; } hLine[pen ? 'lineTo' : 'moveTo'](X(t), YH(v)); pen = true; lastH = [t, v]; }
      g.lineCap = 'round'; g.strokeStyle = '#10201f'; g.lineWidth = 6.5; g.stroke(hLine);
      g.strokeStyle = '#eef5f1'; g.lineWidth = 2.75; g.stroke(hLine);
      if (running && lastH) {
        g.beginPath(); g.arc(Math.min(left + plotW - 6, X(lastH[0])), Math.max(6, Math.min(plot - 6, YH(lastH[1]))), 6, 0, 7);
        g.fillStyle = '#eef5f1'; g.fill(); g.strokeStyle = '#10201f'; g.lineWidth = 2.5; g.stroke();
      }
    }

    // Bottom strip: bike-reported resistance level
    if (low) {
      g.fillStyle = '#a3bab4'; g.font = '12px system-ui, sans-serif'; g.textAlign = 'left'; g.fillText(unit, 0, h - 7);
      g.fillStyle = '#6fe0a5'; g.textAlign = 'right'; g.fillText('W', w, h - 7);
      g.fillStyle = '#35504c'; g.fillRect(left, h - 1, plotW, 1);
      const peakEffort = curve.length ? Math.max(...curve.map((p) => p[3] ?? 0)) : 0;
      const most = Math.max(maxEffort ?? 6, peakEffort, 6), L = (v) => h - 1 - ((v ?? 0) / most) * (low - 1);
      if (curve.length && peakEffort > 0) {
        g.fillStyle = '#4c7a72'; g.beginPath(); g.moveTo(X(curve[0][0]), h - 1);
        curve.forEach((p, i) => { g.lineTo(X(p[0]), L((curve[i - 1] ?? p)[3])); g.lineTo(X(p[0]), L(p[3])); });
        g.lineTo(X(curve.at(-1)[0]), h - 1); g.fill();
      }
    }
    return;
  }

  // Primary y-axis (HR in HR mode, Watts in watts mode)
  const col = wattsMode ? 4 : 1;
  const s = courseScale(lo, hi, curve, col);
  const seenPrimary = curve.map((p) => p[col]).filter((v) => v !== null && v !== undefined);
  if (!wattsMode && ceiling && seenPrimary.length && Math.max(...seenPrimary) >= ceiling - 12) s.top = Math.max(s.top, ceiling + 4);
  const Y = (v) => plot - ((Math.max(s.bottom, v) - s.bottom) / (s.top - s.bottom)) * plot;

  // Target band and left axis labels
  g.fillStyle = '#ffc8571f'; g.beginPath(); g.roundRect(left, Y(band[1]), plotW, Math.max(2, Y(band[0]) - Y(band[1])), 4); g.fill();
  g.fillStyle = '#ffc857'; g.font = '600 14px system-ui, sans-serif'; g.textAlign = 'left';
  for (const m of marks) g.fillText(m, 0, Math.min(plot - 8, Math.max(8, Y(m))));

  // Safety ceiling line in HR mode (when within plotted range)
  if (!wattsMode && ceiling && ceiling <= s.top && ceiling >= s.bottom) {
    const cy = Y(ceiling);
    g.strokeStyle = '#ff8f70aa'; g.lineWidth = 1.25; g.setLineDash([3, 4]); g.beginPath();
    g.moveTo(left, cy); g.lineTo(left + plotW, cy); g.stroke(); g.setLineDash([]);
  }

  // Dashed goal path
  g.strokeStyle = '#ffc857'; g.lineWidth = 1.5; g.setLineDash([5, 4]); g.beginPath();
  goals.forEach((b, i) => { g[i ? 'lineTo' : 'moveTo'](X(b.from), Y(b.bpm)); g.lineTo(X(b.to), Y(b.bpm)); }); g.stroke(); g.setLineDash([]);

  // Faint vertical "now" hairline
  const curT = nowAt ?? curve.at(-1)?.[0];
  if (running && curT !== undefined && curT > 0 && curT < total) {
    const nx = X(curT);
    g.strokeStyle = '#eef5f133'; g.lineWidth = 1; g.setLineDash([2, 3]); g.beginPath();
    g.moveTo(nx, 2); g.lineTo(nx, h - (foot ? foot + 2 : 2)); g.stroke(); g.setLineDash([]);
  }

  const stepSize = Math.max(10, (total / Math.max(1, plotW)) * 2);

  if (wattsMode) {
    // Bottom axis unit legend
    if (foot) {
      g.font = '12px system-ui, sans-serif';
      g.fillStyle = '#6fe0a5'; g.textAlign = 'left'; g.fillText('W', 0, h - 7);
      g.fillStyle = '#eef5f1'; g.textAlign = 'right'; g.fillText('bpm', w, h - 7);
    }
    // Actual watts curve (on left yellow/mint axis)
    const wPts = smooth(curve, stepSize, 4);
    if (wPts.length) {
      const wLine = new Path2D(); let pen = false, lastW = null;
      for (const [t, v] of wPts) { if (v === null) { pen = false; continue; } wLine[pen ? 'lineTo' : 'moveTo'](X(t), Y(v)); pen = true; lastW = [t, v]; }
      g.lineCap = 'round'; g.strokeStyle = '#10201f'; g.lineWidth = 5; g.stroke(wLine);
      g.strokeStyle = '#6fe0a5'; g.lineWidth = 2.5; g.stroke(wLine);
      if (running && lastW) {
        g.beginPath(); g.arc(Math.min(left + plotW - 6, X(lastW[0])), Math.max(6, Math.min(plot - 6, Y(lastW[1]))), 5, 0, 7);
        g.fillStyle = '#6fe0a5'; g.fill(); g.strokeStyle = '#10201f'; g.lineWidth = 2.5; g.stroke();
      }
    }
    // Heart rate curve on right y-axis, leaving room below min and above max
    const hrSeen = curve.map((p) => p[1]).filter((v) => v !== null && v !== undefined);
    const hrLo = hrBounds ? hrBounds[0] : (hrSeen.length ? Math.min(...hrSeen) : 95);
    const hrHi = hrBounds ? hrBounds[1] : (hrSeen.length ? Math.max(...hrSeen) : 165);
    const hs = courseScale(hrLo, hrHi, curve, 1);
    if (ceiling && hrSeen.length && Math.max(...hrSeen) >= ceiling - 12) hs.top = Math.max(hs.top, ceiling + 4);
    const YH = (v) => plot - ((Math.max(hs.bottom, v) - hs.bottom) / (hs.top - hs.bottom)) * plot;

    // Right y-axis HR labels (top and bottom rounded to 5 bpm)
    const hrTopLabel = Math.round(hrHi / 5) * 5, hrBotLabel = Math.round(hrLo / 5) * 5;
    g.fillStyle = '#a3bab4'; g.font = '600 13px system-ui, sans-serif'; g.textAlign = 'right';
    g.fillText(hrTopLabel, w, Math.min(plot - 8, Math.max(8, YH(hrTopLabel))));
    if (hrTopLabel - hrBotLabel >= 15) g.fillText(hrBotLabel, w, Math.min(plot - 8, Math.max(8, YH(hrBotLabel))));

    if (ceiling && ceiling <= hs.top && ceiling >= hs.bottom) {
      const cy = YH(ceiling);
      g.strokeStyle = '#ff8f70aa'; g.lineWidth = 1.25; g.setLineDash([3, 4]); g.beginPath();
      g.moveTo(left, cy); g.lineTo(left + plotW, cy); g.stroke(); g.setLineDash([]);
    }

    const hrPts = smooth(curve, stepSize, 1);
    if (hrPts.length) {
      const hLine = new Path2D(); let pen = false, lastH = null;
      for (const [t, v] of hrPts) { if (v === null) { pen = false; continue; } hLine[pen ? 'lineTo' : 'moveTo'](X(t), YH(v)); pen = true; lastH = [t, v]; }
      g.lineCap = 'round'; g.strokeStyle = '#10201f'; g.lineWidth = 6.5; g.stroke(hLine);
      g.strokeStyle = '#eef5f1'; g.lineWidth = 2.75; g.stroke(hLine);
      if (running && lastH) {
        g.beginPath(); g.arc(Math.min(left + plotW - 6, X(lastH[0])), Math.max(6, Math.min(plot - 6, YH(lastH[1]))), 6, 0, 7);
        g.fillStyle = '#eef5f1'; g.fill(); g.strokeStyle = '#10201f'; g.lineWidth = 2.5; g.stroke();
      }
    }
    return;
  }

  // Lower effort strip in HR mode
  if (low) {
    g.fillStyle = '#a3bab4'; g.font = '13px system-ui, sans-serif'; g.textAlign = 'left'; g.fillText(unit, 0, h - 7);
    g.fillStyle = '#35504c'; g.fillRect(left, h - 1, plotW, 1);
    const peakEffort = curve.length ? Math.max(...curve.map((p) => p[3])) : 0;
    const most = Math.max(maxEffort ?? 6, peakEffort, 6), L = (v) => h - 1 - (v / most) * (low - 1);
    if (maxEffort) {
      g.fillStyle = '#35504c'; g.fillRect(left, h - low, plotW, 1);
      g.fillStyle = '#a3bab488'; g.font = '11px system-ui, sans-serif'; g.textAlign = 'right';
      g.fillText(`max ${maxEffort}`, w, h - low + 7);
    }
    if (curve.length) {
      g.fillStyle = '#4c7a72'; g.beginPath(); g.moveTo(X(curve[0][0]), h - 1);
      curve.forEach((p, i) => { g.lineTo(X(p[0]), L((curve[i - 1] ?? p)[3])); g.lineTo(X(p[0]), L(p[3])); });
      g.lineTo(X(curve.at(-1)[0]), h - 1); g.fill();
    }
  }
  if (!curve.length) return;
  const line = new Path2D(); let pen = false, last = null;
  for (const [t, v] of smooth(curve, stepSize, 1)) { if (v === null) { pen = false; continue; } line[pen ? 'lineTo' : 'moveTo'](X(t), Y(v)); pen = true; last = [t, v]; }
  g.lineCap = 'round'; g.strokeStyle = '#10201f'; g.lineWidth = 7; g.stroke(line); g.strokeStyle = '#eef5f1'; g.lineWidth = 3; g.stroke(line);
  if (!running || !last) return;
  g.beginPath(); g.arc(Math.min(w - 7, X(last[0])), Math.max(7, Math.min(plot - 7, Y(last[1]))), 6.5, 0, 7);
  g.fillStyle = '#eef5f1'; g.fill(); g.strokeStyle = '#10201f'; g.lineWidth = 3; g.stroke();
}
