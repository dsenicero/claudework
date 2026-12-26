# GRIDIRON LAB — Overnight Build Plan

Legend: `- [ ]` open · `- [x]` done and verified by automated tests. Contract: `docs/ARCHITECTURE.md`.

## Phase 1 — Foundation (deterministic core, data, build)
- [x] Repo scaffold: package.json, node:test runner, branch `feat/overnight-prototype`, docs (SPEC/BRIEF/ARCHITECTURE)
- [x] `src/core/rng.js` seeded PRNG + tests (stream stability, fork independence)
- [x] `src/core/vec.js`, `constants.js` (field geometry, hashes, DT)
- [x] `src/core/params.js` Coaching-Lab tunables (reaction, accel curves, break penalties, ball velocity, pressure, catch difficulty…)
- [x] `src/core/attributes.js` 0–99 schema, archetypes, derive() formulas, fatigue + variance; `docs/FORMULAS.md`
- [x] Offense data: personnel 00/01/10/11/12/13/20/21/22; 14+ formations; mirroring; legality checker + sandbox
- [x] Route library (Go, Fade, Seam, Wheel, Slant, Dig, Post, Skinny Post, Glance, Out, Corner, Speed Out, Sail, Curl, Hitch, Comeback, Stop, Drag, Shallow, Deep Cross, Over, Sluggo, Post-Corner, Corner-Post, Out-and-Up, Swing, Texas, Angle, Flat, Check-Release, Option, Choice, Whip, Pivot, Sit, Screen)
- [x] 16 preset concepts (Dagger, Mesh, Flood, Smash, Four Verts, Stick, Drive, Levels, Mills, Y-Cross, Sail, Scissors, Shallow Cross, Hank, Spacing, Hoss Y-Juke) + motions
- [x] Defense data: personnel (4-3, 3-4, Nickel, Big Nickel, Dime, Dollar, Quarter), fronts, alignment vs formation, 14 coverages → assignments; `docs/COVERAGES.md`
- [x] `defaultPlay()` = 11p Shotgun Trips Dagger vs Nickel Cover 3
- [x] Zero-dependency bundler `scripts/build.mjs` → self-contained `index.html`; `serve.mjs`; build tests
- [x] Engine skeleton: world creation, tick loop, kinematics (accel/decel/turn limits), perception history, recorder
- [x] Gate: all Phase-1 tests green; commit + push  (verified green by the Phase-1 gate: `npm test` 394/394, build + smoke OK, `tests/integration/` matrix / determinism / bundle / contract lint / football sanity; committed and pushed)

## Phase 2 — Simulation systems
- [x] Route runner: stems, sharp/round/speed cuts with decel-plant-redirect by COD/route running, release delay, press release, option routes
- [x] Coverage brain: man (press/off/trail, leverage), zone drops with threat recognition, deep zones, robber, spy, break on ball
- [x] Pattern matching: receiver numbering, vertical/under/out recognition after delay, carry thresholds, pass-offs, comm errors (Quarters, Cover 3 match, Cover 6)
- [x] Line play: man/slide/half-slide/max protection assignment, rush lanes, engagement contests (strength/anchor/footwork vs power/finesse/shed), stunts, blitz pickup, RB/TE check-release
- [x] Pocket: pressure metric, time-to-pressure, pocket integrity, QB hit/sack contact
- [x] QB brain: pre-snap read (shell, leverage, blitz, disguise-susceptible), dropback, progression modes, read timing, anticipation, hot, checkdown, scramble, throwaway, step-up/slide
- [x] QB evaluator: projected catch point, defender closing, throwing-lane obstruction, INT/deflection risk, sticks awareness, YAC potential → explainable decision log
- [x] Ball physics: 3D flight, throw types (bullet/touch/lob/back-shoulder/high/low/lead), accuracy error from attributes + pressure, wind
- [x] Catch: reach/timing contest, tips, PBU, INT, drops, catch-in-traffic
- [x] YAC: carrier lane-finding, pursuit angles, tackles / broken / missed, sideline, TD, INT returns
- [x] Telemetry inputs captured each tick (separation, window, lane obstruction, pressure)
- [x] Gate: the 12 Simulation Integrity tests (`tests/integrity/`) all green; demo play produces sane outcomes vs Cover 3 / Tampa 2 / Quarters (see `scripts/batch.mjs`, `scripts/trace.mjs`). Commit + push left to the orchestrator.
- [ ] Follow-ups found in integration: runPlayLight is ~105-115 plays/s (target 150); the Dagger dig is rarely thrown; Cover 0 blitz holds the default play under 40% completions; 5-9% of completions vs two-high zone break for 20+ YAC (pursuers slow to redirect); `metrics.rusherTime/rusherFree` not recorded per frame; `return` motion snap timing; fronts emit no stunts
- [x] Phase-2 adversarial audit gate: 53 findings from 4 reviewers dispositioned in `notes/phase2-audit.md` (36 fixed, 5 partly, 7 deferred, 5 no action); permanent gates `tests/integrity/no-omniscience.test.js` (twin-play information test, all coverages), `tests/regression/fuzz.test.js` (150 combinations, robustness invariants + replay determinism), `tests/regression/live-knobs.test.js` (every slider and rating changes a play), `tests/regression/phase2-fixes.test.js`, `tests/regression/phase2-leaks.test.js`; calibration re-run (`docs/CALIBRATION.md`)
- [ ] Deferred from the audit: coverage adjustment to motion; Cover 3 FS vs four verticals; Cover 0 one-on-one shot; long throws evaluated as lobs; QB leaving the first read early; jet-motion route re-basing; check-release back vs free edge in unbalanced formations; red-zone safety depth; blitz sack rate below base calls; interception % 4.1 and Y/A 9.0 above band

## Phase 3 — Laboratory UI & analysis
Verified by the Phase-3 integration gate (`notes/phase3-integration.md`): full `npm test`, `node scripts/build.mjs && node scripts/smoke.mjs` (core + 8 feature check files, desktop 1440x900 and mobile 412x915 touch), and a scripted sweep of every control (`notes/phase3-controls.md`).
- [x] Canvas field renderer (proportional field, hashes, numbers, end zones), camera zoom/pan/follow/overview, portrait rotation
- [x] Player markers (position label, number, heading), selection, drag-drop alignment with snapping
- [x] Route editor: draw/edit control points, cut types, release delay, preset routes/concepts, mirror
- [x] Toolbar: play/formation/personnel/coverage selectors, sim controls, situation editor, one-tap Cover 3 / Tampa 2 / Quarters  (situation editor lives in the Play panel and Coaching Lab > Situation; timeouts and defensive aggression are stored but not simulated, so they have no control)
- [x] Panels: attributes editor + archetypes, defensive rules editor (per-defender assignment, zones, cushion, leverage), protection + QB progression editor, Coaching-Lab params  (not built: free-drawn polygon zones, custom personnel packages, substitutions, an editable drop depth - the engine has no field for it)
- [x] Replay: play/pause/restart/step/loop/scrub, 0.1×–4×, follow player, side-by-side synchronized compare  (side by side = What-If "Side by side"; the A pane is view-only)
- [x] Overlays (15 toggles): routes, trails, zones, man lines, leverage, velocity, QB vision/progression, catch points, lanes, windows, separation, pressure, engagements, pursuit, conflicts  (block winner, time-to-QB, catch points and conflicts are inferred from recorded positions / sparse QB events, see DECISIONS.md)
- [x] Decision log + event log + post-play telemetry report; per-receiver report + separation/window time-series chart
- [x] Defensive diagnostics (plain-English, both offensive and defensive successes)  (rule-based on logged events; "leverage error" and "excessive depth" are covered only by the cushion and covering-grass rules)
- [x] Monte Carlo 10/100/1k/10k chunked async + progress + cancel; coverage comparison matrix; heatmaps  (matrix tops out at 1,000 per coverage)
- [x] What-If A/B identical-seed comparison with diff report
- [x] Playbook: localStorage, JSON import/export, duplicate/branch, undo/redo, mirror; PNG export
- [x] Mobile layout: bottom tab bar + sheets, touch editing, pinch zoom  (headless Chromium touch emulation at 412x915 and 360x640 only; not yet tried on a physical Android phone)
- [x] Developer diagnostics panel (assignments, state transitions, decision scores, frame timing, sim perf)
- [x] First-run hint + Help / About panel (lab loop, shortcuts, "simulated estimates")
- [x] Gate: Playwright headless smoke tests on built `index.html` (desktop + mobile viewport, file://); commit + push  (smoke gate green, see notes/phase3-integration.md; commit + push and writing the root `index.html` are left to the orchestrator)
- [ ] Follow-ups found in integration: two embedded engine copies for workers (batch + montecarlo, ~1.06 MB each); recording lacks per-tick block progress / rusherTime / projected catch points (overlays approximate); the defense ignores down, distance, clock and score; some sliders move few seeds (anticipationScale, tackleDifficulty); real-device Android test

## Phase 4 — Audit, expansion, handoff
- [x] Adversarial audits: three auditors (edge cases, mobile, spec), 32 findings dispositioned one per line in `notes/phase4-repairs.md`
- [x] Defensive Conflict Analyzer (high-low / horizontal binds, who becomes open by defender choice) - panel `conflict`, overlay `conflict-binds`
- [x] Automated play-variation tester / optimizer with held-out seeds - panel `optimizer`
- [x] Defensive counterplay suggestions - "Best defensive answers" in the Optimizer panel
- [x] `DECISIONS.md` (index, design choices, final "Known simplifications and limitations"), `README.md`, `OVERNIGHT_LOG.md`
- [x] Adversarial verification (integrity, UX) and final pass: findings dispositioned one per line in `notes/phase4-final.md`
- [x] Final pass fixes, each pinned in `tests/regression/phase4-final.test.js`: blocked rusher's hand no longer vetoes quick throws (quick-game sacks), "dropped off the line" wording, option-route latch, QB awareness / recognition direction on sacks, accuracy cliff, QB drop independent of coverage ratings, one counter-hash source in `core/rng.js`, yard-line spots, demo play vs Tampa 2
- [x] Final pass UI: phone overlay legend, matrix sticky header and tones, split-view tags above the sheet, two-toast cap, 640x360 landscape one-tap coverages (browser check in `tests/ui/smoke.checks.mjs`)
- [x] Final gate: `npm test` 1368/1368, `node scripts/build.mjs && node scripts/smoke.mjs` OK (2 viewports, 117 checks each), no Node globals under `src/`, built page makes no network request (see `OVERNIGHT_LOG.md`); commit + push left to the orchestrator
- [ ] Dagger's dig thrown against Cover 3  (0 of 200 seeds; the QB's projection has the hook defender undercutting it; two mechanisms tried and reverted by the integrator)
- [ ] Third / fourth-and-long check-downs  (same root: nothing deeper is open in his picture)
- [ ] Demo play vs Quarters Match (14.8 yd/play) and the H-across-motion exploit (~22 yd/play vs Cover 3)  (pursuit-lead fix broke integrity rule 11 "tak" and was taken out; zone does not adjust to motion)
- [ ] Levels post vs Cover 3, Four Verticals vs zone, Scissors  (not reworked)
- [ ] Calibration inside every band  (completion 76.0, Y/A 8.6, time to throw 2.28, air yards 5.0 are out; 4 of 9 football-logic checks fail)
- [ ] Ratings that do not move outcomes: Man Coverage, route running, Pocket Awareness; defenders' Play Recognition backwards on interceptions in zone  (measured, not worked on)
- [ ] Blitz pickup: blitz sack rate below base calls, rare 7-8 s holds  (not worked on)
- [ ] Runaway sack rates for a poor QB / poor line (27-29%)  (improved from 41% for the line, not solved)
- [ ] Optimizer falls back to the page when workers are slow to answer  (only seen on a loaded machine; not reproduced alone)
- [ ] One-tap coverages in thumb reach on a phone  (still in the top ribbon)
- [ ] Physical Android device test  (no device; headless Chromium touch emulation only)
- [ ] Determinism on Firefox / Safari  (neither installed in the build container)
- [ ] Single-thread speed target 150 plays/s  (see Phase 5 below)

## Phase 5 — Simulation repairs after the Phase 4 hand-off (nothing committed; working tree on top of `eded392`)

Ticked = verified on the final tree in the last session (numbers in `notes/phase5-final.md`). Unticked = measured and
still wrong, or not attempted. "verifier" = measured by the Phase 5 verifiers before the last pass, not re-run.

- [x] Five repair passes (quarterback, zone coverage, rating effects, rush, speed), each with notes (`notes/phase5-*.md`), a DECISIONS section and a regression test file (`tests/regression/phase5-*.test.js`)
- [x] Two adversarial verification passes (claims, integrity, football) and a final pass: findings and dispositions in `notes/phase5-final.md`
- [x] High-low read: a key who is not between the two routes no longer decides it (Drive v Cover 2 Man sacks 26.0 -> 3.5%, 200 seeds); the log names the rule that decided
- [x] Hot throws: a route with no break is on its stem until its landmark or minTime (Four Verticals v Cover 0 blitz interceptions 49 -> 10 in 200)
- [x] Outlet throws are pulled down when the window closes during the motion; the shipped demo seed is a completion again (asserted in `tests/regression/phase5-final.test.js`)
- [x] Quarters solo check: the weak apex takes the back to the flat or the first crosser (Sail / Drive / Flood / Dagger v Quarters Match 18.6 / 14.8 / 14.0 / 10.1 -> 5.9 / 6.1 / 4.6 / 7.6 yd/play)
- [x] D-line Reaction no longer backwards (Reaction 25: 36 -> 5 sacks and 249 -> 90 pressures in 400 snaps; Reaction 99: 10 and 107)
- [x] Mesh beats man (80% for 10.4-10.7 Y/A on two seed bases); blitzes sack more than base calls (5.1-5.2 against 3.2-3.4%)
- [x] Tests: last-defender pursuit test on a contiguous seed range with stated rates; performance test in CPU time; Smash backup-line assertion tightened from `>` to `>= +4`
- [x] Final gate: `npm test` 1418/1418 (integrity 98/98, none touched), `node scripts/build.mjs && node scripts/smoke.mjs` OK (2 viewports, 117 checks each), calibration at 150 seeds on two seed bases in `docs/CALIBRATION.md`
- [ ] **Failing expectation:** Smash behind a backup line against an elite rush should be sacked more than 5 points more often than behind the stock line  (measured +5.0 on the test's 60 seeds, +4.3 on 300; it was +36.6 at `eded392`; the hitch leaves at about 1.85 s whatever the rush - mechanism not repaired, assertion is `>= +4`)
- [ ] Calibration inside every band  (completion 77.3-77.6, sacks 3.5-3.6, explosive 5.7-5.8, time to throw 2.29, air yards 5.0 are out: five measures, one more than at `eded392`)
- [ ] Football-logic checks stable across seeds  (8 of 9 on each of two seed bases, a different check failing on each: blitz explosives, Four Verticals v Cover 3 / Cover 4)
- [ ] Mesh v Cover 3 Buzz (2.6 yd/play, 14% sacks, 18 INT in 167) and Hank v Cover 3 Sky (3.1 yd/play, 18% sacks, 16 INT in 152)  (the quarterback's estimate does not see the curl-flat trigger; confirmed, not fixed)
- [ ] The demo play on 1st & 10: dig thrown 0 of 200 v Cover 3, 5.2 yd/play against 6.6 at `eded392`, sacks 6.0% against 2.0%  (the first-read hold is gated to 3rd / 4th down or an aggressive plan)
- [ ] Four Verticals: 16.1 yd/play and 38% explosive v Cover 2; always the check-down v Cover 3; 42% sacks v the Cover 0 blitz  (deep-half safety rule and a readable seam window not built)
- [ ] Third and long across concepts: first downs 26.5 -> 21.9% v `eded392` on 16 concepts (verifier); 86% conversions on a check-down v Tampa 2 (verifier)
- [ ] Check-down to the back gains 11-13 yd a completion v two-deep zone (verifier); one receiver above 85% of targets in 121 of 224 cells (verifier)
- [ ] Zone / match coverage re-aligned and re-numbered after motion  (H across 11.6-17.3 yd/play, verifier; Y-jet 55.5% sacks, verifier; not attempted)
- [ ] Throwaways decided in time  (26 of 80 end in a sack on the final tree, 30 of 90 before the final pass; a clock rule was built and had no effect: the time-to-contact estimate is the cause)
- [ ] Backwards ratings: Short Route Running, coverage Acceleration on pressure, QB Play Recognition and Discipline on pressure, Man Coverage and Route Recognition in Cover 1 (verifier, 3,456 paired snaps; not worked on)
- [ ] Dead ratings: QB Anticipation and Strength, Medium / Deep Route Running, D-line Pursuit / Play Recognition / Hit Power, defenders' Route Recognition / Play Recognition / Discipline, Man Coverage, Stamina at fatigue 0 (verifier; not worked on); no per-rating direction test at N >= 800 exists
- [ ] Constant gates removed (`HOLD_AGGR`, `ETA_SENSE_FULL_FLOOR`, `flatTriggerSec`, `rubWith` on Mesh only) and the new waits scaled by a rating
- [ ] Quarters Match v trips possibly too tight now (Flood 4.6 yd/play, Levels sacked on 15-21%)  (not investigated)
- [ ] "Flood stresses the Cover 3 flat defender" check compares against Cover 2  (it passes while Flood gains 13.1 Y/A v Cover 2 and 8.2 v Cover 3)
- [ ] Single-thread speed target 150 plays/s  (127-128 warm against 124-125 at `eded392`, like for like: 11% faster per tick, plays 9% longer)
- [ ] Roster-profile and one-rating tables in `docs/CALIBRATION.md` re-run on the final tree  (not re-run)
