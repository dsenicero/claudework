// Renderer performance machinery (Phase 4): the quality governor, the cached scene layer (static overlay parts),
// trail thinning, the hidden-page pause. No browser: the renderer runs against a recording fake of the DOM bits it uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createQualityGovernor, QUALITY_STEPS, QUALITY_WINDOW, SLOW_GAP_MS, DEEP_SLOW_GAP_MS, ANIMATION_GAP_MS, IDLE_RESTORE_MS, MAX_PIXEL_RATIO,
  createRenderer,
} from '../../src/ui/renderer/renderer.js';
import {
  registerOverlay, unregisterOverlay, getOverlay, staticOverlayParts, drawStaticOverlays, drawOverlays,
} from '../../src/ui/renderer/overlays.js';
import { registerBasicOverlays } from '../../src/ui/renderer/basicOverlays.js';
import { createStore, actions } from '../../src/ui/store.js';

// ---- a fake 2D context that counts calls ---------------------------------------------------------------------------

function fakeContext(log) {
  const calls = log || {};
  const fns = new Map();
  return new Proxy({ calls }, {
    get(target, prop) {
      if (prop === 'calls') return calls;
      if (prop === 'measureText') return () => ({ width: 10 });
      if (typeof prop !== 'string') return undefined;
      if (prop in target) return target[prop];
      if (!fns.has(prop)) fns.set(prop, (...args) => { calls[prop] = (calls[prop] || 0) + 1; if (prop === 'drawImage') (calls.images || (calls.images = [])).push(args[0]); });
      return fns.get(prop);
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
    has: () => true,
  });
}

function fakeCanvas(cssW, cssH) {
  const calls = {};
  const ctx = fakeContext(calls);
  return { width: 300, height: 150, calls, getContext: () => ctx, getBoundingClientRect: () => ({ left: 0, top: 0, width: cssW, height: cssH }) };
}

/** Installs the globals the renderer touches and returns handles to drive them. */
function fakeDom({ dpr = 2 } = {}) {
  const made = [];
  const listeners = { document: {}, window: {} };
  const rafs = new Map();
  let rafId = 0;
  const timers = new Map();
  let timerId = 0;
  const doc = {
    hidden: false,
    createElement: () => { const c = fakeCanvas(0, 0); made.push(c); return c; },
    addEventListener: (type, fn) => { (listeners.document[type] || (listeners.document[type] = [])).push(fn); },
    removeEventListener: (type, fn) => { listeners.document[type] = (listeners.document[type] || []).filter((f) => f !== fn); },
  };
  const win = {
    devicePixelRatio: dpr,
    addEventListener: (type, fn) => { (listeners.window[type] || (listeners.window[type] = [])).push(fn); },
    removeEventListener: (type, fn) => { listeners.window[type] = (listeners.window[type] || []).filter((f) => f !== fn); },
  };
  let clock = 1000;
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.requestAnimationFrame = (fn) => { rafs.set(++rafId, fn); return rafId; };
  globalThis.cancelAnimationFrame = (id) => { rafs.delete(id); };
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (fn, ms) => { timers.set(++timerId, { fn, at: clock + (ms || 0) }); return timerId; };
  globalThis.clearTimeout = (id) => { timers.delete(id); };
  const realNow = performance.now.bind(performance);
  performance.now = () => clock;
  return {
    doc, win, made, listeners,
    pending: () => rafs.size,
    /** Advance the clock by ms and run the animation frame callbacks that were pending (one frame). */
    frame(ms = 16.7) {
      clock += ms;
      for (const [id, t] of [...timers]) if (t.at <= clock) { timers.delete(id); t.fn(); }
      const run = [...rafs.values()];
      rafs.clear();
      for (const fn of run) fn(clock);
      return run.length;
    },
    /** Let time pass without an animation frame (timers only). */
    wait(ms) {
      clock += ms;
      for (const [id, t] of [...timers]) if (t.at <= clock) { timers.delete(id); t.fn(); }
    },
    fire(target, type) { for (const fn of (listeners[target][type] || []).slice()) fn({ type }); },
    restore() {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
      performance.now = realNow;
      delete globalThis.document;
      delete globalThis.window;
      delete globalThis.requestAnimationFrame;
      delete globalThis.cancelAnimationFrame;
    },
  };
}

// ---- quality governor ---------------------------------------------------------------------------------------------

/** Feeds `count` frames `gap` ms apart; returns the step after the last one. */
function feed(g, state, count, gap, cap = QUALITY_STEPS.length - 1) {
  let step = g.step;
  for (let i = 0; i < count; i++) {
    state.t += gap;
    step = g.frame(state.t, cap);
  }
  return step;
}

test('governor: constants describe a sane ladder', () => {
  assert.equal(QUALITY_STEPS[0], 1);
  for (let i = 1; i < QUALITY_STEPS.length; i++) assert.ok(QUALITY_STEPS[i] < QUALITY_STEPS[i - 1] && QUALITY_STEPS[i] >= 0.5);
  assert.ok(MAX_PIXEL_RATIO * QUALITY_STEPS[QUALITY_STEPS.length - 1] >= 1, 'the last step still has one device pixel per CSS pixel at the cap');
  assert.ok(SLOW_GAP_MS > 1000 / 60 && SLOW_GAP_MS < 1000 / 30);
  assert.ok(DEEP_SLOW_GAP_MS > 1000 / 30 && DEEP_SLOW_GAP_MS < 50);
  assert.ok(IDLE_RESTORE_MS < ANIMATION_GAP_MS);
});

test('governor: a device that holds 60 fps never leaves full quality; isolated hitches do not count', () => {
  const g = createQualityGovernor();
  const s = { t: 0 };
  assert.equal(g.frame(0, 3), 0);
  assert.equal(g.animating, false, 'the first frame is not an animation yet');
  assert.equal(feed(g, s, 600, 16.7), 0);
  assert.equal(g.animating, true);
  // One long frame in every window (a GC pause, a simulation run) changes nothing.
  for (let i = 0; i < 20; i++) {
    feed(g, s, QUALITY_WINDOW - 1, 16.7);
    feed(g, s, 1, 120);
  }
  assert.equal(g.step, 0);
});

test('governor: steps down one step per slow window, the first step for 60 fps, deeper steps only to hold 30 fps', () => {
  const g = createQualityGovernor();
  const s = { t: 0 };
  g.frame(0, 3);
  // Steady 30 fps at full resolution: 60 is out of reach -> one step down, after exactly one window.
  assert.equal(feed(g, s, QUALITY_WINDOW - 1, 33.3), 0);
  assert.equal(feed(g, s, 1, 33.3), 1);
  // Still a steady 30 fps at the reduced step: good enough, no further loss of sharpness.
  assert.equal(feed(g, s, QUALITY_WINDOW * 10, 33.3), 1);
  // Below 30 fps in a third of the frames -> deeper.
  const mixed = () => { feed(g, s, 2, 33.3); feed(g, s, 1, 50); };
  for (let i = 0; i < QUALITY_WINDOW / 3; i++) mixed();
  assert.equal(g.step, 2);
  assert.equal(feed(g, s, QUALITY_WINDOW, 60), 3);
  assert.equal(feed(g, s, QUALITY_WINDOW * 5, 60), 3, 'never past the last step');
});

test('governor: maxStep caps the ladder (a 1x screen has nothing to give)', () => {
  const g = createQualityGovernor();
  const s = { t: 0 };
  g.frame(0, 0);
  assert.equal(feed(g, s, QUALITY_WINDOW * 5, 80, 0), 0);
  assert.equal(feed(g, s, QUALITY_WINDOW * 5, 80, 1), 1);
  assert.equal(feed(g, s, QUALITY_WINDOW, 80, 0), 0, 'a lower cap pulls the step back');
});

test('governor: a pause between frames starts a new measurement and keeps the step', () => {
  const g = createQualityGovernor();
  const s = { t: 0 };
  g.frame(0, 3);
  feed(g, s, QUALITY_WINDOW, 33.3);
  assert.equal(g.step, 1);
  // Half a window of slow frames, a long pause, another half: no decision (the windows do not add up).
  feed(g, s, QUALITY_WINDOW / 2, 60);
  s.t += ANIMATION_GAP_MS + 1;
  assert.equal(g.frame(s.t, 3), 1);
  assert.equal(g.animating, false);
  assert.equal(feed(g, s, QUALITY_WINDOW / 2, 60), 1);
  g.pause();
  assert.equal(g.animating, false);
  assert.equal(g.step, 1, 'the step survives a pause: the next animation starts where the last one ended');
  g.reset();
  assert.equal(g.step, 0);
});

test('governor: steps back up only after a long run of on-time frames, and backs off when that fails', () => {
  const g = createQualityGovernor({ raiseAfter: 48 });
  const s = { t: 0 };
  g.frame(0, 3);
  feed(g, s, QUALITY_WINDOW, 33.3);
  assert.equal(g.step, 1);
  assert.equal(feed(g, s, 36, 16.7), 1, 'not yet');
  assert.equal(feed(g, s, 12, 16.7), 0, 'after raiseAfter on-time frames');
  // Full resolution turns out slow again right away: back down, and the next attempt takes twice as long.
  assert.equal(feed(g, s, QUALITY_WINDOW, 33.3), 1);
  assert.equal(feed(g, s, 48, 16.7), 1);
  assert.equal(feed(g, s, 48, 16.7), 0);
  // A steady 30 fps (not on time for 60) never raises.
  const h = createQualityGovernor({ raiseAfter: 24 });
  const u = { t: 0 };
  h.frame(0, 3);
  feed(h, u, QUALITY_WINDOW, 33.3);
  assert.equal(feed(h, u, 600, 33.3), 1);
});

// ---- static overlay parts -----------------------------------------------------------------------------------------

test('overlays: static parts are listed with their keys, painted once per key and skipped by the per-frame pass', () => {
  const log = [];
  const keyObj = { any: 'object' };
  registerOverlay({ id: 't-static', layer: 'under', order: 1, defaultOn: true, staticKey: (v) => [v.play, v.n], drawStatic: () => log.push('static'), draw: () => log.push('dynamic') });
  registerOverlay({ id: 't-only', layer: 'under', order: 2, defaultOn: true, staticKey: () => keyObj, drawStatic: () => log.push('only') });
  registerOverlay({ id: 't-plain', layer: 'under', order: 3, defaultOn: true, draw: () => log.push('plain') });
  registerOverlay({ id: 't-none', layer: 'under', order: 4, defaultOn: true, staticKey: () => null, drawStatic: () => log.push('never'), draw: () => log.push('none-dyn') });
  registerOverlay({ id: 't-over', layer: 'over', order: 5, defaultOn: true, staticKey: () => 1, drawStatic: () => log.push('over-static'), draw: () => log.push('over') });
  registerOverlay({ id: 't-off', layer: 'under', order: 6, defaultOn: false, staticKey: () => 1, drawStatic: () => log.push('off') });
  try {
    assert.throws(() => registerOverlay({ id: 't-bad' }), TypeError, 'draw or a static part is required');
    assert.throws(() => registerOverlay({ id: 't-bad', layer: 'over', staticKey: () => 1, drawStatic() {} }), TypeError, "a static part is only for layer 'under'");
    assert.equal(getOverlay('t-over').drawStatic, null, "layer 'over' never has a static part");
    const play = { p: 1 };
    const view = { state: { mode: 'replay', overlays: {} }, play, n: 7 };
    const mine = (parts) => parts.filter((x) => !(x && typeof x.id === 'string' && !x.id.startsWith('t-')));
    const parts = staticOverlayParts(view, 'under', []);
    const ids = parts.filter((x) => x && typeof x.id === 'string' && x.id.startsWith('t-')).map((x) => x.id);
    assert.deepEqual(ids, ['t-static', 't-only'], 'null key and disabled overlays have no static part');
    const at = parts.indexOf(getOverlay('t-static'));
    assert.deepEqual(parts.slice(at, at + 5), [getOverlay('t-static'), play, 7, getOverlay('t-only'), keyObj]);
    assert.equal(staticOverlayParts(view, 'over', []).filter((x) => x && x.id === 't-over').length, 0);
    // Same view -> element-wise identical list (what the renderer compares).
    const again = staticOverlayParts(view, 'under', []);
    assert.deepEqual(again.map((x, i) => x === parts[i]), parts.map(() => true));
    const changed = staticOverlayParts({ ...view, n: 8 }, 'under', []);
    assert.ok(changed.some((x, i) => x !== parts[i]));
    assert.ok(mine(parts).length >= 5);

    const ctx = fakeContext();
    drawStaticOverlays(ctx, view, parts);
    assert.deepEqual(log.filter((x) => x === 'static' || x === 'only'), ['static', 'only']);
    log.length = 0;
    drawOverlays(ctx, view, 'under', null, { skipStatic: true });
    assert.deepEqual(log, ['dynamic', 'plain', 'none-dyn'], 'per-frame pass: no static part, and a static-only overlay costs nothing');
    log.length = 0;
    drawOverlays(ctx, view, 'under');
    assert.deepEqual(log, ['static', 'dynamic', 'only', 'plain', 'none-dyn'], 'without skipStatic the caller gets the whole overlay');
    log.length = 0;
    drawOverlays(ctx, view, 'over', null, { skipStatic: true });
    assert.deepEqual(log, ['over']);
    assert.equal(ctx.calls.save, ctx.calls.restore, 'canvas state is isolated');

    // A throwing static part disables the overlay and is reported once.
    registerOverlay({ id: 't-boom', layer: 'under', order: 7, defaultOn: true, staticKey: () => 1, drawStatic: () => { throw new Error('boom'); } });
    const errors = [];
    drawStaticOverlays(ctx, view, staticOverlayParts(view, 'under', []), (d, e) => errors.push(`${d.id}:${e.message}`));
    assert.deepEqual(errors, ['t-boom:boom']);
    assert.equal(staticOverlayParts(view, 'under', []).includes(getOverlay('t-boom')), false);
  } finally {
    for (const id of ['t-static', 't-only', 't-plain', 't-none', 't-over', 't-off', 't-boom']) unregisterOverlay(id);
  }
});

// ---- the renderer against a fake DOM --------------------------------------------------------------------------------

function setup(opts) {
  const dom = fakeDom(opts);
  registerBasicOverlays();
  const store = createStore();
  const canvas = fakeCanvas(400, 600);
  const renderer = createRenderer({ canvas, store });
  return { dom, store, canvas, renderer, done: () => { renderer.destroy(); dom.restore(); } };
}

test('renderer: zones and routes are static parts; playback blits the cached scene and does not redraw them', () => {
  const t = setup();
  try {
    const { dom, store, canvas, renderer } = t;
    assert.equal(typeof getOverlay('zones').drawStatic, 'function');
    assert.equal(typeof getOverlay('zones').draw, 'function', 'zones keep a per-frame part (defender-to-landmark lines)');
    assert.equal(typeof getOverlay('routes').drawStatic, 'function');
    assert.equal(getOverlay('routes').draw, null, 'routes are entirely static');
    assert.equal(canvas.width, 800, 'backing store = CSS size x min(2, dpr)');
    assert.equal(canvas.height, 1200);
    renderer.renderNow();
    store.dispatch(actions.runSim({ seed: 12345, autoplay: false }));
    store.dispatch(actions.setUi({ follow: 'none' }));
    renderer.fit('play', 0);
    renderer.renderNow();
    const s0 = { ...renderer.stats };
    const scene = dom.made[1];
    assert.ok(scene && scene.width === 800, 'a scene layer exists at the backing-store size');
    const fill0 = scene.calls.fill || 0;
    const blits0 = canvas.calls.drawImage || 0;
    const last = store.getState().sim.recording.frames.length - 1;
    let drawn = 0;
    for (let tick = 1; tick <= Math.min(last, 60); tick++) {
      store.dispatch(actions.setReplayTick(tick));
      drawn += dom.frame(16.7);
    }
    const s1 = { ...renderer.stats };
    assert.equal(s1.frames - s0.frames, 60);
    assert.equal(s1.staticDraws, s0.staticDraws, 'the field is not repainted while the camera rests');
    assert.ok(s1.sceneDraws - s0.sceneDraws <= 4, `scene rebuilt ${s1.sceneDraws - s0.sceneDraws} times in 60 frames (only when an assignment changes)`);
    assert.equal(canvas.calls.drawImage - blits0, 60, 'exactly one layer blit per frame');
    assert.equal(canvas.calls.images[canvas.calls.images.length - 1], scene, 'the frame starts from the scene layer');
    if (s1.sceneDraws === s0.sceneDraws) assert.equal(scene.calls.fill || 0, fill0, 'no zone / route fill after the scene was built');
    assert.equal(renderer.stats.quality, 1, '60 fps: full quality throughout');
    assert.equal(renderer.stats.qualityChanges, 0);
    assert.ok(drawn >= 60);

    // A selection change rebuilds the scene (the selected route is highlighted) but not the field.
    const before = { ...renderer.stats };
    store.dispatch(actions.select('Z'));
    dom.frame();
    assert.equal(renderer.stats.staticDraws, before.staticDraws);
    assert.equal(renderer.stats.sceneDraws, before.sceneDraws + 1);
    // With every static overlay off the field layer is blitted directly and no scene is built.
    store.dispatch(actions.toggleOverlay('zones', false));
    store.dispatch(actions.toggleOverlay('routes', false));
    dom.frame();
    const mid = { ...renderer.stats };
    store.dispatch(actions.setReplayTick(5));
    dom.frame();
    assert.equal(renderer.stats.sceneDraws, mid.sceneDraws);
    assert.equal(canvas.calls.images[canvas.calls.images.length - 1], dom.made[0], 'the field layer itself');
  } finally {
    t.done();
  }
});

test('renderer: nothing is scheduled without a change, and a dispatch that leaves the state untouched draws nothing', () => {
  const t = setup();
  try {
    const { dom, store, renderer } = t;
    renderer.renderNow();
    while (dom.pending()) dom.frame();
    const f = renderer.stats.frames;
    dom.frame();
    dom.frame();
    assert.equal(dom.pending(), 0);
    assert.equal(renderer.stats.frames, f);
    store.dispatch(actions.select('X'));
    assert.equal(dom.pending(), 1, 'one frame per change, however many dispatches');
    store.dispatch(actions.select('Y'));
    store.dispatch(actions.select('X'));
    assert.equal(dom.pending(), 1);
    dom.frame();
    assert.equal(renderer.stats.frames, f + 1);
    renderer.requestRender();
    dom.frame();
    assert.equal(renderer.stats.frames, f + 2, 'an explicit requestRender always draws');
  } finally {
    t.done();
  }
});

test('renderer: a slow device gets a smaller backing store while frames follow each other and the full one back when they stop', () => {
  const t = setup({ dpr: 2.625 });
  try {
    const { dom, store, canvas, renderer } = t;
    store.dispatch(actions.runSim({ seed: 7, autoplay: false }));
    store.dispatch(actions.setUi({ follow: 'none' }));
    renderer.renderNow();
    assert.equal(renderer.pixelRatio, 2, 'capped at 2');
    let tick = 0;
    const play = (n, gap) => { for (let i = 0; i < n; i++) { store.dispatch(actions.setReplayTick(++tick)); dom.frame(gap); } };
    play(QUALITY_WINDOW + 2, 45);
    assert.equal(renderer.pixelRatio, 1.5, 'one step down after a slow window');
    assert.equal(canvas.width, 600);
    assert.equal(dom.made[0].width, 600, 'the cached layers follow');
    assert.equal(dom.made[1].width, 600);
    assert.equal(renderer.view.dpr, 1.5);
    assert.equal(renderer.view.width, 400, 'the view stays in CSS pixels');
    play(QUALITY_WINDOW * 3, 45);
    assert.equal(renderer.pixelRatio, 1, 'further down while it stays below 30 fps, never below 1 device px per CSS px');
    play(QUALITY_WINDOW * 3, 45);
    assert.equal(renderer.pixelRatio, 1);
    // Playback stops: IDLE_RESTORE_MS later the picture is redrawn at full resolution.
    const frames = renderer.stats.frames;
    dom.wait(IDLE_RESTORE_MS + 1);
    assert.equal(dom.pending(), 1);
    dom.frame();
    assert.equal(renderer.pixelRatio, 2);
    assert.equal(canvas.width, 800);
    assert.equal(renderer.stats.frames, frames + 1);
    // The next animation starts sharp and goes straight to the step that worked last time.
    store.dispatch(actions.setReplayTick(++tick));
    dom.frame(400);
    assert.equal(renderer.pixelRatio, 2);
    store.dispatch(actions.setReplayTick(++tick));
    dom.frame(20);
    assert.equal(renderer.pixelRatio, 1);
    // renderNow (exports, tests) always answers at full resolution.
    renderer.renderNow();
    assert.equal(renderer.pixelRatio, 2);
    assert.equal(canvas.width, 800);
    // setQualityFloor(0) pins it.
    renderer.setQualityFloor(0);
    play(QUALITY_WINDOW * 4, 60);
    assert.equal(renderer.pixelRatio, 2);
    renderer.setQualityFloor(1);
    play(QUALITY_WINDOW * 4, 60);
    assert.equal(renderer.pixelRatio, 1.5);
  } finally {
    t.done();
  }
});

test('renderer: a 1x screen is never rendered below one device pixel per CSS pixel', () => {
  const t = setup({ dpr: 1 });
  try {
    const { dom, store, canvas, renderer } = t;
    store.dispatch(actions.runSim({ seed: 7, autoplay: false }));
    renderer.renderNow();
    for (let i = 1; i < 80; i++) { store.dispatch(actions.setReplayTick(i)); dom.frame(70); }
    assert.equal(renderer.pixelRatio, 1);
    assert.equal(canvas.width, 400);
    assert.equal(renderer.stats.qualityChanges, 0);
  } finally {
    t.done();
  }
});

test('renderer: a hidden page cancels the pending frame, draws nothing, and catches up with one frame when shown', () => {
  const t = setup();
  try {
    const { dom, store, renderer } = t;
    store.dispatch(actions.runSim({ seed: 7, autoplay: false }));
    renderer.renderNow();
    while (dom.pending()) dom.frame();
    store.dispatch(actions.setReplayTick(3));
    assert.equal(dom.pending(), 1);
    dom.doc.hidden = true;
    dom.fire('document', 'visibilitychange');
    assert.equal(renderer.hidden, true);
    assert.equal(dom.pending(), 0, 'the pending frame is cancelled');
    const f = renderer.stats.frames;
    for (let i = 4; i < 20; i++) store.dispatch(actions.setReplayTick(i));
    renderer.requestRender();
    assert.equal(dom.pending(), 0, 'nothing is scheduled while hidden');
    dom.frame(5000);
    assert.equal(renderer.stats.frames, f);
    dom.doc.hidden = false;
    dom.fire('document', 'visibilitychange');
    assert.equal(dom.pending(), 1);
    dom.frame();
    assert.equal(renderer.stats.frames, f + 1);
    assert.equal(renderer.view.tick, 19, 'the latest state is what gets drawn');
    assert.equal(renderer.pixelRatio, 2, 'the long gap is not mistaken for a slow frame');
  } finally {
    t.done();
  }
});

test('renderer: rotating the device re-measures the canvas, flips the auto orientation and keeps the state', () => {
  const t = setup();
  try {
    const { dom, store, canvas, renderer } = t;
    store.dispatch(actions.runSim({ seed: 7, autoplay: false }));
    store.dispatch(actions.setReplayTick(40));
    store.dispatch(actions.select('Z'));
    renderer.renderNow();
    assert.equal(renderer.orientation, 'up', 'portrait: the offense attacks up the screen');
    const state = store.getState();
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 300 });
    dom.fire('window', 'orientationchange');
    while (dom.pending()) dom.frame();
    assert.equal(canvas.width, 1200);
    assert.equal(canvas.height, 600);
    assert.equal(renderer.orientation, 'right');
    assert.equal(renderer.view.width, 600);
    assert.equal(store.getState(), state, 'a rotation dispatches nothing: play, replay position and selection are untouched');
    assert.equal(renderer.view.tick, 40);
    // Some browsers fire orientationchange BEFORE the layout has its new size: the next frame measures again.
    dom.fire('window', 'orientationchange');
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 600 });
    while (dom.pending()) dom.frame();
    assert.equal(canvas.width, 800);
    assert.equal(renderer.orientation, 'up');
    renderer.destroy();
    assert.equal((dom.listeners.window.orientationchange || []).length, 0);
    assert.equal((dom.listeners.document.visibilitychange || []).length, 0);
  } finally {
    t.done();
  }
});

test('trails: standing players and off-screen runs add no vertices; one stroke per team', () => {
  const t = setup();
  try {
    const { store, canvas, renderer } = t;
    store.dispatch(actions.runSim({ seed: 12345, autoplay: false }));
    store.dispatch(actions.setUi({ follow: 'none' }));
    for (const id of ['zones', 'routes', 'man']) store.dispatch(actions.toggleOverlay(id, false));
    const rec = store.getState().sim.recording;
    const last = rec.frames.length - 1;
    store.dispatch(actions.setReplayTick(last));
    renderer.fit('play', 0);
    renderer.renderNow();
    const base = { lineTo: canvas.calls.lineTo || 0, stroke: canvas.calls.stroke || 0 };
    store.dispatch(actions.toggleOverlay('trails', false));
    renderer.renderNow();
    const off = { lineTo: canvas.calls.lineTo - base.lineTo, stroke: canvas.calls.stroke - base.stroke };
    store.dispatch(actions.toggleOverlay('trails', true));
    renderer.renderNow();
    const on = { lineTo: canvas.calls.lineTo - base.lineTo - off.lineTo, stroke: canvas.calls.stroke - base.stroke - off.stroke };
    const trail = { lineTo: on.lineTo - off.lineTo, stroke: on.stroke - off.stroke };
    assert.equal(trail.stroke, 2, 'one stroke per team');
    const naive = 22 * Math.floor(last / (last > 360 ? 3 : 2));
    assert.ok(trail.lineTo > 22, `${trail.lineTo} trail vertices`);
    if (process.env.GL_VERBOSE) console.log(`trail vertices ${trail.lineTo} of ${naive}`);
    assert.ok(trail.lineTo < naive * 0.8, `${trail.lineTo} vertices, the unthinned polyline would have ${naive}`);
    // Zoomed far into a corner nobody ran through: nothing is on screen, nothing is drawn.
    renderer.camera.set({ cx: 2, cy: 2, zoom: 60 });
    renderer.userMoved();
    renderer.renderNow();
    const c0 = canvas.calls.lineTo;
    const k0 = canvas.calls.stroke;
    renderer.renderNow();
    const corner = canvas.calls.lineTo - c0;
    assert.ok(corner < trail.lineTo / 4, `${corner} vertices with the trails off screen`);
    assert.ok(canvas.calls.stroke - k0 <= 2);
  } finally {
    t.done();
  }
});

test('renderer: while the camera moves nothing is cached (field drawn straight to the screen); the layers come back when it rests', () => {
  const t = setup();
  try {
    const { dom, store, canvas, renderer } = t;
    store.dispatch(actions.runSim({ seed: 7, autoplay: false }));
    renderer.renderNow();
    while (dom.pending()) dom.frame();
    dom.wait(1000); // the fit animation of the new play is over and long past
    renderer.renderNow();
    const s0 = { ...renderer.stats };
    const blits0 = canvas.calls.drawImage;
    const fieldFills0 = canvas.calls.fillRect || 0;
    const pan = () => { renderer.camera.panBy(3, 2); renderer.userMoved(); dom.frame(); };
    pan();
    assert.equal(renderer.stats.directDraws, s0.directDraws, 'a single camera change still goes through the cache');
    assert.equal(canvas.calls.drawImage, blits0 + 1);
    for (let i = 0; i < 10; i++) pan();
    assert.equal(renderer.stats.directDraws - s0.directDraws, 10);
    assert.equal(canvas.calls.drawImage, blits0 + 1, 'no layer blit while the camera is moving');
    assert.ok((canvas.calls.fillRect || 0) - fieldFills0 >= 10 * 20, 'the turf is painted on the visible canvas itself');
    assert.equal(renderer.stats.frames - s0.frames, 11);
    // The camera rests: the next frame (any reason) rebuilds the layers once, later frames re-use them.
    store.dispatch(actions.setReplayTick(5));
    dom.frame();
    const s1 = { ...renderer.stats };
    assert.equal(s1.directDraws - s0.directDraws, 10);
    assert.equal(canvas.calls.drawImage, blits0 + 2);
    store.dispatch(actions.setReplayTick(6));
    dom.frame();
    assert.equal(renderer.stats.staticDraws, s1.staticDraws);
    assert.equal(renderer.stats.sceneDraws, s1.sceneDraws);
    assert.equal(canvas.calls.drawImage, blits0 + 3);
  } finally {
    t.done();
  }
});
