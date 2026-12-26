// REGRESSION (Phase-2 audit, integrity lens): no dead knobs.
//
// A Coaching-Lab slider or a rating that changes nothing is a lie in the UI. These gates are GENERIC: they walk the
// schema, so a new slider / rating that is never read fails here by name without anybody writing a test for it.
//
//   - every PARAM_DEFS key: the play run at the slider's minimum and at its maximum differs in its result or event
//     log on at least one of a small set of plays (some sliders only act with wind / fatigue / variance on, so the
//     probe situation has all three);
//   - every ATTR_KEYS rating: all 22 players at 40 vs 95 in that one rating changes at least one play.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPlay } from '../../src/sim/engine.js';
import { buildPlay, clonePlay } from '../../src/offense/playbuilder.js';
import { PARAM_DEFS } from '../../src/core/params.js';
import { ATTR_KEYS } from '../../src/core/attributes.js';

const SPECS = [
  { formationId: 'gun_trips_r', conceptId: 'stick', defense: { coverageId: 'cover3' } },
  { formationId: 'gun_2x2', conceptId: 'four_verticals', defense: { coverageId: 'cover1' } },
  { formationId: 'singleback', conceptId: 'dagger', defense: { coverageId: 'zone_blitz' } },
  { formationId: 'gun_trips_r', conceptId: 'mesh', defense: { coverageId: 'cover2' } },
  { formationId: 'gun_2x2', conceptId: 'smash', defense: { coverageId: 'cover1' } },
  { formationId: 'gun_trips_r', conceptId: 'levels', defense: { coverageId: 'tampa2' } },
  { formationId: 'gun_2x2', conceptId: 'hank', defense: { coverageId: 'cover3' } },
  { formationId: 'gun_2x2', conceptId: 'spacing', defense: { coverageId: 'cover4_drop' } },
  { formationId: 'singleback', conceptId: 'y_cross', defense: { coverageId: 'cover1_robber' } },
  // crossers into bodies: catches in traffic (cit) are rare elsewhere
  { formationId: 'gun_trips_r', conceptId: 'mesh', defense: { coverageId: 'cover1' } },
  { formationId: 'gun_2x2', conceptId: 'drive', defense: { coverageId: 'cover2_man' } },
];
const SEEDS = [11, 12, 13, 14, 15, 16];

function probePlays() {
  return SPECS.map((s) => {
    const p = buildPlay(s);
    p.situation = { ...p.situation, fatigue: 0.6, weather: { windX: 4, windY: 6, rain: 0.3 } };
    p.variance = { ...(p.variance || {}), execution: 1, skill: 1 };
    return p;
  });
}

function signature(play) {
  let s = '';
  for (const seed of SEEDS) {
    const r = runPlay(play, { seed, record: false });
    // result + the whole event log (ticks, texts and logged numbers such as a catch's probability)
    s += JSON.stringify(r.result) + '|' + JSON.stringify(r.events) + '\n';
  }
  return s;
}

test('every Coaching-Lab slider changes at least one play between its minimum and its maximum', () => {
  const plays = probePlays();
  const dead = [];
  for (const d of PARAM_DEFS) {
    let live = false;
    for (const base of plays) {
      const lo = clonePlay(base);
      const hi = clonePlay(base);
      lo.params = { ...(lo.params || {}), [d.key]: d.min };
      hi.params = { ...(hi.params || {}), [d.key]: d.max };
      if (signature(lo) !== signature(hi)) { live = true; break; }
    }
    if (!live) dead.push(d.key);
  }
  assert.deepEqual(dead, [], `sliders that change nothing: ${dead.join(', ')}`);
});

test('every rating changes at least one play when all 22 players go from 40 to 95 in it', () => {
  const plays = probePlays();
  const dead = [];
  const withAll = (base, key, v) => {
    const p = clonePlay(base);
    for (const side of [p.offense.players, p.defense.players]) for (const pl of side) pl.attrs = { ...(pl.attrs || {}), [key]: v };
    return p;
  };
  for (const key of ATTR_KEYS) {
    let live = false;
    for (const base of plays) {
      if (signature(withAll(base, key, 40)) !== signature(withAll(base, key, 95))) { live = true; break; }
    }
    if (!live) dead.push(key);
  }
  assert.deepEqual(dead, [], `ratings that change nothing: ${dead.join(', ')}`);
});
