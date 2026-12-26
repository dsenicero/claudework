// GRIDIRON LAB - Phase 4 feature "conflict": the Defensive Conflict Analyzer (analysis in src/analysis/conflict.js).
//
//   panel    'conflict'         Conflicts: plain-English binds, severity, counterfactual     bottom / phone tab "Analyze"
//   overlay  'conflict-binds'   the bind on the field: defender, both threats, the stretch line, the open side
//   state    state.conflict = { focusId, source: 'auto' | 'design' | 'recording', n }
//            actions { type: 'conflict/focus', id } { type: 'conflict/source', source } { type: 'conflict/n', n }
//
// Read-only: the feature never edits the play or a recording. (The overlays feature keeps its simpler live
// 'conflict' highlight; this overlay draws the analyzer's own result.)

import { mountConflictPanel } from './panel.js';
import { drawConflictBinds } from './overlay.js';
import { OVERLAY_ID, PANEL_ID, conflictReducers } from './model.js';

export function registerConflictFeature(ctx) {
  for (const type of Object.keys(conflictReducers)) ctx.registerReducer(type, conflictReducers[type]);
  ctx.registerPanel({ id: PANEL_ID, title: 'Conflicts', icon: 'target', region: 'bottom', mobileTab: 'analyze', order: 1000, mount: mountConflictPanel });
  ctx.registerOverlay({ id: OVERLAY_ID, label: 'Conflict binds', group: 'Defense', defaultOn: false, layer: 'over', order: 135, draw: drawConflictBinds });
}
