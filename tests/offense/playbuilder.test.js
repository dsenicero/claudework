import test from 'node:test';
import assert from 'node:assert/strict';
import { FIELD } from '../../src/core/constants.js';
import { ATTR_KEYS } from '../../src/core/attributes.js';
import { PERSONNEL_IDS } from '../../src/offense/personnel.js';
import { listFormations } from '../../src/offense/formations.js';
import { CONCEPT_IDS } from '../../src/offense/concepts.js';
import { COVERAGE_IDS } from '../../src/defense/coverages.js';
import {
  buildPlay, defaultPlay, validatePlay, clonePlay, normalizePlay, PLAY_VERSION, DEFAULT_VARIANCE, DEFAULT_SITUATION,
} from '../../src/offense/playbuilder.js';

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

test('defaultPlay is the demo matchup and validates', () => {
  const play = defaultPlay();
  assert.deepEqual(validatePlay(play), []);
  assert.equal(play.version, PLAY_VERSION);
  assert.equal(play.offense.personnel, '11');
  assert.equal(play.offense.formationId, 'gun_trips_r');
  assert.equal(play.offense.conceptId, 'dagger');
  assert.equal(play.defense.personnel, 'nickel');
  assert.equal(play.defense.coverageId, 'cover3');
  assert.equal(play.situation.down, 1);
  assert.equal(play.situation.distance, 10);
  assert.equal(play.situation.losX, 45);
  assert.ok(Math.abs(play.situation.ballY - FIELD.CENTER_Y) < 1e-9);
  assert.equal(play.offense.players.length, 11);
  assert.equal(play.defense.players.length, 11);
  assert.equal(typeof play.seed, 'number');
  assert.deepEqual(play.variance, { ...DEFAULT_VARIANCE });
  assert.deepEqual(play.params, {});
  assert.ok(play.offense.qb.progression.length >= 4);
});

test('defaultPlay is deterministic and plain JSON', () => {
  const a = defaultPlay();
  const b = defaultPlay();
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.deepEqual(JSON.parse(JSON.stringify(a)), a);
});

test('every player of a built play carries every attribute, a body and an alignment', () => {
  const play = defaultPlay();
  for (const p of [...play.offense.players, ...play.defense.players]) {
    for (const k of ATTR_KEYS) assert.equal(typeof p.attrs[k], 'number', `${p.id}.${k}`);
    assert.ok(p.body.heightIn > 0 && p.body.weightLb > 0 && p.body.armIn > 0);
    assert.ok(Number.isFinite(p.align.dx) && Number.isFinite(p.align.dy));
  }
  for (const p of play.defense.players) assert.ok(p.assignment && typeof p.assignment.type === 'string', p.id);
});

test('defaultPlay accepts overrides (one-tap coverage switch, situation)', () => {
  const t2 = defaultPlay({ defense: { coverageId: 'tampa2' } });
  assert.equal(t2.defense.coverageId, 'tampa2');
  assert.equal(t2.defense.personnel, 'nickel');
  assert.deepEqual(validatePlay(t2), []);
  const q = defaultPlay({ defense: { coverageId: 'quarters_match' }, situation: { down: 3, distance: 7 }, seed: 99 });
  assert.equal(q.defense.coverageId, 'quarters_match');
  assert.equal(q.situation.down, 3);
  assert.equal(q.situation.distance, 7);
  assert.equal(q.situation.losX, 45);
  assert.equal(q.seed, 99);
  assert.deepEqual(validatePlay(q), []);
});

test('buildPlay: hash keywords, situation defaults and clamping', () => {
  const l = buildPlay({ situation: { ballY: 'L', losX: 80 } });
  assert.equal(l.situation.ballY, FIELD.HASH_L);
  assert.equal(l.situation.losX, 80);
  assert.equal(l.situation.quarter, DEFAULT_SITUATION.quarter);
  assert.deepEqual(l.situation.weather, { windX: 0, windY: 0, rain: 0 });
  assert.deepEqual(validatePlay(l), []);
  const goal = buildPlay({ situation: { losX: 105, distance: 10 } });
  assert.ok(goal.situation.distance <= 5 + 1e-9, 'distance cannot exceed the yards to the goal line');
  const bad = buildPlay({ situation: { losX: 500, down: 9 } });
  assert.ok(bad.situation.losX <= FIELD.GOAL_FAR);
  assert.equal(bad.situation.down, 4);
  assert.deepEqual(validatePlay(bad), []);
});

test('buildPlay: params and variance are sanitised', () => {
  const p = buildPlay({ params: { topSpeedScale: 1.1, nonsense: 3 }, variance: { performance: 9, reaction: 0 } });
  assert.deepEqual(p.params, { topSpeedScale: 1.1 });
  assert.equal(p.variance.performance, 1);
  assert.equal(p.variance.reaction, 0);
  assert.equal(p.variance.execution, 0.5);
});

test('buildPlay validates for every concept, every coverage and every personnel grouping', () => {
  for (const conceptId of CONCEPT_IDS) {
    const play = buildPlay({ conceptId });
    assert.deepEqual(validatePlay(play), [], `concept ${conceptId}`);
  }
  for (const coverageId of COVERAGE_IDS) {
    const play = buildPlay({ defense: { coverageId } });
    assert.deepEqual(validatePlay(play), [], `coverage ${coverageId}`);
  }
  for (const personnel of PERSONNEL_IDS) {
    const f = listFormations(personnel)[0];
    const play = buildPlay({ personnel, formationId: f.id, conceptId: 'stick' });
    assert.equal(play.offense.personnel, personnel);
    assert.deepEqual(validatePlay(play), [], `personnel ${personnel} in ${f.id}`);
  }
  for (const personnel of ['43', '34', 'dime', 'quarter']) {
    const play = buildPlay({ defense: { personnel, coverageId: 'cover1' } });
    assert.deepEqual(validatePlay(play), [], `defense ${personnel}`);
  }
});

test('buildPlay passes motion through', () => {
  const play = buildPlay({ motion: { playerId: 'H', type: 'jet' } });
  const h = play.offense.players.find((p) => p.id === 'H');
  assert.ok(h.motion && h.motion.points.length > 0);
  assert.deepEqual(validatePlay(play), []);
});

test('clonePlay is a deep structural copy', () => {
  const play = defaultPlay();
  const copy = clonePlay(play);
  assert.deepEqual(copy, play);
  assert.notEqual(copy, play);
  assert.notEqual(copy.offense.players[0], play.offense.players[0]);
  assert.notEqual(copy.offense.players[0].attrs, play.offense.players[0].attrs);
  assert.notEqual(copy.defense.players[4].assignment, play.defense.players[4].assignment);
  copy.offense.players[0].attrs.thp = 1;
  copy.defense.players[4].assignment.type = 'rush';
  assert.notEqual(play.offense.players[0].attrs.thp, 1);
  assert.notEqual(play.defense.players[4].assignment.type, 'rush');
  assert.equal(JSON.stringify(clonePlay(deepFreeze(defaultPlay()))), JSON.stringify(play));
});

test('clonePlay drops functions / undefined and nulls non-finite numbers', () => {
  const c = clonePlay({ a: 1, f() {}, u: undefined, n: NaN, list: [1, undefined, Infinity], nested: { ok: true } });
  assert.deepEqual(c, { a: 1, n: null, list: [1, null, null], nested: { ok: true } });
});

test('validatePlay reports structural problems', () => {
  assert.deepEqual(validatePlay(null), ['play is not an object']);
  const play = defaultPlay();
  const broken = clonePlay(play);
  broken.offense.players.pop();
  assert.ok(validatePlay(broken).some((m) => /10 players/.test(m)));

  const noQb = clonePlay(play);
  noQb.offense.players[0].pos = 'WR';
  assert.ok(validatePlay(noQb).some((m) => /exactly one quarterback/.test(m)));

  const badRoute = clonePlay(play);
  badRoute.offense.players.find((p) => p.id === 'Z').route.points[0].dx = 'far';
  assert.ok(validatePlay(badRoute).some((m) => /non-numeric point/.test(m)));

  const noRoute = clonePlay(play);
  noRoute.offense.players.find((p) => p.id === 'Z').route = null;
  const msgs = validatePlay(noRoute);
  assert.ok(msgs.some((m) => /needs a route/.test(m)));
  assert.ok(msgs.some((m) => /progression target Z has no route/.test(m)));

  const badAsg = clonePlay(play);
  badAsg.defense.players[5].assignment = { type: 'teleport' };
  assert.ok(validatePlay(badAsg).some((m) => /bad assignment/.test(m)));

  const ghost = clonePlay(play);
  ghost.defense.players[7].assignment = { type: 'man', targetId: 'NOBODY', technique: 'off', leverage: 'inside', cushion: 5 };
  assert.ok(validatePlay(ghost).some((m) => /not on the field/.test(m)));

  const badSit = clonePlay(play);
  badSit.situation.losX = 300;
  badSit.variance.reaction = 4;
  const m2 = validatePlay(badSit);
  assert.ok(m2.some((m) => /losX/.test(m)));
  assert.ok(m2.some((m) => /variance\.reaction/.test(m)));

  const dup = clonePlay(play);
  dup.defense.players[3].id = dup.defense.players[2].id;
  assert.ok(validatePlay(dup).some((m) => /duplicate id/.test(m)));
});

test('validatePlay: illegal formations are problems unless sandbox is on', () => {
  const play = clonePlay(defaultPlay());
  const x = play.offense.players.find((p) => p.id === 'X');
  x.align.dx = 3; // beyond the line of scrimmage
  assert.ok(validatePlay(play).some((m) => /illegal formation/.test(m)));
  play.offense.sandbox = true;
  assert.ok(!validatePlay(play).some((m) => /illegal formation/.test(m)));
});

test('validatePlay does not mutate the play', () => {
  const play = deepFreeze(defaultPlay());
  assert.deepEqual(validatePlay(play), []);
});

test('normalizePlay fills an empty or junk document with the demo defaults', () => {
  for (const src of [undefined, null, {}, 42, { offense: 'x', defense: [], situation: 7 }]) {
    const play = normalizePlay(src);
    assert.deepEqual(validatePlay(play), []);
    assert.equal(play.offense.formationId, 'gun_trips_r');
    assert.equal(play.defense.coverageId, 'cover3');
    assert.equal(play.situation.losX, DEFAULT_SITUATION.losX);
  }
});

test('normalizePlay is the identity on a complete play and never mutates its input', () => {
  const play = deepFreeze(defaultPlay());
  const norm = normalizePlay(play);
  assert.notEqual(norm, play);
  assert.deepEqual(norm, play);
  assert.equal(JSON.stringify(norm), JSON.stringify(play), 'same key order too, so saved files do not churn');
  assert.equal(JSON.stringify(normalizePlay(norm)), JSON.stringify(norm));
});

test('normalizePlay loads older / partial JSON', () => {
  const full = clonePlay(defaultPlay());
  // An "older" save: no version, variance, params or tags; thin players; a stale defense with no assignments.
  const old = {
    name: 'My old play',
    seed: 77,
    situation: { losX: 60, ballY: 'R' },
    offense: {
      personnel: '11',
      formationId: 'gun_trips_r',
      players: full.offense.players.map((p) => ({ id: p.id, pos: p.pos, align: p.align, onLine: p.onLine, role: p.role, route: p.route, attrs: { spd: 99 } })),
      qb: { progression: [{ targetId: 'Z' }, { targetId: 'GHOST' }, { targetId: 'LT' }] },
    },
    defense: { coverageId: 'tampa2', players: full.defense.players.map((p) => ({ id: p.id, pos: p.pos, attrs: { spd: 12 } })) },
  };
  const play = normalizePlay(old);
  assert.deepEqual(validatePlay(play), []);
  assert.equal(play.version, PLAY_VERSION);
  assert.equal(play.name, 'My old play');
  assert.equal(play.seed, 77);
  assert.equal(play.situation.losX, 60);
  assert.equal(play.situation.ballY, FIELD.HASH_R);
  assert.equal(play.situation.down, 1);
  assert.deepEqual(play.variance, { ...DEFAULT_VARIANCE });
  assert.deepEqual(play.tags, []);
  assert.equal(play.defense.coverageId, 'tampa2');
  for (const p of play.offense.players) {
    assert.equal(p.attrs.spd, 99, 'kept the saved attribute');
    for (const k of ATTR_KEYS) assert.equal(typeof p.attrs[k], 'number');
    assert.ok(p.body.heightIn > 0);
    assert.equal(typeof p.name, 'string');
  }
  for (const p of play.defense.players) {
    assert.equal(p.attrs.spd, 12, 'kept the saved defender');
    assert.ok(p.assignment, 'assignment re-derived');
    assert.ok(p.align.dx > 0);
  }
  assert.deepEqual(play.offense.qb.progression.map((r) => r.targetId), ['Z'], 'unknown / routeless targets dropped');
  assert.equal(play.offense.qb.dropType, 'gun_3');
  assert.equal(play.offense.protection.scheme, 'man');
});

test('normalizePlay re-derives the defense when the coverage changes', () => {
  const play = clonePlay(defaultPlay());
  play.defense.coverageId = 'cover1';
  const norm = normalizePlay(play);
  assert.equal(norm.defense.coverageId, 'cover1');
  assert.ok(norm.defense.players.some((p) => p.assignment.type === 'man'));
  assert.deepEqual(validatePlay(norm), []);
});

test('normalizePlay keeps defensive overrides', () => {
  const play = clonePlay(defaultPlay());
  play.defense.overrides = { MIKE: { type: 'spy', targetId: 'QB', depth: 4 } };
  const norm = normalizePlay(play);
  assert.equal(norm.defense.players.find((p) => p.id === 'MIKE').assignment.type, 'spy');
  assert.deepEqual(validatePlay(norm), []);
});
