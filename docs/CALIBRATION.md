# Calibration

**Read this first.** Every number on this page is a *simulated estimate* produced by this model. Nothing here has
been fitted to, or validated against, NFL tracking or play-by-play data. The "target bands" are coarse sanity
ranges for a generic pass-heavy sample, chosen by hand; landing inside a band means "not obviously absurd", not
"accurate". Several numbers are still outside their band and are listed as such below. **The current numbers are
in "Phase 5 (final pass)".** Everything after that section is history and describes earlier trees: "Final state (end
of Phase 4)" is commit `eded392`, and the five "Phase 5 (... repair)" sections are intermediate trees.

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

## Phase 5 (final pass): the current table

`node scripts/calibrate.mjs --n 150 --matrix --targets` (seed base 1000) and the same with `--seed 52000`, 25,200
snaps each, stock rosters, final tree of Phase 5. HEAD is commit `eded392` (end of Phase 4); "before" is the tree
as the five Phase 5 repairs left it, before the final pass. The HEAD and "before" columns at seed 52000 are the
Phase 5 verifier's runs of the same command (`/tmp/gl-p5/verify-claims/out/cal_head.*`, `cal_work.*`); the final
columns were run in the final session (`/tmp/gl-p5/final/cal_1000.*`, `cal_52000.*`).

| metric | band | HEAD, seed 52000 | before, 52000 | final, 52000 | final, seed 1000 | |
|---|---|---|---|---|---|---|
| Completion % | 58-70 | **75.4** | **76.9** | **77.3** | **77.6** | over the band, 2 points worse than HEAD |
| Yards / attempt | 6.0-8.5 | **8.6** | 7.9 | 7.8 | 7.8 | in band |
| Interception % | 1.5-4 | 2.6 | 2.6 | 2.3 | 2.4 | in band |
| Sack % | 4-9 | 4.1 | **3.3** | **3.5** | **3.6** | under the band |
| Pressure % | 20-40 | 32 | 29 | 29 | 30 | in band |
| Throwaway % | - | 2.7 | 2.6 | 2.9 | 2.7 | |
| Scramble % | - | 0.4 | 0.4 | 0.4 | 0.5 | |
| Explosive % (20+) | 6-12 | 8.8 | 6.4 | **5.8** | **5.7** | just under the band |
| Touchdown % | 0-3 | 0.5 | 0.2 | 0.2 | 0.2 | in band |
| Time to throw (mean, s) | 2.4-3.0 | **2.29** | **2.28** | **2.29** | **2.29** | under the band |
| Air yards / completion | 6-10 | **5.0** | **5.0** | **5.0** | **5.0** | under the band |
| YAC / completion | 3.5-6.5 | 6.4 | 5.2 | 5.0 | 5.0 | in band |
| Drop % | 2-6 | 4.2 | 4.2 | 4.2 | 3.6 | in band |

Out of band on the final tree: completion %, sack rate, explosive plays, time to throw, air yards (five; HEAD had
four). **Phase 5 as a whole did not bring the passing game into its bands.** It moved yards / attempt and yards after
the catch in, and moved the sack rate and explosive plays out. The passing game is still a short one: 84% of aimed
throws travel 0-9 yd, 8% travel 10-19, 2.8% travel 20+ (mean intended air yards 5.4), and the check-release back is
the target on 19% of throws (seed 1000).

Paired differences on seed 52000 (the same 25,200 play / coverage / seed rows on both trees; 95% intervals):

| | final - HEAD | final - before |
|---|---|---|
| Yards / play | -0.71 +/- 0.12 | -0.15 +/- 0.05 |
| Sack % (all snaps) | -0.59 +/- 0.25 | +0.16 +/- 0.13 |
| Interception % (all snaps) | -0.33 +/- 0.23 | -0.35 +/- 0.10 |
| Explosive % | -2.95 +/- 0.38 | -0.54 +/- 0.16 |
| Sack %, blitz snaps (3,600) | +1.33 +/- 0.58 | +1.44 +/- 0.42 |
| Sack %, base calls (21,600) | -0.91 +/- 0.28 | -0.05 +/- 0.13 |
| Explosive %, blitz snaps | -2.03 +/- 0.93 | +0.33 +/- 0.37 |
| Quarters Match yards / play (1,800) | -2.47 +/- 0.52 | -1.42 +/- 0.42 |
| Quarters Match sack % | +0.67 +/- 0.87 | +1.33 +/- 0.61 |

By coverage family (final tree, seed 1000):

| family | Comp % | Y/A | INT % | Sack % | Prs % | Expl % | TTT | Air | YAC |
|---|---|---|---|---|---|---|---|---|---|
| man | 75.3 | 7.8 | 2.5 | 4.3 | 25 | 7.4 | 2.32 | 5.2 | 5.1 |
| two-deep zone | 82.5 | 8.7 | 2.0 | 2.4 | 23 | 6.4 | 2.32 | 5.8 | 4.7 |
| three-deep zone | 79.8 | 7.5 | 3.0 | 3.4 | 23 | 4.6 | 2.38 | 4.9 | 4.5 |
| quarters | 82.3 | 7.5 | 2.0 | 3.1 | 21 | 3.6 | 2.31 | 4.6 | 4.5 |
| blitz | 66.3 | 7.2 | 2.1 | 5.1 | 72 | 5.4 | 1.98 | 3.9 | 7.1 |

By play (final tree, seed 1000):

| play | Comp % | Y/A | INT % | Sack % | Expl % | TTT | Air | YAC |
|---|---|---|---|---|---|---|---|---|
| dagger | 79.8 | 7.6 | 1.7 | 2.7 | 3.6 | 2.52 | 5.4 | 4.1 |
| mesh | 81.4 | 8.4 | 2.5 | 3.6 | 4.3 | 2.04 | 4.8 | 5.5 |
| four_verticals | 74.1 | 7.6 | 2.9 | 5.1 | 10.0 | 3.02 | 5.4 | 4.9 |
| stick | 73.4 | 7.9 | 2.8 | 5.9 | 2.8 | 2.01 | 6.2 | 4.6 |
| smash | 88.8 | 8.0 | 1.2 | 2.7 | 4.0 | 2.20 | 4.6 | 4.4 |
| flood | 71.7 | 9.0 | 2.8 | 1.4 | 10.7 | 2.44 | 7.2 | 5.3 |
| y_cross | 70.0 | 7.2 | 2.8 | 1.0 | 4.8 | 1.95 | 6.2 | 4.1 |
| levels | 76.3 | 9.5 | 2.8 | 3.8 | 11.6 | 2.26 | 8.1 | 4.3 |
| shallow_cross | 86.9 | 8.4 | 0.3 | 2.0 | 5.6 | 1.84 | 3.3 | 6.3 |
| spacing | 79.1 | 5.5 | 2.8 | 3.9 | 0.7 | 1.89 | 3.4 | 3.6 |
| mills | 62.5 | 4.9 | 4.7 | 8.9 | 3.2 | 3.22 | 4.6 | 3.3 |
| drive | 85.7 | 9.4 | 1.1 | 2.8 | 7.6 | 2.23 | 2.2 | 8.8 |

Cells to distrust (final tree, seed 1000): Four Verticals against the Cover 0 blitz 18% complete with 42% sacks;
Four Verticals against Cover 2 14.7 Y/A, 36% explosive, 12% intercepted; against the zone blitz 19.2 Y/A; Levels
against Cover 6 18.2 Y/A with 48% explosive and against Cover 3 42% explosive with 13% intercepted; Drive against
Cover 1 16.5 Y/A with 53% explosive; Flood against Cover 2 Man 16.3; Mesh against Cover 3 Buzz 38% complete, 11%
intercepted, 12% sacks; Spacing against Cover 3 Sky 59% complete with 13% intercepted; Stick against Quarters Match
61% with 11% intercepted; Levels against Quarters Match 21% sacks; Mills is sacked on 12-21% against six coverages.

### Football-logic checks on two seed bases (final tree)

| check | seed 1000 | seed 52000 |
|---|---|---|
| Man: lower completion % than zone | ok, 75.3 vs 81.4 | ok, 73.3 vs 81.6 |
| Man: more explosives than zone | ok, 7.4 vs 5.0 | ok, 6.5 vs 5.4 |
| Blitz: more sacks than base calls | ok, 5.1 vs 3.4 | ok, 5.2 vs 3.2 |
| Blitz: more explosives than base calls | **fails**, 5.4 vs 5.8 | ok, 6.0 vs 5.8 |
| Quarters: fewer explosives than the Cover 3 family | ok, 3.6 vs 4.6 | ok, 4.0 vs 4.6 |
| Four Verticals stresses Cover 3 more than Cover 4 | ok, Y/A 7.1 vs 6.1 | **fails**, Y/A 6.9 vs 7.1 |
| Smash beats Cover 2 | ok, Y/A 7.0 vs 5.6 against Cover 3; corner route 18% of targets at 39% | ok, 7.8 vs 5.9; 20% at 52% |
| Flood stresses the Cover 3 flat defender | ok, 72.0% for 8.2 Y/A (Cover 2: 13.1) | ok, 74.0% for 8.2 (Cover 2: 13.5) |
| Mesh beats man | ok, 80.3% for 10.7 Y/A against 75.3% for 7.8 | ok, 80.0% for 10.4 against 73.3% for 7.4 |

Eight of nine on each base, and a different check fails on each. Read it this way:

* *Blitz explosives* and *Four Verticals against Cover 3 / Cover 4* flip with the seed base: neither is established.
  Four Verticals is the check-down on 200 of 200 snaps against Cover 3 (and on 99-100 of 100 against Cover 4, the
  verifier's count); the check compares two check-downs.
* *Blitz sacks* is now a real difference (+1.44 +/- 0.42 points on blitz snaps against the tree before the final
  pass) but most of it is one cell, Four Verticals against the Cover 0 blitz.
* *Quarters explosives* holds on both bases after the weak-apex repair (it was 5.6 against 4.6, failing, on seed
  52000 before it).
* *Flood* passes although Flood gains more against Cover 2 than against Cover 3 on both bases: the check is too weak.
* For reference: HEAD passes 5 of 9 on seed 52000; the tree before the final pass passed 8 of 9 on seed 1000 and 6
  of 9 on seed 52000.

The quarterback's own estimates (final tree, seed 1000): balls he rated 80-100% to complete at the commit were
completed 83% of the time, 65-80% -> 78%, 50-65% -> 74%, 30-50% -> 70%, 0-30% -> 64%; interceptions by his estimate
at the commit 0-2% -> 1.9%, 2-5% -> 3.0%, 5-8% -> 2.4%, 8-12% -> 4.6%, above 12% -> 5.7%. Throws by decision: read
65%, hot 14%, anticipation 13%, outlet 5%, on the run 2%.

### What the final pass changed, cell by cell (200 paired seeds, `hashSeed(314159, i)`)

| cell | HEAD | before | final |
|---|---|---|---|
| Drive v Cover 2 Man | 13.1 yd, 3.0% sacks | 9.2 yd, 26.0% sacks | 11.8 yd, 3.5% sacks |
| Four Verticals v Cover 0 blitz | 31 INT, 28% sacks | 49 INT, 20% sacks | 10 INT, 42% sacks |
| Sail v Quarters Match | 6.9 yd, YAC 4.6 | 18.6 yd, YAC 16.0 | 5.9 yd, YAC 3.9 |
| Drive v Quarters Match | 8.6 yd, YAC 6.9 | 14.8 yd, YAC 13.8 | 6.1 yd, YAC 5.2 |
| Flood v Quarters Match | 14.7 yd, YAC 13.2 | 14.0 yd, YAC 12.9 | 4.6 yd, YAC 2.3 |
| Dagger v Quarters Match | 14.5 yd, YAC 11.7 | 10.1 yd, YAC 6.0 | 7.6 yd, YAC 4.0 |
| Dagger v Cover 3 (the demo play) | 6.6 yd, 2.0% sacks | 5.1 yd, 5.5% | 5.2 yd, 6.0% |
| Mesh v Cover 3 Buzz | 8.0 yd, 0% sacks, 7 INT | 2.6 yd, 14%, 18 INT | 2.6 yd, 14%, 18 INT (not fixed) |
| Hank v Cover 3 Sky | 5.8 yd, 3% sacks, 2 INT | 3.1 yd, 18%, 16 INT | 3.1 yd, 18%, 16 INT (not fixed) |
| Four Verticals v Cover 2 | 6.3 yd, 2% explosive | 16.1 yd, 38% | 16.1 yd, 38% (not fixed) |
| Four Verticals v Cover 3 | 10.1 yd | 7.5 yd | 7.5 yd (not fixed) |

D-line Reaction (4 concepts x 4 coverages x 25 seeds = 400 snaps a level, the verifier's `dlrea.mjs`): sacks at 25 /
35 / 50 / 99 were 36 / 12 / 9 / 7 and are 5 / 3 / 6 / 10; pressures were 249 / 112 / 88 / 99 and are 90 / 89 / 91 / 107.

The roster-profile and one-rating-at-a-time tables further down this page were NOT re-run on the final tree. The
Phase 5 verifier's 25-against-99 sweep (3,456 paired snaps a rating, before the final pass) is summarised in
`DECISIONS.md`, "Known simplifications and limitations".

## Final state (end of Phase 4, after the final pass)

`node scripts/calibrate.mjs --n 150 --matrix`, 25,200 snaps, stock rosters, the tree at the end of Phase 4 (commit
`eded392`). History: the current table is "Phase 5 (final pass)" above.

| metric | band | final (n=150) | |
|---|---|---|---|
| Completion % | 58-70 | **76.0** | over the band |
| Yards / attempt | 6.0-8.5 | **8.6** | just over |
| Interception % | 1.5-4 | 2.8 | in band |
| Sack % | 4-9 | 4.1 | in band (low end) |
| Pressure % | 20-40 | 33 | in band |
| Throwaway % | - | 2.7 | |
| Scramble % | - | 0.4 | |
| Explosive % (20+) | 6-12 | 8.7 | in band |
| Touchdown % | 0-3 | 0.5 | in band |
| Time to throw (mean / median, s) | 2.4-3.0 | **2.28** / 2.23 | under the band |
| Air yards / completion | 6-10 | **5.0** | under the band |
| YAC / completion | 3.5-6.5 | 6.3 | in band (top end) |
| Drop % | 2-6 | 3.5 | in band |

Out of band: completion %, yards / attempt, time to throw, air yards. The model's passing game is a short one:
84% of aimed throws travel 0-9 yd, 9% travel 10-19, 2.3% travel 20+ (mean intended air yards 5.4), and the
check-release back is the target on 20% of throws.

Why completion % went up and sacks went down in the final pass (both moved by mechanisms, listed in `DECISIONS.md`
under "Phase 4 - final pass"): an engaged pass rusher's raised hand no longer vetoes quick throws over the line, so
quick-game plays that were sacked on 30-55% of snaps are thrown; those are high-percentage throws.

By coverage family (same run):

| family | Comp % | Y/A | INT % | Sack % | Prs % | Expl % | TTT | Air | YAC |
|---|---|---|---|---|---|---|---|---|---|
| man | 71.7 | 8.9 | 2.9 | 5.4 | 35 | 12.2 | 2.37 | 5.2 | 7.2 |
| two-deep zone | 78.3 | 7.6 | 2.3 | 5.3 | 24 | 5.6 | 2.30 | 5.5 | 4.2 |
| three-deep zone | 82.4 | 8.8 | 3.1 | 2.3 | 20 | 7.5 | 2.36 | 5.2 | 5.5 |
| quarters | 81.2 | 9.5 | 2.0 | 3.2 | 24 | 9.8 | 2.34 | 4.6 | 7.2 |
| blitz | 65.8 | 8.4 | 4.0 | 3.6 | 68 | 7.4 | 1.84 | 3.8 | 9.0 |

By play (same run):

| play | Comp % | Y/A | INT % | Sack % | Expl % | TTT | Air | YAC |
|---|---|---|---|---|---|---|---|---|
| dagger | 78.1 | 8.1 | 1.7 | 3.0 | 8.9 | 2.59 | 4.9 | 5.5 |
| mesh | 78.2 | 7.0 | 3.7 | 1.6 | 2.5 | 1.79 | 4.2 | 4.8 |
| four_verticals | 76.7 | 7.2 | 2.8 | 5.7 | 6.7 | 3.02 | 3.9 | 5.5 |
| stick | 79.2 | 11.1 | 2.1 | 5.7 | 8.3 | 1.99 | 5.9 | 8.1 |
| smash | 84.3 | 7.3 | 2.4 | 5.1 | 3.7 | 2.39 | 4.4 | 4.2 |
| flood | 72.9 | 11.5 | 1.8 | 1.4 | 16.2 | 2.41 | 6.9 | 8.8 |
| y_cross | 71.2 | 6.5 | 2.9 | 1.0 | 5.0 | 2.00 | 5.2 | 4.0 |
| levels | 72.9 | 10.5 | 3.9 | 1.0 | 15.6 | 2.14 | 9.3 | 5.2 |
| shallow_cross | 83.4 | 10.5 | 1.1 | 1.6 | 10.8 | 1.88 | 4.3 | 8.4 |
| spacing | 81.9 | 8.6 | 2.0 | 3.8 | 8.0 | 1.87 | 3.4 | 7.1 |
| mills | 62.2 | 5.1 | 7.0 | 8.6 | 4.8 | 3.19 | 4.1 | 4.0 |
| drive | 70.1 | 9.8 | 2.6 | 11.4 | 14.4 | 2.24 | 3.6 | 10.3 |

Seventeen of the 168 cells are above 15 yards / attempt, for example Stick against Cover 1 26.6 and Cover 0 19.1,
Spacing against Cover 0 26.2, Four Verticals against the zone blitz 20.5, Levels against Cover 6 18.9, Drive against
Cover 1 18.3, Flood against Cover 0 18.7, Dagger against Quarters Match 16.0. At the other end Four Verticals against
cover0_blitz completes 6%; Drive against Cover 2 29% and Tampa 2 34%.

### Football-logic checks, final (same run)

| check | result |
|---|---|
| Man: lower completion % than zone | ok, 71.7 vs 80.6 |
| Man: more explosives than zone | ok, 12.2 vs 7.3 |
| Blitz: more sacks than base calls | **fails**, 3.6 vs 4.2 |
| Blitz: more explosives than base calls | **fails**, 7.4 vs 9.0 |
| Quarters: fewer explosives than the Cover 3 family | **fails**, 9.8 vs 7.5 |
| Four Verticals stresses Cover 3 more than Cover 4 | ok, Y/A 9.2 vs 7.7 |
| Smash beats Cover 2 | ok, Y/A 7.4 vs 6.1 against Cover 3; the corner route is 12% of targets at 56% |
| Flood stresses the Cover 3 flat defender | ok, 78.0% for 9.6 Y/A |
| Mesh beats man | **fails**, 65.8% for 5.3 Y/A against 71.7% for 8.9 for all plays against man |

Four of nine fail. The quarterback's own estimates (same run): balls he rated 80-100% to complete at the commit
were completed 84% of the time, 65-80% -> 76%, 50-65% -> 70%, 30-50% -> 66%, 0-30% -> 65%; interceptions by his
estimate at the commit 0-2% -> 2.0%, 2-5% -> 3.5%, 5-8% -> 3.3%, 8-12% -> 4.9%, above 12% -> 9.7%. His estimates
order the outcomes but are compressed: he is too pessimistic about the balls he rates worst.

### Roster profiles, final (`node scripts/calibrate.mjs --n 40 --profile <name>`, 6,720 snaps each; stock row n=150)

| profile | Comp % | Y/A | INT % | Sack % | Prs % | TA % | Scr % | Expl % | TTT | Air | YAC |
|---|---|---|---|---|---|---|---|---|---|---|---|
| stock | 76.0 | 8.6 | 2.8 | 4.1 | 33 | 2.7 | 0.4 | 8.7 | 2.28 | 5.0 | 6.3 |
| elite_qb | 75.6 | 8.8 | 3.3 | 3.8 | 31 | 2.2 | 0.3 | 8.7 | 2.26 | 5.1 | 6.6 |
| poor_qb | 58.0 | 6.9 | 2.3 | 26.7 | 63 | 7.3 | 1.5 | 6.0 | 2.66 | 4.4 | 7.5 |
| average (all groups 74) | 70.8 | 8.6 | 2.0 | 5.2 | 33 | 3.9 | 1.2 | 10.3 | 2.60 | 4.7 | 7.5 |
| elite_ol | 76.0 | 8.7 | 2.6 | 3.3 | 23 | 2.2 | 0.4 | 8.9 | 2.30 | 5.1 | 6.3 |
| poor_ol | 58.3 | 6.6 | 2.1 | 28.5 | 91 | 9.4 | 0.1 | 3.4 | 1.88 | 4.7 | 6.6 |

* Runaway sack rates remain: a poor quarterback 26.7%, a poor line 28.5% (the poor line was 40.7% before the final
  pass).
* Interception % against quarterback rating is still not monotonic in these profiles (poor 2.3, stock 2.8, elite
  3.3): the poor quarterback is sacked before he can throw anything dangerous. In the paired sweep below, where
  only awareness and play recognition change, interceptions do fall with rating.

### One rating at a time, final (1,600 paired snaps per arm: 25 against 99, everything else stock, same seeds)

Run with a scratch script, not a repository command: 4 plays x 4 coverages x 100 seeds, the same seed for both arms,
yards per play difference with its standard error.

| rating changed 25 -> 99 | coverages | what moved | yards / play (99 minus 25) | verdict |
|---|---|---|---|---|
| QB awareness | Cover 1 / 3 / 2 / Quarters Match | sacks 10.9 -> 2.9%, completion 74.2 -> 81.6, INT 4.0 -> 2.6 | +1.55 +/- 0.33 | right direction (was backwards before the final pass) |
| QB awareness + play recognition | same | sacks 13.3 -> 3.3%, INT 5.3 -> 2.5, completion 69.2 -> 82.0 | +1.59 +/- 0.37 | right direction; pinned by a test |
| QB play recognition alone | same | sacks 3.3 -> 2.8%, INT 3.5 -> 2.4, completion 77.1 -> 80.6 | -0.32 +/- 0.28 | sacks and interceptions right; yards not distinguishable from zero |
| QB pocket awareness | same | sacks 2.9 -> 3.1% | +0.18 +/- 0.09 | **does not move sacks** |
| DB + LB zone coverage | Cover 3 / 2 / Quarters Match / Tampa 2 | explosives 8.4 -> 6.3%, YAC 6.1 -> 5.5 | -0.64 +/- 0.20 | right direction |
| DB + LB play recognition | same | INT 2.8 -> 1.9%, completion 80.8 -> 83.2 | +0.02 +/- 0.25 | **backwards on interceptions and completions** |
| DB + LB play recognition + reaction + awareness | same | explosives 10.7 -> 6.6%, YAC 7.1 -> 5.5 | -0.97 +/- 0.30 | right direction on yards; completion still 82.2 -> 83.8 |
| DB + LB man coverage | Cover 1 / 2 Man / 0 / 1 Robber | completion 69.2 -> 68.7 | +0.12 +/- 0.17 | **no measurable effect** |
| DB + LB recovery speed | same | completion 69.9 -> 67.1 | -0.46 +/- 0.22 | right direction, small |
| receivers' route running (short + medium + deep) | man coverages | completion 67.1 -> 67.7 | -0.17 +/- 0.19 | **no measurable effect** |
| receivers' route running | zone coverages | completion 82.9 -> 82.7 | -0.17 +/- 0.11 | **no measurable effect** |
| receivers' catching | man coverages | completion 65.8 -> 68.2, INT 4.6 -> 3.7 | +0.15 +/- 0.08 | right direction, small |

Every one of these ratings changes individual plays (`tests/regression/live-knobs.test.js` and the integrity
rule-11 tests check mechanisms such as separation at the break, time to the break, sacks allowed). What the table
shows is that for man coverage, route running and pocket awareness the mechanism is too weak to move play outcomes
over a mixed sample, and that defenders' play recognition makes them worse at intercepting in zone.

Other measurements on the final tree:

* Throw-accuracy slider at its minimum (0.25): 44% completions with 8.3% sacks (before: 0% completions and 44%
  sacks - he refused to throw). QB accuracy ratings 0 / 10 / 20 / 50 / 99: 55 / 58 / 63 / 72 / 88% completions.
* Quick game against man and two-high (40 seeds a cell, gun trips right): Smash against Tampa 2 50% sacks -> 13%,
  against Cover 1 53% -> 10%; Hoss Y-Juke against Tampa 2 55% -> 0%; Hank against Tampa 2 40% -> 0%, against
  Cover 1 28% -> 20%; Spacing against Tampa 2 48% -> 5%, against Cover 1 30% -> 0%.
* The demo play (Shotgun Trips Right Dagger, 200 seeds a coverage): Cover 3 5.6 yd/play (148 complete, 6 sacks,
  4 interceptions, 5 gains of 20+); Tampa 2 5.3 yd/play (171 complete, YAC 1.8, all 200 targets the H shallow
  cross); Quarters Match **14.8 yd/play** (183 complete, YAC 12.2 per completion, 55 gains of 20+); Cover 1 4.0
  yd/play (115 complete, 10 sacks, 10 interceptions, 154 of 200 targets the back).
* The same play with the H receiver sent in across motion (40 seeds): Cover 3 **22.2 yd/play** (38 of 40 gains of
  20+), Quarters Match **30.9**, Cover 1 12.3, Tampa 2 6.6. Zone coverage does not adjust to motion and the nearest
  pursuers aim well upfield of a receiver crossing the field. Not fixed; see the residual list.
* Dagger's dig against Cover 3: 0 of 200 targets (H 93, RB 90, X 7, Z 2). On 3rd and 8 the back is the target on
  130 of 200 snaps, on 4th and 15 on 146 of 200.
* Levels against Cover 3 (300 seeds): the post is the target on 238 snaps: 138 complete for 29.1 yd on average,
  28 intercepted. Four Verticals against Cover 3: all 300 targets are the check-release back.
* Speed: 300 default light plays in 2.76 s single-threaded on the build container (109 plays/s); the calibration
  matrix ran at 357 plays/s on 4 threads. (Phase 4 figures. After the Phase-5 speed repair: about 140 warm and 100
  cold on one thread, about 510 on four - see "Phase 5 (speed repair)".)

### Known residual problems, final

1. Short passing game: completion % 76, air yards 5.0, time to throw 2.28 s, Y/A 8.6 - all outside their bands in
   the direction of "too easy underneath". Three-deep and quarters zones give up 80-85% completions.
2. Quarters Match gives up more big plays than the Cover 3 family (9.8% against 7.5%); on the demo play 14.8
   yd/play with 12 yd after the catch.
3. Pre-snap motion is not answered by zone or match coverage, and pursuit of a receiver crossing the field leads
   him too far upfield: one legal change to the demo play (H across) is worth about 20 yd/play against Cover 3 and
   Quarters. A change to the pursuit lead that fixed the angle broke the integrity test for the Tackling rating
   (missed tackles per completion 0.139 against the required 0.15), so it was taken out again.
4. Dagger's dig is not thrown against Cover 3; third / fourth-and-long check-downs; Levels' post; Four Verticals
   against zone is a check-down play; Scissors was not reworked.
5. Blitzes sack less than base calls (3.6 against 4.2%) and give up fewer big plays; the Cover 0 blitz holds Four
   Verticals to 6% completions; a handful of snaps in a few thousand hold the ball 7-8 s.
6. Mesh against man is below the average concept against man.
7. Ratings with no measurable effect on outcomes, or the wrong sign: table above.
8. Runaway sack rates for a poor quarterback or a poor line (27-29%).
9. Seventeen play / coverage cells above 15 Y/A: examples under the per-play table.

## Phase 5 (speed repair): every number identical, engine about 1.19x faster

The speed repair (`notes/phase5-perf.md`) changes no outcome. `node scripts/calibrate.mjs --n 150 --json` before and
after it (25,200 snaps, stock rosters, seed base 1000) writes byte-identical row files and prints the same report,
so the tables of the rush repair below are also the current ones: completion 77.1%, Y/A 7.9, INT 2.7%, sack 3.5%,
pressure 30%, time to throw 2.28 s, air yards 5.1, YAC 5.2, explosive 6.2%; football-logic checks 8 of 9.

| Speed (default play unless stated) | Before | After | Sample |
|---|---|---|---|
| Paired CPU time per play, one thread (ratio) | 1 | 1 / 1.196 and 1 / 1.188 | 2 runs x 4,800 plays per arm; control 1.004 |
| Warm single thread, quiet host (plays/s, median of 5 x 400) | 119.0 / 117.2 / 120.8 | 140.1 / 139.9 / 141.5 | 3 interleaved runs |
| Cold single thread, 300 plays in a fresh process (plays/s) | 90.4 / 89.8 / 90.5 | 101.7 / 99.6 / 100.8 | 3 runs |
| This matrix on 4 threads, wall time (plays/s) | 422 / 427 | 508 / 516 | 2 x 25,200 plays |

The single-thread target of 150 plays/s is not reached. The host's own speed moved by 10-15% within the session
(the "before" tree read 126 at one point and 106 at another), so the ratios are the reliable figures.

## Phase 5 (rush repair): Mesh beats man, explosives come into band, completion and sacks do not improve

`node scripts/calibrate.mjs --n 150` (25,200 snaps, stock rosters, seed base 1000) on the tree after the Phase-5
rating-effects repair ("before") and after the rush repair (`notes/phase5-rush.md`, DECISIONS.md "Phase 5 - rush"):

| | comp % | Y/A | INT % | sack % | pressure % | TTT s | air / comp | YAC | explosive % |
|---|---|---|---|---|---|---|---|---|---|
| band | 58-70 | 6-8.5 | 1.5-4 | 4-9 | 20-40 | 2.4-3.0 | 6-10 | 3.5-6.5 | 6-12 |
| before | 76.4 | 7.7 | 2.9 | 3.6 | 32 | 2.26 | 5.0 | 5.1 | 5.8 |
| after | 77.1 | 7.9 | 2.7 | 3.5 | 30 | 2.28 | 5.1 | 5.2 | 6.2 |

Out of band after: completion (**worse**, 76.4 -> 77.1), sack rate (**worse**, 3.6 -> 3.5, below the band), time to
throw, air yards. Explosive plays came back into band. The quarterback now sees throwing lanes past defenders who
are running away from him, and Mesh is completed against man; both add completions and take away sacks.

By coverage family, after:

| family | Comp % | Y/A | INT % | Sack % | Prs % | Expl % | TTT | Air | YAC |
|---|---|---|---|---|---|---|---|---|---|
| man | 74.5 | 7.9 | 2.4 | 4.7 | 27 | 8.6 | 2.36 | 5.4 | 5.2 |
| two-deep zone | 82.6 | 8.7 | 1.9 | 2.4 | 22 | 6.4 | 2.32 | 5.8 | 4.7 |
| three-deep zone | 79.4 | 7.5 | 3.0 | 3.5 | 24 | 4.7 | 2.38 | 4.9 | 4.5 |
| quarters | 82.5 | 8.2 | 2.4 | 2.1 | 20 | 4.6 | 2.30 | 4.4 | 5.5 |
| blitz | 64.8 | 7.1 | 4.2 | 3.9 | 68 | 5.2 | 1.88 | 3.8 | 7.1 |

Football-logic checks, after (same run): eight of nine pass.

| check | result |
|---|---|
| Man: lower completion % than zone | ok, 74.5 vs 81.4 |
| Man: more explosives than zone | ok, 8.6 vs 5.3 |
| Blitz: more sacks than base calls | ok, 3.9 vs 3.4 - a small margin (before, n=100: 3.6 vs 3.7) |
| Blitz: more explosives than base calls | **fails**, 5.2 vs 6.4 |
| Quarters: fewer explosives than the Cover 3 family | ok, 4.6 vs 4.7 - a hair |
| Four Verticals stresses Cover 3 more than Cover 4 | ok, Y/A 7.1 vs 6.1 |
| Smash beats Cover 2 | ok, Y/A 7.9 vs 5.6 against Cover 3; the corner route is 15% of targets at 60% - all of them the weak-side corner; the keyed one is thrown 0 times in 100 |
| Flood stresses the Cover 3 flat defender | ok, 72.0% for 8.2 Y/A |
| Mesh beats man | ok, 80.2% for 10.7 Y/A against 74.5% for 7.9 for all plays against man (before, n=100: 64.7% for 5.2) |

Paired on the calibration seeds, 100 a cell, before -> after: both blitzes (2,400 snaps) sacks +0.33 +/- 0.17
points, interceptions -0.42 +/- 0.28, -0.30 +/- 0.11 yd/play; the twelve base calls (14,400) sacks -0.33 +/- 0.08
points, +0.40 +/- 0.03 yd/play. Cover 0: pressure 44 -> 27% of snaps, Y/A 5.9 -> 6.7.

Mesh (Gun 2x2, 150 seeds a coverage, before -> after): Cover 1 86.1% / 6.4 Y/A -> 94.4% / 9.0; Cover 1 Robber
77.0% / 6.5 -> 87.1% / 14.2 (sacks 8.7 -> 11.3%); Cover 2 Man 36.0% / 3.2 with 20.0% intercepted -> 84.7% / 12.5
with 0.7%; Cover 0 52.4% / 6.6 -> 54.6% / 7.3; Cover 2, Cover 3, Quarters Match within 0.3 yd/play; Tampa 2 +0.9.

Weak line and weak quarterback (scratch sweep, 480 snaps a level: Cover 1 / 2 / 3 / Quarters Match x 12 plays x 10
seeds; all of a group's ratings set to one level), unchanged by this repair:

| level | 40 | 55 / 58 | 65 / 66 | 74 | 82 / 85 | 90 | stock |
|---|---|---|---|---|---|---|---|
| line (pbk anc ftw bwr str awr), sack % | - | 33.1 | 22.9 | 17.1 | 9.4 | 2.7 | 3.3 |
| quarterback (ten ratings), sack % | 28.8 | 13.3 | 11.5 | 5.4 | 3.3 | - | 3.3 |

## Phase 5 (rating effects repair): two ratings repaired, the sack rate falls out of band

`node scripts/calibrate.mjs --n 150` (25,200 snaps, stock rosters, seed base 1000) on the tree after the Phase-5 zone
repair ("before") and after the rating-effects repair (`notes/phase5-attrs.md`, DECISIONS.md "Phase 5 - rating
effects"):

| | comp % | Y/A | INT % | sack % | pressure % | TTT s | air / comp | YAC | explosive % |
|---|---|---|---|---|---|---|---|---|---|
| band | 58-70 | 6-8.5 | 1.5-4 | 4-9 | 20-40 | 2.4-3.0 | 6-10 | 3.5-6.5 | 6-12 |
| before | 75.3 | 7.6 | 3.0 | 4.6 | 34 | 2.28 | 5.1 | 4.9 | 6.0 |
| after | 76.4 | 7.7 | 2.9 | 3.6 | 32 | 2.26 | 5.0 | 5.1 | 5.8 |

**Worse after:** the sack rate (4.6 -> 3.6%) is now below its band, and completion (75.3 -> 76.4%), time to throw
(2.28 -> 2.26 s), air yards (5.1 -> 5.0) and explosive plays (6.0 -> 5.8%) each moved further out. Out of band after:
completion, sacks, time to throw, air yards, explosive plays. The same four football-logic checks fail (blitz sacks
3.5 v 3.6, blitz explosives 5.3 v 5.9, quarters v Cover 3 explosives 4.7 v 4.5, Mesh v man).

Where it comes from: the quarterback's high-low read now follows the key defender's feet, so against a defender who
sinks he throws the low route at once instead of waiting on the high one. Toggling the two changes on 50 seeds
(8,400 snaps): neither 5.1% sacks / 73.8% complete, the read alone 4.1 / 75.0, both 4.0 / 75.0 (these 50-seed runs
were made with a third change in the tree that was later taken out, so compare them with each other only).

| | comp % before | after | Y/A before | after | sack % before | after | median release s before | after |
|---|---|---|---|---|---|---|---|---|
| Drive | 72.2 | 80.7 | 9.2 | 9.8 | 13.8 | 6.4 | 2.43 | 2.50 |
| Smash | 83.9 | 88.8 | 7.3 | 8.0 | 5.6 | 3.2 | 2.13 | 1.85 |
| Levels | 76.0 | 75.8 | 8.8 | 9.3 | 1.2 | 0.9 | 1.85 | 2.12 |
| Shallow Cross | 84.6 | 85.6 | 9.4 | 9.0 | 1.6 | 1.5 | 1.75 | 1.75 |
| Flood | 72.0 | 72.2 | 9.8 | 9.9 | 1.4 | 1.2 | 2.57 | 2.58 |
| the seven other plays | | | | | sack rate within 0.4 points | | | |

| family | comp % before | after | sack % before | after |
|---|---|---|---|---|
| man | 71.0 | 71.8 | 5.5 | 5.4 |
| zone2 (Cover 2, Tampa 2, Cover 6) | 78.7 | 81.9 | 5.3 | 2.3 |
| zone3 | 79.9 | 79.7 | 3.6 | 3.6 |
| zone4 (Cover 4 drop, Quarters Match) | 80.9 | 82.3 | 4.0 | 2.1 |
| blitz | 66.1 | 65.7 | 3.6 | 3.5 |

Per coverage after (comp % / Y/A / INT % / sack %): cover0 67.0 / 5.9 / 4.1 / 3.5; cover1 77.1 / 7.8 / 2.1 / 3.7;
cover1_robber 76.7 / 7.5 / 1.9 / 5.9; cover2 80.4 / 8.0 / 2.8 / 2.8; cover2_man 66.3 / 7.0 / 3.8 / 8.7; tampa2
86.0 / 9.0 / 1.7 / 2.5; cover3 75.8 / 7.1 / 3.3 / 4.9; cover3_buzz 75.6 / 7.1 / 3.7 / 3.6; cover3_sky 87.5 / 8.1 /
1.7 / 2.3; cover4_drop 84.4 / 7.7 / 1.1 / 2.8; quarters_match 80.3 / 8.7 / 3.7 / 1.3; cover6 79.4 / 8.5 / 2.1 /
1.7; cover0_blitz 57.6 / 6.1 / 6.9 / 4.6; zone_blitz 73.9 / 8.9 / 2.0 / 2.4.

### Rating effects after the repair (25 v 99 on identical seeds, 12-play mix, `runPlayLight`)

`cd /tmp/gl-p5/attrs && node h.mjs "$(cat primary.json)"` (harness and outputs are scratch files, not in the
repository). +/- is one standard error of the paired difference; "pts" are percentage points of snaps.

| rating (group, coverages) | N / arm | yd/play before | after | other, after |
|---|---|---|---|---|
| QB Anticipation (all 14) | 3,360 | -0.50 +/- 0.12 | -0.17 +/- 0.10 | sacks -0.8 +/- 0.3 pts, INT +0.4 +/- 0.2 |
| QB Pocket Awareness (all 14) | 3,360 | -0.01 +/- 0.10 (N=1,680) | +0.01 +/- 0.09 | sacks 5.7 / 5.4 / 4.5 / 3.1% at 25 / 60 / 92 / 99 (was 5.5 -> 4.6 at 25 -> 99); throw-aways 2.4 -> 4.5% |
| Cover players' Play Recognition (7 zone) | 3,360 | -0.04 +/- 0.21 (N=1,680) | -0.07 +/- 0.14 | completions -2.9 +/- 0.7 pts, INT +0.4 +/- 0.3, pressure -0.4 +/- 0.6 (was -2.2 +/- 0.9) |
| Cover players' Man Coverage (4 man) | 1,632 | -0.04 +/- 0.14 | -0.11 +/- 0.14 | completions -2.0 +/- 0.9 pts. Not repaired |
| Receivers' route running (all 14) | 1,680 | +0.17 +/- 0.14 | +0.22 +/- 0.13 | Not repaired |
| Receivers' route running (4 man) | 1,632 | +0.16 +/- 0.14 | +0.26 +/- 0.14 | Not repaired |
| Cover players' Acceleration (all 14) | 1,680 | -0.15 +/- 0.23 | -0.31 +/- 0.22 | pressure -3.2 +/- 1.0 pts (wrong way; was -4.4 +/- 1.0). Not repaired |

By play, Anticipation after (N=280 each): Mesh -1.96 +/- 0.52, Mills -0.80 +/- 0.71 (interceptions 8 v 22), Stick
-0.46 +/- 0.43, Shallow Cross +1.35 +/- 0.31, Dagger +0.40 +/- 0.25, Drive -0.04 +/- 0.16 (was -3.82 +/- 0.59), the
other six within +/- 0.25. By play, defenders' Play Recognition in zone after (N=280 each): Dagger -1.74 +/- 0.28,
Mesh -1.58 +/- 0.48, Mills -0.92 +/- 0.50, Spacing -0.45 +/- 0.26, and the wrong way on Levels +2.01 +/- 0.63,
Shallow Cross +1.44 +/- 0.37, Four Verticals +1.39 +/- 0.56.

## Phase 5 (zone coverage repair): yards after the catch and yards / attempt come into band

`node scripts/calibrate.mjs --n 150` (25,200 snaps, stock rosters, seed base 1000) on the tree after the Phase-5
quarterback repair ("before") and after the zone repair (`notes/phase5-zone.md`):

| | comp % | Y/A | INT % | sack % | pressure % | TTT s | air / comp | YAC | explosive % |
|---|---|---|---|---|---|---|---|---|---|
| band | 58-70 | 6-8.5 | 1.5-4 | 4-9 | 20-40 | 2.4-3.0 | 6-10 | 3.5-6.5 | 6-12 |
| before | 76.0 | 8.8 | 2.8 | 4.2 | 33 | 2.29 | 5.1 | 6.5 | 9.1 |
| after | 75.3 | 7.6 | 3.0 | 4.6 | 34 | 2.28 | 5.1 | 4.9 | 6.0 |

Out of band after: completion %, time to throw, air yards (all unchanged), and explosive plays, which the script
now flags as just under its floor of 6 (it prints 6.0). Yards / attempt is in band for the first time.

| coverage | Y/A before | after | YAC before | after | explosive % before | after | sack % before | after |
|---|---|---|---|---|---|---|---|---|
| cover0 | 8.8 | 5.7 | 8.7 | 4.0 | 10.8 | 3.2 | 3.5 | 3.5 |
| cover1 | 10.3 | 7.6 | 8.9 | 5.3 | 18.2 | 10.3 | 4.4 | 4.4 |
| cover1_robber | 8.2 | 6.8 | 5.4 | 3.6 | 11.6 | 8.0 | 6.1 | 6.1 |
| cover2 | 8.0 | 7.6 | 4.7 | 4.2 | 7.9 | 6.7 | 5.8 | 6.1 |
| cover2_man | 7.7 | 7.3 | 5.8 | 5.1 | 10.1 | 7.7 | 8.2 | 8.2 |
| tampa2 | 8.9 | 8.8 | 4.6 | 4.9 | 5.8 | 4.9 | 3.8 | 4.1 |
| cover3 | 8.2 | 7.0 | 5.2 | 3.8 | 6.9 | 5.2 | 3.1 | 4.7 |
| cover3_buzz | 8.1 | 7.1 | 5.5 | 4.4 | 5.2 | 3.9 | 2.4 | 3.7 |
| cover3_sky | 9.1 | 8.0 | 6.2 | 5.0 | 6.2 | 3.8 | 1.6 | 2.3 |
| cover4_drop | 9.2 | 7.9 | 6.3 | 4.7 | 7.1 | 4.5 | 4.6 | 6.2 |
| quarters_match | 10.4 | 8.4 | 7.9 | 5.5 | 12.8 | 6.8 | 2.5 | 1.8 |
| cover6 | 8.9 | 8.2 | 4.6 | 3.8 | 9.2 | 7.8 | 5.2 | 5.7 |
| cover0_blitz | 7.4 | 6.3 | 9.3 | 7.5 | 7.4 | 5.8 | 4.8 | 4.8 |
| zone_blitz | 9.8 | 9.0 | 8.8 | 7.7 | 7.8 | 5.1 | 2.4 | 2.4 |

The man coverages move too: the "play the man, not the empty catch point" rule applies to every defender who
breaks on a ball he cannot reach in time, whatever his assignment. Quarters Match interceptions rose from 2.3 to
3.8% and its sacks fell from 2.5 to 1.8% (under the band's 4).

Football-logic checks: the same four fail, with smaller gaps for two of them - blitz sacks 3.6 against 4.7 for base
calls, blitz explosives 5.4 against 6.1, quarters explosives 5.7 against Cover 3's 4.3 (was 9.9 against 6.1), Mesh
against man 5.0 Y/A against 6.8 for all plays.

Defect rows, 200 paired seeds each (1000-1199), demo play (Dagger from trips) unless stated; "+H across" is the
editor's motion (route re-fitted):

| row | | yd/play | YAC | explosive % | 20+ YAC, % of completions | INT | sacks |
|---|---|---|---|---|---|---|---|
| Cover 3, +H across | before | 21.1 | 17.6 | 77.5 | 10.2 | 1 | 0 |
| | after | 11.1 | 6.9 | 14.0 | 0.5 | 2 | 0 |
| Quarters Match, +H across | before | 29.9 | 26.6 | 66.0 | 64.0 | 0 | 1 |
| | after | 11.6 | 7.2 | 4.0 | 3.7 | 0 | 1 |
| Cover 6, +H across | before | 24.6 | 20.4 | 90.0 | 40.9 | 0 | 1 |
| | after | 16.4 | 12.0 | 39.0 | 7.8 | 0 | 1 |
| Cover 4 (drop), +H across | before | 23.9 | 19.5 | 90.0 | 39.2 | 0 | 1 |
| | after | 15.9 | 11.5 | 39.0 | 7.8 | 0 | 1 |
| Cover 2, +H across | before | 9.6 | 7.6 | 26.5 | 8.5 | 8 | 0 |
| | after | 8.3 | 5.9 | 19.0 | 3.9 | 7 | 0 |
| Quarters Match | before | 15.6 | 12.3 | 24.0 | 3.6 | 0 | 0 |
| | after | 9.2 | 4.9 | 9.0 | 2.1 | 1 | 0 |
| Cover 4 (drop) | before | 11.7 | 8.6 | 12.5 | 8.6 | 0 | 0 |
| | after | 8.4 | 5.3 | 0.5 | 0.5 | 0 | 0 |
| Cover 3 | before | 7.2 | 6.0 | 3.0 | 1.3 | 2 | 5 |
| | after | 5.1 | 4.2 | 1.5 | 1.4 | 2 | 12 |
| Shallow Cross v Cover 3 | before | 12.0 | 9.5 | 1.5 | 0.5 | 0 | 0 |
| | after | 8.7 | 5.8 | 1.5 | 0.5 | 1 | 0 |
| Levels v Quarters Match | before | 9.6 | 7.9 | 13.0 | 15.2 | 1 | 2 |
| | after | 8.2 | 6.1 | 5.5 | 5.8 | 1 | 2 |
| Levels v Cover 3 | before | 13.4 | 2.7 | 42.0 | 0.8 | 23 | 3 |
| | after | 12.1 | 1.9 | 40.5 | 0.0 | 25 | 4 |
| Scissors v Cover 2 | before | 1.4 | 2.5 | 0.0 | 0.0 | 39 | 16 |
| | after | 4.4 | 2.9 | 1.5 | 0.6 | 1 | 13 |
| Scissors v Cover 3 | before | 4.9 | 4.0 | 1.0 | 0.7 | 14 | 9 |
| | after | 3.4 | 2.9 | 0.0 | 0.0 | 13 | 14 |

Not improved: Levels against Cover 3 (the post is still thrown 153 times in 200 for 40% explosives and 25
interceptions), Scissors (check-down on 123 / 182 of 200 snaps), Cover 6 and Cover 4 against H across (still
16 yd/play), Cover 3 Sky against the demo play (9.8 yd/play, all check-downs). Worse: sacks against Cover 3 on the
demo play (5 -> 12 of 200) and on Scissors (9 -> 14).

Zone Coverage now moves yards on the crosser (120 paired seeds, the seven coverage players' `zcv` 40 against 95, H
across): Cover 3 16.5 -> 9.7 yd/play, Cover 6 22.8 -> 10.4, Cover 4 (drop) 22.0 -> 9.8.

## Phase 5 (quarterback repair): calibration did not move

`node scripts/calibrate.mjs --n 150` on the Phase-5 tree (25,200 snaps, stock rosters, seed base 1000), against the
same command on the tree before it:

| | comp % | Y/A | INT % | sack % | pressure % | TTT s | air / comp | YAC | explosive % |
|---|---|---|---|---|---|---|---|---|---|
| band | 58-70 | 6-8.5 | 1.5-4 | 4-9 | 20-40 | 2.4-3.0 | 6-10 | 3.5-6.5 | 6-12 |
| before Phase 5 | 76.0 | 8.6 | 2.8 | 4.1 | 33 | 2.28 | 5.0 | 6.3 | 8.7 |
| after Phase 5 | 76.0 | 8.8 | 2.8 | 4.2 | 33 | 2.29 | 5.1 | 6.5 | 9.1 |

Out of band, unchanged: completion %, yards / attempt (0.2 worse), time to throw, air yards. Target depth after:
behind the line 4.3%, 0-9 yd 83.2%, 10-19 yd 10.2%, 20+ yd 2.2%. Throws by decision: read 63%, hot 17%,
anticipation 13%, outlet 6%. Football-logic checks: the same four fail (blitz sacks 3.6 against 4.3 for base calls,
blitz explosives 7.6 against 9.3, quarters explosives 9.9 against Cover 3's 6.1, Mesh against man 5.6 Y/A against
8.8 for all plays).

The matrix runs every play on 1st & 10 with the default plan, where Phase 5 deliberately changes little (the
quarterback reads his primary through its break on 3rd / 4th down or with an aggressive plan). What Phase 5 does
change, 200 paired seeds a row (seeds 1000-1199; scratch script, see `notes/phase5-qb.md`):

| situation | | first downs % | check-down share | sack % | INT % | yd/play |
|---|---|---|---|---|---|---|
| Dagger v Cover 3, 3rd & 12 | before | 16.0 | 79% | 4.0 | 2.0 | 5.32 |
| | after | 45.0 | 24% | 2.5 | 3.5 | 12.01 |
| Dagger v Cover 3, 4th & 12 | before | 17.5 | 70% | 3.5 | 2.5 | 5.56 |
| | after | 44.0 | 19% | 2.0 | 4.5 | 11.46 |
| Dagger v Cover 2, 3rd & 12 | before | 3.0 | 99% | 13.5 | 0.0 | 3.55 |
| | after | 12.5 | 95% | 0.5 | 0.5 | 8.96 |
| Dagger v Cover 1, 3rd & 12 | before | 8.5 | 83% | 4.5 | 3.5 | 3.47 |
| | after | 20.0 | 58% | 12.0 | 7.5 | 4.31 |
| Four Verticals v Cover 2, 1st & 10 | before | 3.0 | 100% | 0.5 | 0.0 | 6.27 |
| | after | 50.0 | 37% | 0.0 | 4.5 | 18.22 |

The 12 yd/play on 3rd & 12 against Cover 3 and the 18 yd/play of Four Verticals against Cover 2 are too high: the
dig gains 26 yd a completion and the seam 36. The tackling and deep-zone side of that was not worked on.

## History: Phase 4 simulation repair, before / after (150 seeds per cell, stock rosters)

Superseded by "Final state" above.

"Before" is the tree at the end of Phase 3 (commit 2f66b48), "after" is the Phase-4 simulation repair; same
harness, same seeds (`node scripts/calibrate.mjs --n 150 --matrix --targets`, 25,200 snaps each).

| metric | band | before | after | |
|---|---|---|---|---|
| Completion % | 58-70 | 68.2 | 69.4 | in band |
| Yards / attempt | 6.0-8.5 | **9.0** | **9.1** | still high - not fixed |
| Interception % | 1.5-4 | **4.1** | 3.1 | now in band |
| Sack % | 4-9 | 6.0 | 7.4 | in band; up because the blind-side rusher now gets home |
| Pressure % | 20-40 | **41** | **42** | still marginally high |
| Throwaway % | - | 4.4 | 5.8 | includes throws wasted at the release |
| Scramble % (runs) | - | 0.2 | 0.7 | plus about 2% of throws made on the run |
| Explosive % (20+) | 6-12 | 11.5 | 11.2 | in band |
| Touchdown % | < 3 | 1.3 | 1.5 | |
| Time to throw, mean / median | 2.4-3.0 | 2.48 / 2.58 | 2.50 / 2.52 | |
| Air yards per completion | 6-10 | 6.4 | 6.0 | on the edge of the band |
| YAC per completion | 3.5-6.5 | **6.8** | **7.1** | still high - not fixed, slightly worse |
| Drop % of catchable | 2-6 | 3.8 | 3.7 | |
| Pass break-up % | - | 10.2 | 8.2 | |

Outcomes after: 16,074 complete, 4,839 incomplete, 787 intercepted (was 1,044), 1,864 sacks (1,522), 180
scramble runs (61), 1,456 throwaways (1,101), 0 timeouts.

```
coverage          Comp%    Y/A   Y/pl   INT%  Sack%   Prs%    TA%   Scr%  Expl%    TD%    TTT    med    Air    YAC  Drop%   PBU%    Sep
cover0             57.9    8.7    7.7    3.6    5.4     51   14.7    0.2    9.8    3.3   1.96   1.47    5.1    9.9    6.1   11.3    3.2
cover1             61.4   10.8    8.6    4.0   11.9     49    8.2    0.8   22.0    2.3   2.84   2.85    8.2    9.4    5.2   10.9    3.4
cover1_robber      59.6    8.7    6.5    3.1   13.3     50    9.4    1.2   15.9    0.9   2.87   2.82    8.3    6.2    3.9   10.4    3.1
cover2             64.8    9.6    8.3    3.9    7.5     36    5.3    0.5   14.4    3.3   2.66   2.73    7.6    7.2    3.7    9.9    4.3
cover2_man         64.1    8.5    6.5    2.4   12.4     50    6.6    1.0   11.4    0.3   2.96   2.98    6.8    6.5    4.4   10.8    3.5
tampa2             69.1    9.5    7.8    3.1   10.1     36    3.3    0.4   10.9    1.1   2.63   2.68    7.3    6.5    3.2    8.1    4.4
cover3             76.6    9.7    9.1    2.5    3.5     26    1.5    0.1   11.8    1.7   2.56   2.55    6.4    6.3    2.7    6.3    4.7
cover3_buzz        82.7    8.9    8.3    1.6    4.1     26    1.8    0.1    7.6    0.6   2.51   2.50    5.2    5.6    2.1    4.8    4.9
cover3_sky         79.6    8.1    7.4    3.3    4.6     26    2.6    0.3    8.8    0.6   2.49   2.52    5.6    4.6    2.5    6.1    5.0
cover4_drop        78.3    8.8    7.5    2.3    8.6     36    1.8    0.2    7.6    0.8   2.61   2.62    4.9    6.4    4.0    5.4    5.2
quarters_match     76.4    9.5    8.2    2.6    8.6     35    2.0    0.2   10.2    1.1   2.60   2.60    4.9    7.6    3.6    6.4    5.3
cover6             72.5    9.9    8.8    3.2    6.3     35    4.8    0.3   12.6    1.8   2.64   2.73    6.9    6.7    3.6    5.9    4.6
cover0_blitz       53.9    7.2    6.3    5.7    5.0     55   13.2    0.8    6.9    3.5   1.87   1.55    2.9   10.4    5.2   11.6    3.6
zone_blitz         73.1    9.2    8.6    2.4    2.3     82    5.7    3.9    6.2    0.3   1.78   1.47    4.2    8.4    3.3    7.8    6.4
OVERALL            69.4    9.1    7.8    3.1    7.4     42    5.8    0.7   11.2    1.5   2.50   2.52    6.0    7.1    3.7    8.2    4.5

family            Comp%    Y/A   Y/pl   INT%  Sack%   Prs%    TA%   Scr%  Expl%    TD%    TTT    med    Air    YAC  Drop%   PBU%    Sep
man                60.7    9.2    7.3    3.3   10.8     50    9.7    0.8   14.8    1.7   2.66   2.72    7.1    8.0    4.9   10.9    3.3
zone2              68.8    9.7    8.3    3.4    8.0     35    4.5    0.4   12.7    2.1   2.64   2.72    7.3    6.8    3.5    7.9    4.4
zone3              79.6    8.9    8.3    2.5    4.1     26    2.0    0.2    9.4    0.9   2.52   2.52    5.7    5.5    2.4    5.7    4.9
zone4              77.4    9.2    7.8    2.5    8.6     36    1.9    0.2    8.9    0.9   2.60   2.62    4.9    7.0    3.8    5.9    5.2
blitz              63.5    8.2    7.5    4.1    3.6     68    9.4    2.3    6.5    1.9   1.82   1.50    3.6    9.2    4.1    9.7    5.2

play              Comp%    Y/A   Y/pl   INT%  Sack%   Prs%    TA%   Scr%  Expl%    TD%    TTT    med    Air    YAC  Drop%   PBU%    Sep
dagger             69.3    8.9    7.8    3.0    6.3     51    9.1    0.2    9.0    0.2   2.87   2.92    5.4    7.4    3.6    6.0    5.2
mesh               73.7   12.5    9.8    2.2   13.8     60    6.2    1.5   14.5    4.3   2.59   2.33    6.5   10.5    4.2    5.2    4.2
four_verticals     72.1    6.9    5.8    2.6    6.2     39    7.5    4.0    6.5    0.2   3.06   2.83    3.7    5.9    3.9    5.4    5.8
stick              69.8   10.2    8.5    3.7   10.3     33    2.7    0.1    8.6    3.6   2.06   2.15    5.6    9.0    2.2   11.9    3.8
smash              76.5    7.6    6.7    3.3    6.2     25    3.0    0.3    5.9    1.5   2.34   2.10    5.5    4.4    2.3   11.6    4.1
flood              68.4   10.9   10.4    1.9    2.7     27    3.1    0.2   12.7    3.2   2.44   2.58    6.9    9.0    3.4    7.9    3.7
y_cross            60.3    6.0    4.9    3.8    7.8     54    5.3    0.7    5.4    0.6   2.66   2.48    5.0    5.0    5.7   10.5    4.4
levels             67.4   15.6   14.5    3.1    4.7     48    6.7    0.3   40.7    2.6   2.53   2.52   17.6    5.7    4.2    9.7    3.3
shallow_cross      80.6   10.2    9.8    1.2    2.4     27    4.3    0.2   11.0    0.2   1.90   1.72    4.2    8.4    4.2    2.8    4.5
spacing            66.9    5.6    4.5    2.8    9.7     36    9.3    0.0    3.7    1.0   2.20   2.25    2.6    5.7    3.2    6.1    4.7
mills              58.6    4.9    3.9    7.3    7.9     50    8.0    0.6    5.2    0.5   3.13   3.15    4.2    4.2    3.4   14.8    5.0
drive              69.0    9.3    7.5    2.6   10.8     56    4.0    0.3   10.6    0.3   2.27   2.43    4.0    9.5    4.4    6.6    5.3
```

Interceptions by the kind of decision, before -> after: read 3.7 -> 3.0%, hot 5.9 -> 4.4%, outlet 3.8 -> 3.2%,
anticipation 7.9 -> 4.6%, on the run 8.8 -> 6.5%. By his own estimate at the release: 0-2% -> 1.0% intercepted,
2-5% -> 3.1%, 5-8% -> 1.9%, 8-12% -> 3.5%, above 12% -> 9.6% (before: 0.9 / 3.1 / 2.2 / 3.7 / 11.7): his estimate
still separates only the top bucket from the rest.

### Football-logic checks after Phase 4

| check | before | after |
|---|---|---|
| Man: lower completion % than zone | ok, 61.0 vs 73.9 | ok, 60.7 vs 75.0 |
| Man: more explosives than zone | ok, 15.5 vs 11.2 | ok, 14.8 vs 10.5 |
| Blitz: more sacks than base calls | **fails**, 4.4 vs 6.3 | **still fails**, 3.6 vs 8.0 (cover0 5.4, cover0_blitz 5.0, zone_blitz 2.3) |
| Blitz: more big plays than base calls | **fails**, 4.7 vs 12.6 | **still fails**, 6.5 vs 11.9 (slightly better) |
| Blitz: interceptions | 6.8% (cover0_blitz 9.4) | 4.1% (cover0_blitz 5.7) |
| Mills interception % | 10.3 | 7.3 (still the worst play; 19% against Cover 6) |
| Levels explosive % | 43.0 | 40.7 - not fixed |
| Smash interception % | 6.3 | 3.3 |
| Four Verticals against zone | checkdown play | unchanged: 99-100% of zone targets are the check-release back |
| Dagger: the dig is thrown | 10% of all Dagger targets | 38% against man, 7% against two-deep and quarters, 0% against Cover 3 |

### Attribute sensitivity after Phase 4 (40 seeds per cell; stock row 150)

| profile | Comp % | Y/A | INT % | Sack % | Prs % | TA % | Scr % | Expl % | TTT | Air | YAC |
|---|---|---|---|---|---|---|---|---|---|---|---|
| stock | 69.4 | 9.1 | 3.1 | 7.4 | 42 | 5.8 | 0.7 | 11.2 | 2.50 | 6.0 | 7.1 |
| elite_qb | 71.0 | 9.3 | 3.5 | 6.3 | 38 | 5.0 | 0.5 | 10.6 | 2.47 | 5.9 | 7.2 |
| poor_qb | 57.6 | 6.7 | 2.7 | 22.8 | 59 | 7.3 | 1.4 | 6.1 | 2.55 | 4.3 | 7.4 |
| average (all groups 74) | 66.7 | 9.0 | 2.2 | 7.8 | 36 | 6.1 | 1.4 | 10.9 | 2.66 | 5.2 | 8.3 |
| elite_ol | 70.6 | 9.3 | 3.2 | 5.7 | 31 | 4.7 | 0.7 | 11.9 | 2.54 | 6.1 | 7.0 |
| poor_ol | 53.5 | 6.6 | 1.3 | 40.7 | 94 | 13.1 | 0.2 | 3.3 | 1.96 | 4.4 | 8.1 |

* **Interception % against QB rating is still not monotonic** (poor 2.7, stock 3.1, elite 3.5; before: 2.6 / 4.1 /
  4.8). The gap closed from 2.2 points to 0.8 but the sign is unchanged. What the new misreading does show up in
  is depth for depth (40-seed runs): on throws under 5 yd the 55 QB is intercepted 3.1% of the time against 2.0%
  (stock) and 2.3% (elite). The aggregate goes the other way because the better quarterback attempts far more
  intermediate and deep throws (38% of his throws travel 5+ yd against 32%, 7% against 0% travel 20+) and those
  are intercepted 5-7% of the time for everybody, while the poor one is sacked on 23% of his dropbacks before he
  can throw anything dangerous.
* **Runaway sack rates were NOT fixed**: poor_ol 43.0 -> 40.7%, poor_qb 24.3 -> 22.8%.

### What changed in Phase 4 (mechanisms)

See "Phase 4 - Simulation realism repair" in `DECISIONS.md`, section 10 of `docs/FORMULAS.md` and
`notes/phase4-sim.md`. In short: the QB's picture of a window is as good as his coverage reading; pre-break routes
are judged as the on-time throw; the pull-down depends on processing and a throw that has gone bad by the release
is wasted; scrambling is a judged race with a depth and time limit; a right-handed QB has a blind side; the free
rusher takes a bounded intercept angle; blockers and engaged rushers use delayed observations of the QB.

### After the Phase 4 integration repairs (30 seeds per cell, `node scripts/calibrate.mjs --n 30`, 5,040 snaps)

The integrator changed four mechanisms after the table above was measured (deep-zone carry and incoming deep routes
in `coverageBrain.js`, the outflanked last defender in `pursuit.js`, settled receivers in `routeRunner.js` /
`qbEval.js`). Smaller sample than the table above, so read differences of a point or two as noise.

| metric | band | Phase 4 repair (n=150) | after integration (n=30) | |
|---|---|---|---|---|
| Completion % | 58-70 | 69.4 | **71.9** | now over the band: settled hitches are completed instead of thrown at a drifting receiver |
| Yards / attempt | 6.0-8.5 | **9.1** | **9.3** | still high |
| Interception % | 1.5-4 | 3.1 | 2.8 | in band |
| Sack % | 4-9 | 7.4 | **9.2** | now just over: with a settled receiver judged where he sits, the QB rejects covered hitches he used to throw (Smash 16.9%, Spacing 13.3%) |
| Pressure % | 20-40 | **42** | **44** | still high |
| Explosive % | 6-12 | 11.2 | 11.6 | in band |
| Touchdown % | < 3 | 1.5 | 0.6 | the last defender now takes the angle on a sideline runner |
| Air yards / completion | 6-10 | 6.0 | **5.9** | low |
| YAC / completion | 3.5-6.5 | **7.1** | **6.9** | still high |

By concept: Levels 68% complete, 14.7 Y/A, 38% explosive (was 15.6 / 40.7%); Four Verticals 6.8 Y/A, 6.7% explosive;
Spacing 72.5% for 6.4 Y/A (was 66.9% for 5.6); Smash 82.9% for 7.3 Y/A with 16.9% sacks (was 76.5% / 6.2%).
Still failing checks: blitz sacks (5.0 vs base 9.9) and blitz explosives (6.0 vs 12.5).

Not in the calibration formations, found by the integrator: Smash from Shotgun Trips Right is sacked on roughly half
of the snaps against Cover 1, Cover 2 Man, Tampa 2, Quarters and Cover 6 (40 seeds each) - every read is judged
covered or driven on. The same happens with the settle changes switched off, so it is older than this pass.

### Known residual problems after the Phase 4 integration repairs (history; current list: "Known residual problems, final")

1. Y/A (9.1) and YAC (7.1) are over their bands, pressure (42) one or two points over; 74% of throws still travel
   under 10 yd and Cover 3 / quarters give up 77-80% completions. Underneath zone spacing was not touched.
2. Levels: 38% explosive, 14.7 Y/A after the integrator's deep-zone carry (was 40.7% / 15.6): the post is contested
   now (about a third not completed, 1 in 8 intercepted against Cover 3) but still far too productive.
3. Blitzes still sack less than base calls and give up few big plays; there is still no one-on-one deep shot
   against Cover 0 (Four Verticals against cover0_blitz: 6% complete, 23% intercepted - the seam is thrown hot
   into the free safety's break). Hot routes were not reworked.
4. Runaway sack rates for a weak line or a weak QB (above).
5. Interception % not monotonic in QB rating (above); his interception estimate separates only the top bucket.
6. Coverage items from the Phase-2 audit were not touched: zone and match coverage ignore motion, the Cover 3
   free safety against four verticals, the check-release back running past a free edge, jet-motion re-basing,
   return-motion snap timing.
7. Scrambles: 0.7% runs + ~2% throws on the run (was 0.2%); still low against man coverage with nobody spying.
8. Performance: single thread, 300 default light plays: 94 plays/s after, 82 before, on this container (target
   150 was not reached; no optimisation was attempted, the gain is a side effect).
9. Deep balls: 6.4% of throws travel 20+ yd (6.8% before); completion on posts 71%. Not touched.

## Phase-2 result, kept for history (150 seeds per cell, after the Phase-2 audit repairs)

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

## Phase-2 football-logic checks, kept for history (stock rosters)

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

## Phase-2 attribute sensitivity, kept for history (one group changed, everything else stock; profiles re-run at 60 seeds per cell)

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

## Known residual problems at the end of Phase 2 (history; current list above)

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
