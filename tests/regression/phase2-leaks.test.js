// REGRESSION (Phase-2 adversarial audit, information lens): the reviewer's reproductions of hidden-state leaks,
// turned into tests. Each one changes or reads something NOBODY ON THE FIELD COULD SEE and requires that it has no
// effect (the differential twin-play gate is tests/integrity/no-omniscience.test.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, step, runPlayLight } from '../../src/sim/engine.js';
import { buildPlay, defaultPlay, clonePlay } from '../../src/offense/playbuilder.js';
import { evaluateTarget } from '../../src/sim/qbEval.js';

const nickel = (coverageId, conceptId) => buildPlay({ formationId: 'gun_trips_r', personnel: '11', conceptId, defense: { personnel: 'nickel', frontId: 'over', coverageId } });

test('an option route: the quarterback does not know the receiver\'s choice before a break could have been seen', () => {
  let checked = 0;
  for (const [conceptId, coverageId] of [['stick', 'cover3'], ['stick', 'cover1'], ['hoss_y_juke', 'cover3']]) {
    const play = nickel(coverageId, conceptId);
    for (let seed = 1; seed <= 3; seed++) {
      const w = createWorld(play, { seed, record: false });
      const optIdx = w.players.findIndex((p) => p.team === 'O' && p.brain.rr && p.brain.rr.alts);
      assert.ok(optIdx >= 0, `${conceptId} has an option runner`);
      const rr = w.players[optIdx].brain.rr;
      while (w.phase === 'presnap' || (w.phase === 'live' && !rr.opt)) step(w);
      if (!rr.opt || w.phase !== 'live') continue;
      const a = evaluateTarget(w, optIdx, {}, {});
      const ax = a.aimX;
      const ay = a.aimY;
      const ac = a.compProb;
      // flip the receiver's private choice only: no body has moved
      const other = (rr.alt + 1) % rr.alts.length;
      rr.alt = other;
      rr.wps = rr.alts[other];
      rr.opt.choice = other;
      const b = evaluateTarget(w, optIdx, {}, {});
      assert.ok(Math.hypot(ax - b.aimX, ay - b.aimY) < 1e-9 && Math.abs(ac - b.compProb) < 1e-9,
        `${conceptId} vs ${coverageId} seed ${seed}: the aim point moved ${Math.hypot(ax - b.aimX, ay - b.aimY).toFixed(2)} yd on a choice he cannot have seen`);
      checked++;
    }
  }
  assert.ok(checked >= 6, `option decisions checked: ${checked}`);
});

test('a scramble: zone defenders do not leave their coverage on the quarterback\'s private decision to run', () => {
  let scrambles = 0;
  let early = 0;
  for (const coverageId of ['cover3', 'tampa2', 'cover2', 'quarters_match', 'cover6']) {
    for (const conceptId of ['dagger', 'mesh', 'smash', 'y_cross']) {
      // (final pass, phase 4: 20 seeds instead of 8. With the quarterback no longer pulling throws down for blocked
      // rushers he scrambles less often, and 8 seeds produced only 2 scrambles; the assertions are unchanged.)
      for (let seed = 1; seed <= 20; seed++) {
        const w = createWorld(nickel(coverageId, conceptId), { seed, record: false });
        let st = -1;
        while (w.phase !== 'dead' && w.tick < 1900) {
          step(w);
          if (st < 0 && w.qb.scramble) { st = w.tick; scrambles++; }
          // a quarter of a second after he decided - less than any defender's reaction time plus the time it takes
          // him to get anywhere: nobody can have seen a scramble yet unless he had already left the pocket
          if (st >= 0 && w.tick === st + 15 && w.phase === 'live') {
            const q = w.players[w.qb.idx];
            const visible = q.x > w.losX - 1 || (Math.abs(q.y - w.ballY) > 7 && q.speed > 4);
            const gone = w.players.filter((p) => p.team === 'D' && p.state === 'pursue' && p.assignment && (p.assignment.type === 'zone' || p.assignment.type === 'match'));
            if (gone.length > 0 && !visible) early++;
          }
        }
      }
    }
  }
  assert.ok(scrambles >= 3, `scrambles seen: ${scrambles}`);
  assert.equal(early, 0, `plays in which zone defenders were already chasing a quarterback who was still in the pocket: ${early}/${scrambles}`);
});

test('editing a zone landmark in place is the same as building the play afresh (no cache keyed on object identity)', () => {
  const sig = (r) => `${JSON.stringify(r.result)}|${r.events.length}`;
  const play = defaultPlay();
  let changed = 0;
  for (let seed = 1; seed <= 10; seed++) {
    const p1 = clonePlay(play);
    const before = sig(runPlayLight(p1, seed));
    for (const d of p1.defense.players) {
      const a = d.assignment;
      if (a && a.type === 'zone' && a.landmark && a.landmark.dx < 14) {
        a.landmark.dy += 6;
        a.landmark.dx += 3;
        if (a.bounds) { a.bounds.dy0 += 6; a.bounds.dy1 += 6; }
      }
    }
    const inPlace = sig(runPlayLight(p1, seed));
    const fresh = sig(runPlayLight(JSON.parse(JSON.stringify(p1)), seed));
    assert.equal(inPlace, fresh, `seed ${seed}: the edited object and a deep copy of it play differently`);
    if (inPlace !== before) changed++;
  }
  assert.ok(changed >= 5, `the edit itself matters (${changed}/10 seeds changed)`);
});
