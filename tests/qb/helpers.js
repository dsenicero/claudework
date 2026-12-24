// Test helpers for the quarterback area (tests/qb).
//
// Two kinds of worlds:
//   * real plays: createWorld / step / runPlay on PlayConfigs (defaultPlay / buildPlay variants);
//   * STAGED worlds: a real world (so routes, attributes, the play and all bookkeeping are genuine) that is snapped,
//     then frozen into a hand-placed still picture: every defender is parked out of the picture unless placed, the
//     receivers stand where the test puts them, the quarterback stands on his set point with the ball. Only
//     perception.record + qbBrain.update are then ticked (runQb), so the picture stays exactly as staged and the test
//     isolates the quarterback's decision from everybody else's behaviour.

import { DT, OFFENSE_COUNT } from '../../src/core/constants.js';
import { defaultPlay, buildPlay, clonePlay } from '../../src/offense/playbuilder.js';
import { applyDefense, completeAssignment } from '../../src/defense/coverages.js';
import { customRectZone } from '../../src/defense/zones.js';
import { createWorld, step, runPlay } from '../../src/sim/engine.js';
import { record } from '../../src/sim/perception.js';
import { update as qbUpdate } from '../../src/sim/qbBrain.js';

export { DT, OFFENSE_COUNT, defaultPlay, buildPlay, clonePlay, createWorld, step, runPlay };

export function seedList(n, base = 100) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(base + i * 7919);
  return out;
}

/** A copy of `play` with every listed attribute of offensive / defensive player `id` set. */
export function withAttrs(play, id, attrs) {
  const p = clonePlay(play);
  const pl = p.offense.players.find((q) => q.id === id) || p.defense.players.find((q) => q.id === id);
  Object.assign(pl.attrs, attrs);
  return p;
}

export function withQb(play, patch) {
  const p = clonePlay(play);
  Object.assign(p.offense.qb, patch);
  return p;
}

export function withSituation(play, patch) {
  const p = clonePlay(play);
  Object.assign(p.situation, patch);
  applyDefense(p);
  return p;
}

/** Defensive call: { coverageId, disguiseId, personnel, ... } patched into play.defense and re-derived. */
export function withDefense(play, patch) {
  const p = clonePlay(play);
  Object.assign(p.defense, patch);
  applyDefense(p);
  return p;
}

/** Custom per-defender assignments: { defId: assignment | { assignment, align } } (completed and applied). */
export function withOverrides(play, map) {
  const out = clonePlay(play);
  const d = out.defense;
  if (!d.overrides) d.overrides = {};
  const ctx = { ballY: out.situation.ballY, losX: out.situation.losX, cushion: d.cushion, cornerLeverage: d.cornerLeverage };
  for (const id of Object.keys(map)) {
    const v = map[id];
    const full = completeAssignment(v && v.assignment ? v.assignment : v, ctx);
    if (!full) throw new Error(`withOverrides: cannot complete assignment for ${id}`);
    d.overrides[id] = full;
    if (v && v.align) {
      if (!d.alignOverrides) d.alignOverrides = {};
      d.alignOverrides[id] = { dx: v.align.dx, dy: v.align.dy };
    }
  }
  applyDefense(out);
  return out;
}

/** A small custom zone (ball frame) a defender sits in; he also lines up on it. */
export function parkedZone(dx, dy, size = 3) {
  return { assignment: customRectZone({ dx, dy, width: size, depth: size }), align: { dx: Math.max(1, dx), dy } };
}

/** Turn the listed eligible players into pass protectors (max protection: nothing comes free early). */
export function withBlockers(play, ids) {
  const p = clonePlay(play);
  for (const id of ids) {
    const pl = p.offense.players.find((q) => q.id === id);
    pl.role = 'block';
    pl.route = null;
    pl.block = { rule: 'auto' };
  }
  p.offense.qb.progression = p.offense.qb.progression.filter((e) => ids.indexOf(e.targetId) < 0);
  applyDefense(p);
  return p;
}

export function withParams(play, patch) {
  const p = clonePlay(play);
  p.params = Object.assign({}, p.params, patch);
  return p;
}

/** Progression from [[id, kind?, extra?], ...] or ids. */
export function withProgression(play, entries, mode) {
  const p = clonePlay(play);
  p.offense.qb.progression = entries.map((e) => (Array.isArray(e)
    ? Object.assign({ targetId: e[0], kind: e[1] || 'read' }, e[2] || {})
    : { targetId: e, kind: 'read' }));
  if (mode) p.offense.qb.progressionMode = mode;
  return p;
}

/** No per-play variance: derived numbers are exactly the attribute formulas. */
export function noVariance(play) {
  const p = clonePlay(play);
  for (const k of Object.keys(p.variance)) p.variance[k] = 0;
  return p;
}

/** Re-warm the perception history from the current (still) state: what everybody perceives is what is there. */
export function settle(world) {
  world.hist = null;
}

/**
 * Stage a still picture. spec = {
 *   place: { id: [dxFromLos, dyFromBall] | { dx, dy, vx?, vy?, engagedWith? } }   (ball frame; +dy = offense's left)
 *   keep:  [defender ids left exactly where they are]                          (default: every unplaced defender is
 *                                                                               parked far behind the offense)
 *   qb:    { dx, dy } to stand somewhere else than his set point
 * }
 * Returns the world: ball held by the QB, phase live, a few ticks after the snap (the pre-snap read was taken on the
 * REAL alignment at the snap).
 */
export function stage(play, spec = {}, seed = 1) {
  const w = createWorld(play, { seed, record: false });
  let guard = 0;
  while (!(w.ball.state === 'held' && w.ball.carrier === w.qb.idx) && guard++ < 90) step(w);
  if (w.ball.state !== 'held') throw new Error('stage: the snap never reached the quarterback');
  restage(w, spec);
  return w;
}

/** Re-arrange an already staged world (same spec shape as stage). Unmentioned receivers stay where they are. */
export function restage(w, spec = {}) {
  const keep = spec.keep || [];
  const place = spec.place || {};
  let parked = 0;
  for (const p of w.players) {
    p.vx = 0;
    p.vy = 0;
    p.speed = 0;
    p.engagedWith = -1;
    if (p.team === 'D' && !(p.id in place) && keep.indexOf(p.id) < 0 && !spec.keepDefense) {
      p.x = w.losX - 27;
      p.y = 3 + 1.3 * parked++;
      p.state = 'zone';
    }
  }
  const qb = w.players[w.qb.idx];
  qb.x = spec.qb ? w.losX + spec.qb.dx : w.qb.setX;
  qb.y = spec.qb ? w.ballY + spec.qb.dy : w.qb.setY;
  for (const id of Object.keys(place)) {
    const s = place[id];
    const p = w.players[w.byId[id]];
    if (!p) throw new Error(`stage: no player ${id}`);
    const o = Array.isArray(s) ? { dx: s[0], dy: s[1] } : s;
    p.x = w.losX + o.dx;
    p.y = w.ballY + o.dy;
    p.vx = o.vx || 0;
    p.vy = o.vy || 0;
    p.speed = Math.hypot(p.vx, p.vy);
    if (p.speed > 0) p.heading = Math.atan2(p.vy, p.vx);
    if (o.engagedWith) {
      const other = w.players[w.byId[o.engagedWith]];
      p.engagedWith = other.idx;
      other.engagedWith = p.idx;
    }
  }
  w.ball.x = qb.x;
  w.ball.y = qb.y;
  settle(w);
  return w;
}

/**
 * Tick ONLY perception + the quarterback's brain on a staged world until the ball leaves, `maxSec` of play clock
 * have passed, or `until(world)` returns true. Nobody moves (kinematics is not run). Returns the world.
 */
export function runQb(w, maxSec = 6, until) {
  const end = w.snapTick + Math.round(maxSec / DT);
  while (w.tick < end) {
    record(w);
    qbUpdate(w);
    if (w.ball.state !== 'held' || w.dead) break;
    if (until && until(w)) break;
    w.tick += 1;
    w.time = w.tick * DT;
  }
  return w;
}

export function eventsOf(world, type) {
  return world.events.filter((e) => e.type === type);
}

export function firstEvent(events, type, pred) {
  for (const e of events) if (e.type === type && (!pred || pred(e))) return e;
  return null;
}

export function readOrder(events) {
  return events.filter((e) => e.type === 'read_start').map((e) => e.target);
}

export const TERMINAL_QB_EVENTS = Object.freeze(['throw_release', 'sack', 'throwaway', 'scramble']);

export function mean(a) {
  let s = 0;
  for (const v of a) s += v;
  return a.length ? s / a.length : NaN;
}

/** No per-play variance and no perception noise: a staged still picture is evaluated identically every tick. */
export function quiet(play) {
  return withParams(noVariance(play), { perceptionNoise: 0 });
}

/**
 * The standard staged picture used by several tests (ball frame, yards):
 *   Z stands 10 yd downfield, 6 yd right of the ball; the nearest defender (CB2) is 5 yd outside him.
 *   X stands 9 yd downfield, 12 yd left, with CB1 5 yd outside him.
 *   RB 3 yd behind the line to the left with SS on top of him; H and Y are covered far away.
 * `extra` overrides / adds placements (e.g. { MIKE: [2, -3.3] } puts the linebacker in the lane to Z).
 */
export function standardPicture(extra) {
  return {
    keep: ['FS'],
    place: Object.assign({
      Z: [10, -6], CB2: [10, -11],
      X: [9, 12], CB1: [9, 17],
      RB: [-3, 6], SS: [-2.5, 6.5],
      H: [1, 20], NB: [1.5, 20.5],
      Y: [22, -3],
    }, extra || {}),
  };
}

/** Linebacker spot exactly on the line from the quarterback's set point to Z of the standard picture, `depth` yd past the line. */
export function laneSpot(world, depth, target = [10, -6]) {
  const qdx = world.qb.setX - world.losX;
  const qdy = world.qb.setY - world.ballY;
  const f = (depth - qdx) / (target[0] - qdx);
  return [depth, qdy + f * (target[1] - qdy)];
}
