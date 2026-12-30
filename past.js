// The "Past rides" panel: trend, list, export and import.
import { trends, toCsv, fromCsv, FEEL } from './history.js';
import { getCurve, putCurve, allCurves } from './storage.js';
import { drawTrend, drawRide } from './charts.js';
import { describe, clockText } from './totals.js';

const $ = (id) => document.getElementById(id);
const make = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };

// `getRides` and `setRides` access the list owned by app.js; `store` is its localStorage helper.
export function pastRides({ getRides, setRides, store, onImport }) {
  let chosen = null, all = false;

  function trend() {
    const t = trends(getRides()), keys = [...t.keys()].sort((a, b) => a - b);
    $('trend').hidden = !keys.length; $('noTrend').hidden = !!keys.length || !getRides().length;
    if (!keys.length) return;
    // Default to the heart rate ridden most recently.
    if (!t.has(chosen)) chosen = keys.reduce((a, b) => (t.get(b).at(-1).id > t.get(a).at(-1).id ? b : a));
    $('trendTitle').textContent = `Watts at ${chosen} bpm`;
    $('trendPick').hidden = keys.length < 2;
    $('trendPick').replaceChildren(...keys.map((k) => { const b = make('button', `${k} bpm`, 'chip'); b.setAttribute('aria-pressed', k === chosen); b.onclick = () => { chosen = k; trend(); }; return b; }));
    drawTrend($('trendChart'), $('trendRead'), t.get(chosen));
  }

  function row(r) {
    const d = describe(r), box = make('details', '', 'past'), sum = make('summary');
    const left = make('span');
    left.append(document.createTextNode(new Date(r.id).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })));
    const meta = [r.program ?? 'P1', r.mode === 'watts' ? 'Watts' : '', clockText(r.seconds), r.feel === 'easy' ? 'too easy' : r.feel === 'right' ? 'felt right' : r.feel === 'hard' ? 'too hard' : ''].filter(Boolean).join(' · ');
    left.append(make('span', meta, 'pastMeta'));
    sum.append(left, make('span', d.km ? `${d.km} km` : '', 'right'));
    box.append(sum);
    box.ontoggle = async () => {
      if (!box.open || box.children.length > 1) return;
      box.append(make('p', d.line));
      if (FEEL[r.feel]) box.append(make('p', FEEL[r.feel]));
      if (r.trend) box.append(make('p', `${Math.round(r.trend.watts)} W at ${r.trend.target} bpm`));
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
    exported(); trend();
  }
  function exported() {
    const last = store.get('exported', null);
    $('exported').textContent = `Stored only in this browser. ${last ? `Last export: ${new Date(last).toLocaleDateString()}.` : 'Not exported yet.'}`;
  }
  const refresh = () => { if ($('past').open && !$('past').hidden) show(); };

  $('past').ontoggle = refresh;
  $('pastAll').onclick = () => { all = true; show(); };
  addEventListener('resize', () => { if ($('past').open && !$('past').hidden) trend(); });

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
      if (added) onImport?.();
      $('pastMsg').textContent = added ? `Added ${added} ${added === 1 ? 'ride' : 'rides'}.` : 'Nothing new in this file.';
    } catch (e) { $('pastMsg').textContent = `Import failed: ${e.message}`; }
  };
  return { refresh, save };
}
