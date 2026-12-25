# Monte Carlo lab - hand-off notes

## Files
- `src/analysis/montecarlo.js` (extended, additive): `opts.start`, `opts.spatial`, `runPlaySpatial`, `batchFromRows`,
  `wilsonInterval`, `meanInterval`, `batchIntervals`, `rowSeparation`, `yardsHistogram`, `pickRow`, `PICK_KINDS`,
  `Z95`, `SMALL_SAMPLE_N`. Existing exports and default rows are unchanged.
- `src/analysis/heatmap.js` (new, pure): `HEAT_LAYERS`, `getHeatLayer`, `heatBounds`, `makeGrid`, `cellAt`,
  `binPoints`, `layerPoints`, `rateGrid`, `smoothCounts`, `buildHeatLayer`.
- `src/ui/montecarlo.worker.js` (new): `createLabHandler(post, deps)`; embedded by the build as `#gl-worker-montecarlo`.
- `src/ui/features/montecarlo/runner.js`: `startLabBatch(play, opts, deps)`, `labWorkerSupport`, `createLabWorker`,
  `workerCountFor`, `sliceIndices`.
- `src/ui/features/montecarlo/model.js` (no DOM): `createLabModel`, `playSignature`, `describeProgress`,
  `matrixRows`, `sortMatrixRows`, `bestWorst`, `cellTone`, `hottestCells`, `describeSpot`, `MATRIX_COLUMNS`, sizes, labels.
- `src/ui/features/montecarlo/panel.js` (DOM), `heatOverlay.js` (canvas), `index.js` (`registerMonteCarloFeature`).
- `src/ui/styles/montecarlo.css`, scoped under `.gl-montecarlo`.
- `tests/analysis-mc/{montecarlo,heatmap,runner,model}.test.js`, `helpers.js`, `browser.mjs` (Playwright exercise).

## Ids
- Panel `montecarlo` (region `bottom`, mobile tab `analyze`, order 700). Overlay `montecarlo-heat`
  ("Monte Carlo heatmap", group Analysis, default off).
- `window.__GL.montecarlo` = the lab model (automation / debugging): `.state.{settings,batch,matrix}`,
  `.runBatch(play)`, `.runMatrix(play, ids)`, `.cancel(slot)`, `.isStale(slot, play)`, `.heatLayer()`, `.startBatch`.
- No store reducer and no storage key: the lab's state lives in the model (in memory).

## data-gl
`montecarlo-panel`, tabs `montecarlo-tab-batch|matrix|heat`, panes `montecarlo-pane-batch|matrix|heat`,
`montecarlo-estimate`.
Batch: `montecarlo-n` (group) + `montecarlo-n-10|100|1000|10000`, `montecarlo-seed`, `montecarlo-run`,
`montecarlo-cancel`, `montecarlo-progress`, `montecarlo-status`, `montecarlo-context`, `montecarlo-stale`,
`montecarlo-warning`, `montecarlo-stats` + `montecarlo-stat-<key>` (completionPct, yardsPerPlay, yardsPerAttempt,
intPct, sackPct, pressurePct, explosivePct, firstDownPct, avgTimeToThrow, separation, avgAirYards, avgYac,
medianYards), `montecarlo-outcomes` + `montecarlo-outcome-<outcome>`, `montecarlo-hist`, `montecarlo-targets`,
`montecarlo-pick`, `montecarlo-replay`.
Matrix: `montecarlo-matrix-n` + `montecarlo-matrix-n-10|100|1000`, `montecarlo-cov-section`, `montecarlo-cov-all`,
`montecarlo-cov-none`, `montecarlo-cov-<coverageId>`, `montecarlo-matrix-run`, `montecarlo-matrix-cancel`,
`montecarlo-matrix-progress`, `montecarlo-matrix-status`, `montecarlo-matrix-stale`, `montecarlo-matrix-warning`,
`montecarlo-matrix-calls`, `montecarlo-matrix` (table), `montecarlo-sort-label|<column key>`,
`montecarlo-load-<coverageId>`, `montecarlo-cell-<coverageId>-<column key>` (column keys: completionPct,
yardsPerPlay, intPct, sackPct, explosivePct, firstDownPct).
Heatmaps: `montecarlo-heat-layer`, `montecarlo-heat-cell` + `montecarlo-heat-cell-1|2|4`, `montecarlo-heat-toggle`,
`montecarlo-heat-doc`, `montecarlo-heat-info`, `montecarlo-heat-stale`, `montecarlo-heat-legend`, `montecarlo-heat-hot`.

## Commands
```
node --test "tests/analysis-mc/*.test.js"
node scripts/build.mjs --out /tmp/gl-montecarlo/index.html
node tests/analysis-mc/browser.mjs --file /tmp/gl-montecarlo/index.html     # desktop + phone, with and without Workers
```

## Using it from another feature
- A fair A/B of two plays: `startLabBatch(playA, { n, seedBase })` and `startLabBatch(playB, { n, seedBase })`
  with the same `seedBase` simulate play i of both with the same seed. `batchIntervals(result.plays)` gives the
  ranges; two ranges that do not overlap differ by more than the sampling noise.
- A heat layer for any rows that carry `row.sp` (run with `spatial: true`): `buildHeatLayer(rows, layerId, { losX, cell })`.

## Things to know
- The integrator's full build gains about 1.06 MB for the second embedded worker (see DECISIONS.md for why).
- Throughput seen in headless Chromium on the build machine: roughly 40-55 plays/s on 3 workers when the
  machine is otherwise idle, 4-5 plays/s on the main-thread fallback. 10,000 plays is minutes, not seconds; the
  status line shows plays/s and the time left, and Cancel keeps what finished.
- The lab never edits the play except through `actions.setCoverage` (matrix taps) and never calls the engine
  directly; replays go through `actions.runSim({ seed })`.
- `tests/ui/format.test.js` scans `src/ui/**`: the feature has no `innerHTML`, no absolute URL, no engine import.

## Shared files touched
- `src/ui/features/index.js`: the reserved montecarlo import line and call line.
- `tests/build/phase3.test.js` line 54: the exact list expected from `discoverWorkerEntries()` now also names
  `gl-worker-montecarlo` (the test pinned the list to the single prep worker, so any new worker file failed it).
- `src/analysis/montecarlo.js`: additive only (see Files above).
