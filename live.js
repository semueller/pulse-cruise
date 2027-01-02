// The screen during a ride. It gets everything it shows as one plain object and decides nothing itself.
import { drawCourse } from './charts.js';

const $ = (id) => document.getElementById(id);
const set = (id, text) => { const e = $(id), s = String(text); if (e.textContent !== s) e.textContent = s; };
const show = (id, on) => { $(id).hidden = !on; };

// v: { phase: 'warm' | 'ride' | 'cool', paused, steady, adjusting, name, info: [before, bold, after],
//      main (live HR or W), over, goal, tol, zone, zoneLabel, goalLabel, clock: [big, label],
//      aside: [label, 'up' | 'down' | '', text], strip: [h] or null, done, showMeter, progress,
//      level, levelName, note, tone: 'up' | 'down' | 'off' | '', canEasier, canHarder,
//      stats: [v0, rpm, km], stat0Label, lo, hi, more, course }
export function paint(v) {
  const live = $('live');
  live.dataset.phase = v.phase; live.classList.toggle('paused', v.paused);
  set('lvName', v.name); ['lvInfoA', 'lvInfoB', 'lvInfoC'].forEach((id, i) => set(id, v.info[i] ?? ''));

  const main = v.main ?? null;
  set('lvHr', main ?? '--'); $('lvHr').classList.toggle('over', v.over);
  const tagText = v.zoneLabel ?? (v.zone > 0 ? `Z${v.zone}` : '');
  show('lvZone', !!tagText); set('lvZone', tagText); $('lvZone').className = `zoneTag${v.zone > 0 ? ` z${v.zone}` : ''}`;
  const hasGoal = v.goal !== null && v.goal !== undefined && v.goal !== '';
  show('lvGoal', hasGoal);
  if (hasGoal) {
    const tol = v.tol ?? 3, away = main === null ? null : v.goal - main;
    set('lvGoal', v.goal);
    $('lvGoal').className = away === null ? '' : away > tol ? 'up' : away < -tol ? 'down' : 'on';
  }
  set('lvGoalZone', v.goalLabel ?? '');

  set('lvClock', v.clock[0]); set('lvClockLabel', v.clock[1]);
  set('lvAsideLabel', v.aside[0]); set('lvAside', v.aside[2]); $('lvAside').className = v.phase === 'ride' ? v.aside[1] : 'words';
  $('lvWhen').className = v.clock[0].length > 4 ? 'when long' : 'when';
  show('lvMeter', !!v.showMeter); $('lvMeterFill').style.width = `${Math.max(0, Math.min(1, v.progress)) * 100}%`;
  const strip = $('lvStrip'); show('lvStrip', !!v.strip && !v.showMeter);
  if (v.strip) {
    while (strip.children.length < v.strip.length) strip.append(document.createElement('i'));
    while (strip.children.length > v.strip.length) strip.lastChild.remove();
    v.strip.forEach((h, i) => { const e = strip.children[i]; e.style.height = `${h * 100}%`; e.className = i < v.done ? 'past' : i === v.done ? 'now' : ''; });
  }

  $('lvLevelBox').className = `level ${v.tone}`; set('lvLevel', v.level); set('lvLevelName', v.levelName); set('lvNote', v.note);
  $('lvLevel').className = String(v.level).length > 2 ? 'long' : '';
  show('lvEasier', !v.recording); show('lvHarder', !v.recording);
  $('lvEasier').disabled = !v.canEasier;
  $('lvHarder').disabled = !v.canHarder;

  show('lvStats', !v.adjusting); show('lvSteps', v.adjusting); show('lvMinBox', !v.steady);
  set('lvMin', v.lo); set('lvMax', v.hi); set('lvMaxLabel', v.steady ? 'goal' : 'max');
  set('lvStat0', v.stat0Label ?? 'watts');
  ['lvWatts', 'lvRpm', 'lvKm'].forEach((id, i) => set(id, v.stats[i]));

  const on = !v.paused, riding = on && v.phase === 'ride';
  show('lvAdjust', riding && !v.recording); set('lvAdjust', v.adjusting ? 'Done' : v.steady ? 'Adjust goal' : 'Adjust range');
  show('lvStop', on && v.phase !== 'cool'); show('lvBegin', on && v.phase === 'warm');
  show('lvFinish', on && v.phase === 'cool'); show('lvMore', on && v.phase === 'cool'); set('lvMore', v.more);
  show('lvContinue', v.paused); show('lvCool', v.paused && v.phase !== 'cool' && !v.recording); show('lvEnd', v.paused || (on && v.recording));
  drawCourse($('lvCourse'), v.course);
}
