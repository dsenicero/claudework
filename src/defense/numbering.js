// Offensive formation analysis for the defense. ALIGNMENT ONLY: this module reads id / pos / align / onLine of the
// offensive players and nothing else (never routes, roles, motion paths or blocking assignments).
// All lateral values are ball-frame `dy` (+ = offense's left, 'L').

import { FIELD, sideSign, otherSide } from '../core/constants.js';

const OL_IDS = ['LT', 'LG', 'C', 'RG', 'RT'];
const DEFAULT_OL_SPACING = 1.5;

/** Lateral span (yd) within which three receivers on a side count as a bunch. */
export const BUNCH_SPAN = 5;
/** Lateral gap (yd) within which two receivers at different depths count as a stack. */
export const STACK_GAP = 1.25;
/** A receiver within this many yards outside the tackle is "attached" (TE / wing). */
export const ATTACHED_SPLIT = 2.6;

function num(v, d) {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}

function alignOf(p) {
  const a = (p && p.align) || {};
  return { dx: num(a.dx, 0), dy: num(a.dy, 0) };
}

/** The five interior linemen spots {LT,LG,C,RG,RT} -> {id,dx,dy}, from alignment (pos 'OL', else conventional ids). */
function findLine(offPlayers) {
  let ol = offPlayers.filter((p) => p && p.pos === 'OL');
  if (ol.length < 5) {
    const byId = offPlayers.filter((p) => p && OL_IDS.indexOf(p.id) >= 0 && p.pos !== 'OL');
    ol = ol.concat(byId);
  }
  const spots = ol.map((p) => { const a = alignOf(p); return { id: p.id, dx: a.dx, dy: a.dy }; });
  spots.sort((a, b) => (a.dy - b.dy) || (a.id < b.id ? -1 : 1)); // right (-y) to left (+y)
  const line = {};
  let synthetic = false;
  if (spots.length >= 5) {
    // with extra linemen (unbalanced / heavy) the five nearest the ball form the core
    while (spots.length > 5) {
      if (Math.abs(spots[0].dy) > Math.abs(spots[spots.length - 1].dy)) spots.shift();
      else spots.pop();
    }
    line.RT = spots[0]; line.RG = spots[1]; line.C = spots[2]; line.LG = spots[3]; line.LT = spots[4];
  } else {
    synthetic = true;
    const names = ['RT', 'RG', 'C', 'LG', 'LT'];
    for (let i = 0; i < 5; i++) line[names[i]] = { id: names[i], dx: -0.5, dy: (i - 2) * DEFAULT_OL_SPACING };
  }
  return { line, synthetic, ids: ol.map((p) => p.id) };
}

/**
 * Analyse an offensive alignment.
 * @param offPlayers contract OffPlayer[] (only id, pos, align{dx,dy}, onLine are read)
 * @param opts {ballY?: field y of the ball (enables field/boundary), losX?}
 * @returns {
 *   eligibles: Rec[]            every non-QB, non-OL player: {id,pos,dx,dy,side:'L'|'R'|'M',number,kind,onLine,attached,split,isBack}
 *   receivers: {L: Rec[], R: Rec[]}   outside-in, so receivers.L[0] is #1 left
 *   counts: {L, R}, backs: Rec[] (number = count on his side + 1, i.e. the "final" receiver), qb: {id,dx,dy}|null,
 *   passStrength, runStrength, weakSide, strengthReason, structure ('3x1', '2x2', '3x2' ...), family, isEmpty, isTrips,
 *   tripsSide, bunch: {L,R}, stack: {L,R}, compressed: {L,R}, teSide: 'L'|'R'|'both'|null, te: {L: Rec|null, R: Rec|null},
 *   backfield: {qbSet:'under'|'pistol'|'gun', qbDepth, backs, set}, wideSide, boundarySide, widest: {L,R} (dy or null),
 *   formationWidth, ol: {LT,LG,C,RG,RT}, centerDy, tackleDy: {L,R}, edgeDy: {L,R}, label }
 */
export function analyseOffense(offPlayers, opts) {
  const players = Array.isArray(offPlayers) ? offPlayers.filter(Boolean) : [];
  const o = opts || {};
  const { line, ids: olIds } = findLine(players);
  const centerDy = line.C.dy;
  const tackleDy = { L: line.LT.dy, R: line.RT.dy };
  const boxL = tackleDy.L + 0.9;
  const boxR = tackleDy.R - 0.9;

  let qb = null;
  for (const p of players) {
    if (p.pos === 'QB' || p.id === 'QB') { const a = alignOf(p); qb = { id: p.id, dx: a.dx, dy: a.dy }; break; }
  }

  const receivers = { L: [], R: [] };
  const backs = [];
  const eligibles = [];
  for (const p of players) {
    if ((qb && p.id === qb.id) || olIds.indexOf(p.id) >= 0) continue;
    const a = alignOf(p);
    const lateral = a.dy - centerDy;
    const inBox = a.dy <= boxL && a.dy >= boxR;
    const rec = {
      id: p.id, pos: p.pos, dx: a.dx, dy: a.dy, side: 'M', number: 0, kind: 'back',
      onLine: p.onLine === true || (p.onLine === undefined && a.dx > -0.9), attached: false, split: 0, isBack: false,
    };
    if (inBox && a.dx <= -1.75) {
      rec.isBack = true;
      rec.side = lateral > 0.75 ? 'L' : lateral < -0.75 ? 'R' : 'M';
      backs.push(rec);
    } else {
      rec.side = lateral > 0 ? 'L' : lateral < 0 ? 'R' : 'R';
      rec.split = Math.abs(a.dy - tackleDy[rec.side]);
      rec.attached = rec.split <= ATTACHED_SPLIT;
      receivers[rec.side].push(rec);
    }
    eligibles.push(rec);
  }

  for (const side of ['L', 'R']) {
    const s = sideSign(side);
    receivers[side].sort((a, b) => (s * (b.dy - a.dy)) || (b.dx - a.dx) || (a.id < b.id ? -1 : 1));
    for (let i = 0; i < receivers[side].length; i++) {
      const r = receivers[side][i];
      r.number = i + 1;
      r.kind = r.attached ? 'te' : i === 0 ? 'wide' : 'slot';
    }
  }
  backs.sort((a, b) => (b.dx - a.dx) || (a.dy - b.dy) || (a.id < b.id ? -1 : 1));
  const counts = { L: receivers.L.length, R: receivers.R.length };
  for (const b of backs) b.number = (b.side === 'M' ? Math.max(counts.L, counts.R) : counts[b.side]) + 1;

  // --- field / boundary -------------------------------------------------------------------------------------
  let wideSide = null;
  const ballY = num(o.ballY, NaN);
  if (Number.isFinite(ballY) && Math.abs(ballY - FIELD.CENTER_Y) > 1) wideSide = ballY > FIELD.CENTER_Y ? 'R' : 'L';
  const boundarySide = wideSide ? otherSide(wideSide) : null;

  // --- tight ends / attached receivers ----------------------------------------------------------------------
  const te = { L: null, R: null };
  const attachedCount = { L: 0, R: 0 };
  for (const side of ['L', 'R']) {
    for (const r of receivers[side]) {
      if (!r.attached) continue;
      // an in-line tight end outweighs an off-the-ball wing / H-back when the two sides are compared
      attachedCount[side] += r.onLine ? 2 : 1;
      if (!te[side] || (r.onLine && !te[side].onLine) || (r.onLine === te[side].onLine && r.split < te[side].split)) te[side] = r;
    }
  }
  const teSide = te.L && te.R ? 'both' : te.L ? 'L' : te.R ? 'R' : null;

  // --- strength ---------------------------------------------------------------------------------------------
  let passStrength;
  let strengthReason;
  if (counts.L !== counts.R) {
    passStrength = counts.L > counts.R ? 'L' : 'R';
    strengthReason = 'more receivers';
  } else if (wideSide) {
    passStrength = wideSide;
    strengthReason = 'balanced: wide side of the field';
  } else if (attachedCount.L !== attachedCount.R) {
    passStrength = attachedCount.L > attachedCount.R ? 'L' : 'R';
    strengthReason = 'balanced: tight end side';
  } else if (backs.length > 0 && backs[0].side !== 'M') {
    passStrength = backs[0].side;
    strengthReason = 'balanced: back offset';
  } else {
    passStrength = 'R';
    strengthReason = 'balanced: default right';
  }
  let runStrength = passStrength;
  if (attachedCount.L !== attachedCount.R) runStrength = attachedCount.L > attachedCount.R ? 'L' : 'R';

  // --- bunch / stack / compression --------------------------------------------------------------------------
  const bunch = { L: false, R: false };
  const stack = { L: false, R: false };
  const compressed = { L: false, R: false };
  const widest = { L: null, R: null };
  for (const side of ['L', 'R']) {
    const list = receivers[side];
    if (list.length > 0) widest[side] = list[0].dy;
    for (let i = 0; i + 2 < list.length; i++) {
      if (Math.abs(list[i].dy - list[i + 2].dy) <= BUNCH_SPAN) bunch[side] = true;
    }
    for (let i = 0; i + 1 < list.length; i++) {
      if (Math.abs(list[i].dy - list[i + 1].dy) <= STACK_GAP && Math.abs(list[i].dx - list[i + 1].dx) >= 0.75) stack[side] = true;
    }
    compressed[side] = list.length > 0 && list[0].split <= 7;
  }

  // --- backfield --------------------------------------------------------------------------------------------
  const qbDepth = qb ? -qb.dx : 0;
  const qbSet = qbDepth <= 2 ? 'under' : qbDepth < 4.6 && backs.some((b) => Math.abs(b.dy - (qb ? qb.dy : 0)) <= 0.75 && b.dx < (qb ? qb.dx : 0) - 1)
    ? 'pistol' : 'gun';
  let set = 'empty';
  if (backs.length === 1) {
    set = backs[0].side === 'M' ? 'dot' : 'offset_' + backs[0].side;
  } else if (backs.length >= 2) {
    const mid = backs.filter((b) => b.side === 'M').length;
    const l = backs.filter((b) => b.side === 'L').length;
    const r = backs.filter((b) => b.side === 'R').length;
    if (mid >= 2) set = 'i';
    else if (mid === 1) set = 'offset_i_' + (l > 0 ? 'L' : 'R');
    else if (l > 0 && r > 0) set = 'split';
    else set = 'twin_' + (l > 0 ? 'L' : 'R');
  }

  const nStrong = counts[passStrength];
  const nWeak = counts[otherSide(passStrength)];
  const structure = nStrong + 'x' + nWeak;
  const isEmpty = backs.length === 0;
  const isTrips = nStrong >= 3;
  let family = structure;
  if (isEmpty) family = 'empty';
  else if (bunch[passStrength]) family = 'bunch';
  else if (nStrong >= 3 && nWeak <= 1) family = '3x1';
  else if (nStrong === 2 && nWeak === 2) family = '2x2';

  const edgeDy = {
    L: te.L ? Math.max(te.L.dy, tackleDy.L) : tackleDy.L,
    R: te.R ? Math.min(te.R.dy, tackleDy.R) : tackleDy.R,
  };
  const formationWidth = (widest.L === null ? tackleDy.L : widest.L) - (widest.R === null ? tackleDy.R : widest.R);

  const bits = [];
  bits.push(qbSet === 'gun' ? 'Gun' : qbSet === 'pistol' ? 'Pistol' : 'Under center');
  if (isEmpty) bits.push('Empty');
  if (bunch.L || bunch.R) bits.push('Bunch ' + (bunch.L && bunch.R ? 'both' : bunch.L ? 'L' : 'R'));
  else if (isTrips) bits.push('Trips ' + passStrength);
  if (stack.L || stack.R) bits.push('Stack ' + (stack.L && stack.R ? 'both' : stack.L ? 'L' : 'R'));
  bits.push('(' + structure + ')');
  if (teSide) bits.push('TE ' + teSide);
  if (!isEmpty) bits.push('backs: ' + set);

  return {
    eligibles, receivers, counts, backs, qb,
    passStrength, runStrength, weakSide: otherSide(passStrength), strengthReason,
    structure, family, isEmpty, isTrips, tripsSide: isTrips ? passStrength : null,
    bunch, stack, compressed, teSide, te,
    backfield: { qbSet, qbDepth, backs: backs.length, set },
    wideSide, boundarySide, widest, formationWidth,
    ol: line, centerDy, tackleDy, edgeDy,
    label: bits.join(' '),
  };
}

/** Receiver #n (1-based, outside-in) on a side, or null. */
export function receiverNumber(analysis, side, n) {
  const list = analysis && analysis.receivers ? analysis.receivers[side] : null;
  return list && n >= 1 && n <= list.length ? list[n - 1] : null;
}

/** Find any eligible (receiver or back) by id, or null. */
export function findEligible(analysis, id) {
  if (!analysis) return null;
  for (const e of analysis.eligibles) if (e.id === id) return e;
  return null;
}

/**
 * Man-coverage target list in priority order: #1s, then #2s, #3s ... (passing strength first inside each number),
 * then backs (nearest the line first). Each entry is the eligible record itself.
 */
export function manTargets(analysis) {
  const out = [];
  const sides = [analysis.passStrength, analysis.weakSide];
  const maxN = Math.max(analysis.counts.L, analysis.counts.R);
  for (let n = 0; n < maxN; n++) {
    for (const side of sides) if (analysis.receivers[side][n]) out.push(analysis.receivers[side][n]);
  }
  for (const b of analysis.backs) out.push(b);
  return out;
}
