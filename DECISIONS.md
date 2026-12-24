# DECISIONS

Design choices, simplifications and known limitations. Each area appends a section.

## Process
- Work happens on `feat/overnight-prototype` (requested by owner).
- Built `index.html` is committed at the repo root so it opens from GitHub Pages or a phone without a build step.
- Zero runtime and zero dev dependencies: tests use `node --test`, bundling uses `scripts/build.mjs`.

## Core (rng / vec / constants / params / attributes)
- **One table drives formulas, docs and tests.** `DERIVED_SPECS` in `src/core/attributes.js` defines every derived number as
  `curve(weighted attribute blend)` with anchors at rating 0/50/99; `derive()` executes it, `docs/FORMULAS.md` lists it, and the
  Integrity-11 test checks every attribute moves every number it is listed for (and nothing else).
- **Rating curve** is a power curve through three anchors (mirrored when needed so the slope is finite at 0 and 99) rather than a
  straight line: smooth, strictly monotonic, bounded.
- **Top speed follows the contract anchors** (99 = 10.6 yd/s), slightly below real GPS peaks; acceleration
  `a(v) = accel·(1 − (v/vmax)^2)` is tuned so simulated forties stay plausible (99/99 = 4.41 s, 50/50 = 5.45 s).
- **Cut retention uses q²** so elite route runners separate from good ones (90° cut: 0.46 at q=0.5, 0.60 at 0.8, 0.70 at 1.0);
  nobody keeps more than 70 % through a sharp 90°. Defenders/carriers use the generic cod+agi class, not route-running ratings.
- **Coaching-Lab params are applied inside `derive()`** wherever they scale a player capability (flagged `[derive]` in the param doc),
  so no slider is cosmetic even before a sim module reads it. `catchDifficulty`/`tackleDifficulty` are exponents so skills stay in 0..1.
- **Per-play variance** is sampled by `sampleVarianceMul` (always exactly 6 RNG draws per player) from a discipline/awareness-derived
  sigma; it perturbs capability (speed, reaction, skill), never an outcome.
- `derive()` output contains four closure fields (`cutSpeedRetention`, `turnRateAtSpeed`, `accelAtSpeed`, `accuracySigmaAt`); they
  are omitted by `JSON.stringify`, and equivalent module-level functions taking `d` exist for code that clones `player.d`.
- `ARCHETYPES` is an array that also exposes each archetype by id (`ARCHETYPES.wr_slot`), so either access style works.
- Strength-contest numbers (`anchor`, `push`, `powerRush`, `hitPower`, `breakTackle`) include a √mass factor and can slightly exceed 1.
- `rbk` stays live in a pass-only sim via `runBlockPower` (screens / downfield blocks) and `push`.

## Build tooling (scripts/build.mjs, serve.mjs, smoke.mjs)
- Hand-written zero-dependency bundler: a real tokenizer (strings, templates, regex, comments, bracket depth) finds
  module syntax; each module becomes a function in a registry and is evaluated once in native ESM order. Output is
  one classic script inlined into `index.html` + `dist/index.html` (works from `file://`). No timestamps: builds are reproducible.
- Binding linkage: imports of never-reassigned bindings from already-evaluated modules become plain local `const`s
  (no per-access overhead on the sim hot path). Only `export let/var` (or reassigned) bindings and imports inside an
  import cycle are rewritten to live getter accesses - so avoid import cycles in hot code.
- Every transformed module is syntax-checked with `node:vm` before emit; unsupported syntax (default export,
  `export *`, `import * as`, `import()`, `import.meta`, top-level await, bare specifiers) fails with `file:line`.
- Known limits: a local that shadows an imported *live* (`let`) binding is a build error (rename it); regex-vs-division
  after `}` is decided heuristically; `</script` and `<!--` in JS are escaped as `<\/script` / `<\!--` (only differs
  inside `String.raw`); `--minify` only drops blank and whole-line-comment lines.
- `src/ui/*.worker.js` files are auto-bundled and embedded as `<script type="text/plain" id="gl-worker-<name>">`.
- Smoke test skips (exit 0) when Playwright/Chromium is unavailable; `SMOKE_STRICT=1` makes that a failure. It also
  fails on any request leaving the page. Extra checks: `tests/ui/smoke.checks.mjs` exporting `checks`.

## Movement physics & perception (src/sim/kinematics.js, src/sim/perception.js)
- **40-yard calibration.** With the contract top speeds (10.6 / 8.6 yd/s) the raw `d.accel` cannot give both a ~4.3 s (99/99) and a
  ~5.1 s (50/50) forty, so the integrator uses a compressed ground acceleration `driveAccel = 18·(d.accel/18)^0.5` in the same
  `1 − (v/vmax)^n` curve. Measured: 99/99 = 4.27 s, 50/50 = 5.15 s. Planners should call kinematics `accelAtSpeed/timeToReach`,
  not `d.accelAtSpeed` (proposal to re-anchor core instead: `notes/kinematics.md`).
- **Turning.** Direction of travel rotates at `min(maxTurnRate, grip(v)/v)`. At sprint speed `grip = lateralAccel` (the contract's wide
  arc: ~11 yd radius for an average athlete); below 70 % of top speed a planted foot adds up to 2.5× grip, so cuts are sharp only
  after braking. Targets more than ~50° off the line of travel, or inside the turning circle, make the player brake to a plant speed.
- **Stopping at a point is opt-in.** A plain intent runs THROUGH its target. To stop on it use `arriveIntent(...)` /
  `setIntent(..., arrive=true)` or pass `arriveSpeed(player, dist, 0)` as the speed. Slow movers within 0.6 yd settle automatically.
- **Hip turn.** In `run` mode the body turns toward the direction of travel at `maxTurnRate`; until it is round the speed cap blends
  up from the backpedal fraction. This is the cost of coming out of a backpedal.
- **Collisions** are one fixed-order pass per tick: ≤ 0.06 yd positional correction per pair, closing velocity absorbed (shared by
  mass), `contactSlowdown` drag while touching. Skipped pre-snap; a body engaged in a block does not give ground to third parties,
  and two engaged bodies are left to line play. Engaged players self-propel at 40 % (speed and acceleration) by default.
- `integrate` also counts `player.stun` down and accumulates `player.fatigue` (`d.fatigueRate × (v/vmax)² × dt`); `player.d` is not
  re-derived mid-play, so within-play fatigue is recorded but only takes effect when the world is next built.
- **Perception.** `world.hist` is a Float64 ring buffer (≥ 90 ticks) that serializes to nothing. Positions are exact for the delayed
  tick; an opponent's perceived velocity carries a smooth hash-based error (`perceptionNoise`, 0.1 + 0.02 yd/s per yard of range)
  that consumes no `world.rng` draws. `canSee` is a gaze cone (default ±95°) aimed by `player.brain.lookAt`; it has no range or
  occlusion model.

## Offense library (src/offense: personnel / formations / routes / concepts / motion / legality / offenseBuilder)
- **Formations are five typed skill spots, not per-personnel tables.** Each spot lists the player types it accepts; the grouping's
  players are matched to spots by exhaustive search (deterministic), so a formation "supports" every grouping that fits (e.g. I-form
  needs a tight end; 00/01 only fit the empty sets). `_l` twins are generated by mirroring the strong-right definition.
- **Alignment conventions:** on-line players at dx -0.5 (tackles -0.7), off-line receivers -1.5, gun QB -5, pistol -4, under centre -1.2;
  guard/tackle splits 1.1 yd. Every library formation has exactly 7 on the line with an eligible end each side.
- **Hash rule:** splits inside 5 yd of the ball never move; detached splits scale with the room on that side (fully into the boundary,
  half as much to the field) and are clamped 2.5 yd inside the sideline. Bunches move rigidly with their point man.
- **Route templates are authored as (depth beyond the LOS, lateral inside+/outside-)**; `resolveRoute` converts to contract points
  relative to the alignment spot, so a 15-yd dig breaks 15 yd past the LOS whether the receiver is on or off the ball. Out-breakers
  shrink to the available sideline room; crossers are sized from the receiver's split so they always finish past the ball.
  A point's `speed` applies to the leg arriving at it; `cut` describes the direction change at it.
- **Option routes** store complete alternative point lists (`option.alternatives[i]` replaces `points`), default = alternative 0.
- **Concepts are role-based job lists** (S1/S2/S3 strong outside-in, W1/W2 weak, RB, B2) filled greedily, so all 16 apply to every
  formation; jobs with no receiver are dropped, leftover receivers get a filler (hitch / flat / sit) and are appended to the
  progression, spare backs and covered receivers block. Passing strength = more receivers, then tight-end side, then wide side, then right.
- **Dagger on Trips** = #3 seam (alert), #1 15-yd dig, #2 shallow cross, backside X 15-yd comeback, RB check-and-release
  (`role:'check_release'`, 0.9 s minimum check before the route, half-slide away from the trips).
- **Legality:** violations carry `severity`; a covered-up receiver is a warning (legal but ineligible) and only becomes an error if he
  is given a route. `legal` is always truthful; `blocked` is `!legal` except in sandbox mode where it is always false.
  Motion is judged at the snap position; simplification: no one-second-set timing check between consecutive shifts.

## Defensive coordinator library (src/defense)
- **Rule sets are documented in `docs/COVERAGES.md`**; where coaching systems disagree the file says which meaning is used.
- **Dollar = 3-2-6, Quarter = 3-1-7.** Both rush three and drop eight by default (the eighth dropper robs); the 3-4 sends
  JACK as its fourth rusher. `defense.rushers` overrides the count.
- **Roles, not positions.** Each coverage is an ordered role list filled by a suitability table plus a side preference,
  so all 15 coverages work with all 7 packages and with custom packages (extra droppers get an "extra" role, missing
  ones drop the last roles). Matchups and strength come from alignment only; routes are never read (tested with
  poisoned getters).
- **Cover 3 default is Sky** (safety is the fourth underneath player); Buzz, strict Sky and Cloud are separate ids.
- **Tampa 2 = Cover 2 with the MIKE on `tampa_middle`** (20 yd landmark vs 11 yd `middle_hook`); it still counts two deep zones.
- **Cover 0 = 5 rush + 5 man + a low rat; Cover 0 Blitz = 6 rush + 5 press man.** A seventh rusher is never sent against
  five eligibles (no peel rule yet) - honest simplification.
- **Zone Blitz** drops the end away from the pressure into the weak hook as a plain zone assignment (`fromLine: true`).
- **Deep zones are divisions of the field, not of the formation**; zone assignments add an explicit `bounds` rectangle
  because landmarks are not centred (see notes/defense.md).
- **Disguise only moves the two shell safeties (and optionally corner depth)**; the post-snap cost of the disguise comes
  from the real distance they then have to cover.
- Simplifications: one check per coverage (only Quarters auto-adjusts to 3x1), corners do not travel, motion is not
  re-analysed by `applyDefense`.

## Engine skeleton (src/sim: world / engine / events / recording, src/offense/playbuilder.js, baseline stubs)
- **Subsystem work orders are in `docs/SUBSYSTEMS.md`.** Ten `src/sim` files are marked `BASELINE STUB - to be replaced`; the loop
  already runs end to end on them (about 225 light plays/s for the demo play on the build machine).
- **Tick/frame numbering.** `world.tick === N` during step N; events carry `tick: N`; frame N is the state at the END of step N, so
  a recording has exactly `world.tick` frames and there is no separate "frame before the first step".
- **Phase is derived from the ball** at tick-order step 2 and again at step 8 (so the recorded frame is consistent). Subsystems end a
  play only through `events.endPlay(world, reason, info)`; the engine alone writes `world.phase` / `world.result`.
- **`world.play` is not frozen or cloned** (a deep freeze would break the editor's object, a clone costs every batch play); the sim
  treats it as read-only and the tests run deep-frozen plays to prove it. Assignments / routes are references into the play, so a
  brain that changes one must replace the object (the recorder tracks assignment changes by identity).
- **Per-play variance** is sampled once in `createWorld` from per-player streams keyed by player id (`world.rng` advances one draw),
  so editing one player or a variance slider never shifts anyone else's luck or any later in-play draw. Besides core's
  physical / reaction / skill multipliers, `player.variance` carries `recognition`, `rush`, `qbAccuracy` multipliers for the
  subsystems; `variance.alignment` jitters only detached receivers (laterally) and off-ball defenders, never the line, QB or backs.
- **Result additions:** `reason`, `receiverId` (catcher; `targetId` is the intended man), `defensiveTouchdown`, `safety`, `scrambled`,
  `interceptedById`, `duration`, `ticks`. Outcome `timeout` = the 15 s limit with the QB still holding the ball. Incomplete /
  throwaway report `endX = losX`. Yards stop at the goal line.
- **Recording additions:** frame `tick`, `ball[4]` = carrier idx, per-tick metrics `m`, `statics.motions`, meta `stride / fields /
  states / ballStates / receiverIdx`. `phase` stays a string (only player and ball states are interned).
- **`normalizePlay` always re-derives the defense's alignment and assignments** (they are a function of the offense's alignment);
  hand-edited defender spots survive only through `defense.alignOverrides` / `overrides`.
- **Baseline simplifications (all replaced by the next wave):** the QB takes one look at 2.5 s and throws to the first open read
  (first-listed `alert` shots need a wider window); a locked-up rusher sheds on a deterministic clock from the power ratio; a failed
  catch or a pass breakup ends the play (no live tipped ball); first contact is a tackle (no misses); match coverage plays its base
  zone; throw types differ only in speed and arrival height.
- **Ball range caveat:** with core's defaults (`airDrag` 0.012 1/yd, `throwVelMax` about 25.6 yd/s) a pass cannot travel much past
  35 yd in the air. `ball.throwBall` falls back to a full-power high arc and logs `inRange: false`. See `notes/engine.md`.

## Phase-1 verification gate (tests/integration)
- **New integration suite:** `matrix` (every formation x personnel x concept built and validated against rotating defenses, every
  coverage x package x front simulated 60 ticks; about 3,800 plays built, 1,850 simulated), `determinism` (25 plays, byte-identical
  recordings in any order, frozen / JSON / normalised copies, recording round trip), `bundle` (the whole sim graph through
  `scripts/build.mjs`, run in a bare `vm` realm, byte-identical to the native modules), `contract` (static lint for section 0:
  clock / randomness, module conventions, no-omniscience, position writes) and `football` (alignment and route-direction sanity).
- **`airDrag` default 0.012 -> 0.003 1/yd** (the engine note's request; a real football is about 0.003). At 0.012 no pass carried
  past ~35 yd, so every deep shot fell short. Supersedes the "ball range caveat" above. The slider range is unchanged.
- **`buildPlay` no longer forces the demo front ('over') onto other packages:** a package named without a front gets its own default
  (3-4 -> odd, dime -> wide9, dollar -> tite). Before, a "3-4" silently lined up as a four-man over front.
- **Defense alignment:** overlapping defenders are separated symmetrically (the one-sided shove could ping-pong and leave two
  defenders 0.5 yd apart); off-ball linebackers sharing the box keep 2.4 yd between them (a 4-3 hook and curl-flat backer were
  1.6 yd apart).
- **Strength ties.** Offense: a balanced set uses the formation's declared strength as the last tie-break (`tieStrength`), so every
  `_l` formation is the exact mirror of its twin, concept included. Defense: an in-line tight end outweighs an off-the-ball wing when
  strength is read from alignment (Pistol Left with a wing right no longer reads strong right).
- **Known, deliberately left for Phase 2 (baseline stubs, not data errors):** the stub line never picks up a second-level blitzer
  (zone blitz / Cover 0 blitz sack nearly every time), first read is fixed at 2.5 s, pursuit after the catch is naive (long YAC).
  The kinematics note about re-anchoring core `accel` is still open (kinematics maps it; behaviour is calibrated either way).
