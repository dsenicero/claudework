// GRIDIRON LAB - View panel: overlays, camera options, seed and the keyboard cheat sheet. On phones this is the
// "More" tab.

import { registerPanel } from './registry.js';
import { createOverlayChips } from '../overlayMenu.js';
import { defaultPlay } from '../../offense/playbuilder.js';
import { SHORTCUT_HELP } from '../shortcuts.js';

function mount(el, ctx) {
  const { h, w, actions, dispatch, store } = ctx;
  const chips = createOverlayChips({ store });
  const orient = w.segmented({
    label: 'Field orientation',
    options: [{ value: 'auto', label: 'Auto' }, { value: 'right', label: 'Attack right' }, { value: 'up', label: 'Attack up' }],
    onChange: (v) => dispatch(actions.setUi({ fieldOrientation: v })),
  });
  const follow = w.segmented({
    label: 'Camera tracking',
    options: [{ value: 'none', label: 'Off' }, { value: 'ball', label: 'Ball' }, { value: 'player', label: 'Selected player' }],
    onChange: (v) => dispatch(actions.setUi({ follow: v })),
  });
  const names = w.toggle({ label: 'Show player names', onChange: (v) => dispatch(actions.setUi({ showNames: v })) });
  const snap = w.toggle({ label: 'Snap to half-yard grid', onChange: (v) => dispatch(actions.setUi({ snap: v })) });
  const seed = w.numberInput({ label: 'Seed', min: 0, max: 4294967295, step: 1, onChange: (v) => dispatch(actions.setSeed(v)) });
  const dice = w.button({ label: 'New seed', icon: 'dice', size: 'sm', onClick: () => dispatch(actions.newSeed()) });
  const fitPlay = w.button({ label: 'Fit play', icon: 'fit', size: 'sm', onClick: () => ctx.renderer() && ctx.renderer().fit('play') });
  const fitField = w.button({ label: 'Whole field', icon: 'grid', size: 'sm', onClick: () => ctx.renderer() && ctx.renderer().fit('field') });
  const reset = w.button({
    label: 'Reset to demo play', variant: 'danger', size: 'sm',
    onClick: () => w.confirm('Replace the current play with the Trips Right Dagger demo? Undo history is cleared.', { title: 'Reset play', okLabel: 'Reset', danger: true })
      .then((ok) => { if (ok) dispatch(actions.setPlay(defaultPlay())); }),
  });
  const keys = h('dl', { class: 'gl-kv gl-keys' }, SHORTCUT_HELP.map((k) => [h('dt', null, h('kbd', { text: k[0] })), h('dd', { text: k[1] })]));
  el.append(
    w.section({ title: 'Overlays' }, chips.el).el,
    w.section({ title: 'Camera' }, w.field('Field orientation', orient.el), w.field('Camera tracking', follow.el), h('div', { class: 'gl-panel__bar' }, fitPlay.el, fitField.el), names.el).el,
    w.section({ title: 'Editing' }, snap.el).el,
    w.section({ title: 'Simulation' }, h('div', { class: 'gl-row' }, seed.el, dice.el), h('div', { class: 'gl-panel__bar' }, reset.el)).el,
    w.section({ title: 'Keyboard shortcuts', open: false, class: 'gl-desktop-only' }, keys).el,
  );

  function update(state) {
    chips.update(state);
    orient.set(state.ui.fieldOrientation);
    follow.set(state.ui.follow);
    names.set(state.ui.showNames);
    snap.set(state.ui.snap);
    seed.set(state.play.seed);
  }

  return { update, destroy: () => chips.destroy() };
}

export function registerViewPanel() {
  registerPanel({ id: 'view', title: 'View', icon: 'eye', region: 'right', mobileTab: 'more', order: 90, mount });
}
