// GRIDIRON LAB - Coaching Lab panel: seed controls on top, then two views - Engine sliders and Situation.
// Everything here edits the PlayConfig (play.seed, play.params, play.situation) or a real run setting (seed lock,
// re-run after a change). Nothing touches a recording.

import { createParamsView } from './paramsView.js';
import { createSituationView } from './situationView.js';
import { createLabEditor, labState, seedLocked } from './shared.js';

export const LAB_TABS = Object.freeze([
  Object.freeze({ id: 'params', label: 'Engine sliders' }),
  Object.freeze({ id: 'situation', label: 'Situation' }),
]);

function createSeedBar(ctx) {
  const { h, w, actions, dispatch } = ctx;
  const seed = w.numberInput({
    label: 'Seed', min: 0, max: 4294967295, step: 1, dataset: { gl: 'lab-seed' },
    title: 'Random seed: the same play with the same seed always gives the same result',
    onChange: (v) => dispatch(actions.setSeed(v)),
  });
  const fresh = w.button({
    label: 'New seed', icon: 'dice', size: 'sm', dataset: { gl: 'lab-seed-new' }, title: 'Draw a new random seed',
    onClick: () => dispatch(actions.newSeed()),
  });
  const lock = w.toggle({
    label: 'Lock seed', dataset: { gl: 'lab-seed-lock' },
    title: 'Locked: every Run replays this seed. Unlocked: each Run draws a new seed first.',
    onChange: (v) => dispatch(actions.setUi({ seedLock: v })),
  });
  const auto = w.toggle({
    label: 'Re-run after each change', dataset: { gl: 'lab-auto-rerun' },
    title: 'While a replay is on screen, changing a slider or the situation simulates again with the same seed',
    onChange: (v) => dispatch({ type: 'lab/set', patch: { autoRerun: v } }),
  });
  const note = h('p', { class: 'gl-note gl-lab__seednote', dataset: { gl: 'lab-seed-note' } });
  const last = h('p', { class: 'gl-note gl-lab__seednote', dataset: { gl: 'lab-seed-last' } });
  const section = w.section({ title: 'Seed' },
    h('div', { class: 'gl-row gl-lab__seedrow' }, seed.el, fresh.el),
    h('div', { class: 'gl-lab__switches' }, lock.el, auto.el),
    note, last);
  let key = null;
  function update(state) {
    const locked = seedLocked(state);
    const lab = labState(state);
    const k = `${state.play.seed}|${locked}|${lab.autoRerun}|${state.sim.runId}|${state.sim.stale}`;
    if (k === key) return;
    key = k;
    seed.set(state.play.seed);
    lock.set(locked);
    auto.set(lab.autoRerun);
    section.setBadge(`${state.play.seed}${locked ? ' \u00b7 locked' : ' \u00b7 new each run'}`);
    w.setText(note, locked
      ? `Locked: every Run replays seed ${state.play.seed}, so only your edits can change the result. This is what you want for A/B comparisons.`
      : 'Unlocked: each Run draws a new seed first, so you see a new sample of the same play every time. Re-runs after an edit and coverage switches still keep the seed.');
    if (state.sim.seed === null || state.sim.seed === undefined) w.setText(last, 'No run yet.');
    else w.setText(last, `Last run: seed ${state.sim.seed}${state.sim.stale ? ' (the play was edited since)' : ''}.`);
  }
  return { el: section.el, update };
}

/** Panel mount (docs/UI_GUIDE.md section 3). */
export function mountLabPanel(el, ctx) {
  const { h, w } = ctx;
  const editor = createLabEditor({ getState: ctx.getState, dispatch: ctx.dispatch, actions: ctx.actions });
  let tab = 'params';
  const seedBar = createSeedBar(ctx);
  const views = {};
  const host = h('div', { class: 'gl-lab__view' });
  function show(id) {
    tab = id;
    tabs.set(id);
    if (!views[id]) {
      views[id] = id === 'params'
        ? createParamsView(ctx, editor, { openSituation: () => show('situation') })
        : createSituationView(ctx, editor);
      host.appendChild(views[id].el);
    }
    for (const k of Object.keys(views)) views[k].el.hidden = k !== id;
    views[id].update(ctx.getState(), true);
  }
  const tabs = w.tabs({ label: 'Coaching Lab views', items: LAB_TABS, value: tab, onChange: show });
  const tabButtons = tabs.el.querySelectorAll('[data-tab]');
  for (let i = 0; i < tabButtons.length; i++) tabButtons[i].dataset.gl = `lab-tab-${tabButtons[i].dataset.tab}`;
  const root = h('div', { class: 'gl-lab', dataset: { gl: 'lab-panel' } }, seedBar.el, tabs.el, host);
  el.appendChild(root);
  show(tab);
  return {
    update(state) {
      seedBar.update(state);
      if (views[tab]) views[tab].update(state, false);
    },
    destroy() {
      for (const k of Object.keys(views)) if (views[k].destroy) views[k].destroy();
    },
  };
}
