// GRIDIRON LAB - Phase 3 feature "playbook" (docs/UI_GUIDE.md section 9).
//   Playbook panel ('playbook', left sidebar / More tab)   My plays (save, save as, rename, branch, delete, folders,
//                                                          tags, search, sort, thumbnails), Starter (17 ready-made
//                                                          plays), Share (JSON export / import, link, PNG pictures),
//                                                          History (labelled undo / redo list, jump to any step)
//   Toolbar button (data-gl="playbook-toolbar")            Save / Save as / open the panel at a section
//   Ctrl+S / Cmd+S                                         Save
//   Autosave                                               the working play is written to browser storage 0.6 s after
//                                                          the last edit and restored at the next start
//   Link                                                   index.html#play=z1.... opens the play packed in the link
// Pure logic: library.js, exchange.js, starter.js, historyLabels.js, diagram.js, controller.js and
// src/analysis/playHash.js + ./link.js (unit-tested in tests/ui-playbook).

import { hashPayload } from '../../../analysis/playHash.js';
import { decodePlayHash } from './link.js';
import { STORAGE_NAMESPACE } from '../../storage.js';
import { createPlaybookController, reducePlaybook, reduceOverlays, playbookState, PLAYBOOK_KEYS } from './controller.js';
import { createPlaybookMount } from './panel.js';

export const PLAYBOOK_PANEL_ID = 'playbook';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** A small "book" icon (the shared icon set has none); stroke = currentColor like the other icons. */
function bookIcon(size) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const attrs = { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' };
  for (const k of Object.keys(attrs)) svg.setAttribute(k, String(attrs[k]));
  svg.classList.add('gl-icon');
  for (const d of ['M5 4.5h11a3 3 0 0 1 3 3v12H8a3 3 0 0 1-3-3z', 'M5 16.5a3 3 0 0 1 3-3h11', 'M9 8.5h6']) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

export function registerPlaybookFeature(ctx) {
  const { store, actions, dispatch, getState, h, w, toast } = ctx;
  ctx.registerReducer('playbook/set', reducePlaybook);
  ctx.registerReducer('playbook/overlays', reduceOverlays);
  const controller = createPlaybookController({ store });
  const bridge = { panel: null, pending: null };
  // Store-only work (no DOM): load the library and put the autosaved play back before the first frame is drawn.
  const started = controller.init();

  ctx.registerPanel({ id: PLAYBOOK_PANEL_ID, title: 'Playbook', icon: 'list', region: 'left', mobileTab: 'more', order: 900, mount: createPlaybookMount(controller, bridge) });

  /** Bring the panel on screen and run `fn(panel)` once it is mounted. */
  function withPanel(fn) {
    let done = false;
    const once = (panel) => {
      if (done) return;
      done = true;
      fn(panel);
    };
    // The panel mounts lazily: synchronously inside the dispatch below, or on a later frame. Either way `once` runs once.
    if (!bridge.panel) bridge.pending = once;
    if (getState().ui.layout === 'mobile') dispatch(actions.openSheet('more', 'full', PLAYBOOK_PANEL_ID));
    else {
      if (!getState().ui.panels.left) dispatch(actions.togglePanel('left', true));
      dispatch(actions.setActivePanel('left', PLAYBOOK_PANEL_ID));
    }
    if (bridge.panel) {
      if (bridge.pending === once) bridge.pending = null;
      once(bridge.panel);
    }
  }

  function quickSave() {
    const r = controller.save();
    if (r.needName) return withPanel((p) => p.saveAs());
    if (r.persisted === false) toast(r.error, { kind: 'bad', ms: 6000 });
    else toast(`Saved "${r.entry.name}"`, { kind: 'good' });
    return null;
  }

  ctx.onReady(({ layout }) => {
    // Toolbar entry point: one button in the top bar, on desktop and on phones.
    const host = layout && layout.slots && layout.slots.toolbar ? layout.slots.toolbar.querySelector('.gl-topbar__toggles') : null;
    if (host) {
      const btn = h('button', { class: 'gl-btn gl-btn--ghost gl-btn--icon gl-playbook-toolbar', type: 'button', title: 'Playbook: save, open, import, export', dataset: { gl: 'playbook-toolbar' }, attrs: { 'aria-label': 'Playbook', 'aria-haspopup': 'menu' } }, bookIcon(18));
      const dot = h('span', { class: 'gl-playbook-toolbar__dot', hidden: true, attrs: { 'aria-hidden': 'true' } });
      btn.appendChild(dot);
      btn.addEventListener('click', () => {
        const cur = playbookState(getState());
        const entry = controller.currentEntry();
        w.menu({
          label: 'Playbook',
          anchor: btn,
          items: [
            { label: entry ? (cur.dirty ? `Save "${entry.name}"` : 'Saved - no changes') : 'Save to my playbook\u2026', icon: 'check', hint: 'Ctrl+S', disabled: !!entry && !cur.dirty, dataset: { gl: 'playbook-toolbar-save' }, onSelect: quickSave },
            { label: 'Save as a new play\u2026', icon: 'plus', dataset: { gl: 'playbook-toolbar-save-as' }, onSelect: () => withPanel((p) => p.saveAs()) },
            'separator',
            { label: 'My plays', icon: 'list', dataset: { gl: 'playbook-toolbar-library' }, onSelect: () => withPanel((p) => p.showTab('library')) },
            { label: 'Starter plays', icon: 'football', dataset: { gl: 'playbook-toolbar-starter' }, onSelect: () => withPanel((p) => p.showTab('starter')) },
            { label: 'Import / export / pictures', icon: 'swap', dataset: { gl: 'playbook-toolbar-share' }, onSelect: () => withPanel((p) => p.showTab('share')) },
            { label: 'Edit history', icon: 'undo', dataset: { gl: 'playbook-toolbar-history' }, onSelect: () => withPanel((p) => p.showTab('history')) },
          ],
        });
      });
      host.insertBefore(btn, host.firstChild);
      ctx.subscribe((s) => playbookState(s).dirty, (dirty) => {
        dot.hidden = !dirty;
      }, { fireNow: true });
    }

    // Ctrl+S / Cmd+S saves (also while typing in a field; never while a dialog or menu is open).
    document.addEventListener('keydown', (ev) => {
      if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || String(ev.key).toLowerCase() !== 's') return;
      ev.preventDefault();
      if (document.querySelector('.gl-modal-backdrop, .gl-menu')) return;
      quickSave();
    });

    // Do not lose the last half second of edits when the page goes away.
    const flush = () => controller.flush();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
    // The playbook was changed in another tab of the same browser.
    window.addEventListener('storage', (ev) => {
      if (ev.key === STORAGE_NAMESPACE + PLAYBOOK_KEYS.library) controller.reloadLibrary();
    });

    // A play packed into the address (index.html#play=...). It is opened, not saved: Undo returns to the old play.
    async function openFromHash() {
      const hash = String(window.location.hash || '');
      if (hashPayload(hash) === null) return false;
      const res = await decodePlayHash(hash);
      try {
        window.history.replaceState(null, '', String(window.location.href).split('#')[0]);
      } catch { /* file:// pages may refuse: the link then simply stays in the address bar */ }
      if (!res) return false;
      if (!res.ok) {
        toast(res.error, { kind: 'bad', ms: 7000 });
        return false;
      }
      const r = controller.openShared(res.value);
      if (!r.ok) toast(r.error, { kind: 'bad', ms: 7000 });
      else toast(`Opened the shared play "${r.play.name}". Save it to keep it in your playbook.`, { kind: 'good', ms: 5000 });
      return r.ok;
    }
    window.addEventListener('hashchange', () => {
      openFromHash();
    });
    openFromHash().then((opened) => {
      if (!opened && started.restored) toast(`Picked up where you left off: "${started.restored.name}"`, { ms: 3200 });
      const note = playbookState(getState()).storageNote;
      if (note) toast(note, { kind: 'bad', ms: 7000 });
    });
  });

  return controller;
}
