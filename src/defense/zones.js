// Zone geometry for every ZoneId of the contract, in the ball frame (dx downfield of the LOS, dy toward the
// offense's left). Deep zones are divisions of the FIELD width (so they shift with the hash), flats hang off the
// sidelines, curl zones follow the receiver splits, hooks and the middle follow the ball.
//
// A zone Assignment is { type:'zone', zone, landmark:{dx,dy}, width, depth, bounds:{dx0,dx1,dy0,dy1}, poly? }.
// `landmark` is where the defender drops to; `bounds` is the rectangle he is responsible for (width = dy1 - dy0,
// depth = dx1 - dx0). The landmark is inside the rectangle but not necessarily centred (deep zones run from their
// floor to the end line). `poly` (ball frame) replaces the rectangle for custom polygonal zones.

import { FIELD, sideSign, sidelineY } from '../core/constants.js';
import { clamp, polyContains } from '../core/vec.js';

/** Every zone id of the contract. deep_quarter_1..4 are numbered from the offense's LEFT sideline to the right. */
export const ZONE_IDS = Object.freeze([
  'deep_third_L', 'deep_third_M', 'deep_third_R', 'deep_half_L', 'deep_half_R',
  'deep_quarter_1', 'deep_quarter_2', 'deep_quarter_3', 'deep_quarter_4',
  'flat_L', 'flat_R', 'hard_flat_L', 'hard_flat_R', 'soft_flat_L', 'soft_flat_R',
  'curl_flat_L', 'curl_flat_R', 'hook_L', 'hook_R', 'hook_curl_L', 'hook_curl_R',
  'middle_hook', 'tampa_middle', 'robber', 'custom',
]);

/**
 * Editable landmarks per zone family. `depth` = landmark depth past the LOS (yd), `width` = lateral size (yd; null =
 * derived from the field division), `span` = front-to-back size (yd), `floor` (deep zones) = shallowest depth owned,
 * `inset` = landmark distance from the reference line (sideline for flats / deep zones, ball for hooks).
 * "Middle read" in the owner's list is the `middleRead` family (zone id 'middle_hook').
 */
export const ZONE_PARAM_DEFS = Object.freeze({
  hardFlat: Object.freeze({ label: 'Hard flat', depth: 5, width: 11, span: 8, doc: 'Cloud corner: jam #1, squat at 5 yd outside the numbers.' }),
  softFlat: Object.freeze({ label: 'Soft flat', depth: 9, width: 12, span: 9, doc: 'Sinking flat defender: under the corner route / smash at 8-10 yd.' }),
  flat: Object.freeze({ label: 'Flat', depth: 6, width: 12, span: 8, doc: 'Generic flat: sideline to just inside the numbers, 2-10 yd.' }),
  curlFlat: Object.freeze({ label: 'Curl-flat', depth: 10, width: 14, span: 10, inset: 15, doc: 'Drop to the curl window between #1 and #2 (about 3 yd inside the numbers), rally to the flat.' }),
  hook: Object.freeze({ label: 'Hook', depth: 10, width: 9, span: 9, inset: 4.5, doc: 'Hook window just outside the tackle box / hash.' }),
  hookCurl: Object.freeze({ label: 'Hook-curl', depth: 11, width: 11, span: 10, inset: 8, doc: 'Hook widening to the curl: wall #2, 10-12 yd.' }),
  middleRead: Object.freeze({ label: 'Middle read (middle hook)', depth: 11, width: 10, span: 9, doc: 'Low hole over the ball: read the QB, wall crossers.' }),
  tampaMiddle: Object.freeze({ label: 'Tampa middle', depth: 20, width: 13, span: 14, floor: 13, doc: 'MIKE opens and runs the deep middle between the two half safeties.' }),
  robber: Object.freeze({ label: 'Robber', depth: 9, width: 14, span: 8, doc: 'Rolled-down safety in the intermediate middle: rob digs and crossers.' }),
  deepHalf: Object.freeze({ label: 'Deep half', depth: 16, width: null, span: 60, floor: 12, inset: 17, doc: 'Half the field; landmark about 2 yd outside the hash.' }),
  deepThird: Object.freeze({ label: 'Deep third', depth: 15, width: null, span: 60, floor: 12, inset: 9, doc: 'A third of the field; outer landmarks on the bottom of the numbers.' }),
  deepQuarter: Object.freeze({ label: 'Deep quarter', depth: 13, width: null, span: 60, floor: 9, inset: 9, doc: 'A quarter of the field; outer landmarks on the numbers, inner ones between numbers and hash.' }),
});

const PARAM_LIMITS = { depth: [1, 30], width: [3, 53.4], span: [2, 60], floor: [1, 30], inset: [0, 26] };

/** Fresh copy of the default zone parameters ({family: {depth, width, span, floor?, inset?}}). */
export function defaultZoneParams() {
  const out = {};
  for (const fam of Object.keys(ZONE_PARAM_DEFS)) {
    const d = ZONE_PARAM_DEFS[fam];
    const o = { depth: d.depth, width: d.width, span: d.span };
    if (d.floor !== undefined) o.floor = d.floor;
    if (d.inset !== undefined) o.inset = d.inset;
    out[fam] = o;
  }
  return out;
}

/** Defaults merged with (clamped) overrides shaped {family: {depth?, width?, span?, floor?, inset?}}; unknown keys ignored. */
export function resolveZoneParams(overrides) {
  const out = defaultZoneParams();
  if (!overrides || typeof overrides !== 'object') return out;
  for (const fam of Object.keys(out)) {
    const ov = overrides[fam];
    if (!ov || typeof ov !== 'object') continue;
    for (const k of Object.keys(PARAM_LIMITS)) {
      const v = ov[k];
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      if (out[fam][k] === undefined && ZONE_PARAM_DEFS[fam][k] === undefined) continue;
      out[fam][k] = clamp(v, PARAM_LIMITS[k][0], PARAM_LIMITS[k][1]);
    }
  }
  return out;
}

const FAMILY_BY_PREFIX = [
  ['deep_third', 'deepThird'], ['deep_half', 'deepHalf'], ['deep_quarter', 'deepQuarter'], ['hard_flat', 'hardFlat'],
  ['soft_flat', 'softFlat'], ['curl_flat', 'curlFlat'], ['hook_curl', 'hookCurl'], ['flat', 'flat'], ['hook', 'hook'],
  ['middle_hook', 'middleRead'], ['tampa_middle', 'tampaMiddle'], ['robber', 'robber'],
];

/** Parameter family of a zone id ('deepThird', 'hardFlat', ... or 'custom'). */
export function zoneFamily(zoneId) {
  const z = String(zoneId);
  if (z === 'middle_hook') return 'middleRead';
  for (const [prefix, fam] of FAMILY_BY_PREFIX) if (z === prefix || z.indexOf(prefix + '_') === 0) return fam;
  return 'custom';
}

/** Side of a zone: 'L' | 'R' | 'M'. Quarters 1-2 are left, 3-4 right. */
export function zoneSide(zoneId) {
  const z = String(zoneId);
  if (/_L$/.test(z)) return 'L';
  if (/_R$/.test(z)) return 'R';
  if (z === 'deep_quarter_1' || z === 'deep_quarter_2') return 'L';
  if (z === 'deep_quarter_3' || z === 'deep_quarter_4') return 'R';
  return 'M';
}

/** True for deep halves / thirds / quarters (the Tampa middle runner is an underneath player by alignment and is not counted). */
export function isDeepZone(zoneId) {
  const f = zoneFamily(zoneId);
  return f === 'deepThird' || f === 'deepHalf' || f === 'deepQuarter';
}

const LABELS = {
  deepThird: 'Deep third', deepHalf: 'Deep half', deepQuarter: 'Deep quarter', hardFlat: 'Hard flat', softFlat: 'Soft flat',
  flat: 'Flat', curlFlat: 'Curl-flat', hook: 'Hook', hookCurl: 'Hook-curl', middleRead: 'Middle hook', tampaMiddle: 'Tampa deep middle',
  robber: 'Robber', custom: 'Custom zone',
};

/** Human label, e.g. 'Deep third (L)', 'Deep quarter 2', 'Tampa deep middle'. */
export function zoneLabel(zoneId) {
  const fam = zoneFamily(zoneId);
  const z = String(zoneId);
  if (fam === 'deepQuarter') return 'Deep quarter ' + z.charAt(z.length - 1);
  if (fam === 'deepThird' && z === 'deep_third_M') return 'Deep middle third';
  const side = zoneSide(z);
  return LABELS[fam] + (side === 'M' ? '' : ' (' + side + ')');
}

function r2(v) {
  return Math.round(v * 100) / 100;
}

function ctxOf(ctx) {
  const c = ctx || {};
  const ballY = typeof c.ballY === 'number' && Number.isFinite(c.ballY) ? c.ballY : FIELD.CENTER_Y;
  const losX = typeof c.losX === 'number' && Number.isFinite(c.losX) ? c.losX : null;
  return { ballY, losX, analysis: c.analysis || null, zp: c.resolvedZoneParams || resolveZoneParams(c.zoneParams) };
}

/** Field-y interval [lo, hi] of the i-th of n equal divisions counted from the LEFT sideline (i = 0 .. n-1). */
function division(i, n) {
  const w = FIELD.WIDTH / n;
  return [FIELD.WIDTH - (i + 1) * w, FIELD.WIDTH - i * w];
}

function finish(zoneId, c, lmX, lmY, x0, x1, y0, y1) {
  // field-frame lateral -> ball frame, clipped to the field and to the end line when the LOS is known
  y0 = clamp(y0, 0, FIELD.WIDTH);
  y1 = clamp(y1, 0, FIELD.WIDTH);
  if (y1 - y0 < 2) { const m = clamp((y0 + y1) / 2, 1, FIELD.WIDTH - 1); y0 = m - 1; y1 = m + 1; }
  let endDx = Infinity;
  if (c.losX !== null) endDx = Math.max(2, FIELD.LENGTH - c.losX);
  x0 = Math.max(0, x0);
  x1 = Math.min(x1, endDx);
  if (x0 > x1 - 1) x0 = Math.max(0, x1 - 1);
  lmX = clamp(lmX, x0, x1 - Math.min(1, (x1 - x0) / 2));
  lmY = clamp(lmY, y0 + Math.min(1, (y1 - y0) / 2), y1 - Math.min(1, (y1 - y0) / 2));
  const bounds = { dx0: r2(x0), dx1: r2(x1), dy0: r2(y0 - c.ballY), dy1: r2(y1 - c.ballY) };
  return {
    zone: zoneId, landmark: { dx: r2(lmX), dy: r2(lmY - c.ballY) },
    width: r2(bounds.dy1 - bounds.dy0), depth: r2(bounds.dx1 - bounds.dx0), bounds,
  };
}

/**
 * Geometry of a standard zone.
 * @param zoneId one of ZONE_IDS except 'custom'
 * @param ctx { ballY? (field y, default mid-field), losX? (clips deep zones at the end line), analysis? (analyseOffense
 *              result: receiver splits squeeze / widen the flat and curl landmarks), zoneParams? (family overrides) }
 * @returns { zone, landmark:{dx,dy}, width, depth, bounds:{dx0,dx1,dy0,dy1} } in the ball frame, or null for unknown ids
 */
export function zoneGeometry(zoneId, ctx) {
  const c = ctxOf(ctx);
  const z = String(zoneId);
  const fam = zoneFamily(z);
  if (fam === 'custom' || ZONE_IDS.indexOf(z) < 0) return null;
  const p = c.zp[fam];
  const side = zoneSide(z);
  const s = side === 'M' ? 0 : sideSign(side);
  const sl = side === 'M' ? 0 : sidelineY(side);
  const W = FIELD.WIDTH;
  const recs = c.analysis && side !== 'M' ? c.analysis.receivers[side] : null;
  const widestY = recs && recs.length > 0 ? c.ballY + recs[0].dy : null;

  if (fam === 'deepThird') {
    const idx = side === 'L' ? 0 : side === 'M' ? 1 : 2;
    const [lo, hi] = p.width ? widthAround(idx, 3, p.width) : division(idx, 3);
    const lmY = side === 'M' ? (lo + hi) / 2 + (c.ballY - W / 2) * 0.25 : sl - s * p.inset;
    return finish(z, c, p.depth, lmY, p.floor, p.floor + p.span, lo, hi);
  }
  if (fam === 'deepHalf') {
    const idx = side === 'L' ? 0 : 1;
    const [lo, hi] = p.width ? widthAround(idx, 2, p.width) : division(idx, 2);
    return finish(z, c, p.depth, sl - s * p.inset, p.floor, p.floor + p.span, lo, hi);
  }
  if (fam === 'deepQuarter') {
    const idx = Number(z.charAt(z.length - 1)) - 1;
    const [lo, hi] = p.width ? widthAround(idx, 4, p.width) : division(idx, 4);
    const outer = idx === 0 || idx === 3;
    const lmY = outer ? sl - s * p.inset : (lo + hi) / 2;
    return finish(z, c, p.depth, lmY, p.floor, p.floor + p.span, lo, hi);
  }
  if (fam === 'flat' || fam === 'hardFlat' || fam === 'softFlat') {
    // squeeze toward a compressed formation: the landmark follows the widest receiver in (up to 4 yd)
    let shift = 0;
    if (widestY !== null) shift = clamp((Math.abs(sl - widestY) - 9) * 0.5, 0, 4);
    const inner = sl - s * (p.width + shift);
    const lmY = sl - s * (p.width / 2 + shift);
    return finish(z, c, p.depth, lmY, p.depth - p.span / 2, p.depth + p.span / 2, Math.min(sl, inner), Math.max(sl, inner));
  }
  if (fam === 'curlFlat') {
    let lmY = sl - s * p.inset;
    if (recs && recs.length >= 2) lmY = (c.ballY + recs[0].dy + c.ballY + recs[1].dy) / 2;
    else if (recs && recs.length === 1) lmY = c.ballY + recs[0].dy - s * 4;
    // keep the curl window between 10 and 19 yd from the sideline and at least 4 yd outside the ball
    const a = sl - s * 10;
    const b = sl - s * 19;
    lmY = clamp(lmY, Math.min(a, b), Math.max(a, b));
    if (s * (lmY - c.ballY) < 4) lmY = c.ballY + s * 4;
    return finish(z, c, p.depth, lmY, p.depth - p.span / 2, p.depth + p.span / 2, lmY - p.width / 2, lmY + p.width / 2);
  }
  if (fam === 'hook' || fam === 'hookCurl') {
    let lmY = c.ballY + s * p.inset;
    // never push a hook outside the numbers-side curl window on a short (boundary) side
    const limit = sl - s * 13;
    if (s * (lmY - limit) > 0) lmY = limit;
    if (s * (lmY - c.ballY) < 2) lmY = c.ballY + s * 2;
    return finish(z, c, p.depth, lmY, p.depth - p.span / 2, p.depth + p.span / 2, lmY - p.width / 2, lmY + p.width / 2);
  }
  if (fam === 'middleRead' || fam === 'robber') {
    const lmY = c.ballY + (W / 2 - c.ballY) * 0.2;
    return finish(z, c, p.depth, lmY, p.depth - p.span / 2, p.depth + p.span / 2, lmY - p.width / 2, lmY + p.width / 2);
  }
  // tampaMiddle
  const lmY = c.ballY + (W / 2 - c.ballY) * 0.5;
  return finish(z, c, p.depth, lmY, p.floor, p.floor + p.span, lmY - p.width / 2, lmY + p.width / 2);
}

/** Explicit-width version of a field division: `width` yards centred on the default division centre. */
function widthAround(i, n, width) {
  const [lo, hi] = division(i, n);
  const mid = (lo + hi) / 2;
  return [mid - width / 2, mid + width / 2];
}

/** Contract zone Assignment for a standard zone id (see zoneGeometry for `ctx`). Unknown ids throw. */
export function makeZone(zoneId, ctx) {
  const g = zoneGeometry(zoneId, ctx);
  if (!g) throw new Error('unknown zone id: ' + zoneId);
  return { type: 'zone', zone: g.zone, landmark: g.landmark, width: g.width, depth: g.depth, bounds: g.bounds };
}

/**
 * Custom rectangular zone (ball frame). Give either bounds {dx0,dx1,dy0,dy1} or a centre {dx,dy} with width
 * (lateral) and depth (front-to-back). `landmark` defaults to the centre.
 */
export function customRectZone(def) {
  const d = def || {};
  let x0;
  let x1;
  let y0;
  let y1;
  if (d.dx0 !== undefined || d.bounds) {
    const b = d.bounds || d;
    x0 = Math.min(b.dx0, b.dx1); x1 = Math.max(b.dx0, b.dx1); y0 = Math.min(b.dy0, b.dy1); y1 = Math.max(b.dy0, b.dy1);
  } else {
    const w = Math.max(1, Number(d.width) || 8);
    const dp = Math.max(1, Number(d.depth) || 8);
    const cx = Number(d.dx) || 0;
    const cy = Number(d.dy) || 0;
    x0 = cx - dp / 2; x1 = cx + dp / 2; y0 = cy - w / 2; y1 = cy + w / 2;
  }
  if (![x0, x1, y0, y1].every(Number.isFinite)) throw new Error('custom zone: bad rectangle');
  const lm = d.landmark && Number.isFinite(d.landmark.dx) && Number.isFinite(d.landmark.dy)
    ? { dx: clamp(d.landmark.dx, x0, x1), dy: clamp(d.landmark.dy, y0, y1) }
    : { dx: (x0 + x1) / 2, dy: (y0 + y1) / 2 };
  return {
    type: 'zone', zone: 'custom', landmark: { dx: r2(lm.dx), dy: r2(lm.dy) }, width: r2(y1 - y0), depth: r2(x1 - x0),
    bounds: { dx0: r2(x0), dx1: r2(x1), dy0: r2(y0), dy1: r2(y1) },
  };
}

/**
 * Custom polygonal zone from ball-frame points [{dx,dy}, ...] (3 or more, any winding, drawn on the field by the user).
 * The landmark defaults to the area centroid; width / depth / bounds describe the bounding box.
 */
export function customPolyZone(points, landmark) {
  if (!Array.isArray(points) || points.length < 3) throw new Error('custom zone: a polygon needs at least 3 points');
  const poly = points.map((p) => ({ dx: r2(Number(p.dx)), dy: r2(Number(p.dy)) }));
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  let a2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    if (!Number.isFinite(p.dx) || !Number.isFinite(p.dy)) throw new Error('custom zone: bad polygon point');
    x0 = Math.min(x0, p.dx); x1 = Math.max(x1, p.dx); y0 = Math.min(y0, p.dy); y1 = Math.max(y1, p.dy);
    const cr = p.dx * q.dy - q.dx * p.dy;
    a2 += cr; cx += (p.dx + q.dx) * cr; cy += (p.dy + q.dy) * cr;
  }
  let lm;
  if (landmark && Number.isFinite(landmark.dx) && Number.isFinite(landmark.dy)) lm = { dx: landmark.dx, dy: landmark.dy };
  else if (Math.abs(a2) > 1e-9) lm = { dx: cx / (3 * a2), dy: cy / (3 * a2) };
  else lm = { dx: (x0 + x1) / 2, dy: (y0 + y1) / 2 };
  return {
    type: 'zone', zone: 'custom', landmark: { dx: r2(lm.dx), dy: r2(lm.dy) }, width: r2(y1 - y0), depth: r2(x1 - x0),
    bounds: { dx0: r2(x0), dx1: r2(x1), dy0: r2(y0), dy1: r2(y1) }, poly,
  };
}

/**
 * Rectangle {dx0,dx1,dy0,dy1} of a zone Assignment: its `bounds`, else the bounding box of `poly`, else a rectangle of
 * width x depth centred on the landmark (for hand-written contract-shaped zones without bounds).
 */
export function zoneBounds(zone) {
  if (!zone) return null;
  const b = zone.bounds;
  if (b && Number.isFinite(b.dx0) && Number.isFinite(b.dx1) && Number.isFinite(b.dy0) && Number.isFinite(b.dy1)) return b;
  if (Array.isArray(zone.poly) && zone.poly.length >= 3) {
    const o = { dx0: Infinity, dx1: -Infinity, dy0: Infinity, dy1: -Infinity };
    for (const p of zone.poly) {
      o.dx0 = Math.min(o.dx0, p.dx); o.dx1 = Math.max(o.dx1, p.dx); o.dy0 = Math.min(o.dy0, p.dy); o.dy1 = Math.max(o.dy1, p.dy);
    }
    return o;
  }
  const lm = zone.landmark || { dx: 0, dy: 0 };
  const w = Number(zone.width) || 0;
  const d = Number(zone.depth) || 0;
  return { dx0: lm.dx - d / 2, dx1: lm.dx + d / 2, dy0: lm.dy - w / 2, dy1: lm.dy + w / 2 };
}

/** Is the ball-frame point (dx, dy) inside the zone? Polygon when `poly` is present, rectangle otherwise. */
export function zoneContains(zone, dx, dy) {
  if (!zone) return false;
  if (Array.isArray(zone.poly) && zone.poly.length >= 3) return polyContains(zone.poly, dx, dy, 'dx', 'dy');
  const b = zoneBounds(zone);
  return dx >= b.dx0 && dx <= b.dx1 && dy >= b.dy0 && dy <= b.dy1;
}

/** Field-frame outline [{x,y}...] of a zone Assignment (for overlays). */
export function zoneOutline(zone, losX, ballY) {
  if (!zone) return [];
  if (Array.isArray(zone.poly) && zone.poly.length >= 3) return zone.poly.map((p) => ({ x: losX + p.dx, y: ballY + p.dy }));
  const b = zoneBounds(zone);
  return [
    { x: losX + b.dx0, y: ballY + b.dy0 }, { x: losX + b.dx1, y: ballY + b.dy0 },
    { x: losX + b.dx1, y: ballY + b.dy1 }, { x: losX + b.dx0, y: ballY + b.dy1 },
  ];
}

/**
 * Re-derive a standard zone Assignment after the context changed (ball spot, zone params); custom zones and
 * non-zone assignments are returned unchanged.
 */
export function refreshZone(zone, ctx) {
  if (!zone || zone.type !== 'zone' || zone.zone === 'custom' || zoneFamily(zone.zone) === 'custom') return zone;
  return makeZone(zone.zone, ctx);
}
