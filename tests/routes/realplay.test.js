// The route runner inside the real engine: the default play (and every concept) run with createWorld / step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DT, OFFENSE_COUNT } from '../../src/core/constants.js';
import { createWorld, step } from '../../src/sim/engine.js';
import { defaultPlay, buildPlay } from '../../src/offense/playbuilder.js';
import { CONCEPT_IDS } from '../../src/offense/concepts.js';
import { applyMotion } from '../../src/offense/motion.js';
import { PRESNAP_SET_TICKS } from '../../src/sim/world.js';
import {
  isReleased, routeWaypoints, routeProgress, routeBreaks, expectedRouteDuration, projectRoutePosition, timeToBreak,
  nextBreakInfo, CHECK_RELEASE_MIN_SEC,
} from '../../src/sim/routeRunner.js';

function run(play, seed, each) {
  const w = createWorld(play, { seed, record: false });
  let guard = 0;
  while (w.phase !== 'dead' && guard++ < 1500) {
    step(w);
    if (each) each(w);
  }
  return w;
}

function sinceSnap(w) {
  return (w.tick - w.snapTick) * DT;
}

test('default play: every route runner has a plan, blockers have none, and the brain state is plain JSON', () => {
  const w = createWorld(defaultPlay(), { seed: 1, record: false });
  let runners = 0;
  for (let i = 0; i < OFFENSE_COUNT; i++) {
    const p = w.players[i];
    if (p.role === 'route' || p.role === 'check_release') {
      runners++;
      const wps = routeWaypoints(w, i);
      assert.ok(Array.isArray(wps) && wps.length === p.route.points.length, `${p.id} has waypoints`);
      for (const wp of wps) {
        assert.ok(Number.isFinite(wp.x) && Number.isFinite(wp.y) && Number.isFinite(wp.vCut) && wp.vCut >= 0);
        assert.ok(wp.vCut <= p.d.maxSpeed + 1e-9);
      }
      assert.equal(routeProgress(w, i).released, false);
      assert.ok(expectedRouteDuration(p, p.route, w.losX) > 0);
    } else {
      assert.equal(p.brain.rr, undefined, `${p.id} (${p.role}) has no route state`);
      assert.equal(routeWaypoints(w, i), null);
      assert.equal(isReleased(p), false);
    }
  }
  assert.equal(runners, 5);
  for (let k = 0; k < 150; k++) step(w);
  for (let i = 0; i < OFFENSE_COUNT; i++) {
    const rr = w.players[i].brain.rr;
    if (rr) assert.deepEqual(JSON.parse(JSON.stringify(rr)), rr);
  }
});

test('default play: breaks are logged with their numbers, where they are drawn, and the dig loses real speed', () => {
  const w = run(defaultPlay(), 3);
  const breaks = w.events.filter((e) => e.type === 'route_break');
  assert.ok(breaks.length >= 2, `${breaks.length} route_break events`);
  for (const e of breaks) {
    assert.equal(typeof e.actor, 'string');
    const d = e.data;
    for (const k of ['angle', 'speedIn', 'speedOut', 'depth', 'leg', 'angleDeg']) assert.ok(Number.isFinite(d[k]), `${k} on ${e.actor}`);
    assert.ok(['sharp', 'round', 'speed'].includes(d.cut));
    assert.ok(d.speedOut <= d.speedIn + 0.6, `${e.actor}: no speed gained in a break (${d.speedIn} -> ${d.speedOut})`);
    assert.ok(e.text.length > 10);
  }
  const dig = breaks.find((e) => e.actor === 'Z');
  if (dig) {
    // (the play may end before the dig breaks on some seeds; seed 3 does not)
    assert.ok(Math.abs(dig.data.angleDeg - 90) <= 3);
    assert.ok(Math.abs(dig.data.depth - 15) < 0.6, `dig breaks at ${dig.data.depth} yd`);
    assert.ok(dig.data.speedOut < 0.7 * dig.data.speedIn, 'a sharp 90 costs speed');
    const z = w.players[w.byId.Z];
    const b = routeBreaks(w, z.idx)[0];
    assert.ok(Math.hypot(b.x - (z.homeX + 15.5), b.y - z.homeY) < 1.0, 'the telemetry record sits on the drawn break point');
    assert.ok(b.tick > w.snapTick && b.minSpeed <= b.speedOut + 1e-9);
  } else {
    assert.fail('seed 3 should reach the dig break');
  }
});

test('integrity rule 7 on the real play: the check-release back protects first; a blocking back never leaves', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const play = defaultPlay();
    const rbCfg = play.offense.players.find((p) => p.id === 'RB');
    assert.equal(rbCfg.role, 'check_release');
    const need = Math.max(CHECK_RELEASE_MIN_SEC, rbCfg.route.releaseDelay);
    let firstReleased = -1;
    const w = run(play, seed, (world) => {
      const rb = world.players[world.byId.RB];
      if (firstReleased < 0 && isReleased(rb)) firstReleased = sinceSnap(world);
      if (!isReleased(rb) && world.phase === 'live') {
        assert.notEqual(rb.state, 'route');
        assert.notEqual(rb.state, 'break');
      }
    });
    if (firstReleased >= 0) assert.ok(firstReleased >= need - 1e-9, `seed ${seed}: released at ${firstReleased.toFixed(2)} s (check ${need} s)`);
    assert.ok(w.tick > 0);
  }
  for (const seed of [1, 2, 3]) {
    const play = defaultPlay();
    const rbCfg = play.offense.players.find((p) => p.id === 'RB');
    rbCfg.role = 'block'; // he keeps his route in the document, but his job is protection
    const w = run(play, seed, (world) => {
      const rb = world.players[world.byId.RB];
      assert.equal(isReleased(rb), false);
      assert.equal(rb.brain.rr, undefined);
    });
    assert.equal(w.events.filter((e) => e.type === 'route_break' && e.actor === 'RB').length, 0);
  }
});

test('integrity rule 1 on the real roster: a deeper dig is expected (and measured) to take longer', () => {
  const durations = [];
  const measured = [];
  for (const depth of [8, 12, 16]) {
    const play = defaultPlay();
    const zCfg = play.offense.players.find((p) => p.id === 'Z');
    const pts = zCfg.route.points;
    const base = pts[0].dx;
    zCfg.route = { ...zCfg.route, points: pts.map((q) => ({ ...q, dx: q.dx - base + depth })) };
    const w = createWorld(play, { seed: 2, record: false });
    const z = w.players[w.byId.Z];
    const detail = {};
    durations.push(expectedRouteDuration(z, z.route, w.losX, detail));
    assert.ok(detail.toFirstBreak > 0 && detail.toFirstBreak < detail.total);
    let guard = 0;
    while (w.phase !== 'dead' && routeBreaks(w, z.idx).length === 0 && guard++ < 600) step(w);
    const b = routeBreaks(w, z.idx)[0];
    measured.push(b ? (b.tick - w.snapTick) * DT : NaN);
    if (b) assert.ok(Math.abs(measured[measured.length - 1] - detail.toFirstBreak) < 0.45, `plan ${detail.toFirstBreak.toFixed(2)} s vs run ${measured[measured.length - 1].toFixed(2)} s at ${depth} yd`);
  }
  assert.ok(durations[0] < durations[1] && durations[1] < durations[2], `expected ${durations.map((d) => d.toFixed(2))}`);
  const got = measured.filter((m) => Number.isFinite(m));
  for (let i = 1; i < got.length; i++) assert.ok(got[i] > got[i - 1] + 0.2, `measured ${got.map((d) => d.toFixed(2))}`);
  assert.ok(got.length >= 2);
});

test('planning helpers on the live play: finite, consistent, and the projection tracks the receiver', () => {
  const w = createWorld(defaultPlay(), { seed: 4, record: false });
  const z = w.players[w.byId.Z];
  const out = {};
  let checked = 0;
  let worst = 0;
  const pending = [];
  let guard = 0;
  while (w.phase === 'presnap' || (w.phase === 'live' && guard < 130)) {
    step(w);
    guard++;
    if (w.phase !== 'live') continue;
    for (let k = pending.length - 1; k >= 0; k--) {
      if (pending[k].tick === w.tick) {
        const err = Math.hypot(z.x - pending[k].x, z.y - pending[k].y);
        if (err > worst) worst = err;
        checked++;
        pending.splice(k, 1);
      }
    }
    if (isReleased(z) && z.brain.rr.phase === 'stem' && z.brain.rr.i === 0 && guard % 6 === 0) {
      projectRoutePosition(w, z.idx, 0.5, out);
      assert.ok(Number.isFinite(out.x) && Number.isFinite(out.y));
      if (timeToBreak(w, z.idx) > 0.6) pending.push({ tick: w.tick + 30, x: out.x, y: out.y });
      const nb = nextBreakInfo(w, z.idx, {});
      assert.ok(nb && nb.eta > 0 && Number.isFinite(nb.dist) && nb.cut === 'sharp');
      assert.ok(Math.abs(nb.eta - timeToBreak(w, z.idx)) < 1e-9);
    }
  }
  assert.ok(checked >= 3, `${checked} projections checked`);
  assert.ok(worst < 1.5, `projection error over 0.5 s on the stem: ${worst.toFixed(2)} yd`);
});

test('determinism: the same play and seed give identical route state and events; a different seed still runs', () => {
  const snap = (w) => JSON.stringify({
    rr: w.players.slice(0, OFFENSE_COUNT).map((p) => p.brain.rr || null),
    pos: w.players.slice(0, OFFENSE_COUNT).map((p) => [p.x, p.y, p.vx, p.vy]),
    ev: w.events.filter((e) => e.type === 'route_break' || e.type === 'recognition'),
    rng: w.rng.s,
  });
  const a = snap(run(defaultPlay(), 11));
  const b = snap(run(defaultPlay(), 11));
  assert.equal(a, b);
  const c = run(defaultPlay(), 12);
  assert.ok(c.tick > 0);
});

test('every concept runs against several coverages without a receiver ever leaving the rails', () => {
  let plays = 0;
  let breaks = 0;
  let options = 0;
  for (const conceptId of CONCEPT_IDS) {
    for (const coverageId of ['cover3', 'cover1', 'quarters_match']) {
      const play = buildPlay({ formationId: 'gun_trips_r', personnel: '11', conceptId, defense: { personnel: 'nickel', frontId: 'over', coverageId }, seed: 5 });
      const w = run(play, 5 + plays, (world) => {
        for (let i = 0; i < OFFENSE_COUNT; i++) {
          const p = world.players[i];
          if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.intent.tx) || !Number.isFinite(p.intent.ty) || !Number.isFinite(p.intent.speed)) {
            assert.fail(`${conceptId} vs ${coverageId}: ${p.id} has a non-finite position / intent at tick ${world.tick}`);
          }
          if (p.brain.rr && p.intent.speed > p.d.maxSpeed * 1.5 + 1e-6) assert.fail(`${p.id} asks for an impossible speed`);
          if (p.role === 'block' && p.brain.rr) assert.fail(`${p.id} blocks but has a route state`);
        }
      });
      plays++;
      breaks += w.events.filter((e) => e.type === 'route_break').length;
      options += w.events.filter((e) => e.type === 'recognition' && e.data && e.data.kind === 'option_route').length;
      for (const e of w.events) {
        if (e.type !== 'route_break') continue;
        assert.ok(e.data.speedIn >= 0 && e.data.speedOut >= 0 && e.data.angle >= 0.2);
      }
    }
  }
  assert.ok(plays >= 30);
  assert.ok(breaks > plays, `${breaks} breaks in ${plays} plays`);
  assert.ok(options >= 1, 'at least one option route was decided somewhere in the playbook');
});

test('pre-snap motion: a shift is run after the set period, and he is set on his snap spot before the ball is snapped', () => {
  const play = defaultPlay();
  play.offense.players = applyMotion(play.offense.players, 'H', 'shift', { ballY: play.situation.ballY });
  const w = createWorld(play, { seed: 3, record: false });
  const h = w.players[w.byId.H];
  assert.ok(w.snapTick > PRESNAP_SET_TICKS);
  const x0 = h.x;
  const y0 = h.y;
  assert.ok(Math.hypot(h.homeX - x0, h.homeY - y0) > 2, 'the motion goes somewhere');
  let sawMotion = false;
  let maxSpeed = 0;
  while (w.tick < w.snapTick) {
    step(w);
    if (w.tick <= PRESNAP_SET_TICKS) assert.ok(Math.hypot(h.x - x0, h.y - y0) < 1e-6, 'nobody moves during the set period');
    if (h.state === 'motion') sawMotion = true;
    if (h.speed > maxSpeed) maxSpeed = h.speed;
    for (let i = 0; i < OFFENSE_COUNT; i++) {
      const p = w.players[i];
      if (p !== h) assert.ok(p.speed < 1e-6, `${p.id} is still before the snap`);
    }
  }
  assert.ok(sawMotion);
  assert.ok(maxSpeed > 4 && maxSpeed < 6.5, `motion pace ${maxSpeed.toFixed(1)} yd/s`);
  assert.ok(Math.hypot(h.x - h.homeX, h.y - h.homeY) < 0.35, 'on his spot');
  assert.ok(h.speed < 0.3, 'and set');
  assert.equal(h.state, 'stance');
  assert.equal(isReleased(h), false);
  for (let k = 0; k < 40; k++) step(w);
  assert.equal(isReleased(h), true, 'then he runs his route from the new spot');
});

test('pre-snap motion: a jet man times the snap - he is at the snap spot, at speed, when the ball is snapped, and releases at once', () => {
  const play = defaultPlay();
  play.offense.players = applyMotion(play.offense.players, 'H', 'jet', { ballY: play.situation.ballY });
  const cfg = play.offense.players.find((p) => p.id === 'H');
  assert.equal(cfg.motion.snapOnMotion, true);
  const w = createWorld(play, { seed: 3, record: false });
  const h = w.players[w.byId.H];
  let turnedBack = false;
  let prevY = h.y;
  const dir = Math.sign(h.homeY - h.y);
  while (w.tick < w.snapTick) {
    step(w);
    if ((h.y - prevY) * dir < -1e-3) turnedBack = true;
    prevY = h.y;
  }
  assert.equal(turnedBack, false, 'he never doubles back while waiting for the snap');
  assert.ok(Math.hypot(h.x - h.homeX, h.y - h.homeY) < 0.75, `at the snap spot on the snap (${Math.hypot(h.x - h.homeX, h.y - h.homeY).toFixed(2)} yd off)`);
  assert.ok(h.speed > 3, `still moving (${h.speed.toFixed(1)} yd/s)`);
  step(w);
  step(w);
  step(w);
  assert.equal(isReleased(h), true, 'no get-off delay for a man already running');
});

test('static rules: the route runner draws only from world.rng and never looks at the defense\'s plan', () => {
  const src = readFileSync(new URL('../../src/sim/routeRunner.js', import.meta.url), 'utf8');
  const code = src.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/**')).join('\n');
  assert.ok(!/Math\.random|Date\.now|performance\.now|new Date/.test(code));
  assert.ok(!/\.assignment\b/.test(code), 'defenders\' assignments are off limits');
  assert.ok(!/coverageId|play\.defense/.test(code));
  assert.ok(!/BASELINE STUB/.test(src));
  assert.ok(!/world\.metrics/.test(code), 'ground-truth telemetry is off limits');
  assert.ok(!/throw\.(aimX|aimY|intendedX|intendedY|targetIdx)/.test(code), 'the ball is read from its flight, not the passer\'s aim');
  assert.ok(!/qb\.targetIdx/.test(code));
  assert.equal((code.match(/rngNext\(/g) || []).length, 1, 'one draw site: the option-route read');
  assert.ok(!/export default|import \* as|export \*/.test(code));
});
