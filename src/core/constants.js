// Simulation constants and field geometry (contract section 1). Yards / seconds / radians.
// x: 0..120 along the field, offense attacks +x. y: 0..53.333 across; y=0 is the offense's RIGHT sideline.

export const TICK_HZ = 60;
export const DT = 1 / TICK_HZ;
export const MAX_PLAY_SECONDS = 15;
export const MAX_TICKS = MAX_PLAY_SECONDS * TICK_HZ;

const WIDTH = 160 / 3; // 53.3333 yd

export const FIELD = Object.freeze({
  LENGTH: 120,
  WIDTH,
  HALF_WIDTH: WIDTH / 2,
  CENTER_Y: WIDTH / 2,
  END_ZONE_DEPTH: 10,
  GOAL_NEAR: 10, // offense's own goal line
  GOAL_FAR: 110, // goal line the offense attacks
  MIDFIELD_X: 60,
  HASH_R: 23.583, // hash nearer the offense's right sideline (y = 0)
  HASH_L: 29.75, // hash nearer the offense's left sideline
  HASH_WIDTH: 29.75 - 23.583, // 18 ft 6 in
  NUMBERS_R: 12, // top of the yard numbers, 12 yd from the right sideline
  NUMBERS_L: WIDTH - 12,
  NUMBERS_HEIGHT: 2, // numerals are 6 ft tall
  SIDELINE_R: 0,
  SIDELINE_L: WIDTH,
  GOALPOST_HALF_WIDTH: 3.0833, // 18 ft 6 in between uprights
  CROSSBAR_HEIGHT: 3.3333,
});

export const SIDES = Object.freeze(['L', 'R']);
export const TEAM_OFFENSE = 'O';
export const TEAM_DEFENSE = 'D';
export const OFFENSE_COUNT = 11;
export const DEFENSE_COUNT = 11;
export const PLAYER_COUNT = 22;

/** +1 for 'L' (+y), -1 for 'R' (-y). Sides are always named from the OFFENSE's perspective. */
export function sideSign(side) {
  return side === 'L' ? 1 : -1;
}

export function otherSide(side) {
  return side === 'L' ? 'R' : 'L';
}

/** Side of `y` relative to `refY` (default: field centre). Exactly on the reference counts as 'R'. */
export function sideOf(y, refY) {
  return y > (refY === undefined ? FIELD.CENTER_Y : refY) ? 'L' : 'R';
}

export function sidelineY(side) {
  return side === 'L' ? FIELD.SIDELINE_L : FIELD.SIDELINE_R;
}

export function hashY(side) {
  return side === 'L' ? FIELD.HASH_L : FIELD.HASH_R;
}

export function numbersY(side) {
  return side === 'L' ? FIELD.NUMBERS_L : FIELD.NUMBERS_R;
}

/** Resolve a ball-spot keyword ('L'|'left'|'R'|'right'|'M'|'middle') or number to a field y. */
export function ballSpotY(spot) {
  if (typeof spot === 'number' && Number.isFinite(spot)) return clampNum(spot, FIELD.HASH_R, FIELD.HASH_L);
  if (spot === 'L' || spot === 'left') return FIELD.HASH_L;
  if (spot === 'R' || spot === 'right') return FIELD.HASH_R;
  return FIELD.CENTER_Y;
}

function clampNum(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Inside the playing surface including both end zones (lines themselves are out, as in the rules). */
export function inBounds(x, y) {
  return x > 0 && x < FIELD.LENGTH && y > 0 && y < FIELD.WIDTH;
}

/** True when y is between the sidelines (ignores x). */
export function inBoundsY(y) {
  return y > 0 && y < FIELD.WIDTH;
}

/** 'near' (offense's own end zone), 'far' (the end zone the offense attacks) or null. Goal line counts as end zone. */
export function endZoneAt(x) {
  if (x >= FIELD.GOAL_FAR && x <= FIELD.LENGTH) return 'far';
  if (x <= FIELD.GOAL_NEAR && x >= 0) return 'near';
  return null;
}

/** In either end zone and between the sidelines. Pass `which` ('near'|'far') to test one end zone only. */
export function inEndZone(x, y, which) {
  if (y !== undefined && !(y > 0 && y < FIELD.WIDTH)) return false;
  const ez = endZoneAt(x);
  if (ez === null) return false;
  return which === undefined || which === null ? true : ez === which;
}

/** Distance to the nearest sideline (negative when out of bounds). */
export function distToSideline(y) {
  return y < FIELD.WIDTH - y ? y : FIELD.WIDTH - y;
}

/** Which sideline is nearer: 'L' or 'R'. */
export function nearestSideline(y) {
  return y > FIELD.CENTER_Y ? 'L' : 'R';
}

/** Yards from field x to the goal line the offense attacks (0 at/after the goal line). */
export function yardsToGoal(x) {
  return x >= FIELD.GOAL_FAR ? 0 : FIELD.GOAL_FAR - x;
}

/** Yard-line number painted at field x: 0 at a goal line, 50 at midfield (clamped inside end zones). */
export function yardLine(x) {
  const fromNear = clampNum(x, FIELD.GOAL_NEAR, FIELD.GOAL_FAR) - FIELD.GOAL_NEAR;
  return fromNear <= 50 ? fromNear : 100 - fromNear;
}

/** Human label, e.g. 'OWN 25', 'OPP 40', '50'. */
export function yardLineLabel(x) {
  const fromNear = clampNum(x, FIELD.GOAL_NEAR, FIELD.GOAL_FAR) - FIELD.GOAL_NEAR;
  const n = Math.round(fromNear <= 50 ? fromNear : 100 - fromNear);
  if (n === 50) return '50';
  return (fromNear < 50 ? 'OWN ' : 'OPP ') + n;
}

export function clampToFieldX(x, margin) {
  const m = margin || 0;
  return clampNum(x, m, FIELD.LENGTH - m);
}

export function clampToFieldY(y, margin) {
  const m = margin || 0;
  return clampNum(y, m, FIELD.WIDTH - m);
}

/** Ball-frame <-> field-frame conversion (dx = x - losX, dy = y - ballY). */
export function toFieldX(dx, losX) {
  return losX + dx;
}

export function toFieldY(dy, ballY) {
  return ballY + dy;
}

export function secondsToTicks(sec) {
  return Math.round(sec * TICK_HZ);
}

export function ticksToSeconds(ticks) {
  return ticks * DT;
}
