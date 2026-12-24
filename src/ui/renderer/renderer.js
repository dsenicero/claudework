// GRIDIRON LAB - canvas renderer.
//
// createRenderer({ canvas, store }) owns the camera, the device-pixel-ratio aware backing store, the cached static
// field layer and the on-demand requestAnimationFrame loop:
//
//   requestRender()        mark the scene dirty; ONE frame is scheduled (nothing is drawn while nothing changes)
//   frame:                 camera animation / follow  ->  static field (offscreen canvas, re-used while the camera
//                          version, the size and the ball spot are unchanged)  ->  'under' overlays  ->  players  ->
//                          ball  ->  'over' overlays
//
// The view handed to overlays (see overlays.js):
//   { camera, toScreen(x, y, out), zoom, markerRadius, width, height, dpr, now,
//     state, mode, play (the PlayConfig on screen: the simulated snapshot in replay mode, the editable play otherwise),
//     recording (replay mode only, else null), tick, frame (see frame.js), selection, showNames,
//     assignments { [defId]: Assignment } at the current tick, losX, ballY, firstDownX, playerById(id) }
//
// The renderer only reads the store. Replay never steps the simulation: it decodes recording frames.

import { FIELD } from '../../core/constants.js';
import { createCamera, resolveOrientation, rotationFor, playBounds } from './camera.js';
import { drawField } from './field.js';
import { drawPlayers, drawBall, markerRadius } from './players.js';
import { drawOverlays, onOverlaysChanged } from './overlays.js';
import { createFrame, designFrame, replayFrame, framePlayer, createAssignmentTracker, playAssignments } from './frame.js';

const FIT_MS = 320;

export function createRenderer(opts) {
  const canvas = opts.canvas;
  const store = opts.store;
  const ctx = canvas.getContext('2d', { alpha: false });
  const camera = createCamera();
  const staticCanvas = document.createElement('canvas');
  const staticCtx = staticCanvas.getContext('2d', { alpha: false });
  const frame = createFrame();
  const tracker = createAssignmentTracker();
  const stats = { frames: 0, staticDraws: 0, markers: 0, lastMs: 0, overlayErrors: 0 };

  let width = 0;
  let height = 0;
  let dpr = 1;
  let dirty = false;
  let rafId = 0;
  let staticKey = '';
  let autoFit = true; // the camera follows fit requests until the user pans / zooms by hand
  let fitMode = 'play';
  let orientation = 'right';
  let designPlay = null; // play the cached design frame / assignments were built from
  let designAsg = null;
  let destroyed = false;
  const tmp = { x: 0, y: 0 };

  const view = {
    camera,
    toScreen: (x, y, out) => camera.worldToScreen(x, y, out),
    zoom: 1,
    markerRadius: 8,
    width: 0,
    height: 0,
    dpr: 1,
    now: 0,
    state: store.getState(),
    mode: 'design',
    play: store.getState().play,
    recording: null,
    tick: 0,
    frame,
    selection: store.getState().selection,
    showNames: false,
    assignments: {},
    losX: 0,
    ballY: 0,
    firstDownX: 0,
    playerById: (id) => framePlayer(frame, id),
  };

  function now() {
    return performance.now();
  }

  function requestRender() {
    dirty = true;
    if (!rafId && !destroyed) rafId = requestAnimationFrame(tick);
  }

  function targetFor(mode, rotation) {
    if (mode === 'field') return camera.frameField(rotation);
    const s = store.getState();
    const play = s.mode === 'replay' && s.sim.play ? s.sim.play : s.play;
    const b = playBounds(play);
    return camera.frameRect(b.x0, b.y0, b.x1, b.y1, 1.5, rotation);
  }

  /** Frame the play area ('play') or the whole field ('field'). ms = 0 jumps. Re-enables auto-fit. */
  function fit(mode, ms) {
    fitMode = mode === 'field' ? 'field' : 'play';
    autoFit = true;
    const t = targetFor(fitMode, rotationFor(orientation));
    camera.animateTo(t, ms === undefined ? FIT_MS : ms, now());
    requestRender();
  }

  function applyOrientation(animate) {
    const want = resolveOrientation(store.getState().ui.fieldOrientation, width, height);
    if (want === orientation && !animate) return false;
    orientation = want;
    const t = targetFor(fitMode, rotationFor(orientation));
    camera.animateTo(t, animate ? 420 : 0, now());
    autoFit = true;
    requestRender();
    return true;
  }

  /** Resize the backing store to the element's CSS size x devicePixelRatio. */
  function resize() {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const d = Math.min(3, window.devicePixelRatio || 1);
    if (w === width && h === height && d === dpr) return false;
    const first = width === 0;
    width = w;
    height = h;
    dpr = d;
    canvas.width = Math.round(w * d);
    canvas.height = Math.round(h * d);
    staticCanvas.width = canvas.width;
    staticCanvas.height = canvas.height;
    staticKey = '';
    camera.setViewport(w, h);
    const want = resolveOrientation(store.getState().ui.fieldOrientation, w, h);
    if (first || want !== orientation) {
      orientation = want;
      camera.set(targetFor(fitMode, rotationFor(orientation)));
      autoFit = true;
    } else if (autoFit) camera.set(targetFor(fitMode, rotationFor(orientation)));
    requestRender();
    return true;
  }

  /** Part of the canvas hidden by UI chrome (a mobile sheet): the fit is centred in what remains. */
  function setInsets(insets) {
    if (!camera.setInsets(insets)) return;
    if (autoFit) camera.animateTo(targetFor(fitMode, rotationFor(orientation)), 260, now());
    requestRender();
  }

  /** Interaction calls this when the user pans / zooms by hand: stops automatic re-fitting. */
  function userMoved() {
    autoFit = false;
    requestRender();
  }

  function zoomBy(factor) {
    const vis = camera.visibleSize();
    camera.zoomAt(camera.insets.left + vis.w / 2, camera.insets.top + vis.h / 2, factor);
    userMoved();
  }

  function follow(state) {
    if (state.mode !== 'replay' || state.ui.follow === 'none' || camera.isAnimating()) return;
    let tx;
    let ty;
    let tight = false;
    if (state.ui.follow === 'player' && state.selection.playerId) {
      const p = framePlayer(frame, state.selection.playerId);
      if (!p) return;
      tx = p.x;
      ty = p.y;
      tight = true;
    } else {
      tx = frame.ball.x;
      ty = frame.ball.y;
    }
    if (tight) {
      if (camera.centerOn(tx, ty, 0.18)) dirty = true;
      return;
    }
    // Ball tracking is soft: pan only when the ball leaves the inner part of what is visible.
    camera.worldToScreen(tx, ty, tmp);
    const vis = camera.visibleSize();
    const mx = vis.w * 0.16;
    const my = vis.h * 0.16;
    const left = camera.insets.left + mx;
    const right = camera.insets.left + vis.w - mx;
    const top = camera.insets.top + my;
    const bottom = camera.insets.top + vis.h - my;
    let dx = 0;
    let dy = 0;
    if (tmp.x < left) dx = tmp.x - left;
    else if (tmp.x > right) dx = tmp.x - right;
    if (tmp.y < top) dy = tmp.y - top;
    else if (tmp.y > bottom) dy = tmp.y - bottom;
    if (dx !== 0 || dy !== 0) camera.panBy(-dx * 0.2, -dy * 0.2);
  }

  function buildView(t) {
    const state = store.getState();
    const replay = state.mode === 'replay' && state.sim.recording !== null;
    view.state = state;
    view.mode = replay ? 'replay' : 'design';
    view.now = t;
    view.selection = state.selection;
    view.showNames = !!state.ui.showNames;
    if (replay) {
      const rec = state.sim.recording;
      view.play = state.sim.play || state.play;
      view.recording = rec;
      view.tick = state.replay.tick;
      replayFrame(rec, state.replay.tick, frame);
      view.assignments = tracker.at(rec, state.replay.tick);
      view.losX = rec.meta.losX;
      view.ballY = rec.meta.ballY;
      view.firstDownX = rec.meta.firstDownX;
    } else {
      const play = state.play;
      view.play = play;
      view.recording = null;
      view.tick = 0;
      if (designPlay !== play || frame.source !== 'design') {
        designFrame(play, frame);
        designAsg = playAssignments(play);
        designPlay = play;
      }
      view.assignments = designAsg;
      view.losX = play.situation.losX;
      view.ballY = play.situation.ballY;
      view.firstDownX = Math.min(FIELD.GOAL_FAR, play.situation.losX + play.situation.distance);
    }
    return state;
  }

  function onOverlayError(def, err) {
    stats.overlayErrors++;
    if (typeof console !== 'undefined') console.warn(`overlay '${def.id}' failed and was disabled:`, err);
  }

  function draw(t) {
    const t0 = now();
    const state = buildView(t);
    follow(state);
    view.zoom = camera.zoom;
    view.markerRadius = markerRadius(camera.zoom);
    view.width = width;
    view.height = height;
    view.dpr = dpr;

    const key = `${camera.version}|${width}|${height}|${dpr}|${view.losX}|${view.firstDownX}`;
    if (key !== staticKey) {
      staticCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawField(staticCtx, camera, { width, height, losX: view.losX, firstDownX: view.firstDownX });
      staticKey = key;
      stats.staticDraws++;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(staticCanvas, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawOverlays(ctx, view, 'under', onOverlayError);
    stats.markers = drawPlayers(ctx, view);
    drawBall(ctx, view);
    drawOverlays(ctx, view, 'over', onOverlayError);
    stats.frames++;
    stats.lastMs = now() - t0;
  }

  function tick(t) {
    rafId = 0;
    if (destroyed) return;
    const animating = camera.update(t);
    if (animating) dirty = true;
    if (dirty && width > 0) {
      dirty = false;
      draw(t);
    }
    if (animating || dirty) rafId = requestAnimationFrame(tick);
  }

  // ---- wiring ---------------------------------------------------------------------------------------------

  const unsub = [];
  unsub.push(store.subscribe(() => requestRender()));
  unsub.push(store.subscribe((s) => s.ui.fieldOrientation, () => applyOrientation(true)));
  // A new formation / ball spot / defense package re-frames the play while auto-fit is on.
  unsub.push(store.subscribe((s) => [s.play.situation.losX, s.play.situation.ballY, s.play.offense.formationId, s.play.defense.personnel], () => {
    if (autoFit) fit(fitMode, FIT_MS);
  }));
  unsub.push(onOverlaysChanged(requestRender));

  let ro = null;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => resize());
    ro.observe(canvas);
  }
  const onWinResize = () => resize();
  window.addEventListener('resize', onWinResize);
  resize();

  function destroy() {
    destroyed = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (ro) ro.disconnect();
    window.removeEventListener('resize', onWinResize);
    for (let i = 0; i < unsub.length; i++) unsub[i]();
  }

  /** World -> CLIENT coordinates (CSS px relative to the browser viewport), for automation and DOM overlays. */
  function worldToClient(x, y) {
    const r = canvas.getBoundingClientRect();
    const p = camera.worldToScreen(x, y);
    return { x: r.left + p.x, y: r.top + p.y };
  }

  /** Draw immediately (used once at boot and by tests so a frame exists without waiting for rAF). */
  function renderNow() {
    resize();
    dirty = false;
    camera.update(now());
    if (width > 0) draw(now());
  }

  return {
    canvas, camera, view, stats,
    requestRender, renderNow, resize, fit, zoomBy, setInsets, userMoved, worldToClient, destroy,
    get orientation() { return orientation; },
    get autoFit() { return autoFit; },
  };
}
