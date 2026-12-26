// Defensive Conflict Analyzer (src/analysis/conflict.js): which defenders a route combination puts in a bind, who
// comes open for each choice, and the counterfactual that measures those choices with the real engine.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { buildPlay, clonePlay, validatePlay } from '../../src/offense/playbuilder.js';
import { runPlay } from '../../src/sim/engine.js';
import { playSeed } from '../../src/analysis/montecarlo.js';
import {
  analyzeConflicts, counterfactualVariants, measureCounterfactual, summarizeCounterfactual, severityLabel, conflictKindLabel,
  CONFLICT_KINDS, CONFLICT_DEFAULTS, COUNTERFACTUAL_ZONE,
} from '../../src/analysis/conflict.js';

function matchup(conceptId, coverageId, extra) {
  return buildPlay({ conceptId, defense: { coverageId }, ...(extra || {}) });
}

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

function routeOf(play, id) {
  return play.offense.players.find((p) => p.id === id).route.name;
}

function has(c, ...ids) {
  return ids.every((id) => c.receiverIds.indexOf(id) >= 0);
}

function checkShape(a) {
  assert.equal(a.ok, true);
  let last = Infinity;
  for (const c of a.conflicts) {
    assert.ok(CONFLICT_KINDS.indexOf(c.kind) >= 0, `kind ${c.kind}`);
    assert.ok(c.severity >= 0 && c.severity <= 100 && Number.isInteger(c.severity));
    assert.ok(c.severity <= last, 'conflicts are sorted by severity');
    last = c.severity;
    assert.equal(c.severityLabel, severityLabel(c.severity));
    assert.ok(c.window.t0 <= c.window.t1);
    assert.ok(c.peak.tThrow < c.peak.t, 'the ball is released before it arrives');
    assert.ok(c.receiverIds.length >= 2 && c.defenderIds.indexOf(c.defenderId) >= 0);
    assert.ok(c.options.length >= 1);
    for (const o of c.options) {
      assert.ok(Number.isFinite(o.openYards) && o.openYards >= 0);
      assert.ok(Number.isFinite(o.openAt) && Number.isFinite(o.spot.dx) && Number.isFinite(o.spot.dy));
      assert.ok(c.receiverIds.indexOf(o.opens) >= 0 && typeof o.label === 'string' && o.label.length > 5);
    }
    assert.ok(Number.isFinite(c.geometry.margin) && Number.isFinite(c.geometry.separation));
    assert.ok(c.geometry.threats.length >= 2 && Number.isFinite(c.geometry.defender.x));
    assert.ok(c.title.length > 5 && c.text.length > 40 && c.headline.length > 10);
    assert.ok(!/NaN|undefined|Infinity/.test(c.text + c.title + c.headline), c.text);
  }
  assert.ok(a.summary.headline.length > 10 && !/NaN|undefined/.test(a.summary.headline + a.summary.lines.join(' ')));
}

test('Smash vs Cover 2 flags the corner high-low: the cloud corner between the corner route and the hitch', () => {
  const play = matchup('smash', 'cover2');
  const a = analyzeConflicts(play);
  checkShape(a);
  const c = a.conflicts.find((x) => x.kind === 'high_low' && /^hard_flat/.test(x.zoneId));
  assert.ok(c, 'a hard-flat (cloud) corner is in a high-low bind');
  assert.equal(c.role, 'cloud corner');
  assert.equal(c.defenderId, 'CB2');
  assert.equal(routeOf(play, c.receiverIds[0]), 'corner', 'the high route is the corner');
  assert.equal(routeOf(play, c.receiverIds[1]), 'hitch', 'the low route is the hitch');
  assert.ok(c.geometry.threats[0].depth - c.geometry.threats[1].depth >= CONFLICT_DEFAULTS.hiLoDepth);
  assert.ok(c.geometry.margin > 0, 'he cannot cover both');
  // each choice opens the other route
  assert.deepEqual(c.options.map((o) => [o.takes, o.opens]), [[c.receiverIds[0], c.receiverIds[1]], [c.receiverIds[1], c.receiverIds[0]]]);
  assert.ok(c.options.every((o) => o.openYards >= CONFLICT_DEFAULTS.openMin));
  assert.match(c.text, /sinks with the corner/);
  assert.match(c.text, /jumps the hitch/);
});

test('Flood vs Cover 3 flags the flat defender: curl-flat player between the out and the flat', () => {
  const play = matchup('flood', 'cover3');
  const a = analyzeConflicts(play);
  checkShape(a);
  const c = a.conflicts.find((x) => x.kind === 'high_low' && /flat/.test(x.zoneId) && has(x, 'H', 'Y'));
  assert.ok(c, 'the flat defender is high-lowed by the out and the flat');
  assert.equal(c.defenderId, 'NB');
  assert.match(c.role, /flat defender/);
  assert.equal(routeOf(play, c.receiverIds[0]), 'out');
  assert.equal(routeOf(play, c.receiverIds[1]), 'flat');
  // mirrored formation: the bind follows the concept to the other side
  const m = analyzeConflicts(matchup('flood', 'cover3', { formationId: 'gun_trips_l' }));
  const cm = m.conflicts.find((x) => x.kind === 'high_low' && /flat_L$/.test(x.zoneId) && has(x, 'H', 'Y'));
  assert.ok(cm, 'mirrored: the left flat defender is flagged');
  assert.ok(Math.abs(cm.severity - c.severity) <= 10);
});

test('Mesh vs man coverage flags the rub', () => {
  const play = matchup('mesh', 'cover1');
  const a = analyzeConflicts(play);
  checkShape(a);
  const c = a.conflicts.find((x) => x.kind === 'rub');
  assert.ok(c, 'a rub is flagged');
  assert.ok(has(c, 'X', 'H'), 'by the two crossers');
  const d = play.defense.players.find((p) => p.id === c.defenderId);
  assert.equal(d.assignment.type, 'man');
  assert.equal(d.assignment.targetId, c.receiverIds[0], 'the picked defender is in man on the first receiver');
  assert.ok(c.geometry.separation <= CONFLICT_DEFAULTS.rubDist && c.geometry.crossingAngle >= CONFLICT_DEFAULTS.rubAngle);
  assert.ok(c.geometry.mesh.depth <= CONFLICT_DEFAULTS.rubMaxDepth);
  assert.equal(c.options[0].id, 'trail');
  assert.ok(c.options[0].openYards > 0);
  assert.equal(c.options[1].id, 'switch');
  assert.equal(c.kind, 'rub');
  assert.equal(conflictKindLabel('rub'), 'Pick / rub');
  // the same concept against zone has no man defender to pick
  assert.equal(analyzeConflicts(matchup('mesh', 'cover3')).conflicts.filter((x) => x.kind === 'rub').length, 0);
  // leverage mismatches are reported apart from the conflicts
  assert.ok(a.mismatches.length > 0);
  for (const m of a.mismatches) {
    assert.equal(m.kind, 'leverage');
    assert.ok((m.breakDir === 'in' && m.leverage === 'outside') || (m.breakDir === 'out' && m.leverage === 'inside'));
    assert.ok(m.openYards >= CONFLICT_DEFAULTS.levMinOpen && m.text.length > 40);
  }
});

test('Dagger vs Cover 3 flags the hook / curl defender', () => {
  const play = matchup('dagger', 'cover3');
  const a = analyzeConflicts(play);
  checkShape(a);
  const hooks = a.conflicts.filter((x) => /^hook/.test(x.zoneId) && x.kind === 'high_low');
  assert.ok(hooks.length > 0, 'a hook defender is in a high-low bind');
  assert.ok(hooks.every((x) => x.defenderId === 'MIKE' || x.defenderId === 'WILL'));
  assert.ok(hooks.some((x) => has(x, 'H')), 'the shallow cross is half of it');
  assert.ok(hooks.every((x) => /hook defender/.test(x.role)));
});

test('Four verticals vs Cover 3 flags the free safety: three deep against four verticals', () => {
  const play = matchup('four_verticals', 'cover3');
  const a = analyzeConflicts(play);
  checkShape(a);
  const c = a.conflicts.find((x) => x.defenderIds.indexOf('FS') >= 0);
  assert.ok(c, 'the free safety is in a conflict');
  assert.equal(c.kind, 'seam');
  assert.equal(c.deep, true);
  assert.equal(routeOf(play, c.receiverIds[0]), 'seam', 'a seam route splits the deep middle and a deep third');
  const fs = c.options.find((o) => o.by === 'FS');
  assert.ok(fs && fs.opens !== c.receiverIds[0] && fs.openYards >= CONFLICT_DEFAULTS.openMin, 'if the free safety takes the seam, another vertical opens');
  assert.equal(c.options.length, 2);
  assert.ok(c.options.every((o) => o.takes === c.receiverIds[0]));
  assert.equal(new Set(c.receiverIds).size, 3, 'the seam route and the two routes holding the defenders');
});

test('a play with a single route flags nothing (any coverage)', () => {
  for (const coverageId of ['cover3', 'cover2', 'cover1', 'quarters_match', 'cover0', 'tampa2']) {
    for (const keep of ['Z', 'H', 'Y']) {
      const play = matchup('dagger', coverageId);
      for (const p of play.offense.players) {
        if (p.route && p.id !== keep) { p.route = null; p.role = 'block'; }
      }
      const a = analyzeConflicts(play);
      assert.equal(a.ok, true);
      assert.equal(a.receivers.length, 1);
      assert.deepEqual(a.conflicts, [], `${coverageId} / ${keep}`);
      assert.match(a.summary.headline, /no defender is put in a bind/);
    }
  }
  // no route at all
  const none = matchup('dagger', 'cover3');
  for (const p of none.offense.players) if (p.route) { p.route = null; p.role = 'block'; }
  const a = analyzeConflicts(none);
  assert.deepEqual(a.conflicts, []);
  assert.deepEqual(a.mismatches, []);
  // garbage in
  assert.equal(analyzeConflicts(null).ok, false);
  assert.equal(analyzeConflicts({}).ok, false);
});

test('determinism: same play -> identical analysis; the seed and the per-play variance do not change it; the play is not mutated', () => {
  for (const [concept, cov] of [['smash', 'cover2'], ['flood', 'cover3'], ['mesh', 'cover1'], ['dagger', 'cover3'], ['four_verticals', 'cover3']]) {
    const play = deepFreeze(matchup(concept, cov));
    const before = JSON.stringify(play);
    const a = JSON.stringify(analyzeConflicts(play, { tracks: true }));
    const b = JSON.stringify(analyzeConflicts(play, { tracks: true }));
    assert.equal(a, b);
    assert.equal(JSON.stringify(play), before);
    const other = clonePlay(play);
    other.seed = 987654;
    other.variance = { performance: 1, reaction: 1, alignment: 0, qbAccuracy: 1, recognition: 1, rush: 1, execution: 1 };
    assert.equal(JSON.stringify(analyzeConflicts(other, { tracks: true })), a, 'the design analysis is seed-independent');
  }
});

test('the thresholds are live, and the defender\'s own attributes feed the cannot-cover-both margin', () => {
  const play = matchup('flood', 'cover3');
  const base = analyzeConflicts(play);
  assert.equal(analyzeConflicts(play, { tune: { openMin: 50 } }).conflicts.filter((c) => c.kind !== 'rub').length, 0);
  assert.ok(analyzeConflicts(play, { tune: { horizon: 1.5 } }).conflicts.length < base.conflicts.length);
  const find = (a) => a.conflicts.find((x) => x.defenderId === 'NB' && has(x, 'H', 'Y'));
  const c0 = find(base);
  // margin = separation - 2 x cover radius - the two breaks (rounded figures)
  assert.ok(Math.abs(c0.geometry.margin - (c0.geometry.separation - 2 * c0.geometry.coverRadius - c0.geometry.breakYards[0] - c0.geometry.breakYards[1])) < 0.25);
  const slow = clonePlay(play);
  const nb = slow.defense.players.find((p) => p.id === 'NB');
  nb.attrs.rea = 20; nb.attrs.acc = 20; nb.attrs.spd = 30;
  const c1 = find(analyzeConflicts(slow));
  assert.ok(c1, 'a slower flat defender is still in the bind');
  assert.ok(c1.geometry.reaction > c0.geometry.reaction);
  assert.ok(c1.geometry.maxSpeed < c0.geometry.maxSpeed);
  assert.ok(c1.geometry.breakYards[0] + c1.geometry.breakYards[1] < c0.geometry.breakYards[0] + c0.geometry.breakYards[1], 'he breaks less far while the ball is in the air');
  assert.ok(c1.severity >= c0.severity);
});

test('over a recording: the same analysis on the recorded tracks, plus what the defender chose and where the ball went', () => {
  const play = deepFreeze(matchup('flood', 'cover3'));
  let withActual = 0;
  for (const seed of [3, 7, 11, 19]) {
    const run = runPlay(clonePlay(play), { seed });
    const frozen = JSON.stringify(run.recording);
    const a = analyzeConflicts(play, { recording: run.recording });
    assert.equal(JSON.stringify(run.recording), frozen, 'the recording is read-only');
    assert.equal(a.mode, 'recording');
    checkShape(a);
    assert.equal(JSON.stringify(analyzeConflicts(play, { recording: run.recording })), JSON.stringify(a));
    const rel = run.events.find((e) => e.type === 'throw_release');
    for (const c of a.conflicts) {
      assert.ok(c.window.t1 <= a.horizon + 1e-9, 'nothing is analysed after the play is over');
      const act = c.actual;
      assert.ok(act && typeof act.text === 'string' && act.text.length > 20 && !/NaN|undefined/.test(act.text));
      withActual++;
      assert.equal(act.threw, !!rel);
      if (rel) {
        assert.equal(act.targetId, rel.target);
        assert.ok(Math.abs(act.throwAt - rel.t) < 0.011);
        assert.equal(act.threwToConflict, c.receiverIds.indexOf(rel.target) >= 0);
      }
      if (act.chose !== null && c.kind !== 'rub') {
        assert.ok(c.receiverIds.indexOf(act.chose) >= 0 && c.receiverIds.indexOf(act.openSide) >= 0 && act.chose !== act.openSide);
        const own = act.distances.find((d) => d.id === act.chose);
        const oth = act.distances.find((d) => d.id === act.openSide);
        assert.ok(own.defenderDistance < oth.defenderDistance, 'he "chose" the route he is closer to');
      }
      assert.equal(act.threwOpenSide, !!rel && act.openSide !== null && rel.target === act.openSide);
    }
  }
  assert.ok(withActual > 0, 'at least one recorded run shows a conflict');
});

test('counterfactual variants: only the conflicted defender changes, the pre-snap picture does not', () => {
  for (const [concept, cov] of [['smash', 'cover2'], ['flood', 'cover3'], ['four_verticals', 'cover3'], ['mesh', 'cover1']]) {
    const play = deepFreeze(matchup(concept, cov));
    const a = analyzeConflicts(play);
    for (const c of a.conflicts) {
      const vs = counterfactualVariants(play, c);
      assert.equal(vs[0].id, 'base');
      assert.equal(JSON.stringify(vs[0].play), JSON.stringify(play));
      assert.ok(vs.length >= 2, `${c.id} has something to test`);
      for (const v of vs.slice(1)) {
        assert.deepEqual(validatePlay(v.play), [], `${c.id} / ${v.id} is a valid play`);
        assert.equal(JSON.stringify(v.play.offense), JSON.stringify(play.offense));
        const changed = [];
        for (let i = 0; i < play.defense.players.length; i++) {
          const p0 = play.defense.players[i];
          const p1 = v.play.defense.players[i];
          assert.deepEqual(p1.align, p0.align, 'alignments are kept');
          if (JSON.stringify(p1.assignment) !== JSON.stringify(p0.assignment)) changed.push(p1.id);
        }
        if (c.kind === 'rub') {
          assert.deepEqual(changed.slice().sort(), c.defenderIds.slice().sort(), 'a switch trades the two man assignments');
        } else {
          assert.deepEqual(changed, [v.defenderId]);
          assert.ok(c.defenderIds.indexOf(v.defenderId) >= 0);
          const z = v.play.defense.players.find((p) => p.id === v.defenderId).assignment;
          const o = c.options.find((x) => x.id === v.id);
          assert.equal(z.type, 'zone');
          assert.equal(z.zone, 'custom');
          assert.ok(Math.abs(z.landmark.dx - Math.max(1, o.spot.dx)) < 0.011 && Math.abs(z.landmark.dy - o.spot.dy) < 0.011, 'the landmark is the route he takes');
          assert.equal(z.width, COUNTERFACTUAL_ZONE.width);
        }
      }
    }
    for (const m of a.mismatches) {
      const vs = counterfactualVariants(play, m);
      assert.equal(vs.length, 2);
      const d = vs[1].play.defense.players.find((p) => p.id === m.defenderId).assignment;
      assert.notEqual(d.leverage, m.leverage);
    }
  }
});

test('counterfactual measurement: the real engine, the same seeds for every choice, statistics from completed plays only', () => {
  const play = deepFreeze(matchup('flood', 'cover3'));
  const a = analyzeConflicts(play);
  const c = a.conflicts[0];
  const n = 6;
  const m = measureCounterfactual(play, c, { n, seedBase: 4242 });
  assert.equal(JSON.stringify(measureCounterfactual(play, c, { n, seedBase: 4242 })), JSON.stringify(m), 'deterministic');
  assert.equal(m.n, n);
  assert.equal(m.variants.length, 1 + c.options.length);
  assert.equal(m.lines.length, m.variants.length);
  assert.ok(m.verdict.length > 20 && /small sample/.test(m.verdict));
  // the base variant is exactly the engine on the play as called, on montecarlo's seeds
  let yards = 0;
  let targets = 0;
  for (let i = 0; i < n; i++) {
    const r = runPlay(clonePlay(play), { seed: playSeed(4242, i), record: 'light' }).result;
    yards += r.yards;
    if (r.targetId === c.receiverIds[0] && r.outcome !== 'throwaway') targets++;
  }
  assert.ok(Math.abs(m.variants[0].yardsPerPlay - yards / n) < 0.006);
  assert.equal(m.variants[0].receivers[c.receiverIds[0]].targets, targets);
  for (const v of m.variants) {
    assert.equal(v.n, n);
    for (const id of c.receiverIds) {
      const e = v.receivers[id];
      assert.ok(e.completions <= e.targets && e.targets <= v.n);
    }
  }
  // summarize is a pure function of the rows: half the rows -> half the plays
  const s = summarizeCounterfactual(c, [{ id: 'base', label: 'As called', rows: [] }]);
  assert.equal(s.n, 0);
  assert.equal(s.variants[0].yardsPerPlay, 0);
  assert.match(s.lines[0], /no plays completed/);
});

test('module rules: pure and deterministic source', () => {
  const src = readFileSync(new URL('../../src/analysis/conflict.js', import.meta.url), 'utf8');
  assert.ok(!/Math\.random|Date\.now|performance\.now|new Date\(/.test(src));
  assert.ok(!/export\s+default|export\s+\*|import\s+\*|import\(/.test(src));
  assert.ok(!/\bdocument\.|\bprocess\.|\bglobalThis\b|\brequire\(/.test(src));
});
