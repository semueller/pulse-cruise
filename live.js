// The screen during a ride. It gets everything it shows as one plain object and decides nothing itself.
import { drawCourse } from './charts.js';

const $ = (id) => document.getElementById(id);
const set = (id, text) => { const e = $(id), s = String(text); if (e.textContent !== s) e.textContent = s; };
const show = (id, on) => { $(id).hidden = !on; };

// v: { phase: 'warm' | 'ride' | 'cool', paused, steady, adjusting, name, info: [before, bold, after], hr, over, goal,
//      zone, goalZone, clock: [big, label], aside: [label, 'up' | 'down' | '', text], strip: [{ h, now }] or null, done, progress,
//      level, note, tone: 'up' | 'down' | 'off' | '', canPress, stats: [watts, rpm, km], lo, hi, more, course }
export function paint(v) {
  const live = $('live');
  live.dataset.phase = v.phase; live.classList.toggle('paused', v.paused);
  set('lvName', v.name); ['lvInfoA', 'lvInfoB', 'lvInfoC'].forEach((id, i) => set(id, v.info[i] ?? ''));

  set('lvHr', v.hr ?? '--'); $('lvHr').classList.toggle('over', v.over);
  show('lvZone', v.zone > 0); set('lvZone', `Z${v.zone}`); $('lvZone').className = `zoneTag z${v.zone}`;
  const away = v.hr === null ? 0 : v.goal - v.hr; // within 3 bpm is on goal
  set('lvGoal', v.goal); $('lvGoal').className = away > 3 ? 'up' : away < -3 ? 'down' : ''; set('lvGoalZone', v.goalZone ? `goal, Z${v.goalZone}` : 'goal');

  set('lvClock', v.clock[0]); set('lvClockLabel', v.clock[1]);
  set('lvAsideLabel', v.aside[0]); set('lvAside', v.aside[2]); $('lvAside').className = v.phase === 'ride' ? v.aside[1] : 'words';
  $('lvWhen').className = v.clock[0].length > 4 ? 'when long' : 'when';
  show('lvMeter', v.phase === 'warm'); $('lvMeterFill').style.width = `${Math.max(0, Math.min(1, v.progress)) * 100}%`;
  const strip = $('lvStrip'); show('lvStrip', !!v.strip && v.phase !== 'warm');
  if (v.strip) {
    while (strip.children.length < v.strip.length) strip.append(document.createElement('i'));
    while (strip.children.length > v.strip.length) strip.lastChild.remove();
    v.strip.forEach((h, i) => { const e = strip.children[i]; e.style.height = `${h * 100}%`; e.className = i < v.done ? 'past' : i === v.done ? 'now' : ''; });
  }

  $('lvLevelBox').className = `level ${v.tone}`; set('lvLevel', v.level); set('lvLevelName', v.levelName); set('lvNote', v.note);
  $('lvLevel').className = String(v.level).length > 2 ? 'long' : '';
  for (const id of ['lvHarder', 'lvEasier']) $(id).disabled = !v.canPress;

  show('lvStats', !v.adjusting); show('lvSteps', v.adjusting); show('lvMinBox', !v.steady);
  set('lvMin', v.lo); set('lvMax', v.hi); set('lvMaxLabel', v.steady ? 'goal' : 'max');
  ['lvWatts', 'lvRpm', 'lvKm'].forEach((id, i) => set(id, v.stats[i]));

  const on = !v.paused, riding = on && v.phase === 'ride';
  show('lvAdjust', riding); set('lvAdjust', v.adjusting ? 'Done' : v.steady ? 'Adjust goal' : 'Adjust range');
  show('lvStop', on && v.phase !== 'cool'); show('lvBegin', on && v.phase === 'warm');
  show('lvFinish', on && v.phase === 'cool'); show('lvMore', on && v.phase === 'cool'); set('lvMore', v.more);
  show('lvContinue', v.paused); show('lvCool', v.paused && v.phase !== 'cool'); show('lvEnd', v.paused);
  drawCourse($('lvCourse'), v.course);
}
