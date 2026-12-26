// GRIDIRON LAB - desktop keyboard shortcuts. Ignored while the user is typing in a form control or a dialog is open.

import { actions, findPlayer } from './store.js';
import { movePlayer, deleteRoutePoint, GRID_STEP } from './editor/edits.js';

export const SHORTCUT_HELP = Object.freeze([
  ['Space', 'Run the play / play-pause the replay'],
  ['\u2190 \u2192', 'Replay: step one tick (Shift = 10). Design: nudge the selected player'],
  ['\u2191 \u2193', 'Design: nudge the selected player'],
  ['+ / \u2212', 'Zoom in / out'],
  ['F', 'Fit the play (again: whole field)'],
  ['R', 'Restart the replay / run the play'],
  ['E', 'Edit (back to the designer)'],
  ['D', 'Draw-route tool'],
  ['Z / Y', 'Undo / redo (also Ctrl+Z, Ctrl+Shift+Z)'],
  ['Delete', 'Delete the selected route point'],
  ['Esc', 'Finish drawing / clear the selection'],
]);

function typing(target) {
  if (!target || !target.tagName) return false;
  const tag = target.tagName;
  if (tag === 'INPUT') return target.type !== 'range' && target.type !== 'checkbox';
  return tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/** Map an arrow key to a ball-frame nudge for the current camera rotation (the arrow moves the player ON SCREEN). */
export function nudgeFor(key, camera, step) {
  const sx = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0;
  const sy = key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0;
  const a = camera.screenToWorld(0, 0);
  const b = camera.screenToWorld(sx * 100, sy * 100);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  return { dx: Math.round(dx / len) * step, dy: Math.round(dy / len) * step };
}

export function installShortcuts(opts) {
  const store = opts.store;
  const renderer = opts.renderer;
  const dispatch = store.dispatch;
  let lastFit = 'play';

  function onKey(ev) {
    if (ev.defaultPrevented || typing(ev.target)) return;
    if (document.querySelector('.gl-modal-backdrop, .gl-menu')) return;
    const state = store.getState();
    const replay = state.mode === 'replay';
    const mod = ev.ctrlKey || ev.metaKey;
    const key = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    let used = true;
    if (mod) {
      if (key === 'z' && ev.shiftKey) dispatch(actions.redo());
      else if (key === 'z') dispatch(actions.undo());
      else if (key === 'y') dispatch(actions.redo());
      else used = false;
    } else if (key === ' ') {
      if (ev.target && ev.target.tagName === 'BUTTON') return; // Space activates the focused button
      if (replay) dispatch(actions.togglePlay());
      else dispatch(actions.runSim());
    } else if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown') {
      if (ev.target && ev.target.type === 'range') return;
      if (replay) {
        if (key === 'ArrowLeft' || key === 'ArrowRight') dispatch(actions.stepReplay((key === 'ArrowRight' ? 1 : -1) * (ev.shiftKey ? 10 : 1)));
        else used = false;
      } else if (state.selection.playerId) {
        const hit = findPlayer(state.play, state.selection.playerId);
        const n = nudgeFor(key, renderer.camera, ev.shiftKey ? GRID_STEP * 2 : GRID_STEP);
        if (hit) dispatch(actions.updatePlay((d) => { movePlayer(d, hit.player.id, hit.player.align.dx + n.dx, hit.player.align.dy + n.dy, { snap: 0 }); }, { coalesce: `nudge:${hit.player.id}` }));
      } else used = false;
    } else if (key === '+' || key === '=') renderer.zoomBy(1.25);
    else if (key === '-' || key === '_') renderer.zoomBy(1 / 1.25);
    else if (key === 'f') {
      lastFit = renderer.autoFit && lastFit === 'play' ? 'field' : 'play';
      renderer.fit(lastFit);
    } else if (key === 'r') {
      if (replay) {
        dispatch(actions.setReplayTick(0));
        dispatch(actions.togglePlay(true));
      } else dispatch(actions.runSim());
    } else if (key === 'e') dispatch(actions.setMode('design'));
    else if (key === 'd' && !replay) dispatch(actions.setUi({ tool: state.ui.tool === 'draw' ? 'select' : 'draw' }));
    else if (key === 'z') dispatch(actions.undo());
    else if (key === 'y') dispatch(actions.redo());
    else if ((key === 'Delete' || key === 'Backspace') && !replay && state.selection.playerId && state.selection.routePointIndex >= 0) {
      const id = state.selection.playerId;
      const idx = state.selection.routePointIndex;
      dispatch(actions.updatePlay((d) => { deleteRoutePoint(d, id, idx); }));
    } else if (key === 'Escape') {
      if (state.ui.tool === 'draw') dispatch(actions.setUi({ tool: 'select' }));
      else if (state.ui.activeSheet) dispatch(actions.closeSheet());
      else if (state.selection.playerId) dispatch(actions.select(null));
      else used = false;
    } else used = false;
    if (used) ev.preventDefault();
  }

  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}
