# Calibration

**Read this first.** Every number on this page is a *simulated estimate* produced by this model. Nothing here has
been fitted to, or validated against, NFL tracking or play-by-play data. The "target bands" are coarse sanity
ranges for a generic pass-heavy sample, chosen by hand; landing inside a band means "not obviously absurd", not
"accurate". Several numbers are still outside their band and are listed as such below.

## How it is measured

```
node scripts/calibrate.mjs --n 150 --matrix          # 12 plays x 14 coverages x 150 seeds = 25,200 snaps
node scripts/calibrate.mjs --n 150 --profile average # same matrix, one roster profile (see below)
node scripts/trace.mjs --concept shallow_cross --coverage cover1 --seed 755540166 --ascii --defense
```

* Plays: dagger, mesh, four_verticals, stick, smash, flood, y_cross, levels, shallow_cross, spacing, mills, drive.
* Coverages: cover0, cover1, cover1_robber, cover2, cover2_man, tampa2, cover3, cover3_buzz, cover3_sky,
  cover4_drop, quarters_match, cover6, cover0_blitz, zone_blitz.
* 1st & 10 at the offense's 35, pass plays only, no play action, no situational football. Every play / coverage
  pair has equal weight, which no real game plan has (two all-out blitzes are 1/7 of the sample).
* Deterministic: a row depends only on (play, coverage, profile, seed).
* Definitions: completion %, Y/A, INT % are per attempt (throwaways count as attempts); sack % per dropback;
  pressure = a pressure event on the snap; TTT = snap to release on throws; explosive = gain of 20+; drop % is
  of catchable balls; Sep = nearest defender at the catch.

The stock rosters are stars on both sides (skill positions 85-95, QB accuracy 82-91). The bands describe an
average roster, so the matrix is also run with the `average` profile: QB, receivers, coverage players and both
lines set to 74 in the ratings the other profiles touch.

## Result (150 seeds per cell, after the Phase-2 audit repairs)

| metric | band | stock rosters | `average` profile (74s) |
|---|---|---|---|
| Completion % | 58-70 | 68.2 | 61.4 |
| Yards / attempt | 6.0-8.5 | **9.0** (high) | **8.9** (high) |
| Interception % | 1.5-4 | **4.1** (high) | 3.0 |
| Sack % | 4-9 | 6.0 | 5.2 |
| Pressure % | 20-40 | **41** (high) | 39 |
| Time to throw (s), mean / median | 2.4-3.0 | 2.48 / 2.58 | 2.83 / 2.88 |
| Air yards per completion | 6-10 | 6.4 | **5.9** (low) |
| YAC per completion | 3.5-6.5 | **6.8** (high) | **8.5** (high) |
| Drop % of catchable | 2-6 | 3.8 | 5.9 |
| Explosive % (20+) | 6-12 | 11.5 | **12.3** (high) |
| Touchdown % | < 3 | 1.3 | 2.1 |
| Throwaway % | - | 4.4 | 11.1 |

Out of band with the stock rosters: yards / attempt (9.0), YAC (6.8), and - marginally - interception % (4.1) and
pressure % (41). Before the Phase-2 repairs six stock numbers were out of band (completion 71.8, Y/A 8.8, TTT 2.35,
air yards 5.7, YAC 6.6, explosive 12.2); completion %, time to throw, air yards and explosive % are now inside,
interception % and pressure % moved just outside. Nothing was adjusted at the outcome level.

Stock rosters by coverage family:

| family | Comp % | Y/A | INT % | Sack % | Pressure % | Expl % | TTT | Air | YAC | Sep (yd) |
|---|---|---|---|---|---|---|---|---|---|---|
| man (cover1, robber, cover0, 2-man) | 61.0 | 9.3 | 3.7 | 9.8 | 51 | 15.5 | 2.62 | 7.3 | 8.0 | 3.3 |
| two-deep zone (cover2, tampa2, cover6) | 68.3 | 9.6 | 4.5 | 6.1 | 32 | 13.1 | 2.65 | 7.9 | 6.2 | 4.4 |
| three-deep zone (cover3, buzz, sky) | 78.1 | 9.4 | 3.3 | 2.0 | 24 | 11.4 | 2.55 | 6.5 | 5.6 | 4.6 |
| quarters (cover4_drop, quarters_match) | 75.6 | 8.8 | 3.2 | 6.1 | 33 | 7.8 | 2.64 | 5.1 | 6.6 | 5.2 |
| blitz (cover0_blitz, zone_blitz) | 59.3 | 7.2 | 6.8 | 4.4 | 66 | 4.7 | 1.61 | 3.6 | 8.5 | 4.9 |

Stock rosters by coverage:

| coverage | Comp % | Y/A | INT % | Sack % | Prs % | Expl % | TTT | Air | YAC |
|---|---|---|---|---|---|---|---|---|---|
| cover0 | 62.9 | 9.2 | 3.7 | 5.7 | 49 | 9.5 | 1.85 | 5.0 | 9.6 |
| cover1 | 60.6 | 10.7 | 4.3 | 9.3 | 49 | 21.3 | 2.82 | 8.6 | 9.0 |
| cover1_robber | 59.3 | 8.8 | 3.7 | 10.4 | 46 | 17.4 | 2.80 | 8.5 | 6.3 |
| cover2 | 64.1 | 9.4 | 5.5 | 6.4 | 35 | 15.5 | 2.70 | 8.3 | 6.3 |
| cover2_man | 61.0 | 8.7 | 2.9 | 13.8 | 59 | 13.7 | 3.06 | 7.4 | 6.8 |
| tampa2 | 68.8 | 9.9 | 3.7 | 7.2 | 29 | 12.8 | 2.56 | 8.7 | 5.7 |
| cover3 | 76.2 | 10.2 | 3.4 | 1.7 | 23 | 13.7 | 2.53 | 7.0 | 6.5 |
| cover3_buzz | 81.2 | 9.3 | 2.9 | 2.0 | 23 | 8.7 | 2.50 | 6.0 | 5.5 |
| cover3_sky | 76.9 | 8.7 | 3.5 | 2.4 | 26 | 11.9 | 2.61 | 6.5 | 4.7 |
| cover4_drop | 76.2 | 8.3 | 3.2 | 6.1 | 33 | 5.4 | 2.65 | 5.1 | 5.8 |
| quarters_match | 75.0 | 9.3 | 3.2 | 6.0 | 33 | 10.2 | 2.63 | 5.1 | 7.4 |
| cover6 | 71.8 | 9.6 | 4.3 | 4.8 | 33 | 11.0 | 2.71 | 7.0 | 6.4 |
| cover0_blitz | 49.5 | 5.7 | 9.4 | 5.6 | 52 | 5.2 | 1.60 | 2.6 | 9.0 |
| zone_blitz | 68.9 | 8.6 | 4.1 | 3.1 | 80 | 4.2 | 1.62 | 4.3 | 8.2 |

Stock rosters by play:

| play | Comp % | Y/A | INT % | Sack % | Expl % | TTT | Air | YAC |
|---|---|---|---|---|---|---|---|---|
| dagger | 71.7 | 9.3 | 4.0 | 3.7 | 8.5 | 2.77 | 5.7 | 7.3 |
| mesh | 77.9 | 11.6 | 1.7 | 6.0 | 12.9 | 2.40 | 5.3 | 9.7 |
| four_verticals | 68.8 | 6.3 | 2.9 | 7.9 | 4.8 | 2.87 | 3.3 | 5.9 |
| stick | 73.1 | 10.3 | 2.9 | 8.5 | 8.3 | 2.15 | 5.5 | 8.6 |
| smash | 71.0 | 7.1 | 6.3 | 4.0 | 6.9 | 2.36 | 6.0 | 3.9 |
| flood | 68.0 | 10.5 | 2.9 | 2.2 | 12.4 | 2.35 | 7.1 | 8.4 |
| y_cross | 61.5 | 6.6 | 3.3 | 7.0 | 6.9 | 2.63 | 5.4 | 5.3 |
| levels | 67.7 | **16.0** | 3.3 | 5.1 | **43.0** | 2.50 | 18.3 | 5.3 |
| shallow_cross | 75.4 | 10.4 | 3.6 | 3.6 | 12.1 | 2.25 | 6.2 | 7.6 |
| spacing | 65.2 | 5.5 | 4.3 | 8.3 | 3.9 | 2.30 | 2.7 | 5.7 |
| mills | 54.5 | 5.2 | **10.3** | 6.2 | 4.6 | 2.85 | 5.6 | 4.0 |
| drive | 63.4 | 9.2 | 4.1 | 9.8 | 13.3 | 2.36 | 5.4 | 9.1 |

Target depth (stock): 6.7% behind the line, 70.4% at 0-9 yd, 16.1% at 10-19 yd, 6.8% at 20+; mean intended air
yards 6.9. Throws by decision type: on-schedule read 54% (74% complete, 3.7% INT), hot 20% (69%, 5.9%),
outlet 15% (68%, 3.8%), anticipation 8% (70%, 7.9%), on the run 1%, forced 1%. Time to pressure on pressured
snaps: mean 2.35 s (33% under 2.0 s).

The quarterback's own estimates against what happened (stock): throws he rated 0-2% interception risk AT THE
RELEASE were intercepted 0.9% of the time, 2-5% 3.1%, 5-8% 2.2%, 8-12% 3.7%, above 12% 11.7%. By his estimate
when he COMMITTED: 3.3% / 5.3% / 2.9% / 6.9% / 10.6% - the picture still changes a lot during the throwing motion
(defenders read the wind-up), and 25% of throws leave his hand with his own estimate above 12%.

## Football-logic checks (stock rosters)

| check | result |
|---|---|
| Man: lower completion % than zone | ok - 61.0 vs 73.9 |
| Man: more explosives than zone | ok - 15.5 vs 11.2 |
| Blitz: more sacks than base calls | **FAILS** - 4.4 vs 6.3 (was ok, 8.3 vs 4.3, before Phase 2: see residual 4) |
| Blitz: more big plays than base calls | **FAILS** - 4.7 vs 12.6 explosive |
| Quarters strong deep (fewer explosives than Cover 3) | ok - 7.8 vs 11.4 (average profile: **fails**, 12.1 vs 12.0) |
| Cover 3 weak underneath (seams / curls / flats) | ok in direction, overdone - 78.1% complete |
| Cover 2 gives up hole shots / is thrown over | partly - INT 4.5%, air yards highest of any family (7.9) |
| Four Verticals stresses Cover 3 more than Cover 4 | ok on Y/A (9.1 vs 8.2), not on explosives (2.7 vs 6.0) |
| Smash beats Cover 2 | weak - corner route 36% of targets vs Cover 2 (34% vs Cover 3) at 56% either way; Y/A 7.3 vs 10.7 against Cover 3 |
| Flood stresses the Cover 3 flat defender | ok - 72.7% for 8.3 Y/A |
| Mesh beats man | ok with stock rosters (73.0% / 8.9 Y/A vs 61.0% / 9.3); **fails** with the `average` profile (38.9% / 7.4 vs 52.8% / 9.5) |

## Attribute sensitivity (one group changed, everything else stock; profiles re-run at 60 seeds per cell)

| profile | Comp % | Y/A | INT % | Sack % | Prs % | Expl % | TD % | TTT | Air | YAC | Drop % |
|---|---|---|---|---|---|---|---|---|---|---|---|
| stock (150 seeds) | 68.2 | 9.0 | 4.1 | 6.0 | 41 | 11.5 | 1.3 | 2.48 | 6.4 | 6.8 | 3.8 |
| elite_qb (QB ratings 93) | 70.7 | 9.4 | 4.8 | 4.1 | 34 | 11.2 | 1.5 | 2.39 | 6.1 | 7.2 | 3.4 |
| poor_qb (QB ratings 55) | 56.2 | 6.2 | 2.6 | 24.3 | 62 | 5.3 | 0.5 | 2.57 | 3.9 | 7.1 | 4.1 |
| elite_wr (receiver ratings 93) | 68.9 | 9.9 | 4.3 | 7.2 | 43 | 13.1 | 2.5 | 2.50 | 6.8 | 7.6 | 2.8 |
| elite_db (coverage ratings 93) | 66.2 | 7.3 | 6.0 | 7.0 | 43 | 8.0 | 0.4 | 2.48 | 6.3 | 4.8 | 2.9 |
| elite_ol (OL ratings 93) | 69.1 | 9.2 | 4.3 | 3.2 | 27 | 12.5 | 1.3 | 2.52 | 6.5 | 6.8 | 3.5 |
| elite_dl (DL ratings 93) | 67.0 | 8.3 | 3.8 | 14.9 | 74 | 7.7 | 1.0 | 2.32 | 5.7 | 6.7 | 3.8 |
| poor_ol (OL ratings 58) | 57.7 | 7.0 | 2.2 | 43.0 | 94 | 2.9 | 0.5 | 1.98 | 4.6 | 7.4 | 4.2 |
| poor_db (coverage ratings 58) | 78.0 | 23.8 | 1.5 | 6.8 | 41 | 33.7 | 24.5 | 2.56 | 6.4 | 24.0 | 3.5 |

Reading it:

* **QB.** Elite vs poor: +14.5 points of completion, +3.2 Y/A, 20 points fewer sacks. The poor-QB sack rate
  (24%) is far too high: a 55 QB spends about 0.45 s per read and rarely gets through a progression, and since
  Phase 2 he also pulls the ball down when a defender drives on his throw. Interception % still does not rise
  as the QB gets worse (elite 4.8, poor 2.6): a poor QB's mistakes come out as sacks, throwaways and
  incompletions. That link is wrong in direction and was not fixed.
* **Receivers vs secondary.** Elite receivers: +0.9 Y/A, +1.6 explosive, drops 3.8 -> 2.8. Elite secondary:
  -2.0 completion, -1.7 Y/A, INT 4.1 -> 6.0, explosives 11.5 -> 8.0, YAC 6.8 -> 4.8. Directions are right;
  completion % responds weakly to both because most throws are short and open.
* **Lines.** Elite OL: sacks 6.0 -> 3.2, pressure 41 -> 27. Elite DL: sacks 14.9, pressure 74.
* **Blowouts.** `poor_ol` (43% sacks, 94% pressure) and `poor_db` (24.5% touchdowns, 24.0 YAC) are runaway
  results, worse than before Phase 2 (28.6% sacks / 17.9% touchdowns). Both put a 58-rated group, speed
  included, against 85-95 opponents; the model has no floor there.

## What changed in the Phase-2 audit pass (mechanisms, no outcome-level adjustments)

See the "Phase 2" section of `DECISIONS.md` and `notes/phase2-audit.md`. What moved the numbers: the QB feels
the rush and judges lanes only from what he has seen (delayed observations); defenders keep playing their delayed
picture through the catch / interception instead of converting on the tick it happens; rushers and blockers go
by where they believe the QB is; a blocker lets go later after the throw according to run-block power; the
throwaway is a flat, driven ball aimed where he can see no hands, and is only thrown when he has the time; the
QB pulls the ball down early in the motion when his own interception estimate has doubled past what he accepts;
routes are compressed near the goal line and the sideline; tackles at the catch (hit timing) and traffic at the
catch point were reworked; hot throws need the blitz to be recognised (55% of his recognition share).

## Known residual problems

1. **Too short, too open.** 77% of throws travel under 10 yd and separation at the catch averages 4.4 yd. YAC
   (6.8 stock, 8.5 average) and Y/A (9.0) are over the band. Underneath zone defenders leave too much room; the
   three-deep family gives up 78%.
2. **Levels (43% explosive, 16.0 Y/A)** - the backside post beats the single-high safety and the deep-third
   corner far too often.
3. **Mills: 10.3% interceptions**, 54% complete; **cover0_blitz: 9.4% interceptions**; Cover 2 5.5%. Underneath
   defenders undercut curls, digs and hot throws after reading the wind-up, and the QB can only pull the ball
   down in the first 65% of the motion. Overall interception % is 4.1 (band tops out at 4).
4. **Blitzes**: sack rate is now BELOW base calls (4.4 vs 6.3; zone_blitz 3.1 with 80% pressure) - the QB gets
   the ball out hot or throws it away (10% throwaways) - and blitzes still give up no big plays (4.7% explosive).
5. **Four Verticals** is mostly a checkdown play against zone (air yards 3.3).
6. **Cover 2 Man**: 13.8% sacks, 59% pressure - nobody uncovers in time. Man coverage overall: 9.8% sacks.
7. **Deep balls complete too often**, since the QB only takes them when they are clearly there.
8. **Rating extremes**: see the blowouts and the poor-QB sack rate above; interception % wrong-signed in QB rating.
9. **Tackling is steep** so that `tak`, `oft`, `pur` and `hit` each matter measurably (integrity rule 11): YAC
   rises quickly as tackling ratings fall (6.8 stock -> 8.5 at 74).
10. Scrambles are almost absent (0.2%).
11. Pressure % (41) is one point over the band after the pull-down change.
12. Performance: 374 light plays per second on 4 worker threads in this container (25,200 snaps in 67 s);
    single-thread throughput was not re-measured against the 150 plays/s target.
