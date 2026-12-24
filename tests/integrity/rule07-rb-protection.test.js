// SIMULATION INTEGRITY RULE 7 (SPEC section 16):
//   "A running back assigned to pass protection cannot simultaneously execute an immediate receiving route."
//
// The back's job is set by his role in the PlayConfig; the tests watch what his body does (true positions, the
// recorded `engagedWith` contact field) and who the ball is thrown to:
//   (a) role 'block' (even with a route still drawn on him and still listed as the checkdown): he never crosses the
//       line of scrimmage before the ball is out and is never the target - against a 4-man rush and against blitzes;
//   (b) role 'check_release': he first checks his protection, so he crosses the line LATER than the same back running
//       the same route with role 'route', by at least the check time (route.releaseDelay, 0.9 s), and during the
//       check time he is still in the backfield while the pure route runner is already well on his way;
//   (c) role 'check_release' with a six-man pressure (two blitzing linebackers: one more rusher than the five linemen
//       can take): he has a man to block, so he stays in - he does not release into the route, and he is seen
//       actually engaging a rusher. Without the blitz the very same back does release. (Against six rushers a
//       quarterback with receivers throws hot in about 1.2 s - before the check time is even over - so for (c) the
//       four receivers wear ineligible numbers and the back is not a read: the ball stays in the pocket long enough to
//       see what the back does. The defence cannot know that.)
// A simulator that lets the back "count" as a protector while his marker runs the route fails (a) and (c); one that
// ignores the check fails (b).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DT, defaultPlay, slowQb, routeLab, withRoute, withRole, withoutRead, withOverrides, withCoverage, clonePlay, trace, runPlay,
  lastHeldTick, cleanRouteTick, firstTick, releaseTickOf, eventTick, recIdx, seedList, mean, fraction, fmt, ticksOf,
} from './helpers.js';

const SEEDS = seedList(24, 7700);
const CHECK_SEC = 0.9;

/** The demo play with the back on a flat route to the left (out of the backfield and across the line). */
function withBackRoute(play, role, releaseDelay) {
  const p = withRoute(play, 'RB', 'flat', { side: 'L', role, releaseDelay });
  return p;
}

function sixManPressure(play) {
  return withOverrides(play, {
    WILL: { type: 'blitz', lane: 'B_L', delay: 0 },
    MIKE: { type: 'blitz', lane: 'A_R', delay: 0 },
  });
}

test('rule 7a: a back with role "block" never leaves the backfield before the throw and is never the target', (t) => {
  // He keeps a drawn route and stays in the progression as the checkdown: the ASSIGNMENT must win.
  const variants = {
    'cover 3, 4-man rush': (p) => p,
    'cover 1, 4-man rush': (p) => withCoverage(p, 'cover1'),
    'cover 0 blitz': (p) => withCoverage(p, 'cover0_blitz'),
    'six-man pressure': (p) => sixManPressure(p),
  };
  let plays = 0;
  let throws = 0;
  for (const [name, make] of Object.entries(variants)) {
    let p = withBackRoute(defaultPlay(), 'route', 0);
    p = make(p);
    p = withRole(p, 'RB', 'block'); // route object stays on the player, progression still lists him
    assert.ok(p.offense.players.find((q) => q.id === 'RB').route, 'premise: the route is still drawn on the blocking back');
    assert.ok(p.offense.qb.progression.some((r) => r.targetId === 'RB'), 'premise: the back is still listed in the progression');
    for (const seed of SEEDS.slice(0, 12)) {
      const tr = trace(p, seed, ['RB']);
      plays++;
      const held = lastHeldTick(tr);
      let maxX = -Infinity;
      for (let k = 0; k <= held; k++) if (tr.tr.RB.x[k] > maxX) maxX = tr.tr.RB.x[k];
      assert.ok(maxX <= tr.losX + 0.5, `${name}, seed ${seed}: the blocking back was ${fmt(maxX - tr.losX)} yd past the line of scrimmage before the ball was out`);
      for (const e of tr.events) {
        if (e.type === 'throw_release') {
          throws++;
          assert.notEqual(e.target, 'RB', `${name}, seed ${seed}: the ball was thrown to a back assigned to pass protection`);
        }
        if (e.type === 'throw_commit' || e.type === 'catch') assert.notEqual(e.target === undefined ? e.actor : e.target, 'RB', `${name}, seed ${seed}: ${e.type} involves the blocking back`);
      }
      assert.notEqual(tr.result.targetId, 'RB');
      assert.notEqual(tr.result.receiverId, 'RB');
    }
  }
  t.diagnostic(`${plays} plays, ${throws} passes thrown, none to the blocking back`);
});

test('rule 7b: check-release costs the check time - he crosses the line at least 0.8 s later than as a pure route runner', (t) => {
  const base = slowQb(defaultPlay()); // cover 3, 4-man rush: nobody for the back to block, so he will release
  const routePlay = withoutRead(withBackRoute(base, 'route', 0), 'RB');
  const checkPlay = withoutRead(withBackRoute(base, 'check_release', CHECK_SEC), 'RB');
  const rows = [];
  for (const seed of SEEDS) {
    const a = trace(routePlay, seed, ['RB'], 4.5);
    const b = trace(checkPlay, seed, ['RB'], 4.5);
    const cross = (tr) => firstTick(0, tr.n - 1, (k) => tr.tr.RB.x[k] > tr.losX);
    const ca = cross(a);
    const cb = cross(b);
    // Progress along the route while the checker is still checking: distance from the snap spot at 0.9 s.
    const k = ticksOf(CHECK_SEC);
    const moved = (tr) => Math.hypot(tr.tr.RB.x[k] - tr.tr.RB.x[0], tr.tr.RB.y[k] - tr.tr.RB.y[0]);
    const depthAtCheck = b.tr.RB.x[k] - b.losX;
    rows.push({
      seed, ca, cb,
      clean: cleanRouteTick(a, ca, 'RB') && cleanRouteTick(b, cb, 'RB'),
      routeClean: cleanRouteTick(a, ca, 'RB'),
      movedRoute: moved(a),
      movedCheck: moved(b),
      depthAtCheck,
    });
  }
  const routeOk = rows.filter((r) => r.routeClean);
  assert.ok(routeOk.length >= rows.length * 0.9, 'the pure route runner must get across the line of scrimmage');
  const clean = rows.filter((r) => r.clean);
  assert.ok(clean.length >= rows.length * 0.6, `only ${clean.length}/${rows.length} seeds saw the check-release back cross the line before the ball was thrown to him or the play ended`);
  const delay = clean.map((r) => (r.cb - r.ca) * DT);
  t.diagnostic(`crosses the line: route ${fmt(mean(clean.map((r) => r.ca)) * DT)} s, check-release ${fmt(mean(clean.map((r) => r.cb)) * DT)} s (delay mean ${fmt(mean(delay))} s, min ${fmt(Math.min(...delay))} s); moved by 0.9 s: route ${fmt(mean(rows.map((r) => r.movedRoute)))} yd, check ${fmt(mean(rows.map((r) => r.movedCheck)))} yd`);
  for (let i = 0; i < clean.length; i++) {
    assert.ok(delay[i] >= CHECK_SEC - 0.1, `seed ${clean[i].seed}: check-release crossed the line only ${fmt(delay[i])} s after the pure route (check time is ${CHECK_SEC} s)`);
  }
  // While he checks he is not running the route: still clearly behind the line, and far behind the route runner's progress.
  for (const r of rows) {
    assert.ok(r.depthAtCheck <= -2.5, `seed ${r.seed}: at ${CHECK_SEC} s the check-release back is already ${fmt(r.depthAtCheck)} yd from the line`);
  }
  assert.ok(mean(rows.map((r) => r.movedRoute - r.movedCheck)) >= 2.5, `at ${CHECK_SEC} s the route runner is only ${fmt(mean(rows.map((r) => r.movedRoute - r.movedCheck)))} yd further along than the checking back`);
});

test('rule 7c: with a six-man pressure the check-release back stays in and blocks; without it he releases', (t) => {
  const withBack = withBackRoute(defaultPlay(), 'check_release', CHECK_SEC);
  const backCfg = withBack.offense.players.find((q) => q.id === 'RB');
  // route lab for the four receivers; the back keeps his real number, role, route and protection rule
  const lab = (play) => {
    const p = routeLab(play, ['X', 'Z', 'H', 'Y']);
    const rb = p.offense.players.find((q) => q.id === 'RB');
    rb.role = backCfg.role;
    rb.route = clonePlay(backCfg.route);
    rb.block = clonePlay(backCfg.block);
    return p;
  };
  const calm = lab(withBack);
  const blitz = lab(sixManPressure(withBack));
  assert.equal(blitz.offense.players.find((q) => q.id === 'RB').role, 'check_release');
  // premise: the pressure really is six rushers
  const rushers = blitz.defense.players.filter((d) => d.assignment.type === 'rush' || d.assignment.type === 'blitz').length;
  assert.equal(rushers, 6);

  const rows = [];
  for (const seed of SEEDS) {
    const a = trace(calm, seed, ['RB'], 4.5);
    const crossCalm = firstTick(0, a.n - 1, (k) => a.tr.RB.x[k] > a.losX);
    const r = runPlay(blitz, { seed });
    const rec = r.recording;
    const rb = recIdx(rec, 'RB');
    const stride = rec.meta.stride;
    const rel = releaseTickOf(r.events);
    const scr = eventTick(r.events, 'scramble');
    let held = rec.frames.length - 1;
    if (rel >= 0) held = Math.min(held, rel - 1);
    if (scr >= 0) held = Math.min(held, scr - 1);
    let crossed = false;
    let engaged = false;
    for (let k = 0; k <= held; k++) {
      const f = rec.frames[k].p;
      if (f[rb * stride] > rec.meta.losX) crossed = true;
      if (f[rb * stride + 6] >= 11) engaged = true; // locked up with a defender
    }
    // "Comparable": the ball was still in the pocket at the moment the unthreatened back had already crossed the line.
    const comparable = crossCalm >= 0 && held >= crossCalm;
    const xThen = comparable ? rec.frames[crossCalm].p[rb * stride] - rec.meta.losX : NaN;
    rows.push({ seed, crossCalm, calmClean: cleanRouteTick(a, crossCalm, 'RB'), crossed, engaged, comparable, xThen, held });
  }
  const calmReleased = fraction(rows, (r) => r.calmClean && r.crossCalm <= ticksOf(3.0));
  const released = fraction(rows, (r) => r.crossed);
  const stayedIn = fraction(rows, (r) => !r.crossed && (r.engaged || (r.comparable && r.xThen <= -1.5)));
  t.diagnostic(`no blitz: released across the line by 3.0 s in ${fmt(100 * calmReleased, 0)} % of seeds (mean ${fmt(mean(rows.filter((r) => r.crossCalm >= 0).map((r) => r.crossCalm)) * DT)} s); six-man pressure: released ${fmt(100 * released, 0)} %, engaged a rusher ${fmt(100 * fraction(rows, (r) => r.engaged), 0)} %, demonstrably stayed in ${fmt(100 * stayedIn, 0)} %; ball held ${fmt(mean(rows.map((r) => r.held)) * DT)} s`);

  // Without a threat he does what check-release says: he releases.
  assert.ok(calmReleased >= 0.75, `with nobody to block the check-release back got out in only ${fmt(100 * calmReleased, 0)} % of seeds`);
  // With a rusher in his gap he does not leave before the ball is out ...
  assert.ok(released <= 0.1, `the back released into his route in ${fmt(100 * released, 0)} % of seeds although an extra rusher was coming`);
  // ... and that is because he is protecting, not because the play ended early: he is seen blocking a rusher, or he
  // is still in the backfield at the very moment he would otherwise have been across the line.
  assert.ok(stayedIn >= 0.8, `the back demonstrably stayed in to block in only ${fmt(100 * stayedIn, 0)} % of seeds`);
  assert.ok(fraction(rows, (r) => r.engaged) >= 0.5, `the back engaged a rusher in only ${fmt(100 * fraction(rows, (r) => r.engaged), 0)} % of six-man pressures`);
});

test('rule 7: the roles are mutually exclusive in the config the engine runs (a blocking back is not an eligible target)', () => {
  // Black-box restatement of the rule on one play: same seed, three roles, three different physical behaviours.
  const seed = SEEDS[0];
  const base = slowQb(defaultPlay());
  const at = ticksOf(1.2);
  const xAt = (play) => {
    const tr = trace(play, seed, ['RB'], 1.3);
    return tr.tr.RB.x[Math.min(at, tr.n - 1)] - tr.tr.RB.x[0];
  };
  const asRoute = xAt(withoutRead(withBackRoute(base, 'route', 0), 'RB'));
  const asCheck = xAt(withoutRead(withBackRoute(base, 'check_release', CHECK_SEC), 'RB'));
  const asBlock = xAt(withRole(clonePlay(withBackRoute(base, 'route', 0)), 'RB', 'block'));
  // By 1.2 s the route runner has gained clearly more ground than the back who had to check or block.
  assert.ok(asRoute - asCheck >= 1.5, `route ${fmt(asRoute)} yd vs check-release ${fmt(asCheck)} yd downfield at 1.2 s`);
  assert.ok(asRoute - asBlock >= 1.5, `route ${fmt(asRoute)} yd vs block ${fmt(asBlock)} yd downfield at 1.2 s`);
});
