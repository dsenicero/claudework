// GRIDIRON LAB - Play Summary panel: the Result of the last simulation as a grid of key numbers.

import { registerPanel } from './registry.js';

function mount(el, ctx) {
  const { h, w, fmt } = ctx;
  const headline = h('div', { class: 'gl-summary__headline' });
  const grid = h('dl', { class: 'gl-kv gl-kv--grid' });
  const empty = w.emptyState('No result yet', 'Run the play to see the outcome, timing and the quarterback\u2019s read sequence.');
  const body = h('div', { class: 'gl-summary' }, headline, grid);
  el.appendChild(body);
  el.appendChild(empty);
  let last = -1;

  function row(k, v) {
    return [h('dt', { text: k }), h('dd', { text: v })];
  }

  function update(state) {
    const r = state.sim.result;
    empty.hidden = !!r;
    body.hidden = !r;
    if (!r || state.sim.runId === last) return;
    last = state.sim.runId;
    const res = fmt.result(r, state.sim.play);
    w.setText(headline, res.text);
    headline.dataset.tone = res.tone;
    w.clear(grid);
    const rows = [
      ['Outcome', fmt.titleCase(r.outcome) + (r.touchdown ? ' (TD)' : '')],
      ['Yards', fmt.yards(r.yards)],
      ['Air yards', fmt.num(r.airYards, 1)],
      ['After catch', fmt.num(r.yac, 1)],
      ['Target', r.targetId || '-'],
      ['Time to throw', fmt.time(r.timeToThrow)],
      ['Time to pressure', r.timeToPressure === null || r.timeToPressure === undefined ? 'none' : fmt.time(r.timeToPressure)],
      ['Read sequence', Array.isArray(r.readSequence) && r.readSequence.length ? r.readSequence.join(' \u2192 ') : '-'],
      ['Est. completion at release', fmt.pct(r.estCompletionProb)],
      ['Est. interception at release', fmt.pct(r.estInterceptionProb)],
      ['First down', r.firstDown ? 'Yes' : 'No'],
      ['Duration', `${fmt.time(r.duration)} (${r.ticks} ticks)`],
      ['Seed', String(state.sim.seed)],
      ['Simulated in', `${state.sim.ms.toFixed(1)} ms`],
    ];
    for (let i = 0; i < rows.length; i++) grid.append(...row(rows[i][0], rows[i][1]));
  }

  return { update };
}

export function registerSummaryPanel() {
  registerPanel({ id: 'summary', title: 'Summary', icon: 'chart', region: 'bottom', mobileTab: 'analyze', order: 20, mount });
}
