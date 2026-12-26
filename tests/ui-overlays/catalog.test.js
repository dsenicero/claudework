// Overlay catalogue, presets, legend model and the recording index used by the film-study overlays. No DOM:
// the draw functions are exercised against a recording canvas context (every call is recorded, nothing is painted).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { runPlay } from '../../src/sim/engine.js';
import { defaultPlay, buildPlay } from '../../src/offense/playbuilder.js';
import {
  OVERLAY_INFO, PRESETS, GROUP_ORDER, PALETTE, overlayInfo, presetById, presetTargets, presetChanges, activePreset,
  sortGroups, legendFor,
} from '../../src/ui/features/overlays/catalog.js';
import { deriveRecording, latestAt, throwAt } from '../../src/ui/features/overlays/derive.js';
import { DRAW } from '../../src/ui/features/overlays/draw.js';
import { registerOverlaysFeature, OVERLAY_IDS } from '../../src/ui/features/overlays/index.js';
import { registerBasicOverlays } from '../../src/ui/renderer/basicOverlays.js';
import { registerOverlay, listOverlays, overlayGroups, getOverlay } from '../../src/ui/renderer/overlays.js';
import { createFrame, designFrame, replayFrame, playAssignments, createAssignmentTracker, framePlayer } from '../../src/ui/renderer/frame.js';

registerBasicOverlays();
registerOverlaysFeature({ registerOverlay });

const play = defaultPlay();
const run = runPlay(play, { seed: play.seed });
const rec = run.recording;

// ---- catalogue ------------------------------------------------------------------------------------------------

test('the feature registers every overlay the spec lists, each with a draw function and a legend', () => {
  assert.deepEqual([...OVERLAY_IDS].sort(), ['blocking', 'catch-point', 'conflict', 'lanes', 'leverage', 'pressure', 'pursuit', 'qb-vision', 'separation', 'windows']);
  for (const id of OVERLAY_IDS) {
    const def = getOverlay(id);
    assert.ok(def, `${id} is registered`);
    assert.equal(def.defaultOn, false, `${id} is off by default (the default view stays clean)`);
    assert.equal(typeof DRAW[id], 'function');
    const info = overlayInfo(id);
    assert.ok(info.about.length > 20 && info.legend.length >= 1, `${id} is explained`);
    assert.ok(GROUP_ORDER.includes(def.group), `${id} group ${def.group}`);
  }
});

test('every catalogue entry (foundation overlays included) is a registered overlay with legend colours', () => {
  for (const info of OVERLAY_INFO) {
    assert.ok(getOverlay(info.id), `${info.id} exists in the registry`);
    for (const k of info.legend) {
      assert.ok(typeof k.color === 'string' && k.color.length > 3, `${info.id} legend colour`);
      assert.ok(['line', 'dash', 'ring', 'fill', 'dot'].includes(k.mark));
      assert.ok(Object.values(PALETTE).includes(k.color), `${info.id}: legend colour comes from the canvas palette`);
    }
  }
});

test('menu groups are ordered Offense, Defense, Quarterback, Protection, Movement, then unknown groups', () => {
  registerOverlay({ id: 'zz-other', label: 'Other', group: 'Somebody else', draw() {} });
  const names = sortGroups(overlayGroups()).map((g) => g.group);
  assert.deepEqual(names, ['Offense', 'Defense', 'Quarterback', 'Protection', 'Movement', 'Somebody else']);
});

test('presets: the four study presets exist and only name registered overlays', () => {
  assert.deepEqual(PRESETS.map((p) => p.id), ['default', 'coverage', 'protection', 'qb', 'clean']);
  for (const p of PRESETS) for (const id of p.on || []) assert.ok(getOverlay(id), `${p.id} -> ${id}`);
  assert.equal(presetById('nope'), null);
});

test('presets: applying one changes exactly the toggles that differ and then reads back as active', () => {
  const defs = listOverlays();
  assert.equal(activePreset(defs, {}), 'default');
  const overlays = {};
  const changes = presetChanges(presetById('qb'), defs, overlays);
  assert.ok(changes.length > 0);
  for (const c of changes) overlays[c.id] = c.value;
  assert.equal(activePreset(defs, overlays), 'qb');
  assert.equal(presetChanges(presetById('qb'), defs, overlays).length, 0, 'idempotent');
  const eff = (id) => (overlays[id] === undefined ? getOverlay(id).defaultOn : overlays[id]);
  for (const id of ['qb-vision', 'lanes', 'windows', 'catch-point', 'routes']) assert.equal(eff(id), true, id);
  for (const id of ['zones', 'man', 'trails', 'pressure', 'leverage']) assert.equal(eff(id), false, id);
  assert.equal(overlays.routes, undefined, 'a toggle that already has the wanted value is not dispatched');
  assert.equal(overlays['zz-other'], undefined, 'overlays of other features are never touched');
  // A manual toggle leaves no preset active.
  assert.equal(activePreset(defs, { ...overlays, pressure: true }), null);
  // Default puts everything back.
  const back = { ...overlays };
  for (const c of presetChanges(presetById('default'), defs, back)) back[c.id] = c.value;
  for (const d of defs) if (overlayInfo(d.id)) assert.equal(back[d.id] === undefined ? d.defaultOn : back[d.id], d.defaultOn, d.id);
  assert.equal(presetTargets(null, defs).length, 0);
});

test('legend lists only overlays that are on, and flags replay-only ones while designing', () => {
  const defs = listOverlays();
  const design = legendFor(defs, { 'qb-vision': true, zones: false, man: false, routes: false, trails: false }, 'design');
  assert.deepEqual(design.map((r) => r.id), ['qb-vision']);
  assert.equal(design[0].idle, true);
  const replay = legendFor(defs, { 'qb-vision': true, zones: false, man: false, routes: false, trails: false }, 'replay');
  assert.equal(replay[0].idle, false);
  assert.ok(legendFor(defs, {}, 'replay').some((r) => r.id === 'zones'), 'default-on overlays are listed');
});

// ---- recording index ------------------------------------------------------------------------------------------

test('deriveRecording indexes QB evaluations, the throw, the catch and line events from the events', () => {
  const d = deriveRecording(rec);
  assert.equal(deriveRecording(rec), d, 'cached per recording');
  const withCatchPoint = rec.events.filter((e) => e.actor === 'QB' && e.target && e.data && Number.isFinite(e.data.catchX));
  const total = Object.values(d.evals).reduce((n, l) => n + l.length, 0);
  assert.equal(total, withCatchPoint.length);
  assert.ok(total > 0, 'the default play logs at least one QB evaluation');
  for (const list of Object.values(d.evals)) for (let i = 1; i < list.length; i++) assert.ok(list[i].tick >= list[i - 1].tick);
  const order = rec.events.find((e) => e.type === 'presnap_read').data.order;
  order.forEach((id, i) => assert.equal(d.order[id] <= i + 1, true));
  const releases = rec.events.filter((e) => e.type === 'throw_release');
  assert.equal(d.throws.length, releases.length);
  for (const th of d.throws) {
    const air = rec.meta.ballStates.indexOf('air');
    assert.equal(rec.frames[th.startTick].ball[3], air);
    assert.equal(rec.frames[th.endTick].ball[3], air);
    assert.ok(th.endTick >= th.startTick && th.apexTick >= th.startTick && th.apexTick <= th.endTick);
    let apex = 0;
    for (let i = th.startTick; i <= th.endTick; i++) apex = Math.max(apex, rec.frames[i].ball[2]);
    assert.equal(th.apexZ, apex, 'apex is the highest RECORDED ball height');
    assert.equal(throwAt(d, th.tick - 1) === th, false);
    assert.equal(throwAt(d, th.tick), th);
  }
  assert.equal(latestAt([{ tick: 3 }, { tick: 9 }], 2), null);
  assert.equal(latestAt([{ tick: 3 }, { tick: 9 }], 9).tick, 9);
  assert.equal(latestAt(undefined, 9), null);
});

test('deriveRecording does not write to the recording (works on a deep-frozen copy)', () => {
  const frozen = JSON.parse(JSON.stringify(rec));
  const deep = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const k of Object.keys(o)) deep(o[k]); } };
  deep(frozen);
  const d = deriveRecording(frozen);
  assert.equal(d.throws.length, deriveRecording(rec).throws.length);
});

// ---- draw functions against a recording context ----------------------------------------------------------------

function fakeCtx() {
  const calls = { stroke: 0, fill: 0, text: [], arcs: 0, lines: 0 };
  const ctx = {
    calls,
    beginPath() {}, closePath() {}, moveTo() {}, save() {}, restore() {},
    lineTo() { calls.lines++; },
    arc(x, y, r) { calls.arcs++; assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(r) && r >= 0, 'arc numbers are finite'); },
    stroke() { calls.stroke++; }, fill() { calls.fill++; },
    setLineDash() {}, quadraticCurveTo() {},
    strokeText() {}, fillText(t, x, y) { assert.ok(Number.isFinite(x) && Number.isFinite(y)); calls.text.push(t); },
  };
  return ctx;
}

function makeView(mode, tick, thePlay, recording) {
  const frame = createFrame();
  const zoom = 12;
  const view = {
    mode, play: thePlay, recording: mode === 'replay' ? recording : null, tick: mode === 'replay' ? tick : 0, frame,
    zoom, markerRadius: 9.6, width: 1400, height: 700, losX: thePlay.situation.losX, ballY: thePlay.situation.ballY,
    toScreen(x, y, out) { const o = out || {}; o.x = (x - thePlay.situation.losX) * zoom + 500; o.y = (y - 26.67) * zoom + 350; return o; },
    playerById(id) { return framePlayer(frame, id); },
    state: { mode, overlays: {} },
  };
  if (mode === 'replay') {
    replayFrame(recording, tick, frame);
    view.assignments = createAssignmentTracker().at(recording, tick);
  } else {
    designFrame(thePlay, frame);
    view.assignments = playAssignments(thePlay);
  }
  return view;
}

test('every overlay draws without throwing at every 5th tick of a replay and in design mode', () => {
  const drawn = {};
  for (const id of OVERLAY_IDS) drawn[id] = 0;
  for (let t = 0; t < rec.frames.length; t += 5) {
    const view = makeView('replay', t + 0.4, play, rec);
    for (const id of OVERLAY_IDS) {
      const ctx = fakeCtx();
      DRAW[id](ctx, view);
      drawn[id] += ctx.calls.stroke + ctx.calls.fill;
    }
  }
  for (const id of OVERLAY_IDS) assert.ok(drawn[id] > 0, `${id} drew something during the default play`);
  const design = makeView('design', 0, play, null);
  for (const id of OVERLAY_IDS) DRAW[id](fakeCtx(), design);
});

test('design mode: separation, leverage, lanes and pressure work from the line-up alone', () => {
  const design = makeView('design', 0, play, null);
  for (const id of ['separation', 'leverage', 'lanes', 'pressure']) {
    const ctx = fakeCtx();
    DRAW[id](ctx, design);
    assert.ok(ctx.calls.stroke > 0, `${id} draws in design mode`);
  }
  for (const id of ['qb-vision', 'windows', 'catch-point', 'blocking', 'pursuit', 'conflict']) {
    const ctx = fakeCtx();
    DRAW[id](ctx, design);
    assert.equal(ctx.calls.stroke + ctx.calls.fill, 0, `${id} needs a recording`);
  }
});

test('overlays show recorded values: separation labels equal the recorded metric, the read label follows readId', () => {
  const tick = 100;
  const view = makeView('replay', tick, play, rec);
  const ctx = fakeCtx();
  DRAW.separation(ctx, view);
  const m = rec.frames[tick].m;
  const want = m.sep.filter((s) => s >= 0).map((s) => (Math.round(s * 10) / 10).toFixed(1));
  assert.deepEqual(ctx.calls.text.slice().sort(), want.slice().sort());
  const c2 = fakeCtx();
  DRAW['qb-vision'](c2, view);
  const readId = rec.frames[tick].qb.readId;
  const order = deriveRecording(rec).order[readId];
  assert.deepEqual(c2.calls.text, [`Read ${order}`]);
});

test('pursuit only appears once a ball carrier is running after the catch; blocking only while pairs are engaged', () => {
  // (Phase 5 zone repair: on the demo seed the shallow cross is now intercepted by the curl-flat defender, so this
  //  test takes the first seed from the demo seed upward whose recording has a catch and at least half a second of
  //  run after it. What is asserted about the pursuit overlay is unchanged.)
  let catchRec = null;
  let catchEvt = null;
  for (let seed = play.seed; seed < play.seed + 20 && !catchEvt; seed++) {
    const r = seed === play.seed ? rec : runPlay(play, { seed }).recording;
    const e = r.events.find((x) => x.type === 'catch');
    if (e && r.frames[r.frames.length - 1].tick >= e.tick + 30) { catchRec = r; catchEvt = e; }
  }
  assert.ok(catchEvt, 'one of the 20 seeds from the demo seed upward completes the pass and runs after the catch');
  const before = fakeCtx();
  DRAW.pursuit(before, makeView('replay', catchEvt.tick - 30, play, catchRec));
  assert.equal(before.calls.stroke, 0);
  const after = fakeCtx();
  DRAW.pursuit(after, makeView('replay', catchEvt.tick + 30, play, catchRec));
  assert.ok(after.calls.stroke > 3);
  const pre = fakeCtx();
  DRAW.blocking(pre, makeView('replay', 0, play, rec));
  assert.equal(pre.calls.stroke, 0, 'nobody is engaged at the snap');
  const mid = fakeCtx();
  DRAW.blocking(mid, makeView('replay', 100, play, rec));
  const engaged = new Set();
  const p = rec.frames[100].p;
  for (let i = 0; i < 22; i++) { const j = p[i * 7 + 6]; if (j >= 0) engaged.add(Math.min(i, j) * 100 + Math.max(i, j)); }
  assert.ok(engaged.size > 0);
  assert.ok(mid.calls.stroke >= engaged.size * 2, 'one outlined bar per recorded engaged pair');
});

test('overlays never mutate the view, the frame metrics or the recording', () => {
  const frozenRec = JSON.parse(JSON.stringify(rec));
  const snapshot = JSON.stringify(frozenRec);
  for (const t of [0, 60, 120, 180, 240, 300, rec.frames.length - 1]) {
    const view = makeView('replay', t, play, frozenRec);
    for (const id of OVERLAY_IDS) DRAW[id](fakeCtx(), view);
  }
  assert.equal(JSON.stringify(frozenRec), snapshot);
});

test('man coverage and a blitz: leverage pairs follow the man assignments, pressure flags the rushers', () => {
  const p2 = buildPlay({ formationId: play.offense.formationId, personnel: play.offense.personnel, conceptId: 'dagger', defense: { personnel: 'nickel', frontId: play.defense.frontId, coverageId: 'cover1' }, situation: play.situation, seed: 7 });
  const r2 = runPlay(p2, { seed: 7 }).recording;
  const view = makeView('replay', 60, p2, r2);
  const men = Object.values(view.assignments).filter((s) => s && s.type === 'man').length;
  assert.ok(men >= 3);
  const ctx = fakeCtx();
  DRAW.leverage(ctx, view);
  assert.ok(ctx.calls.text.length >= men - 1, 'a leverage label per man pair in range');
  for (const t of ctx.calls.text) assert.match(t, /^(inside|outside|head-up), (over|under|even)$/);
  const c2 = fakeCtx();
  DRAW.pressure(c2, view);
  const rushers = r2.frames[60].m.rush.filter((d) => d >= 0).length;
  assert.ok(rushers >= 3 && c2.calls.stroke >= rushers);
});

// ---- module rules ---------------------------------------------------------------------------------------------

test('feature modules obey the bundler rules and never touch the engine or randomness', () => {
  for (const f of ['geometry.js', 'derive.js', 'catalog.js', 'draw.js', 'index.js']) {
    const src = readFileSync(new URL(`../../src/ui/features/overlays/${f}`, import.meta.url), 'utf8');
    assert.ok(!/export\s+default|export\s+\*|import\s+\*|\bimport\(|\brequire\(|\bprocess\.|Math\.random|Date\.now|performance\.now/.test(src), `${f}: forbidden construct`);
    assert.ok(!/sim\/engine|sim\/world|\bstep\(|runPlay/.test(src), `${f}: must not run the simulation`);
  }
  const menu = readFileSync(new URL('../../src/ui/overlayMenu.js', import.meta.url), 'utf8');
  assert.ok(!/innerHTML|export\s+default/.test(menu));
});
