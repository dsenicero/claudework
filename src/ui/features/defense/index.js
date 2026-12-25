// GRIDIRON LAB - Phase 3 feature "defense": the defensive coordinator editor (docs/UI_GUIDE.md section 9).
//
//   panel    'defense-setup'   REPLACES the Phase 2 core panel of the same id (same tab, same place: right sidebar /
//                              Defense sheet), so there is one Defense panel, not two with duplicate pickers.
//   overlays 'defense-focus', 'defense-pick'
//   state    state.defense = { pick: null | { defId, kind: 'man' | 'double' } }   ("tap the receiver he covers")
//
// Tapping a player on the field is the editor's own select action (editor/interaction.js); this feature only
// listens to the selection while a pick is pending. It does not touch the pointer code.

import { findPlayer } from '../../store.js';
import { mountDefensePanel } from './panel.js';
import { registerDefenseOverlays } from './overlay.js';
import { assignTarget, defenseInfo, isEligibleTarget, staleZoneOverrides, refreshZoneOverrides } from './model.js';

export const DEFENSE_PANEL_ID = 'defense-setup';

/** Reducer for 'defense/setPick': action.pick = null | { defId, kind }. */
export function reducePick(state, action) {
  const p = action.pick;
  const pick = p && typeof p.defId === 'string' ? { defId: p.defId, kind: p.kind === 'double' ? 'double' : 'man' } : null;
  const cur = state.defense ? state.defense.pick : null;
  if (pick === cur || (pick && cur && pick.defId === cur.defId && pick.kind === cur.kind)) return state;
  return { ...state, defense: { ...(state.defense || {}), pick } };
}

/**
 * What a selection change means while a receiver is being picked.
 * @returns { type: 'none' } | { type: 'keep' } (re-select the defender, keep waiting) | { type: 'cancel' } |
 *          { type: 'reject', reason } | { type: 'assign', defId, offId, kind }
 */
export function pickOutcome(state, selectedId) {
  const pick = state.defense ? state.defense.pick : null;
  if (!pick) return { type: 'none' };
  if (!findPlayer(state.play, pick.defId) || state.mode !== 'design') return { type: 'cancel' };
  if (selectedId === pick.defId) return { type: 'none' };
  if (selectedId === null || selectedId === undefined) return { type: 'keep' };
  const hit = findPlayer(state.play, selectedId);
  if (!hit) return { type: 'keep' };
  if (hit.team === 'D') return { type: 'cancel' }; // he chose another defender instead
  if (!isEligibleTarget(defenseInfo(state.play), selectedId)) {
    return { type: 'reject', reason: `${selectedId} is not an eligible receiver (${hit.player.pos === 'QB' ? 'to watch the quarterback use the Spy job' : 'linemen cannot catch a pass'}).` };
  }
  return { type: 'assign', defId: pick.defId, offId: selectedId, kind: pick.kind };
}

export function registerDefenseFeature(ctx) {
  const { actions, dispatch, getState } = ctx;
  ctx.registerReducer('defense/setPick', reducePick);
  ctx.registerPanel({ id: DEFENSE_PANEL_ID, title: 'Defense', icon: 'shield', region: 'right', mobileTab: 'defense', order: 20, mount: mountDefensePanel });
  registerDefenseOverlays(ctx.registerOverlay);

  // "Pick him on the field": the next player the user taps becomes the defender's man / double target.
  ctx.subscribe((s) => s.selection.playerId, (sel) => {
    const out = pickOutcome(getState(), sel);
    if (out.type === 'none') return;
    if (out.type === 'cancel') {
      dispatch({ type: 'defense/setPick', pick: null });
      return;
    }
    const defId = getState().defense.pick.defId;
    if (out.type === 'assign') {
      dispatch(actions.updatePlay((d) => assignTarget(d, out.defId, out.offId, out.kind)));
      dispatch({ type: 'defense/setPick', pick: null });
      ctx.toast(out.kind === 'double' ? `${out.defId} now helps on ${out.offId}.` : `${out.defId} now covers ${out.offId} man-to-man.`, { kind: 'good' });
    } else if (out.type === 'reject') ctx.toast(out.reason, { kind: 'bad' });
    dispatch(actions.select(defId));
  });
  // A pending pick makes no sense once the user is watching a replay or the defender has left the field.
  ctx.subscribe((s) => [s.mode, s.play], () => {
    const s = getState();
    const pick = s.defense ? s.defense.pick : null;
    if (pick && (s.mode !== 'design' || !findPlayer(s.play, pick.defId))) dispatch({ type: 'defense/setPick', pick: null });
  });
  // Standard zones stored as custom jobs follow the ball spot / zone sizes / receiver splits like the call's own
  // zones do (model.js staleZoneOverrides). Not an undo step of its own: it belongs to the edit that caused it.
  ctx.subscribe((s) => s.play, (play) => {
    if (staleZoneOverrides(play).length > 0) dispatch(actions.updatePlay((d) => { refreshZoneOverrides(d); }, { checkpoint: false, keepMode: true }));
  });
  // The overlays read state.defense.pick, which is not something the renderer watches by itself.
  ctx.subscribe((s) => (s.defense ? s.defense.pick : null), () => {
    const r = ctx.renderer();
    if (r) r.requestRender();
  });
}
