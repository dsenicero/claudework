// Pre-snap motion. A motion is { type, points:[{dx,dy}], snapOnMotion } where points are BALL-FRAME waypoints
// (dx relative to the LOS, dy relative to the ball) travelled in order starting from the player's alignment spot.
// - snapOnMotion:false  the player reaches the last point, comes set, then the ball is snapped (a shift / reset).
// - snapOnMotion:true   the ball is snapped as the player arrives at the last point, still moving.

import { FIELD } from '../core/constants.js';

export const MOTION_TYPES = Object.freeze([
  { id: 'jet', label: 'Jet', snapOnMotion: true, doc: 'Full-speed flat motion across the formation just behind the line; snapped as he reaches the tackle box.' },
  { id: 'orbit', label: 'Orbit', snapOnMotion: true, doc: 'Loops behind the quarterback and back; snapped while he bends around the backfield.' },
  { id: 'return', label: 'Return', snapOnMotion: true, doc: 'Starts inside, then returns toward his original split ("yo-yo"); snapped on the way back out.' },
  { id: 'shift', label: 'Shift', snapOnMotion: false, doc: 'Moves to a new spot and resets for a full second before the snap.' },
  { id: 'across', label: 'Across (Zip/Zap)', snapOnMotion: false, doc: 'Crosses the formation to the opposite side and sets as an extra receiver there.' },
]);

export const MOTION_IDS = Object.freeze(MOTION_TYPES.map((m) => m.id));

/** Rule summary shown next to the motion editor. */
export const MOTION_RULES = Object.freeze([
  'Only one offensive player may be in motion at the snap.',
  'A player in motion at the snap may not be moving toward the line of scrimmage.',
  'A player who is on the line of scrimmage may not be in motion at the snap; linemen may not motion at all.',
  'After a shift, every player must be set for one second before the snap or before another player goes in motion.',
  'The quarterback under centre may not go in motion.',
]);

function r2(v) {
  const r = Math.round(v * 100) / 100;
  return r === 0 ? 0 : r;
}

function sgn(v) {
  return v > 0 ? 1 : -1;
}

export function getMotionType(id) {
  for (let i = 0; i < MOTION_TYPES.length; i++) if (MOTION_TYPES[i].id === id) return MOTION_TYPES[i];
  return null;
}

/**
 * Build a motion for a player from his current alignment.
 * opts: { ballY (for sideline clamping), qbDx (QB depth, default -5), snapOnMotion (override), to:{dx,dy} (shift/across target),
 *         depth (dx of the motion track, default behind the line at -1.8) }
 */
export function buildMotion(player, type, opts) {
  const o = opts || {};
  const def = getMotionType(type);
  if (!def) throw new Error(`Unknown motion type "${type}"`);
  const a = (player && player.align) || { dx: -1.5, dy: 10 };
  const s = Math.abs(a.dy) < 0.25 ? -1 : sgn(a.dy); // side he starts on (+1 = left)
  const ballY = typeof o.ballY === 'number' ? o.ballY : FIELD.CENTER_Y;
  const qbDx = typeof o.qbDx === 'number' ? o.qbDx : -5;
  const track = Math.min(typeof o.depth === 'number' ? o.depth : -1.8, -1.2);
  const farRoom = (s > 0 ? ballY : FIELD.WIDTH - ballY) - 2.5; // room on the side opposite his start
  const nearRoom = (s > 0 ? FIELD.WIDTH - ballY : ballY) - 2.5;
  const ady = Math.abs(a.dy);
  let pts;
  if (type === 'jet') {
    pts = [
      { dx: track, dy: s * Math.max(ady * 0.6, 4) },
      { dx: track, dy: s * 3.2 },
    ];
  } else if (type === 'orbit') {
    const deep = Math.min(qbDx - 1.5, -5.5);
    pts = [
      { dx: Math.min(a.dx, -2.5), dy: s * Math.max(ady * 0.5, 4) },
      { dx: deep + 1, dy: s * 3 },
      { dx: deep, dy: s * 0.5 },
    ];
  } else if (type === 'return') {
    const inDy = Math.max(ady * 0.45, Math.min(ady, 3.5));
    pts = [
      { dx: Math.min(a.dx, track), dy: s * inDy },
      { dx: Math.min(a.dx, track), dy: s * Math.min(nearRoom, Math.max(inDy + 1, ady * 0.8)) },
    ];
  } else if (type === 'shift') {
    const to = o.to || { dx: Math.min(a.dx, -1.5), dy: s * Math.max(ady - 5, 4.5) };
    pts = [{ dx: to.dx, dy: to.dy }];
  } else {
    // across: mirror to the other side (default: a slot spot 7-10 yards outside the ball)
    const to = o.to || { dx: -1.5, dy: -s * Math.min(farRoom, Math.max(6, Math.min(ady, 9))) };
    pts = [
      { dx: track, dy: s * Math.min(ady, 3.5) },
      { dx: track, dy: -s * Math.min(3.5, Math.abs(to.dy)) },
      { dx: to.dx, dy: to.dy },
    ];
  }
  for (let i = 0; i < pts.length; i++) {
    pts[i].dx = r2(pts[i].dx);
    pts[i].dy = r2(pts[i].dy);
  }
  return { type, points: pts, snapOnMotion: typeof o.snapOnMotion === 'boolean' ? o.snapOnMotion : def.snapOnMotion };
}

/** New players array where `playerId` carries the motion (type null/'none' clears it). Other players are shared, not cloned. */
export function applyMotion(players, playerId, type, opts) {
  const o = { ...(opts || {}) };
  if (typeof o.qbDx !== 'number') {
    for (let i = 0; i < players.length; i++) if (players[i].pos === 'QB' && players[i].align) o.qbDx = players[i].align.dx;
  }
  return players.map((p) => {
    if (p.id !== playerId) return p;
    return { ...p, motion: type && type !== 'none' ? buildMotion(p, type, o) : null };
  });
}

/** Where the player is at the snap: the last motion point, or his alignment when he has no motion. */
export function motionEndAlign(player) {
  const m = player && player.motion;
  if (m && Array.isArray(m.points) && m.points.length > 0) {
    const e = m.points[m.points.length - 1];
    return { dx: e.dx, dy: e.dy };
  }
  return { dx: player.align.dx, dy: player.align.dy };
}

/** Path length of the motion in yards (from the alignment spot). */
export function motionLength(player) {
  const m = player && player.motion;
  if (!m || !m.points) return 0;
  let x = player.align.dx;
  let y = player.align.dy;
  let t = 0;
  for (let i = 0; i < m.points.length; i++) {
    t += Math.hypot(m.points[i].dx - x, m.points[i].dy - y);
    x = m.points[i].dx;
    y = m.points[i].dy;
  }
  return t;
}

/** Rough pre-snap duration (s) of the motion at `speed` yd/s (default 6, a controlled motion pace), +1 s set time for shifts. */
export function motionDuration(player, speed) {
  const m = player && player.motion;
  if (!m) return 0;
  const v = typeof speed === 'number' && speed > 0 ? speed : 6;
  return motionLength(player) / v + (m.snapOnMotion ? 0 : 1);
}

/** Unit-less direction of travel at the snap {dx,dy} (zero vector when set). */
export function motionSnapDirection(player) {
  const m = player && player.motion;
  if (!m || !m.snapOnMotion || !m.points || m.points.length === 0) return { dx: 0, dy: 0 };
  const n = m.points.length;
  const e = m.points[n - 1];
  const b = n > 1 ? m.points[n - 2] : player.align;
  const ddx = e.dx - b.dx;
  const ddy = e.dy - b.dy;
  const l = Math.hypot(ddx, ddy);
  return l < 1e-9 ? { dx: 0, dy: 0 } : { dx: ddx / l, dy: ddy / l };
}

/**
 * Motion legality. Returns violations [{ code, severity, playerIds, message }]:
 *   motion_multiple      more than one player moving at the snap
 *   motion_forward       moving toward the line of scrimmage at the snap
 *   motion_on_line       a player on the line of scrimmage in motion at the snap
 *   motion_ineligible    a lineman (or under-centre QB) in motion
 *   motion_bad_path      empty path, or a waypoint beyond the line of scrimmage / out of bounds
 */
export function checkMotion(players, opts) {
  const ballY = opts && typeof opts.ballY === 'number' ? opts.ballY : FIELD.CENTER_Y;
  const v = [];
  const moving = [];
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    const m = p.motion;
    if (!m) continue;
    if (!Array.isArray(m.points) || m.points.length === 0) {
      v.push({ code: 'motion_bad_path', severity: 'error', playerIds: [p.id], message: `${p.id} has a motion with no waypoints.` });
      continue;
    }
    if (p.pos === 'OL' || (p.pos === 'QB' && p.align && p.align.dx > -2.5)) {
      v.push({ code: 'motion_ineligible', severity: 'error', playerIds: [p.id], message: `${p.id} may not go in motion (${p.pos === 'OL' ? 'interior lineman' : 'quarterback under centre'}).` });
    }
    let bad = false;
    for (let k = 0; k < m.points.length; k++) {
      const q = m.points[k];
      const y = ballY + q.dy;
      if (q.dx > 0 || y <= 0 || y >= FIELD.WIDTH) bad = true;
    }
    if (bad) {
      v.push({ code: 'motion_bad_path', severity: 'error', playerIds: [p.id], message: `${p.id}'s motion path crosses the line of scrimmage or leaves the field.` });
    }
    if (m.snapOnMotion) {
      moving.push(p.id);
      const dir = motionSnapDirection(p);
      if (dir.dx > 0.17) {
        v.push({ code: 'motion_forward', severity: 'error', playerIds: [p.id], message: `${p.id} is moving toward the line of scrimmage at the snap.` });
      }
      if (p.onLine) {
        v.push({ code: 'motion_on_line', severity: 'error', playerIds: [p.id], message: `${p.id} is on the line of scrimmage and cannot be in motion at the snap.` });
      }
    }
  }
  if (moving.length > 1) {
    v.push({ code: 'motion_multiple', severity: 'error', playerIds: moving, message: `${moving.join(', ')} are all in motion at the snap; only one player may be.` });
  }
  return v;
}

/** Mirror a motion left/right (new object). */
export function mirrorMotion(motion) {
  if (!motion) return motion;
  return { ...motion, points: (motion.points || []).map((q) => ({ ...q, dy: q.dy === 0 ? 0 : -q.dy })) };
}
