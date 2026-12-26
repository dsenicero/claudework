// Integrity rule 8: defensive intelligence depends on observable information and reaction time - nothing else.
//   1. Two offenses that are IDENTICAL until some tick and then diverge (different future waypoints) must produce
//      byte-identical defenders until that tick plus the quickest defender's reaction time. Synthetic and real plays.
//   2. Spies on the offense's private data (routes, receiver brains, the quarterback's chosen target, the throw's aim
//      point, ground-truth telemetry) prove that coverage code never touches them.
//   3. Determinism: no hidden state between worlds, only world.rng.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeZone } from '../../src/defense/zones.js';
import { reactionTicks } from '../../src/sim/perception.js';
import { createWorld, step, runPlay } from '../../src/sim/engine.js';
import { buildPlay } from '../../src/offense/playbuilder.js';
import { buildWorld, tick, P, LOS, BALL_Y, man } from './helpers.js';

const zone = (id) => makeZone(id, { ballY: BALL_Y, losX: LOS });
const mt = (rule, dx, dy, zoneId, extra) => ({ type: 'match', rule, side: 'L', landmark: { dx, dy }, zone: zoneId, call: 'base', ...(extra ?? {}) });

const kin = (p) => [p.x, p.y, p.vx, p.vy, p.heading, p.speed];
const full = (p) => [p.x, p.y, p.vx, p.vy, p.heading, p.speed, p.state, p.intent.tx, p.intent.ty, p.intent.speed, p.intent.mode, p.intent.arrive, p.assignment && p.assignment.mode];

// Everything a defender could legitimately see of the offense: bodies, the quarterback's eyes and windup, the ball.
function offenseKey(w) {
  const out = [];
  for (let i = 0; i < 11; i++) out.push(kin(w.players[i]));
  out.push([w.qb.lookX, w.qb.lookY]);
  out.push(w.players.slice(0, 11).map((p) => p.state === 'qb_windup'));
  out.push([w.ball.x, w.ball.y, w.ball.z, w.ball.vx, w.ball.vy, w.ball.vz, w.ball.state, w.ball.carrier]);
  return JSON.stringify(out);
}

function defenseKey(w) {
  const out = [];
  for (let i = 11; i < 22; i++) out.push(full(w.players[i]));
  return JSON.stringify(out);
}

const covEvents = (w) => JSON.stringify(w.events.filter((e) => ['recognition', 'false_step', 'handoff_pass_off', 'blown_assignment', 'break_on_ball'].includes(e.type)));

// Step two worlds side by side. Returns { div: first snapshot index at which the offenses differ (or -1),
// defDiv: first snapshot index at which the defenses differ (or -1), n }.
function sideBySide(a, b, advance, maxTicks, onSame) {
  let div = -1;
  let defDiv = -1;
  let n = 0;
  while (n < maxTicks) {
    advance(a);
    advance(b);
    n++;
    if (div < 0 && offenseKey(a) !== offenseKey(b)) div = n;
    if (defDiv < 0 && defenseKey(a) !== defenseKey(b)) defDiv = n;
    if (defDiv < 0 && onSame) onSame(a, b, n);
    if (div >= 0 && defDiv >= 0) break;
  }
  return { div, defDiv, n };
}

function minReaction(w) {
  let k = Infinity;
  for (let i = 11; i < 22; i++) k = Math.min(k, reactionTicks(w.players[i]));
  return k;
}

function synthetic(xPath, hPath, seed, params) {
  return buildWorld({
    seed, params: params ?? {},
    receivers: [
      { id: 'X', x: LOS, y: BALL_Y + 18, onLine: true, rating: 80, path: xPath },
      { id: 'H', x: LOS - 1, y: BALL_Y + 9, rating: 80, path: hPath },
      { id: 'Z', x: LOS, y: BALL_Y - 18, onLine: true, rating: 80, path: [{ x: LOS + 12, y: BALL_Y - 18 }, { x: LOS + 13, y: BALL_Y + 20 }] },
    ],
    defenders: [
      { id: 'CB1', x: LOS + 7, y: BALL_Y + 18, rating: 80, attrs: { rea: 99, dis: 20 }, assignment: man('X', 'off', 'outside', 7) },
      { id: 'NB', pos: 'NB', x: LOS + 5, y: BALL_Y + 8, rating: 78, attrs: { rea: 60, dis: 20 }, assignment: man('H', 'press', 'inside', 1) },
      { id: 'CB2', x: LOS + 7, y: BALL_Y - 18, rating: 78, assignment: zone('deep_third_R') },
      { id: 'FS', pos: 'S', x: LOS + 13, y: BALL_Y, rating: 78, assignment: zone('deep_third_M') },
      { id: 'SAM', pos: 'ILB', x: LOS + 4.5, y: BALL_Y - 4.5, rating: 75, assignment: zone('hook_R') },
      { id: 'WILL', pos: 'ILB', x: LOS + 4.5, y: BALL_Y + 4.5, rating: 75, assignment: zone('curl_flat_L') },
      { id: 'SS', pos: 'S', x: LOS + 9, y: BALL_Y + 3, rating: 78, assignment: zone('robber') },
      { id: 'QS', pos: 'S', x: LOS + 11, y: BALL_Y + 11, rating: 78, attrs: { rea: 85 }, assignment: mt('q_safety', 13, 6.67, 'deep_quarter_2') },
      { id: 'QC', x: LOS + 8, y: BALL_Y + 21, rating: 78, assignment: mt('q_corner', 13, 17.67, 'deep_quarter_1', { technique: 'MOD' }) },
      { id: 'SPY', pos: 'ILB', x: LOS + 5, y: BALL_Y, rating: 75, assignment: { type: 'spy', targetId: 'QB', depth: 5 } },
      // (deep enough that the receiver does not run into him: body contact is a physical event, not information)
      { id: 'DBL', pos: 'S', x: LOS + 24, y: BALL_Y + 14, rating: 78, assignment: { type: 'double', targetId: 'X', role: 'over' } },
    ],
  });
}

test('synthetic: routes identical for the first second -> every defender is byte-identical for that second plus his reaction time', () => {
  // X: go vs. 12-yard out. H: seam vs. dig at 10. Same first leg, different future.
  const goX = [{ x: LOS + 12, y: BALL_Y + 18 }, { x: LOS + 70, y: BALL_Y + 18 }];
  const outX = [{ x: LOS + 12, y: BALL_Y + 18 }, { x: LOS + 12.5, y: BALL_Y + 40 }];
  const seamH = [{ x: LOS + 10, y: BALL_Y + 9 }, { x: LOS + 70, y: BALL_Y + 9 }];
  const digH = [{ x: LOS + 10, y: BALL_Y + 9 }, { x: LOS + 10.5, y: BALL_Y - 30 }];
  for (const seed of [1, 2, 3]) {
    for (const params of [{}, { perceptionNoise: 0, zoneBreakAggression: 1 }, { mentalErrorScale: 3, defCommErrorRate: 3, recognitionDelayScale: 0.3 }]) {
      const a = synthetic(goX, seamH, seed, params);
      const b = synthetic(outX, digH, seed, params);
      const kmin = minReaction(a);
      const r = sideBySide(a, b, (w) => tick(w), 400, (wa, wb) => {
        assert.equal(covEvents(wa), covEvents(wb), 'same coverage events while the defenses are identical');
        assert.equal(wa.rng.s, wb.rng.s, 'same random stream');
      });
      assert.ok(r.div >= 60, `the two offenses are identical for the first second (diverge at tick ${r.div})`);
      assert.ok(r.defDiv >= r.div + kmin, `seed ${seed}: offense diverges at ${r.div}, defense at ${r.defDiv}: not before the quickest reaction time (${kmin} ticks)`);
      assert.ok(r.defDiv > 0 && r.defDiv <= r.div + kmin + 20, `and the defense does react once it can see it (${r.defDiv - r.div} ticks later)`);
    }
  }
});

test('synthetic: each defender diverges no sooner than HIS OWN reaction time after the routes diverge', () => {
  const a = synthetic([{ x: LOS + 12, y: BALL_Y + 18 }, { x: LOS + 70, y: BALL_Y + 18 }], [{ x: LOS + 10, y: BALL_Y + 9 }, { x: LOS + 70, y: BALL_Y + 9 }], 5, { perceptionNoise: 0 });
  const b = synthetic([{ x: LOS + 12, y: BALL_Y + 18 }, { x: LOS + 12.5, y: BALL_Y + 40 }], [{ x: LOS + 10, y: BALL_Y + 9 }, { x: LOS + 10.5, y: BALL_Y - 30 }], 5, { perceptionNoise: 0 });
  let div = -1;
  const first = {};
  for (let n = 1; n <= 300; n++) {
    tick(a);
    tick(b);
    if (div < 0 && offenseKey(a) !== offenseKey(b)) div = n;
    for (let i = 11; i < 22; i++) {
      const id = a.players[i].id;
      if (first[id] === undefined && JSON.stringify(full(a.players[i])) !== JSON.stringify(full(b.players[i]))) first[id] = n;
    }
  }
  assert.ok(div > 60);
  let reacted = 0;
  for (let i = 11; i < 22; i++) {
    const p = a.players[i];
    if (first[p.id] === undefined) continue;
    reacted++;
    // a defender can also be moved by a team mate's call or body: so only the lower bound is individual
    assert.ok(first[p.id] >= div + minReaction(a), `${p.id} changed at ${first[p.id]}, routes at ${div}`);
    if (p.id === 'CB1' || p.id === 'NB') assert.ok(first[p.id] >= div + reactionTicks(p), `${p.id} (man): ${first[p.id] - div} ticks after the break, reaction ${reactionTicks(p)} ticks`);
  }
  assert.ok(reacted >= 4, `${reacted} defenders reacted to the different routes`);
  assert.ok(first.NB - reactionTicks(P(a, 'NB')) >= first.CB1 - reactionTicks(P(a, 'CB1')) - 30);
  assert.ok(reactionTicks(P(a, 'NB')) > reactionTicks(P(a, 'CB1')) + 3, 'the test compares a quick and a slow reactor');
});

// ---- real plays

function variantOf(play, recvId, mutate) {
  const copy = JSON.parse(JSON.stringify(play));
  const r = copy.offense.players.find((p) => p.id === recvId);
  mutate(r.route);
  return copy;
}

function realPair(coverageId, seed) {
  const play = buildPlay({ formationId: 'gun_trips_r', personnel: '11', conceptId: 'four_verticals', defense: { personnel: 'nickel', frontId: 'over', coverageId }, seed });
  // every receiver keeps his first waypoint (the 11-12 yd stem) and gets a different future: the vertical becomes a
  // flat in- or out-breaker from the top of that stem
  const ids = play.offense.players.filter((p) => p.route && p.route.points && p.route.points.length > 0 && p.pos !== 'RB').map((p) => p.id);
  let other = JSON.parse(JSON.stringify(play));
  for (const id of ids) {
    other = variantOf(other, id, (route) => {
      const stem = route.points[0];
      route.points = [{ ...stem }, { ...stem, dx: stem.dx + 1, dy: stem.dy + (id === 'X' ? -25 : 25), cut: 'sharp' }];
    });
  }
  return { play, other };
}

const REAL_COVERAGES = ['cover0', 'cover1', 'cover1_robber', 'cover2', 'cover2_man', 'tampa2', 'cover3', 'cover4_drop', 'quarters_match', 'cover6'];

test('real plays: swapping the route objects for different FUTURE waypoints changes no defender until something observable differs (+ reaction time)', () => {
  // The quarterback knows the routes, so his EYES (public) differ slightly before any receiver deviates: that is
  // information a defender may use - one reaction time later, not sooner.
  let checked = 0;
  for (const coverageId of REAL_COVERAGES) {
    const { play, other } = realPair(coverageId, 17);
    assert.notEqual(JSON.stringify(play.offense.players.map((p) => p.route)), JSON.stringify(other.offense.players.map((p) => p.route)), 'the route data really differs');
    assert.equal(JSON.stringify(play.defense), JSON.stringify(other.defense), 'the defense was built from the alignment only');
    const a = createWorld(play, { seed: 17, record: false });
    const b = createWorld(other, { seed: 17, record: false });
    assert.equal(defenseKey(a), defenseKey(b), `${coverageId}: identical before the first tick`);
    const kmin = minReaction(a);
    const r = sideBySide(a, b, step, 420, (wa, wb) => {
      assert.equal(covEvents(wa), covEvents(wb), `${coverageId}: same coverage events while the defenses are identical`);
    });
    assert.ok(r.div > 0, `${coverageId}: the offenses do differ eventually`);
    assert.ok(r.defDiv < 0 || r.defDiv >= r.div + kmin, `${coverageId}: something observable differs at tick ${r.div}, a defender changed at ${r.defDiv} (quickest reaction ${kmin} ticks)`);
    checked++;
  }
  assert.equal(checked, REAL_COVERAGES.length);
});

test('real plays: man defenders (eyes on their receiver, not the quarterback) are byte-identical for the whole shared stem - over a second - plus reaction time', () => {
  let compared = 0;
  for (const coverageId of ['cover0', 'cover1', 'cover1_robber', 'cover2_man']) {
    const { play, other } = realPair(coverageId, 23);
    const a = createWorld(play, { seed: 23, record: false });
    const b = createWorld(other, { seed: 23, record: false });
    const mans = [];
    for (let i = 11; i < 22; i++) if (a.players[i].assignment.type === 'man' && a.players[i].assignment.targetId !== 'RB') mans.push(i);
    assert.ok(mans.length >= 3, `${coverageId}: man defenders on the field`);
    // observable to them: the bodies of the receivers (the quarterback's eyes and drop differ earlier - they are not looking)
    const bodies = (w) => JSON.stringify(w.eligible.map((k) => kin(w.players[k])));
    let div = -1;
    const first = new Map();
    for (let n = 1; n <= 300 && a.ball.state !== 'air' && b.ball.state !== 'air' && a.phase !== 'dead' && b.phase !== 'dead'; n++) {
      step(a);
      step(b);
      if (div < 0 && bodies(a) !== bodies(b)) div = a.tick;
      for (const i of mans) if (!first.has(i) && JSON.stringify(full(a.players[i])) !== JSON.stringify(full(b.players[i]))) first.set(i, a.tick);
    }
    assert.ok(div - a.snapTick >= 55, `${coverageId}: the receivers run the same stem for ${div - a.snapTick} ticks`);
    for (const i of mans) {
      const p = a.players[i];
      const at = first.has(i) ? first.get(i) : Infinity;
      assert.ok(at >= div + reactionTicks(p), `${coverageId} ${p.id}: receivers deviate at tick ${div}, he changed at ${at} (reaction ${reactionTicks(p)} ticks)`);
      assert.ok(at - a.snapTick >= 60 + reactionTicks(p), `${coverageId} ${p.id}: identical for the first second plus his reaction time`);
      compared++;
    }
  }
  assert.ok(compared >= 12, `${compared} man defenders compared`);
});

// ---- spies on private data

function spyOn(world, log) {
  const note = (what) => {
    const stack = new Error().stack || '';
    if (/coverageBrain\.js|matchRules\.js/.test(stack)) log.push(`${what}\n${stack.split('\n').slice(1, 6).join('\n')}`);
  };
  const guard = (obj, key, what) => {
    let value = obj[key];
    Object.defineProperty(obj, key, {
      configurable: true, enumerable: true,
      get() { note(what); return value; },
      set(v) { value = v; },
    });
  };
  for (let i = 0; i < 11; i++) {
    const p = world.players[i];
    guard(p, 'route', `${p.id}.route`);
    guard(p, 'brain', `${p.id}.brain`);
    guard(p, 'role', `${p.id}.role`);
    guard(p, 'd', `${p.id}.d (opponent's derived numbers)`);
  }
  guard(world.qb, 'targetIdx', 'world.qb.targetIdx');
  guard(world.qb, 'readIdx', 'world.qb.readIdx');
  guard(world.stats, 'targetIdx', 'world.stats.targetIdx');
  guard(world.play, 'offense', 'world.play.offense');
  // the throw object appears at the release: guard its private fields then
  let thr = world.ball.throw;
  const wrap = (t) => {
    if (!t || t.__spied) return t;
    for (const k of ['targetIdx', 'aimX', 'aimY', 'aimZ', 'intendedX', 'intendedY', 'eta', 'type']) if (k in t) guard(t, k, `ball.throw.${k}`);
    Object.defineProperty(t, '__spied', { value: true, enumerable: false });
    return t;
  };
  Object.defineProperty(world.ball, 'throw', { configurable: true, enumerable: true, get() { return thr; }, set(v) { thr = wrap(v); } });
  // ground-truth telemetry may be WRITTEN by the coverage brain (it owns it) but never read back
  for (const key of ['separation', 'nearestDefenderIdx', 'windowScore', 'laneBlocked']) {
    const arr = world.metrics[key];
    world.metrics[key] = new Proxy(arr, { get(t, k) { if (typeof k === 'string' && /^\d+$/.test(k)) note(`metrics.${key}[${k}] read`); return t[k]; } });
  }
}

test('real plays: coverage code never reads routes, receiver brains, the QB\'s target, the aim point or ground-truth telemetry', () => {
  let ticks = 0;
  for (const coverageId of ['cover0', 'cover1', 'cover1_robber', 'cover2', 'cover2_man', 'tampa2', 'cover3', 'cover3_buzz', 'cover4_drop', 'quarters_match', 'cover6', 'zone_blitz']) {
    for (const [concept, seed] of [['dagger', 4], ['mesh', 6]]) {
      let play;
      try { play = buildPlay({ formationId: 'gun_trips_r', personnel: '11', conceptId: concept, defense: { personnel: 'nickel', frontId: 'over', coverageId }, seed }); } catch { continue; }
      const clean = runPlay(play, { seed, record: 'light' });
      const w = createWorld(play, { seed, record: false });
      const log = [];
      spyOn(w, log);
      let guardN = 0;
      while (w.phase !== 'dead' && guardN++ < 1200) { step(w); ticks++; }
      assert.deepEqual(log.slice(0, 3), [], `${coverageId} / ${concept}: coverage code touched private offensive data`);
      // the spies did not change the play
      assert.equal(JSON.stringify(w.events), JSON.stringify(clean.events), `${coverageId} / ${concept}: same play with the spies in place`);
    }
  }
  assert.ok(ticks > 3000);
});

test('synthetic: poisoned private fields do not disturb the ball-in-the-air logic either', () => {
  const build = () => synthetic([{ x: LOS + 70, y: BALL_Y + 18 }], [{ x: LOS + 70, y: BALL_Y + 9 }], 3, {});
  const throwAt = (w, poisoned) => {
    for (let i = 0; i < 100; i++) tick(w);
    const b = w.ball;
    b.state = 'air'; b.carrier = -1; b.z = 2; b.vx = 20; b.vy = 4; b.vz = 6;
    const t = { tick: w.tick, fromX: b.x, fromY: b.y, fromZ: 2, type: 'bullet', eta: 1, tipped: false, passerIdx: 0, tried: [] };
    if (poisoned) for (const k of ['targetIdx', 'aimX', 'aimY', 'intendedX', 'intendedY']) Object.defineProperty(t, k, { get() { throw new Error(`coverage read ball.throw.${k}`); } });
    else Object.assign(t, { targetIdx: 6, aimX: 60, aimY: 30, intendedX: 60, intendedY: 30 });
    b.throw = t;
    w.phase = 'ball_in_air';
    const fly = (wd) => { const bb = wd.ball; if (bb.state !== 'air') return; bb.x += bb.vx / 60; bb.y += bb.vy / 60; bb.z += bb.vz / 60; bb.vz -= wd.P.gravity / 60; if (bb.z <= 0) bb.state = 'dead'; };
    for (let i = 0; i < 80; i++) tick(w, fly);
    return defenseKey(w) + covEvents(w);
  };
  const a = throwAt(build(), false);
  const b = throwAt(build(), true);
  assert.equal(a, b);
  assert.match(a, /break_on_ball/);
});

// ---- determinism and module hygiene

test('determinism: same seed -> identical defenders; two interleaved worlds do not share state; a different seed changes only seeded errors', () => {
  const paths = [[{ x: LOS + 12, y: BALL_Y + 18 }, { x: LOS + 12.5, y: BALL_Y + 40 }], [{ x: LOS + 10, y: BALL_Y + 9 }, { x: LOS + 10.5, y: BALL_Y - 30 }]];
  const P1 = { mentalErrorScale: 2, defCommErrorRate: 2 };
  const solo = synthetic(paths[0], paths[1], 9, P1);
  const trace = [];
  for (let i = 0; i < 260; i++) { tick(solo); trace.push(defenseKey(solo)); }
  const a = synthetic(paths[0], paths[1], 9, P1);
  const other = synthetic(paths[1], paths[0], 4, {});
  for (let i = 0; i < 260; i++) {
    tick(a);
    tick(other);
    tick(other);
    assert.equal(defenseKey(a), trace[i], `tick ${i}: interleaving another world changed nothing`);
  }
  assert.equal(JSON.stringify(a.events), JSON.stringify(solo.events));
  assert.equal(a.rng.s, solo.rng.s);
  assert.doesNotThrow(() => JSON.stringify(a.players.map((p) => p.brain)), 'brain scratch is plain JSON');
  const brains = JSON.parse(JSON.stringify(a.players.slice(11).map((p) => p.brain)));
  assert.deepEqual(brains, a.players.slice(11).map((p) => p.brain), 'and round-trips');
});

test('source hygiene: no clock, no Math.random, no forbidden reads, named exports only, acyclic imports', () => {
  const allowed = {
    'coverageBrain.js': ['../core/constants.js', '../core/rng.js', '../defense/coverages.js', '../defense/zones.js', './kinematics.js', './perception.js', './events.js', './ball.js', './matchRules.js'],
    'matchRules.js': ['../core/constants.js', '../core/rng.js', './perception.js', './events.js', '../defense/coverages.js', '../defense/numbering.js'],
  };
  for (const file of Object.keys(allowed)) {
    const src = readFileSync(new URL(`../../src/sim/${file}`, import.meta.url), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([^:'"`])\/\/.*$/gm, '$1');
    assert.ok(!/BASELINE STUB/.test(src), `${file}: stub header removed`);
    for (const bad of [/Math\.random/, /Date\.now|new Date|performance\./, /\.route\b/, /routeRunner/, /qb\.targetIdx/, /stats\.targetIdx/, /throw\.(targetIdx|aimX|aimY|intendedX|intendedY)/, /\bth\.(targetIdx|aimX|aimY|intendedX|intendedY)/, /export\s+default/, /export\s+\*/, /import\s+\*/, /\bimport\(/, /\bawait\b/, /coverageId/, /\.brain\.rr\b/]) {
      assert.ok(!bad.test(code), `${file} must not contain ${bad}`);
    }
    const imports = [...code.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    for (const imp of imports) assert.ok(allowed[file].includes(imp), `${file} imports ${imp}`);
    // telemetry is written, never read back
    assert.ok(!/=\s*[^=;\n]*metrics\.(separation|nearestDefenderIdx)\[/.test(code.replace(/m\.(separation|nearestDefenderIdx)\[idx\]\s*=/g, '')), `${file} reads ground-truth telemetry`);
  }
});
