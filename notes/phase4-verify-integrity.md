# Phase 4 - adversarial integrity verification (read-only)

Tree: working tree of feat/overnight-prototype on 2026-12-25 13:00-13:40 UTC (src/sim last modified 12:02).
Nothing under src/, tests/, scripts/ or docs/ was edited. Throw-away scripts: /tmp/claude-0/s/410657459894/scratchpad/*.mjs.

## What was run

- `node --test "tests/integrity/*.test.js"`: 98 / 98 pass.
- `node scripts/calibrate.mjs` (12 plays x 14 coverages x 150 seeds = 25,200 snaps).
- Fresh experiments, none of them copies of tests/integrity (script, what it does):
  - det.mjs: 224 plays (16 concepts x 14 coverages, new seeds): forward vs reverse order, JSON round trip,
    normalizePlay, light vs recorded, interleaved worlds, config mutation, recording serialize round trip. 0 mismatches.
  - br.mjs (Playwright, /tmp/gl-verify/index.html): page main thread vs Node, 400 scrubs, edit / undo / redo,
    coverage switch and back, export -> import, 120-play worker batch (3 workers) vs Node runBatchSync. All identical.
  - omni.mjs: 500 route-fork pairs (same stem, break left vs right, quarterback has no reads) over all 14 coverages:
    first tick a defender differs vs first tick the offence differs. Minimum lag 0.20 s except 5 cases where the
    defender is in body contact (0.66-0.7 yd) with the receiver (collision coupling, not information).
  - bob.mjs: 3,126 break_on_ball events: none before the release, none sooner than the defender's reaction time.
  - rules.mjs / r4.mjs / r12.mjs: rules 1, 3, 5, 6, 7, 4, 10, 12 on other routes, plays, receivers and seeds.
  - live.mjs: every attribute x 6 position groups, 5 vs 95: all 43 attributes change telemetry for a relevant group.
  - dir.mjs / big.mjs: direction sweeps (384 snaps per level; 1,600 paired snaps per arm for the doubtful ones).
  - par.mjs / par2.mjs / sit.mjs: all 30 Coaching-Lab parameters min / default / max; situation fields.
  - Static scan: no Math.random / Date / performance in src/sim, src/core, src/analysis, src/offense, src/defense.

## Verdict per rule: all 12 hold on fresh experiments (details in the structured report)

## Findings (ranked)

1. MAJOR - QB Play Recognition / Awareness work backwards on sacks. QB prc 25 -> 99 (1,600 paired snaps):
   sacks 4.4 -> 11.0%, pressure 22 -> 40%, time to throw 2.36 -> 2.75 s, completion 76.1 -> 76.5, INT 2.9 -> 2.5,
   yards/play 8.78 -> 8.43. The misreading added in Phase 4 only ever opens windows / lanes earlier and costs nothing.
2. MAJOR - coverage defenders' Play Recognition works backwards in zone: prc 25 -> 99 on all 7: INT 3.6 -> 1.8%,
   completion 75.3 -> 78.6%, yards/play +0.23 +/- 0.30.
3. MAJOR - Man Coverage, Zone Coverage, route running and Pocket Awareness do not move outcomes (1,600 snaps per arm):
   mcv 25 -> 99: completion 68.0 -> 66.5, yards/play -0.30 +/- 0.19; zcv: 79.0 -> 78.7, -0.06 +/- 0.27;
   srr+mrr+drr vs man: 65.2 -> 66.3, -0.29 +/- 0.20 (0.03-0.06 s gained on a dig / out); pka: sacks 10.1 -> 9.9%.
4. MAJOR - calibration re-run: completion 72.5 (band 58-70), Y/A 9.2, pressure 43, air 5.8, YAC 6.9 out of band;
   3 of 9 football-logic checks fail, one of them (quarters vs Cover 3 explosives, 9.6 vs 8.7) not listed as failing
   in the current-state part of docs/CALIBRATION.md, whose 150-seed table predates the integration repairs.
5. MINOR - accuracy cliff: throwAccuracyScale 0.25 (slider minimum) -> 0 completions in 192 snaps, 44% sacks,
   6.5 s mean time to throw; QB accuracy 0 -> 11% completions. He refuses to throw instead of missing.
6. MINOR - 29 of 3,360 calibration-mix snaps release the ball 7.2-7.95 s after the snap; a six-man Cover 0 blitz is
   held with every rusher "engaged" until 3.5 s (four_verticals / cover0_blitz / seed 1000).
7. MINOR - DL Finesse Moves 25 and 50 give byte-identical results on 384 snaps; a QB's drop speed depends on his
   Man / Zone Coverage ratings (backpedalSpeedFrac).
8. MINOR - noise outside world.rng: qbEval.js and perception.js draw hash-based pseudo-random values from world.seed
   (documented in DECISIONS.md, deterministic), which the rng static scan cannot see.
9. MINOR - determinism was only verifiable on V8 (Node and Chromium); Firefox / WebKit are not installed here and
   the engine uses Math.pow / sin / cos / exp / atan2.
