// GRIDIRON LAB - offense designer: every editor action as a plain function of a DRAFT play (the private clone handed
// to store.dispatch(actions.updatePlay(mutator))). No DOM, no store, no engine: unit-tested in node
// (tests/ui-offense/). Each function writes only PlayConfig fields the engine consumes:
//   route.points[*].{dx,dy,cut,speed,pause}, route.{releaseDelay,stem,afterEnd,option}   src/sim/routeRunner.js
//   player.{role,block,motion,align,onLine}                                              world.js, linePlay.js
//   offense.protection.scheme, offense.sandbox                                           linePlay.js, world.js
//   offense.qb.{dropType,progressionMode,progression[*],aggressiveness,...}              qbBrain.js, qbEval.js
// Functions return true (or a value) when the draft changed and false / null when the request made no sense, so the
// panel can tell the user instead of silently doing nothing.
//
// Frames: alignments and motion points are ball-frame { dx, dy } (dx < 0 = backfield, +dy = the offense's left).
// Route points are relative to the player's SNAP SPOT: his alignment, or the end of his motion when he has one.

import { FIELD } from '../../../core/constants.js';
import { ROUTE_MAX_POINTS } from '../../../offense/playbuilder.js';
import { resolveRoute, getRouteTemplate, mirrorRoute, isBackfieldAlign } from '../../../offense/routes.js';
import { buildMotion, getMotionType, motionEndAlign } from '../../../offense/motion.js';
import { mirrorFormation, buildAlignment, getFormation, FORMATIONS, clampAlignmentToField, formationSupports } from '../../../offense/formations.js';
import { setConcept } from '../../../offense/offenseBuilder.js';
import { getConcept, protectionLabel } from '../../../offense/concepts.js';

export const CUT_IDS = Object.freeze(['sharp', 'round', 'speed']);
export const STEM_IDS = Object.freeze(['straight', 'inside', 'outside']);
export const AFTER_END_IDS = Object.freeze(['continue', 'settle', 'stop', 'block']);
export const ROLE_IDS = Object.freeze(['route', 'check_release', 'block']);
export const READ_KIND_IDS = Object.freeze(['read', 'alert', 'hot', 'checkdown']);
export const PROTECTION_IDS = Object.freeze(['man', 'slide_l', 'slide_r', 'half_slide_l', 'half_slide_r', 'max']);
export const DROP_IDS = Object.freeze(['gun_quick', 'gun_3', 'gun_5', 'pistol', 'uc_3', 'uc_5', 'uc_7']);
export const PROGRESSION_MODE_IDS = Object.freeze(['pure', 'half_field', 'high_low', 'defender_key', 'coverage']);

export const RELEASE_DELAY_MAX = 4; // seconds
export const POINT_PAUSE_MAX = 3; // seconds
export const POINT_SPEED_MIN = 0.3;
export const READ_MIN_TIME_MAX = 4; // seconds
export const PARAM_LIMITS = Object.freeze({
  depth: Object.freeze({ min: -3, max: 45, step: 0.5 }),
  width: Object.freeze({ min: 0, max: 30, step: 0.5 }),
  breakAngle: Object.freeze({ min: 10, max: 170, step: 5 }),
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function r2(v) {
  const r = Math.round(v * 100) / 100;
  return r === 0 ? 0 : r;
}

function fin(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function clonePts(pts) {
  return pts.map((q) => ({ ...q }));
}

/** The offensive player with this id, or null. */
export function offPlayer(play, id) {
  const list = play && play.offense ? play.offense.players : [];
  for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
}

/** May this player be given a route? (linemen and the quarterback may not) */
export function isSkill(player) {
  return !!player && player.pos !== 'OL' && player.pos !== 'QB';
}

/** Skill players (everyone but the quarterback and the linemen), in roster order. */
export function skillPlayers(play) {
  return play.offense.players.filter(isSkill);
}

/** Where the player is at the snap: the end of his motion, or his alignment. */
export function snapSpot(player) {
  return player.motion && Array.isArray(player.motion.points) && player.motion.points.length ? motionEndAlign(player) : { dx: player.align.dx, dy: player.align.dy };
}

function runsRoute(p) {
  return !!p && !!p.route && (p.role === 'route' || p.role === 'check_release');
}

// ---------------------------------------------------------------------------------------------------------------
// Progression bookkeeping shared by the route / role / progression editors
// ---------------------------------------------------------------------------------------------------------------

function progressionOf(draft) {
  const qb = draft.offense.qb;
  if (!Array.isArray(qb.progression)) qb.progression = [];
  return qb.progression;
}

function dropFromProgression(draft, id) {
  const qb = draft.offense.qb;
  if (qb && Array.isArray(qb.progression)) qb.progression = qb.progression.filter((r) => r.targetId !== id);
}

// A new receiver joins ahead of the checkdowns (or last, as a checkdown, when he is a check-release back).
function joinProgression(draft, id, kind) {
  const prog = progressionOf(draft);
  if (prog.some((r) => r.targetId === id)) return false;
  const entry = { targetId: id, kind: kind || 'read', tag: 'custom' };
  const cd = prog.findIndex((r) => r.kind === 'checkdown');
  if (entry.kind !== 'checkdown' && cd >= 0) prog.splice(cd, 0, entry);
  else prog.push(entry);
  return true;
}

function protectionNotes(draft) {
  const o = draft.offense;
  const ids = o.players.filter((p) => p.pos !== 'QB' && (p.role === 'block' || p.role === 'check_release')).map((p) => p.id);
  const c = o.conceptId ? getConcept(o.conceptId) : null;
  return `${c ? `${c.name}: ` : ''}${protectionLabel(o.protection.scheme)} protection; blockers ${ids.join(', ')}.`;
}

function refreshNotes(draft) {
  if (draft.offense.protection) draft.offense.protection.notes = protectionNotes(draft);
}

// ---------------------------------------------------------------------------------------------------------------
// 1. Route editor
// ---------------------------------------------------------------------------------------------------------------

function resolveFor(draft, player, templateId, opts) {
  const pseudo = { align: snapSpot(player), onLine: !!player.onLine };
  return resolveRoute(templateId, pseudo, { ballY: draft.situation.ballY, losX: draft.situation.losX, ...(opts || {}) });
}

function ptsDistance(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return Infinity;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i].dx - b[i].dx) + Math.abs(a[i].dy - b[i].dy);
  return d;
}

/**
 * Which side ('L' | 'R') counts as OUTSIDE for the player's current library route. A back's route may have been
 * released to the strong or the weak side by the concept, which the Route itself does not record: it is recovered by
 * resolving the template both ways and keeping the closer shape. undefined = let the template decide.
 */
export function inferRouteSide(draft, player) {
  const r = player && player.route;
  if (!r || !r.params || !getRouteTemplate(r.name)) return undefined;
  let best;
  let bestD = Infinity;
  const sides = ['L', 'R'];
  for (let i = 0; i < sides.length; i++) {
    const d = ptsDistance(resolveFor(draft, player, r.name, { ...r.params, side: sides[i] }).points, r.points);
    if (d < bestD - 1e-9) {
      bestD = d;
      best = sides[i];
    }
  }
  return Number.isFinite(bestD) ? best : undefined;
}

/** True when the route is a library template that can still be re-shaped through its depth / width / angle. */
export function isTemplateRoute(route) {
  return !!route && !!route.params && !!getRouteTemplate(route.name);
}

/**
 * Give the player a route from the library (all 36 templates). opts: { depth, width, breakAngle, side }.
 * A blocker becomes a route runner and joins the quarterback's progression; a check-release back keeps checking
 * first; choosing the Check-and-Release template makes him a check-release player. Returns the new Route or null.
 */
export function applyPresetRoute(draft, id, templateId, opts) {
  const p = offPlayer(draft, id);
  const t = getRouteTemplate(templateId);
  if (!isSkill(p) || !t) return null;
  const o = opts || {};
  const ro = {};
  for (const k of ['depth', 'width', 'breakAngle']) if (fin(o[k])) ro[k] = clamp(o[k], PARAM_LIMITS[k].min, PARAM_LIMITS[k].max);
  if (o.side === 'L' || o.side === 'R') ro.side = o.side;
  p.route = resolveFor(draft, p, t.id, ro);
  if (t.id === 'check_release') {
    p.role = 'check_release';
    p.block = { rule: 'auto' };
  } else if (p.role !== 'check_release') {
    p.role = 'route';
    p.block = null;
  }
  joinProgression(draft, id, p.role === 'check_release' ? 'checkdown' : 'read');
  refreshNotes(draft);
  return p.route;
}

/**
 * Re-shape a library route: patch { depth, width, breakAngle } (only the template's `adjustable` ones matter).
 * Keeps his release delay, stem, after-the-route behaviour and the side it was released to. Hand-edited cuts are
 * rebuilt from the template. Returns false for a custom route.
 */
export function setRouteParams(draft, id, patch) {
  const p = offPlayer(draft, id);
  if (!p || !isTemplateRoute(p.route)) return false;
  const r = p.route;
  const next = { ...r.params };
  let changed = false;
  for (const k of ['depth', 'width', 'breakAngle']) {
    if (!patch || !fin(patch[k])) continue;
    const v = r2(clamp(patch[k], PARAM_LIMITS[k].min, PARAM_LIMITS[k].max));
    if (v !== next[k]) {
      next[k] = v;
      changed = true;
    }
  }
  if (!changed) return false;
  const side = inferRouteSide(draft, p);
  const out = resolveFor(draft, p, r.name, { ...next, side, releaseDelay: r.releaseDelay, stem: r.stem, afterEnd: r.afterEnd });
  if (!r.option) out.option = null; // the user switched the option off: it stays off
  p.route = out;
  return true;
}

function clampPoint(draft, player, dx, dy) {
  const s = snapSpot(player);
  const sx = draft.situation.losX + s.dx;
  const sy = draft.situation.ballY + s.dy;
  const x = clamp(sx + dx, 0.5, FIELD.LENGTH - 0.5);
  const y = clamp(sy + dy, 0.5, FIELD.WIDTH - 0.5);
  return { dx: r2(x - sx), dy: r2(y - sy) };
}

// A hand-edited shape is no longer the named template: its parameters would re-resolve to the old shape, and the
// option alternatives were authored for the old break.
function markCustom(route) {
  if (route.params) delete route.params;
  if (route.option) route.option = null;
}

/**
 * Edit one waypoint numerically. patch: { depth (yards past the LINE OF SCRIMMAGE), lateral (yards left (+) / right (-)
 * of where he starts), cut, speed (0.3..1 of top speed on the leg INTO the point), pause (seconds held at the point) }.
 */
export function setRoutePoint(draft, id, index, patch) {
  const p = offPlayer(draft, id);
  if (!p || !p.route || !patch) return false;
  const pt = p.route.points[index];
  if (!pt) return false;
  let changed = false;
  if (fin(patch.depth) || fin(patch.lateral)) {
    const s = snapSpot(p);
    const q = clampPoint(draft, p, fin(patch.depth) ? patch.depth - s.dx : pt.dx, fin(patch.lateral) ? patch.lateral : pt.dy);
    if (q.dx !== pt.dx || q.dy !== pt.dy) {
      pt.dx = q.dx;
      pt.dy = q.dy;
      markCustom(p.route);
      changed = true;
    }
  }
  if (typeof patch.cut === 'string' && CUT_IDS.indexOf(patch.cut) >= 0 && patch.cut !== pt.cut) {
    pt.cut = patch.cut;
    changed = true;
  }
  if (fin(patch.speed)) {
    const v = r2(clamp(patch.speed, POINT_SPEED_MIN, 1));
    if (v !== pt.speed) {
      pt.speed = v;
      changed = true;
    }
  }
  if (fin(patch.pause)) {
    const v = r2(clamp(patch.pause, 0, POINT_PAUSE_MAX));
    if (v !== (pt.pause || 0)) {
      if (v > 0) pt.pause = v;
      else delete pt.pause;
      changed = true;
    }
  }
  return changed;
}

/** Add a waypoint after the last one: 4 yards further along the last leg. Returns the new index or -1. */
export function addRoutePoint(draft, id) {
  const p = offPlayer(draft, id);
  if (!p || !p.route || !p.route.points.length) return -1;
  const pts = p.route.points;
  const last = pts[pts.length - 1];
  const prev = pts.length > 1 ? pts[pts.length - 2] : { dx: 0, dy: 0 };
  let ux = last.dx - prev.dx;
  let uy = last.dy - prev.dy;
  const l = Math.hypot(ux, uy);
  if (l < 1e-6) {
    ux = 1;
    uy = 0;
  } else {
    ux /= l;
    uy /= l;
  }
  if (pts.length >= ROUTE_MAX_POINTS) return -1;
  const q = clampPoint(draft, p, last.dx + ux * 4, last.dy + uy * 4);
  if (q.dx === last.dx && q.dy === last.dy) return -1;
  pts.push({ dx: q.dx, dy: q.dy, cut: 'sharp', speed: 1 });
  markCustom(p.route);
  return pts.length - 1;
}

/** Remove one waypoint (a route keeps at least one). */
export function removeRoutePoint(draft, id, index) {
  const p = offPlayer(draft, id);
  if (!p || !p.route) return false;
  const pts = p.route.points;
  if (pts.length <= 1 || !(index >= 0 && index < pts.length)) return false;
  pts.splice(index, 1);
  markCustom(p.route);
  return true;
}

/** Seconds he waits after the snap before releasing (for a check-release player: how long he checks for a blitzer). */
export function setReleaseDelay(draft, id, seconds) {
  const p = offPlayer(draft, id);
  if (!p || !p.route || !fin(seconds)) return false;
  const v = r2(clamp(seconds, 0, RELEASE_DELAY_MAX));
  if (v === (p.route.releaseDelay || 0)) return false;
  p.route.releaseDelay = v;
  return true;
}

/** How the vertical stem is released: 'straight' | 'inside' | 'outside' (a slight lean that sets up the break). */
export function setRouteStem(draft, id, stem) {
  const p = offPlayer(draft, id);
  if (!p || !p.route || STEM_IDS.indexOf(stem) < 0 || p.route.stem === stem) return false;
  p.route.stem = stem;
  return true;
}

/** What he does after the last point: 'continue' | 'settle' | 'stop' | 'block'. */
export function setRouteAfterEnd(draft, id, afterEnd) {
  const p = offPlayer(draft, id);
  if (!p || !p.route || AFTER_END_IDS.indexOf(afterEnd) < 0 || p.route.afterEnd === afterEnd) return false;
  p.route.afterEnd = afterEnd;
  return true;
}

/** Which option-route modes this route supports right now: any of 'off', 'template', 'either_way'. */
export function optionModes(route) {
  const out = ['off'];
  if (!route) return out;
  const t = isTemplateRoute(route) ? getRouteTemplate(route.name) : null;
  if (t && t.hasOption) out.push('template');
  const pts = route.points;
  if (pts.length >= 2 && Math.abs(pts[pts.length - 1].dy - pts[pts.length - 2].dy) >= 1) out.push('either_way');
  return out;
}

/** The option mode the route is in: 'off' | 'template' | 'either_way' | 'other' (an imported option we did not build). */
export function optionModeOf(route) {
  if (!route || !route.option) return 'off';
  const t = isTemplateRoute(route) ? getRouteTemplate(route.name) : null;
  if (t && t.hasOption) return 'template';
  return route.option.kind === 'in_or_out' && route.option.alternatives.length === 2 ? 'either_way' : 'other';
}

/**
 * Option-route alternatives.
 *   'off'         he runs the route exactly as drawn.
 *   'template'    the library's own option (Option / Choice / Sit): alternatives rebuilt from the template.
 *   'either_way'  any route with a lateral final break: he reads the nearest defender's leverage at the break and
 *                 takes the drawn break or its mirror image, whichever goes away from him (engine kind 'in_or_out').
 */
export function setRouteOption(draft, id, mode) {
  const p = offPlayer(draft, id);
  if (!p || !p.route || optionModes(p.route).indexOf(mode) < 0) return false;
  const r = p.route;
  if (mode === 'off') {
    if (!r.option) return false;
    r.option = null;
    return true;
  }
  if (mode === 'template') {
    const side = inferRouteSide(draft, p);
    const fresh = resolveFor(draft, p, r.name, { ...r.params, side });
    if (!fresh.option) return false;
    r.option = fresh.option;
    r.points = fresh.points;
    return true;
  }
  const pts = r.points;
  const n = pts.length;
  const last = pts[n - 1];
  const prev = pts[n - 2];
  const alt = clonePts(pts);
  const q = clampPoint(draft, p, last.dx, prev.dy - (last.dy - prev.dy));
  alt[n - 1].dx = q.dx;
  alt[n - 1].dy = q.dy;
  r.option = { kind: 'in_or_out', alternatives: [clonePts(pts), alt] };
  return true;
}

function clampRoute(draft, player) {
  const r = player.route;
  const fix = (pts) => {
    for (let i = 0; i < pts.length; i++) {
      const q = clampPoint(draft, player, pts[i].dx, pts[i].dy);
      pts[i].dx = q.dx;
      pts[i].dy = q.dy;
    }
  };
  fix(r.points);
  if (r.option && Array.isArray(r.option.alternatives)) r.option.alternatives.forEach(fix);
}

function mirroredName(name) {
  const n = typeof name === 'string' && name ? name : 'custom';
  if (n === 'custom') return n;
  return /_mirrored$/.test(n) ? n.replace(/_mirrored$/, '') : `${n}_mirrored`;
}

/**
 * Mirror the player's route left / right about his own stem (an in-breaking route becomes out-breaking). The mirrored
 * shape is no longer the library template, so it becomes a hand-shaped route named "<route>_mirrored".
 */
export function mirrorPlayerRoute(draft, id) {
  const p = offPlayer(draft, id);
  if (!p || !p.route) return false;
  const before = JSON.stringify(p.route.points);
  const m = mirrorRoute(p.route);
  delete m.params;
  m.name = mirroredName(p.route.name);
  if (m.stem === 'inside') m.stem = 'outside';
  else if (m.stem === 'outside') m.stem = 'inside';
  p.route = m;
  clampRoute(draft, p);
  return JSON.stringify(p.route.points) !== before || m.stem !== 'straight';
}

/**
 * Copy one receiver's route to another. opts.mirror: 'auto' (default: mirrored when the two start on opposite sides
 * of the ball, so inside stays inside), true or false. The target becomes a route runner (a check-release player
 * keeps checking first) and joins the progression. Returns { mirrored } or null.
 */
export function copyRoute(draft, fromId, toId, opts) {
  const a = offPlayer(draft, fromId);
  const b = offPlayer(draft, toId);
  if (!a || !a.route || !isSkill(b) || a === b) return null;
  const want = opts && typeof opts.mirror === 'boolean' ? opts.mirror : 'auto';
  const sa = snapSpot(a).dy;
  const sb = snapSpot(b).dy;
  const mirrored = want === 'auto' ? (sa > 0.25 && sb < -0.25) || (sa < -0.25 && sb > 0.25) : want;
  const src = JSON.parse(JSON.stringify(a.route));
  const route = mirrored ? mirrorRoute(src) : src;
  // The template parameters describe the shape from the SOURCE spot; from the new spot the clamps differ.
  delete route.params;
  b.route = route;
  clampRoute(draft, b);
  if (b.role !== 'check_release') {
    b.role = 'route';
    b.block = null;
  }
  joinProgression(draft, toId, b.role === 'check_release' ? 'checkdown' : 'read');
  refreshNotes(draft);
  return { mirrored };
}

/** Remove the route: he stays in to block and leaves the progression. */
export function clearPlayerRoute(draft, id) {
  const p = offPlayer(draft, id);
  if (!p || !p.route) return false;
  p.route = null;
  p.role = 'block';
  p.block = { rule: 'auto' };
  dropFromProgression(draft, id);
  refreshNotes(draft);
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// 2. Concept, flip and mirror
// ---------------------------------------------------------------------------------------------------------------

/**
 * Install a concept on the CURRENT alignment (hand-moved players and motions stay where they are; the ribbon's
 * concept select rebuilds the formation instead). Routes, roles, protection, drop and read order come from the
 * concept. Returns false for an unknown concept.
 */
export function applyConceptHere(draft, conceptId) {
  if (!getConcept(conceptId)) return false;
  const keep = draft.offense.sandbox;
  draft.offense = setConcept(draft.offense, conceptId, { ballY: draft.situation.ballY, losX: draft.situation.losX });
  draft.offense.sandbox = !!keep;
  return true;
}

function twinFormationId(id) {
  const f = getFormation(id);
  if (!f) return null;
  if (f.mirrorOf) return f.mirrorOf;
  for (let i = 0; i < FORMATIONS.length; i++) if (FORMATIONS[i].mirrorOf === id) return FORMATIONS[i].id;
  return null;
}

// Does this roster line up exactly like `formationId` would? (then the play can keep / take that formation's name)
function matchesFormation(draft, players, formationId) {
  if (!formationId || !getFormation(formationId) || !formationSupports(formationId, draft.offense.personnel)) return false;
  let ref;
  try {
    ref = buildAlignment(formationId, draft.offense.personnel, { ballY: draft.situation.ballY });
  } catch (e) {
    return false;
  }
  const by = {};
  for (let i = 0; i < ref.length; i++) by[ref[i].id] = ref[i];
  for (let i = 0; i < players.length; i++) {
    const q = by[players[i].id];
    if (!q || Math.abs(q.align.dx - players[i].align.dx) > 0.02 || Math.abs(q.align.dy - players[i].align.dy) > 0.02 || !!q.onLine !== !!players[i].onLine) return false;
  }
  return true;
}

function flipSchemeSide(scheme) {
  if (/_l$/.test(scheme)) return scheme.replace(/_l$/, '_r');
  if (/_r$/.test(scheme)) return scheme.replace(/_r$/, '_l');
  return scheme;
}

function mirrorOffense(draft, withProtection) {
  const o = draft.offense;
  const ballY = draft.situation.ballY;
  let players = mirrorFormation(o.players);
  // Off the hash the two sides have different room: keep everybody inside the sidelines.
  players = clampAlignmentToField(players, ballY);
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.motion) {
      p.motion = { ...p.motion, points: p.motion.points.map((q) => ({ dx: q.dx, dy: r2(clamp(ballY + q.dy, 1, FIELD.WIDTH - 1) - ballY) })) };
    }
  }
  o.players = players;
  for (let i = 0; i < players.length; i++) if (players[i].route) clampRoute(draft, players[i]);
  const twin = twinFormationId(o.formationId);
  if (matchesFormation(draft, players, twin)) o.formationId = twin;
  else if (!matchesFormation(draft, players, o.formationId)) o.formationId = 'custom';
  if (withProtection && o.protection) o.protection.scheme = flipSchemeSide(o.protection.scheme);
  refreshNotes(draft);
  return true;
}

/**
 * Flip the formation: everybody lines up on the other side of the ball (paired linemen trade spots), and each
 * player's route and motion flip with him so inside stays inside. The protection call is NOT changed - "slide left"
 * still slides left - so the protection now relates to the formation's strength the other way round.
 */
export function flipFormation(draft) {
  return mirrorOffense(draft, false);
}

/** Mirror the whole offensive play: flipFormation plus the protection call (slide / half-slide left <-> right). */
export function mirrorPlay(draft) {
  return mirrorOffense(draft, true);
}

// ---------------------------------------------------------------------------------------------------------------
// 3. Motion
// ---------------------------------------------------------------------------------------------------------------

// A library route is authored inside / outside relative to where he STARTS the play. When the snap spot moves (a
// motion is added, changed or removed) it is rebuilt from the new spot; hand-shaped routes are left alone.
function refitRoute(draft, player) {
  const r = player.route;
  if (!isTemplateRoute(r)) return false;
  const out = resolveFor(draft, player, r.name, { ...r.params, releaseDelay: r.releaseDelay, stem: r.stem, afterEnd: r.afterEnd });
  if (!r.option) out.option = null;
  player.route = out;
  return true;
}

function qbDepth(draft) {
  const list = draft.offense.players;
  for (let i = 0; i < list.length; i++) if (list[i].pos === 'QB') return list[i].align.dx;
  return -5;
}

/**
 * Put a player in pre-snap motion. type: 'jet' | 'orbit' | 'return' | 'shift' | 'across', or 'none' / null to
 * remove it. opts: { snapOnMotion (default: the type's own), to: { dx, dy } (shift / across target) }.
 * His library route is re-fitted to the new snap spot. Returns the motion (or null when removed), undefined when
 * nothing changed / the request was invalid.
 */
export function setMotion(draft, id, type, opts) {
  const p = offPlayer(draft, id);
  if (!p) return undefined;
  if (!type || type === 'none') {
    if (!p.motion) return undefined;
    p.motion = null;
    refitRoute(draft, p);
    return null;
  }
  if (!getMotionType(type)) return undefined;
  const o = opts || {};
  p.motion = buildMotion(p, type, { ballY: draft.situation.ballY, qbDx: qbDepth(draft), snapOnMotion: o.snapOnMotion, to: o.to });
  refitRoute(draft, p);
  return p.motion;
}

/** Snap timing: true = the ball is snapped while he is still moving; false = he arrives, sets for a count, then the snap. */
export function setMotionSnap(draft, id, snapOnMotion) {
  const p = offPlayer(draft, id);
  if (!p || !p.motion || !!p.motion.snapOnMotion === !!snapOnMotion) return false;
  p.motion.snapOnMotion = !!snapOnMotion;
  return true;
}

/**
 * Move the END of the motion (his snap spot). patch: { depth (yards BEHIND the line, >= 1), lateral (yards left (+) /
 * right (-) of the ball) }. His library route is re-fitted.
 */
export function setMotionEnd(draft, id, patch) {
  const p = offPlayer(draft, id);
  if (!p || !p.motion || !p.motion.points.length || !patch) return false;
  const e = p.motion.points[p.motion.points.length - 1];
  const ballY = draft.situation.ballY;
  const dx = fin(patch.depth) ? r2(-clamp(patch.depth, 1, 12)) : e.dx;
  const dy = fin(patch.lateral) ? r2(clamp(ballY + patch.lateral, 1.5, FIELD.WIDTH - 1.5) - ballY) : e.dy;
  if (dx === e.dx && dy === e.dy) return false;
  e.dx = dx;
  e.dy = dy;
  refitRoute(draft, p);
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// 4. Protection
// ---------------------------------------------------------------------------------------------------------------

/** The protection call the line works from: 'man' | 'slide_l' | 'slide_r' | 'half_slide_l' | 'half_slide_r' | 'max'. */
export function setProtectionScheme(draft, scheme) {
  if (PROTECTION_IDS.indexOf(scheme) < 0 || draft.offense.protection.scheme === scheme) return false;
  draft.offense.protection.scheme = scheme;
  refreshNotes(draft);
  return true;
}

function defaultRouteFor(player) {
  if (isBackfieldAlign({ align: snapSpot(player), onLine: player.onLine })) return 'flat';
  return player.pos === 'TE' ? 'flat' : 'hitch';
}

/**
 * A skill player's job on the play:
 *   'route'          releases at the snap (he gets a default route if he has none and joins the progression)
 *   'check_release'  pass-protects first, leaks out as a late outlet once nobody comes (default route: Check-and-Release)
 *   'block'          stays in to protect for the whole play (his route is removed and he leaves the progression)
 */
export function setRole(draft, id, role) {
  const p = offPlayer(draft, id);
  if (!isSkill(p) || ROLE_IDS.indexOf(role) < 0 || p.role === role) return false;
  if (role === 'block') return clearPlayerRoute(draft, id);
  if (role === 'route') {
    if (!p.route) p.route = resolveFor(draft, p, defaultRouteFor(p), {});
    else if (p.route.name === 'check_release' && p.route.releaseDelay >= 0.9) p.route.releaseDelay = 0; // no check time left over
    p.role = 'route';
    p.block = null;
    joinProgression(draft, id, 'read');
  } else {
    if (!p.route) p.route = resolveFor(draft, p, 'check_release', {});
    if (!(p.route.releaseDelay > 0)) p.route.releaseDelay = 0.9;
    p.role = 'check_release';
    p.block = { rule: 'auto' };
    joinProgression(draft, id, 'checkdown');
  }
  refreshNotes(draft);
  return true;
}

/** Who may be told to block a specific defender: linemen, and skill players who are in protection. */
export function isProtector(player) {
  return !!player && player.pos !== 'QB' && (player.pos === 'OL' || player.role === 'block' || player.role === 'check_release');
}

/**
 * Individual assignment: this blocker takes THAT defender and nobody else (linePlay block.rule 'man').
 * targetId null / 'auto' returns him to the scheme's rules.
 */
export function setBlockTarget(draft, id, targetId) {
  const p = offPlayer(draft, id);
  if (!isProtector(p)) return false;
  const cur = p.block && p.block.rule === 'man' ? p.block.targetId : null;
  if (!targetId || targetId === 'auto') {
    if (cur === null || cur === undefined) return false;
    p.block = { rule: 'auto' };
    return true;
  }
  if (!draft.defense.players.some((d) => d.id === targetId) || cur === targetId) return false;
  p.block = { rule: 'man', targetId };
  return true;
}

/** The current hot receiver's id, or null. */
export function hotReceiver(play) {
  const prog = play.offense.qb.progression || [];
  for (let i = 0; i < prog.length; i++) if (prog[i].kind === 'hot') return prog[i].targetId;
  return null;
}

/**
 * Hot route: the receiver the quarterback throws to AT ONCE when he sees a free rusher he cannot outlast
 * (progression kind 'hot'). One hot receiver at a time; null clears it (the previous hot read becomes a normal read).
 */
export function setHotReceiver(draft, id) {
  const prog = progressionOf(draft);
  const cur = hotReceiver(draft);
  if ((id || null) === cur) return false;
  if (id) {
    const p = offPlayer(draft, id);
    if (!runsRoute(p)) return false;
    joinProgression(draft, id, 'read');
  }
  for (let i = 0; i < prog.length; i++) {
    if (prog[i].kind === 'hot') prog[i].kind = 'read';
    if (id && prog[i].targetId === id) prog[i].kind = 'hot';
  }
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// 5. Quarterback progression
// ---------------------------------------------------------------------------------------------------------------

/** Move the read at position `from` to position `to` (0-based; drag-to-reorder and the up / down buttons). */
export function moveRead(draft, from, to) {
  const prog = progressionOf(draft);
  const n = prog.length;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= n) return false;
  const t = clamp(to, 0, n - 1);
  if (t === from) return false;
  const e = prog.splice(from, 1)[0];
  prog.splice(t, 0, e);
  return true;
}

/** 'read' | 'alert' | 'hot' | 'checkdown' for the read at `index`. Only one hot read exists at a time. */
export function setReadKind(draft, index, kind) {
  const prog = progressionOf(draft);
  const e = prog[index];
  if (!e || READ_KIND_IDS.indexOf(kind) < 0 || e.kind === kind) return false;
  if (kind === 'hot') for (let i = 0; i < prog.length; i++) if (prog[i].kind === 'hot') prog[i].kind = 'read';
  e.kind = kind;
  return true;
}

/**
 * The defender this read is thrown off: 'none', 'auto' (the defender nearest the route's break area) or a defender
 * id. The engine uses it in the 'defender_key' and 'high_low' progression modes.
 */
export function setReadKey(draft, index, key) {
  const e = progressionOf(draft)[index];
  if (!e) return false;
  const cur = typeof e.keyDefender === 'string' ? e.keyDefender : 'none';
  const want = !key || key === 'none' ? 'none' : key;
  if (want === cur) return false;
  if (want === 'none') delete e.keyDefender;
  else if (want === 'auto' || draft.defense.players.some((d) => d.id === want)) e.keyDefender = want;
  else return false;
  return true;
}

/** "Not before": the earliest time after the snap (s) the quarterback will leave this read as covered. 0 clears it. */
export function setReadMinTime(draft, index, seconds) {
  const e = progressionOf(draft)[index];
  if (!e || !fin(seconds)) return false;
  const v = r2(clamp(seconds, 0, READ_MIN_TIME_MAX));
  if (v === (e.minTime || 0)) return false;
  if (v > 0) e.minTime = v;
  else delete e.minTime;
  return true;
}

/** Take a receiver out of the read order (he still runs his route; the quarterback only finds him on a scramble). */
export function removeRead(draft, index) {
  const prog = progressionOf(draft);
  if (!(index >= 0 && index < prog.length)) return false;
  prog.splice(index, 1);
  return true;
}

/** Receivers who run a route but are not in the read order. */
export function unreadReceivers(play) {
  const prog = play.offense.qb.progression || [];
  return play.offense.players.filter((p) => runsRoute(p) && !prog.some((r) => r.targetId === p.id)).map((p) => p.id);
}

/** Add a route runner to the read order (ahead of the checkdowns; a check-release back joins as a checkdown). */
export function addRead(draft, id) {
  const p = offPlayer(draft, id);
  if (!runsRoute(p)) return false;
  return joinProgression(draft, id, p.role === 'check_release' ? 'checkdown' : 'read');
}

/**
 * Quarterback plan. patch: { dropType, progressionMode, aggressiveness (0..1), riskTolerance (0..1),
 * minSeparation (0..5 yd), anticipation (0..1) }. Unknown ids are ignored.
 */
export function setQbPlan(draft, patch) {
  const qb = draft.offense.qb;
  const p = patch || {};
  let changed = false;
  if (typeof p.dropType === 'string' && DROP_IDS.indexOf(p.dropType) >= 0 && qb.dropType !== p.dropType) {
    qb.dropType = p.dropType;
    changed = true;
  }
  if (typeof p.progressionMode === 'string' && PROGRESSION_MODE_IDS.indexOf(p.progressionMode) >= 0 && qb.progressionMode !== p.progressionMode) {
    qb.progressionMode = p.progressionMode;
    changed = true;
  }
  const nums = [['aggressiveness', 0, 1], ['riskTolerance', 0, 1], ['minSeparation', 0, 5], ['anticipation', 0, 1]];
  for (let i = 0; i < nums.length; i++) {
    const k = nums[i][0];
    if (!fin(p[k])) continue;
    const v = r2(clamp(p[k], nums[i][1], nums[i][2]));
    if (v !== qb[k]) {
      qb[k] = v;
      changed = true;
    }
  }
  return changed;
}

// ---------------------------------------------------------------------------------------------------------------
// 6. Sandbox
// ---------------------------------------------------------------------------------------------------------------

/** Sandbox mode: illegal formations are reported but still simulated (validatePlay and world.js honour the flag). */
export function setSandbox(draft, on) {
  if (!!draft.offense.sandbox === !!on) return false;
  draft.offense.sandbox = !!on;
  return true;
}
