// Phase 5 - engine speed repair (notes/phase5-perf.md, DECISIONS.md "Phase 5 - perf").
//
// Every change of that repair is a pure speed change: the engine must produce the same bits as before it. These tests
// pin that three ways:
//   1. a GOLDEN DIGEST over full recordings, results and events of 36 plays (recorded on the tree BEFORE the repair
//      and unchanged by it);
//   2. independence from the module-level memos the repair added (run order, other rosters, interleaved worlds);
//   3. each written-out / memoised code path against the plain exported function it replaces, bit for bit.
//
// If test 1 fails after an INTENDED change of simulation behaviour (a mechanism repair), the digest has to be
// re-recorded:  GL_PRINT_DIGEST=1 node --test "tests/regression/phase5-perf.test.js"  prints the new value. If it
// fails after a change that was meant to be speed-only, the change is not speed-only. (The digest is taken on V8;
// another engine's Math.pow / sin / exp may round differently - rule 9 has the same limit.)

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { buildPlay, defaultPlay, clonePlay, DEFAULT_PLAY_SPEC } from '../../src/offense/playbuilder.js';
import { CONCEPT_IDS } from '../../src/offense/concepts.js';
import { runPlay, runPlayLight, createWorld, step } from '../../src/sim/engine.js';
import { observe, observeMemo, observeAt, record, init as initPerception, reactionTicks } from '../../src/sim/perception.js';
import { integrate, accelAtSpeed, lateralGripAt, timeToReach, setIntent } from '../../src/sim/kinematics.js';
import { derive, DERIVED_SPECS, ATTR_KEYS } from '../../src/core/attributes.js';
import { DT } from '../../src/core/constants.js';

const COVERAGES = [
  'cover0', 'cover1', 'cover1_robber', 'cover2', 'cover2_man', 'tampa2', 'cover3', 'cover3_buzz', 'cover3_sky',
  'cover4_drop', 'quarters_match', 'cover6', 'cover0_blitz', 'zone_blitz',
];

function playOf(conceptId, coverageId) {
  const d = DEFAULT_PLAY_SPEC;
  return buildPlay({
    formationId: d.formationId, personnel: d.personnel, conceptId,
    defense: { personnel: d.defense.personnel, frontId: d.defense.frontId, coverageId },
  });
}

const same = (a, b) => Object.is(a, b);

// ---------------------------------------------------------------------------------------------------------------------
// 1. Golden digest
// ---------------------------------------------------------------------------------------------------------------------

// (re-recorded by the Phase 5 final pass, which changed simulation behaviour on purpose - high-low conflict key, hot
//  throws to break-less routes, outlet pull-down, quarters weak apex, declared down linemen. The speed repair's own
//  value, identical before and after that repair, was 40d27cbe04ffc5edb98c7269facc860673a3d42f43dadf35666d0a46f64b9082.)
const GOLDEN = '8539b89e3733711d35cf80401f43edd52cbc71472795e0a5c6a75b89f8fb73ec';

function goldenDigest() {
  const h = createHash('sha256');
  let n = 0;
  for (let c = 0; c < CONCEPT_IDS.length; c++) {
    for (let k = 0; k < 2; k++) {
      const play = playOf(CONCEPT_IDS[c], COVERAGES[(c * 3 + k * 5) % COVERAGES.length]);
      const seed = 5000 + 977 * k + c;
      const full = runPlay(play, { seed });
      h.update(JSON.stringify(full.recording));
      h.update(JSON.stringify(full.result));
      h.update(JSON.stringify(full.events));
      const light = runPlayLight(play, seed);
      h.update(JSON.stringify(light.result));
      h.update(JSON.stringify(light.events));
      n++;
    }
  }
  // alignment variance + fatigue exercise the per-player derive() modifiers and the variance draws
  const v = defaultPlay();
  v.variance = { ...(v.variance || {}), alignment: 1 };
  v.situation = { ...(v.situation || {}), fatigue: 0.6 };
  for (let s = 0; s < 4; s++) {
    h.update(JSON.stringify(runPlay(v, { seed: 77 + s }).recording));
    n++;
  }
  return { n, hex: h.digest('hex') };
}

test('perf: recordings, results and events of 36 plays are bit-identical to the tree before the speed repair', () => {
  const g = goldenDigest();
  if (process.env.GL_PRINT_DIGEST) console.log(`phase5-perf golden digest (${g.n} plays): ${g.hex}`);
  assert.equal(g.n, 2 * CONCEPT_IDS.length + 4);
  assert.equal(g.hex, GOLDEN, 'simulation output changed (see the header of this file for what that means)');
});

// ---------------------------------------------------------------------------------------------------------------------
// 2. The memos hold no state that can leak from one world into another
// ---------------------------------------------------------------------------------------------------------------------

// Everything a tick leaves behind for every player, as text (so -0 / NaN / rounding differences all show).
function tickLine(world) {
  let s = `${world.tick}|${world.phase}`;
  for (const p of world.players) s += `|${p.x},${p.y},${p.vx},${p.vy},${p.heading},${p.speed},${p.state},${p.fatigue}`;
  const b = world.ball;
  return `${s}|${b.x},${b.y},${b.z},${b.state},${b.carrier}`;
}

function soloTrace(play, seed) {
  const w = createWorld(clonePlay(play), { seed, record: false });
  const lines = [];
  while (w.phase !== 'dead' && w.tick < w.maxTick + 2) {
    step(w);
    lines.push(tickLine(w));
  }
  return lines.join('\n') + '\n' + JSON.stringify(w.result) + JSON.stringify(w.events);
}

test('perf: a play gives the same trace run first, run after other plays and rosters, and re-run', () => {
  const a = playOf('dagger', 'cover3');
  const first = soloTrace(a, 4242);
  // other concepts, coverages and seeds; the same seed on another play; a roster with every rating changed
  for (let c = 0; c < 6; c++) runPlayLight(playOf(CONCEPT_IDS[(c * 5) % CONCEPT_IDS.length], COVERAGES[(c * 3) % COVERAGES.length]), 900 + c);
  runPlayLight(playOf('mesh', 'cover1'), 4242);
  const other = clonePlay(a);
  for (const side of [other.offense.players, other.defense.players]) {
    for (const pl of side) for (const k of Object.keys(pl.attrs)) pl.attrs[k] = Math.max(0, Math.min(99, pl.attrs[k] + ((k.charCodeAt(0) % 7) - 3) * 6));
  }
  const edited = soloTrace(other, 4242);
  assert.notEqual(edited, first, 'the edited roster must actually play differently');
  assert.equal(soloTrace(a, 4242), first);
  assert.equal(soloTrace(other, 4242), edited);
});

test('perf: two worlds stepped tick by tick in turn give the traces they give alone', () => {
  const a = playOf('dagger', 'cover3');
  const b = playOf('four_verticals', 'cover1');
  const soloA = soloTrace(a, 31);
  const soloB = soloTrace(b, 31); // the same seed on purpose: the noise memos are keyed on it
  const wa = createWorld(clonePlay(a), { seed: 31, record: false });
  const wb = createWorld(clonePlay(b), { seed: 31, record: false });
  const la = [];
  const lb = [];
  const live = (w) => w.phase !== 'dead' && w.tick < w.maxTick + 2;
  while (live(wa) || live(wb)) {
    if (live(wa)) {
      step(wa);
      la.push(tickLine(wa));
    }
    if (live(wb)) {
      step(wb);
      lb.push(tickLine(wb));
    }
  }
  assert.equal(la.join('\n') + '\n' + JSON.stringify(wa.result) + JSON.stringify(wa.events), soloA);
  assert.equal(lb.join('\n') + '\n' + JSON.stringify(wb.result) + JSON.stringify(wb.events), soloB);
});

// ---------------------------------------------------------------------------------------------------------------------
// 3a. perception: observeMemo, the per-observer context, the noise memo, the history warm-up
// ---------------------------------------------------------------------------------------------------------------------

function worldAt(play, seed, ticks) {
  const w = createWorld(clonePlay(play), { seed, record: false });
  for (let i = 0; i < ticks && w.phase !== 'dead'; i++) step(w);
  record(w); // what the next step() would do first: the history now ends at world.tick
  return w;
}

const obsKey = (o) => `${o.x},${o.y},${o.vx},${o.vy},${o.age},${o.ticks}`;
const blank = () => ({ x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 });

test('perf: observeMemo returns exactly what observe returns, before and after everything it is keyed on changes', () => {
  const w = worldAt(defaultPlay(), 7, 70);
  const n = w.players.length;
  const q = w.qb.idx;
  const A = blank();
  const B = blank();
  let checked = 0;
  const sweep = (observer, label) => {
    for (let pass = 0; pass < 2; pass++) {
      for (let t = 0; t < n; t++) {
        const want = obsKey(observe(w, observer, t, A));
        assert.equal(obsKey(observeMemo(w, observer, t, B)), want, `${label}: observer ${observer} target ${t} pass ${pass}`);
        checked++;
      }
    }
  };
  sweep(q, 'fresh');
  // the observer moves (range-dependent noise), his reaction time changes (another history slot)
  w.players[q].x += 3.25;
  sweep(q, 'observer moved');
  const d0 = w.players[q].d;
  w.players[q].d = { ...d0, reactionTime: d0.reactionTime + 0.1 };
  assert.notEqual(reactionTicks(w.players[q]), reactionTicks({ d: d0 }));
  sweep(q, 'reaction time changed');
  // the targets move and a new sample is written in the same tick; then time moves on
  for (let t = 11; t < n; t++) w.players[t].x -= 1.5;
  record(w);
  sweep(q, 'history rewritten');
  w.tick += 1;
  record(w);
  sweep(q, 'next tick');
  // another observer in between, then back
  sweep(13, 'defender observes');
  sweep(q, 'back to the quarterback');
  // noise off / another seed on the same history
  w.hist.noise = 0;
  sweep(q, 'noise off');
  w.hist.noise = 1;
  w.hist.seed = (w.hist.seed + 12345) >>> 0;
  sweep(q, 'other noise seed');
  assert.equal(checked, 9 * 2 * n);
});

test('perf: an observation does not depend on what was observed before it (noise memo across buckets, seeds and worlds)', () => {
  const play = defaultPlay();
  // reference: every (observer, target, extra delay) asked once, in order, on a world that was only stepped
  const grid = [];
  for (let o = 0; o < 22; o++) for (let t = 0; t < 22; t++) for (const extra of [undefined, 0, 3, 7.4, -2, NaN]) grid.push([o, t, extra]);
  const ask = (w, order) => {
    const out = new Array(grid.length);
    const O = blank();
    for (const gi of order) {
      const [o, t, extra] = grid[gi];
      out[gi] = obsKey(observe(w, o, t, O, extra));
    }
    return out;
  };
  const inOrder = grid.map((_, i) => i);
  // deterministic shuffle
  const shuffled = inOrder.slice();
  let x = 99991;
  for (let i = shuffled.length - 1; i > 0; i--) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    const j = x % (i + 1);
    const tmp = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = tmp;
  }
  for (const ticks of [0, 1, 14, 15, 16, 44, 45, 46, 100, 149, 151]) {
    const w = worldAt(play, 11, ticks);
    const ref = ask(w, inOrder);
    // the same questions in another order
    assert.deepEqual(ask(w, shuffled), ref, `shuffled order at tick ${ticks}`);
    // ... after the noise memo has been used by a world with another seed (so it is rebuilt from scratch) ...
    const other = worldAt(play, 12, ticks);
    ask(other, inOrder);
    assert.deepEqual(ask(w, inOrder), ref, `after another world at tick ${ticks}`);
    // ... and after the same seed asked about the NEXT buckets (so the memo is ahead of this world)
    const ahead = worldAt(play, 11, ticks + 20);
    ask(ahead, inOrder);
    assert.deepEqual(ask(w, shuffled), ref, `after a later tick of the same seed at tick ${ticks}`);
  }
});

test('perf: a fresh history holds the current picture in every slot (warm-up by copying slot 0)', () => {
  const w = createWorld(defaultPlay(), { seed: 5, record: false });
  const h = initPerception(w);
  const O = blank();
  for (let i = 0; i < w.players.length; i++) {
    const p = w.players[i];
    for (const delay of [1, 2, 17, 60, h.n - 2, h.n - 1, h.n + 50]) {
      observeAt(w, i, delay, O);
      assert.ok(same(O.x, p.x) && same(O.y, p.y) && same(O.vx, p.vx) && same(O.vy, p.vy), `player ${i} delay ${delay}`);
    }
  }
  for (const name of ['px', 'py', 'pvx', 'pvy', 'pflag']) {
    const a = h[name];
    for (let k = h.np; k < a.length; k++) assert.ok(same(a[k], a[k % h.np]), `${name}[${k}]`);
  }
  for (const name of ['bx', 'by', 'bz', 'bvx', 'bvy', 'bvz', 'bstate', 'bcarrier', 'lookX', 'lookY']) {
    const a = h[name];
    assert.equal(a.length, h.n);
    for (let k = 1; k < a.length; k++) assert.ok(same(a[k], a[0]), `${name}[${k}]`);
  }
  assert.ok(same(h.lookX[0], h.lookX[h.n - 1]) && h.bcarrier[h.n - 1] === h.bcarrier[0]);
});

// ---------------------------------------------------------------------------------------------------------------------
// 3b. attributes.derive: template clone + per-roster base-value memo
// ---------------------------------------------------------------------------------------------------------------------

function sameDerived(a, b, label) {
  const ka = Object.keys(a);
  assert.deepEqual(ka, Object.keys(b), `${label}: keys and key order`);
  for (const k of ka) {
    if (typeof a[k] === 'function') {
      assert.equal(typeof b[k], 'function', `${label}: ${k}`);
    } else if (a[k] && typeof a[k] === 'object') {
      assert.deepEqual(a[k], b[k], `${label}: ${k}`);
    } else {
      assert.ok(same(a[k], b[k]), `${label}: ${k} ${a[k]} vs ${b[k]}`);
    }
  }
}

test('perf: derive() gives every player the full key set, and a memoised roster the numbers of a fresh one', () => {
  const play = defaultPlay();
  const everyone = [...play.offense.players, ...play.defense.players];
  const keys0 = Object.keys(derive(everyone[0]));
  for (const s of DERIVED_SPECS) assert.ok(keys0.includes(s.name), `missing ${s.name}`);
  for (const pl of everyone) {
    const d1 = derive(pl); // attrs object possibly seen before (memo hit)
    const d2 = derive({ ...pl, attrs: { ...pl.attrs } }); // a fresh attrs object (memo miss)
    sameDerived(d1, d2, pl.id);
    assert.deepEqual(Object.keys(d1), keys0, `${pl.id}: same keys in the same order as every other player`);
    for (const k of keys0) assert.notEqual(d1[k], undefined, `${pl.id}.${k}`);
    // options and params still apply on top of the memoised base values
    const o = { fatigue: 0.7, varianceMul: { physical: 1.04, reaction: 0.93, skill: 1.02 } };
    sameDerived(derive(pl, undefined, o), derive({ ...pl, attrs: { ...pl.attrs } }, undefined, o), `${pl.id} with options`);
  }
  // players without attrs (all ratings 50) do not disturb each other or the next real player
  sameDerived(derive({}), derive({ attrs: {} }), 'no attrs');
  sameDerived(derive(everyone[3]), derive({ ...everyone[3], attrs: { ...everyone[3].attrs } }), 'after an empty player');
});

test('perf: a rating edited IN PLACE on a memoised attrs object is live on the next derive()', () => {
  const pl = clonePlay(defaultPlay()).offense.players.find((p) => p.pos === 'WR');
  const before = derive(pl);
  derive(pl); // memo certainly warm
  for (const key of ATTR_KEYS) {
    const old = pl.attrs[key];
    pl.attrs[key] = old > 50 ? 5 : 97; // the player editor writes into the same object
    const live = derive(pl);
    sameDerived(live, derive({ ...pl, attrs: { ...pl.attrs } }), `after editing ${key}`);
    pl.attrs[key] = old;
  }
  sameDerived(derive(pl), before, 'restored');
  // at least the obvious ones really moved (the loop above would also pass if nothing depended on anything)
  pl.attrs.spd = 99;
  const fast = derive(pl).maxSpeed;
  pl.attrs.spd = 40;
  assert.ok(derive(pl).maxSpeed < fast - 1);
});

// ---------------------------------------------------------------------------------------------------------------------
// 3c. kinematics: the written-out helpers in stepPlayer / timeToReach against the exported capability functions
// ---------------------------------------------------------------------------------------------------------------------

function loneRunner(pos) {
  const w = createWorld(defaultPlay(), { seed: 3, record: false });
  const p = w.players.find((pl) => pl.pos === pos);
  p.x = 50;
  p.y = 26;
  p.vx = 0;
  p.vy = 0;
  p.speed = 0;
  p.heading = 0;
  p.state = 'run';
  p.engagedWith = -1;
  p.stun = 0;
  // one man, no ball, presnap phase: integrate() is stepPlayer + the sideline clamp, nothing else
  return { p, world: { players: [p], P: w.P, ball: null, phase: 'presnap' } };
}

test('perf: a straight sprint gains exactly accelAtSpeed(p, v) * DT per tick (forward acceleration written out)', () => {
  for (const pos of ['WR', 'OL', 'QB']) {
    const { p, world } = loneRunner(pos);
    setIntent(p, 110, 26, p.d.maxSpeed, 'run');
    let moved = 0;
    for (let i = 0; i < 240; i++) {
      const v = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
      let want = v + accelAtSpeed(p, v) * DT;
      if (want > p.d.maxSpeed) want = p.d.maxSpeed;
      integrate(world);
      assert.ok(same(p.speed, want), `${pos} tick ${i}: ${p.speed} vs ${want}`);
      if (p.speed > v) moved++;
    }
    assert.ok(moved > 60 && p.speed > 0.97 * p.d.maxSpeed, `${pos} reached ${p.speed} of ${p.d.maxSpeed}`);
  }
});

test('perf: timeToReach equals the plain integration of accelAtSpeed, bit for bit', () => {
  const { p } = loneRunner('WR');
  const ref = (fromSpeed, distance, capSpeed) => {
    if (!(distance > 0)) return 0;
    let vm = p.d.maxSpeed;
    if (capSpeed > 0 && capSpeed < vm) vm = capSpeed;
    let v = fromSpeed < 0 ? 0 : fromSpeed > vm ? vm : fromSpeed;
    const h = 1 / 30;
    let x = 0;
    let t = 0;
    for (let i = 0; i < 240; i++) {
      const a = accelAtSpeed(p, v);
      let v2 = v + a * h;
      if (v2 > vm) v2 = vm;
      const stepLen = 0.5 * (v + v2) * h;
      if (stepLen > 0 && x + stepLen >= distance) return t + (h * (distance - x)) / stepLen;
      x += stepLen;
      t += h;
      v = v2;
      if (vm - v < 1e-3 * vm) break;
    }
    if (!(v > 0)) return Infinity;
    return t + (distance - x) / v;
  };
  let n = 0;
  for (const v0 of [0, 0.4, 2.5, 6, 9.2, 30, -1]) {
    for (const dist of [0, 0.01, 0.7, 3, 11.5, 40, 95]) {
      for (const cap of [undefined, 0, 4, 100]) {
        const got = timeToReach(p, v0, dist, cap);
        assert.ok(same(got, ref(v0, dist, cap)), `v0 ${v0} dist ${dist} cap ${cap}: ${got}`);
        n++;
      }
    }
  }
  assert.equal(n, 196);
  assert.ok(timeToReach(p, 0, 20) > timeToReach(p, 8, 20));
});

test('perf: a man standing still keeps the signed-zero velocity 0 * cos / 0 * sin gave him, at every heading', () => {
  const { p, world } = loneRunner('WR');
  const headings = [0, -0, 0.3, -0.3, Math.PI / 2, -Math.PI / 2, Math.PI / 2 + 1e-15, -Math.PI / 2 - 1e-15, 2, -2, 3.1, -3.1, Math.PI, -Math.PI];
  for (const hd of headings) {
    p.heading = hd;
    p.vx = 0;
    p.vy = 0;
    p.speed = 0;
    p.x = 50;
    p.y = 26;
    setIntent(p, 50, 26, 0, 'stand');
    integrate(world);
    assert.ok(same(p.vx, 0 * Math.cos(hd)), `heading ${hd}: vx ${Object.is(p.vx, -0) ? '-0' : p.vx}`);
    assert.ok(same(p.vy, 0 * Math.sin(hd)), `heading ${hd}: vy ${Object.is(p.vy, -0) ? '-0' : p.vy}`);
    assert.ok(same(p.speed, 0) && p.x === 50 && p.y === 26);
  }
});

test('perf: turning - the body turns maxTurnRate * DT per tick, a runner bends at lateralGripAt(p, v) / v', () => {
  // standing, asked to face straight behind him: heading moves one full turn step (turnTo written out)
  const a = loneRunner('WR');
  setIntent(a.p, 50, 26, 0, 'stand', 20, 26.0001);
  integrate(a.world);
  assert.ok(same(a.p.heading, a.p.d.maxTurnRate * DT), `${a.p.heading} vs ${a.p.d.maxTurnRate * DT}`);
  // and it arrives exactly on the asked direction, wrapped into (-PI, PI]
  for (let i = 0; i < 200; i++) integrate(a.world);
  assert.ok(same(a.p.heading, Math.atan2(26.0001 - a.p.y, 20 - a.p.x)));

  // running at 60% speed (inside the plant-grip band), target 0.04 rad off his line: grip limits the bend
  const b = loneRunner('WR');
  const v = 0.6 * b.p.d.maxSpeed;
  b.p.vx = v;
  b.p.speed = v;
  const grip = lateralGripAt(b.p, v);
  assert.ok(grip > b.p.d.lateralAccel && grip < 2.5 * b.p.d.lateralAccel, '60% speed sits in the interpolated band');
  const bend = (grip / v) * DT;
  assert.ok(v * b.p.d.maxTurnRate > grip && bend < 0.04, 'the grip, not the turn rate or the target, limits this step');
  setIntent(b.p, 50 + 30 * Math.cos(0.04), 26 + 30 * Math.sin(0.04), v, 'run');
  integrate(b.world);
  const got = Math.atan2(b.p.vy, b.p.vx);
  assert.ok(Math.abs(got - bend) < 1e-12, `bent ${got}, grip allows ${bend}`);
});
