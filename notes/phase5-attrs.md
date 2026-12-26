# Phase 5 - rating effects repair (area "attrs")

Status: DONE (no commit made). `npm test` 1392 / 1392, integrity 98 / 98, `node scripts/build.mjs` and
`node scripts/smoke.mjs` pass.
Files: `src/sim/qbBrain.js` (the only source file this repair changes), new `tests/regression/phase5-attrs.test.js`
(7 tests), two existing tests (claims kept, below), `DECISIONS.md`, `docs/FORMULAS.md` section 14,
`docs/CALIBRATION.md`, `index.html` (rebuilt).
Scratch (not in the repository): `/tmp/gl-p5/attrs/` - `h.mjs` (paired-seed sweep harness, the investigator's),
`primary.json` (the seven experiments), `base.out` / `final.out` / `final2.out` (before / after), `byplay.mjs` +
`ant_base.json` / `ant_final.json` / `prc_final.json` (by play), `cal_final.txt` (calibration, 150 seeds; "before" is
`/tmp/gl-p5/zone/final_cal.txt`), `etad2.mjs` (felt time to contact against the real one), `antd.mjs` / `antn.mjs` /
`antm.mjs` (anticipation by commit type, traces), `hl.mjs` (high-low picks), `sep.mjs` (separation after cuts),
`pin.mjs` (the values the regression tests pin), `hot.mjs`, `t1215.mjs` / `t1215b.mjs` (the two changed tests),
`npm1.txt` - `npm3.txt`.

## Result in one paragraph

Two mechanisms are in, both in the quarterback's brain. QB Anticipation is no longer clearly backwards (-0.50 ->
-0.17 yd/play) and QB Pocket Awareness now moves sacks three times as much (-0.8 -> -2.6 points) but still not
yards. Defenders' Play Recognition in zone is no longer backwards on pressure and takes 2.9 points off completions,
with no measurable effect on yards. NOT fixed: Man Coverage, receivers' route running, coverage defenders'
Acceleration (a mechanism for each of the first two was built, measured and taken out). Calibration is WORSE: the
sack rate fell from 4.6 to 3.6% (below its 4-9 band) and completion rose from 75.3 to 76.4%.

## Before / after

25 v 99 on identical seeds per arm, 12-play calibration mix, `runPlayLight`; +/- is one standard error of the paired
difference; "pts" = percentage points of snaps. "Before" is the tree as found (after the "qb" and "zone" repairs).

| experiment | N / arm | | yd/play 99-25 | completions | INT | sacks | pressure |
|---|---|---|---|---|---|---|---|
| D1 cover players' Play Recognition, 7 zone coverages | 1,680 | before | -0.04 +/- 0.21 | -2.0 +/- 1.1 pts | +0.5 +/- 0.4 | -0.4 +/- 0.5 | -2.2 +/- 0.9 |
| | 3,360 | after | -0.07 +/- 0.14 | -2.9 +/- 0.7 | +0.4 +/- 0.3 | +0.4 +/- 0.3 | -0.4 +/- 0.6 |
| D2 cover players' Man Coverage, 4 man coverages | 1,632 | before | -0.04 +/- 0.14 | -2.8 +/- 0.9 | -0.1 +/- 0.4 | +0.2 +/- 0.5 | +0.4 +/- 0.5 |
| | 1,632 | after (nothing shipped) | -0.11 +/- 0.14 | -2.0 +/- 0.9 | -0.2 +/- 0.4 | +0.7 +/- 0.5 | +0.2 +/- 0.5 |
| D3 receivers' srr+mrr+drr, all 14 | 1,680 | before | +0.17 +/- 0.14 | +0.5 +/- 0.7 | -0.2 +/- 0.3 | -0.1 +/- 0.4 | +0.1 +/- 0.5 |
| | 1,680 | after (nothing shipped) | +0.22 +/- 0.13 | +0.4 +/- 0.7 | -0.2 +/- 0.3 | -0.2 +/- 0.3 | +0.2 +/- 0.4 |
| D3b same, 4 man coverages | 1,632 | before | +0.16 +/- 0.14 | +0.7 +/- 0.8 | -0.7 +/- 0.4 | -0.4 +/- 0.5 | -0.1 +/- 0.5 |
| | 1,632 | after (nothing shipped) | +0.26 +/- 0.14 | +0.9 +/- 0.8 | -0.6 +/- 0.3 | -0.3 +/- 0.4 | +0.4 +/- 0.5 |
| D4 QB Pocket Awareness, all 14 | 1,680 | before | -0.01 +/- 0.10 | -1.2 +/- 0.6 | +0.2 +/- 0.2 | -0.8 +/- 0.4 | -0.1 +/- 0.3 |
| | 3,360 | after | +0.01 +/- 0.09 | +0.1 +/- 0.4 | +0.2 +/- 0.2 | -2.6 +/- 0.3 | -1.6 +/- 0.3 |
| D5 QB Anticipation, all 14 | 3,360 | before | -0.50 +/- 0.12 | -2.0 +/- 0.6 | +0.4 +/- 0.2 | +0.4 +/- 0.3 | -1.7 +/- 0.6 |
| | 3,360 | after | -0.17 +/- 0.10 | -0.2 +/- 0.5 | +0.4 +/- 0.2 | -0.8 +/- 0.3 | -2.4 +/- 0.5 |
| D6 cover players' Acceleration, all 14 | 1,680 | before | -0.15 +/- 0.23 | +1.1 +/- 1.2 | +0.1 +/- 0.4 | -1.3 +/- 0.6 | -4.4 +/- 1.0 |
| | 1,680 | after (nothing shipped) | -0.31 +/- 0.22 | -0.5 +/- 1.2 | 0.0 +/- 0.4 | -0.8 +/- 0.5 | -3.2 +/- 1.0 |

The 1,680-snap runs are the first half of the 3,360-snap seeds. On those alone Anticipation went -0.62 +/- 0.17 ->
-0.30 +/- 0.15, Pocket Awareness sacks -0.8 +/- 0.4 -> -2.2 +/- 0.4 pts, Play Recognition -0.04 +/- 0.21 -> -0.16 +/- 0.19.

Pocket Awareness by level, N=3,360, after: sacks 5.7 / 5.4 / 4.5 / 3.1% at 25 / 60 / 92 / 99 (before: 5.5 -> 4.6%
at 25 -> 99, N=1,680); throw-aways 2.4 / 2.4 / 3.1 / 4.5%; yd/play 7.02 / 6.97 / 7.01 / 7.03.

Anticipation by play (N=280 each), yd/play 99-25:

| play | before | after |
|---|---|---|
| Drive | -3.82 +/- 0.59 (sacks 5 v 39) | -0.04 +/- 0.16 (sacks 25 v 24) |
| Mesh | -1.96 +/- 0.52 | -1.96 +/- 0.52 |
| Smash | +1.29 +/- 0.35 | -0.01 +/- 0.26 |
| Shallow Cross | -0.12 +/- 0.35 | +1.35 +/- 0.31 |
| Mills | -0.68 +/- 0.72 (INT 8 v 22) | -0.80 +/- 0.71 (INT 8 v 22) |
| Stick | -0.46 +/- 0.43 | -0.46 +/- 0.43 |
| Dagger | +0.40 +/- 0.25 | +0.40 +/- 0.25 |
| the other five | within +/- 0.35 | within +/- 0.25 |

Worse in that table: on Drive the Anticipation-25 quarterback is now sacked 25 times instead of 5 (both ratings now
make the same read; the old 25 arm happened to read "sinks" 75 of 78 times). Smash no longer gains with Anticipation.

Calibration, `node scripts/calibrate.mjs --n 150` (25,200 snaps, stock rosters):

| | comp % | Y/A | INT % | sack % | pressure % | TTT s | air / comp | YAC | explosive % |
|---|---|---|---|---|---|---|---|---|---|
| band | 58-70 | 6-8.5 | 1.5-4 | 4-9 | 20-40 | 2.4-3.0 | 6-10 | 3.5-6.5 | 6-12 |
| before | 75.3 | 7.6 | 3.0 | 4.6 | 34 | 2.28 | 5.1 | 4.9 | 6.0 |
| after | 76.4 | 7.7 | 2.9 | 3.6 | 32 | 2.26 | 5.0 | 5.1 | 5.8 |

Out of band after: completion, sacks (new), TTT, air yards, explosive plays. Every one of them moved the wrong way.
The same four football-logic checks fail (blitz sacks 3.5 v 3.6, blitz explosives, quarters v Cover 3 explosives 4.7
v 4.5, Mesh v man). By play: Drive sacks 13.8 -> 6.4% and completion 72.2 -> 80.7%; Smash sacks 5.6 -> 3.2%,
completion 83.9 -> 88.8%. By family: Cover 2 / Tampa 2 / Cover 6 sacks 5.3 -> 2.3%, Cover 4 / Quarters 4.0 -> 2.1%.

## What is in the tree

1. `qbBrain.js` `HIGH_LOW_BY_FEET` (+ `HIGH_LOW_DECLARED_SPEED` 1.5 yd/s, `HIGH_LOW_HOLD_SEC` 0.35 s): the high-low key
   is read from the key defender's perceived velocity - "sinks" when he is closing on the high route's catch point
   faster than on the low route's. A key seen slower than 1.5 yd/s is watched 0.35 s longer; after that the old
   distance rule decides. Before, the distance alone decided at one instant, and it flipped with the defender's
   Play Recognition (a later drop looked like a squat) and with the passer's own Anticipation (the high route's
   imagined catch point moved: the same safety was 6.6 or 10.3 yd "from the high").
2. `qbBrain.js` `ETA_ANTICIPATES_BURST` (+ `ETA_FLOOR` 4.5, `ETA_FLOOR_MIN` 2, `ETA_SENSE_FULL_FLOOR` 0.92,
   `ETA_GENERIC_ACCEL` 8, `ETA_GENERIC_TOP` 7.5, exported `burstEta(dist, closing, age)`; `seeDefender` now also
   returns the observation's age): the closing speed he assumes for a loose rusher rises with pocket sense from 2
   to 4.5 yd/s (the old fixed value, reached at sense 0.92); above 0.92 the estimate blends toward a kinematic one
   with a generic acceleration over his own perception lag. The stock quarterback (sense 0.91) is left at the old
   rule on purpose (see "Tried").

## Tried and taken out (measured; none of it is in the tree)

| what | result | why it went |
|---|---|---|
| Man skill sets the depth over the top in the man run phase, `1.0 + swing x (1 - 2 x manSkill)`, swing 0.5 | D2 -0.23 +/- 0.16 yd, completions -4.2 +/- 1.0 pts, sacks +1.3 +/- 0.5 (N=1,632) | No swing both helped and kept the suite green. tests/integrity + tests/coverage by swing: 0.6 fails the bite lab; 0.5, 0.45, 0.35 fail the Quarters banjo lab (the safety passes the switch 1.2 s late); 0.45 also fails rule 11 "ctc" and "rrc"; 0.4 fails "ctc" (7.857 v 8); 0.3 passes all and measures -0.15 +/- 0.11 yd, -2.7 +/- 0.6 pts v -0.09 +/- 0.10, -2.1 +/- 0.6 with it off (N=3,216): no measurable gain |
| Man skill scales the backpedal cushion (`PEDAL_MIN_GAP` +/- 1.5 or 2.2 yd) | bit-identical at Man Coverage 99 | he opens his hips before the cushion is down to it; and it tipped integrity rule 4 from 3 to 5 forced throws of 30 (limit 4) |
| Brake "tell": the man defender's recognition window after a break shortened by the time he has watched his man below 70% of the stem's top speed | D3b +0.14 +/- 0.13, D3 +0.02 +/- 0.11 | separation 0.9 s after a sharp cut fell 3.87 -> 3.62 yd at route running 25 and 3.88 -> 3.67 at 99 (~690 breaks an arm): the same for both, because the rating changes the exit / entry speed of a cut only 0.63 -> 0.67 and the plant 0.07 -> 0.03 s |
| Extra projected window for a pre-break throw (1.0 / 2.0 yd) | Anticipation -0.15 / -0.21, Mesh -2.0 / -2.3 | no effect |
| Pocket sense weights the kinematic estimate for everybody (`eta = naive + sense x (burst - naive)`) | Pocket Awareness sacks -1.7 +/- 0.3 pts (4.5 -> 2.8%), N=3,360 | stock sack rate in calibration 4.1 -> 2.6% on 50 seeds (stock sense is 0.91); replaced by the version above (4.0%) |

## Investigator's claims, checked

- Defect 1 (Play Recognition backwards on yards / pressure / sacks): on the tree as found it was no longer backwards
  on yards (-0.04 +/- 0.21; he measured +0.44 on HEAD), still on pressure. "100% through the zone read step": not
  re-run. "Prototype B is not sufficient": consistent. Prototype C not built.
- Defect 2 (Man Coverage dead): reproduced. His proposed fix is the first row of "Tried".
- Defect 3 (route running dead): reproduced. His proposed fix (a brake tell) is the third row: the tell exists but
  does not differ by rating.
- Defect 4 (Pocket Awareness): reproduced (-0.8 +/- 0.4 pts of sacks, no yards). "Estimate about twice too long":
  it is 0.13 s long over the last 0.4 s (0.27 felt at 0.15 real); the cause he inferred (acceleration) is right -
  the closing speed the passer sees is 2.3 yd/s when the real one is 3.7. Also found: on 63% of sacks the sacker is
  not registered as a free rusher at all 0.4 s before the sack (his "engaged" flag is a reaction time old). That
  part was not changed.
- Anticipation "estimate 83% v 75% actual, let defenders react during the flight": NOT reproduced on this tree (84%
  completed v 86% estimated on 164 throws). The loss was the high-low read on Drive (-3.8 yd/play) and Mesh.
- Coverage Acceleration "same pattern as Play Recognition": not investigated; still -3.2 +/- 1.0 pts of pressure.
- Press / Release, Blocking Awareness, Deep Accuracy and the "not measurable" list: not worked on.

## Not fixed (everything I know of in this area)

1. Man Coverage: no effect on yards (-0.11 +/- 0.14), -2.0 pts of completions. The rating still reaches only the hip
   turn and the bite length.
2. Route running (srr / mrr / drr): +0.22 +/- 0.13 (all), +0.26 +/- 0.14 (man) - at most a weak effect. The rating
   moves a cut's exit speed by 0.9 yd/s and its plant by 0.04 s and nothing downstream uses more than that.
3. Coverage defenders' Acceleration: lowers the pressure rate by 3.2 +/- 1.0 pts (wrong way); not investigated.
4. Defenders' Play Recognition in zone: no measurable effect on yards (-0.07 +/- 0.14); still the wrong way on
   Levels (+2.01 +/- 0.63), Shallow Cross (+1.44 +/- 0.37) and Four Verticals (+1.39 +/- 0.56). The cause the
   investigator named (a later, shallower dropper is nearer the shallow throw) is untouched.
5. QB Anticipation: still -0.17 +/- 0.10 overall and -1.96 +/- 0.52 on Mesh (the 99 quarterback throws Y on time for
   5 yd; the 25 quarterback moves on and hits H's drag for 12-15). On Mills the 99 quarterback is intercepted 22
   times v 8 in 280 snaps: his anticipation throws to the dig go into 1.3-2.8 yd windows he rates at 46-91%.
6. Pocket Awareness does not move yards (+0.01 +/- 0.09). Between 25 and 60 it barely moves sacks (5.7 v 5.4%);
   most of the effect is between 92 and 99.
7. The stock quarterback's time-to-contact estimate is still about 0.13 s long, by decision; `ETA_SENSE_FULL_FLOOR`
   0.92 was chosen so that the stock sack rate did not fall further, not measured from anything.
8. A rusher who has just shed is not felt until the passer's reaction time has passed and the rusher is seen
   closing at 1 yd/s or more: 63% of eventual sackers are not registered 0.4 s before the sack. No rating changes that.
9. Calibration: sack rate 3.6% (band 4-9; 4.6 before), completion 76.4% (75.3), TTT 2.26 s, air yards 5.0, explosive
   5.8% - all out of band and all slightly worse. Quarters Match is sacked on 1.3%, Cover 6 on 1.7%.
10. The high-low read now picks the low route on about two reads in three (Drive 49 of 78, Smash 67 of 78): the high
    route of these concepts is still rarely the better throw in this engine, so the read mostly feeds the short
    game. Drive gains 9.8 yd / attempt in calibration (9.2 before).
11. Smash behind a backup line against an elite rush: sacks 38% -> 5% of snaps (yards 2.5 -> 8.6 a play); Flood
    0%. Line quality hardly shows on a quick high-low throw now.
12. `HIGH_LOW_DECLARED_SPEED` and `HIGH_LOW_HOLD_SEC` are constants: no rating (processing, Play Recognition of the
    quarterback) scales how soon he trusts the key's feet.
13. Not swept or not worked on: Press and Release (unused: the stock coverages do not press), Blocking Awareness,
    QB Deep Accuracy, DL Pursuit, QB Discipline, Recovery Speed, defenders' Discipline, Route Recognition, and the
    ratings the investigator did not sweep (QB Speed, receivers' and defenders' Strength, defenders' Stamina, DL
    Speed / Agility / Tackling, OL Agility / Awareness).
14. Integrity margins seen while scanning (unchanged in the shipped tree, but one play wide): rule 11 "ctc" and
    "cit", rule 4 (3 forced throws of 30, limit 4), the Quarters banjo lab in `tests/coverage/match.test.js`.

## Tests

- New: `tests/regression/phase5-attrs.test.js` (7 tests, about 12 s): constants; Anticipation 25 v 99 on Drive (yards,
  sacks, number of "squats" reads); the stock read on Drive and Smash; a high-low read is still made and never
  before 0.6 s; `burstEta` shape (shorter than the old rule for a rusher just off his block, no bias at speed,
  monotone); Pocket Awareness 25 v 99 sacks and throw-aways on 350 paired snaps; determinism and JSON round trip.
  Thresholds sit between the values with each mechanism off and on (`/tmp/gl-p5/attrs/pin.mjs`).
- Changed, claims kept or tightened (reasons in DECISIONS.md "Phase 5 - rating effects"):
  - `tests/ui-offense/edits.test.js` "hot route": 36 seeds and >= 3 changed recordings instead of 12 seeds and >= 1
    (the tag changes 5 of the first 40 seeds before and after; the one inside the first 12 moved out).
  - `tests/ui-players/edits.test.js` "edits change a seeded simulation outcome distribution": the "> 5 points more
    sacks behind a backup line on a slow-developing concept" claim moved from Smash (now 0 -> 5.0%, a tie with the
    threshold) to Four Verticals (0 -> 23.3%); Smash keeps "> 10 points more pressure" and a strict "more sacks".
- No integrity test was touched. `node --test "tests/integrity/*.test.js"`: 98 / 98.

## Process note

One command of mine tried `git checkout -- tests/coverage/match.test.js` to undo a temporary debug print; the
permission system refused the whole command, so nothing ran and nothing was changed (verified with `git status`
and a grep). Debugging continued on a copy of the test under `/tmp/gl-p5/attrs/tcopy/`. No git command that
changes the repository was executed.
