// Defensive personnel packages and roster generation (declarative; no sim state).
// Ids follow the contract: LE, DT1, DT2, RE, SAM, MIKE, WILL, NB, CB1, CB2, FS, SS, DB5 ... plus NT (3-down nose),
// JACK (3-4 weak-side edge backer) and DB6+ / LB5+ / DT3+ for heavy custom packages. Ids are unique within a roster.

import { makeAttrs, makeBody, getArchetype, defaultArchetypeFor } from '../core/attributes.js';
import { DEFENSE_COUNT } from '../core/constants.js';

/** Position code -> unit ('DL' | 'LB' | 'DB'). */
export const DEF_UNIT_BY_POS = Object.freeze({ DE: 'DL', DT: 'DL', OLB: 'LB', ILB: 'LB', CB: 'DB', NB: 'DB', S: 'DB' });

const UNIT_BY_ID = { LE: 'DL', RE: 'DL', NT: 'DL', SAM: 'LB', MIKE: 'LB', WILL: 'LB', JACK: 'LB', NB: 'DB', FS: 'DB', SS: 'DB' };

/** Unit of a defender ('DL' | 'LB' | 'DB'), from his position (falling back to his id). */
export function unitOf(p) {
  if (!p) return 'DB';
  const u = DEF_UNIT_BY_POS[p.pos];
  if (u) return u;
  const id = String(p.id || '');
  if (UNIT_BY_ID[id]) return UNIT_BY_ID[id];
  if (/^DT\d*$/.test(id) || /^DE\d*$/.test(id)) return 'DL';
  if (/^LB\d*$/.test(id)) return 'LB';
  return 'DB';
}

// Slot templates: [pos, archetype, label, jersey number, fictional name]
const SLOT_INFO = {
  LE: ['DE', 'de_power', 'LE', 97, 'Marcus Oyelaran'],
  RE: ['DE', 'de_speed', 'RE', 91, 'Dante Whitlock'],
  DT1: ['DT', 'dt_nose', 'DT', 93, 'Tobias Krane'],
  DT2: ['DT', 'dt_3tech', 'DT', 99, 'Jalen Mercer-Holt'],
  DT3: ['DT', 'dt_3tech', 'DT', 95, 'Bo Stratton'],
  NT: ['DT', 'dt_nose', 'NT', 94, 'Viliami Tuiasosopo'],
  SAM: ['OLB', 'olb_edge', 'S', 55, 'Reggie Castellano'],
  MIKE: ['ILB', 'ilb_mike', 'M', 52, 'Colt Brannigan'],
  WILL: ['ILB', 'ilb_coverage', 'W', 54, 'Isaiah Fontenot'],
  JACK: ['OLB', 'olb_edge', 'J', 58, 'Kwame Adeyemi'],
  LB5: ['ILB', 'ilb_mike', 'LB', 50, 'Hank Drozdov'],
  NB: ['NB', 'cb_slot', 'N', 29, 'Tre Lockhart'],
  CB1: ['CB', 'cb_press', 'C', 24, 'Darius Vance'],
  CB2: ['CB', 'cb_zone', 'C', 21, 'Micah Sorrell'],
  FS: ['S', 's_free', 'FS', 32, 'Elias Thorne'],
  SS: ['S', 's_box', 'SS', 36, 'Jamal Rookwood'],
  DB5: ['S', 's_hybrid', 'DB', 38, 'Quincy Abara'],
  DB6: ['S', 's_hybrid', 'DB', 27, 'Noel Havilland'],
  DB7: ['CB', 'cb_zone', 'DB', 23, 'Andre Kessler'],
  DB8: ['CB', 'cb_zone', 'DB', 26, 'Silas Montrose'],
};

const SPARE_NAMES = ['Owen Tarkington', 'Rafael Dunmore', 'Cyrus Pell', 'Amari Lindqvist', 'Deshawn Okafor', 'Levi Marchetti'];

/** Build one slot descriptor. `over` may change pos / archetype / label / num / name. */
function slot(id, over) {
  const info = SLOT_INFO[id];
  const base = info
    ? { id, pos: info[0], archetype: info[1], label: info[2], num: info[3], name: info[4] }
    : { id, pos: 'S', archetype: 's_hybrid', label: id, num: 0, name: '' };
  return Object.freeze(Object.assign(base, over || {}));
}

function pkg(id, label, doc, slots, extra) {
  let dl = 0;
  let lb = 0;
  let db = 0;
  for (const s of slots) {
    const u = unitOf(s);
    if (u === 'DL') dl++;
    else if (u === 'LB') lb++;
    else db++;
  }
  return Object.freeze(Object.assign({ id, label, doc, dl, lb, db, slots: Object.freeze(slots) }, extra || {}));
}

const WILL_OLB = { pos: 'OLB', archetype: 'olb_coverage' };

/** The built-in packages. `defaultFront` is the front used when the play does not name one. */
export const PACKAGES = Object.freeze([
  pkg('43', '4-3 Base', 'Four down linemen, three linebackers (SAM strong, MIKE, WILL weak), two corners, two safeties.',
    [slot('LE'), slot('DT1'), slot('DT2'), slot('RE'), slot('SAM'), slot('MIKE'), slot('WILL', WILL_OLB),
      slot('CB1'), slot('CB2'), slot('FS'), slot('SS')], { defaultFront: 'over' }),
  pkg('34', '3-4 Base', 'Three down linemen (two 5-tech ends and a nose), two stand-up edge backers (SAM strong, JACK weak), '
    + 'two inside backers (MIKE, WILL), two corners, two safeties. JACK is the default fourth rusher.',
    [slot('LE', { archetype: 'de_power' }), slot('NT'), slot('RE', { archetype: 'de_power' }), slot('SAM'), slot('MIKE'),
      slot('WILL'), slot('JACK'), slot('CB1'), slot('CB2'), slot('FS'), slot('SS')], { defaultFront: 'odd' }),
  pkg('nickel', 'Nickel (4-2-5)', 'Four down linemen, two linebackers (MIKE, WILL), a slot corner (NB) replacing the SAM, '
    + 'two corners, two safeties.',
    [slot('LE'), slot('DT1'), slot('DT2'), slot('RE'), slot('MIKE'), slot('WILL'), slot('NB'),
      slot('CB1'), slot('CB2'), slot('FS'), slot('SS')], { defaultFront: 'over' }),
  pkg('big_nickel', 'Big Nickel (4-2-5, 3 safeties)', 'Nickel spacing, but the fifth DB is a third safety (DB5, hybrid box safety) '
    + 'instead of a slot corner: sturdier against the run and against tight ends, slower in the slot.',
    [slot('LE'), slot('DT1'), slot('DT2'), slot('RE'), slot('MIKE'), slot('WILL'),
      slot('CB1'), slot('CB2'), slot('FS'), slot('SS'), slot('DB5', { label: 'BN' })], { defaultFront: 'over' }),
  pkg('dime', 'Dime (4-1-6)', 'Four down linemen, one linebacker (MIKE), six DBs: two corners, two slot corners (NB and DB5), '
    + 'two safeties.',
    [slot('LE'), slot('DT1'), slot('DT2'), slot('RE'), slot('MIKE'), slot('NB'),
      slot('DB5', { pos: 'NB', archetype: 'cb_slot', label: 'D' }), slot('CB1'), slot('CB2'), slot('FS'), slot('SS')],
    { defaultFront: 'wide9' }),
  pkg('dollar', 'Dollar (3-2-6)', 'This project defines Dollar as a three-man-line dime: three down linemen, two linebackers '
    + '(MIKE, WILL), six DBs (two corners, NB, DB5 as second slot defender, two safeties). Some systems use "Dollar" for a '
    + 'seven-DB group; that group is called Quarter here. Base rush is three with eight in coverage.',
    [slot('LE'), slot('NT'), slot('RE'), slot('MIKE'), slot('WILL'), slot('NB'),
      slot('DB5', { pos: 'NB', archetype: 'cb_slot', label: 'D' }), slot('CB1'), slot('CB2'), slot('FS'), slot('SS')],
    { defaultFront: 'tite' }),
  pkg('quarter', 'Quarter (3-1-7)', 'Prevent-style group: three down linemen, one linebacker (MIKE), seven DBs (two corners, '
    + 'NB, DB5 as second slot defender, a third safety DB6, two safeties). Base rush is three with eight in coverage.',
    [slot('LE'), slot('NT'), slot('RE'), slot('MIKE'), slot('NB'),
      slot('DB5', { pos: 'NB', archetype: 'cb_slot', label: 'D' }), slot('DB6'), slot('CB1'), slot('CB2'), slot('FS'), slot('SS')],
    { defaultFront: 'odd' }),
]);

/** Package lookup by id. */
export const PACKAGE_BY_ID = Object.freeze(PACKAGES.reduce((m, p) => { m[p.id] = p; return m; }, {}));

/** Accepted spellings for package ids. */
export const PERSONNEL_ALIASES = Object.freeze({
  '4-3': '43', '4_3': '43', base: '43', base43: '43', '3-4': '34', '3_4': '34', base34: '34',
  '4-2-5': 'nickel', '425': 'nickel', bignickel: 'big_nickel', 'big-nickel': 'big_nickel', 'big nickel': 'big_nickel',
  '4-1-6': 'dime', '416': 'dime', '3-2-6': 'dollar', '326': 'dollar', '3-1-7': 'quarter', '317': 'quarter', prevent: 'quarter',
});

const DL_IDS = [[], ['NT'], ['DT1', 'DT2'], ['LE', 'NT', 'RE'], ['LE', 'DT1', 'DT2', 'RE'], ['LE', 'DT1', 'NT', 'DT2', 'RE'],
  ['LE', 'DT1', 'NT', 'DT2', 'RE', 'DT3']];
const LB_IDS = [[], ['MIKE'], ['MIKE', 'WILL'], ['SAM', 'MIKE', 'WILL'], ['SAM', 'MIKE', 'WILL', 'JACK'],
  ['SAM', 'MIKE', 'WILL', 'JACK', 'LB5']];
const DB_IDS = ['CB1', 'CB2', 'FS', 'SS', 'NB', 'DB5', 'DB6', 'DB7', 'DB8'];

function toCount(v, lo, hi) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return lo;
  return n < lo ? lo : n > hi ? hi : n;
}

/**
 * Custom package. Either give `slots` ([{id, pos, archetype?, label?, num?, name?}] - exactly 11, unique ids) or
 * counts `{dl, lb, db}` (dl 0..6, lb 0..5, db 2..9, summing to 11; `db` is derived when omitted).
 * Returns a package object usable anywhere a package id is accepted. Throws on an invalid definition.
 */
export function makeCustomPackage(def) {
  const d = def || {};
  const id = d.id || 'custom';
  let slots;
  if (Array.isArray(d.slots)) {
    const seen = {};
    slots = d.slots.map((s) => {
      if (!s || !s.id) throw new Error('custom package: every slot needs an id');
      if (seen[s.id]) throw new Error('custom package: duplicate id ' + s.id);
      seen[s.id] = true;
      const over = {};
      for (const k of ['pos', 'archetype', 'label', 'num', 'name']) if (s[k] !== undefined) over[k] = s[k];
      if (over.pos !== undefined && !DEF_UNIT_BY_POS[over.pos]) throw new Error('custom package: bad pos ' + over.pos);
      if (over.pos !== undefined && over.archetype === undefined && (!SLOT_INFO[s.id] || SLOT_INFO[s.id][0] !== over.pos)) {
        over.archetype = defaultArchetypeFor(over.pos, s.id);
      }
      return slot(s.id, over);
    });
  } else {
    const dl = toCount(d.dl === undefined ? 4 : d.dl, 0, 6);
    const lb = toCount(d.lb === undefined ? 2 : d.lb, 0, 5);
    const db = d.db === undefined ? DEFENSE_COUNT - dl - lb : toCount(d.db, 0, 99);
    if (dl + lb + db !== DEFENSE_COUNT) throw new Error('custom package: dl + lb + db must equal 11');
    if (db < 2 || db > DB_IDS.length) throw new Error('custom package: db must be 2..' + DB_IDS.length);
    slots = [];
    for (const sid of DL_IDS[dl]) slots.push(slot(sid));
    for (const sid of LB_IDS[lb]) slots.push(slot(sid, sid === 'WILL' && lb === 3 ? WILL_OLB : undefined));
    for (let i = 0; i < db; i++) slots.push(slot(DB_IDS[i]));
  }
  if (slots.length !== DEFENSE_COUNT) throw new Error('custom package: need exactly 11 slots, got ' + slots.length);
  const p = pkg(id, d.label || 'Custom', d.doc || 'User-defined package.', slots, { custom: true, defaultFront: d.defaultFront });
  const front = p.defaultFront || (p.dl === 3 ? 'odd' : p.dl >= 5 ? 'bear' : 'over');
  return Object.freeze(Object.assign({}, p, { label: d.label || `Custom (${p.dl}-${p.lb}-${p.db})`, defaultFront: front }));
}

/** Resolve a package from an id, alias, package object or custom definition ({dl,lb,db} / {slots}). Unknown -> nickel. */
export function getPackage(idOrPkg) {
  if (idOrPkg && typeof idOrPkg === 'object') {
    if (Array.isArray(idOrPkg.slots) && Object.isFrozen(idOrPkg) && idOrPkg.dl !== undefined && idOrPkg.defaultFront) return idOrPkg;
    return makeCustomPackage(idOrPkg);
  }
  const key = String(idOrPkg === undefined || idOrPkg === null ? '' : idOrPkg);
  if (Object.prototype.hasOwnProperty.call(PACKAGE_BY_ID, key)) return PACKAGE_BY_ID[key];
  const lower = key.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(PACKAGE_BY_ID, lower)) return PACKAGE_BY_ID[lower];
  if (Object.prototype.hasOwnProperty.call(PERSONNEL_ALIASES, lower)) return PACKAGE_BY_ID[PERSONNEL_ALIASES[lower]];
  return PACKAGE_BY_ID.nickel;
}

/** Default front id for a package. */
export function defaultFrontFor(idOrPkg) {
  return getPackage(idOrPkg).defaultFront || 'over';
}

function makePlayer(s, usedNums, spareIdx, over) {
  const o = over || {};
  const archetype = o.archetype || (getArchetype(s.archetype) ? s.archetype : defaultArchetypeFor(s.pos, s.id));
  let num = Number.isFinite(o.num) ? o.num : s.num;
  if (!num || usedNums[num]) {
    const start = unitOf(s) === 'DL' ? 90 : unitOf(s) === 'LB' ? 40 : 20;
    num = start;
    while (usedNums[num]) num++;
  }
  usedNums[num] = true;
  return {
    id: s.id, pos: s.pos, label: o.label || s.label, num,
    name: o.name || s.name || SPARE_NAMES[spareIdx % SPARE_NAMES.length],
    archetype, attrs: makeAttrs(archetype, o.attrs), body: makeBody(archetype, o.body),
    align: { dx: 0, dy: 0 }, assignment: null,
  };
}

/**
 * Fresh DefPlayer x 11 for a package (id / alias / package object / custom definition).
 * `opts.overrides[id]` may set archetype, attrs (partial), body (partial), name, num, label.
 * Fully deterministic: names and numbers come from fixed tables. `align` and `assignment` are filled by applyDefense.
 */
export function buildRoster(idOrPkg, opts) {
  const p = getPackage(idOrPkg);
  const overrides = (opts && opts.overrides) || {};
  const used = {};
  const out = [];
  let spare = 0;
  for (const s of p.slots) {
    if (!s.name) spare++;
    out.push(makePlayer(s, used, spare, overrides[s.id]));
  }
  return out;
}

/**
 * Make `players` match a package while keeping any existing player whose id is still in the package (so edited
 * attributes survive a coverage or front change). Returns a new array in package slot order.
 */
export function syncRoster(players, idOrPkg) {
  const p = getPackage(idOrPkg);
  const have = {};
  if (Array.isArray(players)) for (const pl of players) if (pl && pl.id && !have[pl.id]) have[pl.id] = pl;
  const used = {};
  for (const s of p.slots) if (have[s.id] && Number.isFinite(have[s.id].num)) used[have[s.id].num] = true;
  const out = [];
  let spare = 0;
  for (const s of p.slots) {
    if (have[s.id]) {
      const pl = have[s.id];
      if (!pl.align) pl.align = { dx: 0, dy: 0 };
      if (pl.assignment === undefined) pl.assignment = null;
      out.push(pl);
    } else {
      if (!s.name) spare++;
      out.push(makePlayer(s, used, spare));
    }
  }
  return out;
}

/** True when `players` is exactly the package's 11 ids. */
export function rosterMatches(players, idOrPkg) {
  const p = getPackage(idOrPkg);
  if (!Array.isArray(players) || players.length !== p.slots.length) return false;
  const ids = {};
  for (const pl of players) if (pl && pl.id) ids[pl.id] = true;
  for (const s of p.slots) if (!ids[s.id]) return false;
  return true;
}

/** Counts by unit for any defender list: {dl, lb, db}. */
export function countUnits(players) {
  const c = { dl: 0, lb: 0, db: 0 };
  for (const p of players) {
    const u = unitOf(p);
    if (u === 'DL') c.dl++;
    else if (u === 'LB') c.lb++;
    else c.db++;
  }
  return c;
}
