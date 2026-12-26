// GRIDIRON LAB - labels for the undo / redo history (feature "playbook"). Pure, no DOM.
//
// The store keeps undo history as a list of whole plays (state.history = { undo: [play], redo: [play] }), not as a
// list of named commands. A label is therefore DERIVED: describeChange(before, after) compares two plays and says
// what is different. That labels every edit, whichever panel, gesture or keyboard shortcut made it - nothing has to
// remember to pass a label, and an action added later is labelled without touching this file (worst case "Edit play").

import { getFormation } from '../../../offense/formations.js';
import { getConcept, protectionLabel } from '../../../offense/concepts.js';
import { getCoverage } from '../../../defense/coverages.js';
import { getPackage } from '../../../defense/personnel.js';

const ORD = ['', '1st', '2nd', '3rd', '4th'];

const SITUATION_LABELS = Object.freeze({
  down: 'down', distance: 'distance', losX: 'ball spot', ballY: 'hash', quarter: 'quarter', clockSec: 'clock', scoreDiff: 'score',
  timeoutsOff: 'offense timeouts', timeoutsDef: 'defense timeouts', offAggression: 'offense aggression', defAggression: 'defense aggression',
  fatigue: 'fatigue', weather: 'weather',
});

const DEFENSE_LABELS = Object.freeze({
  frontId: 'Front', disguiseId: 'Disguise', cushion: 'Cushion', cornerLeverage: 'Corner leverage', safetyDepth: 'Safety depth', pressLevel: 'Press',
});

const QB_LABELS = Object.freeze({
  dropType: 'drop', progressionMode: 'read style', aggressiveness: 'aggressiveness', riskTolerance: 'risk tolerance', minSeparation: 'minimum separation',
  anticipation: 'anticipation',
});

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function same(a, b) {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function words(id) {
  return String(id === null || id === undefined ? 'none' : id).replace(/_/g, ' ');
}

function short(v) {
  if (typeof v === 'number') return String(Math.round(v * 100) / 100);
  return words(v);
}

function changedKeys(a, b, skip) {
  const x = isObj(a) ? a : {};
  const y = isObj(b) ? b : {};
  const out = [];
  const seen = {};
  for (const k of Object.keys(x).concat(Object.keys(y))) {
    if (seen[k] || (skip && skip.indexOf(k) >= 0)) continue;
    seen[k] = true;
    if (!same(x[k], y[k])) out.push(k);
  }
  return out;
}

function listIds(ids, max) {
  const n = max || 3;
  return ids.length <= n ? ids.join(', ') : `${ids.slice(0, n).join(', ')} +${ids.length - n}`;
}

function byId(players) {
  const m = {};
  if (Array.isArray(players)) for (const p of players) if (isObj(p) && typeof p.id === 'string') m[p.id] = p;
  return m;
}

function attrPart(id, a, b) {
  const keys = changedKeys(a.attrs, b.attrs);
  if (keys.length === 1) return `Rating: ${id} ${keys[0].toUpperCase()} ${short(a.attrs[keys[0]])} \u2192 ${short(b.attrs[keys[0]])}`;
  return `Ratings: ${id} (${keys.length} changed)`;
}

function routePart(id, a, b) {
  const pa = isObj(a.route) && Array.isArray(a.route.points) ? a.route.points : null;
  const pb = isObj(b.route) && Array.isArray(b.route.points) ? b.route.points : null;
  if (!pa && pb) return `New route: ${id}`;
  if (pa && !pb) return `Remove route: ${id}`;
  if (pa && pb) {
    if (pb.length > pa.length) return `Add route point: ${id}`;
    if (pb.length < pa.length) return `Remove route point: ${id}`;
    if (!same(pa, pb)) {
      const moved = pa.some((p, i) => p.dx !== pb[i].dx || p.dy !== pb[i].dy);
      return moved ? `Reshape route: ${id}` : `Route break style: ${id}`;
    }
  }
  const keys = changedKeys(a.route, b.route, ['points']);
  if (keys.length === 1 && keys[0] === 'releaseDelay') return `Release delay: ${id} ${short(b.route.releaseDelay || 0)}s`;
  return `Route settings: ${id}`;
}

/** Parts for the players of one side. `derived` = keys that follow from other settings (defender alignment). */
function playerParts(before, after, derived) {
  const A = byId(before);
  const B = byId(after);
  const moved = [];
  const parts = [];
  for (const id of Object.keys(B)) {
    const a = A[id];
    const b = B[id];
    if (!a) continue;
    if (same(a, b)) continue;
    const keys = changedKeys(a, b, derived);
    const newType = keys.indexOf('archetype') >= 0; // a new archetype brings its own ratings and size
    for (const k of keys) {
      if (newType && (k === 'attrs' || k === 'body')) continue;
      if (k === 'align') moved.push(id);
      else if (k === 'route') parts.push(routePart(id, a, b));
      else if (k === 'attrs') parts.push(attrPart(id, a, b));
      else if (k === 'role') parts.push(`Job: ${id} \u2192 ${words(b.role)}`);
      else if (k === 'motion') parts.push(b.motion ? `Motion: ${id}` : `Remove motion: ${id}`);
      else if (k === 'archetype') parts.push(`Archetype: ${id} \u2192 ${words(b.archetype)}`);
      else if (k === 'body') parts.push(`Size: ${id}`);
      else if (k === 'block') parts.push(`Blocking rule: ${id}`);
      else if (k === 'name' || k === 'num' || k === 'label') parts.push(`Player card: ${id}`);
      else if (k === 'onLine') { /* follows the alignment */ } else parts.push(`Player ${id}: ${words(k)}`);
    }
  }
  if (moved.length) parts.unshift(`Move ${listIds(moved)}`);
  return parts;
}

function situationPart(a, b) {
  const keys = changedKeys(a, b);
  if (keys.length === 0) return null;
  const dd = keys.indexOf('down') >= 0 || keys.indexOf('distance') >= 0;
  if (dd && isObj(b)) {
    const rest = keys.filter((k) => k !== 'down' && k !== 'distance');
    return `Situation: ${ORD[b.down] || b.down} & ${short(b.distance)}${rest.length ? ` + ${listIds(rest.map((k) => SITUATION_LABELS[k] || words(k)), 2)}` : ''}`;
  }
  return `Situation: ${listIds(keys.map((k) => SITUATION_LABELS[k] || words(k)))}`;
}

function sectionsChanged(a, b) {
  let n = 0;
  for (const k of ['situation', 'variance', 'params', 'seed']) if (!same(a[k], b[k])) n++;
  const oa = isObj(a.offense) ? a.offense : {};
  const ob = isObj(b.offense) ? b.offense : {};
  if (oa.formationId !== ob.formationId) n++;
  if (oa.conceptId !== ob.conceptId) n++;
  if (!same(oa.qb, ob.qb)) n++;
  const da = isObj(a.defense) ? a.defense : {};
  const db = isObj(b.defense) ? b.defense : {};
  if (da.coverageId !== db.coverageId) n++;
  if (da.personnel !== db.personnel) n++;
  return n;
}

/**
 * What changed between two plays, as a short label: "Coverage: Tampa 2", "Move Z", "Add route point: H",
 * "Rating: X SPD 88 -> 93". At most two causes are named ("Formation: ... + Concept: ..."). Never empty.
 */
export function describeChange(before, after) {
  if (!isObj(before) || !isObj(after)) return 'Edit play';
  if (before === after || same(before, after)) return 'No change';
  const oa = isObj(before.offense) ? before.offense : {};
  const ob = isObj(after.offense) ? after.offense : {};
  const da = isObj(before.defense) ? before.defense : {};
  const db = isObj(after.defense) ? after.defense : {};

  // A different play altogether (loaded from the playbook, imported, reset).
  if (before.id !== after.id || sectionsChanged(before, after) >= 4) return `Open play: ${after.name || 'Untitled play'}`;

  const parts = [];
  if (oa.personnel !== ob.personnel) parts.push(`Personnel: ${ob.personnel}`);
  if (oa.formationId !== ob.formationId) {
    const f = getFormation(ob.formationId);
    parts.push(`Formation: ${f ? f.name : words(ob.formationId)}`);
  }
  if (oa.conceptId !== ob.conceptId) {
    const c = ob.conceptId ? getConcept(ob.conceptId) : null;
    parts.push(`Concept: ${c ? c.name : 'custom'}`);
  }
  const offenseRebuilt = parts.length > 0;

  let defenseCause = false;
  if (da.personnel !== db.personnel) {
    parts.push(`Defense package: ${typeof db.personnel === 'string' ? getPackage(db.personnel).label : 'custom'}`);
    defenseCause = true;
  }
  if (da.coverageId !== db.coverageId) {
    parts.push(`Coverage: ${getCoverage(db.coverageId).label}`);
    defenseCause = true;
  }
  for (const k of Object.keys(DEFENSE_LABELS)) {
    if (same(da[k], db[k])) continue;
    if (k === 'frontId' && da.personnel !== db.personnel) continue; // the package brings its own front
    parts.push(`${DEFENSE_LABELS[k]}: ${typeof da[k] === 'number' && typeof db[k] === 'number' ? `${short(da[k])} \u2192 ${short(db[k])}` : short(db[k])}`);
    defenseCause = true;
  }
  if (!same(da.overrides, db.overrides)) {
    const ids = changedKeys(da.overrides, db.overrides);
    parts.push(`Defender assignment: ${listIds(ids)}`);
    defenseCause = true;
  }
  if (!same(da.alignOverrides, db.alignOverrides)) {
    const ids = changedKeys(da.alignOverrides, db.alignOverrides);
    parts.push(`Move ${listIds(ids)}`);
    defenseCause = true;
  }
  const otherDef = changedKeys(da, db, ['personnel', 'coverageId', 'overrides', 'alignOverrides', 'players'].concat(Object.keys(DEFENSE_LABELS)));
  for (const k of otherDef) {
    parts.push(`Defense: ${words(k)}`);
    defenseCause = true;
  }

  const sit = situationPart(before.situation, after.situation);
  if (sit) parts.push(sit);
  // Moving the ball (hash, yard line) re-spaces the formation: those alignment changes follow from the situation.
  const sitKeys = changedKeys(before.situation, after.situation);
  const ballMoved = sitKeys.indexOf('ballY') >= 0 || sitKeys.indexOf('losX') >= 0;

  if (!offenseRebuilt && !ballMoved) {
    if (!same(oa.protection, ob.protection)) parts.push(`Protection: ${isObj(ob.protection) ? protectionLabel(ob.protection.scheme) : 'none'}`);
    if (!same(oa.qb, ob.qb)) {
      const keys = changedKeys(oa.qb, ob.qb);
      if (keys.indexOf('progression') >= 0) parts.push('QB read order');
      const rest = keys.filter((k) => k !== 'progression');
      if (rest.length) parts.push(`QB plan: ${listIds(rest.map((k) => QB_LABELS[k] || words(k)))}`);
    }
    if (!!oa.sandbox !== !!ob.sandbox) parts.push(`Sandbox mode ${ob.sandbox ? 'on' : 'off'}`);
    for (const p of playerParts(oa.players, ob.players, null)) parts.push(p);
    for (const k of changedKeys(oa, ob, ['players', 'protection', 'qb', 'sandbox', 'personnel', 'formationId', 'conceptId'])) parts.push(`Offense: ${words(k)}`);
  }

  // Defender cards. Alignment and assignment are derived from the offense and the coverage, so they are a cause only
  // when nothing above explains them.
  if (!ballMoved) for (const p of playerParts(da.players, db.players, ['align', 'assignment', 'onLine'])) parts.push(p);

  if (before.seed !== after.seed) parts.push(`Seed: ${before.seed} \u2192 ${after.seed}`);
  if (!same(before.params, after.params)) {
    const keys = changedKeys(before.params, after.params);
    parts.push(`Lab setting: ${listIds(keys.map(words), 2)}`);
  }
  if (!same(before.variance, after.variance)) {
    const keys = changedKeys(before.variance, after.variance);
    parts.push(`Variance: ${listIds(keys.map(words), 2)}`);
  }
  if (!same(before.tags, after.tags)) parts.push('Tags');
  if (before.name !== after.name && parts.length === 0) parts.push(`Rename: ${after.name}`);

  if (parts.length === 0) {
    if (!defenseCause && !same(da.players, db.players)) return 'Defense re-aligned';
    const top = changedKeys(before, after);
    return top.length ? `Edit play: ${listIds(top.map(words), 2)}` : 'Edit play';
  }
  if (parts.length <= 2) return parts.join(' + ');
  return `${parts[0]} + ${parts[1]} +${parts.length - 2} more`;
}

const labelCache = new WeakMap(); // after-play -> { before, label }

function cachedLabel(before, after) {
  const hit = labelCache.get(after);
  if (hit && hit.before === before) return hit.label;
  const label = describeChange(before, after);
  labelCache.set(after, { before, label });
  return label;
}

/**
 * The history as a time line, oldest first:
 *   [{ index, label, offset (0 = now, negative = undo that many steps, positive = redo), current }]
 * The first row is the oldest state still remembered ("Starting point"); every other row is labelled with the edit
 * that produced it. `history` is state.history, `current` is state.play.
 */
export function historyTimeline(history, current) {
  const undo = history && Array.isArray(history.undo) ? history.undo : [];
  const redo = history && Array.isArray(history.redo) ? history.redo : [];
  const plays = undo.concat([current]);
  for (let i = redo.length - 1; i >= 0; i--) plays.push(redo[i]);
  const at = undo.length;
  const rows = [];
  for (let i = 0; i < plays.length; i++) {
    rows.push({
      index: i,
      label: i === 0 ? `Starting point: ${plays[0] && plays[0].name ? plays[0].name : 'Untitled play'}` : cachedLabel(plays[i - 1], plays[i]),
      offset: i - at,
      current: i === at,
    });
  }
  return rows;
}

/** The actions that move the history by `offset` steps: ['undo', 'undo'] for -2, ['redo'] for +1. */
export function jumpSteps(offset) {
  const n = Math.trunc(Number(offset) || 0);
  const out = [];
  for (let i = 0; i < Math.abs(n); i++) out.push(n < 0 ? 'undo' : 'redo');
  return out;
}
