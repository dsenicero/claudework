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

## Route runner (src/sim/routeRunner.js)
- **Cuts are speed plans, never direction flips.** Sharp: brake (kinematics `arriveSpeed`) to `min(legTop x d.cutSpeedRetention,
  maxCornerSpeed)`, plant for `plantTimeForCut(d.plantTime, angle)` x a technique factor (1.7 at cut skill 0 .. 0.3 at 1), keep
  only 50..100 % of the cut speed through the plant, then redirect at no more than the cut speed until kinematics has swung the
  momentum round. Round / speed cuts start the turn `lead` yd early (max 2.5 / 4 yd) and follow a carrot down the new leg, keeping
  50 % / 85 % of the gap between the sharp-cut speed and full speed: a faster arc that drifts inside the drawn corner.
  Direction changes under 0.2 rad are not breaks.
- **Press release is a contact contest, not a dice roll:** jam time = clamp(0.3 + 0.9 x (pressSkill - releaseVsPress), 0, 0.9) s
  while the bodies stay within 1.6 yd, speed capped at 3..23 % of top speed, stem pushed 0.1..1.1 yd wide. It uses the true
  position / `d.pressSkill` of the defender he is touching (like the other contact resolvers). Only a free defender within 1.5 yd,
  in his way, within 3.5 yd of the snap spot and not charging upfield counts. Simplification: no hand-fighting moves, no draw.
- **Option routes:** one seeded draw per option route (wrong-read probability 0.3 x (1 - optionReadSkill)^1.5, x1.6 on an ambiguous
  picture, logged with prob / roll). The read is taken about a braking distance before the break from perception samples
  0.5 x recognitionTime older than his reaction time. "Man" is inferred physically (a defender within 5 yd moving with him), never
  from assignments. The quarterback gets his own read (`expectedOption`), so miscommunication is possible.
- **Check-release:** minimum 0.6 s in protection even if the route has no delay; no release once the ball is gone.
- **Ball in the air:** the receiver nearest the landing point predicted from HIS delayed view of the flight (within 14 yd) plays it;
  nobody reads the passer's aim point or target. Simplification: no jump / dive modelling here (catch.js owns the catch).
- **Scramble drill** thresholds: deeper than 14 yd comes back ~7 yd, shallower than 6 yd runs with the quarterback, in between
  slides with him; after a 0.3 x recognitionTime + reaction delay. Past the line of scrimmage everybody blocks.
- **Snap-on-motion** men pace themselves to the snap count (the offense knows its own count) and get no get-off delay.
- `projectRoutePosition` is a 1/30 s forward simulation along the drawn path (not the arc), so it is exact on stems (well under
  1.5 yd over 0.5 s) and approximate (about a yard) inside a round cut.
- **Ball / catch (phase 2, `notes/ball.md`).** Flight = gravity + quadratic drag + a simplified wind side force, one integrator
  shared by the flight, the launch solver (bisection, lands on the aim point with drag) and `predictLanding`. Execution error is
  physical: yaw / pace / pitch errors at the launch (6 uniform draws per throw, not the 4 in SUBSYSTEMS). Ball-physics defaults
  were left alone: 99 thp carries ~61 yd, 50 thp ~44 yd; the limit is `throwVelMax`, not drag.
- **Catch point simplifications (honest list).** One attempt per player per throw; a deflection's new velocity is a deterministic
  function of the touch geometry (no extra draw), so two identical tips fly identically. "Seeing the ball" is a gaze cone plus
  reaction time, not a head-turn animation; a receiver counts as looking back when the passer is within 130 degrees of his heading.
  Feet in bounds = the catcher's body inside the lines now and 0.05-0.15 s later (agility), no two-feet model. The hit at the
  catch lowers the catch probability (closing speed, `hitPower`, timing) rather than being a separate collision. Clean-catch
  curve retuned to `0.995 - 0.42 (1 - hands)^1.8` (cth 90 > 95% on an uncontested accurate ball).
- **Accuracy bucket by depth as well as air distance.** `ball.throwBall` looks the aim sigma up at (air distance + depth past the
  line) / 2, so a wide hitch is a "short" throw (`sac`) although it flies 20+ yd. The sigma is still the miss in yards at the target.

## Simulation Integrity suite (tests/integrity, one file per rule) + src/analysis/montecarlo.js
- **Black-box only:** the suite drives PlayConfig builders, `createWorld / step / runPlay / runPlayLight`, recordings, public events
  and results; it never reads brain scratch. Statistical rules use fixed seed lists (8-60 seeds), paired by seed.
- **"Route lab" for anything that needs the ball held** (rules 1, 2, 3, 6a, 7c, 8, parts of 11): the observed receivers wear
  ineligible numbers and the rest block, so the quarterback has no throw. Reason: the real quarterback throws hot in ~1.2 s against
  pressure and a completion to a team-mate legitimately ends everybody's route; a "slow quarterback" was not enough.
- **Rule 4 control is 10 yd off the lane, not 8:** at 8 yd a zone linebacker reading the quarterback's eyes still jumps the lane in
  about a quarter of the seeds (the rule at work, but not a clean control). The lane event must NAME the parked linebacker; a rusher
  with his hands up closing a lane for a moment is a different, legitimate lane event.
- **Rule 6 uses controlled line talent** (OL pass-block ratings 90 vs rush ratings 75, man protection spelled out) so that the
  blocked baseline is a clean pocket; the premise is asserted. With the stock ratings and the back released, the blocked baseline
  was already disrupted in ~80 % of seeds, which hides the contrast the rule is about.
- **Rule 11:** 42 of 43 attributes are verified through full simulation (one experiment each, attribute 40 vs 95, same play and
  seeds, margin a coach would notice); `rbk` (run blocking) is derive()-only because the prototype has no run plays.
  Thresholds were NOT relaxed for experiments the current tree fails; those are listed in the suite's report for the integrator.
- **Monte Carlo:** "explosive" = completion or scramble of >= 20 yd (`EXPLOSIVE_YARDS`). Every statistic comes from
  `aggregate(rows)` over completed-play rows; a cancelled batch reports exactly the completed rows. The async runner's only use
  of a host timer is to yield to the event loop between chunks (never for simulation timing).

## UI foundation (src/ui, docs/UI_GUIDE.md, tests/ui)
- **Contract:** panels via `registerPanel`, overlays via `registerOverlay`, play edits via `actions.updatePlay(mutator)`, own
  state via `store.registerReducer`. Only `store.js` calls the engine (`runPlay` on a clone); replay is recording + cursor and
  the play / recording are deep-frozen, so a UI module that tries to write to them throws. A source scan in
  `tests/ui/format.test.js` enforces the module rules for everything under `src/ui`.
- **Layout switch is one media query** (`max-width: 899.98px` -> mobile shell). Tablets >= 900 px get the desktop layout with
  narrower sidebars and the scrubber on its own row (900-1280 px). No dedicated tablet layout.
- **Mobile sheet rises from behind the context bar** (not over it), so the replay transport stays usable while the Decision
  Log sheet is open. Two snap heights (half / full) plus drag-to-close; no free-height sheet.
- **Bottom panel has three fixed heights** (s / m / l buttons) instead of a draggable splitter. Sidebars are fixed width.
- **Desktop ribbon labels are hidden below 1600 px** (the OFF / DEF tags and select contents carry the meaning; labels stay
  for screen readers). On phones the ribbon is reduced to the coverage select + quick-switch buttons and scrolls sideways;
  formation / personnel / concept live in the Design sheet.
- **Draw-route tool:** a tap picks a player only when it lands on his marker (tight radius); anywhere else adds a point. In
  select mode touch keeps the generous >= 22 px radius. Routes are polyline waypoints with a cut type per point; there is no
  bezier editing.
- **Moving a defender is stored as `defense.alignOverrides`** and survives coverage changes; "reset spot" removes it. Offense
  moves are clamped behind the line and 1 yd inside the sidelines, but formation legality (7 on the line, covered tackles) is
  NOT auto-repaired: pressing Run on an illegal formation simulates nothing and shows the first validation message as a toast.
- **Auto play name** follows formation / concept / coverage until the user renames the play (fixed: a rename inside
  `updatePlay` used to be overwritten).
- **`compare` slot is state only** (`captureCompare` / `clearCompare`); the side-by-side UI is for the analysis engineer.
- **Known gap:** after a very fast flick on the sheet handle, Chromium may swallow the next tap (fling tap-suppression). Seen
  only with synthetic CDP touches; the smoke helper pauses before lifting the finger. Not reproduced by hand (no device here).
- **Smoke checks never assert a specific play outcome** (the sim is still being tuned by others); they assert that a
  recording exists, the badge shows the store's result text, and a same-seed coverage switch re-runs.

## Line play (src/sim/linePlay.js: protection, pass rush, pocket; tests/line)
- **The contest is continuous, not a roll per rep.** Bull rush = force ratio (powerRush x momentum at contact x fatigue vs
  anchor) driving the PAIR toward the quarterback; finesse = lateral offset the blocker has to mirror (finesseRush vs
  mirrorSkill), edge lost beyond his reach; shed progress accumulates from shedRate x (move skill / technique)^1.7. Randomness:
  the per-play `player.variance.rush` plus ONE seeded rep-quality draw per lock-up (sigma 0.16 x `play.variance.rush`), and one
  draw per sack attempt against a probability built from geometry and attributes.
- **Calibration (pocket lab, quarterback holds the ball, 40 seeds):** default four-man rush 2.9 s mean to pressure
  (`PRESSURE_EVENT_LEVEL` 0.5); elite line / weak rush: no pressure inside 5 s; weak line / elite rush 1.35 s; an unblocked
  end is flagged at ~1.1 s and reaches a 7-yd drop at 1.7-2.0 s.
- **Recognition is where blocking awareness (bwr) is paid for.** Rushers a blocker did not count before the snap cost
  `0.04 + 0.75 x (1 - pickupAwareness)` s to pick up (less for his declared linebacker / a zone blocker's gap); coming off a
  double team costs 0.7 of that again. A blocker with less than 0.45 s on his man at contact is "unset": the rusher starts with up
  to 0.75 shed progress and the block is up to 50 % weaker for about a second; turned to at the last instant a rusher at speed
  runs by (`rush_win` how `unseen`). Against a four-man rush that was counted before the snap bwr changes nothing - by design.
- **Counter moves are real:** a stalled rusher (< 0.22 shed/s) switches move when the other is not hopeless, keeps 70 % of his
  progress and gets a decaying change-up edge (30 %, reduced by the blocker's awareness). The baseline could never counter
  because the better move was always the one already chosen.
- **Piles.** A loose rusher steers around bodies that are already locked up (side kept for 0.4 s), and one wedged against an
  occupied blocker's shoulder knifes through: the occupied pair gives way at 1.2 yd/s x power / anchor. Without this an A-gap
  blitzer could stand behind two engaged pairs for seconds. Simplification: no real second-rusher-on-one-blocker contest.
- **Backs in protection** set on the rusher -> quarterback line 2.6 yd in front of the quarterback instead of running up the
  line at the blitzer (they used to miss a fast rusher by half a yard most of the time).
- **Honest protection busts stay busts.** Half slide away from a two-man overload leaves the back with two; full slide puts the
  back on a defensive end (he lasts about a second). No hot-read fix inside line play: that is the quarterback's job.
- **Pressure telemetry is ground truth** (`world.qb.pressure`, `world.line.pocket`, `metrics.rusherTime / rusherFree`); "front"
  is within 0.45 rad of straight ahead or less than a yard to either side, else left / right = edge. A loose rusher counts as
  covered only after a blocker has stayed in his path for 0.15 s (no flicker), and never inside 2.2 yd.
- **Sack range slider:** reach = `tackleRange x P.sackRange`, floored at body contact + 0.08 yd (at 0.4-0.7 the slider used to make
  the quarterback untouchable because bodies cannot overlap). Rushers who are within 5 yd when they see the ball come out keep
  coming for 0.4 s (late hits, `qbHitTick`), the rest chase the ball.
- **Stunts:** `assignment.stunt = { lane, delay }` is honoured, but the front library does not emit any yet.
- **Left engaged on a dead ball:** pairs still locked when the play ends on the same tick (sack, incompletion) keep
  `engagedWith`; nothing reads it after the whistle.

## Quarterback (src/sim/qbBrain.js, src/sim/qbEval.js, tests/qb)

- **No omniscience, enforced twice:** both files see defenders only through `perception.observe` (plus a vision cone with
  last-seen memory) and never touch assignments / the coverage call; `tests/qb/hygiene.test.js` scans the source and also
  scrambles every defender's hidden assignment without moving anybody and requires an identical decision sequence.
  `evaluateTarget(..., { omniscient: true })` exists for post-play analysis only; the brain never passes it.
- **Defenders are modelled generically from what is visible** (position, velocity, body): one reaction time, one burst curve
  (exponential, tau 0.35 s, top 1.2 x a generic closing speed), half of the wind-up counted as "he reads the passer". The QB
  does not know a defender's speed or reaction ratings. Consequence: he is slightly conservative against slow defenders and
  slightly optimistic against elite ones.
- **Undercut path:** separation at arrival is measured to the last 5 yd of the ball's path, not only to the catch point, and
  interception risk grows with the time the ball is "on show" (wind-up share + flight beyond 0.7 s). Added after comebacks
  to the boundary were being jumped at 15-20 %; accepted interception risk is `(0.03 + 0.09 * riskTolerance) * qbRiskScale`.
- **Throwing lane is space AND time:** a defender blocks when he can get a hand on the ball where it passes him (reach from
  height + arm length + a small jump, lateral slide limited by the time the ball needs to reach him). Rushers at the line are a
  separate class (narrow, no slide, hands up). A touch pass over an underneath defender is tried before the read is given up;
  it costs flight time, which the same evaluation charges against the window.
- **A blocked lane decides a read only when the throw is nearly on** (after the break, within 0.9 s of it, or the defender is
  settled there at < 2.5 yd/s). Earlier the "lane" points at a spot the receiver reaches seconds later and a defender running
  through it is in transit; logging that as lane_blocked produced false rule-4 events.
- **No throws to a stem:** before the break a route is only thrown inside the passer's anticipation lead (derived
  `anticipationLead` x plan slider, 0.4-1.6x). Otherwise the reason is `pre_break` and he waits (first read: up to 1.8 s of
  patience) or moves on.
- **Pre-snap read happens on the snap tick** (not 0.5 s earlier) so that nothing is emitted before the snap; it uses only the
  alignment picture (deep count, cushions, box, rush threats). Post-snap he confirms at 0.42-0.62 s and takes one more glance
  at 1.0 s that only asks "is the deep middle occupied" (a head count of deep players is meaningless once zones have sunk).
  A changed shell costs 0.12-0.52 s by read skill, x1.4 when caught late. Known side effect: Tampa 2's middle runner is read
  as a late rotation to single-high (which is what it looks like) and costs him the same re-set time.
- **Hurry noise is a hash of tick and target, not an RNG draw,** so evaluating a target (UI, analysis, `evaluateAllTargets`)
  never advances `world.rng` and cannot change the play.
- **Sticks:** on 3rd / 4th down an open throw short of the marker is passed up once ("defer") while a later read can get the
  first down; if nothing better shows he comes back to it. The value multiplier also rewards a catch in the end zone.
- **Throwaway = intentional-grounding-safe by construction** (outside the pocket or toward an eligible receiver's area); the
  grounding rule itself is not simulated.
- **Not done / honest gaps:** no pump fakes, no look-offs beyond the eyes following the progression, no audibles or protection
  changes from the pre-snap read (it only orders reads / picks the side), scramble is run-or-throwaway (no throw on the run
  to a scramble-drill receiver beyond the normal evaluation). Versus two-deep zones the default Dagger call checks down a lot
  (about two thirds of throws go to the back) because the generic defender model rates the dig window as marginal.

## After the catch: carrier.js / pursuit.js (tests/yac)
- **Tackle = one logged draw.** `tackleProbability` is a logistic (base 2.05) of tackler skill (tak/oft, carrying the
  `tackleDifficulty` exponent from `derive`) against the carrier's better answer (elusiveness or break-tackle), approach
  angle, relative momentum (mass x speed, hit power), tackler control, depth into his reach, fatigue, balance and help. It is
  soft-squashed into [0.04, 0.975] (0.996 with help) so every attribute still matters at the extremes. Measured 1-on-1 in the
  open field (all-70 players): ~8% of attempts fail; tackler 40 -> 99: 12% -> 5%; carrier 40 -> 99: 6% -> 13.5%; elite
  runner vs poor tackler ~21%, the reverse ~4.5%.
- **Going down is physics, not a ruling.** A made tackle is an inelastic collision: both bodies take the momentum-weighted
  velocity and the carrier is down FALL_SEC later; the spot is where he lies (250 lb into a 185-lb DB falls ~0.5 yd forward,
  the reverse ~0). No separate forward-progress spot, **no fumbles**.
- **Broken / missed tackles** cost the carrier speed and balance (he asks for less speed until `player.balance` recovers);
  the tackler is shed to the side and stunned ~1.1-1.7 s. Last-ditch dives (out of reach, losing ground or stuck a step
  behind for 0.3 s) are allowed and fail often by design - they push the all-attempt failure rate on real plays to ~15-20%.
- **Pursuit is perception-only:** delayed carrier state, conversion delay of one reaction time (35% of it for a defender
  already playing that man, more when he could not see the catch), lead fraction from pur/awr (capped at 1: over-leading
  opened the cutback), anticipation of the carrier's acceleration, an accel-aware intercept, a cut-off mode when no
  intercept exists, force / inside-out / last-man / chase leverage.
- **Carrier:** lanes scored from perceived defenders only (generic pursuit speed - he does not know ratings); a man about to
  run into him counts as contact in every lane; for `CATCH_SECURE_SEC x (1.5 - hands)` after the catch he runs at 82% speed
  (securing the ball), and a hit inside 0.8 s of the catch is easier to finish. Both are deliberate "catch tax" simplifications
  that replaced the 60-yd catch-and-run on shallow crossers.
- **Quarterback:** `carrier.runWithBall` gives a scrambling QB lanes and a slide (contact within ~1 s and the man inside
  4.5 yd, or anybody inside 2.6 yd). qbBrain currently runs its own scramble/slide and does not call it; the path is tested
  synthetically only.
- **Stalk blocks** exist only for an interception returner's team-mates; receivers downfield after a catch stay with
  routeRunner (no downfield blocking by the offense after a completion).
- **Where it stands (default play, 100 seeds per coverage, numbers move as other modules change):** median YAC cover 3 ~7,
  cover 1 ~5, cover 2 ~7.5, tampa 2 ~12, quarters ~13 yd; catch-and-run touchdowns 0-1 per 100. YAC against soft zones is
  still on the generous side (defenders 6-9 yd off at the catch and equal-speed tail chases); a defender in tight trail
  (1.2 yd) with no help brings the receiver down at once only ~60% of the time in the synthetic scene.

## Coverage: coverageBrain.js / matchRules.js (tests/coverage)
- **Information model.** A defender knows an opponent only as `perception.observe()` gives him (position / velocity one
  reaction time ago, velocity noise from `perceptionNoise`) and believes he is at *seen position + seen velocity x age*
  (dead reckoning). Release reads in matchRules use the same believed position, so a receiver running straight is read
  "vertical" as he passes the carry depth, while any change of direction is invisible for one reaction time. Zone defenders
  notice receivers only inside their vision cone or an awr-sized "feel" radius.
- **Man.** Cut = the seen direction leaves the stem by more than 35 degrees (the reference holds while he bends, so the
  rounded cuts of routeRunner count) or a runner who sits down. Then: freeze on the old stem for
  0.4 x routeRecogTime x variance.recognition, then - if he is already turned and running - a speed turn of
  0.5 x plantTime + 0.22 x (1 - manSkill) s, then drive. One seeded bite draw per recognised break (max 2 per receiver):
  a bite is an overcommit to that break at 80% of the receiver's pre-cut speed (this is what a double move punishes), not a
  canned animation. One seeded wrong-leverage draw at the snap (awr). Off-man gives up 0.5 yd of cushion per yard of stem
  down to 3 yd and sits instead of backing away from a receiver who throttles down. Kinematics turns in wide arcs at speed,
  so the brain plants (stop intent) before reversing direction - a brain-level stand-in for a plant step. On a 12-yd dig a
  solid off corner starts driving ~0.7 s after the break (0.3 s of that is seeing a rounded cut become a cut).
- **Zone.** Landmark drop, then: deep players stay over the deepest threat and split two verticals; underneath players sink
  under a route behind them, wall a crosser where he is GOING (lead 0.05 + 0.5 x zoneSkill s), flat players leave the
  curl for a route in the flat. Zone skill is modelled as anticipation (how early a route heading into the zone is picked
  up: 0.2 + 0.7 x zoneSkill s ahead) plus tighter sink / squeeze. QB-eye lean = zoneBreakAggression x (1.5 + 5 x zoneSkill)
  yd, ramped in 0.6-1.2 s after the snap, x 1.8 on a perceived windup; it never pulls an underneath defender against the
  motion of the route he is walling (the robber is the exception). Zone exchange: a receiver seen leaving the zone is passed
  to the next zone with one seeded communication draw (awr / dis / prc x defCommErrorRate); a blown call leaves the receiving
  defender blind to that receiver for ~1 s. Corners do not travel with motion in zone; a man defender follows it.
- **Match rules** are data from `defense/coverages.matchRuleSpec` played by a small rule engine: numbering from the snap
  alignment, one read per defender latched after `matchRecognitionTicks` (0.7 x recognition / route-recognition time),
  conversions replace `player.assignment` (mode / targetId / trigger). Simplifications: one hook defender; pass-offs go to a
  same-side defender except to the hook; a call to a defender who already has that receiver is logged without a draw; a
  walled crosser is released by distance from the rule's landmark; the "solo" trips check is played by the weak safety only
  (poach #3 at 0.75 x carry depth); banjo re-numbers #1 / #2 once, inside 2.2 s and the carry depth; a sinking MOD corner
  takes #2 only if he comes within 4 yd of the corner's landmark width (a seam stays with the safety) and re-locks #1 if he
  turns back up. An out that breaks at the top of a short vertical stem is first read as vertical by the apex / seam-curl-flat
  player (their carry depth is short) - he recovers late; that is intended, not a bug.
- **Ball in the air.** Break after the defender's own reaction time and only once he has seen the ball (a trail-man with his
  back turned reacts off the receiver's hands, ~0.4 s before arrival, a little earlier with ball skills). Landing point is
  estimated from the observed flight (never the aim point). Undercut if he can arrive within a ball-skill margin, otherwise
  drive through the catch point; a defender under a low flight path steps into the lane.
- **Tests.** tests/coverage: man, zone, match, ball, integrity (rule 8). The real-play rule-8 tests found that the
  quarterback's eyes and drop differ slightly from tick ~27 when only FUTURE waypoints differ (he knows the routes): zone
  defenders may use that one reaction time later, so the byte-identical guarantee is asserted against "anything observable"
  (bodies, eyes, windup, ball) and, for man defenders, against the receivers' bodies for the whole shared stem (> 1 s).
- **Knock-on effects seen in other suites (not mine to edit):** with underneath defenders now walling the stock shallow
  cross, YAC in the rule-11 `catchAndRun` lab is ~1-2 yd (was ~7 with frequent 25-yd runs), which leaves the `pur` / `tak`
  sensitivity cases no room (they were noisy before as well: one long run decides the mean). The cases for `mcv`, `rrc`,
  `zcv`, `rea`, `prc`, `prs`, `rcv`, `bsk` pass.

## Phase-2 integration (integrator pass)

- **Line play, overload pickup.** `zone_blitz` sacked the quarterback on ~75% of snaps: a slide lineman refused any
  rusher behind the slide, and a back already matched to a rusher never gave him up. Now a declared rusher up to
  3.4 yd behind the slide can be taken (extra cost), and one sorting-out round lets a back trade his man to a free
  lineman who fits him. Only a back trades; a lineman-for-lineman swap broke max protection.
- **Pursuit angle.** Defenders extrapolated a crossing receiver's velocity for the whole intercept time and ran to the
  far sideline while he turned upfield (22 of 100 completions vs Cover 3 Sky went for 20+ after the catch). The
  expected course now bends to 85% upfield (scaled by pursuit skill). Lead fraction and the rest are as the YAC
  engineer left them. A lower lead fraction and a fixed-horizon lead were both tried and rejected (they produced
  30-yard runs by a checkdown back through four defenders).
- **Known pursuit weakness (not fixed).** Defenders who have driven downhill on a short throw are slow to turn and
  get back up to speed; roughly 5-9% of completions against two-high zone still gain 20+ after the catch.
- **Contested catch.** When the defender's hands arrive first the receiver's chance to still win the ball now scales
  with his contested-catch rating (0.25 + 0.7 x rating, was a flat 0.6). Average receivers are unchanged.
- **QB interception estimate.** The share of "defender at the catch point" that counts as interception risk is now
  quadratic in how completely he gets there. Before, a zone defender drifting a step and a half from an open curl
  vetoed every anticipation throw, so the anticipation rating did nothing (rule 11 `ant`).
- **Throwaway.** Driven and high, 6 yd out of bounds; the old floated ball was being tipped and picked at the sideline.
- **Rule 11 `catchAndRun` lab (test scenario changed, thresholds unchanged).** With underneath defenders walling the
  shallow cross the stock play left 1-2 yd of YAC and nothing for `pur` / `tak` / `oft` / `hit` to act on. The lab now
  parks WILL, MIKE, SS and NB at 9-11 yd so the catch is made in space and tacklers have to come to the carrier.
- **`tests/yac/realplay.test.js` goal-line test** skips a seed where a defender is within 4 yd at the catch (he may
  already have the carrier wrapped up before the test teleports him to the 2).
- **QB progression left as tuned.** On the default Dagger the dig is almost never thrown: the hook defender sits in the
  lane under the deepest route and forced late dig throws are in fact poor (13 INT in 37 vs Cover 1, 24 in 63 vs
  Cover 2), so the QB's pessimism matches the simulation. A "wait on the first read" variant was tried and reverted
  (Cover 1 completion fell to 8-32% with 25%+ sacks). Result: targets concentrate on X vs man, H vs single-high zone,
  the back vs two-high zone, with ~3.1-3.2 s to throw and pressure on ~70% of two-high snaps.
- **Cover 0 blitz** holds the default play to ~39% completions: the only hot route is the shallow cross, which runs
  through the blitzing linebackers' lanes; the QB knows it is a ~40% throw and takes it over the sack.
- **Performance.** runPlayLight went from ~75 to ~105-115 plays/s (target 150 not reached). Changes are pure
  memoisation / object-layout fixes with bit-identical output (the 100-seed matrix is unchanged before and after):
  fast-property copies of `player.d`, `world.P`, `attrs`; trajectory cache for the QB's route projections;
  memoised perception-noise hashes and drive acceleration; flat-array broad phase in body separation. The profile
  is now flat (perception.observe ~8%, separation ~7%, kinematics ~6%); further gains need structural changes
  (evaluating fewer QB targets per tick, spatial partitioning), which were not attempted.

