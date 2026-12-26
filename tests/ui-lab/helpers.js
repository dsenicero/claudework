// Shared helpers for tests/ui-lab (Coaching Lab, Situation editor, developer diagnostics).
import { defaultPlay, clonePlay, normalizePlay } from '../../src/offense/playbuilder.js';
import { applyDefense } from '../../src/defense/coverages.js';
import { runPlay } from '../../src/sim/engine.js';

export function basePlay() {
  return defaultPlay();
}

/** The default play against another coverage; `mutate(play)` may edit it before the defense is re-derived. */
export function withCoverage(coverageId, mutate) {
  const p = clonePlay(defaultPlay());
  p.defense.coverageId = coverageId;
  if (mutate) mutate(p);
  applyDefense(p);
  return p;
}

/** The default play with a situation patch, normalised exactly as the store does it. */
export function withSituation(patch) {
  const p = clonePlay(defaultPlay());
  Object.assign(p.situation, patch);
  return normalizePlay(p);
}

const cache = new Map();

/** Frame data (as one string) and result of a full run; cached per (label, seed) when a label is given. */
export function frames(play, seed, label) {
  const key = label ? `${label}|${seed}` : null;
  if (key && cache.has(key)) return cache.get(key);
  const out = runPlay(clonePlay(play), { seed, record: true });
  const v = { frames: JSON.stringify(out.recording.frames), result: JSON.stringify(out.result), recording: out.recording, events: out.events };
  if (key) cache.set(key, { frames: v.frames, result: v.result });
  return v;
}

/** How many of `seeds` give different frame data for play A and play B. Stops at the first difference when `first`. */
export function seedsThatDiffer(a, b, seeds, first) {
  let n = 0;
  for (const s of seeds) {
    if (frames(a, s).frames !== frames(b, s).frames) {
      n++;
      if (first) return n;
    }
  }
  return n;
}
