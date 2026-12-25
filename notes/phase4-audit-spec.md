# Phase 4 audit - spec completeness and honesty

Read-only audit. Nothing under `src/`, `tests/`, `scripts/` or `docs/` was edited. Throw-away scripts, panel text dumps
and screenshots are in `/tmp/gl-audit-spec/` (`*.mjs`, `panel-*.txt`, `sel-*.txt`, `shots/*.png`).

## What was run

- `node scripts/build.mjs --out /tmp/gl-audit-spec/index.html` (134 modules, 4.56 MB), driven with Playwright at
  1440x900 and 412x915 touch. No console error or warning in any session.
- Node probes against the working tree and, where the tree was being edited by others, against a `git archive HEAD`
  copy in `/tmp/gl-audit-spec/head` (same results unless stated).
- `counts.mjs` library counts; `formulas.mjs` 19 numeric checks of docs/FORMULAS.md; `run1.mjs` + `verify1.mjs` hand
  check of the default replay (seed 12345); `verify2.mjs` machine check of 14 statement types over 240 plays
  (6 coverages x 40 seeds); `batch1.mjs` target distribution (300 seeds x 5 coverages); `sit.mjs` situation probe
  (200 seeds x 15 settings); `ui1..ui9.mjs` browser sessions (panels, one-tap, film study, Monte Carlo 100 / matrix /
  heatmaps / 10,000, phone walk-through).
- `node --test "tests/integrity/*.test.js"` on the working tree.

Caveat: `src/sim/qbBrain.js`, `src/sim/qbEval.js` and renderer files were uncommitted edits by other engineers during
the audit. My browser build was taken at the start. Findings 1-4 were re-checked on committed HEAD.

## Findings (ranked)

### 1. MAJOR - The demo play does not demonstrate Dagger: the dig is thrown on 0.2-0.7 % of plays
- 10,000-play browser batch vs Cover 3 (first seed 12345): targets H 6,025 (61.6 %), RB 2,454, X 1,276, **Z (dig) 23
  (0.2 %)**, Y 1. Node, 300 seeds each (HEAD): Cover 3 Z 2/300, Tampa 2 4/300, Quarters Match 3/300; versus Tampa 2 and
  Quarters the back gets 76-82 % of the throws.
- The app's own concept card says "BUILT TO ATTACK Cover 3 ... the dig breaks into empty grass behind the linebackers".
- Mechanism visible in the log (seed 12345): the QB opens on Z at 0.42 s and rejects him at 1.03 s, "1.2s to the
  break", then never returns before taking an outlet at 2.35 s. Z breaks at 2.27 s with 5.2 yd of separation.
- Also in that batch: X (backside comeback) 1,276 targets, 23.7 % complete, 316 interceptions (24.8 % of his targets).
- Fix: a read that is `pre_break` should be held (or revisited) until `breakIn <= anticipationLead` instead of being
  rejected 1.2 s early; evaluate the dig at its break. Already listed as deferred ("QB leaving the first read early").

### 2. MAJOR - Third/fourth-and-long makes the quarterback throw shorter (SPEC 13's own example)
- `sit.mjs`, 200 seeds, Cover 3, HEAD: 1st&10 RB 52 targets, air 4.04 yd; **3rd&8 RB 90, air 2.97, first downs 70/200;
  4th&15 RB 108, air 2.71, first downs 34/200**; 3rd&2 unchanged from 1st&10.
- Cause: `src/sim/qbEval.js:1140-1144` multiplies the value of short-of-sticks throws by as little as 0.3 (0.15 on 4th
  down), so the 5-yd shallow is rejected, and the QB falls through to the checkdown / "finds the outlet" path, which is
  not subject to the same test.
- Fix: apply the sticks logic to the outlet choice too (on 3rd/4th down pick the rejected read with the best
  completion x chance-to-reach-the-marker, and only then the back).

### 3. MAJOR - Decision log / diagnostics say "is sitting on the break point" about a defender ~11 yd away
- `src/sim/qbBrain.js:1037`. Default play, seed 12345, 1.03 s: "linebacker MIKE is sitting on the break point (0 yd at
  arrival)". Recording at tick 62: MIKE (52.1, 20.9), catch point (60.0, 12.3): 11.7 yd. CB2 is 5.1 yd away.
- `verify2.mjs`: in 60 of 67 occurrences (6 coverages x 40 seeds) the named defender is more than 5 yd from the catch
  point. It is the first rejection line of the demo play on every Cover 3 seed checked, and Film Study repeats it as
  "DEFENSE WIN - Z covered: MIKE".
- The number (projected 0 yd at arrival, 2.7 s ahead) is real; the sentence is not. Fix: word it from the projection
  ("MIKE can get to the break point before the ball: projected 0 yd") and print the current distance.

### 4. MAJOR (in-flight) - Working tree fails Integrity rule 6
- `node --test "tests/integrity/rule06-unblocked-edge.test.js"`: HEAD copy 3/3 pass; working tree 1/3 ("RE unblocked
  reached the quarterback on only 46 % of plays", "blind side unblocked: sack rate 0.0 %"). Full integrity run on the
  tree: 97/98. Cause is the uncommitted escape-lane change in `src/sim/qbBrain.js`. Not a defect of the committed app;
  it must not be committed in this state and the threshold must not be lowered.

### 5. MAJOR - No owner-facing statement of limitations; README is one line
- `README.md` is `# claudework`. SPEC 18 asks for simplified mechanics, unsupported features and limitations to be
  documented honestly. They exist only scattered through 1,048 lines of per-engineer `DECISIONS.md` and the notes.
- Fix: README with how to open / build, and a single "what is simplified / not built" list (the Missing rows below).

### 6. MAJOR - Conflict analyzer, optimizer, counterplay not in the build at audit time
- `src/analysis/conflict.js`, `optimizer.js`, `counterplay.js`, `src/ui/features/optimizer/` are untracked work in
  progress; no panel was registered in my build. Today "conflicts" is an overlay inferred from positions.

### 7. MINOR - Two different "Est. completion" numbers for the same play
- Summary panel 53 % / 10 % (value at release, `engine.js:188`), Film Study > Telemetry 87 % / 2 % (value at the
  decision, `telemetry.js:608`). They differ on 218 of 223 thrown plays (e.g. 0.37 vs 0.84). SPEC 11 asks for "at release".
- Fix: show both, labelled "at decision" and "at release", in both places.

### 8. MINOR - "Clean pocket" / "Never pressured" beside "Pressure at release 38 %"
- 38 of 146 "Clean pocket" items have release pressure >= 0.35 (the telemetry module's own PRESSURE_LEVEL); the engine's
  pressure event fires at 0.5 (`linePlay.js:105`). Seed 12345 also lists "DT2 beats RG" 0.13 s before the throw.
- Fix: one threshold; do not emit "Clean pocket" when a rusher has shed before the release.

### 9. MINOR - Other wording that outruns the recording
- "Cushion: WILL ... stayed over the top": WILL is a hook defender trailing a crosser (1.1 yd deeper, 3.8 yd behind,
  state break_on_ball) and had already passed him off. 4 of 32 cushion items are like this (`diagnostics.js:303-313`,
  the test is only "more than 1 yd deeper"). Fix: require a deep / off assignment or >= 3 yd of depth.
- "RB was open and not seen": 89 of 304 "open and not seen" notes are about a back 4 yd behind the line who has just
  left pass protection. Fix: require the receiver past the line (or call it "available as an outlet").
- "occupies the throwing lane ..., 0.2 yd off the ball's path": 24 of 356 are more than 2 yd from the stated value on
  current positions (3.6 yd in one case); the number is a projection. Fix: say "will be".
- Telemetry "Throwing window ... open 1.80s to 2.58s ... how long the quarterback judged the window open": his eyes
  were on X and RB from 1.42 s to 2.35 s, and 2.58 s is after the decision. The series is the evaluator run for every
  receiver each tick, not what he looked at.
- Dev Diagnostics "What the quarterback model sees for each receiver on this tick" keeps showing the frozen
  at-release window values after the ball is gone (7.57 s, play dead: "H (his read) 53%").

### Verified true by hand on seed 12345 (recording positions)
Clean-pocket distance 5.4 yd (5.44); RB nearest defender RE 2.1 yd (2.1); Y nearest MIKE 1.7 yd (1.71); SS 3.2 yd from
X (3.17); CB1 15.4 yd from the catch point (15.6); catch separation 4.0 yd (3.97); FS missed tackle from 0.84 yd (0.84);
DT2 held 2.1 s by RG (ticks 39-165); yards 31.5 = final ball x - LOS; time to throw = release event. Machine-checked
over 240 plays with 0 failures: "covering grass" (81), "open and not seen" eyes and window (304), result yards (167),
time to throw (222), rusher-in-lane geometry (100).

## Requirement matrix

Status: DONE = real and exercised by me; PRESENT = seen in the UI / code, covered by Phase-3 smoke, not re-exercised;
PARTIAL; MISSING; MISLEADING.

### SPEC 01 Technical architecture
| requirement | status | evidence |
|---|---|---|
| Self-contained HTML, no dependencies, runs from file:// | DONE | built file opens from `file://`, no console errors |
| Canvas field, modular systems | DONE | `src/sim`, `src/analysis`, `src/ui` |
| Fixed 60 Hz step, per-tick positions / velocities / assignments / decisions / ball | DONE | 455 frames for 7.57 s; frame layout in `recording.js` |
| Seeded, reproducible | DONE | integrity rule 9 green at HEAD; same seed re-run identical in browser |

### SPEC 02 Field and presentation
| requirement | status | evidence |
|---|---|---|
| 100 yd + end zones, 53 1/3 wide, hashes, numbers | DONE | `shots/d-run.png`, `shots/m-run.png` |
| Zoom, pan, follow, overview | PRESENT | zoom / fit / rotate / follow buttons; camera tracking Off / Ball / Selected / Fit / Whole |
| 22 markers, position labels, direction, jersey numbers, optional names | DONE | numbers drawn when zoomed or selected (`players.js:131`); "Show player names" toggle |
| Dark coaching UI, five regions, collapsible | DONE | desktop three hosts + toolbar; phone tab bar + sheets |

### SPEC 03 Formation and play designer
| requirement | status | evidence |
|---|---|---|
| Formation library (13 named families) | DONE | 29 formations incl. I, Strong I, Weak I, Five-Wide, Unbalanced; 21 offered for 11 personnel |
| Personnel 00-22 | DONE | 9 groupings in both selects |
| Drag-drop, grid snap | PRESENT | Snap toggle, drag in design mode |
| Precise yard coordinates for offense | PARTIAL | read-only in Player panel + arrow-key nudge; defenders have depth / shade sliders |
| Alignment guides, automatic spacing tools | MISSING | `autoSpace` exists in `formations.js`, no UI calls it |
| Formation mirroring | DONE | Flip formation / Mirror whole play |
| Substitute personnel, custom formations | PARTIAL | drag + save as play; substitutions not built (DECISIONS.md:680) |
| Legality checker + sandbox | DONE | "Legal formation, 7 on the line", rule checklist, sandbox toggle |
| Route editor: points, sharp / rounded / speed cuts, depth, pauses, speed | DONE | waypoint table with depth, lateral, cut, speed in %, hold |
| 36 preset routes in 8 categories | DONE | all 36 SPEC names present |
| Release timing, depth, stem, break, end behaviour | DONE | release delay, stem straight / in / out, break angle, after-last-point |
| Acceleration after the break, preferred leverage | PARTIAL | no acceleration control; leverage only as stem lean |
| No instant cuts | DONE | Z dig 9.9 -> 4.3 yd/s, X comeback 9.8 -> 2.0 yd/s in the log |
| 16 concepts | DONE | all 16 |
| Motion: jet, orbit, return, shift (+ across) | PRESENT | five buttons + rules; snap-on-motion timing control not found |
| Conditional option routes | PRESENT | "Run it as drawn / Break either way"; QB miscommunication not verified |

### SPEC 04 Attributes
| requirement | status | evidence |
|---|---|---|
| 0-99 profile per player, all SPEC attributes | DONE | every SPEC attribute has a key in FORMULAS.md section 2; editor per player |
| Documented formulas that match the code | DONE | 19/19 numeric checks match (speed, decel, reaction, recognition, throw velocity, release, deep sigma, hands, shed rate, anchor x mass, reach, cut retention, sigma at 5 / 30 yd, fatigue, turn rate, jump reach, catch radius, pressure penalty, 40 times 4.77 / 4.41) |
| Height, weight, arm length, reach | DONE | Body section; formulas checked |
| Archetypes, saved profiles | PRESENT | 37 archetypes, tiers, Saved profiles |
| Roster creation, position substitutions | MISSING | documented |
| Fatigue and variability | PARTIAL | one global fatigue slider (changes outcomes), one variance scale; no per-player fatigue |

### SPEC 05 Defense
| requirement | status | evidence |
|---|---|---|
| 7 packages | DONE | 4-3, 3-4, Nickel, Big Nickel, Dime, Dollar, Quarter |
| Custom personnel packages | MISSING | `makeCustomPackage` exists, no UI |
| Fronts, cushion, leverage, safety depth | PRESENT | 8 fronts; cushion / leverage / safety depth / press controls |
| 14 coverages with distinct behaviour | DONE | 15 listed; Cover 3 / Tampa 2 / Quarters give different assignments and results on seed 12345 |
| Rule set documented per coverage | DONE | docs/COVERAGES.md + "THE RULES" card |
| Per-defender jobs: man, zone, rush, spy, double | PRESENT | job select; man technique / leverage / cushion; rush delay; simulated pressure |
| Editable zone depth / width | PRESENT | landmark depth, side, width, depth |
| Free-drawn polygon zones | MISSING | documented (DECISIONS.md:749) |
| Receiver numbering, pattern-match, carry, pass-offs, errors | PRESENT | pass-off / blown events in the log; match parameter box |
| No omniscience | DONE (by test) | `tests/integrity/no-omniscience.test.js` green |

### SPEC 06 Line play
| requirement | status | evidence |
|---|---|---|
| Man / full slide / half slide / max, RB / TE check-release, individual assignments | PRESENT | 6 calls, Route / Check / Block per player, per-blocker target |
| Double teams as a design control | PARTIAL | no explicit control (two blockers can be pointed at one rusher) |
| Dynamic pocket, free rusher, step-up / scramble / throwaway | DONE at HEAD | rule 6 green at HEAD; red on the working tree (finding 4) |
| Pressure, time to pressure, pocket integrity, wins, hits, sacks in the report | PARTIAL | present; thresholds disagree (finding 8) |

### SPEC 07 Quarterback
| requirement | status | evidence |
|---|---|---|
| Progression editor: order, kind, timing | DONE | Read / Alert / Hot / Checkdown per row, reorder, min time |
| Pure, half-field, high-low, defender key, coverage read, hot, checkdown | PRESENT | mode select has all five; hot receiver select |
| Pre-snap read, disguise can mislead | PRESENT | presnap_read / postsnap_confirm events; 8 disguises |
| Evaluation factors (separation, catch point, closing, lane, INT, flight, pressure, sticks, YAC) | DONE | every log line carries them from the event data |
| Aggressiveness, risk, min separation, anticipation | PRESENT | four sliders |
| Responds to down and distance sensibly | MISLEADING | finding 2 |
| Timestamped plain-English decision log from real states | PARTIAL | timestamps and numbers real; "sitting on the break point" false (finding 3) |
| On-field read, vision, target, window, completion / INT, pocket time | PRESENT | QB vision, lanes, windows, catch-point overlays |

### SPEC 08-09 Ball, catch, YAC
| requirement | status | evidence |
|---|---|---|
| 3D ball, throw types, attribute-driven error | DONE | release event: type, speed, apex, error; z in every frame |
| Tips, PBU, INT, drops, contested catch | PRESENT | outcomes seen in batches (INT 3.5 %, incompletions) |
| YAC, pursuit, missed / broken tackles, natural endings | DONE | missed_tackle and tackle events checked against positions |

### SPEC 10 Replay and film study
| requirement | status | evidence |
|---|---|---|
| Play, pause, restart, step, loop, scrub | DONE | transport controls |
| Speeds 0.1x-4x | DONE | 0.1, 0.25, 0.5, 1, 2, 4 on desktop and phone |
| Inspect every player at any tick | DONE | Dev Diagnostics player table |
| 15 overlays | DONE | 19 toggles; block winner, time-to-QB, catch points, conflicts are inferred (documented) |
| Follow / isolate a player | PRESENT | camera tracking; "Selected defender's job" |
| Side-by-side synchronized comparison | PRESENT | What-If side by side; A pane view-only |
| Replay never recalculates | DONE (by test) | rule 10 green |

### SPEC 11 Telemetry
| requirement | status | evidence |
|---|---|---|
| Offensive telemetry table (11 metrics) | DONE | Film Study > Telemetry |
| Est. completion / INT "at release" | MISLEADING | finding 7 |
| Report for every eligible receiver, all listed metrics | DONE | 5 receivers; max / avg / break / release / arrival separation, duration, distance, time open, earliest / latest window, catch point |
| Separation vs window distinguished; time-series graph | DONE | `shots/d-film-receivers-chart.png`; explanatory note |
| Plain-English diagnostics, both sides | PARTIAL | 17 items on the demo play; findings 3, 8, 9 |

### SPEC 12 Monte Carlo
| requirement | status | evidence |
|---|---|---|
| 10 / 100 / 1,000 / 10,000 | DONE | 10,000 finished in 122 s on 3 workers, worst frame gap 150 ms, live progress |
| Progress, cancel, background | DONE | progress text + cancel button; cancel covered by Phase-3 smoke |
| Configurable variation by category | PARTIAL | one "Performance variance scale"; `play.variance.{performance, reaction, execution}` has no control |
| Aggregate report (all listed stats) | DONE | 13 stats with 95 % ranges, outcomes, histogram, target table |
| Coverage comparison matrix | PARTIAL | 15 coverages, sortable; 10 / 100 / 1,000 per coverage only |
| Heatmaps | DONE | 7 layers, 3 cell sizes, field overlay |
| Identical-seed A/B | PRESENT | What-If paired batch |
| "Simulated estimate" labelling | DONE | banner on every Monte Carlo tab, Help, first-run hint |

### SPEC 13 Situation
| requirement | status | evidence (`sit.mjs`, 200 seeds) |
|---|---|---|
| Down and distance | MISLEADING | changes results, wrong direction (finding 2); 2nd down alone identical |
| Line of scrimmage, hash | PRESENT | red zone changes yards only |
| Score, quarter, clock | PARTIAL | only together late (Q4 1:00 down 7 changes; each alone identical) |
| Offensive aggressiveness | PARTIAL | 3 of 200 plays change at 100 % |
| Defensive aggressiveness, timeouts | MISSING | stored, identical results, no control (documented) |
| Fatigue, wind, rain | DONE | fatigue 0.8 and rain 1 change results |

### SPEC 14 Playbook
| requirement | status | evidence |
|---|---|---|
| Save, name, folders / tags, duplicate, delete, localStorage, JSON import / export | PRESENT | Playbook panel; Phase-3 smoke round trip |
| Undo / redo, mirror, route copy, branch | PRESENT | History tab, Copy route, Mirror |
| Saved formations, personnel packages, route templates, rule sets, saved results | MISSING | only whole plays and player profiles are saved |
| Image export | PRESENT | PNG field / diagram / card |
| Printable documents, report export | PARTIAL | event log as .txt only |

### SPEC 15 Coaching tools
| requirement | status | evidence |
|---|---|---|
| Lab parameters without code | DONE | 31 sliders with ranges and defaults |
| Who occupies whom / conflicts | PARTIAL | "Defender on him most", Conflicts overlay; analyzer in progress (finding 6) |
| What-If rerun under identical conditions, differences shown | PRESENT | snapshot A, same-seed run, paired batch, one-variable sweep |

### SPEC 16 Integrity
| requirement | status | evidence |
|---|---|---|
| 12 rules with tests | DONE at HEAD | 13 files; HEAD green; working tree 97/98 (finding 4) |
| Developer diagnostics panel | DONE | assignments, states, decision scores, transitions, perception delays, timing, self-checks |

### SPEC 17 Demo play
| requirement | status | evidence |
|---|---|---|
| Boots into 11-personnel Shotgun Trips Dagger vs Nickel Cover 3 | DONE | title, selects, 5 routes |
| Clear-out, dig, shallow, backside isolation, RB checkdown | DONE as drawn | Y seam, Z dig, H shallow, X comeback, RB check-release |
| Attacks the intermediate middle | MISLEADING | finding 1 |
| Press Play works; one-tap Tampa 2 / Quarters re-runs | DONE | desktop and phone; same seed, MIKE becomes `tampa_middle` |

### SPEC 18 / expansion
| requirement | status | evidence |
|---|---|---|
| No placeholders / dead buttons | PRESENT | Phase-3 sweep; nothing dead found by me |
| Honest documentation of limitations | PARTIAL | finding 5 |
| Conflict analyzer, optimizer, counterplay | MISSING in build | finding 6 |

## Not checked
- Physical Android device. Cancel mid-batch, playbook round trip, What-If diff and PNG export were not re-exercised
  (covered by the Phase-3 smoke run). Option-route miscommunication and snap-on-motion timing were not exercised.
- The 10,000-play run was done once, in headless Chromium.
