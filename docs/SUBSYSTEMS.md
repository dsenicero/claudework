# GRIDIRON LAB — Simulation subsystems (work orders)

> Status (Phase-2 integration): every stub below has been replaced by its real subsystem and no stub header is left
> in `src/`. This document remains the shared contract; see "Phase-2 integration notes" at the end for what changed.

The engine skeleton was built to run end to end on **baseline stubs**. Ten files in `src/sim/` started
with a stub header; each was one work order. Replace a stub **file by file**: keep its exported
function names and signatures (the engine and the other stubs import them), keep the world fields it owns, and keep
`node --test "tests/sim/*.test.js"` green. This document is the shared contract between the six owners; the doc comment
at the top of each stub repeats its part.

Binding background: `docs/ARCHITECTURE.md` (units, frames, shapes, the determinism and no-omniscience rules).

## 1. Files and ownership

| File | Owner | Status |
|---|---|---|
| `world.js`, `engine.js`, `events.js`, `recording.js` | engine | final (do not edit; propose changes in `notes/<area>.md`) |
| `kinematics.js`, `perception.js` | kinematics | final |
| `routeRunner.js` | routes | stub |
| `linePlay.js` | line play | stub |
| `qbBrain.js`, `qbEval.js` | quarterback | stub |
| `coverageBrain.js`, `matchRules.js` | coverage | stub |
| `ball.js`, `catch.js` | ball | stub |
| `carrier.js`, `pursuit.js` | after the catch | stub |

Import graph (must stay acyclic; the bundler links cycles through slow getters):

```
core/*  <-  events.js, kinematics.js, perception.js, recording.js
world.js        <- core, offense/legality, perception, recording          (never imports a subsystem)
catch.js        <- events, perception, world
ball.js         <- events, catch
routeRunner.js  <- kinematics, perception, events, ball, world
linePlay.js     <- defense/coverages (isRusher), kinematics, perception, events, routeRunner
qbEval.js       <- perception, ball            (may add routeRunner, catch)
qbBrain.js      <- kinematics, perception, events, ball, qbEval   (may add linePlay, routeRunner)
matchRules.js   <- perception                  (may add defense/coverages, defense/numbering, events)
coverageBrain.js<- defense/coverages, kinematics, perception, events, ball, matchRules  (may add defense/zones)
carrier.js      <- kinematics, perception
pursuit.js      <- core/vec, kinematics, perception, events
engine.js       <- everything above
```

No subsystem imports `engine.js`. Anything may import `events.js`, `world.js`, `kinematics.js`, `perception.js`.

## 2. The tick (`engine.step(world)`)

`world.tick === N` for the whole of step N; events emitted during it carry `tick: N`; recording frame `N` is the state at
the end of step N; then `world.tick` becomes `N + 1`. `step` is a no-op once `world.phase === 'dead'`.

| # | Call | Runs when |
|---|---|---|
| 1 | `perception.record(world)` | always |
| 2 | phase transitions: snap at `tick >= snapTick` (`ball.snapBall`, `snap` event); otherwise phase from the ball state | always |
| 3 | `routeRunner.update` → `linePlay.updateBlockers` → `qbBrain.update` → `carrier.update` | `carrier.update` only in `after_catch` / `return` |
| 4 | `linePlay.updateRushers` → `coverageBrain.update` → `pursuit.update` | `pursuit.update` only in `after_catch` / `return`, or in `live` while `world.qb.scramble` |
| 5 | `kinematics.integrate(world)` | always |
| 6 | `linePlay.resolveEngagements(world)` | always |
| 7 | `ball.update(world)` (which calls `catch.resolve(world)` while the ball is in the air) | always |
| 8 | phase sync, `pursuit.resolveTackles(world)`, engine checks (carrier out of bounds, goal lines, time limit), `world.result` | always |
| 9 | `recording.capture(world)` | when a recorder exists |

Every hook is called in every phase it is listed for and **must return quickly when it has nothing to do** (pre-snap,
wrong phase, player down). `init(world)` of every subsystem runs once before the first step, in the order: ball, catch,
routeRunner, linePlay, qbEval, qbBrain, matchRules, coverageBrain, carrier, pursuit. Do not depend on another
subsystem's `init` having run.

### Phase machine (engine-owned: subsystems never write `world.phase`)

```
presnap --tick >= snapTick--> live --ball.state 'air'|'loose'--> ball_in_air
ball_in_air --offense holds the ball and stats.catchTick >= 0--> after_catch
live | ball_in_air --a defender holds the ball--> return
any --events.endPlay(...) or the time limit--> dead
```

The phase is derived from `world.ball` at step 2 and again at step 8, so within one tick a brain can see
`phase === 'live'` while `ball.state === 'air'` (the throw happened in step 3 of this tick). **Key off `world.ball.state`
when the distinction matters.** A scrambling quarterback keeps the phase `live`.

### Ending the play

Subsystems never set `world.result`, `world.phase` or `ball.state = 'dead'`. They call

```js
endPlay(world, reason, { x, y, byIdx })     // events.js; reason: 'tackle' | 'sack' | 'incomplete' | 'out_of_bounds' | 'touchdown' | 'timeout'
```

The first request in a tick wins. At step 8 the engine turns it into the `Result` (`engine.finalizeResult`), sets phase
`dead`, emits `play_end`. The engine itself requests `out_of_bounds` (carrier on or over a line), `touchdown` (carrier
across a goal line) and `timeout` (`world.maxTick = snapTick + MAX_TICKS`).

`Result.outcome` is one of `complete | incomplete | interception | sack | scramble | throwaway | timeout`; touchdown is a
flag. Extra fields beyond the contract: `reason`, `receiverId` (who caught it; `targetId` is who it was thrown to),
`defensiveTouchdown`, `safety`, `scrambled`, `interceptedById`, `duration`, `ticks`.

## 3. Shared world state

### Who may write what

| State | Writer |
|---|---|
| `player.x, y, vx, vy, heading, speed, fatigue, stun` | `kinematics.integrate`; plus `linePlay.resolveEngagements` and `pursuit.resolveTackles` through `pushPlayer` / `applyImpulse` (the stub line play also zeroes the velocity of two locked bodies) |
| `player.intent`, `player.state`, `player.brain` | the brain that owns the player this tick (table below) |
| `player.engagedWith` | `linePlay.resolveEngagements` only (always symmetric) |
| `player.assignment` | `matchRules` / `coverageBrain` — **replace the object, never mutate it** (it is a reference into the PlayConfig, and the recorder detects changes by identity) |
| `world.ball` | `ball.js`; `catch.js` on a catch / interception / drop; the engine on the dead ball |
| `world.qb` | `qbBrain.js`, except `pressure` (`linePlay`) |
| `world.metrics`, `world.stats` | see §4 and §5 |
| `world.events` | anyone, through `events.emit` |
| `world.phase`, `world.result`, `world.tick`, `world.time`, `world.dead` | engine (`world.dead` through `endPlay`) |
| `world.play`, `player.attrs`, `player.body`, `player.d`, `player.route`, `player.variance` | nobody (read-only after `createWorld`) |

### Who owns a player this tick

| Player | Phase | Owner |
|---|---|---|
| QB | any except `return` | `qbBrain` (while he has thrown and the play goes on: he watches) |
| OL; role `block`; role `check_release` before `routeRunner.isReleased(p)` | `live`, `ball_in_air` | `linePlay.updateBlockers` |
| role `route`; `check_release` after release; the motion man pre-snap | `presnap`, `live`, `ball_in_air`, `after_catch` | `routeRunner` |
| the ball carrier (not a QB in `live`) | `after_catch`, `return` | `carrier` |
| defender with `isRusher(assignment)` and `delay` elapsed | `live`, `ball_in_air` | `linePlay.updateRushers` |
| every other defender | `live`, `ball_in_air` | `coverageBrain` (uses `matchRules.resolve` for `match`) |
| every player of the team without the ball, not `engagedWith` anyone | `after_catch`, `return`, scramble | `pursuit.update` (runs last, so it overrides) |

### Additions to the contract's World and Player (all plain JSON)

`world.seed`, `world.maxTick`, `world.eligible` (idx of legal receivers who run a route), `world.metrics`, `world.stats`,
`world.dead`, `world.ready`.
`player.homeX / homeY` (snap spot: alignment, or the end of his motion), `player.onLine`, `player.route`, `player.block`,
`player.motion`, `player.eligible`, `player.archetype`, and

```js
player.variance = { physical, reaction, skill,      // already multiplied into player.d by derive()
                    recognition,                    // x route-recognition / match-rule recognition time (0.7..1.6)   -> coverageBrain, matchRules
                    rush,                           // x rush win power (0.8..1.2)                                     -> linePlay
                    qbAccuracy }                    // x throw aim sigma (0.7..1.5)                                    -> ball.throwBall
```

All six are sampled once in `createWorld` from a per-player stream (`play.variance` amounts; 0 gives exactly 1), so they
cost no draws during the play. `play.variance.alignment` is applied to starting positions in `createWorld`.

`player.state` vocabulary (`world.PLAYER_STATES`; free strings are allowed, the recorder interns them; only `'down'` has
engine meaning — kinematics stops self-propulsion): `stance, motion, route, break, settle, scramble_drill, protect, block,
engaged, qb_drop, qb_set, qb_windup, qb_scramble, track_ball, carrier, rush, drop, zone, man, trail, spy, break_on_ball,
pursue, down`. `qb_windup` is public (defenders may react to the throwing motion).

### Randomness

`world.rng` is the only mutable randomness; draw with `core/rng.js` functions. Draws must be tied to a physical event or a
seeded mental error, computed from geometry and attributes, and logged in the event's `data` (`prob`, `roll`). Current
consumers: `ball.throwBall` (3 Gaussian draws = 6 uniforms per throw), `catch.resolve` (1 per attempt). Never draw in a loop whose length
depends on something cosmetic. Module-level scratch objects are fine, but they must not carry state between calls (tests
interleave two worlds).

### No omniscience (enforced by `tests/integrity` later)

Defense and QB perceive opponents only through `perception.observe / perceive / canSee / ballObservation`. Off limits to
the defense: `player.route`, `player.brain` of an offensive player, `routeRunner.*`, `world.qb.targetIdx`,
`world.ball.throw.targetIdx / aimX / aimY / intendedX / intendedY`, `world.stats.targetIdx`. Off limits to the offense:
defenders' `assignment`, `world.play.defense.coverageId`, defenders' `brain`. Off limits to every brain:
`world.metrics.separation / nearestDefenderIdx` (ground truth telemetry) and opponents' `d.*` (use generic numbers).
The contact resolvers (`resolveEngagements`, `resolveTackles`, `catch.resolve`) work on true positions: contact is physical.

## 4. `world.metrics` (per-tick telemetry; copied into every frame's `m`)

Arrays have 22 entries indexed by player idx. `-1` / `0` mean "not measured".

| Field | Meaning | Writer | Frame field |
|---|---|---|---|
| `separation[idx]` | true yards from an eligible receiver to the nearest defender on his feet | `coverageBrain.update` (every tick after the snap) | `m.sep[j]` |
| `nearestDefenderIdx[idx]` | that defender's idx | `coverageBrain.update` | `m.nd[j]` |
| `laneBlocked[idx]` | 1 when the QB judges the throwing lane to the receiver obstructed | `qbEval.evaluateAll` (every `EVAL_EVERY_TICKS` while the QB holds the ball) | `m.lane[j]` |
| `windowScore[idx]` | 0..1 openness of the window as the QB judges it | `qbEval.evaluateAll` | `m.win[j]` |
| `rusherDist[idx]` | true yards from a rushing defender to the QB; `-1` when he is not rushing | `linePlay.updateRushers` | `m.rush[idx - 11]` |
| `qbPressure` | 0..1 (same value as `world.qb.pressure`) | `linePlay.resolveEngagements` | `m.qp` |
| `pocketTime` | reserved | — | — |
| `tick` | tick of the last `evaluateAll` | `qbEval` | — |

`j` indexes `recording.meta.receiverIdx` (= `world.eligible`). New telemetry: add a field here and to
`recording.METRIC_FIELDS` through a note to the engine owner; do not stash telemetry in `player.brain`.

## 5. `world.stats` (end-of-play bookkeeping read by `engine.finalizeResult`)

| Field | Writer |
|---|---|
| `throwTick, throwX, throwY, targetIdx, throwType, throwaway` | `ball.throwBall` |
| `catchTick, catchX, catchY, catcherIdx` (also set for an interception), `interceptedByIdx` | `catch.resolve` |
| `pressureTick, pocketEndTick, pressured` | `linePlay.resolveEngagements` |
| `sacked, qbHit` | `linePlay.resolveEngagements` |
| `tacklerIdx` | `pursuit.resolveTackles` (and `linePlay` for the sacker) |
| `readSequence` (receiver ids in the order looked at), `estCompletionProb, estInterceptionProb`, `scrambled` | `qbBrain` |

## 6. Events (`events.js`)

`emit(world, type, { actor, target, text, data })` — `actor` / `target` may be a Player, an idx or an id (stored as the
id); `text` is one plain-English sentence; `data` is plain JSON, never mutated afterwards. `t` is seconds since the snap,
2 decimals. `formatEvent(e)` → `"1.68s: text"`. Types are `EVENT_TYPES` (the contract list, 39 types); unknown types are
accepted but `tests/sim/engine.test.js` fails on them.

| Event | Emitted by |
|---|---|
| `snap`, `out_of_bounds`, `touchdown`, `play_end` | engine |
| `route_break` | routeRunner |
| `pressure`, `rush_win`, `block_win`, `qb_hit`, `sack` | linePlay |
| `presnap_read`, `postsnap_confirm`, `dropback_set`, `read_start`, `read_reject`, `read_progress`, `lane_blocked`, `window_open`, `window_closed`, `anticipation`, `throw_commit`, `scramble`, `step_up` | qbBrain |
| `throw_release`, `throwaway`, `tip`, `incomplete` (ball on the ground) | ball |
| `catch`, `drop`, `interception`, `pbu`, `incomplete` (caught out of bounds) | catch |
| `recognition`, `false_step`, `handoff_pass_off`, `blown_assignment`, `break_on_ball` | coverageBrain / matchRules |
| `tackle`, `broken_tackle`, `missed_tackle` | pursuit |

Every QB decision event must carry the numbers it was decided on in `data`.

## 7. The subsystems

Signatures are exact. "Stub does" is what runs today; "Must add" is the work order.

### 7.1 `routeRunner.js`

- **Engine calls** `init(world)`, `update(world)` (step 3, first).
- **Owns** route runners, released check-release backs, the motion man pre-snap (see ownership table). Skips the ball
  carrier and returns at once in `return` / `dead`.
- **Reads** `player.route` (points are relative to `player.homeX / homeY`; `speed` applies to the leg ARRIVING at a point,
  `cut` to the direction change AT it, `pause` is a hold; `releaseDelay`; `afterEnd`; `option.alternatives`, alternative 0
  = default), `player.motion.points` (ball frame), own `d`, kinematics planners, the ball through
  `perception.ballObservation`, defenders through `perception.observe`.
- **Writes** intent / state / brain of its players (`brain.rr = { wps, i, released, hold, done, tracking }`,
  `brain.mo` for motion).
- **Events** `route_break` (`data: { leg, angleDeg, speedIn, cut, depth }`).
- **Exports for others**
  - `isReleased(player) -> boolean` — linePlay uses it to know a check-release back has left.
  - `routeWaypoints(world, idx) -> [{x, y, cut, speed, pause, turn, depthClass}] | null` (read-only).
  - `routeProgress(world, idx, out?) -> { leg, legs, released, done } | null`.
  - `expectedPosition(world, idx, seconds, out?) -> { x, y, done } | null` — OFFENSE-PRIVATE (QB anticipation).
  - constants `WAYPOINT_RADIUS`, `TRACK_BALL_RANGE`.
- **Stub does** straight-line waypoint following; brakes into a break to `kinematics.maxCornerSpeed(player, turn,
  depthClass)`; waits `releaseDelay`; `afterEnd` continue / settle; runs to the predicted landing point of a ball in the
  air within 14 yd; runs motion at `world.MOTION_SPEED` from `world.PRESNAP_SET_TICKS`; pulls up after a teammate's catch.
- **Must add** press releases (physical, `d.releaseVsPress` vs the defender's press), stems, round / speed cuts as arcs,
  option routes decided from perceived leverage, sit-vs-zone, scramble drill (`world.qb.scramble`), blocking after the
  catch, honouring `linePlay.hasBlockingDuty` before a check-release (integrity rule 7).

### 7.2 `linePlay.js`

- **Engine calls** `init(world)`, `updateBlockers(world)` (step 3), `updateRushers(world)` (step 4),
  `resolveEngagements(world)` (step 6).
- **Owns** blockers and active rushers; `player.engagedWith`; `world.qb.pressure`.
- **Reads** `play.offense.protection.scheme`, assignments (`coverages.isRusher(a)`: `rush`, or `blitz` without `sim`; a
  lineman with a `zone` assignment is NOT a rusher), `assignment.lane / delay / move / contain`, `d.passBlockPower, anchor,
  mirrorSkill, pickupAwareness, powerRush, finesseRush, shedRate, tackleRange, bodyRadius, mass`, `player.variance.rush`,
  `P.sackRange`.
- **Writes** intents / states (`block`, `protect`, `engaged`, `rush`), `engagedWith`, positions via
  `kinematics.pushPlayer` only (≤ 0.3 yd per call), `world.qb.pressure`, `metrics.rusherDist / qbPressure`,
  `stats.pressureTick / pocketEndTick / pressured / sacked / qbHit / tacklerIdx`. Never touches `player.stun`.
- **Events** `pressure` (once, at `PRESSURE_EVENT_LEVEL`), `rush_win`, `block_win`, `qb_hit`, `sack` then
  `endPlay(world, 'sack', { x, y, byIdx })`.
- **The sack rule**: the QB holds the ball, phase `live`, he is behind the line (`x < losX`), and a free defender is
  within `d.tackleRange × P.sackRange`. A QB past the line is `pursuit.resolveTackles`' business.
- **Exports for others**
  - `pressureOn(world) -> 0..1` — what `qbBrain` reads.
  - `nearestFreeRusher(world, out?) -> { idx, dist }` (ground truth; telemetry and the resolver).
  - `isBlocker(player) -> boolean`, `hasBlockingDuty(world, idx) -> boolean`, `isActiveRusher(world, player) -> boolean`.
  - constants `PASS_SET_DEPTH, PICKUP_RANGE, MIRROR_OFFSET, ENGAGE_GAP, DISENGAGE_DIST, BASE_SHED_SEC, BEATEN_TICKS,
    PRESSURE_EVENT_LEVEL, PRESSURE_NEAR, PRESSURE_FAR`.
- **Stub does** nearest-threat pickup by blockers in the core of the formation, rushers run straight at the perceived
  QB, lock-up on contact with a DETERMINISTIC shed clock `BASE_SHED_SEC × (blockPower / rushPower)^1.5` (0.5..9 s), slow
  pocket push while locked, pressure from the nearest free rusher's distance, sack on reach.
- **Must add** real protection schemes and blitz pickup (who is unblocked when the count is wrong), rush lanes and
  contain, power / finesse moves vs anchor / mirror with seeded timing, stunts, double teams, QB hits after the release,
  an unblocked edge rusher arriving on time (integrity rule 6).

### 7.3 `qbBrain.js`

- **Engine calls** `init(world)`, `update(world)` (step 3, last offense brain).
- **Owns** the QB and `world.qb`: `idx, readIdx, lookX, lookY (PUBLIC, recorded by perception), visionHalfAngle,
  dropDone, windup (> 0 = committed), pressure (linePlay), pocketTime, targetIdx (PRIVATE), scramble, lastEval`; stub
  scratch `setX, setY, readTarget, committed, thrown`. Set `world.qb.readId` (string) if the read is not
  `progression[readIdx].targetId`; the recorder prefers it.
- **Reads** `play.offense.qb`, `play.situation`, `world.firstDownX`, own `d.readTime, releaseTime, pocketSense,
  anticipationLead`, `qbEval.*`, `linePlay.pressureOn`.
- **Writes** QB intent / state (`qb_drop`, `qb_set`, `qb_windup`, `qb_scramble`), `player.brain.lookAt`,
  `stats.readSequence / estCompletionProb / estInterceptionProb / scrambled`; calls `ball.throwBall(world, spec)`.
- **Events** see §6; every one with its numbers. `throw_release` / `throwaway` come from `ball.throwBall`.
- **Exports** `STUB_THROW_SEC, STUB_THROWAWAY_SEC, STUB_OPEN_WINDOW, STUB_ALERT_WINDOW, DROP_DEPTH` (drop depth by
  `dropType`).
- **Stub does** drop to `DROP_DEPTH[dropType]`, eyes on the first non-alert read, at 2.5 s one `qbEval` look at the whole
  progression in order (first receiver with a clean lane and window ≥ 0.45, else the most open), `d.releaseTime` windup,
  throw; with no eligible receiver a throwaway at 4 s.
- **Must add** everything in the stub's header: pre-snap read from defender positions, progression modes, per-read time,
  hot / anticipation / checkdown, pocket movement, scramble, throwaway rules, throw-type choice.

### 7.4 `qbEval.js`

- **Called by** `qbBrain` (not the engine) and by analysis. `init(world)`.
- `evaluateTarget(world, receiverIdx, out?)` → `{ receiverIdx, aimX, aimY, dist, flightTime, separation,
  nearestDefenderIdx, arrivalMargin, laneBlocked, laneDefenderIdx, laneClearance, windowScore, completionProb,
  interceptionProb, throwType }`. Pure: no events, no draws, writes only `out`.
- `evaluateAll(world)` → writes `metrics.laneBlocked[idx]`, `metrics.windowScore[idx]` for every eligible receiver.
- `laneObstruction(world, fx, fy, tx, ty, out?)` → `{ blocked, defenderIdx, clearance, t }` — the lane test analysis
  and overlays reuse.
- `leadPoint(world, receiverIdx, speed, extraDelay, out?)` → `{ x, y, t, dist }`.
- Constants `EVAL_EVERY_TICKS, LANE_HALF_WIDTH, DEFENDER_CLOSE_SPEED, DEFENDER_REACT_SEC, OPEN_WINDOW_YD, MAX_LEAD_DIST,
  MAX_LEAD_SEC, FIELD_MARGIN`.
- **Reads** other players only through `perception.observe(world, world.qb.idx, ...)`.
- **Stub does** perceived-velocity lead, nearest-defender separation, a 2D lane corridor, a window from generic defender
  closing speed, heuristic probabilities.
- **Must add** the vision cone, trajectory height vs reach × `P.tipReachScale`, closing velocity and leverage, sticks,
  anticipation from `routeRunner.expectedPosition`, a completion model from `catch.catchProbability` and
  `d.accuracySigmaAt`, `P.qbRiskScale`. Integrity rule 4 lives here.

### 7.5 `coverageBrain.js`

- **Engine calls** `init(world)`, `update(world)` (step 4, after the rushers).
- **Owns** every defender who is not an active rusher, in `live` / `ball_in_air` (returns at once in `after_catch` /
  `return`); sets `player.brain.lookAt` (drives `perception.canSee`).
- **Reads** assignments (`zone` — use `zones.zoneContains / zoneBounds`, the landmark is not the zone centre; `man`,
  `match` via `matchRules.resolve`, `spy`, `double`, `blitz` with `sim` plays `dropTo`), own `d.zoneSkill, manSkill,
  pressSkill, ballSkill, recoveryBurst, routeRecogTime, falseStepProb`, `player.variance.recognition`,
  `P.zoneBreakAggression`; the QB's eyes and the ball only via `perception.ballObservation`.
- **Writes** intents / states (`zone`, `man`, `trail`, `spy`, `break_on_ball`), `intent.accelMul` when breaking,
  `metrics.separation / nearestDefenderIdx` (ground truth, telemetry only).
- **Events** `recognition`, `false_step`, `break_on_ball`, `handoff_pass_off`, `blown_assignment`.
- **Exports for others** `isCoverageDefender(player)`, `coverageTargetIdx(world, player) -> idx | -1`,
  `trueSeparation(world, receiverIdx, out?) -> { dist, idx }` (telemetry), constants `BREAK_RANGE, MAN_TRAIL_DEPTH`.
- **Stub does** zone = drop to the landmark and stand; man = shadow the perceived position a yard over the top; match =
  whatever `matchRules.resolve` says (the stub says "base zone"); everyone within 18 yd of the landing point breaks on a
  thrown ball once he has perceived the release.
- **Must add** technique (backpedal, hip turn, break), zone defenders relating to threats and reading the QB,
  press, leverage, recognition delay, false steps, doubles, spies, sim pressures. Integrity rules 5 and 8.

### 7.6 `matchRules.js`

- **Called by** `coverageBrain`. `init(world)`.
- `resolve(world, defIdx, out?)` → `{ mode: 'zone'|'man'|'carry'|'rob'|'wall'|'sink', x, y, targetIdx, trigger,
  converted }`.
- `classifyRelease(world, defIdx, recvIdx, spec?)` → `'vertical' | 'under' | 'out' | 'cross' | 'absent' | 'undeclared'`
  (perception-based; `spec` may be a `coverages.matchRuleSpec(assignment)` result for its `carryDepth / underDepth`).
- Constants `DEFAULT_CARRY_DEPTH`, `DEFAULT_UNDER_DEPTH`.
- Rule tables come from `defense/coverages.js`: `matchRuleSpec(assignment)` → `{ rule, key, technique, baseZone,
  carryDepth, underDepth, carryTo, commDelay, triggers: [{ when (MATCH_WHEN), key, then (MATCH_THEN), ... }], passOff }`.
  `MATCH_WHEN` = vertical / under / out / cross / absent — the same vocabulary `classifyRelease` returns (plus
  `undeclared`). Find "#2 strong" etc. from `defense/numbering.analyseOffense(play.offense.players, ...)` (alignment only).
- **Writes** `player.brain.match`; on a conversion REPLACES `player.assignment` with a new object.
- **Events** `recognition`, `handoff_pass_off`, `blown_assignment` (seeded, `d.commErrorProb`, logged `prob` / `roll`).
- **Stub does** real release classification, but `resolve` never converts (always the base zone landmark).

### 7.7 `ball.js`

- **Engine calls** `init(world)`, `snapBall(world)` (snap tick), `update(world)` (step 7). **qbBrain calls**
  `throwBall(world, spec)`.
- `throwBall(world, { targetIdx, aimX, aimY, aimZ?, type?, speedFrac?, throwaway? })` → `world.ball.throw` or `null`.
  `ball.throw = { tick, fromX, fromY, fromZ, aimX, aimY, aimZ (ACTUAL arrival point incl. error), type, targetIdx, eta,
  tipped, passerIdx, intendedX, intendedY, speed, angle, inRange, tried: [idx] }`.
- **Owns** `world.ball` positions / velocities and the state machine
  `dead_presnap → snap → held → air → held | loose` (`dead` is the engine's).
- **Reads** `P.gravity, airDrag, windEffect`, `play.situation.weather`, `world.qb.pressure`, the passer's `d.throwVelMax,
  accuracySigmaAt, pressurePenalty, heightIn`, `player.variance.qbAccuracy`.
- **Writes** `world.ball`, the throw stats (§5), 3 Gaussian `world.rng` draws (6 uniforms) per throw.
- **Events** `throw_release` (`data: { type, speed, angleDeg, dist, eta, aimX, aimY, errX, errY, sigma, pressure,
  inRange }`), `throwaway`, `incomplete` + `endPlay(world, 'incomplete')`, `tip`.
- **Exports for others**
  - `estimateFlightTime(P, dist, speed) -> s` (closed form, for QB evaluation loops).
  - `solveLaunch(P, dist, z0, aimZ, speed, out?) -> { ok, angle, time }`.
  - `predictLanding(obs, P, catchZ, out?) -> { x, y, t }` — receivers and defenders feed it a
    `perception.ballObservation`.
  - `stepFlight(state, P, windX, windY, dt)`, `throwSpeed(d, type)`, `releaseHeight(player)`, `THROW_TYPES`,
    `SNAP_SPEED, CARRY_HEIGHT, MAX_LAUNCH_ANGLE`.
- **Stub does** an 18 yd/s snap, carry at 1.1 yd, drag + gravity + wind flight, aim error only, lowest-arc launch for
  every type (types differ by speed and arrival height), falls back to full power when out of range, a ball that hits
  the ground is dead.
- **Must add** trajectory shapes per type, velocity error, wind compensation, tips (`P.tipReachScale`), a live loose ball.

### 7.8 `catch.js`

- **Called by** `ball.update` every tick the ball is in the air. `init(world)`; `resolve(world) -> boolean` (true when
  it took the ball out of the air).
- **Reads** ball and players' true positions, `d.catchRadius, jumpReach, standingReach, hands, trafficCatch,
  contestedCatch, ballSkill`, `P.catchDifficulty`, `player.eligible`.
- **Writes** `world.ball.state / carrier`, `ball.throw.tried`, the catcher's state (`carrier`), catch stats (§5), one
  `world.rng` draw per attempt.
- **Events** `catch`, `drop`, `interception`, `pbu`, `incomplete` (caught out of bounds); `data: { offset, height,
  relSpeed, contest, nearestOpponent, prob, roll, x, y }`. Failures call `endPlay(world, 'incomplete')`.
- **Exports for others** `catchProbability(world, playerIdx, bx, by, bz, bvx, bvy, bvz, out?) -> prob` (pure; qbEval),
  `canReach(player, bx, by, bz)`, `MIN_FLIGHT_TICKS, JUMP_PREP_TICKS, CONTEST_RADIUS`.
- **Stub does** nearest player in reach attempts at the closest approach, once per throw; a miss ends the play.
- **Must add** simultaneous contests, live tips, hand position, sideline body control, rain, hits at the catch point.

### 7.9 `carrier.js`

- **Engine calls** `init(world)`, `update(world)` (step 3, only `after_catch` / `return`).
- **Owns** the carrier's intent / state (`carrier`). Tackles are `pursuit`'s, sidelines and goal lines the engine's.
- **Exports** `carrierGoalDir(player) -> +1 | -1`, `AVOID_RANGE, LOOK_AHEAD`.
- **Stub does** run at the goal line, drifting away from the nearest perceived pursuer ahead.
- **Must add** lane selection against pursuit angles, cutbacks, moves, sideline / sticks awareness. Use
  `d.cutSpeedRetention(angle)` / `kinematics.maxCornerSpeed(player, angle)` WITHOUT a depth class.

### 7.10 `pursuit.js`

- **Engine calls** `init(world)`, `update(world)` (step 4, last), `resolveTackles(world)` (step 8).
- **Owns** every free player of the team without the ball (after an interception that is the whole offense).
- **Reads** the carrier via `perception.observe` (update) and directly (tackles), `d.maxSpeed, pursuitAngleSkill,
  tackleRange, tackleSkill, openFieldTackle, hitPower, mass`, the carrier's `d.breakTackle, elusiveness`,
  `P.tackleDifficulty`.
- **Writes** pursuers' intent / state (`pursue`); the carrier's state `down`; `stats.tacklerIdx`.
- **Events** `tackle` (`data: { dist, closingSpeed, x, y }`) + `endPlay(world, 'tackle', { x, y, byIdx })`;
  `broken_tackle`, `missed_tackle`.
- **Exports** `carrierIdx(world) -> idx | -1`, `pursuitPoint(world, pursuerIdx, targetIdx, out?) -> { x, y, t, ok }`,
  `PURSUIT_SPEED_FRAC`.
- **Stub does** intercept courses for everyone; the first opponent within `d.tackleRange` makes the tackle (no misses).
- **Must add** angle quality from `d.pursuitAngleSkill`, leverage, tackle probability from geometry and attributes with
  one logged draw, broken / missed tackles with physical consequences.

## 8. Recording (for the UI and analysis teams)

`runPlay(play, { seed, record })` → `{ world, result, events, recording }`. `record: true` full, `'light'` no frames,
`false` no recording (`runPlayLight(play, seed)`).

```js
Recording = { meta: { version, mode, seed, ticks, snapTick, dt, playerIds, losX, ballY, firstDownX, stride: 7, fields,
                      states: [...names], ballStates: [...names], receiverIdx, playId, playName },
              frames, events, result, statics: { players, routes: { id: { name, role, points: [{x, y}] } },
                                                 assignments: { defId: Assignment }, motions } }
Frame = { t, tick, phase,
          p: [x, y, vx, vy, heading, stateCode, engagedWith] × 22 (flat),
          ball: [x, y, z, ballStateCode, carrierIdx],
          qb: { readId, lookX, lookY, cone, pressure, pocketTime },
          asg?: { playerId: Assignment },          // only on ticks where an assignment object was replaced
          m: { sep, nd, lane, win (per meta.receiverIdx), rush (per defender), qp } }
```

Helpers (`recording.js`): `frameAt(rec, tick)`, `interpolateFrame(rec, tFloat, out)` (smooth playback at any speed),
`playerAt(rec, frame, idx, out)`, `stateName`, `ballStateName`, `assignmentsAt(rec, tick)`, `eventsUpTo(rec, tick)`,
`tickAtTime(rec, seconds)`, `frameCount`, `serialize`, `deserialize`. They only read the recording; replay never calls
`step`.

## 9. Testing a replacement

- `node --test "tests/sim/*.test.js"` (the directory form does not work on Node 22).
- `tests/sim/engine.test.js` pins the cross-module guarantees: termination, byte-identical determinism (including two
  interleaved worlds), NaN-free state every tick across nine matchups, phase order, event types, result arithmetic,
  frozen play, ≥ 40 plays/s. A few of its tests describe BASELINE behaviour (for example "a blitz gets home against a
  quarterback who holds the ball 2.5 s", the throw-at-2.5-s timeline, `classifyRelease`); when your real module
  legitimately changes that behaviour, update the assertion in the same change and say so in `DECISIONS.md`.
- Add your own `tests/sim/<module>.test.js`. Build worlds with `engine.createWorld(defaultPlay(...), { seed })` or the
  hand-built helpers in `tests/sim/helpers.js`.

## Phase-2 integration notes

Contract changes and clarifications made while integrating the subsystems (details and reasons in `DECISIONS.md`):

- **Memoisation is allowed, hidden state is not.** Three hot-path memos exist; each is keyed on every input of the pure
  function it caches, so results are bit-identical to recomputing: `routeRunner` planning-simulation trajectory cache
  (per runner; key = world, tick, waypoints, derived-number object and all start values), `perception.velocityNoise`
  (per observer/target/axis; key = seed, noise bucket), `kinematics.driveOf` (key = accel). Do not add caches that are
  not fully keyed.
- **`attributes.derive`, `attributes.makeAttrs`, `params.resolveParams`** return structurally identical objects as
  before, rebuilt with `Object.fromEntries` so the JS engine gives them a fast property layout (they are read millions
  of times per batch). `player.d` convenience closures now close over the returned object.
- **`ball.throwBall`** consumes three Gaussian draws (six uniforms) per throw, not four uniforms.
- **Line play** (`linePlay.updateBlockers`): a zone blocker may now take a rusher who has declared up to `SLIDE_BACK_YD`
  behind the slide (at a cost), and after the greedy matching one sorting-out round lets a pass-protecting back trade
  his man to a free lineman who fits him (`SWAP_FIT_MAX`) so the back can take an otherwise unblocked rusher.
- **Pursuit** (`pursuit.solve`): the carrier's expected course bends toward the goal line up to `BEND_FWD` = 0.85 of
  his speed (was 0.45, additive). Pursuers no longer extrapolate a crossing receiver to the far sideline.
- **Catch** (`catch.js`): when the defender's hands get there first, the receiver's chance to still win the ball is
  `pRecv x level x (WREST_BASE + WREST_SKILL x contestedCatch)` (was a flat 0.6).
- **QB evaluation** (`qbEval`): interception share of a defender at the catch point is quadratic in his arrival
  ("there" squared): a defender a step and a half off the ball at arrival is a breakup threat, not a pick threat.
- **Throwaway** (`qbBrain.release`): a driven ball 3.2 yd high aimed 6 yd out of bounds (was a floated touch pass that
  could be tipped or intercepted near the sideline).
- **Not recorded per frame:** `metrics.rusherTime` / `metrics.rusherFree` exist on `world.metrics` but are not in
  `recording.METRIC_FIELDS`. `linePlay.reachOf` is exported but `ball.js` / `catch.js` do not call it.
- **Tools:** `node scripts/trace.mjs [--coverage id] [--concept id] [--formation id] [--seed n] [--ascii] [--defense]
  [--routes] [--all-events] [--at 1.5,2.5] [--quiet]` prints the decision / event log and field snapshots of one play;
  `node scripts/batch.mjs [--n 200] [--seed 1000] [--coverages a,b] [--json]` prints the coverage comparison matrix and
  plays per second, and exits 1 if a row is degenerate.
