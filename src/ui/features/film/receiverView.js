// GRIDIRON LAB - film study: one report per eligible receiver, with separation / passing-window charts that follow
// the replay cursor (tap a chart to scrub).

import { chartColor } from '../../charts.js';
import { chartSeries, WINDOW_OPEN_PCT } from '../../../analysis/receiverReport.js';
import { timeChart } from './timeChart.js';
import { jumpTo, timeButton } from './jump.js';
import { tickForTime } from './model.js';

const OPEN_LINE_COLOR = '#8494a4';

function catchText(pc, ballY) {
  const d = pc.depth;
  const dy = pc.y - ballY;
  const depth = d === null ? '' : d >= 0 ? `${d.toFixed(1)} yd past the line` : `${(-d).toFixed(1)} yd behind the line`;
  const side = Math.abs(dy) < 0.5 ? 'in line with the ball' : `${Math.abs(dy).toFixed(1)} yd to the ${dy > 0 ? 'left' : 'right'} of the ball`;
  return `${depth}${depth ? ', ' : ''}${side}`;
}

export function createReceiverView(ctx) {
  const { h, w, fmt, dispatch, actions } = ctx;
  let shown = null;       // the receivers array rendered in the table
  let currentId = null;   // receiver whose detail is shown
  let showAll = false;    // separation chart: every receiver, or just the selected one
  let detailFor = null;   // `${id}|${showAll}` the detail was built for
  let model = null;
  let lastSelected = null; // field selection seen on the previous update

  const el = h('div', { class: 'gl-film__view gl-film__receivers' });
  const table = w.table({
    caption: 'Every eligible receiver. Select a row for his full report.',
    dense: true,
    rowKey: (r) => r.id,
    columns: [
      { key: 'id', label: 'Receiver', format: (v, r) => h('span', null, v, r.targeted ? h('span', { class: 'gl-film__tag', dataset: { tone: 'accent' }, text: 'Target' }) : null) },
      { key: 'route', label: 'Route', format: (v) => (v.role === 'block' ? 'blocking' : fmt.routeName(v.name || 'route')) },
      { key: 'separation', label: 'Max sep', align: 'right', format: (v) => (v.max === null ? '-' : `${fmt.num(v.max)} yd`) },
      { key: 'window', label: 'Open for', align: 'right', format: (v) => fmt.time(v.timeOpen) },
    ],
    onRowClick: (r) => {
      currentId = r.id;
      // keep the field in step: the receiver becomes the selected player (inspector, follow camera, overlays)
      if (ctx.getState().selection.playerId !== r.id) dispatch(actions.select(r.id));
      render();
    },
  });
  const allChip = w.chip({
    label: 'Compare all receivers', pressed: showAll, dataset: { gl: 'film-rx-all' }, title: 'Draw every receiver\'s separation on the same chart',
    onChange: (v) => {
      showAll = v;
      allChip.set(v);
      render();
    },
  });
  const scrub = (seconds) => jumpTo(ctx, tickForTime(ctx.getState().sim.recording, seconds), { players: currentId ? [currentId] : [], keepSelection: true });
  const sepChart = timeChart({
    title: 'Separation from the nearest defender', yLabel: 'Yards', gl: 'film-chart-sep', onScrub: scrub,
    emptyText: 'No separation data recorded.', ariaLabel: 'Receiver separation over time. Click to move the replay.',
  });
  const winChart = timeChart({
    title: 'Passing window as the quarterback judged it', yLabel: 'Openness %', yMin: 0, yMax: 100, gl: 'film-chart-win', onScrub: scrub,
    emptyText: 'No window data recorded.', ariaLabel: 'Passing window openness over time. Click to move the replay.',
  });
  const verdict = h('div', { class: 'gl-film__verdict' });
  const kv = h('dl', { class: 'gl-film__kv' });
  const decisions = h('ol', { class: 'gl-film__reads' });
  const title = h('h3', { class: 'gl-film__h' });
  const explain = h('p', { class: 'gl-film__note', text: `Separation is physical distance to the nearest defender. The passing window is different: it is the room the quarterback expected at the catch point when the ball would arrive, with the throwing lane clear. At or above ${WINDOW_OPEN_PCT}% the report calls the window open; it is only tracked while the quarterback still has the ball.` });
  el.appendChild(table.el);
  el.appendChild(h('div', { class: 'gl-film__detail' }, title, verdict, sepChart.el, h('div', { class: 'gl-film__bar' }, allChip.el), winChart.el, explain, kv,
    h('h3', { class: 'gl-film__h', text: 'What the quarterback saw' }), decisions));

  function pair(label, valueNodes) {
    kv.appendChild(h('dt', { text: label }));
    kv.appendChild(h('dd', null, valueNodes));
  }

  function buildDetail(r) {
    const tel = model.telemetry;
    const focus = { players: [r.id], label: r.id };
    w.setText(title, `${r.id}${r.name ? ` - ${r.name}` : ''} (${r.route.role === 'block' ? 'blocking' : fmt.routeName(r.route.name || 'route')})`);
    w.clear(verdict);
    verdict.dataset.tone = r.targeted ? 'accent' : '';
    verdict.appendChild(h('b', { text: r.targeted ? 'Why he got the ball' : 'Why he was not thrown to' }));
    verdict.appendChild(h('p', null, r.verdict.tick !== null ? timeButton(ctx, 'film-rx-verdict', r.verdict.t, r.verdict.tick, { players: [r.id, 'QB'], label: r.id }) : null, ' ', r.verdict.text));

    // charts
    const markers = [];
    if (r.mainBreak) markers.push({ x: r.mainBreak.t, label: 'Break' });
    if (tel && tel.throw && tel.throw.releaseT !== null) markers.push({ x: tel.throw.releaseT, label: 'Throw' });
    if (tel && tel.throw && tel.throw.arrivalT !== null) markers.push({ x: tel.throw.arrivalT, label: 'Arrival' });
    const list = showAll ? model.receivers : [r];
    sepChart.setData({
      series: list.map((x) => ({ name: x.id, color: chartColor(model.receivers.indexOf(x)), points: chartSeries(x).separation })),
      markers,
    });
    const cs = chartSeries(r);
    const hasWin = cs.window.some((p) => p.y !== null);
    winChart.setData(hasWin ? {
      series: [
        { name: `${r.id} window`, color: chartColor(model.receivers.indexOf(r)), points: cs.window },
        { name: `Open line (${WINDOW_OPEN_PCT}%)`, color: OPEN_LINE_COLOR, points: cs.window.map((p) => ({ x: p.x, y: p.y === null ? null : WINDOW_OPEN_PCT })) },
      ],
      markers,
      // same time axis as the separation chart above, so the two read as one picture
      xMin: cs.separation.length ? cs.separation[0].x : undefined,
      xMax: cs.separation.length ? cs.separation[cs.separation.length - 1].x : undefined,
    } : null);

    // numbers
    w.clear(kv);
    const s = r.separation;
    const yd = (v) => (v === null || v === undefined ? '-' : `${fmt.num(v)} yd`);
    pair('Release', [r.release ? h('span', { class: 'gl-film__val', text: r.release.text }) : '-',
      r.release && r.release.tick !== null ? timeButton(ctx, 'film-rx-release', r.release.t, r.release.tick, focus) : null]);
    pair('Route break', r.breaks.length ? r.breaks.map((b, i) => h('span', { class: 'gl-film__line' },
      timeButton(ctx, `film-rx-break-${i}`, b.t, b.tick, focus), ` ${b.angleDeg === null ? '' : `${Math.round(b.angleDeg)} degrees `}at ${yd(b.depth)}, ${fmt.num(b.speedIn)} to ${fmt.num(b.speedOut)} yd/s`)) : 'No break logged');
    pair('Max separation before the throw', [h('span', { class: 'gl-film__val', text: yd(s.max) }), s.maxTick !== null ? timeButton(ctx, 'film-rx-maxsep', s.maxT, s.maxTick, focus) : null]);
    pair('Average separation', yd(s.avg));
    pair('Separation at the break', yd(s.atBreak));
    pair('Separation at release', [h('span', { class: 'gl-film__val', text: yd(s.atRelease) }),
      tel && tel.ticks.throwTick !== null ? timeButton(ctx, 'film-rx-sep-release', tel.throw.releaseT, tel.ticks.throwTick, focus) : null]);
    pair('Separation at ball arrival', [h('span', { class: 'gl-film__val', text: yd(s.atArrival) }),
      tel && tel.ticks.arrivalTick !== null ? timeButton(ctx, 'film-rx-sep-arrival', tel.throw.arrivalT, tel.ticks.arrivalTick, focus) : null]);
    pair('Route duration', r.routeDuration === null ? '-' : `${fmt.time(r.routeDuration)} (until the ball arrived or the play ended)`);
    pair('Distance travelled', yd(r.distance));
    pair('Time with a passing window', `${fmt.time(r.window.timeOpen)} (physically separated by 2+ yd for ${fmt.time(r.window.timeSeparated)}; lane blocked for ${fmt.time(r.window.timeLaneBlocked)})`);
    pair('Earliest viable window', r.window.earliest ? timeButton(ctx, 'film-rx-win-first', r.window.earliest.t, r.window.earliest.tick, focus) : 'Never open');
    pair('Latest viable window', r.window.latest ? timeButton(ctx, 'film-rx-win-last', r.window.latest.t, r.window.latest.tick, focus) : 'Never open');
    pair('Projected catch point', r.projectedCatch
      ? [h('span', { class: 'gl-film__val', text: catchText(r.projectedCatch, ctx.getState().sim.recording.meta.ballY) }),
        timeButton(ctx, 'film-rx-catch', r.projectedCatch.t, r.projectedCatch.tick, focus)]
      : 'The quarterback never evaluated a throw to him');
    pair(tel && tel.ticks.throwTick !== null ? 'Nearest defender at the throw' : 'Nearest defender at the end', r.nearest
      ? [h('span', { class: 'gl-film__val', text: `${r.nearest.id}, ${yd(r.nearest.dist)} away - ${r.nearest.assignment || 'no assignment'}` }),
        timeButton(ctx, 'film-rx-nearest', r.nearest.t, r.nearest.tick, { players: [r.id, r.nearest.id], label: `${r.id} / ${r.nearest.id}` })]
      : '-');
    pair('Defender on him most', r.primaryDefender ? `${r.primaryDefender.id} (${fmt.pct(r.primaryDefender.share)} of the time) - ${r.primaryDefender.assignment || 'no assignment'}` : '-');
    pair('Quarterback looked at him', r.looks.length ? r.looks.map((lk, i) => h('span', { class: 'gl-film__line' },
      timeButton(ctx, `film-rx-look-${i}`, lk.t0, lk.tick0, { players: [r.id, 'QB'], label: r.id }), ` to ${fmt.time(lk.t1)}`)) : 'Never');

    w.clear(decisions);
    if (!r.decisions.length) decisions.appendChild(h('li', { class: 'gl-film__note', text: 'No quarterback decision about him was logged.' }));
    r.decisions.forEach((d, i) => {
      decisions.appendChild(h('li', { class: 'gl-film__read' }, h('div', { class: 'gl-film__read-head' },
        timeButton(ctx, `film-rx-decision-${i}`, d.t, d.tick, { players: [r.id, 'QB'], label: r.id }), h('span', { class: 'gl-film__read-why', text: d.text }))));
    });
  }

  function render() {
    if (!model || !model.receivers.length) return;
    if (shown !== model.receivers) {
      shown = model.receivers;
      table.setRows(shown);
      table.el.querySelectorAll('tr[data-key]').forEach((tr) => {
        tr.dataset.gl = `film-rx-${tr.dataset.key}`;
      });
      detailFor = null;
      if (!model.receiverById[currentId]) currentId = null;
    }
    if (!currentId) currentId = model.targetId && model.receiverById[model.targetId] ? model.targetId : shown[0].id;
    table.setActive(currentId);
    const key = `${currentId}|${showAll}`;
    if (key !== detailFor) {
      detailFor = key;
      buildDetail(model.receiverById[currentId]);
    }
  }

  return {
    el,
    /** selectedId = the player selected on the field: when he is an eligible receiver the report follows him. */
    update(nextModel, cursor, selectedId) {
      const changedRun = !model || nextModel.receivers !== model.receivers;
      model = nextModel;
      if (changedRun) currentId = null;
      if (selectedId && model.receiverById[selectedId] && selectedId !== lastSelected) currentId = selectedId;
      lastSelected = selectedId;
      render();
      sepChart.setCursor(cursor);
      winChart.setCursor(cursor);
    },
    destroy() {
      sepChart.destroy();
      winChart.destroy();
    },
  };
}
