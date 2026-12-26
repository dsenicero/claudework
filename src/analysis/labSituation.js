// GRIDIRON LAB - Situation editor model (pure, no DOM).
//
// play.situation is the game state the engine is handed before the snap. This module says, field by field, WHO in the
// simulation reacts to it (verified against the engine source; tests/ui-lab/situation.test.js proves each simulated
// field changes recordings) and which fields are only stored. It also holds the field-zone presets and the small
// conversions the editor needs (yard line <-> field x, hash keyword <-> field y, mph <-> yd/s, clock text).
//
// The editor writes through the store's setSituation action (store.js mutateSituation -> normalizePlay), so every
// value is clamped by the engine's own normaliser; the helpers here only build the patch.

import { FIELD, ballSpotY, yardLineLabel } from '../core/constants.js';

/** 1 mph in yd/s (1 mile = 1760 yd, 1 h = 3600 s). */
export const MPH_TO_YDS = 1760 / 3600;
/** Largest wind the editor offers, mph (the engine accepts up to 15 yd/s, about 30.7 mph). */
export const WIND_MAX_MPH = 30;
/** Ball-on slider range: yards from the offense's own goal line. */
export const YARD_MIN = 1;
export const YARD_MAX = 99;

/**
 * Every situation field of the PlayConfig: simulated (the engine reads it) or informational (stored only).
 * `usedBy` is the plain-English account shown next to the control.
 */
export const SITUATION_FIELDS = Object.freeze([
  Object.freeze({ key: 'down', label: 'Down', simulated: true, usedBy: 'Quarterback: on 3rd and 4th down he passes up open throws short of the sticks while better ones may come, and on 4th down he accepts more risk.' }),
  Object.freeze({ key: 'distance', label: 'Yards to go', simulated: true, usedBy: 'Sets the first-down marker the quarterback throws to on 3rd and 4th down, and whether a gain counts as a first down.' }),
  Object.freeze({ key: 'losX', label: 'Ball on', simulated: true, usedBy: 'Everyone: the whole play is spotted here. Near the goal line the end line squeezes deep zones and caps what a deep throw is worth.' }),
  Object.freeze({ key: 'ballY', label: 'Hash', simulated: true, usedBy: 'Both alignments: splits, the wide and short sides of the field and every zone landmark shift with the ball.' }),
  Object.freeze({ key: 'quarter', label: 'Quarter', simulated: true, usedBy: 'With the clock and score: late in the 4th the quarterback pushes the ball when trailing and protects it when leading; ball carriers get out of bounds late in a half or stay in bounds with a lead.' }),
  Object.freeze({ key: 'clockSec', label: 'Clock', simulated: true, usedBy: 'Only matters late: under 5:00 in the 4th for the quarterback, under 2:00 of the 2nd or 4th (4:00 with a lead) for ball carriers.' }),
  Object.freeze({ key: 'scoreDiff', label: 'Score', simulated: true, usedBy: 'Only matters late in the 4th quarter (see Clock): trailing = aggressive, leading = careful.' }),
  Object.freeze({ key: 'offAggression', label: 'Offensive aggressiveness', simulated: true, usedBy: 'Quarterback: blends into how tight a window he will throw into (30% of his aggressiveness comes from here).' }),
  Object.freeze({ key: 'fatigue', label: 'Starting fatigue', simulated: true, usedBy: 'All 22 players: tired legs lose speed, acceleration and reaction (stamina resists; scaled by the Fatigue effect slider).' }),
  Object.freeze({ key: 'windX', label: 'Wind along the field', simulated: true, usedBy: 'Ball flight: a tailwind carries throws, a headwind holds them up (scaled by the Wind effect slider).' }),
  Object.freeze({ key: 'windY', label: 'Crosswind', simulated: true, usedBy: 'Ball flight: pushes throws sideways while they are in the air.' }),
  Object.freeze({ key: 'rain', label: 'Rain', simulated: true, usedBy: 'Quarterback and receivers: a wet ball is thrown a little slower and less accurately and is harder to catch.' }),
  Object.freeze({ key: 'defAggression', label: 'Defensive aggressiveness', simulated: false, usedBy: 'Stored with the play but not simulated: the defense plays the coverage and pressure you call in the Defense panel.' }),
  Object.freeze({ key: 'timeoutsOff', label: 'Offense timeouts', simulated: false, usedBy: 'Stored with the play but not simulated: one snap is simulated, not clock management.' }),
  Object.freeze({ key: 'timeoutsDef', label: 'Defense timeouts', simulated: false, usedBy: 'Stored with the play but not simulated.' }),
]);

/** Plain-English statement of what the defense does NOT react to (shown in the editor). */
export const DEFENSE_SITUATION_NOTE = 'The defense reacts to where the ball is (yard line and hash): it re-aligns and its zones are squeezed by the end line. It does not change its call for down, distance, clock or score - you choose the coverage.';

export function situationField(key) {
  for (let i = 0; i < SITUATION_FIELDS.length; i++) if (SITUATION_FIELDS[i].key === key) return SITUATION_FIELDS[i];
  return null;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// ---------------------------------------------------------------------------------------------------------------
// Conversions
// ---------------------------------------------------------------------------------------------------------------

/** Yards from the offense's own goal line (1..99) for a field x. */
export function yardsFromOwnGoal(losX) {
  return clamp(Math.round(losX - FIELD.GOAL_NEAR), YARD_MIN, YARD_MAX);
}

/** Field x for "yards from own goal line". */
export function losXFromYards(yards) {
  return FIELD.GOAL_NEAR + clamp(Math.round(yards), YARD_MIN, YARD_MAX);
}

/** 'OWN 25' / '50' / 'OPP 3' for the ball-on slider value. */
export function yardLineText(yards) {
  return yardLineLabel(losXFromYards(yards));
}

/** Yards to the goal line the offense attacks from this spot. */
export function yardsToGoalFrom(losX) {
  return Math.max(0, FIELD.GOAL_FAR - losX);
}

/** Largest "yards to go" this spot allows (goal to go). */
export function maxDistanceAt(losX) {
  return Math.max(1, Math.round(yardsToGoalFrom(losX)));
}

/** 'L' | 'M' | 'R' for a ball y on a hash or in the middle; 'custom' for anything in between. */
export function hashOf(ballY) {
  if (Math.abs(ballY - FIELD.HASH_L) < 0.05) return 'L';
  if (Math.abs(ballY - FIELD.HASH_R) < 0.05) return 'R';
  if (Math.abs(ballY - FIELD.CENTER_Y) < 0.05) return 'M';
  return 'custom';
}

/** Field y for a hash keyword. */
export function hashY(hash) {
  return ballSpotY(hash);
}

export function mphToYds(mph) {
  return mph * MPH_TO_YDS;
}

export function ydsToMph(yds) {
  return yds / MPH_TO_YDS;
}

/** '2:05' for 125 seconds. */
export function clockText(sec) {
  const s = clamp(Math.round(Number.isFinite(sec) ? sec : 0), 0, 5999);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r < 10 ? '0' : ''}${r}`;
}

/** 'Tied' / 'Offense leads by 3' / 'Offense trails by 7'. */
export function scoreText(diff) {
  const d = Math.round(Number.isFinite(diff) ? diff : 0);
  if (d === 0) return 'Tied';
  return d > 0 ? `Offense leads by ${d}` : `Offense trails by ${-d}`;
}

/** 'Calm' or '12 mph tailwind, 5 mph toward the left sideline' from weather wind in yd/s. */
export function windText(weather) {
  const w = weather || {};
  const x = Math.round(ydsToMph(Number.isFinite(w.windX) ? w.windX : 0));
  const y = Math.round(ydsToMph(Number.isFinite(w.windY) ? w.windY : 0));
  if (x === 0 && y === 0) return 'Calm';
  const parts = [];
  if (x !== 0) parts.push(`${Math.abs(x)} mph ${x > 0 ? 'tailwind' : 'headwind'}`);
  if (y !== 0) parts.push(`${Math.abs(y)} mph toward the offense's ${y > 0 ? 'left' : 'right'}`);
  return parts.join(', ');
}

/** '1st & 10', '3rd & goal', '4th & inches'. */
export function downText(situation) {
  const ord = ['', '1st', '2nd', '3rd', '4th'];
  const s = situation || {};
  const toGoal = yardsToGoalFrom(Number.isFinite(s.losX) ? s.losX : 35);
  const dist = Number.isFinite(s.distance) ? s.distance : 10;
  const tail = dist >= toGoal - 0.01 ? 'goal' : dist < 1 ? 'inches' : String(Math.round(dist));
  return `${ord[s.down] || `${s.down}th`} & ${tail}`;
}

/** Which special rules of the engine are switched on by this clock / score: [plain-English sentence]. */
export function lateGameEffects(situation) {
  const s = situation || {};
  const q = Number.isFinite(s.quarter) ? s.quarter : 1;
  const clock = Number.isFinite(s.clockSec) ? s.clockSec : 900;
  const diff = Number.isFinite(s.scoreDiff) ? s.scoreDiff : 0;
  const out = [];
  if (q >= 4 && clock < 300) {
    if (diff < 0) out.push('Quarterback is pressing: trailing late, he is more aggressive and accepts more interception risk.');
    else if (diff > 0) out.push('Quarterback is protecting the lead: less aggressive, lower interception risk accepted.');
  }
  if ((q === 2 || q === 4) && clock <= 120 && (q === 2 || diff <= 0)) out.push('Ball carriers look for the sideline to stop the clock.');
  if (q === 4 && clock <= 240 && diff > 0) out.push('Ball carriers stay in bounds to keep the clock running.');
  if (Number.isFinite(s.down) && s.down >= 4) out.push('4th down: the quarterback has nothing to save the ball for and accepts more risk.');
  else if (Number.isFinite(s.down) && s.down === 3) out.push('3rd down: the quarterback prefers throws that reach the sticks.');
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------------------------------------------

/**
 * Field-zone and game-state presets. `patch` is handed to setSituation as is. Spot presets keep the clock and
 * score; game-state presets keep the spot. Every value in a patch is a field the engine reads.
 */
export const SITUATION_PRESETS = Object.freeze([
  Object.freeze({ id: 'backed_up', label: 'Backed up', hint: '1st & 10 on the own 3', patch: Object.freeze({ losX: FIELD.GOAL_NEAR + 3, down: 1, distance: 10 }) }),
  Object.freeze({ id: 'midfield', label: 'Midfield', hint: '1st & 10 on the 50', patch: Object.freeze({ losX: FIELD.MIDFIELD_X, down: 1, distance: 10 }) }),
  Object.freeze({ id: 'red_zone', label: 'Red zone', hint: '1st & 10 on the opponent 15', patch: Object.freeze({ losX: FIELD.GOAL_FAR - 15, down: 1, distance: 10 }) }),
  Object.freeze({ id: 'goal_line', label: 'Goal line', hint: '1st & goal on the opponent 3', patch: Object.freeze({ losX: FIELD.GOAL_FAR - 3, down: 1, distance: 3 }) }),
  Object.freeze({ id: 'third_long', label: '3rd & long', hint: '3rd & 9 from the current spot', patch: Object.freeze({ down: 3, distance: 9 }) }),
  Object.freeze({ id: 'two_minute', label: '2-minute drill', hint: '4th quarter, 2:00 left, trailing by 4', patch: Object.freeze({ quarter: 4, clockSec: 120, scoreDiff: -4 }) }),
]);

export function situationPreset(id) {
  for (let i = 0; i < SITUATION_PRESETS.length; i++) if (SITUATION_PRESETS[i].id === id) return SITUATION_PRESETS[i];
  return null;
}

/** Does this situation currently equal the preset (every patched field; distance compared after goal-to-go clamping)? */
export function presetActive(situation, preset) {
  if (!situation || !preset) return false;
  const keys = Object.keys(preset.patch);
  const losX = Object.prototype.hasOwnProperty.call(preset.patch, 'losX') ? preset.patch.losX : situation.losX;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    let want = preset.patch[k];
    if (k === 'distance') want = Math.min(want, Math.max(0.5, yardsToGoalFrom(losX)));
    if (Math.abs(situation[k] - want) > 1e-6) return false;
  }
  return true;
}

/** Patch for the wind sliders (mph, clamped to the editor's range), merged into the current weather. */
export function windPatch(situation, mphX, mphY) {
  const w = situation && situation.weather ? situation.weather : { windX: 0, windY: 0, rain: 0 };
  const x = mphX === null || mphX === undefined ? w.windX : mphToYds(clamp(mphX, -WIND_MAX_MPH, WIND_MAX_MPH));
  const y = mphY === null || mphY === undefined ? w.windY : mphToYds(clamp(mphY, -WIND_MAX_MPH, WIND_MAX_MPH));
  return { weather: { windX: x, windY: y, rain: Number.isFinite(w.rain) ? w.rain : 0 } };
}

/** Patch for the rain slider (0..1), keeping the wind. */
export function rainPatch(situation, rain) {
  const w = situation && situation.weather ? situation.weather : { windX: 0, windY: 0, rain: 0 };
  return { weather: { windX: Number.isFinite(w.windX) ? w.windX : 0, windY: Number.isFinite(w.windY) ? w.windY : 0, rain: clamp(Number.isFinite(rain) ? rain : 0, 0, 1) } };
}

/** The value of a SITUATION_FIELDS key on a situation (weather fields are nested in the PlayConfig). */
export function situationValue(situation, key) {
  const s = situation || {};
  if (key === 'windX' || key === 'windY' || key === 'rain') return s.weather ? s.weather[key] : 0;
  return s[key];
}

/** A situation patch setting one SITUATION_FIELDS key (weather keys keep the other weather values). */
export function situationPatch(situation, key, value) {
  if (key === 'windX' || key === 'windY' || key === 'rain') {
    const w = situation && situation.weather ? situation.weather : { windX: 0, windY: 0, rain: 0 };
    return { weather: { windX: w.windX, windY: w.windY, rain: w.rain, [key]: value } };
  }
  return { [key]: value };
}
