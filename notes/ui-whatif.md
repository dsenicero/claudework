# What-If A/B lab - hand-off notes

Feature id `whatif`. Panel id `whatif` (region `bottom`, mobile tab `analyze`, order 800, title "What-If").

## Files
- `src/analysis/whatif.js` - pure: config diff, same-seed single run + timeline diff, paired statistics, verdict
  text, experiment variables (`listVariables` / `applyVariable` / `setVariable` / `sweepValues` / `summarizeSweep`).
- `src/ui/features/whatif/index.js` - `registerWhatIfFeature(ctx)`.
- `.../state.js` - `state.whatif` slice (reducer type `whatif/set`), `syncedTick`, `paneState`, `createPaneStore`.
- `.../controller.js` - `createWhatIfController` (snapshot / swap / runPair / runBatch / runSweep / applySweepValue).
- `.../panel.js` - the panel (four sections). `.../split.js` - ghost overlay + side-by-side pane.
- `.../errorChart.js` - canvas chart with error bars (`layoutErrorChart` is pure and tested).
- `src/ui/styles/whatif.css`.
- Tests: `tests/analysis-whatif/whatif.test.js`, `controller.test.js`, browser checks `smoke.checks.mjs`.

## State it owns / touches
- `state.whatif = { a:{play,takenAt}|null, split, batchN, batch, sweep:{variableId,count,from,to,n,metric,coverages}, sweepRun }`.
- `state.compare` (the store's existing compare slot): always play A's run on `state.sim.seed`, or null. Written
  with `dispatch({ type: 'setCompare', compare })` (the built-in reducer; there is no action creator for it) and
  `actions.clearCompare()`. If another feature also writes the slot, this one will overwrite it while a play A
  exists.
- Overlays: `whatif-ghost` (group "Compare", user-visible toggle) and `whatif-camsync` (hidden, always on while
  the pane is open; it mirrors the camera into the A pane and renders it from inside the main frame).
- `window.__GL_WHATIF = { lab, split }` - automation hook used by the browser checks.
- The stage element gets class `gl-whatif--split` while the pane is open (main canvas moves to the right half).

## data-gl
`whatif-panel`, `whatif-snapshot`, `whatif-swap`, `whatif-restore`, `whatif-clear`, `whatif-status`, `whatif-diff`,
`whatif-diff-derived`, `whatif-run-pair`, `whatif-new-seed`, `whatif-ghost`, `whatif-split`, `whatif-jump`,
`whatif-single-status`, `whatif-single`, `whatif-timeline`, `whatif-batch-n`, `whatif-batch-run`,
`whatif-batch-cancel`, `whatif-batch-progress`, `whatif-verdict`, `whatif-verdict-headline`, `whatif-batch-note`,
`whatif-sweep-var`, `whatif-sweep-count`, `whatif-sweep-from`, `whatif-sweep-to`, `whatif-sweep-coverages`,
`whatif-sweep-cov-<coverageId>`, `whatif-sweep-metric`, `whatif-sweep-n`, `whatif-sweep-run`, `whatif-sweep-cancel`,
`whatif-sweep-progress`, `whatif-sweep-values`, `whatif-sweep-chart`, `whatif-sweep-summary`, `whatif-sweep-table`,
`whatif-sweep-apply-<index>`; on the field `whatif-pane`, `whatif-pane-canvas`, `whatif-tag-a`, `whatif-tag-b`.

## How to check
    node --test "tests/analysis-whatif/*.test.js"
    node scripts/build.mjs --out /tmp/gl-whatif/index.html
    node scripts/smoke.mjs --file /tmp/gl-whatif/index.html --skip-core --checks tests/analysis-whatif/smoke.checks.mjs

## Known limits
- The A pane is view-only (no selection / dragging there); edit on the B field.
- The experiment chart has no hover / tap read-out; the table under it carries the numbers.
- Batch and experiment results are flagged stale after an edit rather than re-run.
- Player variables (ratings, route depth, split) follow the player selected on the field; with nobody selected the
  list holds only the play-wide variables.
- Some variables genuinely do little on some plays (corner cushion against a zone look gave identical outcomes on
  20 seeds). The summary says "same at every value"; that is the engine's answer, not a display fault.
