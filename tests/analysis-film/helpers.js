// Shared fixtures for the film-study analysis tests: real plays through the real engine (no mocks of the simulation).
import { runPlay } from '../../src/sim/engine.js';
import { defaultPlay } from '../../src/offense/playbuilder.js';
import { applyDefense } from '../../src/defense/coverages.js';

const cache = new Map();

/** Run the demo play against a coverage with a seed; cached. -> { play, recording, result, events } */
export function sim(seed, coverageId) {
  const key = `${seed}|${coverageId || ''}`;
  if (cache.has(key)) return cache.get(key);
  const play = JSON.parse(JSON.stringify(defaultPlay()));
  if (coverageId) {
    play.defense.coverageId = coverageId;
    applyDefense(play);
  }
  const r = runPlay(play, { seed });
  const out = { play, recording: r.recording, result: r.result, events: r.events };
  cache.set(key, out);
  return out;
}

export const COVERAGES = ['cover0', 'cover1', 'cover2', 'tampa2', 'cover3', 'quarters_match', 'cover6', 'zone_blitz'];

/** A spread of real plays: 8 coverages x 6 seeds. */
export function corpus() {
  const out = [];
  for (const c of COVERAGES) for (let s = 1; s <= 6; s++) out.push({ seed: s, coverageId: c, ...sim(s, c) });
  return out;
}

/** First play of the corpus whose result satisfies pred (throws when none: the test would be vacuous). */
export function findPlay(pred, what) {
  for (const p of corpus()) if (pred(p)) return p;
  for (const c of COVERAGES) for (let s = 7; s <= 40; s++) {
    const p = { seed: s, coverageId: c, ...sim(s, c) };
    if (pred(p)) return p;
  }
  throw new Error(`no play found for: ${what}`);
}

export function deepFreeze(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}
