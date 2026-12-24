// "Coaching Lab" tunables (SPEC section 15). Every parameter is live: it is consumed either by
// derive() in attributes.js (marked [derive]) or by the named sim module. No cosmetic sliders.

function def(key, label, group, min, max, step, dflt, doc) {
  return Object.freeze({ key, label, group, min, max, step, default: dflt, doc });
}

export const PARAM_GROUPS = Object.freeze([
  'Movement',
  'Reaction & Recognition',
  'Quarterback',
  'Ball Physics',
  'Catch & Tackle',
  'Line Play',
  'Fatigue & Variance',
  'Perception',
]);

export const PARAM_DEFS = Object.freeze([
  // ---- Movement
  def('topSpeedScale', 'Top-speed scale', 'Movement', 0.7, 1.3, 0.01, 1.0,
    '[derive] Multiplies every player\'s maximum speed (yd/s).'),
  def('accelScale', 'Acceleration scale', 'Movement', 0.5, 1.6, 0.01, 1.0,
    '[derive] Multiplies peak acceleration (yd/s^2) from a standing start.'),
  def('accelCurveExp', 'Acceleration curve shape', 'Movement', 1.0, 4.0, 0.1, 2.0,
    '[derive] Exponent n in a(v) = accel * (1 - (v/maxSpeed)^n). 1 = exponential approach to top speed; higher holds acceleration longer.'),
  def('decelScale', 'Deceleration scale', 'Movement', 0.5, 1.6, 0.01, 1.0,
    '[derive] Multiplies braking deceleration (yd/s^2).'),
  def('turnScale', 'Turning / lateral agility scale', 'Movement', 0.5, 1.6, 0.01, 1.0,
    '[derive] Multiplies lateral acceleration; turn rate = lateralAccel / speed.'),
  def('routeBreakPenalty', 'Route-break speed penalty', 'Movement', 0.0, 2.0, 0.05, 1.0,
    '[derive] Scales the speed lost through cuts and the plant time. 0 = free cuts, 2 = double loss.'),
  def('contactSlowdown', 'Contact / collision slowdown', 'Movement', 0.0, 1.0, 0.05, 0.5,
    'Fraction of speed removed per second while bodies overlap (kinematics collisions).'),

  // ---- Reaction & recognition
  def('reactionTimeScale', 'Reaction-time scale', 'Reaction & Recognition', 0.25, 3.0, 0.05, 1.0,
    '[derive] Multiplies every player\'s physical reaction time (s).'),
  def('recognitionDelayScale', 'Coverage recognition delay scale', 'Reaction & Recognition', 0.25, 3.0, 0.05, 1.0,
    '[derive] Multiplies play-recognition and route-recognition delays (s).'),
  def('defCommErrorRate', 'Defensive communication error rate', 'Reaction & Recognition', 0.0, 5.0, 0.1, 1.0,
    '[derive] Multiplier on the attribute-derived probability of a blown pass-off / coverage exchange.'),
  def('mentalErrorScale', 'False-step / bite rate', 'Reaction & Recognition', 0.0, 5.0, 0.1, 1.0,
    '[derive] Multiplier on the attribute-derived probability of a false step on a fake or route stem.'),
  def('zoneBreakAggression', 'Zone break aggression', 'Reaction & Recognition', 0.0, 1.0, 0.05, 0.5,
    'How early zone defenders leave their landmark to drive on a threatening receiver (coverageBrain).'),

  // ---- Quarterback
  def('qbProcessingScale', 'QB processing time scale', 'Quarterback', 0.25, 3.0, 0.05, 1.0,
    '[derive] Multiplies the time the QB needs per read (s).'),
  def('throwAccuracyScale', 'Throw accuracy scale', 'Quarterback', 0.25, 4.0, 0.05, 1.0,
    '[derive] Divides the aim-error sigma (yd). 2 = twice as accurate.'),
  def('pressureSensitivity', 'Pressure sensitivity', 'Quarterback', 0.0, 3.0, 0.05, 1.0,
    '[derive] Scales how much pocket pressure inflates aim error (and feeds QB decision urgency).'),
  def('anticipationScale', 'Anticipation window scale', 'Quarterback', 0.0, 2.5, 0.05, 1.0,
    '[derive] Scales how far ahead of a receiver\'s break the QB may commit to a throw (s).'),
  def('qbVisionHalfAngleDeg', 'QB vision cone half-angle', 'Quarterback', 10, 90, 1, 32,
    'Half-angle (degrees) of the cone in which the QB perceives defenders at full fidelity (qbBrain).'),
  def('qbRiskScale', 'QB risk tolerance scale', 'Quarterback', 0.25, 3.0, 0.05, 1.0,
    'Multiplies the interception-risk threshold the QB accepts before rejecting a read (qbEval).'),

  // ---- Ball physics
  def('ballVelocityScale', 'Ball velocity scale', 'Ball Physics', 0.6, 1.5, 0.01, 1.0,
    '[derive] Multiplies maximum throw velocity (yd/s).'),
  def('gravity', 'Gravity', 'Ball Physics', 5.0, 16.0, 0.025, 10.725,
    'Gravitational acceleration in yd/s^2 (9.807 m/s^2 = 10.725 yd/s^2). Used by ball flight.'),
  def('airDrag', 'Air drag', 'Ball Physics', 0.0, 0.05, 0.001, 0.002,
    'Quadratic drag coefficient k (1/yd): a_drag = -k * |v| * v. Used by ball flight.'),
  def('windEffect', 'Wind effect scale', 'Ball Physics', 0.0, 3.0, 0.05, 1.0,
    'Multiplies the influence of situation.weather wind on ball flight.'),
  def('tipReachScale', 'Tip / deflection reach scale', 'Ball Physics', 0.5, 1.5, 0.01, 1.0,
    'Multiplies defenders\' effective reach when the ball passes near them (ball / catch).'),

  // ---- Catch & tackle
  def('catchDifficulty', 'Catch difficulty', 'Catch & Tackle', 0.25, 3.0, 0.05, 1.0,
    '[derive] Exponent applied to 0..1 catching skills (skill^difficulty). >1 makes every catch harder.'),
  def('tackleDifficulty', 'Tackle difficulty', 'Catch & Tackle', 0.25, 3.0, 0.05, 1.0,
    '[derive] Exponent applied to 0..1 tackling skills (skill^difficulty). >1 produces more missed tackles.'),

  // ---- Line play
  def('rushWinRateScale', 'Pass-rush win-rate scale', 'Line Play', 0.25, 3.0, 0.05, 1.0,
    '[derive] Multiplies rusher power / finesse / shed rate.'),
  def('blockStrengthScale', 'Block strength scale', 'Line Play', 0.25, 3.0, 0.05, 1.0,
    '[derive] Multiplies blocker pass-block power, run-block power and anchor.'),
  def('sackRange', 'Sack contact range', 'Line Play', 0.4, 2.0, 0.05, 1.0,
    'Multiplies the rusher tackle range used for QB contact (linePlay).'),

  // ---- Fatigue & variance
  def('fatigueEffect', 'Fatigue effect', 'Fatigue & Variance', 0.0, 3.0, 0.05, 1.0,
    '[derive] Scales how strongly fatigue (0..1) reduces speed, acceleration and reaction; Stamina resists it.'),
  def('varianceScale', 'Performance variance scale', 'Fatigue & Variance', 0.0, 4.0, 0.05, 1.0,
    '[derive] Multiplies each player\'s per-play execution sigma (discipline/awareness-derived).'),

  // ---- Perception
  def('perceptionHistorySec', 'Perception history length', 'Perception', 0.5, 3.0, 0.05, 1.5,
    'Seconds of public position/velocity history kept for reaction-delayed perception (perception.js).'),
  def('perceptionNoise', 'Perception noise', 'Perception', 0.0, 2.0, 0.05, 1.0,
    'Scales distance-dependent error on perceived opponent velocity (perception.js).'),
]);

const BY_KEY = (() => {
  const m = Object.create(null);
  for (let i = 0; i < PARAM_DEFS.length; i++) {
    const d = PARAM_DEFS[i];
    if (m[d.key]) throw new Error('duplicate param key ' + d.key);
    m[d.key] = d;
  }
  return m;
})();

/** Definition for one key, or undefined. */
export function paramDef(key) {
  return BY_KEY[key];
}

/** Fresh mutable object { key: default } for every parameter. */
export function defaultParams() {
  const out = {};
  for (let i = 0; i < PARAM_DEFS.length; i++) out[PARAM_DEFS[i].key] = PARAM_DEFS[i].default;
  return out;
}

/** Clamp one value to its definition's range; non-numeric / NaN falls back to the default. */
export function clampParam(key, value) {
  const d = BY_KEY[key];
  if (!d) return undefined;
  const v = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof v !== 'number' || Number.isNaN(v)) return d.default;
  return v < d.min ? d.min : v > d.max ? d.max : v;
}

/** Complete params object: defaults overlaid with `overrides` (clamped; unknown keys and bad values ignored). */
export function resolveParams(overrides) {
  const out = defaultParams();
  if (overrides && typeof overrides === 'object') {
    for (let i = 0; i < PARAM_DEFS.length; i++) {
      const k = PARAM_DEFS[i].key;
      if (Object.prototype.hasOwnProperty.call(overrides, k)) out[k] = clampParam(k, overrides[k]);
    }
  }
  // structural copy: gives the hot-path world.P the engine's fast property layout (see attributes.derive)
  return Object.fromEntries(Object.entries(out));
}

/** Only the entries that differ from defaults (for compact PlayConfig.params storage). */
export function diffParams(params) {
  const out = {};
  if (!params) return out;
  for (let i = 0; i < PARAM_DEFS.length; i++) {
    const d = PARAM_DEFS[i];
    if (Object.prototype.hasOwnProperty.call(params, d.key)) {
      const v = clampParam(d.key, params[d.key]);
      if (v !== d.default) out[d.key] = v;
    }
  }
  return out;
}
