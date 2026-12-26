// Pre-snap alignment of all 11 defenders from their assignments + the OFFENSIVE ALIGNMENT ONLY.
// Output is ball-frame {dx, dy} (dx > 0 = defensive side of the LOS, dy > 0 = offense's left).
// A disguise changes only where players stand before the snap (the SHOWN shell); assignments are untouched.

import { FIELD, sideSign, otherSide, hashY } from '../core/constants.js';
import { clamp } from '../core/vec.js';
import { unitOf } from './personnel.js';
import { analyseOffense, findEligible } from './numbering.js';
import { alignFront, gapDy, EDGE_DEPTH } from './fronts.js';
import { zoneFamily, zoneSide } from './zones.js';

/** Pre-snap shell each coverage naturally shows: '0' | '1-high' | '2-high'. */
export const COVERAGE_SHELLS = Object.freeze({
  cover0: '0', cover0_blitz: '0', cover1: '1-high', cover1_robber: '1-high', cover2: '2-high', cover2_man: '2-high',
  tampa2: '2-high', cover3: '1-high', cover3_buzz: '1-high', cover3_sky: '1-high', cover3_cloud: '1-high',
  cover4_drop: '2-high', quarters_match: '2-high', cover6: '2-high', zone_blitz: '1-high',
});

function dg(id, label, shell, corners, doc) {
  return Object.freeze({ id, label, shell, corners, doc });
}

/**
 * Disguises: the shell SHOWN before the snap. `shell` moves the two safeties; `corners` (null | 'press' | 'squat' |
 * 'off') changes the corners' depth. Assignments are never changed by a disguise.
 */
export const DISGUISES = Object.freeze([
  dg('cover2_shell', 'Two-high shell', '2-high', null, 'Both safeties at depth 2 yd outside the hashes (e.g. rotating to Cover 3 / Cover 1 at the snap).'),
  dg('cover2_squat', 'Two-high, corners squatting', '2-high', 'squat', 'Cover 2 picture: two deep safeties and corners at 5 yd.'),
  dg('quarters_shell', 'Quarters shell', 'quarters', 'off', 'Two safeties flat-footed at 9-10 yd over the #2s, corners off.'),
  dg('cover1_shell', 'Single-high shell', '1-high', null, 'One safety in the middle of the field, the other rolled down to the strength (e.g. spinning back out to Cover 2 / Quarters).'),
  dg('cover3_shell', 'Single-high, corners off', '1-high', 'off', 'Cover 3 picture: middle-of-the-field safety, corners bailed.'),
  dg('cover0_shell', 'Zero shell', '0', 'press', 'No deep safety: both safeties walked down over the #2s, corners pressed.'),
  dg('press_show', 'Show press', null, 'press', 'Corners walk up into press regardless of their real technique; safeties stay.'),
  dg('off_show', 'Show off coverage', null, 'off', 'Corners show a deep cushion regardless of their real technique; safeties stay.'),
]);

const DISGUISE_BY_ID = DISGUISES.reduce((m, d) => { m[d.id] = d; return m; }, {});
const DISGUISE_ALIASES = { two_high: 'cover2_shell', '2-high': 'cover2_shell', one_high: 'cover1_shell', '1-high': 'cover1_shell',
  single_high: 'cover1_shell', zero: 'cover0_shell', cover4_shell: 'quarters_shell', quarters: 'quarters_shell' };

/** Disguise by id / alias, or null (also for null / 'none'). */
export function getDisguise(id) {
  if (id === null || id === undefined || id === '' || id === 'none') return null;
  const key = String(id);
  if (Object.prototype.hasOwnProperty.call(DISGUISE_BY_ID, key)) return DISGUISE_BY_ID[key];
  if (Object.prototype.hasOwnProperty.call(DISGUISE_ALIASES, key)) return DISGUISE_BY_ID[DISGUISE_ALIASES[key]];
  return null;
}

/** The shell the offense SEES: the disguise's shell when it has one, else the coverage's natural shell. */
export function shownShell(coverageId, disguiseId) {
  const d = getDisguise(disguiseId);
  if (d && d.shell) return d.shell === 'quarters' ? '2-high' : d.shell;
  return COVERAGE_SHELLS[coverageId] || '1-high';
}

/**
 * Home side of every defender for this offensive look: {[defId]: 'L' | 'R' | 'M'}.
 * Corners keep their sides (first corner left, second right); the nickel goes to the slot side; SS to the passing
 * strength, FS away; SAM to the run strength, WILL / JACK away; LE lines up on the offense's right, RE on its left.
 */
export function homeSides(defPlayers, analysis) {
  const out = {};
  const strong = analysis.passStrength;
  const weak = otherSide(strong);
  const run = analysis.runStrength || strong;
  const detached = { L: 0, R: 0 };
  for (const side of ['L', 'R']) for (const r of analysis.receivers[side]) if (r.number >= 2 && !r.attached) detached[side]++;
  const slotSide = detached.L === detached.R ? strong : detached.L > detached.R ? 'L' : 'R';
  let cb = 0;
  let nb = 0;
  let xs = 0;
  const hasNickel = defPlayers.some((p) => p.pos === 'NB');
  for (const p of defPlayers) {
    const u = unitOf(p);
    let side = 'M';
    if (u === 'DL') side = p.id === 'LE' ? 'R' : p.id === 'RE' ? 'L' : 'M';
    else if (p.pos === 'CB') side = cb++ % 2 === 0 ? 'L' : 'R';
    else if (p.pos === 'NB') side = nb++ % 2 === 0 ? slotSide : otherSide(slotSide);
    else if (p.id === 'SS') side = strong;
    else if (p.id === 'FS') side = weak;
    else if (u === 'DB') side = !hasNickel && xs++ === 0 ? slotSide : 'M';
    else if (p.id === 'SAM') side = run;
    else if (p.id === 'WILL' || p.id === 'JACK') side = otherSide(run);
    out[p.id] = side;
  }
  return out;
}

function r2(v) {
  return Math.round(v * 100) / 100;
}

function pressNum(v) {
  if (v === true) return 1;
  return typeof v === 'number' && Number.isFinite(v) ? clamp(v, 0, 1) : 0;
}

function levShade(leverage, s, amount) {
  return leverage === 'inside' ? -s * amount : leverage === 'outside' ? s * amount : 0;
}

function recSide(rec, c) {
  return rec.dy >= c.an.centerDy ? 1 : -1;
}

// --- individual landmarks ------------------------------------------------------------------------------------

function cornerSpot(p, side, depth, c, leverage) {
  const s = sideSign(side);
  const rec = c.an.receivers[side][0];
  c.corners[p.id] = true;
  if (!rec) return { dx: Math.min(depth, 6), dy: c.an.edgeDy[side] + s * 5 };
  return { dx: depth, dy: rec.dy + levShade(leverage || c.lev, s, depth <= 2 ? 0.5 : 1) };
}

function deepHalfSpot(side, c) {
  const s = sideSign(side);
  return { dx: c.sDepth, dy: hashY(side) + s * 2 - c.ballY };
}

function deepMiddleSpot(c) {
  return { dx: c.sDepth + 1, dy: (FIELD.CENTER_Y - c.ballY) * 0.5 + sideSign(c.an.passStrength) };
}

function innerQuarterSpot(side, c, depth) {
  const s = sideSign(side);
  const r2nd = c.an.receivers[side][1];
  let off = r2nd ? s * (r2nd.dy - c.an.centerDy) - 1 : s * (c.an.tackleDy[side] - c.an.centerDy) + 3;
  off = clamp(off, 5, 12);
  return { dx: depth, dy: c.an.centerDy + s * off };
}

/** Innermost / second detached receiver a slot defender should align on, or null. */
function slotRec(side, c, innermost) {
  const list = c.an.receivers[side];
  let pick = null;
  for (let i = 1; i < list.length; i++) {
    if (list[i].attached) continue;
    pick = list[i];
    if (!innermost) break;
  }
  return pick;
}

function apexSpot(p, side, c, innermost) {
  const s = sideSign(side);
  const u = unitOf(p);
  const rec = slotRec(side, c, innermost);
  const te = c.an.te[side];
  if (u === 'DB') {
    const depth = p.pos === 'S' ? 7.5 : c.press >= 0.9 ? 1.5 : 5;
    if (rec) return { dx: depth, dy: rec.dy - s * 1 };
    return { dx: depth, dy: c.an.edgeDy[side] + s * 3 };
  }
  if (rec) {
    const tk = c.an.tackleDy[side];
    const mid = (rec.dy + tk) / 2;
    return { dx: 4.5, dy: s * (mid - tk) > 6 ? tk + s * 6 : mid };
  }
  if (te) return { dx: 4, dy: te.dy + s * 1 };
  return { dx: 4.5, dy: c.an.edgeDy[side] + s * 2 };
}

function boxShift(c) {
  // linebackers bump toward trips / empty-strength so the box is not out-leveraged
  return c.an.isTrips ? sideSign(c.an.passStrength) * 1.25 : 0;
}

function hookSpot(p, side, c, wide) {
  const s = side === 'M' ? 0 : sideSign(side);
  const depth = unitOf(p) === 'DB' ? 6.5 : p.pos === 'ILB' ? 5 : 4.5;
  if (side === 'M') return { dx: depth, dy: c.an.centerDy + boxShift(c) };
  const base = wide ? c.an.tackleDy[side] + s * 0.5 : c.an.centerDy + s * 2.6;
  return { dx: depth, dy: base + boxShift(c) };
}

function manSpot(p, a, c) {
  const rec = findEligible(c.an, a.targetId);
  const u = unitOf(p);
  if (!rec) return fallbackSpot(p, c);
  if (rec.isBack) {
    if (u === 'DB') return { dx: p.pos === 'S' ? 7 : 6, dy: c.an.centerDy + (rec.dy - c.an.centerDy) * 0.8 + (c.sides[p.id] === 'L' ? 1 : c.sides[p.id] === 'R' ? -1 : 0) * 2 };
    const lim = Math.max(Math.abs(c.an.tackleDy.L - c.an.centerDy), Math.abs(c.an.tackleDy.R - c.an.centerDy));
    return { dx: p.pos === 'ILB' ? 5 : 4.5, dy: c.an.centerDy + clamp((rec.dy - c.an.centerDy) * 1.2, -lim, lim) + boxShift(c) * 0.5 };
  }
  const s = recSide(rec, c);
  const press = a.technique === 'press';
  let depth = press ? 1 : Number.isFinite(a.cushion) ? a.cushion : c.cushion;
  if (press && rec.dx < -1.2) depth = 1.5;
  if (rec.kind === 'wide' && p.pos === 'CB') c.corners[p.id] = true;
  return { dx: depth, dy: rec.dy + levShade(a.leverage, s, press ? 0.5 : 0.9) };
}

function blitzSpot(p, a, c) {
  const lane = a.lane || 'A_R';
  const side = /_L$/.test(lane) ? 'L' : 'R';
  const s = sideSign(side);
  const g = gapDy(lane, c.an);
  const u = unitOf(p);
  if (u === 'LB') return { dx: a.type === 'rush' ? EDGE_DEPTH : 2.5, dy: g };
  if (p.pos === 'CB') {
    const rec = c.an.receivers[side][0];
    return rec ? { dx: 3, dy: rec.dy - s * 1 } : { dx: 3, dy: g + s * 3 };
  }
  if (p.pos === 'S') return { dx: 6.5, dy: g + s * 1.5 };
  const rec = slotRec(side, c, true);
  let dy = g + s * 2.5;
  if (rec && s * (rec.dy - dy) < 0) dy = rec.dy - s * 0.5;
  return { dx: 3.5, dy };
}

function zoneSpot(p, a, c) {
  const fam = zoneFamily(a.zone);
  const side = zoneSide(a.zone);
  const u = unitOf(p);
  const cb = p.pos === 'CB';
  switch (fam) {
    case 'deepThird':
      if (side === 'M') return deepMiddleSpot(c);
      if (u === 'DB' && p.pos !== 'S') return cornerSpot(p, side, c.press >= 0.5 ? 1 : c.cushion, c);
      return { dx: c.sDepth, dy: sideSign(side) * 9 + (FIELD.CENTER_Y - c.ballY) * 0.3 };
    case 'deepHalf':
      return deepHalfSpot(side, c);
    case 'deepQuarter': {
      const n = Number(String(a.zone).slice(-1));
      if (n === 1 || n === 4) return cornerSpot(p, side, c.press >= 0.5 ? 1 : c.cushion, c);
      return innerQuarterSpot(side, c, Math.max(8, c.sDepth - 2));
    }
    case 'hardFlat':
      if (cb || p.pos === 'NB') return cornerSpot(p, side, c.press >= 0.5 ? 1.2 : Math.min(c.cushion, 5), c, 'outside');
      return apexSpot(p, side, c, false);
    case 'softFlat':
    case 'flat':
      if (cb) return cornerSpot(p, side, Math.min(c.cushion, 6), c, 'outside');
      {
        // a rolled-down flat defender sits outside the slot so he is not stacked on the hook-curl player
        const sp = apexSpot(p, side, c, false);
        sp.dy += sideSign(side) * 2.5;
        return sp;
      }
    case 'curlFlat':
      return apexSpot(p, side, c, false);
    case 'hookCurl':
      if (u === 'DB' && slotRec(side, c, true)) return apexSpot(p, side, c, true);
      if (u === 'LB' && c.an.receivers[side].length >= 3 && slotRec(side, c, true)) return apexSpot(p, side, c, true);
      return hookSpot(p, side, c, true);
    case 'hook':
      return hookSpot(p, side, c, false);
    case 'middleRead':
      return hookSpot(p, 'M', c, false);
    case 'tampaMiddle': {
      const sp = hookSpot(p, 'M', c, false);
      sp.dx += 0.5;
      return sp;
    }
    case 'robber':
      return { dx: u === 'LB' ? 5 : Math.min(c.sDepth, 10), dy: c.an.centerDy + sideSign(c.an.passStrength) * 2.5 };
    default: {
      const lm = a.landmark || { dx: 6, dy: 0 };
      return { dx: clamp(Number(lm.dx) || 6, 3, 12), dy: Number(lm.dy) || 0 };
    }
  }
}

function matchSpot(p, a, c) {
  const side = a.side === 'L' || a.side === 'R' ? a.side : c.an.passStrength;
  const rule = String(a.rule || '');
  if (rule === 'q_corner') return cornerSpot(p, side, a.technique === 'MEG' && c.press >= 0.5 ? 1 : c.press >= 0.5 ? 1 : c.cushion, c);
  if (rule === 'q_safety') return innerQuarterSpot(side, c, Math.max(8, c.sDepth - 2));
  if (rule === 'q_apex' || rule.indexOf('curl_flat') >= 0 || rule.indexOf('seam') >= 0) return apexSpot(p, side, c, false);
  if (rule === 'q_hook') return hookSpot(p, 'M', c, false);
  if (rule.indexOf('hook') >= 0) return hookSpot(p, side, c, false);
  const lm = a.landmark;
  if (lm && Number.isFinite(lm.dx) && Number.isFinite(lm.dy)) return { dx: clamp(lm.dx, 3, 12), dy: lm.dy };
  return fallbackSpot(p, c);
}

function doubleSpot(p, a, c) {
  const rec = findEligible(c.an, a.targetId);
  if (!rec) return fallbackSpot(p, c);
  const s = recSide(rec, c);
  if (a.role === 'under') return { dx: 4.5, dy: rec.dy - s * 2 };
  if (a.role === 'outside') return { dx: 7, dy: rec.dy + s * 2 };
  if (a.role === 'inside') return { dx: 7, dy: rec.dy - s * 2.5 };
  return { dx: Math.max(9, c.sDepth - 2), dy: rec.dy - s * 2.5 };
}

/** Position-generic spot for a defender with no usable assignment, by the natural shell. */
function fallbackSpot(p, c) {
  const u = unitOf(p);
  const side = c.sides[p.id] || 'M';
  if (u === 'DL') return { dx: 0.9, dy: c.an.centerDy + (side === 'M' ? 0 : sideSign(side) * 3) };
  if (u === 'LB') return side === 'M' ? hookSpot(p, 'M', c, false) : hookSpot(p, side, c, true);
  if (p.pos === 'CB') return cornerSpot(p, side === 'M' ? 'L' : side, c.cushion, c);
  if (p.pos === 'NB') return apexSpot(p, side === 'M' ? c.an.passStrength : side, c, false);
  if (c.shell === '2-high') return deepHalfSpot(side === 'M' ? c.an.passStrength : side, c);
  if (c.shell === '0') return apexSpot(p, side === 'M' ? c.an.passStrength : side, c, false);
  return p.id === 'SS' ? apexSpot(p, c.an.passStrength, c, false) : deepMiddleSpot(c);
}

function baseSpot(p, a, c) {
  const fs = c.fr.spots[p.id];
  const type = a ? a.type : null;
  if (fs) {
    const rushing = type === 'rush' || type === 'blitz';
    const spread = fs.standUp && !rushing && slotRec(fs.side, c, false) !== null;
    if (!fs.standUp || !spread) { c.fixed[p.id] = true; return { dx: fs.dx, dy: fs.dy }; }
  }
  switch (type) {
    case 'rush':
    case 'blitz': return blitzSpot(p, a, c);
    case 'man': return manSpot(p, a, c);
    case 'zone': return zoneSpot(p, a, c);
    case 'match': return matchSpot(p, a, c);
    case 'spy': return { dx: unitOf(p) === 'DB' ? 7 : 5, dy: c.an.centerDy };
    case 'double': return doubleSpot(p, a, c);
    default: return fallbackSpot(p, c);
  }
}

// --- disguise ------------------------------------------------------------------------------------------------

/** The two players who paint the safety shell: FS and SS when present, then other safeties, then spare DBs. */
export function shellSafeties(defPlayers) {
  const rank = (p) => (p.id === 'FS' ? 0 : p.id === 'SS' ? 1 : p.pos === 'S' ? 2 : p.pos === 'NB' ? 4 : p.pos === 'CB' ? 5 : 9);
  const dbs = defPlayers.filter((p) => unitOf(p) === 'DB');
  const sorted = dbs.map((p, i) => ({ p, i })).sort((a, b) => (rank(a.p) - rank(b.p)) || (a.i - b.i));
  return sorted.slice(0, 2).filter((e) => rank(e.p) < 4).map((e) => e.p);
}

function applyDisguise(d, defPlayers, spots, c) {
  const saf = shellSafeties(defPlayers).filter((p) => !c.fixed[p.id]);
  if (d.shell && saf.length > 0) {
    // left-most safety (largest dy) takes the left landmark so nobody crosses
    const ordered = saf.slice().sort((a, b) => (spots[b.id].dy - spots[a.id].dy) || (a.id < b.id ? -1 : 1));
    const leftP = ordered[0];
    const rightP = ordered.length > 1 ? ordered[1] : null;
    if (d.shell === '2-high' || d.shell === 'quarters') {
      const one = (p, side) => (d.shell === '2-high' ? deepHalfSpot(side, c) : innerQuarterSpot(side, c, Math.max(8, c.sDepth - 3)));
      if (rightP) { spots[leftP.id] = one(leftP, 'L'); spots[rightP.id] = one(rightP, 'R'); }
      else spots[leftP.id] = one(leftP, spots[leftP.id].dy >= 0 ? 'L' : 'R');
    } else if (d.shell === '1-high') {
      let post = saf[0];
      for (const p of saf) if (p.id === 'FS') post = p;
      if (!saf.some((p) => p.id === 'FS') && saf.length > 1 && spots[saf[1].id].dx > spots[saf[0].id].dx) post = saf[1];
      spots[post.id] = deepMiddleSpot(c);
      for (const p of saf) {
        if (p === post) continue;
        const sp = apexSpot(p, c.an.passStrength, c, false);
        spots[p.id] = { dx: 7.5, dy: sp.dy };
      }
    } else if (d.shell === '0') {
      const down = (p, side) => { const sp = apexSpot(p, side, c, false); return { dx: 6.5, dy: sp.dy }; };
      if (rightP) { spots[leftP.id] = down(leftP, 'L'); spots[rightP.id] = down(rightP, 'R'); }
      else spots[leftP.id] = down(leftP, c.an.passStrength);
    }
  }
  if (d.corners) {
    for (const p of defPlayers) {
      if (!c.corners[p.id]) continue;
      const sp = spots[p.id];
      if (d.corners === 'press') sp.dx = 1;
      else if (d.corners === 'squat') sp.dx = Math.min(c.cushion, 5);
      else sp.dx = Math.max(c.cushion, 8);
    }
  }
}

// --- public --------------------------------------------------------------------------------------------------

/** Two defenders closer than this in depth AND closer than DECONFLICT_GAP laterally are standing on each other. */
const DECONFLICT_DEPTH = 1;
const DECONFLICT_GAP = 1.2;
/** Off-ball linebackers in the box keep at least this much lateral room between them. */
const BOX_LB_GAP = 2.4;

// Second-level linebackers that share the box (same depth band, between the tackles +) must not line up shoulder to
// shoulder: a 4-3 hook player and the curl-flat player next to him would otherwise be 1.5 yd apart. The one nearer
// the centre slides toward (or across) the centre; when the pair straddles the centre both give half.
function spreadBox(defPlayers, spots, c) {
  const box = [];
  for (const p of defPlayers) {
    if (unitOf(p) !== 'LB' || c.fixed[p.id]) continue;
    const sp = spots[p.id];
    if (sp.dx < 3.5 || sp.dx > 6.5 || Math.abs(sp.dy - c.an.centerDy) > 7) continue;
    box.push(sp);
  }
  if (box.length < 2) return;
  for (let iter = 0; iter < 4; iter++) {
    box.sort((a, b) => a.dy - b.dy);
    let moved = false;
    for (let i = 0; i + 1 < box.length; i++) {
      const lo = box[i];
      const hi = box[i + 1];
      const lack = BOX_LB_GAP - (hi.dy - lo.dy);
      if (lack <= 1e-9) continue;
      const cdy = c.an.centerDy;
      if (Math.abs(lo.dy - cdy) < 1e-6 && Math.abs(hi.dy - cdy) < 1e-6) {
        // stacked on the centre: one of them bumps to the passing strength
        if (c.an.passStrength === 'L') hi.dy += lack;
        else lo.dy -= lack;
      } else if (lo.dy >= cdy) lo.dy -= lack; // both left of centre: the inner (lower) one slides inside
      else if (hi.dy <= cdy) hi.dy += lack; // both right of centre: the inner (higher) one slides inside
      else { lo.dy -= lack / 2; hi.dy += lack / 2; }
      moved = true;
    }
    if (!moved) break;
  }
}

function deconflict(defPlayers, spots, c) {
  for (let iter = 0; iter < 40; iter++) {
    let moved = false;
    for (let i = 0; i < defPlayers.length; i++) {
      for (let j = i + 1; j < defPlayers.length; j++) {
        const a = spots[defPlayers[i].id];
        const b = spots[defPlayers[j].id];
        if (Math.abs(a.dx - b.dx) >= DECONFLICT_DEPTH || Math.abs(a.dy - b.dy) >= DECONFLICT_GAP) continue;
        const fi = c.fixed[defPlayers[i].id];
        const fj = c.fixed[defPlayers[j].id];
        moved = true;
        if (fi && fj) { b.dy = a.dy + DECONFLICT_GAP + 0.05; continue; }
        // a second-level player stacked on a lineman steps back
        if (fi) { b.dx = a.dx + 1.5; continue; }
        if (fj) { a.dx = b.dx + 1.5; continue; }
        // equals slide apart laterally, each giving half (a one-sided shove just walks into the next neighbour)
        const dir = a.dy >= b.dy ? 1 : -1;
        const lack = (DECONFLICT_GAP + 0.05 - Math.abs(a.dy - b.dy)) / 2;
        a.dy += dir * lack;
        b.dy -= dir * lack;
      }
    }
    if (!moved) break;
  }
}

function clampSpots(defPlayers, spots, c) {
  const maxDx = c.losX === null ? 45 : Math.max(0.75, FIELD.LENGTH - 0.75 - c.losX);
  const lo = 1.5 - c.ballY;
  const hi = FIELD.WIDTH - 1.5 - c.ballY;
  for (const p of defPlayers) {
    const sp = spots[p.id];
    sp.dx = r2(clamp(sp.dx, 0.75, maxDx));
    sp.dy = r2(clamp(sp.dy, lo, hi));
  }
}

/**
 * Align every defender.
 * @param defPlayers DefPlayer[] (reads id, pos and - unless opts.assignments is given - .assignment)
 * @param offPlayers OffPlayer[] (alignment only) - or pass a ready analysis as opts.analysis
 * @param opts { coverageId, frontId, cushion (yd, default 7), cornerLeverage ('outside'|'inside'|'head'), safetyDepth (yd,
 *               default 12), pressLevel (0..1; >= 0.5 presses corners, >= 0.9 also the slots), disguiseId, ballY (field y,
 *               default mid-field), losX (field x; keeps deep players in front of the end line), assignments ({[id]:
 *               Assignment}, overrides players' own), analysis }
 * @returns {[defId]: {dx, dy}} ball-frame spots, all in bounds and on the defensive side of the ball
 */
export function alignDefense(defPlayers, offPlayers, opts) {
  const o = opts || {};
  const ballY = typeof o.ballY === 'number' && Number.isFinite(o.ballY) ? o.ballY : FIELD.CENTER_Y;
  const losX = typeof o.losX === 'number' && Number.isFinite(o.losX) ? o.losX : null;
  const an = o.analysis || analyseOffense(offPlayers, { ballY, losX });
  const c = {
    an, ballY, losX,
    cushion: clamp(typeof o.cushion === 'number' && Number.isFinite(o.cushion) ? o.cushion : 7, 1, 15),
    lev: o.cornerLeverage === 'inside' || o.cornerLeverage === 'head' ? o.cornerLeverage : 'outside',
    sDepth: clamp(typeof o.safetyDepth === 'number' && Number.isFinite(o.safetyDepth) ? o.safetyDepth : 12, 6, 25),
    press: pressNum(o.pressLevel),
    shell: COVERAGE_SHELLS[o.coverageId] || '1-high',
    fr: o.front || alignFront(defPlayers, an, o.frontId),
    sides: homeSides(defPlayers, an),
    corners: {}, fixed: {},
  };
  const spots = {};
  for (const p of defPlayers) {
    const a = o.assignments && o.assignments[p.id] !== undefined ? o.assignments[p.id] : p.assignment;
    const sp = baseSpot(p, a || null, c);
    spots[p.id] = { dx: sp.dx, dy: sp.dy };
  }
  const d = getDisguise(o.disguiseId);
  if (d) applyDisguise(d, defPlayers, spots, c);
  spreadBox(defPlayers, spots, c);
  clampSpots(defPlayers, spots, c);
  deconflict(defPlayers, spots, c);
  clampSpots(defPlayers, spots, c);
  return spots;
}
