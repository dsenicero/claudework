# Phase 3 prep - hand-off notes

Read `docs/UI_GUIDE.md` section 9 first; this file is the short version plus what is NOT done.

## What exists
- `src/ui/features/index.js` - `registerFeatures(ctx)`, `FEATURE_IDS`. One reserved (commented) import line and call
  line per feature; uncomment / replace yours. Called from `main.js` after `createStore()`, before `createLayout()`.
  `window.__GL.features` / `window.__GL.featureErrors` show the outcome.
- `src/ui/styles/_base.css` - rules for feature CSS + the chart helper's classes (`.gl-chart*`). Add
  `src/ui/styles/<feature>.css`; it is inlined automatically.
- `scripts/build.mjs` - `discoverFeatureStyles()`, `DEFAULTS.cssDir`; `--out <file>` writes only that file.
- `scripts/smoke.mjs` - `--file`, `--checks`, `--skip-core`; checks get `outDir`.
- `src/ui/charts.js` - `lineChart`, `barChart`, `heatGrid` + pure helpers (`niceTicks`, `linearScale`, `bandScale`, ...).
- `src/ui/storage.js` - `storageGet/Set/Remove/Keys/Info`, `createStorage`, `downloadFile`, `downloadJson`,
  `canvasToPngBlob`, `openFile`, `openTextFile`, `openJsonFile`, `readFileText`, `safeFileName`.
- `src/ui/batchClient.js` + `src/ui/batch.worker.js` - `startBatch(play, opts) -> { promise, cancel, mode }`,
  `workerSupport()`, `createBatchWorker()`; worker embedded as `#gl-worker-batch`.
- Tests: `tests/ui/{charts,storage,batchClient,features}.test.js`, `tests/build/phase3.test.js`, and the browser
  harness `node tests/ui/harness/run.mjs --out /tmp/gl-<you>/helpers` (charts hover / tap / keyboard / resize,
  storage, download + open file, worker vs main-thread batch equality, cancel) at 1440x900 and 412x915 touch.

## Things to know
- Nothing in the app imports `charts.js`, `storage.js` or `batchClient.js` yet, so they are not in the main bundle
  until a feature imports them (the worker IS embedded already). The harness is their only browser coverage so far.
- About 15 ms per simulated play in headless Chromium here: 500 plays is roughly 8 s in the worker. Show progress.
- Worker cancel granularity is one chunk (20 plays, about 0.3 s); main-thread fallback 4 plays.
- `tests/ui/format.test.js` scans every `src/ui/**/*.js`: no `innerHTML`, no absolute URLs (even in comments), no
  default exports, and no direct import of `src/sim/engine.js` or simulation subsystems outside `store.js`. Batches
  go through `src/analysis/montecarlo.js`; single runs through `actions.runSim`.
- `tests/defense/` and `tests/offense/` already belong to the engine: the UI features use `tests/defense-ui/` and
  `tests/offense-ui/` (section 9.1).

## Not done / open
- Workers under `file://` were verified in desktop Chromium (also with a phone-sized touch context), not on a real
  Android device. The main-thread fallback is unit-tested with fake workers but has not been seen firing in a real
  browser that blocks blob workers.
- `openFile` cancel detection and `downloadFile` were exercised through Playwright's file chooser / download
  events only (not a real Android picker).
- Charts: no zoom / pan, no table view built in, tooltips only (no persistent data labels on line charts).
- `index.html` / `dist/index.html` were NOT rebuilt (by instruction); they still hold the Phase 2 build without the
  embedded worker. The integrator must run `node scripts/build.mjs` at the end.
