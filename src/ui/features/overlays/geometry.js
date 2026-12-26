// GRIDIRON LAB - film-study overlay geometry. Pure functions: no DOM, no canvas, no engine imports, no randomness.
//
// Everything here works in the field frame (yards; offense attacks +x; see docs/ARCHITECTURE.md section 1) on plain
// numbers or on the display frame's player objects ({ x, y, vx, vy, team, ... }). Functions that are called once per
// player per rendered frame write into an `out` object supplied by the caller, so the overlays allocate nothing while
// they draw. Unit tests: tests/ui-overlays/geometry.test.js.

/** Yards: a defender this close to the QB-to-receiver line is standing in the throwing lane (qbEval's lane half-width). */
export const LANE_BLOCK_YD = 1.1;
/** Yards: a defender this close to the lane squeezes it (shown as "tight"). */
export const LANE_TIGHT_YD = 2.2;
/** Only defenders between these fractions of the QB-to-receiver distance count as lane defenders. */
/** Yards: a rusher who is locked up with a blocker only obstructs a lane he is almost standing on (qbEval uses 0.35). */
export const LANE_LOCKED_YD = 0.35;
export const LANE_T_MIN = 0.08;
export const LANE_T_MAX = 0.9;
/** Yards of lateral / depth difference below which leverage is called head-up / even. */
export const LEVERAGE_TOL_YD = 0.75;
/** Separation bands in yards: open at or above OPEN, covered below TIGHT. */
export const SEP_OPEN_YD = 3;
export const SEP_TIGHT_YD = 1.5;
/** Yards per second: a rusher moving at the quarterback faster than this while engaged is winning the block. */
export const ENGAGE_PUSH_SPEED = 1.2;
/** Yards per second: below this the blocker is holding his ground. */
export const ENGAGE_HOLD_SPEED = 0.35;
/** Conflict finder: receivers farther than this from a zone defender do not threaten him. */
export const CONFLICT_RANGE_YD = 10;

function wrapPi(a) {
  let d = a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

/** Smallest absolute difference between two angles, 0..PI. */
export function angleDiff(a, b) {
  return Math.abs(wrapPi(a - b));
}

/** Clamp v to [lo, hi]. */
export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Closest point of segment A-B to point P. out = { dist, t (0..1 along A->B, clamped), x, y, raw (unclamped t) }.
 */
export function pointSegment(px, py, ax, ay, bx, by, out) {
  const o = out || {};
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const raw = len2 > 1e-9 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  const t = raw < 0 ? 0 : raw > 1 ? 1 : raw;
  o.raw = raw;
  o.t = t;
  o.x = ax + dx * t;
  o.y = ay + dy * t;
  o.dist = Math.hypot(px - o.x, py - o.y);
  return o;
}

/**
 * Leverage of a defender on a receiver.
 *   lateral   'inside' = the defender is on the ball's side of the receiver (between him and the middle of the
 *             formation), 'outside' = on the sideline side, 'head' = within tol yards laterally
 *   vertical  'over' = the defender is deeper downfield (on top of the route), 'under' = shallower (trailing /
 *             underneath), 'even' = within tol yards of the receiver's depth
 * out = { lateral, vertical, dLat (yards, + = inside), dDepth (yards, + = over the top), dist }
 */
export function leverage(rx, ry, dx, dy, ballY, out, tol) {
  const o = out || {};
  const k = Number.isFinite(tol) ? tol : LEVERAGE_TOL_YD;
  const insideDir = ballY >= ry ? 1 : -1;
  const dLat = (dy - ry) * insideDir;
  const dDepth = dx - rx;
  o.dLat = dLat;
  o.dDepth = dDepth;
  o.dist = Math.hypot(dx - rx, dy - ry);
  o.lateral = dLat > k ? 'inside' : dLat < -k ? 'outside' : 'head';
  o.vertical = dDepth > k ? 'over' : dDepth < -k ? 'under' : 'even';
  return o;
}

/** Short label for a leverage result, e.g. "inside / over", "head-up / even". */
export function leverageLabel(lev) {
  const lat = lev.lateral === 'head' ? 'head-up' : lev.lateral;
  return `${lat} / ${lev.vertical}`;
}

/** 'open' | 'contested' | 'covered' for a separation in yards. */
export function separationBand(sep) {
  return sep >= SEP_OPEN_YD ? 'open' : sep >= SEP_TIGHT_YD ? 'contested' : 'covered';
}

/**
 * Nearest opponent of players[idx] (other team, not down). out = { idx (-1 = none), dist }.
 */
export function nearestOpponent(players, idx, out) {
  const o = out || {};
  const me = players[idx];
  let best = -1;
  let bd = Infinity;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.team === me.team || p.state === 'down') continue;
    const d = (p.x - me.x) * (p.x - me.x) + (p.y - me.y) * (p.y - me.y);
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  o.idx = best;
  o.dist = best < 0 ? -1 : Math.sqrt(bd);
  return o;
}

/**
 * The defender closest to the throwing lane from (ax, ay) to (bx, by), among defenders standing between the passer
 * and the receiver (LANE_T_MIN..LANE_T_MAX of the way; the receiver's own cover man is past LANE_T_MAX when he is on
 * him). A defender who is engaged with a blocker (engagedWith >= 0) reaches much less far: his distance is scaled so
 * that LANE_LOCKED_YD counts like LANE_BLOCK_YD.
 * out = { idx (-1 = nobody close enough), dist (his real distance to the lane), t, x, y (his projection on the lane),
 *         level 0 clear | 1 tight | 2 blocked }
 */
export function laneObstruction(players, ax, ay, bx, by, out) {
  const o = out || {};
  let best = -1;
  let bd = Infinity;
  let bt = 0;
  let braw = -1;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 > 1e-6) {
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (p.team !== 'D' || p.state === 'down') continue;
      const t = ((p.x - ax) * dx + (p.y - ay) * dy) / len2;
      if (t < LANE_T_MIN || t > LANE_T_MAX) continue;
      const raw = Math.hypot(p.x - (ax + dx * t), p.y - (ay + dy * t));
      const d = p.engagedWith >= 0 ? raw * (LANE_BLOCK_YD / LANE_LOCKED_YD) : raw;
      if (d < bd) {
        bd = d;
        best = i;
        bt = t;
        braw = raw;
      }
    }
  }
  if (best < 0 || bd > LANE_TIGHT_YD) {
    o.idx = -1;
    o.dist = best < 0 ? -1 : braw;
    o.t = 0;
    o.x = ax;
    o.y = ay;
    o.level = 0;
    return o;
  }
  o.idx = best;
  o.dist = braw;
  o.t = bt;
  o.x = ax + dx * bt;
  o.y = ay + dy * bt;
  o.level = bd <= LANE_BLOCK_YD ? 2 : 1;
  return o;
}

/**
 * How fast P is closing on Q and how long until he gets there at that rate.
 * out = { dist, closing (yd/s, + = getting closer), time (s; Infinity when not closing at 0.5 yd/s or more) }
 */
export function timeToReach(px, py, pvx, pvy, qx, qy, qvx, qvy, out) {
  const o = out || {};
  const rx = qx - px;
  const ry = qy - py;
  const dist = Math.hypot(rx, ry);
  const closing = dist > 1e-6 ? ((pvx - qvx) * rx + (pvy - qvy) * ry) / dist : 0;
  o.dist = dist;
  o.closing = closing;
  o.time = closing >= 0.5 ? dist / closing : Infinity;
  return o;
}

/**
 * The pocket "cup": blockers ordered across the field with the quarterback closing the shape behind them.
 * xs / ys hold n blocker positions (they are sorted in place by y). Writes the outline into out.px / out.py
 * (arrays owned by the caller, at least n + 1 long) and returns
 * out = { n (points in the outline, 0 when fewer than 2 blockers), area (sq yd), width (yd, across), depth (yd, mean
 *         blocker x minus the quarterback's x) }
 */
export function pocketCup(xs, ys, n, qbX, qbY, out) {
  const o = out;
  // Insertion sort by y: at most 8 blockers, no allocation.
  for (let i = 1; i < n; i++) {
    const vx = xs[i];
    const vy = ys[i];
    let j = i - 1;
    while (j >= 0 && ys[j] > vy) {
      xs[j + 1] = xs[j];
      ys[j + 1] = ys[j];
      j--;
    }
    xs[j + 1] = vx;
    ys[j + 1] = vy;
  }
  if (n < 2) {
    o.n = 0;
    o.area = 0;
    o.width = 0;
    o.depth = 0;
    return o;
  }
  let sumX = 0;
  for (let i = 0; i < n; i++) {
    o.px[i] = xs[i];
    o.py[i] = ys[i];
    sumX += xs[i];
  }
  o.px[n] = qbX;
  o.py[n] = qbY;
  const m = n + 1;
  let a2 = 0;
  for (let i = 0; i < m; i++) {
    const k = (i + 1) % m;
    a2 += o.px[i] * o.py[k] - o.px[k] * o.py[i];
  }
  o.n = m;
  o.area = Math.abs(a2) / 2;
  o.width = ys[n - 1] - ys[0];
  o.depth = sumX / n - qbX;
  return o;
}

/**
 * Who is winning a block, read from how the engaged rusher is moving relative to the quarterback (the engine's
 * internal contest progress is not recorded; this is the visible result of it).
 * Returns { toward (yd/s the rusher is moving at the QB), state: 'rusher' (pushing the pocket) | 'even' | 'blocker' (holding) }.
 */
export function engagementState(rx, ry, rvx, rvy, qbX, qbY, out) {
  const o = out || {};
  const dx = qbX - rx;
  const dy = qbY - ry;
  const d = Math.hypot(dx, dy);
  const toward = d > 1e-6 ? (rvx * dx + rvy * dy) / d : 0;
  o.toward = toward;
  o.state = toward >= ENGAGE_PUSH_SPEED ? 'rusher' : toward <= ENGAGE_HOLD_SPEED ? 'blocker' : 'even';
  return o;
}

/**
 * Where a pursuer running at `speed` in a straight line meets a target that keeps its current velocity.
 * out = { ok, t (s), x, y }. ok false = he cannot get there (too slow for that angle): x, y are then the target's
 * present position (a pure chase).
 */
export function intercept(px, py, speed, tx, ty, tvx, tvy, out) {
  const o = out || {};
  const dx = tx - px;
  const dy = ty - py;
  const a = tvx * tvx + tvy * tvy - speed * speed;
  const b = 2 * (dx * tvx + dy * tvy);
  const c = dx * dx + dy * dy;
  let t = -1;
  if (c < 1e-9) t = 0;
  else if (Math.abs(a) < 1e-9) {
    if (b < -1e-9) t = -c / b;
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const s = Math.sqrt(disc);
      const t1 = (-b - s) / (2 * a);
      const t2 = (-b + s) / (2 * a);
      const lo = t1 < t2 ? t1 : t2;
      const hi = t1 < t2 ? t2 : t1;
      t = lo >= 0 ? lo : hi >= 0 ? hi : -1;
    }
  }
  if (t < 0 || !Number.isFinite(t)) {
    o.ok = false;
    o.t = Infinity;
    o.x = tx;
    o.y = ty;
    return o;
  }
  o.ok = true;
  o.t = t;
  o.x = tx + tvx * t;
  o.y = ty + tvy * t;
  return o;
}

/**
 * Quality of a pursuit angle: the angle (rad) between where the defender is actually running and the straight line
 * to the intercept point. 'good' under 20 degrees, 'flat' (off line) up to 45, 'poor' beyond. A defender who is
 * nearly standing still is 'poor' only if he is not already at the spot.
 */
export function pursuitQuality(px, py, pvx, pvy, ix, iy, out) {
  const o = out || {};
  const sp = Math.hypot(pvx, pvy);
  const d = Math.hypot(ix - px, iy - py);
  if (d < 0.75) {
    o.error = 0;
    o.grade = 'good';
    return o;
  }
  if (sp < 0.6) {
    o.error = Math.PI;
    o.grade = 'poor';
    return o;
  }
  const err = angleDiff(Math.atan2(pvy, pvx), Math.atan2(iy - py, ix - px));
  o.error = err;
  o.grade = err <= 0.35 ? 'good' : err <= 0.79 ? 'flat' : 'poor';
  return o;
}

/**
 * Zone defenders caught between two receivers (the simple film-room version; a deeper analyzer lives elsewhere).
 *   high_low     one receiver at least 2.5 yd deeper than the defender and one at least 1.5 yd shallower, the two
 *                within 7 yd of each other across the field: he cannot sink and jump at once
 *   horizontal   one receiver at least 2.5 yd to each side of him at a similar depth (within 4 yd of each other and
 *                6 yd of him): he cannot widen and squeeze at once
 * Both receivers must be within CONFLICT_RANGE_YD of the defender and the deep / stretching ones at least 1 yd past
 * the line of scrimmage (so a pre-snap line-up is never a "conflict").
 *
 * players = frame players; defIdx[0..nDef) = zone defenders to test; recIdx[0..nRec) = receivers in the pattern.
 * Writes up to out.length entries { def, a, b, kind, score (0..1, tighter bind = higher) } (a = the deep / left
 * receiver, b = the shallow / right one), at most one (the tightest) per defender, and returns the count.
 */
export function findConflicts(players, defIdx, nDef, recIdx, nRec, losX, out) {
  let count = 0;
  const R = CONFLICT_RANGE_YD;
  for (let i = 0; i < nDef && count < out.length; i++) {
    const d = players[defIdx[i]];
    let bestScore = -1;
    let bestA = -1;
    let bestB = -1;
    let bestKind = '';
    for (let j = 0; j < nRec; j++) {
      const a = players[recIdx[j]];
      const da = Math.hypot(a.x - d.x, a.y - d.y);
      if (da > R) continue;
      for (let k = 0; k < nRec; k++) {
        if (k === j) continue;
        const b = players[recIdx[k]];
        const db = Math.hypot(b.x - d.x, b.y - d.y);
        if (db > R) continue;
        let kind = '';
        if (a.x - d.x >= 2.5 && d.x - b.x >= 1.5 && Math.abs(a.y - b.y) <= 7 && a.x >= losX + 1 && b.x >= losX - 1) kind = 'high_low';
        else if (a.y - d.y >= 2.5 && d.y - b.y >= 2.5 && Math.abs(a.x - b.x) <= 4 && Math.abs(a.x - d.x) <= 6 && Math.abs(b.x - d.x) <= 6
          && a.x >= losX + 1 && b.x >= losX + 1) kind = 'horizontal';
        if (!kind) continue;
        const score = 1 - (da + db) / (2 * R);
        if (score > bestScore) {
          bestScore = score;
          bestA = recIdx[j];
          bestB = recIdx[k];
          bestKind = kind;
        }
      }
    }
    if (bestScore >= 0) {
      const o = out[count++];
      o.def = defIdx[i];
      o.a = bestA;
      o.b = bestB;
      o.kind = bestKind;
      o.score = bestScore;
    }
  }
  return count;
}

/** Plain-English name of a conflict kind. */
export function conflictLabel(kind) {
  return kind === 'high_low' ? 'High-low bind' : kind === 'horizontal' ? 'Horizontal stretch' : 'Conflict';
}
