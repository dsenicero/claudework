# Phase 4 - Defensive conflict analyzer (hand-off)

## Files
- `src/analysis/conflict.js` - pure analysis + counterfactual. Exports `analyzeConflicts(play, { recording?, tune? })`,
  `counterfactualVariants(play, conflict)`, `summarizeCounterfactual(conflict, runs)`,
  `measureCounterfactual(play, conflict, { n, seedBase })` (sync, uses `runBatchSync`), `CONFLICT_KINDS`,
  `CONFLICT_DEFAULTS`, `COUNTERFACTUAL_ZONE`, `severityLabel`, `conflictKindLabel`.
- `src/ui/features/conflict/{index,model,panel,overlay}.js`, `src/ui/styles/conflict.css`.
- `tests/analysis-conflict/{conflict.test.js,model.test.js,smoke.checks.mjs}`.
- `src/ui/features/index.js`: one import line + `add('conflict', registerConflictFeature)` (after optimizer).

## Registered
- Panel `conflict` "Conflicts" (region bottom, phone tab Analyze, order 1000).
- Overlay `conflict-binds` "Conflict binds" (group Defense, default off, order 135).
- State slice `state.conflict = { focusId, source, n }`; actions `conflict/focus {id}`, `conflict/source {source}`,
  `conflict/n {n}`.

## Controls (data-gl) and what they write - for notes/phase3-controls.md (not my file)
| data-gl | writes |
| --- | --- |
| `conflict-source-auto` / `-design` / `-recording` (group `conflict-source`) | view setting `state.conflict.source` |
| `conflict-overlay` | overlay toggle `state.overlays['conflict-binds']` |
| `conflict-item-<id>` (one per conflict / mismatch card) | `state.conflict.focusId`, selection, overlay on, replay tick + pause when reading a recording |
| `conflict-n-20` / `-50` / `-100` | view setting `state.conflict.n` (plays per choice) |
| `conflict-measure` | action: starts the counterfactual batches (worker) |
| `conflict-cancel` | action: cancels the running batches |
Read-only hooks: `conflict-panel`, `conflict-status`, `conflict-why`, `conflict-headline`, `conflict-list`,
`conflict-count`, `conflict-mismatch-count`, `conflict-actual-<id>`, `conflict-measure-box`, `conflict-progress`,
`conflict-result`, `conflict-verdict`, `conflict-error`.

## Commands
- `node --test "tests/analysis-conflict/*.test.js"` (17 tests)
- `node scripts/build.mjs --out /tmp/gl-conflict/index.html`
- `node scripts/smoke.mjs --file /tmp/gl-conflict/index.html --skip-core --checks tests/analysis-conflict/smoke.checks.mjs --out /tmp/gl-conflict/shots`

## What the analyzer finds on the stock plays (design mode, Shotgun Trips Right)
- Smash / Cover 2: `high_low:CB2:H+Z` (33). Flood / Cover 3: `high_low:WILL:X+RB` (44), `high_low:NB:H+Y` (28).
- Mesh / Cover 1: `rub:CB1:X+H` (53), `horizontal:MIKE:X+H` (24) + leverage mismatches.
- Dagger / Cover 3: `horizontal:SS:H+RB` (60), `high_low:WILL:H+RB` (38), `high_low:SS:X+RB`, `high_low:MIKE:Y+H`.
- Four verticals / Cover 3: `seam:CB2+FS:H` (36). Sail / Cover 3, Spacing / Cover 2, Mesh / Cover 0: nothing.

## Limits and things an integrator should know
1. `tests/ui/features.test.js` "nine features..." fails: it pins `FEATURE_IDS` and the number of lines in the
   registry regions to the ten Phase 3 features. It was already failing with the optimizer's line; `FEATURE_IDS`
   and that test are shared files, so I did not touch them. Fix: add `'optimizer', 'conflict'` to both.
2. Duplicate overlay: overlays feature `conflict` (live) vs `conflict-binds` (this module). See DECISIONS.md.
3. Design-mode "open by" numbers are a model. Recording mode uses real tracks; Measure is the engine.
4. Dagger vs Cover 3: the flagged hook/curl binds are shallow-over-checkdown (WILL) and seam-over-shallow (MIKE);
   the classic dig-over-shallow bind does not form because the shallow has cleared the hook zone before the dig
   arrives, and in 60 engine plays the dig was never targeted. Route timing / QB progression question, not analyzer.
5. Smash vs Cover 2 in the engine: about 5-10 % completions, 4.5 s to throw; the corner route is open at about
   3.4 s but is targeted about 1 in 60. Looks like a QB-brain read issue (`src/sim/qbBrain.js`, not my file).
6. Four verticals from 2x2 vs Cover 3: analyzer flags nothing; engine throws the checkdown 60/60.
7. Recording analysis stops at the first throw / sack / scramble / throw-away. Option routes use the default branch.
8. On-field labels of the focused bind can overlap each other when the threats are within about 3 yd on a phone.
9. A measurement at N=100 is 300 plays (three variants); it runs on the worker and can be cancelled. Results are
   kept in memory per play object only (not persisted).
