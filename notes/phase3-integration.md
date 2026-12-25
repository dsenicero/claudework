# Phase 3 integration - hand-off

Integrator pass over the nine Phase-3 features. Nothing was committed or pushed. The root `index.html` and
`dist/index.html` were rebuilt by the gate command (`node scripts/build.mjs`); `index.html` is tracked, so it shows
as modified.

## Gate results (final state of the tree)

| check | command | result |
| --- | --- | --- |
| unit + integrity tests | `npm test` | 1239 tests, 1239 pass, 0 fail |
| build | `node scripts/build.mjs` | no warnings; 134 modules, 2 embedded workers, 12 stylesheets, 4.56 MiB (4,781,314 bytes) |
| browser smoke | `node scripts/smoke.mjs` | OK, 2 viewports (1440x900 mouse, 412x915 touch), 87 checks each: 29 core + 8 feature files |
| Node globals in `src/` | grep for `process.` / `require(` | none |

`npm test` was run in full before the last two edits to `tests/ui/smoke.checks.mjs` (a browser check file that
`npm test` does not load); the smoke run above is from after the first of them, and the second edit (the same
pixel-ratio constant in the desktop resize check, line 590) was followed by a core-only smoke run - see "What I ran".

## What changed in the integration pass

- **Registry:** `features/index.js` now registers ten features (added `help`); `tests/ui/features.test.js` updated.
- **One failing test fixed at its cause:** `tests/integration/contract.test.js` flagged the data property `.window.`
  in `src/analysis/diagnostics.js`, `receiverReport.js` and `telemetry.js` as a browser API. The rule now ignores
  names that follow a dot; bare `window.` / `document.` / `navigator.` / `localStorage.` / `globalThis.` are still
  refused. The other failures the feature engineers reported (second worker in `tests/build/phase3.test.js`, the
  dynamic import in `playbook/exchange.js`, async code in `playHash.js`) had already been fixed by their owners; the
  timing test "200 light plays in well under 5 s" passes on an idle machine.
- **Smoke runner:** `scripts/smoke.mjs` discovers every `tests/<area>/smoke.checks.mjs` and runs each file on its own
  fresh page per device (`--skip-features`, `--checks` to narrow). New unit test in `tests/build/phase3.test.js`.
- **Integration checks** (`tests/ui/smoke.checks.mjs`, names start with "phase 3:"): every feature registered and
  every panel opened from its real tab with no error card, no sideways scroll and no clipped tab; phone reaches the
  replay controls, decision log, film study, dev diagnostics and Monte Carlo within two taps; one-tap Quarters Match
  re-runs the same seed; all 22 overlays drawn through a replay and in design mode with no overlay error and an
  untouched recording; Monte Carlo 100 completes and 1,000 is cancelled with statistics over completed plays only;
  What-If snapshot + one-tap Tampa 2 gives the diff and the same-seed timeline; playbook export -> import gives the
  same play and the same result on the same seed; first visit shows the demo play (11 personnel, Shotgun Trips
  Right, Dagger vs Nickel Cover 3, routes on) and the hint, which is dismissed and remembered; Help states the
  numbers are simulated estimates and lists the shortcuts.
- **Help + first-run hint:** new feature `src/ui/features/help/` + `src/ui/styles/help.css`; toolbar button
  `data-gl="help"` on desktop, "Help" in the phone overflow menu.
- **Layout fixes** (`src/ui/styles.css`): sidebar and phone-sheet tab strips wrap instead of clipping (at 1024 px
  and on phones the third to fifth panel names were off screen); sidebar tabs show names without icons; the one-tap
  coverage ribbon fits at 360 px (Quarters Match was cut off).
- **Rename:** the lab's bottom panel is "Dev Diagnostics" (Film Study keeps its "Diagnostics" tab).
- **Renderer:** canvas pixel ratio capped at 2 (`src/ui/renderer/renderer.js`), see performance.
- **`tests/ui-playbook/smoke.checks.mjs`:** failure messages now say which field differed (no behaviour change).
- **Docs:** `docs/UI_GUIDE.md` (test directories in 9.1, how the smoke runner groups files, new section 10 with the
  panel map), `TODO.md` Phase 3, `DECISIONS.md` ("Phase 3 integration"), `notes/phase3-controls.md`,
  `scripts/phase3/` (the survey, sweep, verify and perf drivers, with a README).

## Viewport review

`scripts/phase3/survey.cjs` opened all 18 panels in design and replay mode (re-run on the final build) at 1440x900, 1024x768, 412x915 (touch)
and 360x640 (touch): no panel error card, no element outside its host, no page-level sideways scroll, no touch
target under 40 px on the two phone sizes, no console error or warning. I looked at contact sheets of all panels at
360 px (replay) and 1024 px (replay) and 1440 px (design), and at the boot, hint, help, Monte Carlo and What-If
screens at 412 px. What the pictures showed and was fixed: clipped tab strips, the cut-off Quarters Match button at
360 px. What they showed and was left: at 360x640 the replay transport takes two rows, so a half-height sheet shows
little content (use the full-height sheet); the Dev Diagnostics and What-If panels are dense in the default bottom
panel height on desktop (the height button enlarges it).

## Dead-control sweep

`notes/phase3-controls.md`: 1,070 kinds of control at the two main viewports, each activated by script; 1,003 had
an effect on the first press, the other 67 were already in their state or disabled and all worked after the state
was changed first. No dead control found, none removed. Repeated at 1024x768 and 360x640 with the same outcome and
no console error.

## Performance (headless Chromium on this 4-core machine, software rendering)

| measure | desktop 1440x900 | phone 412x915 @2.625, CPU throttled 4x |
| --- | --- | --- |
| time to first render (navigation start to first frame after boot, 3 loads) | 254 / 213 / 149 ms | 991 / 685 / 628 ms |
| one simulation through the store (5 runs, first is cold) | 101 / 60 / 34 / 17 / 20 ms | 717 / 213 / 87 / 67 / 83 ms |
| replay frame, default overlays (JS time per frame) | mean 0.28 ms, p95 0.50, max 2.2 | mean 2.76 ms, p95 4.3, max 33.6 |
| replay frame, all 22 overlays on | mean 0.38 ms, p95 0.60, max 2.1 | mean 2.36 ms, p95 4.0, max 26.4 |
| live playback, all overlays (rAF interval) | 16.7 ms = 60 fps | mean 46.8 ms = 21 fps (24 fps in an earlier run) |
| play edit dispatch (one slider step, panels mounted) | mean 2.7 ms, max 11.8 | mean 3.3 ms, max 12.1 |
| Monte Carlo 1,000 plays in the browser (3 workers) | 5.7 s = 175 plays/s | 6.8 s = 147 plays/s |
| bundle | 4,781,314 bytes (2.33 MB app JS + two 1.06 MB worker bundles + 115 kB CSS), one file | |

- The max frame values on the phone are single cold frames (first draw after a state change).
- **Hot spot found:** throttled phone playback was 17 fps while the JavaScript per frame was about 2 ms. A CPU
  profile of 4 s of playback showed 2.9 s in native raster ("program") and 0.3 s in script, so the cost was pixels,
  not code. Capping the canvas pixel ratio at 2 (was 3) took it to 21-24 fps. A real phone rasterises the canvas on
  the GPU, so these fps numbers are a floor for comparison, not a prediction.
- The CDP throttle slows the page's main thread; whether it also slows the workers is not something I verified, so
  read the phone Monte Carlo figure as "workers on this machine", not as a phone estimate. The 100-play batch in the
  smoke run takes 1.6-2.7 s (37-61 plays/s) because it includes starting the workers.
- Not measured: anything on a physical device.

## What I ran

- `npm test` twice: baseline at the start (1238 tests, 1 fail: the contract lint above) and at the end (1239 / 1239).
- `node --test "tests/build/*.test.js" "tests/ui/*.test.js" "tests/integration/contract.test.js"`: 169 / 169 after the registry and smoke-runner edits.
- `node scripts/build.mjs && node scripts/smoke.mjs`: first run failed one check on the phone ("canvas is not
  blank" pinned the old pixel-ratio cap of 3); the check now expects the cap of 2; second run OK (87 checks per viewport).
- `scripts/phase3/survey.cjs`, `sweep.cjs` (4 viewports), `verify.cjs`, `perf.cjs` as described above, plus a
  40-seed Node probe of the controls whose three-seed browser probe showed no difference.
- A flaky failure in the playbook reload check turned out to be my own first version of the smoke change (an init
  script that wrote `localStorage` raced the storage load on `file://` reloads and lost the saved plays). It was
  replaced by clicking the hint's "Got it" button. With the init script removed the playbook file passed 6 of 6
  desktop runs (it had failed 4 of 6 with it), and it passes on both viewports in the two full smoke runs since.

## Open issues

1. Not tried on a physical Android phone or in Android Chrome from `file://`: everything is headless Chromium with
   touch emulation.
2. Bundle size: two embedded worker bundles each carry the engine (about 2.1 MB of the 4.56 MiB). Merging the batch
   and Monte Carlo workers was not attempted.
3. Phone playback under a 4x CPU throttle with software rendering is 21-24 fps, not 60.
4. Toasts sit over the lower part of the screen for a few seconds; in the 360 px sweep five taps landed on a toast
   instead of the control under it. The controls work; the toast position was not changed.
5. Overlays that approximate because the recording has no field (block winner, time to QB, per-tick projected catch
   point, conflicts): unchanged, documented in DECISIONS.md.
6. Controls that are live but often show no change on one play: quarter, clock and score only act together late in
   a half; 2nd down alone changes nothing; a receiver's catching ratings only matter when he is thrown to (Z on the
   demo play almost never is); anticipation, tackle difficulty and offensive aggressiveness move few seeds. The
   panels say so for the situation fields and wind; the ratings do not carry such a hint.
7. The defense reacts only to field position and hash, not to down, distance, clock or score (engine).
8. Not built (from the feature reports, unchanged): free-drawn polygon zones, custom personnel packages,
   substitutions, editable drop depth, timeouts and defensive aggression (stored, not simulated), tap-to-inspect on
   the field heatmap, a 10,000-per-coverage matrix.
9. Side-by-side A pane is view-only; chart scrubbing is tap, not drag; keyboard arrows on a rating slider make one
   undo step per key press.
10. `src/ui/panels/defenseSetup.js` (the core Defense panel) is still registered first and then replaced by the
    defense feature's panel of the same id; it is dead code that I left in place.
11. With the seed lock off, a plain Run writes the new seed into the play without an undo step (lab feature's store
    edit, unchanged).
12. Commit, push and the Phase-3 gate tick in `TODO.md` are left to the orchestrator.

## Addendum (after the runs above)

Reviewing the final screenshots showed the first-run hint's "Got it" button below the fold on short stages (360x640
and 1024x768): the card scrolled internally, so the button was reachable but not visible. The button row is now
sticky at the bottom of the card (`src/ui/styles/help.css`, CSS only). Checked by script at 360x640, 412x915 and
1024x768: the button is on screen, is the top element at its centre, and dismisses the hint. After this change the
app was rebuilt, `tests/build`, `tests/ui` and the contract test were re-run (all pass) and the full smoke run was
repeated (OK, 87 checks per viewport). The full `npm test` (1239 / 1239) predates this CSS-only change and the two
pixel-ratio edits in the browser check file.
