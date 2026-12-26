// What-If lab: fair A/B comparison of two PlayConfigs (SPEC sections 13 and 15: "controlled A/B testing using
// identical random seeds", "modify one specific variable and rerun the play under identical initial conditions").
//
// Everything here is pure and deterministic: no DOM, no clock, no randomness of its own. The only way a number is
// produced is by running complete plays through the real engine (runPlay / runPlayLight) or by arithmetic on the
// rows of such plays. Nothing in this module changes an outcome; it only CHANGES A PLAYCONFIG (applyVariable) or
// READS results, events and recordings.
//
//   diffPlays(a, b)                      -> [DiffEntry]   what is different, in plain English
//   runRecorded(play, seed)              -> { seed, result, events, recording }     one full recorded run
//   runPairSingle(a, b, seed)            -> { seed, a, b, config, outcome, timeline }
//   compareResults(resultA, resultB)     -> { same, lines, rows }                    one seed, two results
//   timelineDiff(recA, recB, configDiff) -> TimelineDiff   first tick the two runs part, who moved first and why
//   pairedCompare(rowsA, rowsB)          -> PairedReport   paired-seed statistics of two batches
//   runPairedBatchSync(a, b, { n, seedBase }) -> PairedReport (+ rowsA, rowsB)      blocking; tests and scripts
//   verdictText(metric, opts) / verdictLines(report, opts)                           honest plain-English verdicts
//   listVariables(play, playerId) / variableDef(play, id) / applyVariable(play, id, value) / setVariable(draft, id, value)
//   sweepValues(def, count, from, to)
//   summarizeSweep(runs, metricKey)      -> SweepSummary   metric vs value with 95 % intervals, paired to a baseline
//
// Pairing: play i of a batch always uses seed playSeed(seedBase, i) (montecarlo.js), so with one seedBase play A and
// play B see the SAME execution-variance draws on row i. The statistic of interest is therefore the mean of the
// per-seed differences d_i = b_i - a_i, whose interval is far tighter than the difference of two independent
// means. Rows are paired by (i, seed); a row without a partner (cancelled batch) is ignored.

import { PARAM_DEFS, paramDef, resolveParams } from '../core/params.js';
import { ATTR_DEFS } from '../core/attributes.js';
import { clonePlay, validatePlay } from '../offense/playbuilder.js';
import { applyDefense, getCoverage, describeAssignment, COVERAGES } from '../defense/coverages.js';
import { runPlay, runPlayLight } from '../sim/engine.js';
import { resultRow, playSeed, EXPLOSIVE_YARDS } from './montecarlo.js';

// ---------------------------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------------------------

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function fin(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function round(v, digits) {
  const m = Math.pow(10, digits === undefined ? 2 : digits);
  return Math.round(v * m) / m || 0;
}

/** Compact number for sentences: at most `digits` decimals, no trailing zeros. */
export function numText(v, digits) {
  if (!fin(v)) return String(v);
  return String(round(v, digits === undefined ? 2 : digits));
}

function titleCase(id) {
  return String(id).split(/[_\s]+/).map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
}

function valueText(v, unit) {
  if (v === null || v === undefined) return 'none';
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  if (fin(v)) return unit ? `${numText(v)} ${unit}` : numText(v);
  return String(v);
}

const ATTR_LABEL = (() => {
  const m = {};
  for (let i = 0; i < ATTR_DEFS.length; i++) m[ATTR_DEFS[i].key] = ATTR_DEFS[i].label;
  return m;
})();

const BODY_LABEL = { heightIn: ['height', 'in'], weightLb: ['weight', 'lb'], armIn: ['arm length', 'in'] };

function sideText(dy) {
  if (Math.abs(dy) < 0.05) return 'over the ball';
  return `${numText(Math.abs(dy), 1)} yd ${dy > 0 ? 'left' : 'right'} of the ball`;
}

// ---------------------------------------------------------------------------------------------------------------
// Config diff
// ---------------------------------------------------------------------------------------------------------------

/**
 * DiffEntry = { path, group: 'Situation' | 'Offense' | 'Defense' | 'Players' | 'Lab', subject: playerId | null,
 *               label, from, to, text, derived: boolean }
 * `derived` marks consequences the defense computed by itself (alignment / assignments that follow a setting or
 * the offense's alignment) - shown, but never the "one variable" the user changed.
 */
function entry(out, group, path, subject, label, from, to, unit, derived) {
  out.push({
    path, group, subject: subject || null, label, from, to,
    text: `${label} ${valueText(from, unit)} -> ${valueText(to, unit)}`,
    derived: !!derived,
  });
}

function custom(out, group, path, subject, text, derived) {
  out.push({ path, group, subject: subject || null, label: text, from: null, to: null, text, derived: !!derived });
}

const SITUATION_FIELDS = [
  ['down', 'Down', ''], ['distance', 'Yards to go', 'yd'], ['losX', 'Line of scrimmage (field x)', 'yd'], ['ballY', 'Ball spot across the field', 'yd'],
  ['quarter', 'Quarter', ''], ['clockSec', 'Clock', 's'], ['scoreDiff', 'Score difference', ''], ['timeoutsOff', 'Offense timeouts', ''],
  ['timeoutsDef', 'Defense timeouts', ''], ['offAggression', 'Offense aggression', ''], ['defAggression', 'Defense aggression', ''],
  ['fatigue', 'Fatigue', ''],
];
const WEATHER_FIELDS = [['windX', 'Wind along the field', 'yd/s'], ['windY', 'Wind across the field', 'yd/s'], ['rain', 'Rain', '']];
const QB_FIELDS = [
  ['dropType', 'QB drop', ''], ['progressionMode', 'QB progression mode', ''], ['aggressiveness', 'QB aggressiveness', ''],
  ['riskTolerance', 'QB risk tolerance', ''], ['minSeparation', 'QB minimum separation', 'yd'], ['anticipation', 'QB anticipation setting', ''],
];
const DEFENSE_FIELDS = [
  ['personnel', 'Defensive personnel', ''], ['frontId', 'Front', ''], ['disguiseId', 'Disguise', ''], ['cushion', 'Corner cushion', 'yd'],
  ['cornerLeverage', 'Corner leverage', ''], ['safetyDepth', 'Safety depth', 'yd'], ['pressLevel', 'Press level', ''],
];
const VARIANCE_LABEL = {
  performance: 'Performance variance', reaction: 'Reaction variance', alignment: 'Alignment variance', qbAccuracy: 'QB accuracy variance',
  recognition: 'Recognition variance', rush: 'Rush variance', execution: 'Execution variance',
};

function same(a, b) {
  if (a === b) return true;
  if (fin(a) && fin(b)) return Math.abs(a - b) < 1e-9;
  if (a === null || b === null || a === undefined || b === undefined) return (a === null || a === undefined) && (b === null || b === undefined);
  if (typeof a === 'object' && typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return false;
}

function diffFields(out, group, base, a, b, fields) {
  const x = a || {};
  const y = b || {};
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (!same(x[f[0]], y[f[0]])) {
      const strings = typeof x[f[0]] === 'string' || typeof y[f[0]] === 'string';
      entry(out, group, `${base}.${f[0]}`, null, f[1], strings && x[f[0]] ? titleCase(x[f[0]]) : x[f[0]], strings && y[f[0]] ? titleCase(y[f[0]]) : y[f[0]], f[2]);
    }
  }
}

function byId(players) {
  const m = {};
  const list = Array.isArray(players) ? players : [];
  for (let i = 0; i < list.length; i++) m[list[i].id] = list[i];
  return m;
}

function idsOf(players) {
  return (Array.isArray(players) ? players : []).map((p) => p.id);
}

/** Depth of the first break of a route (dx of its first point), or null. */
export function routeBreakDepth(route) {
  return route && Array.isArray(route.points) && route.points.length > 0 && fin(route.points[0].dx) ? route.points[0].dx : null;
}

function diffRoute(out, base, id, ra, rb) {
  if (same(ra, rb)) return;
  if (!ra || !rb) {
    custom(out, 'Offense', `${base}.route`, id, !ra ? `${id} now runs a ${titleCase(rb.name || 'custom')} route` : `${id} no longer runs a route (was ${titleCase(ra.name || 'custom')})`);
    return;
  }
  let explained = false;
  if ((ra.name || '') !== (rb.name || '')) {
    entry(out, 'Offense', `${base}.route.name`, id, `${id} route`, titleCase(ra.name || 'custom'), titleCase(rb.name || 'custom'), '');
    explained = true;
  }
  const da = routeBreakDepth(ra);
  const db = routeBreakDepth(rb);
  if (da !== null && db !== null && !same(da, db)) {
    entry(out, 'Offense', `${base}.route.depth`, id, `${id} ${rb.name ? `${titleCase(rb.name).toLowerCase()} ` : 'route '}break depth`, round(da, 1), round(db, 1), 'yd');
    explained = true;
  }
  if (!same(ra.releaseDelay || 0, rb.releaseDelay || 0)) {
    entry(out, 'Offense', `${base}.route.releaseDelay`, id, `${id} release delay`, ra.releaseDelay || 0, rb.releaseDelay || 0, 's');
    explained = true;
  }
  for (const k of ['stem', 'afterEnd']) {
    if (!same(ra[k], rb[k])) {
      entry(out, 'Offense', `${base}.route.${k}`, id, `${id} route ${k === 'stem' ? 'stem' : 'after the last point'}`, ra[k], rb[k], '');
      explained = true;
    }
  }
  const pa = Array.isArray(ra.points) ? ra.points : [];
  const pb = Array.isArray(rb.points) ? rb.points : [];
  if (!same(pa, pb)) {
    // A pure "deeper / shallower" change moves every point by the same dx: already said by the depth line.
    let shift = pa.length === pb.length && pa.length > 0;
    if (shift) {
      const d0 = pb[0].dx - pa[0].dx;
      for (let i = 0; i < pa.length; i++) {
        if (Math.abs(pb[i].dx - pa[i].dx - d0) > 1e-6 || Math.abs(pb[i].dy - pa[i].dy) > 1e-6 || pa[i].cut !== pb[i].cut || !same(pa[i].speed, pb[i].speed) || !same(pa[i].pause, pb[i].pause)) {
          shift = false;
          break;
        }
      }
    }
    if (!shift) {
      if (pa.length !== pb.length) custom(out, 'Offense', `${base}.route.points`, id, `${id} route has ${pb.length} points (was ${pa.length})`);
      else {
        let moved = 0;
        let cuts = 0;
        for (let i = 0; i < pa.length; i++) {
          if (Math.abs(pa[i].dx - pb[i].dx) > 1e-6 || Math.abs(pa[i].dy - pb[i].dy) > 1e-6) moved++;
          if (pa[i].cut !== pb[i].cut || !same(pa[i].speed, pb[i].speed) || !same(pa[i].pause, pb[i].pause)) cuts++;
        }
        if (moved > 0) custom(out, 'Offense', `${base}.route.points`, id, `${id} route reshaped (${moved} of ${pa.length} points moved)`);
        if (cuts > 0) custom(out, 'Offense', `${base}.route.cuts`, id, `${id} route: cut style or speed changed at ${cuts} point${cuts === 1 ? '' : 's'}`);
      }
      explained = true;
    }
  }
  if (!same(ra.option, rb.option)) {
    custom(out, 'Offense', `${base}.route.option`, id, `${id} option route ${rb.option ? `set to ${titleCase(rb.option.kind || 'option')}` : 'removed'}`);
    explained = true;
  }
  if (!explained && da !== null && db !== null && same(da, db)) custom(out, 'Offense', `${base}.route`, id, `${id} route details changed`);
}

function diffCard(out, group, base, id, pa, pb) {
  if ((pa.archetype || '') !== (pb.archetype || '')) entry(out, 'Players', `${base}.archetype`, id, `${id} archetype`, titleCase(pa.archetype || 'none'), titleCase(pb.archetype || 'none'), '');
  const aa = pa.attrs || {};
  const ab = pb.attrs || {};
  for (let i = 0; i < ATTR_DEFS.length; i++) {
    const k = ATTR_DEFS[i].key;
    if (!same(aa[k], ab[k])) entry(out, 'Players', `${base}.attrs.${k}`, id, `${id} ${ATTR_LABEL[k].toLowerCase()}`, aa[k], ab[k], '');
  }
  const ba = pa.body || {};
  const bb = pb.body || {};
  for (const k of Object.keys(BODY_LABEL)) {
    if (!same(ba[k], bb[k])) entry(out, 'Players', `${base}.body.${k}`, id, `${id} ${BODY_LABEL[k][0]}`, ba[k], bb[k], BODY_LABEL[k][1]);
  }
  if ((pa.pos || '') !== (pb.pos || '')) entry(out, group, `${base}.pos`, id, `${id} position`, pa.pos, pb.pos, '');
}

/**
 * What is different between play A and play B, in plain English. Pure; never mutates either play.
 * Identical plays (ignoring id, name and tags, which the engine does not read) give [].
 */
export function diffPlays(a, b) {
  const out = [];
  if (!isObj(a) || !isObj(b)) return out;

  if (!same(a.seed, b.seed)) {
    out.push({
      path: 'seed', group: 'Situation', subject: null, label: 'Seed', from: a.seed, to: b.seed, derived: false,
      text: `Seed ${a.seed} -> ${b.seed} (comparisons always run both plays on the same seeds)`,
    });
  }

  // ---- situation
  diffFields(out, 'Situation', 'situation', a.situation, b.situation, SITUATION_FIELDS);
  diffFields(out, 'Situation', 'situation.weather', a.situation && a.situation.weather, b.situation && b.situation.weather, WEATHER_FIELDS);

  // ---- offense
  const oa = a.offense || {};
  const ob = b.offense || {};
  if (!same(oa.personnel, ob.personnel)) entry(out, 'Offense', 'offense.personnel', null, 'Offensive personnel', oa.personnel, ob.personnel, '');
  if (!same(oa.formationId, ob.formationId)) entry(out, 'Offense', 'offense.formationId', null, 'Formation', titleCase(oa.formationId || 'custom'), titleCase(ob.formationId || 'custom'), '');
  if (!same(oa.conceptId, ob.conceptId)) entry(out, 'Offense', 'offense.conceptId', null, 'Concept', titleCase(oa.conceptId || 'custom'), titleCase(ob.conceptId || 'custom'), '');
  if (!same(!!oa.sandbox, !!ob.sandbox)) entry(out, 'Offense', 'offense.sandbox', null, 'Sandbox (legality checks off)', !!oa.sandbox, !!ob.sandbox, '');
  const pra = oa.protection || {};
  const prb = ob.protection || {};
  if (!same(pra.scheme, prb.scheme)) entry(out, 'Offense', 'offense.protection.scheme', null, 'Protection', titleCase(pra.scheme || 'none'), titleCase(prb.scheme || 'none'), '');
  diffFields(out, 'Offense', 'offense.qb', oa.qb, ob.qb, QB_FIELDS);
  const pga = oa.qb && Array.isArray(oa.qb.progression) ? oa.qb.progression : [];
  const pgb = ob.qb && Array.isArray(ob.qb.progression) ? ob.qb.progression : [];
  if (!same(pga, pgb)) {
    const order = (list) => (list.length ? list.map((s) => `${s.targetId}${s.kind && s.kind !== 'read' ? ` (${s.kind})` : ''}`).join(' > ') : 'none');
    const ta = order(pga);
    const tb = order(pgb);
    if (ta !== tb) entry(out, 'Offense', 'offense.qb.progression', null, 'QB progression', ta, tb, '');
    else custom(out, 'Offense', 'offense.qb.progression', null, 'QB progression details changed (key defender or timing of a read)');
  }

  const offA = byId(oa.players);
  const offB = byId(ob.players);
  const offIds = idsOf(oa.players);
  for (const id of idsOf(ob.players)) if (!offA[id]) offIds.push(id);
  for (const id of offIds) {
    const pa = offA[id];
    const pb = offB[id];
    const base = `offense.players.${id}`;
    if (!pa || !pb) {
      custom(out, 'Offense', base, id, pa ? `${id} (${pa.pos}) is not on the field in B` : `${id} (${pb.pos}) is on the field only in B`);
      continue;
    }
    diffCard(out, 'Offense', base, id, pa, pb);
    const la = pa.align || { dx: 0, dy: 0 };
    const lb = pb.align || { dx: 0, dy: 0 };
    if (!same(la.dy, lb.dy)) {
      out.push({
        path: `${base}.align.dy`, group: 'Offense', subject: id, label: `${id} split`, from: la.dy, to: lb.dy, derived: false,
        text: `${id} split ${sideText(la.dy)} -> ${sideText(lb.dy)}`,
      });
    }
    if (!same(la.dx, lb.dx)) entry(out, 'Offense', `${base}.align.dx`, id, `${id} depth behind the line`, round(-la.dx, 1), round(-lb.dx, 1), 'yd');
    if (!same(!!pa.onLine, !!pb.onLine)) entry(out, 'Offense', `${base}.onLine`, id, `${id} on the line`, !!pa.onLine, !!pb.onLine, '');
    if (!same(pa.role, pb.role)) entry(out, 'Offense', `${base}.role`, id, `${id} job`, titleCase(pa.role || 'none'), titleCase(pb.role || 'none'), '');
    diffRoute(out, base, id, pa.route || null, pb.route || null);
    if (!same(pa.block || null, pb.block || null)) {
      const bt = (bk) => (bk ? (bk.rule === 'man' && bk.targetId ? `man on ${bk.targetId}` : String(bk.rule || 'auto')) : 'none');
      entry(out, 'Offense', `${base}.block`, id, `${id} block`, bt(pa.block), bt(pb.block), '');
    }
    if (!same(pa.motion || null, pb.motion || null)) {
      const mt = (m) => (m ? `${titleCase(m.type || 'motion')}${m.snapOnMotion ? ' (snap on the move)' : ''}` : 'none');
      const ta = mt(pa.motion);
      const tb = mt(pb.motion);
      if (ta !== tb) entry(out, 'Offense', `${base}.motion`, id, `${id} motion`, ta, tb, '');
      else custom(out, 'Offense', `${base}.motion`, id, `${id} motion path changed`);
    }
  }

  // ---- defense
  const da = a.defense || {};
  const db = b.defense || {};
  if (!same(da.coverageId, db.coverageId)) {
    entry(out, 'Defense', 'defense.coverageId', null, 'Coverage', getCoverage(da.coverageId).label, getCoverage(db.coverageId).label, '');
  }
  diffFields(out, 'Defense', 'defense', da, db, DEFENSE_FIELDS);
  const ova = isObj(da.overrides) ? da.overrides : {};
  const ovb = isObj(db.overrides) ? db.overrides : {};
  const ovIds = Object.keys(ova);
  for (const id of Object.keys(ovb)) if (ovIds.indexOf(id) < 0) ovIds.push(id);
  ovIds.sort();
  for (const id of ovIds) {
    if (same(ova[id] || null, ovb[id] || null)) continue;
    entry(out, 'Defense', `defense.overrides.${id}`, id, `${id} custom assignment`,
      ova[id] ? describeAssignment(ova[id]) : 'coverage default', ovb[id] ? describeAssignment(ovb[id]) : 'coverage default', '');
  }
  const aoa = isObj(da.alignOverrides) ? da.alignOverrides : {};
  const aob = isObj(db.alignOverrides) ? db.alignOverrides : {};
  const aoIds = Object.keys(aoa);
  for (const id of Object.keys(aob)) if (aoIds.indexOf(id) < 0) aoIds.push(id);
  aoIds.sort();
  for (const id of aoIds) {
    if (same(aoa[id] || null, aob[id] || null)) continue;
    const spot = (s) => (s && fin(s.dx) && fin(s.dy) ? `${numText(s.dx, 1)} yd deep, ${sideText(s.dy)}` : 'coverage default');
    entry(out, 'Defense', `defense.alignOverrides.${id}`, id, `${id} hand-placed spot`, spot(aoa[id]), spot(aob[id]), '');
  }

  const defA = byId(da.players);
  const defB = byId(db.players);
  const defIds = idsOf(da.players);
  for (const id of idsOf(db.players)) if (!defA[id]) defIds.push(id);
  const movedIds = [];
  const jobIds = [];
  for (const id of defIds) {
    const pa = defA[id];
    const pb = defB[id];
    const base = `defense.players.${id}`;
    if (!pa || !pb) {
      custom(out, 'Defense', base, id, pa ? `${id} (${pa.pos}) is not on the field in B` : `${id} (${pb.pos}) is on the field only in B`, true);
      continue;
    }
    diffCard(out, 'Defense', base, id, pa, pb);
    const la = pa.align || { dx: 0, dy: 0 };
    const lb = pb.align || { dx: 0, dy: 0 };
    if (!same(la.dx, lb.dx) || !same(la.dy, lb.dy)) movedIds.push(id);
    if (!same(pa.assignment || null, pb.assignment || null) && describeAssignment(pa.assignment) !== describeAssignment(pb.assignment)) jobIds.push(id);
  }
  // Alignment and assignments are computed by the defense from its settings and the offense's alignment: report
  // them as consequences, compactly.
  for (const id of movedIds) {
    const la = defA[id].align;
    const lb = defB[id].align;
    out.push({
      path: `defense.players.${id}.align`, group: 'Defense', subject: id, label: `${id} alignment`, from: la, to: lb, derived: true,
      text: `${id} lines up ${numText(la.dx, 1)} yd deep, ${sideText(la.dy)} -> ${numText(lb.dx, 1)} yd deep, ${sideText(lb.dy)}`,
    });
  }
  for (const id of jobIds) {
    out.push({
      path: `defense.players.${id}.assignment`, group: 'Defense', subject: id, label: `${id} assignment`,
      from: describeAssignment(defA[id].assignment), to: describeAssignment(defB[id].assignment), derived: true,
      text: `${id} assignment: ${describeAssignment(defA[id].assignment)} -> ${describeAssignment(defB[id].assignment)}`,
    });
  }

  // ---- variance and lab parameters
  const va = a.variance || {};
  const vb = b.variance || {};
  const vKeys = Object.keys(va);
  for (const k of Object.keys(vb)) if (vKeys.indexOf(k) < 0) vKeys.push(k);
  for (const k of vKeys) if (!same(va[k], vb[k])) entry(out, 'Lab', `variance.${k}`, null, VARIANCE_LABEL[k] || `${titleCase(k)} variance`, va[k], vb[k], '');
  const ra = resolveParams(a.params);
  const rb = resolveParams(b.params);
  for (let i = 0; i < PARAM_DEFS.length; i++) {
    const d = PARAM_DEFS[i];
    if (!same(ra[d.key], rb[d.key])) entry(out, 'Lab', `params.${d.key}`, null, d.label, ra[d.key], rb[d.key], '');
  }
  return out;
}

/** The entries the user changed (not the defense's own consequences). */
export function primaryDiff(diff) {
  return (Array.isArray(diff) ? diff : []).filter((d) => !d.derived && d.path !== 'seed');
}

// ---------------------------------------------------------------------------------------------------------------
// Single seed: results and timeline
// ---------------------------------------------------------------------------------------------------------------

/** One complete recorded run of a play on a seed. The play is cloned: the caller's object is never touched. */
export function runRecorded(play, seed) {
  const s = fin(seed) ? seed >>> 0 : (fin(play && play.seed) ? play.seed >>> 0 : 1);
  const out = runPlay(clonePlay(play), { seed: s, record: true });
  return { seed: s, result: out.result, events: out.events, recording: out.recording };
}

const OUTCOME_TEXT = {
  complete: 'complete', incomplete: 'incomplete', interception: 'intercepted', sack: 'sack', scramble: 'scramble', throwaway: 'thrown away', timeout: 'no result (time ran out)',
};

/** "Complete to H for +31.5 (first down)" - a one-line description of a Result. */
export function describeResult(result) {
  if (!result) return 'not run';
  const o = result.outcome;
  let s;
  if (o === 'complete') s = `Complete to ${result.receiverId || result.targetId || '?'} for ${yardsText(result.yards)}`;
  else if (o === 'incomplete') s = `Incomplete${result.targetId ? ` to ${result.targetId}` : ''}`;
  else if (o === 'interception') s = `Intercepted${result.interceptedById ? ` by ${result.interceptedById}` : ''}${result.targetId ? ` (thrown to ${result.targetId})` : ''}`;
  else if (o === 'sack') s = `Sack for ${yardsText(result.yards)}`;
  else if (o === 'scramble') s = `Scramble for ${yardsText(result.yards)}`;
  else if (o === 'throwaway') s = 'Thrown away';
  else s = titleCase(OUTCOME_TEXT[o] || String(o));
  if (result.touchdown) s += ', touchdown';
  else if (result.firstDown) s += ', first down';
  return s;
}

function yardsText(v) {
  if (!fin(v)) return '0 yd';
  const r = round(v, 1);
  return `${r > 0 ? '+' : ''}${r} yd`;
}

/**
 * Compare two Results of the SAME seed. -> { same, a, b, lines: [text], rows: [{ key, label, a, b, delta, unit }] }
 */
export function compareResults(ra, rb) {
  const rows = [];
  const lines = [];
  if (!ra || !rb) return { same: false, a: describeResult(ra), b: describeResult(rb), lines: ['One of the two plays has not been run.'], rows };
  const num = (key, label, unit, digits) => {
    const x = fin(ra[key]) ? ra[key] : null;
    const y = fin(rb[key]) ? rb[key] : null;
    rows.push({ key, label, a: x, b: y, delta: x !== null && y !== null ? round(y - x, digits === undefined ? 2 : digits) : null, unit });
  };
  rows.push({ key: 'outcome', label: 'Outcome', a: OUTCOME_TEXT[ra.outcome] || ra.outcome, b: OUTCOME_TEXT[rb.outcome] || rb.outcome, delta: null, unit: '' });
  rows.push({ key: 'targetId', label: 'Thrown to', a: ra.targetId || 'nobody', b: rb.targetId || 'nobody', delta: null, unit: '' });
  num('yards', 'Yards', 'yd', 1);
  num('airYards', 'Air yards', 'yd', 1);
  num('yac', 'Yards after catch', 'yd', 1);
  num('timeToThrow', 'Time to throw', 's', 2);
  num('timeToPressure', 'Time to pressure', 's', 2);
  rows.push({ key: 'pressured', label: 'Pressured', a: ra.pressured ? 'yes' : 'no', b: rb.pressured ? 'yes' : 'no', delta: null, unit: '' });
  rows.push({ key: 'firstDown', label: 'First down', a: ra.firstDown ? 'yes' : 'no', b: rb.firstDown ? 'yes' : 'no', delta: null, unit: '' });

  const identical = ra.outcome === rb.outcome && (ra.targetId || null) === (rb.targetId || null) && same(ra.yards, rb.yards)
    && same(ra.timeToThrow, rb.timeToThrow) && same(ra.endX, rb.endX) && same(ra.endY, rb.endY);
  if (identical) lines.push(`Same result on this seed: ${describeResult(ra)}.`);
  else {
    lines.push(`A: ${describeResult(ra)}.`);
    lines.push(`B: ${describeResult(rb)}.`);
    if (ra.outcome === rb.outcome && fin(ra.yards) && fin(rb.yards) && !same(ra.yards, rb.yards)) {
      lines.push(`Same kind of result, but B gained ${numText(Math.abs(rb.yards - ra.yards), 1)} yd ${rb.yards > ra.yards ? 'more' : 'less'}.`);
    }
    if ((ra.targetId || null) !== (rb.targetId || null)) lines.push(`The ball went to ${rb.targetId || 'nobody'} instead of ${ra.targetId || 'nobody'}.`);
    if (fin(ra.timeToThrow) && fin(rb.timeToThrow) && Math.abs(ra.timeToThrow - rb.timeToThrow) >= 0.05) {
      lines.push(`The throw came ${numText(Math.abs(rb.timeToThrow - ra.timeToThrow), 2)} s ${rb.timeToThrow < ra.timeToThrow ? 'earlier' : 'later'} in B.`);
    }
  }
  lines.push('This is ONE seed: a single play proves little. Run a paired batch for the trend.');
  return { same: identical, a: describeResult(ra), b: describeResult(rb), lines, rows };
}

/** Yards two positions must differ by before the runs count as "diverged" (recordings are rounded to 0.001 yd). */
export const DIVERGE_YD = 0.05;

function eventSig(e, snapTick) {
  return `${e.tick - snapTick}|${e.type}|${e.actor || ''}|${e.target || ''}`;
}

function firstEventDifference(recA, recB) {
  const ea = Array.isArray(recA.events) ? recA.events : [];
  const eb = Array.isArray(recB.events) ? recB.events : [];
  const n = Math.max(ea.length, eb.length);
  for (let i = 0; i < n; i++) {
    const x = ea[i] || null;
    const y = eb[i] || null;
    if (!x || !y || eventSig(x, recA.meta.snapTick) !== eventSig(y, recB.meta.snapTick)) {
      const tx = x ? (x.tick - recA.meta.snapTick) * recA.meta.dt : Infinity;
      const ty = y ? (y.tick - recB.meta.snapTick) * recB.meta.dt : Infinity;
      return { index: i, t: round(Math.min(tx, ty), 2), a: x ? { t: x.t, type: x.type, actor: x.actor || null, target: x.target || null, text: x.text || '' } : null,
        b: y ? { t: y.t, type: y.type, actor: y.actor || null, target: y.target || null, text: y.text || '' } : null };
    }
  }
  return null;
}

/**
 * Timeline difference of two recordings of the same seed, aligned on the snap.
 *
 * TimelineDiff = {
 *   comparable, identical,
 *   onlyInA: [ids], onlyInB: [ids],
 *   lineup: [{ id, dist }]               players who already stand somewhere else at the first shared frame
 *   first: null | { t (s since the snap), offset (ticks since the snap), tickA, tickB, id, dist, others: [{ id, dist }],
 *                   reason, reasonKind: 'own_change' | 'event' | 'near_changed' | 'global' | 'unknown' }
 *                                         the first player who LINED UP THE SAME and then moved differently
 *   firstEvent: null | { t, a, b }        first event that is not the same in both runs
 *   maxDeviation: [{ id, dist, t }]       largest position difference per player over the play (top 5)
 *   lengthA, lengthB (seconds from snap to whistle),
 *   lines: [text]                         the plain-English summary
 * }
 * `configDiff` (diffPlays output) is optional and only used to explain WHY (never to detect anything).
 */
export function timelineDiff(recA, recB, configDiff) {
  const out = {
    comparable: false, identical: false, onlyInA: [], onlyInB: [], lineup: [], first: null, firstEvent: null, maxDeviation: [],
    lengthA: 0, lengthB: 0, lines: [],
  };
  if (!recA || !recB || !Array.isArray(recA.frames) || !Array.isArray(recB.frames) || recA.frames.length === 0 || recB.frames.length === 0) {
    out.lines.push('Both plays must be run with a recording to compare their timelines.');
    return out;
  }
  out.comparable = true;
  const ma = recA.meta;
  const mb = recB.meta;
  const strideA = ma.stride;
  const strideB = mb.stride;
  const dt = ma.dt;
  const pairs = []; // [id, idxA, idxB]
  for (let i = 0; i < ma.playerIds.length; i++) {
    const j = mb.playerIds.indexOf(ma.playerIds[i]);
    if (j >= 0) pairs.push([ma.playerIds[i], i, j]);
    else out.onlyInA.push(ma.playerIds[i]);
  }
  for (let j = 0; j < mb.playerIds.length; j++) if (ma.playerIds.indexOf(mb.playerIds[j]) < 0) out.onlyInB.push(mb.playerIds[j]);

  const pre = Math.min(ma.snapTick, mb.snapTick);
  const post = Math.min(recA.frames.length - 1 - ma.snapTick, recB.frames.length - 1 - mb.snapTick);
  out.lengthA = round((recA.frames.length - 1 - ma.snapTick) * dt, 2);
  out.lengthB = round((recB.frames.length - 1 - mb.snapTick) * dt, 2);

  const distAt = (k, pair) => {
    const fa = recA.frames[ma.snapTick + k].p;
    const fb = recB.frames[mb.snapTick + k].p;
    const dx = fa[pair[1] * strideA] - fb[pair[2] * strideB];
    const dy = fa[pair[1] * strideA + 1] - fb[pair[2] * strideB + 1];
    return Math.sqrt(dx * dx + dy * dy);
  };

  // Who already stands somewhere else before anything happens?
  const linedUpElsewhere = {};
  for (let p = 0; p < pairs.length; p++) {
    const d = distAt(-pre, pairs[p]);
    if (d > DIVERGE_YD) {
      linedUpElsewhere[pairs[p][0]] = true;
      out.lineup.push({ id: pairs[p][0], dist: round(d, 2) });
    }
  }
  out.lineup.sort((x, y) => y.dist - x.dist || (x.id < y.id ? -1 : 1));

  // First tick a player who started in the same spot is somewhere else; and the largest gap per player.
  const maxDev = pairs.map((pair) => ({ id: pair[0], dist: 0, t: 0 }));
  let first = null;
  for (let k = -pre; k <= post; k++) {
    let hit = null;
    for (let p = 0; p < pairs.length; p++) {
      const d = distAt(k, pairs[p]);
      if (d > maxDev[p].dist) {
        maxDev[p].dist = d;
        maxDev[p].t = k * dt;
      }
      if (first === null && d > DIVERGE_YD && !linedUpElsewhere[pairs[p][0]]) {
        if (hit === null) hit = [];
        hit.push({ id: pairs[p][0], dist: round(d, 3), pair: pairs[p] });
      }
    }
    if (first === null && hit !== null) {
      hit.sort((x, y) => y.dist - x.dist || (x.id < y.id ? -1 : 1));
      first = { k, hit };
    }
  }
  out.maxDeviation = maxDev.filter((m) => m.dist > DIVERGE_YD).sort((x, y) => y.dist - x.dist || (x.id < y.id ? -1 : 1)).slice(0, 5)
    .map((m) => ({ id: m.id, dist: round(m.dist, 2), t: round(m.t, 2) }));
  out.firstEvent = firstEventDifference(recA, recB);

  const lengthDiffers = recA.frames.length - ma.snapTick !== recB.frames.length - mb.snapTick;
  out.identical = out.lineup.length === 0 && first === null && out.firstEvent === null && !lengthDiffers
    && out.onlyInA.length === 0 && out.onlyInB.length === 0;

  const diff = Array.isArray(configDiff) ? configDiff : [];
  const changedSubjects = {};
  for (let i = 0; i < diff.length; i++) if (diff[i].subject && !diff[i].derived) changedSubjects[diff[i].subject] = diff[i];
  const globals = diff.filter((d) => !d.subject && !d.derived && d.path !== 'seed');

  if (first !== null) {
    const lead = first.hit[0];
    const t = round(first.k * dt, 2);
    let reason = '';
    let reasonKind = 'unknown';
    const own = changedSubjects[lead.id];
    const ev = out.firstEvent;
    if (own) {
      reasonKind = 'own_change';
      reason = `${lead.id}'s own setup changed (${own.text}).`;
    } else if (ev && ev.t <= t + 0.021 && ((ev.a && (ev.a.actor === lead.id || ev.a.target === lead.id)) || (ev.b && (ev.b.actor === lead.id || ev.b.target === lead.id)))) {
      reasonKind = 'event';
      reason = `The event log parts here: A "${ev.a ? ev.a.text : 'nothing'}" / B "${ev.b ? ev.b.text : 'nothing'}".`;
    } else {
      // The nearest player who was already different (lined up elsewhere or edited): the likely thing he reacted to.
      const fa = recA.frames[ma.snapTick + first.k].p;
      const lx = fa[lead.pair[1] * strideA];
      const ly = fa[lead.pair[1] * strideA + 1];
      let near = null;
      for (let p = 0; p < pairs.length; p++) {
        const id = pairs[p][0];
        if (id === lead.id || (!linedUpElsewhere[id] && !changedSubjects[id])) continue;
        const dx = fa[pairs[p][1] * strideA] - lx;
        const dy = fa[pairs[p][1] * strideA + 1] - ly;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (near === null || d < near.d) near = { id, d };
      }
      if (near !== null) {
        reasonKind = 'near_changed';
        const why = changedSubjects[near.id] ? changedSubjects[near.id].text : 'he lines up in a different spot';
        reason = `Most likely a reaction to ${near.id}, ${numText(near.d, 1)} yd away, who was already different (${why}). This is inferred from who was nearest, not logged by the engine.`;
      } else if (globals.length > 0) {
        reasonKind = 'global';
        reason = `No single player was edited: the change is a play-wide setting (${globals[0].text}${globals.length > 1 ? `, +${globals.length - 1} more` : ''}).`;
      } else if (ev) {
        reasonKind = 'event';
        reason = `The first different event is at ${numText(ev.t, 2)} s: A "${ev.a ? ev.a.text : 'nothing'}" / B "${ev.b ? ev.b.text : 'nothing'}".`;
      } else reason = 'The cause could not be derived from the event log.';
    }
    out.first = {
      t, offset: first.k, tickA: ma.snapTick + first.k, tickB: mb.snapTick + first.k, id: lead.id, dist: lead.dist,
      others: first.hit.slice(1, 4).map((x) => ({ id: x.id, dist: x.dist })), reason, reasonKind,
    };
  }

  // ---- plain English
  if (out.identical) {
    out.lines.push('The two runs are identical: every player is in the same spot on every tick and the event logs match.');
    return out;
  }
  if (out.onlyInA.length || out.onlyInB.length) {
    out.lines.push(`Different players on the field: only in A ${out.onlyInA.join(', ') || 'none'}; only in B ${out.onlyInB.join(', ') || 'none'}.`);
  }
  if (out.lineup.length > 0) {
    const top = out.lineup.slice(0, 4).map((l) => `${l.id} (${numText(l.dist, 1)} yd)`).join(', ');
    out.lines.push(`Before the snap ${out.lineup.length} player${out.lineup.length === 1 ? ' lines' : 's line'} up in a different spot: ${top}${out.lineup.length > 4 ? ', ...' : ''}.`);
  } else out.lines.push('Everybody lines up in the same spot.');
  if (out.first) {
    const f = out.first;
    const when = f.t < 0 ? `${numText(-f.t, 2)} s before the snap` : `${numText(f.t, 2)} s after the snap`;
    out.lines.push(`${out.lineup.length > 0 ? 'First knock-on' : 'First divergence'}: ${when}, ${f.id} is the first ${out.lineup.length > 0 ? 'other ' : ''}player to move differently${f.others.length ? ` (then ${f.others.map((o) => o.id).join(', ')})` : ''}.`);
    if (f.reason) out.lines.push(`Why: ${f.reason}`);
  } else if (out.lineup.length > 0) out.lines.push('Nobody else ever moves differently: the players who lined up elsewhere are the whole difference.');
  if (out.firstEvent) {
    const e = out.firstEvent;
    if (e.a && e.b && e.a.text === e.b.text) {
      out.lines.push(`First difference in the event log: "${e.a.text}" happens at ${numText(e.a.t, 2)} s in A and at ${numText(e.b.t, 2)} s in B.`);
    } else out.lines.push(`First different event at ${numText(e.t, 2)} s - A: ${e.a ? e.a.text : '(no event)'} / B: ${e.b ? e.b.text : '(no event)'}`);
  }
  if (out.maxDeviation.length > 0) {
    const m = out.maxDeviation[0];
    out.lines.push(`Largest gap: at ${numText(m.t, 2)} s ${m.id} is ${numText(m.dist, 1)} yd away from where he is in A.`);
  }
  if (lengthDiffers) out.lines.push(`Play length: A ${numText(out.lengthA, 2)} s, B ${numText(out.lengthB, 2)} s (the comparison covers the part both have).`);
  return out;
}

/** Run A and B on ONE seed with full recordings and compare everything. */
export function runPairSingle(playA, playB, seed) {
  const s = fin(seed) ? seed >>> 0 : (fin(playB && playB.seed) ? playB.seed >>> 0 : 1);
  const a = runRecorded(playA, s);
  const b = runRecorded(playB, s);
  const config = diffPlays(playA, playB);
  return { seed: s, a, b, config, outcome: compareResults(a.result, b.result), timeline: timelineDiff(a.recording, b.recording, config) };
}

// ---------------------------------------------------------------------------------------------------------------
// Paired statistics
// ---------------------------------------------------------------------------------------------------------------

/**
 * The metrics of a comparison. value(row) -> number or null (null = "does not apply to this play": the pair is
 * left out of that metric). `scale` turns a 0/1 flag into percent; `better` says which direction helps the offense.
 */
export const WHATIF_METRICS = Object.freeze([
  Object.freeze({ key: 'complete', label: 'Completion rate', short: 'Comp %', unit: '%', deltaUnit: 'points', scale: 100, better: 'high', digits: 1, verb: 'completes', value: (r) => (r.outcome === 'complete' ? 1 : 0), note: 'Share of ALL dropbacks that end in a completion (sacks and scrambles count as not complete).' }),
  Object.freeze({ key: 'yards', label: 'Yards per play', short: 'Yds/play', unit: 'yd', deltaUnit: 'yd', scale: 1, better: 'high', digits: 2, verb: 'gains', value: (r) => r.yards, note: 'Mean yards over all dropbacks (sacks count with their loss, incompletions as 0).' }),
  Object.freeze({ key: 'firstDown', label: 'First-down rate', short: '1st down %', unit: '%', deltaUnit: 'points', scale: 100, better: 'high', digits: 1, verb: 'converts', value: (r) => (r.firstDown ? 1 : 0), note: 'Share of dropbacks that reach the sticks.' }),
  Object.freeze({ key: 'explosive', label: 'Explosive rate', short: 'Explosive %', unit: '%', deltaUnit: 'points', scale: 100, better: 'high', digits: 1, verb: 'hits an explosive play', value: (r) => ((r.outcome === 'complete' || r.outcome === 'scramble') && r.yards >= EXPLOSIVE_YARDS ? 1 : 0), note: `Share of dropbacks gaining ${EXPLOSIVE_YARDS}+ yards.` }),
  Object.freeze({ key: 'interception', label: 'Interception rate', short: 'INT %', unit: '%', deltaUnit: 'points', scale: 100, better: 'low', digits: 1, verb: 'is intercepted', value: (r) => (r.outcome === 'interception' ? 1 : 0), note: 'Share of dropbacks that are intercepted.' }),
  Object.freeze({ key: 'sack', label: 'Sack rate', short: 'Sack %', unit: '%', deltaUnit: 'points', scale: 100, better: 'low', digits: 1, verb: 'is sacked', value: (r) => (r.outcome === 'sack' ? 1 : 0), note: 'Share of dropbacks that end in a sack.' }),
  Object.freeze({ key: 'pressured', label: 'Pressure rate', short: 'Pressure %', unit: '%', deltaUnit: 'points', scale: 100, better: 'low', digits: 1, verb: 'is pressured', value: (r) => (r.pressured ? 1 : 0), note: 'Share of dropbacks on which the QB was pressured.' }),
  Object.freeze({ key: 'timeToThrow', label: 'Time to throw', short: 'Throw time', unit: 's', deltaUnit: 's', scale: 1, better: 'none', digits: 2, verb: 'throws', value: (r) => (fin(r.timeToThrow) ? r.timeToThrow : null), note: 'Mean time from snap to release, over the seeds on which BOTH plays threw the ball.' }),
]);

const METRIC_BY_KEY = (() => {
  const m = {};
  for (let i = 0; i < WHATIF_METRICS.length; i++) m[WHATIF_METRICS[i].key] = WHATIF_METRICS[i];
  return m;
})();

/** Metric definition by key (undefined when unknown). */
export function metricDef(key) {
  return METRIC_BY_KEY[key];
}

/** Two-sided 95 % Student t critical value for `df` degrees of freedom (exact table to 30, series beyond). */
export function tCritical95(df) {
  const T = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093,
    2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042];
  if (!(df >= 1)) return Infinity;
  if (df <= 30) return T[Math.floor(df) - 1];
  const z = 1.959964;
  return z + (z * z * z + z) / (4 * df) + (5 * Math.pow(z, 5) + 16 * z * z * z + 3 * z) / (96 * df * df);
}

/** Mean, sample standard deviation and 95 % half-interval of a list of numbers. */
export function meanInterval(values) {
  const n = values.length;
  if (n === 0) return { n: 0, mean: 0, sd: 0, se: 0, ci: 0, lo: 0, hi: 0 };
  let sum = 0;
  for (let i = 0; i < n; i++) sum += values[i];
  const mean = sum / n;
  let ss = 0;
  for (let i = 0; i < n; i++) ss += (values[i] - mean) * (values[i] - mean);
  const sd = n > 1 ? Math.sqrt(ss / (n - 1)) : 0;
  const se = n > 1 ? sd / Math.sqrt(n) : 0;
  const ci = n > 1 ? tCritical95(n - 1) * se : 0;
  return { n, mean, sd, se, ci, lo: mean - ci, hi: mean + ci };
}

/** Pair two row lists by play index and seed. -> [[rowA, rowB]] in index order. */
export function pairRows(rowsA, rowsB) {
  const la = Array.isArray(rowsA) ? rowsA : [];
  const lb = Array.isArray(rowsB) ? rowsB : [];
  const map = new Map();
  for (let i = 0; i < lb.length; i++) map.set(lb[i].i, lb[i]);
  const out = [];
  for (let i = 0; i < la.length; i++) {
    const other = map.get(la[i].i);
    if (other && other.seed === la[i].seed) out.push([la[i], other]);
  }
  out.sort((x, y) => x[0].i - y[0].i);
  return out;
}

/**
 * One metric over paired rows.
 * -> { key, label, unit, deltaUnit, better, digits, n (pairs used), a (mean of A), b (mean of B), diff (mean of b - a),
 *      sd, se, ci (95 % half-interval of diff), lo, hi, bHigher, aHigher, ties, clear (the interval excludes 0),
 *      favors: 'A' | 'B' | null (who the clear difference helps, from the offense's point of view; null when unclear
 *      or the metric has no good direction) }
 * Rates are reported in percent, their differences in percentage points.
 */
export function pairedMetric(pairs, def) {
  const xs = [];
  const ys = [];
  const ds = [];
  let bHigher = 0;
  let aHigher = 0;
  let ties = 0;
  for (let i = 0; i < pairs.length; i++) {
    const x = def.value(pairs[i][0]);
    const y = def.value(pairs[i][1]);
    if (x === null || y === null) continue;
    xs.push(x * def.scale);
    ys.push(y * def.scale);
    ds.push((y - x) * def.scale);
    if (y > x + 1e-9) bHigher++;
    else if (x > y + 1e-9) aHigher++;
    else ties++;
  }
  const d = meanInterval(ds);
  const ma = meanInterval(xs);
  const mb = meanInterval(ys);
  const clear = d.n > 1 && (d.lo > 0 || d.hi < 0);
  let favors = null;
  if (clear && def.better !== 'none') favors = (d.mean > 0) === (def.better === 'high') ? 'B' : 'A';
  return {
    key: def.key, label: def.label, short: def.short, unit: def.unit, deltaUnit: def.deltaUnit, better: def.better, digits: def.digits,
    n: d.n, a: ma.mean, b: mb.mean, aCi: ma.ci, bCi: mb.ci, diff: d.mean, sd: d.sd, se: d.se, ci: d.ci, lo: d.lo, hi: d.hi,
    bHigher, aHigher, ties, clear, favors,
  };
}

/**
 * Paired-seed report of two batches (rows from montecarlo.resultRow).
 * PairedReport = { n (pairs), unpaired (rows without a partner), metrics: { [key]: PairedMetric }, order: [keys],
 *                  outcomeChanged (pairs whose outcome differs), identical (every pair has the same row) }
 */
export function pairedCompare(rowsA, rowsB) {
  const pairs = pairRows(rowsA, rowsB);
  const metrics = {};
  const order = [];
  for (let i = 0; i < WHATIF_METRICS.length; i++) {
    metrics[WHATIF_METRICS[i].key] = pairedMetric(pairs, WHATIF_METRICS[i]);
    order.push(WHATIF_METRICS[i].key);
  }
  let outcomeChanged = 0;
  let identical = true;
  for (let i = 0; i < pairs.length; i++) {
    const x = pairs[i][0];
    const y = pairs[i][1];
    if (x.outcome !== y.outcome) outcomeChanged++;
    if (identical && (x.outcome !== y.outcome || x.yards !== y.yards || x.targetId !== y.targetId || x.timeToThrow !== y.timeToThrow || x.endX !== y.endX || x.endY !== y.endY || x.ticks !== y.ticks)) identical = false;
  }
  const la = Array.isArray(rowsA) ? rowsA.length : 0;
  const lb = Array.isArray(rowsB) ? rowsB.length : 0;
  return { n: pairs.length, unpaired: la + lb - 2 * pairs.length, metrics, order, outcomeChanged, identical: pairs.length > 0 && identical };
}

/**
 * Run A and B on the same n seeds, right now (blocking - tests, scripts; the UI uses the batch worker and then
 * pairedCompare on the two row lists). opts = { n (default 50), seedBase (default playB.seed) }.
 */
export function runPairedBatchSync(playA, playB, opts) {
  const o = opts || {};
  const n = fin(o.n) && o.n > 0 ? Math.floor(o.n) : 50;
  const seedBase = fin(o.seedBase) ? o.seedBase : (fin(playB && playB.seed) ? playB.seed : 1);
  const a = clonePlay(playA);
  const b = clonePlay(playB);
  const rowsA = [];
  const rowsB = [];
  for (let i = 0; i < n; i++) {
    const seed = playSeed(seedBase, i);
    rowsA.push(resultRow(runPlayLight(a, seed).result, i, seed, null));
    rowsB.push(resultRow(runPlayLight(b, seed).result, i, seed, null));
  }
  const report = pairedCompare(rowsA, rowsB);
  report.seedBase = seedBase;
  report.rowsA = rowsA;
  report.rowsB = rowsB;
  report.config = diffPlays(playA, playB);
  return report;
}

function deltaWords(m, absDiff) {
  const u = m.deltaUnit === 'points' ? ` point${Math.abs(absDiff - 1) < 1e-9 ? '' : 's'}` : ` ${m.deltaUnit}`;
  return `${numText(absDiff, m.digits)} +/- ${numText(m.ci, m.digits)}${u}`;
}

/**
 * One honest sentence for one metric of a PairedReport.
 * opts = { a: 'A', b: 'B' } labels. Says "no clear difference" whenever the 95 % interval includes zero.
 */
export function verdictText(m, opts) {
  const o = opts || {};
  const A = o.a || 'A';
  const B = o.b || 'B';
  if (!m || m.n < 2) return `${m ? m.label : 'Metric'}: not enough paired plays to say anything (${m ? m.n : 0}).`;
  const seeds = `over ${m.n} paired seed${m.n === 1 ? '' : 's'}`;
  const abs = Math.abs(m.diff);
  if (m.bHigher === 0 && m.aHigher === 0) return `${m.label}: identical on every one of the ${m.n} paired seeds.`;
  if (!m.clear) {
    return `${m.label}: no clear difference - ${B} is ${deltaWords(m, abs)} ${m.diff >= 0 ? 'higher' : 'lower'} ${seeds}, and that interval includes zero.`;
  }
  const more = m.diff > 0;
  let s;
  switch (m.key) {
    case 'complete': s = `${B} completes ${deltaWords(m, abs)} ${more ? 'more' : 'less'} often than ${A}`; break;
    case 'yards': s = `${B} gains ${deltaWords(m, abs)} ${more ? 'more' : 'fewer'} per play than ${A}`; break;
    case 'firstDown': s = `${B} moves the chains ${deltaWords(m, abs)} ${more ? 'more' : 'less'} often than ${A}`; break;
    case 'explosive': s = `${B} hits a ${EXPLOSIVE_YARDS}+ yard play ${deltaWords(m, abs)} ${more ? 'more' : 'less'} often than ${A}`; break;
    case 'interception': s = `${B} is intercepted ${deltaWords(m, abs)} ${more ? 'more' : 'less'} often than ${A}`; break;
    case 'sack': s = `${B} is sacked ${deltaWords(m, abs)} ${more ? 'more' : 'less'} often than ${A}`; break;
    case 'pressured': s = `${B}'s quarterback is pressured ${deltaWords(m, abs)} ${more ? 'more' : 'less'} often than ${A}'s`; break;
    case 'timeToThrow': s = `${B} gets the ball out ${deltaWords(m, abs)} ${more ? 'later' : 'sooner'} than ${A}`; break;
    default: s = `${m.label}: ${B} is ${deltaWords(m, abs)} ${more ? 'higher' : 'lower'} than ${A}`;
  }
  return `${s} ${seeds}.`;
}

/**
 * Headline + supporting sentences for a PairedReport.
 * -> { headline, tone: 'B' | 'A' | 'mixed' | 'none', lines: [text], caveat }
 */
export function verdictLines(report, opts) {
  const o = opts || {};
  const A = o.a || 'A';
  const B = o.b || 'B';
  const caveat = 'Simulated estimates from this engine on identical seeds - not NFL statistics. "+/-" is a 95% confidence interval of the paired difference.';
  if (!report || report.n < 2) return { headline: 'Not enough paired plays yet.', tone: 'none', lines: [], caveat };
  if (report.identical) {
    return { headline: `${A} and ${B} played out identically on all ${report.n} seeds: the change has no effect on this play.`, tone: 'none', lines: [], caveat };
  }
  const lines = [];
  let forB = 0;
  let forA = 0;
  for (let i = 0; i < report.order.length; i++) {
    const m = report.metrics[report.order[i]];
    if (m.key === 'complete' || m.key === 'yards' || m.clear) lines.push(verdictText(m, o));
    if (m.favors === 'B') forB++;
    else if (m.favors === 'A') forA++;
  }
  let headline;
  let tone;
  if (forB > 0 && forA === 0) {
    tone = 'B';
    headline = `${B} is better for the offense on ${forB} measure${forB === 1 ? '' : 's'} and worse on none.`;
  } else if (forA > 0 && forB === 0) {
    tone = 'A';
    headline = `${A} is better for the offense on ${forA} measure${forA === 1 ? '' : 's'} and worse on none.`;
  } else if (forA > 0 && forB > 0) {
    tone = 'mixed';
    headline = `A trade-off: ${B} is better on ${forB} measure${forB === 1 ? '' : 's'}, ${A} on ${forA}.`;
  } else {
    tone = 'none';
    headline = `No clear winner over ${report.n} paired seeds: every difference is within the noise. Try more plays.`;
  }
  lines.push(`The result changed on ${report.outcomeChanged} of ${report.n} seeds.`);
  return { headline, tone, lines, caveat };
}

// ---------------------------------------------------------------------------------------------------------------
// One-variable experiments
// ---------------------------------------------------------------------------------------------------------------

function findPlayer(play, id) {
  const off = play.offense && Array.isArray(play.offense.players) ? play.offense.players : [];
  for (let i = 0; i < off.length; i++) if (off[i].id === id) return { player: off[i], team: 'O' };
  const def = play.defense && Array.isArray(play.defense.players) ? play.defense.players : [];
  for (let i = 0; i < def.length; i++) if (def[i].id === id) return { player: def[i], team: 'D' };
  return null;
}

const FIXED_VARIABLES = [
  { id: 'def.cushion', group: 'Defense', label: 'Corner cushion', unit: 'yd', min: 1, max: 15, step: 0.5, span: 6, get: (p) => p.defense.cushion, set: (p, v) => { p.defense.cushion = v; }, fallback: 7 },
  { id: 'def.safetyDepth', group: 'Defense', label: 'Safety depth', unit: 'yd', min: 6, max: 25, step: 0.5, span: 8, get: (p) => p.defense.safetyDepth, set: (p, v) => { p.defense.safetyDepth = v; }, fallback: 12 },
  { id: 'def.pressLevel', group: 'Defense', label: 'Press level (0.5+ presses the corners, 0.9+ the slots too)', unit: '', min: 0, max: 1, step: 0.1, span: 1, get: (p) => p.defense.pressLevel, set: (p, v) => { p.defense.pressLevel = v; }, fallback: 0 },
  { id: 'qb.aggressiveness', group: 'Quarterback plan', label: 'QB aggressiveness', unit: '', min: 0, max: 1, step: 0.05, span: 1, get: (p) => p.offense.qb.aggressiveness, set: (p, v) => { p.offense.qb.aggressiveness = v; }, fallback: 0.5 },
  { id: 'qb.riskTolerance', group: 'Quarterback plan', label: 'QB risk tolerance', unit: '', min: 0, max: 1, step: 0.05, span: 1, get: (p) => p.offense.qb.riskTolerance, set: (p, v) => { p.offense.qb.riskTolerance = v; }, fallback: 0.5 },
  { id: 'qb.minSeparation', group: 'Quarterback plan', label: 'QB minimum separation to throw', unit: 'yd', min: 0, max: 5, step: 0.25, span: 3, get: (p) => p.offense.qb.minSeparation, set: (p, v) => { p.offense.qb.minSeparation = v; }, fallback: 1.5 },
  { id: 'qb.anticipation', group: 'Quarterback plan', label: 'QB anticipation setting', unit: '', min: 0, max: 1, step: 0.05, span: 1, get: (p) => p.offense.qb.anticipation, set: (p, v) => { p.offense.qb.anticipation = v; }, fallback: 0.5 },
  { id: 'sit.fatigue', group: 'Situation', label: 'Fatigue (everybody)', unit: '', min: 0, max: 1, step: 0.05, span: 1, get: (p) => p.situation.fatigue, set: (p, v) => { p.situation.fatigue = v; }, fallback: 0 },
];

function publicDef(d, play) {
  const cur = d.get(play);
  return {
    id: d.id, group: d.group, label: d.label, unit: d.unit || '', kind: d.options ? 'choice' : 'number',
    min: d.min, max: d.max, step: d.step, span: d.span, options: d.options || null,
    current: d.options ? cur : (fin(cur) ? cur : d.fallback),
    format: d.options ? (v) => { const o = d.options.find((x) => x.value === v); return o ? o.label : String(v); } : (v) => (d.unit ? `${numText(v)} ${d.unit}` : numText(v)),
    set: d.set,
  };
}

function rawVariable(play, id) {
  if (typeof id !== 'string' || !isObj(play)) return null;
  for (let i = 0; i < FIXED_VARIABLES.length; i++) if (FIXED_VARIABLES[i].id === id) return FIXED_VARIABLES[i];
  if (id === 'def.coverageId') {
    return {
      id, group: 'Defense', label: 'Coverage', unit: '', options: COVERAGES.map((c) => ({ value: c.id, label: c.label })),
      get: (p) => getCoverage(p.defense.coverageId).id, set: (p, v) => { p.defense.coverageId = getCoverage(v).id; },
    };
  }
  const parts = id.split('.');
  if (parts[0] === 'param' && parts.length === 2) {
    const d = paramDef(parts[1]);
    if (!d) return null;
    return {
      id, group: `Lab: ${d.group}`, label: d.label, unit: '', min: d.min, max: d.max, step: d.step, span: (d.max - d.min) / 2, fallback: d.default,
      get: (p) => resolveParams(p.params)[d.key], set: (p, v) => { if (!isObj(p.params)) p.params = {}; p.params[d.key] = v; },
    };
  }
  if (parts[0] === 'attr' && parts.length === 3) {
    const hit = findPlayer(play, parts[1]);
    if (!hit || !ATTR_LABEL[parts[2]]) return null;
    const pid = parts[1];
    const key = parts[2];
    return {
      id, group: `Player ${pid}`, label: `${pid} ${ATTR_LABEL[key].toLowerCase()}`, unit: '', min: 0, max: 99, step: 1, span: 30, fallback: 50,
      get: (p) => { const h = findPlayer(p, pid); return h && h.player.attrs ? h.player.attrs[key] : undefined; },
      set: (p, v) => { const h = findPlayer(p, pid); if (h) h.player.attrs[key] = Math.round(v); },
    };
  }
  if (parts[0] === 'route' && parts.length === 3 && parts[2] === 'depth') {
    const hit = findPlayer(play, parts[1]);
    if (!hit || hit.team !== 'O' || routeBreakDepth(hit.player.route) === null) return null;
    const pid = parts[1];
    return {
      id, group: `Player ${pid}`, label: `${pid} route break depth${hit.player.route.name ? ` (${titleCase(hit.player.route.name).toLowerCase()})` : ''}`, unit: 'yd', min: 1, max: 30, step: 0.5, span: 8, fallback: 10,
      get: (p) => { const h = findPlayer(p, pid); return h ? routeBreakDepth(h.player.route) : undefined; },
      // The stem gets longer or shorter: every point moves downfield by the same amount, so the shape is kept.
      set: (p, v) => {
        const h = findPlayer(p, pid);
        const cur = h ? routeBreakDepth(h.player.route) : null;
        if (cur === null) return;
        const delta = v - cur;
        const pts = h.player.route.points;
        for (let i = 0; i < pts.length; i++) pts[i].dx = round(pts[i].dx + delta, 3);
        if (isObj(h.player.route.params) && fin(h.player.route.params.depth)) h.player.route.params.depth = round(h.player.route.params.depth + delta, 3);
      },
    };
  }
  if (parts[0] === 'split' && parts.length === 2) {
    const hit = findPlayer(play, parts[1]);
    if (!hit || hit.team !== 'O' || hit.player.pos === 'OL' || hit.player.pos === 'QB' || !hit.player.align || Math.abs(hit.player.align.dy) < 1.5) return null;
    const pid = parts[1];
    return {
      id, group: `Player ${pid}`, label: `${pid} split (yards from the ball)`, unit: 'yd', min: 2, max: 25, step: 0.5, span: 8, fallback: 10,
      get: (p) => { const h = findPlayer(p, pid); return h ? Math.abs(h.player.align.dy) : undefined; },
      set: (p, v) => { const h = findPlayer(p, pid); if (h) h.player.align.dy = (h.player.align.dy < 0 ? -1 : 1) * Math.abs(v); },
    };
  }
  return null;
}

/**
 * Definition of one experiment variable for this play, or null when it does not apply.
 * -> { id, group, label, unit, kind: 'number' | 'choice', min, max, step, span (default sweep width), options,
 *      current, format(value) }
 * Variable ids: 'def.cushion' | 'def.safetyDepth' | 'def.pressLevel' | 'def.coverageId' | 'qb.aggressiveness' |
 * 'qb.riskTolerance' | 'qb.minSeparation' | 'qb.anticipation' | 'sit.fatigue' | 'param.<key>' |
 * 'attr.<playerId>.<attrKey>' | 'route.<playerId>.depth' | 'split.<playerId>'.
 * Every one of them writes a PlayConfig field the engine reads; none touches an outcome.
 */
export function variableDef(play, id) {
  const d = rawVariable(play, id);
  if (!d) return null;
  const pub = publicDef(d, play);
  delete pub.set;
  return pub;
}

/** Attribute keys worth offering first for a position (the rest follow in ATTR_DEFS order). */
function attrOrder(pos) {
  const first = {
    QB: ['thp', 'sac', 'mac', 'dac', 'ant', 'pro', 'pka', 'tup'], WR: ['spd', 'acc', 'rel', 'srr', 'mrr', 'drr', 'cth', 'cit', 'ctc'],
    TE: ['spd', 'rel', 'mrr', 'cth', 'cit', 'pbk'], RB: ['spd', 'acc', 'cth', 'pbk', 'bwr'], FB: ['pbk', 'bwr', 'cth'], OL: ['pbk', 'anc', 'ftw', 'bwr', 'str'],
    CB: ['spd', 'acc', 'mcv', 'zcv', 'prs', 'rcv', 'bsk', 'rrc', 'rea'], NB: ['spd', 'mcv', 'zcv', 'rcv', 'bsk', 'rrc'], S: ['spd', 'zcv', 'mcv', 'rcv', 'bsk', 'rrc', 'prc'],
    ILB: ['spd', 'zcv', 'prc', 'rea', 'tak'], OLB: ['spd', 'zcv', 'fmv', 'pmv', 'bsh'], DE: ['fmv', 'pmv', 'bsh', 'spd', 'acc'], DT: ['pmv', 'bsh', 'str', 'fmv'],
  }[pos] || [];
  const out = first.slice();
  for (let i = 0; i < ATTR_DEFS.length; i++) if (out.indexOf(ATTR_DEFS[i].key) < 0) out.push(ATTR_DEFS[i].key);
  return out;
}

/**
 * Every variable that can be swept on this play, as select options: [{ value: id, label, group }].
 * Player variables (attributes, route depth, split) are listed for `playerId` only (the selected player).
 */
export function listVariables(play, playerId) {
  const out = [];
  if (!isObj(play)) return out;
  out.push({ value: 'def.coverageId', label: 'Coverage', group: 'Defense' });
  for (let i = 0; i < FIXED_VARIABLES.length; i++) out.push({ value: FIXED_VARIABLES[i].id, label: FIXED_VARIABLES[i].label, group: FIXED_VARIABLES[i].group });
  const hit = playerId ? findPlayer(play, playerId) : null;
  if (hit) {
    const group = `Player ${playerId}`;
    if (rawVariable(play, `route.${playerId}.depth`)) out.push({ value: `route.${playerId}.depth`, label: `${playerId} route break depth`, group });
    if (rawVariable(play, `split.${playerId}`)) out.push({ value: `split.${playerId}`, label: `${playerId} split`, group });
    const keys = attrOrder(hit.player.pos);
    for (let i = 0; i < keys.length; i++) out.push({ value: `attr.${playerId}.${keys[i]}`, label: `${playerId} ${ATTR_LABEL[keys[i]].toLowerCase()}`, group });
  }
  for (let i = 0; i < PARAM_DEFS.length; i++) out.push({ value: `param.${PARAM_DEFS[i].key}`, label: PARAM_DEFS[i].label, group: `Lab: ${PARAM_DEFS[i].group}` });
  return out;
}

/**
 * A copy of `play` with ONE variable set to `value` (the defense re-aligned, as the editor does).
 * -> { play, problems: [text], value (the value actually stored) }. problems is validatePlay's list: a non-empty
 * list means "this value does not make a legal play" and the copy must not be simulated.
 */
export function applyVariable(play, id, value) {
  const d = rawVariable(play, id);
  if (!d) return { play: null, problems: [`Unknown variable '${id}' for this play.`], value };
  const copy = clonePlay(play);
  let v = value;
  if (d.options) {
    if (!d.options.some((o) => o.value === v)) return { play: null, problems: [`'${v}' is not a choice of ${d.label}.`], value };
  } else {
    if (!fin(v)) return { play: null, problems: [`${d.label} needs a number.`], value };
    v = v < d.min ? d.min : v > d.max ? d.max : v;
  }
  d.set(copy, v);
  applyDefense(copy);
  return { play: copy, problems: validatePlay(copy), value: d.get(copy) };
}

/**
 * Draft mutator for the editor (store.actions.updatePlay): set ONE variable on `draft` in place. Returns true when
 * the variable exists and the value is usable. Does not re-align the defense (updatePlay does that itself).
 */
export function setVariable(draft, id, value) {
  const d = rawVariable(draft, id);
  if (!d) return false;
  let v = value;
  if (d.options) {
    if (!d.options.some((o) => o.value === v)) return false;
  } else {
    if (!fin(v)) return false;
    v = v < d.min ? d.min : v > d.max ? d.max : v;
  }
  d.set(draft, v);
  return true;
}

function snapStep(v, step) {
  if (!(step > 0)) return v;
  return round(Math.round(v / step) * step, 6);
}

/**
 * `count` (3..7) evenly spaced values for a numeric variable. With no from / to the sweep is centred on the current
 * value (width def.span) and shifted to stay inside [min, max]. Values are snapped to the variable's step and
 * duplicates removed, so fewer than `count` values can come back for a coarse variable.
 */
export function sweepValues(def, count, from, to) {
  if (!def || def.kind !== 'number') return [];
  const n = Math.max(3, Math.min(7, Math.floor(fin(count) ? count : 5)));
  let lo = fin(from) ? from : null;
  let hi = fin(to) ? to : null;
  if (lo === null || hi === null) {
    const span = Math.min(def.span, def.max - def.min);
    lo = def.current - span / 2;
    hi = def.current + span / 2;
    if (lo < def.min) { hi += def.min - lo; lo = def.min; }
    if (hi > def.max) { lo -= hi - def.max; hi = def.max; }
  }
  if (lo > hi) { const t = lo; lo = hi; hi = t; }
  lo = Math.max(def.min, lo);
  hi = Math.min(def.max, hi);
  const out = [];
  for (let i = 0; i < n; i++) {
    const v = snapStep(lo + ((hi - lo) * i) / (n - 1), def.step);
    const c = v < def.min ? def.min : v > def.max ? def.max : v;
    if (out.indexOf(c) < 0) out.push(c);
  }
  return out;
}

/**
 * Summary of a sweep. runs = [{ value, label, rows }] (rows of a batch per value, all on ONE seedBase).
 * -> { metric (def), points: [{ value, label, n, mean, ci, lo, hi, vsBase: PairedMetric | null }], baseIndex,
 *      best, worst (indices by the metric's good direction; null when it has none), lines: [text] }
 * `baseIndex` is the run every other one is paired against (opts.baseIndex, default 0).
 */
export function summarizeSweep(runs, metricKey, opts) {
  const def = METRIC_BY_KEY[metricKey] || WHATIF_METRICS[0];
  const list = Array.isArray(runs) ? runs : [];
  const o = opts || {};
  const baseIndex = fin(o.baseIndex) && o.baseIndex >= 0 && o.baseIndex < list.length ? Math.floor(o.baseIndex) : 0;
  const points = [];
  for (let i = 0; i < list.length; i++) {
    const vals = [];
    const rows = Array.isArray(list[i].rows) ? list[i].rows : [];
    for (let k = 0; k < rows.length; k++) {
      const v = def.value(rows[k]);
      if (v !== null) vals.push(v * def.scale);
    }
    const m = meanInterval(vals);
    points.push({
      value: list[i].value, label: list[i].label === undefined ? String(list[i].value) : list[i].label, n: m.n, mean: m.mean, ci: m.ci, lo: m.lo, hi: m.hi,
      vsBase: i === baseIndex || !list[baseIndex] ? null : pairedMetric(pairRows(list[baseIndex].rows, rows), def),
    });
  }
  let hiIdx = null;
  let loIdx = null;
  for (let i = 0; i < points.length; i++) {
    if (points[i].n === 0) continue;
    if (hiIdx === null || points[i].mean > points[hiIdx].mean) hiIdx = i;
    if (loIdx === null || points[i].mean < points[loIdx].mean) loIdx = i;
  }
  const best = def.better === 'none' ? null : def.better === 'high' ? hiIdx : loIdx;
  const worst = def.better === 'none' ? null : def.better === 'high' ? loIdx : hiIdx;
  const lines = [];
  const val = (p) => `${numText(p.mean, def.digits)} +/- ${numText(p.ci, def.digits)}${def.unit === '%' ? '%' : ` ${def.unit}`}`;
  if (hiIdx !== null && loIdx !== null && points.length > 1) {
    if (hiIdx === loIdx || Math.abs(points[hiIdx].mean - points[loIdx].mean) < 1e-9) {
      lines.push(`${def.label} is the same at every value tried: this variable does not move it on this play.`);
    } else {
      const pm = pairedMetric(pairRows(list[loIdx].rows, list[hiIdx].rows), def);
      lines.push(`${def.label} is highest at ${points[hiIdx].label} (${val(points[hiIdx])}) and lowest at ${points[loIdx].label} (${val(points[loIdx])}).`);
      const u = def.deltaUnit === 'points' ? 'points' : def.deltaUnit;
      lines.push(pm.clear
        ? `That gap is real on these seeds: ${numText(Math.abs(pm.diff), def.digits)} +/- ${numText(pm.ci, def.digits)} ${u} over ${pm.n} paired seeds.`
        : `That gap is NOT clear: ${numText(Math.abs(pm.diff), def.digits)} +/- ${numText(pm.ci, def.digits)} ${u} over ${pm.n} paired seeds, and the interval includes zero. Use more plays per value.`);
    }
  }
  return { metric: def, points, baseIndex, best, worst, lines };
}
