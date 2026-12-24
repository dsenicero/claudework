// GRIDIRON LAB - overlay toggle chips, built from the overlay registry (new overlays appear automatically).
// createOverlayChips({ store }) -> { el, update(state) }; used by the field's Layers popover and the View panel.

import { actions } from './store.js';
import { h, chip, clear } from './widgets.js';
import { overlayGroups, overlayEnabled, onOverlaysChanged } from './renderer/overlays.js';

export function createOverlayChips(opts) {
  const store = opts.store;
  const el = h('div', { class: 'gl-chips', dataset: { gl: 'overlay-chips' } });
  let chips = [];

  function build() {
    clear(el);
    chips = [];
    const groups = overlayGroups();
    for (let g = 0; g < groups.length; g++) {
      const row = h('div', { class: 'gl-chips__row' });
      for (let i = 0; i < groups[g].items.length; i++) {
        const def = groups[g].items[i];
        const c = chip({
          label: def.label,
          dataset: { overlay: def.id },
          title: def.modes && def.modes.length === 1 ? `${def.label} (${def.modes[0]} mode)` : def.label,
          onChange: (v) => store.dispatch(actions.toggleOverlay(def.id, v)),
        });
        chips.push({ def, c });
        row.appendChild(c.el);
      }
      el.appendChild(h('div', { class: 'gl-chips__group' }, h('div', { class: 'gl-chips__title', text: groups[g].group }), row));
    }
    update(store.getState());
  }

  function update(state) {
    for (let i = 0; i < chips.length; i++) {
      const def = chips[i].def;
      const v = state.overlays[def.id];
      chips[i].c.set(v === undefined ? def.defaultOn : !!v);
      chips[i].c.el.classList.toggle('is-idle', !!def.modes && def.modes.indexOf(state.mode) < 0 && overlayEnabled({ ...def, modes: null }, state));
    }
  }

  const off = onOverlaysChanged(build);
  build();
  return { el, update, destroy: off };
}
