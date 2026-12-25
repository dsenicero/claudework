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
- [ ] Gate: all Phase-1 tests green; commit + push  (verified green by the Phase-1 gate: `npm test` 394/394, build + smoke OK, `tests/integration/` matrix / determinism / bundle / contract lint / football sanity; commit + push still to do by the integrator)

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
- [ ] Adversarial audits: sim integrity/no-omniscience, determinism, football realism calibration, dead-control sweep, mobile touch ergonomics, canvas performance
- [ ] Defensive Conflict Analyzer (high-low / horizontal binds, who becomes open by defender choice)
- [ ] Automated play-variation tester / optimizer with held-out seeds
- [ ] Defensive counterplay suggestions (stretch)
- [ ] `DECISIONS.md` (design choices, simplifications, limitations), `README.md`, `OVERNIGHT_LOG.md`
- [ ] Final gate: full test suite + smoke green, built `index.html` committed; push
