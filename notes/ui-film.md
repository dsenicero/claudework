# Film study (Phase 3 feature `film`) - hand-off notes

## Files
- `src/analysis/telemetry.js` - `buildTelemetry(recording, result, events, { play? })` plus the shared recording
  readers (`keyTicks`, `receiverSeries`, `intervalsWhere`, `nearestDefenderAt`, `assignmentText`, `tickTime`, ...).
- `src/analysis/receiverReport.js` - `buildReceiverReports`, `buildReceiverReport`, `chartSeries`, `reasonPhrases`.
- `src/analysis/diagnostics.js` - `buildDiagnostics`, `filterDiagnostics`, `diagnosticLabel`, `DIAGNOSTIC_CATEGORIES`.
- `src/ui/features/film/` - `index.js` (registration + `film-focus` overlay), `model.js` (DOM-free: cached reports,
  event-log filters, focus reducer), `jump.js` (`jumpTo`, `timeButton`), `timeChart.js` (line chart with replay cursor
  and click-to-scrub), `filmPanel.js`, `telemetryView.js`, `receiverView.js`, `diagnosticsView.js`, `eventLogView.js`.
- `src/ui/styles/film.css` - everything under `.gl-film`.
- `tests/analysis-film/` - `telemetry`, `receiverReport`, `diagnostics`, `model` unit tests (29) and
  `smoke.checks.mjs` (5 browser checks).

## Ids
- Panels: `film` (Film Study; bottom / Analyze), `film-events` (Event Log; bottom / Replay). Orders 100 and 110.
- Overlay: `film-focus` ("Film highlight", group Analysis, default on, replay only).
- State: `state.film.focus = { ids, label, runId } | null`; action `{ type: 'film/focus', ids, label }`
  (`ids: []` clears). Read it with `focusOf(state)` from `features/film/model.js`.

## `data-gl` selectors
- Tabs: `film-tab-telemetry`, `film-tab-receivers`, `film-tab-diagnostics`.
- Telemetry: `film-tel-<section>-<row>` timestamp buttons (sections `result`, `qb`, `throw`, `coverage`; e.g.
  `film-tel-qb-ttt`, `film-tel-result-outcome`, `film-tel-throw-release`), `film-read-<n>`,
  `film-chart-pressure`, `film-chart-rush`, `film-rusher-<defenderId>`.
- Receivers: rows `film-rx-<receiverId>`, `film-rx-all` (compare chip), `film-chart-sep`, `film-chart-win`,
  timestamps `film-rx-verdict`, `film-rx-release`, `film-rx-break-<n>`, `film-rx-maxsep`, `film-rx-sep-release`,
  `film-rx-sep-arrival`, `film-rx-win-first`, `film-rx-win-last`, `film-rx-catch`, `film-rx-nearest`,
  `film-rx-look-<n>`, `film-rx-decision-<n>`.
- Diagnostics: `film-diag-side-all|offense|defense`, `film-diag-category`, `film-focus-clear`, `film-diag-list`,
  items `film-diag-d<n>` (with `data-tick`, `data-side`, `data-tone`, `data-category`).
- Event log: `film-events-category`, `film-events-player`, `film-events-search`, `film-events-numbers`,
  `film-events-export`, `film-events-list`, rows `film-event-<n>` (with `data-tick`, `data-type`).

## How to check
```
node --test "tests/analysis-film/*.test.js"
node scripts/build.mjs --out /tmp/gl-film/index.html
node scripts/smoke.mjs --file /tmp/gl-film/index.html --skip-core --checks tests/analysis-film/smoke.checks.mjs
```

## For other features
- Reuse the reports: `filmModel(state.sim, state.play)` returns `{ telemetry, receivers, receiverById, diagnostics }`
  cached per recording. The analysis functions also accept a `compare` capture (`recording`, `result`, `events`).
- To ring players from another panel: `dispatch({ type: 'film/focus', ids: ['Z', 'CB2'], label })`.
- Monte Carlo: the analysis works on a 'light' recording (no frames) for the event / result parts only; the
  per-receiver series, windows, pressure timeline and protection table need frames.

## Known limits (see also the report's open issues)
- The passing-window series is the quarterback's own judgement (`Frame.m.win` / `m.lane`); there is no separate
  omniscient "true window" in the recording, so the report cannot show a window the quarterback could not perceive.
- `nearest defender` in the frame metrics includes pass rushers, so a back's or tight end's nearest defender early
  in the play is often a lineman. The reports say who it was instead of hiding it.
- Marker captions on the charts can still crowd on very narrow charts when three events fall close together.
- Another feature registers a bottom panel titled "Diagnostics"; Film Study has a tab with the same word.
