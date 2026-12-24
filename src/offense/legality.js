// Formation legality checker (optional; sandbox mode reports but never blocks).
// Works on the alignment AT THE SNAP: a player who shifted/motioned is judged at his motion end point.

import { FIELD } from '../core/constants.js';
import { checkMotion, motionEndAlign } from './motion.js';

/** Every violation code this module (and motion.js) can emit, with its default severity. */
export const VIOLATION_CODES = Object.freeze({
  player_count: 'error',
  duplicate_id: 'error',
  no_quarterback: 'warning',
  too_few_on_line: 'error',
  beyond_los: 'error',
  not_on_line: 'error',
  off_line_depth: 'error',
  out_of_bounds: 'error',
  uncovered_lineman: 'error',
  lineman_in_backfield: 'error',
  covered_receiver: 'warning',
  ineligible_number: 'error',
  ineligible_route: 'error',
  overlap: 'warning',
  motion_multiple: 'error',
  motion_forward: 'error',
  motion_on_line: 'error',
  motion_ineligible: 'error',
  motion_bad_path: 'error',
});

export const LINE_MAX_DEPTH = 1.0; // a player "on the line" must be within 1 yd of the LOS
export const BACKFIELD_MIN_DEPTH = 1.0; // a player off the line must be at least 1 yd behind it

const EPS = 1e-6;

function snapAlign(p) {
  return p.motion ? motionEndAlign(p) : p.align;
}

function eligibleNumber(num) {
  return !(typeof num === 'number' && num >= 50 && num <= 79);
}

function eligiblePos(p) {
  return p.pos !== 'OL';
}

function isSnapper(p, players) {
  // the QB may be closer than 1 yd when he is under centre (directly behind an on-line lineman)
  if (p.pos !== 'QB') return false;
  const a = snapAlign(p);
  for (let i = 0; i < players.length; i++) {
    const q = players[i];
    if (q !== p && q.onLine && q.pos === 'OL' && Math.abs(snapAlign(q).dy - a.dy) < 0.6) return true;
  }
  return false;
}

/** The two ends of the line: outermost on-line players. -> { L: player|null, R: player|null, line: players sorted left->right } */
export function lineEnds(players) {
  const line = [];
  for (let i = 0; i < players.length; i++) if (players[i].onLine) line.push(players[i]);
  line.sort((a, b) => snapAlign(b).dy - snapAlign(a).dy || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { L: line.length ? line[0] : null, R: line.length ? line[line.length - 1] : null, line };
}

/**
 * Ids of the legally eligible pass receivers (QB excluded): every back/off-line player and the two ends of the line,
 * provided they play an eligible position and wear an eligible number (not 50-79).
 */
export function eligibleReceivers(players) {
  const ends = lineEnds(players);
  const out = [];
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.pos === 'QB' || !eligiblePos(p) || !eligibleNumber(p.num)) continue;
    if (p.onLine && p !== ends.L && p !== ends.R) continue;
    out.push(p.id);
  }
  return out;
}

export function isEligible(players, playerId) {
  return eligibleReceivers(players).indexOf(playerId) >= 0;
}

/**
 * checkFormation(players, { sandbox, ballY }) ->
 *   { legal, sandbox, blocked, violations:[{ code, severity:'error'|'warning', playerIds, message }], eligibleIds, onLineCount }
 * `legal` is false when any error-severity violation exists. `blocked` (should the UI refuse to run the play?) is
 * `!legal` in normal mode and ALWAYS false in sandbox mode - sandbox reports everything but never blocks.
 */
export function checkFormation(players, opts) {
  const o = opts || {};
  const sandbox = !!o.sandbox;
  const ballY = typeof o.ballY === 'number' ? o.ballY : FIELD.CENTER_Y;
  const list = Array.isArray(players) ? players : [];
  const v = [];
  const add = (code, playerIds, message) => v.push({ code, severity: VIOLATION_CODES[code] || 'error', playerIds, message });

  if (list.length !== 11) add('player_count', list.map((p) => p.id), `The offense has ${list.length} players; exactly 11 are required.`);

  const seen = {};
  for (let i = 0; i < list.length; i++) {
    const id = list[i].id;
    if (seen[id]) add('duplicate_id', [id], `More than one player uses the id ${id}.`);
    seen[id] = true;
  }
  if (!list.some((p) => p.pos === 'QB')) add('no_quarterback', [], 'No quarterback is on the field.');

  const ends = lineEnds(list);
  if (ends.line.length < 7) {
    add('too_few_on_line', ends.line.map((p) => p.id), `Only ${ends.line.length} players are on the line of scrimmage; at least 7 are required.`);
  }

  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const a = snapAlign(p);
    const y = ballY + a.dy;
    if (a.dx > EPS) add('beyond_los', [p.id], `${p.id} is lined up ${a.dx.toFixed(1)} yd beyond the line of scrimmage.`);
    if (y <= 0 || y >= FIELD.WIDTH) add('out_of_bounds', [p.id], `${p.id} is lined up out of bounds.`);
    if (p.onLine) {
      if (a.dx < -LINE_MAX_DEPTH - EPS) add('not_on_line', [p.id], `${p.id} is marked on the line but is ${(-a.dx).toFixed(1)} yd behind it.`);
    } else if (a.dx > -BACKFIELD_MIN_DEPTH + EPS && a.dx <= EPS && !isSnapper(p, list)) {
      add('off_line_depth', [p.id], `${p.id} is off the line but only ${(-a.dx).toFixed(1)} yd deep; backs must be at least 1 yd behind the line.`);
    }
    if (p.pos === 'OL' && !p.onLine) add('lineman_in_backfield', [p.id], `Lineman ${p.id} is not on the line of scrimmage.`);
  }

  // ends of the line must be eligible; anyone inside them on the line is covered up
  const sides = [['L', 'left'], ['R', 'right']];
  for (let s = 0; s < sides.length; s++) {
    const e = ends[sides[s][0]];
    if (!e || ends.line.length < 2) continue;
    if (!eligiblePos(e)) {
      add('uncovered_lineman', [e.id], `${e.id} is the ${sides[s][1]} end of the line: an interior lineman is uncovered (no eligible end outside him).`);
    } else if (!eligibleNumber(e.num)) {
      add('ineligible_number', [e.id], `${e.id} (#${e.num}) is the ${sides[s][1]} end of the line but wears an ineligible number (50-79).`);
    }
  }
  for (let i = 0; i < ends.line.length; i++) {
    const p = ends.line[i];
    if (p === ends.L || p === ends.R || !eligiblePos(p)) continue;
    const outside = snapAlign(p).dy >= 0 ? ends.L : ends.R;
    add('covered_receiver', [p.id, outside.id], `${p.id} is on the line and covered up by ${outside.id}; he is an ineligible receiver.`);
  }
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.pos === 'QB' || p.pos === 'OL' || p.onLine) continue;
    if (!eligibleNumber(p.num)) add('ineligible_number', [p.id], `${p.id} lines up as a back but wears #${p.num} (50-79 are ineligible numbers).`);
  }

  const elig = eligibleReceivers(list);
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.pos === 'QB') continue;
    const runsRoute = (p.role === 'route' || p.role === 'check_release') && !!p.route;
    if (runsRoute && elig.indexOf(p.id) < 0) add('ineligible_route', [p.id], `${p.id} is assigned a pass route but is not an eligible receiver.`);
  }

  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = snapAlign(list[i]);
      const b = snapAlign(list[j]);
      if (Math.hypot(a.dx - b.dx, a.dy - b.dy) < 0.6) add('overlap', [list[i].id, list[j].id], `${list[i].id} and ${list[j].id} are lined up on top of each other.`);
    }
  }

  const mv = checkMotion(list, { ballY });
  for (let i = 0; i < mv.length; i++) v.push(mv[i]);

  let legal = true;
  for (let i = 0; i < v.length; i++) if (v[i].severity === 'error') legal = false;
  return { legal, sandbox, blocked: !legal && !sandbox, violations: v, eligibleIds: elig, onLineCount: ends.line.length };
}

/** One-line summary for the UI, e.g. "Legal formation" or "2 violations: too few on line; H out of bounds". */
export function summarizeLegality(result) {
  if (!result || result.violations.length === 0) return 'Legal formation';
  const errs = result.violations.filter((x) => x.severity === 'error').length;
  const warns = result.violations.length - errs;
  const head = errs ? `Illegal formation (${errs} violation${errs === 1 ? '' : 's'}${warns ? `, ${warns} warning${warns === 1 ? '' : 's'}` : ''})` : `Legal formation (${warns} warning${warns === 1 ? '' : 's'})`;
  return `${head}: ${result.violations.map((x) => x.message).join(' ')}${result.sandbox ? ' [sandbox: not enforced]' : ''}`;
}
