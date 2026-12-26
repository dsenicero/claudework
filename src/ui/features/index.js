// GRIDIRON LAB - Phase 3 feature registration (docs/UI_GUIDE.md section 9).
//
// main.js calls registerFeatures(ctx) ONCE during boot: after registerBasicOverlays() + registerCorePanels() and after
// the store exists, BEFORE the layout and the renderer are created. Each feature lives in its own directory
// src/ui/features/<feature>/ and exports ONE function from src/ui/features/<feature>/index.js:
//
//     export function registerFilmFeature(ctx) { ctx.registerPanel({ ... }); ctx.registerOverlay({ ... }); }
//
// ctx (FeatureContext) =
//   store               the app store { getState, dispatch, subscribe, actions, registerReducer }
//   actions             action creators (store.js)        dispatch(actions.updatePlay((draft) => { ... }))
//   dispatch, getState  shortcuts for store.dispatch / store.getState
//   subscribe           store.subscribe (app lifetime; inside a panel use the panel ctx.subscribe instead)
//   registerReducer     store.registerReducer('myfeature/set', (state, action) => newState)   your own state slice
//   registerPanel       panels/registry.js      { id, title, icon, region, mobileTab, order, mount(el, panelCtx) }
//   registerOverlay     renderer/overlays.js    { id, label, group, defaultOn, layer, modes, order, draw(ctx2d, view) }
//   h, w, fmt, icon, toast    element builder, widgets, formatters, icon(name, size), toast(msg, opts)
//   renderer()          the renderer, or null until the app is ready (it is created after the features register)
//   layout()            the layout,   or null until the app is ready
//   onReady(fn)         run fn({ store, renderer, layout }) once layout + renderer exist and the first frame is drawn
//                       (immediately if the app is already ready). Use it for anything that needs the canvas.
//
// Rules
//   * registerXxxFeature must only REGISTER things (panels, overlays, reducers, subscriptions, onReady callbacks).
//     No DOM work at registration time: panels build their DOM lazily in mount(), the rest goes in onReady.
//   * A feature that throws while registering is skipped, logged with console.error (the smoke test fails on it)
//     and listed in window.__GL.featureErrors; the other features and the app keep working.
//   * FILE OWNERSHIP: each feature engineer adds exactly ONE line in the "imports" region and ONE line in the
//     "calls" region below, on the line reserved for the feature. Do not reorder or reformat other lines.

// ---- imports (one line per feature; keep this order) -----------------------------------------------------------
import { registerFilmFeature } from './film/index.js';
import { registerOverlaysFeature } from './overlays/index.js';
import { registerPlayersFeature } from './players/index.js';
import { registerLabFeature } from './lab/index.js';
import { registerDefenseFeature } from './defense/index.js';
import { registerOffenseFeature } from './offense/index.js';
import { registerMonteCarloFeature } from './montecarlo/index.js';
import { registerWhatIfFeature } from './whatif/index.js';
import { registerOptimizerFeature } from './optimizer/index.js';
import { registerConflictFeature } from './conflict/index.js';
import { registerPlaybookFeature } from './playbook/index.js';
import { registerHelpFeature } from './help/index.js';
// ---- end imports -----------------------------------------------------------------------------------------------

/** Feature ids in registration order (also the directory names under src/ui/features/). */
export const FEATURE_IDS = Object.freeze(['film', 'overlays', 'players', 'lab', 'defense', 'offense', 'montecarlo', 'whatif', 'optimizer', 'conflict', 'playbook', 'help']);

/**
 * Register every Phase 3 feature. Returns { registered: [featureId], errors: [{ feature, message, stack }] }.
 * Never throws: one broken feature must not stop the app from booting.
 */
export function registerFeatures(ctx) {
  const registered = [];
  const errors = [];
  const add = (feature, fn) => {
    try {
      fn(ctx);
      registered.push(feature);
    } catch (err) {
      errors.push({ feature, message: String(err && err.message ? err.message : err), stack: String(err && err.stack ? err.stack : err) });
      if (typeof console !== 'undefined') console.error(`feature '${feature}' failed to register:`, err);
    }
  };

  // ---- calls (one line per feature; keep this order) -----------------------------------------------------------
  add('film', registerFilmFeature);
  add('overlays', registerOverlaysFeature);
  add('players', registerPlayersFeature);
  add('lab', registerLabFeature);
  add('defense', registerDefenseFeature);
  add('offense', registerOffenseFeature);
  add('montecarlo', registerMonteCarloFeature);
  add('whatif', registerWhatIfFeature);
  add('optimizer', registerOptimizerFeature);
  add('conflict', registerConflictFeature);
  add('playbook', registerPlaybookFeature);
  add('help', registerHelpFeature);
  // ---- end calls -----------------------------------------------------------------------------------------------

  return { registered, errors };
}
