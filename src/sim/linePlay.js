// Line play: pass protection, pass rush and the pocket (SPEC section 6).
//
// Engine contract (three hooks plus init):
//   init(world)                 once after createWorld: protection assignments from the PRE-SNAP picture
//                               (player.brain.lp, world.line), rush lanes for the rushers.
//   updateBlockers(world)       engine step 3: intents / states of the five linemen, role 'block' players and
//                               check_release backs who are still in protection.
//   updateRushers(world)        engine step 4: intents / states of every defender whose assignment satisfies
//                               coverages.isRusher() once his delay has elapsed.
//   resolveEngagements(world)   engine step 6: the contact resolver. Lock-ups, the continuous block / rush contest,
//                               displacement of engaged bodies (kinematics.pushPlayer only), sheds, the pocket and
//                               pressure telemetry, QB contact (sack / missed sack / hit).
//
// PROTECTION (who blocks whom). At the snap the scheme (play.offense.protection.scheme) turns the defence's ALIGNMENT
// into responsibilities; after the snap blockers work from what they SEE (perception.observe: reaction-delayed):
//   man / max     big on big: each lineman takes the down defender over / nearest him (inside first); an uncovered
//                 lineman takes the nearest box linebacker; backs and tight ends take what is left, inside-out.
//                 'max' keeps every check_release player in for the whole play.
//   slide_l / _r  every lineman owns the gap to the slide side and blocks whoever shows there; the back takes the
//                 widest rusher away from the slide.
//   half_slide    the centre and the slide-side linemen zone their gaps, the other side is big on big, the back
//                 checks the man side.
//   block.rule 'man' + targetId: an individual assignment. It is strict: that blocker takes that man and nobody else.
// Each tick a small cost matching hands every perceived rusher to at most one free blocker. Costs carry the scheme
// (own man / own gap first), distance and an inside-out bias for backs. A blocker may only take a rusher who is not
// his pre-snap responsibility after his recognition time (blocking awareness, d.pickupAwareness): that is what makes
// second-level blitzers, stunts and pass-offs cost time, and what leaves a rusher FREE when the count is wrong.
// A lineman with nobody to block helps on the nearest engaged rusher (double team); a check_release back with nobody
// to block is released to routeRunner after his check time (hasBlockingDuty). Coming off a double team to a new
// rusher costs recognition time again, and a helper cannot stop a man he has not turned to.
// A blocker who has had less than SET_SEC on his man at contact is NOT SET (rusher.brain.lp.unset 0..1): he concedes a
// head start and part of his anchor / mirror for about a second; one who turns at the very last instant to a rusher
// arriving at speed does not stop him at all (rush_win 'unseen'). This is where blocking awareness is paid for.
// A back meets his blitzer ON the rusher -> quarterback line a couple of yards in front of the quarterback.
//
// RUSH. Get-off after a reaction time, a track through the assigned lane, then to the quarterback as he is PERCEIVED
// (delayed). A contain rusher keeps outside leverage and closes to the quarterback's upfield shoulder. Nobody in the
// way = a straight sprint (integrity rule 6). A loose rusher works around a pile (bodies already locked up) instead
// of running into its back, and one wedged against the shoulder of somebody else's block knifes through the gap
// (the occupied pair gives way at a rate set by his power against the blocker's anchor). When the ball comes out a
// rusher who is nearly home finishes his rush for a moment (the late hit); the others turn and chase the ball.
//
// THE CONTEST (resolveEngagements, true positions: contact is physical). No dice per rep. Every tick, for a locked pair:
//   bull rush   powerRush (pmv, str, mass) x momentum at contact x fatigue  vs  anchor (anc, str, mass): the force ratio
//               sets how fast the PAIR is driven toward the quarterback.
//   finesse     finesseRush (fmv, acc, agi) vs mirrorSkill (ftw, agi): the rusher works toward the blocker's edge; the
//               blocker slides to stay square. Lateral offset beyond the blocker's reach = the edge is lost.
//   shed        progress accumulates at shedRate (bsh, str) x (move skill / blocker technique)^k, faster with leverage
//               (edge) or while the blocker is being walked back. A stalled rusher counters with his other move:
//               he keeps COUNTER_KEEP of his progress and gains a short change-up edge that the blocker's awareness
//               reduces.
// One seeded draw per lock-up (rep quality, a few percent, scaled by play.variance.rush) plus the per-play
// player.variance.rush are the only randomness. A second blocker adds his resistance (double team).
// The blocker is kept on the rusher -> quarterback line at body contact distance, so pairs never interpenetrate.
//
// POCKET. world.qb.pressure / metrics.qbPressure (0..1) and world.line.pocket (see pocketInfo) are GROUND TRUTH; the
// quarterback brain applies its own perception (pocket awareness, blind side) on top. Per rusher: metrics.rusherDist,
// rusherTime (s to the quarterback), rusherFree (loose with nobody in his path; a blocker must stay in the path for
// COVER_CONFIRM_TICKS to take a loose rusher off the read).
//
// QUARTERBACK CONTACT. A loose defender within reach (d.tackleRange x P.sackRange, never less than body contact) of a
// quarterback holding the ball behind the line: one seeded draw against a probability built from tackleSkill,
// hitPower x closing speed, the quarterback's breakTackle / elusiveness, whether he is mid-throw and whether he saw
// it coming -> sack (endPlay), missed sack (the rusher's momentum carries him by), or qb_hit while throwing. A
// defender arriving within QB_HIT_WINDOW_TICKS of the release still hits him (qbHitTick).
//
// Reads:  alignments, own-team state, opponents through perception in the two brain hooks, d.{passBlockPower, anchor,
//         mirrorSkill, pickupAwareness, powerRush, finesseRush, shedRate, pursuitAngleSkill, tackleSkill, hitPower,
//         tackleRange, bodyRadius, reach, reactionTime, staminaSusceptibility}, player.variance.rush, the QB's
//         d.{breakTackle, elusiveness}, world.P.sackRange, world.P.blockStrengthScale (mirror; rushWinRateScale /
//         blockStrengthScale are otherwise already inside player.d; contactSlowdown acts in kinematics;
//         pressureSensitivity belongs to the quarterback: d.pressurePenalty, read by ball.js / qbBrain).
// Writes: intent / state / brain.lp of blockers and rushers, player.engagedWith (symmetric), positions through
//         pushPlayer, velocity of locked bodies (zeroed), world.qb.pressure, world.line, metrics.{rusherDist,
//         rusherTime, rusherFree, qbPressure}, stats.{pressureTick, pocketEndTick, pressured, sacked, qbHit, tacklerIdx}.
// Events: pressure, rush_win, block_win, qb_hit, sack (+ endPlay), missed_tackle (a missed sack).

import { DT, OFFENSE_COUNT, secondsToTicks } from '../core/constants.js';
import { rngGauss, rngNext } from '../core/rng.js';
import { isRusher } from '../defense/coverages.js';
import { setIntent, arriveIntent, stopIntent, pushPlayer } from './kinematics.js';
import { observe, observeAt, ballObservation, observeFlags, releasePerceived, FLAG_WINDUP } from './perception.js';
import { emit, endPlay } from './events.js';
import { isReleased } from './routeRunner.js';

// ---------------------------------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------------------------------

/** How far behind his stance a pass blocker sets (yd). */
export const PASS_SET_DEPTH = 1.2;
/** A lineman picks up a rusher he sees within this distance (yd); backs look further (BACK_PICKUP_RANGE). */
export const PICKUP_RANGE = 7;
export const BACK_PICKUP_RANGE = 10;
/** A blocker closing on a rusher steps this far (yd) toward him along the rusher -> quarterback line. */
export const MIRROR_OFFSET = 0.7;
/** Gap (yd) beyond the two body radii at which a rusher and a blocker lock up. */
export const ENGAGE_GAP = 0.35;
/** An engagement breaks when the bodies drift this far apart (yd). */
export const DISENGAGE_DIST = 1.9;
/** Reference: seconds an evenly matched one-on-one block holds on average (the contest is tuned around it). */
export const BASE_SHED_SEC = 3.0;
/** A beaten blocker cannot re-engage for this long (ticks). */
export const BEATEN_TICKS = 90;
/** world.qb.pressure at which the 'pressure' event fires and stats.pressured is set. */
export const PRESSURE_EVENT_LEVEL = 0.5;
/** A free rusher this close (yd) is full pressure; PRESSURE_FAR and beyond is none (distance part of the metric). */
export const PRESSURE_NEAR = 1.5;
export const PRESSURE_FAR = 6;
/** A free rusher this many seconds from the quarterback is full pressure / no pressure (time part of the metric). */
export const PRESSURE_TIME_NEAR = 0.25;
export const PRESSURE_TIME_FAR = 1.15;
/** Pocket integrity below this, or pressure above POCKET_BROKEN_PRESSURE, ends the pocket (stats.pocketEndTick). */
export const POCKET_BROKEN_INTEGRITY = 0.3;
export const POCKET_BROKEN_PRESSURE = 0.8;
/** A blocker stalemating a rusher this long (s) with little shed progress is credited a block_win. */
export const BLOCK_WIN_SEC = 2.5;
/** A rusher re-thinks his move this often (s); a counter keeps COUNTER_KEEP of his shed progress. */
export const COUNTER_SEC = 1.1;
export const COUNTER_KEEP = 0.7;
/**
 * He counters when he is gaining less than COUNTER_STALL shed per second and his other move is not hopeless (its
 * expected time is within COUNTER_ALT of the current one). The change-up is worth COUNTER_SURPRISE (x what the
 * blocker's awareness leaves of it) for about COUNTER_TAU seconds.
 */
export const COUNTER_STALL = 0.22;
export const COUNTER_ALT = 1.6;
export const COUNTER_SURPRISE = 0.3;
export const COUNTER_TAU = 0.9;
/** A defender arriving within this long after the release still hits the quarterback (ticks). */
export const QB_HIT_WINDOW_TICKS = 18;
/** After a missed sack the rusher cannot try again for this long (ticks). */
export const MISSED_SACK_TICKS = 45;

// --- contest tuning (see DECISIONS.md "Line play") ---
const PUSH_SPEED = 2.4; // yd/s of pocket collapse per unit of force ratio above PUSH_THRESH
const PUSH_THRESH = 0.74; // bull-rush force ratio a blocker absorbs without giving ground
const PUSH_MAX = 1.3;
const FINESSE_PUSH = 0.4; // share of the bull-rush drive a finesse rusher still generates
const LAT_THRESH = 0.85; // finesse ratio below which the blocker mirrors everything
const LAT_SPAN = 0.5; // ... and LAT_THRESH + LAT_SPAN is the ratio at which the rusher turns the corner outright
const LAT_SPEED = 0.8; // yd/s at which the lateral offset moves toward what that ratio is worth
const RECENTER = 0.9; // yd/s (x mirror skill) at which a blocker squares up a rusher who is not working an edge
const SHED_K = 0.28; // shed progress per second per unit shedRate at an even match
const SHED_EXP = 1.7; // steepness of (move skill / blocker technique)
const MISMATCH_CAP = 1.7; // a total mismatch is not worth more than this skill ratio in the shed
const PUSH_SHED = 0.3; // extra shed rate per yd/s the blocker is being walked back
const RIP_START = 0.6; // shed progress at which a rusher starts to rip past (works to the edge whatever the move)
const RIP_SPEED = 1.6; // yd/s
const MOM_GAIN = 0.055; // bull-rush bonus per yd/s of closing speed at contact
const MOM_TAU = 0.55; // s, decay of that bonus
const HELP_SHARE = 0.6; // share of a second blocker's resistance that adds to a double team
const FATIGUE_POWER = 0.3; // strength lost at full fatigue (x staminaSusceptibility)
const REP_SIGMA = 0.16; // 1-sigma rep-quality spread at play.variance.rush = 1
const EDGE_FRAC = 0.82; // lateral offset (share of the contact distance) at which a blocker has lost the edge
const CONTACT_EASE = 0.04; // yd per tick the pair is eased to exact body contact
const HELP_RANGE = 2.6; // a free lineman helps on an engaged rusher within this distance (yd)
const OL_LATERAL = 3.2; // a lineman does not chase a rusher who is not his further than this laterally (yd)
const BLOCK_LEAD_SEC = 0.12; // a blocker sets to where the rusher is about to be
const RECOG_MIN = 0.04; // s: recognition time of a rusher who is not his own, at perfect awareness ...
const RECOG_SPAN = 0.75; // ... plus this at none (d.pickupAwareness, from bwr)
const HELP_PASSOFF = 0.7; // share of his recognition time a helper needs to come off a double team
const BLOWBY_UNSET = 0.7; // a blocker this unprepared (0..1) ...
const BLOWBY_SPEED = 3.5; // ... does not stop a rusher closing at least this fast (yd/s)
const UNSET_HEADSTART = 0.75; // shed progress a fully unset blocker concedes at contact
/** Run blocking once the ball is out: seconds a blocker sustains the block he has (see updateEngagements). */
export const SUSTAIN_BASE = 0.0;
export const SUSTAIN_POWER = 1.0;
export const SUSTAIN_SHED = 0.65;
export const SUSTAIN_MAX = 1.2;
const SLANT_MAX = 1.0; // yd a down lineman's rush lane may be from where he is lined up (see ensureRushLp)
const FINISH_DIST = 5; // a loose rusher this close to the quarterback when he sees the ball come out (yd) ...
const FINISH_TICKS = 24; // ... keeps coming this long before he turns to the ball
const UNSEEN_SHARE = 0.5; // share of his blocking width that stops a rusher he has not recognised
const SET_SEC = 0.45; // a blocker needs this long on a man before contact to be set for him ...
const UNSET_LOSS = 0.5; // ... caught earlier he gives up this share of his anchor / mirror at first (x how unset) ...
const UNSET_TAU = 1.0; // ... recovering over this many seconds
const AVOID_LOOK = 1.9; // a loose rusher looks this far down his path for a pile to go around (yd)
const AVOID_MARGIN = 0.1; // clearance beyond the two body radii (yd)
const AVOID_KEEP_TICKS = 24; // he sticks with the side he chose this long
const AVOID_MIN_DIST = 1.6; // no side-stepping this close to the quarterback: go get him
const SPLIT_GAP = 0.08; // a loose rusher this close (beyond the radii) to an occupied blocker is wedged on him (yd)
const SPLIT_STEP = 0.02; // yd per tick the occupied pair gives way at even power / anchor
const SACK_TOUCH = 0.08; // yd beyond the two body radii that always counts as contact with the quarterback
const EST_LEAD_SHARE = 0.3; // a back's dead reckoning never leads the rusher by more than this share of the gap
const BACK_SET_DIST = 2.6; // a back in protection meets his man this far in front of the quarterback (yd)
const KICK_LEAD = 0.8; // yd a lineman keeps between the rusher and the quarterback while he sets
const SLIDE_STEP = 0.6; // lateral first step of a sliding lineman (yd)
const DOWN_DEPTH = 2.0; // a defender aligned this close to the ball (yd) counts as "on the line"
const BOX_DEPTH = 7.5; // ... and this close as a box linebacker (a potential blitzer)
const THREAT_OBS_TICKS = 10; // the protection reads who is coming from the picture 1/6 s ago
const SLIDE_BACK_YD = 3.4; // an uncovered slide blocker comes back for a rusher at most this far behind his gap (yd) ...
const SLIDE_BACK_COST = 2.5; // ... as a worse fit than anything in front of him
const SWAP_FIT_MAX = 9; // a lineman takes over the back's rusher only when his own cost for that man is below this
const DECLARE_BY_DEPTH = true; // the protection count ranks box defenders by depth as well as lateral offset
const DECLARE_DEPTH_W = 0.5; // a yard of depth off the ball counts as this much lateral offset in that ranking
/** Phase 5 final: for DL_DECLARE_TICKS (1.0 s) a down lineman stays a counted rusher until he is seen dropping out (moving off the line faster than DROP_OUT_SPEED yd/s, or DROP_OUT_YD beyond a line alignment). */
export const DL_STAYS_DECLARED = true;
const DROP_OUT_SPEED = 1.5;
const DROP_OUT_YD = 1.5;
const DL_DECLARE_TICKS = 60;
const DECLARE_TICKS = 36; // by 0.6 s a man on the line has shown whether he is rushing
const GETOFF_FRAC = 0.8; // share of his reaction time a rusher needs to get off on the snap
const LANE_DEPTH = 0.4; // rush-lane landmark this far behind the line (yd)
const COVER_HALF = 0.9; // a blocker within this lateral distance of a rusher's path is "in his way" (yd)
const ENGAGED_NEAR = 1.5; // a locked-up rusher this close is felt (pocket collapse), ENGAGED_FAR is not
const ENGAGED_FAR = 3.6;
const ENGAGED_MAX = 0.55;
const FRONT_TAN = Math.tan(0.45); // half-angle of the 'front' sector (rad)
const FRONT_HALF_WIDTH = 1.0; // a rusher less than this to either side of the quarterback is in his face (yd)
const COVERED_SHARE = 0.12; // threat of a loose rusher who still has a blocker in his path
const PILE_HALF = 0.6; // a locked-up blocker fills this much of a loose rusher's path to either side (yd)
const COVER_CONFIRM_TICKS = 9; // once loose, a rusher is "covered" again only after a blocker has been in his path this long
const COVERED_MIN_DIST = 2.2; // ... closer than this nobody is "in his path" any more: he is on the quarterback
const CLEAR_TICKS = 30; // a beaten blocker is turned out of the rusher's path for this long ...
const CLEAR_STEP = 0.045; // ... at this many yards per tick
const BIG = 1e9;
const W = 32; // column stride of the blocker x rusher cost matrix

const OBS = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const OBS2 = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const BOBS = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, released: false, state: '', holder: -1, lookX: 0, lookY: 0, age: 0, ticks: 0 };
const COST = new Float64Array(OFFENSE_COUNT * W);
const COST0 = new Float64Array(OFFENSE_COUNT * W); // the matrix before the greedy match consumed it
const TAKEN = new Uint8Array(W); // rusher idx -> matched this tick
const BT = new Int8Array(W); // blocker idx -> rusher idx matched this tick (-1 none)
const AVAIL = new Uint8Array(W);
const THREAT = new Uint8Array(W);
const HELPED = new Int8Array(W); // rusher idx -> helper idx (-1 none)
const EST = { x: 0, y: 0 };
const RATES = { ratioP: 1, ratioF: 1, rateP: 0, rateF: 0, baseF: 0, anchorEff: 1, mirrorEff: 1, tP: 0, tF: 0 };

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function r2(v) {
  const r = Math.round(v * 100) / 100;
  return r === 0 || r !== r ? 0 : r;
}

function fnum(v, d) {
  return typeof v === 'number' && v === v ? v : d;
}

// ---------------------------------------------------------------------------------------------------------------------
// World-level line state
// ---------------------------------------------------------------------------------------------------------------------

function makePocket() {
  return {
    pressure: 0, // 0..1 ground truth (same as world.qb.pressure)
    integrity: 1, // 0..1: room left in the protected area
    side: 'none', // where the biggest threat is: 'front' | 'left' | 'right' | 'none' (offense's left = +y)
    kind: 'none', // 'interior' | 'edge' | 'none'
    dirX: 0, // unit vector quarterback -> biggest threat
    dirY: 0,
    front: 0, // pressure by sector, 0..1
    left: 0,
    right: 0,
    depth: 8, // yd to the nearest rusher in front
    widthL: 8, // yd to the nearest rusher on the left / right
    widthR: 8,
    freeCount: 0, // loose rushers with nobody in their path
    nearestFreeIdx: -1,
    nearestFreeDist: -1,
    minTimeToQb: -1, // s, the soonest loose rusher (-1 none)
    topIdx: -1, // the biggest single threat
    rushers: 0,
    blockers: 0,
  };
}

function schemeOf(world) {
  const o = world.play && world.play.offense;
  const s = o && o.protection && o.protection.scheme;
  return typeof s === 'string' ? s : 'man';
}

function lineOf(world) {
  return world.line || init(world);
}

function ensureMetrics(world) {
  const m = world.metrics;
  if (!m) return null;
  if (!m.rusherTime || !m.rusherFree) {
    m.rusherTime = [];
    m.rusherFree = [];
    for (let i = 0; i < world.players.length; i++) {
      m.rusherTime.push(-1);
      m.rusherFree.push(0);
    }
  }
  return m;
}

function gapYOf(world, line, lane) {
  const parts = String(lane).split('_');
  const s = parts[1] === 'L' ? 1 : -1;
  const c = line.centerY;
  // linemen on that side of the centre, inside-out
  let g = NaN;
  let t = NaN;
  let te = NaN;
  for (let i = 0; i < OFFENSE_COUNT; i++) {
    const p = world.players[i];
    const off = (p.homeY - c) * s;
    if (off < 0.4) continue;
    if (p.pos === 'OL') {
      if (!(off >= (g - c) * s)) {
        t = g;
        g = p.homeY;
      } else if (!(off >= (t - c) * s)) t = p.homeY;
    } else if (p.onLine && p.brain.lp && p.brain.lp.core && !(off >= (te - c) * s)) te = p.homeY;
  }
  if (g !== g) g = c + s * 1.1;
  if (t !== t) t = g + s * 1.1;
  if (te === te && (te - t) * s < 0.3) te = NaN;
  if (parts[0] === 'A') return (c + g) / 2;
  if (parts[0] === 'B') return (g + t) / 2;
  if (parts[0] === 'C') return te === te ? (t + te) / 2 : t + s * 0.8;
  return (te === te ? te : t) + s * 1.8;
}

function ensureRushLp(world, line, r) {
  let lp = r.brain.lp;
  if (lp && lp.rush) return lp;
  const a = r.assignment || {};
  const lane = typeof a.lane === 'string' ? a.lane : '';
  const side = lane.indexOf('_L') > 0 ? 1 : lane.indexOf('_R') > 0 ? -1 : r.y >= line.centerY ? 1 : -1;
  // His lane landmark. A man on the line of scrimmage gets off into the gap he is lined up on: the called lane is
  // honoured up to SLANT_MAX yd from his alignment (a front that has shifted to an unbalanced line keeps its lane
  // NAMES; a longer move across a blocker's face is a stunt and has to be called as one - assignment.stunt).
  let laneY = lane ? gapYOf(world, line, lane) : r.y;
  // (interior lanes only: an end's C-gap / contain lane is a path around the tackle, not a gap he lines up in)
  if (r.x - world.losX <= DOWN_DEPTH && (lane.charAt(0) === 'A' || lane.charAt(0) === 'B')) laneY = clamp(laneY, r.y - SLANT_MAX, r.y + SLANT_MAX);
  lp = {
    rush: true,
    laneY,
    side,
    contain: !!a.contain,
    phase: 0, // 0 = to the lane landmark, 1 = to the quarterback
    getoff: Math.max(1, Math.round((fnum(r.d.reactionTime, 0.3) * GETOFF_FRAC) / DT)),
    engTick: -1,
    shed: 0,
    s: 1, // which way he works around the blocker (sign along the pair's lateral axis)
    mom: 0,
    rep: 1,
    unset: 0, // 0..1: how unprepared his blocker was at contact (late recognition)
    ctr: 0, // edge a counter move gave him (the blocker was sitting on the other move), decaying from ctrTick
    ctrTick: -1,
    ctrNow: 0,
    move: 'power',
    cTick: 0,
    cNext: 0,
    counters: 0,
    cShed: 0,
    wins: 0,
    past: -1, // the blocker he has just beaten (cleared out of his path for a moment)
    bw: false,
    freeTick: -1,
    missUntil: -1,
    cov: COVER_CONFIRM_TICKS, // consecutive ticks with a blocker in his path (starts covered: the line is in front of him)
    relTick: -1, // when he saw the ball come out
    stuntY: NaN, // lane landmark of assignment.stunt, resolved on first use
    avSide: 0, // which way he is working around a pile (0 = not)
    avUntil: -1,
  };
  r.brain.lp = lp;
  return lp;
}

/**
 * Engine hook. Reads the scheme and the pre-snap alignment and writes
 *   world.line = { scheme, slide (+1 left / -1 right / 0), half, max, centerY, boxHalf, down[idx], box[idx], since[idx], pocket }
 *   blocker.brain.lp = { core, kind: 'man' | 'zone' | 'back', strict, manIdx, gapY, setX, setY, tgt, help, ... }
 *   rusher.brain.lp  = { rush: true, laneY, side, contain, phase, move, shed, ... }
 */
export function init(world) {
  const players = world.players;
  const n = players.length;
  const scheme = schemeOf(world);
  let dir = 0;
  let half = false;
  if (scheme === 'slide_l') dir = 1;
  else if (scheme === 'slide_r') dir = -1;
  else if (scheme === 'half_slide_l') { dir = 1; half = true; } else if (scheme === 'half_slide_r') { dir = -1; half = true; }
  const line = {
    scheme, slide: dir, half, max: scheme === 'max', centerY: world.ballY, boxHalf: 2.5,
    down: [], box: [], since: [], pocket: makePocket(), hitTick: -1,
  };
  world.line = line;
  for (let i = 0; i < n; i++) {
    line.down.push(0);
    line.box.push(0);
    line.since.push(-1);
  }
  ensureMetrics(world);

  // --- the offensive line as it is aligned
  const ol = [];
  let best = Infinity;
  for (let i = 0; i < OFFENSE_COUNT && i < n; i++) {
    const p = players[i];
    if (p.homeX === undefined) p.homeX = p.x;
    if (p.homeY === undefined) p.homeY = p.y;
    if (p.pos !== 'OL') continue;
    ol.push(p);
    const off = Math.abs(p.homeY - world.ballY);
    if (off < best) {
      best = off;
      line.centerY = p.homeY;
    }
  }
  ol.sort((a, b) => Math.abs(a.homeY - line.centerY) - Math.abs(b.homeY - line.centerY) || a.idx - b.idx);
  for (let i = 0; i < ol.length; i++) line.boxHalf = Math.max(line.boxHalf, Math.abs(ol[i].homeY - line.centerY));
  const cY = line.centerY;

  // --- who is on the line / in the box (public alignment)
  const downList = [];
  const boxList = [];
  for (let i = OFFENSE_COUNT; i < n; i++) {
    const p = players[i];
    const dx = p.x - world.losX;
    const dy = Math.abs(p.y - cY);
    if (dx <= DOWN_DEPTH && dy <= line.boxHalf + 4.5) {
      line.down[i] = 1;
      downList.push(p);
    } else if (dx <= BOX_DEPTH && dy <= line.boxHalf + 3.5) {
      line.box[i] = 1;
      boxList.push(p);
    }
  }
  const insideOut = (a, b) => Math.abs(a.y - cY) - Math.abs(b.y - cY) || a.idx - b.idx;
  // Box defenders are counted nearest threat first (DECLARE_BY_DEPTH): a linebacker walked up to 2.5 yd is declared
  // before a safety 7 yd deep who happens to stand closer to the centre line. Public pre-snap alignment only.
  const threatOrder = (a, b) => declareDist(a.y - cY, a.x - world.losX) - declareDist(b.y - cY, b.x - world.losX) || a.idx - b.idx;
  downList.sort(insideOut);
  boxList.sort(DECLARE_BY_DEPTH ? threatOrder : insideOut);

  // --- blockers
  const backs = [];
  const taken = new Uint8Array(n);
  for (let i = 0; i < OFFENSE_COUNT && i < n; i++) {
    const p = players[i];
    if (p.pos === 'QB' || p.team !== 'O') continue;
    const isOl = p.pos === 'OL';
    if (!isOl && p.role !== 'block' && p.role !== 'check_release') continue;
    const core = isOl || (Math.abs(p.homeY - cY) < line.boxHalf + 4.5 && p.homeX >= world.losX - 9);
    const slideSide = dir !== 0 && (!half || (p.homeY - cY) * dir >= -0.01);
    let kind = isOl ? (slideSide ? 'zone' : 'man') : 'back';
    let manIdx = -1;
    let strict = false;
    const blk = p.block;
    if (blk && blk.rule === 'man' && blk.targetId !== undefined && world.byId) {
      const t = world.byId[blk.targetId];
      if (t !== undefined && t >= OFFENSE_COUNT) {
        manIdx = t;
        strict = true;
        taken[t] = 1;
        if (isOl) kind = 'man';
      }
    }
    const rel = p.route && p.route.releaseDelay > 0 ? p.route.releaseDelay : 0.9;
    const aw = clamp(fnum(p.d.pickupAwareness, 0.5), 0, 1);
    p.brain.lp = {
      core,
      kind,
      strict,
      manIdx,
      gapY: p.homeY + dir * 0.55,
      setX: isOl ? Math.min(p.homeX, world.losX - 0.5) - PASS_SET_DEPTH : p.onLine ? p.homeX - 0.8 : p.homeX,
      setY: p.homeY + (kind === 'zone' ? dir * SLIDE_STEP : 0),
      recog: Math.round(((1 - aw) * RECOG_SPAN + RECOG_MIN) / DT), // ticks to recognise a rusher who is not his own
      stay: p.role === 'block' || scheme === 'max',
      checkTicks: p.role === 'check_release' ? secondsToTicks(rel) : 0,
      tgt: -1,
      tgtTick: -1, // when he took his current target (how long he has had to set on him)
      cand: -1,
      candTick: 0,
      help: -1,
      beatenUntil: -1,
      duty: p.role !== 'check_release' || scheme === 'max',
      gone: false,
    };
    if (!isOl && core) backs.push(p);
  }

  // big on big: down defenders inside-out, each to the nearest free man-side lineman
  for (let k = 0; k < downList.length; k++) {
    const dfd = downList[k];
    if (taken[dfd.idx]) continue;
    if (half && (dfd.y - cY) * dir > -0.3) continue; // the slide side zones him
    let pick = null;
    let pd = 2.2;
    for (let j = 0; j < ol.length; j++) {
      const lp = ol[j].brain.lp;
      if (lp.kind !== 'man' || lp.strict || lp.manIdx >= 0) continue;
      const dd = Math.abs(ol[j].homeY - dfd.y);
      if (dd < pd) {
        pd = dd;
        pick = ol[j];
      }
    }
    if (pick) {
      pick.brain.lp.manIdx = dfd.idx;
      taken[dfd.idx] = 1;
    }
  }
  // uncovered man-side linemen declare the nearest box linebacker
  for (let j = 0; j < ol.length; j++) {
    const lp = ol[j].brain.lp;
    if (lp.kind !== 'man' || lp.strict || lp.manIdx >= 0) continue;
    let pick = null;
    let pd = DECLARE_BY_DEPTH ? Infinity : 3.5;
    for (let k = 0; k < boxList.length; k++) {
      const dfd = boxList[k];
      if (taken[dfd.idx] || (half && (dfd.y - cY) * dir > 0.5)) continue;
      const lat = Math.abs(ol[j].homeY - dfd.y);
      if (lat >= 3.5) continue;
      const dd = DECLARE_BY_DEPTH ? declareDist(lat, dfd.x - world.losX) : lat;
      if (dd < pd) {
        pd = dd;
        pick = dfd;
      }
    }
    if (pick) {
      lp.manIdx = pick.idx;
      taken[pick.idx] = 1;
    }
  }
  // backs and tight ends: inside-out through what is left
  backs.sort((a, b) => Math.abs(a.homeY - cY) - Math.abs(b.homeY - cY) || a.idx - b.idx);
  for (let j = 0; j < backs.length; j++) {
    const lp = backs[j].brain.lp;
    if (lp.strict) continue;
    let pick = null;
    if (dir !== 0 && !half) {
      // full slide: the widest man on the line away from the slide, then linebackers on that side
      let far = 0.5;
      for (let k = 0; k < downList.length; k++) {
        const dfd = downList[k];
        const off = (dfd.y - cY) * -dir;
        if (!taken[dfd.idx] && off > far) {
          far = off;
          pick = dfd;
        }
      }
      for (let k = 0; !pick && k < boxList.length; k++) if (!taken[boxList[k].idx] && (boxList[k].y - cY) * dir <= 0.5) pick = boxList[k];
    } else {
      // half slide: the slide side zones its own men, so the back looks at the man side only
      for (let k = 0; !pick && k < downList.length; k++) if (!taken[downList[k].idx] && (!half || (downList[k].y - cY) * dir < -0.3)) pick = downList[k];
      for (let k = 0; !pick && k < boxList.length; k++) if (!taken[boxList[k].idx] && (!half || (boxList[k].y - cY) * dir <= 0.5)) pick = boxList[k];
    }
    for (let k = 0; !pick && k < boxList.length; k++) if (!taken[boxList[k].idx]) pick = boxList[k];
    if (pick) {
      lp.manIdx = pick.idx;
      taken[pick.idx] = 1;
    }
  }

  // --- rushers
  for (let i = OFFENSE_COUNT; i < n; i++) {
    const r = players[i];
    if (isRusher(r.assignment)) ensureRushLp(world, line, r);
  }
  return line;
}

/** How far a box defender is from being a blocker's problem at the snap: lateral offset plus a share of his depth. */
function declareDist(lateral, depth) {
  return Math.abs(lateral) + DECLARE_DEPTH_W * Math.max(0, depth);
}

// ---------------------------------------------------------------------------------------------------------------------
// Protocol helpers (other modules)
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Is this offensive player a pass blocker right now? Linemen and role 'block' players always; a check_release back
 * until routeRunner releases him - and for as long as he is locked up or still has a rusher to pick up.
 */
export function isBlocker(player) {
  if (player.team !== 'O' || player.pos === 'QB') return false;
  if (player.pos === 'OL' || player.role === 'block') return true;
  if (player.role !== 'check_release') return false;
  if (!isReleased(player) || player.engagedWith >= 0) return true;
  const lp = player.brain ? player.brain.lp : null;
  return !!lp && !lp.gone && !!lp.duty && lp.tgt >= 0;
}

/**
 * Must this player stay in protection (integrity rule 7)? True while he is locked up, has a rusher to pick up, is in
 * max protection / has a 'block' role, or is still inside his check time. routeRunner must not release a
 * check_release back while this is true.
 */
export function hasBlockingDuty(world, idx) {
  const p = world.players[idx];
  if (!p || p.team !== 'O' || p.pos === 'QB') return false;
  if (p.engagedWith >= 0) return true;
  const lp = p.brain ? p.brain.lp : null;
  if (!lp) return p.pos === 'OL' || p.role === 'block';
  if (lp.gone) return false;
  if (p.pos === 'OL' || p.role === 'block' || lp.stay) return true;
  if (p.role !== 'check_release') return false;
  if (lp.tgt >= 0) return true;
  return world.tick - world.snapTick < lp.checkTicks;
}

/** Is this defender rushing the passer right now (rush / blitz assignment whose delay has elapsed)? */
export function isActiveRusher(world, player) {
  const a = player.assignment;
  if (player.team !== 'D' || !isRusher(a)) return false;
  const delay = typeof a.delay === 'number' ? a.delay : 0;
  return (world.tick - world.snapTick) * DT >= delay;
}

/** Is this blocker occupied with a rusher (locked up, closing on one, or helping on a double team)? */
export function isBlocking(player) {
  if (!player || player.team !== 'O') return false;
  if (player.engagedWith >= 0) return true;
  const lp = player.brain ? player.brain.lp : null;
  return !!lp && !lp.gone && (lp.tgt >= 0 || lp.help >= 0);
}

/** Current pocket pressure 0..1 (ground truth; what qbBrain reads and then filters through his own awareness). */
export function pressureOn(world) {
  return world.qb.pressure;
}

/**
 * Tick at which a defender got a hand on the quarterback while he was throwing or just after the release (-1 = he
 * was not hit). Public physical fact: ball.js / qbBrain may read it (the throw itself already sees
 * world.qb.pressure = 1 on the tick of a hit during the motion).
 */
export function qbHitTick(world) {
  return world.line ? world.line.hitTick : -1;
}

/** Alias of pressureOn. */
export function getPressure(world) {
  return world.qb.pressure;
}

/**
 * The pocket as it is right now (ground truth, refreshed by resolveEngagements every tick). Copies into `out`:
 *   pressure 0..1, integrity 0..1, side 'front' | 'left' | 'right' | 'none' (offense's left = +y), kind 'interior' |
 *   'edge' | 'none', dirX / dirY (unit vector quarterback -> biggest threat), front / left / right (pressure by
 *   sector), depth / widthL / widthR (yd of room), freeCount, nearestFreeIdx, nearestFreeDist, minTimeToQb (s, -1 none),
 *   topIdx, rushers, blockers.
 * The quarterback brain should delay / blur this with his pocket awareness (a blind-side rusher is felt later).
 */
export function pocketInfo(world, out) {
  const o = out || {};
  const p = lineOf(world).pocket;
  o.pressure = p.pressure;
  o.integrity = p.integrity;
  o.side = p.side;
  o.kind = p.kind;
  o.dirX = p.dirX;
  o.dirY = p.dirY;
  o.front = p.front;
  o.left = p.left;
  o.right = p.right;
  o.depth = p.depth;
  o.widthL = p.widthL;
  o.widthR = p.widthR;
  o.freeCount = p.freeCount;
  o.nearestFreeIdx = p.nearestFreeIdx;
  o.nearestFreeDist = p.nearestFreeDist;
  o.minTimeToQb = p.minTimeToQb;
  o.topIdx = p.topIdx;
  o.rushers = p.rushers;
  o.blockers = p.blockers;
  return o;
}

/**
 * Seconds until this rusher can reach the quarterback (ground truth estimate, refreshed every tick): the run for a
 * loose rusher, the remaining shed plus the run for a locked-up one. Infinity when he is not rushing.
 */
export function timeToQb(world, rusherIdx) {
  const m = world.metrics;
  const t = m && m.rusherTime ? m.rusherTime[rusherIdx] : -1;
  return t >= 0 ? t : Infinity;
}

/**
 * Nearest rusher who is not locked up with a blocker. out = { idx, dist } (idx -1, dist Infinity when none).
 * Ground truth (telemetry / the contact resolver); the QB brain should perceive rushers through perception.
 */
export function nearestFreeRusher(world, out) {
  const o = out || {};
  const q = world.players[world.qb.idx];
  let best = -1;
  let bestD = Infinity;
  for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
    const r = world.players[i];
    if (r.engagedWith >= 0 || r.state === 'down' || !isActiveRusher(world, r)) continue;
    const dx = r.x - q.x;
    const dy = r.y - q.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  o.idx = best;
  o.dist = bestD;
  return o;
}

/**
 * How high (yd) this defender's hands are right now - for batted balls at the line (ball.js / catch.js).
 * Hands come up when the quarterback's throwing motion is visible (state 'qb_windup' is public) or the ball is out:
 * a loose rusher can jump, a locked-up one gets one arm up. Otherwise the hands are in the fight.
 */
export function reachOf(world, idx) {
  const p = world.players[idx];
  if (!p || !p.d || p.state === 'down') return 0;
  const stand = fnum(p.d.standingReach, 2.7);
  // what HE has seen: the throwing motion / the ball in the air, one reaction time late (hands come up late too)
  const qi = world.qb.idx;
  let throwing = (observeFlags(world, idx, qi) & FLAG_WINDUP) !== 0;
  if (!throwing && (world.ball.state === 'air' || world.ball.state === 'loose')) throwing = releasePerceived(world, idx);
  if (!throwing) return stand * 0.75;
  if (p.engagedWith >= 0) return stand * 0.94;
  return stand + (fnum(p.d.jumpReach, stand + 0.8) - stand) * 0.7;
}

/**
 * Who blocks whom right now (UI overlay). New array of
 *   { blockerIdx, blockerId, kind, strict, manId (pre-snap responsibility), targetId (rusher he is on now),
 *     helpId (double team), engagedId, gapY (zone blockers), inProtection }.
 */
export function protectionAssignments(world) {
  const out = [];
  const players = world.players;
  lineOf(world);
  const id = (i) => (i >= 0 && players[i] ? players[i].id : null);
  for (let i = 0; i < OFFENSE_COUNT && i < players.length; i++) {
    const p = players[i];
    const lp = p.brain ? p.brain.lp : null;
    if (!lp || lp.rush || p.team !== 'O') continue;
    out.push({
      blockerIdx: i,
      blockerId: p.id,
      kind: lp.kind,
      strict: lp.strict,
      manId: id(lp.manIdx),
      targetId: id(p.engagedWith >= 0 ? p.engagedWith : lp.tgt),
      helpId: id(lp.help),
      engagedId: id(p.engagedWith),
      gapY: lp.kind === 'zone' ? lp.gapY : null,
      inProtection: lp.core && !lp.gone,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Blockers
// ---------------------------------------------------------------------------------------------------------------------

function qbHolds(world) {
  const b = world.ball;
  return b.state === 'held' && b.carrier === world.qb.idx;
}

function ballGone(world) {
  const b = world.ball;
  return b.state === 'air' || b.state === 'loose' || (b.state === 'held' && b.carrier >= 0 && b.carrier !== world.qb.idx);
}

// Is this offensive player part of the protection this tick?
function protecting(p) {
  const lp = p.brain.lp;
  if (!lp || lp.rush || !lp.core || p.state === 'down') return false;
  if (p.pos === 'OL' || p.role === 'block') return true;
  return p.role === 'check_release' && !lp.gone;
}

// Which defenders does the protection currently count as coming? From the public picture THREAT_OBS_TICKS ago:
// a man who lined up on the line and has not dropped out, anybody who has reached the line, anybody closing downhill.
function markThreats(world, line) {
  const players = world.players;
  const n = players.length;
  const los = world.losX;
  const cY = line.centerY;
  const wide = line.boxHalf + 3.5;
  for (let i = OFFENSE_COUNT; i < n; i++) {
    const p = players[i];
    let th = 0;
    if (p.state !== 'down') {
      if (p.engagedWith >= 0) th = 1;
      else {
        observeAt(world, i, THREAT_OBS_TICKS, OBS);
        const dx = OBS.x - los;
        const dy = Math.abs(OBS.y - cY);
        if (line.down[i]) {
          // a man on the line counts until it is clear he is not coming: by DECLARE_TICKS a rusher has crossed the
          // line or is driving downhill; a defender who is still sitting there is covering somebody
          if (world.tick - world.snapTick < DECLARE_TICKS) th = dx <= DOWN_DEPTH + 0.6 ? 1 : 0;
          // (phase 5 final) a down LINEMAN (end / tackle: his position is public) is a rusher until he is SEEN
          // dropping out - backing off the line or already deep. Before this a lineman slow off the ball (Reaction
          // 25: still in his stance at 0.6 s) stopped counting, his blocker's clock on him restarted when he did
          // come, and the blocker was "not set" for a man he had been staring at since the snap: Reaction 25 gave
          // 36 sacks and 249 pressures in 400 snaps against 9 and 88 at Reaction 50.
          // (for DL_DECLARE_TICKS: a lineman still standing on the line 1 s after the snap is not rushing)
          else if (DL_STAYS_DECLARED && (p.pos === 'DE' || p.pos === 'DT') && world.tick - world.snapTick < DL_DECLARE_TICKS) th = dy <= wide + 4 && OBS.vx < DROP_OUT_SPEED && dx <= DOWN_DEPTH + DROP_OUT_YD ? 1 : 0;
          else th = dy <= wide + 4 && (dx < 0.6 || (dx <= DOWN_DEPTH + 0.6 && OBS.vx < -1.5)) ? 1 : 0;
        }
        else if (dx < 0.8 && dy < wide + 1.5) th = 1;
        else if (dx < BOX_DEPTH && OBS.vx < -3 && Math.abs(OBS.y + OBS.vy * 0.5 - cY) < wide) th = 1;
        if (!th && line.since[i] >= 0 && dx < 0.8) th = 1; // already in the backfield: still coming
      }
    }
    THREAT[i] = th;
    if (th) {
      if (line.since[i] < 0) line.since[i] = line.down[i] ? world.snapTick : world.tick;
    } else line.since[i] = -1;
  }
}

function estimate(world, bIdx, tIdx) {
  observe(world, bIdx, tIdx, OBS);
  // dead reckoning from the delayed picture. A back meeting a blitzer at speed never leads him by more than a share
  // of the gap between them: a rusher who is about to arrive is blocked where he IS, not where a straight line says
  // he will be after running through (linemen set at arm's length, where the full lead is what keeps them in front)
  const b = world.players[bIdx];
  let lx = OBS.vx * (OBS.age + BLOCK_LEAD_SEC);
  let ly = OBS.vy * (OBS.age + BLOCK_LEAD_SEC);
  const ll = lx * lx + ly * ly;
  const gx = OBS.x - b.x;
  const gy = OBS.y - b.y;
  const cap = EST_LEAD_SHARE * EST_LEAD_SHARE * (gx * gx + gy * gy);
  if (b.pos !== 'OL' && ll > cap && ll > 1e-9) {
    const k = Math.sqrt(cap / ll);
    lx *= k;
    ly *= k;
  }
  EST.x = OBS.x + lx;
  EST.y = OBS.y + ly;
  return EST;
}

function pairCost(world, line, b, lp, t, q) {
  const own = lp.manIdx === t;
  if (lp.strict && !own) return BIG;
  const isOl = b.pos === 'OL';
  let recog = lp.recog;
  if (own) recog = line.down[t] ? 0 : Math.round(recog * 0.4);
  else if (lp.kind === 'zone') recog = line.down[t] ? 0 : Math.round(recog * 0.6);
  if (world.tick - line.since[t] < recog) return BIG;
  const e = estimate(world, b.idx, t);
  const dx = e.x - b.x;
  const dy = e.y - b.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist > (isOl ? PICKUP_RANGE : BACK_PICKUP_RANGE)) return BIG;
  if (isOl && !own && Math.abs(dy) > OL_LATERAL) return BIG;
  const tqx = e.x - q.x;
  const tqy = e.y - q.y;
  const bqx = b.x - q.x;
  const bqy = b.y - q.y;
  const dqT = Math.sqrt(tqx * tqx + tqy * tqy);
  if (dqT < Math.sqrt(bqx * bqx + bqy * bqy) - 1.2) return BIG; // he is already past: cannot get back in front
  let cost = dist;
  if (lp.kind === 'man') {
    if (own) cost -= 6;
  } else if (lp.kind === 'zone') {
    const off = e.y - lp.gapY;
    if (off * line.slide < -1.4) {
      // behind his slide: the next man's gap (or the back's) - until the rush has declared. A slide man whose own
      // gap has stayed empty then looks back for work: the nearest rusher coming through behind him.
      if (world.tick - world.snapTick < DECLARE_TICKS || off * line.slide < -SLIDE_BACK_YD) return BIG;
      cost += SLIDE_BACK_COST;
    }
    cost += 1.2 * Math.abs(off);
    if (Math.abs(off) < 1.0) cost -= 4;
  } else {
    if (own) cost -= 4;
    cost += 0.35 * Math.abs(e.y - line.centerY) + 0.15 * dqT; // scan inside-out, most dangerous first
  }
  if (lp.tgt === t) cost -= 3.5; // commitment: a pickup already made is not traded tick by tick
  return cost;
}

/**
 * Engine step 3. Reads who is coming (delayed public picture), matches rushers to free blockers by scheme, and writes
 * intents: step into the rusher -> quarterback line, help on a double team, or hold the pass set.
 */
export function updateBlockers(world) {
  const phase = world.phase;
  if (phase !== 'live' && phase !== 'ball_in_air') return;
  const line = lineOf(world);
  const players = world.players;
  const n = players.length;
  const q = players[world.qb.idx];
  const tick = world.tick;
  const gone = ballGone(world);
  const nOff = n < OFFENSE_COUNT ? n : OFFENSE_COUNT;

  markThreats(world, line);

  // --- who is available
  for (let i = 0; i < nOff; i++) {
    const p = players[i];
    BT[i] = -1;
    AVAIL[i] = 0;
    if (p.team !== 'O' || p.pos === 'QB') continue;
    const lp = p.brain.lp;
    if (!lp || lp.rush) continue;
    if (p.role === 'check_release' && !lp.gone && isReleased(p) && p.engagedWith < 0 && !(lp.duty && lp.tgt >= 0)) {
      lp.gone = true; // out on his route: routeRunner owns him from here
      lp.tgt = -1;
      lp.help = -1;
    }
    if (!protecting(p)) continue;
    if (p.engagedWith >= 0 || lp.beatenUntil > tick || gone) continue;
    AVAIL[i] = 1;
  }

  // --- match loose rushers to free blockers
  for (let i = 0; i < nOff; i++) {
    const row = i * W;
    for (let t = OFFENSE_COUNT; t < n; t++) COST[row + t] = BIG;
    if (!AVAIL[i]) continue;
    const b = players[i];
    for (let t = OFFENSE_COUNT; t < n; t++) {
      if (!THREAT[t] || players[t].engagedWith >= 0) continue;
      COST[row + t] = pairCost(world, line, b, b.brain.lp, t, q);
    }
  }
  for (let i = 0; i < nOff; i++) {
    const row = i * W;
    for (let t = OFFENSE_COUNT; t < n; t++) COST0[row + t] = COST[row + t];
  }
  for (let t = OFFENSE_COUNT; t < n; t++) TAKEN[t] = 0;
  for (;;) {
    let bi = -1;
    let ti = -1;
    let bc = BIG * 0.5;
    for (let i = 0; i < nOff; i++) {
      if (!AVAIL[i] || BT[i] >= 0) continue;
      const row = i * W;
      for (let t = OFFENSE_COUNT; t < n; t++) {
        const c = COST[row + t];
        if (c < bc) {
          bc = c;
          bi = i;
          ti = t;
        }
      }
    }
    if (bi < 0) break;
    BT[bi] = ti;
    TAKEN[ti] = 1;
    for (let i = 0; i < nOff; i++) COST[i * W + ti] = BIG;
  }
  // One round of sorting it out ("I've got him, you take the next one"): a rusher nobody was matched to goes to a
  // blocker who can reach him when a blocker with nothing to do can take over that man's rusher instead.
  for (let t0 = OFFENSE_COUNT; t0 < n; t0++) {
    if (!THREAT[t0] || TAKEN[t0] || players[t0].engagedWith >= 0) continue;
    let done = false;
    for (let b1 = 0; b1 < nOff && !done; b1++) {
      const t1 = BT[b1];
      // (only a back trades: he is the adjuster of the protection, and only for a lineman who is a real fit)
      if (!AVAIL[b1] || t1 < 0 || players[b1].brain.lp.kind !== 'back' || COST0[b1 * W + t0] >= BIG * 0.5) continue;
      for (let b2 = 0; b2 < nOff; b2++) {
        if (!AVAIL[b2] || BT[b2] >= 0 || players[b2].pos !== 'OL' || COST0[b2 * W + t1] > SWAP_FIT_MAX) continue;
        BT[b1] = t0;
        BT[b2] = t1;
        TAKEN[t0] = 1;
        done = true;
        break;
      }
    }
  }
  for (let t = OFFENSE_COUNT; t < n; t++) HELPED[t] = -1;

  // --- intents
  for (let i = 0; i < nOff; i++) {
    const p = players[i];
    if (p.team !== 'O' || p.pos === 'QB') continue;
    const lp = p.brain.lp;
    if (!lp || lp.rush || p.state === 'down') continue;
    if (!lp.core) {
      // a detached player with a 'block' role just holds his spot
      if ((p.pos === 'OL' || p.role === 'block') && p.engagedWith < 0) {
        p.state = 'block';
        stopIntent(p, p.x + 5, p.y);
      }
      continue;
    }
    if (lp.gone) continue;
    if (p.engagedWith >= 0) {
      const r = players[p.engagedWith];
      p.state = 'engaged';
      lp.tgt = p.engagedWith;
      lp.help = -1;
      lp.duty = true;
      stopIntent(p, r.x, r.y);
      continue;
    }
    p.state = p.role === 'check_release' ? 'protect' : 'block';
    if (!AVAIL[i]) {
      // beaten, or the ball is out: no more work
      lp.tgt = -1;
      lp.help = -1;
      lp.duty = lp.stay || p.role !== 'check_release';
      stopIntent(p, q.x + 20, p.y);
      continue;
    }

    // commit to the matched rusher; passing off a still-live target costs recognition time
    let t = BT[i];
    if (t !== lp.tgt) {
      const old = lp.tgt;
      const oldLive = old >= OFFENSE_COUNT && THREAT[old] && players[old].engagedWith < 0 && COST_OK(world, line, p, lp, old, q);
      // coming off a double team is a pass-off too: his eyes and hands are on the man he is helping with
      const offHelp = old < 0 && t >= 0 && lp.help >= 0 && players[lp.help].engagedWith >= 0;
      if (offHelp) {
        if (lp.cand !== t) {
          lp.cand = t;
          lp.candTick = tick;
        }
        if (tick - lp.candTick < lp.recog * HELP_PASSOFF) t = -1;
        else {
          lp.tgt = t;
          lp.tgtTick = tick;
        }
      } else if (oldLive) {
        if (lp.cand !== t) {
          lp.cand = t;
          lp.candTick = tick;
        }
        if (tick - lp.candTick < lp.recog) t = old;
        else {
          lp.tgt = t;
          lp.tgtTick = tick;
        }
      } else {
        lp.tgt = t;
        lp.tgtTick = tick;
      }
    } else lp.cand = -1;
    if (t !== lp.tgt) t = lp.tgt;

    if (t >= 0) {
      lp.help = -1;
      lp.duty = true;
      moveToBlock(world, p, t, q);
      continue;
    }

    // nobody to block: help on a double team (linemen), else hold the set
    lp.duty = lp.stay || p.role !== 'check_release' || tick - world.snapTick < lp.checkTicks;
    let help = -1;
    if (p.pos === 'OL' && !lp.strict && tick - world.snapTick >= lp.recog) {
      let bs = HELP_RANGE;
      for (let r = OFFENSE_COUNT; r < n; r++) {
        const rp = players[r];
        if (rp.engagedWith < 0 || rp.state === 'down' || (HELPED[r] >= 0 && HELPED[r] !== i)) continue;
        const dx = rp.x - p.x;
        const dy = rp.y - p.y;
        const score = Math.sqrt(dx * dx + dy * dy) + 0.3 * Math.abs(rp.y - line.centerY) - (lp.help === r ? 0.5 : 0);
        if (score < bs) {
          bs = score;
          help = r;
        }
      }
    }
    lp.help = help;
    if (help >= 0) {
      HELPED[help] = i;
      const rp = players[help];
      // the rusher's flank on this blocker's side, a little toward the quarterback
      let ux = q.x - rp.x;
      let uy = q.y - rp.y;
      const ul = Math.sqrt(ux * ux + uy * uy) || 1;
      ux /= ul;
      uy /= ul;
      let sx = p.x - rp.x;
      let sy = p.y - rp.y;
      const along = sx * ux + sy * uy;
      sx -= along * ux;
      sy -= along * uy;
      const sl = Math.sqrt(sx * sx + sy * sy) || 1;
      const reach = fnum(p.d.bodyRadius, 0.45) + fnum(rp.d.bodyRadius, 0.45) + 0.1;
      arriveIntent(p, rp.x + ux * 0.45 + (sx / sl) * reach, rp.y + uy * 0.45 + (sy / sl) * reach, p.d.maxSpeed * 0.7, 'shuffle', rp.x, rp.y);
      continue;
    }
    const dx = lp.setX - p.x;
    const dy = lp.setY - p.y;
    if (dx * dx + dy * dy < 0.04) stopIntent(p, p.x + 5, p.y);
    else arriveIntent(p, lp.setX, lp.setY, p.d.maxSpeed * 0.7, 'shuffle', p.x + 5, p.y);
  }
}

// Can this blocker still legitimately be on rusher t (used to decide whether a switch is a pass-off)?
function COST_OK(world, line, b, lp, t, q) {
  return pairCost(world, line, b, lp, t, q) < BIG * 0.5;
}

// Step into the rusher -> quarterback line: the blocker's spot is his own projection on that line (so he slides
// laterally rather than chasing), a step toward the rusher, never closer to the quarterback than 1.3 yd.
const QOBS = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };

function moveToBlock(world, p, t, q) {
  const e = estimate(world, p.idx, t);
  const rx = e.x;
  const ry = e.y;
  // The spot being protected is the launch point of the called drop while the quarterback is still on his way to
  // it (their own play: every blocker knows the drop). From under centre he starts a yard behind the ball, and a
  // tackle who sets on the line from the end to THAT spot turns inside and lets the end run the arc untouched.
  const qs = world.qb;
  const dropping = q.state === 'qb_drop' && qs && typeof qs.setX === 'number' && q.x > qs.setX;
  // After the drop it is where the blocker BELIEVES the quarterback is: he is behind him, and a slide or a step up
  // reaches a blocker one reaction time late like everything else (no instant knowledge of a team-mate's feet).
  let qx = q.x;
  let qy = q.y;
  if (dropping) {
    qx = qs.setX;
    if (typeof qs.setY === 'number') qy = qs.setY;
  } else {
    observe(world, p.idx, q.idx, QOBS);
    qx = QOBS.x + QOBS.vx * QOBS.age;
    qy = QOBS.y + QOBS.vy * QOBS.age;
  }
  let ux = qx - rx;
  let uy = qy - ry;
  const len = Math.sqrt(ux * ux + uy * uy);
  if (len < 1e-6) {
    stopIntent(p, rx, ry);
    return;
  }
  ux /= len;
  uy /= len;
  const c = fnum(p.d.bodyRadius, 0.45) + fnum(world.players[t].d.bodyRadius, 0.45);
  const ab = (p.x - rx) * ux + (p.y - ry) * uy;
  const minA = c * 0.9;
  let maxA = len - 1.3;
  if (maxA < minA) maxA = minA;
  // a lineman gives a little ground into his pass set and lets the rusher come; a back steps up to meet him
  const setting = p.pos === 'OL' && p.x > p.brain.lp.setX;
  let a;
  if (p.pos === 'OL') a = ab < minA ? minA + 1.0 : ab + (setting ? 0.3 : 0);
  else {
    // a back picking up a blitzer gets ON the rusher -> quarterback line a couple of yards in front of his
    // quarterback and meets him there: that spot barely moves while the rusher bends his path, and every path to
    // the quarterback converges on it (stepping far up the line lets a fast rusher slip by his edge)
    a = len - BACK_SET_DIST;
    if (ab >= minA && ab < a) a = ab; // already squared up closer to the rusher: hold that
  }
  // kick-slide: stay a step on the quarterback's side of a rusher who is gaining depth on him
  if (p.pos === 'OL' && a < minA + KICK_LEAD) a = minA + KICK_LEAD;
  a = clamp(a, minA, maxA);
  let tx = rx + ux * a;
  const ty = ry + uy * a;
  if (tx > world.losX - 0.15) tx = world.losX - 0.15; // pass blockers do not go downfield
  if (p.pos === 'OL') {
    // ... and a lineman does not bail out of his set while the rusher is still in front of it
    const floor = p.brain.lp.setX - 1.0;
    if (tx < floor && rx > floor) tx = floor;
  }
  const dx = tx - p.x;
  const dy = ty - p.y;
  const far = dx * dx + dy * dy > 6.25;
  arriveIntent(p, tx, ty, p.d.maxSpeed, far ? 'run' : 'shuffle', rx, ry);
}

// ---------------------------------------------------------------------------------------------------------------------
// Rushers
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Engine step 4. Get-off, lane, then the quarterback as perceived; contain rushers keep outside leverage. Also
 * refreshes metrics.rusherDist (true yards to the quarterback, -1 when not rushing).
 */
export function updateRushers(world) {
  const phase = world.phase;
  const m = world.metrics;
  const players = world.players;
  const n = players.length;
  // After the catch every rusher keeps doing what he was doing until HE has registered it (pursuit.js pu.start):
  // nobody reacts to the catch on the tick it happens.
  // (the same after an interception, until his retTick - set by pursuit.js when the return starts)
  const picked = phase === 'return';
  const caught = phase === 'after_catch' || picked;
  const live = phase === 'live' || phase === 'ball_in_air' || caught;
  if (!live) {
    if (m) for (let i = OFFENSE_COUNT; i < n; i++) m.rusherDist[i] = -1;
    return;
  }
  const line = lineOf(world);
  const q = players[world.qb.idx];
  const tick = world.tick;
  const gone = caught || ballGone(world);
  const losX = world.losX;
  for (let i = OFFENSE_COUNT; i < n; i++) {
    const r = players[i];
    if (m) m.rusherDist[i] = -1;
    if (r.state === 'down' || !isActiveRusher(world, r)) continue;
    if (picked) {
      if (i === world.ball.carrier || (r.brain.retTick >= 0 && tick >= r.brain.retTick)) continue; // he has seen the pick
    } else if (caught) {
      const pu = r.brain.pu;
      if (pu && tick >= pu.start) continue; // pursuit has him
    }
    const lp = ensureRushLp(world, line, r);
    const tdx = q.x - r.x;
    const tdy = q.y - r.y;
    if (m && !caught) m.rusherDist[i] = Math.sqrt(tdx * tdx + tdy * tdy); // telemetry: the true distance
    observe(world, i, q.idx, OBS);
    // every decision below goes by where he BELIEVES the quarterback is (his delayed view, carried forward)
    const bdx = OBS.x + OBS.vx * OBS.age - r.x;
    const bdy = OBS.y + OBS.vy * OBS.age - r.y;
    const dist = Math.sqrt(bdx * bdx + bdy * bdy);
    if (r.engagedWith >= 0) {
      r.state = 'engaged';
      stopIntent(r, OBS.x, OBS.y);
      continue;
    }
    if (tick - world.snapTick < lp.getoff) {
      r.state = 'rush';
      stopIntent(r, OBS.x, OBS.y);
      continue;
    }
    if (gone) {
      // the ball is out: once he sees it, he turns and chases it
      ballObservation(world, i, BOBS);
      if (caught && !BOBS.released && BOBS.holder !== q.idx && BOBS.holder < OFFENSE_COUNT) {
        // he sees it caught: he keeps running at the man with the ball until pursuit gives him an angle
        r.state = 'pursue';
        setIntent(r, BOBS.x, BOBS.y, r.d.maxSpeed * 0.85, 'run');
        continue;
      }
      if (BOBS.released) {
        if (lp.relTick < 0) lp.relTick = tick;
        // a rusher who is nearly home cannot pull up: he finishes his rush for a moment (that is the late hit),
        // everybody else turns and chases the ball
        if (!(dist < FINISH_DIST && tick - lp.relTick < FINISH_TICKS)) {
          r.state = 'pursue';
          setIntent(r, BOBS.x, BOBS.y, r.d.maxSpeed * 0.85, 'run');
          continue;
        }
      }
    }
    r.state = 'rush';
    if (lp.missUntil > tick && r.speed > 1) {
      // he has just whiffed on the quarterback: his momentum carries him by
      setIntent(r, r.x + r.vx, r.y + r.vy, r.speed, 'run');
      continue;
    }
    // where he believes the quarterback is / will be
    // (the angle: the time at which he could meet a quarterback who keeps the velocity he was seen with - a
    // moving quarterback is cut off, not chased down a pursuit curve; how much of that lead he takes is his pursuit
    // angle skill)
    const lead = clamp(fnum(r.d.pursuitAngleSkill, 0.5), 0, 1) * interceptTime(OBS.x + OBS.vx * OBS.age - r.x, OBS.y + OBS.vy * OBS.age - r.y, OBS.vx, OBS.vy, r.d.maxSpeed > 1 ? r.d.maxSpeed : 8);
    let ex = OBS.x + OBS.vx * (OBS.age + lead);
    let ey = OBS.y + OBS.vy * (OBS.age + lead);
    if (lp.phase === 0) {
      const a = r.assignment;
      let laneY = lp.laneY;
      // a simple twist / loop: assignment.stunt = { lane, delay } sends him to another lane after `delay`
      if (a && a.stunt && typeof a.stunt.lane === 'string' && (tick - world.snapTick) * DT >= fnum(a.stunt.delay, 0.4)) {
        if (lp.stuntY !== lp.stuntY) lp.stuntY = gapYOf(world, line, a.stunt.lane); // resolved once (allocates)
        laneY = lp.stuntY;
      }
      const lx = losX - LANE_DEPTH;
      const dx = lx - r.x;
      const dy = laneY - r.y;
      if (r.x <= losX + 0.25 || dx * dx + dy * dy < 0.5 || (tick - world.snapTick) * DT > 1.4 + fnum(a && a.delay, 0)) lp.phase = 1;
      else {
        setIntent(r, lx, laneY, r.d.maxSpeed, 'run');
        continue;
      }
    }
    if (lp.contain && dist > 2.6) {
      // outside leverage: close to the quarterback's upfield shoulder, never deeper than he is
      const out = Math.min(1.3, dist * 0.3);
      ey += lp.side * out;
      ex += 0.45;
      if (ex < OBS.x) ex = OBS.x;
    }
    if (dist > AVOID_MIN_DIST && avoidPile(world, r, lp, ex, ey, q.idx)) {
      setIntent(r, EST.x, EST.y, r.d.maxSpeed, 'run');
      continue;
    }
    setIntent(r, ex, ey, r.d.maxSpeed, 'run');
  }
}

/** A rusher never aims further ahead of a moving quarterback than this (s). */
export const RUSH_LEAD_MAX_SEC = 1.0;
/** ... than this (s) while the quarterback is not running (seen slower than RUSH_LEAD_RUN_SPEED yd/s). */
export const RUSH_LEAD_POCKET_SEC = 0.6;
export const RUSH_LEAD_RUN_SPEED = 5;

// Seconds until a chaser at `speed` meets a target at relative position (rx, ry) moving with (vx, vy): the smallest
// positive root of |r + v t| = speed t, capped at RUSH_LEAD_MAX_SEC (also when the target cannot be caught).
function interceptTime(rx, ry, vx, vy, speed) {
  // (a quarterback seen below RUSH_LEAD_RUN_SPEED is dropping or shuffling in the pocket, about to stop: the full
  // lead is for one who is running)
  const cap = vx * vx + vy * vy >= RUSH_LEAD_RUN_SPEED * RUSH_LEAD_RUN_SPEED ? RUSH_LEAD_MAX_SEC : RUSH_LEAD_POCKET_SEC;
  const t = interceptRoot(rx, ry, vx, vy, speed);
  return t > cap ? cap : t;
}

function interceptRoot(rx, ry, vx, vy, speed) {
  const a = vx * vx + vy * vy - speed * speed;
  const b = 2 * (rx * vx + ry * vy);
  const c = rx * rx + ry * ry;
  let t = RUSH_LEAD_MAX_SEC;
  if (Math.abs(a) < 1e-6) {
    if (b < -1e-6) t = -c / b;
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      const t1 = (-b - sq) / (2 * a);
      const t2 = (-b + sq) / (2 * a);
      const lo = t1 < t2 ? t1 : t2;
      const hi = t1 < t2 ? t2 : t1;
      if (lo > 0) t = lo;
      else if (hi > 0) t = hi;
    }
  }
  return t < 0 ? 0 : t > RUSH_LEAD_MAX_SEC ? RUSH_LEAD_MAX_SEC : t;
}

// A loose rusher does not run into the back of a pile: a body that is already locked up (either team) and stands in
// his path cannot be fought through - he works around it, through the gap on the side he is already leaning to (a
// contain rusher always outside). Offensive bodies are read through perception, team-mates as they are. Writes the
// side-step target into EST and returns true when there is something to go around.
function avoidPile(world, r, lp, ex, ey, qIdx) {
  const players = world.players;
  const n = players.length;
  let dx = ex - r.x;
  let dy = ey - r.y;
  const dl = Math.sqrt(dx * dx + dy * dy);
  if (dl < 1e-6) return false;
  dx /= dl;
  dy /= dl;
  const rad = fnum(r.d.bodyRadius, 0.4);
  let bestAl = dl < AVOID_LOOK ? dl : AVOID_LOOK;
  let found = false;
  let fx = 0;
  let fy = 0;
  let fl = 0;
  let fc = 0;
  for (let j = 0; j < n; j++) {
    if (j === r.idx || j === qIdx) continue;
    const p = players[j];
    if (p.engagedWith < 0 || p.state === 'down') continue; // a free blocker he takes on; a loose team-mate moves
    let px = p.x;
    let py = p.y;
    if (j < OFFENSE_COUNT) {
      observe(world, r.idx, j, OBS2);
      px = OBS2.x;
      py = OBS2.y;
    }
    const rx = px - r.x;
    const ry = py - r.y;
    const al = rx * dx + ry * dy;
    if (al <= 0 || al >= bestAl) continue;
    const lt = rx * -dy + ry * dx;
    const clear = rad + fnum(p.d.bodyRadius, 0.45) + AVOID_MARGIN;
    if (lt >= clear || lt <= -clear) continue;
    bestAl = al;
    found = true;
    fx = px;
    fy = py;
    fl = lt;
    fc = clear;
  }
  if (!found) {
    if (lp.avUntil <= world.tick) lp.avSide = 0;
    return false;
  }
  // which way round: keep the side he chose a moment ago; else away from the body's centre (outside for contain)
  let side = lp.avUntil > world.tick ? lp.avSide : 0;
  if (side === 0) {
    side = fl > 0 ? -1 : 1;
    if (lp.contain && Math.abs(dx) > 0.2) side = dx * lp.side > 0 ? -1 : 1; // n = (-dy, dx): n.y * side * lp.side > 0
    lp.avSide = side;
    lp.avUntil = world.tick + AVOID_KEEP_TICKS;
  }
  EST.x = fx + -dy * side * (fc + 0.25) + dx * 0.3;
  EST.y = fy + dx * side * (fc + 0.25) + dy * 0.3;
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// The contact resolver
// ---------------------------------------------------------------------------------------------------------------------

function release(world, a) {
  const b = a.engagedWith >= 0 ? world.players[a.engagedWith] : null;
  a.engagedWith = -1;
  if (b && b.engagedWith === a.idx) b.engagedWith = -1;
}

function fatigueMul(p) {
  const f = fnum(p.fatigue, 0);
  if (!(f > 0)) return 1;
  return 1 - FATIGUE_POWER * clamp(f * fnum(p.d.staminaSusceptibility, 1), 0, 1);
}

function edgeThreshold(b, c) {
  return c * clamp(EDGE_FRAC + 0.3 * (fnum(b.d.reach, 1.15) - 1.15), 0.7, 0.93);
}

function findHelper(world, rIdx, bIdx) {
  const players = world.players;
  const r = players[rIdx];
  const n = players.length < OFFENSE_COUNT ? players.length : OFFENSE_COUNT;
  for (let i = 0; i < n; i++) {
    if (i === bIdx) continue;
    const h = players[i];
    const lp = h.brain.lp;
    if (!lp || lp.help !== rIdx || h.engagedWith >= 0 || h.state === 'down') continue;
    const dx = h.x - r.x;
    const dy = h.y - r.y;
    const reach = fnum(h.d.bodyRadius, 0.45) + fnum(r.d.bodyRadius, 0.45) + ENGAGE_GAP + 0.15;
    if (dx * dx + dy * dy <= reach * reach) return h;
  }
  return null;
}

// Force ratios and shed rates of a pair, both moves (pure). lev = current edge leverage 0..1, mom = momentum bonus.
function contestRates(r, b, h, lp, lev, mom, blockScale, out, held) {
  const fr = fatigueMul(r);
  const fb = fatigueMul(b);
  const v = (r.variance && r.variance.rush > 0 ? r.variance.rush : 1) * lp.rep * (1 + (lp.ctrNow > 0 ? lp.ctrNow : 0));
  const bd = b.d;
  const rd = r.d;
  const pbp = Math.max(0.05, fnum(bd.passBlockPower, 0.5) * fb);
  let anchor = Math.max(0.05, (0.75 * fnum(bd.anchor, 0.5) + 0.25 * fnum(bd.passBlockPower, 0.5)) * fb);
  // d.mirrorSkill is not scaled by the Coaching-Lab block strength; the slider must move the whole block
  let mirror = Math.max(0.05, fnum(bd.mirrorSkill, 0.5) * fb * blockScale);
  let tech = pbp;
  if (lp.unset > 0) {
    // caught before he was set: less anchor, late feet - he recovers over UNSET_TAU
    const k = 1 - UNSET_LOSS * lp.unset * Math.exp(-(held > 0 ? held : 0) / UNSET_TAU);
    anchor *= k;
    mirror *= k;
    tech *= k;
  }
  if (h) {
    const fh = fatigueMul(h) * HELP_SHARE;
    anchor += (0.75 * fnum(h.d.anchor, 0.5) + 0.25 * fnum(h.d.passBlockPower, 0.5)) * fh;
    mirror += fnum(h.d.mirrorSkill, 0.5) * fh * 0.6 * blockScale;
    tech += fnum(h.d.passBlockPower, 0.5) * fh;
  }
  const sq = 1 - 0.35 * (lev > 1 ? 1 : lev); // a blocker who is not square anchors less
  const power = Math.max(0.03, fnum(rd.powerRush, 0.5)) * fr * (1 + mom);
  const fin = Math.max(0.03, fnum(rd.finesseRush, 0.5)) * fr;
  out.anchorEff = anchor * sq;
  out.mirrorEff = mirror;
  out.ratioP = (power * v) / out.anchorEff;
  out.ratioF = (fin * v) / mirror;
  const base = Math.max(0.02, fnum(rd.shedRate, 0.45)) * v * fr * SHED_K;
  const push = PUSH_SPEED * clamp(out.ratioP - PUSH_THRESH, 0, PUSH_MAX);
  out.rateP = base * Math.pow(clamp(power / (0.5 * tech + 0.5 * anchor), 0.2, MISMATCH_CAP), SHED_EXP) * (1 + PUSH_SHED * push);
  out.baseF = base * Math.pow(clamp(fin / (0.5 * tech + 0.5 * mirror), 0.2, MISMATCH_CAP), SHED_EXP);
  out.rateF = out.baseF * (0.5 + 1.6 * (lev > 1 ? 1 : lev));
  return out;
}

function blockScaleOf(world) {
  return world.P && world.P.blockStrengthScale > 0 ? world.P.blockStrengthScale : 1;
}

// Which move gets him home sooner against THIS blocker? Expected seconds to win with each (rates from contestRates
// at lev 0): a bull rush sheds at rateP; a finesse move sheds at baseF x (0.5 + 1.6 lev) at the edge leverage his
// finesse ratio is worth - or simply turns the corner when that leverage is the whole edge.
function betterMove(out, thr) {
  const tP = 1 / Math.max(out.rateP, 1e-4);
  const lev = clamp((out.ratioF - LAT_THRESH) / LAT_SPAN, 0, 1.2);
  let tF = 1 / Math.max(out.baseF * (0.5 + 1.6 * (lev > 1 ? 1 : lev)), 1e-4);
  if (lev >= 1) {
    const tEdge = thr / LAT_SPEED + 0.2;
    if (tEdge < tF) tF = tEdge;
  }
  out.tP = tP;
  out.tF = tF;
  return tF < tP ? 'finesse' : 'power';
}

function engage(world, r, b, q) {
  const lp = r.brain.lp;
  const blp = b.brain.lp;
  // closing speed along the line of contact, before the bodies stop each other
  let nx = b.x - r.x;
  let ny = b.y - r.y;
  const nl = Math.sqrt(nx * nx + ny * ny) || 1;
  nx /= nl;
  ny /= nl;
  let closing = (r.vx - b.vx) * nx + (r.vy - b.vy) * ny;
  if (!(closing > 0)) closing = 0;
  // was the blocker set for THIS man? A rusher he only just recognised (or never did) catches him off balance.
  const onHim = blp.tgt === r.idx && blp.tgtTick >= 0 ? (world.tick - blp.tgtTick) * DT : 0;
  lp.unset = clamp(1 - onHim / SET_SEC, 0, 1);
  r.engagedWith = b.idx;
  b.engagedWith = r.idx;
  r.state = 'engaged';
  b.state = 'engaged';
  blp.tgt = r.idx;
  blp.help = -1;
  lp.engTick = world.tick;
  lp.shed = 0;
  lp.ctr = 0;
  lp.ctrNow = 0;
  lp.bw = false;
  lp.mom = MOM_GAIN * closing;
  // rep quality: one seeded draw per lock-up (execution variance at a physical event)
  const amount = world.play && world.play.variance ? fnum(world.play.variance.rush, 0.5) : 0.5;
  lp.rep = 1 + clamp(rngGauss(world.rng), -2.5, 2.5) * REP_SIGMA * clamp(amount, 0, 1);
  // which way round: the side he is already on; a contain rusher stays outside
  let ux = q.x - r.x;
  let uy = q.y - r.y;
  const ul = Math.sqrt(ux * ux + uy * uy) || 1;
  ux /= ul;
  uy /= ul;
  const lt = (b.x - r.x) * -uy + (b.y - r.y) * ux;
  lp.s = lt >= 0 ? 1 : -1;
  if (lp.contain && Math.abs(ux) > 0.2) lp.s = ux * lp.side > 0 ? -1 : 1; // rusher offset = -s * n, n = (-uy, ux): keep n.y * side < 0
  // the move: called by the assignment, else the better of his two against THIS blocker (felt at contact)
  const a = r.assignment;
  const called = a && (a.move === 'power' || a.move === 'finesse') ? a.move : null;
  const c = fnum(r.d.bodyRadius, 0.45) + fnum(b.d.bodyRadius, 0.45);
  contestRates(r, b, null, lp, 0, lp.mom * 0.15, blockScaleOf(world), RATES, 0);
  lp.move = called || betterMove(RATES, edgeThreshold(b, c));
  // a blocker who only turned to him at the last instant does not stop a rusher arriving at speed: no lock-up
  if (lp.unset >= BLOWBY_UNSET && closing >= BLOWBY_SPEED) {
    win(world, r, b, 'unseen');
    return;
  }
  lp.shed = UNSET_HEADSTART * lp.unset; // caught late he is already half way past
  lp.cTick = world.tick;
  lp.cNext = world.tick + Math.round(COUNTER_SEC / DT);
  lp.cShed = 0;
}

function win(world, r, b, how) {
  const lp = r.brain.lp;
  const held = (world.tick - lp.engTick) * DT;
  release(world, r);
  lp.wins++;
  lp.freeTick = world.tick;
  lp.past = b.idx;
  lp.phase = 1;
  r.state = 'rush';
  b.state = 'block';
  if (b.brain.lp) {
    b.brain.lp.beatenUntil = world.tick + BEATEN_TICKS;
    b.brain.lp.tgt = -1;
  }
  const moveName = lp.move === 'power' ? 'a bull rush' : 'a speed move';
  const text = how === 'unseen' ? `${r.id} runs by ${b.id}, who saw him too late.`
    : how === 'edge' ? `${r.id} turns the corner on ${b.id} with ${moveName} after ${held.toFixed(1)}s.`
    : how === 'leverage' ? `${r.id} slips ${b.id}, who lost position, after ${held.toFixed(1)}s.`
      : `${r.id} sheds ${b.id} with ${moveName} after ${held.toFixed(1)}s.`;
  emit(world, 'rush_win', {
    actor: r,
    target: b,
    text,
    data: { held: r2(held), move: lp.move, how, ratioPower: r2(RATES.ratioP), ratioFinesse: r2(RATES.ratioF), rep: r2(lp.rep), shed: r2(lp.shed) },
  });
}

// One tick of the contest for a locked pair. `frozen` (ball is out) keeps the bodies together without fighting.
function contest(world, r, b, q, frozen) {
  const lp = r.brain.lp;
  r.vx = 0;
  r.vy = 0;
  r.speed = 0;
  b.vx = 0;
  b.vy = 0;
  b.speed = 0;
  // the fight is steered at the quarterback the rusher SEES (a reaction time old, like the loose rushers' picture):
  // a slide or a step up behind the pile does not move the pile on the same tick
  observe(world, r.idx, q.idx, QOBS);
  let ux = QOBS.x + QOBS.vx * QOBS.age - r.x;
  let uy = QOBS.y + QOBS.vy * QOBS.age - r.y;
  const dq = Math.sqrt(ux * ux + uy * uy);
  if (dq < 1e-6) {
    ux = -1;
    uy = 0;
  } else {
    ux /= dq;
    uy /= dq;
  }
  const nx = -uy;
  const ny = ux;
  const rx = b.x - r.x;
  const ry = b.y - r.y;
  const al = rx * ux + ry * uy;
  const lt = rx * nx + ry * ny;
  const dCur = Math.sqrt(rx * rx + ry * ry);
  const c = fnum(r.d.bodyRadius, 0.45) + fnum(b.d.bodyRadius, 0.45);
  const thr = edgeThreshold(b, c);
  const lev = Math.abs(lt) / thr;
  const held = (world.tick - lp.engTick) * DT;
  const h = frozen ? null : findHelper(world, r.idx, b.idx);
  const mom = lp.mom * Math.exp(-held / MOM_TAU);
  const bs = blockScaleOf(world);
  lp.ctrNow = lp.ctr > 0 ? lp.ctr * Math.exp(-((world.tick - lp.ctrTick) * DT) / COUNTER_TAU) : 0;
  contestRates(r, b, h, lp, lev, mom, bs, RATES, held);

  if (!frozen && al < -0.05) {
    // the blocker is no longer between him and the quarterback (the quarterback moved, or he was turned)
    win(world, r, b, 'leverage');
    return;
  }

  let vPush = 0;
  let ls = lt * lp.s;
  if (!frozen) {
    const power = lp.move === 'power';
    vPush = PUSH_SPEED * clamp(RATES.ratioP - PUSH_THRESH, 0, PUSH_MAX) * (power ? 1 : FINESSE_PUSH);
    if (dq < c + 1.4) vPush = 0; // the blocker is in the quarterback's lap: nowhere left to go
    // lateral: the rusher works to the edge, the blocker slides to stay square
    if (ls < -0.05 && !power) {
      lp.s = -lp.s; // he is actually on the other side: work that edge
      ls = -ls;
    }
    // a finesse ratio is worth a certain share of the edge: the offset settles there (1 = the corner is turned)
    const want = power ? 0 : clamp((RATES.ratioF - LAT_THRESH) / LAT_SPAN, 0, 1.2) * thr;
    if (ls < want) ls = Math.min(want, ls + LAT_SPEED * DT);
    else ls = Math.max(want, ls - RECENTER * Math.min(1, RATES.mirrorEff) * DT);
    // shed
    lp.shed += (power ? RATES.rateP : RATES.rateF) * DT;
    // ripping past: late in the shed he gets to the edge whatever the move
    if (lp.shed > RIP_START) {
      let k = (lp.shed - RIP_START) / (1 - RIP_START);
      k = k > 1 ? 1 : k;
      const want = k * k * (3 - 2 * k) * thr;
      if (ls < want) ls = Math.min(want, ls + RIP_SPEED * DT);
    }
  }

  // geometry: ease to exact body contact, blocker on the quarterback's side at lateral offset ls
  const dNew = dCur > c ? Math.max(c, dCur - CONTACT_EASE) : Math.min(c, dCur + CONTACT_EASE);
  let newLt = ls * lp.s;
  const cap = dNew * 0.985;
  if (newLt > cap) newLt = cap;
  else if (newLt < -cap) newLt = -cap;
  const newAl = Math.sqrt(dNew * dNew - newLt * newLt);
  const ddx = ux * newAl + nx * newLt - rx;
  const ddy = uy * newAl + ny * newLt - ry;
  const wr = Math.abs(newLt) > Math.abs(lt) ? 0.75 : 0.25; // gaining the edge: the rusher moves; squaring up: the blocker
  const wb = 1 - wr;
  const tx = ux * vPush * DT;
  const ty = uy * vPush * DT;
  pushPlayer(world, r.idx, tx - ddx * wr, ty - ddy * wr);
  pushPlayer(world, b.idx, tx + ddx * wb, ty + ddy * wb);
  if (frozen) return;

  if (lp.shed >= 1) {
    win(world, r, b, 'shed');
    return;
  }
  if (Math.abs(newLt) >= thr) {
    win(world, r, b, 'edge');
    return;
  }
  if (!lp.bw && held >= BLOCK_WIN_SEC && lp.shed < 0.55) {
    lp.bw = true;
    emit(world, 'block_win', {
      actor: b,
      target: r,
      text: h ? `${b.id} and ${h.id} have ${r.id} doubled and stopped after ${held.toFixed(1)}s.` : `${b.id} has stoned ${r.id}'s rush for ${held.toFixed(1)}s.`,
      data: { held: r2(held), shed: r2(lp.shed), move: lp.move, ratioPower: r2(RATES.ratioP), ratioFinesse: r2(RATES.ratioF), doubled: !!h },
    });
  }
  // counter move: if this move is going nowhere and the other one promises more, switch and keep part of the progress
  if (world.tick >= lp.cNext) {
    const gained = (lp.shed - lp.cShed) / Math.max(DT, (world.tick - lp.cTick) * DT);
    let countered = false;
    const a = r.assignment;
    const called = a && (a.move === 'power' || a.move === 'finesse');
    if (!called && gained < COUNTER_STALL) {
      const keepNow = lp.ctrNow;
      lp.ctrNow = 0; // judge the two moves on their own merits
      contestRates(r, b, h, lp, 0, 0, bs, RATES, held);
      betterMove(RATES, thr);
      lp.ctrNow = keepNow;
      const cur = lp.move === 'power' ? RATES.tP : RATES.tF;
      const alt = lp.move === 'power' ? RATES.tF : RATES.tP;
      // the blocker has been sitting on this move: a change-up catches him leaning for a moment - the less so the
      // better he reads the rush (blocking awareness). It costs the rusher part of the progress he had made.
      const lean = COUNTER_SURPRISE * (1 - 0.7 * clamp(fnum(b.d.pickupAwareness, 0.5), 0, 1));
      if (alt < COUNTER_ALT * cur) {
        lp.move = lp.move === 'power' ? 'finesse' : 'power';
        lp.shed *= COUNTER_KEEP;
        lp.ctr = lean;
        lp.ctrTick = world.tick;
        lp.counters++;
        countered = true;
      } else if (lp.move === 'finesse' && !lp.contain && lev < 0.3) {
        lp.s = -lp.s; // same move, back across his face
        lp.shed *= COUNTER_KEEP;
        lp.ctr = lean * 0.6;
        lp.ctrTick = world.tick;
        lp.counters++;
        countered = true;
      }
    }
    // having changed up, he gives the new move twice as long before he thinks again
    lp.cTick = world.tick;
    lp.cNext = world.tick + Math.round(COUNTER_SEC / DT) * (countered ? 2 : 1);
    lp.cShed = lp.shed;
  }
}

// Locked bodies of DIFFERENT pairs are not separated by kinematics: keep them from sliding through each other.
function separateEngaged(world) {
  const players = world.players;
  const n = players.length;
  for (let i = 0; i < n - 1; i++) {
    const a = players[i];
    if (a.engagedWith < 0 || a.state === 'down') continue;
    for (let j = i + 1; j < n; j++) {
      const b = players[j];
      if (b.engagedWith < 0 || b.engagedWith === i || b.state === 'down') continue;
      const rr = fnum(a.d.bodyRadius, 0.45) + fnum(b.d.bodyRadius, 0.45);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dd = dx * dx + dy * dy;
      if (dd >= rr * rr) continue;
      const dist = Math.sqrt(dd);
      let ux = 0;
      let uy = 1;
      if (dist > 1e-6) {
        ux = dx / dist;
        uy = dy / dist;
      }
      let corr = 0.5 * (rr - dist);
      if (corr > 0.05) corr = 0.05;
      pushPlayer(world, i, -ux * corr, -uy * corr);
      pushPlayer(world, j, ux * corr, uy * corr);
    }
  }
}

// A blocker who is locked on one man cannot hold his ground against a second: a loose rusher wedged against the
// shoulder of somebody else's block knifes through the gap. The occupied pair is shouldered aside (both bodies, so
// their own contest keeps its geometry) at a rate set by his power against the blocker's anchor - it costs him
// time, it does not stop him.
function splitGaps(world, q) {
  const players = world.players;
  const n = players.length;
  const nOff = n < OFFENSE_COUNT ? n : OFFENSE_COUNT;
  for (let i = OFFENSE_COUNT; i < n; i++) {
    const r = players[i];
    const lp = r.brain.lp;
    if (!lp || !lp.rush || r.engagedWith >= 0 || r.state !== 'rush' || r.stun > 0 || lp.phase !== 1) continue;
    observe(world, i, q.idx, QOBS); // the quarterback he sees, not the one behind the pile right now
    let ux = QOBS.x + QOBS.vx * QOBS.age - r.x;
    let uy = QOBS.y + QOBS.vy * QOBS.age - r.y;
    const ul = Math.sqrt(ux * ux + uy * uy);
    if (ul < 1e-6) continue;
    ux /= ul;
    uy /= ul;
    const rad = fnum(r.d.bodyRadius, 0.4);
    for (let j = 0; j < nOff; j++) {
      const b = players[j];
      if (b.engagedWith < 0 || b.state === 'down') continue;
      const bx = b.x - r.x;
      const by = b.y - r.y;
      const touch = rad + fnum(b.d.bodyRadius, 0.45) + SPLIT_GAP;
      if (bx * bx + by * by > touch * touch) continue;
      if (bx * ux + by * uy < -0.2) continue; // already behind him
      const lt = bx * -uy + by * ux;
      const sgn = lt >= 0 ? 1 : -1;
      const k = SPLIT_STEP * clamp(fnum(r.d.powerRush, 0.5) / Math.max(0.05, fnum(b.d.anchor, 0.5)), 0.5, 1.5);
      const px = -uy * sgn * k;
      const py = ux * sgn * k;
      pushPlayer(world, j, px, py);
      pushPlayer(world, b.engagedWith, px, py);
    }
  }
}

function clearTelemetry(world, line) {
  world.qb.pressure = 0;
  const m = world.metrics;
  if (m) {
    m.qbPressure = 0;
    if (m.rusherTime) {
      for (let i = 0; i < m.rusherTime.length; i++) {
        m.rusherTime[i] = -1;
        m.rusherFree[i] = 0;
      }
    }
  }
  const p = line.pocket;
  p.pressure = 0;
  p.front = 0;
  p.left = 0;
  p.right = 0;
  p.side = 'none';
  p.kind = 'none';
  p.dirX = 0;
  p.dirY = 0;
  p.freeCount = 0;
  p.nearestFreeIdx = -1;
  p.nearestFreeDist = -1;
  p.minTimeToQb = -1;
  p.topIdx = -1;
}

// Is some blocker standing in this loose rusher's path to the quarterback?
function pathCovered(world, r, q, dq) {
  const players = world.players;
  const n = players.length < OFFENSE_COUNT ? players.length : OFFENSE_COUNT;
  const ux = (q.x - r.x) / dq;
  const uy = (q.y - r.y) / dq;
  for (let i = 0; i < n; i++) {
    const b = players[i];
    if (b.pos === 'QB' || b.state === 'down') continue;
    const lp = b.brain.lp;
    if (!lp || lp.rush || !lp.core || lp.gone || lp.beatenUntil > world.tick) continue;
    const busy = b.engagedWith >= 0; // locked on somebody else: not a blocker for this man, but a body in his way
    if (!busy && b.pos !== 'OL' && b.role !== 'block' && !lp.duty) continue;
    const bx = b.x - r.x;
    const by = b.y - r.y;
    const a = bx * ux + by * uy;
    if (a <= 0 || a >= dq) continue;
    const l = bx * -uy + by * ux;
    // a blocker who has already picked this man up and is stepping across has the further down the path the more
    // time to get there: his "in the way" corridor widens with the distance the rusher still has to run to him.
    // A pile only covers the gap it physically fills.
    const half = busy ? PILE_HALF : lp.tgt === r.idx ? COVER_HALF + 0.45 * a : COVER_HALF;
    if (l < half && l > -half) return true;
  }
  return false;
}

// Where a rusher is as the quarterback stands (+x downfield): 0 = in front (inside the tackles' lanes: within
// FRONT_HALF_ANGLE of straight ahead, or less than FRONT_HALF_WIDTH to either side while still in front of him),
// +1 = his left (+y), -1 = his right.
function sectorOf(dx, dy) {
  const ay = dy < 0 ? -dy : dy;
  if (dx > 0 && (ay < FRONT_HALF_WIDTH || ay <= dx * FRONT_TAN)) return 0;
  return dy > 0 ? 1 : -1;
}

// Pocket and pressure telemetry (ground truth). Returns the pressure level.
function measurePocket(world, line, q, preThrow) {
  const players = world.players;
  const n = players.length;
  const m = ensureMetrics(world);
  const pk = line.pocket;
  const tick = world.tick;
  let keep = 1; // product of (1 - threat)
  let keepF = 1;
  let keepL = 1;
  let keepR = 1;
  let top = 0;
  let topIdx = -1;
  let depth = 8;
  let widthL = 8;
  let widthR = 8;
  let freeCount = 0;
  let freeIdx = -1;
  let freeD = Infinity;
  let minT = Infinity;
  let maxFree = 0;
  let rushers = 0;
  for (let i = OFFENSE_COUNT; i < n; i++) {
    const r = players[i];
    if (m) {
      m.rusherTime[i] = -1;
      m.rusherFree[i] = 0;
    }
    if (r.state === 'down' || !isActiveRusher(world, r)) continue;
    rushers++;
    const dx = r.x - q.x;
    const dy = r.y - q.y;
    const d = Math.sqrt(dx * dx + dy * dy) || 1e-6;
    const lp = r.brain.lp;
    const vmax = r.d.maxSpeed > 1 ? r.d.maxSpeed : 8;
    const toward = -(r.vx * dx + r.vy * dy) / d;
    const reach = fnum(r.d.tackleRange, 1);
    let run = Math.max(0, d - reach) / Math.max(toward, 0.7 * vmax);
    const wait = lp && lp.rush ? (lp.getoff - (tick - world.snapTick)) * DT : 0;
    if (wait > 0) run += wait;
    let threat;
    let tt;
    if (r.engagedWith >= 0) {
      const shed = lp ? clamp(lp.shed, 0, 1) : 0;
      // a pocket "in his lap" means the rusher has been walked back off the line: an under-center quarterback
      // starts 2 yd from every interior rusher and that is not pressure
      const back = clamp((world.losX - r.x + 0.5) / 1.5, 0, 1);
      threat = ENGAGED_MAX * clamp((ENGAGED_FAR - d) / (ENGAGED_FAR - ENGAGED_NEAR), 0, 1) * (1 + 0.3 * shed) * back;
      tt = run + (1 - shed) * BASE_SHED_SEC;
    } else {
      const tThreat = (PRESSURE_TIME_FAR - run) / (PRESSURE_TIME_FAR - PRESSURE_TIME_NEAR);
      const dThreat = (PRESSURE_FAR - d) / (PRESSURE_FAR - PRESSURE_NEAR);
      threat = clamp(tThreat > dThreat ? tThreat : dThreat, 0, 1);
      tt = run;
      // a blocker has to STAY in his path to count: one who merely crosses it for a tick does not take a loose
      // rusher off the quarterback's mind (and the read does not flicker)
      let covered = wait > 0;
      if (!covered && lp && lp.rush) {
        // (close to the quarterback only a rusher who has crossed the line counts as past the protection: under
        // centre every interior rusher starts 2 yd from the quarterback with a lineman squarely in front of him)
        if ((d > COVERED_MIN_DIST || r.x > world.losX - 0.5) && pathCovered(world, r, q, d)) {
          if (lp.cov < COVER_CONFIRM_TICKS) lp.cov++;
        } else lp.cov = 0;
        covered = lp.cov >= COVER_CONFIRM_TICKS;
      }
      if (covered) threat *= COVERED_SHARE;
      else {
        freeCount++;
        if (m) m.rusherFree[i] = 1;
        if (d < freeD) {
          freeD = d;
          freeIdx = i;
        }
        if (run < minT) minT = run;
        if (threat > maxFree) maxFree = threat;
      }
    }
    if (m) m.rusherTime[i] = tt;
    if (threat > 1) threat = 1;
    keep *= 1 - threat;
    // sector as the quarterback stands: +x is downfield
    const sec = sectorOf(dx, dy);
    if (sec === 0) {
      keepF *= 1 - threat;
      if (d < depth) depth = d;
    } else if (sec > 0) {
      keepL *= 1 - threat;
      if (d < widthL) widthL = d;
    } else {
      keepR *= 1 - threat;
      if (d < widthR) widthR = d;
    }
    if (threat > top) {
      top = threat;
      topIdx = i;
    }
  }
  let blockers = 0;
  for (let i = 0; i < OFFENSE_COUNT && i < n; i++) if (players[i].pos !== 'QB' && players[i].brain.lp && protecting(players[i])) blockers++;
  const room = Math.min(depth, widthL, widthR);
  pk.integrity = clamp((room - 1.2) / 3.3, 0, 1) * (1 - 0.5 * maxFree);
  pk.depth = depth;
  pk.widthL = widthL;
  pk.widthR = widthR;
  pk.rushers = rushers;
  pk.blockers = blockers;
  pk.freeCount = freeCount;
  pk.nearestFreeIdx = freeIdx;
  pk.nearestFreeDist = freeIdx >= 0 ? freeD : -1;
  pk.minTimeToQb = minT === Infinity ? -1 : minT;
  pk.topIdx = topIdx;
  const pressure = preThrow ? clamp(1 - keep, 0, 1) : 0;
  pk.pressure = pressure;
  pk.front = preThrow ? 1 - keepF : 0;
  pk.left = preThrow ? 1 - keepL : 0;
  pk.right = preThrow ? 1 - keepR : 0;
  if (topIdx >= 0 && top > 0.02 && preThrow) {
    const r = players[topIdx];
    const dx = r.x - q.x;
    const dy = r.y - q.y;
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    pk.dirX = dx / d;
    pk.dirY = dy / d;
    const sec = sectorOf(dx, dy);
    pk.side = sec === 0 ? 'front' : sec > 0 ? 'left' : 'right';
    pk.kind = sec === 0 ? 'interior' : 'edge';
  } else {
    pk.dirX = 0;
    pk.dirY = 0;
    pk.side = 'none';
    pk.kind = 'none';
  }
  return pressure;
}

function sideWord(side) {
  return side === 'front' ? 'up the middle' : side === 'left' ? 'off the left edge' : side === 'right' ? 'off the right edge' : 'in the pocket';
}

// Probability that a defender in contact with the quarterback brings him down. Geometry and attributes only.
function sackProbability(world, s, q, closing) {
  const sd = s.d;
  const qd = q.d;
  const vmax = q.d.maxSpeed > 1 ? q.d.maxSpeed : 8;
  const moving = clamp(q.speed / (0.5 * vmax), 0, 1);
  const hit = clamp(fnum(sd.hitPower, 0.5), 0, 1.2) * clamp(closing / 7, 0, 1);
  let escape = 0.3 * clamp(fnum(qd.breakTackle, 0.5), 0, 1.2) + 0.4 * clamp(fnum(qd.elusiveness, 0.5), 0, 1) * (0.4 + 0.6 * moving);
  // a tackler flying in is easier to side-step - if the quarterback is free to move
  escape += 0.12 * clamp((closing - 5) / 4, 0, 1) * moving;
  if (q.state === 'qb_windup' || world.qb.windup > 0) escape *= 0.35; // mid-throw: he cannot protect himself
  // from behind his facing he never sees it coming
  const fx = Math.cos(q.heading);
  const fy = Math.sin(q.heading);
  const dx = s.x - q.x;
  const dy = s.y - q.y;
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  if ((fx * dx + fy * dy) / d < -0.2) escape *= 0.5;
  return clamp(0.6 + 0.36 * clamp(fnum(sd.tackleSkill, 0.5), 0, 1) + 0.1 * hit - 0.55 * escape, 0.2, 0.98);
}

/**
 * Engine step 6: contact resolution. New lock-ups, one tick of every contest, sheds, the pocket / pressure
 * telemetry and the quarterback contact rule (sack / missed sack / hit as or just after he throws).
 */
export function resolveEngagements(world) {
  const phase = world.phase;
  const players = world.players;
  const n = players.length;
  if (phase === 'presnap') return;
  const line = lineOf(world);
  if (phase !== 'live' && phase !== 'ball_in_air') {
    // Ball caught / intercepted / dead: everybody lets go.
    for (let i = 0; i < n; i++) if (players[i].engagedWith >= 0) release(world, players[i]);
    clearTelemetry(world, line);
    return;
  }
  const q = players[world.qb.idx];
  const st = world.stats;
  const tick = world.tick;
  const qbHasBall = qbHolds(world);
  const gone = ballGone(world);
  const throwTick = st && st.throwTick >= 0 ? st.throwTick : tick;
  const nOff = n < OFFENSE_COUNT ? n : OFFENSE_COUNT;

  // 1. New lock-ups: a loose rusher who runs into a blocker who is in front of him.
  if (!gone) {
    for (let i = OFFENSE_COUNT; i < n; i++) {
      const r = players[i];
      if (r.engagedWith >= 0 || r.state === 'down' || r.stun > 0 || !isActiveRusher(world, r)) continue;
      const lp = ensureRushLp(world, line, r);
      let ux = q.x - r.x;
      let uy = q.y - r.y;
      const ul = Math.sqrt(ux * ux + uy * uy);
      if (ul < 1e-6) continue;
      ux /= ul;
      uy /= ul;
      let best = -1;
      let bestD = Infinity;
      for (let j = 0; j < nOff; j++) {
        const b = players[j];
        if (b.pos === 'QB' || b.engagedWith >= 0 || b.stun > 0) continue;
        const blp = b.brain.lp;
        if (!blp || blp.rush || !protecting(b) || blp.beatenUntil > tick) continue;
        if (b.role === 'check_release' && isReleased(b) && !(blp.duty && blp.tgt >= 0)) continue;
        const dx = b.x - r.x;
        const dy = b.y - r.y;
        const d = Math.sqrt(dx * dx + dy * dy);
        const c = fnum(r.d.bodyRadius, 0.45) + fnum(b.d.bodyRadius, 0.45);
        if (d > c + ENGAGE_GAP) continue;
        // in front of him: between the rusher and the quarterback, not merely beside his path
        const al = dx * ux + dy * uy;
        const lt = dx * -uy + dy * ux;
        const thr = 0.97 * edgeThreshold(b, c);
        if (al <= 0.1 || Math.abs(lt) > thr) continue;
        // a blocker who has not picked this man up only stops him if he runs into his chest: a rusher he never
        // saw coming slips by his shoulder
        if (blp.tgt !== i && (blp.help >= 0 || Math.abs(lt) > UNSEEN_SHARE * thr)) continue; // (on a double team: turned away)
        const score = d - (blp.tgt === i ? 0.5 : 0);
        if (score < bestD) {
          bestD = score;
          best = j;
        }
      }
      if (best >= 0) {
        engage(world, r, players[best], q);
        lp.phase = 1;
      }
    }
  }

  // 2. Ongoing contests.
  for (let i = OFFENSE_COUNT; i < n; i++) {
    const r = players[i];
    if (r.engagedWith < 0) continue;
    const b = players[r.engagedWith];
    const dx = b.x - r.x;
    const dy = b.y - r.y;
    if (!b || b.engagedWith !== i || b.state === 'down' || r.state === 'down' || !r.brain.lp || !r.brain.lp.rush
      || dx * dx + dy * dy > DISENGAGE_DIST * DISENGAGE_DIST) {
      release(world, r);
      continue;
    }
    if (gone) {
      // the ball is out: the fight stops, and they let go once they have seen it
      // (how long after that the blocker can stay on him is run blocking - he is now blocking for the catch and
      // run: SUSTAIN_BASE + SUSTAIN_POWER x his run-block power - SUSTAIN_SHED x the defender's shed rate seconds,
      // 0.2 s at average ratings; a rusher tied up that long is late to a screen or a swing pass)
      const sustain = clamp(SUSTAIN_BASE + SUSTAIN_POWER * fnum(b.d.runBlockPower, 0.5) * fatigueMul(b) - SUSTAIN_SHED * fnum(r.d.shedRate, 0.45), 0, SUSTAIN_MAX);
      const letGo = Math.round((fnum(r.d.reactionTime, 0.3) + sustain) / DT);
      if (tick - throwTick >= letGo) {
        release(world, r);
        r.brain.lp.freeTick = tick;
        continue;
      }
      contest(world, r, b, q, true);
      continue;
    }
    contest(world, r, b, q, false);
  }
  separateEngaged(world);
  if (!gone) splitGaps(world, q);
  // a blocker who has just been beaten is off balance: he is turned out of the rusher's path, not a wall in it
  for (let i = OFFENSE_COUNT; i < n; i++) {
    const r = players[i];
    const lp = r.brain.lp;
    if (!lp || !lp.rush || lp.past < 0) continue;
    const b = players[lp.past];
    if (tick - lp.freeTick > CLEAR_TICKS || r.engagedWith >= 0 || b.engagedWith >= 0 || gone) {
      lp.past = -1;
      continue;
    }
    let ux = q.x - r.x;
    let uy = q.y - r.y;
    const ul = Math.sqrt(ux * ux + uy * uy);
    if (ul < 1e-6) continue;
    ux /= ul;
    uy /= ul;
    const bx = b.x - r.x;
    const by = b.y - r.y;
    const al = bx * ux + by * uy;
    const lt = bx * -uy + by * ux;
    const c = fnum(r.d.bodyRadius, 0.45) + fnum(b.d.bodyRadius, 0.45);
    if (al < -0.6 || al > c + 0.8 || Math.abs(lt) > c + 0.15) continue;
    const sgn = lt >= 0 ? 1 : -1;
    pushPlayer(world, b.idx, -uy * sgn * CLEAR_STEP, ux * sgn * CLEAR_STEP);
  }

  // 3. Pocket and pressure.
  const preThrow = !gone;
  let pressure = measurePocket(world, line, q, preThrow);
  const pk = line.pocket;
  const sackScale = world.P && world.P.sackRange > 0 ? world.P.sackRange : 1;

  // 4. Quarterback contact.
  if (qbHasBall && phase === 'live' && q.x < world.losX && q.state !== 'down' && !world.dead) {
    let sacker = -1;
    let sackD = Infinity;
    for (let i = OFFENSE_COUNT; i < n; i++) {
      const s = players[i];
      if (s.state === 'down' || s.engagedWith >= 0 || s.stun > 0) continue;
      const lp = s.brain.lp;
      if (lp && lp.missUntil > tick) continue;
      const dx = s.x - q.x;
      const dy = s.y - q.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      // his reach, scaled by the Coaching-Lab slider - but body contact is always contact (a small slider value
      // must not make the quarterback untouchable: the bodies cannot get closer than their radii)
      let reach = fnum(s.d.tackleRange, 1) * sackScale;
      const touch = fnum(s.d.bodyRadius, 0.45) + fnum(q.d.bodyRadius, 0.4) + SACK_TOUCH;
      if (reach < touch) reach = touch;
      if (d <= reach && d < sackD) {
        sackD = d;
        sacker = i;
      }
    }
    if (sacker >= 0) {
      const s = players[sacker];
      const dx = q.x - s.x;
      const dy = q.y - s.y;
      const d = sackD > 1e-6 ? sackD : 1;
      let closing = ((s.vx - q.vx) * dx + (s.vy - q.vy) * dy) / d;
      if (!(closing > 0)) closing = 0;
      const prob = sackProbability(world, s, q, closing);
      const roll = rngNext(world.rng);
      const throwing = q.state === 'qb_windup' || world.qb.windup > 0;
      pressure = 1;
      if (roll < prob) {
        st.sacked = true;
        st.qbHit = true;
        st.tacklerIdx = sacker;
        q.state = 'down';
        const loss = world.losX - q.x;
        emit(world, 'sack', {
          actor: s,
          target: q,
          text: `${s.id} sacks ${q.id} for a loss of ${loss.toFixed(1)} yd${throwing ? ' as he tries to throw' : ''}.`,
          data: { x: r2(q.x), y: r2(q.y), loss: r2(loss), dist: r2(sackD), closingSpeed: r2(closing), prob: r2(prob), roll: r2(roll), throwing },
        });
        endPlay(world, 'sack', { x: q.x, y: q.y, byIdx: sacker });
      } else {
        if (!s.brain.lp) s.brain.lp = { missUntil: -1 };
        s.brain.lp.missUntil = tick + MISSED_SACK_TICKS;
        if (throwing) {
          // he gets a hand on him but the ball is coming out: a hit as he throws (ball.js reads qb.pressure = 1)
          st.qbHit = true;
          line.hitTick = tick;
          emit(world, 'qb_hit', {
            actor: s,
            target: q,
            text: `${s.id} hits ${q.id} as he throws.`,
            data: { dist: r2(sackD), closingSpeed: r2(closing), prob: r2(prob), roll: r2(roll), duringThrow: true },
          });
        } else {
          emit(world, 'missed_tackle', {
            actor: s,
            target: q,
            text: `${q.id} slips out of ${s.id}'s sack attempt.`,
            data: { dist: r2(sackD), closingSpeed: r2(closing), prob: r2(prob), roll: r2(roll), sack: true },
          });
        }
      }
    }
  } else if (gone && phase !== 'return' && st && st.throwTick >= 0 && tick - st.throwTick <= QB_HIT_WINDOW_TICKS && line.hitTick < 0 && q.state !== 'down') {
    // just after the release: a defender who was already arriving still hits him
    for (let i = OFFENSE_COUNT; i < n; i++) {
      const s = players[i];
      if (s.state === 'down' || s.engagedWith >= 0 || s.stun > 0) continue;
      const dx = q.x - s.x;
      const dy = q.y - s.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > fnum(s.d.tackleRange, 1) * sackScale * 0.9) continue;
      const closing = d > 1e-6 ? ((s.vx - q.vx) * dx + (s.vy - q.vy) * dy) / d : 0;
      if (closing < 1) continue;
      st.qbHit = true;
      line.hitTick = tick;
      emit(world, 'qb_hit', {
        actor: s,
        target: q,
        text: `${s.id} hits ${q.id} just after the throw.`,
        data: { dist: r2(d), closingSpeed: r2(closing), ticksAfterRelease: tick - st.throwTick, duringThrow: false },
      });
      break;
    }
  }

  // 5. Publish.
  pk.pressure = pressure;
  world.qb.pressure = pressure;
  if (world.metrics) world.metrics.qbPressure = pressure;
  if (st && preThrow) {
    if (pressure >= PRESSURE_EVENT_LEVEL && st.pressureTick < 0) {
      st.pressureTick = tick;
      st.pressured = true;
      const who = pk.topIdx >= 0 ? players[pk.topIdx] : null;
      const free = who && who.engagedWith < 0;
      const d = who ? Math.sqrt((who.x - q.x) * (who.x - q.x) + (who.y - q.y) * (who.y - q.y)) : 0;
      emit(world, 'pressure', {
        actor: who || undefined,
        target: q,
        text: !who ? 'Pressure: the pocket is collapsing.'
          : free ? `Pressure ${sideWord(pk.side)}: ${who.id} is loose ${d.toFixed(1)} yd from the quarterback.`
            : `Pressure ${sideWord(pk.side)}: ${who.id} is driving his blocker into the quarterback's lap.`,
        data: {
          dist: r2(d), pressure: r2(pressure), side: pk.side, kind: pk.kind, free: !!free, integrity: r2(pk.integrity),
          timeToQb: pk.minTimeToQb >= 0 ? r2(pk.minTimeToQb) : null, freeRushers: pk.freeCount,
        },
      });
    }
    if (st.pocketEndTick < 0 && (pk.integrity < POCKET_BROKEN_INTEGRITY || pressure >= POCKET_BROKEN_PRESSURE)) st.pocketEndTick = tick;
  }
}
