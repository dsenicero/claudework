# Phase 4 - optimizer + defensive counterplay (hand-off)

Resumed from the WIP checkpoint a79db64: the analysis modules, runner, model, panel, CSS and 54 unit tests were
already in the tree and sound. This pass reviewed them, added the browser checks, a plausibility label, an
engine-independent combination test, the DECISIONS.md section and this note.

## Files
- `src/analysis/optimizer.js` - search core, objectives, budgets, seed plan, variations (`applyOp`, `buildVariation`,
  `generateVariations`), `createOptimizer` / `advanceOptimizer` / `optimizerResult`, `runOptimizer(Sync)`, estimates.
- `src/analysis/counterplay.js` - `listCallOps`, `applyCall`, `buildCall`, `createCounterplay`, `explainCall`,
  `counterplayResult`, `runCounterplay(Sync)`, `estimateCounterplay`.
- `src/ui/features/optimizer/{index,model,runner,panel}.js`, `src/ui/styles/optimizer.css` - panel `optimizer`
  (bottom / Analyze). `window.__GL.optimizer` is the model (automation hook).
- `tests/analysis-optimizer/*.test.js` (56 tests) and `tests/analysis-optimizer/smoke.checks.mjs` (7 browser checks,
  auto-discovered by scripts/smoke.mjs).

## Verify
    node --test "tests/analysis-optimizer/*.test.js"
    node scripts/build.mjs --out /tmp/gl-optimizer/index.html
    node scripts/smoke.mjs --file /tmp/gl-optimizer/index.html --skip-core --checks tests/analysis-optimizer/smoke.checks.mjs

## For the integrator
- `src/ui/features/index.js` already has the optimizer import + call line. `FEATURE_IDS` in that file does NOT list
  `optimizer` (or `conflict`), and tests/ui/features.test.js ("nine features, one reserved line each") expects the
  old list - both are outside my ownership.
- The smoke checks take about 60-75 s per viewport (three quick searches of ~450-800 plays each). They assert the
  machinery only, never which variation wins.
- docs/UI_GUIDE.md / README do not describe the Optimizer panel yet.

## Finding for the sim-realism / calibration engineer (not fixed here: engine files are not mine)
The optimizer is an exploit finder and it finds real holes in the engine as it stands in the working tree. Demo play
(Trips Right Dagger vs Nickel Cover 3), 200 seeds, seed base 777 (`runBatchSync`):

| play | comp % | yd/play | explosive % | TD | where the yards come from |
|---|---|---|---|---|---|
| Dagger (baseline) | 65 | 6.2 | 7 | 1 | H 72 catches x 12.1 yd |
| concept -> Levels | 74 | 27.3 | 68 | 41 | X 134 catches x 40.5 yd (14.2 YAC) |
| RB check-release -> swing | 89 | 19.3 | 30 | 19 | RB 132 catches x 26.6 yd (22.7 YAC) |

Cover 3 does not cover X in Levels from trips, and nobody tackles a back on a swing. Until that is repaired the
optimizer's top rows on the demo play are these exploits; the panel flags them "Too good to be true".
The other engineers were editing qbBrain / qbEval while this was measured, so the exact numbers may move.

## Known limits
- Opponent choice is "the play's own coverage" or a weighted mix (a mix with one chip = one chosen coverage); there
  is no separate single-coverage picker.
- Variations do not include personnel changes, attribute changes or free-form route drawing (by design: same
  personnel, editor-level changes only). Hand-drawn routes get depth changes (whole stem shifted) but no swaps.
- The counterplay search varies coverage, front, press, cushion, corner leverage, safety depth and disguise for the
  whole unit; it does not invent per-defender custom assignments or blitz paths beyond what the coverage library has.
- Phone speed was measured in headless Chromium only (quick search ~25 s with workers). No real-device timing.
- Results are not persisted across reloads.
