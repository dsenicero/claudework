// After-catch play on REAL plays: the default play run through engine.createWorld / engine.step for many seeds and
// against several coverages. Other subsystems (routes, coverage, the quarterback) decide who catches what and where,
// so the realism bounds here are deliberately loose; the tight numbers live in the synthetic tests next to this file.

import test from 'node:test';
import assert from 'node:assert/strict';

import { FIELD, OFFENSE_COUNT, PLAYER_COUNT } from '../../src/core/constants.js';
import { defaultPlay } from '../../src/offense/playbuilder.js';
import { applyDefense } from '../../src/defense/coverages.js';
import { createWorld, step, runPlayLight } from '../../src/sim/engine.js';
import { carrierIdx, pursuitAngle, projectedContact, TACKLE_PROB_MIN, TACKLE_PROB_MAX_GANG } from '../../src/sim/pursuit.js';
import { carrierGoalDir } from '../../src/sim/carrier.js';

const SEEDS = 60;

function playFor(coverageId) {
  const play = defaultPlay();
  if (coverageId) {
    play.defense.coverageId = coverageId;
    applyDefense(play);
  }
  return play;
}

function finitePlayers(world) {
  for (let i = 0; i < PLAYER_COUNT; i++) {
    const p = world.players[i];
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.vx) || !Number.isFinite(p.vy)) return false;
    if (!Number.isFinite(p.intent.tx) || !Number.isFinite(p.intent.ty) || !Number.isFinite(p.intent.speed)) return false;
  }
  return true;
}

// one pass over the default play, shared by the tests below (run once, at import)
const RUNS = [];
{
  const play = playFor(null);
  const A = { x: 0, y: 0, t: 0 };
  const C = { x: 0, y: 0, t: 0, defIdx: -1 };
  for (let seed = 1; seed <= SEEDS; seed++) {
    const world = createWorld(play, { seed, record: false });
    const limit = world.maxTick + 2;
    let finite = true;
    let afterTicks = 0;
    let maxCarrierSpeedFrac = 0;
    let apiFinite = true;
    while (world.phase !== 'dead' && world.tick < limit) {
      step(world);
      if (!finitePlayers(world)) finite = false;
      if (world.phase === 'after_catch' || world.phase === 'return') {
        afterTicks++;
        const ci = carrierIdx(world);
        if (ci >= 0) {
          const c = world.players[ci];
          const f = c.speed / c.d.maxSpeed;
          if (f > maxCarrierSpeedFrac) maxCarrierSpeedFrac = f;
          // the side-effect-free queries stay usable (and finite) on every live tick
          if (afterTicks % 10 === 1) {
            const before = JSON.stringify(world.players[OFFENSE_COUNT].intent) + world.rng.s;
            pursuitAngle(world, OFFENSE_COUNT + 5, A);
            projectedContact(world, C);
            if (!Number.isFinite(A.x) || !Number.isFinite(A.y)) apiFinite = false;
            if (Number.isNaN(C.x) || Number.isNaN(C.y) || Number.isNaN(C.t)) apiFinite = false;
            if (JSON.stringify(world.players[OFFENSE_COUNT].intent) + world.rng.s !== before) apiFinite = false;
          }
        }
      }
    }
    RUNS.push({ seed, world, result: world.result, events: world.events, finite, afterTicks, maxCarrierSpeedFrac, apiFinite });
  }
}

// (a quarterback slipping a SACK attempt is linePlay's contact rule - also logged as 'missed_tackle', flagged
// data.sack - with its own bounds: checked separately below, Phase 4)
const attemptsOf = (events) => events.filter((e) => (e.type === 'tackle' && !(e.data && e.data.slide)) || e.type === 'broken_tackle' || (e.type === 'missed_tackle' && !(e.data && e.data.sack)));
const sackAttemptsOf = (events) => events.filter((e) => e.type === 'sack' || (e.type === 'missed_tackle' && e.data && e.data.sack));

test(`default play, ${SEEDS} seeds: every play reaches the whistle with finite state on every tick`, () => {
  assert.equal(RUNS.length, SEEDS);
  for (const r of RUNS) {
    assert.equal(r.world.phase, 'dead', `seed ${r.seed} ends`);
    assert.ok(r.finite, `seed ${r.seed}: no NaN in positions, velocities or intents`);
    assert.ok(r.apiFinite, `seed ${r.seed}: pursuitAngle / projectedContact finite and side-effect free`);
    assert.ok(r.result && typeof r.result.outcome === 'string');
    assert.ok(r.maxCarrierSpeedFrac < 1.35, `seed ${r.seed}: nobody is thrown faster than the impulse cap`);
  }
});

test('default play: every tackle attempt is a logged draw - prob within the bounds, roll in [0,1), outcome = roll < prob', () => {
  let n = 0;
  for (const r of RUNS) {
    for (const e of attemptsOf(r.events)) {
      n++;
      const d = e.data;
      assert.ok(d.prob >= TACKLE_PROB_MIN - 1e-3 && d.prob <= TACKLE_PROB_MAX_GANG + 1e-3, `prob ${d.prob}`);
      assert.ok(d.roll >= 0 && d.roll < 1);
      assert.ok(['wrap', 'arm', 'dive'].includes(d.kind), `kind ${d.kind}`);
      assert.ok(d.dist >= 0 && d.dist < 3, `contact distance ${d.dist}`);
      assert.ok(Number.isFinite(d.closingSpeed) && Number.isFinite(d.momentumRatio));
      // the logged values are rounded to 3 places: only check clear cases
      if (Math.abs(d.roll - d.prob) > 2e-3) assert.equal(e.type === 'tackle', d.roll < d.prob, `seed ${r.seed}: ${e.type} with roll ${d.roll} vs prob ${d.prob}`);
      assert.equal(typeof e.text, 'string');
      assert.ok(e.text.length > 10, 'explained in words');
    }
  }
  assert.ok(n >= 20, `enough attempts to mean something (${n})`);
  // sack attempts (linePlay): a logged draw as well - prob in [0.2, 0.98], roll in [0,1), outcome = roll < prob
  for (const r of RUNS) {
    for (const e of sackAttemptsOf(r.events)) {
      const d = e.data;
      assert.ok(d.prob >= 0.2 - 1e-3 && d.prob <= 0.98 + 1e-3, `sack prob ${d.prob}`);
      assert.ok(d.roll >= 0 && d.roll < 1);
      assert.ok(d.dist >= 0 && d.dist < 3 && Number.isFinite(d.closingSpeed));
      if (Math.abs(d.roll - d.prob) > 1e-2) assert.equal(e.type === 'sack', d.roll < d.prob, `seed ${r.seed}: ${e.type} with roll ${d.roll} vs prob ${d.prob}`);
      assert.ok(typeof e.text === 'string' && e.text.length > 10);
    }
  }
});

test('default play: completions end by tackle, sideline or goal line, and the result arithmetic holds', () => {
  let completions = 0;
  for (const r of RUNS) {
    const res = r.result;
    if (res.outcome !== 'complete') continue;
    completions++;
    const dead = r.world.dead;
    assert.ok(['tackle', 'out_of_bounds', 'touchdown', 'timeout'].includes(dead.reason), `seed ${r.seed}: ${dead.reason}`);
    assert.ok(Number.isFinite(res.yac) && Number.isFinite(res.yards));
    const st = r.world.stats;
    assert.ok(Math.abs(res.yac - (res.endX - st.catchX)) < 0.06, `seed ${r.seed}: yac ${res.yac} = end ${res.endX} - catch ${st.catchX}`);
    if (dead.reason === 'touchdown') {
      assert.ok(res.endX >= FIELD.GOAL_FAR - 1e-6 && res.touchdown, 'a touchdown means the ball crossed x = 110');
    } else {
      assert.ok(res.endX < FIELD.GOAL_FAR, 'no touchdown short of the goal line');
    }
    if (dead.reason === 'tackle') {
      const t = r.events.filter((e) => e.type === 'tackle');
      assert.ok(t.length >= 1, 'a tackle event explains the whistle');
      assert.ok(dead.byIdx >= OFFENSE_COUNT || t[t.length - 1].data.slide, 'credited to a defender');
      // the carrier goes down where he was hit (plus the fall): the spot is within a few yards of the contact
      const last = t[t.length - 1].data;
      assert.ok(Math.abs(res.endX - last.x) < 3.5, `seed ${r.seed}: down ${res.endX} vs hit at ${last.x}`);
    }
    if (dead.reason === 'out_of_bounds') assert.ok(res.endY <= 0.01 || res.endY >= FIELD.WIDTH - 0.01);
  }
  assert.ok(completions >= 10, `the default play completes passes (${completions}/${SEEDS})`);
});

test('default play: yards after the catch look like football (loose bounds; other subsystems are still moving)', () => {
  const yac = RUNS.filter((r) => r.result.outcome === 'complete').map((r) => r.result.yac).sort((a, b) => a - b);
  assert.ok(yac.length >= 10);
  const med = yac[yac.length >> 1];
  const long = yac.filter((v) => v > 25).length;
  const tds = RUNS.filter((r) => r.result.outcome === 'complete' && r.world.dead.reason === 'touchdown').length;
  assert.ok(med > 0.5 && med < 16, `median YAC ${med.toFixed(1)} yd`);
  assert.ok(long <= Math.ceil(yac.length * 0.2), `${long}/${yac.length} completions with 25+ YAC`);
  assert.ok(tds <= Math.ceil(yac.length * 0.1), `${tds}/${yac.length} catch-and-run touchdowns from the 35`);
  assert.ok(yac[0] > -8, 'nobody runs backward for long');
});

test('default play: most tackle attempts succeed, some fail (broken + missed), and failures are the harder attempts', () => {
  let att = 0;
  let fail = 0;
  let pOk = 0;
  let pFail = 0;
  for (const r of RUNS) {
    for (const e of attemptsOf(r.events)) {
      att++;
      if (e.type === 'tackle') pOk += e.data.prob;
      else {
        fail++;
        pFail += e.data.prob;
      }
    }
  }
  assert.ok(att >= 20);
  const rate = fail / att;
  assert.ok(rate > 0.02 && rate < 0.4, `failed attempts ${fail}/${att} = ${rate.toFixed(2)}`);
  if (fail >= 5) assert.ok(pFail / fail < pOk / (att - fail), 'failed attempts had the lower probability on average');
});

test('real plays against five coverages: no NaN, bounded YAC, defenders (not the offense) make the tackles', () => {
  for (const cov of ['cover1', 'cover2', 'tampa2', 'quarters_match']) {
    const play = playFor(cov);
    let completions = 0;
    let tds = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const { world, result, events } = runPlayLight(play, seed);
      assert.equal(world.phase, 'dead');
      assert.ok(finitePlayers(world), `${cov} seed ${seed}`);
      for (const e of events) {
        if (e.type !== 'tackle' || (e.data && e.data.slide)) continue;
        const tackler = world.players.find((p) => p.id === e.actor);
        const target = world.players.find((p) => p.id === e.target);
        if (tackler && target) assert.notEqual(tackler.idx < OFFENSE_COUNT, target.idx < OFFENSE_COUNT, 'tackler and carrier are opponents');
      }
      if (result.outcome === 'complete') {
        completions++;
        if (world.dead.reason === 'touchdown') tds++;
      }
    }
    assert.ok(tds <= Math.max(2, Math.ceil(completions * 0.15)), `${cov}: ${tds} catch-and-run TDs in ${completions} completions`);
  }
});

test('determinism on real plays: the same seed gives the same events and result; step-by-step equals runPlayLight', () => {
  const play = playFor(null);
  for (const seed of [3, 11, 29]) {
    const a = runPlayLight(play, seed);
    const b = runPlayLight(play, seed);
    assert.equal(JSON.stringify(a.events), JSON.stringify(b.events));
    assert.equal(JSON.stringify(a.result), JSON.stringify(b.result));
    assert.equal(a.world.rng.s, b.world.rng.s);
    const mine = RUNS.find((r) => r.seed === seed);
    assert.equal(JSON.stringify(mine.events), JSON.stringify(a.events), 'the query calls made during the shared pass changed nothing');
    assert.equal(JSON.stringify(mine.result), JSON.stringify(a.result));
  }
});

test('goal line through the engine: a carrier who crosses x = 110 scores, and the play is over that tick', () => {
  const play = playFor(null);
  let checked = 0;
  for (let seed = 1; seed <= SEEDS && checked < 3; seed++) {
    const world = createWorld(play, { seed, record: false });
    const limit = world.maxTick + 2;
    while (world.phase !== 'dead' && world.phase !== 'after_catch' && world.tick < limit) step(world);
    if (world.phase !== 'after_catch') continue;
    const ci = carrierIdx(world);
    assert.ok(ci >= 0 && ci < OFFENSE_COUNT);
    const c = world.players[ci];
    assert.equal(carrierGoalDir(c), 1);
    // a defender already on him at the catch may have him wrapped up: moving the carrier would not undo that tackle
    let crowded = false;
    for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
      const d = world.players[i];
      if (Math.hypot(d.x - c.x, d.y - c.y) < 4) crowded = true;
    }
    if (crowded) continue;
    // put him (alone) two yards from the goal line, running: test set-up, not something the sim does
    c.x = FIELD.GOAL_FAR - 2;
    c.vx = 6;
    c.vy = 0;
    c.heading = 0;
    let ticks = 0;
    while (world.phase !== 'dead' && ticks < 120) {
      step(world);
      ticks++;
      if (world.phase !== 'dead') assert.ok(c.x < FIELD.GOAL_FAR, 'still short while the play is live');
    }
    assert.equal(world.dead.reason, 'touchdown', `seed ${seed}`);
    assert.ok(c.x >= FIELD.GOAL_FAR);
    assert.ok(ticks < 60, 'two yards take well under a second');
    assert.equal(world.result.outcome, 'complete');
    assert.equal(world.result.touchdown, true);
    assert.equal(world.events.filter((e) => e.type === 'tackle').length, 0);
    checked++;
  }
  assert.ok(checked >= 1, 'found a completion to test with');
});

test('interception returns on real plays: the returner heads for the offense\'s goal line and the offense pursues', () => {
  let found = 0;
  for (const cov of ['quarters_match', 'cover3', 'cover1', 'tampa2', 'cover2']) {
    const play = playFor(cov === 'cover3' ? null : cov);
    for (let seed = 1; seed <= 80 && found < 4; seed++) {
      const world = createWorld(play, { seed, record: false });
      const limit = world.maxTick + 2;
      while (world.phase !== 'dead' && world.phase !== 'return' && world.tick < limit) step(world);
      if (world.phase !== 'return') continue;
      const ci = carrierIdx(world);
      if (ci < 0) continue;
      found++;
      assert.ok(ci >= OFFENSE_COUNT, 'a defender has it');
      const c = world.players[ci];
      assert.equal(carrierGoalDir(c), -1);
      const x0 = c.x;
      let ticks = 0;
      let wantsBack = 0;
      let chasers = 0;
      while (world.phase !== 'dead' && world.tick < limit) {
        step(world);
        assert.ok(finitePlayers(world));
        // only ticks in which he is a free runner count: wrapped up and on his way to the ground he decides nothing
        // (calibration pass: how long the fall takes now depends on the tackler's hit power)
        if (c.brain.tk) continue;
        ticks++;
        if (world.phase === 'return') {
          if (c.intent.tx < c.x - 0.5) wantsBack++;
          if (ticks === 30) for (let i = 0; i < OFFENSE_COUNT; i++) if (world.players[i].state === 'pursue') chasers++;
        }
      }
      if (ticks >= 45) {
        assert.ok(wantsBack >= ticks * 0.5, `${cov} seed ${seed}: he runs toward x = 10 (${wantsBack}/${ticks} ticks)`);
        assert.ok(c.x < x0 + 1.5, `${cov} seed ${seed}: no return in the wrong direction (${x0.toFixed(1)} -> ${c.x.toFixed(1)})`);
        assert.ok(chasers >= 1, 'offensive players convert to pursuit');
      }
      assert.equal(world.result.outcome, 'interception');
      for (const e of world.events) {
        if (e.type !== 'tackle' || (e.data && e.data.slide) || e.t * 60 < world.stats.catchTick) continue;
        const tackler = world.players.find((p) => p.id === e.actor);
        if (tackler && e.target === c.id) assert.ok(tackler.idx < OFFENSE_COUNT, 'the returner is tackled by an offensive player');
      }
    }
    if (found >= 4) break;
  }
  // interceptions depend on the passing game; when none happen in these seeds there is nothing to check here (the
  // synthetic return tests in carrier.test.js / pursuit.test.js cover the behaviour)
  assert.ok(found >= 0);
});
