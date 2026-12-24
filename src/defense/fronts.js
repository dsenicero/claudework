// Defensive fronts: line techniques converted to ball-frame alignments relative to the ACTUAL offensive line spots,
// plus the default rush lane for every player on the line. Declarative; reads offensive alignment only.

import { sideSign, otherSide } from '../core/constants.js';
import { unitOf } from './personnel.js';

/** Rush lanes of the contract, inside-out. */
export const LANES = Object.freeze(['A_L', 'A_R', 'B_L', 'B_R', 'C_L', 'C_R', 'edge_L', 'edge_R']);
const LANE_ORDER = ['A', 'B', 'C', 'edge'];

/** Lateral shade (yd) off a blocker's midline for a shaded technique. */
export const SHADE = 0.45;
/** Depth (yd past the line of scrimmage) of a hand-down lineman / a stand-up edge. */
export const DL_DEPTH = 0.9;
export const EDGE_DEPTH = 1.1;

/**
 * Technique table. `gap` is the natural rush gap. Numbering used here (systems differ, mainly on 6/7/9):
 * 0 head-up center; 1 shade of the center; 2i inside shade of guard; 2 head-up guard; 3 outside shade of guard;
 * 4i inside shade of tackle; 4 head-up tackle; 5 outside shade of tackle; 6 head-up tight end; 7 inside shade of
 * tight end; 9 outside shade of tight end; wide9 a full man outside the end man on the line.
 * Without a tight end on that side 6 / 7 / 9 are measured from the tackle (ghost alignments).
 */
export const DL_TECHNIQUES = Object.freeze({
  0: { label: '0 (head-up center)', gap: 'A' },
  1: { label: '1 (shade center)', gap: 'A' },
  '2i': { label: '2i (inside shade guard)', gap: 'A' },
  2: { label: '2 (head-up guard)', gap: 'B' },
  3: { label: '3 (outside shade guard)', gap: 'B' },
  '4i': { label: '4i (inside shade tackle)', gap: 'B' },
  4: { label: '4 (head-up tackle)', gap: 'C' },
  5: { label: '5 (outside shade tackle)', gap: 'C' },
  6: { label: '6 (head-up tight end)', gap: 'C' },
  7: { label: '7 (inside shade tight end)', gap: 'C' },
  9: { label: '9 (outside shade tight end)', gap: 'edge' },
  wide9: { label: 'Wide 9', gap: 'edge' },
});

function fallbackLine() {
  const names = ['RT', 'RG', 'C', 'LG', 'LT'];
  const line = {};
  for (let i = 0; i < 5; i++) line[names[i]] = { id: names[i], dx: -0.5, dy: (i - 2) * 1.5 };
  return line;
}

function lineOf(analysis) {
  return analysis && analysis.ol && analysis.ol.C ? analysis.ol : fallbackLine();
}

/**
 * Ball-frame lateral position of a technique.
 * @param tech key of DL_TECHNIQUES
 * @param side 'L' | 'R' (offense's perspective); ignored for 0
 * @param analysis result of analyseOffense (uses ol and te); a default line is assumed when missing
 */
export function techniqueDy(tech, side, analysis) {
  const ol = lineOf(analysis);
  const s = sideSign(side);
  const g = side === 'L' ? ol.LG : ol.RG;
  const t = side === 'L' ? ol.LT : ol.RT;
  const te = analysis && analysis.te ? analysis.te[side] : null;
  const teOn = te && te.onLine ? te : null;
  switch (String(tech)) {
    case '0': return ol.C.dy;
    case '1': return ol.C.dy + s * SHADE;
    case '2i': return g.dy - s * SHADE;
    case '2': return g.dy;
    case '3': return g.dy + s * SHADE;
    case '4i': return t.dy - s * SHADE;
    case '4': return t.dy;
    case '5': return t.dy + s * SHADE;
    case '6': return teOn ? teOn.dy : t.dy + s * 1.5;
    case '7': return teOn ? teOn.dy - s * SHADE : t.dy + s * 1.05;
    case '9': return teOn ? teOn.dy + s * (SHADE + 0.1) : t.dy + s * 1.6;
    case 'wide9': return teOn ? teOn.dy + s * 1.5 : t.dy + s * 2.6;
    default: return t.dy + s * SHADE;
  }
}

/** Ball-frame {dx, dy} of a technique (`standUp` uses the edge depth). */
export function techniqueAlign(tech, side, analysis, standUp) {
  const wide = String(tech) === 'wide9' || String(tech) === '9';
  return { dx: standUp || wide ? EDGE_DEPTH : DL_DEPTH, dy: round2(techniqueDy(tech, side, analysis)) };
}

/** Ball-frame lateral position of the middle of a rush lane ('A_L' ... 'edge_R'). */
export function gapDy(lane, analysis) {
  const ol = lineOf(analysis);
  const parts = String(lane).split('_');
  const side = parts[1] === 'L' ? 'L' : 'R';
  const s = sideSign(side);
  const g = side === 'L' ? ol.LG : ol.RG;
  const t = side === 'L' ? ol.LT : ol.RT;
  const te = analysis && analysis.te ? analysis.te[side] : null;
  if (parts[0] === 'A') return (ol.C.dy + g.dy) / 2;
  if (parts[0] === 'B') return (g.dy + t.dy) / 2;
  if (parts[0] === 'C') return te && te.onLine ? (t.dy + te.dy) / 2 : t.dy + s * 0.8;
  return (te && te.onLine ? te.dy : t.dy) + s * 1.8;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

// spot: [technique, 'S' strong | 'W' weak | 'M' middle, kind 'int' | 'end' | 'edge']
function front(id, label, doc, spots, extra) {
  return Object.freeze(Object.assign({ id, label, doc, spots: Object.freeze(spots.map((s) => Object.freeze(s))) }, extra || {}));
}

/**
 * Front library. Spots are strength-relative (S = run strength: the tight-end side, else the passing strength).
 * '5/7' means a 5 technique that widens to a 7 when a tight end is attached on that side.
 * `edge` spots are for stand-up outside linebackers (or a spare end); they are filled only when such a player exists.
 */
export const FRONTS = Object.freeze([
  front('even', 'Even (4-3 base)', 'Balanced four-man line: ends in 5 techniques, both tackles head-up the guards (2s).',
    [['2', 'S', 'int'], ['2', 'W', 'int'], ['5', 'S', 'end'], ['5', 'W', 'end']]),
  front('over', 'Over', 'Four-man line shifted to the strength: 3 technique strong, 1 technique weak, ends in 5s '
    + '(strong end widens to a 7 on a tight end).',
    [['3', 'S', 'int'], ['1', 'W', 'int'], ['5/7', 'S', 'end'], ['5', 'W', 'end']]),
  front('under', 'Under', 'Four-man line shifted away from the strength: 1 technique strong, 3 technique weak, ends in 5s, '
    + 'with an outside linebacker (when the package has one) walked up over the tight end in a 9.',
    [['1', 'S', 'int'], ['3', 'W', 'int'], ['5', 'S', 'end'], ['5', 'W', 'end'], ['9', 'S', 'edge']]),
  front('odd', 'Odd / Okie (3-4)', 'Three-man line: nose head-up the center (0), ends in 5 techniques, outside linebackers '
    + 'standing up in 9s.',
    [['0', 'M', 'int'], ['5', 'S', 'end'], ['5', 'W', 'end'], ['9', 'W', 'edge'], ['9', 'S', 'edge']]),
  front('bear', 'Bear', 'Center and both guards covered (0 and two 3 techniques) with edge players in 9s: five on the line.',
    [['0', 'M', 'int'], ['3', 'S', 'int'], ['3', 'W', 'int'], ['9', 'S', 'edge'], ['9', 'W', 'edge']]),
  front('wide9', 'Wide 9', 'Four-man pass-rush line: ends a full man outside the tackle / tight end, 3 technique strong, '
    + '1 technique weak.',
    [['3', 'S', 'int'], ['1', 'W', 'int'], ['wide9', 'S', 'end'], ['wide9', 'W', 'end']]),
  front('tite', 'Tite', 'Three-man line that closes both B gaps: nose in a 0, two 4i techniques, edges standing up outside.',
    [['0', 'M', 'int'], ['4i', 'S', 'int'], ['4i', 'W', 'int'], ['9', 'W', 'edge'], ['9', 'S', 'edge']]),
  front('mint', 'Mint / Penny', 'Light-box nickel front: Tite interior (4i-0-4i) with a single stand-up edge to the weak side; '
    + 'the strong edge is left to a second-level player.',
    [['0', 'M', 'int'], ['4i', 'S', 'int'], ['4i', 'W', 'int'], ['5', 'W', 'edge']], { lightBox: true }),
]);

/** Front lookup by id. */
export const FRONT_BY_ID = Object.freeze(FRONTS.reduce((m, f) => { m[f.id] = f; return m; }, {}));

const FRONT_ALIASES = { okie: 'odd', '34': 'odd', '43': 'even', base: 'even', penny: 'mint', wide_9: 'wide9', 'wide-9': 'wide9', '46': 'bear' };

/** Front by id or alias. Unknown -> `fallback` front id (default 'over'). */
export function getFront(id, fallback) {
  const key = String(id === undefined || id === null ? '' : id).toLowerCase();
  if (Object.prototype.hasOwnProperty.call(FRONT_BY_ID, key)) return FRONT_BY_ID[key];
  if (Object.prototype.hasOwnProperty.call(FRONT_ALIASES, key)) return FRONT_BY_ID[FRONT_ALIASES[key]];
  return FRONT_BY_ID[fallback && FRONT_BY_ID[fallback] ? fallback : 'over'];
}

const NOSE_IDS = { NT: 1, DT1: 1 };
// LE = the defense's left end = the OFFENSE's right side; RE the offense's left.
const HOME_SIDE = { LE: 'R', RE: 'L' };

function spotCost(p, spot, strength) {
  const u = unitOf(p);
  const kind = spot.kind;
  let c;
  if (u === 'DL') {
    if (p.pos === 'DT') c = kind === 'int' ? 0 : kind === 'end' ? 4 : 6;
    else c = kind === 'end' ? 0 : kind === 'edge' ? 1 : 3;
    if (HOME_SIDE[p.id] && spot.side !== HOME_SIDE[p.id]) c += 0.75;
    const low = spot.tech === '0' || spot.tech === '1' || spot.tech === '2i';
    if (p.pos === 'DT') c += NOSE_IDS[p.id] ? (low ? -0.2 : 0.2) : (low ? 0.2 : -0.2);
  } else if (p.pos === 'OLB') {
    c = kind === 'edge' ? 2 : kind === 'end' ? 3 : 99;
    const home = p.id === 'SAM' ? strength : p.id === 'JACK' ? otherSide(strength) : null;
    if (home && spot.side !== home) c += 0.5;
    if (p.id === 'WILL') c += 0.4;
  } else {
    c = 99;
  }
  return c;
}

const OVERFLOW_INT = [['3', 'W'], ['3', 'S'], ['1', 'S'], ['1', 'W'], ['2', 'W'], ['2', 'S']];
const OVERFLOW_EDGE = [['9', 'W'], ['9', 'S'], ['wide9', 'W'], ['wide9', 'S']];

function resolveSpot(raw, strength, analysis) {
  const side = raw[1] === 'S' ? strength : raw[1] === 'W' ? otherSide(strength) : strength;
  let tech = raw[0];
  if (tech === '5/7') tech = analysis && analysis.te && analysis.te[side] && analysis.te[side].onLine ? '7' : '5';
  return { tech, side, kind: raw[2], dy: techniqueDy(tech, side, analysis) };
}

/**
 * Place the defensive line (and walked-up edge backers) for a front.
 * @returns { frontId, strength, spots: {[defId]: {dx, dy, tech, side, lane, kind, standUp, contain}}, order: [defId inside-out] }
 * Only players placed on the line appear in `spots`. Works for any personnel: surplus linemen take overflow
 * techniques, missing ones are replaced by outside linebackers (edge spots) or the spot is left empty.
 */
export function alignFront(defPlayers, analysis, frontId, opts) {
  const o = opts || {};
  const f = getFront(frontId, o.fallbackFront);
  const strength = o.strength || (analysis ? analysis.runStrength || analysis.passStrength : 'R') || 'R';
  const spots = f.spots.map((raw) => resolveSpot(raw, strength, analysis));
  const filled = new Array(spots.length).fill(null);
  const dl = defPlayers.filter((p) => unitOf(p) === 'DL');
  const used = {};

  // pass 1: linemen into listed spots (cheapest fit first, reasonable fits only)
  for (let i = 0; i < spots.length; i++) {
    let best = null;
    let bestC = 5;
    for (const p of dl) {
      if (used[p.id]) continue;
      const c = spotCost(p, spots[i], strength);
      if (c < bestC) { bestC = c; best = p; }
    }
    if (best) { filled[i] = best; used[best.id] = true; }
  }
  // pass 2: surplus linemen take overflow techniques that are not already occupied
  for (const p of dl) {
    if (used[p.id]) continue;
    let placed = false;
    for (let i = 0; i < spots.length && !placed; i++) {
      if (!filled[i] && spots[i].kind !== 'int' && p.pos !== 'DT') { filled[i] = p; placed = true; }
    }
    const list = p.pos === 'DT' ? OVERFLOW_INT.concat(OVERFLOW_EDGE) : OVERFLOW_EDGE.concat(OVERFLOW_INT);
    for (let k = 0; k < list.length && !placed; k++) {
      const s = resolveSpot([list[k][0], list[k][1], p.pos === 'DT' ? 'int' : 'edge'], strength, analysis);
      let clash = false;
      for (let i = 0; i < spots.length; i++) if (filled[i] && Math.abs(spots[i].dy - s.dy) < 0.8) clash = true;
      if (!clash) { spots.push(s); filled.push(p); placed = true; }
    }
    if (!placed) {
      const s = resolveSpot(['wide9', 'W', 'edge'], strength, analysis);
      s.dy += sideSign(s.side) * 1.2 * spots.length;
      spots.push(s); filled.push(p);
    }
    used[p.id] = true;
  }
  // pass 3: empty end / edge spots go to outside linebackers
  if (o.walkUp !== false) {
    for (let i = 0; i < spots.length; i++) {
      if (filled[i] || spots[i].kind === 'int') continue;
      let best = null;
      let bestC = 50;
      for (const p of defPlayers) {
        if (used[p.id] || unitOf(p) !== 'LB') continue;
        const c = spotCost(p, spots[i], strength);
        if (c < bestC) { bestC = c; best = p; }
      }
      if (best) { filled[i] = best; used[best.id] = true; }
    }
  }

  const placed = [];
  for (let i = 0; i < spots.length; i++) {
    if (!filled[i]) continue;
    const p = filled[i];
    const sp = spots[i];
    const standUp = unitOf(p) !== 'DL';
    const wide = sp.tech === '9' || sp.tech === 'wide9';
    placed.push({
      id: p.id, tech: sp.tech, side: sp.dy > lineOf(analysis).C.dy ? 'L' : sp.dy < lineOf(analysis).C.dy ? 'R' : sp.side,
      kind: sp.kind, standUp, dx: standUp || wide ? EDGE_DEPTH : DL_DEPTH, dy: round2(sp.dy),
      gap: (DL_TECHNIQUES[sp.tech] || DL_TECHNIQUES[5]).gap, contain: false, lane: '',
    });
  }
  // keep neighbours at least 0.9 yd apart (surplus players can otherwise stack on a spot)
  placed.sort((a, b) => (a.dy - b.dy) || (a.id < b.id ? -1 : 1));
  for (let i = 1; i < placed.length; i++) {
    if (placed[i].dy - placed[i - 1].dy < 0.9) placed[i].dy = round2(placed[i - 1].dy + 0.9);
  }
  assignLanes(placed);

  const out = { frontId: f.id, strength, spots: {}, order: [] };
  placed.sort((a, b) => (Math.abs(a.dy) - Math.abs(b.dy)) || (a.id < b.id ? -1 : 1));
  for (const pl of placed) {
    out.spots[pl.id] = { dx: pl.dx, dy: pl.dy, tech: pl.tech, side: pl.side, lane: pl.lane, kind: pl.kind, standUp: pl.standUp, contain: pl.contain };
    out.order.push(pl.id);
  }
  return out;
}

/** Give every placed line player a distinct lane; the outermost player on each side is the contain rusher. */
function assignLanes(placed) {
  for (const side of ['L', 'R']) {
    const s = sideSign(side);
    const list = placed.filter((p) => p.side === side);
    list.sort((a, b) => s * (a.dy - b.dy)); // inside-out
    const taken = {};
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      let idx = LANE_ORDER.indexOf(p.gap);
      const last = i === list.length - 1;
      if (last && idx >= 2) { idx = 3; p.contain = true; }
      while (idx < 3 && taken[idx]) idx++;
      if (taken[idx]) { idx = 3; while (idx > 0 && taken[idx]) idx--; }
      taken[idx] = true;
      p.lane = LANE_ORDER[idx] + '_' + side;
    }
  }
}

/** Contract 'rush' assignment for a line spot produced by alignFront. */
export function rushAssignment(spot, opts) {
  const o = opts || {};
  const a = { type: 'rush', lane: spot.lane, delay: o.delay || 0, move: o.move || 'auto' };
  if (spot.contain) a.contain = true;
  return a;
}

/**
 * Default rush assignments for the down linemen of a front: {[defId]: {type:'rush', lane, delay:0, move:'auto', contain?}}.
 * Stand-up edge backers are placed by alignFront but only rush when the coverage sends them.
 */
export function defaultRush(defPlayers, analysis, frontId, opts) {
  const fr = alignFront(defPlayers, analysis, frontId, opts);
  const out = {};
  for (const id of fr.order) if (!fr.spots[id].standUp) out[id] = rushAssignment(fr.spots[id]);
  return out;
}

/** First lane not in `taken` from a preference list; falls back to the first preference. */
export function openLane(prefs, taken) {
  for (const l of prefs) if (!taken[l]) return l;
  return prefs[0];
}
