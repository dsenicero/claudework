# Phase 5 - pass rush / blitz / Mesh / Smash repair (area "rush")

Status: DONE (no commit made). `npm test` 1399 / 1399, integrity 98 / 98, `node scripts/build.mjs` and
`node scripts/smoke.mjs` pass (2 viewports, 117 checks each).
Files changed by this repair: `src/sim/linePlay.js`, `src/sim/qbEval.js`, `src/sim/qbBrain.js`,
`src/offense/concepts.js`, `src/offense/playbuilder.js`, new `tests/regression/phase5-rush.test.js` (7 tests), one
existing test (`tests/line/protection.test.js`, claim kept, below), `DECISIONS.md`, `docs/FORMULAS.md` section 15,
`docs/CALIBRATION.md`, `docs/ARCHITECTURE.md` (one optional key), `index.html` (rebuilt).
Scratch (not in the repository): `/tmp/gl-p5/rushfix/` - `base_cal.txt` / `base.json` (before, n=100), `B_cal.txt`,
`BA_cal.txt`, `BC_cal.txt`, `BCR_cal.txt`, `BCRH_cal.txt` (after each step, n=100, with `.json` rows),
`final_cal.txt` / `final150.json` (after, n=150), `mesh.mjs` + `mesh0.json` / `mesh_final.txt` (Mesh by coverage,
paired), `hot.mjs` (hot throws by the receiver's facing), `pin.mjs` + `pin_on.txt` (the values the regression tests
pin, each mechanism on and off), `bwr.mjs` (the changed line test), `decl.mjs` (who declares whom),
`sweep_base.txt` / `sweep_final.txt` (weak line / weak quarterback sweeps). The investigator's scripts are in
`/tmp/gl-p5/rush/`.

## Result in one paragraph

Four mechanisms are in. Mesh now beats man coverage (64.7% for 5.2 Y/A -> 78.8% for 10.6, 400 snaps) and Cover 0 no
longer leaves the Mike unblocked. The blitz-sack check passes, but only just, and mostly because base calls are
sacked less: blitz 3.9% v base 3.4% (n=150). NOT fixed: blitzes still give up fewer explosives than base calls,
Smash's keyed corner is still never thrown against Cover 2, and the runaway sack rates for a weak line are
unchanged (33% at OL 58). Calibration: explosive plays came into band (5.8 -> 6.2%); completion % (76.4 -> 77.1)
and the sack rate (3.6 -> 3.5%, below its band) both moved slightly the WRONG way.

## Before / after

"Before" is the tree as found (after the qb, zone and attrs repairs). Calibration seeds (`hashSeed(1000, i)`),
`runPlayLight`; +/- is one standard error of the paired difference; "pts" = percentage points of snaps.

Football-logic checks, `node scripts/calibrate.mjs --n 100` before, `--n 150` after:

| check | before (n=100) | after (n=150) |
|---|---|---|
| Blitz: more sacks than base calls | fails, 3.6 v 3.7 | ok, 3.9 v 3.4 |
| Blitz: more explosives than base calls | fails, 5.5 v 5.8 | **fails**, 5.2 v 6.4 |
| Mesh beats man | fails, 64.7% for 5.2 Y/A v 71.6% for 7.0 | ok, 80.2% for 10.7 Y/A v 74.5% for 7.9 |
| Smash beats Cover 2 | ok (corner 17% of targets at 47%) | ok (corner 15% at 60%); the keyed corner (Y) is still 0 of 100 |
| the other five | ok | ok |

Paired, same seeds, n=100 a cell (before -> after all four mechanisms):

| sample | N | yd/play | sacks | INT | explosive | completions |
|---|---|---|---|---|---|---|
| both blitzes | 2,400 | -0.30 +/- 0.11 | +0.33 +/- 0.17 pts (3.58 -> 3.92%) | -0.42 +/- 0.28 | +0.04 +/- 0.26 | -0.4 +/- 0.6 |
| base calls (12 coverages) | 14,400 | +0.40 +/- 0.03 | -0.33 +/- 0.08 pts (3.69 -> 3.36%) | -0.21 +/- 0.08 | +0.52 +/- 0.09 | +1.2 +/- 0.2 |
| everything | 16,800 | +0.30 +/- 0.03 | -0.24 +/- 0.07 pts | -0.24 +/- 0.08 | +0.45 +/- 0.09 | +1.0 +/- 0.2 |

Each mechanism alone, in the order they went in (paired, n=100 a cell):

| mechanism | sample | N | what moved |
|---|---|---|---|
| depth-aware declaration | Cover 0 | 1,200 | pressure 44 -> 27% of snaps; +0.88 +/- 0.21 yd/play; explosive +1.3 +/- 0.5 pts; sacks -0.4 +/- 0.5 pts (no change) |
| | both blitzes | 2,400 | sacks +0.00; -0.25 +/- 0.05 yd/play |
| lane needs eyes | four man coverages | 4,800 | sacks -1.04 +/- 0.19 pts (5.31 -> 4.27%); +0.45 +/- 0.06 yd/play; completions +1.7 +/- 0.3 pts |
| | eight zone coverages | 9,600 | nothing (+0.03 +/- 0.02 yd/play, sacks -0.04 +/- 0.05) |
| rub timing | Mesh, gun 2x2, 150 seeds a coverage | 150 each | yd/play: Cover 1 +2.50 +/- 0.46, Cover 1 Robber +6.55 +/- 0.69, Cover 2 Man +9.30 +/- 0.84, Cover 0 +0.41 +/- 0.58, Tampa 2 +0.91 +/- 0.35, Quarters Match +0.30 +/- 0.11, Cover 2 / Cover 3 +0.06 / +0.02 |
| hot needs eyes | both blitzes | 2,400 | sacks +0.42 +/- 0.13 pts (3.50 -> 3.92%); INT -0.83 +/- 0.26 pts (5.12 -> 4.29%); -0.18 +/- 0.09 yd/play |
| | Cover 0 | 1,200 | sacks +0.25 +/- 0.14 pts; explosive +0.4 +/- 0.2 pts |

Mesh, gun 2x2, 150 seeds a coverage, before -> after: Cover 1 86.1% / 6.4 Y/A -> 94.4% / 9.0; Cover 1 Robber 77.0% /
6.5 -> 87.1% / 14.2 (sacks 8.7 -> 11.3%); Cover 2 Man 36.0% / 3.2 with 20.0% intercepted -> 84.7% / 12.5 with 0.7%;
Cover 0 52.4% / 6.6 -> 54.6% / 7.3 (sacks 4.7 -> 6.0%).

Calibration, stock rosters ("before" is the attrs repair's n=150 run; my own n=100 baseline agrees: 76.5 / 7.6 / 2.9
/ 3.7 / 31 / 2.25 / 5.0 / 5.0 / 5.8):

| | comp % | Y/A | INT % | sack % | pressure % | TTT s | air / comp | YAC | explosive % |
|---|---|---|---|---|---|---|---|---|---|
| band | 58-70 | 6-8.5 | 1.5-4 | 4-9 | 20-40 | 2.4-3.0 | 6-10 | 3.5-6.5 | 6-12 |
| before (n=150) | 76.4 | 7.7 | 2.9 | 3.6 | 32 | 2.26 | 5.0 | 5.1 | 5.8 |
| after (n=150) | 77.1 | 7.9 | 2.7 | 3.5 | 30 | 2.28 | 5.1 | 5.2 | 6.2 |

Out of band after: completion (worse), sacks (worse), time to throw, air yards. Explosive plays are back in band.
By family after: man 74.5% / 7.9 Y/A / 4.7% sacks; blitz 64.8% / 7.1 / 3.9% sacks / 4.2% INT; Cover 0 pressure 28%.

Weak line / weak quarterback (480 snaps a level, Cover 1 / 2 / 3 / Quarters Match x 12 plays x 10 seeds), sack %:

| | before | after |
|---|---|---|
| OL 58 / 66 / 74 / 82 / 90 / stock | 32.9 / 22.7 / 16.9 / 9.4 / 2.7 / 3.3 | 33.1 / 22.9 / 17.1 / 9.4 / 2.7 / 3.3 |
| QB 40 / 55 / 65 / 74 / 85 / stock | 28.8 / 13.3 / 11.5 / 5.4 / 3.3 / 3.3 | 28.8 / 13.3 / 11.5 / 5.4 / 3.3 / 3.3 |

(The quarterback row was 26.7% at 55 and 19.4% at 65 when the investigator measured it on HEAD: the earlier Phase 5
repairs moved it, not this one.)

## What is in the tree

1. `linePlay.js` `DECLARE_BY_DEPTH` (+ `DECLARE_DEPTH_W` 0.5, `declareDist`): the pre-snap protection count ranks box
   defenders by lateral offset + 0.5 x depth off the ball, for the uncovered lineman's pick and for the order backs
   work through. Before, lateral offset alone decided, so a spy or safety 7 yd deep on the centre line was declared
   ahead of a Mike walked up to 2.5 yd. Public alignment only.
2. `qbEval.js` `LANE_NEEDS_EYES` (+ `LANE_AWAY_SPEED` 4 yd/s, `LANE_AWAY_COS` -0.17): in the quarterback's lane scan
   a defender seen running faster than 4 yd/s with the passer more than about 100 degrees off his direction of
   travel gets his body and standing reach where he runs - no slide along the lane, no timed jump. `catch.js`
   already gives a defender who cannot see the ball no tracking; the lane model did not.
3. `qbBrain.js` `RUB_TIMING` (+ `RUB_CARRY_DIST` 6 yd, `RUB_CARRY_SPEED` 3 yd/s, `RUB_CARRY_COS` 0.6, `rubPending`),
   `concepts.js` (Mesh's two crossers carry `rubWith`), `playbuilder.js` (the key survives normalisation): a
   progression entry may name the receiver its route crosses. While the quarterback sees a defender running with
   his crosser he does not start the throw until he has seen the two crossers pass each other. Against zone nobody
   runs with the crosser and nothing changes (median release 1.75 -> 1.77 s).
4. `qbBrain.js` `HOT_NEEDS_EYES` (+ `HOT_EYES_SPEED` 3 yd/s, `backTurned`): in `tryHot` a receiver who is not the
   play's designated hot or check-down is skipped while he runs with the passer outside his field of view - 95
   degrees (perception's default) on his stem, catch.js's 2.7 rad once he is out of his break. Quarterback side
   only: `catch.js` is unchanged.

## Tried and taken out (measured; none of it is in the tree)

| what | result | why it went |
|---|---|---|
| A loose rusher also parts an engaged pair when the body he touches is his own team-mate (`splitGaps`) | stalled inside-linebacker blitzes (under 2 yd/s for 0.5 s) 25% -> 1% on the Cover 0 blitz, 11% -> 0% Cover 0, 13% -> 1% zone blitz (180 rushes each) | blitz sacks 3.6 -> 2.8% (n=100, on top of the declaration change) and `tests/line/protection.test.js` "six rushers against five blockers leaves a free rusher on every seed" fails on seed 33 |
| Rub timing with the throw started one release time early (ball out as the crossers pass) | Cover 1 +1.47 +/- 0.27, Robber +3.94 +/- 0.49 yd/play, but Cover 2 Man 24.7% complete | the crosser is bumped at the mesh after the ball is gone and it is led 1.8 yd in front of him; waiting until he has seen them pass is the version kept |
| Hot throws: one 100-degree rule before and after the break | blitz sacks about 6.4% (Cover 0 blitz 6.7, zone blitz 6.1), zone blitz explosive 8.3% (three coverages, n=100) | it also bars a slant out of its break, when the receiver IS looking; the kept version uses catch.js's own angle after the break |
| Line contest: `REP_SIGMA` 0.16 -> 0.4 | sacks at OL 58 / 74 / 90 / stock 32.3 / 18.1 / 10.0 / 9.4% | stock sack rate above the band, median first win 1.58 s |
| ... with `SHED_EXP` 1.7 -> 1.2 and `LAT_SPAN` 0.5 -> 0.8 | 25.2 / 17.3 / 7.1 / 6.3% | fails integrity rule 11 for `fmv` (time to pressure falls 0.25 s, needs 0.3) and two tests in tests/line ("no coin flip per rep", "every rusher attribute costs time") |
| `SHED_EXP` 1.2 alone | 30.0 / 15.8 / - / 2.3% | suite green, but the stock sack rate falls further below its band and the cliff is the same |
| `REP_SIGMA` 0.26 + `SHED_EXP` 1.3 | 28.3 / 18.1 / - / 5.2% | fails tests/line "every rusher attribute costs time" (`fmv`) |

## Investigator's claims, checked

- (1a) "A free blitzer is never blocked on 58-69% of rushes and gets home on 53 of 1,530": reproduced in kind (never
  engaged 54-71%, got home 0-11 of ~110 per position, 180 rushes each). Traces: an unblocked safety from 6.5 yd
  arrives at 2.1 s, a nickel from 3.5 yd at 2.1 s; the ball is out at 1.35-1.7 s. The rushers' movement is fine.
  "Receivers catch balls they cannot see": NOT the main effect - hot throws with the passer 126-155 degrees off the
  receiver's facing were already 42-48% complete with 13-23% intercepted (n=43 / 63). The quarterback's choice was
  the problem, which is what mechanism 4 changes. `catch.js` was not changed.
- (1b) declaration by lateral offset only: confirmed, fixed (mechanism 1). His measured sack gain (3.3 -> 4.7% on
  Cover 0) did NOT reproduce on this tree: sacks 3.5 -> 3.1%, pressure 44 -> 27%.
- (1c) wedged A-gap blitzer: confirmed (11-25% stalled); his fix works on the stall and lowers blitz sacks, as he
  said. Taken out.
- (2) blitz explosives: part (a) follows from (1); part (b) (the press-man go route is refused when the blitz is
  picked up) not investigated.
- (3) Mesh: timing confirmed and fixed; lane veto confirmed and fixed. Not adopted: a fixed "not before" time from
  route geometry - the quarterback watches the crossers pass instead. Cover 1's "off" technique (nothing to rub):
  not changed. The 20% interceptions on Y against Cover 2 Man are gone (0.7%).
- (4) Smash: re-measured on this tree (100 seeds v Cover 2): the keyed corner (Y) is thrown 0 times; the key now
  says "low" on 47 seeds (attrs repair), on the other 53 the corner is still left a mean 0.57 s before its break.
  NOT worked on.
- (5a) weak line: reproduced (33 / 17 / 3% at OL 58 / 74 / stock). His two-part proposal was not built; four
  constant-only variants are in "Tried".
- (5b) weak quarterback: 13.3% at 55 on this tree (he measured 26.7% on HEAD). Not worked on.

## Changed existing test

`tests/line/protection.test.js` "recognition: blocking awareness sets how fast a blocker takes a rusher who is not
his man": the third pressure look was Cover 0 against man protection. With the depth-aware count that look has no
uncounted rusher any more (time to pressure 2.54 s at awareness 50, 2.56 s at 95), so it is replaced by Cover 0
against `slide_r` protection, where the zone blockers declare nobody (+0.12 s). Same assertion (each look > 0.08 s,
the three together > 0.5 s: 0.13 + 1.14 + 0.12).

## Not fixed (everything I know of in this area)

1. Blitzes give up fewer explosives than base calls (5.2 v 6.4%, n=150). The ball is out at a median 1.63 s for
   3.8 air yards; nothing deep is thrown against either blitz. Four Verticals against the Cover 0 blitz was not
   re-measured.
2. Blitz sacks: 3.9 v 3.4%. The margin is small (the paired gain on blitz snaps is +0.33 +/- 0.17 points, and a
   third of the gap comes from base calls being sacked less). An unblocked rusher still essentially never gets
   home before the ball is out.
3. A blitzing inside linebacker is still wedged between his own two engaged tackles on 11-25% of his rushes.
4. Smash against Cover 2: the keyed corner is never thrown (0 of 100).
5. Weak line: 33% sacks at OL 58, 17% at OL 74 against the stock front; the contest is nearly deterministic in the
   rating ratio. Weak quarterback: 28.8% at 40, 13.3% at 55.
6. Calibration: sack rate 3.5% (band 4-9), completion 77.1% (58-70), time to throw 2.28 s, air yards 5.1 - all out
   of band; the first two slightly worse than before this repair.
7. Mesh may now be too good against man: 12.5 Y/A against Cover 2 Man and 14.2 against Cover 1 Robber (150 seeds),
   12.7% / 10.7% explosive. Robber sacks rose 8.7 -> 11.3%. Mesh against Cover 0 is still 54.6% complete with 9.2%
   intercepted.
8. `rubWith` is set only by the Mesh concept. The offense editor has no control for it (a read added by hand
   has none; whether every editor action keeps the key on existing reads was not checked in the browser). Other rub concepts (Drive, Shallow Cross) do not use it.
9. The hot rule is one-sided: `catch.js` still lets a receiver who is not looking track the ball from his reaction
   time; only the quarterback's choice changed. Only one stock concept (Spacing) designates a hot receiver.
10. QB Anticipation on Mesh (-1.96 +/- 0.52 yd/play in the attrs repair's table) was not re-measured after the rub
    timing change.
