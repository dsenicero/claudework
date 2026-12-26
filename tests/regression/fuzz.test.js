// REGRESSION FUZZ (Phase-2 audit, robustness lens).
//
// ~150 deterministic combinations of formation x personnel x concept (stride through the whole catalogue), with the
// coverage, the defensive package and the game situation rotated, each run to the whistle with a fixed seed. Every
// play must satisfy the invariants the robustness review checked by hand:
//
//   physics   no NaN / Infinity anywhere; nobody more than OUT_OF_BOUNDS_MARGIN outside the field; nobody faster than
//             1.05 x his top speed; nobody moves more than 0.35 yd in a tick; no two bodies on the same spot for 0.5 s;
//             the ball never below the turf; a held ball never jumps more than 1.5 yd in a tick.
//   events    ticks non-decreasing; no "NaN" / "undefined" / "-0.0" in any sentence; exactly one snap; play_end is the
//             last event and there is exactly one.
//   result    no play runs into the time limit; complete <=> a catch event, with a receiver, a target and a
//             throw_release; the catcher is the intended target unless the ball was tipped or he had 0.3 s to see
//             it coming; the offence never
//             completes a throwaway; interception <=> an interception event; a sack has a sack event and no gain;
//             incomplete / throwaway gain nothing; yards == endX - losX on live-ball outcomes; the touchdown and
//             first-down flags follow the spot; the target is an eligible receiver who is not a pure blocker.
//   repeat    the same play and seed gives the same result and the same event log.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPlay } from '../../src/sim/engine.js';
import { buildPlay, validatePlay } from '../../src/offense/playbuilder.js';
import { FIELD } from '../../src/core/constants.js';
import { FORMATION_IDS, supportedPersonnel } from '../../src/offense/formations.js';
import { CONCEPT_IDS } from '../../src/offense/concepts.js';
import { COVERAGE_IDS } from '../../src/defense/coverages.js';
import { PACKAGES } from '../../src/defense/personnel.js';
import { OUT_OF_BOUNDS_MARGIN } from '../../src/sim/kinematics.js';

const TARGET_COMBOS = 150;
const NON_TARGET_MIN_SEC = 0.3;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

const SITUATIONS = [
  null, // stock: own 35, middle
  { losX: 106, toGo: 4, down: 3 }, // red zone: goal to go from the 4
  { losX: 11.5, toGo: 10, down: 1 }, // backed up on the own 1.5
  { ballY: FIELD.WIDTH / 2 - 6.1, down: 2, toGo: 7 }, // right hash
  { ballY: FIELD.WIDTH / 2 + 6.1, down: 3, toGo: 12 }, // left hash
  { losX: 95, toGo: 15, down: 3 }, // fringe of the red zone, long yardage
];

function combos() {
  const all = [];
  for (const formationId of FORMATION_IDS) for (const personnel of supportedPersonnel(formationId)) for (const conceptId of CONCEPT_IDS) all.push({ formationId, personnel, conceptId });
  const stride = Math.max(1, Math.floor(all.length / TARGET_COMBOS));
  const out = [];
  for (let k = 3; k < all.length && out.length < TARGET_COMBOS; k += stride) {
    const c = all[k];
    const n = out.length;
    const spec = {
      formationId: c.formationId, personnel: c.personnel, conceptId: c.conceptId,
      defense: { personnel: PACKAGES[(n * 3 + 1) % PACKAGES.length].id, coverageId: COVERAGE_IDS[(n * 7 + 2) % COVERAGE_IDS.length] },
    };
    const sit = SITUATIONS[n % SITUATIONS.length];
    if (sit) spec.situation = sit;
    out.push({ spec, seed: 5000 + 37 * n, label: `${c.formationId}/${c.personnel}/${c.conceptId} vs ${spec.defense.coverageId} (${spec.defense.personnel})${sit ? ' ' + JSON.stringify(sit) : ''} seed ${5000 + 37 * n}` });
  }
  return out;
}

function checkPlay(c) {
  const v = [];
  const add = (msg) => { if (v.length < 6) v.push(msg); };
  const play = buildPlay(c.spec);
  const problems = validatePlay(play);
  if (problems.length) add(`buildPlay produced an invalid play: ${problems[0]}`);
  let prev = null;
  let prevBall = null;
  const overlap = new Map();
  const onTick = (w) => {
    const ps = w.players;
    const tk = w.tick - 1;
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      if (!isNum(p.x) || !isNum(p.y) || !isNum(p.vx) || !isNum(p.vy) || !isNum(p.heading)) { add(`tick ${tk}: ${p.id} has a non-finite state`); continue; }
      const oob = Math.max(-p.y, p.y - FIELD.WIDTH, -p.x, p.x - FIELD.LENGTH);
      if (oob > OUT_OF_BOUNDS_MARGIN + 1e-6) add(`tick ${tk}: ${p.id} (${p.state}) is ${oob.toFixed(2)} yd out of bounds`);
      const sp = Math.hypot(p.vx, p.vy);
      if (sp > p.d.maxSpeed * 1.05 + 1e-6) add(`tick ${tk}: ${p.id} (${p.state}) runs ${sp.toFixed(2)} yd/s, top speed ${p.d.maxSpeed.toFixed(2)}`);
      if (prev) {
        const disp = Math.hypot(p.x - prev[i * 2], p.y - prev[i * 2 + 1]);
        if (disp > 0.35) add(`tick ${tk}: ${p.id} (${p.state}) moved ${disp.toFixed(2)} yd in one tick`);
      }
    }
    if (w.phase !== 'presnap' && w.phase !== 'dead') {
      for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
        const key = i * 32 + j;
        if (Math.hypot(ps[i].x - ps[j].x, ps[i].y - ps[j].y) < 0.2) {
          const n = (overlap.get(key) || 0) + 1;
          overlap.set(key, n);
          if (n === 31) add(`tick ${tk}: ${ps[i].id} and ${ps[j].id} share a spot for 0.5 s`);
        } else if (overlap.has(key)) overlap.delete(key);
      }
    }
    const b = w.ball;
    if (!isNum(b.x) || !isNum(b.y) || !isNum(b.z)) add(`tick ${tk}: the ball has a non-finite position`);
    else {
      if (b.z < -0.01) add(`tick ${tk}: ball below the turf (z ${b.z.toFixed(3)})`);
      if (prevBall && prevBall[3] === 'held' && b.state === 'held') {
        const d = Math.hypot(b.x - prevBall[0], b.y - prevBall[1], b.z - prevBall[2]);
        if (d > 1.5) add(`tick ${tk}: the held ball jumped ${d.toFixed(2)} yd`);
      }
    }
    if (!prev) prev = new Float64Array(ps.length * 2);
    for (let i = 0; i < ps.length; i++) { prev[i * 2] = ps[i].x; prev[i * 2 + 1] = ps[i].y; }
    prevBall = [b.x, b.y, b.z, b.state];
  };
  let out;
  try {
    out = runPlay(play, { seed: c.seed, record: false, onTick });
  } catch (e) {
    add(`runPlay threw: ${e && e.message}`);
    return { v };
  }
  const { result: r, events: ev, world: w } = out;
  for (const k of Object.keys(r)) if (typeof r[k] === 'number' && !Number.isFinite(r[k])) add(`result.${k} = ${r[k]}`);
  if (r.outcome === 'timeout' || r.reason === 'timeout') add(`the play ran into the time limit (${r.outcome})`);
  let lastTick = -Infinity;
  for (const e of ev) {
    if (!isNum(e.t) || !isNum(e.tick)) add(`event ${e.type} has no time`);
    if (e.tick < lastTick) add(`event ${e.type} at tick ${e.tick} after tick ${lastTick}`);
    lastTick = e.tick;
    if (typeof e.text !== 'string' || /NaN|undefined|Infinity|\[object|-0\.0 /.test(e.text)) add(`event ${e.type}: "${e.text}"`);
  }
  const has = (t) => ev.some((e) => e.type === t);
  const cnt = (t) => ev.filter((e) => e.type === t).length;
  if (!ev.length || ev[ev.length - 1].type !== 'play_end') add('play_end is not the last event');
  if (cnt('play_end') !== 1) add(`play_end x${cnt('play_end')}`);
  if (cnt('snap') !== 1) add(`snap x${cnt('snap')}`);
  if ((r.outcome === 'complete') !== has('catch')) add(`outcome ${r.outcome} with${has('catch') ? '' : 'out'} a catch event`);
  if (r.outcome === 'complete') {
    if (!r.receiverId) add('complete without a receiverId');
    if (!r.targetId) add('complete without a targetId');
    if (!has('throw_release')) add('complete without a throw_release event');
    if (has('throwaway')) add('the offence completed a throwaway');
    if (r.receiverId && r.targetId && r.receiverId !== r.targetId && !has('tip')) {
      // a team-mate in the ball's path may catch a ball that was not thrown to him, but only one he has had time to
      // see and react to (never a bullet plucked out of the air a tenth of a second after the release)
      const rel = ev.find((e) => e.type === 'throw_release');
      const cat = ev.find((e) => e.type === 'catch');
      if (!rel || !cat || cat.t - rel.t < NON_TARGET_MIN_SEC) add(`${r.receiverId} caught a ball thrown to ${r.targetId} ${rel && cat ? (cat.t - rel.t).toFixed(2) : '?'} s after the release`);
    }
    if (Math.abs(r.yards - (Math.min(r.airYards, FIELD.GOAL_FAR - w.losX) + r.yac)) > 0.03) add(`yards ${r.yards} != air ${r.airYards} + yac ${r.yac}`);
  }
  if ((r.outcome === 'interception') !== has('interception')) add(`outcome ${r.outcome} with${has('interception') ? '' : 'out'} an interception event`);
  if (r.outcome === 'sack' && (!has('sack') || r.yards > 0)) add(`sack: event ${has('sack')}, yards ${r.yards}`);
  if ((r.outcome === 'incomplete' || r.outcome === 'throwaway') && r.yards !== 0) add(`${r.outcome} for ${r.yards} yd`);
  if ((r.outcome === 'incomplete' || r.outcome === 'interception') && !has('throw_release') && !has('throwaway')) add(`${r.outcome} with no throw`);
  const live = r.outcome === 'complete' || r.outcome === 'scramble' || r.outcome === 'sack';
  if (live && Math.abs(r.yards - (r.endX - w.losX)) > 0.011) add(`yards ${r.yards} but the spot is ${(r.endX - w.losX).toFixed(2)} from the line`);
  if (r.touchdown !== (live && r.outcome !== 'sack' && r.endX >= FIELD.GOAL_FAR)) add(`touchdown ${r.touchdown} at x ${r.endX} (${r.outcome})`);
  if (live && r.outcome !== 'sack' && !r.turnover && (r.endX >= w.firstDownX - 1e-9) !== r.firstDown) add(`firstDown ${r.firstDown} at x ${r.endX}, sticks ${w.firstDownX}`);
  if (r.endX < 0 || r.endX > FIELD.LENGTH || r.endY < -OUT_OF_BOUNDS_MARGIN || r.endY > FIELD.WIDTH + OUT_OF_BOUNDS_MARGIN) add(`dead-ball spot ${r.endX}, ${r.endY}`);
  if (r.targetId) {
    const t = w.players[w.byId[r.targetId]];
    if (!t || t.idx >= 11 || !t.eligible || t.role === 'block' || t.pos === 'OL' || t.pos === 'QB') add(`target ${r.targetId} is not an eligible receiver in a route`);
  }
  if (r.duration > 30 + 1e-9 || r.duration < 0) add(`duration ${r.duration} s`);
  return { v, result: r, events: ev };
}

const COMBOS = combos();

test(`fuzz: ${TARGET_COMBOS} formation x personnel x concept x coverage x situation plays keep every invariant`, (t) => {
  assert.ok(COMBOS.length >= TARGET_COMBOS * 0.9, `only ${COMBOS.length} combinations`);
  const outcomes = {};
  const bad = [];
  for (const c of COMBOS) {
    const res = checkPlay(c);
    if (res.result) outcomes[res.result.outcome] = (outcomes[res.result.outcome] || 0) + 1;
    if (res.v.length) bad.push(`${c.label}\n      ${res.v.join('\n      ')}`);
  }
  t.diagnostic(`${COMBOS.length} plays: ${JSON.stringify(outcomes)}`);
  assert.equal(bad.length, 0, `${bad.length} plays broke an invariant:\n    ${bad.slice(0, 8).join('\n    ')}`);
  // the batch is a football game, not one degenerate outcome
  assert.ok((outcomes.complete || 0) >= COMBOS.length * 0.3, `only ${outcomes.complete} completions`);
  assert.ok((outcomes.throwaway || 0) + (outcomes.sack || 0) <= COMBOS.length * 0.4, 'more than 40 % of plays end in a sack or a throwaway');
});

test('fuzz: the same play and seed replays to the same result and event log', () => {
  for (let k = 0; k < COMBOS.length; k += 10) {
    const c = COMBOS[k];
    const a = runPlay(buildPlay(c.spec), { seed: c.seed, record: false });
    const b = runPlay(buildPlay(c.spec), { seed: c.seed, record: false });
    assert.equal(JSON.stringify(a.result), JSON.stringify(b.result), c.label);
    assert.equal(JSON.stringify(a.events), JSON.stringify(b.events), c.label);
  }
});
