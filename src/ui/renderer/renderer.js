// GRIDIRON LAB - canvas renderer.
//
// createRenderer({ canvas, store }) owns the camera, the device-pixel-ratio aware backing store, the cached layers
// and the on-demand requestAnimationFrame loop:
//
//   requestRender()        mark the scene dirty; ONE frame is scheduled (nothing is drawn while nothing changes, and
//                          nothing is scheduled while the page is hidden: the frame is drawn when it is shown again)
//   frame:                 camera animation / follow  ->  scene layer (one blit)  ->  'under' overlays  ->  players
//                          ->  ball  ->  'over' overlays
//
// Cached layers (offscreen canvases, all at the backing-store resolution)
//   field layer            turf, lines, numbers, LOS: repainted only when the camera, the size or the ball spot change
//                          (stats.staticDraws)
//   camera in motion       while the camera moves in consecutive frames nothing is cached: field and static parts
//                          are drawn straight to the screen (stats.directDraws) and the layers are rebuilt on the
//                          first frame after it stops
//   scene layer            the field layer + the STATIC part of every enabled 'under' overlay that declares one
//                          (overlays.js: staticKey / drawStatic - zone shapes, route paths). Rebuilt when the field
//                          layer or one of those keys changes (stats.sceneDraws); with no static overlay on, the
//                          field layer is used directly and no second canvas is touched.
//
// Render quality (the governor at the bottom of this file)
//   The backing store is cssSize x min(2, devicePixelRatio) whenever the picture is at rest. While frames follow each
//   other (playback, a drag, a camera move) the renderer watches the time between them; when the device cannot keep
//   up (most frames later than SLOW_GAP_MS) it lowers the backing-store scale one step - never below 1 device pixel
//   per CSS pixel - and IDLE_RESTORE_MS after the last frame it redraws at full resolution. Fewer pixels is the only
//   thing that makes software rasterisation cheaper; a device that holds its frame rate never leaves full quality.
//   renderNow() always draws at full resolution (exports and tests read the canvas right after it).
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
import { drawOverlays, drawStaticOverlays, staticOverlayParts, onOverlaysChanged } from './overlays.js';
import { createFrame, designFrame, replayFrame, framePlayer, createAssignmentTracker, playAssignments } from './frame.js';

const FIT_MS = 320;
const SKIP_STATIC = Object.freeze({ skipStatic: true });

/** Largest backing-store scale (device pixels per CSS pixel). */
export const MAX_PIXEL_RATIO = 2;
/** Fractions of the full pixel ratio the governor may use while animating (the result never drops below 1). */
export const QUALITY_STEPS = Object.freeze([1, 0.75, 0.625, 0.5]);
/** At full resolution a frame that arrives later than this after the previous one counts as slow (60 Hz = 16.7 ms). */
export const SLOW_GAP_MS = 24;
/** Below full resolution only frames later than this count as slow: further steps are taken to hold 30 fps, not 60. */
export const DEEP_SLOW_GAP_MS = 36;
/** A frame this close to the previous one was on time for a 60 Hz display (needed to step back up). */
export const FAST_GAP_MS = 20;
/** Frames further apart than this do not belong to one animation (a pause, a simulation run). */
export const ANIMATION_GAP_MS = 260;
/** Frames looked at per decision. */
export const QUALITY_WINDOW = 12;
/** After the last frame of an animation the canvas is redrawn at full resolution this much later. */
export const IDLE_RESTORE_MS = 160;

/**
 * The quality governor (pure: no DOM, no clock of its own). Feed it the timestamp of every frame of an animation;
 * it answers with the index into QUALITY_STEPS to use from the next frame on.
 *   - QUALITY_WINDOW consecutive frames with too many slow ones  -> one step down. At full resolution "slow" is
 *     later than SLOW_GAP_MS and two thirds of the window must be slow (the first step is taken once 60 fps is out
 *     of reach: it costs little sharpness on a dense screen). Below full resolution "slow" is later than
 *     DEEP_SLOW_GAP_MS and one third is enough (deeper steps are only taken to hold 30 fps)
 *   - a long run of windows in which nearly every frame was within FAST_GAP_MS  -> one step up, on probation: if that
 *     turns out slow again the governor steps back down and waits twice as long before the next attempt
 *   - maxStep limits how far it may go (the renderer passes the last step that still has >= 1 device px per CSS px)
 */
export function createQualityGovernor(opts) {
  const o = opts || {};
  const slowGap = o.slowGapMs > 0 ? o.slowGapMs : SLOW_GAP_MS;
  const deepGap = o.deepSlowGapMs > 0 ? o.deepSlowGapMs : DEEP_SLOW_GAP_MS;
  const fastGap = o.fastGapMs > 0 ? o.fastGapMs : FAST_GAP_MS;
  const animGap = o.animationGapMs > 0 ? o.animationGapMs : ANIMATION_GAP_MS;
  const win = o.window > 0 ? o.window : QUALITY_WINDOW;
  const baseRaise = o.raiseAfter > 0 ? o.raiseAfter : 180;
  let step = 0;
  let last = -1;
  let animating = false;
  let n = 0;
  let slow = 0;
  let fast = 0;
  let good = 0;        // consecutive on-time windows at the current (reduced) step
  let raiseAfter = baseRaise;
  let probation = 0;   // frames left in which a slow window after a raise doubles the wait
  function clearWindow() {
    n = 0;
    slow = 0;
    fast = 0;
  }
  return {
    get step() { return step; },
    /** True when the last frame followed another one closely enough to belong to the same animation. */
    get animating() { return animating; },
    /** Forget the running animation (the next frame starts a new measurement); the step is kept. */
    pause() {
      last = -1;
      animating = false;
      clearWindow();
    },
    reset() {
      step = 0;
      last = -1;
      animating = false;
      good = 0;
      raiseAfter = baseRaise;
      probation = 0;
      clearWindow();
    },
    /** t = frame timestamp (ms), maxStep = lowest quality allowed. Returns the step to use next. */
    frame(t, maxStep) {
      const cap = maxStep >= 0 ? maxStep : QUALITY_STEPS.length - 1;
      if (step > cap) step = cap;
      const gap = last < 0 ? -1 : t - last;
      last = t;
      if (gap < 0 || gap > animGap) {
        animating = false;
        clearWindow();
        return step;
      }
      animating = true;
      n++;
      if (gap > (step === 0 ? slowGap : deepGap)) slow++;
      if (gap <= fastGap) fast++;
      if (probation > 0) probation--;
      if (n < win) return step;
      // Full resolution is given up when two thirds of the frames miss 60 Hz; a reduced step is given up as soon as
      // one third of them miss 30 Hz.
      const wasSlow = step === 0 ? slow * 3 >= n * 2 : slow * 3 >= n;
      const wasFast = fast * 6 >= n * 5;
      clearWindow();
      if (wasSlow) {
        good = 0;
        if (step < cap) {
          step++;
          if (probation > 0) raiseAfter = Math.min(raiseAfter * 2, baseRaise * 16);
          probation = 0;
        }
      } else if (wasFast && step > 0) {
        good += win;
        if (good >= raiseAfter) {
          good = 0;
          step--;
          probation = win * 4;
        }
      } else good = 0;
      return step;
    },
  };
}

export function createRenderer(opts) {
  const canvas = opts.canvas;
  const store = opts.store;
  const ctx = canvas.getContext('2d', { alpha: false });
  const camera = createCamera();
  const staticCanvas = document.createElement('canvas');
  const staticCtx = staticCanvas.getContext('2d', { alpha: false });
  let sceneCanvas = null; // created the first time a static overlay part is on
  let sceneCtx = null;
  const frame = createFrame();
  const tracker = createAssignmentTracker();
  const governor = createQualityGovernor();
  const stats = { frames: 0, staticDraws: 0, sceneDraws: 0, markers: 0, lastMs: 0, overlayErrors: 0, quality: 1, qualityChanges: 0, skipped: 0, directDraws: 0 };

  let width = 0;
  let height = 0;
  let dpr = 1;
  let dirty = false;
  let rafId = 0;
  let staticKey = '';
  let sceneKeys = [];      // [overlay def, key, overlay def, key, ...] the scene layer was built from
  let sceneValid = false;
  let quality = 0;         // index into QUALITY_STEPS in use
  let qualityFloor = Number.isFinite(opts.qualityFloor) ? Math.max(0, Math.min(QUALITY_STEPS.length - 1, Math.floor(opts.qualityFloor))) : QUALITY_STEPS.length - 1;
  let idleTimer = 0;
  let hidden = typeof document !== 'undefined' && document.hidden === true;
  let lastState = null;    // store state of the last drawn frame
  let lastCamVersion = -1;
  let forced = true;       // something other than the store asked for a frame
  let lastFieldKey = '';   // field key (camera, size, ball spot) of the previous frame
  let movedLast = false;   // that key differed from the frame before it
  let lastDrawT = -1e9;    // timestamp of the previous frame
  let autoFit = true; // the camera follows fit requests until the user pans / zooms by hand
  let fitMode = 'play';
  let orientation = 'right';
  let designPlay = null; // play the cached design frame / assignments were built from
  let designAsg = null;
  let destroyed = false;
  const tmp = { x: 0, y: 0 };
  const scratchParts = [];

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

  function schedule() {
    if (!rafId && !destroyed && !hidden) rafId = requestAnimationFrame(tick);
  }

  function requestRender() {
    dirty = true;
    forced = true;
    schedule();
  }

  /** The store changed: a frame is needed only if the state object really is a different one. */
  function stateChanged() {
    dirty = true;
    schedule();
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

  function fullRatio() {
    return Math.min(MAX_PIXEL_RATIO, window.devicePixelRatio || 1);
  }

  /** Lowest quality step allowed: it must leave one device pixel per CSS pixel and respect setQualityFloor(). */
  function maxQualityStep() {
    const full = fullRatio();
    let m = 0;
    for (let i = 1; i < QUALITY_STEPS.length && i <= qualityFloor; i++) if (full * QUALITY_STEPS[i] >= 1) m = i;
    return m;
  }

  /**
   * How far the governor may lower the resolution while animating: an index into QUALITY_STEPS
   * (0 = never, always full resolution; default = the last step).
   */
  function setQualityFloor(step) {
    const f = Math.max(0, Math.min(QUALITY_STEPS.length - 1, Math.floor(Number.isFinite(step) ? step : QUALITY_STEPS.length - 1)));
    qualityFloor = f;
    if (quality > maxQualityStep()) setQuality(maxQualityStep());
  }

  /** Resize the backing store to the element's CSS size x devicePixelRatio x the current quality step. */
  function resize() {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const d = Math.max(Math.min(1, fullRatio()), fullRatio() * QUALITY_STEPS[quality]);
    if (w === width && h === height && d === dpr) return false;
    const first = width === 0;
    const sized = w !== width || h !== height;
    width = w;
    height = h;
    dpr = d;
    canvas.width = Math.round(w * d);
    canvas.height = Math.round(h * d);
    staticCanvas.width = canvas.width;
    staticCanvas.height = canvas.height;
    if (sceneCanvas) {
      sceneCanvas.width = canvas.width;
      sceneCanvas.height = canvas.height;
    }
    staticKey = '';
    sceneValid = false;
    stats.quality = QUALITY_STEPS[quality];
    forced = true;
    if (!sized) {
      // Only the resolution changed (quality step): the camera and the fit stay exactly as they are.
      dirty = true;
      schedule();
      return true;
    }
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
    const parts = staticOverlayParts(view, 'under', scratchParts);
    const changedNow = key !== lastFieldKey; // the camera (or the size / ball spot) moved since the previous frame
    const moved = key !== staticKey;
    if (changedNow && movedLast && t - lastDrawT < ANIMATION_GAP_MS) {
      // The camera is in motion (a pan, a pinch, a fit animation): a cached layer would be thrown away by the next
      // frame, so the field and the static overlay parts go straight to the screen - no offscreen pass, no blits.
      // The caches are rebuilt by the first frame after the camera has come to rest.
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawField(ctx, camera, { width, height, losX: view.losX, firstDownX: view.firstDownX });
      if (parts.length > 0) drawStaticOverlays(ctx, view, parts, onOverlayError);
      staticKey = '';
      sceneValid = false;
      stats.staticDraws++;
      stats.directDraws++;
    } else {
      let fieldChanged = false;
      if (moved) {
        staticCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawField(staticCtx, camera, { width, height, losX: view.losX, firstDownX: view.firstDownX });
        staticKey = key;
        stats.staticDraws++;
        fieldChanged = true;
      }
      // Scene layer: the field plus the static part of the enabled 'under' overlays (zone shapes, route paths ...).
      let base = staticCanvas;
      if (parts.length > 0) {
        let same = sceneValid && !fieldChanged && sceneKeys.length === parts.length;
        for (let i = 0; same && i < parts.length; i++) if (sceneKeys[i] !== parts[i]) same = false;
        if (!same) {
          if (!sceneCanvas) {
            sceneCanvas = document.createElement('canvas');
            sceneCtx = sceneCanvas.getContext('2d', { alpha: false });
            sceneCanvas.width = canvas.width;
            sceneCanvas.height = canvas.height;
          }
          sceneCtx.setTransform(1, 0, 0, 1, 0, 0);
          sceneCtx.drawImage(staticCanvas, 0, 0);
          sceneCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
          drawStaticOverlays(sceneCtx, view, parts, onOverlayError);
          sceneKeys = parts.slice();
          sceneValid = true;
          stats.sceneDraws++;
        }
        base = sceneCanvas;
      } else sceneValid = false;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(base, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    movedLast = changedNow;
    lastFieldKey = key;
    lastDrawT = t;
    drawOverlays(ctx, view, 'under', onOverlayError, SKIP_STATIC);
    stats.markers = drawPlayers(ctx, view);
    drawBall(ctx, view);
    drawOverlays(ctx, view, 'over', onOverlayError);
    stats.frames++;
    stats.lastMs = now() - t0;
    lastState = state;
    lastCamVersion = camera.version;
    forced = false;
  }

  /** Switch the backing store to a quality step (0 = full). Returns true when it changed. */
  function setQuality(step) {
    const q = Math.max(0, Math.min(maxQualityStep(), step));
    if (q === quality) return false;
    quality = q;
    stats.qualityChanges++;
    return resize();
  }

  function restoreQuality() {
    idleTimer = 0;
    governor.pause();
    if (destroyed || quality === 0) return;
    setQuality(0);
  }

  function tick(t) {
    rafId = 0;
    if (destroyed || hidden) return;
    const animating = camera.update(t);
    if (animating) dirty = true;
    if (dirty && width > 0) {
      dirty = false;
      // A dispatch that left the state object, the camera and the overlay registry untouched changes no pixel.
      if (!forced && !animating && store.getState() === lastState && camera.version === lastCamVersion) stats.skipped++;
      else {
        // Quality: an animation that started at full resolution drops to the step the governor settled on as soon
        // as a second frame follows the first; IDLE_RESTORE_MS after the last frame the picture is redrawn sharp.
        const step = governor.frame(t, maxQualityStep());
        if (governor.animating && step !== quality) {
          setQuality(step);
          dirty = false;
        }
        draw(t);
        if (quality !== 0) {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(restoreQuality, IDLE_RESTORE_MS);
        }
      }
    }
    if (animating || dirty) schedule();
  }

  // ---- wiring ---------------------------------------------------------------------------------------------

  const unsub = [];
  unsub.push(store.subscribe(() => stateChanged()));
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
  // Rotating a phone: some browsers deliver `orientationchange` before the layout has its new size, so measure
  // again on the next frame as well (resize() is a no-op when nothing changed).
  const onOrientation = () => {
    resize();
    requestAnimationFrame(() => { if (!destroyed) resize(); });
  };
  window.addEventListener('orientationchange', onOrientation);
  // Hidden page (tab in the background, screen off): no frame is scheduled and a pending one is cancelled; what was
  // asked for meanwhile is drawn once when the page is shown again.
  const onVisibility = () => {
    hidden = document.hidden === true;
    if (hidden) {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
      governor.pause();
    } else {
      resize();
      requestRender();
    }
  };
  document.addEventListener('visibilitychange', onVisibility);
  resize();

  function destroy() {
    destroyed = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (idleTimer) clearTimeout(idleTimer);
    if (ro) ro.disconnect();
    window.removeEventListener('resize', onWinResize);
    window.removeEventListener('orientationchange', onOrientation);
    document.removeEventListener('visibilitychange', onVisibility);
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
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = 0;
    governor.pause();
    if (quality !== 0) {
      quality = 0;
      stats.qualityChanges++;
    }
    resize();
    dirty = false;
    camera.update(now());
    if (width > 0) draw(now());
  }

  return {
    canvas, camera, view, stats,
    requestRender, renderNow, resize, fit, zoomBy, setInsets, userMoved, worldToClient, destroy, setQualityFloor,
    get orientation() { return orientation; },
    get pixelRatio() { return dpr; },
    get hidden() { return hidden; },
    get autoFit() { return autoFit; },
  };
}
