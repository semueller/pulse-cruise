import { METHODS, methodOrder, plausibleHr } from './protocol.js';
import { CruiseController, RecordController } from './controller.js';
import { StepController } from './steps.js';
import { WattController } from './watts.js';
import { fitRider } from './fit.js';
import { Bike, Watch } from './ble.js';
import { ConsoleSync, StuckConsole, LevelReader } from './sync.js';
import { Totals, describe, saveRide, pending, clockText } from './totals.js';
import { EVERY, wattsOnTarget } from './history.js';
import { putCurve, allCurves } from './storage.js';
import { pastRides } from './past.js';
import { BASES, defaultZones, validZones, zoneOf, zoneText, zoneRange, zoneMiddle } from './zones.js';
import { PROGRAMS, NAMES, planAt, nextChange, share } from './programs.js';
import { paint } from './live.js';
import { drawCourse } from './charts.js';
import { Rider } from './simulator.js';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(`pulse:${k}`)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(`pulse:${k}`, JSON.stringify(v)); } catch { /* private mode */ } },
};
// ---------- diagnostics ----------
const VERSION = 22, RELEASED = '2027-01-02'; // the number matches the cache name in sw.js
// Kept on this device, because Android may reload the page after switching apps.
const lines = store.get('log', []).slice(-1000);
const saveLog = () => store.set('log', lines);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveLog(); });
addEventListener('pagehide', saveLog);
function log(msg) {
  lines.push(`${new Date().toTimeString().slice(0, 8)} ${msg}`);
  if (lines.length > 1500) lines.splice(300, 100); // keep the start: it describes the bike
  if ($('diag').open) $('log').textContent = lines.join('\n');
}
$('diag').ontoggle = () => { $('log').textContent = lines.join('\n') || 'Nothing yet.'; };
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(lines.join('\n')); $('copy').textContent = 'Copied'; } catch { $('copy').textContent = 'Select the text below to copy'; }
  setTimeout(() => { $('copy').textContent = 'Copy'; }, 2000);
};
log(`--- opened ${new Date().toLocaleString()}, version ${VERSION} (${RELEASED}) ---`);
if (store.get('version', VERSION) !== VERSION) log(`updated from version ${store.get('version')} to ${VERSION}`);
store.set('version', VERSION);
$('version').textContent = `Version ${VERSION}, released ${RELEASED}`;
// One banner at a time, the most important first. 'pause' is information, the others are warnings.
const ORDER = ['limit', 'stuck', 'lost', 'bike', 'cmd', 'nohr', 'watch', 'connect', 'pause'], alerts = {};
function warn(key, title, text = '') {
  if (title) alerts[key] = [title, text]; else delete alerts[key];
  const top = ORDER.find((k) => alerts[k]), [a, b] = alerts[top] ?? ['', ''], calm = top === 'pause';
  $('alert').className = calm ? 'calm' : ''; $('alert').setAttribute('role', calm ? 'group' : 'alert'); // its clock must not be read out every second
  $('alert').hidden = !top;
  if ($('alertTitle').textContent !== a) $('alertTitle').textContent = a;
  if ($('alertText').textContent !== b) $('alertText').textContent = b;
}

// ---------- state ----------
let bike, watch, demo = null, method = null, ctl = null, sent = null, sending = false;
let desired = null, rideStart = 0, elapsed = 0, vt = 0, lastBike = null, cadenceWorks = false, bikeInfo = {}, screen = 'setup';
const hr = { watch: null, bike: null };
let target = store.get('target', 125), ceiling = store.get('ceiling', 200), zones = store.get('zones', null);
const now = () => (demo ? vt : performance.now() / 1000);

// Two independent sources for "the rider pressed a button on the console", plus passive readers for Record mode.
let syncData = new ConsoleSync(), syncStatus = new ConsoleSync();
let levelFromData = new LevelReader({ max: 24, defaultScale: 1 }), levelFromStatus = new LevelReader({ max: 24, defaultScale: 10 });
let bikeLevel = null, bikeTargetW = null;
const stuck = new StuckConsole();
function noteBikeLevel(v, source) {
  if (v === null || v === bikeLevel) return;
  const prev = bikeLevel; bikeLevel = v;
  if (ctl?.passive || isRecord()) log(`bike level ${v} (${source})${prev !== null ? `, was ${prev}` : ''}`);
  if (ctl?.passive) { ctl.adopt(v); noteLevel(v); }
}
function consoleChange(sync, raw, source) {
  const v = METHODS[method] ? sync.report(raw, now()) : null;
  if (v === null || v === sent) return;
  log(`console changed to ${v} (${source}), app had ${sent}`);
  if (sending) return;
  sent = desired = v; syncData.v = v; syncStatus.v = v;
  if (ctl) ctl.adopt(v);
}
function onBikeData(d) {
  lastBike = now(); Object.assign(bikeInfo, d);
  if (ctl) totals.bike(d, now());
  if (d.cadence > 0) cadenceWorks = true;
  if (d.cadence !== undefined && !demo) {
    const was = stuck.stuck, is = stuck.report(d.cadence, now());
    if (is !== was) log(is ? `console looks stuck: cadence ${d.cadence} for 30 s` : 'console is alive again');
  }
  if (plausibleHr(d.hr)) hr.bike = { v: d.hr, t: now() };
  if (d.resistance !== undefined) {
    const hint = syncData.scale ?? (levelFromStatus.value !== null && d.resistance === levelFromStatus.value * 10 ? 10 : null);
    const lv = levelFromData.report(d.resistance, hint);
    if (ctl?.passive || isRecord()) noteBikeLevel(lv, 'data');
    else {
      bikeLevel = lv;
      if (METHODS[method]?.unit === 'level') { consoleChange(syncData, d.resistance, 'data'); checkLost(); }
    }
  }
}
// Sends the level again if the bike did not take it. Bikes that never report a usable level get three
// tries per command and no warning; others are asked until they follow.
function checkLost() {
  if (syncData.settled) warn('lost');
  if (!ctl || sending || !syncData.lost(now()) || (syncData.scale === null && syncData.tries >= 3)) return;
  syncData.tries++; log(`level ${syncData.v} did not arrive, bike reports ${syncData.last}; sending again (${syncData.tries})`);
  if (syncData.actual !== null && syncData.tries >= 2) warn('lost', 'Bike not following', `Still at ${syncData.actual}. Press ${syncData.actual > syncData.v ? '−' : '+'} on the bike.`);
  sent = null; push(desired);
}
// The watch itself wins over the bike's relayed value while it is fresh.
function reading() {
  if (hr.watch && now() - hr.watch.t < 5) return { ...hr.watch, from: 'from watch' };
  if (hr.bike && now() - hr.bike.t < 10) return { ...hr.bike, from: 'via bike' };
  return null;
}

// ---------- rides to enter in Garmin Connect ----------
let rides = store.get('rides', []), ride = null, totals = null, undoId = null, rows = [], bin = [];
let riderFit = store.get('rider', null);
function showRiderFit() {
  $('riderText').textContent = riderFit
    ? `Learned from ${riderFit.rides} ${riderFit.rides === 1 ? 'ride' : 'rides'}: ${riderFit.gain} bpm/W, ${riderFit.tau} s lag, ${riderFit.delay} s delay.`
    : 'Using default heart-rate response until enough varied rides are saved.';
  $('resetRider').hidden = !riderFit;
}
async function refreshRider(force = false) {
  if (!force && store.get('riderReset', false)) return;
  try {
    const curves = await allCurves();
    const ordered = [...curves.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c);
    const fit = fitRider(ordered);
    if (fit) {
      riderFit = fit; store.set('rider', fit); store.set('riderReset', false);
      log(`rider fit (${fit.rides} rides): gain ${fit.gain}, tau ${fit.tau}s, delay ${fit.delay}s, base ${fit.base}, rmse ${fit.rmse}`);
      showRiderFit(); past.refresh();
    }
  } catch (e) { log(`rider fit: ${e.message}`); }
}
$('resetRider').onclick = () => { riderFit = null; store.set('rider', null); store.set('riderReset', true); showRiderFit(); past.refresh(); };
const past = pastRides({ getRides: () => rides, setRides: (r) => { rides = r; store.set('rides', r); }, getZones: () => zones, getRiderFit: () => riderFit, store, onImport: () => refreshRider(true) });
// Averages the readings since the last row into one saved row.
function addRow() {
  if (!bin.length) return;
  const avg = (k) => { const v = bin.map((b) => b[k]).filter((x) => x !== null); return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null; };
  const rec = ride?.mode === 'record', wm = ride?.mode === 'watts';
  const row = [Math.round(elapsed * 10) / 10, avg('hr'), wm || rec ? null : goal(), avg('power'), avg('cadence'), bin.at(-1).effort, Math.round(totals.metres)];
  if (wm) row.push(goal());
  rows.push(row); bin = [];
}
let asked = false;
function record() {
  if (!ride || demo) return;
  const rec = ride.mode === 'record', avgLvl = totals.average('level');
  const unit = rec ? (avgLvl !== null ? 'level' : (METHODS[method]?.unit ?? '')) : METHODS[method].unit;
  const level = unit === 'level' ? avgLvl : null;
  rides = saveRide(rides, { ...ride, seconds: elapsed, metres: totals.metres, power: totals.average('power'), level, trend: rec || ride.mode === 'watts' ? null : wattsOnTarget(rows), entered: false });
  store.set('rides', rides);
  if (elapsed < 60) return;
  putCurve(ride.id, { unit, rows }).catch((e) => log(`saving the ride: ${e.message}`));
  if (!asked) { asked = true; navigator.storage?.persist?.().catch(() => { }); } // ask Chrome not to clear it
}
function showTodo() {
  const list = pending(rides), r = list[0];
  const home = screen === 'setup' || screen === 'ride';
  $('todo').hidden = !r || !(home || (screen === 'done' && !demo && r.id === ride?.id));
  $('undoBar').hidden = !undoId || !(home || screen === 'done');
  $('trends').hidden = !home; $('past').hidden = !home; past.refresh();
  if (!r) return;
  const d = describe(r);
  $('todoWhen').textContent = new Date(r.id).toLocaleString([], { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  $('todoKm').textContent = d.km ?? '--'; $('todoLine').textContent = d.line;
  $('todoOpen').textContent = d.km ? 'Copy distance, open Garmin' : 'Open Garmin'; $('todoNote').hidden = !d.note;
  $('todoMore').textContent = list.length > 1 ? `${list.length - 1} older ${list.length === 2 ? 'ride' : 'rides'} after this one.` : '';
}
async function copyText(text) { try { await navigator.clipboard.writeText(text); return true; } catch { return false; } }
$('todoOpen').onclick = async () => {
  const d = describe(pending(rides)[0]);
  if (d.km && !await copyText(d.km)) $('todoMore').textContent = 'Could not copy. Type the distance shown above.';
  // On Android ask for the Garmin app, with the website as the fallback.
  const web = 'https://connect.garmin.com/modern/activities';
  open(/Android/.test(navigator.userAgent)
    ? `intent://connect.garmin.com/modern/activities#Intent;scheme=https;package=com.garmin.android.apps.connectmobile;S.browser_fallback_url=${encodeURIComponent(web)};end` : web, '_blank');
};
$('todoNote').onclick = async () => {
  $('todoNote').textContent = await copyText(describe(pending(rides)[0]).note) ? 'Copied' : 'Could not copy';
  setTimeout(() => { $('todoNote').textContent = 'Copy note'; }, 1500);
};
function mark(id, entered) { rides = rides.map((r) => (r.id === id ? { ...r, entered } : r)); store.set('rides', rides); undoId = entered ? id : null; showTodo(); }
$('todoDone').onclick = () => mark(pending(rides)[0].id, true);
$('undo').onclick = () => mark(undoId, false);

// ---------- settings ----------
let limits = {};
function loadLimits() {
  const m = METHODS[method];
  const maxLvl = bike?.ranges?.level?.max > 3 ? bike.ranges.level.max : 24;
  levelFromData.max = levelFromStatus.max = maxLvl;
  $('maxRow').hidden = $('startRow').hidden = !m;
  $('retest').hidden = !!demo || !bike?.standard;
  if (!m) {
    limits = { min: 1, hardMax: maxLvl, max: 16, start: 3 };
    $('methodText').textContent = 'Recording only (no commands sent to the bike).';
    showSettings(); showRiderFit(); showProgram();
    return;
  }
  const r = bike?.ranges?.[m.unit];
  // Values from the bike are only trusted when they make sense for this unit.
  const min = r && r.min > m.min && r.min < m.start ? Math.ceil(r.min / m.step) * m.step : m.min;
  const hardMax = r && r.max > m.start ? r.max : { W: 300, level: 24, '%': 15 }[m.unit];
  limits = { min, hardMax, max: Math.min(m.max, hardMax), start: Math.max(m.start, min) };
  // The start is stored apart since it became the warm-up effort; older saved values are ignored.
  limits.max = store.get(`limits:${method}`, {}).max ?? limits.max; limits.start = Math.min(store.get(`warm:${method}`, limits.start), limits.max);
  document.querySelectorAll('.u').forEach((e) => { e.textContent = m.unit; });
  for (const id of ['max', 'start']) Object.assign($(id), { min, max: hardMax, step: m.step });
  $('methodText').textContent = `Controlled by: ${m.name.toLowerCase()}.`;
  showSettings(); showRiderFit(); showProgram();
}
function showSettings() { $('max').value = limits.max; $('start').value = limits.start; $('ceiling').value = ceiling; $('cool').value = coolBpm; if (!isWatts()) $('target').textContent = target; }
const num = (id, lo, hi, old) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : old; };
for (const id of ['max', 'start']) $(id).onchange = () => {
  if (!METHODS[method]) return;
  limits.max = num('max', limits.min + METHODS[method].step, limits.hardMax, limits.max);
  limits.start = num('start', limits.min, limits.max, limits.start);
  store.set(`limits:${method}`, { max: limits.max }); store.set(`warm:${method}`, limits.start);
  if (ctl) { ctl.max = limits.max; ctl.start = limits.start; }
  showSettings(); showProgram();
};
$('ceiling').onchange = () => { ceiling = Math.round(num('ceiling', 90, 220, ceiling)); store.set('ceiling', ceiling); setTarget(target); showSettings(); };
$('cool').onchange = () => { coolBpm = Math.round(num('cool', 80, 180, coolBpm)); store.set('cool', coolBpm); showSettings(); showProgram(); };
function setTarget(v) {
  target = Math.max(75, Math.min(ceiling - 5, v)); store.set('target', target);
  if (!isWatts()) $('target').textContent = target;
  if (ctl && !isWatts() && program === 'P1') ctl.setTarget(goal(), ceiling); else if (ctl) ctl.ceiling = ceiling; // a program follows in tick()
  showProgram();
}
function wattAt(effort) {
  const m = METHODS[method]; if (!m) return 80;
  return Math.round((m.idle ?? 0) + effort * m.watts);
}
function wBounds() {
  const m = METHODS[method];
  if (!m || !limits.max) return { min: 40, max: 300 };
  const lo = Math.max(25, Math.floor(wattAt(limits.min) / 5) * 5), hi = Math.max(lo + 20, Math.ceil(wattAt(limits.max) / 5) * 5);
  return { min: lo, max: hi };
}
function setWTarget(v) {
  const b = wBounds();
  wTarget = Math.max(b.min + 10, Math.min(b.max, Math.round(v / 5) * 5)); store.set('wTarget', wTarget);
  if (ctl && isWatts() && program === 'P1') ctl.setTarget(goal(), ceiling);
  showProgram();
}
function setWMin(v) {
  const b = wBounds();
  wEasy = Math.max(b.min, Math.min(wTarget - 10, Math.round(v / 5) * 5)); store.set('wEasy', wEasy);
  showProgram();
}
$('down').onclick = $('lvMaxDown').onclick = () => { anchor = null; if (isWatts()) setWTarget(gHi() - 5); else setTarget(target - 1); };
$('up').onclick = $('lvMaxUp').onclick = () => {
  anchor = null;
  if (isWatts()) {
    const b = wBounds(), top = gHi() + 5 > b.max;
    setWTarget(gHi() + 5);
    if (top) $('say').textContent = 'At your hardest effort setting. Raise it in Settings for more watts.';
    return;
  }
  const top = target + 1 > ceiling - 5;
  setTarget(target + 1);
  if (top) $('zoneHint').textContent = $('say').textContent = 'The target must stay 5 below your safety limit. Raise the limit in Settings.';
};

// ---------- programs ----------
const savedMode = store.get('mode', 'hr');
let mode = ['hr', 'watts', 'record'].includes(savedMode) ? savedMode : 'hr';
let wTarget = store.get('wTarget', 110), wEasy = store.get('wEasy', 75);
let program = store.get('program', 'P1'), easy = store.get('easy', 105), minutes = Math.min(60, store.get('minutes', 32)), cycles = store.get('cycles', 1), barKey = null;
let cooling = false, extra = 0, progTime = 0, warmTime = 0, coolTime = 0; // where this ride stands; `extra` cycles are added on the way
if (!PROGRAMS[program]) program = 'P1';
const isWatts = () => mode === 'watts', isRecord = () => mode === 'record';
const low = () => Math.min(easy, target - 5);
let coolBpm = store.get('cool', 127);
const cool = () => Math.min(coolBpm, program === 'P1' ? target - 5 : low());
const gHi = () => (isWatts() ? Math.min(wBounds().max, Math.max(wBounds().min + 10, wTarget)) : target);
const wLow = () => Math.max(wBounds().min, Math.min(wEasy, gHi() - 10));
const wCool = () => Math.max(wBounds().min, Math.min(program === 'P1' ? gHi() - 15 : wLow(), Math.round(wattAt(limits.start ?? 3) / 5) * 5));
const gStep = () => (isWatts() ? 5 : 1), gLo = () => (isWatts() ? wLow() : low()), gCool = () => (isWatts() ? wCool() : cool());
const laps = () => cycles + extra, planSeconds = () => minutes * 60 * laps();
// The current bar. After the last one, or when the rider asks for it, comes the cooldown.
const plan = () => (cooling ? { done: true, bpm: gCool() } : planAt(program, Math.min(progTime, planSeconds() - 0.01), minutes * 60, gLo(), gHi(), laps(), gStep()));
// The heart rate or watts to aim for right now: the steady target, or the current bar of the program.
const goal = () => (program !== 'P1' ? plan().bpm : cooling ? gCool() : gHi());
const estLevel = (w) => {
  const m = METHODS[method]; if (!m || m.unit === 'W') return 'W';
  const v = Math.min(limits.max ?? m.max, Math.max(limits.min ?? m.min, Math.round((w - (m.idle ?? 0)) / m.watts / m.step) * m.step));
  return m.unit === 'level' ? `W, ~level ${v}` : `W, ~${v}%`;
};
const barsSvg = (id) => `<svg class="bars" viewBox="0 0 64 20" preserveAspectRatio="none" aria-hidden="true">${(PROGRAMS[id]?.map((b) => 1 + 4 * share(id, b)) ?? Array(16).fill(3)).map((b, i) => `<rect x="${i * 4}" y="${20 - b * 4}" width="3" height="${b * 4}"/>`).join('')}</svg>`;
function showProgram() {
  const steady = program === 'P1', bars = PROGRAMS[program], wm = isWatts(), rec = isRecord();
  $('modeHr').setAttribute('aria-pressed', !wm && !rec);
  $('modeWatts').setAttribute('aria-pressed', wm);
  $('modeRecord').setAttribute('aria-pressed', rec);
  $('recordBox').hidden = !rec;
  $('recordControlWarn').hidden = !(rec && bike && !bike.passive && !demo);
  $('zones').hidden = $('zoneHint').hidden = wm || rec;
  $('targets').hidden = $('progHead').hidden = $('progBtn').hidden = rec;
  if (rec) $('progList').hidden = true;
  $('progName').textContent = `${program} ${NAMES[program]}`; $('progBars').innerHTML = barsSvg(program);
  $('progChange').textContent = $('progList').hidden ? 'Change' : 'Close';
  if (!rec && wm) {
    const lo = gLo(), hi = gHi();
    $('target').textContent = hi; $('targetLabel').textContent = `${steady ? 'target' : 'max'}, ${estLevel(hi)}`;
    $('min').textContent = lo; $('minLabel').textContent = `min, ${estLevel(lo)}`;
  } else if (!rec) {
    $('target').textContent = target; $('targetLabel').textContent = `${steady ? 'target' : 'max'}, ${zoneText(target, zones)}`;
    $('min').textContent = low(); $('minLabel').textContent = `min, ${zoneText(low(), zones)}`;
    const from = zoneOf(steady ? target : low(), zones), to = zoneOf(target, zones);
    [...$('zones').children].forEach((b, i) => { b.setAttribute('aria-pressed', i + 1 >= from && i + 1 <= to); b.querySelector('small').textContent = i < 4 ? `${zones[i]}–${zones[i + 1] - 1}` : `${zones[4]}+`; });
    $('zoneHint').textContent = steady ? 'Tap a zone to aim for its middle.' : anchor ? 'Tap a second zone to widen the range.' : 'Tap one zone, or two for a range.';
  }
  $('minBox').hidden = steady || rec; $('targets').classList.toggle('two', !steady && !rec);
  $('progSet').hidden = $('total').hidden = steady || rec;
  $('go').textContent = rec ? 'Start recording' : steady ? 'Start' : 'Start warm-up';
  const all = minutes * cycles + (wm ? 6 : 7); // a usual warm-up and cooldown take about that long
  $('minutesOut').textContent = minutes; $('cyclesOut').textContent = cycles; $('cyclesLabel').textContent = cycles === 1 ? 'cycle' : 'cycles'; $('totalOut').textContent = all < 60 ? `~${all} min` : `~${Math.floor(all / 60)} h ${all % 60} min`;
  if (!steady && !rec) $('progInfo').textContent = `${clockText((minutes * 60) / bars.length)} per bar.${!wm && program === 'P12' ? ' Hearts lag behind changes this fast, so expect to fall a little short at both ends. A longer cycle helps.' : wm ? ' Heart rate is still protected by your safety limit.' : ''}`;
  for (const b of $('progList').children) b.setAttribute('aria-pressed', b.dataset.id === program);
  if (screen === 'live') paintLive();
}
function pickMode(next) {
  if (next !== 'record' && !demo && !METHODS[method]) {
    if (!bike?.standard) {
      warn('connect', 'This device does not offer standard bike control. Stay in Record mode to log rides.');
      return;
    }
    mode = next; store.set('mode', mode); bike.passive = false; queue = []; show('test');
    return;
  }
  warn('connect'); mode = next; store.set('mode', mode); anchor = null; showProgram();
}
$('modeHr').onclick = () => pickMode('hr');
$('modeWatts').onclick = () => pickMode('watts');
$('modeRecord').onclick = () => pickMode('record');
$('disconnectForConsole').onclick = () => { bike?.close(); bike = null; show('setup'); };
for (const id of ['P1', ...Object.keys(PROGRAMS)]) {
  const b = document.createElement('button'); b.className = id === 'P1' ? 'prog steady' : 'prog'; b.dataset.id = id;
  b.innerHTML = id === 'P1' ? `<span><strong>P1 Steady</strong><small>Hold one target</small></span>${barsSvg(id)}` : `${barsSvg(id)}${id}<small>${NAMES[id]}</small>`;
  b.onclick = () => { program = id; store.set('program', id); $('progList').hidden = true; $('progBtn').setAttribute('aria-expanded', false); showProgram(); };
  $('progList').append(b);
}
$('progBtn').onclick = () => { const open = $('progList').hidden; $('progList').hidden = !open; $('progBtn').setAttribute('aria-expanded', open); $('progChange').textContent = open ? 'Close' : 'Change'; };
function setMinutes(v) { minutes = Math.max(8, Math.min(60, v)); store.set('minutes', minutes); showProgram(); }
function setCycles(v) { cycles = Math.max(1, Math.min(15, v)); store.set('cycles', cycles); showProgram(); }
$('minutesDown').onclick = () => setMinutes(minutes - 2);
$('minutesUp').onclick = () => setMinutes(minutes + 2);
$('cyclesDown').onclick = () => setCycles(cycles - 1);
$('cyclesUp').onclick = () => setCycles(cycles + 1);
// Holding any of the − / + buttons repeats it; the release then does not count as one more tap.
for (const b of document.querySelectorAll('.target button, .step button')) {
  let wait, repeat, held = false;
  const end = () => { clearTimeout(wait); clearInterval(repeat); };
  b.addEventListener('pointerdown', () => { held = false; end(); wait = setTimeout(() => { held = true; repeat = setInterval(() => b.onclick(), 120); }, 450); });
  for (const e of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(e, end);
  b.addEventListener('contextmenu', (e) => e.preventDefault());
  b.addEventListener('click', (e) => { if (held) { held = false; e.stopImmediatePropagation(); } }, true);
}
// Zone buttons: one tap picks a zone, a second tap on another one stretches the range to it.
let anchor = null;
for (let n = 1; n <= 5; n++) {
  const b = document.createElement('button'); b.className = 'zone'; b.innerHTML = `Z${n}<small></small>`; b.setAttribute('aria-label', `Zone ${n}`);
  b.onclick = () => {
    if (program === 'P1') { setTarget(zoneMiddle(n, zones)); return; }
    const r = zoneRange(anchor ?? n, n, zones); anchor = anchor === null ? n : null;
    setTarget(r.max); setMin(r.min);
  };
  $('zones').append(b);
}
function setMin(v) { easy = Math.max(70, Math.min(target - 5, v)); store.set('easy', easy); showProgram(); }
$('minDown').onclick = $('lvMinDown').onclick = () => { anchor = null; if (isWatts()) setWMin(wLow() - 5); else setMin(low() - 1); };
$('minUp').onclick = $('lvMinUp').onclick = () => { anchor = null; if (isWatts()) setWMin(wLow() + 5); else setMin(low() + 1); };

// First run, and later from Settings: safety limit, maximum and zones.
const zoneInputs = [...document.querySelectorAll('.z')];
const basis = () => BASES[$('inBasis').value];
function showBasis() { const b = basis(); $('inName').textContent = `${b.name[0].toUpperCase()}${b.name.slice(1)}, bpm`; $('inHint').textContent = b.hint; }
function openIntro() {
  const saved = store.get('basis', { kind: 'max', value: '' }), z = store.get('zones', null);
  $('inCeiling').value = ceiling; $('inBasis').value = saved.kind; $('inValue').value = saved.value; showBasis();
  zoneInputs.forEach((e, i) => { e.value = z?.[i] ?? ''; }); $('inError').textContent = ''; show('intro');
}
const basisValue = () => { const v = Math.round(Number($('inValue').value)), b = basis(); return v >= b.min && v <= b.max ? v : null; };
function fillZones() { $('inError').textContent = ''; const v = basisValue(); zoneInputs.forEach((e, i) => { e.value = v ? basis().from(v)[i] : ''; }); }
$('inValue').oninput = fillZones;
$('inBasis').onchange = () => { $('inValue').value = ''; showBasis(); fillZones(); };
$('inSave').onclick = () => {
  const c = Math.round(Number($('inCeiling').value)), v = basisValue(), b = basis();
  const z = v && [...zoneInputs.map((e) => Math.round(Number(e.value))), b.from(v)[5]];
  const bad = !(c >= 90 && c <= 220) ? 'Enter a safety limit between 90 and 220.' : !v ? `Enter your ${b.name}, between ${b.min} and ${b.max}.` : !validZones(z) ? 'Each zone must start above the one before.' : '';
  $('inError').textContent = bad; if (bad) { if (bad.startsWith('Each')) $('inZones').open = true; return; }
  ceiling = c; zones = z; store.set('ceiling', c); store.set('zones', z); store.set('basis', { kind: $('inBasis').value, value: v });
  setTarget(target); showSettings(); show(method || bike || demo ? 'ride' : 'setup');
};
$('editHr').onclick = () => { if (!ctl) openIntro(); };

// ---------- connecting ----------
function show(id) {
  screen = id; for (const s of ['intro', 'setup', 'test', 'ride', 'live', 'done']) $(s).hidden = s !== id;
  $('settings').hidden = id !== 'ride'; $('diag').hidden = id === 'live'; document.body.classList.toggle('riding', id === 'live');
  $('exitDemo').hidden = !(id === 'ride' && demo);
  if (id === 'done') { $('done').insertBefore($('todo'), $('doneFoot')); $('done').insertBefore($('undoBar'), $('doneFoot')); }
  else { const p = $('setup').parentNode; p.insertBefore($('todo'), $('intro')); p.insertBefore($('undoBar'), $('intro')); }
  showTodo(); scrollTo(0, 0);
}
const cancelled = (e) => e.name === 'NotFoundError' && /cancel|chooser/i.test(e.message);

async function connectBike(all, passive = isRecord()) {
  warn('connect');
  if (!navigator.bluetooth) return warn('connect', 'This browser cannot use Bluetooth. Open this page in Chrome.');
  $('connectBike').disabled = $('connectRecord').disabled = true;
  $(passive ? 'connectRecord' : 'connectBike').textContent = 'Connecting…';
  try {
    bike?.close();
    bikeLevel = bikeTargetW = null;
    levelFromData = new LevelReader({ max: 24, defaultScale: 1 });
    levelFromStatus = new LevelReader({ max: 24, defaultScale: 10 });
    bike = new Bike({
      passive, log, onData: onBikeData, onRun: consoleRun,
      onTarget: (s) => {
        if (s.kind === 'W' && s.raw !== bikeTargetW) {
          bikeTargetW = s.raw;
          if (ctl?.passive || isRecord()) log(`bike target power ${s.raw} W`);
        }
        if (s.kind === 'level') {
          const lv = levelFromStatus.report(s.raw, syncStatus.scale);
          if (ctl?.passive || isRecord()) noteBikeLevel(lv, 'status');
          else {
            bikeLevel = lv;
            if (METHODS[method]?.unit === 'level') consoleChange(syncStatus, s.raw, 'status');
          }
        } else if (!ctl?.passive && !isRecord() && METHODS[method]?.unit === s.kind) {
          consoleChange(syncStatus, s.raw, 'status');
        }
      },
      onStatus: (s) => {
        warn('bike', s === 'reconnecting' ? 'Lost the bike' : '', 'Reconnecting. It keeps its last level.');
        if (s === 'connected') { sent = null; if (!ctl && desired !== null && !bike.passive && !isRecord()) push(desired); }
      },
    });
    await bike.connect(all);
    method = store.get(`method:${bike.name}`, null);
    if (!METHODS[method]) method = null;
    if (passive) {
      loadLimits(); show('ride');
    } else if (!bike.standard) {
      warn('connect', 'Connected, but this device does not offer standard bike control. Use "Record a bike workout" to log rides passively, or open Diagnostics.');
      $('diag').open = true;
    } else if (method) {
      loadLimits(); show('ride');
    } else {
      show('test');
    }
  } catch (e) {
    log(`connect: ${e.name}: ${e.message}`);
    if (!cancelled(e)) warn('connect', `Could not connect (${e.message}). Check that Kinomap is closed and the bike is on, then try again.`);
  }
  $('connectBike').disabled = $('connectRecord').disabled = false;
  $('connectBike').textContent = 'Connect bike';
  $('connectRecord').textContent = 'Record a bike workout';
}
$('connectBike').onclick = () => connectBike(false);
$('connectRecord').onclick = () => { mode = 'record'; store.set('mode', mode); connectBike(false, true); };
$('connectAll').onclick = () => connectBike(true);

$('connectWatch').onclick = async () => {
  warn('watch');
  if (watch) { watch.close(); watch = null; hr.watch = null; $('connectWatch').textContent = 'Connect watch directly'; return; }
  const w = new Watch({ log, onHr: (v) => { hr.watch = { v, t: now() }; }, onStatus: (s) => warn('watch', s === 'reconnecting' ? 'Lost the watch' : '', 'Reconnecting.') });
  try { await w.connect(); watch = w; $('connectWatch').textContent = 'Disconnect watch'; } catch (e) {
    log(`watch: ${e.name}: ${e.message}`);
    if (!cancelled(e)) warn('watch', 'Could not connect to the watch. It may only talk to one device at a time, and the bike may already have it.');
  }
};

// ---------- control test ----------
let queue = [];
async function runTest() {
  $('testGo').hidden = true; $('testAnswer').hidden = true;
  while (queue.length) {
    const id = queue[0], [low, high] = METHODS[id].test;
    try {
      $('testText').textContent = 'Keep pedalling steadily. Making it easy…';
      const a = await bike.setEffort(id, low);
      if (a !== 'ok' && a !== 'no answer') { log(`${id}: ${a}`); queue.shift(); continue; }
      await sleep(8000);
      $('testText').textContent = 'Now making it harder. Keep the same pace…';
      const b = await bike.setEffort(id, high);
      await sleep(8000);
      log(`test ${id}: ${a}/${b}, bike reports ${JSON.stringify(bikeInfo)}`);
      $('testText').textContent = 'Did pedalling get clearly harder just now?';
      $('testAnswer').hidden = false;
      return;
    } catch (e) {
      $('testText').textContent = `The test was interrupted (${e.message}).`; $('testGo').textContent = 'Try again'; $('testGo').hidden = false; return;
    }
  }
  $('testText').textContent = 'The bike did not respond to any standard command. Open Diagnostics and copy the record; it shows what the bike does speak.';
  $('testGo').textContent = 'Test again'; $('testGo').hidden = false; $('diag').open = true;
}
$('testGo').onclick = () => { if (!queue.length) queue = methodOrder(bike.targetFlags); runTest(); };
$('testNo').onclick = async () => { const id = queue.shift(); $('testAnswer').hidden = true; log(`test ${id}: no change felt`); try { await bike.setEffort(id, METHODS[id].test[0]); } catch { /* next method reports it */ } runTest(); };
$('testYes').onclick = async () => {
  method = queue[0]; queue = []; $('testAnswer').hidden = true; log(`test ${method}: works`);
  store.set(`method:${bike.name}`, method); loadLimits();
  try { await bike.setEffort(method, limits.start); } catch { /* reconnect handles it */ }
  show('ride');
};
$('retest').onclick = () => {
  if (demo) return;
  queue = []; $('testText').textContent = 'Pedal steadily; the app makes the bike easy, then harder, and asks whether you felt it.';
  $('testGo').textContent = 'Start pedalling and test'; $('testGo').hidden = false; $('testAnswer').hidden = true; show('test');
};

// ---------- riding ----------
let wake = null;
async function keepAwake() { try { if (!wake || wake.released) wake = await navigator.wakeLock?.request('screen'); } catch { /* low battery */ } }
document.addEventListener('visibilitychange', () => { if (!document.hidden && ctl) keepAwake(); });

let paused = null; // a stopped ride that can be continued
let curve = [], barGoals = [], inRange = 0, peak = 0, warmFrom = null, coolFrom = null, began = false, stillSince = null, shown = null, lit = null, adjusting = false;
const phase = () => (cooling ? 'cool' : (ctl ?? paused?.ctl)?.warming ? 'warm' : 'ride');
function start(fromBike = false) {
  const rec = paused ? !!paused.ctl?.passive : isRecord();
  if (paused) {
    ctl = paused.ctl; rideStart += now() - paused.at;
    if (!rec) Object.assign(ctl, { max: limits.max, start: limits.start });
    ctl.setTarget(rec ? null : goal(), ceiling); ctl.resume(); totals.resume();
  } else {
    cooling = false; extra = progTime = warmTime = coolTime = inRange = peak = 0; barKey = warmFrom = coolFrom = null; curve = []; barGoals = []; began = false;
    if (rec) {
      ctl = new RecordController({ ceiling });
      if (bikeLevel !== null) ctl.adopt(bikeLevel);
      ride = { id: Date.now(), mode: 'record' };
    } else {
      ctl = isWatts()
        ? new WattController({ ...METHODS[method], ...limits, target: goal(), ceiling, warmup: program !== 'P1' })
        : new (program === 'P1' ? CruiseController : StepController)({ ...METHODS[method], ...limits, target: goal(), ceiling, lo: low(), hi: target, warmup: true, rider: riderFit });
      ride = { id: Date.now(), ...(program !== 'P1' && { program }), ...(isWatts() && { mode: 'watts' }) };
    }
    rideStart = now(); elapsed = 0;
    totals = new Totals(); rows = []; bin = [];
  }
  stuck.reset(); paused = null; sent = null; undoId = null; shown = lit = stillSince = null; keepAwake(); warn('pause');
  if (bike) {
    if (rec) { bike.passive = true; bike.riding = false; }
    else { bike.passive = false; bike.riding = true; if (!fromBike) bike.start().catch((e) => log(`start: ${e.message}`)); }
  }
  anchor = null; $('progList').hidden = true; $('progBtn').setAttribute('aria-expanded', false); $('progChange').textContent = 'Change'; lastTick = now(); show('live'); paintLive();
}
async function stop(fromBike = false) {
  const wasPassive = !!ctl?.passive;
  paused = { ctl, at: now() }; ctl = null; lit = null; addRow(); record(); wake?.release?.(); wake = null;
  for (const k of ['cmd', 'stuck', 'lost', 'limit', 'nohr']) warn(k);
  $('say').textContent = 'Paused'; paintLive();
  if (bike) bike.riding = false;
  if (wasPassive) return;
  await push(limits.min);
  if (!bike || fromBike) return;
  for (let i = 0; sending && i < 60; i++) await sleep(50);
  if (!ctl) await bike.pause().catch((e) => log(`stop: ${e.message}`));
}
function finish() {
  if (ctl) stop();
  paused = null; warn('pause'); showDone(); show('done'); drawDone();
  if (!demo && elapsed >= 60) setTimeout(() => refreshRider(), 300);
}
$('go').onclick = () => start();
$('lvStop').onclick = () => { if (ctl) stop(); };
$('lvContinue').onclick = () => { if (paused) start(); };
$('lvEnd').onclick = $('lvFinish').onclick = finish;
$('lvBegin').onclick = () => { if (ctl?.warming) { log('warm-up ended by hand'); ctl.begin(); paintLive(); } };
$('lvCool').onclick = () => { if (!paused) return; if (paused.ctl.warming) paused.ctl.begin(); cooling = true; coolTime = 0; coolFrom = null; barKey = null; start(); };
// From the cooldown back into the program, or into another cycle once it is done.
$('lvMore').onclick = () => {
  if (!ctl || !cooling) return;
  if (program !== 'P1' && progTime >= planSeconds()) { extra++; log(`added a cycle, now ${laps()}`); }
  cooling = false; coolFrom = null; barKey = null; if (program === 'P1') ctl.setTarget(goal(), ceiling); paintLive();
};
function consoleRun(kind) {
  if (!['ride', 'live', 'done'].includes(screen) || (kind === 'start') === !!ctl) return;
  if (kind === 'start') start(true); else stop(true);
}
// The rider changes the level on the screen. It counts like a change on the bike's console.
const blocked = () => !ctl || ctl.passive || ['too-high', 'stuck', 'not-pedalling'].includes(ctl.state);
function press(d) {
  if (blocked()) return;
  const { step } = METHODS[method], v = Math.min(limits.max, Math.max(limits.min, Math.round((ctl.out + d * step) / step) * step));
  if (v === ctl.out) return;
  log(`${v} ${METHODS[method].unit} set on the screen`); ctl.adopt(v); push(v); noteLevel(v); paintLive();
}
$('lvHarder').onclick = () => press(1);
$('lvEasier').onclick = () => press(-1);
// Lights the level up for a few seconds. Several steps in one direction count as one change.
function noteLevel(v) {
  if (shown !== null && v !== shown) {
    const dir = v > shown ? 'up' : 'down', same = lit && lit.dir === dir && performance.now() < lit.until;
    lit = { dir, was: same ? lit.was : shown, until: performance.now() + 4000 };
    const u = METHODS[method]?.unit;
    $('say').textContent = u === 'level' ? `Level ${v}, was ${lit.was}` : `${v} ${u}, was ${lit.was}`;
  }
  shown = v;
}

async function push(v) {
  desired = v;
  if (sending) return;
  sending = true;
  try {
    while (desired !== sent) {
      const value = desired;
      const r = demo ? 'ok' : await bike.setEffort(method, value);
      if (r !== 'ok' && r !== 'no answer') throw new Error(r);
      sent = value; warn('cmd');
      for (const s of [syncData, syncStatus]) s.sent(value, now());
    }
  } catch (e) {
    log(`effort: ${e.message}`);
    if (!alerts.bike) warn('cmd', `The bike did not accept the last change (${e.message}). Trying again.`);
    await sleep(2000);
  }
  sending = false;
  if (!ctl && desired !== sent && bike?.device?.gatt.connected) push(desired);
}

function tick() {
  if (demo) demoStep();
  const r = reading(), t = now();
  if (ctl) {
    // Some consoles go silent when you stop, so silence counts as not pedalling.
    const cadence = !cadenceWorks ? undefined : t - lastBike > 5 ? 0 : bikeInfo.cadence;
    const live = lastBike !== null && t - lastBike < 5, livePower = live ? bikeInfo.power : undefined;
    const dt = Math.max(0, t - lastTick); lastTick = t;
    if (ctl.passive) {
      const o = ctl.update({ t, hr: r?.v, hrT: r?.t, cadence, level: bikeLevel }), still = o.state === 'not-pedalling';
      if (!still) { began = true; progTime += dt; }
      stillSince = still ? stillSince ?? t : null;
      warn('limit', o.state === 'too-high' ? `Over your safety limit of ${ceiling}` : '', 'Recording only — ease off on the bike.');
      for (const k of ['stuck', 'nohr', 'lost', 'cmd']) warn(k);
      elapsed = t - rideStart;
      if (o.output !== null) { noteLevel(o.output); totals.add('level', o.output, t); }
      if (r) peak = Math.max(peak, r.v);
      if (!still) { curve.push([progTime, r?.v ?? null, null, o.output ?? 0, livePower ?? null]); if (curve.length > 14400) curve.shift(); }
      bin.push({ hr: r?.v ?? null, power: livePower ?? null, cadence: live ? bikeInfo.cadence ?? null : null, effort: o.output });
      if (elapsed - (rows.at(-1)?.[0] ?? 0) >= EVERY - 0.5) addRow();
      if (t - lastSave > 15) { lastSave = t; record(); }
    } else {
      const moving = ctl.state !== 'not-pedalling' && ctl.state !== 'stuck', steady = program === 'P1', wm = isWatts();
      if (cooling) coolTime += dt; else if (moving) { if (ctl.warming) warmTime += dt; else progTime += dt; } // the program waits while you do
      if (!steady && !cooling && progTime >= planSeconds()) { cooling = true; coolTime = 0; coolFrom = null; progTime = planSeconds(); }
      if (steady) { if (ctl.target !== goal()) ctl.setTarget(goal(), ceiling); } else {
        const p = plan(), key = p.done ? 'done' : `${p.cycle}/${p.bar}`;
        if (!wm) { ctl.range(p.done ? p.bpm - 10 : low(), p.done ? p.bpm + 5 : target); ctl.ended = p.done; }
        if (key !== barKey || p.bpm !== ctl.target) { barKey = key; ctl.moveTo(p.bpm); }
        if (!p.done) barGoals[(p.cycle - 1) * p.of + p.bar - 1] = p.bpm;
      }
      const o = ctl.update({ t, hr: r?.v, hrT: r?.t, power: livePower, cadence, stuck: stuck.stuck }), still = o.state === 'not-pedalling';
      if (!still) began = true;
      stillSince = still ? stillSince ?? t : null;
      warn('stuck', stuck.stuck ? 'Bike looks stuck' : '', 'Press Pause, wait 5 seconds, then Continue.');
      warn('limit', o.state === 'too-high' ? `Over your safety limit of ${ceiling}` : '', 'Bike is at its easiest. Pedal slowly.');
      warn('nohr', o.state === 'no-hr' ? 'No heart rate' : '', 'Staying easy. Is the watch broadcasting?');
      elapsed = t - rideStart; push(o.output); noteLevel(o.output); totals.add('level', o.output, t);
      if (r) peak = Math.max(peak, r.v);
      if (!cooling && !ctl.warming && moving) {
        const g = goal(); curve.push([progTime, r?.v ?? null, g, o.output, livePower ?? null]); if (curve.length > 14400) curve.shift();
        if (wm) { if (livePower !== undefined && (steady ? Math.abs(livePower - g) <= 10 : livePower >= gLo() - 10 && livePower <= gHi() + 10)) inRange += dt; }
        else if (r && (steady ? Math.abs(r.v - g) <= 3 : r.v >= low() - 3 && r.v <= target + 3)) inRange += dt;
      }
      if (ctl.warming && r) warmFrom ??= r.v;
      if (cooling && r) coolFrom ??= r.v;
      bin.push({ hr: r?.v ?? null, power: livePower ?? null, cadence: live ? bikeInfo.cadence ?? null : null, effort: o.output });
      if (elapsed - (rows.at(-1)?.[0] ?? 0) >= EVERY - 0.5) addRow(); // half a second of timer slack
      if (t - lastSave > 15) { lastSave = t; record(); } // survives a closed tab
    }
  }
  if (screen === 'live') paintLive(r);
  if (screen === 'ride') {
    const on = demo || bike?.device?.gatt.connected;
    $('bikeState').textContent = demo ? 'Demo rider, 10 times as fast' : on ? (bike?.passive ? 'Bike connected (record only)' : 'Bike connected') : 'Bike not connected'; $('bikeState').className = on ? 'ok' : '';
    $('hrState').textContent = r ? `Heart rate ${r.v} ${r.from}` : 'No heart rate yet'; $('hrState').className = r ? 'ok' : '';
  }
}
let timer = setInterval(tick, 1000), lastSave = 0, lastTick = 0;

// Everything the ride screen shows.
function paintLive(r = reading()) {
  const c = ctl ?? paused?.ctl; if (!c) return;
  const rec = !!c.passive;
  const t = now(), steady = program === 'P1', wm = !rec && isWatts(), ph = rec ? 'ride' : phase(), p = steady || rec ? null : plan(), aim = rec ? null : goal(), m = METHODS[method], state = ctl?.state;
  const still = stillSince !== null && ctl;
  warn('pause', paused || still ? (began ? `Paused for ${clockText(t - (paused?.at ?? stillSince))}` : 'Start pedalling') : '', paused ? 'Press Continue, or start on the bike.' : began ? 'Pedal to carry on where you were.' : rec ? 'Recording begins when you do.' : steady ? 'The ride begins when you do.' : 'The warm-up begins when you do.');
  if (lit && performance.now() > lit.until) lit = null;
  const fresh = lastBike !== null && t - lastBike < 5, liveW = fresh && bikeInfo.power !== undefined ? Math.round(bikeInfo.power) : null;
  const hrZone = r ? zoneOf(r.v, zones) : 0;
  if (rec) {
    const avgW = totals?.average('power');
    const curLvl = c.out ?? bikeLevel;
    paint({
      phase: 'ride', paused: !!paused, recording: true, steady: true, adjusting: false,
      name: 'Recording ride',
      info: bikeTargetW ? ['bike target ', `${bikeTargetW}`, ' W'] : avgW !== null && avgW !== undefined ? ['avg ', `${Math.round(avgW)}`, ' W'] : [],
      main: r?.v ?? null, over: state === 'too-high' || (r?.v ?? 0) >= ceiling,
      goal: null, tol: 3, zone: hrZone,
      zoneLabel: hrZone > 0 ? `Z${hrZone}` : '',
      goalLabel: 'bike in control',
      clock: [clockText(progTime), 'recorded'],
      aside: ['highest', '', peak ? `${peak} bpm` : '--'],
      strip: null, done: 0, showMeter: false, progress: 0,
      level: curLvl ?? '--', levelName: 'Bike level', canEasier: false, canHarder: false, tone: lit?.dir ?? '',
      note: lit ? `was ${lit.was}` : 'read only',
      stat0Label: 'watts',
      stats: [liveW ?? '--', fresh && bikeInfo.cadence !== undefined ? Math.round(bikeInfo.cadence) : '--', (totals.metres / 1000).toLocaleString([], { minimumFractionDigits: 1, maximumFractionDigits: 1 })],
      lo: 0, hi: 0, more: '',
      course: course(true),
    });
    return;
  }
  const lost = !!alerts.lost, urgent = !!(alerts.limit || alerts.stuck || alerts.lost || alerts.bike);
  const unit = m?.unit === 'level' ? 'Level' : m?.unit === 'W' ? 'Watts' : 'Hill, %', at = Math.min(progTime, planSeconds() - 0.01);
  const change = steady ? null : nextChange(program, at, minutes * 60, gLo(), gHi(), laps(), gCool(), gStep()), gap = r ? Math.abs(aim - r.v) : null;
  const toGo = wm
    ? (ph === 'warm' ? `${clockText(Math.ceil(Math.max(0, (c.warmSecs ?? 180) - (c.warm ?? 0))))} to go` : r && r.v > cool() ? `${r.v - cool()} bpm over cool` : 'easy spin')
    : (gap === null ? 'no heart rate' : (ph === 'warm' ? r.v < aim : r.v > aim) ? `${gap} bpm to go` : ph === 'warm' ? 'goal reached' : 'cooled down');
  const complete = !steady && progTime >= planSeconds(), bars = PROGRAMS[program], from = warmFrom ?? 80;
  if (paused || ph !== 'ride' || urgent) adjusting = false;
  const curLevel = ctl ? ctl.out : limits.min, canPress = !blocked();
  const showMeter = ph === 'warm' || (ph === 'cool' && steady);
  const progress = ph === 'warm'
    ? (wm ? (c.warm ?? 0) / Math.max(1, c.warmSecs ?? 180) : (r ? (r.v - from) / Math.max(1, aim - from) : 0))
    : (r && coolFrom ? (coolFrom - r.v) / Math.max(1, coolFrom - cool()) : 0);
  paint({
    phase: ph, paused: !!paused, steady, adjusting, name: `${program} ${NAMES[program]}${wm ? ' · W' : ''}`,
    info: ph === 'warm' ? ['', `${minutes * laps()}`, ' min program'] : ph === 'cool' ? ['highest ', peak || '--', ' bpm'] : steady ? [] : [laps() > 1 ? `Cycle ${p.cycle} / ${laps()}, ` : `Bar ${p.bar} / ${p.of}, `, clockText(Math.ceil(planSeconds() - progTime)), ' left'],
    main: wm ? liveW : (r?.v ?? null), over: state === 'too-high' || (r?.v ?? 0) >= ceiling,
    goal: aim, tol: wm ? 5 : 3, zone: hrZone,
    zoneLabel: wm ? (r ? `${r.v} · Z${hrZone}` : 'W') : (hrZone > 0 ? `Z${hrZone}` : ''),
    goalLabel: wm ? 'goal, W' : (zoneOf(aim, zones) ? `goal, Z${zoneOf(aim, zones)}` : 'goal'),
    clock: ph === 'warm' ? [clockText(warmTime), 'warm-up'] : ph === 'cool' ? [clockText(coolTime), 'cooldown'] : steady ? [clockText(progTime), 'time']
      : [clockText(Math.ceil(change.left)), change.left > p.left + 1 ? `left at ${aim}${wm ? ' W' : ''}` : 'left in bar'], // bars of the same height count as one
    aside: ph !== 'ride' ? ['', '', toGo] : steady ? ['on target', '', clockText(inRange)] : [change.last ? 'Cooldown' : 'Next', change.bpm > aim ? 'up' : change.bpm < aim ? 'down' : '', `${change.bpm}${wm ? ' W' : ''}`],
    strip: steady ? null : bars.map((b) => 0.28 + 0.72 * share(program, b)), done: steady ? 0 : cooling ? (complete ? bars.length : Math.floor((at / (minutes * 60 / bars.length)) % bars.length)) : p.bar - 1,
    showMeter, progress,
    level: curLevel, levelName: unit, canEasier: canPress && curLevel > limits.min, canHarder: canPress && curLevel < limits.max, tone: lost ? 'off' : lit?.dir ?? '',
    note: lost ? `bike at ${syncData.actual}` : lit ? `was ${lit.was}` : state === 'at-max' || state === 'at-max-step' ? 'hardest' : ctl?.held ? 'held' : '',
    stat0Label: wm ? 'bpm' : 'watts',
    stats: [wm ? (r?.v ?? '--') : (liveW ?? '--'), fresh && bikeInfo.cadence !== undefined ? Math.round(bikeInfo.cadence) : '--', (totals.metres / 1000).toLocaleString([], { minimumFractionDigits: 1, maximumFractionDigits: 1 })],
    lo: gLo(), hi: gHi(),
    more: steady ? `Back to ${gHi()} ${wm ? 'W' : 'bpm'}` : complete ? `+1 cycle, ${minutes} min` : 'Back to program',
    course: course(ph === 'ride'),
  });
}
$('lvAdjust').onclick = () => { adjusting = !adjusting; paintLive(); };
// The chart: goal line, heart rate and level (or dual-axis watts + heart rate). Bars already ridden keep the goal they had.
function course(running) {
  const at = progTime, rideMode = ride?.mode ?? mode, wm = rideMode === 'watts', rec = rideMode === 'record';
  const unit = rec ? 'level' : METHODS[method]?.unit === 'level' ? 'level' : METHODS[method]?.unit === 'W' ? 'watts' : 'hill';
  const common = { running, unit, mode: rideMode, ceiling, maxEffort: rec ? null : limits.max, nowAt: at, hrBounds: [zones[0], zones[3]] };
  if (rec) {
    const total = running || !at ? Math.max(600, Math.ceil((at + 60) / 300) * 300) : Math.max(60, at);
    return { goals: [], total, curve, lo: zones[0], hi: zones[3], band: [zones[0], zones[3]], marks: [], ...common };
  }
  if (program !== 'P1') {
    const n = PROGRAMS[program].length, len = (minutes * 60) / n, cur = Math.floor(at / len);
    const goals = Array.from({ length: n * laps() }, (_, k) => ({ from: k * len, to: (k + 1) * len, bpm: (k < cur && barGoals[k]) || planAt(program, (k + 0.5) * len, minutes * 60, gLo(), gHi(), laps(), gStep()).bpm }));
    return { goals, total: planSeconds(), curve, lo: gLo(), hi: gHi(), band: [gLo(), gHi()], marks: [gHi(), gLo()], ...common };
  }
  const goals = [], total = running || !at ? Math.max(600, Math.ceil((at + 60) / 300) * 300) : at;
  for (const [t, , g] of curve) { const b = goals.at(-1); if (b?.bpm === g) b.to = t; else { if (b) b.to = t; goals.push({ from: b ? t : 0, to: t, bpm: g }); } }
  if (total > at) goals.push({ from: at, to: total, bpm: gHi() });
  const tol = wm ? 5 : 3, pad = wm ? 15 : 10;
  return { goals, total, curve, lo: gHi() - pad, hi: gHi() + pad, band: [gHi() - tol, gHi() + tol], marks: [gHi()], ...common };
}
const redraw = () => { if (screen === 'live') paintLive(); else if (screen === 'done') drawDone(); };
addEventListener('resize', redraw);

// ---------- after the ride ----------
let doneCourse = null;
const drawDone = () => { if (doneCourse) drawCourse($('doneCourse'), doneCourse); };
function showDone() {
  const rec = ride?.mode === 'record', steady = program === 'P1', wm = ride?.mode === 'watts', saved = !demo && elapsed >= 60;
  doneCourse = course(false);
  const u = wm ? 'W' : 'bpm', avgW = totals?.average('power');
  $('doneWhat').textContent = `${rec ? 'Recorded ride' : `${program} ${NAMES[program]}, ${steady ? `${gHi()} ${u}` : `${gLo()} to ${gHi()} ${u}`}`}${demo ? '. A demo, so not saved.' : saved ? '' : '. Under a minute, so not saved.'}`;
  $('doneTime').textContent = clockText(elapsed); $('donePeak').textContent = peak || '--';
  $('doneIn').textContent = rec ? (avgW !== null && avgW !== undefined ? `${Math.round(avgW)}` : '--') : `${Math.round(inRange / 60)} of ${Math.round(progTime / 60)}`;
  $('doneInLabel').textContent = rec ? 'avg watts' : steady ? 'min on target' : 'min in range';
  $('feelBox').hidden = $('doneExport').hidden = !saved; $('doneMsg').textContent = ''; showFeel();
}
const showFeel = () => { for (const b of $('feel').children) b.setAttribute('aria-pressed', b.dataset.v === ride?.feel); };
for (const b of $('feel').children) b.onclick = () => {
  ride.feel = ride.feel === b.dataset.v ? undefined : b.dataset.v;
  rides = rides.map((x) => (x.id === ride.id ? { ...x, feel: ride.feel } : x)); store.set('rides', rides); showFeel();
};
$('doneExport').onclick = async () => { $('doneMsg').textContent = await past.save(); };
$('doneNew').onclick = () => { show('ride'); showProgram(); };

// ---------- demo ----------
$('demo').onclick = () => {
  demo = new Rider({ rest: 62, gain: 0.7, drift: 0.05 }); method = 'res16'; warn('connect'); loadLimits(); show('ride');
  $('connectWatch').hidden = true; $('retest').hidden = true;
  clearInterval(timer); timer = setInterval(tick, 100);
};
$('exitDemo').onclick = () => {
  demo = null; method = null; hr.bike = null; lastBike = null; bikeInfo = {}; bikeLevel = bikeTargetW = null;
  $('connectWatch').hidden = false; $('retest').hidden = false;
  clearInterval(timer); timer = setInterval(tick, 1000); show('setup');
};
function demoStep() {
  vt += 1;
  const simRec = ctl?.passive || (!ctl && isRecord());
  const lvl = simRec ? [2, 3, 4, 5, 3][Math.floor((vt / 90) % 5)] : (sent ?? 1);
  const watts = METHODS.res16.idle + METHODS.res16.watts * lvl;
  onBikeData({ hr: demo.step(ctl ? watts : 40), power: watts, resistance: lvl, cadence: 80 + Math.round(3 * Math.sin(vt / 7)), speed: 27 + watts / 50 });
}
if (validZones(zones)) { showProgram(); showTodo(); } else { zones = defaultZones(200); showProgram(); openIntro(); } // the numbers in between are never used before setup is saved
showRiderFit(); if (!riderFit) refreshRider();
if ('serviceWorker' in navigator && location.hostname !== 'localhost') {
  const sw = navigator.serviceWorker, updating = !!sw.controller;
  sw.register('sw.js').then((r) => {
    // An app opened from the home screen may resume without loading anything, so ask then too.
    document.addEventListener('visibilitychange', () => { if (!document.hidden) r.update().catch(() => { }); });
  }).catch((e) => log(`offline support: ${e.message}`));
  // A new version took over: load it, unless that would interrupt a ride or drop the bike.
  sw.addEventListener('controllerchange', () => { if (updating && !ctl && !bike?.device?.gatt.connected && !demo && $('intro').hidden) location.reload(); });
}
