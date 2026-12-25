// GRIDIRON LAB - layout shell (docs/UI_GUIDE.md sections 3 and 7).
//
//   desktop (>= 900 px)                               mobile (< 900 px)
//   +--------------------- toolbar -----------------+ +------ top bar ------+
//   | left    |        field canvas       | right   | | quick coverage      |
//   | sidebar |   (context bar under it)  | sidebar | |   full-bleed field  |
//   +---------+---------------------------+---------+ +--- bottom sheet ----+   (half / full, drag handle; slides
//   |              bottom panel                     | |   context bar       |    up from behind the context bar)
//   +-----------------------------------------------+ +------ tab bar ------+
//
// The same panel elements (src/ui/panels/registry.js) are shown in the sidebars / bottom panel on desktop and inside
// the bottom sheet on phones: the layout MOVES each panel's element between hosts, it never re-mounts it.
// Which layout is active is decided by a media query and mirrored to state.ui.layout and the root element's classes
// (.is-desktop / .is-mobile), so the stylesheet never has to guess.

import { actions } from './store.js';
import { h, button, tabs, clear, setText, widgets, toast, emptyState, holdBack, revealActiveTab } from './widgets.js';
import { icon } from './icons.js';
import { fmt } from './format.js';
import { MOBILE_TABS, panelsForRegion, panelsForTab, listPanels, onPanelsChanged } from './panels/registry.js';
import { createOverlayChips } from './overlayMenu.js';

// Phone layout: narrow screens AND short ones. A phone turned sideways is 640-930 px wide but only 360-430 px tall;
// the desktop layout (two sidebars + a bottom panel) leaves no room for the field there.
export const MOBILE_QUERY = '(max-width: 899.98px), (max-height: 599.98px)';
/** Phone held sideways: the sheet docks to the right of the field instead of covering it from below. */
export const LANDSCAPE_QUERY = '(orientation: landscape) and (max-height: 599.98px)';
/** Below this much visible field height (CSS px) the field controls fold into two columns. */
export const SHORT_STAGE_PX = 290;
const BOTTOM_SIZES = ['s', 'm', 'l'];
const REGION_TITLES = { left: 'Offense', right: 'Defense', bottom: 'Analysis' };

export function createLayout(opts) {
  const root = opts.root;
  const store = opts.store;
  const dispatch = store.dispatch;
  let renderer = null;

  // ---- skeleton ---------------------------------------------------------------------------------------------
  const toolbarSlot = h('div', { class: 'gl-slot gl-slot--toolbar' });
  const canvas = h('canvas', { class: 'gl-canvas', tabIndex: 0, dataset: { gl: 'field' }, attrs: { role: 'application', 'aria-label': 'Football field. Drag players to move them, drag empty field to pan, pinch or scroll to zoom.' } });
  const stageBadge = h('div', { class: 'gl-stage__badge gl-mobile-only' });
  const modeTag = h('div', { class: 'gl-stage__mode', dataset: { gl: 'mode-tag' } });
  const fieldCtl = h('div', { class: 'gl-fieldctl', attrs: { role: 'group', 'aria-label': 'Field view' } });
  const layersPop = h('div', { class: 'gl-popover gl-layers', hidden: true, attrs: { role: 'dialog', 'aria-label': 'Overlays' } });
  const stage = h('div', { class: 'gl-stage', dataset: { gl: 'stage' } }, canvas, modeTag, stageBadge, fieldCtl, layersPop);
  const ctxSlot = h('div', { class: 'gl-slot gl-slot--ctx' });
  const center = h('main', { class: 'gl-center' }, stage, ctxSlot);

  function makeHost(region) {
    const strip = tabs({ items: [], label: `${REGION_TITLES[region]} panels`, onChange: (id) => dispatch(actions.setActivePanel(region, id)) });
    const body = h('div', { class: 'gl-host__body' });
    const tools = h('div', { class: 'gl-host__tools' });
    const el = h(region === 'bottom' ? 'section' : 'aside', { class: `gl-host gl-host--${region}`, dataset: { gl: `host-${region}` }, attrs: { 'aria-label': `${REGION_TITLES[region]} panel` } },
      h('div', { class: 'gl-host__head' }, strip.el, tools), body);
    return { region, el, strip, body, tools };
  }

  const hosts = { left: makeHost('left'), right: makeHost('right'), bottom: makeHost('bottom') };
  hosts.left.tools.appendChild(button({ icon: 'chevronLeft', title: 'Collapse left sidebar', variant: 'ghost', size: 'sm', onClick: () => dispatch(actions.togglePanel('left', false)) }).el);
  hosts.right.tools.appendChild(button({ icon: 'chevronRight', title: 'Collapse right sidebar', variant: 'ghost', size: 'sm', onClick: () => dispatch(actions.togglePanel('right', false)) }).el);
  const sizeBtn = button({ icon: 'chevronUp', title: 'Change bottom panel height', variant: 'ghost', size: 'sm', dataset: { gl: 'bottom-size' }, onClick: () => {
    const cur = BOTTOM_SIZES.indexOf(store.getState().ui.bottomSize);
    dispatch(actions.setUi({ bottomSize: BOTTOM_SIZES[(cur + 1) % BOTTOM_SIZES.length] }));
  } });
  hosts.bottom.tools.appendChild(sizeBtn.el);
  hosts.bottom.tools.appendChild(button({ icon: 'chevronDown', title: 'Collapse bottom panel', variant: 'ghost', size: 'sm', onClick: () => dispatch(actions.togglePanel('bottom', false)) }).el);

  const body = h('div', { class: 'gl-body' }, hosts.left.el, center, hosts.right.el);

  // ---- mobile: tab bar + bottom sheet -----------------------------------------------------------------------
  const sheetTitle = h('div', { class: 'gl-sheet__title' });
  const sheetStrip = tabs({ items: [], label: 'Sheet panels', class: 'gl-sheet__tabs', onChange: (id) => {
    const tab = store.getState().ui.activeSheet;
    if (tab) dispatch(actions.openSheet(tab, undefined, id));
  } });
  const sheetBody = h('div', { class: 'gl-sheet__body', dataset: { gl: 'sheet-body' } });
  const sheetEmpty = emptyState('Nothing here yet', 'Panels for this tab arrive with the next feature set.');
  const sheetSize = button({ icon: 'chevronUp', title: 'Expand / shrink sheet', variant: 'ghost', size: 'sm', dataset: { gl: 'sheet-size' }, onClick: () => {
    const s = store.getState().ui;
    dispatch(actions.openSheet(s.activeSheet, s.sheetSize === 'full' ? 'half' : 'full'));
  } });
  const sheetClose = button({ icon: 'close', title: 'Close sheet', variant: 'ghost', size: 'sm', dataset: { gl: 'sheet-close' }, onClick: () => dispatch(actions.closeSheet()) });
  const grab = h('div', { class: 'gl-sheet__grab', dataset: { gl: 'sheet-handle' }, attrs: { role: 'separator', 'aria-label': 'Drag to resize the sheet; tap to expand or shrink' } }, h('span', { class: 'gl-sheet__grip' }));
  const sheetHead = h('div', { class: 'gl-sheet__head' }, sheetTitle, sheetStrip.el, h('div', { class: 'gl-host__tools' }, sheetSize.el, sheetClose.el));
  const sheet = h('div', { class: 'gl-sheet', dataset: { gl: 'sheet' }, attrs: { role: 'dialog', 'aria-label': 'Panel sheet', 'aria-hidden': 'true' } }, grab, sheetHead, sheetBody);

  const tabBtns = MOBILE_TABS.map((t) => {
    const b = h('button', { class: 'gl-tabbar__btn', type: 'button', dataset: { gl: `tab-${t.id}`, tab: t.id }, attrs: { 'aria-pressed': 'false' } }, icon(t.icon, 20), h('span', { text: t.label }));
    b.addEventListener('click', () => {
      const cur = store.getState().ui.activeSheet;
      if (cur === t.id) dispatch(actions.closeSheet());
      else dispatch(actions.openSheet(t.id, cur ? undefined : 'half'));
    });
    return { id: t.id, el: b };
  });
  const tabbar = h('nav', { class: 'gl-tabbar', dataset: { gl: 'tabbar' }, attrs: { 'aria-label': 'Panels' } }, tabBtns.map((t) => t.el));

  const app = h('div', { class: 'gl-app' }, toolbarSlot, body, hosts.bottom.el, sheet, tabbar);
  clear(root);
  root.appendChild(app);

  // ---- field controls ---------------------------------------------------------------------------------------
  const chips = createOverlayChips({ store });
  const followBtn = button({ icon: 'target', title: 'Track the ball during replay', variant: 'ghost', pressed: true, dataset: { gl: 'follow' }, onClick: () => {
    const f = store.getState().ui.follow;
    const next = f === 'none' ? 'ball' : f === 'ball' && store.getState().selection.playerId ? 'player' : 'none';
    dispatch(actions.setUi({ follow: next }));
    toast(next === 'none' ? 'Camera tracking off' : next === 'ball' ? 'Camera tracks the ball' : `Camera follows ${store.getState().selection.playerId}`);
  } });
  const layersBtn = button({ icon: 'layers', title: 'Overlays', variant: 'ghost', pressed: false, dataset: { gl: 'layers' }, onClick: () => toggleLayers() });
  const fitBtn = button({ icon: 'fit', title: 'Fit the play (F); press again for the whole field', variant: 'ghost', dataset: { gl: 'fit' }, onClick: () => {
    if (!renderer) return;
    lastFit = renderer.autoFit && lastFit === 'play' ? 'field' : 'play';
    renderer.fit(lastFit);
  } });
  let lastFit = 'play';
  fieldCtl.appendChild(button({ icon: 'plus', title: 'Zoom in (+)', variant: 'ghost', dataset: { gl: 'zoom-in' }, onClick: () => renderer && renderer.zoomBy(1.3) }).el);
  fieldCtl.appendChild(button({ icon: 'minus', title: 'Zoom out (-)', variant: 'ghost', dataset: { gl: 'zoom-out' }, onClick: () => renderer && renderer.zoomBy(1 / 1.3) }).el);
  fieldCtl.appendChild(fitBtn.el);
  fieldCtl.appendChild(button({ icon: 'rotate', title: 'Rotate: offense attacks up / right', variant: 'ghost', dataset: { gl: 'rotate' }, onClick: () => {
    if (renderer) dispatch(actions.setUi({ fieldOrientation: renderer.orientation === 'up' ? 'right' : 'up' }));
  } }).el);
  fieldCtl.appendChild(followBtn.el);
  fieldCtl.appendChild(layersBtn.el);
  const namesChip = widgets.toggle({ label: 'Player names', value: false, onChange: (v) => dispatch(actions.setUi({ showNames: v })) });
  layersPop.appendChild(h('div', { class: 'gl-popover__head' }, h('span', { text: 'Overlays' }), button({ icon: 'close', title: 'Close overlays', variant: 'ghost', size: 'sm', onClick: () => toggleLayers(false) }).el));
  layersPop.appendChild(chips.el);
  layersPop.appendChild(h('div', { class: 'gl-popover__foot' }, namesChip.el));

  let layersBack = null;
  function toggleLayers(force) {
    const open = typeof force === 'boolean' ? force : layersPop.hidden;
    if (open === !layersPop.hidden) return;
    layersPop.hidden = !open;
    layersBtn.setPressed(open);
    if (open) layersBack = holdBack(() => toggleLayers(false));
    else if (layersBack) {
      const r = layersBack;
      layersBack = null;
      r();
    }
  }
  document.addEventListener('pointerdown', (ev) => {
    if (!layersPop.hidden && !layersPop.contains(ev.target) && !layersBtn.el.contains(ev.target)) toggleLayers(false);
  }, true);

  // ---- panel manager ----------------------------------------------------------------------------------------
  const instances = new Map(); // panel id -> { def, el, api, mounted, visible, subs, failed }
  let panelFrame = 0;

  function panelCtx(inst) {
    return {
      store,
      dispatch,
      getState: store.getState,
      actions,
      h,
      w: widgets,
      fmt,
      icon,
      toast,
      requestRender: () => renderer && renderer.requestRender(),
      renderer: () => renderer,
      /** store.subscribe that is removed automatically when the panel is destroyed. */
      subscribe: (selector, cb, o) => {
        const off = store.subscribe(selector, cb, o);
        inst.subs.push(off);
        return off;
      },
    };
  }

  function instanceOf(def) {
    let inst = instances.get(def.id);
    if (inst && inst.def !== def) {
      destroyInstance(inst); // the panel was re-registered: replace it
      inst = null;
    }
    if (!inst) {
      inst = { def, el: h('div', { class: 'gl-panel', dataset: { panel: def.id }, attrs: { role: 'tabpanel', 'aria-label': def.title } }), api: null, mounted: false, visible: false, subs: [], failed: false };
      inst.el.hidden = true;
      instances.set(def.id, inst);
    }
    return inst;
  }

  function destroyInstance(inst) {
    for (let i = 0; i < inst.subs.length; i++) inst.subs[i]();
    inst.subs = [];
    try {
      if (inst.api && typeof inst.api.destroy === 'function') inst.api.destroy();
    } catch (err) { /* a broken destroy must not block the layout */ }
    if (inst.el.parentNode) inst.el.parentNode.removeChild(inst.el);
    instances.delete(inst.def.id);
  }

  function fail(inst, where, err) {
    inst.failed = true;
    clear(inst.el);
    inst.el.appendChild(h('div', { class: 'gl-panel__error', text: `The "${inst.def.title}" panel failed to ${where}: ${err && err.message ? err.message : err}` }));
    if (typeof console !== 'undefined') console.warn(`panel '${inst.def.id}' ${where} failed`, err);
  }

  function show(inst, on) {
    if (inst.el.hidden === !on && inst.visible === on) return;
    inst.el.hidden = !on;
    inst.visible = on;
    if (!on) return;
    if (!inst.mounted) {
      inst.mounted = true;
      try {
        inst.api = inst.def.mount(inst.el, panelCtx(inst)) || null;
      } catch (err) {
        fail(inst, 'mount', err);
      }
    }
    updateOne(inst, store.getState());
  }

  function updateOne(inst, state) {
    if (!inst.visible || inst.failed || !inst.api || typeof inst.api.update !== 'function') return;
    try {
      inst.api.update(state);
    } catch (err) {
      fail(inst, 'update', err);
    }
  }

  function activeIn(list, wanted) {
    if (list.length === 0) return null;
    for (let i = 0; i < list.length; i++) if (list[i].id === wanted) return wanted;
    return list[0].id;
  }

  /** Put every panel element in the right host for the current layout and show the active ones. */
  function placePanels() {
    const ui = store.getState().ui;
    const mobile = ui.layout === 'mobile';
    const shown = new Set();
    const all = listPanels();
    for (const inst of Array.from(instances.values())) if (all.indexOf(inst.def) < 0) destroyInstance(inst);
    if (mobile) {
      const tab = ui.activeSheet;
      const list = tab ? panelsForTab(tab) : [];
      const active = tab ? activeIn(list, ui.sheetPanel[tab]) : null;
      sheetStrip.setItems(list.length > 1 ? list.map((d) => ({ id: d.id, label: d.title })) : [], active);
      sheetStrip.el.hidden = list.length <= 1;
      revealActiveTab(sheetStrip.el);
      const meta = MOBILE_TABS.find((t) => t.id === tab);
      setText(sheetTitle, list.length === 1 ? list[0].title : meta ? meta.label : '');
      sheetTitle.hidden = list.length > 1;
      for (let i = 0; i < list.length; i++) {
        const inst = instanceOf(list[i]);
        if (inst.el.parentNode !== sheetBody) sheetBody.appendChild(inst.el);
        if (list[i].id === active) shown.add(inst);
      }
      if (tab && list.length === 0) {
        if (sheetEmpty.parentNode !== sheetBody) sheetBody.appendChild(sheetEmpty);
      } else if (sheetEmpty.parentNode) sheetEmpty.parentNode.removeChild(sheetEmpty);
    } else {
      for (const region of ['left', 'right', 'bottom']) {
        const host = hosts[region];
        const list = panelsForRegion(region);
        const active = activeIn(list, ui.activePanel[region]);
        host.strip.setItems(list.map((d) => ({ id: d.id, label: d.title, icon: d.icon })), active);
        for (let i = 0; i < list.length; i++) {
          const inst = instanceOf(list[i]);
          if (inst.el.parentNode !== host.body) host.body.appendChild(inst.el);
          if (list[i].id === active && ui.panels[region]) shown.add(inst);
        }
      }
    }
    for (const inst of instances.values()) show(inst, shown.has(inst));
  }

  function schedulePanelUpdate() {
    if (panelFrame) return;
    panelFrame = requestAnimationFrame(() => {
      panelFrame = 0;
      const state = store.getState();
      for (const inst of instances.values()) updateOne(inst, state);
    });
  }

  // ---- sheet behaviour --------------------------------------------------------------------------------------

  /** Distance from the bottom of the app to the sheet's bottom edge: the tab bar plus the context bar, so the replay
   *  transport / design tools stay reachable while a sheet is open. */
  function sheetBase() {
    const appRect = app.getBoundingClientRect();
    const ctxTop = ctxSlot.getBoundingClientRect().top;
    const base = appRect.bottom - (ctxSlot.offsetHeight > 0 ? ctxTop : tabbar.getBoundingClientRect().top);
    return Math.max(tabbar.offsetHeight, Math.round(base));
  }

  function isLandscape() {
    return app.classList.contains('is-landscape');
  }

  function sheetHeights() {
    const total = app.clientHeight - sheetBase();
    const top = toolbarSlot.offsetHeight;
    if (isLandscape()) {
      // docked beside the field: always the full height of the stage; half / full is the WIDTH (sheetWidth)
      const side = Math.max(120, total - top);
      return { half: side, full: side };
    }
    return { half: Math.round(Math.max(200, total * 0.46)), full: Math.max(220, total - Math.min(top, 56) - 6) };
  }

  /** Landscape only: the docked sheet's width in CSS px (half = beside the field, full = over it). */
  function sheetWidth(size) {
    const w = app.clientWidth;
    return size === 'full' ? w : Math.round(Math.min(w, Math.max(300, w * 0.46)));
  }

  function applySheet(animate) {
    const ui = store.getState().ui;
    const open = ui.layout === 'mobile' && ui.activeSheet !== null;
    const hts = sheetHeights();
    const hgt = open ? (ui.sheetSize === 'full' ? hts.full : hts.half) : 0;
    sheet.classList.toggle('is-dragging', !animate);
    sheet.style.bottom = `${sheetBase()}px`;
    sheet.style.height = `${open ? hgt : Math.max(hts.half, sheet.offsetHeight)}px`;
    sheet.style.width = isLandscape() ? `${sheetWidth(ui.sheetSize)}px` : '';
    if (open) revealActiveTab(sheet.querySelector('.gl-sheet__tabs'));
    // toasts sit just above the context bar (never on top of it or of the tab bar)
    // (final pass: with a sheet open in portrait they sit above the sheet's top edge instead of over its controls,
    // but never higher than 90 px below the top of the app)
    const appBox = app.getBoundingClientRect();
    let toastBottom = Math.max(0, Math.round(appBox.bottom - (ctxSlot.offsetHeight > 0 ? ctxSlot.getBoundingClientRect().top : tabbar.getBoundingClientRect().top)));
    if (open && !isLandscape()) toastBottom = Math.max(toastBottom, Math.min(Math.round(sheetBase() + hgt), Math.round(appBox.height) - 90));
    root.style.setProperty('--gl-toast-bottom', `${toastBottom}px`);
    sheet.classList.toggle('is-open', open);
    sheet.setAttribute('aria-hidden', open ? 'false' : 'true');
    sheet.dataset.size = ui.sheetSize;
    sheetSize.setIcon(ui.sheetSize === 'full' ? 'chevronDown' : 'chevronUp');
    for (let i = 0; i < tabBtns.length; i++) {
      const on = open && tabBtns[i].id === ui.activeSheet;
      tabBtns[i].el.setAttribute('aria-pressed', on ? 'true' : 'false');
      tabBtns[i].el.classList.toggle('is-active', on);
    }
    reportInsets(open ? hgt : 0);
  }

  function reportInsets(sheetH) {
    const ui = store.getState().ui;
    const stageRect = stage.getBoundingClientRect();
    let bottom = 0;
    let right = 0;
    if (ui.layout === 'mobile' && sheetH > 0) {
      if (isLandscape()) {
        const sw = sheetWidth(ui.sheetSize);
        right = sw >= stageRect.width * 0.72 ? 0 : sw;
      } else {
        const sheetTop = app.getBoundingClientRect().bottom - sheetBase() - sheetH;
        const overlap = Math.max(0, stageRect.bottom - sheetTop);
        // A full-height sheet hides the field entirely: keep the framing instead of squeezing it into a sliver.
        bottom = overlap > stageRect.height * 0.72 ? 0 : overlap;
      }
    }
    // What is left of the field decides where its own controls go: they move clear of a docked sheet, sit above a
    // half sheet, and fold into two columns when the visible strip is shorter than the six-button column.
    app.style.setProperty('--gl-stage-cover-b', `${bottom}px`);
    app.style.setProperty('--gl-stage-cover-r', `${right}px`);
    app.classList.toggle('is-short-stage', ui.layout === 'mobile' && stageRect.height - bottom < SHORT_STAGE_PX);
    if (renderer) renderer.setInsets({ bottom, right });
  }

  // Drag handle: follow the finger, then settle on closed / half / full. A tap toggles half <-> full.
  let drag = null;
  function onGrabDown(ev) {
    if (store.getState().ui.activeSheet === null) return;
    // the header row drags the sheet too (the 24 px strip alone is a small target) - but never from one of its
    // tabs or buttons, which keep their own taps
    const fromHead = ev.currentTarget === sheetHead;
    if (fromHead && ev.target && typeof ev.target.closest === 'function' && ev.target.closest('button, [role="tab"], a, input, select')) return;
    drag = { id: ev.pointerId, y0: ev.clientY, h0: sheet.offsetHeight, moved: false, lastY: ev.clientY, lastT: ev.timeStamp, vy: 0, el: ev.currentTarget, fromHead, side: isLandscape() };
    try { ev.currentTarget.setPointerCapture(ev.pointerId); } catch (err) { /* synthetic pointer */ }
    sheet.classList.add('is-dragging');
    ev.preventDefault();
  }
  function onGrabMove(ev) {
    if (!drag || ev.pointerId !== drag.id) return;
    const dy = ev.clientY - drag.y0;
    if (Math.abs(dy) > 6) drag.moved = true;
    if (!drag.moved || drag.side) return; // docked beside the field there is no height to drag: a tap toggles the width
    const hts = sheetHeights();
    const hgt = Math.max(40, Math.min(hts.full, drag.h0 - dy));
    sheet.style.height = `${hgt}px`;
    const dt = Math.max(1, ev.timeStamp - drag.lastT);
    drag.vy = (ev.clientY - drag.lastY) / dt;
    drag.lastY = ev.clientY;
    drag.lastT = ev.timeStamp;
    ev.preventDefault();
  }
  function onGrabUp(ev) {
    if (!drag || ev.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    try { d.el.releasePointerCapture(ev.pointerId); } catch (err) { /* not captured */ }
    sheet.classList.remove('is-dragging');
    const ui = store.getState().ui;
    if (!d.moved) {
      if (!d.fromHead) dispatch(actions.openSheet(ui.activeSheet, ui.sheetSize === 'full' ? 'half' : 'full'));
      return;
    }
    if (d.side) {
      applySheet(true);
      return;
    }
    const hts = sheetHeights();
    const hgt = sheet.offsetHeight;
    const fling = d.vy > 0.6 ? 1 : d.vy < -0.6 ? -1 : 0; // px/ms; positive = downward
    let target;
    if (fling > 0) target = hgt < hts.half * 1.05 ? 'closed' : 'half';
    else if (fling < 0) target = 'full';
    else if (hgt < hts.half * 0.55) target = 'closed';
    else target = hgt > (hts.half + hts.full) / 2 ? 'full' : 'half';
    if (target === 'closed') dispatch(actions.closeSheet());
    else if (target === ui.sheetSize) applySheet(true);
    else dispatch(actions.openSheet(ui.activeSheet, target));
  }
  grab.addEventListener('pointerdown', onGrabDown);
  grab.addEventListener('pointermove', onGrabMove);
  grab.addEventListener('pointerup', onGrabUp);
  grab.addEventListener('pointercancel', onGrabUp);
  sheetHead.addEventListener('pointerdown', onGrabDown);
  sheetHead.addEventListener('pointermove', onGrabMove);
  sheetHead.addEventListener('pointerup', onGrabUp);
  sheetHead.addEventListener('pointercancel', onGrabUp);

  // ---- responsive switch ------------------------------------------------------------------------------------
  const mq = window.matchMedia(MOBILE_QUERY);
  const mqLand = window.matchMedia(LANDSCAPE_QUERY);
  function applyLayout() {
    const mobile = mq.matches;
    app.classList.toggle('is-mobile', mobile);
    app.classList.toggle('is-desktop', !mobile);
    app.classList.toggle('is-landscape', mobile && mqLand.matches);
    // dialogs, menus and toasts live outside .gl-app: they size for touch from this class on <html>
    document.documentElement.classList.toggle('gl-mobile', mobile);
    dispatch(actions.setUi({ layout: mobile ? 'mobile' : 'desktop' }));
    applySheet(false);
  }
  if (mq.addEventListener) mq.addEventListener('change', applyLayout);
  else if (mq.addListener) mq.addListener(applyLayout);
  if (mqLand.addEventListener) mqLand.addEventListener('change', applyLayout);
  else if (mqLand.addListener) mqLand.addListener(applyLayout);

  // Android Back closes the open sheet instead of leaving the app.
  let sheetBack = null;
  function syncSheetBack() {
    const ui = store.getState().ui;
    const open = ui.layout === 'mobile' && ui.activeSheet !== null;
    if (open && !sheetBack) sheetBack = holdBack(() => dispatch(actions.closeSheet()));
    else if (!open && sheetBack) {
      const r = sheetBack;
      sheetBack = null;
      r();
    }
  }

  function applyChrome(state) {
    const ui = state.ui;
    app.classList.toggle('no-left', !ui.panels.left);
    app.classList.toggle('no-right', !ui.panels.right);
    app.classList.toggle('no-bottom', !ui.panels.bottom);
    app.dataset.bottom = ui.bottomSize;
    app.dataset.mode = state.mode;
    setText(modeTag, state.mode === 'replay' ? 'REPLAY' : ui.tool === 'draw' ? 'DRAW ROUTE' : 'DESIGN');
    modeTag.dataset.mode = state.mode === 'replay' ? 'replay' : ui.tool === 'draw' ? 'draw' : 'design';
    followBtn.setPressed(ui.follow !== 'none');
    namesChip.set(ui.showNames);
    chips.update(state);
  }

  const unsub = [];
  unsub.push(store.subscribe((s) => [s.ui.layout, s.ui.activeSheet, s.ui.sheetPanel, s.ui.activePanel, s.ui.panels], () => placePanels()));
  unsub.push(store.subscribe((s) => [s.ui.layout, s.ui.activeSheet, s.ui.sheetSize], () => applySheet(true)));
  unsub.push(store.subscribe((s) => [s.ui.layout, s.ui.activeSheet], () => syncSheetBack()));
  unsub.push(store.subscribe((s) => [s.ui, s.mode, s.overlays], (v, p, state) => applyChrome(state)));
  unsub.push(store.subscribe(() => schedulePanelUpdate()));
  unsub.push(onPanelsChanged(() => placePanels()));
  window.addEventListener('resize', () => applySheet(false));
  // The context bar changes height with the mode (transport vs. design tools): keep the sheet sitting on top of it.
  let ctxObserver = null;
  if (typeof ResizeObserver !== 'undefined') {
    ctxObserver = new ResizeObserver(() => {
      if (store.getState().ui.layout === 'mobile') applySheet(false);
    });
    ctxObserver.observe(ctxSlot);
  }

  return {
    el: app,
    canvas,
    stage,
    slots: { toolbar: toolbarSlot, ctx: ctxSlot, stageBadge },
    hosts,
    sheet,
    /** Finish wiring once the renderer exists, then do the first placement. */
    start(deps) {
      renderer = deps.renderer;
      applyLayout();
      applyChrome(store.getState());
      placePanels();
      applySheet(false);
    },
    placePanels,
    closeLayers: () => toggleLayers(false),
    isLayersOpen: () => !layersPop.hidden,
    destroy() {
      if (ctxObserver) ctxObserver.disconnect();
      for (let i = 0; i < unsub.length; i++) unsub[i]();
      for (const inst of Array.from(instances.values())) destroyInstance(inst);
    },
  };
}
