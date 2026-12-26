// Phase 5 - rating effects repair. Tests for the two mechanisms that were kept (notes/phase5-attrs.md, DECISIONS.md "Phase 5 -
// rating effects"). Every comparison runs the same seeds on both sides. The thresholds sit between the value measured
// with the mechanism switched off and the value measured with it on (both in the comments, seeds from 1000), so they
// pin the mechanism and its direction, not the last decimal.

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildPlay, clonePlay } from '../../src/offense/playbuilder.js';
import { runPlayLight, runPlay } from '../../src/sim/engine.js';
import {
  HIGH_LOW_BY_FEET, HIGH_LOW_DECLARED_SPEED, HIGH_LOW_HOLD_SEC,
  ETA_ANTICIPATES_BURST, ETA_FLOOR, ETA_FLOOR_MIN, ETA_SENSE_FULL_FLOOR, ETA_GENERIC_ACCEL, ETA_GENERIC_TOP, burstEta,
} from '../../src/sim/qbBrain.js';

const SEED0 = 1000;
const ALL = [
  'cover0', 'cover1', 'cover1_robber', 'cover2', 'cover2_man', 'tampa2', 'cover3', 'cover3_buzz', 'cover3_sky',
  'cover4_drop', 'quarters_match', 'cover6', 'cover0_blitz', 'zone_blitz',
];

function make(formationId, conceptId, coverageId, o = {}) {
  const p = buildPlay({ formationId, conceptId, defense: { coverageId } });
  for (const q of p.offense.players) {
    if (q.pos !== 'QB') continue;
    if (o.ant !== undefined) q.attrs.ant = o.ant;
    if (o.pka !== undefined) q.attrs.pka = o.pka;
  }
  return p;
}

// specs: [[formationId, conceptId], ...] x coverages x n seeds.
function batch(specs, coverages, n, o) {
  const out = { n: 0, yards: 0, complete: 0, sacks: 0, throwaways: 0, sinks: 0, squats: 0 };
  for (const [f, c] of specs) {
    for (const cov of coverages) {
      const p = make(f, c, cov, o);
      for (let s = SEED0; s < SEED0 + n; s++) {
        const r = runPlayLight(clonePlay(p), s);
        out.n++;
        out.yards += r.result.yards || 0;
        if (r.result.outcome === 'complete') out.complete++;
        if (r.result.outcome === 'sack') out.sacks++;
        if (r.result.outcome === 'throwaway') out.throwaways++;
        const e = r.events.find((x) => x.type === 'read_progress' && x.data && x.data.sinks !== undefined);
        if (e) {
          if (e.data.sinks) out.sinks++;
          else out.squats++;
        }
      }
    }
  }
  out.ypp = out.yards / out.n;
  return out;
}

test('constants: the two mechanisms are on, with the documented values', () => {
  assert.equal(HIGH_LOW_BY_FEET, true);
  assert.equal(HIGH_LOW_DECLARED_SPEED, 1.5);
  assert.equal(HIGH_LOW_HOLD_SEC, 0.35);
  assert.equal(ETA_ANTICIPATES_BURST, true);
  assert.equal(ETA_FLOOR, 4.5);
  assert.equal(ETA_FLOOR_MIN, 2);
  assert.equal(ETA_SENSE_FULL_FLOOR, 0.92);
  assert.equal(ETA_GENERIC_ACCEL, 8);
  assert.equal(ETA_GENERIC_TOP, 7.5);
});

// ---- 1. high-low read from the key defender's feet ---------------------------------------------------------------

const DRIVE = [['gun_trips_r', 'drive']];

test('QB Anticipation no longer flips the high-low read: Drive, 25 v 99 on the same 84 snaps', () => {
  // off: 9.68 v 5.48 yd/play, sacks 1 v 12 (the imagined catch point of the dig moved with his anticipation and the
  // key "squatted"). on: 9.53 v 9.63, sacks 2 v 2.
  const lo = batch(DRIVE, ALL, 6, { ant: 25 });
  const hi = batch(DRIVE, ALL, 6, { ant: 99 });
  assert.ok(hi.ypp >= lo.ypp - 2, `Anticipation 99 gains ${hi.ypp.toFixed(2)} yd/play v ${lo.ypp.toFixed(2)} at 25 (was 4.2 less)`);
  assert.ok(hi.sacks <= lo.sacks + 4, `Anticipation 99 is sacked ${hi.sacks} times v ${lo.sacks} at 25 (was 12 v 1)`);
  // the read itself: the same share of "squats" at both ratings (off: 3 v 52 of 78; on: 28 v 29)
  assert.ok(Math.abs(hi.squats - lo.squats) <= 12, `"squats" reads ${lo.squats} at 25 v ${hi.squats} at 99`);
});

test('the stock quarterback reads a sinking key as sinking: Drive and Smash, 84 snaps each', () => {
  // Drive off: sinks 30 / squats 48, 5.77 yd/play, 11 sacks. on: 49 / 29, 9.61, 2.
  const d = batch(DRIVE, ALL, 6, {});
  assert.ok(d.sinks > d.squats, `Drive: sinks ${d.sinks} v squats ${d.squats}`);
  assert.ok(d.ypp >= 7.5, `Drive gains ${d.ypp.toFixed(2)} yd/play (5.77 before)`);
  assert.ok(d.sacks <= 8, `Drive: ${d.sacks} sacks of 84 (11 before)`);
  // Smash off: sinks 47 / squats 31, 9 sacks. on: 67 / 11, 5.
  const s = batch([['gun_2x2', 'smash']], ALL, 6, {});
  assert.ok(s.sinks >= 55, `Smash: sinks ${s.sinks} of ${s.sinks + s.squats} reads (47 before)`);
  assert.ok(s.sacks <= 7, `Smash: ${s.sacks} sacks of 84 (9 before)`);
});

test('a high-low read is still made on every snap it was made on, and never before the first read time', () => {
  // the hold (HIGH_LOW_HOLD_SEC) delays an undeclared key's read, it does not skip it: 78 reads of 84 on and off
  const d = batch(DRIVE, ALL, 6, {});
  assert.ok(d.sinks + d.squats >= 74, `${d.sinks + d.squats} high-low reads on 84 Drive snaps`);
  const p = make('gun_trips_r', 'drive', 'cover3');
  for (let s = SEED0; s < SEED0 + 10; s++) {
    const r = runPlayLight(clonePlay(p), s);
    const e = r.events.find((x) => x.type === 'read_progress' && x.data && x.data.sinks !== undefined);
    if (e) assert.ok(e.t >= 0.6, `seed ${s}: the high-low read came ${e.t.toFixed(2)} s after the snap`);
  }
});

// ---- 2. pocket awareness: the bias of his time-to-contact estimate -----------------------------------------------

test('burstEta: a rusher just off his block is nearer in time than his present speed says; a rusher at speed is not', () => {
  // 3.5 yd away, seen closing at 2 yd/s in a picture 0.23 s old: the old estimate was (3.5 - 1) / 4.5 = 0.56 s
  const e = burstEta(3.5, 2, 0.23);
  assert.ok(e > 0.3 && e < 0.5, `burst estimate ${e.toFixed(3)} s`);
  // already at the generic top speed: plain distance / speed, no bias
  assert.ok(Math.abs(burstEta(6, ETA_GENERIC_TOP, 0.2) - 5 / ETA_GENERIC_TOP) < 1e-9);
  // faster than the generic top: his own speed is used, never a slower one
  assert.ok(Math.abs(burstEta(6, 9, 0.2) - 5 / 9) < 1e-9);
  // inside contact range: no time left; monotone in distance and in closing speed
  assert.equal(burstEta(0.9, 3, 0.2), 0);
  assert.ok(burstEta(4, 2, 0.2) > burstEta(3, 2, 0.2));
  assert.ok(burstEta(4, 2, 0.2) > burstEta(4, 5, 0.2));
  // a staler picture means he has come further since: shorter
  assert.ok(burstEta(4, 2, 0.3) < burstEta(4, 2, 0.15));
});

test('rating direction: Pocket Awareness 25 -> 99 on the same 350 snaps takes sacks away', () => {
  // five plays with a pass rush that gets home x 14 coverages x 5 seeds. off: 26 v 26 sacks. on: 27 v 14.
  const specs = [['gun_trips_r', 'drive'], ['gun_2x2', 'mills'], ['gun_trips_r', 'stick'], ['gun_trips_r', 'spacing'], ['gun_2x2', 'mesh']];
  const lo = batch(specs, ALL, 5, { pka: 25 });
  const hi = batch(specs, ALL, 5, { pka: 99 });
  assert.ok(lo.sacks - hi.sacks >= 6, `sacks ${lo.sacks} at 25 v ${hi.sacks} at 99 (26 v 26 before)`);
  // he gets rid of the ball instead (off: 14 v 11 throwaways; on: 5 v 14)
  assert.ok(hi.throwaways > lo.throwaways, `throwaways ${lo.throwaways} at 25 v ${hi.throwaways} at 99`);
});

// ---- determinism --------------------------------------------------------------------------------------------------

test('the changed plays are deterministic and their recordings survive a JSON round trip', () => {
  const cases = [
    make('gun_trips_r', 'drive', 'cover2', { ant: 99 }),
    make('gun_2x2', 'smash', 'cover3'),
    make('gun_2x2', 'mills', 'cover2_man', { pka: 25 }),
    make('gun_trips_r', 'stick', 'cover0_blitz', { pka: 99 }),
  ];
  for (const p of cases) {
    for (const seed of [SEED0, SEED0 + 7]) {
      const a = JSON.stringify(runPlay(clonePlay(p), { seed }).recording);
      const b = JSON.stringify(runPlay(clonePlay(p), { seed }).recording);
      assert.equal(a, b, `${p.name || 'play'} seed ${seed}: two runs differ`);
      assert.equal(JSON.stringify(JSON.parse(a)), a, `seed ${seed}: the recording changes in a JSON round trip`);
    }
  }
});
