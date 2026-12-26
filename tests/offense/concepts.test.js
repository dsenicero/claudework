import test from 'node:test';
import assert from 'node:assert/strict';
import { FIELD } from '../../src/core/constants.js';
import { FORMATIONS, buildAlignment, receiverNumbering } from '../../src/offense/formations.js';
import { CONCEPTS, CONCEPT_IDS, getConcept, listConcepts, applyConcept, dropTypeFor, resolveProtection, protectionLabel } from '../../src/offense/concepts.js';
import { getRouteTemplate, routeLength } from '../../src/offense/routes.js';
import { checkFormation, eligibleReceivers } from '../../src/offense/legality.js';

const OWNER = ['dagger', 'mesh', 'flood', 'smash', 'four_verticals', 'stick', 'drive', 'levels', 'mills', 'y_cross', 'sail', 'scissors', 'shallow_cross', 'hank', 'spacing', 'hoss_y_juke'];
const KINDS = ['read', 'hot', 'alert', 'checkdown'];
const MODES = ['pure', 'half_field', 'high_low', 'defender_key', 'coverage'];
const SCHEMES = ['man', 'slide_l', 'slide_r', 'half_slide_l', 'half_slide_r', 'max'];
const DROPS = ['gun_quick', 'gun_3', 'gun_5', 'uc_3', 'uc_5', 'uc_7', 'pistol'];
const byId = (players) => Object.fromEntries(players.map((p) => [p.id, p]));

test('the sixteen preset concepts exist with valid route templates', () => {
  assert.deepEqual(CONCEPT_IDS, OWNER);
  assert.equal(listConcepts().length, 16);
  for (const c of CONCEPTS) {
    assert.ok(c.name && c.doc.length > 40, c.id);
    assert.ok(MODES.includes(c.progressionMode), c.id);
    assert.ok(['quick', 'medium', 'deep'].includes(c.drop));
    assert.ok(c.jobs.length >= 5, c.id);
    const tags = new Set();
    for (const j of c.jobs) {
      assert.ok(getRouteTemplate(j.route), `${c.id} ${j.route}`);
      assert.ok(j.roles.length >= 1 && j.roles.every((r) => /^(S[1-4]|W[1-4]|RB|B2)$/.test(r)));
      assert.ok(!tags.has(j.tag), `${c.id} duplicate tag ${j.tag}`);
      tags.add(j.tag);
    }
    for (const r of c.progression) {
      assert.ok(tags.has(r.tag), `${c.id} progression tag ${r.tag}`);
      assert.ok(KINDS.includes(r.kind));
    }
  }
  assert.equal(getConcept('Hoss Y-Juke').id, 'hoss_y_juke');
  assert.equal(getConcept('nope'), null);
  assert.throws(() => applyConcept(buildAlignment('gun_2x2', '11'), 'nope'));
});

test('every concept applies to every formation x personnel: >= 3 routes, valid progression, legal, in bounds', () => {
  let combos = 0;
  for (const c of CONCEPTS) {
    let formationsOk = 0;
    for (const f of FORMATIONS) {
      for (const pers of f.personnel) {
        for (const ballY of [FIELD.CENTER_Y, FIELD.HASH_L]) {
          const aligned = buildAlignment(f.id, pers, { ballY });
          const res = applyConcept(aligned, c.id, { ballY });
          const tag = `${c.id} on ${f.id} ${pers}`;
          const ids = byId(res.players);
          assert.equal(res.players.length, 11, tag);
          const routes = res.players.filter((p) => p.route);
          assert.ok(routes.length >= 3, `${tag}: ${routes.length} routes`);
          assert.ok(res.qb.progression.length >= 3, `${tag}: progression`);
          const seen = new Set();
          for (const e of res.qb.progression) {
            assert.ok(ids[e.targetId], `${tag}: target ${e.targetId}`);
            assert.ok(ids[e.targetId].route, `${tag}: target ${e.targetId} has a route`);
            assert.ok(KINDS.includes(e.kind), tag);
            assert.ok(!seen.has(e.targetId), `${tag}: duplicate target`);
            seen.add(e.targetId);
          }
          // every route runner is in the progression, and is an eligible receiver
          const elig = eligibleReceivers(res.players);
          for (const p of routes) {
            assert.ok(seen.has(p.id), `${tag}: ${p.id} not in progression`);
            assert.ok(elig.includes(p.id), tag);
            assert.ok(p.role === 'route' || p.role === 'check_release', tag);
            for (const q of p.route.points) {
              const y = ballY + p.align.dy + q.dy;
              assert.ok(y >= 1 - 1e-9 && y <= FIELD.WIDTH - 1 + 1e-9, `${tag} ${p.id} out of bounds`);
            }
          }
          for (const p of res.players) {
            if (p.pos === 'QB') assert.equal(p.role, 'qb');
            else if (p.pos === 'OL') { assert.equal(p.role, 'block'); assert.equal(p.route, null); assert.deepEqual(p.block, { rule: 'auto' }); }
            else if (!p.route) { assert.equal(p.role, 'block', tag); assert.ok(p.block); }
            // integrity rule 7 groundwork: a protector never also has an immediate route
            if (p.role === 'block') assert.equal(p.route, null);
            if (p.role === 'check_release') assert.ok(p.route.releaseDelay > 0, tag);
          }
          assert.ok(MODES.includes(res.qb.progressionMode));
          assert.ok(DROPS.includes(res.qb.dropType), tag);
          assert.ok(SCHEMES.includes(res.protection.scheme), tag);
          assert.equal(typeof res.protection.notes, 'string');
          for (const k of ['aggressiveness', 'riskTolerance', 'minSeparation', 'anticipation']) assert.equal(typeof res.qb[k], 'number');
          assert.equal(checkFormation(res.players, { ballY }).legal, true, tag);
          combos++;
        }
      }
      formationsOk++;
    }
    assert.ok(formationsOk >= 3);
  }
  assert.ok(combos > 3000);
});

test('applyConcept does not mutate its input and is deterministic', () => {
  const aligned = buildAlignment('gun_trips_r', '11');
  const snap = JSON.stringify(aligned);
  const a = applyConcept(aligned, 'mesh', {});
  assert.equal(JSON.stringify(aligned), snap);
  assert.equal(JSON.stringify(applyConcept(aligned, 'mesh', {})), JSON.stringify(a));
  assert.notEqual(a.players[0], aligned[0]);
  // re-applying another concept clears the previous routes
  const b = applyConcept(a.players, 'four_verticals', {});
  assert.deepEqual(b.players.filter((p) => p.route).map((p) => p.route.name).sort(), ['check_release', 'go', 'go', 'seam', 'skinny_post']);
});

test('DAGGER on 11 personnel Shotgun Trips is the owner\'s demonstration play', () => {
  for (const [fid, s] of [['gun_trips_r', -1], ['gun_trips_l', 1]]) {
    const aligned = buildAlignment(fid, '11', { ballY: 'M' });
    const res = applyConcept(aligned, 'dagger', { ballY: FIELD.CENTER_Y });
    const p = byId(res.players);
    const end = (pl) => pl.route.points[pl.route.points.length - 1];
    const ballDy = (pl, pt) => pl.align.dy + pt.dy; // ball-frame lateral position of a route point
    const losDepth = (pl, pt) => pl.align.dx + pt.dx; // yards beyond the LOS
    assert.deepEqual(res.assignments, { clear: 'Y', dig: 'Z', shallow: 'H', iso: 'X', check: 'RB' });
    assert.deepEqual(res.dropped, []);

    // 1. vertical clear-out by the INSIDE trips receiver (#3)
    assert.equal(receiverNumbering(aligned).roles.S3, 'Y');
    assert.equal(p.Y.route.name, 'seam');
    assert.ok(losDepth(p.Y, end(p.Y)) >= 30, 'clear-out runs deep');
    assert.ok(Math.abs(end(p.Y).dy) <= 2, 'clear-out is vertical');

    // 2. intermediate dig (~15 yd) by the outside trips receiver, breaking INSIDE beneath the clear-out
    assert.equal(p.Z.route.name, 'dig');
    const [stem, across] = p.Z.route.points;
    assert.ok(Math.abs(losDepth(p.Z, stem) - 15) < 0.01);
    assert.equal(stem.dy, 0);
    assert.equal(stem.cut, 'sharp');
    assert.ok(Math.abs(losDepth(p.Z, across) - 15) < 0.5, 'flat break');
    assert.ok(Math.abs(ballDy(p.Z, across)) < Math.abs(p.Z.align.dy) - 12, 'breaks at least 12 yards toward the middle');
    assert.equal(Math.sign(across.dy), -s, 'toward the ball');
    // beneath the clear-out: the dig crosses the seam's lateral track at 15 yards while the seam continues past 30
    const seamDy = ballDy(p.Y, end(p.Y));
    assert.ok(Math.abs(ballDy(p.Z, across)) <= Math.abs(seamDy) + 0.01, 'dig finishes inside the seam track');
    assert.ok(losDepth(p.Y, end(p.Y)) - losDepth(p.Z, across) >= 15, 'dig is well underneath the clear-out');

    // 3. shallow cross underneath by the middle trips receiver, crossing the whole formation
    assert.equal(p.H.route.name, 'shallow_cross');
    assert.equal(Math.sign(ballDy(p.H, end(p.H))), -s, 'ends on the far side of the ball');
    assert.ok(Math.abs(ballDy(p.H, end(p.H))) >= 8);
    assert.ok(losDepth(p.H, end(p.H)) <= 6 && losDepth(p.H, end(p.H)) >= 2, 'shallow');
    assert.ok(losDepth(p.Z, across) - losDepth(p.H, end(p.H)) >= 8, 'underneath the dig');

    // 4. backside isolation route by the single receiver
    assert.equal(receiverNumbering(aligned).roles.W1, 'X');
    assert.ok(['comeback', 'curl', 'dig'].includes(p.X.route.name));
    assert.ok(losDepth(p.X, p.X.route.points[0]) >= 12);
    assert.equal(Math.sign(p.X.align.dy), -s, 'X is alone on the weak side');

    // 5. running back checkdown: checks protection first, then releases
    assert.equal(p.RB.role, 'check_release');
    assert.equal(p.RB.route.name, 'check_release');
    assert.ok(p.RB.route.releaseDelay >= 0.5);
    assert.ok(losDepth(p.RB, end(p.RB)) <= 5);
    assert.ok(routeLength(p.RB.route) < routeLength(p.Z.route));

    // progression, drop and protection
    assert.deepEqual(res.qb.progression.map((e) => [e.targetId, e.kind]), [['Y', 'alert'], ['Z', 'read'], ['H', 'read'], ['X', 'read'], ['RB', 'checkdown']]);
    assert.equal(res.qb.dropType, 'gun_5');
    assert.equal(res.qb.progressionMode, 'pure');
    assert.equal(res.protection.scheme, s < 0 ? 'half_slide_l' : 'half_slide_r');
    for (const id of ['LT', 'LG', 'C', 'RG', 'RT']) assert.equal(p[id].role, 'block');
    assert.equal(res.strength, s < 0 ? 'R' : 'L');
  }
});

test('concept shapes on other formations', () => {
  const routesOf = (fid, pers, cid) => {
    const r = applyConcept(buildAlignment(fid, pers), cid, {});
    return { r, n: Object.fromEntries(r.players.filter((p) => p.route).map((p) => [p.id, p.route.name])) };
  };
  // Dagger on 2x2: slot clears, outside digs, weak slot runs the shallow, weak outside is the iso
  const d = routesOf('gun_2x2', '11', 'dagger');
  assert.deepEqual(d.n, { Y: 'seam', Z: 'dig', H: 'shallow_cross', X: 'comeback', RB: 'check_release' });
  // Mesh: the two crossers come from opposite sides and both cross the ball
  const m = applyConcept(buildAlignment('gun_2x2', '11'), 'mesh', {});
  const mp = byId(m.players);
  const over = mp[m.assignments.over];
  const under = mp[m.assignments.under];
  assert.equal(Math.sign(over.align.dy), -Math.sign(under.align.dy));
  for (const pl of [over, under]) {
    const e = pl.route.points[pl.route.points.length - 1];
    assert.equal(Math.sign(pl.align.dy + e.dy), -Math.sign(pl.align.dy));
  }
  // Smash mirrored in 2x2
  const s = routesOf('gun_spread', '10', 'smash');
  assert.deepEqual([s.n.X, s.n.Z].sort(), ['hitch', 'hitch']);
  assert.deepEqual([s.n.H, s.n.F].sort(), ['corner', 'corner']);
  // Four verticals really has four vertical stems
  const v = applyConcept(buildAlignment('gun_2x2', '11'), 'four_verticals', {});
  assert.equal(v.players.filter((p) => p.route && ['go', 'seam', 'skinny_post', 'fade'].includes(p.route.name)).length, 4);
  // Flood: three levels to the strong side (back releases strong when there is no #3)
  const f = applyConcept(buildAlignment('gun_2x2', '11'), 'flood', {});
  const fp = byId(f.players);
  assert.equal(f.assignments.flat, 'RB');
  assert.ok(fp.RB.align.dy > 0 && fp.RB.route.points[fp.RB.route.points.length - 1].dy < -8, 'back crosses to the strong (right) flat');
  // Y-Cross crosser ends on the weak side, 15+ yards deep
  const y = applyConcept(buildAlignment('gun_trips_r', '11'), 'y_cross', {});
  const yc = byId(y.players)[y.assignments.cross];
  const ye = yc.route.points[yc.route.points.length - 1];
  assert.ok(yc.align.dy + ye.dy > 3 && yc.align.dx + ye.dx >= 15);
  // Hoss Y-Juke: empty uses #3 on the option, a one-back 2x2 hands the juke to the back
  const h5 = routesOf('gun_empty', '11', 'hoss_y_juke');
  assert.equal(h5.n[h5.r.assignments.juke], 'option');
  assert.ok(h5.r.players.find((p) => p.id === h5.r.assignments.juke).route.option);
  const h4 = routesOf('gun_2x2', '11', 'hoss_y_juke');
  assert.equal(h4.r.assignments.juke, 'RB');
  assert.equal(h4.n.RB, 'angle');
  // Stick quick game uses a quick drop; under-centre formations map to uc drops, pistol to pistol
  assert.equal(routesOf('gun_trips_r', '11', 'stick').r.qb.dropType, 'gun_quick');
  assert.equal(routesOf('i_form', '21', 'stick').r.qb.dropType, 'uc_3');
  assert.equal(routesOf('i_form', '21', 'dagger').r.qb.dropType, 'uc_7');
  assert.equal(routesOf('pistol', '11', 'dagger').r.qb.dropType, 'pistol');
  // spare backs stay in to block; I-form dagger keeps the fullback in protection or on the shallow
  const i = applyConcept(buildAlignment('i_form', '21'), 'dagger', {});
  assert.equal(byId(i.players).RB.role, 'check_release');
  assert.ok(i.players.filter((p) => p.route).length >= 4);
});

test('covered (ineligible) receivers are never given a route; forced strength flips the concept', () => {
  const aligned = buildAlignment('gun_trips_r', '11').map((p) => (p.id === 'H' ? { ...p, onLine: true, align: { dx: -0.5, dy: -11.5 } } : p));
  const res = applyConcept(aligned, 'dagger', {});
  const h = res.players.find((p) => p.id === 'H');
  assert.equal(h.route, null);
  assert.equal(h.role, 'block');
  assert.ok(!res.qb.progression.some((e) => e.targetId === 'H'));
  assert.equal(checkFormation(res.players).legal, true);
  const flipped = applyConcept(buildAlignment('gun_2x2', '11'), 'dagger', { strength: 'L' });
  assert.equal(flipped.strength, 'L');
  assert.equal(flipped.assignments.dig, 'X');
});

test('helpers', () => {
  assert.equal(dropTypeFor('deep', -5), 'gun_5');
  assert.equal(dropTypeFor('medium', -5), 'gun_3');
  assert.equal(dropTypeFor('quick', -1.2), 'uc_3');
  assert.equal(dropTypeFor('medium', -1.2), 'uc_5');
  assert.equal(dropTypeFor('deep', -4), 'pistol');
  assert.equal(resolveProtection('half_slide_weak', 'R'), 'half_slide_l');
  assert.equal(resolveProtection('slide_strong', 'R'), 'slide_r');
  assert.equal(resolveProtection('slide_weak', 'L'), 'slide_r');
  assert.equal(resolveProtection('half_slide_strong', 'L'), 'half_slide_l');
  assert.equal(resolveProtection('max', 'L'), 'max');
  assert.equal(resolveProtection('whatever', 'L'), 'man');
  assert.equal(protectionLabel('half_slide_l'), 'half slide left');
});
