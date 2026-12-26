// GRIDIRON LAB - film study panel: Telemetry report / Receiver reports / Diagnostics behind one tab strip.
// All three read the same cached analysis of the last simulated run (model.js) and follow the replay cursor.

import { createTelemetryView } from './telemetryView.js';
import { createReceiverView } from './receiverView.js';
import { createDiagnosticsView } from './diagnosticsView.js';
import { filmModel, timeForTick } from './model.js';

const TABS = [
  { id: 'telemetry', label: 'Telemetry', icon: 'chart' },
  { id: 'receivers', label: 'Receivers', icon: 'users' },
  { id: 'diagnostics', label: 'Diagnostics', icon: 'info' },
];

export function mountFilmPanel(el, ctx) {
  const { h, w } = ctx;
  let tab = 'diagnostics';
  el.classList.add('gl-film');
  const views = {
    telemetry: createTelemetryView(ctx),
    receivers: createReceiverView(ctx),
    diagnostics: createDiagnosticsView(ctx),
  };
  const tabs = w.tabs({
    label: 'Film study reports', items: TABS, value: tab,
    onChange: (id) => {
      tab = id;
      tabs.set(id);
      update(ctx.getState());
    },
  });
  tabs.el.querySelectorAll('[data-tab]').forEach((b) => {
    b.dataset.gl = `film-tab-${b.dataset.tab}`;
  });
  const result = h('p', { class: 'gl-film__result' });
  const stale = h('p', { class: 'gl-film__stale', hidden: true, text: 'The play has been edited since this run. These reports describe the last simulated run: press Run to refresh them.' });
  const body = h('div', { class: 'gl-film__body' }, stale, result, views.telemetry.el, views.receivers.el, views.diagnostics.el);
  const empty = w.emptyState('No simulation yet', 'Press Run. The film room then explains the play: what the quarterback saw, how every receiver did against his defender, where the pressure came from and who won or lost, each line tied to a moment you can jump to.');
  el.appendChild(h('div', { class: 'gl-panel__bar gl-film__tabs' }, tabs.el));
  el.appendChild(body);
  el.appendChild(empty);

  function update(state) {
    const model = filmModel(state.sim, state.play);
    empty.hidden = model.ok;
    body.hidden = !model.ok;
    if (!model.ok) return;
    stale.hidden = !state.sim.stale;
    const r = ctx.fmt.result(state.sim.result, state.sim.play || state.play);
    w.setText(result, `${r.text} - seed ${state.sim.seed}`);
    result.dataset.tone = r.tone;
    // the "Now" line: whole ticks only, so a paused replay does not redraw the charts
    const cursor = state.mode === 'replay' ? Math.round(timeForTick(state.sim.recording, Math.round(state.replay.tick)) * 1000) / 1000 : null;
    for (let i = 0; i < TABS.length; i++) views[TABS[i].id].el.hidden = TABS[i].id !== tab;
    views[tab].update(model, cursor, state.selection.playerId, state);
  }

  return {
    update,
    destroy() {
      views.telemetry.destroy();
      views.receivers.destroy();
      views.diagnostics.destroy();
    },
  };
}
