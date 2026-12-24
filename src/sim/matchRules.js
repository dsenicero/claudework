// BASELINE STUB - to be replaced.
// =====================================================================================================================
// WORK ORDER: matchRules.js - pattern-matching: turns a defender's `match` assignment into what he actually does
// this tick, from what he can SEE of the receivers' releases.
// =====================================================================================================================
// Not called by the engine directly; coverageBrain.update calls resolve() for every defender whose assignment type
// is 'match'.
//   init(world)                          once after createWorld.
//   resolve(world, defIdx, out?)         -> out = { mode: 'zone' | 'man' | 'carry' | 'rob' | 'wall' | 'sink',
//                                                   x, y (field-frame point to play), targetIdx (-1 unless he has
//                                                   matched a receiver), trigger (MATCH_WHEN value or null),
//                                                   converted (true on the tick the rule fired) }
//   classifyRelease(world, defIdx, recvIdx, spec?) -> 'vertical' | 'under' | 'out' | 'cross' | 'absent' | 'undeclared'
//
// The rule tables live in src/defense/coverages.js: matchRuleSpec(assignment) returns
//   { rule, key ('#1' | '#2' | '#3' ...), technique, baseZone, carryDepth, underDepth, carryTo, commDelay,
//     triggers: [{ when (MATCH_WHEN), key, then (MATCH_THEN), depth?, target?, role?, carryTo?, passTo?, lookTo? }],
//     passOff: [...] }.
// The receiver a key refers to ('#2 strong' etc.) is found from the PRE-SNAP alignment (defense/numbering.js
// analyseOffense(play.offense.players, ...) reads alignment only) - never from routes.
//
// Reads:  the defender's assignment (rule, side, zone, landmark, params), receivers ONLY through
//         perception.observe(world, defIdx, recvIdx, ...) (reaction-delayed), own d.{routeRecogTime, zoneSkill,
//         manSkill, commErrorProb}, player.variance.recognition, world.P.{recognitionDelayScale (already in d),
//         defCommErrorRate (already in d)}.
// Writes: player.brain.match (its own scratch). When a rule converts (e.g. q_safety: #2 vertical -> man on #2) it
//         REPLACES player.assignment with a new object (never mutates the old one: the recorder detects the change
//         by identity and logs it in Frame.asg).
// Events: 'recognition' (a rule trigger was recognised; data: rule, when, receiver, depth, delay),
//         'handoff_pass_off' (a receiver was passed to the next defender), 'blown_assignment' (a seeded
//         communication error, probability d.commErrorProb, drawn once per pass-off; data: prob, roll).
//
// Integrity rules: 5 (Tampa 2's MIKE runs the deep middle - that is a ZONE in coverageBrain, listed here only
// because the carry logic is shared) and 8 (decisions depend on observable information and reaction time: a
// release must be visible for d.routeRecogTime x variance.recognition before the rule fires).
//
// The stub recognises releases (classifyRelease is real, perception-based) but never converts: resolve() always
// plays the rule's base zone landmark.

import { DT } from '../core/constants.js';
import { observe } from './perception.js';

/** Default depths (yd beyond the LOS) used by classifyRelease when no spec is given. */
export const DEFAULT_CARRY_DEPTH = 8;
export const DEFAULT_UNDER_DEPTH = 5;

const OBS = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };

/** Engine hook: nothing to prepare in the stub. */
export function init(world) {
  for (let i = 0; i < world.players.length; i++) {
    const p = world.players[i];
    if (p.assignment && p.assignment.type === 'match') p.brain.match = { converted: false, seenTicks: 0, last: 'undeclared' };
  }
}

/**
 * How has receiver `recvIdx` released, as defender `defIdx` perceives it right now?
 *   'vertical'    past carryDepth and still going mostly downfield
 *   'under'       still shallower than underDepth and now moving mostly across the field
 *   'out'         moving toward his own sideline (away from the ball) faster than downfield
 *   'cross'       moving toward / across the ball faster than downfield, beyond underDepth
 *   'absent'      behind the line and not coming (blocking / still in the backfield)
 *   'undeclared'  nothing readable yet
 * spec: { carryDepth?, underDepth? } (e.g. a matchRuleSpec result).
 */
export function classifyRelease(world, defIdx, recvIdx, spec) {
  const r = world.players[recvIdx];
  if (!r) return 'absent';
  observe(world, defIdx, recvIdx, OBS);
  const carry = spec && spec.carryDepth > 0 ? spec.carryDepth : DEFAULT_CARRY_DEPTH;
  const under = spec && spec.underDepth > 0 ? spec.underDepth : DEFAULT_UNDER_DEPTH;
  const depth = OBS.x - world.losX;
  const sp = Math.sqrt(OBS.vx * OBS.vx + OBS.vy * OBS.vy);
  const tSnap = (world.tick - world.snapTick) * DT;
  if (depth < 0.5 && sp < 2) return tSnap > 1.2 ? 'absent' : 'undeclared';
  if (sp < 1.5) return 'undeclared';
  const side = r.homeY >= world.ballY ? 1 : -1; // +1 = lined up on the offense's left
  const lateral = Math.abs(OBS.vy) > Math.abs(OBS.vx);
  if (!lateral) return depth >= carry ? 'vertical' : 'undeclared';
  const outward = OBS.vy * side > 0;
  if (outward) return 'out';
  return depth < under ? 'under' : 'cross';
}

/**
 * What a `match` defender plays this tick. Baseline: the base zone landmark of his rule, never a conversion.
 * Returns out = { mode, x, y, targetIdx, trigger, converted }.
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
  return o;
}
