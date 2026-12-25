// GRIDIRON LAB - Player attributes: pure edit helpers and read-outs (no DOM, deterministic, unit-tested in
// tests/ui-players/). Every edit function mutates a DRAFT PlayConfig (the private clone actions.updatePlay hands to
// its mutator) and returns true when something changed. Nothing here touches the simulation: the engine reads
// player.attrs / player.body / player.archetype from the PlayConfig the next time the play is run.

import {
  ATTR_DEFS, ATTR_KEYS, ARCHETYPE_BY_ID, BODY_LIMITS, archetypesForPos, clampAttr, defaultArchetypeFor, derive,
  derivedSpec, getArchetype, makeAttrs, makeBody,
} from '../../../core/attributes.js';
import { resolveParams } from '../../../core/params.js';
import { ROSTER_BOOK } from '../../../offense/personnel.js';
import { getPackage } from '../../../defense/personnel.js';

const YDS_TO_MPH = 3600 / 1760; // 1 yd/s = 2.045 mph
const HALF_PI = Math.PI / 2;

const ATTR_BY_KEY = (() => {
  const m = {};
  for (let i = 0; i < ATTR_DEFS.length; i++) m[ATTR_DEFS[i].key] = ATTR_DEFS[i];
  return m;
})();

/** Attribute definition { key, label, group, doc, usedIn } or undefined. */
export function attrDef(key) {
  return Object.prototype.hasOwnProperty.call(ATTR_BY_KEY, key) ? ATTR_BY_KEY[key] : undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Which attributes matter for which position
// ---------------------------------------------------------------------------------------------------------------

/** Position family used for relevance, group edits and match-up cards. */
export const POSITION_FAMILY = Object.freeze({
  QB: 'QB', RB: 'RB', FB: 'RB', WR: 'WR', TE: 'TE', OL: 'OL',
  DE: 'DL', DT: 'DL', OLB: 'LB', ILB: 'LB', CB: 'DB', NB: 'DB', S: 'DB',
});

export function familyOf(pos) {
  return Object.prototype.hasOwnProperty.call(POSITION_FAMILY, pos) ? POSITION_FAMILY[pos] : 'WR';
}

// Engine attribute groups (attributes.js ATTR_GROUPS) shown for each family, plus single keys from other groups that
// a formula of that family really reads (a defender's ball skills use Catching, a QB or receiver uses nothing else).
const FAMILY_GROUPS = Object.freeze({
  QB: ['Physical', 'Quarterback', 'Mental'],
  WR: ['Physical', 'Receiving', 'Blocking', 'Mental'],
  TE: ['Physical', 'Receiving', 'Blocking', 'Mental'],
  RB: ['Physical', 'Receiving', 'Blocking', 'Mental'],
  OL: ['Physical', 'Blocking', 'Mental'],
  DL: ['Physical', 'Pass Rush', 'Tackling', 'Mental'],
  LB: ['Physical', 'Coverage', 'Pass Rush', 'Tackling', 'Mental'],
  DB: ['Physical', 'Coverage', 'Tackling', 'Mental'],
});
const FAMILY_EXTRA = Object.freeze({ LB: ['cth'], DB: ['cth', 'pur'], DL: [], QB: [], WR: [], TE: [], RB: [], OL: [] });

/** The three headings the editor uses. Athletic = engine group Physical, Mental = Mental, Technique = the rest. */
export const SECTION_IDS = Object.freeze(['athletic', 'technique', 'mental']);
export const SECTION_TITLES = Object.freeze({ athletic: 'Athletic', technique: 'Technique', mental: 'Mental' });

export function sectionOfGroup(group) {
  return group === 'Physical' ? 'athletic' : group === 'Mental' ? 'mental' : 'technique';
}

/** Attribute keys the position's own formulas use (in ATTR_KEYS order). */
export function relevantKeys(pos) {
  const fam = familyOf(pos);
  const groups = FAMILY_GROUPS[fam];
  const extra = FAMILY_EXTRA[fam];
  const out = [];
  for (let i = 0; i < ATTR_DEFS.length; i++) {
    const a = ATTR_DEFS[i];
    if (groups.indexOf(a.group) >= 0 || extra.indexOf(a.key) >= 0) out.push(a.key);
  }
  return out;
}

/**
 * Editor layout for a position: [{ id: 'athletic' | 'technique' | 'mental', title, groups: [{ group, keys: [attr] }] }].
 * showAll adds the off-position attributes (still live in the engine - e.g. a receiver's tackling after an
 * interception) under Technique.
 */
export function attrSections(pos, showAll) {
  const rel = relevantKeys(pos);
  const sections = SECTION_IDS.map((id) => ({ id, title: SECTION_TITLES[id], groups: [] }));
  const byId = { athletic: sections[0], technique: sections[1], mental: sections[2] };
  for (let i = 0; i < ATTR_DEFS.length; i++) {
    const a = ATTR_DEFS[i];
    if (!showAll && rel.indexOf(a.key) < 0) continue;
    const sec = byId[sectionOfGroup(a.group)];
    let g = null;
    for (let j = 0; j < sec.groups.length; j++) if (sec.groups[j].group === a.group) g = sec.groups[j];
    if (!g) {
      g = { group: a.group, keys: [] };
      sec.groups.push(g);
    }
    g.keys.push(a.key);
  }
  return sections;
}

// ---------------------------------------------------------------------------------------------------------------
// Finding players
// ---------------------------------------------------------------------------------------------------------------

/** { team: 'O' | 'D', player } or null. */
export function findInPlay(play, id) {
  if (!play || id === null || id === undefined) return null;
  const off = play.offense && Array.isArray(play.offense.players) ? play.offense.players : [];
  for (let i = 0; i < off.length; i++) if (off[i].id === id) return { team: 'O', player: off[i] };
  const def = play.defense && Array.isArray(play.defense.players) ? play.defense.players : [];
  for (let i = 0; i < def.length; i++) if (def[i].id === id) return { team: 'D', player: def[i] };
  return null;
}

/** All players, offense first: [{ team, player }]. */
export function allPlayers(play) {
  const out = [];
  const off = play && play.offense && Array.isArray(play.offense.players) ? play.offense.players : [];
  const def = play && play.defense && Array.isArray(play.defense.players) ? play.defense.players : [];
  for (let i = 0; i < off.length; i++) out.push({ team: 'O', player: off[i] });
  for (let i = 0; i < def.length; i++) out.push({ team: 'D', player: def[i] });
  return out;
}

/** Groups offered for multi-edit, in display order. */
export const GROUPS = Object.freeze([
  { id: 'O', label: 'Offense', doc: 'All 11 offensive players' },
  { id: 'D', label: 'Defense', doc: 'All 11 defenders' },
  { id: 'QB', label: 'QB', doc: 'Quarterback' },
  { id: 'WR', label: 'WR', doc: 'Wide receivers' },
  { id: 'TE', label: 'TE', doc: 'Tight ends' },
  { id: 'RB', label: 'RB', doc: 'Running backs and fullbacks' },
  { id: 'OL', label: 'OL', doc: 'Offensive line' },
  { id: 'DL', label: 'DL', doc: 'Defensive line (ends and tackles)' },
  { id: 'LB', label: 'LB', doc: 'Linebackers' },
  { id: 'DB', label: 'DB', doc: 'Corners, nickel and safeties' },
]);

/** Player ids of a group: 'O' / 'D' (a whole side), 'ALL', or a position family ('WR', 'DL', ...). */
export function groupIds(play, groupId) {
  const list = allPlayers(play);
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    if (groupId === 'ALL' || groupId === it.team || familyOf(it.player.pos) === groupId) out.push(it.player.id);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------------------------------------------

/**
 * The archetype this roster slot ships with: the offense's roster book entry, the defensive package slot, or the
 * position default. This is what "Reset to default" restores.
 */
export function defaultArchetypeOf(play, id) {
  const hit = findInPlay(play, id);
  if (!hit) return null;
  const p = hit.player;
  if (hit.team === 'O') {
    const bio = Object.prototype.hasOwnProperty.call(ROSTER_BOOK, id) ? ROSTER_BOOK[id] : null;
    if (bio && bio.pos === p.pos && getArchetype(bio.archetype)) return bio.archetype;
  } else {
    let pkg = null;
    try {
      pkg = getPackage(play.defense.personnel);
    } catch (err) {
      pkg = null;
    }
    const slots = pkg && pkg.slots ? pkg.slots : [];
    for (let i = 0; i < slots.length; i++) {
      if (slots[i].id === id && slots[i].pos === p.pos && getArchetype(slots[i].archetype)) return slots[i].archetype;
    }
  }
  return defaultArchetypeFor(p.pos, id);
}

function sameAttrs(a, b) {
  for (let i = 0; i < ATTR_KEYS.length; i++) if (a[ATTR_KEYS[i]] !== b[ATTR_KEYS[i]]) return false;
  return true;
}

function sameBody(a, b) {
  return a.heightIn === b.heightIn && a.weightLb === b.weightLb && a.armIn === b.armIn;
}

/** True when the player's archetype, ratings or body differ from his roster default. */
export function isModified(play, id) {
  const hit = findInPlay(play, id);
  if (!hit) return false;
  const arch = defaultArchetypeOf(play, id);
  const p = hit.player;
  return p.archetype !== arch || !sameAttrs(p.attrs, makeAttrs(arch)) || !sameBody(p.body, makeBody(arch));
}

/** Number of attribute keys that differ from the player's CURRENT archetype (body counted as one each). */
export function tweakCount(player) {
  const base = makeAttrs(player.archetype);
  const body = makeBody(player.archetype);
  let n = 0;
  for (let i = 0; i < ATTR_KEYS.length; i++) if (player.attrs[ATTR_KEYS[i]] !== base[ATTR_KEYS[i]]) n++;
  if (player.body.heightIn !== body.heightIn) n++;
  if (player.body.weightLb !== body.weightLb) n++;
  if (player.body.armIn !== body.armIn) n++;
  return n;
}

// ---------------------------------------------------------------------------------------------------------------
// Edits (mutate a draft play)
// ---------------------------------------------------------------------------------------------------------------

function rating(v) {
  return Math.round(clampAttr(Number(v)));
}

/** Set one 0-99 rating. */
export function setAttr(draft, id, key, value) {
  const hit = findInPlay(draft, id);
  if (!hit || ATTR_KEYS.indexOf(key) < 0 || !Number.isFinite(Number(value))) return false;
  const v = rating(value);
  if (hit.player.attrs[key] === v) return false;
  hit.player.attrs[key] = v;
  return true;
}

/** Set one rating to the same value for several players. */
export function setAttrMany(draft, ids, key, value) {
  let changed = false;
  for (let i = 0; i < ids.length; i++) if (setAttr(draft, ids[i], key, value)) changed = true;
  return changed;
}

/** Add `delta` to one rating for several players (each clamped to 0..99). */
export function shiftAttr(draft, ids, key, delta) {
  if (ATTR_KEYS.indexOf(key) < 0 || !Number.isFinite(Number(delta))) return false;
  let changed = false;
  for (let i = 0; i < ids.length; i++) {
    const hit = findInPlay(draft, ids[i]);
    if (hit && setAttr(draft, ids[i], key, hit.player.attrs[key] + Number(delta))) changed = true;
  }
  return changed;
}

export const BODY_KEYS = Object.freeze(['heightIn', 'weightLb', 'armIn']);
export const BODY_LABELS = Object.freeze({ heightIn: 'Height', weightLb: 'Weight', armIn: 'Arm length' });
export const BODY_UNITS = Object.freeze({ heightIn: 'in', weightLb: 'lb', armIn: 'in' });
export const BODY_STEPS = Object.freeze({ heightIn: 1, weightLb: 1, armIn: 0.5 });

/** Set height (in), weight (lb) or arm length (in), clamped to the engine's BODY_LIMITS. */
export function setBody(draft, id, key, value) {
  const hit = findInPlay(draft, id);
  if (!hit || BODY_KEYS.indexOf(key) < 0 || !Number.isFinite(Number(value))) return false;
  const lim = BODY_LIMITS[key];
  let v = Number(value);
  v = v < lim.min ? lim.min : v > lim.max ? lim.max : v;
  v = Math.round(v / BODY_STEPS[key]) * BODY_STEPS[key];
  if (hit.player.body[key] === v) return false;
  hit.player.body[key] = v;
  return true;
}

/** Archetypes that fit a player's position: [{ id, label, doc }]. */
export function archetypeOptions(pos) {
  return archetypesForPos(pos === 'FB' ? 'FB' : pos).concat(pos === 'FB' ? archetypesForPos('RB') : pos === 'RB' ? archetypesForPos('FB') : [])
    .map((a) => ({ id: a.id, label: a.label, doc: a.doc }));
}

/**
 * Replace a player's ratings (and, unless opts.body === false, his height / weight / arm length) with an engine
 * archetype's bundle. Only archetypes of the player's own position family are accepted.
 */
export function applyArchetype(draft, id, archetypeId, opts) {
  const hit = findInPlay(draft, id);
  const a = getArchetype(archetypeId);
  if (!hit || !a) return false;
  const p = hit.player;
  if (familyOf(a.pos) !== familyOf(p.pos)) return false;
  const attrs = makeAttrs(a.id);
  const body = opts && opts.body === false ? p.body : makeBody(a.id);
  if (p.archetype === a.id && sameAttrs(p.attrs, attrs) && sameBody(p.body, body)) return false;
  p.archetype = a.id;
  p.attrs = attrs;
  p.body = { heightIn: body.heightIn, weightLb: body.weightLb, armIn: body.armIn };
  return true;
}

/**
 * Overall tiers. A tier keeps the SHAPE of the player's archetype and moves the ratings his position uses by a fixed
 * number of points: the shipped archetypes are the engine's calibration baseline, i.e. solid starters.
 */
export const TIERS = Object.freeze([
  Object.freeze({ id: 'elite', label: 'Elite', delta: 5, doc: 'Archetype ratings +5 on everything his position uses (max 99).' }),
  Object.freeze({ id: 'starter', label: 'Starter', delta: 0, doc: 'The archetype exactly as shipped: the baseline the engine is calibrated on.' }),
  Object.freeze({ id: 'backup', label: 'Backup', delta: -10, doc: 'Archetype ratings -10 on everything his position uses.' }),
]);

export function getTier(tierId) {
  for (let i = 0; i < TIERS.length; i++) if (TIERS[i].id === tierId) return TIERS[i];
  return null;
}

/** Ratings of `archetypeId` at a tier for a position (fresh object with every key). */
export function tierAttrs(archetypeId, tierId, pos) {
  const tier = getTier(tierId);
  const attrs = makeAttrs(archetypeId);
  if (!tier || tier.delta === 0) return attrs;
  const rel = relevantKeys(pos);
  for (let i = 0; i < rel.length; i++) attrs[rel[i]] = rating(attrs[rel[i]] + tier.delta);
  return attrs;
}

/** Which tier a player's ratings currently match exactly, or null (hand-tuned). */
export function tierOf(player) {
  for (let i = 0; i < TIERS.length; i++) {
    if (sameAttrs(player.attrs, tierAttrs(player.archetype, TIERS[i].id, player.pos))) return TIERS[i].id;
  }
  return null;
}

/** Set several players to a tier of their own current archetype (hand tweaks to ratings are replaced; body kept). */
export function applyTier(draft, ids, tierId) {
  if (!getTier(tierId)) return false;
  let changed = false;
  for (let i = 0; i < ids.length; i++) {
    const hit = findInPlay(draft, ids[i]);
    if (!hit) continue;
    const p = hit.player;
    if (!getArchetype(p.archetype)) p.archetype = defaultArchetypeOf(draft, p.id);
    const next = tierAttrs(p.archetype, tierId, p.pos);
    if (!sameAttrs(p.attrs, next)) {
      p.attrs = next;
      changed = true;
    }
  }
  return changed;
}

/** Restore one player's roster-default archetype, ratings and body. */
export function resetPlayer(draft, id) {
  const hit = findInPlay(draft, id);
  if (!hit) return false;
  if (!isModified(draft, id)) return false;
  const arch = defaultArchetypeOf(draft, id);
  hit.player.archetype = arch;
  hit.player.attrs = makeAttrs(arch);
  hit.player.body = makeBody(arch);
  return true;
}

export function resetPlayers(draft, ids) {
  let changed = false;
  for (let i = 0; i < ids.length; i++) if (resetPlayer(draft, ids[i])) changed = true;
  return changed;
}

// ---------------------------------------------------------------------------------------------------------------
// Custom profiles (a saved bundle of ratings + body the owner can re-apply to a player of the same position family)
// ---------------------------------------------------------------------------------------------------------------

export const PROFILE_STORAGE_KEY = 'players/profiles';
export const PROFILE_LIMIT = 60;

/** Snapshot a player as a profile { id, name, family, pos, archetype, attrs, body }. */
export function makeProfile(player, name) {
  const clean = String(name === undefined || name === null ? '' : name).replace(/\s+/g, ' ').trim().slice(0, 40);
  const label = clean || `${player.name || player.id} custom`;
  return {
    id: `custom:${label.toLowerCase()}`,
    name: label,
    family: familyOf(player.pos),
    pos: player.pos,
    archetype: player.archetype,
    attrs: makeAttrs(player.archetype, player.attrs),
    body: makeBody(player.archetype, player.body),
  };
}

/** Validate untrusted stored profiles: drops anything malformed, clamps every number, completes missing keys. */
export function sanitizeProfiles(value) {
  const out = [];
  const seen = {};
  if (!Array.isArray(value)) return out;
  for (let i = 0; i < value.length && out.length < PROFILE_LIMIT; i++) {
    const v = value[i];
    if (!v || typeof v !== 'object' || typeof v.name !== 'string' || !v.name.trim()) continue;
    if (!v.attrs || typeof v.attrs !== 'object') continue;
    const pos = typeof v.pos === 'string' && Object.prototype.hasOwnProperty.call(POSITION_FAMILY, v.pos) ? v.pos : null;
    if (!pos) continue;
    const arch = getArchetype(v.archetype) ? v.archetype : defaultArchetypeFor(pos);
    const name = v.name.replace(/\s+/g, ' ').trim().slice(0, 40);
    const id = `custom:${name.toLowerCase()}`;
    if (seen[id]) continue;
    seen[id] = true;
    const numeric = {};
    for (let k = 0; k < ATTR_KEYS.length; k++) {
      const n = v.attrs[ATTR_KEYS[k]];
      if (typeof n === 'number' && Number.isFinite(n)) numeric[ATTR_KEYS[k]] = Math.round(n);
    }
    out.push({ id, name, family: familyOf(pos), pos, archetype: arch, attrs: makeAttrs(arch, numeric), body: makeBody(arch, v.body && typeof v.body === 'object' ? v.body : undefined) });
  }
  return out;
}

/** Add or replace (same name) a profile; returns a new list. */
export function upsertProfile(list, profile) {
  const out = sanitizeProfiles(list).filter((p) => p.id !== profile.id);
  out.push(profile);
  return sanitizeProfiles(out);
}

export function removeProfile(list, profileId) {
  return sanitizeProfiles(list).filter((p) => p.id !== profileId);
}

/** Apply a saved profile to a player of the same position family. */
export function applyProfile(draft, id, profile) {
  const hit = findInPlay(draft, id);
  if (!hit || !profile || familyOf(hit.player.pos) !== profile.family) return false;
  const p = hit.player;
  const arch = getArchetype(profile.archetype) && familyOf(ARCHETYPE_BY_ID[profile.archetype].pos) === profile.family ? profile.archetype : p.archetype;
  const attrs = makeAttrs(arch, profile.attrs);
  const body = makeBody(arch, profile.body);
  if (p.archetype === arch && sameAttrs(p.attrs, attrs) && sameBody(p.body, body)) return false;
  p.archetype = arch;
  p.attrs = attrs;
  p.body = body;
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// Derived read-outs ("what this changes")
// ---------------------------------------------------------------------------------------------------------------

/**
 * The numbers the engine will derive for this player in this play BEFORE per-play variance: the play's Coaching-Lab
 * params and its situation fatigue are applied exactly as world creation applies them.
 */
export function derivedFor(play, player) {
  const fatigue = play && play.situation && Number.isFinite(play.situation.fatigue) ? play.situation.fatigue : 0;
  return derive({ attrs: player.attrs, body: player.body }, resolveParams(play ? play.params : undefined), { fatigue });
}

function fx(v, d) {
  return Number(v).toFixed(d);
}

const F = {
  speed: (v) => `${fx(v, 2)} yd/s (${fx(v * YDS_TO_MPH, 1)} mph)`,
  ballSpeed: (v) => `${fx(v, 1)} yd/s (${fx(v * YDS_TO_MPH, 0)} mph)`,
  accel: (v) => `${fx(v, 2)} yd/s\u00b2`,
  ms: (v) => `${Math.round(v * 1000)} ms`,
  sec: (v) => `${fx(v, 2)} s`,
  pct: (v) => `${Math.round(v * 100)}%`,
  pct1: (v) => `${fx(v * 100, 1)}%`,
  skill: (v) => fx(v * 100, 0),
  yd: (v) => `${fx(v, 2)} yd`,
  inches: (v) => `${fx(v, 1)} in`,
  mul: (v) => `\u00d7${fx(v, 2)}`,
  rad: (v) => `${fx(v * 180 / Math.PI, 0)}\u00b0/s`,
  rate: (v) => `${fx(v, 2)}/s`,
  lb: (v) => `${Math.round(v)} lb`,
};

function m(key, label, fmt, better, get, scale) {
  return Object.freeze({ key, label, fmt, better, get: get || ((d) => d[key]), scale: scale || 1 });
}

/**
 * Read-out metrics: { key, label, fmt(value) -> text, better: 1 (higher is better) | -1 (lower is better) | 0,
 * get(d) -> number }. Keys are derive() field names unless they start with 'cut' / 'sprint' (computed from d).
 */
const METRIC_LIST = [
  m('maxSpeed', 'Top speed', F.speed, 1),
  m('accel', 'Acceleration', F.accel, 1),
  m('sprint10', 'First 10 yd', F.sec, -1, (d) => timeToCover(d, 10)),
  m('sprint40', '40-yd sprint', F.sec, -1, (d) => timeToCover(d, 40)),
  m('decel', 'Braking', F.accel, 1),
  m('lateralAccel', 'Turning grip', F.accel, 1),
  m('maxTurnRate', 'Pivot rate', F.rad, 1),
  m('backpedalSpeedFrac', 'Backpedal speed', F.pct, 1),
  m('shuffleSpeedFrac', 'Shuffle speed', F.pct, 1),
  m('plantTime', 'Plant time (90\u00b0 cut)', F.ms, -1),
  m('cut90', 'Speed kept, 90\u00b0 cut', F.pct, 1, (d) => d.cutSpeedRetention(HALF_PI)),
  m('cut90short', 'Speed kept, short break', F.pct, 1, (d) => d.cutSpeedRetention(HALF_PI, 'short')),
  m('cut90medium', 'Speed kept, medium break', F.pct, 1, (d) => d.cutSpeedRetention(HALF_PI, 'medium')),
  m('cut90deep', 'Speed kept, deep break', F.pct, 1, (d) => d.cutSpeedRetention(HALF_PI, 'deep')),
  m('vertical', 'Vertical leap', F.inches, 1),
  m('jumpReach', 'Jump reach', F.yd, 1),
  m('staminaSusceptibility', 'Fatigue effect', F.mul, -1),
  m('fatigueRate', 'Fatigue per sprint second', F.pct1, -1),
  m('reactionTime', 'Reaction time', F.ms, -1),
  m('recognitionTime', 'Play diagnosis', F.ms, -1),
  m('consistencySigma', 'Play-to-play swing', F.pct1, -1),
  m('falseStepProb', 'False-step chance', F.pct, -1),
  m('commErrorProb', 'Blown hand-off chance', F.pct, -1),
  m('optionReadSkill', 'Read quality', F.skill, 1),
  m('releaseVsPress', 'Release vs press', F.skill, 1),
  m('hands', 'Hands', F.skill, 1),
  m('catchRadius', 'Catch radius', F.yd, 1),
  m('trafficCatch', 'Catch through contact', F.skill, 1),
  m('contestedCatch', 'Contested catch', F.skill, 1),
  m('throwVelMax', 'Max ball speed', F.ballSpeed, 1),
  m('releaseTime', 'Release time', F.ms, -1),
  m('readTime', 'Time per read', F.ms, -1),
  m('accSigmaShort', 'Aim error at 10 yd', F.yd, -1),
  m('accSigmaMedium', 'Aim error at 20 yd', F.yd, -1),
  m('accSigmaDeep', 'Aim error at 40 yd', F.yd, -1),
  m('pressurePenalty', 'Aim error added under full pressure', F.pct, -1),
  m('anticipationLead', 'Throws before the break by', F.ms, 1),
  m('pocketSense', 'Pocket feel', F.skill, 1),
  m('manSkill', 'Man technique', F.skill, 1),
  m('zoneSkill', 'Zone technique', F.skill, 1),
  m('pressSkill', 'Jam strength', F.skill, 1),
  m('recoveryBurst', 'Recovery burst', F.mul, 1),
  m('ballSkill', 'Ball skills', F.skill, 1),
  m('routeRecogTime', 'Route-break recognition', F.ms, -1),
  m('passBlockPower', 'Pass-block strength', F.skill, 1),
  m('runBlockPower', 'Sustain block', F.skill, 1),
  m('anchor', 'Anchor', F.skill, 1),
  m('mirrorSkill', 'Mirror (feet)', F.skill, 1),
  m('pickupAwareness', 'Blitz pickup', F.skill, 1),
  m('push', 'Push', F.skill, 1),
  m('powerRush', 'Power rush', F.skill, 1),
  m('finesseRush', 'Finesse rush', F.skill, 1),
  m('shedRate', 'Shed rate', F.rate, 1),
  m('pursuitAngleSkill', 'Pursuit angle', F.skill, 1),
  m('tackleSkill', 'Tackle', F.skill, 1),
  m('openFieldTackle', 'Open-field tackle', F.skill, 1),
  m('hitPower', 'Hit power', F.skill, 1),
  m('tackleRange', 'Tackle range', F.yd, 1),
  m('breakTackle', 'Break tackle', F.skill, 1),
  m('elusiveness', 'Elusiveness', F.skill, 1),
  m('reach', 'Reach', F.yd, 1),
  m('mass', 'Weight', F.lb, 0),
  m('bodyRadius', 'Body radius', F.yd, 0),
];

const METRIC_BY_KEY = (() => {
  const o = {};
  for (let i = 0; i < METRIC_LIST.length; i++) o[METRIC_LIST[i].key] = METRIC_LIST[i];
  return o;
})();

export const METRICS = Object.freeze(METRIC_LIST);

export function metric(key) {
  return Object.prototype.hasOwnProperty.call(METRIC_BY_KEY, key) ? METRIC_BY_KEY[key] : undefined;
}

/**
 * Seconds to cover `yards` from a standing start in a straight line, integrating the engine's own acceleration law
 * a(v) = accel * (1 - (v / maxSpeed)^accelCurveExp) at the simulation step (1/60 s). A read-out only.
 */
export function timeToCover(d, yards) {
  const dt = 1 / 60;
  let v = 0;
  let x = 0;
  let t = 0;
  while (x < yards && t < 30) {
    v += d.accelAtSpeed(v) * dt;
    if (v > d.maxSpeed) v = d.maxSpeed;
    x += v * dt;
    t += dt;
  }
  return t;
}

// Which read-outs each attribute's "what this changes" line shows, most telling first. Every key listed for an
// attribute is a number whose formula really contains that attribute (checked by tests/ui-players).
const EFFECTS = Object.freeze({
  spd: ['maxSpeed', 'sprint40'],
  acc: ['accel', 'sprint10', 'vertical'],
  agi: ['lateralAccel', 'decel', 'backpedalSpeedFrac', 'elusiveness'],
  str: ['push', 'breakTackle', 'anchor'],
  cod: ['cut90', 'plantTime'],
  sta: ['staminaSusceptibility', 'fatigueRate'],
  awr: ['consistencySigma', 'commErrorProb', 'optionReadSkill'],
  prc: ['recognitionTime', 'falseStepProb'],
  rea: ['reactionTime'],
  dis: ['falseStepProb', 'consistencySigma'],
  rel: ['releaseVsPress'],
  srr: ['cut90short'],
  mrr: ['cut90medium'],
  drr: ['cut90deep'],
  cth: ['hands', 'catchRadius'],
  cit: ['trafficCatch'],
  ctc: ['contestedCatch'],
  thp: ['throwVelMax', 'releaseTime'],
  sac: ['accSigmaShort'],
  mac: ['accSigmaMedium'],
  dac: ['accSigmaDeep'],
  ant: ['anticipationLead'],
  pro: ['readTime', 'releaseTime'],
  pka: ['pocketSense'],
  tup: ['pressurePenalty'],
  mcv: ['manSkill', 'backpedalSpeedFrac'],
  zcv: ['zoneSkill'],
  prs: ['pressSkill'],
  rcv: ['recoveryBurst'],
  bsk: ['ballSkill'],
  rrc: ['routeRecogTime'],
  pbk: ['passBlockPower', 'mirrorSkill'],
  rbk: ['runBlockPower'],
  anc: ['anchor'],
  ftw: ['mirrorSkill', 'shuffleSpeedFrac'],
  bwr: ['pickupAwareness'],
  bsh: ['shedRate'],
  pmv: ['powerRush'],
  fmv: ['finesseRush'],
  pur: ['pursuitAngleSkill'],
  tak: ['tackleSkill', 'tackleRange'],
  hit: ['hitPower'],
  oft: ['openFieldTackle', 'tackleRange'],
});

/** Read-out keys shown for one attribute. */
export function effectKeys(attrKey) {
  return Object.prototype.hasOwnProperty.call(EFFECTS, attrKey) ? EFFECTS[attrKey] : [];
}

function deltaText(mt, now, base) {
  const a = mt.fmt(now);
  const b = mt.fmt(base);
  if (a === b) return '';
  return ` (was ${b})`;
}

/**
 * Effect entries for one attribute: [{ key, label, value, text, baseText, changed, tone }] comparing the player's
 * current derived numbers `d` with a baseline `dBase` (his roster default). tone: 'good' | 'bad' | 'neutral'.
 */
export function effects(attrKey, d, dBase) {
  const keys = effectKeys(attrKey);
  const out = [];
  for (let i = 0; i < keys.length; i++) {
    const mt = METRIC_BY_KEY[keys[i]];
    if (!mt) continue;
    const value = mt.get(d);
    const base = dBase ? mt.get(dBase) : value;
    const text = mt.fmt(value);
    const baseText = mt.fmt(base);
    const changed = text !== baseText;
    const dir = value > base ? 1 : value < base ? -1 : 0;
    out.push({ key: mt.key, label: mt.label, value, text, baseText, changed, tone: !changed || mt.better === 0 ? 'neutral' : dir * mt.better > 0 ? 'good' : 'bad' });
  }
  return out;
}

/** One plain-English line for an attribute: "Top speed 10.21 yd/s (20.9 mph) (was 9.80 yd/s (20.0 mph)) · 40-yd sprint 4.61 s". */
export function effectLine(attrKey, d, dBase) {
  const keys = effectKeys(attrKey);
  const parts = [];
  for (let i = 0; i < keys.length; i++) {
    const mt = METRIC_BY_KEY[keys[i]];
    if (!mt) continue;
    const now = mt.get(d);
    parts.push(`${mt.label} ${mt.fmt(now)}${dBase ? deltaText(mt, now, mt.get(dBase)) : ''}`);
  }
  return parts.join(' \u00b7 ');
}

// The headline numbers shown on top of the editor, per position family.
const SUMMARY = Object.freeze({
  QB: ['throwVelMax', 'releaseTime', 'readTime', 'accSigmaShort', 'accSigmaMedium', 'accSigmaDeep', 'maxSpeed', 'reactionTime'],
  WR: ['maxSpeed', 'accel', 'sprint40', 'reactionTime', 'cut90short', 'cut90medium', 'cut90deep', 'catchRadius'],
  TE: ['maxSpeed', 'accel', 'sprint40', 'reactionTime', 'cut90short', 'cut90medium', 'catchRadius', 'passBlockPower'],
  RB: ['maxSpeed', 'accel', 'sprint10', 'reactionTime', 'cut90short', 'catchRadius', 'breakTackle', 'pickupAwareness'],
  OL: ['passBlockPower', 'anchor', 'mirrorSkill', 'pickupAwareness', 'shuffleSpeedFrac', 'reactionTime', 'maxSpeed', 'mass'],
  DL: ['powerRush', 'finesseRush', 'shedRate', 'accel', 'sprint10', 'reactionTime', 'tackleRange', 'mass'],
  LB: ['maxSpeed', 'accel', 'reactionTime', 'recognitionTime', 'zoneSkill', 'manSkill', 'tackleSkill', 'tackleRange'],
  DB: ['maxSpeed', 'accel', 'sprint40', 'reactionTime', 'routeRecogTime', 'cut90', 'recoveryBurst', 'reach'],
});

/** Headline derived values for a position: [{ key, label, text, baseText, changed, tone }]. */
export function summaryStats(pos, d, dBase) {
  const keys = SUMMARY[familyOf(pos)];
  const out = [];
  for (let i = 0; i < keys.length; i++) {
    const mt = METRIC_BY_KEY[keys[i]];
    const value = mt.get(d);
    const base = dBase ? mt.get(dBase) : value;
    const text = mt.fmt(value);
    const baseText = mt.fmt(base);
    const changed = text !== baseText;
    const dir = value > base ? 1 : value < base ? -1 : 0;
    out.push({ key: mt.key, label: mt.label, value, text, baseText, changed, tone: !changed || mt.better === 0 ? 'neutral' : dir * mt.better > 0 ? 'good' : 'bad' });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Roster table
// ---------------------------------------------------------------------------------------------------------------

/** Mean of the ratings the player's position uses (a read-out for sorting, not an engine input). */
export function overall(player) {
  const rel = relevantKeys(player.pos);
  let s = 0;
  for (let i = 0; i < rel.length; i++) s += clampAttr(player.attrs[rel[i]]);
  return rel.length ? s / rel.length : 0;
}

export const ROSTER_COLUMNS = Object.freeze([
  { key: 'label', label: 'Pos', title: 'Position label', type: 'text' },
  { key: 'name', label: 'Player', title: 'Name', type: 'text' },
  { key: 'ovr', label: 'Avg', title: 'Average of the ratings his position uses (a read-out for sorting only)', type: 'num' },
  { key: 'spd', label: 'Spd', title: 'Speed', type: 'num' },
  { key: 'acc', label: 'Acc', title: 'Acceleration', type: 'num' },
  { key: 'agi', label: 'Agi', title: 'Agility', type: 'num' },
  { key: 'str', label: 'Str', title: 'Strength', type: 'num' },
  { key: 'awr', label: 'Awr', title: 'Awareness', type: 'num' },
  { key: 'rea', label: 'Rea', title: 'Reaction time rating', type: 'num' },
  { key: 'mph', label: 'mph', title: 'Derived top speed in miles per hour', type: 'num' },
]);

/** One row per player (offense first, roster order): ratings plus derived top speed. */
export function rosterRows(play) {
  const list = allPlayers(play);
  const rows = [];
  for (let i = 0; i < list.length; i++) {
    const p = list[i].player;
    const d = derivedFor(play, p);
    rows.push({
      id: p.id, team: list[i].team, pos: p.pos, family: familyOf(p.pos), label: p.label || p.id, num: p.num, name: p.name || p.id,
      archetype: p.archetype, order: i, modified: isModified(play, p.id),
      ovr: Math.round(overall(p) * 10) / 10,
      spd: p.attrs.spd, acc: p.attrs.acc, agi: p.attrs.agi, str: p.attrs.str, awr: p.attrs.awr, rea: p.attrs.rea,
      mph: Math.round(d.maxSpeed * YDS_TO_MPH * 10) / 10,
    });
  }
  return rows;
}

/** Stable sort by a column key; dir 'asc' | 'desc'. key 'order' = roster order. Returns a new array. */
export function sortRows(rows, key, dir) {
  const sign = dir === 'asc' ? 1 : -1;
  const out = rows.slice();
  out.sort((a, b) => {
    const x = a[key];
    const y = b[key];
    let c = 0;
    if (typeof x === 'number' && typeof y === 'number') c = x - y;
    else c = String(x).localeCompare(String(y));
    return c !== 0 ? c * sign : a.order - b.order;
  });
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Match-up card
// ---------------------------------------------------------------------------------------------------------------

function dist2(a, b) {
  const dx = a.align.dx - b.align.dx;
  const dy = a.align.dy - b.align.dy;
  return dx * dx + dy * dy;
}

/**
 * The opponent a player is most directly matched with BEFORE the snap, from the PlayConfig only:
 *   offense -> the defender assigned to him in man / double, else the nearest defender by alignment
 *              (blockers: the nearest rusher);
 *   defense -> his man / double / spy target, else the nearest offensive player of the kind he plays against
 *              (rushers: the nearest lineman; coverage players: the nearest eligible receiver).
 * Returns { id, reason } or null.
 */
export function defaultOpponent(play, id) {
  const hit = findInPlay(play, id);
  if (!hit) return null;
  const me = hit.player;
  const off = play.offense.players;
  const def = play.defense.players;
  const isRusher = (q) => q.assignment && (q.assignment.type === 'rush' || q.assignment.type === 'blitz');
  const nearest = (list, ok) => {
    let best = null;
    let bd = Infinity;
    for (let i = 0; i < list.length; i++) {
      if (!ok(list[i])) continue;
      const dd = dist2(me, list[i]); // both teams store align in the same ball frame
      if (dd < bd) {
        bd = dd;
        best = list[i];
      }
    }
    return best;
  };
  if (hit.team === 'O') {
    for (let i = 0; i < def.length; i++) {
      const a = def[i].assignment;
      if (a && (a.type === 'man' || a.type === 'double' || a.type === 'spy') && a.targetId === id) {
        return { id: def[i].id, reason: a.type === 'man' ? 'covers him man-to-man' : a.type === 'double' ? 'doubles him' : 'spies him' };
      }
    }
    if (me.pos === 'OL') {
      const r = nearest(def, isRusher) || nearest(def, () => true);
      return r ? { id: r.id, reason: 'nearest pass rusher' } : null;
    }
    const n = nearest(def, (q) => !isRusher(q)) || nearest(def, () => true);
    return n ? { id: n.id, reason: 'nearest defender at the snap' } : null;
  }
  const a = me.assignment;
  if (a && (a.type === 'man' || a.type === 'double' || a.type === 'spy') && a.targetId && findInPlay(play, a.targetId)) {
    return { id: a.targetId, reason: a.type === 'spy' ? 'his spy target' : 'his man assignment' };
  }
  if (isRusher(me)) {
    const b = nearest(off, (q) => q.pos === 'OL') || nearest(off, () => true);
    return b ? { id: b.id, reason: 'nearest blocker' } : null;
  }
  const r = nearest(off, (q) => q.pos !== 'OL' && q.pos !== 'QB') || nearest(off, () => true);
  return r ? { id: r.id, reason: 'nearest receiver at the snap' } : null;
}

/** 'coverage' (receiver vs cover man), 'trench' (blocker vs rusher), 'qb' (QB vs defender) or 'general'. */
export function matchupKind(a, b) {
  const fa = familyOf(a.pos);
  const fb = familyOf(b.pos);
  const isRec = (f) => f === 'WR' || f === 'TE' || f === 'RB';
  const isCov = (f) => f === 'DB' || f === 'LB';
  const pair = (x, y) => (x(fa) && y(fb)) || (x(fb) && y(fa));
  if (pair((f) => f === 'OL', (f) => f === 'DL' || f === 'LB')) return 'trench';
  if (pair((f) => f === 'QB', (f) => f === 'DL' || f === 'LB' || f === 'DB')) return 'qb';
  if (pair(isRec, isCov)) return 'coverage';
  if (pair(isRec, (f) => f === 'DL')) return 'trench';
  return 'general';
}

// Row templates: [label, offense metric, defense metric, note]. The two metrics of a row are on the same scale.
const ROWS = Object.freeze({
  coverage: [
    ['Top speed', 'maxSpeed', 'maxSpeed', 'Who wins a foot race downfield.'],
    ['Acceleration', 'accel', 'accel', 'Burst off the line and out of breaks.'],
    ['Reaction time', 'reactionTime', 'reactionTime', 'Delay before either man responds to what he sees.'],
    ['Release vs jam', 'releaseVsPress', 'pressSkill', 'Only matters when the defender presses.'],
    ['Speed kept through a short break', 'cut90short', 'cut90', 'Receiver uses his short-route skill; the defender his general cutting skill.'],
    ['Speed kept through a medium break', 'cut90medium', 'cut90', 'Dig, out and curl depth (8-14 yd).'],
    ['Speed kept through a deep break', 'cut90deep', 'cut90', 'Comebacks, deep outs and posts (14+ yd).'],
    ['Plant time', 'plantTime', 'plantTime', 'Time lost redirecting on a sharp cut.'],
    ['Break recognition (defender only)', null, 'routeRecogTime', 'Extra delay before the defender sees the break, on top of reaction time.'],
    ['Recovery burst (defender only)', null, 'recoveryBurst', 'Acceleration multiplier when trailing or driving on the ball.'],
    ['Man technique (defender only)', null, 'manSkill', 'Tracking error and hip-turn timing in man coverage.'],
    ['Zone technique (defender only)', null, 'zoneSkill', 'Landmark discipline and breaking on the quarterback\'s eyes.'],
    ['At the catch point', 'contestedCatch', 'ballSkill', 'Contested-catch skill against ball skills.'],
    ['Hands vs ball skills', 'hands', 'ballSkill', 'Securing a catchable ball against a play on the ball.'],
    ['Catch radius vs reach', 'catchRadius', 'reach', 'How far from the body each can play the ball.'],
    ['Jump reach', 'jumpReach', 'jumpReach', 'High-point height on lobs and fades.'],
    ['After the catch: power', 'breakTackle', 'tackleSkill', 'Running through contact against a wrap-up.'],
    ['After the catch: space', 'elusiveness', 'openFieldTackle', 'Making him miss against open-field tackling.'],
  ],
  trench: [
    ['Power', 'anchor', 'powerRush', 'Anchor against the bull rush.'],
    ['Pass-block strength vs power', 'passBlockPower', 'powerRush', 'The blocker\'s technique-plus-strength against the power move.'],
    ['Feet vs finesse', 'mirrorSkill', 'finesseRush', 'Mirroring against the speed rush, rip and swim.'],
    ['Push', 'push', 'push', 'Raw body-on-body shove (includes weight).'],
    ['Shed rate (rusher only)', null, 'shedRate', 'How fast the rusher disengages once he is winning.'],
    ['Blitz pickup (blocker only)', 'pickupAwareness', null, 'Finding the right rusher against stunts and blitzes.'],
    ['Shuffle speed', 'shuffleSpeedFrac', 'shuffleSpeedFrac', 'Lateral speed as a share of top speed.'],
    ['Acceleration', 'accel', 'accel', 'Get-off at the snap.'],
    ['Reaction time', 'reactionTime', 'reactionTime', 'Delay off the snap.'],
    ['Weight', 'mass', 'mass', 'Heavier bodies win strength contests.'],
  ],
  qb: [
    ['Top speed', 'maxSpeed', 'maxSpeed', 'Escaping the pocket against pursuit.'],
    ['Acceleration', 'accel', 'accel', 'First steps of a scramble against the closing burst.'],
    ['Reaction time', 'reactionTime', 'reactionTime', 'Delay before either man responds.'],
    ['Pocket feel (QB only)', 'pocketSense', null, 'Sensing a rusher he is not looking at.'],
    ['Release time (QB only)', 'releaseTime', null, 'Time from deciding to throw until the ball is out.'],
    ['Aim error added under pressure (QB only)', 'pressurePenalty', null, 'How much a closing rusher hurts accuracy.'],
    ['Elusiveness vs open-field tackle', 'elusiveness', 'openFieldTackle', 'Making the first man miss.'],
    ['Break tackle vs tackle', 'breakTackle', 'tackleSkill', 'Shrugging off a sack.'],
    ['Pursuit angle (defender only)', null, 'pursuitAngleSkill', 'How much of the ideal intercept angle he takes.'],
    ['Tackle range (defender only)', null, 'tackleRange', 'Usable arm reach when tackling.'],
  ],
  general: [
    ['Top speed', 'maxSpeed', 'maxSpeed', ''],
    ['Acceleration', 'accel', 'accel', ''],
    ['40-yd sprint', 'sprint40', 'sprint40', ''],
    ['Reaction time', 'reactionTime', 'reactionTime', ''],
    ['Speed kept through a 90\u00b0 cut', 'cut90', 'cut90', ''],
    ['Plant time', 'plantTime', 'plantTime', ''],
    ['Push', 'push', 'push', ''],
    ['Jump reach', 'jumpReach', 'jumpReach', ''],
    ['Reach', 'reach', 'reach', ''],
    ['Weight', 'mass', 'mass', ''],
  ],
});

/**
 * The match-up card for players A and B of one play.
 * -> { kind, a: { id, team, name, pos }, b: {...}, rows: [{ label, note, aText, bText, aValue, bValue,
 *      edge: 'a' | 'b' | 'even' | null, deltaText }], summary: { a, b, even } }
 * In a coverage / trench / qb card the offensive player's numbers are read with the first metric of each template
 * row and the defender's with the second, whichever of them is A.
 */
export function matchup(play, aId, bId) {
  const ha = findInPlay(play, aId);
  const hb = findInPlay(play, bId);
  if (!ha || !hb) return null;
  const A = ha.player;
  const B = hb.player;
  const da = derivedFor(play, A);
  const db = derivedFor(play, B);
  const kind = ha.team === hb.team ? 'general' : matchupKind(A, B);
  const aIsOff = ha.team === 'O';
  const tpl = ROWS[kind];
  const rows = [];
  const summary = { a: 0, b: 0, even: 0 };
  for (let i = 0; i < tpl.length; i++) {
    const offKey = tpl[i][1];
    const defKey = tpl[i][2];
    const aKey = kind === 'general' ? offKey : aIsOff ? offKey : defKey;
    const bKey = kind === 'general' ? defKey : aIsOff ? defKey : offKey;
    const ma = aKey ? METRIC_BY_KEY[aKey] : null;
    const mb = bKey ? METRIC_BY_KEY[bKey] : null;
    const av = ma ? ma.get(da) : null;
    const bv = mb ? mb.get(db) : null;
    let edge = null;
    let delta = '';
    if (ma && mb) {
      const better = ma.better;
      const diff = av - bv;
      const aTxt = ma.fmt(av);
      const bTxt = mb.fmt(bv);
      if (better === 0 || aTxt === bTxt) edge = better === 0 ? null : 'even';
      else edge = diff * better > 0 ? 'a' : 'b';
      delta = aTxt === bTxt ? 'same' : diffText(ma, mb, av, bv);
      if (edge === 'a') summary.a++;
      else if (edge === 'b') summary.b++;
      else if (edge === 'even') summary.even++;
    }
    rows.push({
      label: tpl[i][0], note: tpl[i][3], aKey, bKey,
      aText: ma ? ma.fmt(av) : '\u2013', bText: mb ? mb.fmt(bv) : '\u2013', aValue: av, bValue: bv, edge, deltaText: delta,
    });
  }
  const who = (hit) => ({ id: hit.player.id, team: hit.team, name: hit.player.name || hit.player.id, pos: hit.player.pos, label: hit.player.label || hit.player.id });
  return { kind, a: who(ha), b: who(hb), rows, summary };
}

// Signed difference A - B in the row's own unit, e.g. "+0.42 yd/s", "-35 ms", "+6".
function diffText(ma, mb, av, bv) {
  const d = av - bv;
  const sign = d > 0 ? '+' : d < 0 ? '\u2212' : '\u00b1';
  const abs = Math.abs(d);
  const f = ma.fmt;
  if (f === F.speed || f === F.ballSpeed) return `${sign}${fx(abs, 2)} yd/s`;
  if (f === F.accel) return `${sign}${fx(abs, 2)} yd/s\u00b2`;
  if (f === F.ms) return `${sign}${Math.round(abs * 1000)} ms`;
  if (f === F.sec) return `${sign}${fx(abs, 2)} s`;
  if (f === F.pct) return `${sign}${Math.round(abs * 100)} pts`;
  if (f === F.pct1) return `${sign}${fx(abs * 100, 1)} pts`;
  if (f === F.skill) return `${sign}${fx(abs * 100, 0)}`;
  if (f === F.yd) return `${sign}${fx(abs, 2)} yd`;
  if (f === F.inches) return `${sign}${fx(abs, 1)} in`;
  if (f === F.lb) return `${sign}${Math.round(abs)} lb`;
  if (f === F.mul) return `${sign}${fx(abs, 2)}`;
  if (f === F.rad) return `${sign}${fx(abs * 180 / Math.PI, 0)}\u00b0/s`;
  return `${sign}${fx(abs, 2)}`;
}

/** Plain-English one-liner for a match-up card. */
export function matchupHeadline(card) {
  if (!card) return '';
  const s = card.summary;
  const total = s.a + s.b + s.even;
  if (total === 0) return 'No directly comparable numbers.';
  const lead = s.a > s.b ? card.a : s.b > s.a ? card.b : null;
  const kind = card.kind === 'coverage' ? 'coverage match-up' : card.kind === 'trench' ? 'pass-rush match-up' : card.kind === 'qb' ? 'quarterback match-up' : 'comparison';
  if (!lead) return `Even ${kind}: each has the better number on ${s.a} of ${total} comparable rows.`;
  const n = lead === card.a ? s.a : s.b;
  return `${lead.name} (${lead.label}) has the better number on ${n} of ${total} comparable rows of this ${kind}. These are the inputs, not a prediction: run the play to see what they produce.`;
}

/** Spec for a derived number an attribute feeds (re-exported for the "formula" hint). */
export function formulaHint(attrKey) {
  const def = attrDef(attrKey);
  if (!def) return '';
  const parts = [];
  for (let i = 0; i < def.usedIn.length; i++) {
    const s = derivedSpec(def.usedIn[i]);
    if (!s) continue;
    const w = s.weights[attrKey];
    parts.push(`${s.name} (${Math.round(w * 100)}%)`);
  }
  return `${def.doc} Feeds: ${parts.join(', ')}.`;
}
