// GRIDIRON LAB - application entry point (docs/UI_GUIDE.md section 1).
//
// Boot order:
//   1. registries      registerBasicOverlays() + registerCorePanels()      (feature modules add theirs the same way)
//   2. store           single app state, starts on the demo play (Trips Right Dagger vs Nickel Cover 3)
//      features        registerFeatures(ctx) - the Phase 3 features (src/ui/features/index.js) register their panels,
//                      overlays and reducers here; their onReady callbacks run in step 7
//   3. layout shell    toolbar slot, field stage, sidebars / bottom panel (desktop), tab bar + sheet (phones)
//   4. renderer        canvas + camera, draws on demand
//   5. interaction     pointer state machine (select / drag / pan / pinch / draw route)
//   6. chrome          toolbar, context bar (replay transport / design tools), replay clock, keyboard shortcuts
//   7. first render, then window.__GL (automation hook) and window.__GL_BOOT_OK = true
//
// Nothing in src/ui ever writes to a recording or steps a live world: the only path into the simulation is the store's
// runSim action, which hands the engine a clone of the play.

import { createStore, actions } from './store.js';
import { createLayout } from './layout.js';
import { createToolbar, createResultBadge } from './toolbar.js';
import { createRenderer } from './renderer/renderer.js';
import { registerBasicOverlays } from './renderer/basicOverlays.js';
import { registerOverlay, listOverlays } from './renderer/overlays.js';
import { createInteraction } from './editor/interaction.js';
import { createReplayPlayer } from './replay/player.js';
import { createContextBar } from './replay/transport.js';
import { installShortcuts } from './shortcuts.js';
import { registerCorePanels } from './panels/index.js';
import { registerPanel, listPanels } from './panels/registry.js';
import { framePlayer } from './renderer/frame.js';
import { toast, h, widgets } from './widgets.js';
import { fmt } from './format.js';
import { icon } from './icons.js';
import { registerFeatures } from './features/index.js';

function showFatal(root, err) {
  if (!root) return;
  const box = document.createElement('div');
  box.className = 'gl-fatal';
  box.setAttribute('role', 'alert');
  const h1 = document.createElement('strong');
  h1.textContent = 'GRIDIRON LAB could not start';
  const p = document.createElement('pre');
  p.textContent = err && err.stack ? err.stack : String(err);
  box.appendChild(h1);
  box.appendChild(p);
  root.textContent = '';
  root.appendChild(box);
}

export function boot(root) {
  registerBasicOverlays();
  registerCorePanels();

  const store = createStore();

  // Phase 3 features (docs/UI_GUIDE.md section 9). `renderer()` / `layout()` answer null until step 7.
  let layout = null;
  let renderer = null;
  let ready = false;
  const readyQueue = [];
  const readyArg = () => ({ store, renderer, layout });
  const runReady = (fn) => {
    try {
      fn(readyArg());
    } catch (err) {
      if (typeof console !== 'undefined') console.error('feature onReady callback failed:', err);
    }
  };
  const features = registerFeatures({
    store,
    actions,
    dispatch: store.dispatch,
    getState: store.getState,
    subscribe: store.subscribe,
    registerReducer: store.registerReducer,
    registerPanel,
    registerOverlay,
    h,
    w: widgets,
    fmt,
    icon,
    toast,
    renderer: () => renderer,
    layout: () => layout,
    onReady: (fn) => {
      if (typeof fn !== 'function') throw new TypeError('onReady: a function is required');
      if (ready) runReady(fn);
      else readyQueue.push(fn);
    },
  });

  layout = createLayout({ root, store });
  renderer = createRenderer({ canvas: layout.canvas, store });
  const interaction = createInteraction({ canvas: layout.canvas, store, renderer, toast });
  const toolbar = createToolbar({ store, renderer });
  const ctxbar = createContextBar({ store });
  const fieldBadge = createResultBadge();
  layout.slots.toolbar.appendChild(toolbar.el);
  layout.slots.ctx.appendChild(ctxbar.el);
  layout.slots.stageBadge.appendChild(fieldBadge.el);
  const replay = createReplayPlayer({ store });
  const removeShortcuts = installShortcuts({ store, renderer });

  // Chrome repaints at most once per animation frame, however many actions were dispatched in between.
  let chromeFrame = 0;
  function paintChrome() {
    chromeFrame = 0;
    const state = store.getState();
    toolbar.update(state);
    ctxbar.update(state);
    fieldBadge.update(state);
  }
  store.subscribe(() => {
    if (!chromeFrame) chromeFrame = requestAnimationFrame(paintChrome);
  });
  // A failed run (illegal formation, engine error) must be seen even when the badge is off screen.
  store.subscribe((s) => s.sim.error, (error) => {
    if (error) toast(error, { kind: 'bad', ms: 4200 });
  });

  layout.start({ renderer });
  paintChrome();
  renderer.renderNow();
  ready = true;
  for (let i = 0; i < readyQueue.length; i++) runReady(readyQueue[i]);
  readyQueue.length = 0;

  /** Automation / debugging hook (tests/ui/smoke.checks.mjs drives the app through it). Read-only by convention. */
  const hook = {
    store,
    actions,
    getState: store.getState,
    dispatch: store.dispatch,
    camera: renderer.camera,
    renderer,
    layout,
    interaction,
    replay,
    /** World yards -> canvas-local CSS px. */
    worldToScreen: (x, y) => renderer.camera.worldToScreen(x, y),
    /** World yards -> browser client CSS px (what a pointer event needs). */
    worldToClient: (x, y) => renderer.worldToClient(x, y),
    /** Client position of a player marker as drawn right now, or null. */
    playerClient: (id) => {
      renderer.renderNow();
      const p = framePlayer(renderer.view.frame, id);
      return p ? renderer.worldToClient(p.x, p.y) : null;
    },
    registerPanel,
    registerOverlay,
    /** Show a toast (automation and features outside the registry). */
    toast: (message, opts) => toast(message, opts),
    listPanels,
    listOverlays,
    /** Phase 3 features that registered, and the ones that threw while registering ([] when all is well). */
    features: features.registered,
    featureErrors: features.errors,
    destroy() {
      removeShortcuts();
      replay.destroy();
      interaction.destroy();
      renderer.destroy();
      layout.destroy();
    },
  };
  return hook;
}

function start() {
  const root = document.getElementById('app');
  try {
    window.__GL = boot(root);
    window.__GL_BOOT_OK = true;
  } catch (err) {
    window.__GL_BOOT_OK = false;
    window.__GL_BOOT_ERROR = String(err && err.stack ? err.stack : err);
    showFatal(root, err);
    if (typeof console !== 'undefined') console.error(err);
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
}
