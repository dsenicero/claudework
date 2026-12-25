// GRIDIRON LAB - Phase 3 feature "lab" (docs/UI_GUIDE.md section 9).
//   Coaching Lab panel ('lab')              seed controls, every engine parameter as a slider, the situation editor
//   Developer diagnostics ('lab-diagnostics') states / assignments / QB scores at the replay cursor, perception
//                                           delays, frame timing, benchmark, determinism and integrity self-checks
// Pure logic lives in src/analysis/lab*.js (unit-tested in tests/ui-lab).

import { mountLabPanel } from './labPanel.js';
import { mountDiagnosticsPanel } from './diagnosticsPanel.js';
import { reduceLabSet } from './shared.js';

export const LAB_PANEL_ID = 'lab';
export const LAB_DIAGNOSTICS_PANEL_ID = 'lab-diagnostics';

export function registerLabFeature(ctx) {
  ctx.registerReducer('lab/set', reduceLabSet);
  ctx.registerPanel({ id: LAB_PANEL_ID, title: 'Coaching Lab', icon: 'target', region: 'right', mobileTab: 'more', order: 400, mount: mountLabPanel });
  ctx.registerPanel({ id: LAB_DIAGNOSTICS_PANEL_ID, title: 'Dev Diagnostics', icon: 'grid', region: 'bottom', mobileTab: 'more', order: 410, mount: mountDiagnosticsPanel });
}
