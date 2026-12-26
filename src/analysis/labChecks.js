// GRIDIRON LAB - self-checks the Coaching Lab can run in the browser (pure, no DOM, deterministic, no timing).
//
//   determinismCheck     run the same play + seed twice, fingerprint both recordings, compare
//   INTEGRITY_CHECKS     a quick subset of the simulation-integrity rules (docs/BRIEF.md) that fits in a second or two
//   paramSensitivity     does a Coaching Lab parameter change recordings of this play? (the "is this slider live" probe)
//   createBenchmark      a batch job for the plays-per-second benchmark (the CALLER measures the time: no clocks here)
//
// Each check builds its own worlds from private clones of the play. Nothing here touches the app's recording or the
// store, and nothing steps a world that is being displayed. The full rule suite is `npm test` (tests/integrity).

import { runPlay } from '../sim/engine.js';
import { frameCount, interpolateFrame, assignmentsAt, playerAt } from '../sim/recording.js';
import { clonePlay } from '../offense/playbuilder.js';
import { applyDefense } from '../defense/coverages.js';
import { paramDef } from '../core/params.js';
import { runBatchSync, aggregate, createBatch, advanceBatch, batchResult } from './montecarlo.js';
import { recordingHash, hashString } from './labDiagnostics.js';

function seedOf(play, seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) return seed >>> 0;
  return play && typeof play.seed === 'number' && Number.isFinite(play.seed) ? play.seed >>> 0 : 1;
}

function record(play, seed) {
  return runPlay(clonePlay(play), { seed, record: true });
}

function fingerprint(play, seed) {
  const out = record(play, seed);
  return { hash: recordingHash(out.recording), ticks: frameCount(out.recording), result: out.result, recording: out.recording };
}

function outcomeText(result) {
  if (!result) return 'no result';
  const y = typeof result.yards === 'number' ? `${Math.round(result.yards * 10) / 10} yd` : '';
  return `${result.outcome}${y ? ` ${y}` : ''}`;
}

/**
 * Simulate the play twice from scratch with the same seed and compare the fingerprints of the two recordings.
 * -> { equal, seed, hashA, hashB, ticks, outcome }
 */
export function determinismCheck(play, seed) {
  const s = seedOf(play, seed);
  const a = fingerprint(play, s);
  const b = fingerprint(play, s);
  return { equal: a.hash === b.hash && a.ticks === b.ticks, seed: s, hashA: a.hash, hashB: b.hash, ticks: a.ticks, outcome: outcomeText(a.result) };
}

function result(pass, detail) {
  return { pass, detail };
}

function checkSameSeed(play, seed) {
  const r = determinismCheck(play, seed);
  return result(r.equal, r.equal
    ? `Two fresh runs of seed ${r.seed} gave the same fingerprint ${r.hashA} over ${r.ticks} frames (${r.outcome}).`
    : `Seed ${r.seed} gave ${r.hashA} and then ${r.hashB}: the simulation is not reproducible.`);
}

function checkSeedMatters(play, seed) {
  const a = fingerprint(play, seed);
  for (let k = 1; k <= 3; k++) {
    const b = fingerprint(play, (seed + k) >>> 0);
    if (b.hash !== a.hash) return result(true, `Seed ${seed} -> ${a.hash} (${outcomeText(a.result)}); seed ${(seed + k) >>> 0} -> ${b.hash} (${outcomeText(b.result)}). Variation comes from the seed.`);
  }
  return result(false, `Seeds ${seed}..${seed + 3} all gave ${a.hash}: the seed has no effect on this play.`);
}

function checkReplayReadOnly(play, seed, ctx) {
  const given = ctx && ctx.recording && ctx.recordingPlay && typeof ctx.recordingSeed === 'number' ? ctx.recording : null;
  const rec = given || record(play, seed).recording;
  const srcPlay = given ? ctx.recordingPlay : play;
  const srcSeed = given ? ctx.recordingSeed : seed;
  const before = recordingHash(rec);
  // Scrub the way the replay does: fractional ticks forwards, then backwards, plus the assignment lookups.
  const n = frameCount(rec);
  const scratch = {};
  const tmp = {};
  let reads = 0;
  for (let t = 0; t <= n - 1; t += 0.37) {
    const f = interpolateFrame(rec, t, scratch);
    playerAt(rec, f, 0, tmp);
    reads++;
  }
  for (let t = n - 1; t >= 0; t -= 1.91) {
    interpolateFrame(rec, t, scratch);
    assignmentsAt(rec, t);
    reads++;
  }
  const after = recordingHash(rec);
  const fresh = recordingHash(record(srcPlay, srcSeed).recording);
  if (before !== after) return result(false, `Scrubbing changed the recording (${before} -> ${after}).`);
  if (fresh !== before) return result(false, `${given ? 'The recording on screen' : 'The recording'} (${before}) no longer matches a fresh simulation of the same play and seed (${fresh}).`);
  return result(true, `${given ? 'The recording on screen' : 'A recording'} was read ${reads} times forwards and backwards: fingerprint ${before} before and after, and equal to a fresh run of seed ${srcSeed}.`);
}

function checkAttributeLive(play, seed) {
  const base = fingerprint(play, seed);
  const mod = clonePlay(play);
  const off = mod.offense.players;
  let who = null;
  for (let i = 0; i < off.length; i++) {
    if (off[i].role === 'route' && off[i].attrs && typeof off[i].attrs.spd === 'number') {
      who = off[i];
      break;
    }
  }
  if (!who) return result(null, 'Skipped: no receiver is running a route on this play.');
  const was = who.attrs.spd;
  who.attrs.spd = was >= 60 ? was - 25 : was + 25;
  const b = fingerprint(mod, seed);
  return result(b.hash !== base.hash, b.hash !== base.hash
    ? `Changing ${who.id}'s Speed from ${was} to ${who.attrs.spd} changed the recording (${base.hash} -> ${b.hash}).`
    : `Changing ${who.id}'s Speed from ${was} to ${who.attrs.spd} changed nothing: the rating is not reaching the simulation.`);
}

function checkParamLive(play, seed) {
  const r = paramSensitivity(play, 'topSpeedScale', { seeds: [seed], values: [1.1] });
  return result(r.live, r.live
    ? 'Top-speed scale 1.00 -> 1.10 changed the recording: Coaching Lab sliders reach the engine.'
    : 'Top-speed scale 1.00 -> 1.10 changed nothing: Coaching Lab sliders are not reaching the engine.');
}

function sameStats(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function checkBatchFromRows(play, seed) {
  const n = 8;
  const batch = runBatchSync(play, { n, seedBase: seed });
  const rows = batch.plays;
  if (rows.length !== n || batch.n !== n) return result(false, `Asked for ${n} plays, got ${rows.length} rows (n = ${batch.n}).`);
  for (let i = 0; i < rows.length; i++) if (typeof rows[i].outcome !== 'string') return result(false, `Row ${i} has no outcome: an unfinished play was counted.`);
  const again = aggregate(rows);
  if (!sameStats(again, batch.stats)) return result(false, 'The batch statistics differ from the statistics recomputed from its own rows.');
  let complete = 0;
  for (let i = 0; i < rows.length; i++) if (rows[i].outcome === 'complete') complete++;
  if (batch.stats.outcomes.complete !== complete) return result(false, `Statistics say ${batch.stats.outcomes.complete} completions, the rows hold ${complete}.`);
  return result(true, `${n} plays finished, ${n} rows; statistics recomputed from the rows match (${complete} complete, ${batch.stats.yardsPerPlay.toFixed(1)} yd/play).`);
}

function deepestDx(rec, idx) {
  const stride = rec.meta.stride;
  let best = -Infinity;
  for (let f = 0; f < rec.frames.length; f++) {
    if (rec.frames[f].ball[3] >= 3) break; // until the ball is in the air / dead: the drop, not the rally
    const dx = rec.frames[f].p[idx * stride] - rec.meta.losX;
    if (dx > best) best = dx;
  }
  return best;
}

function checkTampaMike(play, seed) {
  const tampa = clonePlay(play);
  tampa.defense.coverageId = 'tampa2';
  tampa.defense.overrides = {};
  applyDefense(tampa);
  let mikeId = null;
  for (let i = 0; i < tampa.defense.players.length; i++) {
    const a = tampa.defense.players[i].assignment;
    if (a && a.type === 'zone' && a.zone === 'tampa_middle') mikeId = tampa.defense.players[i].id;
  }
  if (!mikeId) return result(null, 'Skipped: this defensive package has no middle runner in Tampa 2.');
  const cover2 = clonePlay(play);
  cover2.defense.coverageId = 'cover2';
  cover2.defense.overrides = {};
  applyDefense(cover2);
  const a = record(tampa, seed).recording;
  const b = record(cover2, seed).recording;
  const idx = a.meta.playerIds.indexOf(mikeId);
  const idxB = b.meta.playerIds.indexOf(mikeId);
  if (idx < 0 || idxB < 0) return result(null, 'Skipped: the middle linebacker is not on the field in both coverages.');
  const da = deepestDx(a, idx);
  const db = deepestDx(b, idxB);
  const pass = da - db >= 2;
  return result(pass, `${mikeId} drops to ${da.toFixed(1)} yd in Tampa 2 and ${db.toFixed(1)} yd in Cover 2 before the throw (same seed)${pass ? ': he carries the deep middle.' : ': the two coverages look the same in the middle.'}`);
}

/**
 * Quick integrity checks, in display order. run(play, seed, ctx) -> { pass: true | false | null (not applicable),
 * detail: plain-English sentence with the numbers }. ctx = { recording?, recordingPlay?, recordingSeed? } lets the
 * replay check use the recording that is on screen.
 */
export const INTEGRITY_CHECKS = Object.freeze([
  Object.freeze({ id: 'same-seed', rule: 'Rule 9', title: 'Same play + same seed = identical telemetry', run: checkSameSeed }),
  Object.freeze({ id: 'seed-matters', rule: 'Seed', title: 'A different seed gives a different play', run: checkSeedMatters }),
  Object.freeze({ id: 'replay-read-only', rule: 'Rule 10', title: 'Replay and scrubbing never change the result', run: checkReplayReadOnly }),
  Object.freeze({ id: 'attribute-live', rule: 'Rule 11', title: 'Changing a rating changes the simulation', run: checkAttributeLive }),
  Object.freeze({ id: 'param-live', rule: 'Lab', title: 'Coaching Lab sliders reach the engine', run: checkParamLive }),
  Object.freeze({ id: 'batch-from-rows', rule: 'Rule 12', title: 'Batch statistics come from completed plays', run: checkBatchFromRows }),
  Object.freeze({ id: 'tampa-mike', rule: 'Rule 5', title: 'Tampa 2 middle linebacker differs from Cover 2', run: checkTampaMike }),
]);

/** Run one check by id. Never throws: an exception is reported as a failed check. */
export function runIntegrityCheck(id, play, seed, ctx) {
  let def = null;
  for (let i = 0; i < INTEGRITY_CHECKS.length; i++) if (INTEGRITY_CHECKS[i].id === id) def = INTEGRITY_CHECKS[i];
  if (!def) return { id, pass: false, detail: `Unknown check '${id}'.` };
  try {
    const r = def.run(play, seedOf(play, seed), ctx || null);
    return { id, pass: r.pass, detail: r.detail };
  } catch (err) {
    return { id, pass: false, detail: `The check crashed: ${err && err.message ? err.message : err}` };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Parameter sensitivity
// ---------------------------------------------------------------------------------------------------------------

/**
 * The play a parameter needs in order to have something to act on. Most parameters act on any pass play; the wind
 * effect needs wind. Returns a private clone (the argument is never mutated).
 */
export function probePlayFor(play, key) {
  const p = clonePlay(play);
  if (key === 'windEffect') {
    const w = p.situation.weather || { windX: 0, windY: 0, rain: 0 };
    if (!(Math.abs(w.windX) > 0) && !(Math.abs(w.windY) > 0)) p.situation.weather = { windX: 6, windY: 5, rain: w.rain || 0 };
  }
  return p;
}

/**
 * Does parameter `key` change this play's recordings? For every seed the play is simulated at its current value and
 * at each test value (default: the two ends of the slider) and the frame data is compared.
 * opts = { seeds: [n] (default: 3 seeds from the play's seed), values: [n], refCache: {} (see below) }
 * -> { key, runs (comparisons made), changed (comparisons whose frame data differed), outcomesChanged (whose Result
 *      differed: yards, outcome, the logged completion / interception estimates), affected (either), live (affected > 0),
 *      perValue: [{ value, changed, outcomesChanged }] }
 */
export function paramSensitivity(play, key, opts) {
  const d = paramDef(key);
  if (!d) throw new Error(`paramSensitivity: unknown parameter '${key}'`);
  const o = opts || {};
  const base0 = seedOf(play);
  const seeds = Array.isArray(o.seeds) && o.seeds.length > 0 ? o.seeds : [base0, (base0 + 1) >>> 0, (base0 + 2) >>> 0];
  const current = play.params && Object.prototype.hasOwnProperty.call(play.params, key) ? play.params[key] : d.default;
  const values = (Array.isArray(o.values) && o.values.length > 0 ? o.values : [d.min, d.max]).filter((v) => v !== current);
  // opts.refCache: a plain object the caller may share between calls FOR THE SAME PLAY (any parameter), so the
  // unmodified reference runs are simulated once per seed instead of once per parameter.
  const cache = o.refCache && typeof o.refCache === 'object' && !Object.prototype.hasOwnProperty.call(play.params || {}, key) ? o.refCache : null;
  const ref = [];
  for (let s = 0; s < seeds.length; s++) {
    const ck = `seed:${seeds[s]}`;
    if (cache && cache[ck]) {
      ref.push(cache[ck]);
      continue;
    }
    const out = record(play, seeds[s]);
    const entry = { frames: hashString(JSON.stringify(out.recording.frames)), result: JSON.stringify(out.result) };
    if (cache) cache[ck] = entry;
    ref.push(entry);
  }
  const perValue = [];
  let changed = 0;
  let outcomesChanged = 0;
  let affected = 0;
  let runs = 0;
  for (let v = 0; v < values.length; v++) {
    const mod = clonePlay(play);
    mod.params = { ...(mod.params || {}), [key]: values[v] };
    let c = 0;
    let oc = 0;
    for (let s = 0; s < seeds.length; s++) {
      const out = record(mod, seeds[s]);
      runs++;
      const f = hashString(JSON.stringify(out.recording.frames)) !== ref[s].frames;
      const r = JSON.stringify(out.result) !== ref[s].result;
      if (f) c++;
      if (r) oc++;
      if (f || r) affected++;
    }
    perValue.push({ value: values[v], changed: c, outcomesChanged: oc });
    changed += c;
    outcomesChanged += oc;
  }
  return { key, runs, changed, outcomesChanged, affected, live: affected > 0, perValue };
}

// ---------------------------------------------------------------------------------------------------------------
// Benchmark
// ---------------------------------------------------------------------------------------------------------------

/**
 * A benchmark job: `n` light (no frames) simulations of the play on consecutive batch seeds.
 * -> { total, done(), advance(maxPlays) -> plays run by this call, summary() -> { n, outcomes } }
 * The caller wraps advance() in its own clock (the UI's high-resolution timer): simulation code never reads time.
 */
export function createBenchmark(play, n, seedBase) {
  const job = createBatch(play, { n, seedBase: seedOf(play, seedBase) });
  return {
    total: job.total,
    done: () => job.done,
    advance: (maxPlays) => advanceBatch(job, maxPlays),
    summary: () => {
      const r = batchResult(job);
      return { n: r.n, outcomes: r.stats.outcomes };
    },
  };
}

/** plays, total milliseconds -> { msPerPlay, playsPerSecond } (0 when nothing ran). */
export function benchmarkRates(plays, ms) {
  if (!(plays > 0) || !(ms > 0)) return { msPerPlay: 0, playsPerSecond: 0 };
  return { msPerPlay: ms / plays, playsPerSecond: (plays * 1000) / ms };
}
