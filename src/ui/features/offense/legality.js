// GRIDIRON LAB - offense designer: the live legality report in plain English, and the one-tap fixes.
// Pure (no DOM). The rules themselves live in src/offense/legality.js (checkFormation) and src/offense/motion.js
// (checkMotion) - the same check validatePlay runs before the engine accepts a play. This module only explains the
// violations, groups them into a checklist and proposes a fix where one exists.

import { FIELD } from '../../../core/constants.js';
import { checkFormation, lineEnds } from '../../../offense/legality.js';
import { isBackfieldAlign } from '../../../offense/routes.js';
import { motionEndAlign } from '../../../offense/motion.js';
import { offPlayer, setMotion, setMotionSnap, clearPlayerRoute } from './edits.js';

const LINE_DX = -0.5;
const OFF_DX = -1.5;
const SIDELINE_MARGIN = 2.5;

/** Plain-English title and advice for every violation code checkFormation / checkMotion can emit. */
export const VIOLATION_TEXT = Object.freeze({
  player_count: { title: 'Wrong number of players', advice: 'The offense needs exactly 11 players. Pick a formation again to rebuild the line-up.' },
  duplicate_id: { title: 'Two players share an id', advice: 'Pick a formation again to rebuild the line-up.' },
  no_quarterback: { title: 'No quarterback', advice: 'Somebody has to take the snap. Pick a formation again to rebuild the line-up.' },
  too_few_on_line: { title: 'Fewer than 7 players on the line', advice: 'The offense must have at least seven players on the line of scrimmage at the snap. Step a receiver or tight end up onto the line.' },
  beyond_los: { title: 'Lined up past the ball', advice: 'Nobody on offense may line up beyond the line of scrimmage (offside).' },
  not_on_line: { title: 'Marked "on the line" but too deep', advice: 'A player on the line must be within a yard of the ball. Either step him up or count him as a back.' },
  off_line_depth: { title: 'Neither on the line nor in the backfield', advice: 'A player who is off the line must be clearly behind it - at least a yard deep - so the officials can tell who is eligible.' },
  out_of_bounds: { title: 'Lined up out of bounds', advice: 'Everybody must line up between the sidelines.' },
  uncovered_lineman: { title: 'A lineman is the end of the line', advice: 'The player on each end of the line must be an eligible receiver. Put a receiver or tight end on the line outside the tackle.' },
  lineman_in_backfield: { title: 'Lineman off the line', advice: 'Interior linemen must be on the line of scrimmage.' },
  covered_receiver: { title: 'Receiver covered up', advice: 'Only the two ENDS of the line are eligible. A receiver on the line with another player on the line outside him cannot catch a pass: back one of them off the line.' },
  ineligible_number: { title: 'Ineligible jersey number', advice: 'Numbers 50-79 are ineligible. Change his number in the Players panel, or line him up as an interior lineman.' },
  ineligible_route: { title: 'An ineligible player has a route', advice: 'He cannot legally catch a pass, so the quarterback will never throw to him. Make him a blocker, or line him up as an eligible receiver.' },
  overlap: { title: 'Two players on the same spot', advice: 'Give them at least a yard between each other.' },
  motion_multiple: { title: 'More than one player moving at the snap', advice: 'Only one player may be in motion when the ball is snapped. Open Motion and let all but one of them come set first (or remove their motion).' },
  motion_forward: { title: 'Moving toward the line at the snap', advice: 'A player in motion at the snap may move sideways or backward, never forward. Let him come set before the snap, or change the motion.' },
  motion_on_line: { title: 'A player on the line is in motion at the snap', advice: 'Only a back (a player off the line) may be moving at the snap. Let him come set first, or back him off the line.' },
  motion_ineligible: { title: 'This player may not go in motion', advice: 'Linemen, and a quarterback under centre, cannot go in motion.' },
  motion_bad_path: { title: 'The motion path is not allowed', advice: 'A motion has to stay behind the line of scrimmage and inside the sidelines.' },
});

function snapAlign(p) {
  return p.motion && Array.isArray(p.motion.points) && p.motion.points.length ? motionEndAlign(p) : p.align;
}

function eligibleNumber(num) {
  return !(typeof num === 'number' && num >= 50 && num <= 79);
}

// Receivers who could step up and become the end of the line on `sign` (+1 = left): off the line, not a back, not
// in motion, eligible, and outside the current end. Widest first.
function stepUpCandidates(players, end, sign) {
  const out = [];
  const edge = end ? snapAlign(end).dy * sign : -Infinity;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.onLine || p.pos === 'OL' || p.pos === 'QB' || p.motion || !eligibleNumber(p.num) || isBackfieldAlign(p)) continue;
    if (p.align.dy * sign > edge + 0.6) out.push(p);
  }
  out.sort((a, b) => b.align.dy * sign - a.align.dy * sign || (a.id < b.id ? -1 : 1));
  return out;
}

function fixFor(v, play, check) {
  const players = play.offense.players;
  const id = v.playerIds[0];
  const p = id ? offPlayer(play, id) : null;
  switch (v.code) {
    case 'beyond_los':
      return { id: `behind_line:${id}`, label: `Move ${id} back behind the ball` };
    case 'not_on_line':
      return { id: `off_line:${id}`, label: `Count ${id} as a back (off the line)` };
    case 'off_line_depth':
      return { id: `back_off:${id}`, label: `Back ${id} off to 1.5 yards` };
    case 'out_of_bounds':
      return { id: `in_bounds:${id}`, label: `Bring ${id} back inside the sideline` };
    case 'lineman_in_backfield':
      return { id: `on_line:${id}`, label: `Put ${id} back on the line` };
    case 'uncovered_lineman': {
      const ends = lineEnds(players);
      const left = ends.L && ends.L.id === id;
      const c = stepUpCandidates(players, left ? ends.L : ends.R, left ? 1 : -1);
      if (c.length === 0) return null;
      return { id: `step_up:${c[0].id}`, label: c.length === 1 ? `Step ${c[0].id} up onto the line` : `Step ${c[0].id} (the widest receiver on that side) up onto the line` };
    }
    case 'too_few_on_line': {
      const need = 7 - check.onLineCount;
      const ids = [];
      for (let i = 0; i < players.length; i++) if (players[i].pos === 'OL' && !players[i].onLine) ids.push(players[i].id);
      const ends = lineEnds(players);
      const sides = [[ends.L, 1], [ends.R, -1]];
      for (let s = 0; s < sides.length && ids.length < need; s++) {
        const e = sides[s][0];
        if (e && e.pos !== 'OL') continue; // that end is already an eligible receiver
        const c = stepUpCandidates(players, e, sides[s][1]);
        if (c.length) ids.push(c[0].id);
      }
      if (ids.length < need || need <= 0) return null;
      const take = ids.slice(0, need);
      return { id: `step_up:${take.join(',')}`, label: `Step ${take.join(' and ')} up onto the line` };
    }
    case 'covered_receiver':
      // backing him off only helps while 7 others stay on the line
      return check.onLineCount > 7 && p && !p.motion ? { id: `back_off:${id}`, label: `Back ${id} off the line` } : null;
    case 'ineligible_route':
      return { id: `make_blocker:${id}`, label: `Make ${id} a blocker` };
    case 'overlap': {
      const b = offPlayer(play, v.playerIds[1]);
      const a = p;
      if (!a || !b) return null;
      const mover = b.pos !== 'OL' && b.pos !== 'QB' ? b : a.pos !== 'OL' && a.pos !== 'QB' ? a : null;
      return mover ? { id: `spread:${mover.id},${mover === b ? a.id : b.id}`, label: `Move ${mover.id} a yard and a half away` } : null;
    }
    case 'motion_forward':
    case 'motion_on_line':
      return { id: `set_before_snap:${id}`, label: `Let ${id} come set before the snap` };
    case 'motion_ineligible':
    case 'motion_bad_path':
      return { id: `no_motion:${id}`, label: `Remove ${id}'s motion` };
    default:
      return null;
  }
}

function hasCode(check, codes) {
  for (let i = 0; i < check.violations.length; i++) if (codes.indexOf(check.violations[i].code) >= 0) return check.violations[i];
  return null;
}

function motionSummary(players) {
  const m = players.filter((p) => p.motion);
  if (m.length === 0) return 'No pre-snap motion.';
  return m.map((p) => `${p.id}: ${p.motion.type} motion, ${p.motion.snapOnMotion ? 'still moving at the snap' : 'set before the snap'}`).join('; ') + '.';
}

/**
 * The live legality report for a play.
 * -> { legal, sandbox, blocked (the engine refuses to run it), onLineCount, eligibleIds, headline, detail,
 *      checklist: [{ id, label, ok, warn, detail }],
 *      items: [{ code, severity, title, message, advice, playerIds, fix: { id, label } | null }] }
 */
export function legalityReport(play) {
  const players = play.offense.players;
  const check = checkFormation(players, { sandbox: !!play.offense.sandbox, ballY: play.situation.ballY });
  const items = check.violations.map((v) => {
    const t = VIOLATION_TEXT[v.code] || { title: v.code, advice: '' };
    return { code: v.code, severity: v.severity, title: t.title, message: v.message, advice: t.advice, playerIds: v.playerIds.slice(), fix: fixFor(v, play, check) };
  });
  const errors = items.filter((x) => x.severity === 'error').length;
  const warns = items.length - errors;
  const ends = lineEnds(players);
  const endText = `${ends.L ? ends.L.id : '-'} is the left end, ${ends.R ? ends.R.id : '-'} the right end`;
  const row = (id, label, codes, detail) => {
    const v = hasCode(check, codes);
    return { id, label, ok: !v || v.severity !== 'error', warn: !!v && v.severity !== 'error', detail: v ? v.message : detail };
  };
  const checklist = [
    row('count', 'Eleven players, one quarterback', ['player_count', 'duplicate_id', 'no_quarterback'], `${players.length} players on the field.`),
    row('seven', 'At least 7 players on the line', ['too_few_on_line'], `${check.onLineCount} on the line of scrimmage.`),
    row('ends', 'Both ends of the line are eligible receivers', ['uncovered_lineman'], `${endText}.`),
    row('spots', 'Everybody is lined up in a legal spot', ['beyond_los', 'not_on_line', 'off_line_depth', 'out_of_bounds', 'lineman_in_backfield', 'overlap'], 'Behind the ball, inside the sidelines, clearly on or off the line.'),
    row('eligible', 'Every receiver with a route is eligible', ['ineligible_route', 'ineligible_number', 'covered_receiver'], `Eligible: ${check.eligibleIds.join(', ') || 'nobody'}.`),
    row('motion', 'Pre-snap motion is legal', ['motion_multiple', 'motion_forward', 'motion_on_line', 'motion_ineligible', 'motion_bad_path'], motionSummary(players)),
  ];
  let headline;
  let detail;
  if (errors === 0) {
    headline = warns ? `Legal formation, ${warns} thing${warns === 1 ? '' : 's'} to check` : 'Legal formation';
    detail = `${check.onLineCount} on the line; eligible receivers: ${check.eligibleIds.join(', ') || 'none'}.`;
  } else if (check.sandbox) {
    headline = `Illegal formation (${errors} problem${errors === 1 ? '' : 's'}) - sandbox is on`;
    detail = 'The play still runs. Receivers who would be ineligible are treated as eligible.';
  } else {
    headline = `Illegal formation (${errors} problem${errors === 1 ? '' : 's'})`;
    detail = 'The play will not run until this is fixed - or switch sandbox mode on to simulate it anyway.';
  }
  return { legal: check.legal, sandbox: check.sandbox, blocked: check.blocked, onLineCount: check.onLineCount, eligibleIds: check.eligibleIds, headline, detail, checklist, items, errors, warnings: warns };
}

// Where he is at the snap is his motion's last point when he has one: a position fix has to move THAT.
function setSnapSpot(p, dx, dy) {
  if (p.motion && p.motion.points.length) {
    const e = p.motion.points[p.motion.points.length - 1];
    if (dx !== null) e.dx = dx;
    if (dy !== null) e.dy = dy;
  } else {
    p.align = { dx: dx === null ? p.align.dx : dx, dy: dy === null ? p.align.dy : dy };
  }
}

/**
 * Apply a fix proposed by legalityReport (its `fix.id`). Returns true when the draft changed.
 */
export function applyLegalityFix(draft, fixId) {
  const parts = String(fixId).split(':');
  const kind = parts[0];
  const ids = (parts[1] || '').split(',').filter(Boolean);
  const first = ids.length ? offPlayer(draft, ids[0]) : null;
  const ballY = draft.situation.ballY;
  switch (kind) {
    case 'behind_line':
      if (!first) return false;
      setSnapSpot(first, first.onLine ? LINE_DX : OFF_DX, null);
      return true;
    case 'off_line':
      if (!first || !first.onLine) return false;
      first.onLine = false;
      return true;
    case 'back_off':
      if (!first) return false;
      setSnapSpot(first, Math.min(snapAlign(first).dx, OFF_DX), null);
      first.onLine = false;
      return true;
    case 'in_bounds': {
      if (!first) return false;
      const y = Math.min(FIELD.WIDTH - SIDELINE_MARGIN, Math.max(SIDELINE_MARGIN, ballY + snapAlign(first).dy));
      setSnapSpot(first, null, Math.round((y - ballY) * 100) / 100);
      return true;
    }
    case 'on_line':
      if (!first) return false;
      setSnapSpot(first, LINE_DX, null);
      first.onLine = true;
      return true;
    case 'step_up': {
      let changed = false;
      for (let i = 0; i < ids.length; i++) {
        const p = offPlayer(draft, ids[i]);
        if (!p) continue;
        setSnapSpot(p, LINE_DX, null);
        p.onLine = true;
        changed = true;
      }
      return changed;
    }
    case 'make_blocker':
      return first ? clearPlayerRoute(draft, first.id) : false;
    case 'spread': {
      const other = ids.length > 1 ? offPlayer(draft, ids[1]) : null;
      if (!first || !other) return false;
      const a = snapAlign(first);
      const b = snapAlign(other);
      // away from the other player; on a dead tie, away from the ball
      let dir = a.dy > b.dy ? 1 : a.dy < b.dy ? -1 : a.dy >= 0 ? 1 : -1;
      let y = ballY + b.dy + dir * 1.5;
      if (y < SIDELINE_MARGIN || y > FIELD.WIDTH - SIDELINE_MARGIN) {
        dir = -dir;
        y = ballY + b.dy + dir * 1.5;
      }
      setSnapSpot(first, null, Math.round((y - ballY) * 100) / 100);
      return true;
    }
    case 'set_before_snap':
      return first ? setMotionSnap(draft, first.id, false) : false;
    case 'no_motion':
      return first ? setMotion(draft, first.id, 'none') === null : false;
    default:
      return false;
  }
}
