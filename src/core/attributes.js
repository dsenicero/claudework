// Player attributes (0-99) -> physical / mental / skill numbers consumed by the simulation.
//
// Single source of truth: DERIVED_SPECS. Each spec is  base = curve( weighted blend of attributes ),
// where the curve is a smooth monotonic power curve through three anchors (rating 0, 50, 99).
// derive() evaluates every spec and then applies the documented modifiers (coaching-lab params,
// fatigue, body mass, per-play variance). docs/FORMULAS.md is written from the same table and
// tests/core verifies that every attribute key moves at least one derived number (Integrity rule 11).

import { defaultParams } from './params.js';
import { rngGauss } from './rng.js';

// --------------------------------------------------------------------------------------------
// Attribute definitions (contract section 4)
// --------------------------------------------------------------------------------------------

function attr(key, label, group, doc) {
  return { key, label, group, doc };
}

const ATTR_LIST = [
  attr('spd', 'Speed', 'Physical', 'Top running speed. 99 = 10.6 yd/s (4.25 forty), 50 = 8.6 yd/s.'),
  attr('acc', 'Acceleration', 'Physical', 'Peak acceleration from a stand-still and out of breaks; feeds burst, pass-rush get-off and vertical leap.'),
  attr('agi', 'Agility', 'Physical', 'Lateral quickness: turning at speed, backpedal/shuffle speed, braking, elusiveness.'),
  attr('str', 'Strength', 'Physical', 'Play strength: blocking and rushing power, anchor, breaking and making tackles, fighting through press.'),
  attr('cod', 'Change of Direction', 'Physical', 'Speed retained through cuts and how quickly the plant foot redirects momentum.'),
  attr('sta', 'Stamina', 'Physical', 'Resistance to fatigue: how little speed, burst and reaction are lost when tired, and how slowly fatigue builds.'),
  attr('awr', 'Awareness', 'Mental', 'General football IQ: diagnosis, communication, consistency, pocket feel, option-route reads.'),
  attr('prc', 'Play Recognition', 'Mental', 'How quickly a player diagnoses what the opponent is doing after the snap.'),
  attr('rea', 'Reaction Time', 'Mental', 'Raw physical reaction delay to a visible stimulus. 99 = 0.18 s, 50 = 0.33 s.'),
  attr('dis', 'Discipline', 'Mental', 'Resistance to false steps and blown assignments; play-to-play consistency.'),
  attr('rel', 'Release', 'Receiving', 'Beating press coverage at the line of scrimmage.'),
  attr('srr', 'Short Route Running', 'Receiving', 'Speed retained through breaks on short routes (under ~8 yd).'),
  attr('mrr', 'Medium Route Running', 'Receiving', 'Speed retained through breaks on intermediate routes (~8-14 yd).'),
  attr('drr', 'Deep Route Running', 'Receiving', 'Speed retained through breaks and stems on deep routes (14+ yd: comebacks, deep outs, deep crossers, double moves).'),
  attr('cth', 'Catching', 'Receiving', 'Hands: securing a catchable ball; also sets effective catch radius.'),
  attr('cit', 'Catch in Traffic', 'Receiving', 'Holding on with defenders closing or contact at the catch point.'),
  attr('ctc', 'Contested Catch', 'Receiving', 'Winning the ball when a defender is also playing it.'),
  attr('thp', 'Throw Power', 'Quarterback', 'Maximum ball velocity. 99 = 26.5 yd/s, 50 = 22 yd/s.'),
  attr('sac', 'Short Accuracy', 'Quarterback', 'Aim error on throws of roughly 10 yd.'),
  attr('mac', 'Medium Accuracy', 'Quarterback', 'Aim error on throws of roughly 20 yd.'),
  attr('dac', 'Deep Accuracy', 'Quarterback', 'Aim error on throws of roughly 40 yd.'),
  attr('ant', 'Anticipation', 'Quarterback', 'How far ahead of a receiver\'s break the QB can commit to the throw.'),
  attr('pro', 'Processing Speed', 'Quarterback', 'Time needed to evaluate each read; also quickens the release.'),
  attr('pka', 'Pocket Awareness', 'Quarterback', 'Sensing rushers outside the vision cone and moving within the pocket.'),
  attr('tup', 'Throw Under Pressure', 'Quarterback', 'How little accuracy degrades with rushers closing.'),
  attr('mcv', 'Man Coverage', 'Coverage', 'Mirroring a receiver in man: positional error, hip-turn timing, backpedal.'),
  attr('zcv', 'Zone Coverage', 'Coverage', 'Zone landmark discipline, reading the QB, breaking on throws.'),
  attr('prs', 'Press', 'Coverage', 'Jamming and re-routing receivers at the line.'),
  attr('rcv', 'Recovery Speed', 'Coverage', 'Burst to close separation after being beaten or when driving on the ball.'),
  attr('bsk', 'Ball Skills', 'Coverage', 'Playing the ball in the air: deflections and interceptions.'),
  attr('rrc', 'Route Recognition', 'Coverage', 'Delay before a defender identifies a route break and reacts to it.'),
  attr('pbk', 'Pass Blocking', 'Blocking', 'Sustaining a pass block against power and finesse.'),
  attr('rbk', 'Run Blocking', 'Blocking', 'Sustaining a block once the ball is thrown; a share of forward push.'),
  attr('anc', 'Anchor', 'Blocking', 'Holding ground against the bull rush.'),
  attr('ftw', 'Footwork', 'Blocking', 'Mirroring a rusher laterally; kick-slide and shuffle speed.'),
  attr('bwr', 'Blocking Awareness', 'Blocking', 'Identifying blitzers, stunts and the most dangerous rusher to pick up.'),
  attr('bsh', 'Block Shedding', 'Pass Rush', 'Rate of disengaging from a block.'),
  attr('pmv', 'Power Moves', 'Pass Rush', 'Bull rush / long-arm effectiveness.'),
  attr('fmv', 'Finesse Moves', 'Pass Rush', 'Speed rush, rip, swim, spin effectiveness.'),
  attr('pur', 'Pursuit', 'Pass Rush', 'Quality of pursuit angles to the ball carrier or QB (shared with Tackling).'),
  attr('tak', 'Tackling', 'Tackling', 'Finishing a tackle once in range; extends tackle range.'),
  attr('hit', 'Hit Power', 'Tackling', 'Force delivered at contact: stops momentum, jars the ball loose at the catch point.'),
  attr('oft', 'Open-Field Tackling', 'Tackling', 'Tackling a shifty carrier in space.'),
];

export const ATTR_KEYS = Object.freeze(ATTR_LIST.map((a) => a.key));
export const ATTR_GROUPS = Object.freeze([
  'Physical', 'Mental', 'Receiving', 'Quarterback', 'Coverage', 'Blocking', 'Pass Rush', 'Tackling',
]);
export const ROUTE_DEPTH_CLASSES = Object.freeze(['short', 'medium', 'deep']);

/** Clamp a rating to 0..99. Non-numeric / NaN becomes 50. */
export function clampAttr(v) {
  if (typeof v !== 'number' || Number.isNaN(v)) return 50;
  return v < 0 ? 0 : v > 99 ? 99 : v;
}

// --------------------------------------------------------------------------------------------
// Curves
// --------------------------------------------------------------------------------------------

/**
 * Smooth monotonic curve through (0, v0), (50, v50), (99, v99), with n = r/99 and f = (v50 - v0) / (v99 - v0):
 *   f <= 50/99 (slow start):   v = v0  + (v99 - v0) * n^k            k = ln(f) / ln(50/99)        >= 1
 *   f >  50/99 (fast start):   v = v99 - (v99 - v0) * (1 - n)^k      k = ln(1 - f) / ln(49/99)    >  1
 * Choosing the form whose exponent is >= 1 keeps the slope finite at both ends (no cliff at rating 0 or 99).
 * v50 must lie strictly between v0 and v99. Works for decreasing curves (v0 > v99) too.
 */
export function makeCurve(v0, v50, v99) {
  const frac = (v50 - v0) / (v99 - v0);
  if (!(frac > 0 && frac < 1)) throw new Error('makeCurve: v50 must lie strictly between v0 and v99');
  const mirror = frac > 50 / 99;
  const k = mirror ? Math.log(1 - frac) / Math.log(49 / 99) : Math.log(frac) / Math.log(50 / 99);
  return Object.freeze({ v0, v50, v99, span: v99 - v0, k, mirror });
}

/** Evaluate a curve from makeCurve at rating r (clamped 0..99). */
export function evalCurve(curve, r) {
  const n = (r < 0 ? 0 : r > 99 ? 99 : r) / 99;
  if (curve.mirror) return curve.v99 - curve.span * Math.pow(1 - n, curve.k);
  return curve.v0 + curve.span * Math.pow(n, curve.k);
}

/** One-off form of makeCurve + evalCurve. */
export function ratingCurve(r, v0, v50, v99) {
  return evalCurve(makeCurve(v0, v50, v99), r);
}

const SK = [0, 50 / 99, 1]; // linear 0..1 skill

// --------------------------------------------------------------------------------------------
// Derived-number specifications
// --------------------------------------------------------------------------------------------

function spec(name, group, unit, weights, anchors, modifiers, usedBy, doc) {
  const keys = Object.keys(weights);
  const w = keys.map((k) => weights[k]);
  let sum = 0;
  for (let i = 0; i < w.length; i++) {
    if (ATTR_KEYS.indexOf(keys[i]) < 0) throw new Error('spec ' + name + ': unknown attribute ' + keys[i]);
    sum += w[i];
  }
  if (Math.abs(sum - 1) > 1e-9) throw new Error('spec ' + name + ': weights must sum to 1');
  return Object.freeze({
    name, group, unit,
    weights: Object.freeze({ ...weights }),
    anchors: Object.freeze(anchors.slice()),
    curve: makeCurve(anchors[0], anchors[1], anchors[2]),
    modifiers, usedBy, doc,
    keys: Object.freeze(keys),
    w: Object.freeze(w),
  });
}

export const DERIVED_SPECS = Object.freeze([
  // ---- Physical
  spec('maxSpeed', 'Physical', 'yd/s', { spd: 1 }, [6.8, 8.6, 10.6],
    'x topSpeedScale x fatigueSpeedMul x variance.physical', 'kinematics, pursuit, qbEval projections',
    'Top sprint speed.'),
  spec('accel', 'Physical', 'yd/s^2', { acc: 1 }, [5.0, 7.5, 11.5],
    'x accelScale x fatigueAccelMul x variance.physical', 'kinematics',
    'Peak acceleration at low speed; a(v) = accel * (1 - (v/maxSpeed)^accelCurveExp).'),
  spec('decel', 'Physical', 'yd/s^2', { agi: 0.5, cod: 0.3, str: 0.2 }, [6.0, 8.5, 12.0],
    'x decelScale x fatigueAccelMul', 'kinematics, routeRunner (braking into breaks)',
    'Maximum braking deceleration.'),
  spec('lateralAccel', 'Physical', 'yd/s^2', { agi: 0.6, cod: 0.4 }, [4.5, 6.5, 10.0],
    'x turnScale x fatigueAccelMul', 'kinematics',
    'Centripetal acceleration available for turning: turn rate = lateralAccel / speed.'),
  spec('maxTurnRate', 'Physical', 'rad/s', { agi: 0.7, cod: 0.3 }, [5.0, 8.0, 13.0],
    'none', 'kinematics', 'Cap on turn rate at very low speed (pivoting in place).'),
  spec('backpedalSpeedFrac', 'Physical', 'frac of maxSpeed', { agi: 0.6, ftw: 0.2, mcv: 0.1, zcv: 0.1 }, [0.45, 0.58, 0.72],
    'none', 'kinematics (intent.mode = backpedal)', 'Backpedal speed as a fraction of maxSpeed.'),
  spec('shuffleSpeedFrac', 'Physical', 'frac of maxSpeed', { agi: 0.5, ftw: 0.5 }, [0.38, 0.5, 0.64],
    'none', 'kinematics (intent.mode = shuffle), linePlay', 'Lateral shuffle / kick-slide speed fraction.'),
  spec('plantTime', 'Physical', 's', { cod: 0.6, agi: 0.4 }, [0.36, 0.22, 0.1],
    'x routeBreakPenalty', 'routeRunner, coverageBrain',
    'Plant-and-redirect time for a sharp 90-degree cut (scale by angle with plantTimeForCut).'),
  spec('cutSkillBase', 'Physical', '0..1', { cod: 0.7, agi: 0.3 }, SK,
    'none', 'cutSpeedRetention(angle) with no depth class (defenders, carriers)', 'Generic cutting skill.'),
  spec('cutSkillShort', 'Physical', '0..1', { cod: 0.45, srr: 0.4, agi: 0.15 }, SK,
    'none', "cutSpeedRetention(angle, 'short')", 'Cutting skill on short routes.'),
  spec('cutSkillMedium', 'Physical', '0..1', { cod: 0.45, mrr: 0.4, agi: 0.15 }, SK,
    'none', "cutSpeedRetention(angle, 'medium')", 'Cutting skill on intermediate routes.'),
  spec('cutSkillDeep', 'Physical', '0..1', { cod: 0.45, drr: 0.4, agi: 0.15 }, SK,
    'none', "cutSpeedRetention(angle, 'deep')", 'Cutting skill on deep routes.'),
  spec('vertical', 'Physical', 'in', { acc: 0.4, agi: 0.3, str: 0.3 }, [20, 30, 41],
    'none', 'jumpReach', 'Vertical leap in inches.'),
  spec('staminaSusceptibility', 'Physical', 'x', { sta: 1 }, [1.3, 1.0, 0.55],
    'none', 'fatigue multipliers', 'How strongly fatigue bites; multiplies fatigue x fatigueEffect.'),
  spec('fatigueRate', 'Physical', '1/s', { sta: 1 }, [0.05, 0.03, 0.012],
    'x fatigueEffect', 'kinematics (in-play fatigue build-up)', 'Fatigue gained per second of full-speed sprinting.'),

  // ---- Mental
  spec('reactionTime', 'Mental', 's', { rea: 1 }, [0.48, 0.33, 0.18],
    'x reactionTimeScale x fatigueReactMul x variance.reaction', 'perception (sample delay), every brain',
    'Delay between a visible stimulus and the start of the response.'),
  spec('recognitionTime', 'Mental', 's', { prc: 0.7, awr: 0.3 }, [0.9, 0.55, 0.25],
    'x recognitionDelayScale x fatigueReactMul x variance.reaction', 'coverageBrain, linePlay, pursuit',
    'Additional time to diagnose the play (pass/run, rotation, screen) beyond raw reaction.'),
  spec('consistencySigma', 'Mental', 'sigma', { dis: 0.5, awr: 0.5 }, [0.06, 0.035, 0.012],
    'x varianceScale', 'world creation (sampleVarianceMul)', 'Per-play execution standard deviation.'),
  spec('falseStepProb', 'Mental', 'prob', { dis: 0.6, prc: 0.25, awr: 0.15 }, [0.45, 0.2, 0.03],
    'x mentalErrorScale, clamped 0..1', 'coverageBrain (false steps on stems / play fakes)',
    'Probability of a false step when presented with a deceptive stem or fake.'),
  spec('commErrorProb', 'Mental', 'prob', { awr: 0.5, dis: 0.3, prc: 0.2 }, [0.22, 0.09, 0.01],
    'x defCommErrorRate, clamped 0..1', 'matchRules / coverageBrain (pass-offs, exchanges)',
    'Probability a coverage hand-off or stunt exchange is blown.'),
  spec('optionReadSkill', 'Mental', '0..1', { awr: 0.6, prc: 0.4 }, SK,
    'x variance.skill', 'routeRunner (option routes), qbBrain (pre-snap read vs disguise)',
    'Quality of reading leverage / coverage from what can be seen.'),

  // ---- Receiving
  spec('releaseVsPress', 'Receiving', '0..1', { rel: 0.6, agi: 0.25, str: 0.15 }, SK,
    'x variance.skill', 'routeRunner vs pressSkill', 'Ability to defeat a jam at the line.'),
  spec('hands', 'Receiving', '0..1', { cth: 0.85, awr: 0.15 }, SK,
    '^ catchDifficulty, x variance.skill', 'catch', 'Base catch security on a catchable ball.'),
  spec('trafficCatch', 'Receiving', '0..1', { cit: 0.75, str: 0.15, cth: 0.1 }, SK,
    '^ catchDifficulty, x variance.skill', 'catch (defender within contact range)', 'Catch security through contact.'),
  spec('contestedCatch', 'Receiving', '0..1', { ctc: 0.7, str: 0.15, cth: 0.15 }, SK,
    '^ catchDifficulty, x variance.skill', 'catch (defender also playing the ball)', 'Winning 50/50 balls.'),

  // ---- Quarterback
  spec('throwVelMax', 'Quarterback', 'yd/s', { thp: 1 }, [18.0, 22.0, 26.5],
    'x ballVelocityScale', 'ball, qbEval (time of flight)', 'Maximum release velocity.'),
  spec('releaseTime', 'Quarterback', 's', { pro: 0.4, agi: 0.3, thp: 0.3 }, [0.6, 0.46, 0.34],
    'none', 'qbBrain (windup)', 'Time from throw commit to ball release.'),
  spec('readTime', 'Quarterback', 's', { pro: 0.75, awr: 0.25 }, [0.8, 0.48, 0.24],
    'x qbProcessingScale x fatigueReactMul x variance.reaction', 'qbBrain',
    'Minimum time spent evaluating one read before progressing.'),
  spec('accSigmaShort', 'Quarterback', 'yd', { sac: 1 }, [1.6, 0.95, 0.48],
    '/ throwAccuracyScale / variance.skill', 'ball (aim error)', 'Aim-error sigma at 10 yd.'),
  spec('accSigmaMedium', 'Quarterback', 'yd', { mac: 1 }, [2.8, 1.7, 0.9],
    '/ throwAccuracyScale / variance.skill', 'ball (aim error)', 'Aim-error sigma at 20 yd.'),
  spec('accSigmaDeep', 'Quarterback', 'yd', { dac: 1 }, [7.0, 3.6, 1.8],
    '/ throwAccuracyScale / variance.skill', 'ball (aim error)', 'Aim-error sigma at 40 yd.'),
  spec('pressurePenalty', 'Quarterback', 'x', { tup: 1 }, [2.0, 1.0, 0.25],
    'x pressureSensitivity', 'ball / qbBrain: sigma x (1 + pressurePenalty x pressure)',
    'Fractional aim-error increase at full pressure (pressure 0..1).'),
  spec('anticipationLead', 'Quarterback', 's', { ant: 0.8, awr: 0.2 }, [0.0, 0.15, 0.5],
    'x anticipationScale', 'qbBrain / qbEval', 'How long before the break the QB may commit to a throw.'),
  spec('pocketSense', 'Quarterback', '0..1', { pka: 0.7, awr: 0.3 }, SK,
    'x variance.skill', 'qbBrain (pressure detection outside vision cone, step-up / escape)',
    'Feel for pressure.'),

  // ---- Coverage
  spec('manSkill', 'Coverage', '0..1', { mcv: 0.7, agi: 0.15, awr: 0.15 }, SK,
    'x variance.skill', 'coverageBrain (man tracking error, hip-turn timing)', 'Man-coverage technique.'),
  spec('zoneSkill', 'Coverage', '0..1', { zcv: 0.7, awr: 0.15, prc: 0.15 }, SK,
    'x variance.skill', 'coverageBrain / matchRules (landmark discipline, QB-eye reads)', 'Zone technique.'),
  spec('pressSkill', 'Coverage', '0..1', { prs: 0.65, str: 0.2, agi: 0.15 }, SK,
    'x variance.skill', 'coverageBrain vs releaseVsPress', 'Jam / re-route effectiveness.'),
  spec('recoveryBurst', 'Coverage', 'x accel', { rcv: 0.8, acc: 0.2 }, [1.0, 1.12, 1.45],
    'none (also exposed as closeBurst)', 'coverageBrain / kinematics when trailing or breaking on the ball',
    'Acceleration multiplier while recovering or driving on a throw.'),
  spec('ballSkill', 'Coverage', '0..1', { bsk: 0.65, cth: 0.2, awr: 0.15 }, SK,
    'x variance.skill', 'catch / ball (tips, PBU, INT)', 'Playing the ball in the air.'),
  spec('routeRecogTime', 'Coverage', 's', { rrc: 0.7, prc: 0.3 }, [0.75, 0.42, 0.16],
    'x recognitionDelayScale x fatigueReactMul x variance.reaction', 'coverageBrain / matchRules',
    'Delay before a defender identifies a route break (added to reactionTime).'),

  // ---- Blocking
  spec('passBlockPower', 'Blocking', '0..1', { pbk: 0.6, str: 0.4 }, SK,
    'x blockStrengthScale x variance.skill', 'linePlay', 'Pass-block contest strength.'),
  spec('runBlockPower', 'Blocking', '0..1', { rbk: 0.7, str: 0.3 }, SK,
    'x blockStrengthScale x variance.skill', 'linePlay (how long a block is sustained after the throw)',
    'Drive-block strength: staying on a defender once the ball is out.'),
  spec('anchor', 'Blocking', '0..1', { anc: 0.7, str: 0.3 }, SK,
    'x lineMassFactor x blockStrengthScale x variance.skill', 'linePlay vs powerRush', 'Resistance to being driven back.'),
  spec('mirrorSkill', 'Blocking', '0..1', { ftw: 0.65, agi: 0.25, pbk: 0.1 }, SK,
    'x variance.skill', 'linePlay vs finesseRush', 'Staying square to a rusher laterally.'),
  spec('pickupAwareness', 'Blocking', '0..1', { bwr: 0.7, awr: 0.2, prc: 0.1 }, SK,
    'x variance.skill', 'linePlay (blitz / stunt pickup, check-release)', 'Identifying the right rusher.'),
  spec('push', 'Blocking', '0..1', { str: 0.7, rbk: 0.15, pmv: 0.15 }, SK,
    'x lineMassFactor', 'linePlay / kinematics body collisions', 'Raw shoving strength in a body-on-body contest.'),

  // ---- Pass rush
  spec('powerRush', 'Pass Rush', '0..1', { pmv: 0.55, str: 0.35, bsh: 0.1 }, SK,
    'x lineMassFactor x rushWinRateScale x variance.skill', 'linePlay vs anchor / passBlockPower', 'Bull-rush strength.'),
  spec('finesseRush', 'Pass Rush', '0..1', { fmv: 0.55, acc: 0.25, agi: 0.2 }, SK,
    'x rushWinRateScale x variance.skill', 'linePlay vs mirrorSkill', 'Speed / finesse rush strength.'),
  spec('shedRate', 'Pass Rush', '1/s', { bsh: 0.75, str: 0.25 }, [0.15, 0.45, 1.1],
    'x rushWinRateScale', 'linePlay', 'Rate of disengagement when winning the leverage contest.'),
  spec('pursuitAngleSkill', 'Pass Rush', '0..1', { pur: 0.7, awr: 0.3 }, SK,
    'x variance.skill', 'pursuit, linePlay (rush track to QB)',
    'Fraction of the ideal intercept lead a pursuer actually takes.'),

  // ---- Tackling
  spec('tackleSkill', 'Tackling', '0..1', { tak: 0.7, str: 0.2, hit: 0.1 }, SK,
    '^ tackleDifficulty, x variance.skill', 'pursuit.resolveTackles, linePlay (sack)', 'Finishing a tackle in close quarters.'),
  spec('openFieldTackle', 'Tackling', '0..1', { oft: 0.7, agi: 0.2, pur: 0.1 }, SK,
    '^ tackleDifficulty, x variance.skill', 'pursuit.resolveTackles', 'Tackling in space vs elusiveness.'),
  spec('hitPower', 'Tackling', '0..1', { hit: 0.6, str: 0.4 }, SK,
    'x skillMassFactor', 'pursuit (momentum stop), catch (jarring hit)', 'Force of a hit.'),
  spec('tackleRangeFrac', 'Tackling', 'frac of reach', { tak: 0.5, oft: 0.5 }, [0.7, 0.85, 1.0],
    'tackleRange = reach x frac', 'pursuit.resolveTackles', 'Usable share of arm reach when tackling.'),

  // ---- Ball carrier
  spec('breakTackle', 'Ball Carrier', '0..1', { str: 0.55, agi: 0.2, acc: 0.15, cod: 0.1 }, SK,
    'x skillMassFactor x variance.skill', 'pursuit.resolveTackles vs tackleSkill / hitPower', 'Running through contact.'),
  spec('elusiveness', 'Ball Carrier', '0..1', { agi: 0.5, cod: 0.35, acc: 0.15 }, SK,
    'x variance.skill', 'carrier / pursuit.resolveTackles vs openFieldTackle', 'Making a tackler miss.'),
]);

const SPEC_BY_NAME = (() => {
  const m = Object.create(null);
  for (let i = 0; i < DERIVED_SPECS.length; i++) m[DERIVED_SPECS[i].name] = DERIVED_SPECS[i];
  return m;
})();

/** Spec for one derived number (or undefined). */
export function derivedSpec(name) {
  return SPEC_BY_NAME[name];
}

/** ATTR_DEFS: [{key, label, group, doc, usedIn: [derived names]}] for every contract attribute. */
export const ATTR_DEFS = Object.freeze(
  ATTR_LIST.map((a) => {
    const usedIn = [];
    for (let i = 0; i < DERIVED_SPECS.length; i++) {
      if (DERIVED_SPECS[i].keys.indexOf(a.key) >= 0) usedIn.push(DERIVED_SPECS[i].name);
    }
    return Object.freeze({ ...a, usedIn: Object.freeze(usedIn) });
  })
);

// --------------------------------------------------------------------------------------------
// Pure formula functions (referenced by docs/FORMULAS.md and tests)
// --------------------------------------------------------------------------------------------

/** Share of agility (the rest is footwork) in a quarterback's dropback speed fraction. */
export const QB_DROP_AGI = 0.75;

function blendOf(s, attrs) {
  let r = 0;
  for (let i = 0; i < s.keys.length; i++) r += s.w[i] * clampAttr(attrs[s.keys[i]]);
  return r;
}

/** Un-modified base value of one derived spec for an attribute set. */
export function baseValue(name, attrs) {
  const s = SPEC_BY_NAME[name];
  if (!s) throw new Error('unknown derived number ' + name);
  return evalCurve(s.curve, blendOf(s, attrs || {}));
}

export function speedFromRating(spd) {
  return evalCurve(SPEC_BY_NAME.maxSpeed.curve, spd);
}
export function accelFromRating(acc) {
  return evalCurve(SPEC_BY_NAME.accel.curve, acc);
}
export function reactionFromRating(rea) {
  return evalCurve(SPEC_BY_NAME.reactionTime.curve, rea);
}
export function throwVelFromRating(thp) {
  return evalCurve(SPEC_BY_NAME.throwVelMax.curve, thp);
}

/**
 * Fraction of speed retained through a direction change.
 *   sev  = (1 - cos(angle)) / 2            0 straight, 0.5 at 90 deg, 1 at a full reversal
 *   loss = sev^(0.6 + 0.95 q^2) * (0.99 - 0.11 q^2) * penalty      q = cutting skill 0..1
 * Clamped to [0.03, 1]. 90-degree cut: q=0 -> 0.35, q=0.5 -> 0.46, q=0.8 -> 0.60, q=1 -> 0.70.
 * (q^2 concentrates the benefit at the top: elite route runners separate from merely good ones.)
 */
export function cutRetention(skill01, angleRad, penalty) {
  const q = skill01 < 0 ? 0 : skill01 > 1 ? 1 : skill01;
  let a = Math.abs(angleRad) % 6.283185307179586;
  if (a > Math.PI) a = 6.283185307179586 - a;
  const sev = (1 - Math.cos(a)) / 2;
  if (sev <= 0) return 1;
  const q2 = q * q;
  const loss = Math.pow(sev, 0.6 + 0.95 * q2) * (0.99 - 0.11 * q2) * (penalty === undefined ? 1 : penalty);
  const r = 1 - loss;
  return r < 0.03 ? 0.03 : r > 1 ? 1 : r;
}

/** Turn rate (rad/s) available at speed v: min(maxTurnRate, lateralAccel / v). */
export function turnRate(lateralAccel, maxTurnRate, v) {
  const s = v < 0 ? -v : v;
  if (s * maxTurnRate <= lateralAccel) return maxTurnRate;
  return lateralAccel / s;
}

/** Forward acceleration available at speed v: accel * (1 - (v/maxSpeed)^exp), never negative. */
export function accelAt(accel, maxSpeed, exp, v) {
  if (!(maxSpeed > 0)) return 0;
  const f = v <= 0 ? 0 : v / maxSpeed;
  if (f >= 1) return 0;
  return accel * (1 - Math.pow(f, exp));
}

/**
 * Aim-error sigma (yd) at throw distance `dist`: piecewise-linear through
 * (0, 0.35*short) (10, short) (20, medium) (40, deep); past 40 yd it grows at max(20-40 slope, deep/40) per yard.
 */
export function sigmaAtDistance(sShort, sMedium, sDeep, dist) {
  const d = dist < 0 ? 0 : dist;
  if (d <= 10) return sShort * (0.35 + 0.065 * d);
  if (d <= 20) return sShort + ((sMedium - sShort) * (d - 10)) / 10;
  if (d <= 40) return sMedium + ((sDeep - sMedium) * (d - 20)) / 20;
  const slope = (sDeep - sMedium) / 20;
  const prop = sDeep / 40;
  return sDeep + (slope > prop ? slope : prop) * (d - 40);
}

/**
 * Fatigue multipliers. e = clamp(fatigue,0,1) * fatigueEffect * staminaSusceptibility(sta)
 *   speed x (1 - 0.10 e)  [>= 0.5],  accel x (1 - 0.18 e)  [>= 0.4],  reaction time x (1 + 0.25 e)
 */
export function fatigueMultipliers(fatigue, sta, fatigueEffect, out) {
  const f = !(fatigue > 0) ? 0 : fatigue > 1 ? 1 : fatigue;
  const e = f * (fatigueEffect === undefined ? 1 : fatigueEffect) * evalCurve(SPEC_BY_NAME.staminaSusceptibility.curve, clampAttr(sta));
  const o = out || {};
  const sp = 1 - 0.1 * e;
  const ac = 1 - 0.18 * e;
  o.speed = sp < 0.5 ? 0.5 : sp;
  o.accel = ac < 0.4 ? 0.4 : ac;
  o.reaction = 1 + 0.25 * e;
  return o;
}

/** sqrt(weight / ref) clamped to [0.7, 1.25]: heavier bodies win strength contests. */
export function massFactor(weightLb, refLb) {
  const f = Math.sqrt(weightLb / refLb);
  return f < 0.7 ? 0.7 : f > 1.25 ? 1.25 : f;
}

/** Horizontal reach radius in yards: (armIn + 0.12 * heightIn) / 36. */
export function reachFromBody(heightIn, armIn) {
  return (armIn + 0.12 * heightIn) / 36;
}

/** Standing overhead reach in yards: (0.86 * heightIn + armIn) / 36. */
export function standingReachFromBody(heightIn, armIn) {
  return (0.86 * heightIn + armIn) / 36;
}

/** Plant time for a cut of `angleRad`, given d.plantTime (the 90-degree reference). Capped at 2x. */
export function plantTimeForCut(plantTime90, angleRad) {
  let a = Math.abs(angleRad) % 6.283185307179586;
  if (a > Math.PI) a = 6.283185307179586 - a;
  const f = a / (Math.PI / 2);
  return plantTime90 * (f > 2 ? 2 : f);
}

/** Per-play execution sigma for an attribute set (before the play's own variance amounts). */
export function consistencySigma(attrs, params) {
  const P = params || DEFAULT_PARAMS;
  return baseValue('consistencySigma', attrs) * pnum(P, 'varianceScale');
}

// --------------------------------------------------------------------------------------------
// Bodies and archetypes
// --------------------------------------------------------------------------------------------

export const BODY_DEFAULTS = Object.freeze({ heightIn: 73, weightLb: 215, armIn: 32 });
export const BODY_LIMITS = Object.freeze({
  heightIn: Object.freeze({ min: 60, max: 84 }),
  weightLb: Object.freeze({ min: 150, max: 400 }),
  armIn: Object.freeze({ min: 26, max: 38 }),
});

function clampBody(key, v) {
  const lim = BODY_LIMITS[key];
  if (typeof v !== 'number' || Number.isNaN(v)) return BODY_DEFAULTS[key];
  return v < lim.min ? lim.min : v > lim.max ? lim.max : v;
}

// Rating rows are written in ATTR_KEYS order, one '|'-separated chunk per attribute group:
// spd acc agi str cod sta | awr prc rea dis | rel srr mrr drr cth cit ctc | thp sac mac dac ant pro pka tup |
// mcv zcv prs rcv bsk rrc | pbk rbk anc ftw bwr | bsh pmv fmv pur | tak hit oft
const NO_QB = '32 22 16 10 20 30 25 20';
const NO_REC_OL = '10 12 10 8 28 22 18';
const NO_REC_DL = '12 14 12 10 30 24 20';
const NO_COV_OFF = '22 26 18 45 30 32';
const NO_COV_OL = '10 12 12 20 10 15';
const NO_BLK_SKILL = '30 45 35 50 45';
const NO_BLK_DEF = '25 30 40 55 30';
const NO_RUSH_OFF = '25 22 22 45';
const NO_RUSH_OL = '32 38 15 30';
const NO_TAK_OFF = '35 40 32';
const NO_TAK_OL = '35 48 20';

function arche(id, label, pos, body, row, doc) {
  const nums = row.split(/[\s|]+/).filter((t) => t !== '').map(Number);
  if (nums.length !== ATTR_KEYS.length) {
    throw new Error('archetype ' + id + ': expected ' + ATTR_KEYS.length + ' ratings, got ' + nums.length);
  }
  const attrs = {};
  for (let i = 0; i < ATTR_KEYS.length; i++) {
    const v = nums[i];
    if (!(v >= 0 && v <= 99)) throw new Error('archetype ' + id + ': bad rating for ' + ATTR_KEYS[i]);
    attrs[ATTR_KEYS[i]] = v;
  }
  return Object.freeze({
    id, label, pos, doc,
    attrs: Object.freeze(attrs),
    body: Object.freeze({ heightIn: body[0], weightLb: body[1], armIn: body[2] }),
  });
}

const J = (...chunks) => chunks.join(' | ');

const ARCHETYPE_DATA = [
  // ---------------- QB
  arche('qb_pocket', 'Pocket Passer', 'QB', [77, 228, 32.5],
    J('62 64 60 64 58 80', '88 85 82 88', '15 15 12 10 40 30 25', '90 91 88 82 84 86 92 84', '12 18 10 28 25 40', '20 15 25 40 35', '15 15 15 30', '20 22 18'),
    'Classic drop-back passer: accurate, strong in the pocket, limited mobility.'),
  arche('qb_field_general', 'Field General', 'QB', [75, 220, 32],
    J('66 68 66 58 64 82', '96 95 88 94', '15 15 12 10 40 30 25', '82 95 91 78 96 97 90 90', '12 18 10 28 25 45', '20 15 25 40 35', '15 15 15 30', '20 20 18'),
    'Elite processor and anticipator with an average arm.'),
  arche('qb_scrambler', 'Scrambler', 'QB', [74, 212, 31.5],
    J('87 89 89 60 87 88', '76 74 86 70', '25 25 22 20 48 36 30', '88 80 78 76 70 72 78 78', '15 20 10 40 28 38', '20 15 22 48 30', '15 15 18 40', '22 22 22'),
    'Dual-threat athlete: escapes pressure, less refined from the pocket.'),
  arche('qb_gunslinger', 'Gunslinger', 'QB', [76, 232, 33],
    J('68 70 68 66 64 80', '78 76 84 58', '15 15 12 10 40 30 25', '98 80 85 91 82 76 72 82', '12 18 10 28 25 38', '20 15 25 40 35', '15 15 15 30', '20 24 18'),
    'Huge arm and deep-ball confidence; streaky decision maker.'),

  // ---------------- RB / FB
  arche('rb_power', 'Power Back', 'RB', [72, 232, 31],
    J('85 86 78 88 76 86', '78 72 80 78', '50 55 45 35 62 60 52', NO_QB, NO_COV_OFF, '58 56 58 56 60', NO_RUSH_OFF, '42 58 38'),
    'Downhill runner who breaks tackles.'),
  arche('rb_speed', 'Speed Back', 'RB', [70, 198, 30.5],
    J('95 96 92 64 92 84', '74 70 86 74', '58 64 54 50 68 56 46', NO_QB, NO_COV_OFF, '42 40 38 54 48', NO_RUSH_OFF, '34 36 34'),
    'Home-run hitter with elite burst.'),
  arche('rb_receiving', 'Receiving Back', 'RB', [70, 205, 30.5],
    J('90 91 92 64 92 86', '84 78 86 80', '72 82 74 62 84 76 60', NO_QB, NO_COV_OFF, '52 42 44 60 64', NO_RUSH_OFF, '34 36 34'),
    'Third-down back: runs real routes out of the backfield.'),
  arche('rb_passpro', 'Pass-Pro Back', 'RB', [71, 224, 31],
    J('85 86 80 82 78 86', '88 82 84 88', '52 60 50 38 70 64 50', NO_QB, NO_COV_OFF, '80 62 74 74 90', NO_RUSH_OFF, '42 55 38'),
    'Blitz-pickup specialist: sees it and stones it.'),
  arche('fb_lead', 'Lead Fullback', 'FB', [73, 248, 31.5],
    J('76 78 68 90 64 82', '82 78 78 86', '40 48 38 25 62 60 50', NO_QB, NO_COV_OFF, '72 88 78 64 80', NO_RUSH_OFF, '50 70 40'),
    'Lead blocker and extra protector.'),

  // ---------------- WR
  arche('wr_deep', 'Deep Threat', 'WR', [72, 190, 32],
    J('97 96 88 56 84 86', '78 72 88 72', '80 76 78 94 82 68 72', NO_QB, NO_COV_OFF, NO_BLK_SKILL, NO_RUSH_OFF, NO_TAK_OFF),
    'Takes the top off the defense; average at the break point underneath.'),
  arche('wr_possession', 'Possession Receiver', 'WR', [74, 212, 32.5],
    J('86 86 84 74 84 88', '90 82 84 88', '82 88 88 78 94 93 86', NO_QB, NO_COV_OFF, '34 55 42 52 55', NO_RUSH_OFF, NO_TAK_OFF),
    'Reliable chain-mover with strong hands in traffic.'),
  arche('wr_slot', 'Slot Receiver', 'WR', [70, 188, 30.5],
    J('90 95 96 54 96 88', '88 82 92 82', '76 96 88 70 88 86 64', NO_QB, NO_COV_OFF, NO_BLK_SKILL, NO_RUSH_OFF, NO_TAK_OFF),
    'Quick-twitch separator on short and option routes.'),
  arche('wr_technician', 'Route Technician', 'WR', [72, 198, 31.5],
    J('90 92 93 62 96 88', '93 86 90 90', '90 96 97 92 90 84 76', NO_QB, NO_COV_OFF, NO_BLK_SKILL, NO_RUSH_OFF, NO_TAK_OFF),
    'Wins with releases and break-point efficiency at every depth.'),
  arche('wr_x_iso', 'X-Iso Big Body', 'WR', [76, 226, 33.5],
    J('89 86 80 86 76 86', '82 76 82 80', '93 78 82 86 90 91 97', NO_QB, NO_COV_OFF, '36 62 48 52 52', NO_RUSH_OFF, NO_TAK_OFF),
    'Backside isolation receiver: beats press and wins contested balls.'),

  // ---------------- TE
  arche('te_receiving', 'Receiving TE', 'TE', [77, 245, 33],
    J('85 84 80 76 76 84', '82 76 80 80', '74 80 82 76 88 88 86', NO_QB, NO_COV_OFF, '55 58 56 58 60', NO_RUSH_OFF, NO_TAK_OFF),
    'Move tight end: a big slot who stresses linebackers and safeties.'),
  arche('te_blocking', 'Blocking TE', 'TE', [78, 268, 33.5],
    J('74 74 66 90 62 82', '80 76 76 84', '50 56 50 38 68 66 62', NO_QB, NO_COV_OFF, '80 90 84 74 82', NO_RUSH_OFF, '45 60 30'),
    'In-line Y: a sixth lineman who can leak late.'),
  arche('te_balanced', 'Balanced TE', 'TE', [77, 255, 33],
    J('80 80 74 84 70 84', '82 76 78 82', '64 70 70 60 80 80 76', NO_QB, NO_COV_OFF, '68 76 72 66 72', NO_RUSH_OFF, '40 50 30'),
    'Does both jobs competently.'),

  // ---------------- OL
  arche('ol_lt_passpro', 'Pass-Pro Tackle', 'OL', [78, 315, 35],
    J('58 68 66 86 60 84', '88 84 84 88', NO_REC_OL, NO_QB, NO_COV_OL, '95 78 86 95 90', NO_RUSH_OL, NO_TAK_OL),
    'Blind-side protector with elite feet and length.'),
  arche('ol_tackle_mauler', 'Mauler Tackle', 'OL', [78, 330, 34.5],
    J('54 62 56 94 50 82', '80 76 76 80', NO_REC_OL, NO_QB, NO_COV_OL, '80 95 92 76 78', NO_RUSH_OL, NO_TAK_OL),
    'Road-grading right tackle; can be beaten by speed.'),
  arche('ol_guard_passpro', 'Pass-Pro Guard', 'OL', [76, 312, 33.5],
    J('52 64 60 88 54 82', '86 82 82 86', NO_REC_OL, NO_QB, NO_COV_OL, '90 80 90 88 88', NO_RUSH_OL, NO_TAK_OL),
    'Interior protector with a firm anchor.'),
  arche('ol_guard_mauler', 'Mauler Guard', 'OL', [76, 328, 33],
    J('50 62 54 96 48 80', '78 76 76 80', NO_REC_OL, NO_QB, NO_COV_OL, '78 96 95 72 76', NO_RUSH_OL, NO_TAK_OL),
    'Phone-booth power; limited mirror ability.'),
  arche('ol_center_passpro', 'Pass-Pro Center', 'OL', [75, 302, 32.5],
    J('52 64 62 86 56 84', '96 93 84 93', NO_REC_OL, NO_QB, NO_COV_OL, '88 80 86 88 97', NO_RUSH_OL, NO_TAK_OL),
    'Sets the protection: elite awareness against stunts and blitzes.'),
  arche('ol_center_mauler', 'Mauler Center', 'OL', [75, 318, 32.5],
    J('50 62 56 93 50 82', '86 84 78 86', NO_REC_OL, NO_QB, NO_COV_OL, '78 93 93 74 86', NO_RUSH_OL, NO_TAK_OL),
    'Power pivot who wins at the point of attack.'),

  // ---------------- DL
  arche('de_speed', 'Speed Rusher', 'DE', [76, 252, 34],
    J('85 91 85 76 81 84', '80 78 91 74', NO_REC_DL, NO_QB, '30 38 30 55 30 36', NO_BLK_DEF, '82 72 95 88', '80 78 72'),
    'Wins the edge with get-off and bend.'),
  arche('de_power', 'Power Rusher', 'DE', [77, 278, 34.5],
    J('76 80 70 93 64 84', '80 80 82 80', NO_REC_DL, NO_QB, '22 32 30 45 25 32', NO_BLK_DEF, '90 95 68 80', '85 90 66'),
    'Collapses the pocket with the bull rush and long arm.'),
  arche('dt_nose', 'Nose Tackle', 'DT', [74, 335, 33],
    J('58 66 52 97 46 78', '80 82 78 84', NO_REC_DL, NO_QB, '10 20 15 25 15 22', '25 30 60 45 30', '86 88 45 60', '84 86 48'),
    'Immovable two-gap anchor; modest pass rush.'),
  arche('dt_3tech', '3-Technique', 'DT', [75, 298, 33.5],
    J('70 82 70 90 62 82', '82 80 88 76', NO_REC_DL, NO_QB, '12 22 18 32 18 25', NO_BLK_DEF, '90 86 86 78', '82 84 60'),
    'Penetrating interior rusher.'),

  // ---------------- LB
  arche('olb_edge', 'Edge OLB', 'OLB', [76, 255, 33.5],
    J('85 88 82 82 78 86', '80 78 86 76', '15 18 15 12 45 36 32', NO_QB, '52 60 58 62 46 54', NO_BLK_DEF, '82 80 86 88', '84 84 76'),
    'Stand-up rusher who can drop to the flat.'),
  arche('olb_coverage', 'Coverage OLB', 'OLB', [74, 235, 32.5],
    J('86 87 84 72 82 88', '84 84 86 84', '18 22 18 15 58 48 44', NO_QB, '76 82 62 78 68 80', NO_BLK_DEF, '66 55 58 86', '82 74 82'),
    'Space linebacker: carries seams and matches backs.'),
  arche('ilb_mike', 'Mike Thumper', 'ILB', [74, 248, 32.5],
    J('80 82 74 88 70 86', '90 92 84 88', '15 18 15 12 50 42 38', NO_QB, '55 70 50 60 52 70', NO_BLK_DEF, '84 74 55 84', '95 95 78'),
    'Downhill run-stopper; a liability carrying the deep middle.'),
  arche('ilb_coverage', 'Coverage LB', 'ILB', [73, 232, 32],
    J('87 88 85 74 84 88', '88 88 88 86', '18 22 18 15 60 50 46', NO_QB, '78 86 55 80 72 86', NO_BLK_DEF, '66 52 55 90', '84 74 86'),
    'Modern Mike/Will: runs the Tampa-2 pole and matches tight ends.'),

  // ---------------- DB
  arche('cb_press', 'Press-Man Corner', 'CB', [73, 198, 32.5],
    J('93 93 90 72 90 88', '82 78 90 74', '20 24 20 18 62 52 58', NO_QB, '94 76 95 92 80 84', NO_BLK_DEF, '48 35 45 80', '66 60 68'),
    'Physical boundary corner who travels with the X.'),
  arche('cb_zone', 'Zone Corner', 'CB', [72, 192, 31.5],
    J('90 91 89 62 88 88', '90 88 88 86', '20 24 20 18 72 58 60', NO_QB, '78 95 62 86 90 92', NO_BLK_DEF, '45 30 42 82', '68 55 72'),
    'Vision-and-break corner with ball-hawk instincts.'),
  arche('cb_slot', 'Slot / Nickel Corner', 'CB', [70, 190, 30.5],
    J('90 94 95 60 95 88', '86 84 92 80', '20 24 20 18 62 52 48', NO_QB, '90 86 72 90 78 88', NO_BLK_DEF, '52 35 58 84', '74 58 80'),
    'Quick-footed inside cover man; capable blitzer and tackler.'),
  arche('s_free', 'Free Safety (Center Fielder)', 'S', [72, 200, 32],
    J('92 91 88 62 86 90', '92 92 88 88', '20 24 20 20 76 60 64', NO_QB, '74 95 45 90 93 90', NO_BLK_DEF, '45 30 40 88', '70 62 76'),
    'Rangy post safety who erases deep throws.'),
  arche('s_box', 'Box / Strong Safety', 'S', [73, 215, 32],
    J('86 87 80 82 78 88', '86 88 84 80', '18 22 18 15 60 52 50', NO_QB, '70 80 66 78 70 78', NO_BLK_DEF, '70 52 52 88', '90 95 84'),
    'Enforcer who plays downhill and covers tight ends.'),
  arche('s_hybrid', 'Hybrid Safety', 'S', [72, 208, 32],
    J('89 90 86 72 84 90', '88 88 87 84', '20 24 20 18 68 56 56', NO_QB, '84 86 70 86 80 86', NO_BLK_DEF, '58 40 50 88', '80 74 84'),
    'Interchangeable safety: can rotate down, play man, or split the field.'),
];

/** id -> archetype map (plain object). */
export const ARCHETYPE_BY_ID = (() => {
  const m = {};
  for (let i = 0; i < ARCHETYPE_DATA.length; i++) {
    if (m[ARCHETYPE_DATA[i].id]) throw new Error('duplicate archetype ' + ARCHETYPE_DATA[i].id);
    m[ARCHETYPE_DATA[i].id] = ARCHETYPE_DATA[i];
  }
  return Object.freeze(m);
})();

/**
 * ARCHETYPES is an array of {id, label, pos, doc, attrs, body} (iterate / filter / find) that ALSO exposes each
 * archetype by id as a non-enumerable property, so both `ARCHETYPES.find(...)` and `ARCHETYPES.wr_slot` work.
 */
export const ARCHETYPES = (() => {
  const arr = ARCHETYPE_DATA.slice();
  for (let i = 0; i < ARCHETYPE_DATA.length; i++) {
    Object.defineProperty(arr, ARCHETYPE_DATA[i].id, { value: ARCHETYPE_DATA[i], enumerable: false });
  }
  return Object.freeze(arr);
})();

export const DEFAULT_ARCHETYPE_BY_POS = Object.freeze({
  QB: 'qb_pocket', RB: 'rb_receiving', FB: 'fb_lead', WR: 'wr_possession', TE: 'te_balanced', OL: 'ol_guard_passpro',
  DE: 'de_speed', DT: 'dt_3tech', OLB: 'olb_coverage', ILB: 'ilb_mike', CB: 'cb_zone', NB: 'cb_slot', S: 's_hybrid',
});

/** Sensible archetype per conventional player id (offense and defense). */
export const DEFAULT_ARCHETYPE_BY_ID = Object.freeze({
  QB: 'qb_pocket', RB: 'rb_receiving', FB: 'fb_lead',
  X: 'wr_x_iso', Z: 'wr_deep', H: 'wr_slot', Y: 'te_receiving',
  LT: 'ol_lt_passpro', LG: 'ol_guard_passpro', C: 'ol_center_passpro', RG: 'ol_guard_mauler', RT: 'ol_tackle_mauler',
  LE: 'de_power', RE: 'de_speed', DT1: 'dt_nose', DT2: 'dt_3tech', NT: 'dt_nose',
  SAM: 'olb_edge', MIKE: 'ilb_mike', WILL: 'ilb_coverage',
  NB: 'cb_slot', CB1: 'cb_press', CB2: 'cb_zone', FS: 's_free', SS: 's_box', DB5: 's_hybrid',
});

/** Archetype object for an id, or undefined. */
export function getArchetype(id) {
  return Object.prototype.hasOwnProperty.call(ARCHETYPE_BY_ID, id) ? ARCHETYPE_BY_ID[id] : undefined;
}

/** All archetypes for a position code ('NB' returns the CB list). */
export function archetypesForPos(pos) {
  const p = pos === 'NB' ? 'CB' : pos;
  const out = [];
  for (let i = 0; i < ARCHETYPE_DATA.length; i++) if (ARCHETYPE_DATA[i].pos === p) out.push(ARCHETYPE_DATA[i]);
  return out;
}

/** Default archetype id for a position and (optionally) a conventional player id. */
export function defaultArchetypeFor(pos, playerId) {
  if (playerId !== undefined && Object.prototype.hasOwnProperty.call(DEFAULT_ARCHETYPE_BY_ID, playerId)) {
    const a = ARCHETYPE_BY_ID[DEFAULT_ARCHETYPE_BY_ID[playerId]];
    if (pos === undefined || pos === null || a.pos === (pos === 'NB' ? 'CB' : pos)) return a.id;
  }
  if (Object.prototype.hasOwnProperty.call(DEFAULT_ARCHETYPE_BY_POS, pos)) return DEFAULT_ARCHETYPE_BY_POS[pos];
  return 'wr_possession';
}

function resolveArchetype(archetypeId) {
  const a = getArchetype(archetypeId);
  if (a) return a;
  // tolerate a position code in place of an archetype id
  if (Object.prototype.hasOwnProperty.call(DEFAULT_ARCHETYPE_BY_POS, archetypeId)) {
    return ARCHETYPE_BY_ID[DEFAULT_ARCHETYPE_BY_POS[archetypeId]];
  }
  return null;
}

/**
 * Fresh mutable attrs object with EVERY attribute key. Unknown archetype ids give an all-50 player
 * (a position code such as 'WR' resolves to that position's default archetype). Overrides are clamped 0..99;
 * unknown override keys are ignored.
 */
export function makeAttrs(archetypeId, overrides) {
  const a = resolveArchetype(archetypeId);
  const out = {};
  for (let i = 0; i < ATTR_KEYS.length; i++) {
    const k = ATTR_KEYS[i];
    let v = a ? a.attrs[k] : 50;
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, k)) {
      const o = overrides[k];
      if (typeof o === 'number' && !Number.isNaN(o)) v = clampAttr(o);
    }
    out[k] = v;
  }
  return Object.fromEntries(Object.entries(out)); // fast property layout (see derive)
}

/** Fresh mutable body {heightIn, weightLb, armIn} for an archetype, with clamped overrides. */
export function makeBody(archetypeId, overrides) {
  const a = resolveArchetype(archetypeId);
  const src = a ? a.body : BODY_DEFAULTS;
  const out = { heightIn: src.heightIn, weightLb: src.weightLb, armIn: src.armIn };
  if (overrides) {
    if (typeof overrides.heightIn === 'number') out.heightIn = clampBody('heightIn', overrides.heightIn);
    if (typeof overrides.weightLb === 'number') out.weightLb = clampBody('weightLb', overrides.weightLb);
    if (typeof overrides.armIn === 'number') out.armIn = clampBody('armIn', overrides.armIn);
  }
  return out;
}

// --------------------------------------------------------------------------------------------
// derive()
// --------------------------------------------------------------------------------------------

const DEFAULT_PARAMS = Object.freeze(defaultParams());

function pnum(P, key) {
  const v = P[key];
  return typeof v === 'number' && !Number.isNaN(v) ? v : DEFAULT_PARAMS[key];
}

function c01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

const LINE_MASS_REF = 300;
const SKILL_MASS_REF = 230;
const SCRATCH_FAT = { speed: 1, accel: 1, reaction: 1 };

/** Names of the derive() outputs that are functions (everything else is a number or the accuracySigma object). */
export const DERIVED_FUNCTION_FIELDS = Object.freeze(['cutSpeedRetention', 'turnRateAtSpeed', 'accelAtSpeed', 'accuracySigmaAt']);

/**
 * Convert a player's attributes + body into the physical numbers the simulation consumes (store on player.d).
 *
 * @param player  { attrs, body?, fatigue? }   (missing attribute keys count as 50, missing body as BODY_DEFAULTS)
 * @param params  resolved Coaching-Lab params (defaults when omitted)
 * @param opts    { fatigue?: 0..1 (defaults to player.fatigue or 0),
 *                  varianceMul?: number (physical only) | { physical?, reaction?, skill? } }  all default 1
 */
let DERIVE_SHAPE = null;

// Step 1 of derive() (spec-table base values) depends only on the 0..99 ratings. A play is run for many seeds with the
// same roster, so the base vector is remembered per attrs object - and re-validated on every call against the clamped
// rating values it was computed from, so an attrs object edited in place (the player editor) can never be served a
// stale vector. Same numbers, bit for bit (pinned by tests/regression/phase5-perf.test.js).
const BASE_MEMO = new WeakMap(); // attrs object -> { key: Float64Array(ratings), base: Float64Array(spec values) }
const NO_ATTRS = Object.freeze({});

function baseVector(attrs) {
  let m = BASE_MEMO.get(attrs);
  let ok = m !== undefined;
  if (!ok) {
    m = { key: new Float64Array(ATTR_KEYS.length), base: new Float64Array(DERIVED_SPECS.length) };
    BASE_MEMO.set(attrs, m);
  }
  const key = m.key;
  for (let i = 0; i < ATTR_KEYS.length; i++) {
    const c = clampAttr(attrs[ATTR_KEYS[i]]);
    if (key[i] !== c) {
      key[i] = c;
      ok = false;
    }
  }
  const base = m.base;
  if (!ok) {
    for (let i = 0; i < DERIVED_SPECS.length; i++) {
      const s = DERIVED_SPECS[i];
      base[i] = evalCurve(s.curve, blendOf(s, attrs));
    }
  }
  return base;
}

export function derive(player, params, opts) {
  const attrs = (player && player.attrs) || NO_ATTRS;
  const body = (player && player.body) || BODY_DEFAULTS;
  const P = params || DEFAULT_PARAMS;
  const o = opts || {};

  let vPhys = 1;
  let vReact = 1;
  let vSkill = 1;
  const vm = o.varianceMul;
  if (typeof vm === 'number') {
    if (vm > 0) vPhys = vm;
  } else if (vm && typeof vm === 'object') {
    if (vm.physical > 0) vPhys = vm.physical;
    if (vm.reaction > 0) vReact = vm.reaction;
    if (vm.skill > 0) vSkill = vm.skill;
  }

  let fatigue = typeof o.fatigue === 'number' ? o.fatigue : player && typeof player.fatigue === 'number' ? player.fatigue : 0;
  fatigue = !(fatigue > 0) ? 0 : fatigue > 1 ? 1 : fatigue;

  // 1. base values straight from the spec table
  // (after the first call `d` starts as a fast-layout clone of the previous result: same keys in the same order,
  // every one of them overwritten below)
  const d = DERIVE_SHAPE === null ? {} : { ...DERIVE_SHAPE };
  const base = baseVector(attrs);
  for (let i = 0; i < DERIVED_SPECS.length; i++) d[DERIVED_SPECS[i].name] = base[i];

  // 2. body
  const heightIn = clampBody('heightIn', body.heightIn);
  const weightLb = clampBody('weightLb', body.weightLb);
  const armIn = clampBody('armIn', body.armIn);
  const lineMass = massFactor(weightLb, LINE_MASS_REF);
  const skillMass = massFactor(weightLb, SKILL_MASS_REF);

  // 3. fatigue
  const fat = fatigueMultipliers(fatigue, attrs.sta, pnum(P, 'fatigueEffect'), SCRATCH_FAT);
  const fSpeed = fat.speed;
  const fAccel = fat.accel;
  const fReact = fat.reaction;

  // 4. modifiers
  const penalty = pnum(P, 'routeBreakPenalty');
  const recScale = pnum(P, 'recognitionDelayScale');
  const catchExp = pnum(P, 'catchDifficulty');
  const tackleExp = pnum(P, 'tackleDifficulty');
  const rushScale = pnum(P, 'rushWinRateScale');
  const blockScale = pnum(P, 'blockStrengthScale');
  const accScale = pnum(P, 'throwAccuracyScale');
  const accelCurveExp = pnum(P, 'accelCurveExp');

  // A quarterback's dropback is footwork, not coverage technique: his backpedal uses agility and footwork only
  // (the defensive blend made his drop speed depend on his Man / Zone Coverage ratings).
  if (player && player.pos === 'QB') {
    d.backpedalSpeedFrac = evalCurve(SPEC_BY_NAME.backpedalSpeedFrac.curve, QB_DROP_AGI * clampAttr(attrs.agi) + (1 - QB_DROP_AGI) * clampAttr(attrs.ftw));
  }

  d.maxSpeed *= pnum(P, 'topSpeedScale') * fSpeed * vPhys;
  d.accel *= pnum(P, 'accelScale') * fAccel * vPhys;
  d.decel *= pnum(P, 'decelScale') * fAccel;
  d.lateralAccel *= pnum(P, 'turnScale') * fAccel;
  d.plantTime *= penalty;
  d.fatigueRate *= pnum(P, 'fatigueEffect');

  d.reactionTime *= pnum(P, 'reactionTimeScale') * fReact * vReact;
  d.recognitionTime *= recScale * fReact * vReact;
  d.routeRecogTime *= recScale * fReact * vReact;
  d.consistencySigma *= pnum(P, 'varianceScale');
  d.falseStepProb = c01(d.falseStepProb * pnum(P, 'mentalErrorScale'));
  d.commErrorProb = c01(d.commErrorProb * pnum(P, 'defCommErrorRate'));
  d.optionReadSkill = c01(d.optionReadSkill * vSkill);

  d.releaseVsPress = c01(d.releaseVsPress * vSkill);
  d.hands = c01(Math.pow(d.hands, catchExp) * vSkill);
  d.trafficCatch = c01(Math.pow(d.trafficCatch, catchExp) * vSkill);
  d.contestedCatch = c01(Math.pow(d.contestedCatch, catchExp) * vSkill);

  d.throwVelMax *= pnum(P, 'ballVelocityScale');
  d.readTime *= pnum(P, 'qbProcessingScale') * fReact * vReact;
  const sigDiv = accScale * vSkill;
  d.accSigmaShort /= sigDiv;
  d.accSigmaMedium /= sigDiv;
  d.accSigmaDeep /= sigDiv;
  d.pressurePenalty *= pnum(P, 'pressureSensitivity');
  d.anticipationLead *= pnum(P, 'anticipationScale');
  d.pocketSense = c01(d.pocketSense * vSkill);

  d.manSkill = c01(d.manSkill * vSkill);
  d.zoneSkill = c01(d.zoneSkill * vSkill);
  d.pressSkill = c01(d.pressSkill * vSkill);
  d.ballSkill = c01(d.ballSkill * vSkill);

  d.passBlockPower *= blockScale * vSkill;
  d.runBlockPower *= blockScale * vSkill;
  d.anchor *= lineMass * blockScale * vSkill;
  d.mirrorSkill = c01(d.mirrorSkill * vSkill);
  d.pickupAwareness = c01(d.pickupAwareness * vSkill);
  d.push *= lineMass;

  d.powerRush *= lineMass * rushScale * vSkill;
  d.finesseRush *= rushScale * vSkill;
  d.shedRate *= rushScale;
  d.pursuitAngleSkill = c01(d.pursuitAngleSkill * vSkill);

  d.tackleSkill = c01(Math.pow(d.tackleSkill, tackleExp) * vSkill);
  d.openFieldTackle = c01(Math.pow(d.openFieldTackle, tackleExp) * vSkill);
  d.hitPower *= skillMass;
  d.breakTackle *= skillMass * vSkill;
  d.elusiveness = c01(d.elusiveness * vSkill);

  // 5. body-derived and aliases
  d.mass = weightLb;
  d.heightIn = heightIn;
  d.armIn = armIn;
  d.lineMassFactor = lineMass;
  d.skillMassFactor = skillMass;
  d.reach = reachFromBody(heightIn, armIn);
  d.standingReach = standingReachFromBody(heightIn, armIn);
  d.jumpReach = d.standingReach + d.vertical / 36;
  d.bodyRadius = 0.32 + (weightLb - 180) * 0.0009;
  d.catchRadius = d.reach * (0.8 + 0.25 * d.hands);
  d.tackleRange = d.reach * d.tackleRangeFrac;
  d.closeBurst = d.recoveryBurst;
  d.routeRecogDelay = d.routeRecogTime;
  d.accuracySigma = { short: d.accSigmaShort, medium: d.accSigmaMedium, deep: d.accSigmaDeep };
  d.fatigue = fatigue;
  d.fatigueSpeedMul = fSpeed;
  d.fatigueAccelMul = fAccel;
  d.fatigueReactMul = fReact;
  d.accelCurveExp = accelCurveExp;
  d.routeBreakPenalty = penalty;

  // 6. convenience closures over the numbers above (pure; equivalent module-level functions take `d`)
  // The numbers above were stored under computed keys, which leaves the object in the engine's slow "dictionary"
  // representation; the simulation reads these fields millions of times per batch. A structural copy (same keys,
  // same order, same values) gets the ordinary fast layout back. No semantic difference.
  let f = d;
  if (DERIVE_SHAPE === null) {
    f = Object.fromEntries(Object.entries(d));
    DERIVE_SHAPE = Object.fromEntries(Object.entries(d));
  }
  f.cutSpeedRetention = (angleRad, routeDepthClass) => cutSpeedRetention(f, angleRad, routeDepthClass);
  f.turnRateAtSpeed = (v) => turnRate(f.lateralAccel, f.maxTurnRate, v);
  f.accelAtSpeed = (v) => accelAt(f.accel, f.maxSpeed, f.accelCurveExp, v);
  f.accuracySigmaAt = (dist) => sigmaAtDistance(f.accSigmaShort, f.accSigmaMedium, f.accSigmaDeep, dist);
  return f;
}

/**
 * Speed fraction kept through a cut of `angleRad` for derived numbers `d`.
 * routeDepthClass: 'short' | 'medium' | 'deep' selects srr / mrr / drr; anything else uses the generic
 * cod+agi skill (defenders, ball carriers).
 */
export function cutSpeedRetention(d, angleRad, routeDepthClass) {
  const q = routeDepthClass === 'short' ? d.cutSkillShort
    : routeDepthClass === 'medium' ? d.cutSkillMedium
    : routeDepthClass === 'deep' ? d.cutSkillDeep
    : d.cutSkillBase;
  return cutRetention(q, angleRad, d.routeBreakPenalty);
}

export function turnRateAtSpeed(d, v) {
  return turnRate(d.lateralAccel, d.maxTurnRate, v);
}

export function accelAtSpeed(d, v) {
  return accelAt(d.accel, d.maxSpeed, d.accelCurveExp, v);
}

export function accuracySigmaAt(d, dist) {
  return sigmaAtDistance(d.accSigmaShort, d.accSigmaMedium, d.accSigmaDeep, dist);
}

/** A break this far downfield (yd) or deeper is a deep-route break (drr); 14 so the shipped comeback (16), deep out (15) and deep crosser count. */
export const DEEP_BREAK_YD = 14;

/** Route depth class for a break `depthYd` downfield: < 8 short, < 14 medium, else deep. */
export function routeDepthClass(depthYd) {
  const dpt = depthYd < 0 ? -depthYd : depthYd;
  return dpt < 8 ? 'short' : dpt < DEEP_BREAK_YD ? 'medium' : 'deep';
}

/**
 * Sample one play's execution multipliers for a player. ALWAYS consumes exactly 6 draws from `rng`
 * (3 Gaussians) regardless of the amounts, so toggling variance never shifts other players' streams.
 *   sigma    = consistencySigma(attrs, params)          (discipline / awareness, x varianceScale)
 *   physical = clamp(1 + sigma * aP * g1, 0.88, 1.08)    -> maxSpeed, accel
 *   reaction = clamp(1 + 2.5 * sigma * aR * g2, 0.7, 1.6)-> reaction / recognition / read times
 *   skill    = clamp(1 + 1.5 * sigma * aE * g3, 0.8, 1.15)-> 0..1 skills, aim error
 * where a* = amount / 0.5 and amounts is a number or { performance, reaction, execution } (PlayConfig.variance; default 0.5).
 * Pass the result as derive(..., { varianceMul }).
 */
export function sampleVarianceMul(rng, attrs, params, amounts) {
  let aP = 1;
  let aR = 1;
  let aE = 1;
  if (typeof amounts === 'number') {
    aP = aR = aE = amounts / 0.5;
  } else if (amounts && typeof amounts === 'object') {
    if (typeof amounts.performance === 'number') aP = amounts.performance / 0.5;
    if (typeof amounts.reaction === 'number') aR = amounts.reaction / 0.5;
    if (typeof amounts.execution === 'number') aE = amounts.execution / 0.5;
  }
  const sigma = consistencySigma(attrs || {}, params);
  const g1 = rngGauss(rng);
  const g2 = rngGauss(rng);
  const g3 = rngGauss(rng);
  const ph = 1 + sigma * aP * g1;
  const re = 1 + 2.5 * sigma * aR * g2;
  const sk = 1 + 1.5 * sigma * aE * g3;
  return {
    physical: ph < 0.88 ? 0.88 : ph > 1.08 ? 1.08 : ph,
    reaction: re < 0.7 ? 0.7 : re > 1.6 ? 1.6 : re,
    skill: sk < 0.8 ? 0.8 : sk > 1.15 ? 1.15 : sk,
  };
}
