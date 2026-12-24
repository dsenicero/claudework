// GRIDIRON LAB - design-mode edits as plain functions of a DRAFT play (the private clone handed to
// store.dispatch(actions.updatePlay(mutator))). No DOM, no store: unit-tested in node.
//
// Coordinates: alignments are ball-frame { dx, dy } (dx < 0 = offensive backfield, +dy = offense's left); route points
// are relative to the player's alignment spot in the same axes. A defender is never moved directly: his spot is
// stored in play.defense.alignOverrides[id] and applyDefense (run by the store after every edit) puts him there.

import { FIELD } from '../../core/constants.js';

export const GRID_STEP = 0.5;
export const OFF_MAX_DX = -0.5; // nobody lines up in the neutral zone
export const OFF_MIN_DX = -15;
export const DEF_MIN_DX = 0.75;
export const SIDELINE_MARGIN = 1;
export const CUTS = Object.freeze(['sharp', 'round', 'speed']);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function r2(v) {
  const r = Math.round(v * 100) / 100;
  return r === 0 ? 0 : r;
}

/** Round to the grid (step 0 / false = no snapping, just 0.01 yd rounding). */
export function snapTo(v, step) {
  if (!(step > 0)) return r2(v);
  return r2(Math.round(v / step) * step);
}

function locate(draft, id) {
  const off = draft.offense.players;
  for (let i = 0; i < off.length; i++) if (off[i].id === id) return { player: off[i], team: 'O' };
  const def = draft.defense.players;
  for (let i = 0; i < def.length; i++) if (def[i].id === id) return { player: def[i], team: 'D' };
  return null;
}

/** May this offensive player run a route? (linemen and the quarterback may not) */
export function canRunRoute(player) {
  return !!player && player.pos !== 'OL' && player.pos !== 'QB';
}

/**
 * Move a player to ball-frame (dx, dy). opts: { snap: grid step or 0 }. Offense: writes align (clamped behind the
 * line and inside the sidelines) and re-derives onLine. Defense: writes defense.alignOverrides[id].
 * Returns the applied { dx, dy } or null for an unknown id.
 */
export function movePlayer(draft, id, dx, dy, opts) {
  const hit = locate(draft, id);
  if (!hit) return null;
  const step = opts && opts.snap ? opts.snap : 0;
  const ballY = draft.situation.ballY;
  const losX = draft.situation.losX;
  const yMin = SIDELINE_MARGIN - ballY;
  const yMax = FIELD.WIDTH - SIDELINE_MARGIN - ballY;
  if (hit.team === 'O') {
    const nx = clamp(snapTo(dx, step), Math.max(OFF_MIN_DX, 0.5 - losX), OFF_MAX_DX);
    const ny = clamp(snapTo(dy, step), yMin, yMax);
    hit.player.align = { dx: r2(nx), dy: r2(ny) };
    hit.player.onLine = nx > -1 + 1e-6; // within a yard of the ball = on the line (src/offense/legality.js)
    return hit.player.align;
  }
  const nx = clamp(snapTo(dx, step), DEF_MIN_DX, FIELD.LENGTH - 0.75 - losX);
  const ny = clamp(snapTo(dy, step), yMin, yMax);
  if (!draft.defense.alignOverrides || typeof draft.defense.alignOverrides !== 'object') draft.defense.alignOverrides = {};
  draft.defense.alignOverrides[id] = { dx: r2(nx), dy: r2(ny) };
  return draft.defense.alignOverrides[id];
}

/** Remove a defender's hand-placed spot (he goes back to where the coverage lines him up). */
export function resetDefenderSpot(draft, id) {
  const ao = draft.defense.alignOverrides;
  if (!ao || !ao[id]) return false;
  delete ao[id];
  if (Object.keys(ao).length === 0) delete draft.defense.alignOverrides;
  return true;
}

function clampRoutePoint(draft, player, dx, dy, step) {
  const sx = draft.situation.losX + player.align.dx;
  const sy = draft.situation.ballY + player.align.dy;
  const x = clamp(sx + snapTo(dx, step), 0.5, FIELD.LENGTH - 0.5);
  const y = clamp(sy + snapTo(dy, step), 0.5, FIELD.WIDTH - 0.5);
  return { dx: r2(x - sx), dy: r2(y - sy) };
}

/** Move route point `index` of player `id` to (dx, dy) relative to his spot. Returns the point or null. */
export function moveRoutePoint(draft, id, index, dx, dy, opts) {
  const hit = locate(draft, id);
  if (!hit || hit.team !== 'O' || !hit.player.route) return null;
  const pts = hit.player.route.points;
  if (!(index >= 0 && index < pts.length)) return null;
  const p = clampRoutePoint(draft, hit.player, dx, dy, opts && opts.snap ? opts.snap : 0);
  pts[index].dx = p.dx;
  pts[index].dy = p.dy;
  markCustom(hit.player.route);
  return pts[index];
}

function markCustom(route) {
  // An edited route is no longer the named template: template parameters would re-resolve to the old shape.
  if (route.params) delete route.params;
  if (route.option) route.option = null;
}

/**
 * Insert a control point BEFORE `index` (0 = between the player and his first point; points.length = append).
 * point: { dx, dy, cut?, speed? } relative to the player's spot. Returns the new index or -1.
 */
export function insertRoutePoint(draft, id, index, point, opts) {
  const hit = locate(draft, id);
  if (!hit || hit.team !== 'O' || !hit.player.route) return -1;
  const pts = hit.player.route.points;
  const at = clamp(Math.round(index), 0, pts.length);
  const p = clampRoutePoint(draft, hit.player, point.dx, point.dy, opts && opts.snap ? opts.snap : 0);
  pts.splice(at, 0, { dx: p.dx, dy: p.dy, cut: CUTS.indexOf(point.cut) >= 0 ? point.cut : 'sharp', speed: Number.isFinite(point.speed) ? clamp(point.speed, 0.1, 1) : 1 });
  markCustom(hit.player.route);
  return at;
}

function dropFromProgression(draft, id) {
  const qb = draft.offense.qb;
  if (qb && Array.isArray(qb.progression)) qb.progression = qb.progression.filter((r) => r.targetId !== id);
}

/** Remove the player's route entirely: he becomes a blocker and leaves the progression. */
export function clearRoute(draft, id) {
  const hit = locate(draft, id);
  if (!hit || hit.team !== 'O' || !hit.player.route) return false;
  hit.player.route = null;
  hit.player.role = 'block';
  hit.player.block = { rule: 'auto' };
  dropFromProgression(draft, id);
  return true;
}

/** Delete route point `index`. Deleting the last remaining point removes the route. Returns true when it changed. */
export function deleteRoutePoint(draft, id, index) {
  const hit = locate(draft, id);
  if (!hit || hit.team !== 'O' || !hit.player.route) return false;
  const pts = hit.player.route.points;
  if (!(index >= 0 && index < pts.length)) return false;
  if (pts.length === 1) return clearRoute(draft, id);
  pts.splice(index, 1);
  markCustom(hit.player.route);
  return true;
}

/** Set how the break AT point `index` is run: 'sharp' | 'round' | 'speed'. */
export function setRoutePointCut(draft, id, index, cut) {
  const hit = locate(draft, id);
  if (!hit || hit.team !== 'O' || !hit.player.route || CUTS.indexOf(cut) < 0) return false;
  const p = hit.player.route.points[index];
  if (!p || p.cut === cut) return false;
  p.cut = cut;
  return true;
}

/**
 * Give the player a hand-drawn route through `points` ([{ dx, dy, cut? }] relative to his spot). A blocker becomes a
 * route runner and joins the quarterback's progression (ahead of the checkdown); a check-release back keeps his role.
 */
export function setRoute(draft, id, points, opts) {
  const hit = locate(draft, id);
  if (!hit || hit.team !== 'O' || !canRunRoute(hit.player) || !Array.isArray(points) || points.length === 0) return false;
  const step = opts && opts.snap ? opts.snap : 0;
  const pl = hit.player;
  const prev = pl.route;
  pl.route = {
    name: 'custom',
    points: points.map((p) => {
      const q = clampRoutePoint(draft, pl, p.dx, p.dy, step);
      return { dx: q.dx, dy: q.dy, cut: CUTS.indexOf(p.cut) >= 0 ? p.cut : 'sharp', speed: 1 };
    }),
    releaseDelay: prev ? prev.releaseDelay || 0 : 0,
    stem: 'straight',
    afterEnd: 'continue',
    option: null,
  };
  if (pl.role !== 'check_release') {
    pl.role = 'route';
    pl.block = null;
  }
  const qb = draft.offense.qb;
  if (qb && Array.isArray(qb.progression) && !qb.progression.some((r) => r.targetId === id)) {
    const entry = { targetId: id, kind: 'read', tag: 'custom' };
    const cd = qb.progression.findIndex((r) => r.kind === 'checkdown');
    if (cd >= 0) qb.progression.splice(cd, 0, entry);
    else qb.progression.push(entry);
  }
  return true;
}

/**
 * Alignment guides for a player being dragged to ball-frame (dx, dy): which team-mates share (within `tol` yards) his
 * depth or his lateral position. Returns { depth: [ids], lateral: [ids] }.
 */
export function alignmentGuides(play, id, dx, dy, tol) {
  const t = tol > 0 ? tol : 0.13;
  const hit = locate(play, id);
  const out = { depth: [], lateral: [] };
  if (!hit) return out;
  const list = hit.team === 'O' ? play.offense.players : play.defense.players;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.id === id) continue;
    if (Math.abs(p.align.dx - dx) <= t) out.depth.push(p.id);
    if (Math.abs(p.align.dy - dy) <= t) out.lateral.push(p.id);
  }
  return out;
}

/**
 * Nearest pickable item to a screen point. items: [{ x, y, r?, ... }] in CSS px; `radius` is the default pick radius.
 * Returns the closest item whose distance is within its radius, or null. Earlier items win ties.
 */
export function pickNearest(items, sx, sy, radius) {
  let best = null;
  let bestD = Infinity;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const r = it.r > 0 ? it.r : radius;
    const d = Math.hypot(it.x - sx, it.y - sy);
    if (d <= r && d < bestD) {
      best = it;
      bestD = d;
    }
  }
  return best;
}
