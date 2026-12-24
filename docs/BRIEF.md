# GRIDIRON LAB — Owner's Brief (verbatim requirements)

The full specification is in `docs/SPEC.txt` (extracted from the owner's "Gridiron Lab Master Prompt" PDF, 18 sections).
This file is the owner's condensed build brief. Both are binding. `docs/ARCHITECTURE.md` is the engineering contract.

## Core Objective & Engineering Philosophy
- Every player (all 22) is an independent simulated agent governed by 0–99 physical/mental/skill attributes, assignments, vision/recognition delays, momentum/physics, and decision rules.
- Outcomes must emerge organically from physics, leverage, throwing-lane geometry, pass protection, and reaction times. Never use predetermined animations, scripted completions, arbitrary RNG dice rolls divorced from player positions, or cosmetic sliders.
- Identical configurations + random seeds must reproduce identical results (deterministic fixed-timestep simulation at 60 Hz, decoupled from rendering).

## Architecture & Mobile-Ready Delivery (Critical)
- Clean, modular ES modules under `src/` (physics/kinematics, route execution, offensive formations, defensive coordinator & pattern-matching, OL/DL pass rush & pocket, autonomous QB decision engine, ball flight & contested catch, YAC/pursuit, replay/telemetry, Monte Carlo runner, UI/Canvas renderer).
- Zero-dependency build script that outputs a completely self-contained `index.html` (all CSS and JS inlined, no runtime external CDN or backend dependencies) that opens directly on an Android phone or via GitHub Pages.
- Mobile & Desktop Responsive UI: dark-mode professional coaching aesthetic with a proportional 100-yard + two 10-yard end zones, 53⅓-yard wide HTML5 Canvas field (NFL hashes, yard numbers, directional player markers). Desktop sidebars AND a mobile-friendly layout (touch drag-and-drop route/player editing, pinch/button zoom & pan, collapsible bottom sheets/drawers for Play Designer, Player Attributes, Defensive Rules, Replay Scrubber, and Telemetry).

## Complete Feature Specification (priority order)
1. **Deterministic 60Hz Engine & Seeded PRNG:** per-tick snapshots (positions, velocities, headings, states, assignments, QB read/vision cone, ball 3D coordinates `[x, y, z]`) for frame-accurate replay (0.1x–4x, step forward/back, scrubbing) that never alters outcomes.
2. **Offensive Formation & Route Designer:**
   - Formations: Shotgun 2x2, Trips, Bunch, Tight, Empty, Spread, Gun Y-Off, Pistol, Singleback, I-Form, Strong/Weak I, Five-Wide, Unbalanced; Personnel: 00, 01, 10, 11, 12, 13, 20, 21, 22. Optional legality checker + sandbox mode.
   - Interactive route drawing with editable control points, sharp vs. rounded breaks (deceleration, plant, redirect based on Change of Direction & Route Running—no instant 90° turns at max speed), release delays, and preset concepts (Dagger, Mesh, Flood, Smash, Four Verticals, Stick, Drive, Levels, Mills, Y-Cross, Sail, Scissors, Shallow Cross, Hank, Spacing, Hoss Y-Juke) + pre-snap motion.
3. **0–99 Player Attributes & Documented Formulas:** Physical, Mental, Receiving, QB, Coverage, Blocking, Pass Rush, Tackling + height/weight/reach, editable archetypes, fatigue, and performance variance.
4. **Defensive Coordinator & Pattern-Matching Engine:**
   - Personnel (4-3, 3-4, Nickel, Big Nickel, Dime, Dollar, Quarter), adjustable fronts, cushion/leverage, and coverages: Cover 0, Cover 1, Cover 1 Robber, Cover 2, Cover 2 Man, Tampa 2 (MLB carrying deep middle), Cover 3, Cover 3 Buzz, Cover 3 Sky, Cover 4 Drop, Quarters Match (pattern-matching #1/#2 receiver rules, carry thresholds, pass-offs), Cover 6, Cover 0 Blitz, Zone Blitz, plus custom per-defender assignments/zones.
   - Realistic recognition delays, false steps, blown handoffs, and no omniscient knowledge of offensive routes.
5. **Pass Protection & Pocket Simulation:** 5 OL + RB/TE check-and-release, slide/half-slide/man protections, strength/footwork/technique rush interactions, dynamic pocket collapse, QB step-up/scramble/throwaway.
6. **Autonomous QB Intelligence & Explainable Decision Log:**
   - Pre-snap shell/leverage/blitz read (susceptible to disguises), configurable progressions (pure, half-field, high-low, defender-key, hot, checkdown), realistic read-transition & windup times.
   - Evaluate projected catch point, defender closing velocity, underneath throwing-lane obstruction (interception/deflection risk), pocket pressure, and down-and-distance sticks. Support anticipation throws.
   - Generate timestamped plain-English decision logs (e.g., `"1.68s: Underneath LB occupies throwing lane; QB progresses to intermediate dig"`).
7. **3D Ball Physics, Catch & YAC Pursuit:** Horizontal + vertical arc (`z` height) for bullet, touch, lob, back-shoulder, high/low, and lead throws; defender undercut/tip/INT/PBU; contested catch reach/timing; post-catch running lanes, pursuit angles, broken tackles, out-of-bounds/TD/tackle resolution.
8. **Film Study Overlays & Post-Play Diagnostics:** Toggleable overlays (route paths, movement trails, coverage zones, man lines, leverage, QB vision cone, throwing lanes, open windows, separation, pressure, pursuit angles), synchronized side-by-side replay comparison, per-receiver separation/window time-series graphs, and plain-English defensive breakdown diagnostics.
9. **Monte Carlo Batch Engine & What-If Lab:** 10 / 100 / 1,000 / 10,000 batch sims (chunked/async so UI never freezes, with progress bar & cancel) producing a Coverage Comparison Matrix (Comp%, Yds/Play, INT%, Sack%, Explosive%), target/catch/INT/pressure heatmaps, identical-seed A/B What-If comparison, situational football settings (down/distance, hash, red zone, clock, score), and localStorage + JSON import/export playbook management.
10. **Default Loaded Demonstration Play:** Boot immediately into an 11-personnel Shotgun Trips Dagger concept (vertical clear-out, intermediate dig, shallow cross, backside isolation, RB checkdown) vs. Nickel Cover 3 so pressing Play works right away, with one-tap switching to Tampa 2 or Quarters Match.

## The 12 Simulation Integrity rules (SPEC §16) — each must have automated tests
1. Increasing route depth must generally increase route development time.
2. Faster receivers must demonstrate meaningful speed advantages without automatically defeating every defender.
3. Poor route runners must lose more speed through sharp breaks.
4. A defender occupying a throwing lane must influence the quarterback's decision even when the intended receiver has substantial separation.
5. Tampa 2 must produce observably different middle-linebacker behavior from conventional Cover 2.
6. An unblocked edge rusher must create a genuine threat to the quarterback.
7. A running back assigned to pass protection cannot simultaneously execute an immediate receiving route.
8. Defensive intelligence must depend on observable information and reaction time.
9. Identical configurations and random seeds must reproduce identical outcomes (byte-identical telemetry).
10. Replay scrubbing must never change the recorded result.
11. Changing an attribute must affect the corresponding simulation calculations.
12. Batch simulation statistics must be calculated from completed simulations.

Also required: developer diagnostics panel (active assignments, player state transitions, decision scores, coverage rules, frame timing, sim performance); Defensive Conflict Analyzer; automated play-variation testing / optimizer; honest documentation of simplifications (`DECISIONS.md`).
