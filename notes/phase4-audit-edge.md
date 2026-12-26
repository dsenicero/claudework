# Phase 4 audit - edge cases and robustness

Read-only audit. Nothing under `src/`, `tests/`, `scripts/` or `docs/` was edited. Throw-away scripts and
screenshots are in `/tmp/gl-edge/` (not in the repo).

Tree audited: working tree on `feat/overnight-prototype` at `a79db64` **plus the uncommitted edits other engineers
had in flight** (`src/sim/linePlay.js`, `qbBrain.js`, `qbEval.js`, `src/analysis/optimizer.js`, optimizer panel,
renderer). Engine numbers below were re-measured against clean exports of `HEAD` and `2f66b48`
(`git archive <rev> src`) where that matters; it is stated per finding.

## What was run

Build: `node scripts/build.mjs --out /tmp/gl-edge/index.html` (1.93 MB). Playwright: headless Chromium, desktop
1440x900 and phone 412x915 `hasTouch` / `isMobile`; touch drags through CDP `Input.dispatchTouchEvent`.

| script | what | result |
| --- | --- | --- |
| `sweep1.mjs off` | 29 formations x 9 personnel x 16 concepts = 4,176 plays, full recording | 0 throws, 0 NaN, 0 timeouts, 0 `validatePlay` problems |
| `sweep1.mjs def` | 7 packages x 8 fronts x 15 coverages = 840 | clean |
| `sweep1.mjs cross` | every supported formation/personnel x 15 coverages x 7 packages (concept rotating) = 18,585 | clean, slowest play 228 ms |
| `sweep2.mjs` | attributes all 0 / all 99 / offense 0 v defense 99 / reverse / alternating; body 0 and huge; each of 31 params at min and max; all params min / max x 15 coverages; variance 0 / 1; 17 situations (own 1, own goal line, opponent 1, goal-to-go, 4th & 30, distance 99, both hashes, ballY outside the hashes, wind 15 + rain, fatigue 1, clock 0) x 16 concepts x 4 coverages | clean (only `topSpeedScale` 1.3 trips my 12.5 yd/s sanity bound, as it should) |
| `sweep3.mjs` | 47 structural cases, raw and through `normalizePlay`: no routes, empty routes, everyone blocks, 5 v 5, 8-man blitz, 11-man rush, 0 rushers, all spy, all man on one receiver, garbage assignments, stacked / out-of-bounds / downfield receivers, offside and out-of-bounds defenders, QB downfield / 40 yd deep, 200-point route, motion on everyone, NaN motion, odd seeds | no crash, NaN or timeout; only the three contract violations (duplicate id, 10 or 12 players) throw, with a clear message, and `validatePlay` reports them first |
| `inv.mjs 3000` | 3,000 random plays x 9 situations: result invariants (air + YAC = yards, TD / first-down / turnover flags, safety at own 1, nobody > 4 yd outside the field, ball z >= 0, event order and text), `runPlayLight` result == `runPlay` result, `runPlaySpatial` == `runPlay` | 0 violations |
| `imp.mjs`, `imp2.mjs` | 50 hostile import texts through `parseImportText` (wrong types, missing fields, `__proto__` / `constructor` keys at four levels, schema and version skew, 12 M chars, 1,001 plays, 100,000-deep nesting, BOM, truncation) | no throw, no prototype pollution, every accepted play runs; see E2 for what is NOT bounded |
| `ui1.mjs` | same seed twice; edit / undo / redo; real drag + Ctrl+Z; coverage there and back; scrub + playback; 8 odd seeds on two pages | recording hash identical every time; scrubbing never changes the recording |
| `ui2.mjs`, `ui16.mjs` | Monte Carlo: 3 workers v main thread (Worker deleted) at 100 and 1,000; cancel / restart x 6; edit and scrub during a batch; 10,000 x 2 on desktop and on the phone profile; 1,000 x 15 coverage matrix | worker == main == repeat; stale flag correct; 10k in 42-70 s, longest main-thread frame gap 91 ms, heap (CDP, after GC) 4.8 -> 12.7 MB and flat on the second 10k, 16.6 MB after the 15k matrix |
| `ui3.mjs` | drags, mouse and touch: receiver past the sideline and off the canvas, onto another receiver, downfield, QB downfield, corner offside, safety out of bounds, linebacker onto the QB; five eligibles stacked in sandbox | all clamped (offense behind the line and >= 1 yd inside the sideline, defense >= 0.75 yd off the ball); illegal result is refused by Run with a plain message; sandbox runs and is deterministic |
| `ui4.mjs` | boot with `localStorage` getter throwing, `undefined`, quota on every `setItem`, every method throwing; 23 corrupt values for the library / autosave / prefs / profiles / help keys | boots every time, Save says "kept for this session only", damaged library is reported, no console error |
| `ui5.mjs`, `ui6.mjs` | paste-import through the UI: XSS in every string field then every panel opened; 2 MB name; 300 / 2,000 / 20,000-point route; 200 runs; 200 edit + run cycles; 40 Run clicks; edit, drag and personnel change during replay; 9 viewport sizes mid-replay | no script injection, heap flat (18 -> 18 MB over 200 runs, undo capped at 100), stale replay handled; see E2 |
| `ui7.mjs`, `ui17.mjs` | share-link `#play=` good / truncated / bit-flipped / garbage / 300 KB; seed field with -5, 1e99, 1.7, empty, 2^32 | link round-trip reproduces the sender's hash, bad links get a plain toast; see E4 |
| `ui8.mjs`, `ui9.mjs` | every panel with no recording; replay keys with no recording; Monte Carlo pick -> replay; illegal formation through Run, Monte Carlo, conflict, optimizer, what-if | see E3 |
| `ui10.mjs` | 21 formations x 9 personnel x 16 concepts through `setOffense` + Run in the page (3,024 runs) | 0 errors |
| `ui11.mjs`, `ui12.mjs` | draw tool: nobody / lineman / defender / QB selected, repeated taps, taps beside a defender | correct (a second tap within 26 px and the double-tap time ends the route - by design) |
| `ui13.mjs` | phone: export text -> import -> same hash and byte-identical play; step buttons at both ends; NaN / Infinity ticks and speeds; 696-frame replay (411-tick motion) at 4x with two rotations; wild touch scrubbing; 60 Run taps while hopping sheets | clean |
| `ui14.mjs` | every visible input of all 19 panels x 6 selections fuzzed (range min / max / junk, number -999999 / 1e99 / empty, text empty / markup / 5,000 chars / `__proto__`) then Run | no error, no NaN in the play |
| `ui15.mjs` | what-if with a different personnel in B (ids differ), split, ghost, swap, batch cancel / restart / edit mid-run, sweep cancel; optimizer cancel / restart / edit mid-run / apply on a stale result | clean; stale result cannot be applied |

Nothing critical was found in this lens: no crash, NaN, timeout, non-determinism, prototype pollution or script
injection in roughly 35,000 engine plays and the UI runs above.

## Findings

### E1 (major) - four library concepts give absurd numbers on the demo matchup

One tap in the Concept dropdown from the boot play (Gun Trips Right, 11, vs Nickel Cover 3), 300 seeds each
(`/tmp/gl-edge/lv.mjs`, `sp.mjs`; same within noise on clean `HEAD` and on `2f66b48`):

| concept | yards / play | completions | 20+ yd plays | what happens |
| --- | --- | --- | --- | --- |
| Levels | 25.6 | 71 % | 68 % (16 % TD) | 275 of 300 throws go to X's backside post: 210 caught for 37.2 yd average. 18.2 yd / play even against Cover 1 |
| Four Verticals | 17.1 (19.7 at `HEAD`) | 61 % | 50-59 % | 260 of 300 throws go to Y's skinny post: 155 caught for 33.8 yd average |
| Spacing | -0.2 | 61 % | 0 % | 271 of 300 throws go to X's hitch; the 185 completions average **-0.1 air yards** and 0.5 yd |
| Scissors | 1.1 | 35 % | 0 % | 14 % sacks, 8 % interceptions, 7 % throwaways |

- `docs/CALIBRATION.md` lists Levels as a known problem (43 % explosive across coverages) but says Four Verticals
  "is mostly a checkdown play" (6.3 Y/A, 4.8 % explosive) and Spacing is 5.5 Y/A. Neither holds for the demo
  formation against the demo defense, so the document is stale or averages the problem away.
- Spacing mechanism (seed 1003, `sp2.mjs`): X reaches his hitch at 5.5 yd, then `settle()` lets the corner above
  him push him back toward the line (`SETTLE_MAX_DRIFT` 3.5 yd from a 4.1 yd anchor = the line of scrimmage,
  `src/sim/routeRunner.js:146`, `:1527-1583`), and the QB leads that drift: "Ball released toward the anticipated
  catch point 0.2 yd behind the line for X (hitch)". Over 16 concepts x 4 coverages hitches are caught at 3.1 yd
  for a drawn 4.3 and sits at 3.5 for 5.8 (`settle.mjs`).
- Levels / Four Verticals: the Cover 3 free safety does not take the post (already "Deferred" in `TODO.md:35`).

Suggested fix: (a) in `findGrass` do not let a settled receiver drift back toward the line (zero the negative-x
push, or anchor the drift box at the drawn depth), and have the QB aim at the settle spot rather than extrapolate
drift velocity; (b) the deferred Cover 3 deep-middle fix; (c) re-run `scripts/calibrate.mjs` per formation and
correct CALIBRATION items 2 and 5. Until then the owner's limitations list should name these four concepts.

### E2 (major) - an imported play can freeze the app, and autosave brings the freeze back

`normRoute` keeps every route point (`src/offense/playbuilder.js:152-161`; motion is capped at 8 points, routes are
not) and the Offense panel builds about 55 DOM nodes per point. `ui6.mjs`, phone profile, paste-import:

| route points | file size | opening the Design sheet | one unrelated edit | DOM nodes |
| --- | --- | --- | --- | --- |
| 300 | 33 KB | 0.44 s | 0.35 s | 18,046 |
| 2,000 | 110 KB | 2.6 s | - | 111,546 |
| 20,000 | 963 KB | **27.5 s** | **3.4 s** | 1,101,546 |

These are headless-desktop times; a phone is several times slower. The import is accepted with no warning
("Imported 1 play ... It is now on the field"), the 963 KB play is written to `playbook/autosave`, and after a
reload it is back on the field (boot 4 s). 200,000 points (9 MB) also pass `parseImportText`.

Other unbounded fields, `imp2.mjs`: `play.id` 1 M chars, a player's `name` 1 M and `label` 100 k,
`protection.notes` 1 M, 100,000 `tags`, 100,000 progression entries all survive `normalizePlay` (only the library
entry's name and tags are cleaned). A 9 MB play then sits in up to 100 undo snapshots.

Suggested fix: in `normalizePlay` cap route points (e.g. 32; keep first and last, drop consecutive duplicates),
progression length (<= 11), tags (<= 12) and every string (id 80, name / label 40, notes 500); make `validatePlay`
report a route over the cap; let `importPlayValue` add a warning when something was cut. Independently render at
most N route-point rows in the Offense panel.

### E3 (major) - Monte Carlo simulates a formation that Run refuses, and its replay button then blames the seed

`ui9.mjs`: move X off the line (6 on the line, sandbox off).

- Run: "Cannot simulate: illegal formation: Only 6 players are on the line of scrimmage; at least 7 are required."
- Optimizer: "The search failed: The play cannot be simulated: illegal formation ..." (correct).
- Monte Carlo, same play: "100 plays simulated in 1.5 s" with a full statistics table and no warning
  (`createBatch`, `src/analysis/montecarlo.js:258`, never calls `validatePlay`).
- "Replay it on the field" on that batch: the run is refused and the toast says "Seed 2952615033 was replayed, but
  it did not reproduce the batch result." (`src/ui/features/montecarlo/panel.js:82-92`) - which reads as a
  determinism failure. It is not one.

Screenshot `/tmp/gl-edge/mc-illegal.png`. Suggested fix: one gate for every entry point - `model.runBatch` /
`runMatrix` (and the what-if batch and sweep) call `validatePlay` first and show the same sentence as Run; in
`replayRow` test `getState().sim.error` before comparing results.

### E4 (minor) - the seed field can show a number that is not the seed in use

`ui17.mjs`, desktop toolbar, type then click away:

| typed | `play.seed` | field shows |
| --- | --- | --- |
| -5 | 0 | -5 |
| 1e99 | 4294967295 | 1e99 |
| 1.7 | 1 | 1.7 |
| (empty) | 0 | (empty) |

`numberInput.set()` skips the write while the input has focus (`src/ui/widgets.js:349-350`) and nothing writes the
clamped value back on blur. Someone who notes down "seed 1.7" cannot reproduce the play from the note. Fix: on
`change` / `blur` write the value the store actually holds back into the input (same for `textInput`).

### E5 (minor) - importing a hand-written file silently drops custom assignments that the editor would accept

`settle.mjs` part B: overrides `{type:'rush',lane:'A_L'}`, `{type:'man',targetId:'RB'}`,
`{type:'zone',zone:'deep_half_L'}`, `{type:'spy',targetId:'QB'}`, `{type:'blitz',lane:'edge_R',delay:0}` ->
import ok, 0 warnings, only the blitz survives; the other four defenders play stock Cover 3. `cleanOverrides`
(`src/offense/playbuilder.js:305-314`) requires the complete contract shape, while `applyDefense` /
`completeAssignment` fills exactly those gaps when the same object comes from the editor. Fix: run
`completeAssignment` in `cleanOverrides` before `validateAssignment`, and return a warning for each override that
still fails.

### E6 (minor) - a throwaway "into the ground" can be intercepted, with no intended receiver in the result

`int.mjs`: Scissors vs Cover 3, seed 1115: "4.28 throwaway: QB throws the ball into the ground near RB (23.26 yd/s,
0.77 s)" then "4.95 interception: SS undercuts the throw and intercepts it 4.9 yd downfield". Result:
`outcome 'interception', targetId null`. 1 in 300 on that matchup. Either the sentence is wrong (the ball is
catchable for 0.67 s) or the ball should be down sooner; batch tables that group interceptions by target get a
blank row. Fix: aim the throwaway so it is below hand height before it passes the first defender, or word the
event as a throwaway that hung up, and set `targetId` to the nearby receiver named in the text.

## Observations that are not findings

- Landscape phone 915x412: the canvas is 387x1 px (`ui5.mjs` resize log). Already C1 in
  `notes/phase4-audit-mobile.md`; confirmed, not counted again.
- The first-run hint card (380x363 px over the field) takes pointer input for whatever is under it until it is
  dismissed (`ui3c.mjs`: X, CB1, FS and MIKE are under it at 1440x900). Expected for a modal hint; noted because
  automated drags must dismiss it first.
- `ballY` outside the hashes is clamped to the nearer hash and `losX` to 10.5..109.5; `distance` is cut to the
  goal line. A sack in the end zone from the own 1 is reported as "loss of 1.0 yd - safety".
- Seeds wrap modulo 2^32 (-1 == 4294967295, 2^32 == 0).
- `situation.quarter / clockSec / scoreDiff` alone do not change a recording (they act only late in the 4th);
  `defAggression` and both timeout fields never do, and the Coaching Lab says so.
- A dragged defender's `alignOverrides` can hold an unrounded value (`dy: -25.166666666666668`) when the clamp
  wins over the snap; harmless.
- Library key holding `5` or `{"plays":"x"}` is treated as an empty playbook without the "damaged" note that
  unparsable JSON gets.

## Not covered

Real-device behaviour (thermal throttling during a 10k batch, tab eviction, storage eviction), Firefox / Safari
(file:// worker rules differ; only the forced main-thread fallback was exercised), files picked through the
system file chooser (the paste path was used; both call `controller.importText`), PNG export under memory
pressure, and replays longer than 696 frames (the engine cap is 30 s = 1,800 ticks; no library play reaches it).
