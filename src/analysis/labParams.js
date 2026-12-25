// GRIDIRON LAB - Coaching Lab parameter catalogue (pure, no DOM).
//
// src/core/params.js is the source of truth for WHAT can be tuned (key, range, step, default). This module adds what a
// coach needs to read the slider: a coaching group, a unit, a plain-English explanation, and the condition under
// which the parameter has anything to act on. It also holds the pure PlayConfig edits the Coaching Lab panel
// dispatches (setParam / resetParams), so "the slider reaches play.params" is testable without a browser.
//
// Every key of PARAM_DEFS appears in exactly one group (tests/ui-lab/params.test.js enforces it); a key that is ever
// added to params.js without an entry here still shows up, in the "Other" group, with the engine's own doc string.

import { PARAM_DEFS, paramDef, clampParam, diffParams, resolveParams } from '../core/params.js';

/** Coaching groups, in display order. */
export const LAB_GROUPS = Object.freeze([
  Object.freeze({ id: 'physics', title: 'Movement & physics', blurb: 'How bodies move: speed, burst, braking, turning and contact. Applies to all 22 players.' }),
  Object.freeze({ id: 'perception', title: 'Perception & reaction', blurb: 'How quickly and how accurately players see what is happening before they respond.' }),
  Object.freeze({ id: 'qb', title: 'Quarterback', blurb: 'Processing, accuracy, arm strength, vision and appetite for risk.' }),
  Object.freeze({ id: 'coverage', title: 'Coverage', blurb: 'Route recognition, communication, discipline and reach of the coverage defenders.' }),
  Object.freeze({ id: 'line', title: 'Line play', blurb: 'The pass rush against the protection, and what it takes to finish a sack.' }),
  Object.freeze({ id: 'catch', title: 'Catching', blurb: 'How hard it is to secure the ball at the catch point.' }),
  Object.freeze({ id: 'tackle', title: 'Tackling', blurb: 'How hard it is to get the ball carrier on the ground.' }),
  Object.freeze({ id: 'environment', title: 'Environment & conditions', blurb: 'Ball flight (gravity, air, wind), fatigue and play-to-play consistency.' }),
  Object.freeze({ id: 'other', title: 'Other', blurb: 'Engine parameters without a coaching description yet.' }),
]);

function meta(group, unit, plain, needs) {
  return Object.freeze({ group, unit, plain, needs: needs || null });
}

/** Per-key coaching metadata: { group, unit, plain, needs: null | 'wind' }. */
export const LAB_PARAM_META = Object.freeze({
  topSpeedScale: meta('physics', '\u00d7', 'How fast everyone runs flat out. 1.10 makes every player 10% faster; it does not change who is faster than whom.'),
  accelScale: meta('physics', '\u00d7', 'How quickly players get up to speed from a standstill. Higher means quicker off the line and out of breaks.'),
  accelCurveExp: meta('physics', 'exp', 'Shape of the acceleration curve. Low values fade early (a long build-up to top speed); high values keep the burst going until almost at top speed.'),
  decelScale: meta('physics', '\u00d7', 'How hard players can brake. Higher means they stop and sink into breaks in fewer steps.'),
  turnScale: meta('physics', '\u00d7', 'How sharply players can turn while moving. Higher means tighter curves at speed, for receivers and defenders alike.'),
  routeBreakPenalty: meta('physics', '\u00d7', 'How much speed a receiver loses through a cut and how long he plants. 0 = free cuts, 1 = normal, 2 = double the loss.'),
  contactSlowdown: meta('physics', '/s', 'How much bodies slow each other down when they collide (rubs, traffic, jams). 0 = players slide through contact, 1 = heavy slowdown.'),

  reactionTimeScale: meta('perception', '\u00d7', 'Everyone\'s raw reaction time: the delay before a player responds to what he sees (the snap, a break, the throw). 2 = twice as slow to react.'),
  perceptionNoise: meta('perception', '\u00d7', 'How badly players misjudge the speed and direction of far-away opponents. 0 = perfect reads; higher means late or wrong angles at distance.'),

  qbProcessingScale: meta('qb', '\u00d7', 'How long the quarterback needs on each read before moving on. Lower gets him through the progression faster; higher makes him hold the ball.'),
  throwAccuracyScale: meta('qb', '\u00d7', 'Ball placement. 2 = half the aiming error on every throw; below 1 sprays the ball.'),
  pressureSensitivity: meta('qb', '\u00d7', 'How much a collapsing pocket hurts the quarterback: less accurate and more hurried under pressure. 0 = pressure-proof.'),
  anticipationScale: meta('qb', '\u00d7', 'How far before a receiver\'s break the quarterback may let the ball go. 0 = only throws to receivers who are already open; higher throws them open.'),
  qbVisionHalfAngleDeg: meta('qb', '\u00b0', 'Width of the quarterback\'s clear vision either side of where he is looking. Narrow misses defenders lurking outside the read; wide sees the whole field.'),
  qbRiskScale: meta('qb', '\u00d7', 'How much interception risk the quarterback accepts before coming off a read. Above 1 forces the ball into tighter windows; below 1 is conservative.'),
  ballVelocityScale: meta('qb', '\u00d7', 'Arm strength on every throw: the maximum ball speed. Higher gets the ball there sooner, so windows stay open.'),

  recognitionDelayScale: meta('coverage', '\u00d7', 'How long defenders need to diagnose the play and recognise a route before they drive on it. Higher means later breaks on the ball and bigger windows.'),
  defCommErrorRate: meta('coverage', '\u00d7', 'How often defenders botch a pass-off or exchange (zone hand-offs, match-coverage switches). 0 = never, 1 = as their ratings say, 5 = five times as often.'),
  mentalErrorScale: meta('coverage', '\u00d7', 'How often a defender bites on a route stem or fake and takes a false step. 0 = never; higher means more busts.'),
  zoneBreakAggression: meta('coverage', '0-1', 'How early zone defenders leave their landmark to jump a receiver entering their area. 0 = sit on the landmark, 1 = drive early (and get moved by decoys).'),
  tipReachScale: meta('coverage', '\u00d7', 'How far defenders can reach to tip or deflect a pass going by them. Higher means more batted balls and undercut throws.'),

  rushWinRateScale: meta('line', '\u00d7', 'Strength of every pass rusher (power, finesse and shedding blocks). Higher means quicker pressure.'),
  blockStrengthScale: meta('line', '\u00d7', 'Strength of every blocker (pass-block power and anchor). Higher means a clean pocket for longer.'),
  sackRange: meta('line', '\u00d7', 'How close a free rusher must get to bring the quarterback down. Higher means sacks from further away; it is never less than body contact.'),

  catchDifficulty: meta('catch', '\u00d7', 'How hard catching is for everyone. Above 1 means more drops, especially contested and in traffic; below 1 means sure hands.'),

  tackleDifficulty: meta('tackle', '\u00d7', 'How hard tackling is. Above 1 means more missed and broken tackles, so more yards after the catch.'),

  gravity: meta('environment', 'yd/s\u00b2', 'Gravity on the ball. The real-world value is 10.725 yd/s\u00b2. Lower gives flatter, hanging throws; higher makes the ball drop faster so deep balls need more arc.'),
  airDrag: meta('environment', '1/yd', 'Air resistance on the ball. 0 = a vacuum; higher makes throws lose speed in flight and die short.'),
  windEffect: meta('environment', '\u00d7', 'How strongly the wind set in the Situation tab pushes the ball. 0 = wind ignored, 1 = realistic. It does nothing while the wind is calm.', 'wind'),
  fatigueEffect: meta('environment', '\u00d7', 'How much tired legs matter: scales the loss of speed, acceleration and reaction from fatigue (starting fatigue is set in the Situation tab). Stamina resists it.'),
  varianceScale: meta('environment', '\u00d7', 'Play-to-play inconsistency of every player. 0 = everyone performs exactly to his ratings on every snap; higher means wider swings from seed to seed.'),
});

function decimalsOf(step) {
  const s = String(step);
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
}

/** "1.00", "10.725", "32": a parameter value printed with the precision of its slider step. */
export function formatParamValue(key, value) {
  const d = paramDef(key);
  if (!d || typeof value !== 'number' || !Number.isFinite(value)) return '';
  return value.toFixed(decimalsOf(d.step));
}

function cleanDoc(doc) {
  return String(doc || '').replace(/^\[derive\]\s*/, '');
}

/**
 * Every engine parameter with its coaching metadata, in params.js order:
 * { key, label, group, unit, min, max, step, default, plain, doc (the engine's technical note), needs, derive (bool:
 *   applied through the attribute formulas) }.
 */
export function labParamList() {
  const out = [];
  for (let i = 0; i < PARAM_DEFS.length; i++) {
    const d = PARAM_DEFS[i];
    const m = LAB_PARAM_META[d.key];
    out.push({
      key: d.key,
      label: d.label,
      group: m ? m.group : 'other',
      unit: m ? m.unit : '',
      min: d.min,
      max: d.max,
      step: d.step,
      default: d.default,
      plain: m ? m.plain : cleanDoc(d.doc),
      doc: cleanDoc(d.doc),
      needs: m ? m.needs : null,
      derive: /^\[derive\]/.test(d.doc),
    });
  }
  return out;
}

/** [{ id, title, blurb, params: [labParam] }] for every group that has at least one parameter. */
export function labParamGroups() {
  const list = labParamList();
  const out = [];
  for (let g = 0; g < LAB_GROUPS.length; g++) {
    const params = list.filter((p) => p.group === LAB_GROUPS[g].id);
    if (params.length > 0) out.push({ id: LAB_GROUPS[g].id, title: LAB_GROUPS[g].title, blurb: LAB_GROUPS[g].blurb, params });
  }
  return out;
}

/** The value the engine will use for `key` on this play (the override in play.params, else the default). */
export function paramValue(play, key) {
  const d = paramDef(key);
  if (!d) return undefined;
  const p = play && play.params;
  if (p && Object.prototype.hasOwnProperty.call(p, key)) return clampParam(key, p[key]);
  return d.default;
}

/** Keys whose value on this play differs from the engine default (params.js order). */
export function changedParamKeys(play) {
  return Object.keys(diffParams(play && play.params ? play.params : {}));
}

function snapToStep(d, value) {
  const dec = decimalsOf(d.step);
  const n = Math.round((value - d.min) / d.step);
  return Number((d.min + n * d.step).toFixed(Math.max(dec, 3)));
}

/**
 * Draft mutator: set one parameter on a PlayConfig. The value is clamped to the parameter's range and snapped to its
 * step; play.params keeps only what differs from the defaults (so a play set back to defaults serialises as {}).
 * Returns the value stored (the default when `key` is unknown is NOT written: unknown keys are ignored -> undefined).
 */
export function setParam(draft, key, value) {
  const d = paramDef(key);
  if (!d) return undefined;
  let v = clampParam(key, value);
  if (v !== d.default) v = clampParam(key, snapToStep(d, v));
  const next = { ...(draft.params && typeof draft.params === 'object' ? draft.params : {}), [key]: v };
  draft.params = diffParams(next);
  return v;
}

/** Draft mutator: put `keys` (default: every parameter) back to the engine defaults. Returns how many changed. */
export function resetParams(draft, keys) {
  const before = diffParams(draft.params && typeof draft.params === 'object' ? draft.params : {});
  const next = { ...before };
  const list = Array.isArray(keys) ? keys : Object.keys(before);
  let n = 0;
  for (let i = 0; i < list.length; i++) {
    if (Object.prototype.hasOwnProperty.call(next, list[i])) {
      delete next[list[i]];
      n++;
    }
  }
  draft.params = next;
  return n;
}

/** Position of a value on its slider, 0..1 (used for the default marker). */
export function paramFraction(key, value) {
  const d = paramDef(key);
  if (!d || d.max === d.min) return 0;
  const f = (clampParam(key, value) - d.min) / (d.max - d.min);
  return f < 0 ? 0 : f > 1 ? 1 : f;
}

/**
 * Is there anything for this parameter to act on in this play? -> { active, reason }.
 * Only parameters with a `needs` condition can be inactive (wind effect with no wind).
 */
export function paramActivity(play, key) {
  const m = LAB_PARAM_META[key];
  if (!m || !m.needs) return { active: true, reason: '' };
  if (m.needs === 'wind') {
    const w = play && play.situation && play.situation.weather ? play.situation.weather : null;
    const calm = !w || (!(Math.abs(w.windX) > 0) && !(Math.abs(w.windY) > 0));
    return calm ? { active: false, reason: 'No effect right now: the wind is calm. Set a wind in the Situation tab.' } : { active: true, reason: '' };
  }
  return { active: true, reason: '' };
}

/** The complete params object the engine resolves for this play (defaults + overrides): what world.P will hold. */
export function resolvedParams(play) {
  return resolveParams(play && play.params ? play.params : undefined);
}
