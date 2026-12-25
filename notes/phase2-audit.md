# Phase-2 adversarial audit: dispositions

Four reviewers (information / football / integrity-strictness / robustness) filed 53 findings. Each was reproduced
(reviewer scripts were re-run before and after), then fixed in the sim, rejected, or deferred. "Test" names the
regression that pins the fix. Abbreviations: `P2F` = `tests/regression/phase2-fixes.test.js`, `P2L` =
`tests/regression/phase2-leaks.test.js`, `FUZZ` = `tests/regression/fuzz.test.js`, `KNOBS` =
`tests/regression/live-knobs.test.js`, `NO-OMNI` = `tests/integrity/no-omniscience.test.js`.

Totals: **36 fixed** (finding 29 with one part still open, noted in its row), **5 partly fixed, 7 deferred, 5 no action
needed** (3 "verified clean" reports, 1 by design, 1 accepted simplification).

## Information lens (0-9)

| # | sev | finding | disposition |
|---|---|---|---|
| 0 | major | Defenders abandon coverage on the QB's private scramble flag | **Fixed.** coverageBrain recognises a scramble from the delayed ball observation only. Test: P2L "a scramble: zone defenders do not leave their coverage on the quarterback's private decision to run"; NO-OMNI "quarterback plan". |
| 1 | major | QB knows an option receiver's choice the tick it is made | **Fixed.** qbEval projects option routes through `expectedOption` until a break is observable. Test: P2L "an option route: the quarterback does not know the receiver's choice..." (aim moved 0.00 yd in 9/9 reviewer cases, was up to several yd). |
| 2 | major | QB feels linePlay's ground-truth pocket pressure | **Fixed.** `qbBrain.feelPressure` is built on `observe` / `observeFlags`. Tests: `tests/qb/brain.test.js`, `tests/line/pocket.test.js` (rewritten scenes), NO-OMNI. |
| 3 | minor | QB projects his own receivers from their true state | **Accepted simplification, not fixed.** They are team-mates on a play he called; the hard rule covers opponents. The reviewer's script still shows the dependence. Recorded in DECISIONS.md. |
| 4 | minor | Free rushers steer on the QB's true position | **Fixed.** Rushers and blockers use the believed (delayed) QB position. Tests: `tests/line/pocket.test.js`, NO-OMNI "late reads swapped". |
| 5 | minor | Zone / match caches keyed on assignment identity | **Fixed.** `world.js` clones assignments. Test: P2L "editing a zone landmark in place is the same as building the play afresh". |
| 6 | minor | Monte Carlo job holds the caller's play; duplicate coverage ids double-count | **Fixed.** Test: P2F "a batch job owns its play ... and does not double-count a repeated coverage". |
| 7 | minor | Catch-hit tackle bonus is dead code | **Fixed.** Test: `tests/yac/tackle.test.js` "hit as he catches it: a receiver is easier to get down in the first moment after the catch, fading out". |
| 8 | minor | Static reads of undelayed opponent state (engaged / down / gaze) | **Fixed** via `perception.observeFlags` and delayed gaze. Tests: `tests/sim/perception.test.js`, NO-OMNI. |
| 9 | minor | Verified clean (record-mode equivalence, run-order determinism, coverage information hiding) | **No action** (reviewer found no defect). Kept pinned by FUZZ replay test. |

## Football lens (10-27)

| # | sev | finding | disposition |
|---|---|---|---|
| 10 | critical | Every under-centre formation throws the ball away 0.35 s after the snap | **Fixed** (perception-based feel; blockers protect the called launch point during the drop; no pressure event for a covered rusher at the line; interior slant limit). Test: P2F "every formation produces real pass plays: the quarterback is not throwing it away at the top of the drop" (all formations x 3 concepts x 4 seeds, incl. no pressure event before 0.5 s). |
| 11 | major | Lane model lets any defender within ~5 yd "occupy the lane" | **Fixed** (slide model from observed motion, max 2.5 yd). Tests: `tests/qb/eval.test.js` lane cases. |
| 12 | major | Last-line pursuer runs away from the carrier | **Fixed** (`CUTOFF_MAX_HOLD` 8 yd). Reviewer repro now shows the safety holding his depth and closing laterally. Test: P2F "the last defender between the carrier and the goal line never aims deeper than where he stands, and closes". |
| 13 | major | Deep zone defenders do not rally to an underneath throw | **Fixed** (rally branch of `breakOnBall`). Test: `tests/coverage/ball.test.js` rally assertions ("rallies to the throw"). |
| 14 | major | Unbalanced formation: check-release back runs past a free edge rusher | **Deferred.** Still reproduces (unbalanced_r, seed 2: RE free at 1.7 s, back already out). Needs the protection call to count the uncovered edge; the half-slide direction logic was not reworked. |
| 15 | major | QB never takes the one-on-one shot against Cover 0 | **Deferred.** His deep-ball estimate still rates a trailing corner as too dangerous; blitz explosives 4.7% (CALIBRATION residual 4). |
| 16 | major | Mesh crossers collide at the mesh point | **Fixed** (depth offsets in the concept). Test: P2F "mesh: the two crossers pass each other without a collision". |
| 17 | major | Red zone: routes run out of the end zone; safeties 8 yd deep in the end zone | **Partly fixed.** Routes are compressed inside the end line (test: P2F "red zone and sideline: nobody runs far out of the field..."). Safety alignment depth in the red zone was not changed. |
| 18 | major | Throwaways are 45-70 yd rainbows | **Fixed.** Test: P2F "a throwaway is a driven ball that is down within 2.2 s, is thrown from behind the line and is never caught by the offence". |
| 19 | major | Zone / match coverages do not adjust to motion | **Deferred.** Still reproduces (nickel stays over air). Needs a pre-snap bump/rotation rule per coverage. |
| 20 | major | Cover 3 free safety flat at 15 yd against four verticals | **Deferred.** Not changed. |
| 21 | minor | Corner route runs out of bounds and keeps going | **Fixed** (sideline compression, `oob` flag). Tests: P2F red-zone/sideline test and "a player who has stepped out of bounds is flagged and cannot be the first to touch a pass". |
| 22 | minor | Deep routes judged as 3 s lobs; rejection text blames a far defender | **Deferred.** The lob-only evaluation of long throws with a blocked bullet lane is unchanged. |
| 23 | minor | QB leaves the primary read before its break (Dagger dig rarely thrown) | **Deferred.** Dig is now 10% of calibration targets (was 3% for Dagger in the report) but the read-timing logic was not reworked. |
| 24 | minor | Jet-motion receiver stops behind the line | **Deferred.** Motion is bounded (finding 46) but route re-basing after jet motion is unchanged. |
| 25 | minor | A-gap blitzer stuck unengaged at the line | **Partly fixed.** Reviewer scan: 2 of 432 plays still show it (MIKE, cover0_blitz). |
| 26 | minor | Log calls a dropped zone-blitz end a "rusher with his hands up" | **Fixed** (text from observed behaviour). Covered by FUZZ event-text invariant only. |
| 27 | minor | Wrapped carrier carried out of bounds, play ends "out of bounds" | **By design, no change.** Momentum carries a wrapped carrier; the boundary is checked before the fall completes. Noted in DECISIONS.md. |

## Integrity-strictness lens (28-39)

| # | sev | finding | disposition |
|---|---|---|---|
| 28 | critical | Under-centre formations dead and no gate notices | **Fixed** (same as 10) and gated: P2F formation-health test; FUZZ covers every formation. |
| 29 | critical | Rule 6 gate over-loosened: unblocked rushers never hurt the offence | **Fixed, one part open.** New `rule 6d` in `tests/integrity/rule06-unblocked-edge.test.js` (yards per play must drop, he must reach the QB, blind side must produce more sacks than the control). Current: 8.70 yd/play blocked, 7.01 front side, 3.27 blind side; reached 0 / 90 / 95%. Open: blind-side sack rate is 2% (58% sack-or-throwaway). |
| 30 | major | `rbk` is cosmetic | **Fixed in behaviour, weak in outcome.** `rbk` sets how long a block is sustained after the throw. Test: rule 11 `rbk` row (seconds until locked-up rushers are free, from the recording) and KNOBS. Honest note: effect on yards is about zero; docs now say exactly what it does. |
| 31 | major | `drr` has no effect on shipped routes | **Fixed** (deep = break at 14+ yd). Tests: rule 11 `drr` rows on shipped dig and comeback templates; `tests/core/attributes.test.js` depth-class cases. |
| 32 | major | Rule 8: defenders react with zero delay to observable events | **Fixed** (catch, interception, wind-up end, scramble all reach each defender one reaction time late). Test: NO-OMNI (5 perturbations x all coverages) incl. "receivers' hands 40 vs 95". |
| 33 | major | Dead slider `perceptionHistorySec` | **Fixed** (removed). Tests: P2F "the Coaching Lab no longer offers perceptionHistorySec", KNOBS "every Coaching-Lab slider changes at least one play...". |
| 34 | minor | Rule 7 only gated for the RB; TE on check-release releases under six | **Fixed** (in-line TE now stays: released 0/24, engaged 15/24 in the reviewer script). Test: P2F "check-release tight end: he stays in and blocks when the defence brings six...". |
| 35 | minor | `RULE11_PROBE=1` turns rule 11 into unconditional passes | **Fixed** (probe only prints). |
| 36 | minor | `cit` near-cosmetic in real plays | **Partly fixed.** Traffic radius 1.6 -> 2.4 yd and a steeper traffic term; KNOBS shows it changes real plays, but only through logged catch probabilities on the probe set, not outcomes. Rule 11 `cit` row: +8.6 points. |
| 37 | minor | Batch rows: caught throwaways, null target, scramble flag disagreement | **Fixed.** Tests: P2F "batch rows are self-consistent..."; FUZZ "throwaway never completed". A throwaway can still be tipped and intercepted by a defender (allowed). |
| 38 | minor | Thresholds loosened to follow calibration; tests read private brain state | **Partly addressed.** Every bound or scenario changed in this pass is listed in DECISIONS.md; no integrity-rule bound was lowered. The existing unit tests that read brain state were not rewritten. |
| 39 | minor | Rules the reviewer could not break (1, 3, 4, 5, 9, 10, 12) | **No action.** |

## Robustness lens (40-52)

| # | sev | finding | disposition |
|---|---|---|---|
| 40 | major | Unaware team-mates pluck passes out of the air | **Fixed** (`eligibleToPlay`: a non-target must have had time to see the ball; blockers do not play it). Test: FUZZ invariant "non-target catch only 0.3 s or more after release". |
| 41 | major | Receivers leave the field, come back and score; throws to players out of bounds | **Fixed.** Tests: P2F `oob` tests; FUZZ out-of-bounds margin. |
| 42 | major | 15 s limit truncates live plays and mis-scores them | **Fixed** (30 s hard limit, real scoring). Tests: P2F "no play is scored timeout..."; `tests/sim/engine.test.js` "a play with no eligible receiver ends in a throwaway, a sack or the quarterback running, never a hang". |
| 43 | major | A throwaway can be caught | **Fixed** for the offence (P2F throwaway test, FUZZ). Defensive interception of a throwaway remains possible and is scored as one. |
| 44 | minor | Players run 3-4 yd out of bounds | **Fixed** (intent inset, 2 yd hard margin). Test: FUZZ; `tests/sim/kinematics.test.js`. |
| 45 | minor | normalizePlay does not repair duplicate ids / overrides | **Fixed.** Test: P2F "normalizePlay repairs duplicate ids and a non-object overrides field; wind is clamped; motion is bounded". |
| 46 | minor | Unbounded pre-snap motion | **Fixed** (same test). |
| 47 | minor | Collision momentum has no speed cap | **Fixed.** Test: FUZZ speed invariant (max speed x 1.05). |
| 48 | minor | Single-tick discontinuities (broken tackle slide, ball height snap, ball dropped at the boundary) | **Partly fixed.** Tackle push 0.1 yd and held-ball height step are fixed (FUZZ teleport / held-ball invariants). A ball leaving the field in the air is still put on the ground in one tick (2 of 944 reviewer fuzz plays). |
| 49 | minor | Wind not clamped | **Fixed** (same test as 45). |
| 50 | minor | Negative zero and nonsense distances in text | **Fixed** ("-0.0 after the catch" found by FUZZ in this pass and fixed in `engine.js`). Test: FUZZ event-text invariant. |
| 51 | minor | 26% of plays end as a throwaway with 2 s hang time | **Fixed.** Throwaways are 4.4% of attempts in calibration (stock) and are flat. |
| 52 | minor | Summary of what was fuzzed and found clean | **No action.** The reviewer's invariants are now permanent in FUZZ (150 combinations + replay determinism). |

## Found during the repair (not in the 53)

- Rushers and coverage defenders converted on the tick of an INTERCEPTION as well (found by NO-OMNI after the
  catch case was fixed): each now waits his own reaction time (`retTick`).
- Interior linemen slanting untouched through the far B gap against unbalanced lines (found by the P2F formation
  test): slant limited to 1 yd for A / B lanes.
- gun_trips_r / stick: the QB sometimes pulls the ball down for an engaged end standing in the lane. Not resolved.
- The QB releases a quarter of his throws with his own interception estimate above 12% because the picture
  changes during the wind-up; the pull-down rule was widened (DECISIONS.md), at the cost of more sacks.
