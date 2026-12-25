# Phase 4 - final pass (hand-off notes)

Last engineer on the Phase-4 tree. Input: the adversarial verifiers' reports (`notes/phase4-verify-integrity.md`,
`notes/phase4-verify-ux.md`) and the integrator's report (`notes/phase4-repairs.md`). Design choices are in
`DECISIONS.md` under "Phase 4 - final pass"; the measurements are in `docs/CALIBRATION.md` under "Final state".
Nothing was committed or pushed.

## Gate at the end of this pass

- `npm test`: 1368 tests, 1368 pass, 0 fail (127 test files). No integrity test was changed, skipped or loosened.
- `node scripts/build.mjs`: `index.html` and `dist/index.html`, 2,056,726 bytes each (identical), no warnings.
- `node scripts/smoke.mjs` on that `index.html`: OK - 2 viewports (desktop 1440x900, phone 412x915 touch),
  117 checks each (36 core + 11 feature files).
- `grep` for `process.` / `require(` in code under `src/`: none. No default export, `export *`, `import * as` or
  dynamic `import()` under `src/`.
- Built `index.html` opened from `file://` in headless Chromium at 412x915 and 1440x900 with a request listener,
  then Run: 1 request (the file itself), 0 others, 0 page errors. The only `http` strings in the file are the SVG
  namespace.

## Verifier findings, one line each

Integrity verifier (`notes/phase4-verify-integrity.md`):

| # | finding | result |
|---|---|---|
| 1 | QB Play Recognition / Awareness backwards on sacks | **fixed** (signed lane misjudgement, `SLOW_READER_DWELL`); awareness + recognition 25 -> 99: sacks 13.3 -> 3.3%, +1.59 +/- 0.37 yd/play; pinned |
| 2 | defenders' Play Recognition backwards in zone | **not fixed**: INT 2.8 -> 1.9%, completion 80.8 -> 83.2 on 1,600 paired snaps. Not investigated to a cause |
| 3 | Man Coverage, Zone Coverage, route running, Pocket Awareness do not move outcomes | **partly**: Zone Coverage does (-0.64 +/- 0.20 yd/play); Man Coverage (+0.12 +/- 0.17), route running (-0.17 +/- 0.19), Pocket Awareness (sacks 2.9 -> 3.1%) still do not. Not worked on |
| 4 | calibration out of band; doc table stale; quarters check not listed | **doc fixed, numbers not**: `docs/CALIBRATION.md` has a final 150-seed table; 4 metrics out of band, 4 of 9 checks fail, all listed |
| 5 | accuracy cliff (slider minimum -> 0 completions) | **fixed** (`SIGMA_BELIEF_CAP`): 44% completions, 8.3% sacks; pinned |
| 6 | 7-8 s holds; six-man blitz held to 3.5 s | **not fixed**, not worked on |
| 7 | Finesse Moves 25 = 50; QB drop depends on coverage ratings | QB drop **fixed** (`QB_DROP_AGI`), pinned. Finesse Moves **documented** as a model property (`docs/FORMULAS.md` section 11), not changed |
| 8 | hash noise outside `world.rng` invisible to the static scan | **fixed**: one exported `rngHash` in `core/rng.js`, static test forbids any other |
| 9 | determinism verified on V8 only | **documented** (README, DECISIONS); cannot be tested here |

UX verifier (`notes/phase4-verify-ux.md`):

| # | finding | result |
|---|---|---|
| 1 | demo play: 15.7 yd/play against Tampa 2, 14.7 against Quarters, single changes worth ~20 yd/play | **partly**: Tampa 2 fixed as a side effect of the lane repair (5.3 yd/play, YAC 1.8, 200 seeds; pinned). Quarters Match **not fixed** (14.8). H across motion **not fixed** (22.2 against Cover 3, 30.9 against Quarters, 40 seeds) |
| 2 | phone overlay legend unreadable | **fixed**; browser check added |
| 3 | "out of bounds at the 58" | **fixed** (`yardLineLabel`); pinned |
| 4 | phone matrix header scrolls away; "best for the defense" in the bad tone | **fixed** |
| 5 | split view A / B tags behind the sheet | **fixed** |
| 6 | optimizer falls back to the page under load | **not fixed**; documented |
| 7 | toasts stack four deep | **fixed** (`TOAST_MAX` 2, raised above the sheet); browser check added |

Older findings re-examined in this pass:

- Quick game sacked on 30-55% of snaps against man and two-high (the integrator's open item):
  **fixed** at the cause (a blocked rusher's raised hand vetoed every quick throw). 40 seeds a cell: Smash / Tampa 2
  50 -> 13%, Smash / Cover 1 53 -> 10%, Hoss / Tampa 2 55 -> 0%, Hank / Tampa 2 40 -> 0%, Hank / Cover 1 28 -> 20%,
  Spacing / Tampa 2 48 -> 5%, Spacing / Cover 1 30 -> 0%. Pinned at <= 30% a cell and <= 14% pooled.
- "Has dropped off the line" said of blocked linemen (384 times in 1,200 plays): **fixed**; pinned at 0.
- Hoss Y-Juke option route completing ~10%: **fixed** (the quarterback's read of the option is latched); pinned
  at >= 70%.
- 640x360 landscape showed two of three one-tap coverages: **fixed**; browser check added.
- spec-1 (Dagger's dig not thrown against Cover 3): **not fixed**, 0 of 200.
- spec-2 (check-downs on third / fourth and long): **not fixed**, the back is the target on 130 of 200 (3rd and 8)
  and 146 of 200 (4th and 15).
- edge-1 (Levels post, Four Verticals check-downs, Scissors): **not fixed**.
- mobile-12 (one-tap coverages out of thumb reach), slider tap on touch: **not changed**.

## What I tried and took out

Pursuit lead (`pursuit.js`). The trace shows the curl-flat defender, 5.5 yd from a receiver crossing at 8 yd/s,
aiming at a point 20-40 yd upfield on the sideline, because `solve()` bends the carrier's expected course toward
`BEND_FWD` 0.85 regardless of how soon the pursuer arrives. Scaling the bend by `reachT / 1.5 s`:

- did not change the result that matters (H across against Cover 3: 22.1 yd/play against 22.2), and
- failed `tests/integrity/rule11-attributes-matter.test.js` "tak": missed + broken tackles per completion on a
  shallow cross, 40 -> 95, delta 0.139 against the required 0.15.

So the change is out and `pursuit.js` behaves as the integrator left it. The 20 yd/play is more likely the
underneath zone defenders (they sink to 11-14 yd and nobody bumps with the motion) than the pursuit angle alone.
Whoever picks this up: start with `coverageBrain.js` zone depth against a crosser arriving from the other side,
then the pursuit lead, and expect to re-examine the "tak" scenario's sample (36 completions).

## Files changed in this pass

Engine: `src/sim/catch.js`, `qbEval.js`, `qbBrain.js`, `routeRunner.js`, `perception.js`, `engine.js`,
`pursuit.js` (text only), `src/core/rng.js`, `src/core/attributes.js`.
UI: `src/ui/styles.css`, `overlayMenu.js`, `layout.js`, `widgets.js`, `charts.js`, `styles/montecarlo.css`,
`styles/whatif.css`, `features/players/panel.js`.
Tests: new `tests/regression/phase4-final.test.js` (9 tests); changed `tests/ui-offense/edits.test.js`,
`tests/regression/phase2-leaks.test.js`, `tests/regression/phase2-fixes.test.js`, `tests/ui-players/edits.test.js`,
`tests/analysis-film/telemetry.test.js`, `tests/ui/smoke.checks.mjs` (each change explained in DECISIONS.md).
Docs: `README.md`, `OVERNIGHT_LOG.md`, `DECISIONS.md`, `TODO.md`, `docs/CALIBRATION.md`, `docs/FORMULAS.md`, this file.

## How the numbers were produced

- Repository commands: `npm test`; `node --test "tests/<dir>/*.test.js"` for each directory;
  `node scripts/calibrate.mjs --n 150 --matrix`; `node scripts/calibrate.mjs --n 40 --profile <name>`;
  `node scripts/build.mjs`; `node scripts/smoke.mjs`.
- Scratch scripts (not in the repository) that call `runPlayLight` in loops: the 1,600-paired-snap rating sweeps,
  the quick-game sack table, the demo-play and motion tables, the situation table, the accuracy sweep. They use only
  public functions (`buildPlay` / `defaultPlay`, `applyDefense`, `runPlayLight`) and fixed seed lists, so each is a
  few lines to rewrite; the pinned cases are in `tests/regression/phase4-final.test.js`.
