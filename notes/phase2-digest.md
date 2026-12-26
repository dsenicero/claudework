## routeRunner
Route runner finished: `src/sim/routeRunner.js` was already largely written by the interrupted engineer; I reviewed it end to end, fixed three behaviours, and added the missing tests. All 57 tests in `tests/routes/*.test.js` pass.

**What I changed in `src/sim/routeRunner.js`:**
- **Press release:** the jam now costs meaningful time. Against a corner standing 1 yd off, the time to 8 yd rises by 0.22 s (weak press) to 0.70 s (poor release vs elite press); before, press skill moved it by only about 0.1 s. A jam can now only start within 3.5 yd of the snap spot, and never against a defender who is engaged with a blocker or charging upfield.
- **Snap-on-motion:** the motion man used to overshoot his spot and double back before the snap (about 1.4 yd off at the snap). He now paces himself to the snap count and runs through the spot: jet is 0.04 yd off at the snap, orbit 0.16 yd.
- **Shift motion:** the motion man now returns to state `stance` once he is set, instead of staying in `motion`.

**Tests added:**
- `tests/routes/behaviour.test.js` (28 tests): press release, check-and-release (minimum check time, free-rusher threat, `brain.lp.duty` veto, role `block` never runs), option routes (leverage, sit vs zone, delayed perception, seeded wrong reads, the QB's own expectation), after-end behaviours, scramble drill, ball in the air, blocking after a catch.
- `tests/routes/realplay.test.js` (10 tests): the default play and every concept against three coverages through `createWorld`/`step`, rule 1 and rule 7 on the real play, determinism, projection accuracy, shift and jet motion, and static no-omniscience / randomness checks.
- The existing `cuts.test.js` and `timing.test.js` (19 tests) still pass unchanged.

I also wrote `notes/routes.md` (hand-off protocol, extra exports, open points) and appended a route-runner section to `DECISIONS.md`. Nothing was committed.

Three tests in `tests/integrity` (two for rule 4, one for rule 6) fail in the shared tree. On a scratch copy the rule 6 test and one rule 4 test also failed with the checkpoint version of `routeRunner.js`, so they are not caused by this work; the other rule 4 failure appeared only in the combined run and I did not reproduce or attribute it. Those files are being edited by other engineers.
API: Engine hooks: init(world), update(world).
Contract exports: isReleased(player), routeWaypoints(world, idx), routeProgress(world, idx, out?) -> { leg, legs, released, done, phase, alt, decided, distToNext, frac }, expectedPosition(world, idx, seconds, out?), WAYPOINT_RADIUS, TRACK_BALL_RANGE.
Planning helpers (offense-private; the defense must never call them): projectRoutePosition(world, receiverIdx, secondsAhead, out, altIdx?) -> { x, y, done, leg, speed }; timeToBreak(world, idx) -> seconds or Infinity; nextBreakInfo(world, idx, out?) -> { leg, x, y, angle, cut, depth, depthClass, dist, eta, speedAtBreak, outX, outY } or null; expectedRouteDuration(player, route, losX?, detail?) -> seconds (detail = { total, toFirstBreak }); routeBreaks(world, idx) -> brain.rr.breaks.
Option routes: readOption(world, observerIdx, receiverIdx, out, extraDelayTicks); expectedOption(world, receiverIdx, out) -> { alt, seen, kind, defIdx, lever, cushion, man, ambiguous } (the QB's own read until he has seen the break); optionChoice(world, idx) -> chosen alternative or -1.
Check-release: protectionThreat(world, idx) -> defender idx or -1. The release is vetoed by player.brain.lp.duty === true, which linePlay sets.
Events: route_break { leg, angle, angleDeg, speedIn, speedOut, cut, depth, depthClass, retention, plant, startTick }; option decision = 'recognition' event with data.kind 'option_route'.
All tunables are exported constants, including the new PRESS_ZONE and PRESS_RUSH_SPEED.
Open issues: Jet or orbit motion with an unchanged route: route points stay relative to the snap spot, so a jet man snapped inside the tackle box who runs a shallow cross is sent through his own line and gets held up by collisions (seen on the default play with jet on H). The concept should give a motion man a route that suits where he is snapped; this belongs to the offense library. | `return` motion: world.js computes the snap tick from path length / MOTION_SPEED, which is too short for a path that reverses. The motion man is still about 1.7 yd from his snap spot at the snap and starts his route from there. Owner: world.js. | Receivers have no traffic avoidance beyond the press release; picks and rubs are whatever kinematics collisions produce. | Three tests in tests/integrity fail in the shared tree (two for rule 4 throwing lane, one for rule 6 unblocked edge). The rule 6 test and one rule 4 test also failed on a scratch copy with the checkpoint routeRunner.js; the other rule 4 failure showed only in the combined run and was not reproduced or attributed. Owners are the QB and line-play engineers, whose files are mid-edit. | The option-route decision is logged as a 'recognition' event with data.kind 'option_route', because the contract has no dedicated event type. The integrator may want to add one.

## coverage
Coverage is finished: `coverageBrain.js` and `matchRules.js` are complete and the coverage suite passes 60/60 (`node --test "tests/coverage/*.test.js"`). `tests/sim` (110/110) and `tests/integration` (30/30) also pass on their last runs. `tests/integrity` was last run before my final small match-rule change and stood at 81 pass / 4 fail, all four in rule 11 (see open issues). Nothing is committed.

**What was added this session**
- **Three new test files**: `match.test.js` (17 tests), `ball.test.js` (8) and `integrity.test.js` (8). With the existing man (12) and zone (15) files, every behaviour the task listed has a test, on both synthetic worlds and real plays via `createWorld`/`step`.
- **Rule 8 (no omniscience)**: defenders stay byte-identical when route objects are swapped for different future waypoints, until something observable differs plus reaction time. Spies on routes, receiver brains, the QB's target, the throw's aim point and ground-truth telemetry show the coverage code never reads them.
- **Man coverage**: the rounded cuts real routes make were never detected, so route recognition did not apply on real plays. They are detected now, and a defender already running with his man pays a speed turn before driving. This makes man coverage later on breaks than before: about 0.7 s on a 12-yard dig for a solid off corner.
- **Zone coverage**: zone skill now works as anticipation (earlier pickup of routes entering the zone, leading a crosser, tighter squeeze). The QB-eye lean no longer drags an underneath defender against the route he is walling.
- **Match rules**:
  - Release reads use the defender's believed current position; this fixed the `tests/sim` `classifyRelease` assertion.
  - A sinking quarters corner re-locks #1 if he turns back upfield, and takes #2 only near his own landmark.
  - The solo safety keeps his quarter and poaches #3.
  - A pass-off to a defender who already has that receiver is logged without an error draw.

**Decision for you**
- The underneath-zone change cut yards after catch on the stock shallow cross versus Cover 3 from about 7 (with frequent 25-yard runs) to about 1–2, and completions in that lab from 36/40 to 29/40. I kept it because the old numbers looked unrealistic, but it is a large balance shift toward the defence; the single line responsible is the lean clamp in `playZone`.

Simplifications are documented in a new "Coverage" section appended to `DECISIONS.md`.
API: src/sim/coverageBrain.js: BREAK_RANGE, MAN_TRAIL_DEPTH, TRAIL_UNDER, LEVERAGE_YD, MAN_RECOG_FRAC, CUT_ANGLE_DEG, ZONE_READ_FRAC, SIM_SHOW_SEC, HANDS_CUE_SEC, FEEL_BASE, FEEL_PER_AWR, ZONE_BLOWN_SEC, isCoverageDefender, coverageTargetIdx(world, player), trueSeparation, init(world), update(world), currentResponsibility(world, defIdx) -> {kind, receiverIdx|zone, since}, threatsInZone(world, defIdx), describeDefender(world, defIdx).
src/sim/matchRules.js: DEFAULT_CARRY_DEPTH, DEFAULT_UNDER_DEPTH, MATCH_RECOG_FRAC, BLOWN_CALL_SEC, WALL_RELEASE_YD, WHEEL_INSIDE_YD (new), BANJO_WINDOW_SEC, POACH_DEPTH_FRAC (new), matchRecognitionTicks(player), receiverNumbers(world), init(world), setBlind, isBlindTo, markPassed, hasPassed, classifyRelease(world, defIdx, recvIdx, spec?) -> 'vertical'|'under'|'out'|'cross'|'absent'|'undeclared', resolve(world, defIdx, out?) -> {mode: 'zone'|'man'|'carry'|'rob'|'wall'|'sink', x, y, targetIdx, trigger, converted, role}, matchState(world, defIdx), describeMatch(world, defIdx).
Open issues: tests/integrity rule 11 has 4 failing cases (81 pass / 4 fail on its last run, which predates my final small match-rule change). `ctc` (catch.js) and `ant` (qbBrain) failed before my changes and are outside my files. | Rule 11 `pur` passed in the first run today and fails now (1.2 -> 2.5 yd, wrong direction); `tak` failed before and still does. Both use the `catchAndRun` lab, where YAC is now only 1-2 yd, so one long run decides the mean. `pur` also failed with my lean clamp switched off, so it is fragile rather than tied to that one line; the lab probably needs a scenario with more open field. | Rule 11 `mcv` and `rrc` now pass but narrowly (about 0.055 s against a 0.04 threshold and 0.06-0.09 s against 0.05); they may flip if routeRunner or kinematics change. | An out that breaks at the top of a short vertical stem (about 4 yd) is first read as vertical by the quarters apex and Cover-3 seam-curl-flat defender, who then recovers about 5 yd late. Documented as intended; raise their carry depth in `matchRuleSpec` (src/defense, not my file) if it proves too exploitable. | In the banjo scenario a sinking corner can log a zone hand-off of the receiver a moment before re-locking him man-to-man. The coverage outcome is correct; only the event log reads oddly. | Real-play finding from the rule 8 tests: the quarterback's eyes and drop differ from about tick 27 when only future waypoints differ, because he knows the routes. Zone defenders legitimately react to that one reaction time later, so the real-play test asserts against anything observable rather than receiver bodies alone. | Hot-path allocation freedom was checked by reading the code I added, not by profiling. All 15 coverages run a real play in about 600 ms total.

## linePlay
src/sim/linePlay.js is finished (stub header gone) and all 54 tests in tests/line pass; the integration suite (30/30) and the line-play integrity rows (rule 6, rule 7, and the pbk/anc/ftw/bwr/bsh/pmv/fmv/str rows of rule 11) also pass.

The previous engineer had left a largely complete implementation but no tests. I kept its contest model and calibration, wrote the three test files, and fixed what the tests and the integrity suite exposed:

- **Blitz pickup by backs:** the back used to run up the line and miss a fast blitzer by half a yard most of the time. He now sets on the rusher-to-quarterback line 2.6 yd in front of the quarterback.
- **Blocking awareness (bwr) had no effect:** it now sets recognition time for rushers not counted pre-snap and for coming off a double team. A blocker caught before he is set concedes a head start and part of his block; one who turns at the last instant to a rusher at speed is run by (`rush_win` with `how: 'unseen'`). In the integrity suite's six-man blitz, time to pressure goes from 2.04 s at bwr 40 to 2.73 s at bwr 95.
- **Blitzers stuck behind piles:** a loose rusher now steers around locked-up bodies and knifes through a gap between occupied blockers. Before this, an A-gap blitzer could stand behind two engaged pairs for seconds.
- **Counter moves never fired:** a stalled rusher now switches move, keeps 70% of his progress and gets a short change-up edge.
- **Sack range slider:** at low values the quarterback was untouchable because bodies cannot overlap; reach is now floored at body contact.
- **After the throw:** a rusher within 5 yd keeps coming for 0.4 s (late hits); the rest chase the ball. This is what fixed integrity rule 6.
- **Pressure telemetry:** no more tick-to-tick flicker of the free-rusher flag, and edge rushers are reported as left/right rather than "front".

Measured in the pocket lab (quarterback holds the ball, 40 seeds):

| Matchup | Mean time to pressure |
|---|---|
| Default four-man rush vs five linemen | 2.9 s |
| Elite line vs weak rush | none inside 5 s |
| Weak line vs elite rush | 1.35 s, sack rate 100% |
| Unblocked edge | about 1.1 s; contact at 1.5–2.3 s on every seed |

Decisions are appended to /home/user/claudework/DECISIONS.md and usage notes are in /home/user/claudework/notes/line.md. Nothing was committed.
API: Engine hooks: init(world), updateBlockers(world), updateRushers(world), resolveEngagements(world).
Protocol: isBlocker(player), hasBlockingDuty(world, idx), isActiveRusher(world, player), isBlocking(player).
Pressure and pocket: pressureOn(world), getPressure(world), pocketInfo(world, out) -> { pressure, integrity, side 'front'|'left'|'right'|'none', kind 'interior'|'edge'|'none', dirX, dirY, front, left, right, depth, widthL, widthR, freeCount, nearestFreeIdx, nearestFreeDist, minTimeToQb, topIdx, rushers, blockers }, timeToQb(world, rusherIdx), nearestFreeRusher(world, out) -> { idx, dist }, qbHitTick(world).
Other: reachOf(world, idx) (defender hand height for batted balls), protectionAssignments(world) -> [{ blockerIdx, blockerId, kind 'man'|'zone'|'back', strict, manId, targetId, helpId, engagedId, gapY, inProtection }].
Constants: PASS_SET_DEPTH, PICKUP_RANGE, BACK_PICKUP_RANGE, MIRROR_OFFSET, ENGAGE_GAP, DISENGAGE_DIST, BASE_SHED_SEC, BEATEN_TICKS, PRESSURE_EVENT_LEVEL, PRESSURE_NEAR, PRESSURE_FAR, PRESSURE_TIME_NEAR, PRESSURE_TIME_FAR, POCKET_BROKEN_INTEGRITY, POCKET_BROKEN_PRESSURE, BLOCK_WIN_SEC, COUNTER_SEC, COUNTER_KEEP, COUNTER_STALL, COUNTER_ALT, COUNTER_SURPRISE, COUNTER_TAU, QB_HIT_WINDOW_TICKS, MISSED_SACK_TICKS. COUNTER_EDGE was removed (replaced by COUNTER_ALT).
World state written: world.line (scheme, pocket, hitTick), world.qb.pressure, metrics.rusherDist / rusherTime / rusherFree / qbPressure, stats.pressureTick / pocketEndTick / pressured / sacked / qbHit / tacklerIdx, player.brain.lp, player.engagedWith.
Events: pressure, rush_win (data.how 'shed'|'edge'|'leverage'|'unseen'), block_win, qb_hit, sack (then endPlay 'sack'), missed_tackle with data.sack === true for a missed sack.
Open issues: metrics.rusherTime and metrics.rusherFree are created by linePlay.init but are not in recording.METRIC_FIELDS, so they are not recorded per frame; the engine owner needs to add them if the UI wants them. | reachOf(world, idx) is exported for batted balls at the line, but ball.js and catch.js do not call it yet. | qbBrain reads only pressureOn(world); pocketInfo's direction, edge/interior kind and time-to-QB are available but unused, so blind-side perception is not applied yet. | Default-attribute protection against Cover 0 looks is flagged for pressure early (about 2.2 s mean in the lab, sacks about 3.2-3.7 s) because the default back and right guard have middling awareness; this is intended but is a tuning choice the owner may want to revisit (RECOG_SPAN, SET_SEC, UNSET_HEADSTART in linePlay.js). | Half slide away from a two-man overload leaves a free rusher on every seed (e.g. zone_blitz vs half_slide_l: sack at about 1.9 s); line play has no hot-read fix, that is the quarterback's job. | fronts.js emits no stunt data; assignment.stunt = { lane, delay } is honoured and tested but never produced by the defense library. | Two rushers on one blocker are handled by a gap-split shove, not a joint contest; pairs still locked when the play ends on the same tick keep engagedWith on the dead ball. | Failures outside my area seen while running neighbouring suites: tests/sim/engine.test.js 'matchRules.classifyRelease' and integrity rule 11 rows ctc, ant, mcv, zcv, rrc, tak, oft. | The scratchpad directory is shared between the concurrent engineers and somebody's cleanup deleted my probe scripts mid-run; nothing in the repo was affected.

## qb
Quarterback work is finished: `tests/qb` now exists with 25 tests, all passing, and `qbBrain.js` / `qbEval.js` were adjusted along the way. Two things do not pass outside my suite: one `tests/sim` test (matchRules, not my module) and the rule-11 `ant (QB)` integrity case, which is a quarterback behaviour I left unfixed (details in open issues).

**Checks run (final state)**
- `node --test "tests/qb/*.test.js"`: 25 pass, 0 fail (run twice).
- `node --test "tests/sim/*.test.js"`: 109 pass, 1 fail (`matchRules.classifyRelease reads releases from perceived motion`).
- `node --test "tests/integration/*.test.js"`: 30 pass, 0 fail.
- `node --test "tests/integrity/rule04*.test.js"`: 2 pass, 0 fail (control 93% thrown to Y; with the linebacker in the lane 3%; lane event logged 85% vs 0%).
- `node --test "tests/integrity/*.test.js"`, run once before the final edits: 78 pass, 7 fail, all rule 11. Six concern other modules (ctc, mcv, zcv, rrc, tak, oft); the seventh is `ant (QB)`.

**What the tests cover**
- **Lane:** a receiver with 5 yd of separation and MIKE in the throwing lane gets no throw; a `lane_blocked` event names MIKE and the QB moves to the next read. Remove MIKE, or shift him 6 yd, and he throws.
- **Progression and processing:** designed read order is honoured; read times scale with `pro` and with `qbProcessingScale`.
- **Sticks:** 3rd & 8 passes up the open 4-yd route for the one past the marker; 1st & 10 and 3rd & 3 take it.
- **Anticipation:** an ant-99 QB releases the dig before the break, ant 30 after it.
- **Pressure:** the ball comes out faster against the blitz, with hot throws that name the free rusher; pressure, platform and passer ratings widen the accuracy inputs.
- **Disguise:** a two-high show rotating to Cover 3 fools the pre-snap read and costs re-set time; an honest shell does not.
- **Wind-up:** the ball never leaves before the wind-up completes.
- **Decision log:** `presnap_read`, `read_start` and a terminal event appear, timestamped, on all 40 seeds.
- **No hidden information:** a source scan for `.assignment`, coverage ids and defensive modules, plus a check that scrambling defenders' hidden assignments without moving them changes neither `evaluateTarget` output nor the decision sequence.

**Behaviour changes this session**
- The pre-snap read is taken on the snap tick, so nothing is emitted before the snap.
- A second post-snap look at 1.0 s asks only whether the deep middle is occupied. Without it the cover2-shell-to-Cover-3 rotation was never detected, because the first look at 0.42 s is too early.
- A blocked lane decides a read when the throw is nearly on or the defender is settled in it (new `laneBlockerSpeed` field in the evaluation). Removing the extra first-read patience clause restored on-schedule throws against Cover 3.
- Earlier in the session: generic defender reaction and undercut model, a narrower rusher lane class, no throws to a pre-break stem outside the anticipation lead, and a lower accepted interception risk.

**Default play over 100 seeds, measured before the late-look change**

| Coverage | Complete | INT | Throwaway | Sack | Main target |
|---|---|---|---|---|---|
| cover3 | 78 | 1 | 7 | 2 | H 80 |
| cover1 | 70 | 4 | 0 | 0 | X 80 |
| cover2 | 68 | 3 | 13 | 5 | RB 66 |
| tampa2 | 65 | 0 | 14 | 5 | RB 66 |
| quarters_match | 58 | 7 | 13 | 3 | RB 51 |
| cover0_blitz | 22 | 8 | 15 | 11 | H 63 |

Other engineers are editing other modules concurrently, so these numbers drift between runs.

**Files I changed but did not create:** `src/sim/qbBrain.js`, `src/sim/qbEval.js`, and `DECISIONS.md` (appended a Quarterback section). `tests/qb/helpers.js` imports `src/defense/coverages.js` and `zones.js` read-only. Nothing was committed or pushed.
API: src/sim/qbEval.js: init, updateVision(world), evaluateTarget(world, receiverIdx, out, opts{windup,hurry,omniscient}), evaluateAllTargets(world, outArray, opts{omniscient}) (side-effect free), evaluateAll(world) (the brain's refresh; publishes world.metrics), laneObstruction(world, fromX, fromY, toX, toY, flight|null, out) (legacy 6-argument form with out in the flight position still accepted), leadPoint(world, idx, speed, delay, out), routeOutlook, windowThresholds(world, out), plus tuning constants (LANE_HALF_WIDTH, OPEN_WINDOW_YD, WINDUP_READ_FRAC, UNDERCUT_PATH_YD, HORIZON_RISK_YD_PER_SEC, MIN_ANTICIPATION_SEC, EVAL_EVERY_TICKS and others). New evaluation field this session: laneBlockerSpeed.
src/sim/qbBrain.js: init(world), update(world), describeDecision(event), decisionLog(events), QB_DECISION_EVENTS, plus constants (DROP_DEPTH, CLOCK_BASE_SEC, FIRST_READ_PATIENCE_SEC, LANE_DECISIVE_SEC, and new this session: LANE_SETTLED_SPEED, CONFIRM_LATE_SEC, CONFIRM_LATE_AHEAD_SEC, MOF_DEPTH_YD, MOF_HALF_WIDTH_YD). postsnap_confirm events now carry data.late.
tests/qb/helpers.js: stage, restage, runQb, standardPicture, laneSpot, quiet, withDefense, withOverrides, parkedZone, withBlockers, withProgression, withSituation, withAttrs, withQb, withParams, noVariance, seedList, readOrder, firstEvent, eventsOf, mean, TERMINAL_QB_EVENTS, and re-exports of createWorld/step/runPlay/defaultPlay/buildPlay.
Open issues: Rule 11 `ant (QB)` fails in `tests/integrity/rule11-attributes-matter.test.js`: commit time on the open curl is 2.601 s at ant 40 and 2.583 s at ant 95 (needs a 0.1 s drop). The QB rates a zone defender drifting toward the catch point from about 8 yd as a 13-17% interception risk before the break, so the anticipation window stays closed. Anticipation does work on the dig in `tests/qb`. Fixing it means loosening the defender-reach or horizon-risk model, which risks raising interceptions again; I did not attempt it. | Six other rule-11 cases failed in the one full integrity run (ctc, mcv, zcv, rrc, tak, oft), and `tests/sim` has one failure (`matchRules.classifyRelease`). None are in qbBrain/qbEval. | Against two-deep zones (cover2, tampa2, quarters_match) the default Dagger call goes to the RB on half to two thirds of plays, with 13-14% throwaways; the dig (Z) is almost never thrown. Quarters-match still shows about 7% interceptions, mostly the X comeback. | Against cover0_blitz: 8% interceptions and 22% completions over 100 seeds; hot throws to H are often contested. | The 1.0 s late look reads Tampa 2's middle runner as a rotation to single-high in about 75% of plays and charges the re-set delay. Recorded in DECISIONS.md. | In the anticipation lab (coverage parked away) Z dropped several balls logged at about 85% catch chance, and CB2 intercepted deflections on 3 of 10 seeds at ant 99. This looks like catch.js behaviour; I did not investigate. | The per-coverage outcome table was measured before the late post-snap look was added and was only partly re-measured afterwards (cover3, cover1, cover2, quarters_match at 60 seeds, similar proportions). | The statistical tests in `tests/qb/brain.test.js` (blitz vs clean pocket timing, disguise detection rate, anticipation release times) run through the full engine, so they can drift as other modules are tuned. Margins are generous but not guaranteed. | The scratchpad directory is shared and my earlier probe scripts were deleted by another process mid-session; nothing in the repo depends on them.

## ball/catch
Ball flight and the contested catch are finished: `src/sim/ball.js` and `src/sim/catch.js` meet the work order, and all 42 tests in `tests/ball/*.test.js` pass. The previous engineer's WIP was largely complete and sound, so I kept it and added the missing catch test suite, two tuning changes, three behaviour changes and the notes.

**What I changed**
- **Catch tests (new):** `tests/ball/catch.test.js` has 20 tests covering every catch-side item in the work order on synthetic worlds, plus real plays through `runPlayLight` and `createWorld`/`step`.
- **Clean-catch curve retuned:** an accurate uncontested ball is now caught about 97% of the time at cth 90 and about 81% at cth 40 (it was 92.5% at cth 90, below the >95% requirement).
- **Quick throws:** a receiver facing the passer now reads the throwing motion and is ready as the ball comes out. Before, hot routes and checkdowns under about 0.3 s of flight were mostly dropped.
- **Accuracy bucket:** the short/medium/deep rating is now chosen on (air distance + depth past the line) / 2, so a wide hitch is rated mostly on `sac`. This also turned the integrity suite's rule-11 `sac` check green.
- **Hit while throwing:** the penalty now scales with `tup` (x2.4 for an average passer, x1.7 at tup 99).
- **End-line wording:** a catch carried over the end line now says "end line" rather than "sideline".

**Range check:** at the current defaults a 99-thp passer carries 61.1 yd and a 50-thp passer 43.9 yd, so I left `src/core/params.js` untouched. The limit is now launch speed, not drag; the numbers and reasoning are in `notes/ball.md`.

**Catch-point behaviour measured on synthetic worlds**
- A defender's hands on the same ball roughly halves the completion rate, and ctc against bsk moves it by about 15 points either way.
- An undercutting safety with bsk 85 intercepts about 55% of the balls he reaches; the rest are breakups.
- A trailing defender with his back turned never intercepts, only breaks up late.
- A linebacker 10 yd deep in the lane stops every 20 yd bullet (tip or interception), while a lob or touch pass clears him.

Decisions and simplifications are appended to `DECISIONS.md`. Nothing was committed.

Files are in /home/user/claudework:
- src/sim/ball.js
- src/sim/catch.js
- tests/ball/catch.test.js
- tests/ball/throw.test.js
- notes/ball.md
- DECISIONS.md
API: ball.js: init, snapBall, update, throwBall(world, {targetIdx, aimX, aimY, aimZ?, type?, speedFrac?, clearance?{dist,height}, recvVx?, recvVy?, throwaway?, hit?}), solveThrow(fromX, fromY, fromZ, toX, toY, toZ, type, qbDerived, P, out, opts?), solveLaunch(P, dist, z0, aimZ, speed, out?), flightTime(dist, type, qb, P?), estimateFlightTime(P, dist, speed), maxRange(P, speed, z0, catchZ), predictLanding(obs, P, catchZ, out?), stepFlight, throwSpeed, releaseHeight, THROW_TYPES, SNAP_SPEED, CARRY_HEIGHT, MAX_LAUNCH_ANGLE, LOB_ANGLE, WIND_COUPLING and related constants.
catch.js: init, resolve(world) -> boolean, catchProbability(world, idx, bx, by, bz, bvx, bvy, bvz, out?) or (world, idx, {x,y,z,vx,vy,vz}, context?) (pure), catchRadius(player, timeAvailable?), reachTop(player, timeAvailable?), canReach(player, bx, by, bz), canPlayBall(world, idx, bx, by, bz, timeAvailable?, out?), classifyThrowMiss(geo, out), feetInBounds(player), interceptionPosFactor(player), MIN_FLIGHT_TICKS, JUMP_PREP_TICKS, CONTEST_RADIUS, TRAFFIC_RADIUS, PBU_RANGE, LOOK_BACK_HALF_ANGLE and related constants.
Open issues: throwBall consumes 6 uniform draws per throw (three Gaussians), not the 4 stated in docs/SUBSYSTEMS.md; documented in notes/ball.md. | A drop, breakup or tip no longer ends the play: the ball stays in the air with a deflected velocity until it lands or someone else catches it. The deflection is a deterministic function of the touch geometry (no extra draw). | Receivers have no brain.lookAt, so catch.js treats a receiver as looking back when the passer is within 130 degrees of his heading. If routeRunner sets lookAt at the break, catch.js already honours it. | tests/integrity/rule11-attributes-matter.test.js (another engineer's file, still in progress) fails for cth, cit, ctc and bsk with 'too few samples (1 at 40, 1 at 95)', which is that test's sampling, not a catch-model result. | The rule-11 tup check sees aim error fall 0.48 -> 0.29 yd against a 0.3 yd threshold. ball.js applies core's documented sigma x (1 + pressurePenalty x pressure); the size of the gap depends on the pressure level linePlay reports and on the throw distance. | The rule-11 dac check has too few deep throws at dac 40, because the quarterback rarely chooses the go route; that is a qbEval/qbBrain decision. | Outside my area, still failing when I last ran them: matchRules.classifyRelease in tests/sim, integrity rule 6a/b (unblocked end), and earlier in the session integrity rule 4 (throwing lane) and the 200-light-plays performance test. A profile showed no ball/catch function among the top 14 by self time; routeRunner, kinematics and perception lead. | Real-play interception and completion rates swung widely during the session as other modules changed (about 19% interceptions early, under 1% later); the catch point itself is calibrated only on synthetic worlds.

## yac/pursuit
Finished /home/user/claudework/src/sim/carrier.js and /home/user/claudework/src/sim/pursuit.js (no stub left, no commit made) with 73 passing tests in /home/user/claudework/tests/yac/. `node --test "tests/yac/*.test.js"`: 73 pass, 0 fail (pursuit 15, tackle 23, carrier 26, real plays 9). After-catch play is much tighter than the 60-yd shallow cross the gate saw, but YAC against soft zones is still generous.

What changed in this session:
- pursuit.js: removed a leftover `process.env` tuning hack (LOGIT_BASE is now the constant 2.05). Pursuers anticipate the carrier's acceleration, allow for their own start, and cut off instead of chasing a passed spot. A defender already playing that man converts after 35% of his reaction time. The tackle probability is soft-squashed into [0.04, 0.975] (0.996 with help). A made tackle is a momentum-weighted fall; a broken tackle sheds the tackler sideways. New: a dive after 0.3 s stuck a step behind, and a bonus for a hit within 0.8 s of the catch.
- carrier.js: a defender about to run into the carrier now counts as contact in every lane, and one who arrives during the turn is contact then. The carrier runs at 82% speed until the catch is secured (shorter with better hands) and slower while off balance. The QB slide no longer fires with the defender 8 yd away.
- Tests cover every required item. Two caveats: the INT-return check on real plays passes vacuously if no interception occurs in the seeds tried, and "forced out of bounds" in carrier.test.js is tested as momentum carrying him out — the pinned-by-defenders scene always ended in a tackle in bounds.
- Appended a section "After the catch: carrier.js / pursuit.js (tests/yac)" to /home/user/claudework/DECISIONS.md.

Measured (all-70 players unless noted):
- 1-on-1 open field: about 8% of attempts fail; tackler 40 to 99 goes 12% to 5%; carrier 40 to 99 goes 6% to 13.5%; elite runner vs poor tackler 21%, the reverse 4.5%.
- 250-lb carrier into a 185-lb DB falls about 0.5 yd forward; the reverse about 0.
- Default play, 100 seeds per coverage (these move as other modules change):

| Coverage | Median YAC (yd) | YAC over 20 yd | Catch-and-run TDs |
|---|---|---|---|
| cover 3 | 6.8 | 2 | 1 |
| cover 1 | 4.7 | 6 | 1 |
| cover 2 | 7.7 | 0 | 0 |
| tampa 2 | 12.4 | 4 | 0 |
| quarters | 12.7 | 8 | 1 |

Read-only check of `tests/sim/*.test.js`: 109 pass, 1 fail ("matchRules.classifyRelease reads releases from perceived motion"); matchRules.js belongs to another engineer and I did not touch it.
API: src/sim/pursuit.js: init(world), update(world), resolveTackles(world), carrierIdx(world), pursuitPoint, pursuitAngle(world, defIdx, out), projectedContact(world, out), tackleProbability(world, tacklerIdx, carrierIdx, out) (side-effect free); constants PURSUIT_SPEED_FRAC, UNSEEN_DELAY_SEC, KEYED_DELAY_FRAC, LEAD_BASE, LEAD_GAIN, LEAD_MAX, LAST_MIN_DEPTH, LAST_MAX_CUSHION, WRAP_FRAC, DIVE_FRAC, GANG_RADIUS, OPEN_FIELD_RADIUS, FALL_SEC, BALANCE_RECOVER_SEC, TACKLE_PROB_MIN, TACKLE_PROB_MAX, TACKLE_PROB_MAX_GANG.
src/sim/carrier.js: init(world), update(world), runWithBall(world, idx), chooseLane(world, idx, out) -> {ang, score, tc, threatIdx, gain, ob, move ''|'dive'|'juke'|'power', slide, threats}, carrierGoalDir(player); constants AVOID_RANGE, LOOK_AHEAD, GENERIC_PURSUIT_SPEED, LANE_FAN_DEG, MOVE_TIME, DIVE_DIST, SIDELINE_MARGIN, EYES_TURN_SEC, CONTACT_RADIUS, BRACE_SEC, TURN_CHASE_FRAC, SLIDE_TIME, SLIDE_DIST, SLIDE_NEAR, CATCH_SECURE_SEC, SECURE_SPEED_FRAC, STUMBLE_SPEED_FRAC.
tests/yac/helpers.js: rated, scene, miniStep, runScene, runStraight, eventsOf, allFinite.
Open issues: YAC against soft zones is still generous on the default play: medians about 12-13 yd vs tampa 2 and quarters, with 4-8 completions per 100 over 20 yd. Causes are defenders 6-9 yd off at the catch and equal-speed tail chases. | Tight trail coverage (defender 1.2 yd behind, no help) brings the receiver down at once in only about 60% of the synthetic runs; the misses go the distance in that scene. This is short of the 1-5 yd target for tight coverage. | The all-attempt failure rate on real plays is about 15-20%, the top of the 10-20% band, because last-ditch dives fail often. The last full count was taken before the final carrier-lane tuning. | qbBrain runs its own scramble and slide and does not call carrier.runWithBall, so the carrier-side QB lane and slide logic is exercised only by synthetic tests. | The interception-return test on real plays asserts nothing if no interception occurs in the seeds tried; return behaviour is otherwise covered by synthetic tests only. | "Forced out of bounds" is tested only as momentum carrying the carrier out; a carrier pinned on the boundary by defenders was tackled in bounds in every run of that scene. | No fumbles, no separate forward-progress spot, and no downfield blocking by the offense after a completion (stalk blocks exist only for an interception returner's team-mates). All documented in DECISIONS.md. | Real-play numbers shift from run to run while other engineers change routes, coverage and the QB, so the bounds in tests/yac/realplay.test.js are deliberately loose and may still need re-tuning after integration. | tests/sim has one failing test in another engineer's area (matchRules.classifyRelease); not caused by carrier.js or pursuit.js and not touched. | Overall throughput was about 46 plays/s when last profiled, near the 40 floor; pursuit.js and carrier.js were about 2.3% of CPU each. Not re-profiled after the final changes.

## integrity-tests
The integrity suite is complete: 12 rule files plus helpers and the Monte Carlo module, 85 tests, 75 passing and 10 failing against the current tree. The whole suite runs in about 42 s. Nothing was committed.

The other subsystems were being edited while I measured (linePlay, qbBrain, qbEval, catch, coverageBrain, pursuit all changed mid-session), so several rule 11 numbers moved between runs. Treat the failure list as a snapshot and re-run before acting on it.

**What I did on resume**
- **Rule 11 was missing; I wrote it.** `tests/integrity/rule11-attributes-matter.test.js` has one experiment per attribute (40 vs 95, same play and seeds) for 42 of 43 attributes, plus a coverage test that every attribute and group is exercised. `rbk` is derive()-only because there are no run plays. Set `RULE11_PROBE=1` to print measurements without asserting.
- **Rules 1, 4, 6, 7 were failing because of their scenarios, not the sim; I fixed the scenarios.**
  - Rule 1 and rule 7c now hold the ball with a "route lab" (receivers wear ineligible numbers). The real QB throws hot in about 1.2 s, which ended the routes before they could be observed.
  - Rule 4's control linebacker is now 10 yd off the lane instead of 8. At 8 yd he still jumped the lane in about a quarter of seeds.
  - Rule 4's log check now requires the lane event to name the parked linebacker, since a rusher with hands up also logs a lane event.
  - Rule 6 now uses controlled line talent (OL 90 vs rush 75) and asserts that the blocked baseline is a clean pocket.
- **Rules 2, 3, 5, 8, 9, 10, 12 and `src/analysis/montecarlo.js` were already complete and pass;** I left them unchanged.
- Appended a section to `DECISIONS.md`.

**Status by rule**

| Rule | Result |
|---|---|
| 1, 2, 3, 4, 5, 7, 8, 9, 10, 12 | pass |
| 6 | 6c passes; 6a/b fails |
| 11 | 34 of 43 experiments pass; 9 fail |

**Failures (thresholds not relaxed)**
- **Rule 6a/b:** in 5 of 30 seeds the right tackle, explicitly assigned man on LE, never blocks him and LE runs exactly as if unblocked. The blocked end closes later than the free one in only 83% of seeds; the test needs 90%. Seed 62033 reproduces it.
- **Rule 11, no measurable effect:**
  - `mcv`, `rrc`: an off-man corner's time to turn with a dig break is unchanged (about 0.60 s at both ratings).
  - `bwr`: time to pressure against a six-man blitz is unchanged (2.83 vs 2.82 s).
  - `ant`: QB commit time on an open curl barely moves (2.60 to 2.58 s); it was 0.19 s earlier before qbBrain changed mid-session.
- **Rule 11, effect too small:**
  - `ctc`: catch rate with the defender's hands on the ball rises 5 points; the test needs 8.
  - `tak`: missed and broken tackles per catch fall 0.08; the test needs 0.15. An earlier run showed 0.36, before pursuit.js changed.
  - `hit`: yards after contact fall 0.22; the test needs 0.3.
- **Rule 11, wrong direction:**
  - `zcv`: the nearest Cover 3 defender at ball arrival is farther away at 95 (3.6 to 4.0 yd).
  - `pur`: YAC allowed goes up at 95 (9.0 to 10.4 yd).
API: src/analysis/montecarlo.js (already in the tree, unchanged this session): runBatch(play, {n, seedBase, coverageIds?, chunk?, onProgress?, shouldCancel?, yieldFn?}) -> Promise<BatchResult>; runBatchSync(play, {n, seedBase, coverageIds?}) -> BatchResult {n, requested, cancelled, seedBase, plays:[row], stats, byCoverage?}; aggregate(rows) -> stats (pure); resultRow(result, i, seed, coverageId); playSeed(seedBase, i); createBatch / advanceBatch / batchResult; yieldToHost(); constants EXPLOSIVE_YARDS (20), DEFAULT_CHUNK (25), DEFAULT_N (100), OUTCOME_KEYS.

tests/integrity/helpers.js (unchanged this session): seedList, mean/median/stddev/fraction, withAttr, withRating, withRoute, withCustomRoute, withRole, withBlockers, withProgression, withoutRead, withQbPlan, withCoverage, withOverride(s), parkedZone, withVariance, withParams, withSituation, slowQb, routeLab, simulate, trace, lastHeldTick, cleanRouteTick, runSeeds, recPlayer, firstPhysicalDifference, firstOffenseObservableDifference, deepFreeze, fnv1a, testRng.
Open issues: The tree was changing under the suite (linePlay, qbBrain, qbEval, catch, coverageBrain, matchRules, pursuit modified mid-session); rule 11 numbers moved between runs, so re-run node --test "tests/integrity/*.test.js" once the subsystems settle before acting on the failure list. | linePlay (rule 6a/b fails): with protection.scheme 'man' and RT block {rule:'man', targetId:'LE'}, RT never blocks LE in 5 of 30 seeds and LE runs exactly as if unblocked (seed 62033, OL ratings 90 vs rush 75, RB released). No rush_win event is logged in that seed. RT stays on DT2. | linePlay: with stock ratings and the RB released at the snap (5 blockers vs 4 rushers), RE was loose at about 1.6-1.7 s in 40-44 of 60 seeds, versus 0-2 of 60 when the RB stays in to check-release. Rule 6 sidesteps this with controlled ratings; worth a look. | linePlay: with all OL ratings 85 vs all DL ratings 80, a man-blocked LE registered pressure at 1.21 s in 30 of 30 seeds, almost the same as unblocked (1.19 s). At 90 vs 75 the pocket is clean. The sensitivity looks too steep. | coverageBrain (rule 11 mcv, rrc fail): Man Coverage and Route Recognition 40 vs 95 do not change an off-man corner's time to turn with a 12 yd dig (about 0.60 s both), nor separation in press or trail. Only rea, agi and cod move it. | coverageBrain (rule 11 zcv fails): Zone Coverage 95 on all seven coverage defenders leaves the nearest defender farther from the receiver at ball arrival than 40 (3.6 to 4.0 yd on the stock Cover 3 play). In a ball-held lab the nearest zone defender to a 10 yd curl was also farther at 95 (2.0 to 2.9 yd). | linePlay (rule 11 bwr fails): Blocking Awareness 40 vs 95 on the five linemen and the RB has no measurable effect on time to pressure against a six-man blitz (2.83 vs 2.82 s), a delayed blitz, or cover0_blitz. | qbBrain (rule 11 ant fails): Anticipation 40 vs 95 moves the commit time on an open 14 yd curl by 0.02 s (2.60 to 2.58 s); the test needs 0.1 s. It moved 0.19 s earlier in the session, before qbBrain changed. | catch (rule 11 ctc fails): Contested Catch 40 vs 95 raises the catch rate by 5 points when the defender has hands on the ball (hitch vs press, 60 seeds); the test needs 8. In an earlier 40-seed probe the effect was zero on the same scenario. | pursuit (rule 11 pur, tak, hit fail): Pursuit 95 on all defenders increases YAC on a shallow cross (9.0 to 10.4 yd, capped at 25). Tackling moves missed and broken tackles per catch by 0.08 (needs 0.15; was 0.36 before pursuit.js changed). Hit Power moves yards after contact by 0.22 (needs 0.3). | qbBrain observation (not a failing test): Processing 40 vs 95 does not change when the eyes reach the second read on the stock play (1.371 s both in one probe), although it changes time to throw. The rule 11 pro experiment passes on its own scenario in the final run (1.77 to 1.45 s). | Calibration observations from probes on the stock play (volatile): interception rate reached 14 of 60 in one run and INT+PBU 50-60% in another; one row showed outcome 'complete' with targetId null. | Untracked files from other engineers are in the tree (tests/ball/_e2.mjs, tests/ball/_explore.mjs); I did not touch them.

## ui-foundation
UI foundation is finished and verified: `node scripts/build.mjs` then `node scripts/smoke.mjs` pass at desktop 1440x900 and mobile 412x915 (22 checks each), and `node --test "tests/ui/*.test.js"` passes 77 of 77. Nothing was committed or pushed.

What I did on top of the previous engineer's WIP (which I kept — store, layout, widgets, panels, renderer, editor, replay were already solid):
- Wrote `main.js` (boot, sets `window.__GL` and `window.__GL_BOOT_OK`), `index.template.html` (both slots kept) and the full `styles.css`.
- Wrote the 22 browser checks in `tests/ui/smoke.checks.mjs` and six unit-test files (store, registries, camera, edits, replay, format plus a source scan of the module rules).
- Wrote `docs/UI_GUIDE.md` (boot, store shape and actions, adding a panel / overlay / action, widgets, tokens, mobile sheet, testing) and appended a UI section to `DECISIONS.md`.
- Fixed three things in existing files:
  - `store.js`: a rename made inside `updatePlay` was overwritten by the auto-name.
  - `editor/interaction.js`: in draw-route mode, taps near a player selected him instead of adding a route point.
  - `layout.js`: the mobile sheet covered the replay transport; it now rises from behind the context bar.
- Added a 900–1280 px rule so the scrubber no longer collapses on tablets in the desktop layout.

Screenshots (desktop and mobile, design, replay and sheet) are in `test-results/`. I reviewed them along with ad-hoc 360x640, 780x360 landscape and 1024x768 captures and they look professional. The 900–1280 px rule and the final sheet behaviour are covered by those captures and the passing smoke run, not by a dedicated check.

One smoke run failed in between for a reason outside my files: `src/sim/qbBrain.js` briefly contained `process.env` tuning hooks from another engineer, which stopped the browser bundle from booting. They were gone a couple of minutes later and the rebuilt bundle passed.
API: All named exports; full contract in /home/user/claudework/docs/UI_GUIDE.md.

src/ui/store.js
- createStore(opts?) -> { getState, dispatch, subscribe(selector?, cb, { fireNow }?), actions, registerReducer(type, (state, action) => state) }
- actions: setPlay, updatePlay(mutator, { coalesce, checkpoint, applyDefense, keepMode }), endGesture, undo, redo, select, setMode, runSim({ seed, autoplay }), setReplayTick, stepReplay, togglePlay, setSpeed, setLoop, toggleOverlay, setCoverage, setDefense, setOffense, setSituation, setSeed, newSeed, setUi, togglePanel, setActivePanel, openSheet, closeSheet, captureCompare, clearCompare
- helpers: initialState, deepFreeze, findPlayer, overlayOn, lastTick, replayTime, autoPlayName, mutateCoverage / mutateDefense / mutateOffense / mutateSituation, SPEEDS, MODES, QUICK_COVERAGES, HISTORY_LIMIT
- state: { play, selection { playerId, routePointIndex }, mode 'design' | 'replay', sim { recording, result, events, play, seed, ms, runId, stale, error }, compare, replay { tick, playing, speed, loop }, overlays, ui { layout, panels, bottomSize, activePanel, activeSheet, sheetSize, sheetPanel, fieldOrientation, tool, snap, showNames, follow }, history }

src/ui/panels/registry.js
- registerPanel({ id, title, icon, region: 'left' | 'right' | 'bottom', mobileTab: 'design' | 'players' | 'defense' | 'replay' | 'analyze' | 'more', order, mount(el, ctx) -> { update(state)?, destroy()? } })
- ctx = { store, dispatch, getState, actions, h, w, fmt, icon, toast, subscribe, requestRender, renderer }
- also: unregisterPanel, listPanels, getPanel, panelsForRegion, panelsForTab, onPanelsChanged, REGIONS, MOBILE_TABS
- new panels are wired in through registerCorePanels() in src/ui/panels/index.js

src/ui/renderer/overlays.js
- registerOverlay({ id, label, group, defaultOn, layer: 'under' | 'over', modes?, order, hidden?, draw(ctx2d, view) })
- view = { camera, toScreen(x, y, out?), zoom, markerRadius, width, height, dpr, now, state, mode, play, recording, tick, frame { players[22], ball }, selection, showNames, assignments, losX, ballY, firstDownX, playerById(id) }
- also: unregisterOverlay, listOverlays, getOverlay, overlayGroups, overlayEnabled, onOverlaysChanged, drawOverlays
- built-in overlay ids: zones, man, routes, trails, velocity

src/ui/renderer
- camera.js: createCamera -> worldToScreen, screenToWorld, headingToScreen, setViewport, setInsets, fitZoom, frameRect, frameField, set, animateTo, update, zoomAt, panBy, centerOn, snapshot; ROT_RIGHT, ROT_UP, playBounds
- renderer.js: createRenderer -> { canvas, camera, view, stats { frames, staticDraws, markers, overlayErrors, lastMs }, requestRender, renderNow, resize, fit('play' | 'field', ms), zoomBy, setInsets, userMoved, worldToClient, destroy }
- frame.js: createFrame, designFrame(play), replayFrame(recording, tick, out), framePlayer, createAssignmentTracker, playAssignments

src/ui/editor/edits.js (pure play edits for use inside updatePlay)
- movePlayer, resetDefenderSpot, moveRoutePoint, insertRoutePoint, deleteRoutePoint, setRoutePointCut, setRoute, clearRoute, canRunRoute, alignmentGuides, pickNearest, snapTo, GRID_STEP

src/ui/replay
- player.js: advanceTick, createReplayPlayer({ store, raf, caf, now }), MAX_FRAME_DT
- transport.js: eventMarkers(recording), MARKER_TYPES

src/ui/widgets.js
- h, clear, setText, button, iconButton, chip, field, toggle, select, slider, stepper, numberInput, textInput, segmented, tabs, section, table, progress, emptyState, toast, modal, confirm, menu, and the `widgets` bundle passed to panels as ctx.w

src/ui/format.js
- fmt { num, yards, time, pct, titleCase, routeName, downDistance, yardLine, lateral, depth, event, result }
- formatResult(result, play) -> { text, tone, headline, detail }

src/ui/main.js
- boot(root); sets window.__GL_BOOT_OK = true and window.__GL = { store, actions, getState, dispatch, camera, renderer, layout, interaction, replay, worldToScreen, worldToClient, playerClient(id), registerPanel, registerOverlay, listPanels, listOverlays, destroy }

Automation and styling
- stable `data-gl` selectors include run, seed, result-badge, scrubber, play-pause, step-back, step-forward, restart, speed, loop, edit, undo, redo, tool-select, tool-draw, snap, zoom-in, zoom-out, fit, rotate, follow, layers, formation, personnel, concept, def-personnel, coverage, decision-log, field, tab-<id>, sheet, sheet-handle, sheet-size, sheet-close, overflow
- CSS tokens are `--gl-*`; layout classes are `.gl-app.is-desktop` / `.gl-app.is-mobile` (breakpoint 900 px)
Open issues: Any `process.*` reference in a src/sim module breaks the browser bundle at load (ReferenceError, app never boots). src/sim/qbBrain.js had `process.env.CL/CA/MD/MW` tuning hooks for a few minutes during this session; they are gone now, but the integrator should grep src for `process.` before the final build. | The demo play (seed 12345) currently ends in a sack (-6 by DT2) because of ongoing sim tuning, so the default replay screenshot shows a sack rather than a completion. Smoke checks deliberately do not assert a specific outcome. | After a very fast flick on the mobile sheet handle, Chromium may swallow the next tap (fling tap-suppression). Seen only with synthetic CDP touches; the smoke helper pauses before lifting. Not tested on a real device. | The `compare` slot (captureCompare / clearCompare) is state only; there is no side-by-side comparison UI yet. | Formation legality is not auto-repaired after dragging a player: pressing Run on an illegal formation simulates nothing and shows the first validation message as a toast. | No dedicated tablet layout: 900 px and wider gets the desktop shell with narrower sidebars and the ribbon wrapping to two rows at about 1024 px. The bottom panel has three fixed heights, not a draggable splitter. | Pre-existing files I changed that the previous engineer wrote: src/ui/store.js (auto-name fix), src/ui/editor/interaction.js (draw-mode hit radius), src/ui/layout.js (sheet anchoring plus a ResizeObserver on the context bar).