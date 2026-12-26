// GRIDIRON LAB - playbook library model (feature "playbook"). Pure data functions, no DOM, no storage.
//
//   Library = { schema: 1, plays: [Entry] }
//   Entry   = { id, name, folder ('' = no folder), tags: [text], createdAt, updatedAt (ms), parentId (the entry this
//               one was branched from, or null), play: PlayConfig }
//
// Every function returns a NEW library (the input is never mutated), so "did it change" is `===` and a failed
// operation can simply be dropped. The library only stores PlayConfigs - never simulation results.

import { clonePlay } from '../../../offense/playbuilder.js';

export const LIBRARY_SCHEMA = 1;
export const NAME_MAX = 80;
export const FOLDER_MAX = 40;
export const TAG_MAX = 24;
export const TAGS_MAX = 12;

export const SORTS = Object.freeze([
  Object.freeze({ id: 'updated', label: 'Last changed' }),
  Object.freeze({ id: 'created', label: 'Newest first' }),
  Object.freeze({ id: 'name', label: 'Name (A to Z)' }),
  Object.freeze({ id: 'concept', label: 'Concept' }),
  Object.freeze({ id: 'coverage', label: 'Coverage' }),
]);

export function emptyLibrary() {
  return { schema: LIBRARY_SCHEMA, plays: [] };
}

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Trim, collapse whitespace, cut to `max`; `fallback` when nothing is left. */
export function cleanText(value, max, fallback) {
  const s = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
  return s || fallback || '';
}

export function cleanName(value, fallback) {
  return cleanText(value, NAME_MAX, fallback || 'Untitled play');
}

export function cleanFolder(value) {
  return cleanText(value, FOLDER_MAX, '');
}

/** Tags from an array or from "red zone, 3rd down" text: trimmed, de-duplicated (case-insensitive), at most 12. */
export function cleanTags(value) {
  const src = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,;\n]/) : [];
  const out = [];
  const seen = {};
  for (let i = 0; i < src.length && out.length < TAGS_MAX; i++) {
    const t = cleanText(src[i], TAG_MAX, '').replace(/^#+/, '').trim();
    const k = t.toLowerCase();
    if (!t || seen[k]) continue;
    seen[k] = true;
    out.push(t);
  }
  return out;
}

/** JSON text with object keys sorted: equal plays give equal text whatever order their fields were written in. */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) return 'null';
    const s = JSON.stringify(value);
    return s === undefined ? 'null' : s;
  }
  if (Array.isArray(value)) {
    let out = '[';
    for (let i = 0; i < value.length; i++) out += (i ? ',' : '') + stableStringify(value[i]);
    return `${out}]`;
  }
  const keys = Object.keys(value).sort();
  let out = '{';
  let first = true;
  for (let i = 0; i < keys.length; i++) {
    const v = value[keys[i]];
    if (v === undefined || typeof v === 'function') continue;
    out += `${first ? '' : ','}${JSON.stringify(keys[i])}:${stableStringify(v)}`;
    first = false;
  }
  return `${out}}`;
}

/** Same design? Compares everything the engine reads; the display name and tags are ignored when `ignoreMeta`. */
export function samePlay(a, b, ignoreMeta) {
  if (a === b) return true;
  if (!isObj(a) || !isObj(b)) return false;
  if (!ignoreMeta) return stableStringify(a) === stableStringify(b);
  return stableStringify({ ...a, name: '', tags: [] }) === stableStringify({ ...b, name: '', tags: [] });
}

export function findEntry(lib, id) {
  if (!lib || typeof id !== 'string') return null;
  for (let i = 0; i < lib.plays.length; i++) if (lib.plays[i].id === id) return lib.plays[i];
  return null;
}

/** "Mesh" -> "Mesh (2)" when another entry already uses the name (case-insensitive). */
export function uniqueName(lib, name, exceptId) {
  const base = cleanName(name);
  const taken = {};
  for (let i = 0; i < lib.plays.length; i++) if (lib.plays[i].id !== exceptId) taken[lib.plays[i].name.toLowerCase()] = true;
  if (!taken[base.toLowerCase()]) return base;
  const m = /^(.*?)\s*\((\d+)\)$/.exec(base);
  const stem = (m ? m[1] : base).slice(0, NAME_MAX - 6);
  for (let n = m ? Number(m[2]) + 1 : 2; n < 10000; n++) {
    const cand = `${stem} (${n})`;
    if (!taken[cand.toLowerCase()]) return cand;
  }
  return `${stem} (${Date.now()})`;
}

/** An id no entry uses yet. Deterministic for a given library and clock value. */
export function makeEntryId(lib, now) {
  const stamp = Math.max(0, Math.floor(Number.isFinite(now) ? now : 0)).toString(36);
  for (let n = lib.plays.length + 1; ; n++) {
    const id = `pb-${stamp}-${n.toString(36)}`;
    if (!findEntry(lib, id)) return id;
  }
}

function storedPlay(play, name, tags) {
  const p = clonePlay(play);
  p.name = name;
  p.tags = tags.slice();
  return p;
}

/**
 * Add a play as a new entry. meta: { name, folder, tags, now, parentId, createdAt, updatedAt }.
 * -> { library, entry }. The name is made unique; the stored play carries the entry's name and tags.
 */
export function addPlay(lib, play, meta) {
  const m = meta || {};
  const now = Number.isFinite(m.now) ? m.now : 0;
  const name = uniqueName(lib, m.name || (play && play.name));
  const tags = cleanTags(m.tags !== undefined ? m.tags : play && play.tags);
  const entry = {
    id: makeEntryId(lib, now),
    name,
    folder: cleanFolder(m.folder),
    tags,
    createdAt: Number.isFinite(m.createdAt) ? m.createdAt : now,
    updatedAt: Number.isFinite(m.updatedAt) ? m.updatedAt : now,
    parentId: typeof m.parentId === 'string' && m.parentId ? m.parentId : null,
    play: storedPlay(play, name, tags),
  };
  return { library: { schema: LIBRARY_SCHEMA, plays: lib.plays.concat([entry]) }, entry };
}

function replaceEntry(lib, id, fn) {
  let out = null;
  const plays = lib.plays.map((e) => {
    if (e.id !== id) return e;
    out = fn(e);
    return out;
  });
  return out ? { library: { schema: LIBRARY_SCHEMA, plays }, entry: out } : null;
}

/** Overwrite the play of an existing entry (Save). -> { library, entry } or null when the id is unknown. */
export function updateEntryPlay(lib, id, play, now) {
  return replaceEntry(lib, id, (e) => ({ ...e, updatedAt: Number.isFinite(now) ? now : e.updatedAt, play: storedPlay(play, e.name, e.tags) }));
}

/** Rename an entry (the stored play is renamed with it). */
export function renameEntry(lib, id, name, now) {
  if (!findEntry(lib, id)) return null;
  const next = uniqueName(lib, name, id);
  return replaceEntry(lib, id, (e) => ({ ...e, name: next, updatedAt: Number.isFinite(now) ? now : e.updatedAt, play: storedPlay(e.play, next, e.tags) }));
}

/** Change folder and / or tags. patch: { folder?, tags? } */
export function setEntryMeta(lib, id, patch, now) {
  const p = patch || {};
  return replaceEntry(lib, id, (e) => {
    const tags = p.tags !== undefined ? cleanTags(p.tags) : e.tags;
    return {
      ...e,
      folder: p.folder !== undefined ? cleanFolder(p.folder) : e.folder,
      tags,
      updatedAt: Number.isFinite(now) ? now : e.updatedAt,
      play: storedPlay(e.play, e.name, tags),
    };
  });
}

/** Branch an entry: an independent copy ("Mesh (2)") that remembers where it came from. */
export function duplicateEntry(lib, id, now, name) {
  const src = findEntry(lib, id);
  if (!src) return null;
  return addPlay(lib, src.play, { name: name || src.name, folder: src.folder, tags: src.tags, now, parentId: src.id });
}

export function removeEntry(lib, id) {
  if (!findEntry(lib, id)) return null;
  return { library: { schema: LIBRARY_SCHEMA, plays: lib.plays.filter((e) => e.id !== id) } };
}

export function listFolders(lib) {
  const seen = {};
  for (let i = 0; i < lib.plays.length; i++) if (lib.plays[i].folder) seen[lib.plays[i].folder] = true;
  return Object.keys(seen).sort((a, b) => a.localeCompare(b));
}

export function listTags(lib) {
  const seen = {};
  for (let i = 0; i < lib.plays.length; i++) for (const t of lib.plays[i].tags) if (!seen[t.toLowerCase()]) seen[t.toLowerCase()] = t;
  return Object.keys(seen).sort().map((k) => seen[k]);
}

/** What a list row shows about the play (ids only; the UI turns them into labels). */
export function entrySummary(entry) {
  const p = entry && isObj(entry.play) ? entry.play : {};
  const o = isObj(p.offense) ? p.offense : {};
  const d = isObj(p.defense) ? p.defense : {};
  return {
    formationId: typeof o.formationId === 'string' ? o.formationId : '',
    personnel: typeof o.personnel === 'string' ? o.personnel : '',
    conceptId: typeof o.conceptId === 'string' ? o.conceptId : '',
    defPersonnel: typeof d.personnel === 'string' ? d.personnel : '',
    coverageId: typeof d.coverageId === 'string' ? d.coverageId : '',
  };
}

/**
 * Filter and sort. opts: { query (words; every word must appear in the name, folder, tags, formation, concept or
 * coverage), folder (exact; '' = all, '\u0000none' = entries without a folder), tag, sort (SORTS id) }.
 */
export const NO_FOLDER = '\u0000none';

export function queryLibrary(lib, opts) {
  const o = opts || {};
  const words = cleanText(o.query, 200, '').toLowerCase().split(' ').filter(Boolean);
  const tag = typeof o.tag === 'string' ? o.tag.toLowerCase() : '';
  const rows = [];
  for (let i = 0; i < lib.plays.length; i++) {
    const e = lib.plays[i];
    if (o.folder === NO_FOLDER) {
      if (e.folder) continue;
    } else if (o.folder && e.folder !== o.folder) continue;
    if (tag && !e.tags.some((t) => t.toLowerCase() === tag)) continue;
    const s = entrySummary(e);
    if (words.length) {
      const hay = `${e.name} ${e.folder} ${e.tags.join(' ')} ${s.formationId} ${s.conceptId} ${s.coverageId} ${s.defPersonnel} ${s.personnel}`.toLowerCase().replace(/_/g, ' ');
      if (!words.every((w) => hay.indexOf(w) >= 0)) continue;
    }
    rows.push({ e, s, i });
  }
  const byName = (a, b) => a.e.name.localeCompare(b.e.name, undefined, { numeric: true, sensitivity: 'base' }) || a.i - b.i;
  const sort = o.sort || 'updated';
  rows.sort((a, b) => {
    if (sort === 'name') return byName(a, b);
    if (sort === 'created') return b.e.createdAt - a.e.createdAt || byName(a, b);
    if (sort === 'concept') return a.s.conceptId.localeCompare(b.s.conceptId) || byName(a, b);
    if (sort === 'coverage') return a.s.coverageId.localeCompare(b.s.coverageId) || byName(a, b);
    return b.e.updatedAt - a.e.updatedAt || byName(a, b);
  });
  return rows.map((r) => r.e);
}

/**
 * Repair whatever came out of storage. `checkPlay(raw) -> { ok, play } | { ok: false }` validates one stored play
 * (exchange.js importPlayValue). -> { library, dropped } where `dropped` counts the entries that could not be read.
 */
export function normalizeLibrary(raw, checkPlay) {
  const lib = emptyLibrary();
  let dropped = 0;
  const list = isObj(raw) && Array.isArray(raw.plays) ? raw.plays : [];
  const seen = {};
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!isObj(e) || !isObj(e.play)) {
      dropped++;
      continue;
    }
    const res = typeof checkPlay === 'function' ? checkPlay(e.play) : { ok: true, play: e.play };
    if (!res || !res.ok) {
      dropped++;
      continue;
    }
    let id = typeof e.id === 'string' && e.id && !seen[e.id] ? e.id : makeEntryId(lib, i);
    while (seen[id]) id = `${id}x`;
    seen[id] = true;
    const name = cleanName(e.name || res.play.name);
    const tags = cleanTags(e.tags);
    lib.plays.push({
      id,
      name,
      folder: cleanFolder(e.folder),
      tags,
      createdAt: Number.isFinite(e.createdAt) ? e.createdAt : 0,
      updatedAt: Number.isFinite(e.updatedAt) ? e.updatedAt : Number.isFinite(e.createdAt) ? e.createdAt : 0,
      parentId: typeof e.parentId === 'string' && e.parentId ? e.parentId : null,
      play: storedPlay(res.play, name, tags),
    });
  }
  return { library: lib, dropped };
}

/** Characters the library takes in storage (browsers allow roughly 5 million per site). */
export function librarySize(lib) {
  return JSON.stringify(lib).length;
}
