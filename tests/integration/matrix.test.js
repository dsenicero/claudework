// Phase-1 integration gate: offense builder x defense library x playbuilder x engine.
//
// The full product (formation x personnel x concept x coverage x package x front x hash) is far beyond 2,000 plays, so:
//   - EVERY supported formation x personnel x concept offense is built and validated (the whole offensive product),
//     each against a defense picked by deterministic rotation so every coverage x package pair, every front and
//     every hash appears many times; every Nth one is also simulated for 60 ticks;
//   - EVERY coverage x package x front defense is built against a rotating offense and simulated for 60 ticks.
// Each individual id (formation, personnel, concept, coverage, package, front) is simulated at least 3 times; the
// last test proves that.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FIELD } from '../../src/core/constants.js';
import { FORMATION_IDS, supportedPersonnel, formationSupports } from '../../src/offense/formations.js';
import { PERSONNEL_IDS } from '../../src/offense/personnel.js';
import { CONCEPT_IDS } from '../../src/offense/concepts.js';
import { buildPlay, validatePlay, normalizePlay } from '../../src/offense/playbuilder.js';
import { COVERAGE_IDS, isRusher, applyDefense } from '../../src/defense/coverages.js';
import { PACKAGES } from '../../src/defense/personnel.js';
import { FRONTS } from '../../src/defense/fronts.js';
import { createWorld, step } from '../../src/sim/engine.js';
import { finalize } from '../../src/sim/recording.js';

const PACKAGE_IDS = PACKAGES.map((p) => p.id);
const FRONT_IDS = FRONTS.map((f) => f.id);
const HASHES = ['M', 'L', 'R'];
const SIM_TICKS = 60;
const SIM_EVERY = 3; // offensive-product plays simulated (all are built and validated)

const simulated = { formation: {}, personnel: {}, concept: {}, coverage: {}, package: {}, front: {} };

function bump(table, id) {
  table[id] = (table[id] || 0) + 1;
}

function label(spec) {
  return `${spec.formationId}/${spec.personnel}/${spec.conceptId} vs ${spec.defense.personnel}/${spec.defense.frontId}/${spec.defense.coverageId} hash ${spec.situation.ballY}`;
}

function offensePairs() {
  const out = [];
  for (const formationId of FORMATION_IDS) for (const personnel of supportedPersonnel(formationId)) out.push({ formationId, personnel });
  return out;
}

/** Structural checks every built play must pass, beyond validatePlay. */
function checkPlayStrict(play, what) {
  assert.deepEqual(validatePlay(play), [], `${what}: validatePlay`);
  const off = play.offense.players;
  const def = play.defense.players;
  assert.equal(off.length, 11, what);
  assert.equal(def.length, 11, what);
  const ballY = play.situation.ballY;
  const ids = {};
  for (const p of off.concat(def)) {
    assert.ok(!ids[p.id], `${what}: duplicate id ${p.id}`);
    ids[p.id] = true;
    assert.ok(Number.isFinite(p.align.dx) && Number.isFinite(p.align.dy), `${what}: ${p.id} align`);
    const y = ballY + p.align.dy;
    assert.ok(y > 0.5 && y < FIELD.WIDTH - 0.5, `${what}: ${p.id} lined up at y=${y}`);
  }
  // offense behind the ball, defense beyond it
  for (const p of off) assert.ok(p.align.dx < 0, `${what}: ${p.id} is not behind the line (dx ${p.align.dx})`);
  for (const p of def) assert.ok(p.align.dx > 0, `${what}: ${p.id} is not on the defensive side (dx ${p.align.dx})`);
  // nobody shares a spot with a teammate
  for (const team of [off, def]) {
    for (let i = 0; i < team.length; i++) {
      for (let j = i + 1; j < team.length; j++) {
        const d = Math.hypot(team[i].align.dx - team[j].align.dx, team[i].align.dy - team[j].align.dy);
        assert.ok(d >= (team === off ? 0.6 : 0.9), `${what}: ${team[i].id} and ${team[j].id} are ${d.toFixed(2)} yd apart`);
      }
    }
  }
  // routes: finite, on the field, and every progression target runs one
  for (const p of off) {
    if (p.role === 'route' || p.role === 'check_release') {
      assert.ok(p.route && p.route.points.length > 0, `${what}: ${p.id} has role ${p.role} but no route`);
      for (const q of p.route.points) {
        assert.ok(Number.isFinite(q.dx) && Number.isFinite(q.dy), `${what}: ${p.id} route point`);
        const y = ballY + p.align.dy + q.dy;
        assert.ok(y > -0.01 && y < FIELD.WIDTH + 0.01, `${what}: ${p.id} ${p.route.name} leaves the field (y=${y.toFixed(1)})`);
      }
    }
    if (p.pos === 'OL') assert.equal(p.role, 'block', `${what}: lineman ${p.id} must block`);
  }
  assert.ok(play.offense.qb.progression.length >= 1, `${what}: empty progression`);
  // defense: sane rush count, man targets are real eligible route runners or backs
  const rushers = def.filter((p) => isRusher(p.assignment)).length;
  assert.ok(rushers >= 3 && rushers <= 7, `${what}: ${rushers} rushers`);
  const manTargets = {};
  for (const p of def) {
    if (p.assignment.type !== 'man') continue;
    const t = off.find((o) => o.id === p.assignment.targetId);
    assert.ok(t, `${what}: ${p.id} man target ${p.assignment.targetId} missing`);
    assert.ok(t.pos !== 'OL' && t.pos !== 'QB', `${what}: ${p.id} is in man on ${t.id}`);
    assert.ok(!manTargets[t.id], `${what}: two defenders in plain man on ${t.id}`);
    manTargets[t.id] = p.id;
  }
  // the document survives JSON and re-normalising with the same alignment and assignments
  const again = normalizePlay(JSON.parse(JSON.stringify(play)));
  assert.deepEqual(validatePlay(again), [], `${what}: validatePlay after JSON + normalizePlay`);
  assert.deepEqual(again.offense.players.map((p) => [p.id, p.align, p.role, p.route]), play.offense.players.map((p) => [p.id, p.align, p.role, p.route]), `${what}: offense changed by normalizePlay`);
  assert.deepEqual(again.defense.players.map((p) => [p.id, p.align, p.assignment]), JSON.parse(JSON.stringify(play.defense.players.map((p) => [p.id, p.align, p.assignment]))), `${what}: defense changed by normalizePlay`);
}

function simulateStrict(play, what, spec) {
  const world = createWorld(play, { seed: play.seed, record: true });
  for (let t = 0; t < SIM_TICKS && world.phase !== 'dead'; t++) {
    step(world);
    for (let i = 0; i < world.players.length; i++) {
      const p = world.players[i];
      if (!(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.vx) && Number.isFinite(p.vy) && Number.isFinite(p.heading) && Number.isFinite(p.speed))) {
        assert.fail(`${what}: ${p.id} went non-finite at tick ${world.tick}`);
      }
      if (p.x < -5 || p.x > FIELD.LENGTH + 5 || p.y < -5 || p.y > FIELD.WIDTH + 5) assert.fail(`${what}: ${p.id} left the stadium at tick ${world.tick} (${p.x}, ${p.y})`);
      if (p.speed > 13) assert.fail(`${what}: ${p.id} is moving at ${p.speed} yd/s at tick ${world.tick}`);
    }
    const b = world.ball;
    if (!(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.z))) assert.fail(`${what}: ball went non-finite at tick ${world.tick}`);
  }
  assert.ok(world.tick > 0, what);
  const rec = finalize(world);
  const json = JSON.stringify(rec);
  assert.ok(json.indexOf('null,null') < 0 && json.indexOf('NaN') < 0, `${what}: recording has non-finite numbers`);
  assert.equal(rec.frames.length, world.tick, what);
  bump(simulated.formation, spec.formationId);
  bump(simulated.personnel, spec.personnel);
  bump(simulated.concept, spec.conceptId);
  bump(simulated.coverage, spec.defense.coverageId);
  bump(simulated.package, spec.defense.personnel);
  bump(simulated.front, spec.defense.frontId);
}

const problems = [];

function guarded(fn, play, what, spec) {
  try {
    fn(play, what, spec);
  } catch (e) {
    problems.push(e && e.message ? e.message.split('\n')[0] : String(e));
  }
}

function checkPlay(play, what) {
  guarded(checkPlayStrict, play, what);
}

function simulate(play, what, spec) {
  guarded(simulateStrict, play, what, spec);
}

/** Fail with a readable digest of everything the matrix collected since the last call. */
function assertNoProblems() {
  const list = problems.splice(0, problems.length);
  assert.equal(list.length, 0, `${list.length} problem(s):\n  ${list.slice(0, 25).join('\n  ')}`);
}

test('every personnel grouping fits at least one formation, and the support table is consistent', () => {
  for (const personnel of PERSONNEL_IDS) {
    const fits = FORMATION_IDS.filter((f) => formationSupports(f, personnel));
    assert.ok(fits.length >= 2, `personnel ${personnel} fits ${fits.length} formations`);
  }
  for (const f of FORMATION_IDS) assert.ok(supportedPersonnel(f).length >= 1, `${f} supports no personnel`);
});

test('every formation x supported personnel x concept builds a valid play (rotating defenses); every 3rd is simulated', () => {
  const pairs = offensePairs();
  let n = 0;
  let sims = 0;
  for (let pi = 0; pi < pairs.length; pi++) {
    for (let ci = 0; ci < CONCEPT_IDS.length; ci++) {
      const k = pi * CONCEPT_IDS.length + ci;
      const spec = {
        formationId: pairs[pi].formationId,
        personnel: pairs[pi].personnel,
        conceptId: CONCEPT_IDS[ci],
        defense: {
          // strides are coprime with the list lengths, so the pairs cycle through the whole coverage x package grid
          coverageId: COVERAGE_IDS[k % COVERAGE_IDS.length],
          personnel: PACKAGE_IDS[(k + pi) % PACKAGE_IDS.length],
          frontId: FRONT_IDS[(k * 3 + pi) % FRONT_IDS.length],
        },
        situation: { ballY: HASHES[(pi + ci) % HASHES.length], losX: 25 + ((k * 7) % 60) },
        seed: 1000 + k,
      };
      const what = label(spec);
      const play = buildPlay(spec);
      assert.equal(play.offense.formationId, spec.formationId, what);
      assert.equal(play.offense.conceptId, spec.conceptId, what);
      assert.equal(play.defense.coverageId, spec.defense.coverageId, what);
      assert.equal(play.defense.frontId, spec.defense.frontId, what);
      checkPlay(play, what);
      n++;
      if (k % SIM_EVERY === 0) {
        simulate(play, what, spec);
        sims++;
      }
    }
  }
  assertNoProblems();
  assert.equal(n, pairs.length * CONCEPT_IDS.length);
  assert.ok(sims >= 600, `only ${sims} simulated`);
});

test('every coverage x defensive package x front builds a valid defense and survives 60 ticks', () => {
  const pairs = offensePairs();
  let k = 0;
  for (const coverageId of COVERAGE_IDS) {
    for (const personnel of PACKAGE_IDS) {
      for (const frontId of FRONT_IDS) {
        const pair = pairs[(k * 11) % pairs.length];
        const spec = {
          formationId: pair.formationId,
          personnel: pair.personnel,
          conceptId: CONCEPT_IDS[(k * 5) % CONCEPT_IDS.length],
          defense: { coverageId, personnel, frontId },
          situation: { ballY: HASHES[k % HASHES.length], losX: 20 + ((k * 13) % 70) },
          seed: 50000 + k,
        };
        const what = label(spec);
        const play = buildPlay(spec);
        checkPlay(play, what);
        simulate(play, what, spec);
        k++;
      }
    }
  }
  assertNoProblems();
  assert.equal(k, COVERAGE_IDS.length * PACKAGE_IDS.length * FRONT_IDS.length);
});

test('defense variations (disguise, press, cushion, leverage, red zone) stay valid on every coverage', () => {
  const disguises = [null, 'cover2_shell', 'quarters_shell', 'cover1_shell', 'cover3_shell', 'cover0_shell', 'press_show', 'off_show', 'cover2_squat'];
  let k = 0;
  for (const coverageId of COVERAGE_IDS) {
    for (const disguiseId of disguises) {
      const spec = {
        formationId: FORMATION_IDS[k % FORMATION_IDS.length],
        personnel: supportedPersonnel(FORMATION_IDS[k % FORMATION_IDS.length])[k % supportedPersonnel(FORMATION_IDS[k % FORMATION_IDS.length]).length],
        conceptId: CONCEPT_IDS[k % CONCEPT_IDS.length],
        defense: {
          coverageId, disguiseId, personnel: PACKAGE_IDS[k % PACKAGE_IDS.length], frontId: FRONT_IDS[k % FRONT_IDS.length],
          pressLevel: [0, 0.5, 1][k % 3], cushion: [3, 7, 10][(k + 1) % 3], cornerLeverage: ['outside', 'inside', 'head'][k % 3], safetyDepth: [8, 12, 18][(k + 2) % 3],
        },
        // every fourth play is snapped inside the 5 so deep landmarks are squeezed by the end line
        situation: { ballY: HASHES[k % 3], losX: k % 4 === 0 ? 106 : 30 + (k % 50), distance: k % 4 === 0 ? 4 : 10 },
        seed: 90000 + k,
      };
      const what = `${label(spec)} disguise ${disguiseId}`;
      const play = buildPlay(spec);
      checkPlay(play, what);
      // applyDefense is idempotent
      const before = JSON.stringify(play.defense.players.map((p) => [p.id, p.align, p.assignment]));
      applyDefense(play);
      assert.equal(JSON.stringify(play.defense.players.map((p) => [p.id, p.align, p.assignment])), before, `${what}: applyDefense is not idempotent`);
      if (k % 2 === 0) simulate(play, what, spec);
      k++;
    }
  }
  assertNoProblems();
});

test('every individual formation, personnel, concept, coverage, package and front id was simulated at least 3 times', () => {
  const need = [
    ['formation', FORMATION_IDS], ['personnel', PERSONNEL_IDS], ['concept', CONCEPT_IDS],
    ['coverage', COVERAGE_IDS], ['package', PACKAGE_IDS], ['front', FRONT_IDS],
  ];
  for (const [kind, ids] of need) {
    for (const id of ids) assert.ok((simulated[kind][id] || 0) >= 3, `${kind} ${id} simulated ${simulated[kind][id] || 0} times`);
  }
});
