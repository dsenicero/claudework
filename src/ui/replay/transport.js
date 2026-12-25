// GRIDIRON LAB - the context bar under the field.
//   replay mode: transport (restart, step back, play / pause, step forward, loop, speed, scrubber with event markers,
//                time since the snap) and "Edit" to return to the designer.
//   design mode: editor tools (select / draw route, grid snapping, undo / redo) and "Replay" to go back to the film.
// Pure view of the store: every control dispatches an action, update(state) repaints.

import { actions, SPEEDS, lastTick, replayTime } from '../store.js';
import { h, button, segmented, select, toggle, setText, clear } from '../widgets.js';

/** Event types marked on the scrubber, with their colour class. */
export const MARKER_TYPES = Object.freeze({
  snap: 'neutral', throw_release: 'accent', catch: 'good', interception: 'bad', sack: 'bad', pbu: 'warn', tip: 'warn',
  drop: 'warn', incomplete: 'neutral', tackle: 'neutral', touchdown: 'good', out_of_bounds: 'neutral', pressure: 'warn',
});

const MARKER_LABEL = {
  snap: 'Snap', throw_release: 'Throw', catch: 'Catch', interception: 'Interception', sack: 'Sack', pbu: 'Pass broken up', tip: 'Tipped',
  drop: 'Drop', incomplete: 'Incomplete', tackle: 'Tackle', touchdown: 'Touchdown', out_of_bounds: 'Out of bounds', pressure: 'Pressure',
};

/** Scrubber markers for a recording: [{ tick, type, tone, label, pos (0..1) }] (pure). */
export function eventMarkers(recording) {
  const out = [];
  if (!recording || !Array.isArray(recording.events)) return out;
  const last = Math.max(1, recording.frames.length - 1);
  const seen = {};
  for (let i = 0; i < recording.events.length; i++) {
    const e = recording.events[i];
    const tone = MARKER_TYPES[e.type];
    if (!tone) continue;
    if (e.type === 'pressure' && seen.pressure) continue; // only the first pressure
    seen[e.type] = true;
    out.push({ tick: e.tick, type: e.type, tone, label: `${MARKER_LABEL[e.type]} ${e.t.toFixed(2)}s`, pos: Math.max(0, Math.min(1, e.tick / last)) });
  }
  return out;
}

export function createContextBar(opts) {
  const store = opts.store;
  const dispatch = store.dispatch;

  // ---- replay transport -------------------------------------------------------------------------------------
  const bRestart = button({ icon: 'restart', title: 'Restart (R)', variant: 'ghost', dataset: { gl: 'restart' }, onClick: () => { dispatch(actions.setReplayTick(0)); dispatch(actions.togglePlay(true)); } });
  const bBack = button({ icon: 'stepBack', title: 'Step back one tick (Left arrow)', variant: 'ghost', dataset: { gl: 'step-back' }, onClick: () => dispatch(actions.stepReplay(-1)) });
  const bPlay = button({ icon: 'play', title: 'Play / pause (Space)', variant: 'primary', dataset: { gl: 'play-pause' }, onClick: () => dispatch(actions.togglePlay()) });
  const bFwd = button({ icon: 'stepForward', title: 'Step forward one tick (Right arrow)', variant: 'ghost', dataset: { gl: 'step-forward' }, onClick: () => dispatch(actions.stepReplay(1)) });
  const bLoop = button({ icon: 'loop', title: 'Loop', variant: 'ghost', pressed: false, dataset: { gl: 'loop' }, onClick: () => dispatch(actions.setLoop()) });
  const speed = select({
    title: 'Playback speed', compact: true, dataset: { gl: 'speed' },
    options: SPEEDS.map((v) => ({ value: v, label: `${v}x` })), value: 1,
    onChange: (v) => dispatch(actions.setSpeed(Number(v))),
  });
  const range = h('input', { class: 'gl-range gl-scrub__range', type: 'range', min: '0', max: '1', step: '1', value: '0', dataset: { gl: 'scrubber' }, attrs: { 'aria-label': 'Replay position' } });
  const markers = h('div', { class: 'gl-scrub__markers', attrs: { 'aria-hidden': 'true' } });
  const time = h('output', { class: 'gl-scrub__time', dataset: { gl: 'replay-time' }, attrs: { 'aria-label': 'Time since the snap' } });
  let wasPlaying = false;
  let scrubbing = false;
  range.addEventListener('pointerdown', () => {
    scrubbing = true;
    wasPlaying = store.getState().replay.playing;
    if (wasPlaying) dispatch(actions.togglePlay(false));
  });
  const endScrub = () => {
    if (!scrubbing) return;
    scrubbing = false;
    if (wasPlaying) dispatch(actions.togglePlay(true));
    wasPlaying = false;
  };
  range.addEventListener('pointerup', endScrub);
  range.addEventListener('pointercancel', endScrub);
  range.addEventListener('input', () => {
    if (store.getState().replay.playing) dispatch(actions.togglePlay(false));
    dispatch(actions.setReplayTick(Number(range.value)));
  });
  const bRerun = button({ icon: 'dice', title: 'Run again with a new seed', variant: 'ghost', class: 'gl-mobile-only', dataset: { gl: 'ctx-rerun' }, onClick: () => { dispatch(actions.newSeed()); dispatch(actions.runSim()); } });
  const bEdit = button({ label: 'Edit', icon: 'edit', title: 'Back to the play designer (E)', dataset: { gl: 'edit' }, onClick: () => dispatch(actions.setMode('design')) });
  const replayEl = h('div', { class: 'gl-ctx gl-ctx--replay', attrs: { role: 'group', 'aria-label': 'Replay transport' } },
    h('div', { class: 'gl-ctx__buttons' }, bRestart.el, bBack.el, bPlay.el, bFwd.el, bLoop.el),
    h('div', { class: 'gl-scrub' }, h('div', { class: 'gl-scrub__track' }, markers, range), time),
    h('div', { class: 'gl-ctx__right' }, speed.el, bRerun.el, bEdit.el));

  // ---- design tools -----------------------------------------------------------------------------------------
  const tool = segmented({
    label: 'Editor tool',
    options: [
      { value: 'select', label: 'Select', icon: 'pointer', title: 'Select and drag players or route points', dataset: { gl: 'tool-select' } },
      { value: 'draw', label: 'Draw route', icon: 'route', title: 'Tap the field to lay a new route for the selected player', dataset: { gl: 'tool-draw' } },
    ],
    value: 'select',
    onChange: (v) => dispatch(actions.setUi({ tool: v })),
  });
  const snap = toggle({ label: 'Snap', icon: 'grid', title: 'Snap to a half-yard grid', value: true, dataset: { gl: 'snap' }, onChange: (v) => dispatch(actions.setUi({ snap: v })) });
  const bUndo = button({ icon: 'undo', title: 'Undo (Z)', variant: 'ghost', dataset: { gl: 'undo' }, onClick: () => dispatch(actions.undo()) });
  const bRedo = button({ icon: 'redo', title: 'Redo (Y)', variant: 'ghost', dataset: { gl: 'redo' }, onClick: () => dispatch(actions.redo()) });
  const hint = h('div', { class: 'gl-ctx__hint' });
  const bDone = button({ label: 'Done', icon: 'check', variant: 'primary', title: 'Finish the route', dataset: { gl: 'draw-done' }, onClick: () => dispatch(actions.setUi({ tool: 'select' })) });
  const bReplay = button({ label: 'Replay', icon: 'film', title: 'Back to the replay', dataset: { gl: 'to-replay' }, onClick: () => dispatch(actions.setMode('replay')) });
  // Phones: Run within thumb reach (the toolbar's Run is at the top of the screen). Hidden on desktop by its class.
  const bRun = button({ label: 'Run', icon: 'play', variant: 'primary', title: 'Simulate the play', class: 'gl-mobile-only gl-ctx__run', dataset: { gl: 'ctx-run' }, onClick: () => dispatch(actions.runSim()) });
  const designEl = h('div', { class: 'gl-ctx gl-ctx--design', attrs: { role: 'group', 'aria-label': 'Design tools' } },
    tool.el, snap.el, h('div', { class: 'gl-ctx__buttons' }, bUndo.el, bRedo.el), hint, h('div', { class: 'gl-ctx__right' }, bDone.el, bReplay.el, bRun.el));

  const el = h('div', { class: 'gl-ctxbar', dataset: { gl: 'ctxbar' } }, replayEl, designEl);

  let markersFor = null;
  let playIcon = '';

  function paintMarkers(rec) {
    if (rec === markersFor) return;
    markersFor = rec;
    clear(markers);
    const list = eventMarkers(rec);
    for (let i = 0; i < list.length; i++) {
      markers.appendChild(h('span', { class: `gl-scrub__marker is-${list[i].tone}`, title: list[i].label, dataset: { type: list[i].type }, style: { left: `${(list[i].pos * 100).toFixed(2)}%` } }));
    }
  }

  function update(state) {
    const replay = state.mode === 'replay' && state.sim.recording !== null;
    replayEl.hidden = !replay;
    designEl.hidden = replay;
    if (replay) {
      const last = lastTick(state);
      if (range.max !== String(last)) range.max = String(last);
      const v = String(Math.round(state.replay.tick));
      if (range.value !== v) range.value = v;
      range.style.setProperty('--gl-fill', `${last > 0 ? ((state.replay.tick / last) * 100).toFixed(2) : 0}%`);
      const rec = state.sim.recording;
      const total = (last - rec.meta.snapTick) * rec.meta.dt;
      setText(time, `${replayTime(state).toFixed(2)}s / ${total.toFixed(2)}s`);
      const icon = state.replay.playing ? 'pause' : 'play';
      if (icon !== playIcon) {
        playIcon = icon;
        bPlay.setIcon(icon);
        bPlay.setTitle(state.replay.playing ? 'Pause (Space)' : 'Play (Space)');
      }
      bLoop.setPressed(state.replay.loop);
      speed.set(state.replay.speed);
      bBack.setDisabled(state.replay.tick <= 0);
      bFwd.setDisabled(state.replay.tick >= last);
      paintMarkers(rec);
    } else {
      tool.set(state.ui.tool);
      snap.set(state.ui.snap);
      bUndo.setDisabled(state.history.undo.length === 0);
      bRedo.setDisabled(state.history.redo.length === 0);
      const drawing = state.ui.tool === 'draw';
      bDone.el.hidden = !drawing;
      bRun.el.hidden = drawing;
      bReplay.el.hidden = drawing || !state.sim.recording || state.sim.stale;
      setText(hint, drawing
        ? 'Tap the field to add route points. Double-tap or Done to finish.'
        : state.selection.playerId
          ? 'Drag to move. Drag a handle to reshape the route; + adds a point; long-press a handle for cut options.'
          : 'Tap a player to select. Drag players to re-align; drag empty field to pan.');
    }
  }

  return { el, update };
}
