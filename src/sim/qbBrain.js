// =====================================================================================================================
// qbBrain.js - the autonomous quarterback: pre-snap read, dropback, progression, pocket movement, the throw /
// scramble / throwaway decision, and the plain-English decision log.
// =====================================================================================================================
// Engine contract:
//   init(world)     once after createWorld.
//   update(world)   engine step 3 (last offense brain), every tick, every phase. Owns the QB's intent / state /
//                   brain and ALL of world.qb except `pressure` (linePlay writes it).
//
// The state machine (world.qb.mode):
//   'presnap'  -> reads the defensive SHELL FROM ALIGNMENT ONLY (deep safeties, corner cushion / leverage, box,
//                 walked-up rushers vs his protectors, matchups) and guesses a coverage family. A disguise shows him
//                 a different shell and genuinely misleads him; a seeded mental error (probability from
//                 d.optionReadSkill = awr / prc, logged) can also make him misjudge the corners' technique.
//   'drop'     -> drops to DROP_DEPTH[dropType]; his eyes start on the safeties; at ~0.4-0.6 s (sooner for a sharp
//                 QB) he confirms or corrects the shell from how the deep defenders MOVE (postsnap_confirm); being
//                 fooled costs him a processing delay. He may read during the drop but waits for his feet to throw
//                 (except hot).
//   'set'      -> works the progression (see below), manages the pocket.
//   'windup'   -> committed: d.releaseTime of throwing motion (public: state 'qb_windup'). Locked, except one
//                 pump / pull-down when the lane he committed to gets jumped early in the motion.
//   'scramble' -> world.qb.scramble: runs to open grass, may throw on the run behind the line, throws it away,
//                 slides or steps out past the line.
//   'done'     -> the ball is gone; he watches.
//
// Progression (play.offense.qb.progression, mode play.offense.qb.progressionMode):
//   every read costs an eye transition proportional to the angle his head must turn, then d.readTime (derived from
//   pro / awr x P.qbProcessingScale) before he may decide; under felt pressure the clock speeds up and his looks get
//   hurried (qbEval `hurry`). At each decision tick the read is evaluated by qbEval.evaluateTarget: he throws when
//   the window is open, otherwise he leaves the read with the REAL reason in the log.
//   'pure'          1 -> 2 -> 3 -> checkdown in the listed order.
//   'half_field'    picks a side from the pre / post-snap picture and works that side first.
//   'high_low'      the first keyed read and the next read are a high-low on a conflict defender: eyes on HIM; if he
//                   sinks, throw low; if he squats, throw high.
//   'defender_key'  a read with keyDefender ('auto' = the defender nearest the read area, or a defender id) is thrown
//                   off that defender's movement: eyes on him; if he drives on the route the read is dead at once.
//   'coverage'      re-orders the reads by how their routes fit the shell he believes he is seeing.
//   kind 'alert'    a pre-snap "only if the look is there" shot: peeked at first, and only when the look is favourable.
//   kind 'hot'      thrown NOW (without the usual look) when he perceives a free rusher he cannot outlast.
//   kind 'checkdown' last; on 3rd / 4th down a throw short of the sticks is deferred while better reads remain.
//   After the list: back to a deferred read, one faster second pass, then scramble / throwaway by the internal clock.
//
// world.qb fields: idx, readIdx (progression index), readId, lookX / lookY (PUBLIC eyes: defenders may read them, so
//   staring a receiver down draws zone defenders), visionHalfAngle, dropDone, windup (> 0 = committed), pressure
//   (linePlay), pocketTime, targetIdx (PRIVATE), scramble, lastEval, mode, setX / setY, order, orderPos, cycle,
//   readTarget, presnap {..}, confirm {..}, felt { level, idx, eta, seen }, reads [per-read history for the UI],
//   mem / open (qbEval's vision memory and window hysteresis), committed, thrown.
//
// No omniscience: defenders are seen only through perception.observe (via qbEval's cone and memory). He never reads a
// defender's call or responsibility; he does know his own play (routes, protection count).
// Simplification (documented in DECISIONS.md): intentional grounding is modelled as a rule he obeys, not a penalty -
// inside the tackle box he may only throw the ball away toward an eligible receiver's area.

import { DT, FIELD, OFFENSE_COUNT } from '../core/constants.js';
import { rngNext } from '../core/rng.js';
import { setIntent, arriveIntent, stopIntent } from './kinematics.js';
import { observe, observeMemo, observeAt, observeFlags, reactionTicks, FLAG_ENGAGED, FLAG_DOWN, DEFAULT_FOV_HALF_ANGLE } from './perception.js';
import { LOOK_BACK_HALF_ANGLE, BACKFIELD_LOOK_DX } from './catch.js';
import { emit, endPlay } from './events.js';
import { throwBall } from './ball.js';
import { routeWaypoints, isReleased, qbRouteAlt } from './routeRunner.js';
import { evaluateTarget, evaluateAll, updateVision, windowThresholds, laneObstruction, EVAL_EVERY_TICKS, BREAK_MIN_TURN } from './qbEval.js';

/** Depth of the set point behind the line of scrimmage by drop type (yd). */
export const DROP_DEPTH = Object.freeze({ gun_quick: 6, gun_3: 7, gun_5: 8.5, uc_3: 4.5, uc_5: 7, uc_7: 9, pistol: 7 });
/** Internal clock (s after the snap): past it he gets rid of the ball or runs. Aggressive plans hold a little longer. */
export const CLOCK_BASE_SEC = 3.6;
/** After the clock has run out this long with no way out, he throws it away whatever the look (s). */
export const CLOCK_GRACE_SEC = 0.9;
/** A defender (not the widest on his side) at least this deep (yd past the line) is a deep safety. */
export const DEEP_SAFETY_DX = 9.5;
/** Post-snap confirmation happens between these times (s), earlier for a sharper QB. */
export const CONFIRM_MIN_SEC = 0.38;
export const CONFIRM_MAX_SEC = 0.62;
/** One later glance at the deep shell (s after the snap) catches a rotation his first look was too early for. */
export const CONFIRM_LATE_SEC = 1.0;
export const CONFIRM_LATE_AHEAD_SEC = 0.3;
/** "Middle of the field closed": a defender at least this deep (yd past the line) within this far of the ball's hash. */
export const MOF_DEPTH_YD = 11;
export const MOF_HALF_WIDTH_YD = 4.5;
/** Eye / head transition: fixed part (s) and seconds per radian of turn. */
export const EYE_FIXED_SEC = 0.06;
export const EYE_SEC_PER_RAD = 0.2;
/** Free rushers: he sees them inside this angle (rad) of his eyes; outside it he only FEELS them up close. */
export const RUSH_SEE_ANGLE = 1.3;
/** ... but only this far (rad) on his BLIND side: he stands side-on to throw (right-handed: his back is to his left),
 * so a rusher coming round that edge is out of his picture much sooner than one off his front shoulder. */
export const BLIND_SIDE_SEE_ANGLE = 0.85;
/** The blind side starts this far (rad) to the left of straight downfield: a rusher coming up the middle is in
 * front of him wherever his eyes are (inside RUSH_SEE_ANGLE of them). */
export const BLIND_SIDE_FIELD_ANGLE = 0.3;

// Does he SEE a defender `off` rad from his eyes (+ = to his left), who stands (dx, dy) from him in the field frame
// (+x downfield, +y to his left)?
function inSight(off, dx, dy) {
  if (off < -RUSH_SEE_ANGLE || off > RUSH_SEE_ANGLE) return false;
  if (off <= BLIND_SIDE_SEE_ANGLE) return true;
  return Math.atan2(dy, dx) <= BLIND_SIDE_FIELD_ANGLE;
}
/** Felt pressure ramps from 0 at this distance (yd) to 1 at the near distance. */
export const FEEL_FAR = 7;
export const FEEL_NEAR = 1.5;
/** A hot throw accepts this multiple of his normal interception-risk ceiling. */
export const HOT_RISK_MUL = 2;
/** With a rusher closer than this (s) he cannot run away from him any more: throw it away or cover up. */
export const ESCAPE_MIN_ETA_SEC = 0.55;
/** He gives up on the play (escape / outlet / throwaway) when the free rusher is, by his own feel, this much more than his release time away (s). */
export const BAIL_MARGIN_SEC = 0.12;
/** ... and he takes off, when there is somewhere to run, with this much margin (s). */
export const ESCAPE_MARGIN_SEC = 0.4;
/** He stays on his first read while its break is no further away than this (s); later reads get 0.5 s. */
export const FIRST_READ_PATIENCE_SEC = 1.8;
/** A blocked lane to a receiver whose break is further away than this (s) is not judged yet. */
export const LANE_DECISIVE_SEC = 0.9;
/** ...unless the defender in it is settled there: perceived speed below this (yd/s). */
export const LANE_SETTLED_SPEED = 2.5;
/** A scrambling quarterback re-reads his running lane this often (ticks). */
export const RUN_COMMIT_TICKS = 15;
/** Finding an outlet when the clock is up costs this long (s) before the throwing motion starts. */
export const OUTLET_LOOK_SEC = 0.15;
/** Half-width (yd) of the tackle box around the ball's lateral spot: outside it a throwaway is always legal. */
export const TACKLE_BOX_HALF = 4;

const OBS = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const OBS2 = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const EV = { reasons: [] };
const EV2 = { reasons: [] };
const TH = {};
const OPTS = { windup: -1, hurry: 0 };
const KEY = { idx: -1, x: 0, y: 0, vx: 0, vy: 0 };
const SPOT = { x: 0, y: 0, clear: 0 };
const SPEC = { targetIdx: -1, aimX: 0, aimY: 0, aimZ: 1.4, type: 'bullet', clearance: null };
const SPEC_CLEAR = { dist: 0, height: 0 };

const POS_WORD = { ILB: 'linebacker', OLB: 'linebacker', LB: 'linebacker', CB: 'cornerback', S: 'safety', NB: 'nickel back', DE: 'end', DT: 'tackle' };
const SHELL_WORD = ['zero-high', 'single-high', 'two-high', 'three-deep'];

// (+ 0: a small negative rounds to -0, which JSON writes as 0 - the recording must survive a round trip unchanged)
function r2(v) {
  return Math.round(v * 100) / 100 + 0;
}

function r1(v) {
  return Math.round(v * 10) / 10 + 0;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function num(v, d) {
  return typeof v === 'number' && v === v ? v : d;
}

function pct(v) {
  return `${Math.round(v * 100)}%`;
}

function planOf(world) {
  return world.play && world.play.offense && world.play.offense.qb ? world.play.offense.qb : null;
}

function progOf(world) {
  const plan = planOf(world);
  return plan && Array.isArray(plan.progression) ? plan.progression : [];
}

function entryTarget(world, k) {
  const e = progOf(world)[k];
  if (!e) return -1;
  const idx = world.byId[e.targetId];
  return idx !== undefined && idx < OFFENSE_COUNT && world.players[idx].eligible ? idx : -1;
}

function defLabel(pl) {
  return `${POS_WORD[pl.pos] || 'defender'} ${pl.id}`;
}

function routeLabel(world, idx, k) {
  const e = k >= 0 ? progOf(world)[k] : null;
  const p = world.players[idx];
  const name = (p.route && p.route.name) || (e && e.tag) || 'route';
  return String(name).replace(/_/g, ' ');
}

function recvLabel(world, idx, k) {
  return `${world.players[idx].id} (${routeLabel(world, idx, k)})`;
}

function sinceSnap(world) {
  return (world.tick - world.snapTick) * DT;
}

// Perceived defender, extrapolated to now. Writes KEY-like { x, y, vx, vy } into `o`.
function seeDefender(world, i, o) {
  observeMemo(world, world.qb.idx, i, OBS2);
  o.x = OBS2.x + OBS2.vx * OBS2.age;
  o.y = OBS2.y + OBS2.vy * OBS2.age;
  o.vx = OBS2.vx;
  o.vy = OBS2.vy;
  o.age = OBS2.age;
  return o;
}

// ---------------------------------------------------------------------------------------------------------------------
// Pre-snap read and post-snap confirmation (positions only)
// ---------------------------------------------------------------------------------------------------------------------

// The defensive picture from perceived positions. `ahead` (s) projects each defender along his perceived velocity
// (0 before the snap; after it, a safety coming down no longer counts as deep).
function readPicture(world, ahead, o) {
  const players = world.players;
  const losX = world.losX;
  const ballY = world.ballY;
  let wideL = -1;
  let wideR = -1;
  let wl = -Infinity;
  let wr = Infinity;
  for (let i = OFFENSE_COUNT; i < players.length; i++) {
    seeDefender(world, i, KEY);
    if (KEY.y > wl) {
      wl = KEY.y;
      wideL = i;
    }
    if (KEY.y < wr) {
      wr = KEY.y;
      wideR = i;
    }
  }
  let deep = 0;
  let deepId = null;
  let deepDx = 0;
  let deepSumY = 0;
  let box = 0;
  let threats = 0;
  for (let i = OFFENSE_COUNT; i < players.length; i++) {
    seeDefender(world, i, KEY);
    const dx = KEY.x - losX;
    const dy = KEY.y - ballY;
    const pdx = dx + KEY.vx * ahead;
    if (i !== wideL && i !== wideR && pdx >= DEEP_SAFETY_DX - (ahead > 0 ? 0.5 : 0) && (ahead === 0 || KEY.vx > -2.5)) {
      deep++;
      deepSumY += dy;
      if (deepId === null || dx > deepDx) {
        deepId = players[i].id;
        deepDx = dx;
      }
    }
    if (dx <= 6.5 && Math.abs(dy) <= 7) box++;
    if (dx <= 1.6 || (dx <= 3.2 && Math.abs(dy) <= 10)) threats++;
  }
  o.deep = deep;
  o.deepId = deepId;
  o.deepDx = deepDx;
  o.deepY = deep > 0 ? deepSumY / deep : 0;
  o.box = box;
  o.threats = threats;
  // Corners: the widest defender on each side against the widest eligible receiver there.
  let cushion = 0;
  let nc = 0;
  let lev = 'head-up';
  o.cushionL = -1;
  o.cushionR = -1;
  for (let s = 0; s < 2; s++) {
    const ci = s === 0 ? wideL : wideR;
    if (ci < 0) continue;
    seeDefender(world, ci, KEY);
    if (Math.abs(KEY.y - ballY) < 8) continue; // nobody split out on that side
    const c = KEY.x - losX;
    if (s === 0) o.cushionL = c;
    else o.cushionR = c;
    cushion += c;
    nc++;
    let ry = NaN;
    for (let k = 0; k < world.eligible.length; k++) {
      const r = players[world.eligible[k]];
      if ((s === 0 && r.y > ballY && !(r.y <= ry)) || (s === 1 && r.y < ballY && !(r.y >= ry))) ry = r.y;
    }
    if (ry === ry) {
      const off = Math.abs(KEY.y - ballY) - Math.abs(ry - ballY);
      lev = off > 0.7 ? 'outside' : off < -0.7 ? 'inside' : lev;
    }
  }
  o.cushion = nc > 0 ? cushion / nc : 7;
  o.leverage = lev;
  return o;
}

function guessCoverage(deep, cushion, swap) {
  if (deep <= 0) return 'Cover 0';
  if (deep === 1) return (cushion <= 3.5) !== swap ? 'Cover 1' : 'Cover 3';
  if (deep === 2) return (cushion <= 5.5) !== swap ? 'Cover 2' : 'Cover 4';
  return 'Cover 4';
}

function protectorCount(world) {
  let n = 0;
  for (let i = 0; i < OFFENSE_COUNT; i++) {
    const p = world.players[i];
    if (p.pos === 'OL' || p.role === 'block' || p.role === 'check_release') n++;
  }
  return n;
}

// Final point of a receiver's designed route relative to the ball (his own play: allowed knowledge).
function routeEnd(world, idx, o) {
  const wps = routeWaypoints(world, idx, qbRouteAlt(world, idx));
  const p = world.players[idx];
  if (wps && wps.length > 0) {
    o.x = wps[wps.length - 1].x - world.losX;
    o.y = wps[wps.length - 1].y - world.ballY;
  } else {
    o.x = p.x - world.losX;
    o.y = p.y - world.ballY;
  }
  return o;
}

// Is a pre-snap 'alert' worth a peek against this picture?
function alertFavourable(world, idx, pic) {
  routeEnd(world, idx, SPOT);
  const depth = SPOT.x;
  const wide = Math.abs(SPOT.y);
  const cush = SPOT.y > 0 ? (pic.cushionL >= 0 ? pic.cushionL : pic.cushion) : pic.cushionR >= 0 ? pic.cushionR : pic.cushion;
  if (depth >= 16) {
    if (pic.deep === 0) return true; // nobody deep
    if (pic.deep >= 2) return wide < 9; // middle of the field open: seam / post splits the safeties
    return wide >= 12 && cush <= 4.5; // single-high: only an outside one-on-one against a tight corner
  }
  return cush >= 6; // a quick alert needs an off corner
}

// How well a route fits the shell he believes in (coverage-dependent progression).
function coverageFit(world, idx, pic) {
  routeEnd(world, idx, SPOT);
  const depth = SPOT.x;
  const wide = Math.abs(SPOT.y);
  if (pic.deep === 0) return (depth < 9 ? 2 : 0) + (wide < 8 ? 1 : 0); // man, no help: quick and crossing
  if (pic.deep === 1) {
    if (depth > 18) {
      // verticals against one deep safety: the seams put him in a bind (he cannot cover both); an outside go is only
      // a throw against a tight corner with no cushion to give
      const cush = SPOT.y > 0 ? (pic.cushionL >= 0 ? pic.cushionL : pic.cushion) : pic.cushionR >= 0 ? pic.cushionR : pic.cushion;
      return wide < 11 ? 3 : cush <= 4.5 ? 2 : 0;
    }
    return (wide >= 11 ? 2 : 0) + (depth >= 9 && depth <= 18 ? 1 : 0); // attack outside the post safety
  }
  return (wide < 9 ? 2 : 0) + (depth >= 9 ? 1 : 0); // two-high: the middle is open
}

function buildOrder(world) {
  const q = world.qb;
  const plan = planOf(world);
  const prog = progOf(world);
  const pic = q.confirm || q.presnap;
  const mode = plan ? plan.progressionMode : 'pure';
  const order = q.order;
  order.length = 0;
  const reads = [];
  for (let k = 0; k < prog.length; k++) {
    if (entryTarget(world, k) < 0) continue;
    const kind = prog[k].kind;
    if (kind !== 'alert' && kind !== 'checkdown') reads.push(k);
  }
  if (pic && mode === 'half_field' && reads.length > 1) {
    const side = q.side || 0;
    reads.sort((a, b) => {
      const sa = (world.players[entryTarget(world, a)].y - world.ballY) * side > 0 ? 0 : 1;
      const sb = (world.players[entryTarget(world, b)].y - world.ballY) * side > 0 ? 0 : 1;
      return sa - sb || a - b;
    });
  } else if (pic && mode === 'coverage' && reads.length > 1) {
    const fit = {};
    for (let i = 0; i < reads.length; i++) fit[reads[i]] = coverageFit(world, entryTarget(world, reads[i]), pic);
    reads.sort((a, b) => fit[b] - fit[a] || a - b);
  }
  let ri = 0;
  for (let k = 0; k < prog.length; k++) {
    const idx = entryTarget(world, k);
    if (idx < 0) continue;
    const kind = prog[k].kind;
    if (kind === 'checkdown') continue;
    if (kind === 'alert') {
      if (pic && alertFavourable(world, idx, pic)) order.push(k);
    } else {
      order.push(reads[ri++]);
    }
  }
  for (let k = 0; k < prog.length; k++) if (prog[k].kind === 'checkdown' && entryTarget(world, k) >= 0) order.push(k);
  if (order.length === 0) for (let k = 0; k < prog.length; k++) if (entryTarget(world, k) >= 0) order.push(k);
}

// Half-field: the side with the better numbers (receivers minus perceived coverage defenders), ties to the softer corner.
function pickSide(world, pic) {
  let l = 0;
  let r = 0;
  for (let k = 0; k < world.eligible.length; k++) {
    const p = world.players[world.eligible[k]];
    if (p.y > world.ballY + 2) l++;
    else if (p.y < world.ballY - 2) r++;
  }
  for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
    seeDefender(world, i, KEY);
    if (KEY.x - world.losX < 1.6) continue;
    if (KEY.y > world.ballY + 2) l--;
    else if (KEY.y < world.ballY - 2) r--;
  }
  if (l !== r) return l > r ? 1 : -1;
  const cl = pic.cushionL >= 0 ? pic.cushionL : 0;
  const cr = pic.cushionR >= 0 ? pic.cushionR : 0;
  return cl >= cr ? 1 : -1;
}

function presnapRead(world) {
  const q = world.qb;
  const p = world.players[q.idx];
  const plan = planOf(world);
  const pic = readPicture(world, 0, {});
  const skill = clamp01(num(p.d.optionReadSkill, 0.5));
  // Seeded mental error: misjudging the corners' technique (the family inside the shell he sees).
  const prob = r2(0.3 * Math.pow(1 - skill, 1.5));
  const roll = r2(rngNext(world.rng));
  const misread = roll < prob;
  pic.guess = guessCoverage(pic.deep, pic.cushion, misread);
  pic.shell = SHELL_WORD[pic.deep > 3 ? 3 : pic.deep];
  pic.protectors = protectorCount(world);
  pic.hotAlert = pic.threats > pic.protectors;
  q.presnap = pic;
  q.hotAlert = pic.hotAlert;
  q.side = pickSide(world, pic);
  // Matchup worth knowing: a wide receiver with a linebacker or safety as the nearest defender.
  let matchup = '';
  for (let k = 0; k < world.eligible.length && !matchup; k++) {
    const r = world.players[world.eligible[k]];
    if (r.pos !== 'WR') continue;
    let best = -1;
    let bd = 64;
    for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
      seeDefender(world, i, KEY);
      const d2 = (KEY.x - r.x) * (KEY.x - r.x) + (KEY.y - r.y) * (KEY.y - r.y);
      if (d2 < bd) {
        bd = d2;
        best = i;
      }
    }
    if (best >= 0 && (POS_WORD[world.players[best].pos] === 'linebacker')) matchup = `${r.id} on ${defLabel(world.players[best])}`;
  }
  pic.matchup = matchup || null;
  buildOrder(world);
  // Alerts: say what he decided about them.
  const prog = progOf(world);
  let alertText = '';
  const alerts = [];
  for (let k = 0; k < prog.length; k++) {
    const idx = entryTarget(world, k);
    if (idx < 0 || prog[k].kind !== 'alert') continue;
    const on = q.order.indexOf(k) >= 0;
    alerts.push({ id: world.players[idx].id, on });
    alertText += `; alert ${routeLabel(world, idx, k)} to ${world.players[idx].id} ${on ? 'is ON' : 'is off'}`;
  }
  const corner = pic.cushion <= 2.5 ? 'pressed' : pic.cushion >= 6 ? 'off' : 'at medium depth';
  const mode = plan ? plan.progressionMode : 'pure';
  let extra = '';
  if (mode === 'half_field') extra = `; works the ${q.side > 0 ? 'left' : 'right'} half`;
  else if (mode === 'coverage' && q.order.length > 0) extra = `; starts with ${world.players[entryTarget(world, q.order[0])].id}`;
  emit(world, 'presnap_read', {
    actor: p,
    text: `Pre-snap: ${pic.shell} shell${pic.deepId ? ` (${pic.deepId} ${r1(pic.deepDx)} yd deep)` : ''}, corners ${corner} at ${r1(pic.cushion)} yd with ${pic.leverage} leverage, `
      + `${pic.box} in the box, ${pic.threats} rush threats vs ${pic.protectors} protectors${pic.hotAlert ? ' (hot alert)' : ''} -> expects ${pic.guess}`
      + `${matchup ? `; likes ${matchup}` : ''}${alertText}${extra}.`,
    data: {
      shell: pic.shell, deep: pic.deep, cushion: r2(pic.cushion), leverage: pic.leverage, box: pic.box, threats: pic.threats,
      protectors: pic.protectors, hotAlert: pic.hotAlert, guess: pic.guess, misread, prob, roll, readSkill: r2(skill), matchup: pic.matchup,
      alerts, mode, side: q.side > 0 ? 'L' : 'R', order: q.order.map((k) => prog[k].targetId),
    },
  });
}

// Is the deep middle of the field occupied (perceived, CONFIRM_LATE_AHEAD_SEC ahead)? Public geometry only.
function middleClosed(world) {
  const players = world.players;
  for (let i = OFFENSE_COUNT; i < players.length; i++) {
    seeDefender(world, i, KEY);
    const dx = KEY.x + KEY.vx * CONFIRM_LATE_AHEAD_SEC - world.losX;
    const dy = KEY.y + KEY.vy * CONFIRM_LATE_AHEAD_SEC - world.ballY;
    if (dx >= MOF_DEPTH_YD && Math.abs(dy) <= MOF_HALF_WIDTH_YD) return true;
  }
  return false;
}

// `late` = he has already confirmed a shell and now sees it rotate (the disguise held through his first look).
function postsnapConfirm(world, late) {
  const q = world.qb;
  const p = world.players[q.idx];
  const pre = q.confirm || q.presnap;
  const pic = readPicture(world, 0.8, {});
  if (late) {
    // Late glance: only the middle of the field is judged (is a deep defender between the hashes or not) - by now
    // underneath zone defenders have sunk and a head count of "deep" players would mean nothing.
    if (!pre) return;
    const closed = middleClosed(world);
    if (closed === (pre.deep === 1)) return;
    pic.deep = closed ? 1 : 2;
  }
  const skill = clamp01(num(p.d.optionReadSkill, 0.5));
  pic.shell = SHELL_WORD[pic.deep > 3 ? 3 : pic.deep];
  pic.guess = guessCoverage(pic.deep, pre ? pre.cushion : pic.cushion, false);
  pic.cushionL = pre ? pre.cushionL : pic.cushionL; // corner technique was judged before the snap
  pic.cushionR = pre ? pre.cushionR : pic.cushionR;
  pic.cushion = pre ? pre.cushion : pic.cushion;
  const changed = !!pre && pre.deep !== pic.deep;
  pic.changed = changed;
  // Fooled by the disguise: time to re-set his picture before he can process the next read.
  const delay = changed ? r2((0.12 + 0.4 * (1 - skill)) * (late ? 1.4 : 1)) : 0;
  pic.delay = delay;
  pic.late = !!late;
  q.confirm = pic;
  if (!late) q.confirms = 1;
  if (!late) q.safeties = pic.deep; // deep safeties counted at the first confirmation (the late glance only asks about the middle)
  if (changed) {
    q.delayUntilTick = world.tick + Math.round(delay / DT);
    const was = q.order.slice();
    q.side = pickSide(world, pic);
    const cur = q.orderPos >= 0 ? q.order[q.orderPos] : -1;
    buildOrder(world);
    // Keep working from the read he is on (if it survived), else start over on the new picture.
    const at = q.order.indexOf(cur);
    if (at >= 0) q.orderPos = at;
    else if (q.orderPos >= 0) {
      closeRead(world, 'reorder', null);
      q.orderPos = -1;
      q.readTarget = -1;
    }
    pic.reordered = was.join(',') !== q.order.join(',');
  }
  emit(world, 'postsnap_confirm', {
    actor: p,
    text: changed
      ? `${pre.shell.charAt(0).toUpperCase()}${pre.shell.slice(1)} shell rotates to ${pic.shell}: the look was a disguise, now reads ${pic.guess} (${delay}s to re-set).`
      : `Post-snap: ${pic.shell} shell confirmed (${pic.guess}).`,
    data: { shell: pic.shell, deep: pic.deep, was: pre ? pre.shell : null, changed, late: !!late, guess: pic.guess, delay, readSkill: r2(skill) },
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------------------------------------------------

/** Engine hook: drop point and decision state. */
export function init(world) {
  const q = world.qb;
  const p = world.players[q.idx];
  const plan = planOf(world);
  const depth = DROP_DEPTH[plan && plan.dropType] || DROP_DEPTH.gun_3;
  q.setX = Math.min(p.x, world.losX - depth);
  q.setY = p.y;
  q.mode = 'presnap';
  q.readTarget = -1; // idx of the receiver he is reading
  q.readId = null;
  q.order = []; // progression indices in the order he will work them
  q.orderPos = -1;
  q.cycle = 0;
  q.readStartTick = -1;
  q.readReadyTick = 0; // tick his eyes arrive on the read
  q.lastReadIdx = -1; // the receiver of the read before this one (a second look at the same man is cheap)
  q.glance = false; // the read he is on is a glance at his check-down with the clock nearly out (no read time)
  q.safeties = null; // deep safeties he counted at the first post-snap confirmation
  q.clearTick = -1; // tick the vertical clearing beat started on the read he is on
  q.clearProj = 0; // ... and the window he projected on the look before
  q.sawStem = false; // the read he is on was seen before its break during this look
  q.openTick = -9; // last decision tick the read he is on showed an open window
  q.winX = null; // catch point of his last evaluation of the read he is on (his eyes cover that window too)
  q.winY = null;
  q.postBreakTick = -1;
  q.keyIdx = -1; // defender he is keying (high-low / defender-key reads)
  q.keyPhase = 0; // 1 = eyes on the key defender, 0 = on the receiver
  q.pairK = -1; // high-low partner (progression index) of the current read
  q.fromX = q.lookX;
  q.fromY = q.lookY;
  q.eyeStartTick = 0;
  q.committed = false;
  q.thrown = false;
  q.throwaway = false;
  q.hot = false;
  q.windupTotal = 0;
  q.aborts = 0;
  q.presnap = null;
  q.confirm = null;
  q.confirms = 0;
  q.hotAlert = false;
  q.side = 1;
  q.delayUntilTick = 0;
  q.freeTick = 0;
  q.hotExtra = 0;
  q.freeSince = new Int32Array(world.players.length);
  q.freeSeen = new Int32Array(world.players.length).fill(-999);
  q.etaErr = new Float64Array(world.players.length);
  q.felt = { level: 0, idx: -1, eta: 99, seen: false, dx: 0, dy: 0 };
  q.reads = [];
  q.fallbackK = -1;
  q.fallbackScore = -9;
  q.winOpen = false;
  q.moveUntilTick = 0;
  q.moveCooldownTick = 0;
  q.scrambleTick = 0;
  q.runTick = 0;
  q.runX = 0;
  q.runY = 0;
  const aggr = plan ? num(plan.aggressiveness, 0.5) : 0.5;
  q.clock = CLOCK_BASE_SEC + 0.5 * (aggr - 0.5);
  if (!p.brain.lookAt || typeof p.brain.lookAt !== 'object') p.brain.lookAt = { x: q.lookX, y: q.lookY };
}

// ---------------------------------------------------------------------------------------------------------------------
// Eyes
// ---------------------------------------------------------------------------------------------------------------------

function lookToward(world, tx, ty) {
  const q = world.qb;
  const tick = world.tick;
  if (tick >= q.readReadyTick) {
    q.lookX = tx;
    q.lookY = ty;
  } else {
    const span = q.readReadyTick - q.eyeStartTick;
    const a = span > 0 ? (tick - q.eyeStartTick) / span : 1;
    q.lookX = q.fromX + (tx - q.fromX) * a;
    q.lookY = q.fromY + (ty - q.fromY) * a;
  }
}

// Start moving his eyes to (tx, ty): the transition takes EYE_FIXED_SEC + EYE_SEC_PER_RAD x the angle.
/** Share of the read time already banked when the 'next' read is the receiver his eyes are on. */
const SAME_READ_CREDIT = 0.6;

function startEyeMove(world, tx, ty, clockMul) {
  const q = world.qb;
  const p = world.players[q.idx];
  const a0 = Math.atan2(q.lookY - p.y, q.lookX - p.x);
  const a1 = Math.atan2(ty - p.y, tx - p.x);
  let d = a1 - a0;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  if (d < 0) d = -d;
  const sec = (EYE_FIXED_SEC + EYE_SEC_PER_RAD * d) * clockMul;
  q.fromX = q.lookX;
  q.fromY = q.lookY;
  q.eyeStartTick = world.tick;
  q.readReadyTick = world.tick + Math.max(1, Math.round(sec / DT));
  return sec;
}

// ---------------------------------------------------------------------------------------------------------------------
// Pressure: what he sees and feels
// ---------------------------------------------------------------------------------------------------------------------

// Is one of his protectors standing between this rusher and him? (His own protection: he knows who blocks.)
function blockerInPath(world, p, ri, rx, ry, dist, width) {
  const ux = (p.x - rx) / dist;
  const uy = (p.y - ry) / dist;
  // the picture one reaction time ago (rusher and protector on the same clock): was a protector squared up on him?
  const k = reactionTicks(p);
  observeAt(world, ri, k, BLK_R);
  const d0 = Math.sqrt((p.x - BLK_R.x) * (p.x - BLK_R.x) + (p.y - BLK_R.y) * (p.y - BLK_R.y)) || 1;
  const u0x = (p.x - BLK_R.x) / d0;
  const u0y = (p.y - BLK_R.y) / d0;
  for (let i = 0; i < OFFENSE_COUNT; i++) {
    const b = world.players[i];
    if (i === p.idx || b.state === 'down') continue;
    if (b.pos !== 'OL' && b.role !== 'block' && !(b.role === 'check_release' && !isReleased(b))) continue;
    // busy with somebody (as he saw it one reaction time ago)
    if (observeFlags(world, p.idx, i) & FLAG_ENGAGED) continue;
    // a protector within arm's reach on the quarterback's side of him (the tackle riding an edge rusher up the arc)
    observeAt(world, i, k, BLK_B);
    const bx = BLK_B.x - BLK_R.x;
    const by = BLK_B.y - BLK_R.y;
    const bd2 = bx * bx + by * by;
    if (bx * u0x + by * u0y > 0.4 && bd2 < 3.24) return true;
    // Further off, a protector standing in the rusher's path counts only while there is still room for him to get
    // his hands on him (nobody has by COVER_MIN_DIST: nobody will), and one protector takes one rusher: the
    // back in front of him does not cover both blitzers coming through the same gap.
    if (dist < COVER_MIN_DIST) continue;
    const along = (b.x - rx) * ux + (b.y - ry) * uy;
    if (along < 0.2 || along > dist - 0.4) continue;
    const off = Math.abs(-(b.x - rx) * uy + (b.y - ry) * ux);
    if (off < width && !nearerLooseRusher(world, p, ri, BLK_B.x, BLK_B.y, bd2, k)) return true;
  }
  return false;
}
/** Inside this distance (yd) of the quarterback a loose rusher is covered only by a protector within arm's reach. */
export const COVER_MIN_DIST = 3.2;

// Is another loose rusher in the backfield nearer to the protector at (bx, by) than rusher `ri` is? (Same delayed
// picture as blockerInPath: positions `k` ticks ago, locked-up / down body language as the quarterback saw it.)
function nearerLooseRusher(world, p, ri, bx, by, d2, k) {
  const players = world.players;
  for (let j = OFFENSE_COUNT; j < players.length; j++) {
    if (j === ri) continue;
    if (observeFlags(world, p.idx, j) & (FLAG_ENGAGED | FLAG_DOWN)) continue;
    observeAt(world, j, k, BLK_O);
    if (BLK_O.x > world.losX + 1 || BLK_O.vx > -1) continue; // not in the backfield and coming
    const dx = BLK_O.x - bx;
    const dy = BLK_O.y - by;
    if (dx * dx + dy * dy < d2 - 0.25) return true;
  }
  return false;
}
const BLK_O = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const BLK_R = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const BLK_B = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };

// Generic numbers he uses for "how bad is that": he does not know a rusher's ratings, only what he looks like.
const FEEL_ENG_NEAR = 1.5; // a locked-up rusher walked back this close is in his lap ...
const FEEL_ENG_FAR = 3.6; // ... and one this far is not felt at all
const FEEL_ENG_MAX = 0.55;
const FEEL_TIME_NEAR = 0.25;
const FEEL_TIME_FAR = 1.15;
const FEEL_DIST_NEAR = 1.5;
const FEEL_DIST_FAR = 6;
const FEEL_COVERED_SHARE = 0.12; // a loose rusher with a protector still in front of him
const FEEL_GENERIC_CLOSE = 5.6; // yd/s he assumes a loose rusher is at least coming at
/** A rusher he lost track of for less than this keeps his recognition clock (ticks). */
const FREE_MEMORY_TICKS = 15;
/** Relative error (sigma) of his time-to-contact judgment on a free rusher: base + gain x (1 - pocket sense). */
export const ETA_ERR_BASE = 0.1;
export const ETA_ERR_GAIN = 0.25;
/** A rusher he cannot see is felt only inside 1.2 + this x pocket sense yd (blind side). */
export const BLIND_FEEL_BASE = 1.0;
export const BLIND_FEEL_GAIN = 2.5;

/**
 * Phase 5: pocket awareness is the BIAS of his time-to-contact judgement, not only its spread. A rusher who has just
 * come off a block is accelerating, and what the quarterback sees of him is a reaction time old, so "distance over
 * the closing speed I see" runs long (measured 0.13 s long over the last 0.4 s before a sack). How much of the burst
 * he expects is his pocket sense:
 *   - the closing speed he assumes a loose rusher is AT LEAST coming at rises from ETA_FLOOR_MIN (sense 0: he takes
 *     the slow first steps at face value) to ETA_FLOOR at sense ETA_SENSE_FULL_FLOOR (the old fixed 4.5 yd/s);
 *   - above that sense he blends toward the full kinematic expectation (burstEta): the rusher has gone on
 *     accelerating at ETA_GENERIC_ACCEL since the picture he has of him and will do so up to ETA_GENERIC_TOP.
 * Generic numbers - he does not know the rusher's ratings. The neutral point sits at the stock quarterback's
 * MEDIAN (sense 0.91 before per-play variance): the full expectation for everybody took the calibration sack rate
 * from 4.1 to 2.6% (50 seeds). (Phase 5 final, correcting this comment: he does NOT simply "keep the old rule" -
 * per-play variance puts his sense at 0.883 / 0.918 / 0.957 at the 5th / 50th / 95th percentile, the Phase 5
 * verifier's measurement over 200 seeds, so the burst expectation is partly on for about half of his snaps.)
 * Pocket Awareness 25 / 60 / 92 / 99 on 3,360 paired snaps: sacks 5.8 / 5.7 / 4.6 / 3.2%.
 */
export const ETA_ANTICIPATES_BURST = true;
export const ETA_FLOOR = 4.5;
export const ETA_FLOOR_MIN = 2;
export const ETA_SENSE_FULL_FLOOR = 0.92;
export const ETA_GENERIC_ACCEL = 8;
export const ETA_GENERIC_TOP = 7.5;
export function burstEta(dist, closing, age) {
  const a = ETA_GENERIC_ACCEL;
  const top = closing > ETA_GENERIC_TOP ? closing : ETA_GENERIC_TOP;
  let v0 = (closing > 0 ? closing : 0) + a * age;
  let d = dist - 1;
  if (v0 > top) v0 = top;
  else d -= 0.5 * a * age * age; // ... and is that much nearer than the picture says
  if (d <= 0) return 0;
  const t1 = (top - v0) / a;
  const d1 = v0 * t1 + 0.5 * a * t1 * t1;
  if (d1 >= d) return (-v0 + Math.sqrt(v0 * v0 + 2 * a * d)) / a;
  return t1 + (d - d1) / top;
}

// What he sees and feels of the rush. Everything here is his own reaction-delayed observation (position, velocity
// and the "locked up with a blocker / on the ground" body language through perception.observeFlags): he has no
// access to linePlay's ground-truth pocket number, to a rusher's ratings or to who is about to shed.
function feelPressure(world) {
  const q = world.qb;
  const p = world.players[q.idx];
  const players = world.players;
  const sense = clamp01(num(p.d.pocketSense, 0.5));
  const look = Math.atan2(q.lookY - p.y, q.lookX - p.x);
  const feelRange = BLIND_FEEL_BASE + BLIND_FEEL_GAIN * sense;
  let level = 0;
  let idx = -1;
  let eta = 99;
  let seen = false;
  let tdx = 0;
  let tdy = 0;
  let keep = 1;
  for (let i = OFFENSE_COUNT; i < players.length; i++) {
    const flags = observeFlags(world, q.idx, i);
    if (flags & FLAG_DOWN) continue;
    seeDefender(world, i, KEY);
    const dx = KEY.x - p.x;
    const dy = KEY.y - p.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist > 9 || (KEY.x > world.losX + 0.5 && dist > 5)) continue;
    let off = Math.atan2(dy, dx) - look;
    while (off > Math.PI) off -= 2 * Math.PI;
    while (off < -Math.PI) off += 2 * Math.PI;
    const visible = inSight(off, dx, dy);
    if (!visible && dist > feelRange) continue; // blind side: he does not know yet
    const dull = visible ? 1 : 0.6 + 0.4 * sense;
    if (flags & FLAG_ENGAGED) {
      // locked up with a blocker: no immediate threat, but a pocket pushed into his lap is felt
      // ... which means the rusher has been walked back off the line (under center everybody starts 2 yd away)
      const back = clamp01((world.losX - KEY.x + 0.5) / 1.5);
      const th = FEEL_ENG_MAX * clamp01((FEEL_ENG_FAR - dist) / (FEEL_ENG_FAR - FEEL_ENG_NEAR)) * dull * back;
      keep *= 1 - th;
      continue;
    }
    const closing = dist > 1e-6 ? -(KEY.vx * dx + KEY.vy * dy) / dist : 0;
    if (closing < 1 && dist > 1.5) continue; // not coming (a defender standing at the line, a dropper, a spy)
    const run = Math.max(0, dist - 1) / Math.max(closing, FEEL_GENERIC_CLOSE);
    const tTh = (FEEL_TIME_FAR - run) / (FEEL_TIME_FAR - FEEL_TIME_NEAR);
    const dTh = (FEEL_DIST_FAR - dist) / (FEEL_DIST_FAR - FEEL_DIST_NEAR);
    let th = clamp01(tTh > dTh ? tTh : dTh) * dull;
    // somebody is there to pick him up (his own protection: he knows who blocks); inside 2.5 yd only a body
    // squarely between them counts
    if (blockerInPath(world, p, i, KEY.x, KEY.y, dist, dist > 2.5 ? 1.4 : 0.9)) {
      keep *= 1 - th * FEEL_COVERED_SHARE;
      continue;
    }
    keep *= 1 - th;
    if (world.tick - q.freeSeen[i] > FREE_MEMORY_TICKS) {
      // First sight of this rusher coming free: his recognition clock starts, and so does his (imperfect) feel for
      // how long he has. The misjudgment is one draw per rusher, sized by pocket awareness (ARCHITECTURE 0.2a).
      q.freeSince[i] = world.tick;
      q.etaErr[i] = (rngNext(world.rng) + rngNext(world.rng) - 1) * 2.45 * (ETA_ERR_BASE + ETA_ERR_GAIN * (1 - sense));
    }
    q.freeSeen[i] = world.tick;
    let lv = clamp01((FEEL_FAR - dist) / (FEEL_FAR - FEEL_NEAR));
    lv *= dull;
    let e;
    if (ETA_ANTICIPATES_BURST) {
      const w = sense / ETA_SENSE_FULL_FLOOR;
      e = Math.max(0, dist - 1) / Math.max(closing, w < 1 ? ETA_FLOOR_MIN + (ETA_FLOOR - ETA_FLOOR_MIN) * w : ETA_FLOOR);
      if (w > 1) e += ((sense - ETA_SENSE_FULL_FLOOR) / (1 - ETA_SENSE_FULL_FLOOR)) * (burstEta(dist, closing, KEY.age) - e);
    } else {
      e = Math.max(0, dist - 1) / Math.max(closing, ETA_FLOOR);
    }
    e *= 1 + q.etaErr[i];
    if (e < 0) e = 0;
    if (lv > level) level = lv;
    if (e < eta) {
      eta = e;
      idx = i;
      seen = visible;
      tdx = dx;
      tdy = dy;
    }
  }
  // The general state of the pocket as he perceives it, dulled by a poor feel for it.
  const pocket = (1 - keep) * (0.35 + 0.5 * sense);
  if (pocket > level) level = pocket;
  const f = q.felt;
  q.freeTick = idx >= 0 ? q.freeSince[idx] : world.tick;
  f.level = level;
  f.idx = idx;
  f.eta = eta;
  f.seen = seen;
  f.dx = tdx;
  f.dy = tdy;
}

// Smallest distance from (x, y) to a perceived, free defender (projected `ahead` s), ignoring index `skip`.
function clearanceAt(world, x, y, ahead, skip) {
  let best = 99;
  for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
    if (i === skip) continue;
    const flags = observeFlags(world, world.qb.idx, i);
    if (flags & FLAG_DOWN) continue;
    seeDefender(world, i, KEY);
    const dx = KEY.x + KEY.vx * ahead - x;
    const dy = KEY.y + KEY.vy * ahead - y;
    let d = Math.sqrt(dx * dx + dy * dy);
    if (flags & FLAG_ENGAGED) d += 1.2; // a blocked rusher is half a threat
    if (d < best) best = d;
  }
  return best;
}

// Step up / slide / retreat inside the pocket. One decision per ~0.5 s; the move is ~2 yd.
function managePocket(world) {
  const q = world.qb;
  const p = world.players[q.idx];
  const f = q.felt;
  if (world.tick < q.moveCooldownTick || f.idx < 0) return;
  const sense = clamp01(num(p.d.pocketSense, 0.5));
  if (f.level < 0.3 + 0.35 * (1 - sense)) return;
  const d = Math.sqrt(f.dx * f.dx + f.dy * f.dy) || 1;
  const tx = f.dx / d;
  const ty = f.dy / d;
  const rusher = world.players[f.idx];
  let move = '';
  let mx = p.x;
  let my = p.y;
  const away = ty >= 0 ? -1 : 1;
  if (Math.abs(ty) > 0.55 || tx < 0) {
    // Edge / back-side pressure: climb the pocket if the interior is clean, else slide away from it.
    const ux = Math.min(world.losX - 2, p.x + 2.2);
    const up = clearanceAt(world, ux, p.y + away * 0.4, 0.3, f.idx);
    if (ux > p.x + 0.8 && up >= 2.4) {
      move = 'step_up';
      mx = ux;
      my = p.y + away * 0.4;
    } else if (clearanceAt(world, p.x, p.y + away * 2.2, 0.3, f.idx) >= 2.2) {
      move = 'slide';
      my = p.y + away * 2.2;
    }
  } else {
    // Interior pressure: slide to the cleaner side, else give ground.
    const cl = clearanceAt(world, p.x, p.y + 2.3, 0.3, f.idx);
    const cr = clearanceAt(world, p.x, p.y - 2.3, 0.3, f.idx);
    if (Math.max(cl, cr) >= 2.4) {
      move = 'slide';
      my = p.y + (cl >= cr ? 2.3 : -2.3);
    } else if (clearanceAt(world, p.x - 2, p.y, 0.3, f.idx) >= 2) {
      move = 'retreat';
      mx = p.x - 2;
    }
  }
  if (!move) return;
  q.setX = mx;
  q.setY = my;
  q.moveUntilTick = world.tick + 36;
  q.moveCooldownTick = world.tick + 30;
  const dirWord = my > p.y + 0.5 ? 'left' : my < p.y - 0.5 ? 'right' : '';
  emit(world, 'step_up', {
    actor: p,
    target: rusher,
    text: move === 'step_up' ? `${p.id} steps up in the pocket away from ${defLabel(rusher)} (${r1(d)} yd away).`
      : move === 'slide' ? `${p.id} slides ${dirWord} away from ${defLabel(rusher)} (${r1(d)} yd away).`
        : `${p.id} gives ground from ${defLabel(rusher)} (${r1(d)} yd away).`,
    data: { move, rusher: rusher.id, rdx: r2(f.dx), rdy: r2(f.dy), dist: r2(d), felt: r2(f.level), eta: r2(f.eta), seen: f.seen, pocketSense: r2(sense), toX: r2(mx), toY: r2(my) },
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------------------------------

// A blocked lane decides a read when the throw is (nearly) on - after the break, or within LANE_DECISIVE_SEC of it -
// or when the defender is SETTLED in it (perceived speed under LANE_SETTLED_SPEED: he lives there). Earlier than
// that the "lane" runs to a spot the receiver reaches seconds from now, and a defender running through it is only
// in transit.
function laneDecisive(e) {
  return !!e.laneBlocked && (!e.preBreak || e.anticipationAllowed || e.breakIn <= LANE_DECISIVE_SEC || e.laneBlockerSpeed < LANE_SETTLED_SPEED);
}

function evalData(world, e) {
  return {
    lanePending: !!e.laneBlocked && !laneDecisive(e),
    target: world.players[e.receiverIdx].id, throwType: e.throwType, dist: r2(e.dist), flightTime: r2(e.flightTime),
    sep: r2(e.sep), projSep: r2(e.projSep), laneBlocked: laneDecisive(e), laneBlockerId: e.laneBlockerId,
    intRisk: r2(e.intRisk), deflectRisk: r2(e.deflectRisk), compProb: r2(e.compProb), expYards: r2(e.expYards),
    sticks: r2(e.sticks), toSticks: r2(e.toSticks), score: r2(e.score), windowScore: r2(e.windowScore),
    catchX: r2(e.catchX), catchY: r2(e.catchY), sigma: r2(e.sigma), pressure: r2(e.pressure), leverage: e.leverage,
    closingSpeed: r2(e.closingSpeed), anticipation: !!e.anticipation, breakIn: r2(e.breakIn), reasons: e.reasons.slice(),
    // SUBSYSTEMS names kept for the diagnostics panel
    separation: r2(e.sep), arrivalMargin: r2(e.projSep), completionProb: r2(e.compProb), interceptionProb: r2(e.intRisk),
  };
}

function clockMulOf(q) {
  return 1 - 0.45 * clamp01(q.felt.level);
}

function hurryOf(q) {
  const l = q.felt.level;
  return l > 0.25 ? clamp01((l - 0.25) / 0.6) : 0;
}

// The defender a keyed read is thrown off: a named defender, else the free perceived defender nearest (ax, ay).
function findKey(world, entry, ax, ay) {
  if (entry && typeof entry.keyDefender === 'string' && entry.keyDefender !== 'auto') {
    const i = world.byId[entry.keyDefender];
    if (i !== undefined && i >= OFFENSE_COUNT) return i;
  }
  let best = -1;
  let bd = 144;
  for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
    if (observeFlags(world, world.qb.idx, i) & (FLAG_DOWN | FLAG_ENGAGED)) continue;
    seeDefender(world, i, KEY);
    if (KEY.x < world.losX + 1.5) continue; // not a rusher
    const d2 = (KEY.x - ax) * (KEY.x - ax) + (KEY.y - ay) * (KEY.y - ay);
    if (d2 < bd) {
      bd = d2;
      best = i;
    }
  }
  return best;
}

// Is a defender at (x, y) stretched by the pair? He stands within HIGH_LOW_CONFLICT_YD of the line between the two
// catch points (so he can sink under the one or drive on the other) and is not over the top of the high one.
function inConflict(x, y, hi, lo) {
  if (x > hi.catchX + HIGH_LOW_OVER_TOP_YD) return false;
  const sx = hi.catchX - lo.catchX;
  const sy = hi.catchY - lo.catchY;
  const l2 = sx * sx + sy * sy;
  let t = l2 > 1e-6 ? ((x - lo.catchX) * sx + (y - lo.catchY) * sy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = lo.catchX + sx * t - x;
  const dy = lo.catchY + sy * t - y;
  if (dx * dx + dy * dy > HIGH_LOW_CONFLICT_YD * HIGH_LOW_CONFLICT_YD) return false;
  // ... and one of the two balls is within his range: in the middle of two catch points 40 yd apart he plays neither
  const dh2 = (x - hi.catchX) * (x - hi.catchX) + (y - hi.catchY) * (y - hi.catchY);
  const dl2 = (x - lo.catchX) * (x - lo.catchX) + (y - lo.catchY) * (y - lo.catchY);
  return (dh2 < dl2 ? dh2 : dl2) <= HIGH_LOW_RANGE_YD * HIGH_LOW_RANGE_YD;
}

function closeRead(world, outcome, e) {
  const q = world.qb;
  const h = q.reads.length > 0 ? q.reads[q.reads.length - 1] : null;
  if (!h || h.end !== null) return;
  h.end = r2(sinceSnap(world));
  h.dwell = r2(h.end - h.start);
  h.outcome = outcome;
  if (e) {
    h.compProb = r2(e.compProb);
    h.intRisk = r2(e.intRisk);
    h.sep = r2(e.sep);
    h.projSep = r2(e.projSep);
    h.score = r2(e.score);
    h.laneBlocked = !!e.laneBlocked;
    h.throwType = e.throwType;
    h.reasons = e.reasons.slice();
  }
}

// Put his eyes on progression entry `pos` of the order (pos may be q.order.length -> nothing left).
function startRead(world, pos, why) {
  const q = world.qb;
  const p = world.players[q.idx];
  const prog = progOf(world);
  const plan = planOf(world);
  q.orderPos = pos;
  const k = q.order[pos];
  const idx = entryTarget(world, k);
  const sameMan = q.lastReadIdx === idx; // his eyes never left this receiver (nothing else on the progression)
  q.lastReadIdx = idx;
  q.readTarget = idx;
  q.readIdx = k;
  q.readId = world.players[idx].id;
  q.readStartTick = world.tick;
  q.glance = false;
  q.clearTick = -1;
  q.sawStem = false;
  q.openTick = -9;
  q.winX = null;
  q.winY = null;
  q.postBreakTick = -1;
  q.winOpen = false;
  q.keyIdx = -1;
  q.keyPhase = 0;
  q.pairK = -1;
  const entry = prog[k];
  const mode = plan ? plan.progressionMode : 'pure';
  const r = world.players[idx];
  observe(world, q.idx, idx, OBS);
  let tx = OBS.x;
  let ty = OBS.y;
  let keyText = '';
  if (entry.kind !== 'alert' && entry.kind !== 'checkdown' && entry.keyDefender && (mode === 'defender_key' || mode === 'high_low')) {
    let ax = OBS.x;
    let ay = OBS.y;
    if (mode === 'high_low') {
      // The partner is the next read in the order: the two stretch one defender high and low.
      const nk = pos + 1 < q.order.length ? q.order[pos + 1] : -1;
      if (nk >= 0 && prog[nk].kind !== 'checkdown' && prog[nk].kind !== 'alert') {
        q.pairK = nk;
        const o2 = world.players[entryTarget(world, nk)];
        routeEnd(world, idx, SPOT);
        const ex = SPOT.x + world.losX;
        const ey = SPOT.y + world.ballY;
        routeEnd(world, o2.idx, SPOT);
        ax = (ex + SPOT.x + world.losX) / 2;
        ay = (ey + SPOT.y + world.ballY) / 2;
      }
    } else {
      routeEnd(world, idx, SPOT);
      ax = SPOT.x + world.losX;
      ay = SPOT.y + world.ballY;
    }
    q.keyIdx = findKey(world, entry, ax, ay);
    if (q.keyIdx < 0) q.pairK = -1;
    if (q.keyIdx >= 0) {
      q.keyPhase = 1;
      seeDefender(world, q.keyIdx, KEY);
      tx = KEY.x;
      ty = KEY.y;
      keyText = mode === 'high_low' && q.pairK >= 0
        ? `, high-low with ${world.players[entryTarget(world, q.pairK)].id} on ${defLabel(world.players[q.keyIdx])}`
        : `, keying ${defLabel(world.players[q.keyIdx])}`;
    }
  }
  const eye = startEyeMove(world, tx, ty, clockMulOf(q));
  // Coming back to the man he was already looking at is a second look, not a new read: most of the picture is
  // already processed (SAME_READ_CREDIT of the read time), so a quarterback with one route to throw is not a full
  // read late on the window he was waiting for.
  if (sameMan && q.keyPhase === 0) q.readReadyTick = world.tick - Math.round((SAME_READ_CREDIT * p.d.readTime * clockMulOf(q)) / DT);
  world.stats.readSequence.push(r.id);
  q.reads.push({ id: r.id, k, kind: entry.kind, route: routeLabel(world, idx, k), start: r2(sinceSnap(world)), end: null, dwell: 0, outcome: null, key: q.keyIdx >= 0 ? world.players[q.keyIdx].id : null });
  const n = q.reads.length;
  emit(world, 'read_start', {
    actor: p,
    target: r,
    text: `${why || (n === 1 ? `${p.id} opens on` : `${p.id}'s eyes go to`)} ${recvLabel(world, idx, k)}${entry.kind === 'alert' ? ' - alert peek' : entry.kind === 'checkdown' ? ' - checkdown' : ''}${keyText}.`,
    data: { readIdx: k, kind: entry.kind, order: pos, cycle: q.cycle, eyeTime: r2(eye), readTime: r2(p.d.readTime * clockMulOf(q)), key: q.keyIdx >= 0 ? world.players[q.keyIdx].id : null, felt: r2(q.felt.level) },
  });
}

/** A defender is "sitting on" a break point only inside this distance (yd) of it and below this speed (yd/s). */
export const SITTING_YD = 3;
export const SITTING_SPEED = 3;

function rejectText(world, e, k) {
  const players = world.players;
  const who = recvLabel(world, e.receiverIdx, k);
  const rs = e.reasons;
  const has = (c) => rs.indexOf(c) >= 0;
  const arr = e.arrivalDefenderIdx >= 0 ? players[e.arrivalDefenderIdx] : null;
  const near = e.nearestDefenderIdx >= 0 ? players[e.nearestDefenderIdx] : arr;
  if (has('not_released')) return `${who} is still in protection`;
  if (has('lane_blocked') && e.laneDefenderIdx >= 0 && laneDecisive(e)) {
    const b = players[e.laneDefenderIdx];
    // worded from what the defender is DOING as the quarterback sees him (in the backfield and coming = a rusher),
    // not from his position label: a zone-blitz end who dropped into the hook is a coverage player
    const qp = players[world.qb.idx];
    seeDefender(world, e.laneDefenderIdx, KEY);
    // (a man on the offence's side of the line is in the rush whether he is running free or stood up by a blocker;
    // a blocked one has no velocity toward the passer, which used to get him described as having "dropped off")
    const backfield = KEY.x < world.losX + 0.5;
    const tiedUp = (observeFlags(world, qp.idx, e.laneDefenderIdx) & FLAG_ENGAGED) !== 0;
    const coming = KEY.x < world.losX + 1 && KEY.vx * (qp.x - KEY.x) + KEY.vy * (qp.y - KEY.y) > 0;
    if (tiedUp && (backfield || coming)) return `Rusher ${b.id}, tied up with a blocker, gets a hand into the throwing lane to ${who}`;
    if (coming || backfield) return `Rusher ${b.id} is in the throwing lane to ${who} with his hands up`;
    const under = KEY.x < e.catchX - 3 ? 'Underneath ' : '';
    const label = defLabel(b);
    const dropped = b.pos === 'DE' || b.pos === 'DT' ? ' has dropped off the line and' : '';
    const off = typeof e.laneClearance === 'number' && e.laneClearance < 50 ? `, projected ${r1(e.laneClearance)} yd off the ball's path when it comes by` : '';
    return `${under}${under ? label : label.charAt(0).toUpperCase() + label.slice(1)}${dropped} occupies the throwing lane to ${who}${off} (${r1(e.sep)} yd of separation is not enough)`;
  }
  if (has('pre_break')) {
    // Worded from what he sees NOW plus what he projects: "sitting on the break point" only for a defender who is
    // within SITTING_YD of it and nearly still; anybody further away "can get there" (with his present distance).
    let sitting = '';
    if (arr && e.projSep < e.needSep) {
      seeDefender(world, e.arrivalDefenderIdx, KEY);
      const away = Math.hypot(KEY.x - e.catchX, KEY.y - e.catchY);
      const slow = KEY.vx * KEY.vx + KEY.vy * KEY.vy < SITTING_SPEED * SITTING_SPEED;
      sitting = away <= SITTING_YD && slow
        ? ` and ${defLabel(arr)} is sitting on the break point (${r1(away)} yd from it now, ${r1(e.projSep)} yd projected at arrival)`
        : ` and ${defLabel(arr)}, ${r1(away)} yd from the break point now, can get there before the ball (projected ${r1(e.projSep)} yd of window at arrival)`;
    }
    return `${who} has not broken yet (${r1(Math.max(0, e.breakIn))}s to the break)${sitting}`;
  }
  if (has('closing_defender') && arr) return `${defLabel(arr)} is driving on ${who} at ${r1(e.closingSpeed)} yd/s: ${r1(e.projSep)} yd of window at arrival`;
  if ((has('tight_coverage') || has('covered_now')) && (arr || near)) {
    const d = arr || near;
    const lev = e.leverage && e.leverage !== 'none' ? `${e.leverage === 'under' ? 'underneath' : e.leverage === 'over' ? 'over-the-top' : e.leverage} leverage` : 'coverage';
    return `${who} is covered by ${defLabel(d)}'s ${lev} (${r1(e.sep)} yd now, ${r1(e.projSep)} yd at arrival)`;
  }
  if (has('int_risk')) return `Throw to ${who} is too dangerous (interception risk ${pct(e.intRisk)})`;
  if (has('out_of_range')) return `${who} is out of range (${r1(e.dist)} yd)`;
  if (has('low_completion')) return `${who} is a low-percentage throw (${pct(e.compProb)} to complete, ${r1(e.dist)} yd)`;
  return `${who} is not there (window ${pct(e.windowScore)})`;
}

// Leave the current read: log why, move on (or decide what to do when nothing is left).
function leaveRead(world, e, outcome, textOverride) {
  const q = world.qb;
  const p = world.players[q.idx];
  const prog = progOf(world);
  const k = q.order[q.orderPos];
  closeRead(world, outcome, e);
  // What is next?
  let nextPos = q.orderPos + 1;
  if (q.pairK >= 0 && nextPos < q.order.length && q.order[nextPos] === q.pairK && outcome !== 'defer') nextPos++; // the pair was decided together
  let nextWhy = '';
  let tail;
  let shortOnTime = false; // nothing fits any more but the check-down
  // (phase 5) He knows his own clock. Every further look costs him an eye movement and a read; when the reads left
  // on the progression no longer fit in front of the clock, the ones in the middle are dropped so that he still
  // gets to his check-down with time to throw it - "one, two, check it down", not four full reads after a primary
  // that took until its break. Nothing is skipped while the remaining reads fit.
  if (CLOCK_AWARE_PROGRESSION && outcome !== 'defer' && nextPos < q.order.length) {
    const left = q.clock - sinceSnap(world) - p.d.releaseTime;
    const per = p.d.readTime * clockMulOf(q) + LOOK_COST_SEC;
    let fit = Math.floor(left / per);
    if (fit < 1) fit = 1;
    if (q.order.length - nextPos > fit) {
      let cd = -1;
      for (let j = q.order.length - 1; j >= nextPos; j--) {
        if (prog[q.order[j]].kind === 'checkdown') {
          cd = j;
          break;
        }
      }
      if (cd >= 0 && cd - (fit - 1) > nextPos) {
        nextPos = cd - (fit - 1);
        nextWhy = `Short on time, ${p.id} comes down to`;
        shortOnTime = !!QUICK_OUTLET && nextPos === cd;
      }
    }
  }
  if (nextPos < q.order.length) {
    const nk = q.order[nextPos];
    tail = `${p.id} progresses to the ${routeLabel(world, entryTarget(world, nk), nk)} (${prog[nk].targetId})`;
  } else if (q.fallbackK >= 0) {
    tail = `${p.id} comes back to ${prog[q.fallbackK].targetId}`;
  } else if (q.cycle < 1 && sinceSnap(world) + 0.6 < q.clock) {
    tail = `${p.id} resets to the top of the progression`;
  } else {
    tail = `${p.id} is out of reads`;
  }
  const lane = e && laneDecisive(e) && e.laneDefenderIdx >= 0;
  const text = `${textOverride || rejectText(world, e, k)}; ${tail}.`;
  const data = e ? evalData(world, e) : {};
  data.readIdx = k;
  data.dwell = q.reads.length > 0 ? q.reads[q.reads.length - 1].dwell : 0;
  data.outcome = outcome;
  q.lastEval = data;
  emit(world, lane && outcome !== 'defer' ? 'lane_blocked' : outcome === 'defer' ? 'read_progress' : 'read_reject', {
    actor: p,
    target: e ? world.players[e.receiverIdx] : undefined,
    text,
    data,
  });
  if (nextPos < q.order.length) {
    // (out of time for anything but his outlet: he knows where it is and gets it out with a glance - the same
    // OUTLET_LOOK_SEC throw he makes when the progression has run out - instead of a full read of the check-down)
    if (shortOnTime && QUICK_OUTLET === 'throw') {
      q.readTarget = -1;
      q.orderPos = nextPos;
      if (tryOutlet(world, 1)) return;
    }
    startRead(world, nextPos, nextWhy);
    // (his eyes still have to get there - startRead's eye movement - but he does not study the check-down: the
    // throw goes as soon as he sees the window, workRead's `need` is waived for this look)
    if (shortOnTime && QUICK_OUTLET === 'glance') q.glance = true;
  } else if (q.fallbackK >= 0) {
    const pos = q.order.indexOf(q.fallbackK);
    q.fallbackK = -1;
    q.cycle = 2; // nothing more to defer for
    startRead(world, pos >= 0 ? pos : 0, `${p.id} comes back to`);
  } else if (q.cycle < 1 && sinceSnap(world) + 0.6 < q.clock) {
    q.cycle = 1;
    q.readTarget = -1;
    if (tryOutlet(world, 1)) return;
    let pos = 0;
    while (pos < q.order.length - 1 && prog[q.order[pos]].kind === 'alert') pos++;
    startRead(world, pos, `${p.id} resets to`);
  } else {
    q.readTarget = -1;
    q.orderPos = q.order.length;
  }
}

function commit(world, e, how) {
  const q = world.qb;
  const p = world.players[q.idx];
  const r = world.players[e.receiverIdx];
  const k = q.readIdx;
  const data = evalData(world, e);
  let windup = p.d.releaseTime;
  if (how === 'hot') windup = windup * 0.88 + num(q.hotExtra, 0); // no hitch, just get it out (after his eyes get there)
  else if (q.scramble) windup *= 0.92;
  data.windup = r2(windup);
  data.windupTicks = Math.max(1, Math.ceil(windup / DT - 1e-6));
  data.how = how;
  data.set = !!q.dropDone;
  data.felt = r2(q.felt.level);
  q.lastEval = data;
  q.targetIdx = e.receiverIdx;
  q.committed = true;
  q.throwaway = false;
  q.hot = how === 'hot';
  q.windup = data.windupTicks * DT;
  q.windupTotal = q.windup;
  q.commitBlocked = !!e.laneBlocked;
  q.mode = 'windup';
  p.state = 'qb_windup';
  world.stats.estCompletionProb = data.compProb;
  world.stats.estInterceptionProb = data.intRisk;
  closeRead(world, how === 'hot' ? 'hot' : 'throw', e);
  const who = recvLabel(world, e.receiverIdx, k);
  const type = e.throwType.replace('_', ' ');
  if (e.anticipation && e.preBreak) {
    emit(world, 'anticipation', {
      actor: p,
      target: r,
      text: `${p.id} throws ${r.id} open: the ball will leave ${r1(Math.max(0, e.breakIn))}s before his break, to a ${r1(e.projSep)} yd window at the anticipated catch point.`,
      data: { breakIn: r2(e.breakIn), lead: r2(e.anticipationLead), projSep: r2(e.projSep), catchX: r2(e.catchX), catchY: r2(e.catchY) },
    });
  }
  let text;
  if (how === 'hot') {
    const rusher = q.felt.idx >= 0 ? world.players[q.felt.idx] : null;
    text = `Free rusher${rusher ? ` ${rusher.id}` : ''} ${q.felt.eta.toFixed(1)}s away: ${p.id} throws hot to ${who} - ${type}, ${r1(e.dist)} yd, ${pct(e.compProb)} to complete.`;
  } else {
    text = `${p.id} commits to ${who}: ${r1(e.sep)} yd of separation, ${r1(e.projSep)} yd at arrival, ${type} ${r1(e.dist)} yd, `
      + `${pct(e.compProb)} to complete, ${pct(e.intRisk)} interception risk${how === 'forced' ? ' (clock is up: takes what is there)' : how === 'outlet' ? ' (nothing on the progression: finds the outlet)' : ''}${e.reasons.indexOf('touch_over_lane') >= 0 && e.laneBlockerId ? `, over ${e.laneBlockerId}` : ''}.`;
  }
  emit(world, 'throw_commit', { actor: p, target: r, text, data });
}

/** A throwaway travels at most this far (yd): beyond it he has no flat, safe ball out of bounds. */
/** He only throws it away when, by his own feel, the rusher is at least this share of his release time away (else he eats it). */
export const THROWAWAY_TIME_FRAC = 1.05;
/** Phase 5 final: an outlet throw is also pulled down when its window has closed during the motion and his completion estimate has dropped this much since the commit. */
export const PUMP_ON_COLLAPSE = true;
export const PUMP_COMP_DROP = 0.2;
/** Early in the motion he pulls the ball down when his own interception estimate has grown past this multiple of what he accepts. */
export const PUMP_RISK_MUL = 2;
/** Extra time on every read for a quarterback who reads coverage poorly: x (1 + this x (1 - optionReadSkill)^1.5). */
export const SLOW_READER_DWELL = 0.8;
/** ... while at least this share of the throwing motion is still to come (after that the arm is coming through). */
export const PUMP_LATEST_FRAC = 0.35;
/** ... both at a 0.55 reader (d.optionReadSkill); per unit of skill above that he can hold it this much later in the motion ... */
export const PUMP_LATEST_SKILL = 0.5;
/** ... and reacts at a multiple this much lower. */
export const PUMP_RISK_SKILL = 1.0;
/** As the ball comes out he wastes it when his estimate is past this absolute risk AND past (pump multiple + RELEASE_BAIL_EXTRA) x what he accepts. */
export const RELEASE_BAIL_MIN = 0.4;
export const RELEASE_BAIL_EXTRA = 1.6;
export const THROWAWAY_MAX_DIST = 27;
/** How far out of bounds he aims (yd). */
export const THROWAWAY_OUT_YD = 2.5;
const TA = { x: 0, y: 0, z: 0, ground: false, nearIdx: -1 };

// Smallest distance from (x, y) to any defender as he perceives them now.
function defenderClearance(world, x, y) {
  let best = 99;
  for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
    if (observeFlags(world, world.qb.idx, i) & FLAG_DOWN) continue;
    seeDefender(world, i, KEY);
    const dx = KEY.x + KEY.vx * 0.5 - x;
    const dy = KEY.y + KEY.vy * 0.5 - y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < best) best = d;
  }
  return best;
}

// Is there a legal place to get rid of the ball, and where? (Intentional grounding: from inside the tackle box the
// ball has to land near an eligible receiver; outside it, it only has to reach the line of scrimmage.)
// Pure geometry from his own position and what he perceives. Fills out {x, y, z, ground, nearIdx}; false = no legal
// throwaway (he has to run or cover the ball).
const TA_LANE = { blocked: false };
const TA_FLIGHT = { time: 0, z1: 0, windup: 0 };
// Would a driven ball to (x, y) pass through hands he can see (his own lane model, his own perception)?
function throwLaneBlocked(world, p, x, y, z1) {
  const d = Math.sqrt((x - p.x) * (x - p.x) + (y - p.y) * (y - p.y));
  TA_FLIGHT.time = d / (0.9 * (p.d.throwVelMax > 1 ? p.d.throwVelMax : 26));
  TA_FLIGHT.z1 = z1;
  TA_FLIGHT.windup = p.d.releaseTime;
  laneObstruction(world, p.x, p.y, x, y, TA_FLIGHT, TA_LANE);
  return TA_LANE.blocked === true;
}

function planThrowaway(world, out) {
  const q = world.qb;
  const p = world.players[q.idx];
  const outside = Math.abs(p.y - world.ballY) > TACKLE_BOX_HALF;
  const sideY = p.y < FIELD.WIDTH / 2 ? -THROWAWAY_OUT_YD : FIELD.WIDTH + THROWAWAY_OUT_YD;
  out.ground = false;
  out.nearIdx = -1;
  // nearest receiver out in a route (his own play: he knows who is out)
  let near = -1;
  let nd = THROWAWAY_MAX_DIST;
  for (let k = 0; k < world.eligible.length; k++) {
    const r = world.players[world.eligible[k]];
    if (r.state === 'down' || r.engagedWith >= 0 || r.state === 'protect' || r.state === 'block' || !isReleased(r)) continue;
    const d = Math.sqrt((r.x - p.x) * (r.x - p.x) + (r.y - p.y) * (r.y - p.y));
    if (d < nd && d > 3) {
      nd = d;
      near = r.idx;
    }
  }
  if (!outside && near < 0) return false; // grounding: nobody in the area
  // Option 1: out of bounds on his own side, past the line, where no defender he sees can get under it.
  let bestC = -1;
  let bx = 0;
  const x0 = Math.max(world.losX + 2, p.x + 4);
  for (let j = 0; j < 4; j++) {
    const x = x0 + j * 4;
    if (x > FIELD.LENGTH - 2) break;
    const d = Math.sqrt((x - p.x) * (x - p.x) + (sideY - p.y) * (sideY - p.y));
    if (d > THROWAWAY_MAX_DIST) break;
    // inside the box the ball has to go out near the receiver
    if (!outside && Math.abs(world.players[near].x - x) > 8) continue;
    if (!outside && Math.abs(world.players[near].y - sideY) > 10) continue;
    let c = defenderClearance(world, x, sideY < 0 ? 0 : FIELD.WIDTH);
    // not through a rusher's hands: a lane he sees blocked is the last choice
    if (throwLaneBlocked(world, p, x, sideY, 1.6)) c = c > 1 ? 0.01 * c : 0;
    if (c > bestC) {
      bestC = c;
      bx = x;
    }
  }
  if (bestC >= 0) {
    out.x = bx;
    out.y = sideY;
    out.z = 1.6;
    return true;
  }
  if (near < 0) return false; // outside the box but the boundary is out of range and nobody is out
  // Option 2: into the ground short of the receiver, or past him if a defender sits underneath.
  const r = world.players[near];
  const ux = (r.x - p.x) / nd;
  const uy = (r.y - p.y) / nd;
  const sx = r.x - ux * 3.5;
  const sy = r.y - uy * 3.5;
  const lx = r.x + ux * 4.5;
  const ly = r.y + uy * 4.5;
  const cs = defenderClearance(world, sx, sy);
  const cl = lx > 1 && lx < FIELD.LENGTH - 1 && ly > 1 && ly < FIELD.WIDTH - 1 ? defenderClearance(world, lx, ly) : -1;
  if ((cs >= 2.5 || cs >= cl) && !(cl >= 0 && throwLaneBlocked(world, p, sx, sy, 0.05) && !throwLaneBlocked(world, p, lx, ly, 0.05))) {
    out.x = sx;
    out.y = sy;
  } else {
    out.x = lx;
    out.y = ly;
  }
  out.z = 0.05;
  out.ground = true;
  out.nearIdx = near;
  return true;
}

function commitThrowaway(world, why) {
  const q = world.qb;
  const p = world.players[q.idx];
  if (!planThrowaway(world, TA)) return false;
  closeRead(world, 'throwaway', null);
  q.targetIdx = -1;
  q.committed = true;
  q.throwaway = true;
  q.hot = false;
  const ticks = Math.max(1, Math.ceil((p.d.releaseTime * 0.85) / DT - 1e-6));
  q.windup = ticks * DT;
  q.windupTotal = q.windup;
  q.mode = 'windup';
  p.state = 'qb_windup';
  emit(world, 'throw_commit', {
    actor: p,
    text: `${p.id} decides to throw it away: ${why}.`,
    data: { how: 'throwaway', windup: r2(q.windup), windupTicks: ticks, felt: r2(q.felt.level), eta: r2(q.felt.eta), outsidePocket: Math.abs(p.y - world.ballY) > TACKLE_BOX_HALF, t: r2(sinceSnap(world)) },
  });
  return true;
}

function release(world) {
  const q = world.qb;
  const p = world.players[q.idx];
  if (q.throwaway || q.targetIdx < 0) {
    // Where the ball goes is decided from what he sees at the release (planThrowaway): out of bounds past the line
    // on his own side when that is in range, else into the ground near a receiver. Flat and driven either way.
    if (!planThrowaway(world, TA)) {
      // the picture changed under him (his outlet went down): the nearest boundary, whatever the flag says
      TA.x = Math.max(world.losX + 2, p.x + 8);
      TA.y = p.y < FIELD.WIDTH / 2 ? -THROWAWAY_OUT_YD : FIELD.WIDTH + THROWAWAY_OUT_YD;
      TA.z = 1.5;
      TA.ground = false;
      TA.nearIdx = -1;
    }
    throwBall(world, { targetIdx: -1, aimX: TA.x, aimY: TA.y, aimZ: TA.z, type: 'bullet', throwaway: true, ground: TA.ground, nearIdx: TA.nearIdx });
  } else {
    OPTS.windup = 0;
    OPTS.hurry = 0;
    const e = evaluateTarget(world, q.targetIdx, EV, OPTS);
    world.stats.estCompletionProb = r2(e.compProb);
    world.stats.estInterceptionProb = r2(e.intRisk);
    const data = evalData(world, e);
    data.how = q.lastEval && q.lastEval.how;
    data.atRelease = true;
    q.lastEval = data;
    if (q.reads.length > 0) q.reads[q.reads.length - 1].atRelease = { compProb: data.compProb, intRisk: data.intRisk, projSep: data.projSep, throwType: data.throwType };
    // Too late to pull it down, not too late to waste it: when the picture he sees as the ball comes out says the
    // throw has gone bad (his own estimate past RELEASE_BAIL_MIN and past the multiple of what he accepts that
    // makes him pump earlier in the motion, + RELEASE_BAIL_EXTRA), he puts it in the dirt / out of play instead of
    // delivering it. How sharply he sees that is the same processing skill as the pump.
    const proc = clamp01(num(p.d.optionReadSkill, 0.5));
    const bailAt = Math.max(RELEASE_BAIL_MIN, (PUMP_RISK_MUL + PUMP_RISK_SKILL * (0.55 - proc) + RELEASE_BAIL_EXTRA) * e.maxInt);
    if (e.intRisk > bailAt && planThrowaway(world, TA)) {
      emit(world, 'window_closed', {
        actor: p,
        target: world.players[e.receiverIdx],
        text: `${p.id} will not deliver it: the throw to ${recvLabel(world, e.receiverIdx, q.readIdx)} has gone bad as his arm comes through (he now puts the interception risk at ${Math.round(e.intRisk * 100)}%) - he wastes the ball.`,
        data,
      });
      q.throwaway = true;
      world.stats.estCompletionProb = 0;
      world.stats.estInterceptionProb = 0;
      throwBall(world, { targetIdx: -1, aimX: TA.x, aimY: TA.y, aimZ: TA.z, type: 'bullet', throwaway: true, ground: TA.ground, nearIdx: TA.nearIdx });
      q.windup = 0;
      q.committed = false;
      q.thrown = true;
      q.mode = 'done';
      p.state = 'qb_set';
      return;
    }
    // The aim point (catch point + placement), type and clearance are his; the execution ERROR is ball.js's
    // (derived sigmas x pressure x platform, which it measures from his own motion at the release).
    SPEC.targetIdx = q.targetIdx;
    SPEC.aimX = e.aimX;
    SPEC.aimY = e.aimY;
    SPEC.aimZ = e.aimZ;
    SPEC.type = e.throwType;
    if (e.clearDist > 0) {
      SPEC_CLEAR.dist = e.clearDist;
      SPEC_CLEAR.height = e.clearHeight;
      SPEC.clearance = SPEC_CLEAR;
    } else {
      SPEC.clearance = null;
    }
    throwBall(world, SPEC);
  }
  q.windup = 0;
  q.committed = false;
  q.thrown = true;
  q.mode = 'done';
  p.state = 'qb_set';
}

// Can he start the throwing motion from this platform? (Set feet, or the drop ends inside the motion.)
function feetReady(world) {
  const q = world.qb;
  if (q.dropDone || q.scramble) return true;
  const p = world.players[q.idx];
  const dx = q.setX - p.x;
  const dy = q.setY - p.y;
  return Math.sqrt(dx * dx + dy * dy) / Math.max(2, p.speed) <= p.d.releaseTime * 0.6;
}

/**
 * Phase 5: a rub route is thrown OFF the mesh. A progression entry may name the receiver its route crosses
 * (`rubWith`, set by the concept - Mesh's two crossers name each other; the quarterback knows his own play). While
 * he sees a defender running WITH his crosser (within RUB_CARRY_DIST yd, faster than RUB_CARRY_SPEED, going the
 * same way: man coverage's tell) he does not start the throw until he has SEEN the two crossers pass each
 * other - the ball then goes to a man who is through the traffic, with his defender still in it. (Starting the arm
 * one release time earlier, so that the ball comes out as they pass, was measured too: the crosser himself is
 * bumped at the mesh after the ball is gone and it is led 1.8 yd in front of him - Cover 2 Man 25% complete.) Against a zone nobody runs with the crosser and he throws
 * the window as before. Before this he threw the first crosser 0.3-0.6 s before the mesh (the crossers pass at
 * 1.9 s; he still held the ball then on 27 / 18 / 3 of 100 seeds against Cover 1 / 2 Man / Cover 0).
 */
export const RUB_TIMING = true;
export const RUB_CARRY_DIST = 6;
export const RUB_CARRY_SPEED = 3;
export const RUB_CARRY_COS = 0.6;
const RUB_A = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const RUB_B = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const RUB_D = { x: 0, y: 0, vx: 0, vy: 0, age: 0 };
function rubPending(world, entry, idx) {
  const q = world.qb;
  const oi = world.byId ? world.byId[entry.rubWith] : undefined;
  if (oi === undefined || oi === idx || oi >= OFFENSE_COUNT) return false;
  const a = world.players[idx];
  const b = world.players[oi];
  if (!b.route || b.role === 'block') return false; // the partner is not running a route any more (an edited play)
  const side = a.homeY - b.homeY;
  if (side === 0) return false;
  observe(world, q.idx, idx, RUB_A);
  observe(world, q.idx, oi, RUB_B);
  const gap = RUB_A.y + RUB_A.vy * RUB_A.age - (RUB_B.y + RUB_B.vy * RUB_B.age);
  if (gap * side <= 0) return false; // he has seen them pass each other
  if (Math.abs(RUB_A.vy) < 1 || RUB_A.vy * side > 0) return false; // he is not running at the mesh (sat down, turned upfield)
  // is somebody carrying him?
  const sp = Math.sqrt(RUB_A.vx * RUB_A.vx + RUB_A.vy * RUB_A.vy);
  for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
    if (observeFlags(world, q.idx, i) & (FLAG_ENGAGED | FLAG_DOWN)) continue;
    seeDefender(world, i, RUB_D);
    const dx = RUB_D.x - (RUB_A.x + RUB_A.vx * RUB_A.age);
    const dy = RUB_D.y - (RUB_A.y + RUB_A.vy * RUB_A.age);
    if (dx * dx + dy * dy > RUB_CARRY_DIST * RUB_CARRY_DIST) continue;
    const ds = Math.sqrt(RUB_D.vx * RUB_D.vx + RUB_D.vy * RUB_D.vy);
    if (ds < RUB_CARRY_SPEED) continue;
    if (RUB_D.vx * RUB_A.vx + RUB_D.vy * RUB_A.vy > RUB_CARRY_COS * ds * sp) return true;
  }
  return false;
}

// Does this open read fall short of the sticks on a money down while better things may still come?
function shouldDefer(world, e) {
  const q = world.qb;
  const sit = world.play && world.play.situation ? world.play.situation : null;
  const down = sit ? num(sit.down, 1) : 1;
  if (down < 3 || e.sticks >= 0.85 || q.cycle >= 2) return false;
  if (q.felt.level > 0.45 || sinceSnap(world) > q.clock - 0.7) return false;
  if (!STICKS_AWARE) return q.orderPos + 1 < q.order.length || q.cycle < 1;
  // (phase 5) ... and only for something that can still get there: a read later in the order whose route ends at or
  // past the marker (he knows his own routes). With nothing like that left, passing the open throw up only spends
  // the time the rush needs.
  return laterReadReachesSticks(world, q.orderPos + 1);
}

/** Phase 5: down-and-distance awareness in the progression (defer rule, outlet / hot ranking, clock-aware skipping). */
export const STICKS_AWARE = true;
/** A route "reaches the sticks" when its last point is within this (yd) of the marker or beyond it. */
export const STICKS_REACH_YD = 1;

function moneyDown(world) {
  const sit = world.play && world.play.situation ? world.play.situation : null;
  return STICKS_AWARE && (sit ? num(sit.down, 1) : 1) >= 3;
}

// Does the route of progression entry k end at / past the first-down marker?
function entryReachesSticks(world, k) {
  const idx = entryTarget(world, k);
  if (idx < 0) return false;
  routeEnd(world, idx, SPOT);
  return SPOT.x + world.losX >= num(world.firstDownX, world.losX + 10) - STICKS_REACH_YD;
}

// Is there a real read at or after order position `from` whose route reaches the sticks?
function laterReadReachesSticks(world, from) {
  const q = world.qb;
  const prog = progOf(world);
  for (let j = from; j < q.order.length; j++) {
    const k = q.order[j];
    if (prog[k].kind === 'read' && entryReachesSticks(world, k)) return true;
  }
  return false;
}

/** With the clock running down he drops reads from the middle of the progression so the check-down still fits. */
export const CLOCK_AWARE_PROGRESSION = true;
/** With time for nothing but the check-down: 'glance' = his eyes travel there and he throws on sight (no read time); 'throw' = the tryOutlet throw at once; false = a full read. */
export const QUICK_OUTLET = 'throw';
/** Seconds one more look costs on top of his read time (eyes across the field, shoulders). */
export const LOOK_COST_SEC = 0.12;
/** A window must be open on two consecutive looks (2 ticks apart) before he commits; anticipation throws are exempt. */
export const CONFIRM_WINDOW = true;
/** Phase 5: the first real read of the play is held through its break and for a beat after it (see workRead). */
export const HOLD_FIRST_READ = true;
/** Seconds after his plant a receiver needs to be back up to speed: how long the passer watches a break develop. */
export const POST_BREAK_BEAT_SEC = 0.5;
/** Most time (s) he spends on that read up to its break (the beat after it comes on top). */
export const HOLD_MAX_DWELL_SEC = 2.3;
/** He stops holding once he feels this much pressure, or with less than this (s) left on his internal clock. */
export const HOLD_MAX_FELT = 0.35;
export const HOLD_CLOCK_RESERVE_SEC = 0.6;
/**
 * When he reads his primary through its break: on 3rd / 4th down, and on 1st / 2nd down when the plan's
 * aggressiveness (blended with the situation, qbEval.windowThresholds) is at or above this. A default plan (0.5)
 * on an early down keeps the earlier rule - leave a primary whose on-time picture is covered - because holding on
 * every snap was measured to cost more than it gains while the shallow cross and the check-down stay as open as
 * they are (notes/phase5-qb.md).
 */
export const HOLD_AGGR = 0.6;

function holdsPrimary(world) {
  if (moneyDown(world)) return true;
  windowThresholds(world, TH);
  return TH.aggr >= HOLD_AGGR;
}
/** A route "keeps climbing" when its last leg gains more than this share of its length in depth (0.35 = about 20 degrees upfield). */
export const CLIMB_MIN_FRAC = 0.35;

// The first real read of the play (an alert peek before it does not count).
function isFirstRead(q) {
  return q.reads.length <= 1 || (q.reads.length === 2 && q.reads[0].kind === 'alert');
}

// Is the defender he projects at the catch point SITTING on it right now (within SITTING_YD, slower than
// SITTING_SPEED, as he perceives him) with no window projected? That is something he can see, not a forecast.
function sittingOnSpot(world, e) {
  if (e.arrivalDefenderIdx < 0 || e.projSep >= e.needSep) return false;
  seeDefender(world, e.arrivalDefenderIdx, KEY);
  const dx = KEY.x - e.catchX;
  const dy = KEY.y - e.catchY;
  return dx * dx + dy * dy <= SITTING_YD * SITTING_YD && KEY.vx * KEY.vx + KEY.vy * KEY.vy < SITTING_SPEED * SITTING_SPEED;
}

/** Phase 5: a vertical route running past an underneath defender is watched for up to this long (s) after he would have left it. */
export const VERTICAL_CLEAR_BEAT = true;
export const VERTICAL_CLEAR_SEC = 0.4;
/** ... and only while his projected window grows by at least this (yd) from one look to the next. */
export const VERTICAL_CLEAR_GROW_YD = 0.05;
/** ... "vertical": downfield at more than this (yd/s); "pulling away": this much (yd/s) faster downfield than the defender. */
export const VERTICAL_MIN_SPEED = 6;
export const PASSING_REL_SPEED = 3.5;

// Is this receiver running vertically on his route, with the defender nearest him underneath (on the passer's side)
// and being left behind? Everything from what the passer perceives of the two players right now.
function passingUnderneath(world, e, idx) {
  if (!e.onRoute || e.nearestDefenderIdx < 0 || e.sep > 4) return false;
  observe(world, world.qb.idx, idx, OBS);
  if (OBS.vx < VERTICAL_MIN_SPEED || Math.abs(OBS.vy) > 0.6 * OBS.vx) return false;
  seeDefender(world, e.nearestDefenderIdx, KEY);
  return KEY.x < OBS.x + OBS.vx * OBS.age + 1 && OBS.vx - KEY.vx > PASSING_REL_SPEED;
}

// His own read of the shell: one deep safety (middle of the field closed)? Never the coverage call itself.
// (the count of deep SAFETIES from his first post-snap confirmation, else the pre-snap picture: the late glance that
// finds a linebacker running the deep middle - Tampa 2 - does not take the two safeties off the top of the route)
function middleReadClosed(q) {
  if (typeof q.safeties === 'number') return q.safeties === 1;
  return !!q.presnap && q.presnap.deep === 1;
}

// Does his receiver's route keep gaining depth on its last leg (corner, post, a vertical)? His own play: allowed knowledge.
function routeClimbsAfterBreak(world, idx) {
  const wps = routeWaypoints(world, idx, qbRouteAlt(world, idx));
  if (!wps || wps.length === 0) return false;
  const p = world.players[idx];
  const b = wps[wps.length - 1];
  const ax = wps.length > 1 ? wps[wps.length - 2].x : num(p.homeX, p.x);
  const ay = wps.length > 1 ? wps[wps.length - 2].y : num(p.homeY, p.y);
  const dx = b.x - ax;
  const dy = b.y - ay;
  const len = Math.sqrt(dx * dx + dy * dy);
  return len > 0.5 && dx / len > CLIMB_MIN_FRAC;
}

function workRead(world) {
  const q = world.qb;
  const p = world.players[q.idx];
  const prog = progOf(world);
  const plan = planOf(world);
  const idx = q.readTarget;
  const k = q.order[q.orderPos];
  const entry = prog[k];
  if (!entry) {
    // His eyes are on a man who is not the read the progression is at (a hot or outlet throw he pulled back down
    // after the progression had run out): nothing to work - update() restarts him from the top.
    q.readTarget = -1;
    return;
  }
  const cm = clockMulOf(q);
  // Eyes.
  if (q.keyPhase === 1 && q.keyIdx >= 0) {
    seeDefender(world, q.keyIdx, KEY);
    lookToward(world, KEY.x, KEY.y);
  } else {
    observe(world, q.idx, idx, OBS);
    lookToward(world, OBS.x + OBS.vx * OBS.age, OBS.y + OBS.vy * OBS.age);
  }
  if (world.tick < q.readReadyTick || world.tick < q.delayUntilTick) return;
  if (((world.tick - q.readReadyTick) & 1) === 1) return; // decision interval: every other tick
  OPTS.windup = -1;
  OPTS.hurry = hurryOf(q);
  const e = evaluateTarget(world, idx, EV, OPTS);
  // where the ball would go: his eyes cover that window too from now on (qbEval.updateVision)
  // (only once he has watched this route break - see qbEval WINDOW_LOOK)
  q.winX = q.sawStem && !e.preBreak ? r2(e.catchX) : null;
  q.winY = q.sawStem && !e.preBreak ? r2(e.catchY) : null;
  const dwell = (world.tick - q.readReadyTick) * DT;
  const kindMul = entry.kind === 'alert' ? 0.6 : entry.kind === 'checkdown' ? 0.7 : 1;
  // (a quarterback who reads coverage poorly needs longer on each receiver before he trusts what he sees: the same
  // (1 - optionReadSkill)^1.5 that sizes his misjudgements stretches the look by up to SLOW_READER_DWELL)
  const slowRead = 1 - clamp01(num(p.d.optionReadSkill, 0.5));
  const need = q.glance ? 0 : p.d.readTime * kindMul * cm * (q.cycle >= 1 ? 0.7 : 1) * (1 + SLOW_READER_DWELL * slowRead * Math.sqrt(slowRead));
  if (!e.preBreak && q.postBreakTick < 0) q.postBreakTick = world.tick;
  if (e.preBreak) q.sawStem = true; // he has watched this route on its stem during this look (so he sees it break)

  // Window transitions on the read he is looking at.
  if (q.keyPhase === 0 && e.windowOpen !== q.winOpen) {
    q.winOpen = e.windowOpen;
    emit(world, e.windowOpen ? 'window_open' : 'window_closed', {
      actor: p,
      target: world.players[idx],
      text: e.windowOpen
        ? `Window opens for ${recvLabel(world, idx, k)}: ${r1(e.projSep)} yd at arrival, ${pct(e.compProb)} to complete.`
        : `Window closes on ${recvLabel(world, idx, k)}: ${rejectText(world, e, k)}.`,
      data: evalData(world, e),
    });
  }
  if (dwell + 1e-9 < need) return;

  // Keyed reads: the decision comes off the defender, then the eyes go to the receiver it leaves open.
  if (q.keyPhase === 1 && q.keyIdx >= 0) {
    const kd = world.players[q.keyIdx];
    seeDefender(world, q.keyIdx, KEY);
    const mode = plan ? plan.progressionMode : 'pure';
    if (mode === 'high_low' && q.pairK >= 0) {
      const oIdx = entryTarget(world, q.pairK);
      const e2 = evaluateTarget(world, oIdx, EV2, OPTS);
      // Which of the two is he leaving? Distance now, and where his feet are taking him.
      const hi = e.catchX >= e2.catchX ? e : e2;
      const lo = hi === e ? e2 : e;
      const dHi = Math.hypot(KEY.x + KEY.vx * 0.5 - hi.catchX, KEY.y + KEY.vy * 0.5 - hi.catchY);
      const dLo = Math.hypot(KEY.x + KEY.vx * 0.5 - lo.catchX, KEY.y + KEY.vy * 0.5 - lo.catchY);
      let sinks = dHi < dLo;
      let rule = 'distance';
      // (phase 5 final) A key has to be IN CONFLICT to be read: a defender standing between the two catch points,
      // who can sink under the one or drive on the other (inConflict). The 'auto' key is picked from the two route
      // ends; on crossers (Drive) that put his eyes on the free safety 23 yd from both catch points, and that
      // safety's drift then "squatted on the short route" and sent the ball to a dig that was not open (Drive v
      // Cover 2 Man: sacks 3.7 -> 30%). With the key out of the picture nobody is sitting on the short route: the
      // low throw is the read, taken at the usual moment.
      const dHiNow = Math.hypot(KEY.x - hi.catchX, KEY.y - hi.catchY);
      const dLoNow = Math.hypot(KEY.x - lo.catchX, KEY.y - lo.catchY);
      if (HIGH_LOW_NEEDS_CONFLICT && !inConflict(KEY.x, KEY.y, hi, lo)) {
        sinks = true;
        rule = 'no_conflict';
      } else if (HIGH_LOW_BY_FEET) {
        // (phase 5) The read is the defender's FEET, not a ruler: which of the two is he going to? Once he is seen
        // moving (HIGH_LOW_DECLARED_SPEED) the answer is the catch point he is closing on faster. A defender who has
        // not declared yet (still reading, flat-footed) is watched for up to HIGH_LOW_HOLD_SEC more; only then does
        // the distance decide. Before this the distance alone decided, at one fixed moment: a linebacker 0.2 s late
        // into his drop read as "squatting", and so did any key once the passer's own anticipation moved the high
        // route's imagined catch point (Drive: sacks 5 -> 39 of 280 from Anticipation 25 -> 99).
        // (phase 5 final: the two closing speeds have to differ by more than he can tell apart - what he sees of a
        // defender's velocity carries noise - or the key has not declared either.)
        const ksp = Math.sqrt(KEY.vx * KEY.vx + KEY.vy * KEY.vy);
        const hx = hi.catchX - KEY.x;
        const hy = hi.catchY - KEY.y;
        const lx = lo.catchX - KEY.x;
        const ly = lo.catchY - KEY.y;
        const hl = Math.sqrt(hx * hx + hy * hy) || 1;
        const ll = Math.sqrt(lx * lx + ly * ly) || 1;
        const cHi = (KEY.vx * hx + KEY.vy * hy) / hl;
        const cLo = (KEY.vx * lx + KEY.vy * ly) / ll;
        if (ksp > HIGH_LOW_DECLARED_SPEED && Math.abs(cHi - cLo) > HIGH_LOW_CLOSING_MARGIN) {
          sinks = cHi > cLo;
          rule = 'feet';
        } else if (dwell < need + HIGH_LOW_HOLD_SEC) {
          return;
        }
      }
      const pick = sinks ? lo : hi;
      emit(world, 'read_progress', {
        actor: p,
        target: world.players[pick.receiverIdx],
        text: rule === 'no_conflict'
          ? `High-low on ${defLabel(kd)}: he is out of it (${r1(dHiNow)} yd from the high, ${r1(dLoNow)} yd from the low - not between the two routes), so nobody is sitting on the short route -> ${p.id} takes ${world.players[pick.receiverIdx].id} low.`
          : `High-low on ${defLabel(kd)}: he ${sinks ? 'sinks under the deeper route' : 'squats on the short route'} (${rule === 'feet' ? 'his feet are taking him to the ' + (sinks ? 'high' : 'low') + ' route; ' : 'he has not declared, so by where he stands: '}${r1(dHi)} yd from the high, ${r1(dLo)} yd from the low) -> ${p.id} takes ${world.players[pick.receiverIdx].id} ${sinks ? 'low' : 'high'}.`,
        data: { key: kd.id, sinks, rule, nowHigh: r2(dHiNow), nowLow: r2(dLoNow), distHigh: r2(dHi), distLow: r2(dLo), high: world.players[hi.receiverIdx].id, low: world.players[lo.receiverIdx].id, pick: world.players[pick.receiverIdx].id },
      });
      if (pick !== e) {
        // His eyes go to the partner: it becomes the read (the first of the pair is done).
        closeRead(world, 'key', e);
        const pos = q.order.indexOf(q.pairK);
        q.order.splice(q.orderPos, 1); // drop the read the key defender took away
        startRead(world, pos > q.orderPos ? pos - 1 : pos, `${p.id} comes down to`);
        q.keyPhase = 0;
        q.keyIdx = -1;
        q.pairK = -1;
        return;
      }
      // Taking this one: the partner is dead.
      const pos = q.order.indexOf(q.pairK);
      if (pos >= 0) q.order.splice(pos, 1);
      q.pairK = -1;
    } else {
      const dx = e.catchX - KEY.x;
      const dy = e.catchY - KEY.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const closing = (KEY.vx * dx + KEY.vy * dy) / d;
      if (closing > 1.5 || d < 3) {
        leaveRead(world, e, 'key', `Key defender ${defLabel(kd)} ${d < 3 ? `sits on ${recvLabel(world, idx, k)} (${r1(d)} yd away)` : `drives on ${recvLabel(world, idx, k)} at ${r1(closing)} yd/s`}`);
        return;
      }
      emit(world, 'read_progress', {
        actor: p,
        target: world.players[idx],
        text: `Key defender ${defLabel(kd)} ${closing < -1 ? 'widens away from' : 'stays off'} ${recvLabel(world, idx, k)} (${r1(d)} yd away): the read is on.`,
        data: { key: kd.id, dist: r2(d), closing: r2(closing) },
      });
    }
    q.keyPhase = 0;
    observe(world, q.idx, idx, OBS);
    startEyeMove(world, OBS.x, OBS.y, cm);
    return;
  }

  // Throw?
  let ok = e.windowOpen;
  // (phase 5: a window has to be there on two looks running before he starts his arm - one decision interval apart.
  // What he sees of a defender's velocity is noisy and a reaction time old; a window that exists for one look only
  // made him start the motion and pull it down three ticks later on 122 of 149 dig commits against Cover 2.)
  if (CONFIRM_WINDOW) {
    const prevTick = q.openTick;
    q.openTick = ok ? world.tick : -9;
    if (ok && !(e.anticipation && e.preBreak) && world.tick - prevTick > 2) return;
  }
  if (ok && entry.kind === 'alert') ok = e.projSep >= 1.3 * e.needSep && e.intRisk <= 0.8 * e.maxInt; // a shot needs to be clean
  if (ok) {
    if (!feetReady(world)) return; // wait for the platform
    if (RUB_TIMING && entry.rubWith && rubPending(world, entry, idx)) return; // thrown off the mesh, not before it
    if (shouldDefer(world, e)) {
      if (e.score > q.fallbackScore) {
        q.fallbackK = k;
        q.fallbackScore = e.score;
      }
      const sit = world.play.situation;
      leaveRead(world, e, 'defer', `${recvLabel(world, idx, k)} is open but ${r1(Math.max(0, e.toSticks))} yd short of the sticks on ${sit.down === 3 ? '3rd' : '4th'} & ${r1(sit.distance)}`);
      return;
    }
    commit(world, e, e.anticipation && e.preBreak ? 'anticipation' : 'read');
    return;
  }

  // Stay on him, or move on?
  const tSnap = sinceSnap(world);
  if (entry.minTime > 0 && tSnap < entry.minTime) return;
  const notReleased = e.reasons.indexOf('not_released') >= 0;
  // The primary read of a timing concept is read THROUGH its break (phase 5). A real quarterback does not leave the
  // dig a second before it breaks because linebackers who are still dropping "could get there": he leaves early only
  // for what he can see now - a defender squatting on the spot, a settled body in the lane, a rusher he feels - and
  // otherwise watches the break and the first steps out of it, which is when the window shows (the receiver is back
  // up to speed about POST_BREAK_BEAT_SEC after his plant; the passer knows that from his own route).
  // (and only behind a single-high shell as HE reads it - his pre-snap picture, corrected by the post-snap
  // confirmation: the void such a route breaks into lies between the hook droppers and one deep safety. With two
  // safeties sitting over it he does not wait for it. Measured, digs on Dagger thrown about 0.45 s after the break:
  // 62% complete / 3% intercepted against Cover 3, 39-41% / 6.5-8% against Cover 2 and Tampa 2.)
  // (only a route that breaks flat or back toward him - dig, out, curl, comeback. One that keeps climbing after its
  // break - corner, post - attacks a deep defender who does not sink away while the passer waits: it is decided by
  // leverage on the stem, as before.)
  if (HOLD_FIRST_READ && entry.kind === 'read' && q.cycle < 1 && !notReleased && isFirstRead(q) && q.felt.level < HOLD_MAX_FELT && tSnap < q.clock - HOLD_CLOCK_RESERVE_SEC
    && !routeClimbsAfterBreak(world, idx) && middleReadClosed(q) && holdsPrimary(world)) {
    if (e.preBreak) {
      const settledLane = !!e.laneBlocked && e.laneBlockerSpeed < LANE_SETTLED_SPEED;
      if (e.breakIn <= FIRST_READ_PATIENCE_SEC && dwell < HOLD_MAX_DWELL_SEC && !settledLane && !sittingOnSpot(world, e)) {
        // On 3rd / 4th down he does not wait on the stem of his primary while the next read is open for a throw
        // that moves the chains (3rd & 2: the shallow cross in front of him IS the play): his eyes come down to it.
        if (moneyDown(world) && q.orderPos + 1 < q.order.length && prog[q.order[q.orderPos + 1]].kind === 'read') {
          const e2 = evaluateTarget(world, entryTarget(world, q.order[q.orderPos + 1]), EV2, OPTS);
          if (e2.windowOpen && e2.sticks >= 1) {
            leaveRead(world, e, 'reject', `${recvLabel(world, idx, k)} has not broken yet and the next read is open for the first down`);
            return;
          }
        }
        return;
      }
    } else if (q.sawStem && q.postBreakTick >= 0 && (world.tick - q.postBreakTick) * DT < POST_BREAK_BEAT_SEC && dwell < HOLD_MAX_DWELL_SEC + POST_BREAK_BEAT_SEC) {
      return;
    }
  }
  // A vertical route with no break left gets its look as it runs PAST the underneath defender, not only on the tick
  // it is level with him (phase 5): a seam has no break for the two rules above to wait on, so it used to be judged
  // once, shoulder to shoulder with the hook linebacker, and never again. While he can see the receiver pulling
  // away from a defender who is underneath him he stays, for at most VERTICAL_CLEAR_SEC.
  if (VERTICAL_CLEAR_BEAT && entry.kind === 'read' && !e.preBreak && !notReleased && q.cycle < 1 && q.felt.level < HOLD_MAX_FELT
    && tSnap < q.clock - HOLD_CLOCK_RESERVE_SEC && passingUnderneath(world, e, idx)) {
    // ... and only while the window he projects is still growing from look to look: once somebody over the top
    // has become the defender who decides it (the single-high safety on a seam), waiting buys nothing.
    const growing = q.clearTick < 0 || e.projSep > q.clearProj + VERTICAL_CLEAR_GROW_YD;
    if (q.clearTick < 0) q.clearTick = world.tick; // the beat starts when he would otherwise have left
    q.clearProj = e.projSep;
    if (growing && (world.tick - q.clearTick) * DT < VERTICAL_CLEAR_SEC) return;
  }
  const blockedNow = laneDecisive(e) || notReleased;
  if (entry.kind !== 'alert' && e.preBreak && !blockedNow) {
    // A timing route that has not declared: wait for it when the break is near (longer for the first real read).
    const first = isFirstRead(q);
    const patience = (first ? FIRST_READ_PATIENCE_SEC : 0.5) * (q.cycle >= 1 ? 0.5 : 1);
    const maxDwell = first ? 2.3 : 1.7;
    if (e.breakIn <= patience + (e.anticipationLead > 0 ? e.anticipationLead : 0) && dwell < maxDwell && e.geomOpen) return;
    if (e.breakIn <= patience && dwell < maxDwell && e.projSep >= 0.5 * e.needSep) return;
  } else if (entry.kind !== 'alert' && !e.preBreak && q.postBreakTick >= 0 && !blockedNow) {
    // Just out of his break: give the window a beat to show.
    if ((world.tick - q.postBreakTick) * DT < 0.5 * p.d.readTime * cm && dwell < 1.7) return;
  }
  let why = null;
  if (entry.kind === 'alert' && e.windowOpen) {
    why = `Alert ${recvLabel(world, idx, k)} is not clean enough for the shot (${r1(e.projSep)} yd at arrival, ${pct(e.intRisk)} interception risk)`;
  }
  leaveRead(world, e, laneDecisive(e) ? 'lane' : 'reject', why);
}

/** Phase 5: the high-low key is read from the defender's movement (which route he is closing on), not from a distance at one instant. */
export const HIGH_LOW_BY_FEET = true;
/** Phase 5 final: a high-low key has to stand between the two catch points (within HIGH_LOW_CONFLICT_YD of the line joining them, not over the top); otherwise nobody is squatting on the low route and the low throw is the read. */
export const HIGH_LOW_NEEDS_CONFLICT = true;
/** Reach (yd) of a key defender: farther than this from the line between the two catch points he is not stretched by them (about what an underneath defender covers during a short throw plus his break). */
export const HIGH_LOW_CONFLICT_YD = 6;
/** ... and no farther than this (yd) from the nearer of the two catch points. */
export const HIGH_LOW_RANGE_YD = 12;
/** A defender this far (yd) beyond the high route's catch point is over the top of the pair, not an underneath key. */
export const HIGH_LOW_OVER_TOP_YD = 3;
/** The two closing speeds must differ by more than this (yd/s) to be told apart (perception's velocity noise is 0.3-0.6 yd/s at 10-25 yd). */
export const HIGH_LOW_CLOSING_MARGIN = 0.6;
/** Perceived speed (yd/s) above which the key defender has declared where he is going. */
export const HIGH_LOW_DECLARED_SPEED = 1.5;
/** A key who has not declared is watched this much longer (s) before the distances decide. */
export const HIGH_LOW_HOLD_SEC = 0.35;
/** Share of his read time he needs to recognise a rusher as unblocked before he can throw hot. */
export const HOT_RECOG_SHARE = 0.55;
/** Share of a normal eye transition a hot throw to a receiver he was not looking at costs (he snaps his head and throws). */
export const HOT_EYE_SHARE = 0.4;

/**
 * Phase 5: an unannounced hot throw needs a receiver who can see it coming. A man who is not the play's designated
 * hot or check-down is not looking for the ball on his stem: while he runs (faster than HOT_EYES_SPEED) with the
 * passer outside his field of view (perception's DEFAULT_FOV_HALF_ANGLE, 95 degrees, around his direction of
 * travel) the quarterback - who knows his own play - does not throw it at his back. Out of his break he IS looking
 * for it and only a man running straight away cannot see the passer (catch.js LOOK_BACK_HALF_ANGLE, the angle
 * inside which catch.js lets a receiver read the throwing motion). Past the line only (catch.js BACKFIELD_LOOK_DX:
 * a back in the backfield runs with his head turned). Before this the third pass of tryHot took any eligible:
 * against the Cover 0 blitz a hot dig thrown up the stem was 13% complete / 38% intercepted (n=8), a seam 0% / 55%.
 */
export const HOT_NEEDS_EYES = true;
export const HOT_EYES_SPEED = 3;
/**
 * Phase 5 final: a route with no break at all (seam, go) has no "out of his break" moment, so the rule above treated
 * its runner as looking for the ball from the snap, and a seam 0.9 s into its stem was thrown hot at the back of
 * his helmet (Four Verticals v the Cover 0 blitz: seam 160 hot targets, 10 complete, 24% of snaps intercepted).
 * Such a runner is on his stem - the field-of-view test - until he is within HOT_LANDMARK_YD of the route's last
 * landmark or, for a progression read with a minTime, until that time (when the play has him looking).
 */
export const HOT_BREAKLESS_ON_STEM = true;
export const HOT_LANDMARK_YD = 2;
function onBreaklessStem(world, idx, k) {
  const wps = routeWaypoints(world, idx, qbRouteAlt(world, idx));
  if (!wps || wps.length === 0) return false;
  const r = world.players[idx];
  let ax = num(r.homeX, r.x);
  let ay = num(r.homeY, r.y);
  let prev = null;
  for (let i = 0; i < wps.length; i++) {
    const dx = wps[i].x - ax;
    const dy = wps[i].y - ay;
    if (dx * dx + dy * dy > 0.25) {
      const a = Math.atan2(dy, dx);
      if (prev !== null) {
        let d = a - prev;
        while (d > Math.PI) d -= 2 * Math.PI;
        while (d < -Math.PI) d += 2 * Math.PI;
        if (Math.abs(d) >= BREAK_MIN_TURN) return false; // a route with a break: preBreak tells where he is on it
      }
      prev = a;
    }
    ax = wps[i].x;
    ay = wps[i].y;
  }
  const entry = k >= 0 ? progOf(world)[k] : null;
  if (entry && entry.minTime > 0 && sinceSnap(world) >= entry.minTime) return false;
  observe(world, world.qb.idx, idx, OBS2);
  const last = wps[wps.length - 1];
  const dx = last.x - (OBS2.x + OBS2.vx * OBS2.age);
  const dy = last.y - (OBS2.y + OBS2.vy * OBS2.age);
  return dx * dx + dy * dy > HOT_LANDMARK_YD * HOT_LANDMARK_YD;
}
function backTurned(world, idx, preBreak) {
  const q = world.qb;
  const p = world.players[q.idx];
  observe(world, q.idx, idx, OBS2);
  const rx = OBS2.x + OBS2.vx * OBS2.age;
  const ry = OBS2.y + OBS2.vy * OBS2.age;
  // (phase 5 final: judged where he will be when the ball leaves - one release time on - not where he is now. A
  // tight end 1 yd past the line at 0.85 s was "in the backfield" and so exempt; the ball left with him 4 yd
  // downfield, his back to it.)
  const rel = HOT_BREAKLESS_ON_STEM ? p.d.releaseTime : 0;
  if (rx + OBS2.vx * rel < world.losX + BACKFIELD_LOOK_DX) return false;
  const sp = Math.sqrt(OBS2.vx * OBS2.vx + OBS2.vy * OBS2.vy);
  if (sp < HOT_EYES_SPEED) return false;
  const dx = p.x - rx;
  const dy = p.y - ry;
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  return (OBS2.vx * dx + OBS2.vy * dy) / (sp * d) < Math.cos(preBreak ? DEFAULT_FOV_HALF_ANGLE : LOOK_BACK_HALF_ANGLE);
}

// Hot: a free rusher he cannot outlast. Returns true when he acted.
function tryHot(world) {
  const q = world.qb;
  const p = world.players[q.idx];
  const f = q.felt;
  if (f.idx < 0) return false;
  const tSnap = sinceSnap(world);
  // He has to SEE that the rusher is coming free before he can answer it: a share of his read time (processing),
  // shorter when the pre-snap picture had already put him on alert. A rusher he only feels takes longer.
  let recog = HOT_RECOG_SHARE * p.d.readTime * clockMulOf(q) * (q.hotAlert ? 0.5 : 1);
  if (!f.seen) recog += 0.15;
  if ((world.tick - q.freeTick) * DT < recog) return false;
  // Time he would need to finish the read he is on and get it out.
  let needTime = p.d.releaseTime + 0.15;
  if (q.readTarget >= 0) needTime += Math.max(0, p.d.readTime * clockMulOf(q) - (world.tick - q.readReadyTick) * DT);
  if (f.eta > needTime + (q.hotAlert ? 0.4 : 0.25)) return false;
  if (f.eta < p.d.releaseTime * 0.8) return false; // too late to get anything off: escape or eat it
  const prog = progOf(world);
  windowThresholds(world, TH);
  OPTS.windup = p.d.releaseTime * 0.88;
  OPTS.hurry = Math.max(0.4, hurryOf(q));
  // Candidates: designated hot reads, then the checkdown, then whoever is closest.
  let best = -1;
  let bestK = -1;
  let bestScore = -9;
  // (phase 5: on 3rd / 4th down every released receiver competes at once - the score carries the sticks - instead
  // of the designated hot and the check-down getting the first refusal)
  for (let pass = moneyDown(world) ? 2 : 0; pass < 3 && best < 0; pass++) {
    for (let j = 0; j < (pass < 2 ? prog.length : world.eligible.length); j++) {
      let idx;
      let k = -1;
      if (pass < 2) {
        if (prog[j].kind !== (pass === 0 ? 'hot' : 'checkdown')) continue;
        idx = entryTarget(world, j);
        k = j;
      } else {
        idx = world.eligible[j];
        for (let m = 0; m < prog.length; m++) if (entryTarget(world, m) === idx) k = m;
      }
      if (idx < 0) continue;
      const e = evaluateTarget(world, idx, EV2, OPTS);
      if (e.dist > 22 || !e.released || e.laneBlocked) continue;
      if (HOT_NEEDS_EYES && (k < 0 || (prog[k].kind !== 'hot' && prog[k].kind !== 'checkdown')) && backTurned(world, idx, e.preBreak || (HOT_BREAKLESS_ON_STEM && onBreaklessStem(world, idx, k)))) continue;
      // With a free rusher coming the alternative is a sack: he accepts a tighter window than on a normal read.
      if (e.intRisk > HOT_RISK_MUL * TH.maxInt || e.compProb < TH.needComp - 0.15 || e.projSep < 0.5 * TH.needSep) continue;
      if (e.score > bestScore) {
        bestScore = e.score;
        best = idx;
        bestK = k;
      }
    }
  }
  if (best < 0) return false;
  // Getting his eyes and shoulders to a receiver he was not looking at costs time the rusher uses.
  observe(world, q.idx, best, OBS);
  let extra = 0;
  if (!(best === q.readTarget && world.tick >= q.readReadyTick)) {
    let d = Math.atan2(OBS.y - p.y, OBS.x - p.x) - Math.atan2(q.lookY - p.y, q.lookX - p.x);
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    extra = HOT_EYE_SHARE * (EYE_FIXED_SEC + EYE_SEC_PER_RAD * Math.abs(d));
  }
  // He will not start a throw he can see he has no time to finish: escape or eat it instead.
  if (f.eta < (p.d.releaseTime * 0.88 + extra) * 0.9) return false;
  q.hotExtra = extra;
  const e = evaluateTarget(world, best, EV, OPTS);
  closeRead(world, 'hot_off', null);
  const r = world.players[best];

  q.readTarget = best;
  q.readIdx = bestK >= 0 ? bestK : q.readIdx;
  q.readId = r.id;
  world.stats.readSequence.push(r.id);
  q.reads.push({ id: r.id, k: bestK, kind: 'hot', route: routeLabel(world, best, bestK), start: r2(tSnap), end: null, dwell: 0, outcome: null, key: null });
  observe(world, q.idx, best, OBS);
  q.lookX = OBS.x;
  q.lookY = OBS.y;
  q.readReadyTick = world.tick;
  commit(world, e, 'hot');
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// Scramble / bail-out
// ---------------------------------------------------------------------------------------------------------------------

/** Escape model: seconds of running he looks ahead, in steps, when he judges whether a lane gets him out. */
export const ESCAPE_LOOK_SEC = 1.25;
/** Time constant (s) of his own acceleration and of the pursuit he assumes when he judges an escape lane. */
export const ESCAPE_ACCEL_TAU = 0.45;
/** Top speed (yd/s) he assumes a pursuer reaches (he cannot know a rusher's rating); a defender seen faster keeps his speed. */
export const ESCAPE_PURSUIT_SPEED = 8;
/** A pursuer needs to be this close (yd) to get a hand on him. */
export const ESCAPE_REACH_YD = 1.1;

// Yards covered after t seconds when going from speed v0 to top speed vmax with time constant tau.
function runDist(t, v0, vmax, tau) {
  return vmax * t - (vmax - v0) * tau * (1 - Math.exp(-t / tau));
}

// How safely can he run along the unit direction (ux, uy)? For each defender he perceives (delayed observation):
// the yards by which that defender FAILS to reach him at the worst moment of the next ESCAPE_LOOK_SEC, the defender
// turning from the velocity he was seen with and chasing at the generic pursuit speed. Locked-up defenders are
// bodies to run around. Negative = somebody gets there. This is a race he estimates from positions and velocities,
// never from ratings or from the rush plan.
function escapeMargin(world, ux, uy) {
  const q = world.qb;
  const p = world.players[q.idx];
  if (ESC_TICK !== world.tick || ESC_WORLD !== world) loadEscapePicture(world);
  const vmax = p.d.maxSpeed;
  let v0 = p.vx * ux + p.vy * uy;
  if (v0 < 0) v0 = 0;
  let worst = 9;
  for (let step = 1; step <= 5; step++) {
    const t = (ESCAPE_LOOK_SEC * step) / 5;
    const s = runDist(t, v0, vmax, ESCAPE_ACCEL_TAU);
    const px = p.x + ux * s;
    const py = p.y + uy * s;
    for (let k = 0; k < ESC_N; k++) {
      const dx = px - ESC_X[k];
      const dy = py - ESC_Y[k];
      const d = Math.sqrt(dx * dx + dy * dy);
      let m;
      if (ESC_ENG[k] === 1) {
        m = d - 1.3; // a body (and his blocker) in the way; he may come off, which the next look will show
      } else {
        const sp = ESC_SP[k];
        let toward = d > 1e-6 ? (ESC_VX[k] * dx + ESC_VY[k] * dy) / d : 0;
        // a defender running the wrong way has to turn first
        const turn = sp > 1 && toward < 0.5 * sp ? 0.25 * (1 - toward / sp) : 0;
        const run = t - turn;
        const top = sp > ESCAPE_PURSUIT_SPEED ? sp : ESCAPE_PURSUIT_SPEED;
        // what he sees is a reaction time old: a rusher already coming is assumed to be at least at the generic
        // closing speed by now (the same floor his feel for the rush uses)
        if (toward > 1 && toward < FEEL_GENERIC_CLOSE) toward = FEEL_GENERIC_CLOSE;
        m = d - ESCAPE_REACH_YD - (run > 0 ? runDist(run, toward > 0 ? toward : 0, top, ESCAPE_ACCEL_TAU) : 0);
      }
      if (m < worst) worst = m;
    }
  }
  return worst;
}

// The defenders he knows about for the race above, gathered once per tick: those in front of his eyes
// (RUSH_SEE_ANGLE) and those close enough behind him to be felt (the blind-side range of feelPressure). A rusher he
// neither sees nor feels is not in the picture - he can run straight into him.
const ESC_X = new Float64Array(16);
const ESC_Y = new Float64Array(16);
const ESC_VX = new Float64Array(16);
const ESC_VY = new Float64Array(16);
const ESC_SP = new Float64Array(16);
const ESC_ENG = new Int8Array(16);
let ESC_N = 0;
let ESC_TICK = -1;
let ESC_WORLD = null;

function loadEscapePicture(world) {
  const q = world.qb;
  const p = world.players[q.idx];
  const look = Math.atan2(q.lookY - p.y, q.lookX - p.x);
  const feelRange = BLIND_FEEL_BASE + BLIND_FEEL_GAIN * clamp01(num(p.d.pocketSense, 0.5));
  ESC_N = 0;
  ESC_TICK = world.tick;
  ESC_WORLD = world;
  for (let i = OFFENSE_COUNT; i < world.players.length && ESC_N < 16; i++) {
    const flags = observeFlags(world, q.idx, i);
    if (flags & FLAG_DOWN) continue;
    seeDefender(world, i, KEY);
    const dx = KEY.x - p.x;
    const dy = KEY.y - p.y;
    const d2 = dx * dx + dy * dy;
    if (d2 > 196) continue;
    let off = Math.atan2(dy, dx) - look;
    while (off > Math.PI) off -= 2 * Math.PI;
    while (off < -Math.PI) off += 2 * Math.PI;
    if (!inSight(off, dx, dy) && d2 > feelRange * feelRange) continue;
    const k = ESC_N++;
    ESC_X[k] = KEY.x;
    ESC_Y[k] = KEY.y;
    ESC_VX[k] = KEY.vx;
    ESC_VY[k] = KEY.vy;
    ESC_SP[k] = Math.sqrt(KEY.vx * KEY.vx + KEY.vy * KEY.vy);
    ESC_ENG[k] = flags & FLAG_ENGAGED ? 1 : 0;
  }
}

/** A scrambling quarterback does not retreat deeper than this behind the line (yd). */
export const SCRAMBLE_MAX_DEPTH = 12;
/** After this long (s) behind the line on a scramble he gets rid of the ball or turns upfield with what he has. */
export const SCRAMBLE_MAX_SEC = 4;

// Best direction to run: the lane with the most room in the race above, plus forward progress. Writes SPOT
// (clear = the escape margin of the chosen lane, yd).
function pickRunLane(world, forwardOnly) {
  const q = world.qb;
  const p = world.players[q.idx];
  let best = -Infinity;
  for (let a = -4; a <= 4; a++) {
    const ang = a * (forwardOnly ? 0.33 : 0.52);
    const ux = Math.cos(ang);
    const uy = Math.sin(ang);
    const y = p.y + uy * 4;
    if (y < 1.5 || y > FIELD.WIDTH - 1.5) continue;
    // he gives ground to get out of the pocket, not to run away from the play: no deeper than SCRAMBLE_MAX_DEPTH
    if (ux < 0 && p.x + ux * 4 < world.losX - SCRAMBLE_MAX_DEPTH) continue;
    const c = escapeMargin(world, ux, uy);
    const s = (c > 3 ? 3 : c) + 0.9 * ux - 0.08 * Math.abs(a);
    if (s > best) {
      best = s;
      SPOT.x = p.x + ux * 8;
      SPOT.y = p.y + uy * 8;
      SPOT.clear = c;
    }
  }
  return best;
}

// Is running a real option? Only when he judges that a lane gets him clear of everybody he can see (a slow
// quarterback needs more room in the race).
function canScramble(world) {
  const p = world.players[world.qb.idx];
  pickRunLane(world, false);
  const need = 0.25 + 1.0 * clamp01((9 - p.d.maxSpeed) / 2);
  if (SPOT.clear < need) return false;
  // A rusher about to arrive: only quick feet get him out (agility shortens what he needs).
  const f = world.qb.felt;
  const agi = clamp01((num(p.attrs && p.attrs.agi, 50) - 30) / 60);
  return !(f.idx >= 0 && f.eta < ESCAPE_MIN_ETA_SEC * (1.25 - 0.5 * agi));
}

function startScramble(world, why) {
  const q = world.qb;
  const p = world.players[q.idx];
  closeRead(world, 'scramble', null);
  q.scramble = true;
  q.scrambleTick = world.tick;
  q.mode = 'scramble';
  q.readTarget = -1;
  q.runTick = 0;
  world.stats.scrambled = true;
  p.state = 'qb_scramble';
  pickRunLane(world, false);
  q.runX = SPOT.x;
  q.runY = SPOT.y;
  emit(world, 'scramble', {
    actor: p,
    text: `${p.id} escapes the pocket to his ${SPOT.y > p.y ? 'left' : 'right'}: ${why}.`,
    data: { t: r2(sinceSnap(world)), felt: r2(q.felt.level), eta: r2(q.felt.eta), clearance: r2(SPOT.clear), speed: r2(p.d.maxSpeed), toX: r2(SPOT.x), toY: r2(SPOT.y) },
  });
}

// One look around for the best outlet when the progression has come up empty: the checkdown first, then anybody.
// He has seen the whole field by now; each candidate is judged with his eyes on him. `relax` scales the thresholds
// (1 = a normal window). The look costs OUTLET_LOOK_SEC on top of the throwing motion. Returns true when he throws.
function tryOutlet(world, relax) {
  const q = world.qb;
  const p = world.players[q.idx];
  const f = q.felt;
  if (world.tick < q.readReadyTick || world.tick < q.delayUntilTick || !feetReady(world)) return false;
  if (f.idx >= 0 && f.eta <= p.d.releaseTime + OUTLET_LOOK_SEC) return false;
  const prog = progOf(world);
  windowThresholds(world, TH);
  OPTS.windup = p.d.releaseTime + OUTLET_LOOK_SEC;
  OPTS.hurry = Math.max(0.3, hurryOf(q));
  let best = -1;
  let bestK = -1;
  let bestScore = -9;
  for (let pass = moneyDown(world) ? 1 : 0; pass < 2 && best < 0; pass++) {
    for (let j = 0; j < (pass === 0 ? prog.length : world.eligible.length); j++) {
      let idx;
      let k = -1;
      if (pass === 0) {
        if (prog[j].kind !== 'checkdown') continue;
        idx = entryTarget(world, j);
        k = j;
      } else {
        idx = world.eligible[j];
        for (let m = 0; m < prog.length; m++) if (entryTarget(world, m) === idx) k = m;
      }
      if (idx < 0) continue;
      const e2 = evaluateTarget(world, idx, EV2, OPTS);
      if (!e2.released || e2.laneBlocked || (e2.preBreak && !e2.anticipationAllowed)) continue;
      if (e2.intRisk > TH.maxInt * relax || e2.compProb < TH.needComp / relax || e2.projSep < TH.needSep / relax) continue;
      if (e2.score > bestScore) {
        bestScore = e2.score;
        best = idx;
        bestK = k;
      }
    }
  }
  if (best < 0) return false;
  closeRead(world, 'outlet_off', null);
  const r = world.players[best];
  q.readTarget = best;
  q.readIdx = bestK >= 0 ? bestK : q.readIdx;
  q.readId = r.id;
  world.stats.readSequence.push(r.id);
  q.reads.push({ id: r.id, k: bestK, kind: 'outlet', route: routeLabel(world, best, bestK), start: r2(sinceSnap(world)), end: null, dwell: 0, outcome: null, key: null });
  observe(world, q.idx, best, OBS);
  q.lookX = OBS.x;
  q.lookY = OBS.y;
  q.readReadyTick = world.tick;
  const e3 = evaluateTarget(world, best, EV, OPTS);
  commit(world, e3, 'outlet');
  const extra = Math.round(OUTLET_LOOK_SEC / DT);
  q.windup += extra * DT;
  q.windupTotal = q.windup;
  return true;
}

// Nothing is there and time is up (or the pocket is gone): take what is there, run, or throw it away.
function bail(world, why) {
  const q = world.qb;
  const p = world.players[q.idx];
  const f = q.felt;
  windowThresholds(world, TH);
  // Take what is there: the read he is on, with the thresholds relaxed (he has looked at him).
  if (q.readTarget >= 0 && world.tick >= q.readReadyTick && f.eta > p.d.releaseTime) {
    OPTS.windup = -1;
    OPTS.hurry = hurryOf(q);
    const e = evaluateTarget(world, q.readTarget, EV, OPTS);
    if (e.released && !e.laneBlocked && e.intRisk <= 1.3 * TH.maxInt && e.compProb >= TH.needComp - 0.1 && e.projSep >= 0.6 * TH.needSep
      && (!e.preBreak || e.anticipationAllowed)) {
      commit(world, e, 'forced');
      return true;
    }
  }
  if (tryOutlet(world, 1)) return true;
  if (canScramble(world)) {
    startScramble(world, why);
    return true;
  }
  const outside = Math.abs(p.y - world.ballY) > TACKLE_BOX_HALF;
  if (f.eta > p.d.releaseTime * THROWAWAY_TIME_FRAC || f.idx < 0) {
    if (commitThrowaway(world, `${why}${outside ? ', outside the pocket' : ''}`)) return true;
  }
  return false; // he feels it too late: nothing to do but cover the ball
}

function scrambleUpdate(world) {
  const q = world.qb;
  const p = world.players[q.idx];
  const f = q.felt;
  p.state = 'qb_scramble';
  const behind = p.x < world.losX - 0.3;
  if (world.tick >= q.runTick) {
    pickRunLane(world, !behind);
    q.runX = SPOT.x;
    q.runY = SPOT.y;
    q.runTick = world.tick + RUN_COMMIT_TICKS; // he commits to a direction: re-picking every step only dithers
  }
  setIntent(p, q.runX, q.runY, p.d.maxSpeed, 'run');
  if (!behind) {
    // A runner now. Give himself up before the hit unless he has the wheels to make one man miss.
    q.lookX = p.x + 10;
    q.lookY = p.y;
    if (f.idx >= 0 && f.eta < 0.22 && p.d.maxSpeed < 9.4 && p.x > world.losX + 1) {
      emit(world, 'scramble', {
        actor: p,
        text: `${p.id} slides after ${r1(p.x - world.losX)} yd with ${defLabel(world.players[f.idx])} closing.`,
        data: { slide: true, yards: r2(p.x - world.losX), tackler: world.players[f.idx].id, eta: r2(f.eta) },
      });
      p.state = 'down';
      endPlay(world, 'tackle', { x: p.x, y: p.y });
    }
    return;
  }
  // Behind the line: eyes downfield, one receiver at a time; throw on the run if somebody uncovers.
  const el = world.eligible;
  if (el.length > 0) {
    if (q.readTarget < 0 || (world.tick - q.readReadyTick) * DT > 0.6 * p.d.readTime) {
      // next look: the nearest receivers first, round-robin
      q.scrLook = ((q.scrLook === undefined ? -1 : q.scrLook) + 1) % el.length;
      const idx = el[q.scrLook];
      observe(world, q.idx, idx, OBS);
      startEyeMove(world, OBS.x, OBS.y, 0.7);
      if (q.readTarget !== idx) world.stats.readSequence.push(world.players[idx].id);
      q.readTarget = idx;
      q.readId = world.players[idx].id;
      const prog = progOf(world);
      for (let m = 0; m < prog.length; m++) if (entryTarget(world, m) === idx) q.readIdx = m;
    } else {
      observe(world, q.idx, q.readTarget, OBS);
      lookToward(world, OBS.x, OBS.y);
      if (world.tick >= q.readReadyTick) {
        OPTS.windup = -1;
        OPTS.hurry = Math.max(0.3, hurryOf(q));
        const e = evaluateTarget(world, q.readTarget, EV, OPTS);
        if (e.windowOpen && f.eta > p.d.releaseTime) {
          q.reads.push({ id: q.readId, k: q.readIdx, kind: 'scramble', route: routeLabel(world, q.readTarget, q.readIdx), start: r2(sinceSnap(world)), end: null, dwell: 0, outcome: null, key: null });
          commit(world, e, 'on_the_run');
          return;
        }
      }
    }
  }
  // He has run as far as this gets him: the race for the lane he is running in is lost by his own estimate (the
  // pursuer's speed against his own, both as he perceives them - a rusher trailing a faster quarterback is not a
  // reason to give the play up).
  let caught = false;
  if ((world.tick - q.scrambleTick) * DT > SCRAMBLE_MAX_SEC) {
    // out of time: nothing has come open and he is still behind the line
    if (commitThrowaway(world, `nobody has come open ${r1((world.tick - q.scrambleTick) * DT)}s into the scramble`)) return;
    pickRunLane(world, true);
    q.runX = SPOT.x;
    q.runY = SPOT.y;
    q.runTick = world.tick + RUN_COMMIT_TICKS;
  } else if (f.idx >= 0 && world.tick - q.scrambleTick > 6 && world.tick % 3 === 0) {
    const rx = q.runX - p.x;
    const ry = q.runY - p.y;
    const rl = Math.sqrt(rx * rx + ry * ry) || 1;
    caught = escapeMargin(world, rx / rl, ry / rl) < -0.4;
    if (caught) {
      // one more look for a way out before he gives it up
      pickRunLane(world, false);
      if (SPOT.clear >= 0) {
        caught = false;
        q.runX = SPOT.x;
        q.runY = SPOT.y;
        q.runTick = world.tick + RUN_COMMIT_TICKS;
      }
    }
  }
  if (caught && f.eta > p.d.releaseTime * 0.8) {
    commitThrowaway(world, `${defLabel(world.players[f.idx])} is about to run him down${Math.abs(p.y - world.ballY) > TACKLE_BOX_HALF ? ' outside the pocket' : ''}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------------------------------------------------

/** Engine step 3. */
export function update(world) {
  const q = world.qb;
  const p = world.players[q.idx];
  if (q.mode === undefined) init(world);
  // The pre-snap read is taken at the snap (after any motion has finished and the defense has adjusted to it); what he
  // perceives then is still the alignment - his observations are a reaction time old and nobody has moved yet.
  if (!q.presnap && world.tick >= world.snapTick) presnapRead(world);
  const phase = world.phase;
  if (phase === 'presnap' || p.state === 'down') return;
  const b = world.ball;
  const hasBall = b.state === 'held' && b.carrier === q.idx;
  if (!hasBall) {
    if (phase === 'return') return; // pursuit.js owns him after an interception
    if (b.state === 'snap') {
      p.state = 'stance';
      stopIntent(p, p.x + 10, p.y);
    } else {
      // Ball is gone: watch it.
      q.windup = 0;
      q.committed = false;
      p.state = 'qb_set';
      stopIntent(p, b.x, b.y);
      q.lookX = b.x;
      q.lookY = b.y;
    }
    return;
  }
  if (phase !== 'live') return;
  q.pocketTime += DT;
  const t = sinceSnap(world);
  if (q.mode === 'presnap') q.mode = 'drop';
  updateVision(world);
  feelPressure(world);
  if ((world.tick - world.snapTick) % EVAL_EVERY_TICKS === 0) evaluateAll(world);
  const look = p.brain.lookAt && typeof p.brain.lookAt === 'object' ? p.brain.lookAt : (p.brain.lookAt = { x: q.lookX, y: q.lookY });

  // --- committed: the throwing motion ---------------------------------------------------------------------------
  if (q.committed) {
    p.state = 'qb_windup';
    if (q.scramble) setIntent(p, q.runX, q.runY, p.d.maxSpeed * 0.8, 'run');
    else stopIntent(p, q.lookX, q.lookY);
    if (q.targetIdx >= 0) {
      observe(world, q.idx, q.targetIdx, OBS);
      q.lookX = OBS.x;
      q.lookY = OBS.y;
      // Pump / pull-down: the lane he committed to got jumped early in the motion. Once per play.
      // (how late in the motion he can still hold it, and how sharply he sees the danger grow, is processing:
      // d.optionReadSkill - a poor reader is committed to the throw almost as soon as his arm starts)
      const proc = clamp01(num(p.d.optionReadSkill, 0.5));
      const latest = PUMP_LATEST_FRAC + PUMP_LATEST_SKILL * (0.55 - proc);
      const riskMul = PUMP_RISK_MUL + PUMP_RISK_SKILL * (0.55 - proc);
      if (!q.hot && !q.scramble && q.aborts < 1 && q.windup > latest * q.windupTotal && !q.commitBlocked && world.tick % 3 === 0) {
        OPTS.windup = q.windup;
        OPTS.hurry = 0;
        const e = evaluateTarget(world, q.targetIdx, EV, OPTS);
        // (also when the only throw left is one floated OVER a defender who has stepped into the lane, and that
        // slower ball is, by his own estimate, far too dangerous)
        const jumped = e.laneBlocked && e.laneDefenderIdx >= 0;
        const floated = !jumped && e.clearDist > 0;
        // ... or a defender he can see is driving on the throw (they read the wind-up too): the same estimate
        // (phase 5 final) ... or, on an OUTLET throw - a receiver he found in one glance after the progression ran
        // out, not one he had been reading - the window he started his arm for is gone: no longer open by his own
        // thresholds AND his completion estimate has fallen by PUMP_COMP_DROP or more since the commit (demo seed:
        // 87% / 1% at the commit, 58% / 8% at the release as the curl-flat defender drove on it, intercepted).
        // (applied to every throw it pulled timing throws down on one noisy look - Mesh's shallow cross 0.08 s
        // after the commit - and moved 110 of 150 snaps to the drag behind it: measured and cut back.)
        const collapsed = PUMP_ON_COLLAPSE && !e.windowOpen && q.lastEval && q.lastEval.how === 'outlet' && e.compProb < num(q.lastEval.compProb, 0) - PUMP_COMP_DROP;
        if (e.intRisk > riskMul * e.maxInt || collapsed) {
          q.aborts++;
          q.committed = false;
          q.windup = 0;
          q.targetIdx = -1;
          q.mode = q.dropDone ? 'set' : 'drop';
          q.delayUntilTick = world.tick + 9;
          p.state = 'qb_set';
          q.winOpen = false;
          const k = q.readIdx;
          emit(world, 'window_closed', {
            actor: p,
            target: world.players[e.receiverIdx],
            text: jumped
              ? (observeFlags(world, p.idx, e.laneDefenderIdx) & FLAG_ENGAGED) !== 0
                ? `${p.id} pulls the ball down: ${defLabel(world.players[e.laneDefenderIdx])}, tied up with a blocker, has a hand up in the lane to ${recvLabel(world, e.receiverIdx, k)}.`
                : `${p.id} pulls the ball down: ${defLabel(world.players[e.laneDefenderIdx])} jumped the lane to ${recvLabel(world, e.receiverIdx, k)}.`
              : floated
                ? `${p.id} pulls the ball down: a defender has stepped into the lane to ${recvLabel(world, e.receiverIdx, k)} and the ball over him would hang too long.`
                : e.intRisk > riskMul * e.maxInt
                  ? `${p.id} pulls the ball down: the throw to ${recvLabel(world, e.receiverIdx, k)} is being driven on (he now puts the interception risk at ${Math.round(e.intRisk * 100)}%).`
                  : `${p.id} pulls the ball down: the window for ${recvLabel(world, e.receiverIdx, k)} has closed during his motion (he now puts it at ${pct(e.compProb)} to complete, ${pct(e.intRisk)} interception risk).`,
            data: evalData(world, e),
          });
          q.reads.push({ id: q.readId, k, kind: 'pump', route: routeLabel(world, e.receiverIdx, k), start: r2(t), end: null, dwell: 0, outcome: null, key: null });
          if (q.orderPos < q.order.length) leaveRead(world, e, 'lane', null);
          look.x = q.lookX;
          look.y = q.lookY;
          return;
        }
      }
    }
    look.x = q.lookX;
    look.y = q.lookY;
    q.windup -= DT;
    if (q.windup <= 1e-9) release(world);
    return;
  }
  if (q.thrown) return;

  // --- scrambling ---------------------------------------------------------------------------------------------------
  if (q.scramble) {
    scrambleUpdate(world);
    look.x = q.lookX;
    look.y = q.lookY;
    return;
  }

  // --- feet: drop, set, pocket movement -------------------------------------------------------------------------
  if (!q.dropDone) {
    const dx = q.setX - p.x;
    const dy = q.setY - p.y;
    const left = Math.sqrt(dx * dx + dy * dy);
    if (left < 0.4 || q.pocketTime > 2.6) {
      q.dropDone = true;
      q.mode = 'set';
      emit(world, 'dropback_set', {
        actor: p,
        text: `${p.id} sets his feet ${r1(world.losX - p.x)} yd deep.`,
        data: { depth: r2(world.losX - p.x), pocketTime: r2(q.pocketTime), dropType: planOf(world) ? planOf(world).dropType : null },
      });
    } else {
      p.state = 'qb_drop';
      const plan = planOf(world);
      const uc = plan && typeof plan.dropType === 'string' && plan.dropType.indexOf('uc_') === 0;
      // Under center he turns and runs most of the drop, then gathers; in the gun he backpedals with his eyes up.
      if (uc && left > 1.6) setIntent(p, q.setX, q.setY, p.d.maxSpeed * 0.85, 'run');
      else arriveIntent(p, q.setX, q.setY, p.d.maxSpeed, 'backpedal', q.lookX, q.lookY);
    }
  }
  if (q.dropDone) {
    managePocket(world);
    const dx = q.setX - p.x;
    const dy = q.setY - p.y;
    if (world.tick < q.moveUntilTick && dx * dx + dy * dy > 0.09) {
      arriveIntent(p, q.setX, q.setY, p.d.maxSpeed * 0.6, 'shuffle', q.lookX, q.lookY);
    } else {
      stopIntent(p, q.lookX, q.lookY);
    }
    p.state = 'qb_set';
  }

  // --- eyes on the safeties, then the post-snap confirmation -----------------------------------------------------
  if (!q.confirm) {
    const skill = clamp01(num(p.d.optionReadSkill, 0.5));
    const at = CONFIRM_MIN_SEC + (CONFIRM_MAX_SEC - CONFIRM_MIN_SEC) * (1 - skill);
    if (q.readTarget < 0) {
      q.lookX = world.losX + 14;
      q.lookY = world.ballY + (q.presnap ? q.presnap.deepY * 0.5 : 0);
      q.readReadyTick = world.tick;
    }
    if (t >= at) postsnapConfirm(world, false);
  } else if (q.confirms === 1 && t >= CONFIRM_LATE_SEC) {
    // A well-held disguise survives his first look (the safeties have barely moved by then): one later glance at the
    // deep defenders, by now clearly rotating or not, catches it - and costs him more, because he is mid-progression.
    q.confirms = 2;
    postsnapConfirm(world, true);
  }

  // --- pressure decisions --------------------------------------------------------------------------------------------
  const f = q.felt;
  if (f.idx >= 0 && tryHot(world)) {
    look.x = q.lookX;
    look.y = q.lookY;
    return;
  }
  if (f.idx >= 0 && f.level >= 0.5 && f.eta < p.d.releaseTime + ESCAPE_MARGIN_SEC) {
    // The pocket is gone and he knows it: get out if he can (that takes the earlier start), get rid of it if he
    // still has the time once the man is nearly on him.
    const rusher = world.players[f.idx];
    const why = `${defLabel(rusher)} is ${r1(f.eta)}s from him`;
    // (he has to recognise the rusher as free before he can answer him with his feet - the same processing time a
    // hot throw needs; a rusher he only feels takes longer)
    let recog = HOT_RECOG_SHARE * p.d.readTime * clockMulOf(q) * (q.hotAlert ? 0.5 : 1);
    if (!f.seen) recog += 0.15;
    if ((world.tick - q.freeTick) * DT >= recog && canScramble(world)) {
      startScramble(world, why);
      look.x = q.lookX;
      look.y = q.lookY;
      return;
    }
  }
  if (f.idx >= 0 && f.level >= 0.5 && f.eta < p.d.releaseTime + BAIL_MARGIN_SEC) {
    const rusher = world.players[f.idx];
    const why = `${defLabel(rusher)} is ${r1(f.eta)}s from him`;
    if (tryOutlet(world, 1.2)) {
      look.x = q.lookX;
      look.y = q.lookY;
      return;
    }
    if (f.eta > p.d.releaseTime * THROWAWAY_TIME_FRAC) {
      if (commitThrowaway(world, why)) return;
    }
    // too late: he takes the sack (linePlay resolves the contact)
  }

  // --- the progression ---------------------------------------------------------------------------------------------
  if (q.confirm || t >= CONFIRM_MAX_SEC || q.readTarget >= 0) {
    if (q.readTarget < 0 && q.orderPos < 0 && q.order.length > 0) startRead(world, 0, null);
    if (q.readTarget >= 0) workRead(world);
  }
  if (!q.committed && !q.scramble) {
    if (t >= q.clock) {
      // The internal clock is up: take what is there, run, or get rid of it.
      const acted = bail(world, `nothing open after ${r1(t)}s`);
      if (!acted && t >= q.clock + CLOCK_GRACE_SEC) {
        // no legal throwaway from the pocket (nobody out near him): he has to pull it down and run
        if (!commitThrowaway(world, `still holding it after ${r1(t)}s`)) startScramble(world, `nobody to throw to after ${r1(t)}s`);
      }
    } else if (q.orderPos >= q.order.length && q.order.length > 0) {
      // Out of reads with time left: his eyes go back to work from the top.
      q.cycle = 2;
      let pos = 0;
      const prog = progOf(world);
      while (pos < q.order.length - 1 && prog[q.order[pos]].kind === 'alert') pos++;
      startRead(world, pos, `${p.id} goes back to`);
    }
  }
  look.x = q.lookX;
  look.y = q.lookY;
}

// ---------------------------------------------------------------------------------------------------------------------
// Decision log helpers (analysis / UI)
// ---------------------------------------------------------------------------------------------------------------------

/** Event types this module emits (the quarterback's decision log, together with ball.js's throw_release / throwaway). */
export const QB_DECISION_EVENTS = Object.freeze(['presnap_read', 'postsnap_confirm', 'dropback_set', 'read_start', 'read_reject',
  'read_progress', 'lane_blocked', 'window_open', 'window_closed', 'anticipation', 'throw_commit', 'throw_release', 'throwaway',
  'scramble', 'step_up']);

/**
 * One line for the decision log: "1.68s: <sentence> [numbers]". The numbers come from the event's own data (the
 * evaluator's breakdown at that tick), so the explanation can never disagree with the decision.
 */
export function describeDecision(event) {
  if (!event) return '';
  const t = typeof event.t === 'number' && event.t === event.t ? event.t : 0;
  let s = `${t.toFixed(2)}s: ${event.text === undefined || event.text === null ? event.type : event.text}`;
  const d = event.data;
  if (d && typeof d.compProb === 'number') {
    s += ` [${d.throwType ? `${String(d.throwType).replace('_', ' ')} ` : ''}${d.dist} yd, ${d.flightTime}s flight; sep ${d.sep} -> ${d.projSep} yd at arrival; `
      + `completion ${pct(d.compProb)}, interception ${pct(d.intRisk)}${d.laneBlocked ? `, lane blocked by ${d.laneBlockerId}` : ''}; value ${d.expYards} yd x sticks ${d.sticks}; score ${d.score}]`;
  }
  return s;
}

/** The quarterback's decision events of a play, formatted (events: world.events or recording.events). */
export function decisionLog(events) {
  const out = [];
  for (let i = 0; i < events.length; i++) {
    if (QB_DECISION_EVENTS.indexOf(events[i].type) >= 0 || events[i].type === 'snap' || events[i].type === 'sack') out.push(describeDecision(events[i]));
  }
  return out;
}
