// GRIDIRON LAB - the overlay menu, built from the overlay registry (new overlays appear automatically).
// createOverlayChips({ store }) -> { el, update(state), destroy() }; used by the field's Layers popover and the View
// panel.
//
//   presets   one tap sets a whole study view (features/overlays/catalog.js PRESETS); the chip of the preset the
//             current toggles match is lit
//   groups    Offense / Defense / Quarterback / Protection / Movement, then any other feature's groups
//   legend    what the colours of every overlay that is switched on mean (collapsed by default)
//
// Everything here is a real view setting: a toggle writes state.overlays through actions.toggleOverlay.
// data-gl: overlay-chips (the container), overlays-preset-<id>, overlays-toggle-<overlayId>, overlays-legend,
// overlays-legend-toggle. The menu exists twice in the page (popover + View panel); the second instance's values
// carry the suffix "-2" so every data-gl stays unique. Each toggle chip also keeps data-overlay="<id>".

import { actions } from './store.js';
import { h, chip, clear } from './widgets.js';
import { overlayGroups, overlayEnabled, onOverlaysChanged, listOverlays } from './renderer/overlays.js';
import { PRESETS, presetById, presetChanges, activePreset, sortGroups, legendFor, overlayInfo } from './features/overlays/catalog.js';

let instances = 0;

export function createOverlayChips(opts) {
  const store = opts.store;
  const suffix = instances === 0 ? '' : `-${instances + 1}`;
  instances++;
  const gl = (name) => `${name}${suffix}`;
  const el = h('div', { class: 'gl-chips gl-overlays', dataset: { gl: gl('overlay-chips') } });
  let chips = [];
  let presetChips = [];
  let legendOpen = false;
  let legendBody = null;
  let legendBtn = null;
  let seenOverlays = null;
  let seenMode = null;

  function applyPreset(id) {
    const changes = presetChanges(presetById(id), listOverlays(), store.getState().overlays);
    for (let i = 0; i < changes.length; i++) store.dispatch(actions.toggleOverlay(changes[i].id, changes[i].value));
  }

  function swatch(entry) {
    return h('span', { class: `gl-overlays__swatch gl-overlays__swatch--${entry.mark}`, style: { color: entry.color } });
  }

  function renderLegend(state) {
    if (!legendBody) return;
    clear(legendBody);
    const rows = legendFor(listOverlays(), state.overlays, state.mode);
    if (rows.length === 0) {
      legendBody.appendChild(h('p', { class: 'gl-overlays__hint', text: 'No overlays are switched on.' }));
      return;
    }
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      legendBody.appendChild(h('div', { class: `gl-overlays__entry${r.idle ? ' is-idle' : ''}` },
        h('div', { class: 'gl-overlays__name', text: r.idle ? `${r.label} (shown during replay)` : r.label }),
        h('div', { class: 'gl-overlays__about', text: r.about }),
        h('ul', { class: 'gl-overlays__keys' }, r.legend.map((k) => h('li', null, swatch(k), h('span', { text: k.text }))))));
    }
  }

  function setLegendOpen(open) {
    legendOpen = open;
    if (!legendBody) return;
    legendBody.hidden = !open;
    legendBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    legendBtn.classList.toggle('is-open', open);
    // (the field popover grows while the legend is open - styles.css .gl-layers.is-legend-open - and the legend is
    // brought into view: on a phone it sits below the chips in a short scrolling panel)
    const pop = el.closest ? el.closest('.gl-layers') : null;
    if (pop) {
      pop.classList.toggle('is-legend-open', open);
    }
    if (open) renderLegend(store.getState());
    if (open && pop && typeof pop.scrollTo === 'function') pop.scrollTo(0, Math.max(0, legendBtn.offsetTop - 4));
  }

  function build() {
    clear(el);
    chips = [];
    presetChips = [];
    const presetRow = h('div', { class: 'gl-chips__row' });
    for (let i = 0; i < PRESETS.length; i++) {
      const p = PRESETS[i];
      const c = chip({ label: p.label, title: p.about, dataset: { gl: gl(`overlays-preset-${p.id}`) }, onChange: () => applyPreset(p.id) });
      c.el.classList.add('gl-overlays__preset');
      presetChips.push({ id: p.id, c });
      presetRow.appendChild(c.el);
    }
    el.appendChild(h('div', { class: 'gl-chips__group' }, h('div', { class: 'gl-chips__title', text: 'Study presets' }), presetRow));

    const groups = sortGroups(overlayGroups());
    for (let g = 0; g < groups.length; g++) {
      const row = h('div', { class: 'gl-chips__row' });
      for (let i = 0; i < groups[g].items.length; i++) {
        const def = groups[g].items[i];
        const info = overlayInfo(def.id);
        const about = info ? info.about : def.label;
        const c = chip({
          label: def.label,
          dataset: { overlay: def.id, gl: gl(`overlays-toggle-${def.id}`) },
          title: def.modes && def.modes.length === 1 ? `${about} (${def.modes[0]} only)` : about,
          onChange: (v) => store.dispatch(actions.toggleOverlay(def.id, v)),
        });
        chips.push({ def, c });
        row.appendChild(c.el);
      }
      el.appendChild(h('div', { class: 'gl-chips__group' }, h('div', { class: 'gl-chips__title', text: groups[g].group }), row));
    }

    legendBody = h('div', { class: 'gl-overlays__legend', dataset: { gl: gl('overlays-legend') } });
    legendBtn = h('button', {
      class: 'gl-overlays__legend-btn', type: 'button', text: 'What the colours mean',
      dataset: { gl: gl('overlays-legend-toggle') }, attrs: { 'aria-expanded': 'false' },
    });
    legendBtn.addEventListener('click', () => setLegendOpen(!legendOpen));
    el.appendChild(h('div', { class: 'gl-chips__group' }, legendBtn, legendBody));
    setLegendOpen(legendOpen);
    seenOverlays = null;
    update(store.getState());
  }

  function update(state) {
    // Runs on every state change (every replay tick): do nothing unless a toggle or the mode changed.
    if (state.overlays === seenOverlays && state.mode === seenMode) return;
    seenOverlays = state.overlays;
    seenMode = state.mode;
    for (let i = 0; i < chips.length; i++) {
      const def = chips[i].def;
      const v = state.overlays[def.id];
      chips[i].c.set(v === undefined ? def.defaultOn : !!v);
      chips[i].c.el.classList.toggle('is-idle', !!def.modes && def.modes.indexOf(state.mode) < 0 && overlayEnabled({ ...def, modes: null }, state));
    }
    const active = activePreset(listOverlays(), state.overlays);
    for (let i = 0; i < presetChips.length; i++) presetChips[i].c.set(presetChips[i].id === active);
    if (legendOpen) renderLegend(state);
  }

  const off = onOverlaysChanged(build);
  const unsub = store.subscribe((s) => [s.overlays, s.mode], () => update(store.getState()));
  build();
  return { el, update, destroy: () => { off(); unsub(); } };
}
