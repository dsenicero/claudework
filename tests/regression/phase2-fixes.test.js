// REGRESSION (Phase-2 adversarial audit): one test per defect that was reproduced and fixed, where the defect is not
// already pinned by a test next to the module (those are listed in notes/phase2-audit.md).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPlay, createWorld, step, HARD_MAX_SECONDS } from '../../src/sim/engine.js';
import { buildPlay, defaultPlay, clonePlay, normalizePlay, validatePlay, WIND_MAX, MOTION_MAX_POINTS } from '../../src/offense/playbuilder.js';
import { FIELD, DT } from '../../src/core/constants.js';
import { FORMATION_IDS, supportedPersonnel } from '../../src/offense/formations.js';
import { PARAM_DEFS } from '../../src/core/params.js';
import { MAX_MOTION_SEC } from '../../src/sim/world.js';
import { createBatch, advanceBatch, batchResult, runBatchSync } from '../../src/analysis/montecarlo.js';
import { OUT_OF_BOUNDS_MARGIN } from '../../src/sim/kinematics.js';

const SEEDS = [101, 202, 303, 404, 505, 606];

// ---- CRITICAL: every under-centre formation threw the ball away 0.35 s after the snap -------------------------------
test('every formation produces real pass plays: the quarterback is not throwing it away at the top of the drop', () => {
  const bad = [];
  const concepts = ['stick', 'flood', 'drive'];
  const seeds = [101, 202, 303, 404];
  for (const formationId of FORMATION_IDS) {
    let n = 0;
    let thrown = 0;
    let away = 0;
    let early = 0;
    for (const conceptId of concepts) {
      for (const seed of seeds) {
        const r = runPlay(buildPlay({ formationId, personnel: supportedPersonnel(formationId)[0], conceptId }), { seed, record: false });
        n++;
        if (r.result.outcome === 'throwaway') away++;
        if (r.result.outcome === 'complete' || r.result.outcome === 'incomplete' || r.result.outcome === 'interception') thrown++;
        const ta = r.events.find((e) => e.type === 'throwaway');
        if (ta && ta.t < 1.0) early++;
        const pr = r.events.find((e) => e.type === 'pressure');
        if (pr && pr.t < 0.5) early++; // "pressure" a quarter of a second after the snap is the under-centre bug
      }
    }
    if (thrown < n / 2 || away > n / 3 || early > 0) bad.push(`${formationId}: ${thrown} real throws, ${away} throwaways, ${early} throwaways / pressures at the top of the drop in ${n} plays`);
  }
  assert.deepEqual(bad, [], bad.join('\n'));
});

// ---- throwaways: flat, short, never a reception --------------------------------------------------------------------
test('a throwaway is a driven ball that is down within 2.2 s, is thrown from behind the line and is never caught by the offence', () => {
  let seen = 0;
  for (let k = 0; k < 120 && seen < 25; k++) {
    const fid = FORMATION_IDS[k % FORMATION_IDS.length];
    const spec = { formationId: fid, personnel: supportedPersonnel(fid)[0], conceptId: 'four_verticals', defense: { coverageId: k % 2 ? 'cover0_blitz' : 'zone_blitz' } };
    const r = runPlay(buildPlay(spec), { seed: 9000 + k, record: false });
    const ta = r.events.find((e) => e.type === 'throwaway');
    if (!ta) continue;
    seen++;
    const end = r.events[r.events.length - 1];
    assert.notEqual(r.result.outcome, 'complete', `seed ${9000 + k}: a throwaway was completed`);
    assert.ok(!r.events.some((e) => e.type === 'catch'), 'nobody on offence catches a throwaway');
    if (r.result.outcome === 'throwaway') assert.ok(end.t - ta.t <= 2.2, `seed ${9000 + k}: the throwaway hung for ${(end.t - ta.t).toFixed(2)} s`);
    assert.equal(r.result.yards, r.result.outcome === 'interception' ? r.result.yards : 0);
  }
  assert.ok(seen >= 8, `only ${seen} throwaways to look at`);
});

// ---- the time limit never truncates and mis-scores a live run ------------------------------------------------------
test('no play is scored "timeout" and every play ends inside the hard limit', () => {
  for (let k = 0; k < 30; k++) {
    const r = runPlay(buildPlay({ formationId: FORMATION_IDS[(k * 5) % FORMATION_IDS.length], conceptId: 'mesh', defense: { coverageId: 'cover2_man' } }), { seed: 400 + k, record: false });
    assert.notEqual(r.result.outcome, 'timeout');
    assert.ok(r.result.duration <= HARD_MAX_SECONDS + 1e-9, `duration ${r.result.duration}`);
  }
  // nobody to throw to: the quarterback runs or is sacked or throws it away - the play still gets a football result
  const p = defaultPlay();
  for (const pl of p.offense.players) if (pl.route) { pl.role = 'block'; pl.block = { rule: 'zone' }; pl.route = null; }
  p.offense.qb.progression = [];
  const r = runPlay(normalizePlay(p), { seed: 5, record: false });
  assert.ok(['sack', 'scramble', 'throwaway', 'incomplete'].includes(r.result.outcome), `outcome ${r.result.outcome}`);
  if (r.result.outcome === 'scramble' || r.result.outcome === 'sack') assert.ok(Math.abs(r.result.yards - (r.result.endX - r.world.losX)) < 0.02);
});

// ---- out of bounds ---------------------------------------------------------------------------------------------------
test('red zone and sideline: nobody runs far out of the field, and the ball is never thrown to a receiver who has left it', () => {
  for (const losX of [100, 104, 107.5]) {
    for (const conceptId of ['four_verticals', 'sail', 'smash', 'flood']) {
      for (const seed of [1, 2]) {
        const play = buildPlay({ formationId: 'gun_trips_r', conceptId, situation: { losX, toGo: FIELD.GOAL_FAR - losX, ballY: 12 } });
        let worst = 0;
        const r = runPlay(play, { seed, record: false, onTick: (w) => {
          for (const p of w.players) {
            const o = Math.max(-p.y, p.y - FIELD.WIDTH, -p.x, p.x - FIELD.LENGTH);
            if (o > worst) worst = o;
          }
        } });
        assert.ok(worst <= OUT_OF_BOUNDS_MARGIN + 1e-6, `${conceptId} from the ${losX}: a player was ${worst.toFixed(2)} yd out of bounds`);
        const rel = r.events.find((e) => e.type === 'throw_release');
        if (rel && r.result.targetId) {
          const c = r.events.find((e) => e.type === 'catch');
          if (c) assert.ok(c.data.x <= FIELD.LENGTH + 0.01 && c.data.y >= -0.01 && c.data.y <= FIELD.WIDTH + 0.01, `a catch is made inside the field (${c.data.x}, ${c.data.y})`);
        }
      }
    }
  }
});

test('a player who has stepped out of bounds is flagged and cannot be the first to touch a pass', () => {
  const w = createWorld(defaultPlay(), { seed: 3, record: false });
  while (w.phase === 'presnap') step(w);
  const x = w.players[w.byId.X];
  assert.equal(x.oob, false);
  // carry him over the sideline by hand (kinematics is not under test here), then let the engine see it
  x.y = x.y > FIELD.WIDTH / 2 ? FIELD.WIDTH + 0.6 : -0.6;
  step(w);
  assert.equal(x.oob, true, 'the engine flags a non-carrier who is out of bounds');
  x.y = x.y > FIELD.WIDTH / 2 ? FIELD.WIDTH - 2 : 2;
  step(w);
  assert.equal(x.oob, true, 'coming back in does not make him eligible again');
});

// ---- mesh: the crossers do not run into each other -----------------------------------------------------------------
test('mesh: the two crossers pass each other without a collision', () => {
  for (const seed of [1, 2, 3, 4]) {
    const play = buildPlay({ formationId: 'gun_2x2', conceptId: 'mesh', defense: { coverageId: 'cover3' } });
    const ids = play.offense.players.filter((p) => p.route && (p.route.name === 'drag' || p.route.name === 'shallow_cross')).map((p) => p.id);
    assert.ok(ids.length >= 2, 'mesh has two crossers');
    let min = Infinity;
    let slowest = Infinity;
    let crossed = false;
    runPlay(play, { seed, record: false, onTick: (w) => {
      if (w.phase !== 'live') return;
      const a = w.players[w.byId[ids[0]]];
      const b = w.players[w.byId[ids[1]]];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d < min) min = d;
      if (d < 2.5) { crossed = true; slowest = Math.min(slowest, Math.hypot(a.vx, a.vy), Math.hypot(b.vx, b.vy)); }
    } });
    if (crossed) {
      assert.ok(min > 0.7, `seed ${seed}: the crossers came within ${min.toFixed(2)} yd`);
      assert.ok(slowest > 3, `seed ${seed}: a crosser was stopped at the mesh point (${slowest.toFixed(2)} yd/s)`);
    }
  }
});

// ---- imported plays are repaired or refused, never allowed to hang the engine --------------------------------------
test('normalizePlay repairs duplicate ids and a non-object overrides field; wind is clamped; motion is bounded', () => {
  const p = defaultPlay();
  p.offense.players[7].id = p.offense.players[6].id;
  p.defense.overrides = 'nonsense';
  p.situation.weather = { windX: 4000, windY: -4000, rain: 7 };
  const n = normalizePlay(p);
  const ids = n.offense.players.map((q) => q.id);
  assert.equal(new Set(ids).size, ids.length, 'offensive ids are unique after normalizePlay');
  assert.equal(typeof n.defense.overrides, 'object');
  assert.ok(Math.abs(n.situation.weather.windX) <= WIND_MAX && Math.abs(n.situation.weather.windY) <= WIND_MAX && n.situation.weather.rain <= 1);
  const r = runPlay(n, { seed: 1, record: false });
  assert.ok(Number.isFinite(r.result.yards));

  const m = defaultPlay();
  const h = m.offense.players.find((q) => q.id === 'H');
  h.motion = { type: 'shift', points: [] };
  for (let k = 0; k < 400; k++) h.motion.points.push({ dx: -1.5 - (k % 2) * 20, dy: k % 2 ? 20 : -20 });
  const mm = normalizePlay(m);
  const hm = mm.offense.players.find((q) => q.id === 'H').motion;
  const pts = hm ? hm.points : [];
  assert.ok(pts.length <= MOTION_MAX_POINTS, `motion path has ${pts.length} points`);
  const w = createWorld(mm, { seed: 1, record: false });
  assert.ok(w.snapTick <= Math.round((MAX_MOTION_SEC + 5) / DT), `the snap is at tick ${w.snapTick}`);
  assert.ok(validatePlay(m).length >= 0);
});

// ---- batch jobs -----------------------------------------------------------------------------------------------------
test('a batch job owns its play (later edits by the caller change nothing) and does not double-count a repeated coverage', () => {
  const play = defaultPlay();
  const ref = runBatchSync(clonePlay(play), { n: 6, seedBase: 77 });
  const job = createBatch(play, { n: 6, seedBase: 77 });
  advanceBatch(job, 3);
  play.offense.players.find((q) => q.id === 'X').attrs.spd = 40;
  play.defense.coverageId = 'cover0_blitz';
  play.offense.qb.progression = [{ targetId: 'X', kind: 'read' }];
  advanceBatch(job);
  assert.deepEqual(batchResult(job).plays, ref.plays, 'the rows are those of the play as it was when the job was created');

  const twice = runBatchSync(defaultPlay(), { n: 4, seedBase: 5, coverageIds: ['cover3', 'cover1', 'cover3'] });
  assert.equal(twice.n, 8, 'a repeated coverage id is run once');
  assert.equal(twice.byCoverage.cover3.n, 4);
});

test('batch rows are self-consistent: a completion has a target, first downs follow the spot, the scramble flag follows the outcome', () => {
  const res = runBatchSync(buildPlay({ formationId: 'gun_trips_r', conceptId: 'flood', defense: { coverageId: 'cover0_blitz' } }), { n: 60, seedBase: 900 });
  for (const row of res.plays) {
    if (row.outcome === 'complete') assert.ok(typeof row.targetId === 'string' && typeof row.receiverId === 'string', `row ${row.i}: completion without target / receiver`);
    if (row.outcome === 'throwaway' || row.outcome === 'incomplete') assert.equal(row.yards, 0);
    if (row.outcome === 'scramble') assert.equal(row.scrambled, true, `row ${row.i}: a scramble outcome without the scrambled flag`);
    if (row.firstDown) assert.ok(row.outcome === 'complete' || row.outcome === 'scramble', `row ${row.i}: first down on ${row.outcome}`);
    if (row.outcome === 'sack') assert.ok(row.yards <= 0 && row.sacked === true);
  }
});

// ---- the dead slider is gone ----------------------------------------------------------------------------------------
test('the Coaching Lab no longer offers perceptionHistorySec (it changed nothing)', () => {
  assert.ok(!PARAM_DEFS.some((d) => d.key === 'perceptionHistorySec'));
});

// (Defenders not reacting to the catch / drop on the tick it happens is pinned differentially - identical twin plays
// that differ only in whether the ball is caught - by tests/integrity/no-omniscience.test.js, "receivers' hands".)

// ---- rule 7 was only gated for the back: an in-line tight end on check-release has the same job ----------------------
test('check-release tight end: he stays in and blocks when the defence brings six, and releases when it brings four', async () => {
  const H = await import('../integrity/helpers.js');
  const sb = buildPlay({ formationId: 'singleback', personnel: '12', conceptId: 'stick', defense: { personnel: '43', coverageId: 'cover3' } });
  const base = clonePlay(sb);
  const y = base.offense.players.find((p) => p.id === 'Y');
  y.role = 'check_release';
  y.block = { rule: 'auto' };
  if (y.route) y.route.releaseDelay = 0.9;
  const six = H.withOverrides(base, { SAM: { type: 'blitz', lane: 'edge_R', delay: 0 }, WILL: { type: 'blitz', lane: 'edge_L', delay: 0 } });
  const count = (play) => {
    let out = 0;
    let blocked = 0;
    const seeds = H.seedList(12, 7700);
    for (const seed of seeds) {
      const r = runPlay(play, { seed });
      const rec = r.recording;
      const i = H.recIdx(rec, 'Y');
      const st = rec.meta.stride;
      const rel = H.releaseTickOf(r.events);
      let held = rec.frames.length - 1;
      if (rel >= 0) held = Math.min(held, rel - 1);
      let crossed = false;
      let engaged = false;
      for (let k = 0; k <= held; k++) {
        const f = rec.frames[k].p;
        if (f[i * st] > rec.meta.losX + 0.5) crossed = true;
        if (f[i * st + 6] >= 11) engaged = true;
      }
      if (crossed) out++;
      if (engaged) blocked++;
    }
    return { out, blocked, n: seeds.length };
  };
  const four = count(base);
  const blitz = count(six);
  assert.equal(four.out, four.n, `four rushers: he is out on his route every time (${four.out}/${four.n})`);
  assert.equal(blitz.out, 0, `six rushers: he never leaves before the ball is thrown (${blitz.out}/${blitz.n})`);
  assert.ok(blitz.blocked >= blitz.n / 3, `six rushers: he is locked up with a rusher (${blitz.blocked}/${blitz.n})`);
});

// ---- the last-line pursuer ran AWAY from the carrier (aim point always deeper than himself) -------------------------
test('the last defender between the carrier and the goal line never aims deeper than where he stands, and closes', async () => {
  const { pursuitAngle } = await import('../../src/sim/pursuit.js');
  let checked = 0;
  let closes = 0;
  // (Phase 5 final: the seed list was hand-picked twice - Phase 4 added three seeds, the Phase 5 zone repair seven more
  //  and left seed 9 out because it fails "closes". The claim is now pinned on a CONTIGUOUS range, the demo seed plus
  //  1..120, with the true rates: the aim assertion holds on every last-line tick of all 121 seeds; 59 seeds give the
  //  last-line defender the quarter second "closes" needs, and on 56 of them he ends no further from the carrier than
  //  he started. The three that do not (9, 53, 93) are a far corner 27-28 yd away running level with a carrier who
  //  moves along the line away from him at the same speed: he loses 0.1-0.8 yd, which no angle can prevent. So:
  //  at least 90% close, nobody loses more than 1 yd, and at least 40% of the seeds reach the check.)
  const SEEDS = [12345];
  for (let s = 1; s <= 120; s++) SEEDS.push(s);
  const lost = [];
  for (const seed of SEEDS) {
    const w = createWorld(defaultPlay(), { seed, record: false });
    const out = {};
    let first = -1;
    let last = -1;
    let who = -1;
    let span = 0;
    while (w.phase !== 'dead' && w.tick < 1900) {
      step(w);
      if (w.phase !== 'after_catch') continue;
      const c = w.players[w.ball.carrier];
      for (let i = 11; i < w.players.length; i++) {
        const p = w.players[i];
        if (p.state !== 'pursue') continue;
        const o = pursuitAngle(w, i, out);
        if (o.role !== 'last') continue;
        assert.ok(o.x <= p.x + 0.75, `seed ${seed}: ${p.id} (last line) aims ${(o.x - p.x).toFixed(1)} yd deeper than he stands`);
        const d = Math.hypot(p.x - c.x, p.y - c.y);
        if (who < 0) { who = i; first = d; }
        if (i === who) { last = d; span++; }
        checked++;
      }
    }
    // (Phase 4 integration: "closes" is judged once he has held the role for a quarter of a second - a safety still
    //  carrying his backpedal cannot have closed any ground two ticks after the catch, which is all seed 33 now gives.)
    if (who >= 0 && span >= 15) {
      closes++;
      assert.ok(last <= first + 1, `seed ${seed}: ${w.players[who].id} ended ${last.toFixed(1)} yd from the carrier, started ${first.toFixed(1)} (more than 1 yd lost)`);
      if (!(last <= first)) lost.push(seed);
    }
  }
  // (the span guard above may not skip the assertion silently: at least 40% of the seeds have to reach it)
  assert.ok(closes >= 0.4 * SEEDS.length, `seeds that reached the "closes" assertion: ${closes} of ${SEEDS.length}`);
  assert.ok(lost.length <= 0.1 * closes, `the last defender ended further from the carrier than he started on ${lost.length} of ${closes} seeds (${lost.join(', ')})`);
  assert.ok(checked > 2000, `last-line pursuit ticks checked: ${checked}`);
});
