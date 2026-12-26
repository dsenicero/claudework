// Phase 4 final pass: one test per engine repair made after the adversarial verification
// (notes/phase4-final.md). Browser-side repairs are pinned in tests/ui/smoke.checks.mjs ("final pass: ...").
// Run: node --test "tests/regression/phase4-final.test.js"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runPlay, runPlayLight } from '../../src/sim/engine.js';
import { assignmentsAt } from '../../src/sim/recording.js';
import { buildPlay, clonePlay } from '../../src/offense/playbuilder.js';
import { derive, makeAttrs, QB_DROP_AGI } from '../../src/core/attributes.js';
import { rngHash, rngHashNormal } from '../../src/core/rng.js';
import { ENGAGED_REACH_FRAC } from '../../src/sim/catch.js';
import { RUSHER_INT_SHARE, SIGMA_BELIEF_CAP } from '../../src/sim/qbEval.js';
import { SLOW_READER_DWELL } from '../../src/sim/qbBrain.js';

const light = (conceptId, coverageId, seed, extra) => {
  const p = buildPlay({ conceptId, seed, defense: { coverageId }, ...(extra || {}) });
  return runPlayLight(p, seed);
};
const pct = (n, d) => (100 * n) / Math.max(1, d);

// ---- a blocked pass rusher is neither "dropped off the line" nor a reason to pull a thrown ball back down ----------
test('decision log: a rusher is never described as having "dropped off the line"; blocked linemen rarely abort a throw', () => {
  assert.ok(ENGAGED_REACH_FRAC <= 0.85, 'a defender locked up with a blocker does not reach to his full standing height');
  assert.ok(RUSHER_INT_SHARE <= 0.3, 'a rusher in the lane is a deflection risk, not an interception risk');
  let plays = 0;
  let wrong = 0;
  let pulls = 0;
  let example = '';
  for (const conceptId of ['dagger', 'smash', 'hoss_y_juke', 'spacing', 'hank', 'mesh']) {
    for (const coverageId of ['cover3', 'cover1', 'tampa2']) {
      for (let seed = 1000; seed < 1008; seed++) {
        const p = buildPlay({ conceptId, seed, defense: { coverageId } });
        const { recording: rec } = runPlay(p, {});
        plays++;
        for (const e of rec.events) {
          const t = e.text || '';
          if (/pulls the ball down: (?:end|tackle) /.test(t)) pulls++;
          const m = /(\w+) has dropped off the line/.exec(t);
          if (!m) continue;
          const a = assignmentsAt(rec, e.tick)[m[1]] || {};
          if (a.type === 'rush' || a.type === 'blitz') { wrong++; if (!example) example = `${conceptId}/${coverageId}#${seed} t=${e.t}: ${t}`; }
        }
      }
    }
  }
  assert.equal(wrong, 0, `a player whose assignment is to rush was said to have dropped off the line ${wrong} times in ${plays} plays, e.g. ${example}`);
  // (was 244 in 1200 plays = 20 per 100; a free rusher with his hands up can still make him hold it)
  assert.ok(pct(pulls, plays) <= 6, `pull-downs blamed on a defensive lineman: ${pulls} in ${plays} plays`);
});

// ---- quick game against a four-man rush is not a sack-fest ------------------------------------------------------------
test('quick game vs a four-man rush: Smash, Hoss Y-Juke, Hank and Spacing are not sacked on a third of the snaps', () => {
  const N = 30;
  let all = 0;
  let allSacks = 0;
  for (const conceptId of ['smash', 'hoss_y_juke', 'hank', 'spacing']) {
    for (const coverageId of ['tampa2', 'cover1']) {
      let sacks = 0;
      for (let s = 0; s < N; s++) if (light(conceptId, coverageId, 1000 + s).result.outcome === 'sack') sacks++;
      all += N;
      allSacks += sacks;
      // (before the final pass, 100 seeds: Smash 53% / 50%, Hoss 53%, Hank 38%, Spacing 37% / 27%)
      assert.ok(pct(sacks, N) <= 30, `${conceptId} vs ${coverageId}: sacked on ${sacks} of ${N} snaps`);
    }
  }
  assert.ok(pct(allSacks, all) <= 14, `quick game pooled: ${allSacks} sacks in ${all} snaps`);
});

// ---- option routes: the quarterback and the receiver read the same picture -------------------------------------------
test('option route: the quarterback throws to the break the receiver takes (Hoss Y-Juke is completed, not thrown behind him)', () => {
  let thrown = 0;
  let caught = 0;
  let behind = 0;
  for (const coverageId of ['cover3', 'tampa2', 'cover1', 'quarters_match']) {
    for (let s = 0; s < 25; s++) {
      const r = light('hoss_y_juke', coverageId, 1000 + s);
      if (r.result.targetId !== 'Y') continue;
      if (r.result.outcome !== 'complete' && r.result.outcome !== 'incomplete' && r.result.outcome !== 'interception') continue;
      thrown++;
      if (r.result.outcome === 'complete') caught++;
      const inc = r.events.find((e) => e.type === 'incomplete');
      if (inc && inc.data && inc.data.reason === 'behind' && inc.data.missBy > 1.5) behind++;
    }
  }
  assert.ok(thrown >= 60, `the option route is thrown (${thrown} of 100)`);
  // (with the expectation re-read every tick: 4 completions and 33 "behind him by 2 yd" in 40 throws vs Cover 3)
  assert.ok(pct(caught, thrown) >= 70, `option route completions: ${caught} of ${thrown}`);
  assert.ok(pct(behind, thrown) <= 12, `option throws that went to the other break: ${behind} of ${thrown}`);
});

// ---- the quarterback's reading of coverage: a poor reader is worse off, not better off ------------------------------
test('QB awareness + play recognition 99 vs 25 on 1,024 paired snaps: the poor reader takes more sacks and gains less', () => {
  assert.ok(SLOW_READER_DWELL > 0, 'a poor reader needs longer on each read');
  const SPECS = [
    { formationId: 'gun_trips_r', conceptId: 'dagger' }, { formationId: 'gun_2x2', conceptId: 'mesh' },
    { formationId: 'gun_2x2', conceptId: 'smash' }, { formationId: 'gun_trips_r', conceptId: 'flood' },
    { formationId: 'gun_trips_r', conceptId: 'stick' }, { formationId: 'gun_trips_r', conceptId: 'y_cross' },
    { formationId: 'gun_2x2', conceptId: 'four_verticals' }, { formationId: 'gun_trips_r', conceptId: 'drive' },
  ];
  const arm = (level) => {
    const out = { sacks: 0, yards: 0, ints: 0, n: 0, each: [] };
    for (const spec of SPECS) {
      for (const coverageId of ['cover1', 'cover3', 'cover2', 'quarters_match']) {
        const p = buildPlay({ ...spec, defense: { coverageId } });
        for (const pl of p.offense.players) if (pl.pos === 'QB') { pl.attrs.awr = level; pl.attrs.prc = level; }
        for (let s = 0; s < 32; s++) {
          const r = runPlayLight(clonePlay(p), (31337 + s * 104729) >>> 0).result;
          out.n++;
          out.yards += r.yards;
          out.each.push(r.yards);
          if (r.outcome === 'sack') out.sacks++;
          if (r.outcome === 'interception') out.ints++;
        }
      }
    }
    return out;
  };
  const lo = arm(25);
  const hi = arm(99);
  assert.equal(lo.n, 1024);
  const d = hi.each.map((y, i) => y - lo.each[i]);
  const mean = d.reduce((a, b) => a + b, 0) / d.length;
  const se = Math.sqrt(d.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (d.length - 1) / d.length);
  // (before the final pass, 1,600 paired snaps: sacks 5.6% -> 11.0% and yards/play -0.54 going from 25 to 99)
  assert.ok(lo.sacks > hi.sacks, `sacks: rating 25 ${lo.sacks}, rating 99 ${hi.sacks} of ${lo.n}`);
  assert.ok(lo.ints >= hi.ints, `interceptions: rating 25 ${lo.ints}, rating 99 ${hi.ints}`);
  assert.ok(mean > se, `yards per play, 99 minus 25: ${mean.toFixed(2)} +/- ${se.toFixed(2)} SE (must be positive by more than one SE)`);
});

// ---- an inaccurate passer throws and misses; he does not stop throwing -----------------------------------------------
test('accuracy at the bottom of the range: the quarterback still throws (no cliff of sacks and throwaways)', () => {
  assert.ok(SIGMA_BELIEF_CAP >= 1 && SIGMA_BELIEF_CAP <= 2);
  const run = (scale) => {
    const o = { att: 0, comp: 0, sacks: 0, ta: 0, n: 0 };
    for (const conceptId of ['dagger', 'mesh', 'smash', 'flood']) {
      for (const coverageId of ['cover1', 'cover3', 'cover2', 'quarters_match']) {
        const p = buildPlay({ conceptId, defense: { coverageId } });
        p.params = { ...(p.params || {}), throwAccuracyScale: scale };
        for (let s = 0; s < 10; s++) {
          const r = runPlayLight(clonePlay(p), 808 + s * 7919).result;
          o.n++;
          if (r.outcome === 'sack') o.sacks++;
          if (r.outcome === 'throwaway') o.ta++;
          if (r.outcome === 'complete' || r.outcome === 'incomplete' || r.outcome === 'interception') o.att++;
          if (r.outcome === 'complete') o.comp++;
        }
      }
    }
    return o;
  };
  const wild = run(0.25);
  const normal = run(1);
  // (before: 0 completions, 44% sacks and 45% throwaways in 192 snaps at 0.25)
  assert.ok(pct(wild.att, wild.n) >= 60, `at the slider minimum he still attempts a pass on ${wild.att} of ${wild.n} snaps`);
  assert.ok(pct(wild.sacks, wild.n) <= 25, `sacks at the slider minimum: ${wild.sacks} of ${wild.n}`);
  assert.ok(wild.comp > 0 && pct(wild.comp, wild.att) < pct(normal.comp, normal.att) - 15, `completion ${wild.comp}/${wild.att} at 0.25 vs ${normal.comp}/${normal.att} at 1.0`);
});

// ---- a quarterback's drop is footwork, not coverage technique ---------------------------------------------------------
test('a quarterback\'s dropback speed does not depend on his Man / Zone Coverage ratings (a cornerback\'s backpedal does)', () => {
  const qb = (o) => derive({ pos: 'QB', attrs: makeAttrs(null, { agi: 60, ftw: 70, ...o }) }).backpedalSpeedFrac;
  const cb = (o) => derive({ pos: 'CB', attrs: makeAttrs(null, { agi: 60, ftw: 70, ...o }) }).backpedalSpeedFrac;
  assert.equal(qb({ mcv: 5, zcv: 5 }), qb({ mcv: 95, zcv: 95 }));
  assert.ok(qb({ agi: 95 }) > qb({ agi: 30 }) && qb({ ftw: 95 }) > qb({ ftw: 30 }), 'agility and footwork set it');
  assert.ok(QB_DROP_AGI > 0 && QB_DROP_AGI < 1);
  assert.ok(cb({ mcv: 95, zcv: 95 }) > cb({ mcv: 5, zcv: 5 }), 'a defender\'s backpedal still uses his coverage technique');
});

// ---- one audited source of pseudo-random values -----------------------------------------------------------------------
test('randomness: counter-based noise lives in core/rng.js only; no other simulation file hashes its own', () => {
  assert.equal(rngHash(12345, 3, 7), rngHash(12345, 3, 7));
  assert.notEqual(rngHash(12345, 3, 7), rngHash(12345, 3, 8));
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < 4000; i++) { const v = rngHashNormal(rngHash(99, i, 1)); sum += v; sq += v * v; assert.ok(v >= -2.45 && v <= 2.45); }
  assert.ok(Math.abs(sum / 4000) < 0.08 && Math.abs(sq / 4000 - 1) < 0.12, `mean ${(sum / 4000).toFixed(3)}, variance ${(sq / 4000).toFixed(3)}`);
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  for (const dir of ['sim', 'core', 'offense', 'defense']) {
    const base = fileURLToPath(new URL(`../../src/${dir}/`, import.meta.url));
    for (const f of readdirSync(base)) {
      if (!f.endsWith('.js') || (dir === 'core' && f === 'rng.js')) continue;
      const src = strip(readFileSync(base + f, 'utf8'));
      assert.equal(src.match(/Math\.imul|Math\.random|crypto\./), null, `src/${dir}/${f} mixes its own pseudo-random bits (use core/rng.js)`);
    }
  }
});

// ---- spots in the play-by-play are yard lines -------------------------------------------------------------------------
test('play-by-play: an out-of-bounds or return-tackle spot is a yard line, never a raw field coordinate', () => {
  let seen = 0;
  for (const conceptId of ['dagger', 'flood', 'shallow_cross', 'mesh']) {
    for (const coverageId of ['cover3', 'cover1', 'tampa2']) {
      for (let seed = 12340; seed < 12352; seed++) {
        for (const e of light(conceptId, coverageId, seed).events) {
          // (phase 5: a tackle on a return can end "... at the OWN 27 with a diving stop." / "... with help."; the
          // manner is not part of the spot. The claim is unchanged - the spot itself must be a yard line - and such
          // sentences are now checked instead of failing to parse.)
          const m = /(?:out of bounds at the|tackles \w+ at the) (.+?)(?: with help| with a diving stop)?\./.exec(e.text || '');
          if (!m) continue;
          seen++;
          assert.match(m[1], /^(?:OWN|OPP) \d{1,2}$|^50$/, `${conceptId}/${coverageId}#${seed}: "${e.text}"`);
        }
      }
    }
  }
  assert.ok(seen >= 3, `spots checked: ${seen}`);
});

// ---- the demo play against Tampa 2: completions underneath are tackled, not run for 13 yd -----------------------------
test('demo play (Trips Right Dagger) vs Tampa 2: yards after the catch stay short', () => {
  const p = buildPlay({ formationId: 'gun_trips_r', conceptId: 'dagger', defense: { coverageId: 'tampa2' } });
  let done = 0;
  let yac = 0;
  let yards = 0;
  const N = 60;
  for (let s = 1; s <= N; s++) {
    const r = runPlayLight(clonePlay(p), s).result;
    yards += r.yards;
    if (r.outcome === 'complete') { done++; yac += r.yac; }
  }
  // (before the final pass, 60 seeds: 15.7 yd/play with 13.0 yd after the catch, 46 of 57 completions to the back)
  assert.ok(done >= 30, `completions: ${done} of ${N}`);
  assert.ok(yac / done <= 6.5, `yards after the catch per completion: ${(yac / done).toFixed(1)}`);
  assert.ok(yards / N <= 9, `yards per play: ${(yards / N).toFixed(1)}`);
});
