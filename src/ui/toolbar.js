// GRIDIRON LAB - top toolbar.
//   title row   brand, play name + situation, seed field + dice, Run, result badge, panel toggles (desktop),
//               overflow menu (mobile)
//   ribbon      offense (formation / personnel / concept), defense (package / coverage) and the three one-tap
//               coverage buttons. On phones only the quick-coverage buttons and the coverage select remain; the other
//               selects live in the Design and Defense sheets.

import { actions, QUICK_COVERAGES } from './store.js';
import { openHelp } from './features/help/index.js';
import { h, button, select, numberInput, setText, menu, toast } from './widgets.js';
import { icon } from './icons.js';
import { formatResult, downDistance } from './format.js';
import { listFormations } from '../offense/formations.js';
import { PERSONNEL_IDS } from '../offense/personnel.js';
import { CONCEPTS } from '../offense/concepts.js';
import { COVERAGES } from '../defense/coverages.js';
import { PACKAGES } from '../defense/personnel.js';

/** Result badge element: { el, update(state) }. Shown in the toolbar on desktop and over the field on phones. */
export function createResultBadge() {
  const text = h('span', { class: 'gl-badge__text' });
  const el = h('div', { class: 'gl-badge', dataset: { gl: 'result-badge' }, attrs: { role: 'status', 'aria-live': 'polite' } }, h('span', { class: 'gl-badge__dot' }), text);
  let last = null;
  function update(state) {
    const sim = state.sim;
    const key = `${sim.runId}|${sim.stale}|${sim.error}`;
    if (key === last) return;
    last = key;
    if (sim.error) {
      el.dataset.tone = 'bad';
      setText(text, sim.error);
      el.hidden = false;
      return;
    }
    if (!sim.result) {
      el.dataset.tone = 'idle';
      setText(text, 'Ready - press Run');
      el.hidden = false;
      return;
    }
    const r = formatResult(sim.result, sim.play);
    el.dataset.tone = sim.stale ? 'stale' : r.tone;
    setText(text, sim.stale ? `${r.text} (before edits)` : r.text);
    el.title = `Seed ${sim.seed} \u00b7 simulated in ${sim.ms.toFixed(0)} ms`;
  }
  return { el, update };
}

export function formationOptions(personnel) {
  return listFormations(personnel).map((f) => ({ value: f.id, label: f.name }));
}

export function coverageOptions() {
  return COVERAGES.map((c) => ({ value: c.id, label: c.label }));
}

export function packageOptions() {
  return PACKAGES.map((p) => ({ value: p.id, label: p.label }));
}

export function conceptOptions() {
  return CONCEPTS.map((c) => ({ value: c.id, label: c.name }));
}

export function createToolbar(opts) {
  const store = opts.store;
  const dispatch = store.dispatch;
  const renderer = opts.renderer;

  const name = h('div', { class: 'gl-title__name', dataset: { gl: 'play-name' } });
  const sub = h('div', { class: 'gl-title__sub' });
  const seed = numberInput({ title: 'Random seed (same seed + same play = same result)', min: 0, max: 4294967295, step: 1, dataset: { gl: 'seed' }, onChange: (v) => dispatch(actions.setSeed(v)) });
  const dice = button({ icon: 'dice', title: 'New random seed', variant: 'ghost', dataset: { gl: 'new-seed' }, onClick: () => dispatch(actions.newSeed()) });
  const run = button({ label: 'Run', icon: 'play', variant: 'primary', title: 'Simulate the play (Space)', dataset: { gl: 'run' }, onClick: () => dispatch(actions.runSim()) });
  const badge = createResultBadge();
  const tLeft = button({ icon: 'sidebarLeft', title: 'Toggle left sidebar', variant: 'ghost', pressed: true, class: 'gl-desktop-only', onClick: () => dispatch(actions.togglePanel('left')) });
  const tBottom = button({ icon: 'panelBottom', title: 'Toggle bottom panel', variant: 'ghost', pressed: true, class: 'gl-desktop-only', onClick: () => dispatch(actions.togglePanel('bottom')) });
  const tRight = button({ icon: 'sidebarRight', title: 'Toggle right sidebar', variant: 'ghost', pressed: true, class: 'gl-desktop-only', onClick: () => dispatch(actions.togglePanel('right')) });
  const help = button({ icon: 'info', title: 'Help: how the lab works, shortcuts, about the numbers', variant: 'ghost', class: 'gl-desktop-only', dataset: { gl: 'help' }, onClick: () => openHelp(store) });
  const more = button({
    icon: 'more', title: 'More actions', variant: 'ghost', class: 'gl-mobile-only', dataset: { gl: 'overflow' },
    onClick: () => {
      const s = store.getState();
      menu({
        label: 'More actions',
        anchor: more.el,
        items: [
          { label: 'Undo', icon: 'undo', disabled: s.history.undo.length === 0, onSelect: () => dispatch(actions.undo()) },
          { label: 'Redo', icon: 'redo', disabled: s.history.redo.length === 0, onSelect: () => dispatch(actions.redo()) },
          'separator',
          { label: `New seed (now ${s.play.seed})`, icon: 'dice', onSelect: () => { const v = dispatch(actions.newSeed()); toast(`Seed ${v}`); } },
          { label: s.mode === 'replay' ? 'Edit play' : 'Back to replay', icon: s.mode === 'replay' ? 'edit' : 'film', disabled: s.mode !== 'replay' && (!s.sim.recording || s.sim.stale), onSelect: () => dispatch(actions.setMode(s.mode === 'replay' ? 'design' : 'replay')) },
          'separator',
          { label: 'Fit play', icon: 'fit', onSelect: () => renderer.fit('play') },
          { label: 'Whole field', icon: 'grid', onSelect: () => renderer.fit('field') },
          { label: 'Rotate field', icon: 'rotate', onSelect: () => dispatch(actions.setUi({ fieldOrientation: renderer.orientation === 'up' ? 'right' : 'up' })) },
          { label: 'Player names', icon: 'users', checked: !!s.ui.showNames, onSelect: () => dispatch(actions.setUi({ showNames: !s.ui.showNames })) },
          'separator',
          { label: 'Help', icon: 'info', onSelect: () => openHelp(store) },
        ],
      });
    },
  });

  const top = h('div', { class: 'gl-topbar' },
    h('div', { class: 'gl-brand' }, icon('football', 20), h('span', { class: 'gl-brand__text' }, 'GRIDIRON', h('b', { text: 'LAB' }))),
    h('div', { class: 'gl-title' }, name, sub),
    h('div', { class: 'gl-topbar__seed gl-desktop-only' }, h('span', { class: 'gl-topbar__label', text: 'Seed' }), seed.el, dice.el),
    run.el,
    h('div', { class: 'gl-topbar__badge gl-desktop-only' }, badge.el),
    h('div', { class: 'gl-topbar__toggles' }, help.el, tLeft.el, tBottom.el, tRight.el, more.el));

  const formation = select({ label: 'Formation', compact: true, options: [], dataset: { gl: 'formation' }, onChange: (v) => dispatch(actions.setOffense({ formationId: v })) });
  const personnel = select({ label: 'Personnel', compact: true, options: PERSONNEL_IDS.map((p) => ({ value: p, label: p })), dataset: { gl: 'personnel' }, onChange: (v) => dispatch(actions.setOffense({ personnel: v })) });
  const concept = select({ label: 'Concept', compact: true, options: conceptOptions(), dataset: { gl: 'concept' }, onChange: (v) => dispatch(actions.setOffense({ conceptId: v })) });
  const pkg = select({ label: 'Defense', compact: true, options: packageOptions(), dataset: { gl: 'def-personnel' }, onChange: (v) => dispatch(actions.setDefense({ personnel: v })) });
  const coverage = select({ label: 'Coverage', compact: true, options: coverageOptions(), dataset: { gl: 'coverage' }, onChange: (v) => dispatch(actions.setCoverage(v)) });
  const quick = QUICK_COVERAGES.map((q) => button({
    label: q.label, size: 'sm', title: `Switch to ${q.label} and re-run the same seed`, dataset: { gl: `quick-${q.id}` }, pressed: false,
    onClick: () => dispatch(actions.setCoverage(q.id, { rerun: true })),
  }));

  const ribbon = h('div', { class: 'gl-ribbon' },
    h('div', { class: 'gl-ribbon__group gl-desktop-only', attrs: { role: 'group', 'aria-label': 'Offense' } }, h('span', { class: 'gl-ribbon__tag is-off', text: 'OFF' }), formation.el, personnel.el, concept.el),
    h('div', { class: 'gl-ribbon__group gl-ribbon__group--def', attrs: { role: 'group', 'aria-label': 'Defense' } }, h('span', { class: 'gl-ribbon__tag is-def gl-desktop-only', text: 'DEF' }), h('div', { class: 'gl-desktop-only' }, pkg.el), coverage.el),
    h('div', { class: 'gl-ribbon__group gl-ribbon__group--quick', attrs: { role: 'group', 'aria-label': 'One-tap coverage: switch and re-run' } }, quick.map((q) => q.el)));

  const el = h('header', { class: 'gl-toolbar', dataset: { gl: 'toolbar' } }, top, ribbon);

  let lastPersonnel = null;
  function update(state) {
    const play = state.play;
    setText(name, play.name);
    setText(sub, downDistance(play.situation));
    seed.set(play.seed);
    badge.update(state);
    run.setLabel(state.mode === 'replay' && !state.sim.stale ? 'Re-run' : 'Run');
    tLeft.setPressed(state.ui.panels.left);
    tBottom.setPressed(state.ui.panels.bottom);
    tRight.setPressed(state.ui.panels.right);
    if (play.offense.personnel !== lastPersonnel) {
      lastPersonnel = play.offense.personnel;
      formation.setOptions(formationOptions(lastPersonnel), play.offense.formationId);
    }
    formation.set(play.offense.formationId);
    personnel.set(play.offense.personnel);
    concept.set(play.offense.conceptId || '');
    pkg.set(typeof play.defense.personnel === 'string' ? play.defense.personnel : '');
    coverage.set(play.defense.coverageId);
    for (let i = 0; i < quick.length; i++) quick[i].setPressed(QUICK_COVERAGES[i].id === play.defense.coverageId);
  }

  return { el, update };
}
