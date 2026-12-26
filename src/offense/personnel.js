// Offensive personnel groupings and the default roster.
// A grouping code is two digits: running backs, tight ends; the remaining skill players (5 total) are wide receivers.

import { makeAttrs, makeBody, defaultArchetypeFor } from '../core/attributes.js';

/** The nine groupings the owner asked for, in display order. */
export const PERSONNEL_IDS = Object.freeze(['00', '01', '10', '11', '12', '13', '20', '21', '22']);

export const OL_IDS = Object.freeze(['LT', 'LG', 'C', 'RG', 'RT']);
export const WR_IDS = Object.freeze(['X', 'Z', 'H', 'F', 'W']);
export const TE_IDS = Object.freeze(['Y', 'U', 'V', 'T4', 'T5']);

/** Skill "type" used by formations to decide who may fill which alignment spot. */
export const SKILL_TYPES = Object.freeze(['WR', 'TE', 'RB', 'FB']);

// id -> static bio. Jersey numbers follow NFL eligibility conventions (OL 50-79, everyone else outside that range).
const BOOK = Object.freeze({
  QB: { pos: 'QB', type: 'QB', num: 12, name: 'Cole Maddox', archetype: 'qb_pocket' },
  LT: { pos: 'OL', type: 'OL', num: 72, name: 'Darius Whitlock', archetype: 'ol_lt_passpro' },
  LG: { pos: 'OL', type: 'OL', num: 66, name: 'Owen Brandt', archetype: 'ol_guard_passpro' },
  C: { pos: 'OL', type: 'OL', num: 61, name: 'Mateo Salcedo', archetype: 'ol_center_passpro' },
  RG: { pos: 'OL', type: 'OL', num: 64, name: 'Tyrell Odom', archetype: 'ol_guard_mauler' },
  RT: { pos: 'OL', type: 'OL', num: 77, name: 'Lukas Varga', archetype: 'ol_tackle_mauler' },
  X: { pos: 'WR', type: 'WR', num: 11, name: 'Jalen Corbett', archetype: 'wr_x_iso' },
  Z: { pos: 'WR', type: 'WR', num: 14, name: 'Marcus Venn', archetype: 'wr_deep' },
  H: { pos: 'WR', type: 'WR', num: 83, name: 'Eli Tanaka', archetype: 'wr_slot' },
  F: { pos: 'WR', type: 'WR', num: 17, name: 'Andre Solis', archetype: 'wr_possession' },
  W: { pos: 'WR', type: 'WR', num: 19, name: 'Quinn Abara', archetype: 'wr_technician' },
  Y: { pos: 'TE', type: 'TE', num: 87, name: 'Grant Kessler', archetype: 'te_receiving' },
  U: { pos: 'TE', type: 'TE', num: 85, name: 'Roman Petrakis', archetype: 'te_blocking' },
  V: { pos: 'TE', type: 'TE', num: 89, name: 'Silas Okoro', archetype: 'te_balanced' },
  T4: { pos: 'TE', type: 'TE', num: 81, name: 'Nolan Briggs', archetype: 'te_balanced' },
  T5: { pos: 'TE', type: 'TE', num: 86, name: 'Emeka Dunmore', archetype: 'te_blocking' },
  RB: { pos: 'RB', type: 'RB', num: 28, name: 'Devon Sayre', archetype: 'rb_receiving' },
  HB: { pos: 'RB', type: 'RB', num: 34, name: 'Kenji Marlowe', archetype: 'rb_speed' },
  B3: { pos: 'RB', type: 'RB', num: 23, name: 'Theo Lindqvist', archetype: 'rb_passpro' },
  FB: { pos: 'FB', type: 'FB', num: 44, name: 'Bo Hargrove', archetype: 'fb_lead' },
});

export const ROSTER_BOOK = BOOK;

/** Parse a grouping code -> { id, rb, te, wr } or null when it is not a valid 5-skill-player grouping. */
export function parsePersonnel(code) {
  const s = String(code);
  if (!/^[0-5][0-5]$/.test(s)) return null;
  const rb = s.charCodeAt(0) - 48;
  const te = s.charCodeAt(1) - 48;
  if (rb + te > 5 || rb > 3) return null;
  return { id: s, rb, te, wr: 5 - rb - te };
}

function backIds(rb, te) {
  if (rb <= 0) return [];
  if (rb === 1) return ['RB'];
  if (rb === 2) return te >= 1 ? ['RB', 'FB'] : ['RB', 'HB'];
  return ['RB', 'FB', 'HB'];
}

/** The five skill-player ids of a grouping: WRs, then TEs, then backs. */
export function skillIds(code) {
  const p = parsePersonnel(code);
  if (!p) return null;
  const out = [];
  for (let i = 0; i < p.wr; i++) out.push(WR_IDS[i]);
  for (let i = 0; i < p.te; i++) out.push(TE_IDS[i]);
  const b = backIds(p.rb, p.te);
  for (let i = 0; i < b.length; i++) out.push(b[i]);
  return out;
}

function describeGrouping(p) {
  const part = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  return `${p.id} personnel: ${part(p.rb, 'RB', 'RBs')}, ${part(p.te, 'TE', 'TEs')}, ${part(p.wr, 'WR', 'WRs')}`;
}

/** PERSONNEL['11'] -> { id, label, rb, te, wr, skill:[ids] } for the nine standard groupings. */
export const PERSONNEL = (() => {
  const out = {};
  for (let i = 0; i < PERSONNEL_IDS.length; i++) {
    const p = parsePersonnel(PERSONNEL_IDS[i]);
    out[p.id] = Object.freeze({ ...p, label: describeGrouping(p), skill: Object.freeze(skillIds(p.id)) });
  }
  return Object.freeze(out);
})();

export function isPersonnel(code) {
  return parsePersonnel(code) !== null;
}

/** Grouping record for any valid code (standard or not), or null. */
export function getPersonnel(code) {
  const s = String(code);
  if (Object.prototype.hasOwnProperty.call(PERSONNEL, s)) return PERSONNEL[s];
  const p = parsePersonnel(s);
  return p ? { ...p, label: describeGrouping(p), skill: skillIds(s) } : null;
}

/** 'WR' | 'TE' | 'RB' | 'FB' | 'QB' | 'OL' for a player id or player object. */
export function playerType(idOrPlayer) {
  if (idOrPlayer && typeof idOrPlayer === 'object') {
    const p = idOrPlayer;
    if (p.pos === 'WR' || p.pos === 'TE' || p.pos === 'RB' || p.pos === 'FB' || p.pos === 'QB' || p.pos === 'OL') return p.pos;
    idOrPlayer = p.id;
  }
  return Object.prototype.hasOwnProperty.call(BOOK, idOrPlayer) ? BOOK[idOrPlayer].type : 'WR';
}

/** Ordered slots of a grouping: QB, five linemen, five skill players. -> [{ id, pos, type }] */
export function personnelSlots(code) {
  const skill = skillIds(code);
  if (!skill) return null;
  const ids = ['QB', ...OL_IDS, ...skill];
  return ids.map((id) => ({ id, pos: BOOK[id].pos, type: BOOK[id].type }));
}

/**
 * One contract-shaped OffPlayer with fresh attrs/body. `overrides` may set pos, num, name, label, archetype,
 * attrs (partial), body (partial), align, onLine. Unknown ids become a generic WR.
 */
export function makeOffPlayer(id, overrides) {
  const o = overrides || {};
  const bio = Object.prototype.hasOwnProperty.call(BOOK, id) ? BOOK[id] : null;
  const pos = o.pos || (bio ? bio.pos : 'WR');
  const archetype = o.archetype || (bio && bio.pos === pos ? bio.archetype : defaultArchetypeFor(pos, id));
  const isQB = pos === 'QB';
  const isOL = pos === 'OL';
  return {
    id,
    pos,
    label: o.label || id,
    num: typeof o.num === 'number' ? o.num : bio ? bio.num : 80,
    name: o.name || (bio ? bio.name : `Player ${id}`),
    archetype,
    attrs: makeAttrs(archetype, o.attrs),
    body: makeBody(archetype, o.body),
    align: o.align ? { dx: o.align.dx, dy: o.align.dy } : { dx: 0, dy: 0 },
    onLine: o.onLine === undefined ? isOL : !!o.onLine,
    role: isQB ? 'qb' : isOL ? 'block' : 'route',
    route: null,
    block: isOL ? { rule: 'auto' } : null,
    motion: null,
  };
}

/**
 * Deterministic default roster for a grouping: 11 OffPlayers (QB, LT, LG, C, RG, RT, then the skill players)
 * with archetypes, jersey numbers and names. Alignments are filled in by formations.buildAlignment().
 * opts.overrides = { [id]: makeOffPlayer overrides }.
 */
export function defaultRoster(code, opts) {
  const slots = personnelSlots(code);
  if (!slots) throw new Error(`Unknown personnel grouping "${code}"`);
  const ov = (opts && opts.overrides) || {};
  return slots.map((s) => makeOffPlayer(s.id, ov[s.id]));
}
