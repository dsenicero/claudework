// GRIDIRON LAB - film study: "jump the replay there" and the clickable timestamp, shared by the four report views.

import { focusOf } from './model.js';

/**
 * Pause the replay at `tick`, select the first player and ring all of them on the field.
 * opts = { players: [ids], label, keepSelection }
 */
export function jumpTo(ctx, tick, opts) {
  const o = opts || {};
  const { dispatch, actions, getState } = ctx;
  const state = getState();
  if (!state.sim.recording) return;
  if (state.mode !== 'replay') dispatch(actions.setMode('replay'));
  if (getState().replay.playing) dispatch(actions.togglePlay(false));
  if (typeof tick === 'number' && Number.isFinite(tick)) dispatch(actions.setReplayTick(tick));
  const ids = Array.isArray(o.players) ? o.players.filter((id) => typeof id === 'string' && id) : [];
  if (ids.length) {
    if (!o.keepSelection && getState().selection.playerId !== ids[0]) dispatch(actions.select(ids[0]));
    dispatch({ type: 'film/focus', ids, label: o.label || '' });
  }
}

/** Clear the rings. */
export function clearFocus(ctx) {
  if (focusOf(ctx.getState())) ctx.dispatch({ type: 'film/focus', ids: [] });
}

/**
 * A timestamp the user can tap: <button data-gl="..."> 2.35s </button>. Tapping it calls jumpTo(tick, opts).
 * Returns the element (a plain <span> when there is no tick to jump to).
 */
export function timeButton(ctx, gl, t, tick, opts) {
  const { h, fmt } = ctx;
  const text = fmt.time(t);
  if (typeof tick !== 'number' || !Number.isFinite(tick)) return h('span', { class: 'gl-film__t is-static', text });
  const btn = h('button', { class: 'gl-film__t', type: 'button', text, title: `Jump the replay to ${text}`, dataset: { gl, tick } });
  btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    jumpTo(ctx, tick, opts);
  });
  return btn;
}
