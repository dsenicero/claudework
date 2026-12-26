// Pattern-matching rule engine: turns a defender's `match` assignment into what he actually plays this tick, from
// what he can SEE of the receivers' releases (docs/SUBSYSTEMS.md 7.6, docs/COVERAGES.md).
//
//   init(world)                                     numbers the receivers from the SNAP ALIGNMENT and builds brain.match
//   resolve(world, defIdx, out?)                    -> { mode: 'zone'|'man'|'carry'|'rob'|'wall'|'sink', x, y, targetIdx,
//                                                        trigger, converted, role }
//   classifyRelease(world, defIdx, recvIdx, spec?)  -> 'vertical' | 'under' | 'out' | 'cross' | 'absent' | 'undeclared'
//   receiverNumbers(world)                          -> { L: [idx...], R: [idx...], backs: [idx...] } (alignment only)
//   matchState(world, defIdx) / describeMatch(world, defIdx)   read-only views for diagnostics
//   isBlindTo / setBlind / markPassed / hasPassed   the "blown call" and "already passed" memory shared with
//                                                   coverageBrain's zone exchanges
//
// How a rule runs (tables: defense/coverages.js matchRuleSpec):
//   1. Receivers are identified by ALIGNMENT numbering (#1 / #2 / #3 outside-in per side at the snap; the back is the
//      "final #3"). Nothing here reads a route definition: every decision uses perception.observe(), i.e. the
//      receiver's position / velocity one reaction time ago.
//   2. Each tick the first trigger (list order) whose release type the defender currently perceives becomes the
//      candidate. It must stay the candidate for the RECOGNITION DELAY before it fires:
//        recognition = MATCH_RECOG_FRAC x (recognitionTime + routeRecogTime) / 2 x variance.recognition
//      (both derived times already carry the Coaching-Lab recognitionDelayScale). A vertical stem is visible before the
//      carry threshold, so a sharp defender has already diagnosed it when the receiver gets there; a break (under /
//      out) starts the clock when it is seen. Poor prc / rrc = late conversion.
//   3. Firing converts the defender (man / carry / wall / rob / double / sink / zone), REPLACES player.assignment with a
//      new object carrying { mode, targetId, trigger } (the recorder logs it) and emits a `recognition` event naming
//      the receivers and the rule.
//   4. Pass-offs ("under!", "out!", the seam released at the carry limit) go to the defender the rule names. One seeded
//      draw per exchange: P(blown) = mean commErrorProb of the two defenders (awr / dis / prc, x defCommErrorRate).
//      Blown -> `blown_assignment`, the receiving defender is blind to that receiver for BLOWN_CALL_SEC. Otherwise the
//      call lands after the rule's commDelay and the receiving defender converts on it.
//   5. Switch releases (banjo): when #1 and #2 exchange lateral order inside the carry depth, each defender who sees
//      it re-numbers them (the new outside man is #1). Trips "solo": the weak safety poaches a vertical #3.
// Simplifications are listed in DECISIONS.md (coverage section).

import { DT, OFFENSE_COUNT } from '../core/constants.js';
import { rngNext } from '../core/rng.js';
import { observe } from './perception.js';
import { emit } from './events.js';
import { matchRuleSpec } from '../defense/coverages.js';
import { analyseOffense } from '../defense/numbering.js';

/** Default depths (yd beyond the LOS) used by classifyRelease when no spec is given. */
export const DEFAULT_CARRY_DEPTH = 8;
export const DEFAULT_UNDER_DEPTH = 5;
/** Share of the derived recognition time a match read costs (see header). */
export const MATCH_RECOG_FRAC = 0.7;
/** A defender who missed a call does not react to that receiver for this long (s). */
export const BLOWN_CALL_SEC = 1.1;
/** A walled receiver is released once he is this far (yd) past the defender laterally. */
export const WALL_RELEASE_YD = 5;
/** A sinking corner takes #2 going vertical only if he is no further inside the corner's deep-quarter landmark than this (a seam is the safety's). */
export const WHEEL_INSIDE_YD = 4;
/** Switch releases are only re-numbered inside this window after the snap (s). */
export const BANJO_WINDOW_SEC = 2.2;
/** The solo safety commits to a vertical #3 at this share of the carry depth (his eyes are on #3 from the snap). */
export const POACH_DEPTH_FRAC = 0.75;

const OBS = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const OBS2 = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const REL = { cls: 'undeclared', motion: 'none', depth: 0, x: 0, y: 0, vx: 0, vy: 0 };

// matchRuleSpec results per assignment object (pure memo: assignments are never mutated, only replaced).
const SPEC_CACHE = new WeakMap();

const RULE_LABEL = {
  q_corner: 'quarters corner', q_safety: 'quarters safety', q_apex: 'quarters apex', q_hook: 'quarters hook',
  c3_seam_curl_flat: 'Cover 3 seam-curl-flat', c3_hook: 'Cover 3 match hook',
};

function num(v, d) {
  return typeof v === 'number' && v === v && v !== Infinity && v !== -Infinity ? v : d;
}

function specOf(a) {
  let s = SPEC_CACHE.get(a);
  if (s === undefined) {
    s = matchRuleSpec(a) || null;
    SPEC_CACHE.set(a, s);
  }
  return s;
}

function r2(v) {
  return Math.round(v * 100) / 100;
}

function r4(v) {
  return Math.round(v * 10000) / 10000;
}

/** Ticks a defender needs to diagnose a release (>= 1). */
export function matchRecognitionTicks(player) {
  const d = player.d;
  const v = player.variance && player.variance.recognition > 0 ? player.variance.recognition : 1;
  const sec = MATCH_RECOG_FRAC * 0.5 * (num(d.recognitionTime, 0.55) + num(d.routeRecogTime, 0.42)) * v;
  const k = Math.round(sec / DT);
  return k < 1 ? 1 : k;
}

// ---------------------------------------------------------------------------------------------------------------------
// Alignment numbering
// ---------------------------------------------------------------------------------------------------------------------

function analyse(world) {
  const src = [];
  for (let i = 0; i < OFFENSE_COUNT && i < world.players.length; i++) {
    const p = world.players[i];
    if (!p || p.team === 'D') continue;
    src.push({
      id: p.id, pos: p.pos, onLine: p.onLine,
      align: { dx: num(p.homeX, p.x) - world.losX, dy: num(p.homeY, p.y) - world.ballY },
    });
  }
  return analyseOffense(src, { ballY: world.ballY, losX: world.losX });
}

function idxOf(world, rec) {
  if (!rec) return -1;
  const i = world.byId[rec.id];
  return i === undefined ? -1 : i;
}

/**
 * Receiver numbering at the snap from ALIGNMENT only (snap spots: a motion man counts where his motion ends).
 * Returns { L: [idx of #1, #2, ...], R: [...], backs: [idx...], strong: 'L'|'R', bunch: {L, R}, stack: {L, R} }.
 */
export function receiverNumbers(world) {
  const an = analyse(world);
  const out = { L: [], R: [], backs: [], strong: an.passStrength, bunch: an.bunch, stack: an.stack };
  for (let i = 0; i < an.receivers.L.length; i++) out.L.push(idxOf(world, an.receivers.L[i]));
  for (let i = 0; i < an.receivers.R.length; i++) out.R.push(idxOf(world, an.receivers.R[i]));
  for (let i = 0; i < an.backs.length; i++) out.backs.push(idxOf(world, an.backs[i]));
  return out;
}

function newState(a, nums) {
  const side = a.side === 'L' ? 'L' : 'R';
  const other = side === 'L' ? 'R' : 'L';
  const mine = nums[side];
  const back = nums.backs.length > 0 ? nums.backs[0] : -1;
  return {
    rule: a.rule, side, sgn: side === 'L' ? 1 : -1,
    k1: mine.length > 0 ? mine[0] : -1,
    k2: mine.length > 1 ? mine[1] : -1,
    k3: mine.length > 2 ? mine[2] : back,
    o1: nums[other].length > 0 ? nums[other][0] : -1,
    o2: nums[other].length > 1 ? nums[other][1] : -1,
    o3: nums[other].length > 2 ? nums[other][2] : -1,
    x3: a.rule === 'q_safety' && a.call === 'solo' && nums[other].length > 2 ? nums[other][2] : -1, // only the weak SAFETY poaches
    bunch: !!(nums.bunch[side] || nums.stack[side]),
    mode: 'zone', targetIdx: -1, trigger: null, role: null,
    fired: false, firedTick: -1, converted: false,
    cand: -1, candTick: -1, cand2: -1, cand2Tick: -1,
    swapped: false, carryTo: 0, passTo: null, passed: false, look: -1,
    callRecv: -1, callTick: -1, callWhen: null, callFrom: -1,
    seenTicks: 0, last: 'undeclared', crossIdx: -1, crossTick: -1,
  };
}

function ensure(world, p, a, numsIn) {
  let m = p.brain.match;
  if (m && m.rule === a.rule && m.side === (a.side === 'L' ? 'L' : 'R')) return m;
  m = newState(a, numsIn || receiverNumbers(world));
  p.brain.match = m;
  return m;
}

/** Engine hook: number the receivers once and build the scratch of every match defender. */
export function init(world) {
  let nums = null;
  for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
    const p = world.players[i];
    if (!p || !p.assignment || p.assignment.type !== 'match') continue;
    if (!nums) nums = receiverNumbers(world);
    p.brain.match = newState(p.assignment, nums);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Blown-call memory (shared with coverageBrain's zone exchanges)
// ---------------------------------------------------------------------------------------------------------------------

/** Make `player` blind to receiver `recvIdx` until `untilTick` (a blown call: he does not relate to him). */
export function setBlind(player, recvIdx, untilTick) {
  player.brain.blindIdx = recvIdx;
  player.brain.blindUntil = untilTick;
}

/** Remember that `player` has already passed receiver `recvIdx` on (one exchange per defender and receiver). */
export function markPassed(player, recvIdx) {
  player.brain.passMask = (player.brain.passMask | 0) | (1 << recvIdx);
}

/** Has `player` already passed receiver `recvIdx` on? */
export function hasPassed(player, recvIdx) {
  return ((player.brain.passMask | 0) & (1 << recvIdx)) !== 0;
}

/** True while `player` is still unaware of `recvIdx` after a blown call. */
export function isBlindTo(player, recvIdx, tick) {
  const b = player.brain;
  return b.blindIdx === recvIdx && tick < b.blindUntil;
}

// ---------------------------------------------------------------------------------------------------------------------
// Release reading
// ---------------------------------------------------------------------------------------------------------------------

function readRelease(world, defIdx, recvIdx, carry, under, out) {
  const r = world.players[recvIdx];
  observe(world, defIdx, recvIdx, OBS);
  // Depth is the defender's BELIEF about where the receiver is now: the last thing he saw, carried forward along the
  // velocity he saw (dead reckoning over his own reaction time). A change of direction inside that time is invisible.
  out.x = OBS.x + OBS.vx * OBS.age;
  out.y = OBS.y + OBS.vy * OBS.age;
  const depth = out.x - world.losX;
  const sp = Math.sqrt(OBS.vx * OBS.vx + OBS.vy * OBS.vy);
  out.depth = depth;
  out.vx = OBS.vx;
  out.vy = OBS.vy;
  out.motion = 'none';
  const tSnap = (world.tick - world.snapTick) * DT;
  if (depth < 0.5 && sp < 2) {
    out.cls = tSnap > 1.2 ? 'absent' : 'undeclared';
    return out;
  }
  if (sp < 1.5) {
    out.cls = 'undeclared';
    return out;
  }
  const side = num(r.homeY, OBS.y) >= world.ballY ? 1 : -1; // +1 = lined up on the offense's left
  const lateral = Math.abs(OBS.vy) > Math.abs(OBS.vx);
  if (!lateral) {
    out.motion = OBS.vx > 0 ? 'up' : 'none';
    out.cls = depth >= carry && OBS.vx > 0 ? 'vertical' : 'undeclared';
    return out;
  }
  if (OBS.vy * side > 0) {
    out.motion = 'out';
    out.cls = 'out';
    return out;
  }
  out.motion = 'in';
  out.cls = depth < under ? 'under' : 'cross';
  return out;
}

/**
 * How has receiver `recvIdx` released, as defender `defIdx` perceives it right now?
 *   'vertical'    past carryDepth and still going mostly downfield
 *   'under'       still shallower than underDepth and now moving mostly toward / across the ball
 *   'out'         moving toward his own sideline (away from the ball) faster than downfield
 *   'cross'       moving toward / across the ball faster than downfield, beyond underDepth
 *   'absent'      behind the line and not coming (blocking / still in the backfield)
 *   'undeclared'  nothing readable yet
 * spec: { carryDepth?, underDepth? } (e.g. a matchRuleSpec result).
 */
export function classifyRelease(world, defIdx, recvIdx, spec) {
  if (!world.players[recvIdx]) return 'absent';
  const carry = spec && spec.carryDepth > 0 ? spec.carryDepth : DEFAULT_CARRY_DEPTH;
  const under = spec && spec.underDepth > 0 ? spec.underDepth : DEFAULT_UNDER_DEPTH;
  return readRelease(world, defIdx, recvIdx, carry, under, REL).cls;
}

// ---------------------------------------------------------------------------------------------------------------------
// The rule engine
// ---------------------------------------------------------------------------------------------------------------------

function keyIdx(m, key) {
  if (key === '#1') return m.k1;
  if (key === '#2') return m.k2;
  if (key === '#3') return m.k3;
  return -1;
}

function keyName(m, idx) {
  if (idx < 0) return 'nobody';
  if (idx === m.k1) return '#1';
  if (idx === m.k2) return '#2';
  if (idx === m.k3 || idx === m.x3) return '#3';
  // (a crosser from the other side of the formation keeps the number he lined up with there)
  if (idx === m.o1) return 'far-side #1';
  if (idx === m.o2) return 'far-side #2';
  if (idx === m.o3) return 'far-side #3';
  return 'the receiver';
}

function recvText(world, m, idx) {
  if (idx < 0) return 'nobody';
  return `${keyName(m, idx)} (${world.players[idx].id})`;
}

// Replace the assignment object (never mutate: it is a reference into the PlayConfig; the recorder logs the change).
function convert(world, p, m) {
  const a = p.assignment;
  const spec = SPEC_CACHE.get(a);
  const next = Object.assign({}, a, {
    mode: m.mode,
    targetId: m.targetIdx >= 0 ? world.players[m.targetIdx].id : null,
    trigger: m.trigger,
  });
  if (m.role) next.role = m.role;
  else if (next.role !== undefined) delete next.role;
  if (spec !== undefined) SPEC_CACHE.set(next, spec);
  p.assignment = next;
  m.converted = true;
}

function findReceiver(world, fromIdx, m, to) {
  // the defender a pass-off goes to: same rule name (same side, except the hook who is alone), or a zone family name;
  // several candidates -> the one nearest the caller (true positions: this is the defense talking to itself)
  const from = world.players[fromIdx];
  const lone = to === 'q_hook' || to === 'c3_hook'; // there is one hook defender; everybody else is found by side
  let best = -1;
  let bestD = Infinity;
  for (let j = OFFENSE_COUNT; j < world.players.length; j++) {
    if (j === fromIdx) continue;
    const q = world.players[j];
    const a = q.assignment;
    if (!a || q.state === 'down') continue;
    let ok = false;
    if (a.type === 'match' && a.rule === to) ok = lone || a.side === m.side;
    else if (a.type === 'zone' && typeof a.zone === 'string' && a.zone.indexOf(to) === 0) ok = true;
    if (!ok) continue;
    const dx = q.x - from.x;
    const dy = q.y - from.y;
    let d2 = dx * dx + dy * dy;
    if (a.side === m.side) d2 -= 400;
    if (d2 < bestD) {
      bestD = d2;
      best = j;
    }
  }
  return best;
}

const WHEN_TEXT = {
  vertical: 'vertical', under: 'under', out: 'out to the flat', cross: 'crossing', absent: 'not out',
};

// One exchange = one seeded draw. Returns the receiving defender's idx, or -1 when nobody is there to take him.
function passOff(world, p, m, spec, recvIdx, to, when) {
  if (recvIdx < 0 || !to) return -1;
  const j = findReceiver(world, p.idx, m, to);
  if (j < 0) return -1;
  const q = world.players[j];
  const r = world.players[recvIdx];
  markPassed(p, recvIdx);
  // he has him already, or has already been told: nothing to exchange (and no second chance to blow it)
  const qm0 = q.brain.match;
  if (qm0 && qm0.callRecv === recvIdx) return j;
  if (isBlindTo(q, recvIdx, world.tick)) return j;
  const label0 = RULE_LABEL[m.rule] || m.rule;
  if (qm0 && qm0.targetIdx === recvIdx && qm0.mode !== 'rob' && qm0.mode !== 'zone' && qm0.mode !== 'sink') {
    // nothing can go wrong with this one: no draw
    emit(world, 'handoff_pass_off', {
      actor: p, target: q,
      text: `${p.id} passes ${recvText(world, m, recvIdx)} to ${q.id}: ${r.id} is ${WHEN_TEXT[when] || when} (${label0} rule) - ${q.id} already has him.`,
      data: { receiver: r.id, rule: m.rule, to, when, prob: 0, roll: null, blown: false, already: true, commDelay: spec.commDelay },
    });
    return j;
  }
  // somebody else has already matched him man-to-man (a poaching safety, a corner on the wheel): no call is made
  for (let k = OFFENSE_COUNT; k < world.players.length; k++) {
    if (k === p.idx || k === j) continue;
    const km = world.players[k].brain.match;
    if (km && km.targetIdx === recvIdx && km.mode === 'man') return k;
  }
  let prob = 0.5 * (num(p.d.commErrorProb, 0.09) + num(q.d.commErrorProb, 0.09));
  if (prob < 0) prob = 0;
  else if (prob > 0.95) prob = 0.95;
  const roll = rngNext(world.rng);
  const blown = roll < prob;
  const label = RULE_LABEL[m.rule] || m.rule;
  emit(world, 'handoff_pass_off', {
    actor: p, target: q,
    text: `${p.id} passes ${recvText(world, m, recvIdx)} to ${q.id}: ${r.id} is ${WHEN_TEXT[when] || when} (${label} rule).`,
    data: { receiver: r.id, rule: m.rule, to, when, prob: r4(prob), roll: r4(roll), blown, commDelay: spec.commDelay },
  });
  if (blown) {
    const until = world.tick + Math.round(BLOWN_CALL_SEC / DT) + matchRecognitionTicks(q);
    setBlind(q, recvIdx, until);
    emit(world, 'blown_assignment', {
      actor: q, target: r,
      text: `${q.id} misses the "${when}" call from ${p.id}: blown hand-off, ${r.id} is uncovered until he sees it himself.`,
      data: { receiver: r.id, from: p.id, rule: m.rule, when, prob: r4(prob), roll: r4(roll), blindSec: r2((until - world.tick) * DT) },
    });
    return j;
  }
  const qm = q.brain.match;
  if (qm && q.assignment.type === 'match') {
    qm.callRecv = recvIdx;
    qm.callTick = world.tick + Math.round(num(spec.commDelay, 0.25) / DT);
    qm.callWhen = when;
    qm.callFrom = p.idx;
  }
  return j;
}

// The call from a team mate arrives (after the communication delay): take the receiver unless already locked deep.
function acceptCall(world, p, m) {
  const recvIdx = m.callRecv;
  const when = m.callWhen;
  m.callRecv = -1;
  if (recvIdx < 0 || isBlindTo(p, recvIdx, world.tick)) return;
  if ((m.mode === 'man' || m.mode === 'carry') && m.targetIdx >= 0 && m.targetIdx !== recvIdx) return; // assignment conflict: keep his man
  if (m.targetIdx === recvIdx && (m.mode === 'man' || m.mode === 'carry' || m.mode === 'wall')) return;
  const hook = m.rule === 'q_hook' || m.rule === 'c3_hook';
  m.mode = hook && when !== 'vertical' ? 'wall' : 'man';
  m.targetIdx = recvIdx;
  m.trigger = when;
  m.role = null;
  m.fired = true;
  m.firedTick = world.tick;
  m.passTo = null;
  m.passed = false;
  convert(world, p, m);
}

function thenText(world, m, t, idx) {
  const who = recvText(world, m, idx);
  switch (t.then) {
    case 'man': return `locks ${who} man-to-man`;
    case 'flat': return `takes ${who} to the flat`;
    case 'carry': return `carries ${who} up the seam to ${Math.round(m.carryTo)} yd`;
    case 'rob': return `robs ${recvText(world, m, m.targetIdx)} from the inside`;
    case 'double': return `brackets ${recvText(world, m, m.targetIdx)} (${m.role || 'over'})`;
    case 'wall': return `walls ${who}`;
    case 'sink': return `sinks into the deep quarter, eyes to ${recvText(world, m, m.look)}`;
    default: return 'plays his zone';
  }
}

function fire(world, p, m, spec, t, idx, depth, silent) {
  m.fired = true;
  m.firedTick = world.tick;
  m.trigger = t.when;
  m.role = null;
  m.passTo = null;
  m.passed = false;
  m.look = -1;
  m.targetIdx = -1;
  switch (t.then) {
    case 'man':
    case 'flat':
      m.mode = 'man';
      m.targetIdx = idx;
      if (t.then === 'flat') m.role = 'flat';
      break;
    case 'carry':
      m.mode = 'carry';
      m.targetIdx = idx;
      m.carryTo = num(t.carryTo, spec.carryTo);
      m.passTo = t.passTo || null;
      break;
    case 'rob':
    case 'double': {
      const tgt = keyIdx(m, t.target);
      if (tgt >= 0) {
        m.mode = 'rob';
        m.targetIdx = tgt;
        m.role = t.then === 'double' ? (t.role || 'over') : 'inside';
      } else m.mode = 'zone';
      break;
    }
    case 'wall':
      m.mode = 'wall';
      m.targetIdx = idx;
      m.passTo = t.passTo || null;
      break;
    case 'sink':
      m.mode = 'sink';
      m.look = keyIdx(m, t.lookTo);
      break;
    default:
      m.mode = 'zone';
  }
  if (m.mode === 'wall' && idx < 0) m.mode = 'zone';
  convert(world, p, m);
  if (silent || idx < 0) return;
  const label = RULE_LABEL[m.rule] || m.rule;
  const delay = (world.tick - m.candTick) * DT + num(p.d.reactionTime, 0.33);
  emit(world, 'recognition', {
    actor: p, target: world.players[idx],
    text: `${p.id} reads ${recvText(world, m, idx)} ${WHEN_TEXT[t.when] || t.when} at ${Math.max(0, depth).toFixed(0)} yd and ${thenText(world, m, t, idx)} (${label} rule).`,
    data: { rule: m.rule, when: t.when, then: t.then, receiver: world.players[idx].id, depth: r2(depth), delay: r2(delay), mode: m.mode },
  });
  // immediate calls: a zone / rob / double conversion hands the key receiver to the defender the rule names
  if (t.then === 'zone' && t.passTo) passOff(world, p, m, spec, idx, t.passTo, t.when);
  else if (t.then === 'rob' || t.then === 'double') {
    let to = null;
    for (let k = 0; k < spec.passOff.length; k++) {
      const po = spec.passOff[k];
      if (po.give !== t.key || po.when !== t.when) continue;
      if (po.minDepth !== undefined) {
        if (depth >= po.minDepth) to = po.to;
      } else if (!to) to = po.to;
    }
    if (!to && t.when === 'cross') to = 'q_hook';
    if (to) passOff(world, p, m, spec, idx, to, t.when);
  }
}

// Does the perceived release pre-match the trigger (motion type), and fully match it (depth reached)?
function preMatch(t, rel) {
  if (t.when === 'vertical') return rel.motion === 'up' && rel.depth >= 1;
  if (t.when === 'out') return rel.cls === 'out';
  if (t.when === 'under') return rel.cls === 'under' || (rel.cls === 'cross' && rel.depth <= num(t.depth, DEFAULT_CARRY_DEPTH) + 2);
  if (t.when === 'cross') return rel.cls === 'cross';
  if (t.when === 'absent') return rel.cls === 'absent';
  return false;
}

function fullMatch(t, rel) {
  if (t.when === 'vertical') return rel.depth >= Math.max(1.5, num(t.depth, 0));
  return true;
}

/** Phase 5 final: a match defender with no #2 plays his zone AND keeps reading #3 / the back when his rule has a trigger on him. */
export const ABSENT_KEEPS_READING = true;
function readsKey3(trig) {
  for (let k = 0; k < trig.length; k++) if (trig[k].key === '#3') return true;
  return false;
}

/** A crosser threatens the weak hook: perceived past the line, shallower than this (yd) ... */
export const CROSSER_MAX_DEPTH = 8;
/** ... moving toward the defender's side faster than this (yd/s) ... */
export const CROSSER_MIN_SPEED = 2.5;
/** ... and no farther than this (yd) on the far side of the ball. */
export const CROSSER_REACH_YD = 9;
const OBSC = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
function crosserComing(world, p, m, exceptIdx) {
  for (let i = 0; i < OFFENSE_COUNT; i++) {
    if (i === exceptIdx) continue;
    const r = world.players[i];
    if (r.pos !== 'WR' && r.pos !== 'TE' && r.pos !== 'RB' && r.pos !== 'FB') continue;
    observe(world, p.idx, i, OBSC);
    const depth = OBSC.x + OBSC.vx * OBSC.age - world.losX;
    if (depth < 0.5 || depth > CROSSER_MAX_DEPTH) continue;
    if (OBSC.vy * m.sgn < CROSSER_MIN_SPEED || Math.abs(OBSC.vy) < Math.abs(OBSC.vx)) continue;
    const off = (OBSC.y + OBSC.vy * OBSC.age - world.ballY) * m.sgn; // < 0: still on the far side of the ball
    if (off > -CROSSER_REACH_YD && off < 4) return i;
  }
  return -1;
}
const FIRST_CROSSER = { when: 'cross', key: 'any', then: 'man', doc: 'No #2: the first crosser into the hook is his man.' };

function evalTriggers(world, p, m, spec) {
  const tick = world.tick;
  const trig = spec.triggers;
  // MEG: man #1 everywhere from the snap, no read
  if (spec.technique === 'MEG' && m.k1 >= 0) {
    m.candTick = tick;
    fire(world, p, m, spec, trig[0], m.k1, 0, true);
    return;
  }
  let cand = -1;
  let candKey = -1;
  let candDepth = 0;
  let full = false;
  for (let k = 0; k < trig.length; k++) {
    const t = trig[k];
    if (t.key === 'any') continue; // crossers through the hook are walled by the zone technique (coverageBrain)
    const idx = keyIdx(m, t.key);
    if (t.when === 'absent' && idx < 0) {
      // nobody lines up there: a pre-snap check, no read needed
      m.candTick = tick;
      if (m.x3 >= 0) {
        // solo call: he keeps his deep quarter and his eyes on #3 across the formation instead of widening to #1
        m.fired = true;
        m.firedTick = tick;
        m.trigger = 'absent';
        m.mode = 'zone';
        return;
      }
      if (ABSENT_KEEPS_READING && m.k3 >= 0 && readsKey3(trig)) {
        // (phase 5 final) "No #2: play your zone" is where he stands, not the end of his read. A defender whose
        // rule also names #3 / the back ("final 3": the back to the flat is his) keeps his eyes on him from the
        // zone. Before this the pre-snap check fired the rule for good and the back's release was never read: in
        // the Quarters solo check the weak apex sat in the weak hook while the back caught a swing with nobody
        // within 5 yd (Sail v Quarters Match 9.3 -> 18.5 yd/play once his base zone moved from curl-flat to hook).
        m.mode = 'zone';
        m.trigger = 'absent';
        // ... "the back or the first crosser": a crosser seen coming into his hook for a recognition time is his
        // man (nobody else has him: the strong apex passed him on and the hook defender is carrying #3)
        const cx = crosserComing(world, p, m, -1);
        if (cx !== m.crossIdx) {
          m.crossIdx = cx;
          m.crossTick = tick;
        }
        if (cx >= 0 && tick - m.crossTick >= matchRecognitionTicks(p)) {
          m.candTick = m.crossTick;
          observe(world, p.idx, cx, OBSC);
          fire(world, p, m, spec, FIRST_CROSSER, cx, OBSC.x - world.losX, false);
          return;
        }
        break;
      }
      fire(world, p, m, spec, t, -1, 0, true);
      return;
    }
    if (idx < 0 || isBlindTo(p, idx, tick)) continue;
    readRelease(world, p.idx, idx, spec.carryDepth, spec.underDepth, REL);
    // (phase 5 final) with no #2 on his side "#3 out" is the back releasing toward THIS defender's sideline -
    // whichever side of the ball the back lined up on (readRelease's "out" is relative to the receiver's own side)
    if (ABSENT_KEEPS_READING && t.key === '#3' && t.when === 'out' && m.k2 < 0 && m.k3 >= 0 && REL.cls !== 'absent' && REL.cls !== 'undeclared') {
      const lateral = Math.abs(REL.vy) > Math.abs(REL.vx);
      REL.cls = lateral && REL.vy * m.sgn > 0 && (REL.y - world.ballY) * m.sgn > -1 ? 'out' : REL.cls === 'out' ? 'cross' : REL.cls;
      // "the back or the first crosser": with a crosser already on his way into this defender's hook the back to
      // the flat is the longer, slower throw - he stays for the crosser and rallies to the back
      if (REL.cls === 'out' && crosserComing(world, p, m, idx) >= 0) continue;
    }
    if (!preMatch(t, REL)) continue;
    cand = k;
    candKey = idx;
    candDepth = REL.depth;
    full = fullMatch(t, REL);
    break;
  }
  if (cand !== m.cand) {
    m.cand = cand;
    m.candTick = tick;
  }
  m.last = cand >= 0 ? trig[cand].when : 'undeclared';
  if (cand < 0) return;
  m.seenTicks = tick - m.candTick;
  if (!full || m.seenTicks < matchRecognitionTicks(p)) return;
  fire(world, p, m, spec, trig[cand], candKey, candDepth, false);
}

// Trips "solo" check: the weak safety poaches #3 from the trips side when he runs vertical.
function checkPoach(world, p, m, spec) {
  if (m.x3 < 0 || (m.fired && m.trigger !== 'absent')) return;
  if (isBlindTo(p, m.x3, world.tick)) return;
  readRelease(world, p.idx, m.x3, spec.carryDepth, spec.underDepth, REL);
  const pre = REL.motion === 'up' && REL.depth >= 1;
  if (!pre) {
    m.cand2 = -1;
    return;
  }
  if (m.cand2 !== 1) {
    m.cand2 = 1;
    m.cand2Tick = world.tick;
  }
  if (REL.depth < POACH_DEPTH_FRAC * spec.carryDepth || world.tick - m.cand2Tick < matchRecognitionTicks(p)) return;
  m.fired = true;
  m.firedTick = world.tick;
  m.mode = 'man';
  m.targetIdx = m.x3;
  m.trigger = 'vertical';
  m.role = null;
  m.cand2 = -1;
  convert(world, p, m);
  emit(world, 'recognition', {
    actor: p, target: world.players[m.x3],
    text: `${p.id} poaches #3 (${world.players[m.x3].id}) vertical from the trips side at ${REL.depth.toFixed(0)} yd (quarters solo check).`,
    data: { rule: m.rule, when: 'vertical', then: 'man', receiver: world.players[m.x3].id, depth: r2(REL.depth), call: 'solo', mode: 'man' },
  });
}

// Switch release / banjo: #1 and #2 have exchanged lateral order close to the line.
function checkSwitch(world, p, m, spec) {
  if (m.swapped || m.k1 < 0 || m.k2 < 0 || spec.technique === 'MEG') return;
  const t = (world.tick - world.snapTick) * DT;
  if (t < 0.25 || t > BANJO_WINDOW_SEC) return;
  observe(world, p.idx, m.k1, OBS);
  observe(world, p.idx, m.k2, OBS2);
  const d1 = OBS.x - world.losX;
  const d2 = OBS2.x - world.losX;
  if (d1 < 0.5 || d2 < 0.5 || d1 > spec.carryDepth || d2 > spec.carryDepth) return;
  if (m.sgn * (OBS2.y - OBS.y) < 1) return; // #2 is not (yet) outside #1
  // they must be exchanging, not just drifting: the two are moving toward each other's side
  if (m.sgn * (OBS2.vy - OBS.vy) < 1.5) return;
  const a = m.k1;
  m.k1 = m.k2;
  m.k2 = a;
  m.swapped = true;
  m.cand = -1;
  m.candTick = world.tick;
  if (m.fired) {
    // he had already reacted to the first step of the release: back to the read with the new numbering
    m.fired = false;
    m.trigger = null;
    m.cand2 = -1;
    toZone(world, p, m);
  }
  emit(world, 'recognition', {
    actor: p, target: world.players[m.k1],
    text: `${p.id} sees a switch release: ${world.players[m.k1].id} is now #1 and ${world.players[m.k2].id} is #2 (banjo${m.bunch ? ' vs bunch / stack' : ''}).`,
    data: { rule: m.rule, when: 'switch', receiver: world.players[m.k1].id, other: world.players[m.k2].id, banjo: true },
  });
}

function toZone(world, p, m) {
  m.mode = 'zone';
  m.targetIdx = -1;
  m.role = null;
  m.passTo = null;
  convert(world, p, m);
}

// After a rule fired: carry limits, wall releases, the sinking corner's look to #2.
function progress(world, p, m, spec) {
  const tick = world.tick;
  if (m.mode === 'carry' && m.targetIdx >= 0) {
    readRelease(world, p.idx, m.targetIdx, spec.carryDepth, spec.underDepth, REL);
    if (REL.depth >= m.carryTo && REL.motion === 'up') {
      // the seam is released to the deep defender at the carry limit; this defender sinks under #1
      if (!m.passed) {
        m.passed = true;
        passOff(world, p, m, spec, m.targetIdx, m.passTo, 'vertical');
      }
      toZone(world, p, m);
      return;
    }
    // he stopped being vertical before the limit: out = mine (first to the flat), in = wall and pass inside
    const c = REL.motion === 'out' ? 2 : REL.motion === 'in' ? 3 : -1;
    if (c !== m.cand2) {
      m.cand2 = c;
      m.cand2Tick = tick;
    }
    if (c > 0 && tick - m.cand2Tick >= (matchRecognitionTicks(p) >> 1)) {
      m.mode = c === 2 ? 'man' : 'wall';
      m.role = c === 2 ? 'flat' : null;
      m.trigger = c === 2 ? 'out' : 'under';
      if (c === 3) m.passTo = m.rule === 'q_apex' ? 'q_hook' : m.rule === 'c3_seam_curl_flat' ? 'c3_hook' : null;
      m.cand2 = -1;
      convert(world, p, m);
      emit(world, 'recognition', {
        actor: p, target: world.players[m.targetIdx],
        text: `${p.id} sees ${recvText(world, m, m.targetIdx)} break ${c === 2 ? 'out' : 'in'} off the seam at ${REL.depth.toFixed(0)} yd and ${c === 2 ? 'takes him to the flat' : 'walls him'} (${RULE_LABEL[m.rule] || m.rule} rule).`,
        data: { rule: m.rule, when: m.trigger, then: m.mode, receiver: world.players[m.targetIdx].id, depth: r2(REL.depth), mode: m.mode },
      });
    }
    return;
  }
  if (m.mode === 'wall' && m.targetIdx >= 0) {
    observe(world, p.idx, m.targetIdx, OBS);
    const bx = OBS.x + OBS.vx * OBS.age;
    const by = OBS.y + OBS.vy * OBS.age;
    // he is walled while he is in this defender's area: measured from the rule's landmark, not from the defender
    // (who is running with him), so a crosser is carried a few yards and then handed on, never chased across the field
    const a = p.assignment;
    const lmY = a && a.landmark ? world.ballY + a.landmark.dy : p.y;
    const gone = Math.abs(by - lmY) > WALL_RELEASE_YD && (by - lmY) * OBS.vy > 0;
    const deep = bx - world.losX > spec.carryTo + 3;
    if (gone || deep) {
      if (!m.passed) {
        m.passed = true;
        let to = m.passTo;
        if (!to) to = m.rule === 'q_hook' ? 'q_apex' : m.rule === 'c3_hook' ? 'c3_seam_curl_flat' : null;
        // a crosser is handed to the defender on the side he is running to
        const save = m.side;
        if (m.rule === 'q_hook' || m.rule === 'c3_hook') m.side = OBS.vy > 0 ? 'L' : 'R';
        passOff(world, p, m, spec, m.targetIdx, deep ? (m.rule.indexOf('c3') === 0 ? 'deep_third' : 'q_safety') : to, deep ? 'vertical' : 'cross');
        m.side = save;
      }
      toZone(world, p, m);
    }
    return;
  }
  if (m.mode === 'sink') {
    // the key receiver turns back up the field after all (out-and-up, stutter-go): man only deep still applies
    let again = false;
    if (m.k1 >= 0 && !isBlindTo(p, m.k1, tick)) {
      readRelease(world, p.idx, m.k1, spec.carryDepth, spec.underDepth, REL);
      again = REL.cls === 'vertical';
    }
    let outside = false;
    let wheel = false;
    if (!again && m.look >= 0 && !isBlindTo(p, m.look, tick)) {
      readRelease(world, p.idx, m.look, spec.carryDepth, spec.underDepth, REL);
      // #2 coming into the deep outside quarter: corner route, out-and-up or wheel
      outside = REL.motion === 'out' && REL.depth >= spec.underDepth;
      const pa = p.assignment;
      const lmDy = pa && pa.landmark ? pa.landmark.dy : p.y - world.ballY;
      wheel = REL.motion === 'up' && REL.depth >= spec.underDepth && m.sgn * (REL.y - world.ballY) > m.sgn * lmDy - WHEEL_INSIDE_YD;
    }
    const c = again ? 5 : outside || wheel ? 4 : -1;
    if (c !== m.cand2) {
      m.cand2 = c;
      m.cand2Tick = tick;
    }
    if (c > 0 && tick - m.cand2Tick >= matchRecognitionTicks(p)) {
      const tgt = again ? m.k1 : m.look;
      m.mode = 'man';
      m.targetIdx = tgt;
      m.trigger = outside ? 'out' : 'vertical';
      m.cand2 = -1;
      convert(world, p, m);
      emit(world, 'recognition', {
        actor: p, target: world.players[tgt],
        text: again
          ? `${p.id}, sinking, sees ${recvText(world, m, tgt)} turn back up the field at ${REL.depth.toFixed(0)} yd and locks him man-to-man (${RULE_LABEL[m.rule] || m.rule} rule).`
          : `${p.id}, sinking off #1, picks up ${recvText(world, m, tgt)} on the ${outside ? 'corner / out-and-up' : 'wheel'} at ${REL.depth.toFixed(0)} yd (${RULE_LABEL[m.rule] || m.rule} rule).`,
        data: { rule: m.rule, when: m.trigger, then: 'man', receiver: world.players[tgt].id, depth: r2(REL.depth), mode: 'man' },
      });
    }
  }
}

/**
 * What a `match` defender plays this tick.
 * Returns out = { mode, x, y, targetIdx, trigger, converted, role }:
 *   zone / sink   play the base zone (x, y = its landmark); `sink` = the corner staying over the top after #1 went short
 *   man / carry   cover targetIdx man-to-man (carry = until the rule's carry limit); x, y = where he believes him to be
 *   wall          collision and squeeze targetIdx, staying on his upfield side
 *   rob           x, y = the bracket spot on targetIdx (#1): role 'inside' (rob the dig / post) or 'over' / 'outside'
 * `converted` is true only on the tick a rule fired (player.assignment was replaced on that tick).
 */
export function resolve(world, defIdx, out) {
  const o = out || {};
  const p = world.players[defIdx];
  const a = p.assignment;
  const lm = a && a.landmark ? a.landmark : null;
  o.mode = 'zone';
  o.x = lm ? world.losX + lm.dx : p.x;
  o.y = lm ? world.ballY + lm.dy : p.y;
  o.targetIdx = -1;
  o.trigger = null;
  o.converted = false;
  o.role = null;
  if (!a || a.type !== 'match') return o;
  const spec = specOf(a);
  if (!spec) return o;
  const m = ensure(world, p, a, null);
  m.converted = false;
  if (world.tick > world.snapTick) {
    checkSwitch(world, p, m, spec);
    if (m.callRecv >= 0 && world.tick >= m.callTick) acceptCall(world, p, m);
    if (!m.fired) evalTriggers(world, p, m, spec);
    else progress(world, p, m, spec);
    checkPoach(world, p, m, spec);
  }
  o.mode = m.mode;
  o.targetIdx = m.targetIdx;
  o.trigger = m.trigger;
  o.converted = m.converted;
  o.role = m.role;
  if (m.targetIdx >= 0 && (m.mode === 'man' || m.mode === 'carry' || m.mode === 'wall')) {
    observe(world, defIdx, m.targetIdx, OBS);
    o.x = OBS.x + OBS.vx * OBS.age;
    o.y = OBS.y + OBS.vy * OBS.age;
  } else if (m.mode === 'rob' && m.targetIdx >= 0) {
    observe(world, defIdx, m.targetIdx, OBS);
    const bx = OBS.x + OBS.vx * OBS.age;
    const by = OBS.y + OBS.vy * OBS.age;
    const inS = by > world.ballY ? -1 : 1; // toward the ball
    const depth = bx - world.losX;
    if (m.role === 'over') {
      o.x = Math.max(o.x, bx + 4.5);
      o.y = by + inS * 1.5;
    } else if (m.role === 'outside') {
      o.x = Math.max(o.x - 2, bx + 2);
      o.y = by - inS * 2;
    } else {
      // inside: squat on the dig / post window - inside #1 and just over him once he is past the linebackers
      const robY = by + inS * 3;
      if (depth >= 6) {
        o.x = Math.max(o.x - 3, bx + 1.5);
        o.y = robY;
      } else {
        o.y = o.y + (robY - o.y) * 0.5;
      }
    }
  }
  return o;
}

/** Read-only copy of a match defender's rule state (diagnostics), or null. */
export function matchState(world, defIdx) {
  const p = world.players[defIdx];
  const m = p && p.brain ? p.brain.match : null;
  if (!m) return null;
  return {
    rule: m.rule, side: m.side, mode: m.mode, trigger: m.trigger, role: m.role,
    targetIdx: m.targetIdx, keys: { '#1': m.k1, '#2': m.k2, '#3': m.k3 },
    fired: m.fired, since: m.firedTick >= 0 ? r2((m.firedTick - world.snapTick) * DT) : null,
    reading: m.last, swapped: m.swapped,
  };
}

/** Plain-English sentence about what a match defender is doing right now. */
export function describeMatch(world, defIdx) {
  const p = world.players[defIdx];
  const m = p && p.brain ? p.brain.match : null;
  if (!m) return '';
  const label = RULE_LABEL[m.rule] || m.rule;
  const key = m.rule === 'q_corner' ? m.k1 : m.rule === 'q_hook' || m.rule === 'c3_hook' ? m.k3 : m.k2;
  if (!m.fired) return `${p.id} (${label}) is reading ${recvText(world, m, key)}: ${m.last}.`;
  const tgt = recvText(world, m, m.targetIdx);
  switch (m.mode) {
    case 'man': return `${p.id} (${label}) matched ${tgt} man-to-man after reading "${m.trigger}".`;
    case 'carry': return `${p.id} (${label}) is carrying ${tgt} vertical to ${Math.round(m.carryTo)} yd.`;
    case 'wall': return `${p.id} (${label}) is walling ${tgt}.`;
    case 'rob': return `${p.id} (${label}) is bracketing ${tgt} (${m.role || 'inside'}) after reading "${m.trigger}".`;
    case 'sink': return `${p.id} (${label}) is sinking in the deep quarter, eyes on ${recvText(world, m, m.look)}.`;
    default: return `${p.id} (${label}) is playing his zone${m.trigger ? ` after reading "${m.trigger}"` : ''}.`;
  }
}
