// GRIDIRON LAB - panel registry (docs/UI_GUIDE.md section 3). No DOM dependency.
//
//   registerPanel({
//     id: 'decision-log',          unique; registering an existing id REPLACES that panel
//     title: 'Decision Log',
//     icon: 'list',                name from src/ui/icons.js (optional)
//     region: 'left' | 'right' | 'bottom',     desktop sidebar / bottom panel the panel lives in
//     mobileTab: 'design' | 'players' | 'defense' | 'replay' | 'analyze' | 'more',   bottom-sheet tab on phones
//     order: 100,                  tab order inside the region (ascending)
//     mount(el, ctx) { ...; return { update(state, ctx), destroy() }; }
//   });
//
// `mount` runs once, the first time the panel becomes visible; `el` is an empty <div class="gl-panel"> that the layout
// moves between the desktop sidebar and the mobile sheet (never re-created). `update(state)` runs after store changes
// while the panel is visible, and once whenever it becomes visible again. ctx = { store, dispatch, getState, actions,
// h (element builder), w (widgets), fmt (formatters), icon(name), toast(msg), subscribe(selector, cb) (auto-removed on
// destroy), requestRender() }.

export const REGIONS = Object.freeze(['left', 'right', 'bottom']);

export const MOBILE_TABS = Object.freeze([
  Object.freeze({ id: 'design', label: 'Design', icon: 'route' }),
  Object.freeze({ id: 'players', label: 'Players', icon: 'users' }),
  Object.freeze({ id: 'defense', label: 'Defense', icon: 'shield' }),
  Object.freeze({ id: 'replay', label: 'Replay', icon: 'film' }),
  Object.freeze({ id: 'analyze', label: 'Analyze', icon: 'chart' }),
  Object.freeze({ id: 'more', label: 'More', icon: 'more' }),
]);

const DEFAULT_TAB = { left: 'design', right: 'defense', bottom: 'analyze' };

const defs = [];
const listeners = [];

function emit() {
  for (let i = 0; i < listeners.length; i++) listeners[i]();
}

function isMobileTab(id) {
  for (let i = 0; i < MOBILE_TABS.length; i++) if (MOBILE_TABS[i].id === id) return true;
  return false;
}

export function registerPanel(def) {
  if (!def || typeof def.id !== 'string' || !def.id) throw new TypeError('registerPanel: id is required');
  if (typeof def.mount !== 'function') throw new TypeError(`registerPanel(${def.id}): mount(el, ctx) is required`);
  const region = REGIONS.indexOf(def.region) >= 0 ? def.region : 'right';
  const entry = {
    id: def.id,
    title: typeof def.title === 'string' && def.title ? def.title : def.id,
    icon: typeof def.icon === 'string' ? def.icon : null,
    region,
    mobileTab: isMobileTab(def.mobileTab) ? def.mobileTab : DEFAULT_TAB[region],
    order: Number.isFinite(def.order) ? def.order : 100,
    mount: def.mount,
    seq: defs.length,
  };
  const i = defs.findIndex((d) => d.id === entry.id);
  if (i >= 0) {
    entry.seq = defs[i].seq;
    defs[i] = entry;
  } else defs.push(entry);
  emit();
  return entry;
}

export function unregisterPanel(id) {
  const i = defs.findIndex((d) => d.id === id);
  if (i < 0) return false;
  defs.splice(i, 1);
  emit();
  return true;
}

function byOrder(a, b) {
  return a.order - b.order || a.seq - b.seq;
}

/** Every registered panel, ordered. */
export function listPanels() {
  return defs.slice().sort(byOrder);
}

export function getPanel(id) {
  for (let i = 0; i < defs.length; i++) if (defs[i].id === id) return defs[i];
  return null;
}

/** Panels of a desktop region, ordered. */
export function panelsForRegion(region) {
  return defs.filter((d) => d.region === region).sort(byOrder);
}

/** Panels of a mobile tab, ordered. */
export function panelsForTab(tab) {
  return defs.filter((d) => d.mobileTab === tab).sort(byOrder);
}

/** Listen for registry changes (a late registerPanel): returns an unsubscribe function. */
export function onPanelsChanged(fn) {
  listeners.push(fn);
  return () => {
    const i = listeners.indexOf(fn);
    if (i >= 0) listeners.splice(i, 1);
  };
}
