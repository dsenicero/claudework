// GRIDIRON LAB - defensive coordinator editor: the pure model (no DOM, no store).
//
// Everything here is either
//   * a READ of a PlayConfig (what does the call give each defender, who is uncovered, what did an edit vacate), or
//   * a MUTATOR of a DRAFT play (the private clone handed to store.dispatch(actions.updatePlay(mutator))).
//
// Custom jobs are written to play.defense.overrides[defId] as COMPLETE, valid contract Assignments, because
// playbuilder.normalizePlay drops overrides that fail validateAssignment. Hand-placed spots live in
// play.defense.alignOverrides[defId] (editor/edits.js movePlayer). applyDefense - run by the store after every edit
// and by normalizePlay on load - puts both on top of what the coverage call derives.
//
// An override that ends up identical to what the call gives the defender anyway is removed again, so "custom"
// always means "different from the call".

import { FIELD, ballSpotY } from '../../../core/constants.js';
import { analyseOffense, manTargets } from '../../../defense/numbering.js';
import { resolveDefense, completeAssignment, validateAssignment, describeAssignment, isRusher, getCoverage, matchRuleSpec } from '../../../defense/coverages.js';
import { ZONE_IDS, ZONE_PARAM_DEFS, makeZone, zoneLabel, zoneFamily, zoneSide, isDeepZone, zoneBounds, zoneContains } from '../../../defense/zones.js';
import { LANES, gapDy } from '../../../defense/fronts.js';
import { unitOf } from '../../../defense/personnel.js';
import { shownShell, getDisguise } from '../../../defense/alignment.js';

// ---------------------------------------------------------------------------------------------------------------
// Vocabulary shown to the user
// ---------------------------------------------------------------------------------------------------------------

/** Jobs a defender can be given by hand. 'default' = whatever the coverage call gives him. */
export const JOBS = Object.freeze([
  Object.freeze({ id: 'default', label: 'Follow the coverage call' }),
  Object.freeze({ id: 'man', label: 'Man coverage on one receiver' }),
  Object.freeze({ id: 'zone', label: 'Zone (cover an area)' }),
  Object.freeze({ id: 'blitz', label: 'Rush the quarterback' }),
  Object.freeze({ id: 'spy', label: 'Spy the quarterback' }),
  Object.freeze({ id: 'double', label: 'Double-team (bracket) a receiver' }),
]);

/** Rush lanes in plain English. Sides are the OFFENSE's left / right, like everywhere else in the app. */
export const LANE_LABELS = Object.freeze({
  A_L: 'A gap left (center / left guard)',
  A_R: 'A gap right (center / right guard)',
  B_L: 'B gap left (left guard / left tackle)',
  B_R: 'B gap right (right guard / right tackle)',
  C_L: 'C gap left (outside the left tackle)',
  C_R: 'C gap right (outside the right tackle)',
  edge_L: 'Edge left (wide, around the corner)',
  edge_R: 'Edge right (wide, around the corner)',
});

export const MATCH_PARAM_DEFS = Object.freeze([
  Object.freeze({ key: 'carryDepth', label: 'Carry depth', min: 3, max: 20, step: 0.5, unit: 'yd', def: 8, doc: 'How far upfield a receiver must still be running straight before a quarters defender commits to him man-to-man.' }),
  Object.freeze({ key: 'underDepth', label: 'Under depth', min: 1, max: 12, step: 0.5, unit: 'yd', def: 5, doc: 'A break shallower than this is "under": the corner sinks instead of chasing it.' }),
  Object.freeze({ key: 'carryTo', label: 'Carry the seam to', min: 5, max: 30, step: 0.5, unit: 'yd', def: 12, doc: 'How deep an underneath defender carries a vertical route before he passes it to the safety.' }),
  Object.freeze({ key: 'commDelay', label: 'Pass-off call delay', min: 0, max: 2, step: 0.05, unit: 's', def: 0.25, doc: 'Time between one defender calling a pass-off and his team-mate acting on it.' }),
]);

export const TECHNIQUE_DEFAULTS = Object.freeze({ cushion: 7, cornerLeverage: 'outside', safetyDepth: 12, pressLevel: 0 });

const DEEP_CUSTOM_DX = 14; // coverageBrain plays a custom zone whose landmark is this deep as a deep zone

// ---------------------------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------------------------

function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function r2(v) {
  const r = Math.round(v * 100) / 100;
  return r === 0 ? 0 : r;
}

function clone(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

function canon(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v);
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  const keys = Object.keys(v).filter((k) => v[k] !== undefined && k !== 'edited').sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
}

/** Same assignment? (key order and the editor's own `edited` marker are ignored) */
export function sameAssignment(a, b) {
  return canon(a) === canon(b);
}

function spot(play) {
  const s = play.situation || {};
  return { ballY: ballSpotY(s.ballY), losX: Number.isFinite(s.losX) ? s.losX : 35 };
}

function defenders(play) {
  return play && play.defense && Array.isArray(play.defense.players) ? play.defense.players : [];
}

export function findDefender(play, id) {
  const list = defenders(play);
  for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
}

function offensePlayers(play) {
  return play && play.offense && Array.isArray(play.offense.players) ? play.offense.players : [];
}

function findOffense(play, id) {
  const list = offensePlayers(play);
  for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
}

function qbId(play) {
  const list = offensePlayers(play);
  for (let i = 0; i < list.length; i++) if (list[i].pos === 'QB') return list[i].id;
  return 'QB';
}

/** The assignment a defender actually plays in coverage: a simulated pressure plays its dropTo. */
/**
 * The job a defender has RIGHT NOW in a draft: his stored custom job when there is one (a mutator may have written
 * it earlier in the same edit, before applyDefense copied it onto the player), otherwise what the call gave him.
 */
function pendingAssignment(play, p, defaults) {
  const ov = play && play.defense && play.defense.overrides ? play.defense.overrides[p.id] : null;
  if (ov && validateAssignment(ov) === null) return ov;
  return (defaults && defaults[p.id]) || p.assignment || null;
}

export function effectiveAssignment(a) {
  return a && a.type === 'blitz' && a.sim && a.dropTo ? a.dropTo : a;
}

function sideWord(side) {
  return side === 'L' ? 'left' : side === 'R' ? 'right' : 'middle';
}

/** "#2 left (slot)" / "back" for an eligible record of analyseOffense. */
export function describeEligible(e) {
  if (!e) return '';
  if (e.isBack) return 'back';
  const kind = e.kind === 'te' ? 'tight end' : e.kind === 'wide' ? 'wide' : 'slot';
  return `#${e.number} ${sideWord(e.side)} (${kind})`;
}

// ---------------------------------------------------------------------------------------------------------------
// Reading a play
// ---------------------------------------------------------------------------------------------------------------

/**
 * Everything the editor needs to know about a play's defense.
 * @returns { play, analysis, ballY, losX, players, defaults: {[id]: Assignment the CALL gives him},
 *            defaultAlign: {[id]: {dx,dy} where the call lines him up}, current: {[id]: Assignment he has now},
 *            overrides, alignOverrides, cctx (context for completeAssignment), zctx (context for makeZone) }
 */
export function defenseInfo(play) {
  const def = play.defense || {};
  const off = offensePlayers(play);
  const { ballY, losX } = spot(play);
  const analysis = analyseOffense(off, { ballY, losX });
  const base = Object.assign({}, def, { overrides: {} });
  delete base.alignOverrides;
  const res = resolveDefense(base, off, play.situation);
  const current = {};
  const players = defenders(play);
  for (let i = 0; i < players.length; i++) current[players[i].id] = pendingAssignment(play, players[i], res.assignments);
  return {
    play, analysis, ballY, losX, players,
    defaults: res.assignments,
    defaultAlign: res.align,
    current,
    overrides: isObj(def.overrides) ? def.overrides : {},
    alignOverrides: isObj(def.alignOverrides) ? def.alignOverrides : {},
    cctx: { ballY, losX, analysis, zoneParams: def.zoneParams, cushion: def.cushion, cornerLeverage: def.cornerLeverage },
    zctx: { ballY, losX, analysis, zoneParams: def.zoneParams },
  };
}

/** Does this defender have a hand-made job (an entry in defense.overrides)? */
export function isCustom(play, id) {
  const o = play.defense && play.defense.overrides;
  return isObj(o) && Object.prototype.hasOwnProperty.call(o, id);
}

/** Was this defender placed by hand (an entry in defense.alignOverrides)? */
export function isHandPlaced(play, id) {
  const o = play.defense && play.defense.alignOverrides;
  return isObj(o) && Object.prototype.hasOwnProperty.call(o, id);
}

/** Job id (JOBS) that describes an assignment. */
export function jobOf(a) {
  if (!a) return 'default';
  if (a.type === 'rush' || a.type === 'blitz') return 'blitz';
  if (a.type === 'man' || a.type === 'zone' || a.type === 'spy' || a.type === 'double') return a.type;
  return 'default'; // match rules only come from the call
}

/** Receivers a defender can be put on: [{ id, label, text, side, number, isBack }] in man-priority order. */
export function eligibleTargets(info) {
  return manTargets(info.analysis).map((e) => {
    const p = findOffense(info.play, e.id);
    return { id: e.id, label: p && p.label ? p.label : e.id, text: `${e.id} - ${describeEligible(e)}`, side: e.side, number: e.number, isBack: !!e.isBack };
  });
}

export function isEligibleTarget(info, offId) {
  for (let i = 0; i < info.analysis.eligibles.length; i++) if (info.analysis.eligibles[i].id === offId) return true;
  return false;
}

/** Zone choices for the zone picker: [{ value, label, group }]. */
export function zoneOptions() {
  const out = [];
  for (let i = 0; i < ZONE_IDS.length; i++) {
    const z = ZONE_IDS[i];
    if (z === 'custom') continue;
    out.push({ value: z, label: zoneLabel(z), group: isDeepZone(z) ? 'Deep zones' : z === 'tampa_middle' ? 'Deep zones' : 'Underneath zones' });
  }
  out.sort((a, b) => (a.group === b.group ? 0 : a.group === 'Deep zones' ? -1 : 1));
  out.push({ value: 'custom', label: 'Custom area (place and size it yourself)', group: 'Custom' });
  return out;
}

export function laneOptions() {
  return LANES.map((l) => ({ value: l, label: LANE_LABELS[l] || l }));
}

function takenLanes(info, exceptId) {
  const taken = {};
  for (let i = 0; i < info.players.length; i++) {
    const p = info.players[i];
    if (p.id === exceptId) continue;
    const a = info.current[p.id];
    if (isRusher(a)) taken[a.lane] = p.id;
  }
  return taken;
}

/** The free rush lane nearest to where the defender stands (falls back to the nearest lane when all are taken). */
export function pickLane(info, defId) {
  const p = findDefender(info.play, defId);
  const dy = p && p.align ? p.align.dy : 0;
  const taken = takenLanes(info, defId);
  const order = LANES.slice().sort((a, b) => Math.abs(gapDy(a, info.analysis) - dy) - Math.abs(gapDy(b, info.analysis) - dy));
  for (let i = 0; i < order.length; i++) if (!taken[order[i]]) return order[i];
  return order[0];
}

function coveredTargets(info, exceptId) {
  const covered = {};
  for (let i = 0; i < info.players.length; i++) {
    const p = info.players[i];
    if (p.id === exceptId) continue;
    const a = effectiveAssignment(info.current[p.id]);
    if (a && (a.type === 'man' || a.type === 'double')) covered[a.targetId] = true;
  }
  return covered;
}

/** Best receiver to put a defender on: the first one nobody has, else the one nearest to him. */
export function suggestTarget(info, defId) {
  const list = manTargets(info.analysis);
  if (list.length === 0) return null;
  const covered = coveredTargets(info, defId);
  for (let i = 0; i < list.length; i++) if (!covered[list[i].id]) return list[i].id;
  const p = findDefender(info.play, defId);
  let best = list[0];
  let bestD = Infinity;
  for (let i = 0; i < list.length; i++) {
    const d = p && p.align ? Math.hypot(list[i].dx - p.align.dx, list[i].dy - p.align.dy) : i;
    if (d < bestD) { best = list[i]; bestD = d; }
  }
  return best.id;
}

/** A sensible zone for where the defender stands now. */
export function suggestZone(info, defId) {
  const p = findDefender(info.play, defId);
  const a = p && p.align ? p.align : { dx: 5, dy: 0 };
  const side = a.dy >= 0 ? 'L' : 'R';
  if (a.dx >= 9) {
    const y = info.ballY + a.dy;
    return y > (FIELD.WIDTH * 2) / 3 ? 'deep_third_L' : y < FIELD.WIDTH / 3 ? 'deep_third_R' : 'deep_third_M';
  }
  const lat = Math.abs(a.dy);
  if (lat < 3) return 'middle_hook';
  return (lat > 12 ? 'flat_' : lat > 6 ? 'curl_flat_' : 'hook_') + side;
}

/** Counts of what the eleven are doing: { rushers, deep, under, man, spy, double, sim }. */
export function coverageCounts(play) {
  const out = { rushers: 0, deep: 0, under: 0, man: 0, spy: 0, double: 0, sim: 0 };
  const list = defenders(play);
  for (let i = 0; i < list.length; i++) {
    const raw = list[i].assignment;
    if (!raw) continue;
    if (isRusher(raw)) { out.rushers++; continue; }
    if (raw.type === 'blitz' && raw.sim) out.sim++;
    const a = effectiveAssignment(raw);
    if (!a) continue;
    if (a.type === 'man') out.man++;
    else if (a.type === 'spy') out.spy++;
    else if (a.type === 'double') out.double++;
    else if (a.type === 'zone' || a.type === 'match') {
      if (isDeepJob(a)) out.deep++;
      else out.under++;
    }
  }
  return out;
}

function isDeepJob(a) {
  if (!a || (a.type !== 'zone' && a.type !== 'match')) return false;
  if (a.zone && isDeepZone(a.zone)) return true;
  return a.type === 'zone' && zoneFamily(a.zone) === 'custom' && !!a.landmark && a.landmark.dx >= DEEP_CUSTOM_DX;
}

/** One sentence: what the quarterback is shown before the snap versus what is really called. */
export function shellNote(play) {
  const d = play.defense || {};
  const cov = getCoverage(d.coverageId);
  const real = cov.shell;
  const dg = getDisguise(d.disguiseId);
  const shown = shownShell(cov.id, d.disguiseId);
  const word = (s) => (s === '0' ? 'no deep safety' : s === '1-high' ? 'one deep safety' : s === '2-high' ? 'two deep safeties' : s === 'quarters' ? 'a quarters look (two flat-footed safeties)' : String(s));
  if (!dg) return `No disguise: the defense lines up in its real picture (${word(real)}).`;
  if (shown === real) return `${dg.label}: ${dg.doc} The safety picture still matches the real call (${word(real)}).`;
  return `${dg.label}: before the snap the quarterback sees ${word(shown)}; the real call is ${cov.label} (${word(real)}). ${dg.doc}`;
}

/**
 * Post-snap rotation: coverage players whose landmark is a long way from where they line up.
 * @returns [{ id, yards, text }] sorted by distance, longest first (at most `limit`).
 */
export function rotationNotes(play, limit) {
  const out = [];
  const list = defenders(play);
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const a = effectiveAssignment(p.assignment);
    if (!a || (a.type !== 'zone' && a.type !== 'match') || !a.landmark || !p.align) continue;
    const ddx = a.landmark.dx - p.align.dx;
    const ddy = a.landmark.dy - p.align.dy;
    const d = Math.hypot(ddx, ddy);
    if (d < 4.5) continue;
    const dir = Math.abs(ddx) >= Math.abs(ddy) ? (ddx > 0 ? 'drops back' : 'rotates down') : 'widens / slides';
    const what = a.type === 'match' ? describeAssignment(a) : zoneLabel(a.zone);
    out.push({ id: p.id, yards: r2(d), text: `${p.id} ${dir} ${d.toFixed(0)} yd after the snap to ${what} (from ${p.align.dx.toFixed(0)} yd deep to ${a.landmark.dx.toFixed(0)} yd).` });
  }
  out.sort((x, y) => y.yards - x.yards);
  return out.slice(0, limit > 0 ? limit : 4);
}

/** Pattern-match rule of a defender in plain English, or null: { label, technique, lines: [text], thresholds }. */
export function matchRuleNotes(assignment) {
  const a = effectiveAssignment(assignment);
  if (!a || a.type !== 'match') return null;
  const spec = matchRuleSpec(a);
  if (!spec) return null;
  const lines = spec.triggers.map((t) => t.doc);
  for (let i = 0; i < spec.passOff.length; i++) lines.push(`Pass-off: ${spec.passOff[i].doc}`);
  return {
    label: spec.label, technique: spec.technique, key: spec.key, lines,
    thresholds: `Carry depth ${spec.carryDepth} yd, under depth ${spec.underDepth} yd, carry to ${spec.carryTo} yd, call delay ${spec.commDelay} s.`,
  };
}

/** True when any defender currently plays a pattern-match rule (the match thresholds matter). */
export function usesMatchRules(play) {
  const list = defenders(play);
  for (let i = 0; i < list.length; i++) {
    const a = effectiveAssignment(list[i].assignment);
    if (a && a.type === 'match') return true;
  }
  return false;
}

/** Zone families in use by the current assignments: [{ family, label, doc, ids: [defender ids] }]. */
export function zoneFamiliesInUse(play) {
  const by = {};
  const list = defenders(play);
  for (let i = 0; i < list.length; i++) {
    const a = effectiveAssignment(list[i].assignment);
    if (!a || (a.type !== 'zone' && a.type !== 'match') || !a.zone) continue;
    const fam = zoneFamily(a.zone);
    if (fam === 'custom' || !ZONE_PARAM_DEFS[fam]) continue;
    if (!by[fam]) by[fam] = { family: fam, label: ZONE_PARAM_DEFS[fam].label, doc: ZONE_PARAM_DEFS[fam].doc, ids: [] };
    by[fam].ids.push(list[i].id);
  }
  return Object.keys(ZONE_PARAM_DEFS).filter((f) => by[f]).map((f) => by[f]);
}

/** Current value of a zone-family parameter (the default when the play has no override). */
export function zoneParamValue(play, family, key) {
  const zp = play.defense && play.defense.zoneParams;
  if (isObj(zp) && isObj(zp[family]) && Number.isFinite(zp[family][key])) return zp[family][key];
  const d = ZONE_PARAM_DEFS[family];
  return d && Number.isFinite(d[key]) ? d[key] : null;
}

export function matchParamValue(play, key) {
  const mp = play.defense && play.defense.matchParams;
  if (isObj(mp) && Number.isFinite(mp[key])) return mp[key];
  for (let i = 0; i < MATCH_PARAM_DEFS.length; i++) if (MATCH_PARAM_DEFS[i].key === key) return MATCH_PARAM_DEFS[i].def;
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// What an edit leaves open
// ---------------------------------------------------------------------------------------------------------------

function zoneHeldBy(info, zoneId, landmark, exceptId) {
  for (let i = 0; i < info.players.length; i++) {
    const p = info.players[i];
    if (p.id === exceptId) continue;
    const a = effectiveAssignment(info.current[p.id]);
    if (!a || (a.type !== 'zone' && a.type !== 'match')) continue;
    if (a.zone === zoneId) return p.id;
    // a hand-made area that covers the vacated landmark counts as a replacement
    if (a.type === 'zone' && zoneFamily(a.zone) === 'custom' && landmark && zoneContains(a, landmark.dx, landmark.dy)) return p.id;
  }
  return null;
}

function manHeldBy(info, targetId, exceptId) {
  for (let i = 0; i < info.players.length; i++) {
    const p = info.players[i];
    if (p.id === exceptId) continue;
    const a = effectiveAssignment(info.current[p.id]);
    if (a && (a.type === 'man' || a.type === 'double') && a.targetId === targetId) return p.id;
  }
  return null;
}

/**
 * What a defender's custom job leaves open compared with the coverage call.
 * @returns null when he plays the call (or still does the same thing), else
 *   { kind: 'zone' | 'man' | 'rush' | 'spy', deep: bool, zone?, targetId?, lane?, was, now, text }
 */
export function vacatedBy(info, defId) {
  const was = info.defaults[defId];
  const now = info.current[defId];
  if (!was || !now || sameAssignment(was, now)) return null;
  const eff = effectiveAssignment(now);
  const name = defId;
  const base = { was: describeAssignment(was), now: describeAssignment(now) };
  if (isRusher(was)) {
    if (isRusher(now)) return null;
    return Object.assign(base, { kind: 'rush', deep: false, lane: was.lane, text: `${name} no longer rushes (${LANE_LABELS[was.lane] || was.lane}): one fewer rusher, the blocker across from him is free to help.` });
  }
  const w = effectiveAssignment(was);
  if (w.type === 'zone' || w.type === 'match') {
    const z = w.zone;
    if (!z || (eff && (eff.type === 'zone' || eff.type === 'match') && eff.zone === z)) return null;
    if (zoneHeldBy(info, z, w.landmark, defId)) return null;
    const deep = isDeepZone(z) || z === 'tampa_middle';
    return Object.assign(base, {
      kind: 'zone', deep, zone: z,
      text: `${zoneLabel(z)} is left empty: ${name} was the only defender there.${deep ? ' Nobody is over the top of a deep route on that part of the field.' : ''}`,
    });
  }
  if (w.type === 'man' || w.type === 'double') {
    if (eff && (eff.type === 'man' || eff.type === 'double') && eff.targetId === w.targetId) return null;
    const other = manHeldBy(info, w.targetId, defId);
    if (other) return w.type === 'double' ? Object.assign(base, { kind: 'man', deep: false, targetId: w.targetId, text: `${w.targetId} loses his double-team: only ${other} is on him now.` }) : null;
    return Object.assign(base, { kind: 'man', deep: false, targetId: w.targetId, text: `${w.targetId} is left with no man defender: ${name} was the one covering him.` });
  }
  if (w.type === 'spy') return Object.assign(base, { kind: 'spy', deep: false, text: 'Nobody spies the quarterback any more: a scramble has no one waiting for it.' });
  return null;
}

/** Pressure changes made by hand: [{ id, label, kind: 'added' | 'dropped', text, vacated }]. */
export function pressureChanges(info) {
  const out = [];
  for (let i = 0; i < info.players.length; i++) {
    const p = info.players[i];
    const was = isRusher(info.defaults[p.id]);
    const now = isRusher(info.current[p.id]);
    const sim = !!info.current[p.id] && info.current[p.id].type === 'blitz' && !!info.current[p.id].sim;
    if (was === now && !(sim && !was && Object.prototype.hasOwnProperty.call(info.overrides, p.id))) continue;
    const v = vacatedBy(info, p.id);
    out.push({
      id: p.id, label: p.label || p.id, kind: now ? 'added' : sim ? 'sim' : 'dropped',
      text: describeAssignment(info.current[p.id]),
      vacated: v ? v.text : now ? 'Nothing is vacated: another defender already has his old job.' : '',
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Coverage validity checker
// ---------------------------------------------------------------------------------------------------------------

const LEVEL_RANK = { error: 0, warn: 1, info: 2 };

/**
 * Plain-English check of the defense as it will be simulated.
 * @returns [{ level: 'error' | 'warn' | 'info', code, text, ids: [player ids involved] }], worst first. Empty = sound.
 * Codes: uncovered, double_man, bad_target, deep_vacated, zone_vacated, zone_shared, lane_shared, few_rushers,
 *        all_out, no_deep, stale_override, lost_spy.
 */
export function checkDefense(play, infoIn) {
  const info = infoIn || defenseInfo(play);
  const issues = [];
  const add = (level, code, text, ids) => issues.push({ level, code, text, ids: ids || [] });
  const name = (id) => id; // ids are unique (labels are not: both corners are 'C')
  const counts = coverageCounts(play);
  const eligById = {};
  for (let i = 0; i < info.analysis.eligibles.length; i++) eligById[info.analysis.eligibles[i].id] = info.analysis.eligibles[i];

  // who has whom
  const manOn = {};
  const helpOn = {};
  for (let i = 0; i < info.players.length; i++) {
    const p = info.players[i];
    const a = effectiveAssignment(info.current[p.id]);
    if (!a) continue;
    if (a.type === 'man' || a.type === 'double' || a.type === 'spy') {
      const t = findOffense(play, a.targetId);
      if (!t) {
        add('error', 'bad_target', `${name(p.id)} is assigned to "${a.targetId}", who is not on the field. He will stand still at the snap - give him a new job.`, [p.id]);
        continue;
      }
      if (a.type !== 'spy' && !eligById[a.targetId]) {
        add('warn', 'bad_target', `${name(p.id)} is covering ${a.targetId}, who is not an eligible receiver (${t.pos === 'QB' ? 'the quarterback - use Spy instead' : 'a lineman'}). That defender is wasted in coverage.`, [p.id, a.targetId]);
        continue;
      }
    }
    if (a.type === 'man') (manOn[a.targetId] = manOn[a.targetId] || []).push(p.id);
    else if (a.type === 'double') (helpOn[a.targetId] = helpOn[a.targetId] || []).push(p.id);
  }

  // two defenders in plain man on one receiver
  for (const t of Object.keys(manOn)) {
    if (manOn[t].length < 2) continue;
    add('warn', 'double_man', `${manOn[t].map(name).join(' and ')} are both in plain man coverage on ${t}. They will run to the same spot; make one of them a double-team (bracket) or give him another job.`, manOn[t].concat([t]));
  }

  // uncovered eligibles
  const manCall = getCoverage(play.defense.coverageId).family === 'man' || getCoverage(play.defense.coverageId).family === 'pressure' ? counts.man >= 1 : counts.man >= 3;
  const zoneHelp = counts.under + counts.deep;
  const order = manTargets(info.analysis);
  for (let i = 0; i < order.length; i++) {
    const e = order[i];
    if (manOn[e.id] || helpOn[e.id]) continue;
    if (zoneHelp === 0) {
      add('error', 'uncovered', `${e.id} (${describeEligible(e)}) is uncovered: no defender has him in man and nobody is playing a zone behind the rush.`, [e.id]);
    } else if (manCall) {
      add(counts.under === 0 ? 'error' : 'warn', 'uncovered', `${e.id} (${describeEligible(e)}) has no man defender in a man-coverage call. ${counts.under === 0 ? 'There is no underneath zone player to pick him up.' : `Only the ${counts.under} underneath zone defender${counts.under === 1 ? '' : 's'} can pick him up, and only if he runs into their area.`}`, [e.id]);
    }
  }

  // what the custom jobs vacated, compared with the call
  let lostDeep = 0;
  for (let i = 0; i < info.players.length; i++) {
    const p = info.players[i];
    const v = vacatedBy(info, p.id);
    if (!v) continue;
    if (v.kind === 'zone' && v.deep) {
      lostDeep++;
      add('error', 'deep_vacated', `Deep zone vacated - ${zoneLabel(v.zone)}: ${name(p.id)} now plays "${v.now}" and nobody replaced him. A vertical route into that area has no one over the top.`, [p.id]);
    } else if (v.kind === 'zone') {
      add('warn', 'zone_vacated', `${zoneLabel(v.zone)} is empty: ${name(p.id)} now plays "${v.now}". Quick throws into that area are open until another defender rallies.`, [p.id]);
    } else if (v.kind === 'spy') {
      add('info', 'lost_spy', v.text, [p.id]);
    }
    // 'man' is reported by the uncovered check, 'rush' by the rusher count
  }

  // no deep defender at all in a call that is supposed to have one
  const callDeep = Object.keys(info.defaults).filter((id) => isDeepJob(effectiveAssignment(info.defaults[id]))).length;
  if (callDeep > 0 && counts.deep === 0 && lostDeep === 0) add('error', 'no_deep', 'Nobody is playing deep: every deep defender of this call has been given another job.', []);

  // two defenders in one standard zone
  const zoneOwners = {};
  for (let i = 0; i < info.players.length; i++) {
    const p = info.players[i];
    const a = effectiveAssignment(info.current[p.id]);
    if (!a || (a.type !== 'zone' && a.type !== 'match') || !a.zone || zoneFamily(a.zone) === 'custom') continue;
    (zoneOwners[a.zone] = zoneOwners[a.zone] || []).push(p.id);
  }
  for (const z of Object.keys(zoneOwners)) {
    if (zoneOwners[z].length < 2) continue;
    add('warn', 'zone_shared', `${zoneOwners[z].map(name).join(' and ')} are both in ${zoneLabel(z)}. One of them is covering grass somebody else already has.`, zoneOwners[z]);
  }

  // the rush
  const lanes = {};
  for (let i = 0; i < info.players.length; i++) {
    const p = info.players[i];
    const a = info.current[p.id];
    if (isRusher(a)) (lanes[a.lane] = lanes[a.lane] || []).push(p.id);
  }
  for (const l of Object.keys(lanes)) {
    if (lanes[l].length < 2) continue;
    add('warn', 'lane_shared', `${lanes[l].map(name).join(' and ')} rush through the same lane (${LANE_LABELS[l] || l}). They get in each other's way and one blocker can take both.`, lanes[l]);
  }
  if (counts.rushers < 3) add('warn', 'few_rushers', `Only ${counts.rushers} defender${counts.rushers === 1 ? '' : 's'} rush${counts.rushers === 1 ? 'es' : ''} the quarterback. He will have a clean pocket and time for every route to develop.`, []);
  else if (counts.rushers >= 7) add('info', 'all_out', `${counts.rushers} rushers: an all-out pressure. Only ${11 - counts.rushers} defenders are left in coverage.`, []);

  // overrides for defenders who are not in this package
  const stale = Object.keys(info.overrides).filter((id) => !findDefender(play, id));
  if (stale.length > 0) add('info', 'stale_override', `Custom jobs are stored for ${stale.join(', ')}, who ${stale.length === 1 ? 'is' : 'are'} not in this personnel package. They have no effect; "Reset defense" removes them.`, stale);

  issues.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level]);
  return issues;
}

/** "Sound" / "2 problems, 1 warning" for a badge. */
export function checkSummary(issues) {
  let e = 0;
  let w = 0;
  for (let i = 0; i < issues.length; i++) {
    if (issues[i].level === 'error') e++;
    else if (issues[i].level === 'warn') w++;
  }
  if (e === 0 && w === 0) return { text: 'Sound', tone: 'good', errors: 0, warnings: 0 };
  const bits = [];
  if (e > 0) bits.push(`${e} problem${e === 1 ? '' : 's'}`);
  if (w > 0) bits.push(`${w} warning${w === 1 ? '' : 's'}`);
  return { text: bits.join(', '), tone: e > 0 ? 'bad' : 'warn', errors: e, warnings: w };
}

// ---------------------------------------------------------------------------------------------------------------
// Mutators (draft plays)
// ---------------------------------------------------------------------------------------------------------------

function ensureOverrides(draft) {
  if (!isObj(draft.defense.overrides)) draft.defense.overrides = {};
  return draft.defense.overrides;
}

function store(draft, info, id, a) {
  const done = completeAssignment(a, info.cctx);
  if (!done || validateAssignment(done) !== null) return false;
  const ov = ensureOverrides(draft);
  if (sameAssignment(done, info.defaults[id])) delete ov[id];
  else ov[id] = done;
  return true;
}

function defaultCushion(draft, p) {
  if (p.pos === 'CB') return clamp(Number.isFinite(draft.defense.cushion) ? draft.defense.cushion : 7, 1, 15);
  return unitOf(p) === 'LB' ? 4.5 : 5;
}

/** Remove a defender's custom job (he plays the coverage call again). Returns true when something was removed. */
export function clearOverride(draft, id) {
  const ov = draft.defense.overrides;
  if (!isObj(ov) || !Object.prototype.hasOwnProperty.call(ov, id)) return false;
  delete ov[id];
  return true;
}

/**
 * Give a defender a job by hand. job: 'default' | 'man' | 'zone' | 'blitz' | 'spy' | 'double'.
 * opts: { targetId (man / double), zone (zone id), lane (blitz) }. Missing choices are filled sensibly (first
 * uncovered receiver, the zone he is standing in, the nearest open rush lane). Returns true when the job was stored.
 */
export function setJob(draft, id, job, opts) {
  const p = findDefender(draft, id);
  if (!p) return false;
  const o = opts || {};
  if (job === 'default') return clearOverride(draft, id);
  const info = defenseInfo(draft);
  const cur = p.assignment || null;
  switch (job) {
    case 'man': {
      const targetId = o.targetId || (cur && (cur.type === 'man' || cur.type === 'double') ? cur.targetId : null) || suggestTarget(info, id);
      if (!targetId || !findOffense(draft, targetId)) return false;
      const a = cur && cur.type === 'man' ? clone(cur) : {
        type: 'man', technique: 'off', cushion: defaultCushion(draft, p),
        leverage: p.pos === 'CB' && ['inside', 'outside', 'head'].indexOf(draft.defense.cornerLeverage) >= 0 ? draft.defense.cornerLeverage : 'inside',
      };
      a.targetId = targetId;
      return store(draft, info, id, a);
    }
    case 'double': {
      const targetId = o.targetId || (cur && (cur.type === 'man' || cur.type === 'double') ? cur.targetId : null) || (manTargets(info.analysis)[0] || {}).id;
      if (!targetId || !findOffense(draft, targetId)) return false;
      return store(draft, info, id, { type: 'double', targetId, role: cur && cur.type === 'double' ? cur.role : 'over' });
    }
    case 'zone': {
      const eff = effectiveAssignment(cur);
      const zoneId = o.zone || (eff && (eff.type === 'zone' || eff.type === 'match') && eff.zone ? eff.zone : suggestZone(info, id));
      return setZone(draft, id, zoneId);
    }
    case 'blitz': {
      if (!o.lane && isRusher(info.defaults[id])) return clearOverride(draft, id) || isRusher(cur);
      if (!o.lane && isRusher(cur)) return true;
      const lane = o.lane && LANES.indexOf(o.lane) >= 0 ? o.lane : pickLane(info, id);
      const a = unitOf(p) === 'DL' ? { type: 'rush', lane, delay: 0, move: 'auto' } : { type: 'blitz', lane, delay: 0 };
      if (a.type === 'rush' && /^edge_/.test(lane)) a.contain = true;
      return store(draft, info, id, a);
    }
    case 'spy':
      return store(draft, info, id, { type: 'spy', targetId: qbId(draft), depth: cur && cur.type === 'spy' ? cur.depth : unitOf(p) === 'DB' ? 8 : 5 });
    default:
      return false;
  }
}

/** Put a defender in man (or a double-team) on a receiver - the "tap him on the field" action. */
export function assignTarget(draft, defId, offId, kind) {
  return setJob(draft, defId, kind === 'double' ? 'double' : 'man', { targetId: offId });
}

/** Give a defender a standard zone (its normal landmark and size) or a custom area around where he stands. */
export function setZone(draft, id, zoneId) {
  const p = findDefender(draft, id);
  if (!p) return false;
  const info = defenseInfo(draft);
  let a;
  if (zoneId === 'custom') {
    const dx = r2(clamp(Math.max((p.align ? p.align.dx : 5) + 3, 6), 2, 30));
    const dy = r2(p.align ? p.align.dy : 0);
    a = { type: 'zone', zone: 'custom', landmark: { dx, dy }, width: 10, depth: 8, bounds: { dx0: dx - 4, dx1: dx + 4, dy0: dy - 5, dy1: dy + 5 }, edited: true };
  } else {
    if (ZONE_IDS.indexOf(zoneId) < 0) return false;
    a = makeZone(zoneId, info.zctx);
  }
  if (unitOf(p) === 'DL') a.fromLine = true;
  return store(draft, info, id, a);
}

/**
 * Move / resize a defender's zone. patch: { landmarkDx (yd past the line), landmarkDy (yd left (+) of the ball),
 * width (sideline-to-sideline size), depth (front-to-back size) } - any subset. The owned rectangle moves with the
 * landmark; a deep zone keeps its front edge when its depth changes, an underneath zone keeps its centre.
 */
export function adjustZone(draft, id, patch) {
  const p = findDefender(draft, id);
  const info = p ? defenseInfo(draft) : null;
  const cur = info ? info.current[id] : null;
  if (!cur || cur.type !== 'zone' || !cur.landmark) return false;
  const o = patch || {};
  const a = clone(cur);
  const b0 = zoneBounds(a);
  const b = { dx0: b0.dx0, dx1: b0.dx1, dy0: b0.dy0, dy1: b0.dy1 };
  const maxDx = Math.max(1, FIELD.LENGTH - 0.75 - info.losX);
  const loDy = 1 - info.ballY;
  const hiDy = FIELD.WIDTH - 1 - info.ballY;
  let sx = 0;
  let sy = 0;
  if (Number.isFinite(o.landmarkDx)) sx = clamp(o.landmarkDx, 1, maxDx) - a.landmark.dx;
  if (Number.isFinite(o.landmarkDy)) sy = clamp(o.landmarkDy, loDy, hiDy) - a.landmark.dy;
  if (sx !== 0 || sy !== 0) {
    a.landmark.dx += sx; a.landmark.dy += sy;
    b.dx0 += sx; b.dx1 += sx; b.dy0 += sy; b.dy1 += sy;
    if (Array.isArray(a.poly)) for (let i = 0; i < a.poly.length; i++) { a.poly[i].dx = r2(a.poly[i].dx + sx); a.poly[i].dy = r2(a.poly[i].dy + sy); }
  }
  if (!Array.isArray(a.poly)) {
    if (Number.isFinite(o.width)) {
      const w = clamp(o.width, 3, FIELD.WIDTH);
      const c = (b.dy0 + b.dy1) / 2;
      b.dy0 = c - w / 2; b.dy1 = c + w / 2;
    }
    if (Number.isFinite(o.depth)) {
      const d = clamp(o.depth, 2, 60);
      if (isDeepJob(a) || a.zone === 'tampa_middle') b.dx1 = b.dx0 + d;
      else { const c = (b.dx0 + b.dx1) / 2; b.dx0 = c - d / 2; b.dx1 = c + d / 2; }
    }
    a.landmark.dx = clamp(a.landmark.dx, b.dx0, b.dx1);
    a.landmark.dy = clamp(a.landmark.dy, b.dy0, b.dy1);
  }
  a.landmark = { dx: r2(a.landmark.dx), dy: r2(a.landmark.dy) };
  a.bounds = { dx0: r2(b.dx0), dx1: r2(b.dx1), dy0: r2(b.dy0), dy1: r2(b.dy1) };
  a.width = r2(a.bounds.dy1 - a.bounds.dy0);
  a.depth = r2(a.bounds.dx1 - a.bounds.dx0);
  a.edited = true;
  return store(draft, info, id, a);
}

/** Put a standard zone back to its normal landmark and size. */
export function resetZoneShape(draft, id) {
  const p = findDefender(draft, id);
  const cur = p ? pendingAssignment(draft, p, null) : null;
  if (!cur || cur.type !== 'zone' || zoneFamily(cur.zone) === 'custom') return false;
  return setZone(draft, id, cur.zone);
}

/**
 * Change fields of the defender's current assignment (and store the result as his custom job).
 *   man     { technique: 'press' | 'off' | 'trail', leverage: 'inside' | 'outside' | 'head', cushion (yd), targetId }
 *   rush / blitz   { lane, delay (s), move: 'auto' | 'power' | 'finesse' }
 *   spy     { depth (yd) }       double  { role: 'over' | 'under' | 'inside' | 'outside', targetId }
 *   match   { technique: 'MOD' | 'MEG' } (quarters corner)
 */
export function patchAssignment(draft, id, patch) {
  const p = findDefender(draft, id);
  const info = p ? defenseInfo(draft) : null;
  const cur = info ? info.current[id] : null;
  if (!cur || !isObj(patch)) return false;
  const a = clone(cur);
  const o = patch;
  if (a.type === 'man') {
    if (typeof o.targetId === 'string') a.targetId = o.targetId;
    if (['inside', 'outside', 'head'].indexOf(o.leverage) >= 0) a.leverage = o.leverage;
    if (['press', 'off', 'trail'].indexOf(o.technique) >= 0) {
      if (o.technique === 'press') a.cushion = 1;
      else if (cur.technique === 'press') a.cushion = o.technique === 'trail' ? Math.min(4, defaultCushion(draft, p)) : defaultCushion(draft, p);
      a.technique = o.technique;
    }
    if (Number.isFinite(o.cushion)) {
      a.cushion = clamp(Math.round(o.cushion * 2) / 2, 1, 15);
      if (a.technique === 'press' && a.cushion > 1.5) a.technique = 'off'; // backing off the line is no longer press
    }
  } else if (a.type === 'rush' || a.type === 'blitz') {
    if (typeof o.lane === 'string' && LANES.indexOf(o.lane) >= 0) {
      a.lane = o.lane;
      if (a.type === 'rush') {
        if (/^edge_/.test(a.lane)) a.contain = true;
        else delete a.contain;
      }
    }
    if (Number.isFinite(o.delay)) a.delay = r2(clamp(o.delay, 0, 3));
    if (['auto', 'power', 'finesse'].indexOf(o.move) >= 0) a.move = o.move;
  } else if (a.type === 'spy') {
    if (Number.isFinite(o.depth)) a.depth = clamp(Math.round(o.depth * 2) / 2, 2, 15);
  } else if (a.type === 'double') {
    if (typeof o.targetId === 'string') a.targetId = o.targetId;
    if (['over', 'under', 'inside', 'outside'].indexOf(o.role) >= 0) a.role = o.role;
  } else if (a.type === 'match') {
    if (a.rule === 'q_corner' && (o.technique === 'MOD' || o.technique === 'MEG')) a.technique = o.technique;
  } else return false;
  return store(draft, info, id, a);
}

/**
 * Simulated pressure on / off for a rusher: he shows the blitz, then drops into coverage (his job in the call, or
 * the middle hook when the call has him rushing). Off turns him back into a real rusher.
 */
export function setSimPressure(draft, id, on) {
  const p = findDefender(draft, id);
  const info = p ? defenseInfo(draft) : null;
  const cur = info ? info.current[id] : null;
  if (!cur || (cur.type !== 'rush' && cur.type !== 'blitz')) return false;
  if (on) {
    const def = info.defaults[id];
    const dropTo = def && !isRusher(def) && !(def.type === 'blitz') ? clone(def) : makeZone('middle_hook', info.zctx);
    if (unitOf(p) === 'DL' && dropTo.type === 'zone') dropTo.fromLine = true;
    return store(draft, info, id, { type: 'blitz', lane: cur.lane, delay: cur.delay || 0, sim: true, dropTo });
  }
  const a = unitOf(p) === 'DL' ? { type: 'rush', lane: cur.lane, delay: cur.delay || 0, move: 'auto' } : { type: 'blitz', lane: cur.lane, delay: cur.delay || 0 };
  if (a.type === 'rush' && /^edge_/.test(a.lane)) a.contain = true;
  return store(draft, info, id, a);
}

/** Blitz builder: send a coverage player after the quarterback (nearest open lane unless one is given). */
export function addBlitzer(draft, id, lane) {
  const p = findDefender(draft, id);
  if (!p || isRusher(p.assignment)) return false;
  return setJob(draft, id, 'blitz', lane ? { lane } : null);
}

/** Blitz builder: drop a rusher off the line into a zone (default: the hook on his side). */
export function dropRusher(draft, id, zoneId) {
  const p = findDefender(draft, id);
  if (!p || !isRusher(p.assignment)) return false;
  const side = p.align && p.align.dy >= 0 ? 'L' : 'R';
  return setZone(draft, id, zoneId || `hook_${side}`);
}

/** Defenders who can be sent / dropped: { canBlitz: [{id,label,text}], canDrop: [{id,label,text}] }. */
export function pressureCandidates(info) {
  const canBlitz = [];
  const canDrop = [];
  for (let i = 0; i < info.players.length; i++) {
    const p = info.players[i];
    const a = info.current[p.id];
    const row = { id: p.id, label: p.label || p.id, text: `${p.id} - ${describeAssignment(a)}` };
    if (isRusher(a)) canDrop.push(row);
    else canBlitz.push(row);
  }
  return { canBlitz, canDrop };
}

/** "Reset defender": remove his custom job AND his hand-placed spot. Returns true when anything changed. */
export function resetDefender(draft, id) {
  let changed = clearOverride(draft, id);
  const ao = draft.defense.alignOverrides;
  if (isObj(ao) && Object.prototype.hasOwnProperty.call(ao, id)) {
    delete ao[id];
    if (Object.keys(ao).length === 0) delete draft.defense.alignOverrides;
    changed = true;
  }
  return changed;
}

/**
 * "Reset defense": remove every custom job and hand-placed spot. With opts.technique also put cushion, leverage,
 * safety depth, press, disguise, zone sizes and match thresholds back to their defaults. The call itself
 * (personnel, front, coverage) is kept.
 */
export function resetDefense(draft, opts) {
  const d = draft.defense;
  d.overrides = {};
  delete d.alignOverrides;
  if (opts && opts.technique) {
    d.cushion = TECHNIQUE_DEFAULTS.cushion;
    d.cornerLeverage = TECHNIQUE_DEFAULTS.cornerLeverage;
    d.safetyDepth = TECHNIQUE_DEFAULTS.safetyDepth;
    d.pressLevel = TECHNIQUE_DEFAULTS.pressLevel;
    d.disguiseId = null;
    delete d.zoneParams;
    delete d.matchParams;
    delete d.rushers;
    delete d.blitzers;
  }
  return true;
}

/** Is there anything "Reset defense" would undo? */
export function hasCustomWork(play) {
  const d = play.defense || {};
  return (isObj(d.overrides) && Object.keys(d.overrides).length > 0) || (isObj(d.alignOverrides) && Object.keys(d.alignOverrides).length > 0);
}

/** Set one zone-family parameter for the whole defense (defense.zoneParams). A default value removes the entry. */
export function setZoneParam(draft, family, key, value) {
  const def = ZONE_PARAM_DEFS[family];
  if (!def || ['depth', 'width', 'span', 'floor', 'inset'].indexOf(key) < 0 || !Number.isFinite(value)) return false;
  const d = draft.defense;
  const zp = isObj(d.zoneParams) ? d.zoneParams : {};
  const fam = isObj(zp[family]) ? zp[family] : {};
  if (def[key] === value) delete fam[key];
  else fam[key] = value;
  if (Object.keys(fam).length === 0) delete zp[family];
  else zp[family] = fam;
  if (Object.keys(zp).length === 0) delete d.zoneParams;
  else d.zoneParams = zp;
  return true;
}

/** Set a pattern-match threshold (defense.matchParams): carryDepth | underDepth | carryTo | commDelay | cornerTechnique. */
export function setMatchParam(draft, key, value) {
  const d = draft.defense;
  const mp = isObj(d.matchParams) ? d.matchParams : {};
  if (key === 'cornerTechnique') {
    if (value === 'MEG') mp.cornerTechnique = 'MEG';
    else delete mp.cornerTechnique;
  } else {
    let spec = null;
    for (let i = 0; i < MATCH_PARAM_DEFS.length; i++) if (MATCH_PARAM_DEFS[i].key === key) spec = MATCH_PARAM_DEFS[i];
    if (!spec || !Number.isFinite(value)) return false;
    const v = clamp(value, spec.min, spec.max);
    if (v === spec.def) delete mp[key];
    else mp[key] = v;
  }
  if (Object.keys(mp).length === 0) delete d.matchParams;
  else d.matchParams = mp;
  return true;
}

function refreshOne(a, info, unit) {
  if (!a || a.type !== 'zone' || a.edited || zoneFamily(a.zone) === 'custom' || ZONE_IDS.indexOf(a.zone) < 0) return null;
  const g = makeZone(a.zone, info.zctx);
  if (a.fromLine || unit === 'DL') g.fromLine = true;
  return sameAssignment(g, a) ? null : g;
}

/**
 * Standard zones stored in overrides carry their geometry (normalizePlay needs complete assignments). When the ball
 * spot, the zone sizes or the receivers' splits change, a zone the user has NOT reshaped must follow, exactly as a
 * zone of the coverage call does. Returns the ids whose stored zone is out of date (frozen plays are fine).
 */
export function staleZoneOverrides(play) {
  const ov = play.defense && play.defense.overrides;
  if (!isObj(ov)) return [];
  const ids = Object.keys(ov).filter((id) => {
    const a = ov[id];
    return !!a && ((a.type === 'zone' && !a.edited && a.zone !== 'custom') || (a.type === 'blitz' && a.sim && a.dropTo && a.dropTo.type === 'zone' && !a.dropTo.edited && a.dropTo.zone !== 'custom'));
  });
  if (ids.length === 0) return [];
  const info = defenseInfo(play);
  return ids.filter((id) => {
    const p = findDefender(play, id);
    const a = ov[id];
    return !!refreshOne(a.type === 'zone' ? a : a.dropTo, info, p ? unitOf(p) : null);
  });
}

/** Draft mutator for staleZoneOverrides: re-derive those zones. Returns true when anything changed. */
export function refreshZoneOverrides(draft) {
  const ov = draft.defense && draft.defense.overrides;
  if (!isObj(ov)) return false;
  const info = defenseInfo(draft);
  let changed = false;
  for (const id of Object.keys(ov)) {
    const a = ov[id];
    const p = findDefender(draft, id);
    if (!a) continue;
    const g = refreshOne(a.type === 'zone' ? a : a.type === 'blitz' && a.sim ? a.dropTo : null, info, p ? unitOf(p) : null);
    if (!g) continue;
    if (a.type === 'zone') ov[id] = g;
    else a.dropTo = g;
    changed = true;
  }
  return changed;
}

/** One line for the selected defender: what he does, and whether that is the call or custom. */
export function defenderSummary(info, id) {
  const p = findDefender(info.play, id);
  if (!p) return null;
  const custom = Object.prototype.hasOwnProperty.call(info.overrides, id);
  return {
    id, label: p.label || id, name: p.name || id, pos: p.pos, unit: unitOf(p),
    custom, handPlaced: Object.prototype.hasOwnProperty.call(info.alignOverrides, id),
    job: custom ? jobOf(p.assignment) : 'default',
    type: p.assignment ? p.assignment.type : null,
    now: describeAssignment(p.assignment),
    call: describeAssignment(info.defaults[id]),
    zoneSide: p.assignment && p.assignment.zone ? zoneSide(p.assignment.zone) : null,
  };
}
