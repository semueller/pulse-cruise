import { METHODS, methodOrder, plausibleHr } from './protocol.js';
import { CruiseController } from './controller.js';
import { Bike, Watch } from './ble.js';
import { ConsoleSync } from './sync.js';
import { Totals, describe, saveRide, pending, clockText } from './totals.js';
import { EVERY, wattsOnTarget } from './history.js';
import { putCurve } from './storage.js';
import { pastRides } from './past.js';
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
};

// ---------- diagnostics ----------
const lines = [];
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
let target = store.get('target', 125), ceiling = store.get('ceiling', 155);
const now = () => (demo ? vt : performance.now() / 1000);

// Two independent sources for "the rider pressed a button on the console".
let syncData = new ConsoleSync(), syncStatus = new ConsoleSync(), noticeUntil = 0;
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
  if (plausibleHr(d.hr)) hr.bike = { v: d.hr, t: now() };
  if (d.resistance !== undefined && METHODS[method]?.unit === 'level') consoleChange(syncData, d.resistance, 'data');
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
  rows.push([Math.round(elapsed * 10) / 10, avg('hr'), target, avg('power'), avg('cadence'), bin.at(-1).effort, Math.round(totals.metres)]); bin = [];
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
  $('todo').hidden = !r || !!ctl || !$('test').hidden;
  $('undoBar').hidden = !undoId || !!ctl;
  $('past').hidden = !!ctl || !$('test').hidden; past.refresh();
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
  limits = { min, hardMax, max: Math.min(m.max, hardMax), start: Math.max(m.start, min), ...store.get(`limits:${method}`, {}) };
  document.querySelectorAll('.u').forEach((e) => { e.textContent = m.unit; });
  for (const id of ['max', 'start']) Object.assign($(id), { min, max: hardMax, step: m.step });
  $('methodText').textContent = `Controlled by: ${m.name.toLowerCase()}.`;
  showSettings();
}
function showSettings() { $('max').value = limits.max; $('start').value = limits.start; $('ceiling').value = ceiling; $('target').textContent = target; }
const num = (id, lo, hi, old) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : old; };
for (const id of ['max', 'start']) $(id).onchange = () => {
  limits.max = num('max', limits.min + METHODS[method].step, limits.hardMax, limits.max);
  limits.start = num('start', limits.min, limits.max, limits.start);
  store.set(`limits:${method}`, { max: limits.max, start: limits.start });
  if (ctl) { ctl.max = limits.max; ctl.start = limits.start; }
  showSettings();
};
$('ceiling').onchange = () => { ceiling = Math.round(num('ceiling', 90, 210, ceiling)); store.set('ceiling', ceiling); setTarget(target); showSettings(); };
function setTarget(v) {
  target = Math.max(70, Math.min(ceiling - 5, v)); store.set('target', target);
  $('target').textContent = target; ctl?.setTarget(target, ceiling); draw();
}
$('down').onclick = () => setTarget(target - 1);
$('up').onclick = () => {
  if (target + 1 > ceiling - 5) $('state').textContent = 'The target must stay 5 below your safety limit. Raise the limit in Settings.';
  setTarget(target + 1);
};

// ---------- connecting ----------
function show(id) { for (const s of ['setup', 'test', 'ride']) $(s).hidden = s !== id; $('settings').hidden = id !== 'ride'; showTodo(); }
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
    Object.assign(ctl, { max: limits.max, start: limits.start }); ctl.setTarget(target, ceiling); ctl.resume(); totals.resume();
  } else {
    ctl = new CruiseController({ ...METHODS[method], ...limits, target, ceiling });
    rideStart = now(); elapsed = 0; history = [];
    ride = { id: Date.now() }; totals = new Totals(); rows = []; bin = [];
  }
  paused = null; sent = null; undoId = null; keepAwake(); showTodo();
  if (bike) { bike.riding = true; if (!fromBike) bike.start().catch((e) => log(`start: ${e.message}`)); }
  $('go').textContent = 'Stop'; $('go').classList.add('quiet'); $('fresh').hidden = true; $('retest').disabled = true;
}
async function stop(fromBike = false) {
  paused = { ctl, at: now() }; ctl = null; addRow(); record(); showTodo(); wake?.release?.(); wake = null; warn('cmd');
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
  $('hr').textContent = r ? r.v : '--'; $('hrSource').textContent = r ? r.from : '';
  if (ctl) {
    // Some consoles go silent when you stop, so silence counts as not pedalling.
    const cadence = !cadenceWorks ? undefined : t - lastBike > 5 ? 0 : bikeInfo.cadence;
    const o = ctl.update({ t, hr: r?.v, hrT: r?.t, cadence });
    elapsed = t - rideStart; push(o.output); totals.add('level', o.output, t);
    const live = lastBike !== null && t - lastBike < 5;
    bin.push({ hr: r?.v ?? null, power: live ? bikeInfo.power ?? null : null, cadence: live ? bikeInfo.cadence ?? null : null, effort: o.output });
    if (elapsed - (rows.at(-1)?.[0] ?? 0) >= EVERY - 0.5) addRow(); // half a second of timer slack
    if (t - lastSave > 15) { lastSave = t; record(); } // survives a closed tab
    if (t > noticeUntil || o.state === 'too-high') $('state').textContent = SAY[o.state];
    history.push({ t: elapsed, hr: r?.v ?? null, u: o.output });
    if (history.length > 7200) history.shift();
    $('effort').textContent = `${o.output} ${METHODS[method].unit}`;
    draw();
  }
  const fresh = lastBike !== null && t - lastBike < 5;
  $('power').textContent = fresh && bikeInfo.power !== undefined ? `${bikeInfo.power} W` : '--';
  $('cadence').textContent = fresh && bikeInfo.cadence !== undefined ? Math.round(bikeInfo.cadence) : '--';
  $('time').textContent = clockText(elapsed);
}
let timer = setInterval(tick, 1000), lastSave = 0;

// Two strips on one time axis: heart rate with its target line, effort below.
function draw() {
  const c = $('chart'), w = c.clientWidth, h = c.clientHeight, k = devicePixelRatio || 1;
  if (!w) return;
  c.width = w * k; c.height = h * k;
  const g = c.getContext('2d'); g.scale(k, k); g.font = '12px system-ui'; g.textBaseline = 'middle';
  const left = 34, split = 128, span = Math.max(300, elapsed), X = (t) => left + (t / span) * (w - left);
  const seen = history.map((p) => p.hr).filter(Boolean);
  const lo = Math.min(target - 25, ...seen) - 3, hi = Math.max(target + 12, ...seen) + 3, Y = (v) => split - 10 - ((v - lo) / (hi - lo)) * (split - 18);
  g.strokeStyle = '#ffc857'; g.setLineDash([5, 5]); g.beginPath(); g.moveTo(left, Y(target)); g.lineTo(w, Y(target)); g.stroke(); g.setLineDash([]);
  g.fillStyle = '#ffc857'; g.fillText(target, 0, Y(target));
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
draw(); showTodo();
if ('serviceWorker' in navigator && location.hostname !== 'localhost') navigator.serviceWorker.register('sw.js');
