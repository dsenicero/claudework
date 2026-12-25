// What-If A/B lab + synchronized side-by-side replay (docs/UI_GUIDE.md section 9; notes/ui-whatif.md).
//
//   panel     'whatif'            bottom region (desktop) / Analyze tab (phone)
//   overlay   'whatif-ghost'      play A drawn over play B, in step with the replay cursor
//   reducer   'whatif/set'        state.whatif (see state.js)
//   pane      a second canvas in the stage, rendered by renderer.createRenderer over a read-only store facade
//
// Play A is a frozen snapshot of the PlayConfig; play B is the live play in the editor. A's run for the seed on
// screen is kept in the store's compare slot by the controller (a real engine run on the identical seed).

import { createWhatIfController, WHATIF_SET } from './controller.js';
import { reduceWhatIf } from './state.js';
import { mountWhatIfPanel } from './panel.js';
import { registerGhostOverlay, createSplitView } from './split.js';

export function registerWhatIfFeature(ctx) {
  ctx.registerReducer(WHATIF_SET, reduceWhatIf);
  const lab = createWhatIfController({ store: ctx.store, actions: ctx.actions, toast: ctx.toast });
  registerGhostOverlay(ctx.registerOverlay);
  ctx.registerPanel({
    id: 'whatif', title: 'What-If', icon: 'swap', region: 'bottom', mobileTab: 'analyze', order: 800,
    mount: (el, panelCtx) => mountWhatIfPanel(el, panelCtx, lab),
  });
  ctx.onReady(({ store, renderer, layout }) => {
    const split = createSplitView({ store, renderer, layout, h: ctx.h, registerOverlay: ctx.registerOverlay });
    if (typeof window !== 'undefined' && window.__GL_WHATIF === undefined) window.__GL_WHATIF = { lab, split }; // automation hook (smoke checks)
  });
}
