# UI feature: lab (Coaching Lab, Situation editor, seed controls, developer diagnostics)

Panels: `lab` ("Coaching Lab", region right, phone tab More, order 400) and `lab-diagnostics` ("Diagnostics", region
bottom, phone tab More, order 410). Registered by `registerLabFeature` in `src/ui/features/lab/index.js`.

## Files

| File | What |
|---|---|
| `src/analysis/labParams.js` | slider catalogue from `PARAM_DEFS` + groups, units, plain text; `setParam`, `resetParams`, `paramActivity` |
| `src/analysis/labSituation.js` | which situation fields are simulated, presets, yard-line / hash / wind / clock conversions, `lateGameEffects` |
| `src/analysis/labDiagnostics.js` | `playerRows`, `stateTransitions`, `qbEvaluations`, `candidateScoresAt`, `perceptionDelays`, `recordingHash` |
| `src/analysis/labChecks.js` | `determinismCheck`, `INTEGRITY_CHECKS` / `runIntegrityCheck`, `paramSensitivity`, `createBenchmark` |
| `src/ui/features/lab/shared.js` | `state.lab` slice (`lab/set`), `seedLocked`, `createLabEditor` (edit + same-seed re-run) |
| `src/ui/features/lab/labPanel.js` | seed section + the two tabs |
| `src/ui/features/lab/paramsView.js` | the sliders |
| `src/ui/features/lab/situationView.js` | the situation editor |
| `src/ui/features/lab/diagnosticsPanel.js` | the diagnostics panel |
| `src/ui/styles/lab.css` | `.gl-lab*`, `.gl-labdiag*` |
| `tests/ui-lab/*.test.js` | 40 node tests (`node --test "tests/ui-lab/*.test.js"`, about 10 s) |
| `tests/ui-lab/smoke.checks.mjs` | 9 browser checks per device |

Browser checks:

    node scripts/build.mjs --out /tmp/gl-lab/index.html
    node scripts/smoke.mjs --file /tmp/gl-lab/index.html --skip-core --checks tests/ui-lab/smoke.checks.mjs

Screenshots land in `/tmp/gl-lab/test-results/lab-<desktop|mobile>-<params|situation|diagnostics|checks>.png`.

## State

- `play.params` - slider overrides (only values that differ from the defaults).
- `play.situation` - the situation editor writes it through `mutateSituation`, so both alignments follow.
- `play.seed` - seed input / New seed (`actions.setSeed`, `actions.newSeed`).
- `ui.seedLock` - `false` = unlocked (each plain Run draws a new seed); anything else = locked. Read with `seedLocked(state)`.
- `lab.autoRerun` - default true; `dispatch({ type: 'lab/set', patch: { autoRerun } })`.

## Selectors (data-gl)

Coaching Lab: `lab-panel`, `lab-seed`, `lab-seed-new`, `lab-seed-lock`, `lab-auto-rerun`, `lab-seed-note`,
`lab-seed-last`, `lab-tab-params`, `lab-tab-situation`.

Sliders: `lab-param-<key>` (the range input), `lab-param-reset-<key>`, `lab-param-row-<key>` (class `is-changed`),
`lab-param-inactive-<key>`, `lab-param-search`, `lab-param-changed-only`, `lab-param-reset-all`, `lab-param-summary`,
`lab-group-<physics|perception|qb|coverage|line|catch|tackle|environment>`, `lab-group-reset-<id>`, `lab-env-wind`,
`lab-open-situation`.

Situation: `lab-sit-summary`, `lab-preset-<backed_up|midfield|red_zone|goal_line|third_long|two_minute>`,
`lab-sit-down-<1..4>`, `lab-sit-distance` (stepper: first button minus, second plus), `lab-sit-yard`,
`lab-sit-yard-text`, `lab-sit-hash-<L|M|R>`, `lab-sit-quarter-<1..5>`, `lab-sit-clock`, `lab-sit-clock-text`,
`lab-sit-score` (stepper), `lab-sit-score-text`, `lab-sit-off-aggr`, `lab-sit-fatigue`, `lab-sit-effects`,
`lab-sit-wind-x`, `lab-sit-wind-y`, `lab-sit-rain`, `lab-sit-wind-text`, `lab-sit-weather-reset`,
`lab-sit-informational`.

Diagnostics: `lab-diagnostics`, `lab-diag-where`; sections `lab-diag-sec-<players|qb|transitions|perception|timing|checks>`;
`lab-diag-team-<all|O|D>`, `lab-diag-players`; `lab-diag-candidates`, `lab-diag-evals`, `lab-diag-qb-note`;
`lab-diag-trans-<all|selected>`, `lab-diag-transitions`, `lab-diag-trans-count`; `lab-diag-perception`,
`lab-diag-perception-note`; `lab-diag-frame-ms`, `lab-diag-fps`, `lab-diag-frames`, `lab-diag-static`,
`lab-diag-markers`, `lab-diag-overlay-errors`, `lab-diag-sim-ms`, `lab-diag-benchmark`, `lab-diag-benchmark-result`
(`data-done="1"` when finished); `lab-diag-determinism`, `lab-diag-determinism-result` (`data-status`);
`lab-diag-integrity`, `lab-diag-integrity-result`, `lab-diag-check-<id>` (`data-status` pass / fail / skip);
`lab-diag-sliders`, `lab-diag-sliders-stop`, `lab-diag-sliders-result`, `lab-diag-sliders-table`.

## Shared files touched

- `src/ui/features/index.js`: the import line and the `add('lab', registerLabFeature)` line.
- `src/ui/store.js`, `case 'runSim'`: honours `ui.seedLock === false` (draws a seed before a plain Run). Additive;
  default behaviour unchanged. Covered by `tests/ui-lab/store.test.js`.

## Known limits

- `defAggression`, `timeoutsOff`, `timeoutsDef` are not read by the engine: no controls, listed as stored only.
- The defense does not change its call for down, distance, clock or score; the editor says so.
- Unlocked Run writes the new seed into the play without an undo step, and (like any edit) clears redo.
- Self-checks, the slider check (about 130 simulations) and the benchmark run on the main thread in slices: the page
  stays usable but the replay stutters while they run.
- Several sliders change only some seeds on a given play (anticipation, tackling, communication errors); "No effect
  here" in the slider check with 2 seeds does not mean the slider is dead - the node test uses up to 12 seeds.
- Not tried on a physical Android phone; verified in headless Chromium at 412x915 with touch.
