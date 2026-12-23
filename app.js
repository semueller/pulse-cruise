import { METHODS, methodOrder, plausibleHr } from './protocol.js';
import { CruiseController } from './controller.js';
import { StepController } from './steps.js';
import { Bike, Watch } from './ble.js';
import { ConsoleSync, StuckConsole } from './sync.js';
import { Totals, describe, saveRide, pending, clockText } from './totals.js';
import { EVERY, wattsOnTarget } from './history.js';
import { putCurve } from './storage.js';
import { pastRides } from './past.js';
import { BASES, defaultZones, validZones, zoneOf, zoneText, zoneRange, zoneMiddle } from './zones.js';
import { PROGRAMS, NAMES, planAt, barBpm } from './programs.js';
import { Rider } from './simulator.js';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(`pulse:${k}`)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(`pulse:${k}`, JSON.stringify(v)); } catch { /* private mode */ } },
};
const SAY = {
  starting: 'Starting.', 'waiting-hr': 'Waiting for your heart rate. Holding effort.',
  'no-hr': 'No heart rate signal. Staying at an easy effort.', 'not-pedalling': 'Paused. Pedal to continue.',
  'too-high': 'Over your safety limit. Easiest setting until you are back at target.',
  raising: 'Bringing you up to target.', lowering: 'Easing off to bring you down.', 'on-target': 'On target.',
  'at-max': 'At your hardest effort setting, still below target.', 'at-min': 'At the easiest setting, still above target.',
  holding: 'Holding this effort.', 'guard-high': 'One step easier, to stay below your max.', 'guard-low': 'One step harder, to stay above your min.',
  'at-max-step': 'At your hardest effort setting. This bar would need more.', stuck: 'Staying at the easiest setting.', warming: 'Warming up. The program starts when you reach its first bar.',
};

// ---------- diagnostics ----------
const VERSION = 17, RELEASED = '2026-12-23'; // the number matches the cache name in sw.js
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
const alerts = {};
function warn(key, text) {
  if (text) alerts[key] = text; else delete alerts[key];
  const all = Object.values(alerts);
  $('alert').hidden = !all.length;
  if ($('alert').textContent !== all.join(' ')) $('alert').textContent = all.join(' ');
}

// ---------- state ----------
let bike, watch, demo = null, method = null, ctl = null, sent = null, sending = false;
let desired = null, rideStart = 0, elapsed = 0, vt = 0, lastBike = null, cadenceWorks = false, bikeInfo = {}, history = [];
const hr = { watch: null, bike: null };
let target = store.get('target', 125), ceiling = store.get('ceiling', 200), zones = store.get('zones', null);
const now = () => (demo ? vt : performance.now() / 1000);

// Two independent sources for "the rider pressed a button on the console".
let syncData = new ConsoleSync(), syncStatus = new ConsoleSync(), noticeUntil = 0;
const stuck = new StuckConsole();
function consoleChange(sync, raw, source) {
  const v = METHODS[method] ? sync.report(raw, now()) : null;
  if (v === null || v === sent) return;
  log(`console changed to ${v} (${source}), app had ${sent}`);
  if (sending) return;
  sent = desired = v; syncData.v = v; syncStatus.v = v;
  if (!ctl) return;
  ctl.adopt(v); noticeUntil = now() + 6;
  $('state').textContent = `Following your change on the bike: ${v} ${METHODS[method].unit}.`;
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
  if (d.resistance !== undefined && METHODS[method]?.unit === 'level') { consoleChange(syncData, d.resistance, 'data'); checkLost(); }
}
// Sends the level again if the bike did not take it. Bikes that never report a usable level get three
// tries per command and no warning; others are asked until they follow.
function checkLost() {
  if (syncData.settled) warn('lost');
  if (!ctl || sending || !syncData.lost(now()) || (syncData.scale === null && syncData.tries >= 3)) return;
  syncData.tries++; log(`level ${syncData.v} did not arrive, bike reports ${syncData.last}; sending again (${syncData.tries})`);
  if (syncData.actual !== null && syncData.tries >= 2) warn('lost', `The bike is not following: the app asked for level ${syncData.v}, the bike is at ${syncData.actual}. Change it on the bike, or slow down.`);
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
const past = pastRides({ getRides: () => rides, setRides: (r) => { rides = r; store.set('rides', r); }, store });
// Averages the readings since the last row into one saved row.
function addRow() {
  if (!bin.length) return;
  const avg = (k) => { const v = bin.map((b) => b[k]).filter((x) => x !== null); return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null; };
  rows.push([Math.round(elapsed * 10) / 10, avg('hr'), goal(), avg('power'), avg('cadence'), bin.at(-1).effort, Math.round(totals.metres)]); bin = [];
}
let asked = false;
function record() {
  if (!ride || demo) return;
  const level = METHODS[method].unit === 'level' ? totals.average('level') : null;
  rides = saveRide(rides, { ...ride, seconds: elapsed, metres: totals.metres, power: totals.average('power'), level, trend: wattsOnTarget(rows), entered: false });
  store.set('rides', rides);
  if (elapsed < 60) return;
  putCurve(ride.id, { unit: METHODS[method].unit, rows }).catch((e) => log(`saving the ride: ${e.message}`));
  if (!asked) { asked = true; navigator.storage?.persist?.().catch(() => {}); } // ask Chrome not to clear it
}
function showTodo() {
  const list = pending(rides), r = list[0];
  const busy = !!ctl || !$('test').hidden || !$('intro').hidden;
  $('todo').hidden = !r || busy;
  $('undoBar').hidden = !undoId || !!ctl;
  $('past').hidden = busy; past.refresh();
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
  const m = METHODS[method], r = bike?.ranges?.[m.unit];
  // Values from the bike are only trusted when they make sense for this unit.
  const min = r && r.min > m.min && r.min < m.start ? Math.ceil(r.min / m.step) * m.step : m.min;
  const hardMax = r && r.max > m.start ? r.max : { W: 300, level: 24, '%': 15 }[m.unit];
  limits = { min, hardMax, max: Math.min(m.max, hardMax), start: Math.max(m.start, min) };
  // The start is stored apart since it became the warm-up effort; older saved values are ignored.
  limits.max = store.get(`limits:${method}`, {}).max ?? limits.max; limits.start = Math.min(store.get(`warm:${method}`, limits.start), limits.max);
  document.querySelectorAll('.u').forEach((e) => { e.textContent = m.unit; });
  for (const id of ['max', 'start']) Object.assign($(id), { min, max: hardMax, step: m.step });
  $('methodText').textContent = `Controlled by: ${m.name.toLowerCase()}.`;
  showSettings();
}
function showSettings() { $('max').value = limits.max; $('start').value = limits.start; $('ceiling').value = ceiling; $('cool').value = coolBpm; $('target').textContent = target; }
const num = (id, lo, hi, old) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : old; };
for (const id of ['max', 'start']) $(id).onchange = () => {
  limits.max = num('max', limits.min + METHODS[method].step, limits.hardMax, limits.max);
  limits.start = num('start', limits.min, limits.max, limits.start);
  store.set(`limits:${method}`, { max: limits.max }); store.set(`warm:${method}`, limits.start);
  if (ctl) { ctl.max = limits.max; ctl.start = limits.start; }
  showSettings();
};
$('ceiling').onchange = () => { ceiling = Math.round(num('ceiling', 90, 220, ceiling)); store.set('ceiling', ceiling); setTarget(target); showSettings(); };
$('cool').onchange = () => { coolBpm = Math.round(num('cool', 80, 180, coolBpm)); store.set('cool', coolBpm); showSettings(); showProgram(); };
function setTarget(v) {
  target = Math.max(75, Math.min(ceiling - 5, v)); store.set('target', target);
  $('target').textContent = target;
  if (ctl && program === 'P1') ctl.setTarget(target, ceiling); else if (ctl) ctl.ceiling = ceiling; // a program follows in tick()
  showProgram();
}
$('down').onclick = () => { anchor = null; setTarget(target - 1); };
$('up').onclick = () => {
  anchor = null;
  if (target + 1 > ceiling - 5) $('state').textContent = 'The target must stay 5 below your safety limit. Raise the limit in Settings.';
  setTarget(target + 1);
};

// ---------- programs ----------
let program = store.get('program', 'P1'), easy = store.get('easy', 105), minutes = Math.min(60, store.get('minutes', 32)), cycles = store.get('cycles', 1), progTime = 0, barKey = null, coolSince = null;
if (!PROGRAMS[program]) program = 'P1';
const low = () => Math.min(easy, target - 5);
let coolBpm = store.get('cool', 127);
const cool = () => Math.min(coolBpm, low());
// After the last bar comes the cooldown, until the rider stops.
const plan = (t) => { const p = planAt(program, t, minutes * 60, low(), target, cycles); return p.done ? { ...p, bpm: cool() } : p; };
const planSeconds = () => minutes * 60 * cycles;
// The heart rate to aim for right now: the steady target, or the current bar of the program.
const goal = () => (program === 'P1' ? target : plan(progTime).bpm);
const barsSvg = (id) => `<svg class="bars" viewBox="0 0 64 20" preserveAspectRatio="none" aria-hidden="true">${(PROGRAMS[id] ?? Array(16).fill(3)).map((b, i) => `<rect x="${i * 4}" y="${20 - b * 4}" width="3" height="${b * 4}"/>`).join('')}</svg>`;
function showProgram() {
  const steady = program === 'P1', bars = PROGRAMS[program];
  $('progName').innerHTML = `${program}, ${NAMES[program].toLowerCase()}${barsSvg(program)}`;
  $('targetLabel').textContent = `${steady ? 'target' : 'max'}, ${zoneText(target, zones)}`;
  $('min').textContent = low(); $('minLabel').textContent = `min, ${zoneText(low(), zones)}`;
  $('minBox').hidden = steady; $('targets').classList.toggle('two', !steady);
  const from = zoneOf(steady ? target : low(), zones), to = zoneOf(target, zones);
  [...$('zones').children].forEach((b, i) => { b.setAttribute('aria-pressed', i + 1 >= from && i + 1 <= to); b.querySelector('small').textContent = i < 4 ? `${zones[i]}–${zones[i + 1] - 1}` : `${zones[4]}+`; });
  $('zoneHint').textContent = steady ? 'Tap a zone to aim for its middle.' : anchor ? 'Tap a second zone to widen the range.' : 'Tap one zone, or two for a range.';
  $('progSet').hidden = steady;
  $('minutesOut').textContent = minutes; $('cyclesOut').textContent = cycles; $('cyclesLabel').textContent = cycles === 1 ? 'cycle' : 'cycles'; $('totalOut').textContent = minutes * cycles < 60 ? `${minutes * cycles} min` : `${Math.floor((minutes * cycles) / 60)} h ${(minutes * cycles) % 60} min`;
  if (!steady) $('progInfo').textContent = `${barBpm(Math.min(...bars), low(), target)} to ${barBpm(Math.max(...bars), low(), target)} bpm, ${clockText((minutes * 60) / bars.length)} per bar. Effort stays the same for a whole bar, and your heart rate follows. The clock starts after the warm-up, once you reach the first bar; a cooldown at ${cool()} bpm follows.${program === 'P12' ? ' Hearts lag behind changes this fast, so expect to fall a little short at both ends. A longer cycle helps.' : ''}`;
  for (const b of $('progList').children) b.setAttribute('aria-pressed', b.dataset.id === program);
  draw();
}
for (const id of ['P1', ...Object.keys(PROGRAMS)]) {
  const b = document.createElement('button'); b.className = 'prog'; b.dataset.id = id; b.innerHTML = `${barsSvg(id)}${id}<small>${NAMES[id]}</small>`;
  b.onclick = () => { program = id; store.set('program', id); $('progList').hidden = true; $('progBtn').setAttribute('aria-expanded', false); planChanged(); };
  $('progList').append(b);
}
$('progBtn').onclick = () => { const open = $('progList').hidden; $('progList').hidden = !open; $('progBtn').setAttribute('aria-expanded', open); };
function setMinutes(v) { minutes = Math.max(8, Math.min(60, v)); store.set('minutes', minutes); planChanged(); }
function setCycles(v) { cycles = Math.max(1, Math.min(15, v)); store.set('cycles', cycles); planChanged(); }
$('minutesDown').onclick = () => setMinutes(minutes - 2);
$('minutesUp').onclick = () => setMinutes(minutes + 2);
$('cyclesDown').onclick = () => setCycles(cycles - 1);
$('cyclesUp').onclick = () => setCycles(cycles + 1);
// Holding any of the − / + buttons repeats it; the release then does not count as one more tap.
for (const b of document.querySelectorAll('.target button')) {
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
$('minDown').onclick = () => { anchor = null; setMin(low() - 1); };
$('minUp').onclick = () => { anchor = null; setMin(low() + 1); };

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
  setTarget(target); showSettings(); show(method ? 'ride' : 'setup');
};
$('editHr').onclick = () => { if (!ctl) openIntro(); };

// A different plan means a new ride; the stopped one is already saved.
function planChanged() {
  if (paused) { paused = null; history = []; elapsed = 0; $('go').textContent = 'Start'; $('fresh').hidden = true; $('state').textContent = 'Ready when you are.'; }
  progTime = 0; showProgram();
}

// ---------- connecting ----------
function show(id) { for (const s of ['intro', 'setup', 'test', 'ride']) $(s).hidden = s !== id; $('settings').hidden = id !== 'ride'; showTodo(); }
const cancelled = (e) => e.name === 'NotFoundError' && /cancel|chooser/i.test(e.message);

async function connectBike(all) {
  warn('connect');
  if (!navigator.bluetooth) return warn('connect', 'This browser cannot use Bluetooth. Open this page in Chrome.');
  $('connectBike').disabled = true; $('connectBike').textContent = 'Connecting…';
  try {
    bike?.close();
    bike = new Bike({ log, onData: onBikeData, onRun: consoleRun, onTarget: (s) => { if (METHODS[method]?.unit === s.kind) consoleChange(syncStatus, s.raw, 'status'); }, onStatus: (s) => {
      warn('bike', s === 'reconnecting' ? 'Lost the bike. Reconnecting; it keeps its last effort until then.' : '');
      if (s === 'connected') { sent = null; if (!ctl && desired !== null) push(desired); } // send the effort again after a reconnect
    } });
    await bike.connect(all);
    if (!bike.standard) {
      warn('connect', 'Connected, but this device does not offer standard bike control. If it was the right one, open Diagnostics and copy the record.');
      $('diag').open = true;
    } else {
      method = store.get(`method:${bike.name}`, null);
      if (METHODS[method]) { loadLimits(); show('ride'); } else { method = null; show('test'); }
    }
  } catch (e) {
    log(`connect: ${e.name}: ${e.message}`);
    if (!cancelled(e)) warn('connect', `Could not connect (${e.message}). Check that Kinomap is closed and the bike is on, then try again.`);
  }
  $('connectBike').disabled = false; $('connectBike').textContent = 'Connect bike';
}
$('connectBike').onclick = () => connectBike(false);
$('connectAll').onclick = () => connectBike(true);

$('connectWatch').onclick = async () => {
  warn('watch');
  if (watch) { watch.close(); watch = null; hr.watch = null; $('connectWatch').textContent = 'Connect watch directly'; return; }
  const w = new Watch({ log, onHr: (v) => { hr.watch = { v, t: now() }; }, onStatus: (s) => warn('watch', s === 'reconnecting' ? 'Lost the watch. Reconnecting.' : '') });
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
  if (demo) return; if (ctl) stop();
  queue = []; $('testText').textContent = 'Pedal steadily; the app makes the bike easy, then harder, and asks whether you felt it.';
  $('testGo').textContent = 'Start pedalling and test'; $('testGo').hidden = false; $('testAnswer').hidden = true; show('test');
};

// ---------- riding ----------
let wake = null;
async function keepAwake() { try { if (!wake || wake.released) wake = await navigator.wakeLock?.request('screen'); } catch { /* low battery */ } }
document.addEventListener('visibilitychange', () => { if (!document.hidden && ctl) keepAwake(); });

let paused = null; // a stopped ride that can be continued
function start(fromBike = false) {
  if (paused) {
    ctl = paused.ctl; rideStart += now() - paused.at;
    Object.assign(ctl, { max: limits.max, start: limits.start }); ctl.setTarget(goal(), ceiling); ctl.resume(); totals.resume();
  } else {
    progTime = 0; barKey = null;
    ctl = new (program === 'P1' ? CruiseController : StepController)({ ...METHODS[method], ...limits, target: goal(), ceiling, lo: low(), hi: target, warmup: true }); coolSince = null;
    rideStart = now(); elapsed = 0; history = [];
    ride = { id: Date.now(), ...(program !== 'P1' && { program }) }; totals = new Totals(); rows = []; bin = [];
  }
  stuck.reset(); paused = null; sent = null; undoId = null; keepAwake(); showTodo();
  if (bike) { bike.riding = true; if (!fromBike) bike.start().catch((e) => log(`start: ${e.message}`)); }
  anchor = null; $('editHr').disabled = true; $('picker').hidden = true; lastTick = now();
  $('go').textContent = 'Stop'; $('go').classList.add('quiet'); $('fresh').hidden = true; $('retest').disabled = true;
}
async function stop(fromBike = false) {
  paused = { ctl, at: now() }; ctl = null; addRow(); record(); showTodo(); wake?.release?.(); wake = null; warn('cmd'); warn('stuck'); warn('lost');
  $('editHr').disabled = false; $('picker').hidden = false; $('planNow').hidden = true;
  $('retest').disabled = false; $('go').textContent = 'Continue'; $('go').classList.remove('quiet'); $('fresh').hidden = false;
  $('state').textContent = fromBike ? 'Stopped from the bike.' : 'Stopped. Bike set to easy.';
  if (bike) bike.riding = false;
  await push(limits.min);
  if (!bike || fromBike) return;
  for (let i = 0; sending && i < 60; i++) await sleep(50);
  if (!ctl) await bike.pause().catch((e) => log(`stop: ${e.message}`));
}
$('go').onclick = () => (ctl ? stop() : start());
$('fresh').onclick = () => { paused = null; start(); };
function consoleRun(kind) {
  if ($('ride').hidden || (kind === 'start') === !!ctl) return;
  if (kind === 'start') start(true); else stop(true);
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
  $('hr').textContent = r ? r.v : '--'; $('hrSource').textContent = r ? `${r.from}, ${zoneText(r.v, zones)}` : '';
  if (ctl) {
    // Some consoles go silent when you stop, so silence counts as not pedalling.
    const cadence = !cadenceWorks ? undefined : t - lastBike > 5 ? 0 : bikeInfo.cadence;
    if (program !== 'P1') {
      if (!ctl.warming && ctl.state !== 'not-pedalling' && ctl.state !== 'stuck') progTime += Math.max(0, t - lastTick); // the program waits while you do
      const p = plan(progTime);
      const key = p.done ? 'done' : `${p.cycle}/${p.bar}`;
      if (p.done) coolSince ??= progTime;
      ctl.range(p.done ? p.bpm - 10 : low(), p.done ? p.bpm + 5 : target); ctl.ended = p.done;
      if (key !== barKey || p.bpm !== ctl.target) { barKey = key; ctl.moveTo(p.bpm); }
      $('planNow').hidden = false;
      $('planNow').textContent = ctl.warming ? `Warm-up to ${p.bpm} bpm, then the program starts.` : p.done ? `Program done. Cooldown at about ${p.bpm} bpm, ${clockText(progTime - coolSince)} so far. Stop when you like.` : `This bar: about ${p.bpm} bpm, ${zoneText(p.bpm, zones)}. Bar ${p.bar} of ${p.of}${cycles > 1 ? `, cycle ${p.cycle} of ${cycles}` : ''}, next in ${clockText(Math.ceil(p.left))}.`;
    }
    lastTick = t;
    const o = ctl.update({ t, hr: r?.v, hrT: r?.t, cadence, stuck: stuck.stuck });
    warn('stuck', stuck.stuck ? 'The bike looks stuck: its cadence has not changed for 30 seconds, so the brake may not be moving. Press Stop, wait 5 seconds, then Continue.' : '');
    elapsed = t - rideStart; push(o.output); totals.add('level', o.output, t);
    const live = lastBike !== null && t - lastBike < 5;
    bin.push({ hr: r?.v ?? null, power: live ? bikeInfo.power ?? null : null, cadence: live ? bikeInfo.cadence ?? null : null, effort: o.output });
    if (elapsed - (rows.at(-1)?.[0] ?? 0) >= EVERY - 0.5) addRow(); // half a second of timer slack
    if (t - lastSave > 15) { lastSave = t; record(); } // survives a closed tab
    if (t > noticeUntil || o.state === 'too-high') $('state').textContent = SAY[o.state];
    history.push({ t: elapsed, hr: r?.v ?? null, u: o.output, g: ctl.target });
    if (history.length > 7200) history.shift();
    $('effort').textContent = `${o.output} ${METHODS[method].unit}`;
    draw();
  }
  const fresh = lastBike !== null && t - lastBike < 5;
  $('power').textContent = fresh && bikeInfo.power !== undefined ? `${bikeInfo.power} W` : '--';
  $('cadence').textContent = fresh && bikeInfo.cadence !== undefined ? Math.round(bikeInfo.cadence) : '--';
  $('time').textContent = clockText(elapsed);
}
let timer = setInterval(tick, 1000), lastSave = 0, lastTick = 0;

// Two strips on one time axis: heart rate with its target line, effort below.
function draw() {
  const c = $('chart'), w = c.clientWidth, h = c.clientHeight, k = devicePixelRatio || 1;
  if (!w) return;
  c.width = w * k; c.height = h * k;
  const g = c.getContext('2d'); g.scale(k, k); g.font = '12px system-ui'; g.textBaseline = 'middle';
  const left = 34, split = 128, ahead = program === 'P1' ? 0 : Math.max(0, planSeconds() - progTime), span = Math.max(300, elapsed + ahead), X = (t) => left + (t / span) * (w - left);
  const seen = history.map((p) => p.hr).filter(Boolean);
  // Goal line: what was asked so far, then what is still to come.
  const goals = history.map((p) => [p.t, p.g]);
  if (program === 'P1') goals.push([elapsed, target], [span, target]);
  else { for (let t = progTime; t < planSeconds(); t += 5) goals.push([elapsed + t - progTime, plan(t).bpm]); }
  const lo = Math.min(target - 25, low() - 5, ...(program === 'P1' ? [] : [cool() - 5]), ...seen) - 3, hi = Math.max(target + 12, ...seen) + 3, Y = (v) => split - 10 - ((v - lo) / (hi - lo)) * (split - 18);
  g.strokeStyle = '#ffc857'; g.setLineDash([5, 5]); g.beginPath();
  goals.forEach(([t, b], i) => { if (i) g.lineTo(X(t), Y(goals[i - 1][1])); g[i ? 'lineTo' : 'moveTo'](X(t), Y(b)); });
  g.stroke(); g.setLineDash([]);
  g.fillStyle = '#ffc857'; g.fillText(target, 0, Y(target)); if (program !== 'P1') g.fillText(low(), 0, Y(low()));
  g.strokeStyle = '#eef5f1'; g.lineWidth = 2; g.beginPath(); let pen = false;
  for (const p of history) { if (p.hr === null) { pen = false; continue; } g[pen ? 'lineTo' : 'moveTo'](X(p.t), Y(p.hr)); pen = true; }
  g.stroke();
  const base = h - 4, top = split + 16, U = (u) => base - (u / (limits.max || 1)) * (base - top);
  g.fillStyle = '#a3bab4'; g.fillText('effort', left, split + 6);
  if (history.length) {
    g.fillStyle = '#4c7a72'; g.beginPath(); g.moveTo(X(history[0].t), base); let last = history[0].u;
    for (const p of history) { g.lineTo(X(p.t), U(last)); g.lineTo(X(p.t), U(p.u)); last = p.u; }
    g.lineTo(X(history.at(-1).t), base); g.fill();
  }
}
addEventListener('resize', draw);

// ---------- demo ----------
$('demo').onclick = () => {
  demo = new Rider({ rest: 72, gain: 0.5 }); method = 'power'; warn('connect'); loadLimits(); show('ride');
  $('connectWatch').hidden = true; $('retest').hidden = true; $('state').textContent = 'Demo with a simulated rider, at 10 times normal speed.';
  clearInterval(timer); timer = setInterval(tick, 100);
};
function demoStep() {
  vt += 1; const watts = sent ?? 25;
  onBikeData({ hr: demo.step(watts), power: watts, cadence: 70 });
}
if (validZones(zones)) { showProgram(); showTodo(); } else { zones = defaultZones(200); showProgram(); openIntro(); } // the numbers in between are never used before setup is saved
if ('serviceWorker' in navigator && location.hostname !== 'localhost') {
  const sw = navigator.serviceWorker, updating = !!sw.controller;
  sw.register('sw.js').then((r) => {
    // An app opened from the home screen may resume without loading anything, so ask then too.
    document.addEventListener('visibilitychange', () => { if (!document.hidden) r.update().catch(() => {}); });
  }).catch((e) => log(`offline support: ${e.message}`));
  // A new version took over: load it, unless that would interrupt a ride or drop the bike.
  sw.addEventListener('controllerchange', () => { if (updating && !ctl && !bike?.device?.gatt.connected && !demo && $('intro').hidden) location.reload(); });
}
