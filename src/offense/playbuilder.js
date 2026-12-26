// PlayConfig assembly (docs/ARCHITECTURE.md section 5): the editable, serializable play document.
//
//   buildPlay(spec)      formation + personnel + concept vs a defense -> complete, valid PlayConfig
//   defaultPlay()        the demo: 11 personnel Shotgun Trips Right, Dagger, vs Nickel Cover 3 (1st & 10, own 35, middle)
//   validatePlay(play)   -> list of problems (empty when the play can be simulated)
//   clonePlay(play)      structured deep copy (plain JSON data only)
//   normalizePlay(play)  fill every missing default so older / partial JSON loads; never mutates its input
//
// The offense comes from offenseBuilder.buildOffense, the defense from defense/coverages.buildDefense (which reads
// the offensive ALIGNMENT only).

import { FIELD, ballSpotY } from '../core/constants.js';
import { resolveParams, diffParams } from '../core/params.js';
import { makeAttrs, makeBody, defaultArchetypeFor } from '../core/attributes.js';
import { buildOffense, DEFAULT_OFFENSE } from './offenseBuilder.js';
import { checkFormation } from './legality.js';
import { buildDefense, applyDefense, validateAssignment, completeAssignment } from '../defense/coverages.js';

export const PLAY_VERSION = 1;

/** The demonstration matchup. */
export const DEFAULT_PLAY_SPEC = Object.freeze({
  formationId: DEFAULT_OFFENSE.formationId,
  personnel: DEFAULT_OFFENSE.personnel,
  conceptId: DEFAULT_OFFENSE.conceptId,
  defense: Object.freeze({ personnel: 'nickel', frontId: 'over', coverageId: 'cover3' }),
  situation: Object.freeze({ down: 1, distance: 10, losX: 45, ballY: 'M' }),
  seed: 12345,
});

export const DEFAULT_SITUATION = Object.freeze({
  down: 1, distance: 10, losX: 45, ballY: FIELD.CENTER_Y, quarter: 1, clockSec: 900, scoreDiff: 0,
  timeoutsOff: 3, timeoutsDef: 3, offAggression: 0.5, defAggression: 0.5, fatigue: 0,
  weather: Object.freeze({ windX: 0, windY: 0, rain: 0 }),
});

export const DEFAULT_VARIANCE = Object.freeze({
  performance: 0.5, reaction: 0.5, alignment: 0.0, qbAccuracy: 0.5, recognition: 0.5, rush: 0.5, execution: 0.5,
});

export const DEFAULT_QB_PLAN = Object.freeze({
  dropType: 'gun_3', progressionMode: 'pure', aggressiveness: 0.5, riskTolerance: 0.5, minSeparation: 1.5, anticipation: 0.5,
});

const DROP_TYPES = ['gun_quick', 'gun_3', 'gun_5', 'uc_3', 'uc_5', 'uc_7', 'pistol'];
const PROGRESSION_MODES = ['pure', 'half_field', 'high_low', 'defender_key', 'coverage'];
const PROTECTIONS = ['man', 'slide_l', 'slide_r', 'half_slide_l', 'half_slide_r', 'max'];
const OFF_ROLES = ['route', 'block', 'check_release', 'qb'];
const READ_KINDS = ['read', 'hot', 'alert', 'checkdown'];
const LOS_MIN = FIELD.GOAL_NEAR + 0.5;
const LOS_MAX = FIELD.GOAL_FAR - 0.5;

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function fin(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function numOr(v, d) {
  return fin(v) ? v : d;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Structured deep copy of plain data (objects, arrays, numbers, strings, booleans, null). Functions and undefined
 * members are dropped, non-finite numbers become null (the same result as a JSON round trip, without the string).
 */
export function clonePlay(play) {
  return cloneValue(play);
}

function cloneValue(v) {
  if (v === null || v === undefined) return v === null ? null : undefined;
  const t = typeof v;
  if (t === 'number') return Number.isFinite(v) ? v : null;
  if (t === 'string' || t === 'boolean') return v;
  if (t !== 'object') return undefined;
  if (Array.isArray(v)) {
    const out = new Array(v.length);
    for (let i = 0; i < v.length; i++) {
      const c = cloneValue(v[i]);
      out[i] = c === undefined ? null : c;
    }
    return out;
  }
  const out = {};
  const keys = Object.keys(v);
  for (let i = 0; i < keys.length; i++) {
    const c = cloneValue(v[keys[i]]);
    if (c !== undefined) out[keys[i]] = c;
  }
  return out;
}

/** Largest wind component accepted (yd/s; 15 yd/s is about 31 mph). */
export const WIND_MAX = 15;
/** Longest pre-snap motion path accepted (yd from the alignment spot through every point). */
export const MOTION_MAX_YD = 45;
/** Most points a motion path may have. */
export const MOTION_MAX_POINTS = 8;

function motionLength(align, pts) {
  let x = isObj(align) ? numOr(align.dx, 0) : 0;
  let y = isObj(align) ? numOr(align.dy, 0) : 0;
  let len = 0;
  for (const q of pts) {
    len += Math.hypot(q.dx - x, q.dy - y);
    x = q.dx;
    y = q.dy;
  }
  return len;
}

function normSituation(s) {
  const src = isObj(s) ? s : {};
  const out = {};
  out.down = clamp(Math.round(numOr(src.down, DEFAULT_SITUATION.down)), 1, 4);
  out.losX = clamp(numOr(src.losX, DEFAULT_SITUATION.losX), LOS_MIN, LOS_MAX);
  const toGoal = FIELD.GOAL_FAR - out.losX;
  out.distance = clamp(numOr(src.distance, DEFAULT_SITUATION.distance), 0.5, Math.max(0.5, toGoal));
  out.ballY = ballSpotY(src.ballY === undefined || src.ballY === null ? 'M' : src.ballY);
  out.quarter = clamp(Math.round(numOr(src.quarter, 1)), 1, 5);
  out.clockSec = clamp(numOr(src.clockSec, 900), 0, 900);
  out.scoreDiff = numOr(src.scoreDiff, 0);
  out.timeoutsOff = clamp(Math.round(numOr(src.timeoutsOff, 3)), 0, 3);
  out.timeoutsDef = clamp(Math.round(numOr(src.timeoutsDef, 3)), 0, 3);
  out.offAggression = clamp(numOr(src.offAggression, 0.5), 0, 1);
  out.defAggression = clamp(numOr(src.defAggression, 0.5), 0, 1);
  out.fatigue = clamp(numOr(src.fatigue, 0), 0, 1);
  const w = isObj(src.weather) ? src.weather : {};
  out.weather = { windX: clamp(numOr(w.windX, 0), -WIND_MAX, WIND_MAX), windY: clamp(numOr(w.windY, 0), -WIND_MAX, WIND_MAX), rain: clamp(numOr(w.rain, 0), 0, 1) };
  return out;
}

function normVariance(v) {
  const src = isObj(v) ? v : {};
  const out = {};
  for (const k of Object.keys(DEFAULT_VARIANCE)) out[k] = clamp(numOr(src[k], DEFAULT_VARIANCE[k]), 0, 1);
  return out;
}

function normPoint(p) {
  const out = { dx: numOr(p && p.dx, 0), dy: numOr(p && p.dy, 0) };
  return out;
}

/** Most waypoints one route may have (a real route is 1-6; the cap keeps a malformed file from freezing the editor). */
export const ROUTE_MAX_POINTS = 32;
/** Most entries the QB's progression may have (there are at most 10 other players). */
export const PROGRESSION_MAX = 11;
/** Most tags a play keeps, and the longest id / name / label / note it keeps (characters). */
export const TAGS_MAX = 12;
export const TEXT_MAX = { id: 80, name: 60, label: 40, tag: 40, notes: 500 };

function cut(s, n) {
  return s.length > n ? s.slice(0, n) : s;
}

function normRoute(r) {
  if (!isObj(r) || !Array.isArray(r.points)) return null;
  const points = [];
  for (const p of r.points) {
    if (!isObj(p) || !fin(p.dx) || !fin(p.dy)) continue;
    const prev = points.length > 0 ? points[points.length - 1] : null;
    // a point on top of the one before it is no leg at all (and a pasted file can hold thousands of them)
    if (prev && prev.dx === p.dx && prev.dy === p.dy && !(fin(p.pause) && p.pause > 0)) continue;
    if (points.length >= ROUTE_MAX_POINTS) break;
    const q = { dx: p.dx, dy: p.dy, cut: p.cut === 'round' || p.cut === 'speed' ? p.cut : 'sharp', speed: clamp(numOr(p.speed, 1), 0.1, 1) };
    if (fin(p.pause) && p.pause > 0) q.pause = p.pause;
    points.push(q);
  }
  if (points.length === 0) return null;
  const out = {
    name: typeof r.name === 'string' ? cut(r.name, TEXT_MAX.label) : 'custom',
    points,
    releaseDelay: Math.max(0, numOr(r.releaseDelay, 0)),
    stem: r.stem === 'outside' || r.stem === 'inside' ? r.stem : 'straight',
    afterEnd: r.afterEnd === 'settle' || r.afterEnd === 'stop' || r.afterEnd === 'block' ? r.afterEnd : 'continue',
    option: null,
  };
  if (isObj(r.option) && Array.isArray(r.option.alternatives)) {
    const alts = r.option.alternatives.filter((a) => Array.isArray(a) && a.length > 0).slice(0, 4).map((a) => a.slice(0, ROUTE_MAX_POINTS));
    if (alts.length > 0) out.option = { kind: r.option.kind || 'choice', alternatives: cloneValue(alts) };
  }
  if (isObj(r.params)) out.params = cloneValue(r.params);
  return out;
}

function normPerson(p, team) {
  const pos = typeof p.pos === 'string' ? p.pos : team === 'O' ? 'WR' : 'CB';
  const archetype = typeof p.archetype === 'string' ? p.archetype : defaultArchetypeFor(pos, p.id);
  return {
    id: cut(String(p.id), TEXT_MAX.id),
    pos,
    label: cut(typeof p.label === 'string' ? p.label : String(p.id), TEXT_MAX.label),
    num: fin(p.num) ? p.num : team === 'O' ? 80 : 20,
    name: cut(typeof p.name === 'string' ? p.name : `Player ${p.id}`, TEXT_MAX.name),
    archetype,
    attrs: makeAttrs(archetype, isObj(p.attrs) ? p.attrs : undefined),
    body: makeBody(archetype, isObj(p.body) ? p.body : undefined),
    align: normPoint(p.align),
  };
}

function normOffPlayer(p) {
  const out = normPerson(p, 'O');
  const isQB = out.pos === 'QB';
  const isOL = out.pos === 'OL';
  out.onLine = p.onLine === undefined ? isOL : !!p.onLine;
  const route = normRoute(p.route);
  let role = OFF_ROLES.indexOf(p.role) >= 0 ? p.role : isQB ? 'qb' : isOL ? 'block' : route ? 'route' : 'block';
  if ((role === 'route' || role === 'check_release') && !route) role = 'block';
  if (isQB) role = 'qb';
  out.role = role;
  out.route = route;
  out.block = isObj(p.block) ? { rule: p.block.rule === 'man' ? 'man' : 'auto' } : role === 'block' || role === 'check_release' ? { rule: 'auto' } : null;
  if (out.block && isObj(p.block) && typeof p.block.targetId === 'string') out.block.targetId = p.block.targetId;
  out.motion = null;
  if (isObj(p.motion) && Array.isArray(p.motion.points)) {
    let pts = p.motion.points.filter((q) => isObj(q) && fin(q.dx) && fin(q.dy)).map((q) => ({ dx: q.dx, dy: q.dy }));
    // a motion is a few points and a few seconds: cut an absurd path where it exceeds the limits
    if (pts.length > MOTION_MAX_POINTS) pts = pts.slice(0, MOTION_MAX_POINTS);
    while (pts.length > 1 && motionLength(p.align, pts) > MOTION_MAX_YD) pts.pop();
    if (pts.length === 1 && motionLength(p.align, pts) > MOTION_MAX_YD) pts = [];
    if (pts.length > 0) out.motion = { type: typeof p.motion.type === 'string' ? p.motion.type : 'shift', points: pts, snapOnMotion: !!p.motion.snapOnMotion };
  }
  return out;
}

function validPlayerList(list) {
  if (!Array.isArray(list) || list.length !== 11) return false;
  for (const p of list) if (!isObj(p) || p.id === undefined || p.id === null || !isObj(p.align)) return false;
  return true;
}

function normQbPlan(q, players) {
  const src = isObj(q) ? q : {};
  const ids = {};
  for (const p of players) ids[p.id] = p;
  const progression = [];
  if (Array.isArray(src.progression)) {
    for (const r of src.progression) {
      if (progression.length >= PROGRESSION_MAX) break;
      if (!isObj(r) || !ids[r.targetId] || !ids[r.targetId].route) continue;
      const e = { targetId: r.targetId, kind: READ_KINDS.indexOf(r.kind) >= 0 ? r.kind : 'read' };
      if (typeof r.tag === 'string') e.tag = cut(r.tag, TEXT_MAX.tag);
      if (typeof r.keyDefender === 'string') e.keyDefender = r.keyDefender;
      if (fin(r.minTime)) e.minTime = r.minTime;
      if (typeof r.rubWith === 'string' && ids[r.rubWith] && r.rubWith !== r.targetId) e.rubWith = r.rubWith;
      progression.push(e);
    }
  }
  return {
    dropType: DROP_TYPES.indexOf(src.dropType) >= 0 ? src.dropType : DEFAULT_QB_PLAN.dropType,
    progressionMode: PROGRESSION_MODES.indexOf(src.progressionMode) >= 0 ? src.progressionMode : DEFAULT_QB_PLAN.progressionMode,
    progression,
    aggressiveness: clamp(numOr(src.aggressiveness, 0.5), 0, 1),
    riskTolerance: clamp(numOr(src.riskTolerance, 0.5), 0, 1),
    minSeparation: clamp(numOr(src.minSeparation, 1.5), 0, 10),
    anticipation: clamp(numOr(src.anticipation, 0.5), 0, 1),
  };
}

function normOffense(o, situation) {
  const src = isObj(o) ? o : {};
  const personnel = src.personnel === undefined || src.personnel === null ? DEFAULT_OFFENSE.personnel : String(src.personnel);
  let built = null;
  const build = () => {
    if (built) return built;
    const spec = {
      formationId: typeof src.formationId === 'string' ? src.formationId : DEFAULT_OFFENSE.formationId,
      personnel,
      conceptId: src.conceptId === undefined ? DEFAULT_OFFENSE.conceptId : src.conceptId,
      ballY: situation.ballY,
      losX: situation.losX,
      sandbox: !!src.sandbox,
    };
    try {
      built = buildOffense(spec);
    } catch (e) {
      built = buildOffense({ ...DEFAULT_OFFENSE, ballY: situation.ballY, losX: situation.losX, sandbox: !!src.sandbox });
    }
    return built;
  };
  let hasPlayers = validPlayerList(src.players);
  if (hasPlayers) {
    // a roster with a repeated id or without exactly one quarterback cannot be simulated: rebuild it
    const ids = {};
    let qbs = 0;
    for (const p of src.players) {
      if (ids[p.id]) hasPlayers = false;
      ids[p.id] = true;
      if (p.pos === 'QB') qbs++;
    }
    if (qbs !== 1) hasPlayers = false;
  }
  const base = hasPlayers ? null : build();
  const players = hasPlayers ? src.players.map(normOffPlayer) : base.players;
  const out = {
    personnel: hasPlayers ? personnel : base.personnel,
    formationId: hasPlayers ? (typeof src.formationId === 'string' ? src.formationId : 'custom') : base.formationId,
    conceptId: hasPlayers ? (typeof src.conceptId === 'string' ? src.conceptId : null) : base.conceptId,
    sandbox: !!src.sandbox,
    players,
    protection: null,
    qb: null,
  };
  const prot = isObj(src.protection) ? src.protection : base ? base.protection : {};
  out.protection = {
    scheme: PROTECTIONS.indexOf(prot.scheme) >= 0 ? prot.scheme : 'man',
    notes: typeof prot.notes === 'string' ? cut(prot.notes, TEXT_MAX.notes) : '',
  };
  out.qb = normQbPlan(isObj(src.qb) ? src.qb : base ? base.qb : null, players);
  return out;
}

// Only a plain object of valid assignments survives (anything else would make the play unbuildable).
function cleanOverrides(o) {
  if (!isObj(o) || Array.isArray(o)) return {};
  const out = {};
  for (const k of Object.keys(o)) {
    const a = o[k];
    if (!isObj(a)) continue;
    // A hand-written override may leave out what the editor would fill in (a man technique, a zone's geometry):
    // it is kept when completeAssignment can finish it, exactly as applyDefense will when it applies it.
    if (validateAssignment(a) && !overrideCompletes(a)) continue;
    out[k] = a;
  }
  return out;
}

function overrideCompletes(a) {
  let done = null;
  try {
    done = completeAssignment(a, { ballY: FIELD.CENTER_Y, losX: DEFAULT_SITUATION.losX });
  } catch (e) {
    done = null;
  }
  return !!done && !validateAssignment(done);
}

/**
 * What normalizePlay would cut or drop from an untrusted play value, as plain sentences (an importer shows them as
 * warnings). -> [text]; empty when nothing is lost. Pure; never throws.
 */
export function normalizeLosses(raw) {
  const out = [];
  if (!isObj(raw)) return out;
  const players = isObj(raw.offense) && Array.isArray(raw.offense.players) ? raw.offense.players : [];
  for (const p of players) {
    if (!isObj(p) || !isObj(p.route) || !Array.isArray(p.route.points)) continue;
    const kept = normRoute(p.route);
    const valid = p.route.points.filter((q) => isObj(q) && fin(q.dx) && fin(q.dy)).length;
    if (valid > ROUTE_MAX_POINTS && kept && kept.points.length >= ROUTE_MAX_POINTS) {
      out.push(`${cut(String(p.id), 12)}'s route had ${valid} points; only the first ${ROUTE_MAX_POINTS} were kept`);
    }
  }
  const prog = isObj(raw.offense) && isObj(raw.offense.qb) && Array.isArray(raw.offense.qb.progression) ? raw.offense.qb.progression : [];
  if (prog.length > PROGRESSION_MAX) out.push(`the read order had ${prog.length} entries; only the first ${PROGRESSION_MAX} usable ones were kept`);
  if (Array.isArray(raw.tags) && raw.tags.length > TAGS_MAX) out.push(`${raw.tags.length} tags; only the first ${TAGS_MAX} were kept`);
  if ((typeof raw.name === 'string' && raw.name.length > TEXT_MAX.name) || (typeof raw.id === 'string' && raw.id.length > TEXT_MAX.id)) out.push('an over-long play name or id was shortened');
  const ov = isObj(raw.defense) && isObj(raw.defense.overrides) && !Array.isArray(raw.defense.overrides) ? raw.defense.overrides : null;
  if (ov) {
    const kept = cleanOverrides(ov);
    for (const k of Object.keys(ov)) {
      if (kept[k]) continue;
      const why = isObj(ov[k]) ? validateAssignment(ov[k]) : 'not an object';
      out.push(`the custom assignment for ${cut(String(k), 12)} was dropped (${why || 'it could not be completed'}); he plays the coverage's own assignment`);
    }
  }
  return out;
}

const DEF_PASS_KEYS = ['zoneParams', 'matchParams', 'rushers', 'blitzers', 'alignOverrides'];

function normDefense(d, offPlayers, situation) {
  const src = isObj(d) ? cloneValue(d) : {};
  const cfg = {
    personnel: src.personnel,
    frontId: src.frontId,
    coverageId: src.coverageId === undefined || src.coverageId === null ? 'cover3' : src.coverageId,
    disguiseId: src.disguiseId,
    cushion: src.cushion,
    cornerLeverage: src.cornerLeverage,
    safetyDepth: src.safetyDepth,
    pressLevel: src.pressLevel,
    overrides: cleanOverrides(src.overrides),
  };
  for (const k of DEF_PASS_KEYS) if (src[k] !== undefined && src[k] !== null) cfg[k] = src[k];
  if (Array.isArray(src.players)) {
    const keep = [];
    for (const p of src.players) {
      if (!isObj(p) || p.id === undefined || p.id === null) continue;
      const n = normPerson(p, 'D');
      n.assignment = null;
      keep.push(n);
    }
    // buildDefense reuses the roster when it matches the package and otherwise regenerates it; syncing through
    // applyDefense keeps the attributes of every defender whose id survives.
    const def = buildDefense(cfg, offPlayers, situation);
    if (keep.length > 0) {
      def.players = keep;
      applyDefense({ situation, offense: { players: offPlayers }, defense: def });
    }
    return def;
  }
  return buildDefense(cfg, offPlayers, situation);
}

/**
 * Fill every missing field of a (possibly partial or older) PlayConfig with defaults and clamp what is out of range.
 * Returns a NEW play; the input is never mutated. Rules:
 *   - situation / variance / params: field-by-field defaults; ballY accepts 'L' | 'M' | 'R' or a number.
 *   - offense: an existing 11-player list is kept (attributes completed from the archetype, routes sanitised);
 *     otherwise the offense is rebuilt from formationId / personnel / conceptId.
 *   - defense: roster kept where the ids match the personnel package; alignment and assignments are ALWAYS
 *     re-derived by applyDefense (they are a function of the offense's alignment), then `overrides` win.
 */
export function normalizePlay(play) {
  const src = isObj(play) ? play : {};
  const situation = normSituation(src.situation);
  const offense = normOffense(src.offense, situation);
  const defense = normDefense(src.defense, offense.players, situation);
  const out = {
    version: PLAY_VERSION,
    id: typeof src.id === 'string' && src.id ? cut(src.id, TEXT_MAX.id) : `play-${offense.formationId}-${offense.conceptId || 'custom'}-${defense.coverageId}`,
    name: typeof src.name === 'string' && src.name ? cut(src.name, TEXT_MAX.name) : defaultName(offense, defense),
    tags: Array.isArray(src.tags) ? src.tags.filter((t) => typeof t === 'string').slice(0, TAGS_MAX).map((t) => cut(t, TEXT_MAX.tag)) : [],
    seed: fin(src.seed) ? Math.floor(src.seed) >>> 0 : DEFAULT_PLAY_SPEC.seed,
    situation,
    offense,
    defense,
    variance: normVariance(src.variance),
    params: diffParams(resolveParams(isObj(src.params) ? src.params : undefined)),
  };
  return out;
}

function titleCase(id) {
  return String(id).split('_').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
}

function defaultName(offense, defense) {
  const concept = offense.conceptId ? titleCase(offense.conceptId) : 'Custom';
  return `${titleCase(offense.formationId)} ${concept} vs ${titleCase(String(typeof defense.personnel === 'string' ? defense.personnel : 'custom'))} ${titleCase(defense.coverageId)}`;
}

/**
 * buildPlay({ formationId, personnel, conceptId, defense: { personnel, frontId, coverageId, disguiseId, cushion,
 *             cornerLeverage, safetyDepth, pressLevel, overrides, ... }, situation, seed,
 *             id?, name?, tags?, variance?, params?, sandbox?, roster?, motion? }) -> complete PlayConfig.
 * Every field is optional; omitted ones take the demo defaults (see DEFAULT_PLAY_SPEC). situation.ballY may be
 * 'L' | 'M' | 'R' or a field y. Throws only when the personnel grouping is invalid (as buildOffense does).
 */
export function buildPlay(spec) {
  const s = isObj(spec) ? spec : {};
  const situation = normSituation({ ...DEFAULT_PLAY_SPEC.situation, ...(isObj(s.situation) ? s.situation : {}) });
  const offense = buildOffense({
    formationId: s.formationId || DEFAULT_PLAY_SPEC.formationId,
    personnel: s.personnel === undefined || s.personnel === null ? DEFAULT_PLAY_SPEC.personnel : s.personnel,
    conceptId: s.conceptId === undefined ? DEFAULT_PLAY_SPEC.conceptId : s.conceptId,
    ballY: situation.ballY,
    losX: situation.losX,
    sandbox: !!s.sandbox,
    roster: s.roster,
    motion: s.motion,
  });
  // The demo front ('over') is the default only for the demo package: another package without an explicit front
  // gets its own default front from the defense library (3-4 -> odd, dime -> wide9, ...).
  const dsrc = isObj(s.defense) ? s.defense : {};
  const dspec = { ...DEFAULT_PLAY_SPEC.defense, ...dsrc };
  const samePackage = dsrc.personnel === undefined || dsrc.personnel === null || dsrc.personnel === DEFAULT_PLAY_SPEC.defense.personnel;
  if ((dsrc.frontId === undefined || dsrc.frontId === null) && !samePackage) delete dspec.frontId;
  const defense = buildDefense(dspec, offense.players, situation);
  return {
    version: PLAY_VERSION,
    id: typeof s.id === 'string' && s.id ? s.id : `play-${offense.formationId}-${offense.conceptId || 'custom'}-${defense.coverageId}`,
    name: typeof s.name === 'string' && s.name ? s.name : defaultName(offense, defense),
    tags: Array.isArray(s.tags) ? s.tags.filter((t) => typeof t === 'string') : [],
    seed: fin(s.seed) ? Math.floor(s.seed) >>> 0 : DEFAULT_PLAY_SPEC.seed,
    situation,
    offense,
    defense,
    variance: normVariance(s.variance),
    params: diffParams(resolveParams(isObj(s.params) ? s.params : undefined)),
  };
}

/**
 * The demonstration play: 11 personnel, Shotgun Trips Right, Dagger vs Nickel (Over) Cover 3; 1st & 10 at the
 * offense's own 35 (losX 45), ball in the middle of the field. `overrides` is merged into the buildPlay spec
 * (e.g. defaultPlay({ defense: { coverageId: 'tampa2' } })).
 */
export function defaultPlay(overrides) {
  const o = isObj(overrides) ? overrides : {};
  return buildPlay({
    ...DEFAULT_PLAY_SPEC,
    name: 'Trips Right Dagger vs Nickel Cover 3',
    ...o,
    defense: isObj(o.defense) ? o.defense : {},
    situation: { ...DEFAULT_PLAY_SPEC.situation, ...(isObj(o.situation) ? o.situation : {}) },
  });
}

function checkPerson(p, where, problems) {
  if (!isObj(p)) {
    problems.push(`${where}: not an object`);
    return false;
  }
  if (typeof p.id !== 'string' || !p.id) problems.push(`${where}: missing id`);
  if (typeof p.pos !== 'string') problems.push(`${where}: missing pos`);
  if (!isObj(p.attrs)) problems.push(`${where}: missing attrs`);
  else {
    for (const k of Object.keys(p.attrs)) {
      if (!fin(p.attrs[k]) || p.attrs[k] < 0 || p.attrs[k] > 99) {
        problems.push(`${where}: attribute ${k} is not a 0-99 number`);
        break;
      }
    }
  }
  if (!isObj(p.body) || !fin(p.body.heightIn) || !fin(p.body.weightLb) || !fin(p.body.armIn)) problems.push(`${where}: missing body`);
  if (!isObj(p.align) || !fin(p.align.dx) || !fin(p.align.dy)) {
    problems.push(`${where}: missing align`);
    return false;
  }
  return true;
}

/**
 * Check a PlayConfig against the contract. Returns a list of plain-English problems; an empty list means
 * createWorld(play) can simulate it. Formation-legality ERRORS are reported unless offense.sandbox is true
 * (warnings never are). Does not mutate the play.
 */
export function validatePlay(play) {
  const problems = [];
  if (!isObj(play)) return ['play is not an object'];
  if (play.version !== PLAY_VERSION) problems.push(`version must be ${PLAY_VERSION}`);
  if (!fin(play.seed)) problems.push('seed must be a finite number');

  const s = play.situation;
  let losX = DEFAULT_SITUATION.losX;
  let ballY = FIELD.CENTER_Y;
  if (!isObj(s)) problems.push('situation is missing');
  else {
    if (!fin(s.losX) || s.losX < FIELD.GOAL_NEAR || s.losX > FIELD.GOAL_FAR) problems.push('situation.losX must be within 10..110');
    else losX = s.losX;
    if (!fin(s.ballY) || s.ballY <= 0 || s.ballY >= FIELD.WIDTH) problems.push('situation.ballY must be a field y inside the sidelines');
    else ballY = s.ballY;
    if (!fin(s.down) || s.down < 1 || s.down > 4) problems.push('situation.down must be 1..4');
    if (!fin(s.distance) || s.distance <= 0) problems.push('situation.distance must be positive');
    if (s.fatigue !== undefined && (!fin(s.fatigue) || s.fatigue < 0 || s.fatigue > 1)) problems.push('situation.fatigue must be 0..1');
  }

  const off = play.offense;
  const offIds = {};
  if (!isObj(off) || !Array.isArray(off.players)) problems.push('offense.players is missing');
  else {
    if (off.players.length !== 11) problems.push(`offense has ${off.players.length} players; 11 are required`);
    let qbs = 0;
    let shapeOk = true;
    for (let i = 0; i < off.players.length; i++) {
      const p = off.players[i];
      const where = `offense player ${isObj(p) && p.id ? p.id : `#${i}`}`;
      if (!checkPerson(p, where, problems)) {
        shapeOk = false;
        continue;
      }
      if (offIds[p.id]) problems.push(`${where}: duplicate id`);
      offIds[p.id] = p;
      if (p.pos === 'QB') qbs++;
      if (OFF_ROLES.indexOf(p.role) < 0) problems.push(`${where}: unknown role ${p.role}`);
      const y = ballY + p.align.dy;
      if (y <= 0 || y >= FIELD.WIDTH) problems.push(`${where}: lined up out of bounds`);
      if (p.role === 'route' || p.role === 'check_release') {
        if (!isObj(p.route) || !Array.isArray(p.route.points) || p.route.points.length === 0) problems.push(`${where}: role ${p.role} needs a route`);
      }
      if (isObj(p.route)) {
        if (!Array.isArray(p.route.points)) problems.push(`${where}: route.points is missing`);
        else if (p.route.points.some((q) => !isObj(q) || !fin(q.dx) || !fin(q.dy))) problems.push(`${where}: route has a non-numeric point`);
        else if (p.route.points.length > ROUTE_MAX_POINTS) problems.push(`${where}: route has ${p.route.points.length} points; at most ${ROUTE_MAX_POINTS} are allowed`);
        if (p.route.releaseDelay !== undefined && (!fin(p.route.releaseDelay) || p.route.releaseDelay < 0)) problems.push(`${where}: route.releaseDelay must be >= 0`);
      }
      if (isObj(p.motion) && (!Array.isArray(p.motion.points) || p.motion.points.some((q) => !isObj(q) || !fin(q.dx) || !fin(q.dy)))) {
        problems.push(`${where}: motion has a non-numeric point`);
      } else if (isObj(p.motion) && (p.motion.points.length > MOTION_MAX_POINTS || motionLength(p.align, p.motion.points) > MOTION_MAX_YD)) {
        problems.push(`${where}: motion path is longer than ${MOTION_MAX_YD} yd or ${MOTION_MAX_POINTS} points`);
      }
    }
    if (qbs !== 1) problems.push(`offense needs exactly one quarterback (found ${qbs})`);
    if (!isObj(off.qb)) problems.push('offense.qb is missing');
    else {
      if (DROP_TYPES.indexOf(off.qb.dropType) < 0) problems.push(`offense.qb.dropType "${off.qb.dropType}" is unknown`);
      if (PROGRESSION_MODES.indexOf(off.qb.progressionMode) < 0) problems.push(`offense.qb.progressionMode "${off.qb.progressionMode}" is unknown`);
      if (!Array.isArray(off.qb.progression)) problems.push('offense.qb.progression is missing');
      else {
        for (const r of off.qb.progression) {
          if (!isObj(r) || !offIds[r.targetId]) problems.push(`progression target ${isObj(r) ? r.targetId : r} is not on the field`);
          else if (!isObj(offIds[r.targetId].route)) problems.push(`progression target ${r.targetId} has no route`);
        }
      }
    }
    if (!isObj(off.protection) || PROTECTIONS.indexOf(off.protection.scheme) < 0) problems.push('offense.protection.scheme is unknown');
    if (shapeOk && off.players.length === 11 && !off.sandbox) {
      const legal = checkFormation(off.players, { sandbox: false, ballY });
      for (const v of legal.violations) if (v.severity === 'error') problems.push(`illegal formation: ${v.message}`);
    }
  }

  const def = play.defense;
  if (!isObj(def) || !Array.isArray(def.players)) problems.push('defense.players is missing');
  else {
    if (def.players.length !== 11) problems.push(`defense has ${def.players.length} players; 11 are required`);
    const seen = {};
    for (let i = 0; i < def.players.length; i++) {
      const p = def.players[i];
      const where = `defender ${isObj(p) && p.id ? p.id : `#${i}`}`;
      if (!checkPerson(p, where, problems)) continue;
      if (seen[p.id]) problems.push(`${where}: duplicate id`);
      if (offIds[p.id]) problems.push(`${where}: id is also used by the offense`);
      seen[p.id] = true;
      const x = losX + p.align.dx;
      const y = ballY + p.align.dy;
      if (p.align.dx <= 0) problems.push(`${where}: lined up on the offense's side of the ball`);
      if (y <= 0 || y >= FIELD.WIDTH || x >= FIELD.LENGTH) problems.push(`${where}: lined up out of bounds`);
      const why = validateAssignment(p.assignment);
      if (why) problems.push(`${where}: bad assignment (${why})`);
      else if ((p.assignment.type === 'man' || p.assignment.type === 'double') && !offIds[p.assignment.targetId]) {
        problems.push(`${where}: assignment targets ${p.assignment.targetId}, who is not on the field`);
      }
    }
    if (def.overrides !== undefined && !isObj(def.overrides)) problems.push('defense.overrides must be an object');
  }

  if (isObj(play.situation) && isObj(play.situation.weather)) {
    const w = play.situation.weather;
    if ((w.windX !== undefined && (!fin(w.windX) || Math.abs(w.windX) > WIND_MAX)) || (w.windY !== undefined && (!fin(w.windY) || Math.abs(w.windY) > WIND_MAX))) {
      problems.push(`situation.weather wind must be within +-${WIND_MAX} yd/s`);
    }
  }
  if (!isObj(play.variance)) problems.push('variance is missing');
  else {
    for (const k of Object.keys(DEFAULT_VARIANCE)) {
      if (!fin(play.variance[k]) || play.variance[k] < 0 || play.variance[k] > 1) problems.push(`variance.${k} must be 0..1`);
    }
  }
  if (play.params !== undefined && !isObj(play.params)) problems.push('params must be an object');
  return problems;
}
