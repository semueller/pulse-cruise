// The "Trends" and "Past rides" panels: fitness analysis, ride list, export and import.
import { toCsv, fromCsv, FEEL } from './history.js';
import { summarizeTrends } from './trends.js';
import { getCurve, putCurve, allCurves } from './storage.js';
import { drawMetricTrend, drawWeeklyBars, drawRide } from './charts.js';
import { describe, clockText } from './totals.js';

const $ = (id) => document.getElementById(id);
const make = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
const shortDay = (id) => new Date(id).toLocaleDateString([], { day: 'numeric', month: 'short' });
const feelShort = { easy: 'too easy', right: 'felt right', hard: 'too hard' };
const durText = (sec) => {
  const m = Math.round(sec / 60), h = Math.floor(m / 60), rm = m % 60;
  return h ? `${h}h ${rm}m` : `${m}m`;
};
const METRICS = [
  { id: 'fitness', name: 'Fitness' },
  { id: 'efficiency', name: 'Efficiency' },
  { id: 'drift', name: 'HR drift' },
  { id: 'volume', name: 'Volume' },
];
const RANGES = [
  { days: null, name: 'All' },
  { days: 90, name: '90 d' },
  { days: 30, name: '30 d' },
];
const ZONE_NAMES = ['<Z1', 'Z1', 'Z2', 'Z3', 'Z4', 'Z5'];

// `getRides` and `setRides` access the list owned by app.js; `store` is its localStorage helper.
export function pastRides({ getRides, setRides, getZones, getRiderFit, store, onImport }) {
  let all = false, metric = 'fitness', rangeDays = null, latestSummary = null, loadSeq = 0;

  function rideLabel(a) {
    const kind = a.mode === 'record' ? 'Recorded' : a.program + (a.mode === 'watts' ? ' W' : '');
    const parts = [shortDay(a.id), kind];
    if (feelShort[a.feel]) parts.push(feelShort[a.feel]);
    return parts.join(' · ');
  }

  function renderBadge(summary) {
    const b = $('trendsBadge');
    if (!summary || !summary.totalCount) { b.textContent = ''; b.className = 'trendBadge'; return; }
    const { points, line, verdict } = summary.fitness;
    if (points.length) {
      const last = Math.round(points.at(-1).value);
      const pct = line && verdict?.tone !== 'neutral' ? ` · ${line.pct > 0 ? '+' : ''}${Math.round(line.pct)}%` : '';
      b.textContent = `${last} W @ ${summary.refHr} bpm${pct}`;
      b.className = `trendBadge${verdict?.tone && verdict.tone !== 'neutral' ? ` ${verdict.tone}` : ''}`;
    } else {
      b.textContent = `${summary.totalCount} ${summary.totalCount === 1 ? 'ride' : 'rides'}`;
      b.className = 'trendBadge';
    }
  }

  function renderZones(zoneSecs) {
    const total = zoneSecs ? zoneSecs.reduce((a, b) => a + b, 0) : 0;
    $('trendZonesBox').hidden = total < 60;
    if (total < 60) return;
    const bar = $('trendZoneBar'), leg = $('trendZoneLegend');
    bar.replaceChildren(); leg.replaceChildren();
    zoneSecs.forEach((sec, z) => {
      const pct = (sec / total) * 100;
      if (pct < 1) return;
      const seg = make('i', '', `zb${z}`);
      seg.style.flex = String(sec);
      bar.append(seg);
      const item = make('span');
      item.append(make('i', '', `zb${z}`), document.createTextNode(`${ZONE_NAMES[z]} ${Math.round(pct)}% (${Math.round(sec / 60)}m)`));
      leg.append(item);
    });
  }

  function paintTrends(summary) {
    renderBadge(summary);
    const open = $('trends').open && !$('trends').hidden;
    if (!open) return;
    const empty = !summary || !summary.totalCount;
    $('trendsNone').hidden = !empty;
    $('trendsBody').hidden = empty;
    if (empty) return;

    // Range filter chips (only shown when rides span > 35 days).
    $('trendRange').hidden = summary.spanDays <= 35;
    if (!$('trendRange').hidden) {
      $('trendRange').replaceChildren(...RANGES.map((r) => {
        const b = make('button', r.name, 'chip');
        b.setAttribute('aria-pressed', r.days === rangeDays);
        b.onclick = () => { rangeDays = r.days; updateTrends(); };
        return b;
      }));
    }

    // Metric tabs.
    $('trendMetric').replaceChildren(...METRICS.map((m) => {
      const b = make('button', m.name, 'chip');
      b.setAttribute('aria-pressed', m.id === metric);
      b.onclick = () => { metric = m.id; paintTrends(summary); };
      return b;
    }));

    const isVol = metric === 'volume';
    $('trendChartBox').hidden = isVol;
    $('trendVolumeBox').hidden = !isVol;

    // Verdict card (shows verdict for the active chart metric, or overall fitness on Volume tab).
    const vSource = isVol ? summary.fitness : summary[metric];
    const v = vSource?.verdict;
    $('trendVerdict').hidden = !v;
    if (v) {
      $('trendVerdict').className = `verdict${v.tone !== 'neutral' ? ` ${v.tone}` : ''}`;
      $('trendVerdictTitle').textContent = v.title;
      $('trendVerdictDetail').textContent = v.detail;
    }

    if (isVol) {
      const t = summary.totals;
      const items = [
        [String(t.rides), t.rides === 1 ? 'ride' : 'rides'],
        [durText(t.seconds), 'total time'],
        [`${t.km.toFixed(1)}`, 'km'],
        [t.avgPower !== null ? `${t.avgPower}` : '--', 'avg watts'],
      ];
      $('trendStats').replaceChildren(...items.map(([val, lbl]) => {
        const div = make('div');
        div.append(make('dd', val), make('dt', lbl));
        return div;
      }));
      if (summary.weeks.length) {
        drawWeeklyBars($('trendWeeksChart'), $('trendWeeksRead'), summary.weeks);
      } else {
        $('trendWeeksChart').replaceChildren();
        $('trendWeeksRead').textContent = 'No rides in this period.';
      }
      renderZones(summary.zoneSecs);
      return;
    }

    const s = summary[metric];
    const hasPts = s.points.length > 0;
    $('trendChart').hidden = !hasPts;
    $('trendRead').hidden = !hasPts;
    $('trendNoMetric').hidden = hasPts;
    const explain = {
      fitness: `Estimated power at ${summary.refHr} bpm after adjusting for heart-rate lag (first 20 active minutes, skips warm-up). Higher means you are getting fitter — works across steady rides, programs, and watts mode.`,
      efficiency: 'Lag-adjusted watts divided by heart rate (W/bpm) over the first 20 active minutes. Higher means more power per heartbeat.',
      drift: 'How much heart rate creeps up per 10 minutes at steady effort (rides with 10+ active minutes). Lower drift means stronger aerobic endurance.',
    };
    $('trendExplain').textContent = explain[metric];

    if (!hasPts) {
      $('trendNoMetric').textContent = metric === 'drift'
        ? 'Needs a ride with at least 10 active minutes of heart rate and power.'
        : 'Needs a ride with at least 6 minutes of heart rate and power.';
      return;
    }

    if (metric === 'fitness') {
      drawMetricTrend($('trendChart'), $('trendRead'), {
        points: s.points,
        line: s.line,
        tone: s.verdict?.tone ?? 'neutral',
        label: `Estimated watts at ${summary.refHr} bpm across rides`,
        steps: [5, 10, 20, 25, 50, 100],
        decimals: 0,
        format: (p) => `${rideLabel(p.ride)}: ${Math.round(p.value)} W at ${summary.refHr} bpm (actual ${Math.round(p.ride.avgW)} W @ ${Math.round(p.ride.avgHr)} bpm)`,
      });
    } else if (metric === 'efficiency') {
      drawMetricTrend($('trendChart'), $('trendRead'), {
        points: s.points,
        line: s.line,
        tone: s.verdict?.tone ?? 'neutral',
        label: 'Aerobic efficiency in watts per bpm across rides',
        steps: [0.05, 0.1, 0.2, 0.5],
        decimals: 2,
        padY: 0.03,
        format: (p) => `${rideLabel(p.ride)}: ${p.value.toFixed(2)} W/bpm (${Math.round(p.ride.avgW)} W @ ${Math.round(p.ride.avgHr)} bpm)`,
      });
    } else {
      drawMetricTrend($('trendChart'), $('trendRead'), {
        points: s.points,
        line: s.line,
        tone: s.verdict?.tone ?? 'neutral',
        label: 'Heart rate drift in bpm per 10 minutes across rides',
        steps: [1, 2, 5, 10],
        decimals: 1,
        padY: 0.6,
        format: (p) => `${rideLabel(p.ride)}: ${p.value > 0 ? '+' : ''}${p.value.toFixed(1)} bpm / 10 min (${Math.round(p.ride.avgW)} W @ ${Math.round(p.ride.avgHr)} bpm)`,
      });
    }
  }

  async function updateTrends() {
    const seq = ++loadSeq;
    const rides = getRides();
    if (!rides.length) {
      latestSummary = summarizeTrends([], new Map(), { zones: getZones?.() });
      paintTrends(latestSummary);
      return;
    }
    const curves = await allCurves().catch(() => new Map());
    if (seq !== loadSeq) return;
    latestSummary = summarizeTrends(rides, curves, {
      riderFit: getRiderFit?.() ?? null,
      zones: getZones?.() ?? null,
      days: rangeDays,
    });
    paintTrends(latestSummary);
  }

  function row(r) {
    const d = describe(r), box = make('details', '', 'past'), sum = make('summary');
    const left = make('span');
    left.append(document.createTextNode(new Date(r.id).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })));
    const meta = [r.mode === 'record' ? 'Recorded' : (r.program ?? 'P1'), r.mode === 'watts' ? 'Watts' : '', clockText(r.seconds), feelShort[r.feel] ?? ''].filter(Boolean).join(' · ');
    left.append(make('span', meta, 'pastMeta'));
    sum.append(left, make('span', d.km ? `${d.km} km` : '', 'right'));
    box.append(sum);
    box.ontoggle = async () => {
      if (!box.open || box.children.length > 1) return;
      box.append(make('p', d.line));
      if (FEEL[r.feel]) box.append(make('p', FEEL[r.feel]));
      const a = latestSummary?.byId?.get(r.id);
      if (a && (a.wAtRef !== null || a.ef !== null)) {
        const snap = [
          a.wAtRef !== null && `~${Math.round(a.wAtRef)} W at ${latestSummary.refHr} bpm`,
          a.ef !== null && `${a.ef.toFixed(2)} W/bpm`,
          a.drift !== null && `drift ${a.drift > 0 ? '+' : ''}${a.drift.toFixed(1)} bpm/10m`,
        ].filter(Boolean).join(' · ');
        box.append(make('p', snap, 'hint'));
      } else if (r.trend) {
        box.append(make('p', `${Math.round(r.trend.watts)} W at ${r.trend.target} bpm`));
      }
      const c = await getCurve(r.id).catch(() => null);
      if (!c) { box.append(make('p', 'Only totals were saved for this ride.', 'hint')); return; }
      const chart = make('div', '', 'chart'), read = make('p', 'Touch the chart to read values.', 'hint');
      box.append(chart, read); drawRide(chart, read, c.rows);
    };
    return box;
  }

  function show() {
    const rides = [...getRides()].sort((a, b) => b.id - a.id), n = all ? rides.length : 10;
    $('pastNone').hidden = !!rides.length; $('export').disabled = !rides.length;
    $('pastList').replaceChildren(...rides.slice(0, n).map(row));
    $('pastAll').hidden = rides.length <= n; $('pastAll').textContent = `Show all ${rides.length} rides`;
    exported();
  }
  function exported() {
    const last = store.get('exported', null);
    $('exported').textContent = `Stored only in this browser. ${last ? `Last export: ${new Date(last).toLocaleDateString()}.` : 'Not exported yet.'}`;
  }
  const refresh = () => {
    if ($('past').open && !$('past').hidden) show();
    if (!$('trends').hidden) updateTrends();
  };

  $('past').ontoggle = () => { if ($('past').open && !$('past').hidden) show(); };
  $('trends').ontoggle = () => {
    if ($('trends').open && !$('trends').hidden) {
      if (latestSummary) paintTrends(latestSummary);
      updateTrends();
    }
  };
  $('pastAll').onclick = () => { all = true; show(); };
  addEventListener('resize', () => {
    if ($('trends').open && !$('trends').hidden && latestSummary) paintTrends(latestSummary);
  });

  // Saves the CSV file; returns what to tell the rider.
  async function save() {
    try {
      const url = URL.createObjectURL(new Blob([toCsv(getRides(), await allCurves())], { type: 'text/csv' }));
      const a = make('a'); a.href = url; a.download = `pulse-cruise-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      store.set('exported', Date.now()); exported(); return `Saved as ${a.download}.`;
    } catch (e) { return `Export failed: ${e.message}`; }
  }
  $('export').onclick = async () => { $('pastMsg').textContent = await save(); };
  $('import').onclick = () => $('importFile').click();
  $('importFile').onchange = async () => {
    const file = $('importFile').files[0]; $('importFile').value = '';
    if (!file) return;
    try {
      const found = fromCsv(await file.text()), have = await allCurves(), byId = new Map(getRides().map((r) => [r.id, r]));
      let added = 0;
      for (const { ride, curve } of found) {
        const known = byId.get(ride.id);
        if (known && (!curve || have.has(ride.id))) continue; // never overwrite what is already here
        if (curve) await putCurve(ride.id, curve);
        byId.set(ride.id, known ? { ...known, trend: ride.trend } : ride); added++;
      }
      setRides([...byId.values()].sort((a, b) => b.id - a.id)); show();
      if (added) await onImport?.();
      await updateTrends();
      $('pastMsg').textContent = added ? `Added ${added} ${added === 1 ? 'ride' : 'rides'}.` : 'Nothing new in this file.';
    } catch (e) { $('pastMsg').textContent = `Import failed: ${e.message}`; }
  };
  return { refresh, save };
}
