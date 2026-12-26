# Phase 5 - final pass (final engineer)

Tree: working tree of `feat/overnight-prototype` on top of commit `eded392` (nothing committed). This note is the
record of the last pass of Phase 5: what the two verifier passes found, what was confirmed, what was fixed with a
mechanism, what was measured and taken out, and what is still wrong. Scratch scripts and raw outputs:
`/tmp/gl-p5/final/` (`cells.mjs`, `drv.mjs`, `thr.mjs`, `ta.mjs`, `lastdef.mjs`, `calpair.mjs`, `cal_1000.*`,
`cal_52000.*`, `cells_main_final.txt`, `test3.txt`). Three trees are compared throughout, always on the same seeds:

* **HEAD** = commit `eded392` (copy at `/tmp/gl-p5/verify/head`),
* **before** = the working tree as the five Phase 5 repairs left it (copy at `/tmp/gl-p5/final/pre`),
* **final** = the working tree now.

## State

* `npm test`: **1418 tests, 1418 pass, 0 fail** (133 files, 155 s). Integrity 98 / 98, no integrity test touched.
* `node scripts/build.mjs && node scripts/smoke.mjs`: build written (`index.html` = `dist/index.html`, 2,084,988
  bytes), smoke OK (2 viewports, 117 checks each).
* Calibration, 150 seeds a cell, two seed bases (1000 and 52000): see "Calibration" below and `docs/CALIBRATION.md`.

## What was changed (all mechanisms: what a player sees, when he reacts, where he goes)

| # | Change | File / switch | Finding it answers |
|---|---|---|---|
| 1 | A high-low key must stand between the two routes; otherwise nobody is on the short route and the low throw is the read | `src/sim/qbBrain.js` `HIGH_LOW_NEEDS_CONFLICT`, `inConflict()` | Drive v Cover 2 Man sacked on 26-30% |
| 2 | The two closing speeds of a key have to differ by more than he can tell apart (0.6 yd/s) before his feet decide | `HIGH_LOW_CLOSING_MARGIN` | same |
| 3 | The read_progress text and data name the rule that decided (`feet`, `distance`, `no_conflict`) | qbBrain | "the log line is not the rule that decided" |
| 4 | A route with no break is "on its stem" for an unannounced hot throw until its landmark or the entry's `minTime`; the backfield exemption is judged where the receiver will be at the release | `HOT_BREAKLESS_ON_STEM`, `onBreaklessStem()`, `backTurned()` | Four Verticals v Cover 0 blitz intercepted on 24-29% |
| 5 | An OUTLET throw is pulled down when its window closes during the motion and his completion estimate has dropped 20 points since the commit | `PUMP_ON_COLLAPSE`, `PUMP_COMP_DROP` | demo seed is a pick-six |
| 6 | A match defender with no #2 plays his zone and keeps reading: the back to his flat is his, unless a crosser is coming into his hook - then the crosser is | `src/sim/matchRules.js` `ABSENT_KEEPS_READING`, `crosserComing()` | Quarters solo check opens the weak flat |
| 7 | A down lineman stays a counted rusher for 1.0 s unless he is seen dropping out | `src/sim/linePlay.js` `DL_STAYS_DECLARED` | D-line Reaction backwards |

Tests: new `tests/regression/phase5-final.test.js` (7 tests); three existing tests changed, all tightened (below);
the golden digest in `tests/regression/phase5-perf.test.js` re-recorded (intended behaviour change).

## Verifier findings: confirmed or not, and what happened

n = 200 paired seeds `hashSeed(314159, i)` unless stated; "yd" = yards per play.

### Fixed (mechanism + regression test)

**Drive v Cover 2 Man sacks (claims + football).** Confirmed: before 26.0% sacks, pressure 95%, dig 114 targets /
drag 21. The 'auto' key was the free safety 19-23 yd from both catch points, read by his feet as "squats on the
short route". Final: 3.5% sacks (HEAD 3.0%), drag 192 targets, 11.8 yd (HEAD 13.1). Drive over all 14 coverages,
40 seeds each (seeds 1000+): 8.31 -> 8.20 yd, sacks 35 -> 20 of 560.

**Four Verticals v Cover 0 blitz interceptions.** Confirmed: before 49 interceptions in 200 snaps (HEAD 31), the
seam thrown hot 106 times. Cause as the verifier said, plus one he did not see: at 0.85 s the tight end is 0.9 yd
past the line, inside the "a back in the backfield has his head turned" exemption. Final: 10 interceptions in 200
(5%), 0 hot seams before 1.5 s. **Cost: sacks 20 -> 42%** (HEAD 28%), time to throw 4.09 s: with seven rushers and
no receiver looking he has nothing to throw. That is the honest result of calling four verticals with no hot into
an all-out blitz, and it is why the blitz-sack check now passes with room. Not done: counting the man defender with
inside leverage as an undercut threat in the hot evaluation.

**Quarters solo check (Sail / Drive / Flood / Dagger v Quarters Match).** Confirmed: before Sail 18.6 yd with 16.0
after the catch, back on 162 of 200. Cause: the weak apex's "no #2" pre-snap check fired his rule for good, so the
"back to the flat: expand and take him" trigger in the same rule was never read. All four plays measured together:

| play v Quarters Match | HEAD | before | final |
|---|---|---|---|
| Sail | 6.9 yd, YAC 4.6 | 18.6, YAC 16.0 | 5.9, YAC 3.9 |
| Drive | 8.6, YAC 6.9 | 14.8, YAC 13.8 | 6.1, YAC 5.2 |
| Flood | 14.7, YAC 13.2 | 14.0, YAC 12.9 | 4.6, YAC 2.3 |
| Dagger | 14.5, YAC 11.7 | 10.1, YAC 6.0 | 7.6, YAC 4.0 |

Built on the way and replaced: taking the back unconditionally gave Dagger 16.6 yd (seeds 31000, n=150) - the hole
moved to the crosser, exactly as the verifier warned; hence "crosser first". Possible overshoot: Flood 4.6 yd at 72%
complete, and Levels v Quarters Match is sacked on 15% (seeds 31000, n=150; 1.3% before).

**D-line Reaction backwards.** Confirmed with the verifier's `dlrea.mjs` (400 snaps a level): Reaction 25 / 35 / 50
/ 99 gave 36 / 12 / 9 / 7 sacks and 249 / 112 / 88 / 99 pressures. Cause: `markThreats` stopped counting a down
lineman still in his stance at 0.6 s; when he came, his blocker's target clock restarted and the blocker was "not
set". With that change alone: 6 / 3 / 9 / 7 sacks, 83 / 80 / 88 / 99 pressures (stock 9 / 97, as before it). On the
final tree, after the other changes of this pass: 5 / 3 / 6 / 10 sacks, 90 / 89 / 91 / 107 pressures (stock 13 / 99). A 1.5 s
window failed the double-team lab test (`tests/line/contest.test.js`: the idle linemen in that drill stand on the
line and kept their blockers); 1.0 s passes it.

**Demo seed 12345.** Confirmed: interception by SS returned for a touchdown. Final: complete to RB for 9 yd (he
pulls the shallow cross down at 2.75 s: "the window has closed during his motion, 41% / 14%"). Seeds 12345-12364:
17 complete, 1 interception (unchanged counts). The simulation was not tuned to the seed; the rule applies to every
outlet throw. Applied to every throw it was measured and cut back: Mesh v Cover 3 went 6.4 -> 13.9 yd (it pulled
the timing throw down on one noisy look and moved 110 of 150 snaps to the drag behind it).

**Tests loosened (integrity lens).** Confirmed both. Last-defender test: now the demo seed plus the contiguous range
1..120; the aim assertion holds on all 3,942 last-line ticks; 59 seeds reach "closes", 56 close; asserted: at least
40% reach, at most 10% fail, nobody loses more than 1 yd. Smash: see "Not fixed". The wall-clock performance test now
measures CPU time (`process.cpuUsage`), same 5 s claim.

### Confirmed, not fixed

* **Mesh v Cover 3 Buzz**: 2.6 yd, 48% complete, 14% sacks, 18 interceptions in 167 attempts (HEAD 8.0 yd, 0 sacks);
  unchanged by this pass. **Hank v Cover 3 Sky**: 3.1 yd, 55%, 18% sacks, 16 interceptions in 152 (HEAD 5.8 yd,
  3%). Traces: the quarterback commits at 87-91% / 1% and the curl-flat defender undercuts from 4.6-6.2 yd; his
  estimate does not see the trigger coming. The estimate was not changed.
* **Throwaway taken too late**: confirmed. Of the throwaway decisions in 2,560 snaps (8 concepts x 8 coverages, 40
  seeds) 30 of 90 ended in a sack before this pass and 26 of 80 do on the final tree. A rule that throws it away
  while the felt time still covers the motion was built and measured in the middle of the pass (25 of 84 without it,
  25 of 87 with it on that tree): no effect, removed. The cause is the time-to-contact estimate itself (a rusher is
  not felt as free until a reaction time after his shed), not the decision rule.
* **"No read_reject logged when he leaves a read"**: does NOT reproduce. The event is there with type `lane_blocked`
  (an engaged rusher's hand in the lane); a text filter on "block" hides it. `phase5-final.test.js` asserts that
  every read he leaves on the demo seed is logged.
* **Football-logic checks are seed-specific**: confirmed. Reported for two seed bases below.
* **Demo play (Dagger v Cover 3, 1st & 10)**: final 5.2 yd, 23% first downs, 6.0% sacks, pressure 53%, time to throw
  2.95 s, dig thrown 0 of 200 (HEAD 6.6 yd, 30%, 2.0%; before 5.1 yd). Not improved.
* **Four Verticals v Cover 2**: 16.1 yd, 38% explosive, 9 interceptions in 200 (HEAD 6.3 yd). Unchanged.
  **Four Verticals v Cover 3**: 7.5 yd, the back on 200 of 200 (HEAD 10.1). Unchanged.
* **Smash behind a backup line**: 0 -> 5.0% sacks on the test's 60 seeds, 0 -> 4.3% on 300 (HEAD 1.7 -> 38.3%). The
  "+5 points" claim is not met. The assertion is now `>= +4` (was a strict `>`), and the unmet claim is a failing
  expectation in `TODO.md`.
* **Sail v zone blitz**: 25.3% sacks, only 42 attempts in 150 snaps, the same as before this pass (HEAD 11.3%,
  101 attempts); seeds 31000.
* Not re-measured in this pass, so still as the verifiers reported them: 3rd & 12 across 16 concepts (first downs
  26.5 -> 21.9%), check-down 11-13 yd a completion against two-high zone and 86% conversions on 3rd & 12 v Tampa 2,
  H-across motion (11.6 / 17.3 / 16.8 yd v Cover 3 / Cover 6 / Cover 4 drop), Y-jet sacks with the two-look
  confirmation (55.5%), Hank v Cover 3 (16.8-17.9 yd, 97%), Levels v Cover 6, Drive v Cover 1 (17-20 yd, YAC 18-20),
  target share above 85% in 121 of 224 cells, Short Route Running backwards (-0.37 +/- 0.10 yd), the dead ratings,
  Coverage Acceleration / QB Play Recognition / QB Discipline on pressure, Run Blocking tips, the constant gates
  (`HOLD_AGGR`, `ETA_SENSE_FULL_FLOOR`, `flatTriggerSec`, `rubWith` on Mesh only), Pocket Awareness 99 on yards.

## Built, measured and taken out in this pass

* Looking for a second key when the first is out of conflict: found late, often undeclared; Drive against the five
  two-high zones (Cover 2, Tampa 2, Cover 4 drop, Quarters Match, Cover 6; 40 seeds each) 15 -> 44 sacks in 200.
* Reading the pair with no key at all when the key is out: the drag is then read at 1.2 s, before it has crossed,
  and given up on an engaged rusher's hand in the lane; Drive 61 sacks in 560 (35 before), 42 in those five zones.
* Keeping the low route on the progression behind the high one: Smash v Tampa 2 sacked on 15 of 30 (4 before) - when
  the key really squats, the hitch is covered and the look is wasted.
* "Key within 9 yd of both catch points": kills Smash's legitimate read (hitch and corner route are 15 yd apart).
* Pull-down on a collapsed window for every throw (above). Throwaway by the clock (above).
* Weak apex takes the back unconditionally (above). A 1.5 s declared-lineman window (above).

## Calibration (12 plays x 14 coverages x 150 seeds = 25,200 snaps, stock rosters)

| metric | band | HEAD, seed 52000 | before, 52000 | final, 52000 | final, seed 1000 |
|---|---|---|---|---|---|
| Completion % | 58-70 | 75.4 | 76.9 | **77.3** | **77.6** |
| Yards / attempt | 6.0-8.5 | **8.6** | 7.9 | 7.8 | 7.8 |
| Interception % | 1.5-4 | 2.6 | 2.6 | 2.3 | 2.4 |
| Sack % | 4-9 | 4.1 | **3.3** | **3.5** | **3.6** |
| Pressure % | 20-40 | 32 | 29 | 29 | 30 |
| Explosive % | 6-12 | 8.8 | 6.4 | **5.8** | **5.7** |
| Time to throw (s) | 2.4-3.0 | **2.29** | **2.28** | **2.29** | **2.29** |
| Air yards / completion | 6-10 | **5.0** | **5.0** | **5.0** | **5.0** |
| YAC / completion | 3.5-6.5 | 6.4 | 5.2 | 5.0 | 5.0 |

Bold = out of band. Five metrics are out of band on the final tree (completion, sacks, explosive, time to throw, air
yards); HEAD had four (completion, Y/A, time to throw, air yards). Completion is 1.9-2.2 points further out than on
HEAD. Paired on seed 52000, 25,200 snaps (95% intervals):

* final - HEAD: yards / play -0.71 +/- 0.12, sacks -0.59 +/- 0.25 points, interceptions -0.33 +/- 0.23, explosive
  -2.95 +/- 0.38.
* final - before: yards / play -0.15 +/- 0.05, sacks +0.16 +/- 0.13, interceptions -0.35 +/- 0.10, explosive -0.54
  +/- 0.16.
* Blitz snaps (3,600): sacks +1.44 +/- 0.42 points against before, +1.33 +/- 0.58 against HEAD. Most of it is one
  cell: Four Verticals v Cover 0 blitz, 42% sacks.
* Quarters Match (1,800): yards -1.42 +/- 0.42 against before, explosive -3.06 +/- 1.29, sacks +1.33 +/- 0.61.

Football-logic checks, both seed bases:

| check | seed 1000 | seed 52000 |
|---|---|---|
| Man: lower completion than zone | ok, 75.3 v 81.4 | ok, 73.3 v 81.6 |
| Man: more explosives than zone | ok, 7.4 v 5.0 | ok, 6.5 v 5.4 |
| Blitz: more sacks than base | ok, 5.1 v 3.4 | ok, 5.2 v 3.2 |
| Blitz: more explosives than base | **fails**, 5.4 v 5.8 | ok, 6.0 v 5.8 (noise: +0.33 +/- 0.37 paired) |
| Quarters: fewer explosives than Cover 3 | ok, 3.6 v 4.6 | ok, 4.0 v 4.6 |
| Four Verticals stresses Cover 3 more than Cover 4 | ok, Y/A 7.1 v 6.1 | **fails**, 6.9 v 7.1 |
| Smash beats Cover 2 | ok, 7.0 v 5.6 | ok, 7.8 v 5.9 |
| Flood stresses the Cover 3 flat defender | ok (v Cover 2: 13.1) | ok (v Cover 2: 13.5) |
| Mesh beats man | ok, 80.3% for 10.7 | ok, 80.0% for 10.4 |

8 of 9 on each base, with a different check failing on each: the blitz-explosives and Four-Verticals checks are
inside seed noise and should be read as "not established". Before this pass seed 52000 gave 6 of 9. HEAD: 5 of 9.
"Flood stresses the Cover 3 flat defender" passes although Flood gains more against Cover 2 on both bases; the check
is too weak and was not tightened.

## Speed

`perf1.mjs`, separate processes, 400-play warm-up then 1,200 default plays, CPU time, two rounds on a quiet host:
HEAD 123.7 / 125.3 plays/s (33 us a tick, 245 ticks a play); before 126.0 / 129.3; final 126.8 / 128.1 (29.3 us a
tick, 267 ticks a play). Like for like the final tree is about 2% faster than HEAD per play and 11% faster per
tick; plays are 9% longer. The 150 plays/s target is not reached. README's "109 -> about 140" compared a cold
HEAD run with a warm final run and has been replaced by these figures.

## Tests changed in this pass (all keep or tighten the claim; reasons also in DECISIONS.md)

* `tests/regression/phase2-fixes.test.js`, last defender: hand-picked 14 seeds -> the demo seed plus 1..120; aim
  assertion on every tick (3,942 instead of some hundreds); "closes" on at least 90% of reaching seeds, at most 1 yd
  lost on any, at least 40% of seeds reaching (was: at least 4 of 14 reach, all close, with the failing seed left out).
* `tests/sim/engine.test.js`, performance: the same "200 light plays in under 5 s", measured in CPU time.
* `tests/ui-players/edits.test.js`: Smash sacks `>` -> `>= +4`; the demo play's 60-seed strict comparison restored
  next to the 300-seed one.
* `tests/regression/phase5-perf.test.js`: golden digest re-recorded (40d27cbe... -> 8539b89e...), as its header
  prescribes for an intended behaviour change.

## Thin margins and things a later engineer should know

* `HIGH_LOW_CONFLICT_YD` 6, `HIGH_LOW_RANGE_YD` 12, `HIGH_LOW_CLOSING_MARGIN` 0.6, `PUMP_COMP_DROP` 0.2,
  `CROSSER_*` and the 1.0 s lineman window are constants; no rating scales them.
* The crosser the weak apex takes is named "far-side #N" in the log (he has no number on the apex's own side).
* `crosserComing` reads position groups (WR / TE / RB / FB), which are public, and perceived positions only.
* The outlet pull-down can cost a sack: the demo play's sack rate is 6.0% (5.5% before, 2.0% on HEAD).
* Drive v Cover 2 (zone) gave the same yards and sacks as before on 40 seeds when the high-low change went in: the
  key there is also out of conflict and the low throw was already the answer.
