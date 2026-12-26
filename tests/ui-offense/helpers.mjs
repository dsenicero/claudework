// Shared helpers for the offense-designer tests: run the REAL engine on a play before and after an editor action.
import assert from 'node:assert/strict';

import { defaultPlay, clonePlay, validatePlay, buildPlay } from '../../src/offense/playbuilder.js';
import { applyDefense } from '../../src/defense/coverages.js';
import { runPlay } from '../../src/sim/engine.js';

export const SEEDS = Object.freeze([11, 12, 13, 14]);
export const MANY_SEEDS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

const cache = new Map();

/** JSON of every recorded frame (positions of all 22 players and the ball, tick by tick) for a play and a seed. */
export function frames(play, seed) {
  return JSON.stringify(runPlay(clonePlay(play), { seed, record: true }).recording.frames);
}

function baseFrames(base, seed) {
  let m = cache.get(base);
  if (!m) cache.set(base, (m = new Map()));
  if (!m.has(seed)) m.set(seed, frames(base, seed));
  return m.get(seed);
}

export const BASE = Object.freeze(defaultPlay());

export function playVs(coverageId, conceptId, formationId) {
  return buildPlay({
    formationId: formationId || 'gun_trips_r', personnel: '11', conceptId: conceptId || 'dagger',
    defense: { personnel: 'nickel', frontId: 'over', coverageId }, seed: 1,
  });
}

export const O = (play, id) => play.offense.players.find((p) => p.id === id);

/** Apply an edit the way the store does (private clone, then applyDefense). Returns { play, out }. */
export function edit(base, fn) {
  const play = clonePlay(base);
  const out = fn(play);
  applyDefense(play);
  return { play, out };
}

/**
 * The contract of every editor action: it reports a change, the play is still valid for the engine, and the
 * simulation actually plays out differently (recorded frames differ on at least `min` of the seeds).
 */
export function assertEditChangesSim(name, base, fn, opts) {
  const o = opts || {};
  const seeds = o.seeds || SEEDS;
  const { play, out } = edit(base, fn);
  assert.ok(out !== false && out !== null && out !== undefined && out !== -1, `${name}: the edit reported a change`);
  assert.notEqual(JSON.stringify(play), JSON.stringify(base), `${name}: the PlayConfig changed`);
  assert.deepEqual(validatePlay(play), [], `${name}: the edited play is valid`);
  let diff = 0;
  for (const s of seeds) if (frames(play, s) !== baseFrames(base, s)) diff++;
  assert.ok(diff >= (o.min || 1), `${name}: the recording changed on ${diff}/${seeds.length} seeds (wanted >= ${o.min || 1})`);
  return play;
}
