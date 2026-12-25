// GRIDIRON LAB - Optimizer feature (Phase 4): automated play-variation tester + defensive counterplay.
//
// Registers ONE panel ('optimizer': bottom region on desktop, Analyze tab on a phone). The searches and their
// results live in a model created here, so a running search and its results survive the panel being closed,
// re-mounted or moved between the desktop host and the phone sheet.
//
//   pure logic     src/analysis/optimizer.js (variations, successive halving, held-out re-test)
//                  src/analysis/counterplay.js (defensive calls and their measured reasons)
//   runner.js      farms the search's blocks out to the app's batch workers, or slices them on the main thread
//   model.js       settings + the two search slots (no DOM)
//   panel.js       the panel

import { createOptimizerModel } from './model.js';
import { mountOptimizerPanel } from './panel.js';

export const OPTIMIZER_PANEL_ID = 'optimizer';

export function registerOptimizerFeature(ctx) {
  const model = createOptimizerModel();
  const feature = { model };
  ctx.registerPanel({
    id: OPTIMIZER_PANEL_ID, title: 'Optimizer', icon: 'target', region: 'bottom', mobileTab: 'analyze', order: 850,
    mount: (el, panelCtx) => mountOptimizerPanel(el, panelCtx, feature),
  });
  // Debugging / automation hook (like the rest of window.__GL; not an API for application code).
  // window.__GL is assigned just after boot returns, i.e. after the onReady callbacks: attach on the next turn.
  ctx.onReady(() => {
    if (typeof window === 'undefined') return;
    setTimeout(() => {
      if (window.__GL) window.__GL.optimizer = model;
    }, 0);
  });
}
