// GRIDIRON LAB - playbook import / export documents (feature "playbook"). Pure: no DOM, no storage.
//
// File format (JSON), schema 1:
//   one play     { app: 'gridiron-lab', kind: 'play',     schema: 1, exportedAt, name, folder, tags, play: PlayConfig }
//   a playbook   { app: 'gridiron-lab', kind: 'playbook', schema: 1, exportedAt, name,
//                  plays: [{ name, folder, tags, createdAt, updatedAt, play: PlayConfig }] }
// Schema 0 is "no envelope": a bare PlayConfig, a bare array of PlayConfigs, or { plays: [...] } without `app` - what a
// hand-written file or an early build would hold. MIGRATIONS[n] upgrades a schema-n document to schema n + 1; a file
// is walked up the chain until it reaches EXCHANGE_SCHEMA, so the next format change only adds one function here.
//
// An imported file is untrusted. Every play must look like a play BEFORE normalizePlay is allowed to fill in defaults
// (normalizePlay would happily turn `{}` into the demo play), and must pass the engine's validatePlay afterwards.
// Nothing here touches the library: parseImportText returns a result, mergeImport returns a NEW library.

import { normalizePlay, validatePlay, clonePlay, normalizeLosses, PLAY_VERSION } from '../../../offense/playbuilder.js';
import { addPlay, cleanName, cleanFolder, cleanTags } from './library.js';

export const APP_ID = 'gridiron-lab';
export const EXCHANGE_SCHEMA = 1;
/** Largest text accepted when importing, in characters. A 500-play playbook is about 9 million. */
export const MAX_IMPORT_CHARS = 12000000;
export const MAX_IMPORT_PLAYS = 1000;

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// ---------------------------------------------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------------------------------------------

/** Document for one play. meta: { name, folder, tags }; `now` = Date.now() of the caller (kept out for purity). */
export function exportPlayDoc(play, meta, now) {
  const m = meta || {};
  const name = cleanName(m.name || (play && play.name));
  return {
    app: APP_ID,
    kind: 'play',
    schema: EXCHANGE_SCHEMA,
    exportedAt: Number.isFinite(now) ? new Date(now).toISOString() : null,
    name,
    folder: cleanFolder(m.folder),
    tags: cleanTags(m.tags !== undefined ? m.tags : play && play.tags),
    play: clonePlay(play),
  };
}

/** Document for a whole library. meta: { name } */
export function exportLibraryDoc(lib, meta, now) {
  const m = meta || {};
  return {
    app: APP_ID,
    kind: 'playbook',
    schema: EXCHANGE_SCHEMA,
    exportedAt: Number.isFinite(now) ? new Date(now).toISOString() : null,
    name: cleanName(m.name, 'My playbook'),
    plays: lib.plays.map((e) => ({
      name: e.name, folder: e.folder, tags: e.tags.slice(), createdAt: e.createdAt, updatedAt: e.updatedAt, play: clonePlay(e.play),
    })),
  };
}

/** JSON text of a document. Pretty for files people may open, compact for the clipboard / links. */
export function serializeDoc(doc, pretty) {
  return pretty ? JSON.stringify(doc, null, 2) : JSON.stringify(doc);
}

// ---------------------------------------------------------------------------------------------------------------
// Schema detection and migration
// ---------------------------------------------------------------------------------------------------------------

function looksLikeBarePlay(v) {
  return isObj(v) && (isObj(v.offense) || isObj(v.defense)) && v.app === undefined && v.kind === undefined;
}

/** schema 0 (no envelope) -> schema 1. */
function migrate0(doc) {
  if (Array.isArray(doc)) return { app: APP_ID, kind: 'playbook', schema: 1, exportedAt: null, name: 'Imported playbook', plays: doc.map((p) => (isObj(p) && isObj(p.play) ? p : { play: p })) };
  if (isObj(doc) && Array.isArray(doc.plays)) {
    return { app: APP_ID, kind: 'playbook', schema: 1, exportedAt: null, name: typeof doc.name === 'string' ? doc.name : 'Imported playbook', plays: doc.plays.map((p) => (isObj(p) && isObj(p.play) ? p : { play: p })) };
  }
  if (isObj(doc) && isObj(doc.play)) return { app: APP_ID, kind: 'play', schema: 1, exportedAt: null, name: doc.name, folder: doc.folder, tags: doc.tags, play: doc.play };
  return { app: APP_ID, kind: 'play', schema: 1, exportedAt: null, name: isObj(doc) ? doc.name : undefined, folder: '', tags: isObj(doc) ? doc.tags : undefined, play: doc };
}

/** Upgrade steps: MIGRATIONS[n](doc) returns the schema n + 1 document. Add a step when EXCHANGE_SCHEMA is raised. */
export const MIGRATIONS = Object.freeze({ 0: migrate0 });

/** Which schema is this parsed JSON value? -> number, or null when it is not one of our documents at all. */
export function detectSchema(value) {
  if (Array.isArray(value)) return 0;
  if (!isObj(value)) return null;
  if (value.app === undefined) {
    if (looksLikeBarePlay(value) || Array.isArray(value.plays) || isObj(value.play)) return 0;
    return null;
  }
  if (value.app !== APP_ID) return null;
  const s = value.schema;
  return Number.isInteger(s) && s >= 0 ? s : null;
}

/**
 * Walk a document up to `target`. -> { ok: true, doc, from, steps } | { ok: false, error }.
 * `migrations` and `target` are parameters so the chain can be tested with future schemas.
 */
export function migrateDoc(value, migrations, target) {
  const steps = migrations || MIGRATIONS;
  const want = Number.isInteger(target) ? target : EXCHANGE_SCHEMA;
  const from = detectSchema(value);
  if (from === null) {
    return { ok: false, error: 'This JSON is not a GRIDIRON LAB play or playbook. Export a play from the Share tab to see what a valid file looks like.' };
  }
  if (from > want) {
    return { ok: false, error: `This file was made by a newer version of GRIDIRON LAB (file format ${from}; this version reads up to format ${want}). Update the app, then import it again.` };
  }
  let doc = value;
  let n = 0;
  for (let s = from; s < want; s++) {
    const fn = steps[s];
    if (typeof fn !== 'function') return { ok: false, error: `This file uses the old file format ${s}, and this version can no longer upgrade it.` };
    try {
      doc = fn(doc);
    } catch (err) {
      return { ok: false, error: `The file could not be upgraded from format ${s}: ${err && err.message ? err.message : err}.` };
    }
    if (!isObj(doc)) return { ok: false, error: `The file could not be upgraded from format ${s}.` };
    doc = { ...doc, schema: s + 1 };
    n++;
  }
  return { ok: true, doc, from, steps: n };
}

// ---------------------------------------------------------------------------------------------------------------
// Checking one play
// ---------------------------------------------------------------------------------------------------------------

/** Plain-English problems that mean "this is not a usable play" before any default is filled in. */
export function checkPlayShape(raw) {
  if (!isObj(raw)) return ['it is not a play object'];
  const problems = [];
  if (typeof raw.version === 'number' && raw.version > PLAY_VERSION) {
    problems.push(`it uses play format ${raw.version}, which is newer than this version of the app understands (${PLAY_VERSION})`);
  }
  const off = raw.offense;
  if (!isObj(off)) problems.push('the offense is missing');
  else if (!Array.isArray(off.players)) problems.push('the offense has no player list');
  else if (off.players.length !== 11) problems.push(`the offense has ${off.players.length} players instead of 11`);
  else {
    // normalizePlay REBUILDS the offense from the formation when the roster has a repeated id or not exactly one
    // quarterback. For an imported file that would swap the sender's design for a stock one, so refuse it here.
    const seen = {};
    let qbs = 0;
    let ok = true;
    for (let i = 0; i < off.players.length && ok; i++) {
      const p = off.players[i];
      if (!isObj(p) || typeof p.id !== 'string' || !p.id) {
        problems.push(`offensive player ${i + 1} has no id`);
        ok = false;
      } else if (!isObj(p.align) || !Number.isFinite(p.align.dx) || !Number.isFinite(p.align.dy)) {
        problems.push(`offensive player ${p.id} has no position on the field`);
        ok = false;
      } else if (seen[p.id]) {
        problems.push(`two offensive players share the id ${p.id}`);
        ok = false;
      } else {
        seen[p.id] = true;
        if (p.pos === 'QB') qbs++;
      }
    }
    if (ok && qbs !== 1) problems.push(`the offense has ${qbs} quarterbacks instead of exactly one`);
  }
  const def = raw.defense;
  if (!isObj(def)) problems.push('the defense is missing');
  else if (typeof def.coverageId !== 'string' || !def.coverageId) problems.push('the defense has no coverage');
  if (raw.situation !== undefined && !isObj(raw.situation)) problems.push('the situation (down, distance, ball spot) is damaged');
  return problems;
}

function sentence(list) {
  if (list.length === 1) return list[0];
  return `${list[0]} (and ${list.length - 1} more problem${list.length > 2 ? 's' : ''})`;
}

/**
 * Check one untrusted play value. -> { ok: true, play (normalized PlayConfig), warnings } | { ok: false, error }.
 * A formation the rule book forbids is only a warning: the play opens, and Run explains what to fix.
 */
export function importPlayValue(raw) {
  const shape = checkPlayShape(raw);
  if (shape.length) return { ok: false, error: sentence(shape) };
  let play;
  try {
    play = normalizePlay(raw);
  } catch (err) {
    return { ok: false, error: `it could not be read (${err && err.message ? err.message : err})` };
  }
  let problems;
  try {
    problems = validatePlay(play);
  } catch (err) {
    return { ok: false, error: `it could not be checked (${err && err.message ? err.message : err})` };
  }
  const hard = problems.filter((p) => !/^illegal formation:/.test(p));
  if (hard.length) return { ok: false, error: sentence(hard) };
  let losses = [];
  try {
    losses = normalizeLosses(raw);
  } catch (err) {
    losses = [];
  }
  return { ok: true, play, warnings: problems.concat(losses) };
}

// ---------------------------------------------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------------------------------------------

function describeJsonError(err, text) {
  const t = text.trim();
  const first = t[0];
  let hint = 'If you pasted it, make sure you copied all of it.';
  if (first !== '{' && first !== '[') hint = 'A GRIDIRON LAB file starts with { - this text starts with something else.';
  else if ((first === '{' && t[t.length - 1] !== '}') || (first === '[' && t[t.length - 1] !== ']')) hint = 'The end of the text is missing - it looks cut off. Copy or download it again.';
  return `This is not valid JSON, so it cannot be opened. ${hint} (${err && err.message ? err.message : 'parse error'})`;
}

/**
 * Parse import text. -> ImportResult:
 *   { ok: true, kind: 'play' | 'playbook', name, entries: [{ name, folder, tags, createdAt, updatedAt, play }],
 *     skipped: [{ name, reason }], warnings: [text], migratedFrom: schema | null }
 *   { ok: false, error: 'plain English' }
 * A single play that fails is an error. In a playbook the bad plays are skipped and listed; it is an error only when
 * no play survives.
 */
export function parseImportText(text, opts) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'There is nothing to import: the text is empty.' };
  if (text.length > MAX_IMPORT_CHARS) return { ok: false, error: `This file is too large to bring in: ${Math.round(text.length / 1e6)} million characters; the limit is ${MAX_IMPORT_CHARS / 1e6} million.` };
  let value;
  try {
    value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (err) {
    return { ok: false, error: describeJsonError(err, text) };
  }
  return parseImportValue(value, opts);
}

/** Same as parseImportText for an already parsed JSON value. opts: { migrations, target } (tests). */
export function parseImportValue(value, opts) {
  const o = opts || {};
  const mig = migrateDoc(value, o.migrations, o.target);
  if (!mig.ok) return mig;
  const doc = mig.doc;
  const migratedFrom = mig.steps > 0 ? mig.from : null;
  if (doc.kind === 'play') {
    const label = typeof doc.name === 'string' && doc.name ? doc.name : isObj(doc.play) && typeof doc.play.name === 'string' ? doc.play.name : 'this file';
    const res = importPlayValue(doc.play);
    if (!res.ok) return { ok: false, error: `The play "${label}" cannot be opened: ${res.error}.` };
    const name = cleanName(doc.name || res.play.name);
    return {
      ok: true, kind: 'play', name, migratedFrom, skipped: [],
      warnings: res.warnings.map((w) => `${name}: ${w}`),
      entries: [{ name, folder: cleanFolder(doc.folder), tags: cleanTags(doc.tags !== undefined ? doc.tags : res.play.tags), createdAt: null, updatedAt: null, play: res.play }],
    };
  }
  if (doc.kind === 'playbook') {
    if (!Array.isArray(doc.plays)) return { ok: false, error: 'This playbook file has no list of plays.' };
    if (doc.plays.length === 0) return { ok: false, error: 'This playbook file is empty: it has no plays.' };
    if (doc.plays.length > MAX_IMPORT_PLAYS) return { ok: false, error: `This playbook has ${doc.plays.length} plays; at most ${MAX_IMPORT_PLAYS} can be imported at once.` };
    const entries = [];
    const skipped = [];
    const warnings = [];
    for (let i = 0; i < doc.plays.length; i++) {
      const item = doc.plays[i];
      const rawPlay = isObj(item) ? item.play : undefined;
      const label = isObj(item) && typeof item.name === 'string' && item.name ? item.name : isObj(rawPlay) && typeof rawPlay.name === 'string' && rawPlay.name ? rawPlay.name : `Play ${i + 1}`;
      const res = importPlayValue(rawPlay);
      if (!res.ok) {
        skipped.push({ name: label, reason: res.error });
        continue;
      }
      const name = cleanName(isObj(item) && item.name ? item.name : res.play.name);
      for (const w of res.warnings) warnings.push(`${name}: ${w}`);
      entries.push({
        name,
        folder: cleanFolder(item.folder),
        tags: cleanTags(item.tags !== undefined ? item.tags : res.play.tags),
        createdAt: Number.isFinite(item.createdAt) ? item.createdAt : null,
        updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : null,
        play: res.play,
      });
    }
    if (entries.length === 0) {
      return { ok: false, error: `None of the ${doc.plays.length} plays in this playbook can be opened. First problem: "${skipped[0].name}" - ${skipped[0].reason}.` };
    }
    return { ok: true, kind: 'playbook', name: cleanName(doc.name, 'Imported playbook'), entries, skipped, warnings, migratedFrom };
  }
  return { ok: false, error: `This GRIDIRON LAB file holds "${String(doc.kind)}", which is not a play or a playbook.` };
}

/**
 * Add the entries of a successful import to a library. opts: { now, folder (used for entries without one) }.
 * -> { library, added: [Entry] }. Names that already exist get a number ("Mesh (2)"); nothing is overwritten.
 * A failed result returns the SAME library object and no entries.
 */
export function mergeImport(lib, result, opts) {
  if (!result || !result.ok) return { library: lib, added: [] };
  const o = opts || {};
  const now = Number.isFinite(o.now) ? o.now : 0;
  let library = lib;
  const added = [];
  for (const e of result.entries) {
    const r = addPlay(library, e.play, {
      name: e.name, folder: e.folder || o.folder || '', tags: e.tags, now,
      createdAt: Number.isFinite(e.createdAt) ? e.createdAt : now, updatedAt: Number.isFinite(e.updatedAt) ? e.updatedAt : now,
    });
    library = r.library;
    added.push(r.entry);
  }
  return { library, added };
}

/** One paragraph that tells the user what an import did (or will do). */
export function describeImport(result) {
  if (!result) return '';
  if (!result.ok) return result.error;
  const n = result.entries.length;
  const parts = [result.kind === 'play' ? `1 play: "${result.entries[0].name}"` : `${n} play${n === 1 ? '' : 's'} from "${result.name}"`];
  if (result.skipped.length) parts.push(`${result.skipped.length} skipped (${result.skipped.slice(0, 2).map((s) => `"${s.name}": ${s.reason}`).join('; ')}${result.skipped.length > 2 ? '; ...' : ''})`);
  if (result.warnings.length) parts.push(`${result.warnings.length} warning${result.warnings.length === 1 ? '' : 's'} (${result.warnings[0]})`);
  if (result.migratedFrom !== null) parts.push('upgraded from an older file format');
  return parts.join(' - ');
}
