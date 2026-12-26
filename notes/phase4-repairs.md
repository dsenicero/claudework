# Phase 4 integration and audit repairs

Integrator pass over the four Phase-4 builders (conflict analyzer, optimizer + counterplay, simulation realism,
performance / bundle) and the 32 findings of the three auditors (`notes/phase4-audit-edge.md`,
`notes/phase4-audit-mobile.md`, `notes/phase4-audit-spec.md`). Design choices: `DECISIONS.md`, last section.

## Gate at the end of this pass

- `npm test`: 1359 tests, 1359 pass, 0 fail (integrity suite included; no integrity test was changed).
- `node scripts/build.mjs`: `index.html` and `dist/index.html`, 1.96 MB, 147 modules, no warnings.
- `node scripts/smoke.mjs` on that `index.html`: OK - 2 viewports (desktop 1440x900 mouse, phone 412x915 touch),
  116 checks each (35 core + 11 feature files). The core file gained 8 checks: Conflicts panel, Optimizer panel,
  and six for the repairs below.
- Nothing was committed or pushed.

## Integration

- `optimizer` and `conflict` are registered once each in `src/ui/features/index.js` (12 features); the registry test
  and the core smoke check list them and their panels.
- Duplicate "conflict" overlays: the overlays feature's positional highlight keeps its id `conflict` but is now
  labelled "Stretched zones (live)" and its description points to the Conflicts panel; the analyzer draws its own
  result as `conflict-binds` ("Conflict binds").
- Three tests failed on the merged tree before any repair (what-if bad-pass-blockers batch, the players group-edit
  sack test, the feature-count test). The first two were sample-size / mechanism issues after the Phase-4 QB changes
  and were re-based without loosening what they assert (see DECISIONS.md "Tests changed, not weakened").
- Docs: `README.md` written; `docs/UI_GUIDE.md` 9.7 corrected (shared worker registry) and 9.7b added;
  `notes/build.md`, `notes/phase3-controls.md` (Conflicts, Optimizer, phone context bar), `docs/CALIBRATION.md`
  (post-integration table, items 2), `TODO.md` updated.

## Findings, one line each

Test names refer to `tests/regression/phase4-repairs.test.js` ("unit:") or `tests/ui/smoke.checks.mjs` ("smoke:").

| id | sev | status |
| --- | --- | --- |
| edge-1 | major | **partly.** Spacing / Smash: settled receivers no longer drift back under the throw (unit: "edge-1 settle"). Levels and Four Verticals: deep defenders carry / meet deep routes (unit: "edge-1 deep zones"); Levels' post is still far too productive (about 60% complete, median ~28 yd), Four Verticals from trips vs Cover 3 is now almost all check-downs, Scissors was not reworked. Side effect: more sacks on Smash / Spacing (see open issues). |
| edge-2 | major | **fixed.** Routes capped at 32 points (duplicates dropped), progression 11, tags 12, strings capped; validatePlay refuses an over-long route; the import lists what was cut; the designer refuses a 33rd point (unit: "edge-2 import caps"; smoke: "phase 4 repairs: Monte Carlo refuses ... a 20,000-point route is cut to 32"). The Offense panel needs no separate row limit because a play can no longer hold more than 32 points. |
| edge-3 | major | **fixed.** Batch, matrix, What-If paired batch and sweep run validatePlay first and show the reason; the batch replay button reports a simulation error instead of a seed mismatch (unit: "edge-3 Monte Carlo"; smoke: same check as above). The What-If gate has no test of its own. |
| edge-4 | minor | **fixed.** numberInput writes the stored value back on Enter and blur (smoke, desktop: "... the seed field shows the seed in use"). |
| edge-5 | minor | **fixed.** Partial hand-written overrides are kept when completeAssignment can finish them; a hopeless one is dropped with an import warning (unit: "edge-5 overrides"). |
| edge-6 | minor | **fixed.** Text is "throws the ball away, low at the ground near X"; an intercepted throwaway names that receiver as targetId (unit: "edge-6 throwaway"). |
| mobile-1 | critical | **fixed.** Short viewports are the phone layout (MOBILE_QUERY has a max-height clause); landscape gets its own layout (unit: "mobile-1 layout"; smoke: "phase 4 repairs: a phone held sideways (915x412) ..." asserts the field is more than 150 px tall; the pre-existing ui-perf check "after rotating, the field is still usable" now passes on the phone). |
| mobile-2 | major | **fixed.** A slider ignores a touch until it has moved 8 px sideways (smoke: "phone - a vertical swipe over a slider scrolls without changing it; a sideways drag still sets it"). Trade-off: a tap on the track no longer jumps the value on touch. |
| mobile-3 | major | **partly.** In landscape the sheet docks to the right of the field (the field stays visible and its controls reachable) and the one-tap coverages stay on the top row (smoke: landscape check at 915x412). At 640x360 only Cover 3 and Tampa 2 fit; Quarters Match needs a sideways scroll of the ribbon (probed by hand, not in the smoke test). |
| mobile-4 | major | **fixed.** Context bar: icon-only tool switch under 420 px, icon-only Done / Replay; nothing is off screen at 412 or 360 in select or draw mode (smoke: "phone - toasts clear the context bar ..."). |
| mobile-5 | major | **fixed.** The status line is scrolled into view when a batch or matrix starts or fails; the first results are scrolled up when it finishes on a phone (smoke: Monte Carlo check, half sheet; the "finished" scroll is not asserted). |
| mobile-6 | major | **fixed.** The sheet's panel strip is one scrolling row with the open tab kept in view; field controls fold into two columns when the visible field is short, so follow and layers stay reachable above a half sheet at 360x640 (smoke: strip height and active tab in the "every panel opens" check; the 360x640 reachability was probed by hand). |
| mobile-7 | major | **fixed.** The overlays popup is a strip along the bottom of the visible field, under 40% of it (smoke: "... overlays popup leaves the field visible"). |
| mobile-8 | major | **fixed, probed by hand only.** Dialogs on a phone are pinned to the top with 40 px buttons and 16 px inputs, and the playbook name dialog does not focus its text field (probe at 412x915: buttons 40 px, inputs 16 px / 40 px, focus on the dialog). No smoke check. |
| mobile-9 | minor | **fixed.** Toasts sit above the measured context bar and take no pointer events (smoke: same check as mobile-4). |
| mobile-10 | minor | **fixed for HTML text.** No text under 12 px in the five sheets scanned by hand after the fix (design, Monte Carlo, film, lab, roster); `--gl-faint` is lighter on the phone. Canvas chart labels (charts.js) were not touched. No smoke check. |
| mobile-11 | minor | **fixed, probed by hand only.** The sheet's header row drags the sheet like the grab strip (a 280 px swipe on it closed the sheet); touches that start on a tab or button are left alone. |
| mobile-12 | minor | **partly.** Run is in the context bar in design mode and a new-seed button in replay mode (smoke: "Run sits in the context bar"). The one-tap coverages are still at the top. |
| mobile-13 | minor | **fixed.** The Snap switch shows a grid icon on the phone and has an aria-label. Not asserted by a test. |
| mobile-14 | minor | **fixed, probed by hand only.** The first-run card scrolls inside the field; its buttons were fully inside the stage at 360x640, 915x412 and 640x360. |
| mobile-15 | minor | **fixed.** Back closes the sheet, overlays popup, menu or dialog (smoke: Back closes popup and sheet, and 16 open / close cycles do not grow history or leave the app; dialog probed by hand). After closing by hand, one Back press is absorbed and does nothing. |
| mobile-16 | minor | **fixed.** `.gl-app` uses overflow: clip (probe: scrollTop / scrollLeft stay 0). No smoke check. |
| mobile-17 | minor | **fixed.** Clickable table rows are 40 px on the phone (probe: 40, 40, 40, 40, 40). No smoke check. |
| spec-1 | major | **deferred.** The dig is still thrown on about 1.5% of Dagger snaps vs Cover 3 (200 seeds: H 110, RB 55, X 23, Z 3). Two mechanisms were tried and reverted: holding the first read through its break gave 19-26 yd/play on the shallow cross or 16% sacks, and the dig was still rejected because the quarterback's own projection has MIKE undercutting it. Needs work on underneath zone drops and the QB's window estimate together. The README says so. |
| spec-2 | major | **deferred.** 3rd & 8: the back is the target on 97 of 200 snaps; 4th & 15: 119 of 200. The sticks are in the evaluation, but nothing deeper is open in his picture, so the outlet wins. Same root as spec-1. The README says so. |
| spec-3 | major | **fixed.** "sitting on the break point" only within 3 yd and slow; otherwise the distance now and the projection are both stated (unit: "spec-9 wording"). |
| spec-4 | major | **not reproducible now.** `tests/integrity/*` are green inside the 1359-test run on the merged tree (the simulation-realism builder finished the escape model after the audit); no integrity test was edited. |
| spec-5 | major | **fixed.** `README.md`: how to open and build, the lab loop, one list of simplifications, known football problems and what is not built. |
| spec-6 | major | **fixed.** Both features are registered and in the build; panels Conflicts and Optimizer open on both devices (smoke: "phase 4: Conflicts panel ...", "phase 4: Optimizer panel ...", plus the builders' 13 checks). |
| spec-7 | minor | **fixed.** Both estimates are shown and labelled "at the decision" / "at release" (unit: "spec-7 telemetry"). |
| spec-8 | minor | **fixed.** "Clean pocket" is suppressed after a rush win or with pressure at release at or over the pressure level; the time-to-pressure row says when pressure was felt without a pressure event. Covered by the existing film tests; no new test of its own. |
| spec-9 | minor | **fixed.** (a) cushion needs 3 yd deeper, (b) a back behind the line is "available as an outlet", (c) lane distances are worded as projections, (d) the window row is clipped at the commit, (e) the candidate table is blank after the release (unit: "spec-9 diagnostics" for (e), "spec-9 wording" for the QB text; (a), (b), (d) have no test of their own). |

Counts (32 findings): 26 fixed, 3 partly (edge-1, mobile-3, mobile-12), 2 deferred (spec-1, spec-2), 1 not
reproducible (spec-4). Of the 26, mobile-8, -11, -13, -14, -16, -17 and parts of mobile-10, spec-8 and spec-9 were
verified by a hand-run browser probe or by existing tests rather than by a new pinned check; mobile-10 does not cover
text drawn on canvas charts.

## Open issues

1. spec-1 and spec-2 (above): the demo play does not show its own concept, and long-yardage check-downs.
2. Calibration after this pass (30 seeds per cell): completion 71.9% (band 58-70) and sacks 9.2% (band 4-9) are now
   just over their bands; Y/A 9.3, pressure 44%, YAC 6.9 are still over. The settled-receiver repair is the cause of
   the first two: Smash 16.9% and Spacing 13.3% sacks (were 6.2% and 9.7%).
3. Smash from Shotgun Trips Right is sacked on about half the snaps against Cover 1, Cover 2 Man, Tampa 2, Quarters
   and Cover 6 (40 seeds each). Present with the settle repair switched off as well; not investigated further.
4. Levels' post, Scissors, blitz sack / explosive checks: see `docs/CALIBRATION.md`.
5. A tap on a slider track does nothing on a touch screen (drag the thumb or type the number).
6. Landscape 640x360: the third one-tap coverage is off the right edge of the ribbon until it is scrolled.
7. Not tried on a physical Android phone; everything above is headless Chromium with touch emulation.
8. `ctx-rerun`, the header drag, the dialog sizing, the What-If validate gate and the "results scrolled up when a
   batch finishes" behaviour have no automated check.
9. The calibration table in `docs/CALIBRATION.md` headed "Phase 4 result" (150 seeds) predates the integrator's four
   engine changes; only the 30-seed table under it reflects the final tree.
