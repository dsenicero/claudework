# Phase 5 - quarterback repair (area "qb")

Status: DONE (no commit made). `npm test` 1376 / 1376, `node scripts/build.mjs` and `node scripts/smoke.mjs` pass.
Files: `src/sim/qbBrain.js`, `src/sim/qbEval.js`, new `tests/regression/phase5-qb.test.js` (8 tests), one line of
`tests/regression/phase4-final.test.js`, `DECISIONS.md`, `docs/FORMULAS.md` section 12, `docs/CALIBRATION.md`.
Scratch scripts and raw outputs (not in the repository): `/tmp/gl-p5/qb/` - `m.mjs` (the defect table below),
`base_m.txt` / `final_m.txt` / `final_aggr.txt`, `base150.txt` / `after150.txt` (calibration), `z.mjs`, `aim.mjs`,
`dbg.mjs`, `inc.mjs`, `pin.mjs` (the values the regression tests pin).

## Result in one paragraph

Two of the four defects are improved, two are not fixed. Down and distance now changes the decision in the right
direction (3rd & 12 against Cover 3: first downs 16 -> 45%, check-down share 79 -> 24%, the dig is thrown on 119 of
200 snaps and completed on 67). Four Verticals throws the seam between two deep safeties (0 -> 127 of 200 against
Cover 2). NOT fixed: on 1st & 10 with the default plan Dagger's dig is still not thrown against Cover 3 (0 of 200);
it is thrown only when the plan's aggressiveness is raised (27 of 200 at 0.8) or on 3rd / 4th and long. NOT fixed:
calibration - completion 76.0%, time to throw 2.29 s, air yards 5.1 and yards / attempt 8.8 are where they were (Y/A
is 0.2 worse). The reason both stay open is the same and is outside this area: the shallow cross and the
check-down are too productive against zone, so every version that made the quarterback wait for the dig on every
snap was measured to be worse or to break a pinned test (listed under "Tried and taken out").

## Before / after

Defect metrics, 200 paired seeds (1000-1199) a row, `node /tmp/gl-p5/qb/m.mjs`. "cd" = check-down share of throws.

| row | | comp % | yd/play | 1st down % | sack % | INT % | TTT s | cd | targets (completions) |
|---|---|---|---|---|---|---|---|---|---|
| Dagger v Cover 3, 1st & 10 | before | 71.3 | 5.07 | 22.5 | 2.5 | 1.5 | 2.52 | 44% | H 100 (82), RB 85 (55), X 7, Z 1 (0) |
| | after | 75.8 | 6.38 | 30.5 | 3.0 | 1.0 | 2.77 | 56% | H 80 (70), RB 109 (76), X 4, Z 0 |
| same, plan aggressiveness 0.8 | after | 64.0 | 7.70 | 43.0 | 7.0 | 1.5 | 3.25 | 81% | Z 27 (14), RB 150 (97), H 8 (8) |
| Dagger v Cover 3, 3rd & 12 | before | 68.8 | 5.32 | 16.0 | 4.0 | 2.0 | 3.15 | 79% | RB 149, H 31, X 8, Z 1 |
| | after | 64.1 | 12.01 | 45.0 | 2.5 | 3.5 | 3.23 | 24% | Z 119 (67), RB 47 (31), H 29 (27) |
| Dagger v Cover 3, 4th & 12 | before | 69.9 | 5.56 | 17.5 | 3.5 | 2.5 | 3.10 | 70% | RB 133, H 44, X 11, Z 2 |
| | after | 60.2 | 11.46 | 44.0 | 2.0 | 4.5 | 3.20 | 19% | Z 130 (67), RB 38, H 27 |
| Dagger v Cover 3, 3rd & 8 | before | 68.8 | 5.18 | 30.5 | 4.0 | 2.0 | 2.94 | 66% | RB 125, H 56 |
| | after | 77.0 | 13.75 | 69.0 | 0.0 | 2.5 | 3.09 | 40% | H 113 (102), RB 79 (47), Z 5 |
| Dagger v Cover 2, 3rd & 12 | before | 74.6 | 3.55 | 3.0 | 13.5 | 0.0 | 3.61 | 99% | RB 166 |
| | after | 91.5 | 8.96 | 12.5 | 0.5 | 0.5 | 3.05 | 95% | RB 190 (175), H 9 |
| Dagger v Quarters Match, 3rd & 12 | before | 89.4 | 15.40 | 82.0 | 1.0 | 0.5 | 3.03 | 98% | RB 193 |
| | after | 90.3 | 15.86 | 83.0 | 2.5 | 0.5 | 3.05 | 89% | RB 173, H 19 |
| Dagger v Cover 1, 3rd & 12 | before | 54.5 | 3.47 | 8.5 | 4.5 | 3.5 | 3.16 | 83% | RB 153, Z 26 |
| | after | 49.4 | 4.31 | 20.0 | 12.0 | 7.5 | 3.47 | 58% | RB 99 (48), Z 65 (36) |
| Dagger v Tampa 2, 1st & 10 | before | 89.5 | 5.45 | 5.0 | 0.0 | 0.5 | 2.18 | 0% | H 200 |
| | after | 90.0 | 5.15 | 3.0 | 0.0 | 1.5 | 2.21 | 0% | H 200 |
| Four Verticals v Cover 2 | before | 96.5 | 6.27 | 3.0 | 0.5 | 0.0 | 2.84 | 100% | RB 199 |
| | after | 76.0 | 18.22 | 50.0 | 0.0 | 4.5 | 2.41 | 37% | seam Y 127 (87, 36 yd each), RB 73 |
| Four Verticals v Cover 3 | before | 95.5 | 9.54 | 42.0 | 0.0 | 0.5 | 2.85 | 100% | RB 199 |
| | after | 95.0 | 8.62 | 35.5 | 0.5 | 0.0 | 2.99 | 100% | RB 199 |
| Four Verticals v Cover 1 | before | 47.7 | 1.40 | 5.0 | 12.5 | 2.5 | 3.57 | 99% | RB 157 |
| | after | 53.4 | 2.17 | 4.0 | 4.5 | 3.0 | 3.02 | 100% | RB 190 |

Worse after, in the same table: Cover 1 on 3rd & 12 (sacks 4.5 -> 12.0%, interceptions 3.5 -> 7.5%), Four
Verticals v Cover 3 (-0.9 yd/play), interceptions on 3rd / 4th & 12 v Cover 3 (2.0-2.5 -> 3.5-4.5%), and
18 yd/play for Four Verticals v Cover 2 is too much (the seam gains 36 yd a completion: nobody tackles it).

Calibration, `node scripts/calibrate.mjs --n 150` (25,200 snaps, stock rosters):

| | comp % | Y/A | INT % | sack % | pressure % | TTT s | air / comp | YAC | explosive % |
|---|---|---|---|---|---|---|---|---|---|
| band | 58-70 | 6-8.5 | 1.5-4 | 4-9 | 20-40 | 2.4-3.0 | 6-10 | 3.5-6.5 | 6-12 |
| before | 76.0 | 8.6 | 2.8 | 4.1 | 33 | 2.28 | 5.0 | 6.3 | 8.7 |
| after | 76.0 | 8.8 | 2.8 | 4.2 | 33 | 2.29 | 5.1 | 6.5 | 9.1 |

Out of band before and after: completion, Y/A, TTT, air yards. Football-logic checks: the same four fail (blitz
sacks, blitz explosives, quarters v Cover 3 explosives, Mesh v man). 83% of aimed throws still travel under 10 yd.
Engine speed (single thread, 400 plays, same plays against HEAD's two files through a module redirect): 32-35
microseconds a tick after, 38-39 before; plays are 3.5% longer in ticks.

## What is in the tree (each behind an exported constant; formulas in docs/FORMULAS.md section 12)

Evaluation (`qbEval.js`):
1. `WINDOW_LOOK` - once he has watched a route break, his look at that receiver covers the cone around the catch
   point too; `updateVision` refreshes his memory for it. Not general (see "Tried").
2. `TIGHT_NEEDS_MIRROR` / `TIGHT_REL_SPEED` 3.5 - the tight-coverage cap only for a defender moving with the
   receiver (a hook linebacker a seam runs past is not in coverage on him).
3. `VERTICAL_BY_ROUTE` - a receiver just out of a dig break is not a "vertical" target (he was being thrown
   back-shoulder balls: 82 of 161 dig commits v Cover 2 in the first hold experiment).
4. `SMOOTH_LEVERAGE_RISK` - interception share by leverage is continuous (it stepped 0.07 | 0.16 | 0.34).
5. `PLACE_WITHIN_REACH` - placement away from a zone defender never moves the ball further down a moving
   receiver's path; not applied against tight man coverage.
6. `STICKS_TAIL` - the 3rd / 4th-down multiplier keeps falling past the old floor.

Decisions (`qbBrain.js`):
7. `HOLD_FIRST_READ` - the first real read is read through its break and for `POST_BREAK_BEAT_SEC` 0.5 after it,
   when: the route breaks flat or back (`routeClimbsAfterBreak` false), he reads a single-high shell
   (`middleReadClosed`), it is 3rd / 4th down or the plan's blended aggressiveness is >= `HOLD_AGGR` 0.6, he feels
   less than `HOLD_MAX_FELT` 0.35 pressure, and nothing he can see now rules it out (a defender sitting on the
   spot, a settled body in the lane). On 3rd / 4th down he comes off the stem when the next read is open for the
   first down.
8. `CONFIRM_WINDOW` - a window must be open on two looks running before he starts his arm.
9. `CLOCK_AWARE_PROGRESSION` + `QUICK_OUTLET` 'throw' - when the remaining reads no longer fit before his clock he
   drops the middle ones; when only the check-down fits he throws it off a glance (`tryOutlet`).
10. `VERTICAL_CLEAR_BEAT` - a break-less vertical route running past an underneath defender is watched for up to
    0.4 s while its projected window still grows.
11. `STICKS_AWARE` - defer an open short throw only when a later read's route reaches the marker; on 3rd / 4th
    down hot and outlet throws rank every released receiver by score.
12. Bugs found on the way: `r2` / `r1` returned -0 (a recording did not survive a JSON round trip once a score
    rounded to -0); `workRead` crashed on a stale read after a hot / outlet throw was pulled down with the
    progression exhausted.

## Tried and taken out (measured; none of it is the shipped behaviour)

| what | result | why it went |
|---|---|---|
| Window look on every evaluation | Dagger v Cover 3: H 200 of 200 at 1.84-1.88 s, 0 sacks | the stale memory of a rusher was the only thing closing the shallow cross on half the snaps; with it gone the play is one throw. In the combination tested (with the early-down peek, and `AWAY_DRIFT` still on) a roster test failed honestly ("backup line, elite rush: sacks 0 v 0") and integrity rule 11 "zcv" fell to -0.47 v the required -0.5 |
| `AWAY_DRIFT` (a defender seen running away keeps part of his speed) | matrix neutral | integrity rule 4: a flat ball through a linebacker on 8 of 30 seeds; and he committed to digs at ~49% that he himself rated 17% at the release |
| Hold on every snap, any coverage, default plan | Dagger v Cover 3: Z 43 of 200 (23 complete), 8.6 yd/play; v Tampa 2 Z 157 at 41% with 6.5% INT; v Cover 1 9% INT | Tampa 2 regression test "yards after the catch stay short" fails (7.4 v <= 6.5: the check-down runs 10 yd there); with the single-high gate added, the roster test "elite offense gains 1 yd more than stock" fails (11.17 v 10.17: the stock play is lifted by 12-yd check-downs the defenders' ratings do not affect) |
| Hold with a full read of the check-down afterwards | Dagger v Cover 3: 49.7% complete, 4.98 yd/play, 9% sacks | worse than the baseline play on every count except the 25 digs |
| Hold with a "glance" (eyes travel, no read time; still selectable: `QUICK_OUTLET` 'glance') | 58.6%, 6.05 yd/play, 7% sacks | roster test: stock 6.08 v elite 6.11 |
| Hold without clock-aware skipping | sacks 19-30% (Dagger v Cover 3 / Cover 2) | four serial reads after a 2.7 s primary |
| "Defender over the top" exit, lob-range gate for the hold | Smash: 15-50% sacks against man and two-high, or the hitch thrown 2 of 60 | replaced by the route-geometry rule (`routeClimbsAfterBreak`) |
| Post-break beat 0.3 / 0.4 s | dig targets v Cover 3: 0 / 2 of 200 | the window shows 0.4-0.5 s after the plant |
| Exempting 3rd / 4th down from the clock-aware skip | sacks 24-27% on 3rd & 12 | |
| Vertical clearing beat without the "window still growing" condition | Four Verticals v Cover 3 -3.2 yd/play; the check "4 Verts stresses Cover 3 more than Cover 4" failed at 30 seeds | |
| Early-down "peek" at the next read for the default plan | same as the general window look: H 200 of 200 | |

## Investigator's claims, checked

- "Ball leaving at the break the dig is covered, 0.3-0.8 s later it is open, he never looks then": consistent with
  what I measured (commits about 0.45 s after the break complete; a 0.3 s beat gets none). I did not re-run his
  forced-throw table.
- "He judges the post-break window from stale memory (cone centred on the receiver)": reproduced in traces, fixed
  for a break he has watched.
- "3a moving-away drift, 3b mirror-only cap are neutral on the matrix": reproduced at 30 seeds; 3a nevertheless
  broke rule 4.
- "Seam gets one look 0.3 s early": reproduced, fixed against two-high.
- "Sticks logic defers for nothing": the defer rule now needs a later route that reaches the marker.
- New, not in the diagnosis: the back-shoulder misclassification of a dig, the stepped leverage risk behind the
  commit / pull-down flicker (72 of 124 dig commits v Cover 3 were pulled down), the placement in front of a
  full-speed receiver, the -0 and stale-read bugs, and that digs behind two safeties complete 39-41% with 6.5-8%
  intercepted (so the hold is gated on his single-high read).

## Not fixed (everything I know of in this area)

1. Dagger's dig on 1st / 2nd down with the default plan against Cover 3: 0 of 200. Needs the plan slider or a
   money down.
2. Calibration: completion 76.0 (58-70), TTT 2.29 (2.4-3.0), air yards 5.1 (6-10), Y/A 8.8 (6-8.5). No movement.
3. Four Verticals against Cover 3, Tampa 2, Cover 4 and Quarters Match: still the check-down on 199 of 200.
4. Dagger v Cover 2 and Quarters Match on 3rd & 12: still the check-down (95% / 89%); the hold does not apply behind
   two safeties and nothing past the sticks evaluates open.
5. Dagger v Cover 1 on 3rd & 12: more first downs (8.5 -> 20%) at the price of sacks 12% and interceptions 7.5%.
   His interception estimate for a dig against man is too low (about 5% estimated, 7-10% measured).
6. A lane judged from stale memory still exists for every route he has not watched break (the "ghost" rusher on
   the shallow cross). Fixing it generally is correct and is blocked by item 9.
7. Hot throws are still 17% of attempts (not investigated). A free rusher's ETA looks under-estimated in traces
   ("0.9 s away", sacked 0.46 s later): he assumes the present closing speed, the rusher accelerates. Not measured
   beyond those traces.
8. Check-down throws to the back: his estimate 0.89, measured 48-66% against Cover 3 under pressure; the back is
   evaluated as a "vertical" target (back-shoulder commits to RB: 18 of 61 on the pinned seeds); in two traces the
   back ran away from the ball's aim point while tracking it (routeRunner, not investigated).
9. Outside this area and limiting all of the above: the shallow cross gains 10 yd a completion against Cover 3
   (13-21 on 3rd down), the check-down 8-12 against Cover 3 and 17-18 against Quarters Match, the seam 36 against
   Cover 2. Defenders' ratings barely change the check-down.
10. The first-read hold uses no rating beyond what the existing read / pressure code already uses; the two new
    waits (`POST_BREAK_BEAT_SEC`, `VERTICAL_CLEAR_SEC`) are constants, not functions of anticipation or processing.
11. The seam against Cover 2 is committed 96 times and pulled back down 39 times on 100 seeds: the commit / pull-down
    flicker is reduced for the dig (6 of 68), not for a vertical route.

## Tests

- New: `tests/regression/phase5-qb.test.js` (8 tests, 15 s): constants; 3rd & 12 reads the dig (targets, completion,
  check-down share, first downs, sacks); 3rd & 2 takes the shallow cross; aggressive plan throws the dig behind
  single-high and not against Tampa 2; no back-shoulder ball to a dig and few pull-downs; the seam against
  Cover 2; no -0 in a recording; every coverage runs to a result on both money downs.
- Changed: `tests/regression/phase4-final.test.js`, one regular expression in "play-by-play: ... spot is a yard
  line": a return tackle can read "... at the OWN 27 with a diving stop." and the manner is not part of the spot.
  The assertion on the spot is unchanged and such sentences are now checked (they failed to parse before; none
  occurred on those seeds until the target mix changed).
- No other existing test was changed. No integrity test was touched. `node --test "tests/integrity/*.test.js"`: 98 / 98.
