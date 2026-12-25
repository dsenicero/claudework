// GRIDIRON LAB - Monte Carlo lab feature (docs/UI_GUIDE.md section 9; notes/ui-montecarlo.md).
//
// Registers ONE panel ('montecarlo': bottom region on desktop, Analyze tab on a phone) and ONE overlay
// ('montecarlo-heat', chip "Monte Carlo heatmap" under Analysis). The lab's state lives in a model created here, so
// results survive the panel being closed, re-mounted or moved between the desktop host and the mobile sheet.

import { overlayOn } from '../../store.js';
import { createLabModel } from './model.js';
import { mountLabPanel, HEAT_OVERLAY_ID } from './panel.js';
import { drawHeatOverlay } from './heatOverlay.js';

export function registerMonteCarloFeature(ctx) {
  const model = createLabModel();
  const lab = {
    model,
    heatOn: () => overlayOn(ctx.getState(), HEAT_OVERLAY_ID, false),
    setHeat: (on) => {
      if (overlayOn(ctx.getState(), HEAT_OVERLAY_ID, false) !== !!on) ctx.dispatch(ctx.actions.toggleOverlay(HEAT_OVERLAY_ID, !!on, false));
    },
    stale: () => model.isStale('batch', ctx.getState().play),
  };

  ctx.registerPanel({
    id: 'montecarlo', title: 'Monte Carlo', icon: 'dice', region: 'bottom', mobileTab: 'analyze', order: 700,
    mount: (el, panelCtx) => mountLabPanel(el, panelCtx, lab),
  });

  ctx.registerOverlay({
    id: HEAT_OVERLAY_ID, label: 'Monte Carlo heatmap', group: 'Analysis', defaultOn: false, layer: 'under', order: 700,
    draw: (c, view) => drawHeatOverlay(c, view, lab),
  });

  // The field shows batch data: repaint it when the batch (or the chosen layer) changes, not only on store changes.
  model.subscribe(() => {
    const r = ctx.renderer();
    if (r && typeof r.requestRender === 'function') r.requestRender();
  });

  // Debugging / automation hook (like the rest of window.__GL; not an API for application code).
  // window.__GL is assigned just after boot returns, i.e. after the onReady callbacks: attach on the next turn.
  ctx.onReady(() => {
    if (typeof window === 'undefined') return;
    setTimeout(() => {
      if (window.__GL) window.__GL.montecarlo = model;
    }, 0);
  });
}
