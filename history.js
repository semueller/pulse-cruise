// Ride curves: comparing rides, and the CSV backup. No browser APIs in here.
export const EVERY = 5; // seconds between saved rows
// One saved row: [seconds, heart rate, target bpm, watts, cadence, effort set, metres, (optional) target watts]; null = no reading.
export const [T, HR, TARGET, WATTS, CADENCE, EFFORT, METRES, TARGET_W] = [0, 1, 2, 3, 4, 5, 6, 7];

const RULES = { band: 3, settle: 60, settleNew: 180, gap: 15, most: 1200, least: 300 };

// Average watts while heart rate sits on target. To keep rides comparable, each stretch on target
// skips its first minute (heart rate lags effort), and only the first 20 minutes count (heart rate
// drifts up on long rides, which would make them look worse). After a change of target it takes
// three minutes, so the short bars of a program never count but its long plateaus do.
export function wattsOnTarget(rows) {
  const by = new Map(); let since = null, prev = null, changed = -Infinity;
  for (const r of rows) {
    const ok = r[HR] !== null && r[TARGET] !== null && r[WATTS] > 0 && Math.abs(r[HR] - r[TARGET]) <= RULES.band;
    if (prev && r[TARGET] !== prev[TARGET]) changed = r[T];
    const joined = prev && r[T] - prev[T] <= RULES.gap && r[TARGET] === prev[TARGET];
    if (!ok) since = null;
    else if (since === null || !joined) since = r[T];
    else if (r[T] - since > RULES.settle && r[T] - changed > RULES.settleNew) {
      const s = by.get(r[TARGET]) ?? { sum: 0, seconds: 0 }, dt = r[T] - prev[T];
      if (s.seconds < RULES.most) { s.sum += r[WATTS] * dt; s.seconds += dt; }
      by.set(r[TARGET], s);
    }
    prev = r;
  }
  const best = [...by].sort((a, b) => b[1].seconds - a[1].seconds)[0];
  return best && best[1].seconds >= RULES.least ? { target: best[0], watts: best[1].sum / best[1].seconds, seconds: best[1].seconds } : null;
}

// Targets within 2 bpm of each other are close enough to compare.
export const bucket = (target) => Math.round(target / 5) * 5;
export function trends(rides) {
  const out = new Map();
  for (const r of rides) if (r.trend) {
    const k = bucket(r.trend.target);
    out.set(k, [...(out.get(k) ?? []), { id: r.id, watts: r.trend.watts, seconds: r.trend.seconds }]);
  }
  for (const l of out.values()) l.sort((a, b) => a.id - b.id);
  return out;
}

const COLS = ['ride_start', 'elapsed_s', 'heart_rate_bpm', 'target_bpm', 'power_w', 'cadence_rpm', 'effort_set', 'distance_m', 'effort_unit', 'program', 'feel', 'target_w'];
export const FEEL = { easy: 'Felt too easy', right: 'Felt right', hard: 'Felt too hard' };
const cell = (v) => (v === null || v === undefined ? '' : String(Math.round(v * 10) / 10));

// One line per saved row. Rides without a curve get a single line holding their totals.
export function toCsv(rides, curves) {
  const lines = [COLS.join(',')];
  for (const r of [...rides].sort((a, b) => a.id - b.id)) {
    const c = curves.get(r.id), start = new Date(r.id).toISOString();
    const rows = c?.rows.length ? c.rows : [[r.seconds, null, null, r.power, null, r.level, r.metres]];
    const prog = r.mode === 'record' ? 'record' : (r.program ?? '');
    for (const row of rows) lines.push([start, ...row.slice(0, 7).map(cell), c?.unit ?? (r.level === null ? '' : 'level'), prog, r.feel ?? '', cell(row[TARGET_W])].join(','));
  }
  return `${lines.join('\n')}\n`;
}

const mean = (rows, i) => { const v = rows.map((r) => r[i]).filter((x) => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };

export function fromCsv(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  const sep = (lines[0] ?? '').includes(';') ? ';' : ','; // a German Excel saves with semicolons
  const split = (l) => l.split(sep).map((x) => x.trim().replace(/^"|"$/g, ''));
  const head = split(lines[0] ?? ''), at = COLS.map((c) => head.indexOf(c));
  if (at.slice(0, 9).includes(-1)) throw new Error('This is not a Pulse Cruise export.');
  const parseNum = (s) => { const v = Number(sep === ';' ? s.replace(',', '.') : s); return s === '' || !Number.isFinite(v) ? null : v; };
  const found = new Map();
  for (const l of lines.slice(1)) {
    const f = split(l), id = Date.parse(f[at[0]]);
    const n = at.slice(1, 8).map((i) => parseNum(f[i] ?? ''));
    const tw = at[11] >= 0 ? parseNum(f[at[11]] ?? '') : null;
    if (tw !== null) n.push(tw);
    if (!Number.isFinite(id) || n[T] === null) continue;
    const progCell = f[at[9]] ?? '', isRec = progCell.toLowerCase() === 'record';
    const g = found.get(id) ?? { unit: ['W', 'level', '%'].includes(f[at[8]]) ? f[at[8]] : '', program: /^P\d+$/.test(progCell) ? progCell : null, feel: Object.hasOwn(FEEL, f[at[10]] ?? '') ? f[at[10]] : null, wattsMode: false, recordMode: isRec, rows: [] };
    if (isRec) g.recordMode = true;
    if (tw !== null) g.wattsMode = true;
    g.rows.push(n); found.set(id, g);
  }
  return [...found].map(([id, { unit, program, feel, wattsMode, recordMode, rows }]) => {
    rows.sort((a, b) => a[T] - b[T]);
    const last = rows.at(-1);
    const mode = recordMode ? 'record' : wattsMode ? 'watts' : null;
    return {
      ride: { id, seconds: last[T], metres: last[METRES] ?? 0, power: mean(rows, WATTS), level: unit === 'level' ? mean(rows, EFFORT) : null, trend: mode ? null : wattsOnTarget(rows), entered: true, ...(program && { program }), ...(feel && { feel }), ...(mode && { mode }) },
      curve: rows.length > 1 ? { unit, rows } : null,
    };
  });
}
