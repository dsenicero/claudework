// GRIDIRON LAB - film study: the post-play telemetry report (result, quarterback, the throw, coverage, the read
// progression, the pocket / pressure timeline and the protection result of every rusher).

import { chartColor } from '../../charts.js';
import { timeChart } from './timeChart.js';
import { jumpTo, timeButton } from './jump.js';
import { tickForTime, timeForTick } from './model.js';

const READ_OUTCOME = {
  throw: 'Threw it', rejected: 'Came off him', lane_blocked: 'Lane blocked', pulled_down: 'Started to throw, pulled it down', moved_on: 'Moved on',
};
const RUSH_TONE = { sack: 'bad', hit: 'bad', pressure: 'warn', won_late: 'warn', free: 'warn', blocked: 'good' };

export function createTelemetryView(ctx) {
  const { h, w, fmt } = ctx;
  const el = h('div', { class: 'gl-film__view gl-film__telemetry' });
  const sectionsBox = h('div', { class: 'gl-film__sections' });
  const readsList = h('ol', { class: 'gl-film__reads', attrs: { 'aria-label': 'Quarterback reads in order' } });
  const readsSec = w.section({ title: 'Read progression' }, h('p', { class: 'gl-film__note', text: 'Each receiver the quarterback looked at, how long he stayed on him and why he moved on. Tap a time to see it on the field.' }), readsList);
  const scrub = (seconds) => jumpTo(ctx, tickForTime(ctx.getState().sim.recording, seconds));
  const pressureChart = timeChart({
    title: 'Pressure on the quarterback', yLabel: 'Pressure %', yMin: 0, yMax: 100, height: 150, gl: 'film-chart-pressure', onScrub: scrub,
    emptyText: 'No pocket data recorded.', ariaLabel: 'Pressure on the quarterback over time. Click to move the replay.',
  });
  const rushChart = timeChart({
    title: 'Closest pass rusher', yLabel: 'Yards from QB', height: 150, gl: 'film-chart-rush', onScrub: scrub,
    emptyText: 'Nobody rushed the quarterback.', ariaLabel: 'Distance of the closest rusher to the quarterback over time. Click to move the replay.',
  });
  const protTable = w.table({
    caption: 'Protection result for every pass rusher',
    dense: true,
    rowKey: (r) => r.id,
    columns: [
      { key: 'id', label: 'Rusher' },
      { key: 'blockers', label: 'Blocked by', format: (v) => (v.length ? v.join(', ') : 'nobody') },
      { key: 'minDist', label: 'Closest', align: 'right', format: (v) => `${fmt.num(v)} yd` },
      { key: 'resultText', label: 'Result', format: (v, r) => h('span', { class: 'gl-film__tag', dataset: { tone: RUSH_TONE[r.result] || '' }, text: v }) },
    ],
    onRowClick: (r) => jumpTo(ctx, r.tick, { players: [r.id].concat(r.blockers), label: `${r.id}: ${r.resultText}` }),
  });
  const protNote = h('p', { class: 'gl-film__note' });
  const pocketSec = w.section({ title: 'Pocket and protection' },
    h('p', { class: 'gl-film__note', text: 'From the snap until the ball left (or the sack). Tap a chart to move the replay; tap a rusher to see his rep.' }),
    pressureChart.el, rushChart.el, protTable.el, protNote);
  el.appendChild(sectionsBox);
  el.appendChild(readsSec.el);
  el.appendChild(pocketSec.el);

  let shown = null;

  function buildSections(tel) {
    w.clear(sectionsBox);
    tel.sections.forEach((s) => {
      const dl = h('dl', { class: 'gl-film__kv' });
      s.rows.forEach((r) => {
        dl.appendChild(h('dt', { text: r.label }));
        dl.appendChild(h('dd', null,
          h('span', { class: 'gl-film__val', text: r.value }),
          r.tick !== undefined ? timeButton(ctx, `film-tel-${s.id}-${r.key}`, timeForTick(ctx.getState().sim.recording, r.tick), r.tick, { players: r.players, label: r.label }) : null,
          r.hint ? h('span', { class: 'gl-film__hint', text: r.hint }) : null));
      });
      sectionsBox.appendChild(w.section({ title: s.title }, dl).el);
    });
  }

  function buildReads(tel) {
    w.clear(readsList);
    if (!tel.reads.length) readsList.appendChild(h('li', { class: 'gl-film__note', text: 'The quarterback never started a read.' }));
    tel.reads.forEach((r, i) => {
      readsList.appendChild(h('li', { class: 'gl-film__read', dataset: { outcome: r.outcome } },
        h('div', { class: 'gl-film__read-head' },
          timeButton(ctx, `film-read-${i}`, r.startT, r.startTick, { players: [r.targetId, 'QB'], label: `Read ${i + 1}: ${r.targetId}` }),
          h('b', { text: `${i + 1}. ${r.targetId || '?'}` }),
          h('span', { class: 'gl-film__tag', dataset: { tone: r.outcome === 'throw' ? 'accent' : r.outcome === 'moved_on' ? '' : 'warn' }, text: READ_OUTCOME[r.outcome] || r.outcome }),
          h('span', { class: 'gl-film__dim', text: `${fmt.time(r.dwell)} on him` })),
        r.reasonText ? h('p', { class: 'gl-film__read-why', text: r.reasonText }) : null));
    });
    readsSec.setBadge(tel.readSequence.join(' > '));
  }

  function buildPocket(tel) {
    const p = tel.pressure;
    const markers = [];
    p.events.forEach((e) => {
      if (e.type === 'pressure') markers.push({ x: e.t, label: 'Pressure' });
      else if (e.type === 'sack') markers.push({ x: e.t, label: 'Sack' });
      else if (e.type === 'qb_hit') markers.push({ x: e.t, label: 'Hit' });
    });
    if (tel.throw && tel.throw.releaseT !== null) markers.push({ x: tel.throw.releaseT, label: 'Throw' });
    const press = [];
    const close = [];
    for (let i = 0; i < p.t.length; i += 2) {
      press.push({ x: p.t[i], y: Math.round(p.pressure[i] * 100) });
      close.push({ x: p.t[i], y: p.closest[i] === null ? null : Math.round(p.closest[i] * 10) / 10 });
    }
    pressureChart.setData(press.length ? { series: [{ name: 'Pressure', color: chartColor(1), points: press }], markers } : null);
    rushChart.setData(close.length ? { series: [{ name: 'Closest rusher', color: chartColor(0), points: close }], markers } : null);
    protTable.setRows(tel.protection);
    protTable.el.querySelectorAll('tr[data-key]').forEach((tr) => {
      tr.dataset.gl = `film-rusher-${tr.dataset.key}`;
    });
    const bits = [];
    if (p.minDist !== null) bits.push(`Closest any rusher got: ${fmt.num(p.minDist)} yd (${p.minDistId} at ${fmt.time(p.minDistT)}).`);
    if (p.peak !== null) bits.push(`Peak pressure ${fmt.pct(p.peak)} at ${fmt.time(p.peakT)}.`);
    if (p.firstT === null) bits.push('No pressure event was logged.');
    w.setText(protNote, bits.join(' '));
    pocketSec.setBadge(`${tel.protection.length} rusher${tel.protection.length === 1 ? '' : 's'}`);
  }

  return {
    el,
    /** model = filmModel(...); cursor = seconds since the snap (or null in design mode). */
    update(model, cursor) {
      if (model.telemetry !== shown) {
        shown = model.telemetry;
        if (shown) {
          buildSections(shown);
          buildReads(shown);
          buildPocket(shown);
        }
      }
      pressureChart.setCursor(cursor);
      rushChart.setCursor(cursor);
    },
    destroy() {
      pressureChart.destroy();
      rushChart.destroy();
    },
  };
}
