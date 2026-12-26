// Small allocation-free 2D helpers. Scalars in, scalars out; functions that produce more than one number
// write into a caller-supplied `out` object (reuse a scratch object in hot loops) and return the primary value.
// Units: yards, seconds, radians.

const TAU = 6.283185307179586;
const EPS = 1e-9;

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** t such that lerp(a,b,t) === v (0 when a === b). Not clamped. */
export function invLerp(a, b, v) {
  const d = b - a;
  return d === 0 ? 0 : (v - a) / d;
}

/** Map v from [a,b] to [c,d], clamped to the output range. */
export function remapClamped(v, a, b, c, d) {
  return c + (d - c) * clamp01(invLerp(a, b, v));
}

/** Hermite smoothstep of v across [e0, e1], result 0..1. */
export function smoothstep(e0, e1, v) {
  const t = clamp01(invLerp(e0, e1, v));
  return t * t * (3 - 2 * t);
}

/** Move `cur` toward `target` by at most `maxDelta` (never overshoots). */
export function approach(cur, target, maxDelta) {
  const d = target - cur;
  if (d > maxDelta) return cur + maxDelta;
  if (d < -maxDelta) return cur - maxDelta;
  return target;
}

export function len(x, y) {
  return Math.sqrt(x * x + y * y);
}

export function len2(x, y) {
  return x * x + y * y;
}

export function dist(ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  return Math.sqrt(dx * dx + dy * dy);
}

export function dist2(ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  return dx * dx + dy * dy;
}

export function dot(ax, ay, bx, by) {
  return ax * bx + ay * by;
}

/** z-component of the 2D cross product a x b (positive when b is counter-clockwise of a). */
export function cross(ax, ay, bx, by) {
  return ax * by - ay * bx;
}

/** Wrap an angle to (-PI, PI]. */
export function wrapAngle(a) {
  if (a > -Math.PI && a <= Math.PI) return a;
  a = a % TAU;
  if (a > Math.PI) a -= TAU;
  else if (a <= -Math.PI) a += TAU;
  return a;
}

/** Signed shortest rotation from angle `from` to angle `to`, in (-PI, PI]. */
export function angleDiff(from, to) {
  return wrapAngle(to - from);
}

/** Unsigned angle between two headings, 0..PI. */
export function angleBetween(a, b) {
  const d = wrapAngle(b - a);
  return d < 0 ? -d : d;
}

/** Heading of the vector (x, y); 0 for the zero vector. */
export function angleOf(x, y) {
  return x === 0 && y === 0 ? 0 : Math.atan2(y, x);
}

/** Unsigned angle (0..PI) between vectors a and b; 0 if either is ~zero. */
export function angleBetweenVec(ax, ay, bx, by) {
  const la = ax * ax + ay * ay;
  const lb = bx * bx + by * by;
  if (la < EPS || lb < EPS) return 0;
  return Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by));
}

/** Rotate `cur` toward `target` by at most maxStep radians along the shortest arc. Result wrapped. */
export function turnToward(cur, target, maxStep) {
  const d = wrapAngle(target - cur);
  if (d > maxStep) return wrapAngle(cur + maxStep);
  if (d < -maxStep) return wrapAngle(cur - maxStep);
  return wrapAngle(target);
}

/** Rotate (x, y) by `ang` radians counter-clockwise. Writes out.x/out.y, returns out. */
export function rotate(x, y, ang, out) {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  out.x = x * c - y * s;
  out.y = x * s + y * c;
  return out;
}

/** Normalize (x, y). Writes out.x/out.y (0,0 for a ~zero vector); returns the original length. */
export function normalize(x, y, out) {
  const l = Math.sqrt(x * x + y * y);
  if (l < EPS) {
    out.x = 0;
    out.y = 0;
    return 0;
  }
  out.x = x / l;
  out.y = y / l;
  return l;
}

/** Projection parameter t (clamped 0..1) of point P on segment AB. A degenerate segment gives 0. */
export function segmentParam(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const l2 = abx * abx + aby * aby;
  if (l2 < EPS) return 0;
  const t = ((px - ax) * abx + (py - ay) * aby) / l2;
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

/**
 * Distance from point P to segment AB. If `out` is given also writes
 * out.t (clamped projection parameter 0..1), out.x/out.y (closest point) and out.d (distance).
 */
export function pointSegDist(px, py, ax, ay, bx, by, out) {
  const t = segmentParam(px, py, ax, ay, bx, by);
  const cx = ax + (bx - ax) * t;
  const cy = ay + (by - ay) * t;
  const dx = px - cx;
  const dy = py - cy;
  const d = Math.sqrt(dx * dx + dy * dy);
  if (out) {
    out.t = t;
    out.x = cx;
    out.y = cy;
    out.d = d;
  }
  return d;
}

/**
 * Closest approach of two points moving at constant velocity, restricted to time 0..maxT (default Infinity).
 * Writes out.t (time of closest approach) and out.d (separation then) when `out` is given; returns the distance.
 */
export function closestApproach(ax, ay, avx, avy, bx, by, bvx, bvy, maxT, out) {
  const rx = bx - ax;
  const ry = by - ay;
  const vx = bvx - avx;
  const vy = bvy - avy;
  const v2 = vx * vx + vy * vy;
  let t = 0;
  if (v2 > EPS) {
    t = -(rx * vx + ry * vy) / v2;
    if (t < 0) t = 0;
    else if (maxT !== undefined && maxT !== null && t > maxT) t = maxT;
  }
  const dx = rx + vx * t;
  const dy = ry + vy * t;
  const d = Math.sqrt(dx * dx + dy * dy);
  if (out) {
    out.t = t;
    out.d = d;
  }
  return d;
}

/**
 * Earliest intercept of a constant-velocity target by a pursuer who starts at (px,py) and can move at `speed`
 * in any direction. Writes out.ok, out.t, out.x, out.y; returns the intercept time, or Infinity (out.ok=false,
 * out.x/out.y = the target's current position, out.t = Infinity) when the target cannot be caught.
 */
export function intercept(px, py, speed, tx, ty, tvx, tvy, out) {
  const rx = tx - px;
  const ry = ty - py;
  const a = tvx * tvx + tvy * tvy - speed * speed;
  const b = 2 * (rx * tvx + ry * tvy);
  const c = rx * rx + ry * ry;
  let t = Infinity;
  if (c < EPS) {
    t = 0;
  } else if (Math.abs(a) < EPS) {
    // equal speeds: linear equation b t + c = 0
    if (b < -EPS) t = -c / b;
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      const t1 = (-b - sq) / (2 * a);
      const t2 = (-b + sq) / (2 * a);
      const lo = t1 < t2 ? t1 : t2;
      const hi = t1 < t2 ? t2 : t1;
      if (lo >= 0) t = lo;
      else if (hi >= 0) t = hi;
    }
  }
  if (out) {
    if (t === Infinity) {
      out.ok = false;
      out.t = Infinity;
      out.x = tx;
      out.y = ty;
    } else {
      out.ok = true;
      out.t = t;
      out.x = tx + tvx * t;
      out.y = ty + tvy * t;
    }
  }
  return t;
}

/**
 * Even-odd point-in-polygon test. `poly` is an array of points; coordinate property names default to
 * 'x'/'y' (pass 'dx','dy' for ball-frame zone polygons). Points exactly on an edge may land either side.
 */
export function polyContains(poly, x, y, kx, ky) {
  const ax = kx || 'x';
  const ay = ky || 'y';
  const n = poly.length;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i][ax];
    const yi = poly[i][ay];
    const xj = poly[j][ax];
    const yj = poly[j][ay];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Signed distance of P from the infinite line through A->B (positive on the left / counter-clockwise side). */
export function signedLineDist(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const l = Math.sqrt(abx * abx + aby * aby);
  if (l < EPS) return Math.sqrt((px - ax) * (px - ax) + (py - ay) * (py - ay));
  return (abx * (py - ay) - aby * (px - ax)) / l;
}
