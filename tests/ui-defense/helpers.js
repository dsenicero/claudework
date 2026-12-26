// Test helpers for the defensive coordinator editor: edit a play exactly the way the store does
// (clone -> mutator -> applyDefense), then simulate it with the real engine.

import { clonePlay, normalizePlay, defaultPlay, buildPlay } from '../../src/offense/playbuilder.js';
import { applyDefense } from '../../src/defense/coverages.js';
import { runPlay } from '../../src/sim/engine.js';
import { deepFreeze } from '../../src/ui/store.js';

export const SEEDS = [11, 2024, 77031];

/** What store.dispatch(actions.updatePlay(mutator)) does to the play (frozen result, like the store's). */
export function edit(play, mutator) {
  const draft = clonePlay(play);
  const ok = mutator(draft);
  applyDefense(draft);
  return { play: deepFreeze(draft), ok };
}

export function frozenDefault(overrides) {
  return deepFreeze(defaultPlay(overrides));
}

export function frozenPlay(spec) {
  return deepFreeze(buildPlay(spec));
}

/** The recorded motion of a play for a seed: every frame, byte-exact. (recording.statics also stores the assignments,
 * so comparing whole recordings would "prove" a change even if no defender moved differently - frames cannot.) */
export function recordingOf(play, seed) {
  return JSON.stringify(runPlay(clonePlay(play), { seed, record: true }).recording.frames);
}

/** Number of SEEDS for which the two plays produce different recorded motion. */
export function seedsThatDiffer(a, b, seeds) {
  let n = 0;
  for (const s of seeds || SEEDS) if (recordingOf(a, s) !== recordingOf(b, s)) n++;
  return n;
}

/** Save / load round trip: JSON -> normalizePlay (what setPlay, storage and import do). */
export function roundTrip(play) {
  return deepFreeze(normalizePlay(JSON.parse(JSON.stringify(play))));
}

export function defender(play, id) {
  return play.defense.players.find((p) => p.id === id);
}

/** Recorded { x, y, t } of one player `seconds` after the snap (or at the last frame when the play ended earlier). */
export function trackAt(play, seed, id, seconds) {
  const rec = runPlay(clonePlay(play), { seed, record: true }).recording;
  const i = rec.meta.playerIds.indexOf(id);
  const stride = rec.meta.stride;
  const want = rec.meta.snapTick + Math.round(seconds / rec.meta.dt);
  let f = rec.frames[rec.frames.length - 1];
  for (let k = 0; k < rec.frames.length; k++) if (rec.frames[k].tick >= want) { f = rec.frames[k]; break; }
  return { x: f.p[i * stride], y: f.p[i * stride + 1], t: f.t, losX: rec.meta.losX, ballY: rec.meta.ballY };
}
