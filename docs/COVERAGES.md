# GRIDIRON LAB - Defensive rule sets

Coaching terminology is not standardised. This file states exactly what each call means **in this simulator**
(`src/defense/*`). Where systems disagree, the choice made here is flagged with *"Here:"*.

Everything below is decided from the offence's **alignment only** (`analyseOffense`): ids, positions, `align`, `onLine`.
Routes, roles, blocking and motion paths are never read (a test feeds poisoned route getters to prove it).

## 1. Vocabulary

| Term | Meaning here |
|---|---|
| Sides `L` / `R` | Always the **offence's** left (+y) / right (-y), for both teams. `LE` (the defence's left end) therefore lines up on side `R`. |
| #1, #2, #3 | Eligible receivers on one side counted **outside-in** from the sideline. A player in the tackle box and at least 1.75 yd behind the line is a *back*, not a numbered receiver; a back split outside the box is numbered like anyone else. |
| Attached | Within 2.6 yd of the tackle (tight end / wing). Kind `te`; the widest receiver is `wide`; other detached receivers are `slot`. |
| Passing strength | Side with more numbered receivers. Ties: wide side of the field when the ball is on a hash, then the tight-end side, then the side of the offset back, then right. |
| Run strength | Tight-end side (more attached receivers); otherwise the passing strength. Fronts are set to the run strength, coverages to the passing strength. |
| Bunch / stack | Bunch: three receivers on a side within 5 yd laterally. Stack: two within 1.25 yd laterally at different depths. |
| Apex | The spot halfway between #2 and the tackle; "apex defender" = the curl-flat / overhang player. |
| Deep quarters 1-4 | Numbered from the offence's **left** sideline to the right (1 and 4 are the outside quarters). |
| MOD / MEG | Corner techniques in Quarters: *Man Only Deep* (man #1 only once he is vertical) / *Man Everywhere he Goes*. |

## 2. Personnel packages (`personnel.js`)

| Id | DL-LB-DB | Players |
|---|---|---|
| `43` | 4-3-4 | LE DT1 DT2 RE / SAM MIKE WILL / CB1 CB2 FS SS |
| `34` | 3-4-4 | LE NT RE / SAM MIKE WILL JACK / CB1 CB2 FS SS. SAM and JACK are stand-up edge backers. |
| `nickel` | 4-2-5 | LE DT1 DT2 RE / MIKE WILL / NB CB1 CB2 FS SS |
| `big_nickel` | 4-2-5 | as nickel, but the fifth DB is a third safety `DB5` instead of a slot corner |
| `dime` | 4-1-6 | LE DT1 DT2 RE / MIKE / NB DB5 CB1 CB2 FS SS (DB5 = second slot corner) |
| `dollar` | 3-2-6 | LE NT RE / MIKE WILL / NB DB5 CB1 CB2 FS SS. *Here:* Dollar is the three-man-line dime. Some systems call a seven-DB group "Dollar"; that group is `quarter` here. |
| `quarter` | 3-1-7 | LE NT RE / MIKE / NB DB5 DB6 CB1 CB2 FS SS (DB6 = third safety) |
| custom | any | `makeCustomPackage({dl, lb, db})` or `{slots:[{id,pos,...}]}` - every coverage still works (section 5). |

**Base rush.** Every down lineman rushes. A three-man line adds an edge backer as fourth rusher only when the package has an
outside linebacker (3-4: `JACK`). Dollar and Quarter therefore rush **three** and drop **eight**. `rushers` on the defence
overrides the count.

## 3. Fronts (`fronts.js`)

Techniques are converted to yards from the **actual** centre / guard / tackle / tight-end spots (shade = 0.45 yd):
0 head-up centre, 1 shade centre, 2i / 2 / 3 inside / head-up / outside guard, 4i / 4 / 5 inside / head-up / outside
tackle, 6 head-up TE, 7 inside shade TE, 9 outside shade TE, wide9 a full man outside. Without a tight end 6 / 7 / 9
are ghost alignments measured from the tackle. *Here:* 7 is the inside shade of the tight end (some systems swap 6 and 7).

| Front | Line (S = run strength, W = weak) |
|---|---|
| `even` | 5(S) 2(S) 2(W) 5(W) |
| `over` | 5(S; 7 on a tight end) 3(S) 1(W) 5(W) |
| `under` | 5(S) 1(S) 3(W) 5(W), plus an outside backer walked up in a 9 on the strong side |
| `odd` (Okie) | 5 0 5, outside backers standing in 9s |
| `bear` | 3 0 3 with edges in 9s (five on the line) |
| `wide9` | wide9(S) 3(S) 1(W) wide9(W) |
| `tite` | 4i 0 4i, outside backers standing in 9s |
| `mint` (penny) | 4i 0 4i with one stand-up edge to the weak side (light box) |

Mapping people to spots: tackles take interior spots (the nose-type `NT`/`DT1` gets the lower technique), ends take end
spots on their own side, surplus linemen take overflow techniques, and empty end / edge spots go to outside linebackers
if the package has them. Rush lanes follow the technique's gap (0/1/2i = A, 2/3/4i = B, 4/5/6/7 = C, 9 = edge); lanes are
unique; after the coverage has chosen its rushers the outermost rusher on each side widens to the `edge` lane with
`contain: true`.

## 4. Alignment (`alignment.js`)

* **Corners** line up over #1 at `cushion` (default 7 yd) with `cornerLeverage` (1 yd inside / outside / head-up).
  Cover 2 / cloud corners squat at min(cushion, 5). `pressLevel >= 0.5` puts corners at 1 yd; `>= 0.9` also presses the
  slot defenders. With no receiver on his side a corner plays 5 yd outside the end man.
* **Nickel / apex players**: a DB lines up on #2 (inside shade, 5 yd; safeties 7.5 yd); a linebacker splits the
  difference between #2 and the tackle (never more than 6 yd outside the tackle). A hook-curl player versus trips walks
  out to #3.
* **Linebackers**: 4.5 yd (outside backers) to 5 yd (inside backers) deep; the box bumps 1.25 yd toward trips.
  3-4 edge backers stay on the line unless a detached slot is on their side and they are dropping.
* **Safeties**: deep-half players 2 yd outside the hashes at `safetyDepth` (default 12); the single-high safety halfway
  between the ball and the middle of the field at `safetyDepth + 1`, shaded 1 yd to the passing strength; quarters
  safeties over #2 at `safetyDepth - 2` (min 8); a rotated-down safety at 6.5-7.5 yd.
* Everyone is clamped 1.5 yd inside the sidelines, 0.75 yd off the ball and in front of the end line (deep players
  compress in the red zone); stacked defenders are slid apart.
* **Disguise** (`disguiseId`) changes only where players stand: `cover2_shell` (two-high), `cover2_squat`,
  `quarters_shell`, `cover1_shell` (single-high: FS to the post, the other safety rolled down strong), `cover3_shell`,
  `cover0_shell` (both safeties down, corners pressed), `press_show`, `off_show`. Assignments are untouched, so e.g.
  Cover 3 behind `cover2_shell` makes the strong safety run down from 12 yd after the snap.

## 5. How roles are mapped onto personnel

Each coverage is an ordered list of roles. A role is filled by the cheapest available defender in a suitability table
(lower = better) plus a penalty for being on the wrong side (corners keep their sides: first corner left, second right;
the nickel goes to the slot side; SS to the passing strength, FS away; SAM to the run strength, WILL / JACK away).
Examples: deep outside zone CB > NB > S; deep middle FS > other safety > SS; curl-flat / apex NB > SS / S > OLB > ILB;
hook ILB > MIKE > OLB > S; middle MIKE > ILB > OLB; robber / down safety SS > S > FS.
So in 4-3 the SAM plays the strong underneath zone that the NB plays in nickel, and in dime a second slot corner plays
what the WILL plays in nickel. Extra droppers (Dollar, Quarter, custom) take the listed *extra* role; if a custom
package has fewer droppers than roles, the roles at the end of the list are dropped.

**Man matchups** are made receiver by receiver in priority order (#1 strong, #1 weak, #2s, #3s, then backs) with the
table: wide receiver CB > NB > S; slot NB > S > CB; tight end SS / S > OLB > NB / ILB; back ILB > OLB > MIKE > S.

## 6. The coverages (`coverages.js`)

Zone landmarks quoted below are the defaults of `zones.js` (section 7); S = passing strength, W = weak side.

### Cover 0 (`cover0`) - shell 0
Five rush (linemen plus the best second-level blitzers), five man from **inside leverage** (nobody is deep), and the one
defender left over spies the quarterback as a low rat (5 yd for a linebacker, 8 yd for a DB). No zone exists.
*Here:* plain Cover 0 keeps the rat; the all-out version is Cover 0 Blitz.

### Cover 1 (`cover1`) - shell 1-high
Rush four. FS: deep middle third. Five man by alignment: corners use the called leverage (default outside, funnelling to
the post safety), slots / tight end outside leverage, backs head-up, all "off" unless pressed. The spare underneath
defender (normally MIKE) plays the low hole (`middle_hook`, 11 yd). Further spares double the strong #1, then spy.

### Cover 1 Robber (`cover1_robber`) - shell 1-high
As Cover 1, but the strong safety is not in the man matchups: he drops to the `robber` zone (9 yd deep over the ball,
14 yd wide) to read the quarterback and jump digs and crossers. A linebacker takes the receiver he would have covered,
so base personnel can end up with a backer on a slot - that is the real cost of the call.

### Cover 2 (`cover2`) - shell 2-high
Rush four. Safeties: deep halves (landmark 17 yd from each sideline, 16 yd deep, floor 12). Corners: hard flats (jam
#1, squat at 5 yd, 11 yd wide from the sideline). Underneath: hook-curl S (NB / SAM), middle hook (MIKE, 11 yd),
hook-curl W (WILL / second slot). Void: the deep middle between the safeties and the deep sidelines behind the corners.

### Cover 2 Man (`cover2_man`) - shell 2-high
Rush four. Two deep halves. Five underneath in man with **trail** technique and forced inside leverage (help is over the
top). Spare defender: low hole.

### Tampa 2 (`tampa2`) - shell 2-high
Identical to Cover 2 except the MIKE: zone `tampa_middle`, landmark **20 yd** deep halfway between the ball and the middle
of the field, owning 13-27 yd between the hashes. That is 9 yd deeper than the Cover 2 MIKE's 11 yd `middle_hook`; before
the snap he only cheats 0.5 yd deeper. The short middle is vacated (an eighth dropper, when the package has one, takes
`middle_hook`). *Here:* the runtime brain makes him open to the passing strength and run to the landmark; he is counted
as an underneath player, so Tampa 2 still reports two deep zones.

### Cover 3 (`cover3`) - shell 1-high - default rotation: Sky
Rush four. Corners deep outside thirds (landmark 9 yd from the sideline, 15 yd deep), FS deep middle third. Four under:
curl-flat S, curl-flat W, hook S, hook W (hooks 4.5 yd outside the ball, 10 yd deep; curl-flat landmark between #1 and #2).
* Base (4-3 / 3-4): **SS rotates down to the strong curl-flat** (Sky), SAM strong hook, MIKE weak hook, WILL weak curl-flat.
* Nickel / big nickel / dime: the nickel (the third safety in big nickel) is the strong curl-flat player and the SS
  rotates down **weak**; in dime the second slot corner replaces the WILL as the weak hook player.

### Cover 3 Sky (`cover3_sky`)
Strict Sky: the SS always rotates down **outside** to the strong `flat` (6 yd), the strong apex (NB / SAM) plays hook-curl
inside him, MIKE middle hook, weak apex weak curl-flat.

### Cover 3 Buzz (`cover3_buzz`)
The SS rotates down **inside** to the strong `hook` (robbing in-breakers), the apex defenders widen to the curl-flats
(NB / SAM strong, WILL weak) and the remaining linebacker plays the weak hook.

### Cover 3 Cloud (`cover3_cloud`) - extra
Strong corner in the `hard_flat`, SS deep outside third over him, FS deep middle, weak corner deep third; under: strong
hook-curl, middle hook, weak curl-flat.

### Cover 4 Drop (`cover4_drop`) - shell 2-high
Spot-drop quarters, no pattern reading. Corners `deep_quarter_1` / `_4`, safeties `_2` / `_3` (landmark 13 yd deep, floor
9). Three under: curl-flat S, middle hook, curl-flat W. Flats are conceded. Defenders drop to grass and break on the throw.

### Quarters Match (`quarters_match`) - shell 2-high
Same people, same pre-snap picture, but every coverage player gets a `match` assignment whose rule
(`matchRuleSpec(rule)`) tells the runtime brain how to convert. Thresholds are data: `carryDepth` 8 yd, `underDepth` 5 yd,
`carryTo` 12 yd, `commDelay` 0.25 s (override with `defense.matchParams`).

| Rule | Key | Converts to |
|---|---|---|
| `q_corner` (MOD) | #1 | #1 vertical past 8 yd: lock man. #1 under 5 yd or out short: sink in the deep outside quarter, eyes to #2 (takes #2 to the corner once the safety calls it). MEG variant: man #1 everywhere. |
| `q_safety` | #2 | #2 vertical past 8 yd: carry him man-to-man. #2 under before 8: **rob #1** from the inside. #2 out before 8: **double #1** inside-and-over, the apex takes #2. #2 crossing: pass him to the hook, rob #1. No #2: help over #1 / poach. |
| `q_apex` | #2 | #2 vertical: collision and carry the seam to 12 yd, pass to the safety, sink under #1. #2 to the flat: take him. #2 under: wall, pass to the hook, expand to #1's curl. Back / #3 to the flat: expand and take him. No #2: play the zone - curl-to-flat off #1; in the solo check against 3x1 (weak corner locked on #1) the weak apex plays the weak hook instead (the back or the first crosser). |
| `q_hook` (MIKE) | #3 / back | #3 vertical: carry until a safety takes over. #3 under: wall and squeeze. #3 to the flat: pass to the apex and hold the hook. Any crosser: collision, carry to the far hash, hand to the far apex. |

Versus 3x1 the corner on the single-receiver side is automatically MEG and the weak safety's `call` is `solo` (free to
poach #3 vertical); strong-side players carry `call: 'stress'`. Every trigger is judged from *perceived* motion after the
defender's recognition delay; pass-offs take `commDelay` and can be blown.

*Phase 5 final:* "No #2: play the zone" no longer ends an apex defender's read. From his zone he keeps reading #3 /
the back: a back releasing toward his sideline is his after a recognition time, unless a crosser is already coming
into his hook (seen past the line, under 8 yd deep, moving his way) - then the crosser is his man and the back is
rallied to. Before this the weak apex in the solo check sat in the weak hook and read nobody (Sail against Quarters
Match: 18.6 yd/play to the back; now 5.9). Measured together on 200 seeds: Sail 5.9, Drive 6.1, Flood 4.6, Dagger 7.6
yd/play. It may be too tight (Flood 72% complete; Levels sacked on 15-21%).

### Cover 6 (`cover6`) - shell 2-high
Quarter-quarter-half. **Quarters to the passing strength** (corner and SS in the two deep quarters on that side), **half to
the weak side** (FS deep half, corner hard flat). Under: curl-flat S, middle hook, hook-curl W. Three deep zones.
*Here:* on a hash with a balanced formation the strength - and the quarters side - goes to the wide field, so the half is
into the boundary.

### Cover 0 Blitz (`cover0_blitz`) - shell 0
Every eligible is manned from **press, inside leverage**, no help of any kind; every other defender rushes: the linemen
plus linebackers / nickel / a safety through the open gaps. Against five eligibles that is **six rushers**; a seventh only
comes when the offence shows fewer than five eligibles (the simulator never leaves an eligible uncovered on purpose).
`blitzers: [ids]` names who comes (the others re-match); `rushers: 5` keeps one man back as a spy.

### Zone Blitz / Fire Zone (`zone_blitz`) - shell 1-high
Five rush, six drop, three deep and three under.
* Rush: the linemen **except the end away from the pressure**, plus second-level blitzers to the passing strength
  (preference NB, outside backer, MIKE, inside backer, safety) through the open lanes - with a four-man line that is two
  blitzers, with a three-man line three.
* The backside end drops off the line to the weak `hook` (the hot throw away from the pressure).
* Deep: corners outside thirds, FS middle third. Under: strong curl-flat (SS rolled down, or the remaining slot player),
  middle hook, and the dropping lineman.

## 7. Zones (`zones.js`)

A zone assignment is `{type:'zone', zone, landmark:{dx,dy}, width, depth, bounds:{dx0,dx1,dy0,dy1}}` in the ball frame.
`landmark` is where the defender drops; `bounds` is the rectangle he owns (`poly` replaces it for custom polygons).
Deep zones are divisions of the **field** (they do not move with the ball, so from a hash the boundary-side defender has
a shorter trip); flats hang off the sidelines and squeeze up to 4 yd toward a compressed formation; curl-flat follows the
midpoint of #1 and #2 (kept 10-19 yd from the sideline); hooks and the middle follow the ball.

Editable per family via `defense.zoneParams` (`depth` = landmark depth, `width`, `span` = front-to-back size, `floor`,
`inset`):

| Family | Zone ids | Landmark depth | Width | Owns (depth) |
|---|---|---|---|---|
| hardFlat | `hard_flat_L/R` | 5 | 11 | 1-9 |
| softFlat | `soft_flat_L/R` | 9 | 12 | 4.5-13.5 |
| flat | `flat_L/R` | 6 | 12 | 2-10 |
| curlFlat | `curl_flat_L/R` | 10 | 14 | 5-15 |
| hook | `hook_L/R` | 10 | 9 | 5.5-14.5 |
| hookCurl | `hook_curl_L/R` | 11 | 11 | 6-16 |
| middleRead | `middle_hook` | 11 | 10 | 6.5-15.5 |
| tampaMiddle | `tampa_middle` | 20 | 13 | 13-27 |
| robber | `robber` | 9 | 14 | 5-13 |
| deepHalf | `deep_half_L/R` | 16 | half the field | 12 to the end line |
| deepThird | `deep_third_L/M/R` | 15 | a third | 12 to the end line |
| deepQuarter | `deep_quarter_1..4` | 13 | a quarter | 9 to the end line |

## 8. Custom assignments

`play.defense.overrides[defId]` replaces the coverage's assignment for that defender (any contract type: man / press /
off / trail, zone, custom rectangle or polygon, spy, double, blitz, delayed blitz, simulated pressure with `dropTo`).
Partial overrides are completed (`completeAssignment`): `{type:'zone', zone:'hook_L'}` gets its geometry, a man override
gets technique / leverage / cushion defaults. The defender then lines up for his override.

## 9. Known simplifications

* One rule set per coverage; real playbooks carry many checks per formation. Only Quarters has an automatic 3x1 check.
* Empty and bunch are handled by the generic numbering rules (no dedicated "box" or "lock and level" checks).
* Corners do not travel with a receiver across the formation; matchups are by side and alignment.
* Pre-snap motion is not re-analysed here: `applyDefense` works from the alignment it is given.
* Cover 0 Blitz never sends a seventh rusher against five eligibles (no peel / green-dog rule yet).
