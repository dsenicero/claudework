# GRIDIRON LAB

A deterministic 2D American-football passing-play laboratory that runs in one HTML file. You draw a pass play,
choose a defense, run it, and study why it worked or failed: every outcome comes out of player positions, physics,
ratings and delayed perception, tick by tick. Nothing is scripted and nothing is looked up from a table of results.

**Every number the app shows is a simulated estimate from this model. None of it is NFL data.** The model has known
football problems; they are listed under "Limitations" below and measured in `docs/CALIBRATION.md`.

## Open it

The whole app is the single file `index.html` at the top of this repository (about 2 MB). It needs no server, no
install and no network; scripts, styles and the two Web Worker bundles are inlined.

**On an Android phone, three ways:**

1. **GitHub Pages.** If Pages is switched on for this repository (Settings > Pages > deploy from the branch, root
   folder), open `https://<owner>.github.io/<repository>/` in Chrome. This is the simplest way; "Add to Home
   screen" in Chrome's menu keeps it one tap away.
2. **Download from GitHub.** In Chrome open the repository, open `index.html`, tap the "..." menu and "Download"
   (or use the "Raw" view and Chrome's "Download page"). Then open it from Chrome's Downloads list.
3. **File manager.** Copy `index.html` to the phone (USB, cloud drive, e-mail attachment), find it in the Files app,
   tap it and choose Chrome. The address will start with `file://` or `content://`; both work.

**On a computer:** double-click `index.html`, or run `node scripts/serve.mjs` and open `http://localhost:5173`.
The server binds to all interfaces, so a phone on the same Wi-Fi can open `http://<computer's address>:5173`.

Your work is kept in the browser's localStorage (autosave and the playbook), separately for each address the file is
opened from. Export a play or the whole playbook as JSON from the Playbook panel to move it or keep a copy.

It has been checked in headless Chromium with touch emulation only. It has not been tried on a physical phone.

## Run it locally

Needs Node 20 or newer (built with Node 22). Nothing is downloaded: there are no dependencies. The smoke test uses
a Playwright / Chromium installation that must already be on the machine.

```
npm test                  # all unit, integration and integrity tests (1,418 tests, about 2.5 minutes)
node scripts/build.mjs    # bundles src/ into index.html and dist/index.html
node scripts/serve.mjs    # static server on http://localhost:5173 (PORT=8080 to change; --csp for a strict CSP)
node scripts/smoke.mjs    # drives the built index.html in headless Chromium: desktop 1440x900 and phone 412x915
```

Also useful:

```
npm run test:integrity                       # only tests/integrity (the twelve rules)
node scripts/calibrate.mjs --n 150 --matrix  # the tables in docs/CALIBRATION.md (25,200 snaps, about 1-3 minutes)
node scripts/trace.mjs --concept dagger --coverage cover3 --seed 7 --ascii   # one play as text
node scripts/batch.mjs --n 200               # the demo play against a set of coverages
```

## Feature tour

* **Field.** A proportional field with hashes and numbers; pan, pinch or wheel zoom, follow a player, portrait
  rotation on a phone. Players are draggable before the snap.
* **Play / Designer.** Nine personnel groups, 29 formations, 36 route types, 16 preset concepts (Dagger, Mesh,
  Flood, Smash, Four Verticals, Stick, Drive, Levels, Mills, Y-Cross, Sail, Scissors, Shallow Cross, Hank, Spacing,
  Hoss Y-Juke), motion, protection, the quarterback's read order, hot receiver. Draw a route point by point; a
  legality check says why a formation is illegal. Undo / redo, mirror.
* **Defense.** Seven personnel packages, fronts, 14 coverages (Cover 0, 1, 1 Robber, 2, 2 Man, Tampa 2, 3, 3 Buzz,
  3 Sky, 4, Quarters Match, 6, Cover 0 blitz, zone blitz), cushion, leverage, safety depth, and a custom assignment
  for any one defender. One-tap Cover 3 / Tampa 2 / Quarters Match re-run the same seed.
* **Players.** 43 ratings (0-99) per player with archetypes; each rating shows the physical numbers it produces
  (top speed in yd/s and mph, reaction time, and so on).
* **Run and replay.** One seed, one play. Play / pause / step / scrub / loop at 0.1x to 4x.
* **Overlays.** Routes, trails, zones, man lines, leverage, velocity, quarterback vision and progression, catch
  points, throwing lanes, windows, separation, pressure, engagements, pursuit, conflicts, with a colour legend.
* **Film study.** Decision log (the quarterback's reasoning in his own delayed, imperfect picture), event log,
  telemetry, per-receiver reports with a separation / window chart, plain-English diagnostics for both sides.
* **Monte Carlo.** 10 to 10,000 seeds in background workers, cancellable; a coverage matrix; heatmaps; replay any
  sampled play.
* **What-If.** A and B on identical seeds, side by side or ghosted, a paired batch with intervals, a one-variable
  sweep.
* **Conflicts.** Names the defender each route combination puts in a bind and who comes open for each choice he
  can make; "Measure" re-simulates each choice.
* **Optimizer.** Tries every legal single change to the play on training seeds, re-tests the leaders on held-out
  seeds, and lists the defense's best answers.
* **Coaching Lab.** 31 model parameters (reaction, acceleration, break penalties, ball velocity, pressure, catch
  difficulty and so on), the situation (down, distance, field position, weather), seed controls, developer
  diagnostics.
* **Playbook.** Save, duplicate, branch, import and export JSON, export a PNG.

## The lab loop

1. **Design** a play, or start from the demo play (Shotgun Trips Right, Dagger, against Nickel Cover 3).
2. **Pick the defense.**
3. **Run** one seed. Same play + same seed = same result, always.
4. **Replay** it with overlays on.
5. **Read why**: the decision log and Film Study.
6. **Measure** with Monte Carlo: one play proves nothing, a few hundred seeds give a rate with an interval.
7. **Change one thing** and compare on identical seeds with What-If.
8. **Search** with the Optimizer, and distrust anything it labels "too good to be true": that label usually means
   the change found a weakness of the model, not of the defense (see Limitations).

## Repository layout

```
index.html            the built app (committed so it opens without a build step)
src/core/             seeded RNG, vectors, field constants, ratings -> physical numbers, model parameters
src/sim/              the engine: kinematics, perception, route running, coverage, line play, quarterback, ball,
                      catch, ball carrier, pursuit, recording
src/offense/          personnel, formations, routes, concepts, motion, legality, play builder
src/defense/          personnel, fronts, alignment, coverages -> assignments
src/analysis/         Monte Carlo, telemetry, diagnostics, heatmaps, what-if, conflict analyzer, optimizer
src/ui/               canvas renderer, editor, replay, panels, one folder per feature under features/
scripts/              build.mjs (zero-dependency bundler), serve.mjs, smoke.mjs, calibrate.mjs, trace.mjs, batch.mjs
tests/                node:test suites, one directory per area; tests/integrity/ holds the twelve rules
docs/                 ARCHITECTURE.md (start here), FORMULAS.md, COVERAGES.md, CALIBRATION.md, UI_GUIDE.md
notes/                each engineer's hand-off notes, audits and verifier reports
DECISIONS.md          every design choice by area, append-only, with an index and the final list of limitations
OVERNIGHT_LOG.md      what was built in each phase, final test counts, calibration, open problems
TODO.md               phase checklists
```

Source is plain ES modules with named exports only. Nothing under `src/` uses a Node global, so the same modules
run in Node (tests) and in the browser (bundle).

## Simulation integrity rules, and how they are tested

The specification lists twelve rules. Each has its own file under `tests/integrity/`
(`rule01-...` to `rule12-...`), and each test runs controlled experiments on the real engine and reads positions,
events and results; none inspects code.

| # | rule (from the specification) | how it is tested |
|---|---|---|
| 1 | Increasing route depth must generally increase route development time | the same receiver and seed run one route at four depths; the break is timed two independent ways |
| 2 | Faster receivers must show meaningful speed advantages without automatically beating every defender | a go route against off-man, only the Speed rating changed, compared seed for seed |
| 3 | Poor route runners must lose more speed through sharp breaks | the same athlete runs a dig with route-running ratings at 40 and 95; speed read from the trace |
| 4 | A defender in a throwing lane must influence the quarterback even when the receiver is wide open | a wide-open first read with and without a defender parked in the lane |
| 5 | Tampa 2 must show different middle-linebacker behaviour from Cover 2 | where the MIKE physically is 2.0-2.5 s after the snap, same offense and seed |
| 6 | An unblocked edge rusher must be a genuine threat | the same protection with one rusher left free: time to pressure, sacks |
| 7 | A back assigned to pass protection cannot also run an immediate route | what his body does and who the ball goes to, by role |
| 8 | Defensive intelligence must depend on observable information and reaction time | twin plays identical in everything the defense can see until some tick: the defense must move identically until its delay has passed |
| 9 | Identical configuration and seed must reproduce identical outcomes | 20 varied plays each run twice from scratch; the whole recording, event log and result compared as text |
| 10 | Replay scrubbing must never change the recorded result | every playback helper called 500+ times in random order; the recording's fingerprint must not change |
| 11 | Changing ratings must produce measurable, logical changes | a table of experiments: one rating at 40 and at 95, its own mechanism must move by a stated minimum in the right direction |
| 12 | Batch statistics must come from completed simulations | every batch row re-simulated from its seed must reproduce exactly; counts must add up |

Beside these: `tests/integrity/no-omniscience.test.js` repeats the hidden-information experiment for every shipped
coverage and for the quarterback; `tests/regression/live-knobs.test.js` requires every slider, rating and editor
field to change some play (no cosmetic controls); static scans forbid `Math.random`, clocks and private hash
functions in the engine (all randomness is a function of the play seed) and Node globals or default exports under
`src/`.

Two honest notes. Rule 11 tests mechanisms (separation at the break, time to shed a block), and several ratings
that pass it still do not move play outcomes measurably; the table is in `docs/CALIBRATION.md`. Rule 9 is tested on
V8 (Node and Chromium) only.

## Limitations

Read this before trusting a number. The complete list is the last section of `DECISIONS.md`; measurements are in
`docs/CALIBRATION.md` under "Phase 5 (final pass)" and in `notes/phase5-final.md`.

**Scope**
- Pass plays only. No run game, play-action hand-off, screens with pulling linemen, penalties, fumbles or special
  teams. A scramble is the only run.
- One play at a time: no drives, clock or score carried between plays.
- The defense does not react to down, distance, clock or score, and zone coverage does not adjust to motion.

**Known football problems** (final tree of Phase 5; 150 seeds per play / coverage pair on two seed bases, or 200
paired seeds for single cells; "verifier" = measured by the Phase 5 verifiers before the last pass and not re-run)
- The passing game is too short and too easy: 77.5% completions (sanity band 58-70), 5.0 air yards per completion
  (6-10), 2.29 s to throw (2.4-3.0). 84% of throws travel under 10 yards. Sacks (3.5%) and gains of 20+ (5.8%) are
  just under their bands. Five of these measures are out of band; at the end of Phase 4 it was four.
- The demo play is Dagger, but its dig is not thrown against Cover 3 on first down (0 of 200 seeds); the play gains
  5.2 yards (6.6 at the end of Phase 4) and the quarterback is under pressure on half the snaps.
- Mesh against Cover 3 Buzz (2.6 yards a play, 14% sacks, 11% intercepted) and Hank against Cover 3 Sky (3.1 yards,
  18% sacks) are broken: the flat defender jumps a throw the quarterback rates at 90%.
- Four Verticals against Cover 2 gains 16 yards a play with 38% of snaps going for 20+; against Cover 3 it is
  always the check-down; against the Cover 0 blitz the quarterback is sacked on 42% of snaps.
- Sending the demo play's H receiver across in motion still gains 12-17 yards a play against Cover 3, Cover 6 and
  Cover 4 (verifier): zone coverage does not re-align to motion. The Optimizer finds this and labels it "too good
  to be true". It is a model weakness.
- On third and long the offense converts less often than at the end of Phase 4 across 16 concepts (21.9% against
  26.5%, verifier); against Tampa 2 a 4-yard check-down converts 3rd & 12 on 86% of snaps (verifier).
- The check-down to the back gains 11-13 yards against two-deep zones (verifier). One receiver takes more than 85%
  of the targets in about half of all play / coverage pairs (verifier).
- Quarters Match against trips may now be too tight (Flood 4.6 yards a play; it was 14-19 before the last pass).
- Ratings that work backwards or do nothing on 3,456 paired snaps (verifier): receivers' Short Route Running costs
  0.37 yards a play; coverage defenders' Acceleration lowers the pressure rate; QB Anticipation, Strength, Medium
  and Deep Route Running, D-line Pursuit and Play Recognition, Route Recognition and Man Coverage do not move yards.
  D-line Reaction was backwards and is repaired.
- A backup offensive line barely shows on Smash (5% sacks against an elite rush; 38% at the end of Phase 4).
- A poor quarterback or a poor offensive line is sacked on 29-33% of dropbacks at ratings of 40 / 58.

**Not built**
- Free-drawn zones, custom personnel packages, substitutions, saved formations and route templates, printable
  reports, an editable drop depth.

**Devices and speed**
- Never run on a physical Android phone; only headless Chromium with touch emulation.
- About 127 plays per second on one thread of the build machine once warm, measured like for like against 124 at
  the end of Phase 4 (the engine is 11% faster per tick, the plays are 9% longer; the target was 150); batches use up
  to three workers.
- Determinism is verified on Chrome's engine only; Firefox or Safari could differ on some seeds.

## Where things are written down

- `OVERNIGHT_LOG.md` - what was done, final counts, open problems, next steps.
- `DECISIONS.md` - every design choice; index at the top, limitations at the end.
- `docs/CALIBRATION.md` - bands, final tables, residual problems, history.
- `docs/FORMULAS.md` - every rating-to-physics formula and model constant.
- `notes/phase5-final.md` - the last engineer's hand-off for Phase 5: verifier findings and what happened to each.
- `notes/phase4-final.md` - the same for Phase 4.
- `notes/phase3-controls.md` - every control and what it changes.
