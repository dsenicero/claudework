// Helpers for the Simulation Integrity suite (docs/BRIEF.md "The 12 Simulation Integrity rules", SPEC section 16).
//
// The suite is BLACK-BOX: it drives the simulator only through its public API
//   - PlayConfig construction: buildPlay / defaultPlay / clonePlay (src/offense/playbuilder.js), route templates
//     (src/offense/routes.js resolveRoute), the defensive call (src/defense/coverages.js applyDefense /
//     completeAssignment, src/defense/zones.js customRectZone)
//   - simulation: createWorld / step / runPlay / runPlayLight (src/sim/engine.js)
//   - observation: public physical world state (player x, y, vx, vy; ball state), world.events, world.result and
//     recordings (src/sim/recording.js)
// and never reads a brain's private scratch (player.brain, world.qb internals, routeRunner / coverageBrain fields).
//
// Everything here is deterministic: seed lists are fixed arithmetic progressions.

import { DT, OFFENSE_COUNT } from '../../src/core/constants.js';
import { buildPlay, defaultPlay, clonePlay } from '../../src/offense/playbuilder.js';
import { resolveRoute } from '../../src/offense/routes.js';
import { applyDefense, completeAssignment, isRusher } from '../../src/defense/coverages.js';
import { customRectZone } from '../../src/defense/zones.js';
import { createWorld, step, runPlay, runPlayLight } from '../../src/sim/engine.js';

export { DT, OFFENSE_COUNT, buildPlay, defaultPlay, clonePlay, createWorld, step, runPlay, runPlayLight };

export const OL_IDS = Object.freeze(['LT', 'LG', 'C', 'RG', 'RT']);

// ---------------------------------------------------------------------------------------------------------------------
// Seeds and small statistics
// ---------------------------------------------------------------------------------------------------------------------

/** n distinct, fixed seeds (an arithmetic progression with a prime stride, so batches of different tests differ). */
export function seedList(n, base = 1000) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(base + i * 7919);
  return out;
}

export function sum(a) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s;
}

export function mean(a) {
  return a.length ? sum(a) / a.length : NaN;
}

export function median(a) {
  if (!a.length) return NaN;
  const s = a.slice().sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function stddev(a) {
  if (a.length < 2) return 0;
  const m = mean(a);
  let v = 0;
  for (let i = 0; i < a.length; i++) v += (a[i] - m) * (a[i] - m);
  return Math.sqrt(v / (a.length - 1));
}

/** Fraction (0..1) of the entries for which pred is true. NaN for an empty list. */
export function fraction(a, pred) {
  if (!a.length) return NaN;
  let c = 0;
  for (let i = 0; i < a.length; i++) if (pred(a[i], i)) c++;
  return c / a.length;
}

export function fmt(v, digits = 2) {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : String(v);
}

export function ticksOf(seconds) {
  return Math.round(seconds / DT);
}

// ---------------------------------------------------------------------------------------------------------------------
// PlayConfig variants. Every with*() returns a NEW play (clonePlay) and never mutates its input.
// ---------------------------------------------------------------------------------------------------------------------

export function offPlayer(play, id) {
  const p = play.offense.players.find((q) => q.id === id);
  if (!p) throw new Error(`no offensive player ${id}`);
  return p;
}

export function defPlayer(play, id) {
  const p = play.defense.players.find((q) => q.id === id);
  if (!p) throw new Error(`no defender ${id}`);
  return p;
}

export function anyPlayer(play, id) {
  return play.offense.players.find((q) => q.id === id) || defPlayer(play, id);
}

function idList(ids) {
  return Array.isArray(ids) ? ids : [ids];
}

/** Set 0-99 attributes on one player or a list of players (either team). */
export function withAttr(play, ids, attrs) {
  const out = clonePlay(play);
  for (const id of idList(ids)) Object.assign(anyPlayer(out, id).attrs, attrs);
  return out;
}

/** Every listed attribute key set to the same rating on the given players. */
export function withRating(play, ids, keys, rating) {
  const attrs = {};
  for (const k of idList(keys)) attrs[k] = rating;
  return withAttr(play, ids, attrs);
}

/** Give a player a route from the template library (role becomes 'route' unless opts.role says otherwise). */
export function withRoute(play, id, templateId, opts = {}) {
  const out = clonePlay(play);
  const p = offPlayer(out, id);
  const { role, ...routeOpts } = opts;
  p.route = resolveRoute(templateId, p, { ballY: out.situation.ballY, losX: out.situation.losX, ...routeOpts });
  p.role = role || 'route';
  p.block = p.role === 'check_release' ? { rule: 'auto' } : null;
  return out;
}

/** Give a player a hand-drawn route: points are [{dx, dy, cut?, speed?}] relative to his alignment (field frame). */
export function withCustomRoute(play, id, points, extra = {}) {
  const out = clonePlay(play);
  const p = offPlayer(out, id);
  const { role, ...rest } = extra;
  p.route = {
    name: 'custom',
    points: points.map((q) => ({ dx: q.dx, dy: q.dy, cut: q.cut || 'sharp', speed: q.speed === undefined ? 1 : q.speed })),
    releaseDelay: 0,
    stem: 'straight',
    afterEnd: 'continue',
    option: null,
    ...rest,
  };
  p.role = role || 'route';
  p.block = p.role === 'check_release' ? { rule: 'auto' } : null;
  return out;
}

/** Change a player's role. 'block' keeps any route object on the player (he is ASSIGNED to protection). */
export function withRole(play, id, role, block) {
  const out = clonePlay(play);
  const p = offPlayer(out, id);
  p.role = role;
  if (role === 'block' || role === 'check_release') p.block = block || { rule: 'auto' };
  else p.block = null;
  return out;
}

/** Turn the listed skill players into pure pass protectors with no route at all. */
export function withBlockers(play, ids) {
  const out = clonePlay(play);
  for (const id of idList(ids)) {
    const p = offPlayer(out, id);
    p.role = 'block';
    p.route = null;
    p.block = { rule: 'auto' };
  }
  out.offense.qb.progression = out.offense.qb.progression.filter((r) => idList(ids).indexOf(r.targetId) < 0);
  return out;
}

/** Replace the QB's progression by the given receiver ids, in order (all plain 'read's unless kinds are given). */
export function withProgression(play, ids, kinds) {
  const out = clonePlay(play);
  out.offense.qb.progression = ids.map((id, i) => ({ targetId: id, kind: (kinds && kinds[i]) || 'read' }));
  return out;
}

/** Take a receiver out of the progression (he still runs his route; the quarterback just has no read on him). */
export function withoutRead(play, id) {
  const out = clonePlay(play);
  out.offense.qb.progression = out.offense.qb.progression.filter((r) => r.targetId !== id);
  return out;
}

export function withQbPlan(play, patch) {
  const out = clonePlay(play);
  Object.assign(out.offense.qb, patch);
  return out;
}

/** Change the coverage (and any other play.defense field) and re-derive alignment + assignments. */
export function withCoverage(play, coverageId, patch) {
  const out = clonePlay(play);
  out.defense.coverageId = coverageId;
  if (patch) Object.assign(out.defense, patch);
  applyDefense(out);
  return out;
}

/**
 * Custom per-defender assignments (play.defense.overrides), completed to full contract Assignments, with optional
 * alignment spots. `map` = { defId: assignment | { assignment, align: {dx, dy} } }.
 */
export function withOverrides(play, map) {
  const out = clonePlay(play);
  const d = out.defense;
  if (!d.overrides) d.overrides = {};
  const ctx = { ballY: out.situation.ballY, losX: out.situation.losX, cushion: d.cushion, cornerLeverage: d.cornerLeverage };
  for (const id of Object.keys(map)) {
    const v = map[id];
    const asg = v && v.assignment ? v.assignment : v;
    const full = completeAssignment(asg, ctx);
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

export function withOverride(play, defId, assignment, align) {
  return withOverrides(play, { [defId]: align ? { assignment, align } : assignment });
}

/** A small custom zone (ball frame) a defender simply sits in; he also lines up on its landmark. */
export function parkedZone(dx, dy, size = 3) {
  return { assignment: customRectZone({ dx, dy, width: size, depth: size }), align: { dx: Math.max(1, dx), dy } };
}

/** play.variance: a number sets every amount, an object patches individual amounts. */
export function withVariance(play, v) {
  const out = clonePlay(play);
  if (typeof v === 'number') for (const k of Object.keys(out.variance)) out.variance[k] = v;
  else Object.assign(out.variance, v);
  return out;
}

export function withParams(play, patch) {
  const out = clonePlay(play);
  out.params = { ...(out.params || {}), ...patch };
  return out;
}

export function withSituation(play, patch) {
  const out = clonePlay(play);
  Object.assign(out.situation, patch);
  applyDefense(out);
  return out;
}

/**
 * A quarterback who is slow to process (Coaching-Lab slider qbProcessingScale at its maximum and low pro / awr /
 * ant ratings). Tests that measure what receivers and defenders do BEFORE the throw use it so the ball stays in
 * his hand long enough to observe them; they still gate every sample on the actual release tick.
 */
export function slowQb(play) {
  let out = withParams(play, { qbProcessingScale: 3 });
  out = withAttr(out, 'QB', { pro: 5, awr: 20, ant: 5 });
  return out;
}

/**
 * "Route lab": a play in which the quarterback has NOBODY he may throw to, so the ball stays in his hand while
 * receivers and defenders are observed. The players in `runIds` keep their routes but wear an ineligible number
 * (50-79: the legality rules make them ineligible receivers, so they are never targets); every other skill player
 * stays in to block. Tests still gate each sample on the actual release / scramble tick (lastHeldTick).
 */
export function routeLab(play, runIds) {
  const out = clonePlay(play);
  const keep = idList(runIds);
  for (const p of out.offense.players) {
    if (p.pos === 'QB' || p.pos === 'OL') continue;
    if (keep.indexOf(p.id) >= 0) {
      if (!p.route) throw new Error(`routeLab: ${p.id} has no route`);
      p.num = 70 + keep.indexOf(p.id);
      p.role = 'route';
      p.block = null;
    } else {
      p.role = 'block';
      p.route = null;
      p.block = { rule: 'auto' };
    }
  }
  out.offense.qb.progression = [];
  out.offense.sandbox = false; // the eligibility rules must apply
  return out;
}

/** Ids of the defenders whose assignment is a pass rush (rush, or a real blitz). */
export function rusherIds(play) {
  return play.defense.players.filter((p) => isRusher(p.assignment)).map((p) => p.id);
}

/** Ids of the defenders in coverage. */
export function coverageIdsOf(play) {
  return play.defense.players.filter((p) => !isRusher(p.assignment)).map((p) => p.id);
}

/** Ids of the offensive players who run a route. */
export function receiverIds(play) {
  return play.offense.players.filter((p) => (p.role === 'route' || p.role === 'check_release') && p.route).map((p) => p.id);
}

/** Id of the defender whose man assignment targets the receiver, or null. */
export function manDefenderOf(play, recvId) {
  const d = play.defense.players.find((p) => p.assignment && p.assignment.type === 'man' && p.assignment.targetId === recvId);
  return d ? d.id : null;
}

/** Id of the coverage defender lined up nearest to an offensive player (alignment only). */
export function nearestCoverDefender(play, offId) {
  const o = offPlayer(play, offId);
  let best = null;
  let bd = Infinity;
  for (const d of play.defense.players) {
    if (isRusher(d.assignment)) continue;
    const dist = Math.hypot(d.align.dx - o.align.dx, d.align.dy - o.align.dy);
    if (dist < bd) { bd = dist; best = d.id; }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------------------------------
// Running plays and observing them
// ---------------------------------------------------------------------------------------------------------------------

/** Tick of the first event of a type (optionally filtered), or -1. */
export function eventTick(events, type, pred) {
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.type === type && (!pred || pred(e))) return e.tick;
  }
  return -1;
}

export function eventsOf(events, type, pred) {
  return events.filter((e) => e.type === type && (!pred || pred(e)));
}

/** Tick on which the ball left the quarterback's hand (a pass or a throwaway), or -1. */
export function releaseTickOf(events) {
  for (let i = 0; i < events.length; i++) {
    const t = events[i].type;
    if (t === 'throw_release' || t === 'throwaway') return events[i].tick;
  }
  return -1;
}

/**
 * Step a play by hand. opts = { maxSec (default: to the whistle), record (default false),
 * onTick(world) called AFTER every step (world.tick already advanced; the state is that of tick world.tick - 1),
 * until(world) -> true stops early }.
 * Returns { world, result, events, ticks }.
 */
export function simulate(play, seed, opts = {}) {
  const world = createWorld(play, { seed, record: opts.record === undefined ? false : opts.record });
  const limit = opts.maxSec === undefined ? world.maxTick + 2 : Math.min(world.maxTick + 2, world.snapTick + ticksOf(opts.maxSec) + 1);
  const onTick = opts.onTick || null;
  const until = opts.until || null;
  while (world.phase !== 'dead' && world.tick < limit) {
    step(world);
    if (onTick) onTick(world);
    if (until && until(world)) break;
  }
  return { world, result: world.result, events: world.events, ticks: world.tick };
}

/**
 * Per-tick physical trace of the listed players for the first `maxSec` seconds (or to the whistle).
 * Returns { n, snapTick, releaseTick, endTick, events, result, world, tr: { id: { x, y, vx, vy, speed } } } where each
 * series is indexed by tick (index k = state at the end of tick k). releaseTick / endTick are -1 when they did not
 * happen inside the traced window.
 */
export function trace(play, seed, ids, maxSec) {
  const tr = {};
  const list = idList(ids);
  for (const id of list) tr[id] = { x: [], y: [], vx: [], vy: [], speed: [] };
  let idxs = null;
  const out = simulate(play, seed, {
    maxSec,
    onTick(world) {
      if (!idxs) idxs = list.map((id) => world.byId[id]);
      for (let k = 0; k < list.length; k++) {
        const p = world.players[idxs[k]];
        const s = tr[list[k]];
        s.x.push(p.x);
        s.y.push(p.y);
        s.vx.push(p.vx);
        s.vy.push(p.vy);
        s.speed.push(Math.hypot(p.vx, p.vy));
      }
    },
  });
  const w = out.world;
  return {
    n: tr[list[0]].x.length,
    snapTick: w.snapTick,
    losX: w.losX,
    ballY: w.ballY,
    releaseTick: releaseTickOf(w.events),
    endTick: w.phase === 'dead' ? w.tick - 1 : -1,
    events: w.events,
    result: w.result,
    world: w,
    tr,
  };
}

/**
 * Last tick (inclusive) of a trace on which the quarterback was still a passer holding the ball in the pocket:
 * the tick before the release or before he took off on a scramble (both change what everybody else does), or the
 * last traced tick.
 */
export function lastHeldTick(t) {
  let end = t.n - 1;
  if (t.releaseTick >= 0) end = Math.min(end, t.releaseTick - 1);
  const scr = eventTick(t.events, 'scramble');
  if (scr >= 0) end = Math.min(end, scr - 1);
  return end;
}

/** Id of the receiver the ball was thrown to (the public throw_release event's target), or null. */
export function thrownTo(events) {
  for (let i = 0; i < events.length; i++) if (events[i].type === 'throw_release') return events[i].target || null;
  return null;
}

/**
 * True when what receiver `id` did on `tick` of a trace is a clean sample of him RUNNING HIS ROUTE: the tick is inside
 * the trace and either the ball had not been released yet, or it was thrown to somebody else (a receiver keeps
 * running his route while a ball flies to a team-mate; he only leaves it to play a ball thrown to him).
 */
export function cleanRouteTick(t, tick, id) {
  if (tick < 0 || tick >= t.n) return false;
  const scr = eventTick(t.events, 'scramble');
  if (scr >= 0 && tick >= scr) return false; // receivers convert to the scramble drill
  if (t.releaseTick < 0 || tick < t.releaseTick) return true;
  const target = thrownTo(t.events);
  return target !== null && target !== id;
}

/** First tick k in [from, to] with pred(k) true, or -1. */
export function firstTick(from, to, pred) {
  for (let k = Math.max(0, from); k <= to; k++) if (pred(k)) return k;
  return -1;
}

/** Run a play to the whistle once per seed. Returns rows [{ seed, result, events, recording? }]. */
export function runSeeds(play, seeds, opts = {}) {
  const list = typeof seeds === 'number' ? seedList(seeds) : seeds;
  const rows = [];
  for (const seed of list) {
    if (opts.record) {
      const r = runPlay(play, { seed, record: opts.record });
      rows.push({ seed, result: r.result, events: r.events, recording: r.recording });
    } else {
      const r = runPlayLight(play, seed);
      rows.push({ seed, result: r.result, events: r.events });
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------------------------------
// Recordings
// ---------------------------------------------------------------------------------------------------------------------

export function recIdx(rec, id) {
  const i = rec.meta.playerIds.indexOf(id);
  if (i < 0) throw new Error(`recording has no player ${id}`);
  return i;
}

/** { x, y, vx, vy, heading } of a player in frame `tick` of a recording. */
export function recPlayer(rec, tick, id) {
  const f = rec.frames[tick];
  const k = recIdx(rec, id) * rec.meta.stride;
  return { x: f.p[k], y: f.p[k + 1], vx: f.p[k + 2], vy: f.p[k + 3], heading: f.p[k + 4] };
}

const PHYS_FIELDS = 5; // x, y, vx, vy, heading - the physically observable part of a frame's per-player block

/**
 * First frame index at which the PHYSICAL state (x, y, vx, vy, heading) of any of the listed player indices differs
 * between two recordings; -1 when they agree over the whole common length.
 */
export function firstPhysicalDifference(recA, recB, idxs) {
  const n = Math.min(recA.frames.length, recB.frames.length);
  const stride = recA.meta.stride;
  for (let t = 0; t < n; t++) {
    const a = recA.frames[t].p;
    const b = recB.frames[t].p;
    for (let j = 0; j < idxs.length; j++) {
      const k = idxs[j] * stride;
      for (let f = 0; f < PHYS_FIELDS; f++) if (a[k + f] !== b[k + f]) return t;
    }
  }
  return -1;
}

/**
 * First frame at which anything the DEFENSE could legitimately perceive about the offense differs between two
 * recordings: an offensive player's physical state, the ball, or the quarterback's (public) look point.
 */
export function firstOffenseObservableDifference(recA, recB) {
  const n = Math.min(recA.frames.length, recB.frames.length);
  const stride = recA.meta.stride;
  for (let t = 0; t < n; t++) {
    const fa = recA.frames[t];
    const fb = recB.frames[t];
    for (let i = 0; i < OFFENSE_COUNT; i++) {
      const k = i * stride;
      for (let f = 0; f < PHYS_FIELDS; f++) if (fa.p[k + f] !== fb.p[k + f]) return t;
    }
    for (let f = 0; f < 4; f++) if (fa.ball[f] !== fb.ball[f]) return t;
    if (fa.qb.lookX !== fb.qb.lookX || fa.qb.lookY !== fb.qb.lookY) return t;
  }
  return -1;
}

export const DEFENSE_IDXS = Object.freeze(Array.from({ length: 11 }, (_, i) => OFFENSE_COUNT + i));

/** Recursively Object.freeze a JSON-like value (so any write throws in strict mode / is ignored and detectable). */
export function deepFreeze(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    if (Array.isArray(v)) for (let i = 0; i < v.length; i++) deepFreeze(v[i]);
    else for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}

/** 32-bit FNV-1a hash of a string, as 8 hex digits (a cheap content fingerprint for byte-identity checks). */
export function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Small deterministic PRNG for test-side choices (scrub positions); independent of the simulator's rng. */
export function testRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
