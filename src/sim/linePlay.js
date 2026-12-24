// BASELINE STUB - to be replaced.
// =====================================================================================================================
// WORK ORDER: linePlay.js - pass protection and pass rush: blocker assignments, rush lanes and moves, engagements,
// sheds, pocket collapse, the pressure metric, QB hits and sacks.
// =====================================================================================================================
// Engine contract (three hooks plus init):
//   init(world)                 once after createWorld: protection assignments (player.brain.lp).
//   updateBlockers(world)       engine step 3 (offense brains, after routeRunner, before qbBrain). Intents / states
//                               for the five linemen, players with role 'block', and check_release backs who have
//                               not released (routeRunner.isReleased(player) === false).
//   updateRushers(world)        engine step 4 (first defense brain). Intents / states for every defender whose
//                               assignment satisfies coverages.isRusher() (type 'rush', or 'blitz' without sim) once
//                               his assignment.delay has elapsed. A lineman with a ZONE assignment (zone-blitz
//                               dropper, fromLine:true) is NOT a rusher: coverageBrain owns him.
//   resolveEngagements(world)   engine step 6 (after kinematics). The contact resolver: who is locked up with whom,
//                               who wins, displacement of engaged bodies (kinematics.pushPlayer only, max 0.3 yd per
//                               call), sheds, world.qb.pressure, sacks.
//
// Reads:  players' positions (own team directly; opponents through perception.observe in the two brain hooks - the
//         contact resolver works on true positions because contact is physical), assignments, d.{passBlockPower,
//         anchor, mirrorSkill, pickupAwareness, powerRush, finesseRush, shedRate, tackleRange, bodyRadius, mass},
//         player.variance.rush, world.play.offense.protection.scheme, world.P.{sackRange, contactSlowdown}.
// Writes: intent / state / brain of blockers and rushers; player.engagedWith (BOTH players, always symmetric);
//         positions only through pushPlayer; world.qb.pressure; world.metrics.{qbPressure, rusherDist[idx]};
//         world.stats.{pressureTick, pocketEndTick, pressured, sacked, qbHit, tacklerIdx}.
//         Do NOT decrement player.stun (kinematics does).
// Events: 'pressure' (first time pressure >= PRESSURE_EVENT_LEVEL; data: rusher, dist, pressure),
//         'rush_win' (a rusher sheds his blocker; data: time engaged, powers), 'block_win' (a blocker stones a rush),
//         'qb_hit', 'sack' + endPlay(world, 'sack', { x, y, byIdx }).
//
// Integrity rules this module carries: 6 (an unblocked edge rusher is a genuine threat: he must reach the QB in
// roughly the time it takes to run there) and 7 (a back with a blocking duty cannot be in a route: hasBlockingDuty).
//
// What the full version must add: protection schemes (man / slide / half-slide / max: who takes which gap or man,
// from the PRE-SNAP alignment plus post-snap recognition time d.pickupAwareness), blitz pickup and the unblocked
// rusher when the defense brings more than the protection can count, rush lanes (assignment.lane, contain),
// power vs finesse moves against anchor / mirror skill with seeded win timing instead of the stub's deterministic
// shed clock, stunts, double teams, pocket shape, QB hits after the release, strip sacks.
// Helpers other modules rely on: isBlocker, hasBlockingDuty, isActiveRusher, pressureOn, nearestFreeRusher.

import { DT, OFFENSE_COUNT } from '../core/constants.js';
import { isRusher } from '../defense/coverages.js';
import { setIntent, arriveIntent, stopIntent, pushPlayer } from './kinematics.js';
import { observe } from './perception.js';
import { emit, endPlay } from './events.js';
import { isReleased } from './routeRunner.js';

/** How far behind his stance a pass blocker sets (yd). */
export const PASS_SET_DEPTH = 1.2;
/** A blocker picks up a free rusher he sees within this distance (yd). */
export const PICKUP_RANGE = 7;
/** A blocker sets up this far (yd) on the quarterback's side of the rusher he is picking up. */
export const MIRROR_OFFSET = 0.7;
/** Gap (yd) beyond the two body radii at which a rusher and a blocker lock up. */
export const ENGAGE_GAP = 0.35;
/** An engagement breaks when the bodies drift this far apart (yd). */
export const DISENGAGE_DIST = 1.7;
/** Seconds an evenly matched block holds before the rusher sheds (stub's deterministic clock). */
export const BASE_SHED_SEC = 3.0;
/** A beaten blocker cannot re-engage for this long (ticks). */
export const BEATEN_TICKS = 90;
/** world.qb.pressure at which the 'pressure' event fires and stats.pressured is set. */
export const PRESSURE_EVENT_LEVEL = 0.5;
/** A free rusher this close (yd) is full pressure; PRESSURE_FAR and beyond is none. */
export const PRESSURE_NEAR = 1.5;
export const PRESSURE_FAR = 6;

const OBS = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };

/** Is this offensive player a pass blocker right now? (Linemen, role 'block', and check_release backs before they release.) */
export function isBlocker(player) {
  if (player.team !== 'O' || player.pos === 'QB') return false;
  if (player.pos === 'OL' || player.role === 'block') return true;
  return player.role === 'check_release' && !isReleased(player);
}

/**
 * Must this player stay in protection? Baseline: true while he is locked up with a rusher. (Full version: also
 * while a rusher he is responsible for is still coming.) routeRunner must not release a check_release back while
 * this is true.
 */
export function hasBlockingDuty(world, idx) {
  const p = world.players[idx];
  return isBlocker(p) && p.engagedWith >= 0;
}

/** Is this defender rushing the passer right now (rush / blitz assignment whose delay has elapsed)? */
export function isActiveRusher(world, player) {
  const a = player.assignment;
  if (player.team !== 'D' || !isRusher(a)) return false;
  const delay = typeof a.delay === 'number' ? a.delay : 0;
  return (world.tick - world.snapTick) * DT >= delay;
}

/** Current pocket pressure 0..1 (what qbBrain reads). */
export function pressureOn(world) {
  return world.qb.pressure;
}

/**
 * Nearest rusher who is not locked up with a blocker. out = { idx, dist } (idx -1, dist Infinity when none).
 * Ground truth (telemetry / the contact resolver); the QB brain should perceive rushers through perception.
 */
export function nearestFreeRusher(world, out) {
  const o = out || {};
  const q = world.players[world.qb.idx];
  let best = -1;
  let bestD = Infinity;
  for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
    const r = world.players[i];
    if (r.engagedWith >= 0 || r.state === 'down' || !isActiveRusher(world, r)) continue;
    const dx = r.x - q.x;
    const dy = r.y - q.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  o.idx = best;
  o.dist = bestD;
  return o;
}

/** Engine hook: pass-set spots. */
export function init(world) {
  for (let i = 0; i < OFFENSE_COUNT; i++) {
    const p = world.players[i];
    if (p.pos === 'QB') continue;
    if (p.pos === 'OL' || p.role === 'block' || p.role === 'check_release') {
      const tight = Math.abs(p.homeY - world.ballY) < 6; // in the core of the formation
      p.brain.lp = {
        core: tight, // part of the protection (a wide receiver with a block role just holds his spot)
        setX: tight ? Math.min(p.homeX, world.losX - 0.5) - (p.pos === 'OL' ? PASS_SET_DEPTH : 0) : p.homeX,
        setY: p.homeY,
        beatenUntil: -1,
      };
    }
  }
  for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
    const r = world.players[i];
    if (isRusher(r.assignment)) r.brain.lp = { engTick: -1, shedTick: -1, wins: 0 };
  }
}

const CLAIM = new Int8Array(32); // blocker idx -> rusher idx he is picking up this tick (-1 none)

/**
 * Engine step 3: baseline protection - "big on big, nearest threat". Every free rusher (in index order) is picked
 * up by the nearest unoccupied blocker in the core of the formation who can see him within PICKUP_RANGE; that
 * blocker steps into the rusher's path to the quarterback. Blockers with nobody to block hold their pass-set spot.
 */
export function updateBlockers(world) {
  const phase = world.phase;
  if (phase !== 'live' && phase !== 'ball_in_air') return;
  const players = world.players;
  const q = players[world.qb.idx];
  for (let i = 0; i < OFFENSE_COUNT; i++) CLAIM[i] = -1;
  for (let r = OFFENSE_COUNT; r < players.length; r++) {
    const rp = players[r];
    if (rp.engagedWith >= 0 || rp.state === 'down' || !isActiveRusher(world, rp)) continue;
    let best = -1;
    let bestD = PICKUP_RANGE;
    for (let i = 0; i < OFFENSE_COUNT; i++) {
      const b = players[i];
      const lp = b.brain.lp;
      if (!lp || !lp.core || CLAIM[i] >= 0 || b.engagedWith >= 0 || b.state === 'down' || !isBlocker(b)) continue;
      if (lp.beatenUntil > world.tick) continue;
      observe(world, i, r, OBS);
      const dx = OBS.x - b.x;
      const dy = OBS.y - b.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best >= 0) CLAIM[best] = r;
  }
  for (let i = 0; i < OFFENSE_COUNT; i++) {
    const p = players[i];
    const lp = p.brain.lp;
    if (!lp || p.state === 'down' || !isBlocker(p)) continue;
    if (p.engagedWith >= 0) {
      const r = players[p.engagedWith];
      p.state = 'engaged';
      stopIntent(p, r.x, r.y);
      continue;
    }
    p.state = p.role === 'check_release' ? 'protect' : 'block';
    if (CLAIM[i] >= 0) {
      // Step to a spot just on the quarterback's side of where the rusher was seen.
      observe(world, i, CLAIM[i], OBS);
      let ux = q.x - OBS.x;
      let uy = q.y - OBS.y;
      const l = Math.sqrt(ux * ux + uy * uy);
      if (l > 1e-6) {
        ux /= l;
        uy /= l;
      }
      setIntent(p, OBS.x + ux * MIRROR_OFFSET, OBS.y + uy * MIRROR_OFFSET, p.d.maxSpeed * 0.8, 'shuffle', OBS.x, OBS.y);
      continue;
    }
    const dx = lp.setX - p.x;
    const dy = lp.setY - p.y;
    if (dx * dx + dy * dy < 0.04) stopIntent(p, p.x + 5, p.y);
    else arriveIntent(p, lp.setX, lp.setY, p.d.maxSpeed * 0.6, 'shuffle', p.x + 5, p.y);
  }
}

/** Engine step 4: baseline rush - straight at where the quarterback was one reaction time ago. */
export function updateRushers(world) {
  const phase = world.phase;
  const m = world.metrics;
  const q = world.players[world.qb.idx];
  for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
    const r = world.players[i];
    m.rusherDist[i] = -1;
    if (phase !== 'live' && phase !== 'ball_in_air') continue;
    if (r.state === 'down' || !isActiveRusher(world, r)) continue;
    const dx = q.x - r.x;
    const dy = q.y - r.y;
    m.rusherDist[i] = Math.sqrt(dx * dx + dy * dy);
    observe(world, i, q.idx, OBS);
    r.state = r.engagedWith >= 0 ? 'engaged' : 'rush';
    setIntent(r, OBS.x, OBS.y, r.d.maxSpeed, 'run');
  }
}

function release(world, a) {
  const b = a.engagedWith >= 0 ? world.players[a.engagedWith] : null;
  a.engagedWith = -1;
  if (b && b.engagedWith === a.idx) b.engagedWith = -1;
}

function rushPower(r) {
  const d = r.d;
  const base = d.powerRush > d.finesseRush ? d.powerRush : d.finesseRush;
  return Math.max(0.05, base * (r.variance ? r.variance.rush : 1));
}

function blockPower(b) {
  const d = b.d;
  return Math.max(0.05, 0.6 * d.passBlockPower + 0.4 * d.anchor);
}

/** Engine step 6: contact resolution. */
export function resolveEngagements(world) {
  const phase = world.phase;
  const players = world.players;
  const n = players.length;
  if (phase === 'presnap') return;
  if (phase !== 'live' && phase !== 'ball_in_air') {
    // Ball caught / intercepted / dead: everybody lets go.
    for (let i = 0; i < n; i++) if (players[i].engagedWith >= 0) release(world, players[i]);
    world.qb.pressure = 0;
    world.metrics.qbPressure = 0;
    return;
  }
  const q = players[world.qb.idx];
  const qbHasBall = world.ball.state === 'held' && world.ball.carrier === q.idx;

  // 1. New engagements: a free rusher who runs into a blocker locks up with him.
  for (let i = OFFENSE_COUNT; i < n; i++) {
    const r = players[i];
    if (r.engagedWith >= 0 || r.state === 'down' || !isActiveRusher(world, r)) continue;
    let best = -1;
    let bestD = Infinity;
    for (let j = 0; j < OFFENSE_COUNT; j++) {
      const b = players[j];
      const lp = b.brain.lp;
      if (!lp || b.engagedWith >= 0 || b.state === 'down' || !isBlocker(b)) continue;
      if (lp.beatenUntil > world.tick) continue;
      const dx = b.x - r.x;
      const dy = b.y - r.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d <= r.d.bodyRadius + b.d.bodyRadius + ENGAGE_GAP && d < bestD) {
        bestD = d;
        best = j;
      }
    }
    if (best < 0) continue;
    const b = players[best];
    r.engagedWith = best;
    b.engagedWith = i;
    r.state = 'engaged';
    b.state = 'engaged';
    const ratio = blockPower(b) / rushPower(r);
    let sec = BASE_SHED_SEC * Math.pow(ratio, 1.5);
    sec = sec < 0.5 ? 0.5 : sec > 9 ? 9 : sec;
    if (!r.brain.lp) r.brain.lp = { engTick: -1, shedTick: -1, wins: 0 };
    r.brain.lp.engTick = world.tick;
    r.brain.lp.shedTick = world.tick + Math.round(sec / DT);
  }

  // 2. Ongoing engagements: drive toward the quarterback, shed when the clock runs out.
  for (let i = OFFENSE_COUNT; i < n; i++) {
    const r = players[i];
    if (r.engagedWith < 0) continue;
    const b = players[r.engagedWith];
    const dx = b.x - r.x;
    const dy = b.y - r.y;
    if (dx * dx + dy * dy > DISENGAGE_DIST * DISENGAGE_DIST || b.engagedWith !== i) {
      release(world, r);
      continue;
    }
    const lp = r.brain.lp;
    const rp = rushPower(r);
    const bp = blockPower(b);
    if (lp && world.tick >= lp.shedTick) {
      release(world, r);
      lp.wins++;
      if (b.brain.lp) b.brain.lp.beatenUntil = world.tick + BEATEN_TICKS;
      r.state = 'rush';
      b.state = 'block';
      const held = (world.tick - lp.engTick) * DT;
      emit(world, 'rush_win', {
        actor: r,
        target: b,
        text: `${r.id} sheds ${b.id} after ${held.toFixed(1)}s (rush ${rp.toFixed(2)} vs block ${bp.toFixed(2)}).`,
        data: { held: Math.round(held * 100) / 100, rushPower: Math.round(rp * 100) / 100, blockPower: Math.round(bp * 100) / 100 },
      });
      continue;
    }
    // Locked up: neither body runs anywhere on its own (the stub has no slipping past a block before the shed).
    r.vx = 0;
    r.vy = 0;
    r.speed = 0;
    b.vx = 0;
    b.vy = 0;
    b.speed = 0;
    // Pocket collapse: the pair moves toward the QB at a rate set by the power ratio.
    let k = rp / bp - 0.6;
    k = k < 0 ? 0 : k > 1.5 ? 1.5 : k;
    const tx = q.x - r.x;
    const ty = q.y - r.y;
    const tl = Math.sqrt(tx * tx + ty * ty);
    if (k > 0 && tl > 1.2) {
      const stepLen = 1.2 * k * DT;
      const px = (tx / tl) * stepLen;
      const py = (ty / tl) * stepLen;
      pushPlayer(world, i, px, py);
      pushPlayer(world, b.idx, px, py);
    }
  }

  // 3. Pressure and sack.
  let freeD = Infinity;
  let anyD = Infinity;
  let freeIdx = -1;
  let sacker = -1;
  let sackD = Infinity;
  const sackScale = world.P && world.P.sackRange > 0 ? world.P.sackRange : 1;
  for (let i = OFFENSE_COUNT; i < n; i++) {
    const r = players[i];
    if (r.state === 'down') continue;
    const dx = r.x - q.x;
    const dy = r.y - q.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    const rushing = isActiveRusher(world, r);
    if (rushing && d < anyD) anyD = d;
    if (r.engagedWith >= 0 || r.stun > 0) continue;
    if (rushing && d < freeD) {
      freeD = d;
      freeIdx = i;
    }
    if (d <= r.d.tackleRange * sackScale && d < sackD) {
      sackD = d;
      sacker = i;
    }
  }
  let pressure = 0;
  if (qbHasBall) {
    const a = (PRESSURE_FAR - freeD) / (PRESSURE_FAR - PRESSURE_NEAR);
    const c = 0.5 * (1 - anyD / 3);
    pressure = a > c ? a : c;
    pressure = pressure < 0 ? 0 : pressure > 1 ? 1 : pressure;
  }
  world.qb.pressure = pressure;
  world.metrics.qbPressure = pressure;
  const st = world.stats;
  if (pressure >= PRESSURE_EVENT_LEVEL && st.pressureTick < 0) {
    st.pressureTick = world.tick;
    st.pocketEndTick = world.tick;
    st.pressured = true;
    const who = freeIdx >= 0 ? players[freeIdx] : null;
    emit(world, 'pressure', {
      actor: who || undefined,
      target: q,
      text: who ? `Pressure: ${who.id} is free ${freeD.toFixed(1)} yd from the quarterback.` : 'Pressure: the pocket is collapsing.',
      data: { dist: Math.round((freeD === Infinity ? anyD : freeD) * 100) / 100, pressure: Math.round(pressure * 100) / 100 },
    });
  }
  if (qbHasBall && sacker >= 0 && q.x < world.losX && phase === 'live') {
    const s = players[sacker];
    st.sacked = true;
    st.qbHit = true;
    st.tacklerIdx = sacker;
    if (st.pressureTick < 0) {
      st.pressureTick = world.tick;
      st.pocketEndTick = world.tick;
      st.pressured = true;
    }
    q.state = 'down';
    emit(world, 'sack', {
      actor: s,
      target: q,
      text: `${s.id} sacks ${q.id} for a loss of ${(world.losX - q.x).toFixed(1)} yd.`,
      data: { x: Math.round(q.x * 100) / 100, y: Math.round(q.y * 100) / 100, loss: Math.round((world.losX - q.x) * 100) / 100 },
    });
    endPlay(world, 'sack', { x: q.x, y: q.y, byIdx: sacker });
  }
}
