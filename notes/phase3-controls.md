# Phase 3 - control inventory and dead-control sweep

Written by the Phase-3 integrator. This is the list of every interactive control in the app, what it writes, and the
evidence that it is not a dead control. Regenerate it after adding controls (method below).

## 1. Result

- **1070 kinds of control** were found in the toolbar, transport bar, field controls, overlay menu and the 18 panels
  (a "kind" is one control per repeated row: 22 roster rows or 31 engine sliders with the same shape count once per
  distinct `data-gl` stem; numeric suffixes are collapsed).
- **1003** produced a measurable effect the first time they were pressed. **67** did nothing on the first press
  because they were already in that state (the active button of a group, a stepper at its limit) or were disabled
  until they had something to act on; every one of those was re-tested after changing the state first (section 3).
- **No dead control was found, and none was removed.** No control threw, and no console error was logged during the
  sweeps at 1440x900 (mouse) and 412x915 (touch).
- Controls that the engine does not consume were already left out by the feature engineers and are shown as text
  only: `situation.defAggression`, `timeoutsOff`, `timeoutsDef` ("Stored, not simulated" in Coaching Lab > Situation),
  the quarterback's drop depth (read-only next to the drop type), rush "contain" and the call-level rusher lists.

- The same sweep was repeated at **1024x768 (mouse)** and **360x640 (touch)**: 1,006 and 1,001 kinds of control, no
  console error, and no control that worked at the two main viewports failed there (the only differences were
  buttons already in their state). Real pointer input reached every control except the ones inside collapsed
  sections and five phone taps that landed while a toast was still on screen (one matrix cell, one starter play,
  "Download again", the sheet close button, one event row); those were clicked through the DOM and worked.

What "effect" means here: after the control is activated with a real click / tap (or a real `<select>` choice, a
typed number, a slider `input` + `change`), at least one of these changed: the store state (which top-level slices,
and for the play which paths), the DOM of the app, the camera, the clipboard, a file download or a file chooser.

## 2. Method

1. `scratch sweep` (Playwright, the built single-file app from `file://`): for the chrome and for each panel, in four
   states (design with receiver Z selected, replay with Z selected, design with a cornerback selected, design with
   nobody selected) enumerate every visible `button, select, input, textarea, summary, [role=tab], row` and activate
   each kind once; record what changed; restore the demo play; re-open internal tabs and sections until no unseen
   control is left.
2. **Engine probe.** When a control changed the PlayConfig, the new play and the demo play were both simulated on
   seeds 11, 22 and 33 through the store's own `runSim`, and the results + middle and last recorded frames were
   compared ("differs on n/3 seeds" in the tables).
3. **Second pass** for everything that showed no effect or was disabled (section 3).
4. Controls that changed the play but not the simulation on those three seeds were then probed in Node on 40 seeds
   and in the scenario that exercises them (notes below). Three seeds of one play is a weak probe by design: most
   ratings only matter for the player who is thrown to, pressed or blocked.

Notes referred to from the "engine probe" column:

- **S (situation).** Measured on 40 seeds of the demo play: 3rd down 34/40 and 4th down 35/40 differ, distance 3 yd
  15/40, distance 20 yd 10/40, starting fatigue 40/40, 4th quarter + 40 s 13/40, 2nd quarter + 20 s 13/40, offensive
  aggressiveness 1/40. 2nd down alone, the quarter alone and the score alone change nothing: the engine's late-game
  rules need quarter, clock and score together, and the panel says so under "What the simulation reacts to".
  Proven per field by `tests/ui-lab/situation.test.js` ("every field the editor offers a control for changes the
  simulation").
- **R (ratings and body).** For Z on the demo play (he is almost never thrown to against Cover 3) catching, release,
  short / medium route running, stamina and body size change nothing on 40 seeds. The same ratings on H, who is the
  usual target: catching 27/40, contested catch 11/40, short route running 11/40, weight 19/40, arm length 5/40,
  height 2/40; stamina changes every play once starting fatigue is above zero. Blocking ratings shown under "Show
  off-position ratings" are not used by a receiver who runs a route. `tests/regression/live-knobs.test.js` proves
  every rating changes a play in the scenario that uses it, and `tests/ui-players/` proves the panel's edits do.
- **P (engine sliders).** `tests/ui-lab/params.test.js` ("ALL parameters are consumed") moves each of the 31 sliders
  across its range in the scenario that exercises it; `sackRange`, `mentalErrorScale`, `defCommErrorRate` and
  `windEffect` need a blitz, man coverage, low-awareness defenders or wind, and the wind slider says when it is
  inactive.
- **Q (quarterback and reads).** On 40 seeds: swapping reads 2 and 3, removing a read, a "not before" time on a
  real read and changing an alert to a read each differ on 40/40; risk tolerance 16-20/40; aggressiveness 3-5/40;
  minimum separation 4 yd 5/40; anticipation 0.1 4/40. The first row of the demo play is an "alert" that is off
  against Cover 3, so moving or delaying that one row changes nothing here. The hot receiver only matters when the
  quarterback sees a free rusher. The sandbox switch does nothing on a legal formation; on an illegal one it decides
  whether Run is allowed. Covered by `tests/ui-offense/`.
- **D (defender jobs).** Zone depth, rush delay and rush move differ on other seeds and defenders
  (`tests/ui-defense/`: man reassignment, zone change, cushion and added blitzer on 3/3 seeds; rush move on at
  least one of six).
- **M (motion).** In the sweep the selected receiver was Z, who is on the line of scrimmage; putting him in motion
  makes the formation illegal, the Rules section explains it and Run is refused unless the sandbox is on. Motion for
  an off-the-line player (H, RB) is exercised by `tests/ui-offense/smoke.checks.mjs`.

## 3. Second pass: controls that did nothing on the first press

| panel | control | verdict after changing the state first |
| --- | --- | --- |
| chrome | `tool-select` "Select and drag players or route points" | works: changes ui |
| chrome | `undo` "Undo (Z)" | works: changes play,history |
| chrome | `redo` "Redo (Y)" | works: changes play,history |
| chrome | `overlays-preset-default` "The view the app starts with." | works: changes overlays |
| play-setup | (in `host-left`) "2 Z Dig 15 yd" | hand-checked: tapping another row and then this one changes the selection / the report shown |
| play-setup | (in `host-left`) "Decrease Down" | works: changes play,history |
| play-setup | (in `sheet-body`) "2 Z Dig 15 yd" | hand-checked: tapping another row and then this one changes the selection / the report shown |
| play-setup | (in `sheet-body`) "Decrease Down" | works: changes play,history |
| roster | (in `host-left`) "Z 14 Marcus Venn Dig" | hand-checked: tapping another row and then this one changes the selection / the report shown |
| roster | (in `host-left`) "C 24 Darius Vance Deep third (L) @ 15 yd" | hand-checked: tapping another row and then this one changes the selection / the report shown |
| roster | (in `sheet-body`) "Z 14 Marcus Venn Dig" | hand-checked: tapping another row and then this one changes the selection / the report shown |
| roster | (in `sheet-body`) "C 24 Darius Vance Deep third (L) @ 15 yd" | hand-checked: tapping another row and then this one changes the selection / the report shown |
| defense-setup | `defense-quick-cover3` "Switch to Cover 3" | works: changes play,history |
| defense-setup | `defense-blitz-lane` "The nearest open lane A gap left (center / l" | form input: read when its action button is pressed |
| defense-setup | `defense-drop-zone` "The hook zone on his side Flat (L) Flat (R) " | form input: read when its action button is pressed |
| defense-setup | `defense-rush-move-auto` "He picks power or finesse from his own ratin" | hand-checked with a rusher selected: changes `defense.players[i].assignment.move` |
| defense-setup | `defense-leverage-outside` "Outside" | works: changes play,history |
| defense-setup | `defense-press-0` "Nobody presses" | works: changes play,history |
| defense-setup | `defense-reset-defender` "Remove his custom job and hand-placed spot" | enabled once a defender has a custom job or spot; then changes the play (removes it) |
| defense-setup | `defense-reset-custom` "Remove custom jobs and spots" | enabled once a defender has a custom job or spot; then changes the play (removes it) |
| film | `film-focus-clear` "Remove the rings around the highlighted play" | works: changes film |
| film | `film-rx-Z` "Z dig 7.4 yd 0.00s" | hand-checked: tapping another row and then this one changes the selection / the report shown |
| players | `players-compare-a` "Choose a player… QB · Cole Maddox LT · Dariu" | works: changes selection |
| players | `players-pick` "Choose a player… QB · Cole Maddox LT · Dariu" | works: changes selection |
| players | `players-tier-starter` "The archetype exactly as shipped: the baseli" | works: changes play,history |
| players | `players-profile-name` "Profile name" | form input: read when its action button is pressed |
| players | `players-profile-apply-0` "Apply" | hand-checked: applying a saved profile to another player changes his ratings |
| players | `players-reset` "Restore the archetype, ratings and body this" | enabled once the player differs from his default; then restores him |
| players | `players-multi-attr` "Speed Acceleration Agility Strength Change o" | form input: read when its action button is pressed |
| players | `players-multi-value` | form input: read when its action button is pressed |
| players | `players-multi-tier-elite` "Archetype ratings +5 on everything his posit" | works: changes play,history |
| players | `players-multi-tier-starter` "The archetype exactly as shipped: the baseli" | works: changes play,history |
| players | `players-multi-tier-backup` "Archetype ratings -10 on everything his posi" | works: changes play,history |
| players | `players-multi-apply` "Apply to selected" | works: changes play,history |
| players | `players-multi-reset` "Reset selected" | works: changes play,history |
| lab | `lab-sit-down-1` "1st" | works: changes play,history |
| lab | `lab-sit-quarter-1` "1st" | works: changes play,history |
| lab | `lab-sit-weather-reset` "No wind, no rain" | hand-checked with wind and rain set: clears `situation.wind` and `situation.rain` |
| offense | `offense-wp-0-speed-inc` "More: Speed in" | works: changes play |
| offense | `offense-wp-0-pause-dec` "Less: Hold" | works: changes play |
| offense | `offense-release-delay-dec` "Less: Release delay" | works: changes play |
| offense | `offense-stem-straight` "Runs the stem straight up the field." | works: changes play,history |
| offense | `offense-route-copy-to` "Copy this route to" | form input: read when its action button is pressed |
| offense | `offense-motion-none` "He lines up and stays set until the snap." | works: changes play,history |
| offense | `offense-role-Y-route` "Route: Releases into his route at the snap." | works: changes play,history |
| offense | `offense-role-RB-check_release` "Check, then release: Pass-protects first. If" | works: changes play,history |
| offense | `offense-block-LT` "LT blocks" | works: changes play,history |
| offense | `offense-block-LG` "LG blocks" | works: changes play,history |
| offense | `offense-block-C` "C blocks" | works: changes play,history |
| offense | `offense-block-RG` "RG blocks" | works: changes play,history |
| offense | `offense-block-RT` "RT blocks" | works: changes play,history |
| offense | `offense-block-RB` "RB blocks" | works: changes play,history |
| offense | `offense-read-0-min-dec` "Less: Not before" | works: changes play |
| offense | (in `offense-qb-style`) "Aggressiveness (number)" | hand-checked: typing 0.55 / 0.8 writes `offense.qb.<setting>` |
| offense | (in `offense-qb-style`) "Risk tolerance (number)" | hand-checked: typing 0.55 / 0.8 writes `offense.qb.<setting>` |
| offense | (in `offense-qb-style`) "Separation he wants (number)" | hand-checked: typing 0.55 / 0.8 writes `offense.qb.<setting>` |
| offense | (in `offense-qb-style`) "Anticipation (number)" | hand-checked: typing 0.55 / 0.8 writes `offense.qb.<setting>` |
| offense | `offense-read-0-up` "Move Y earlier" | first / last row of the read order cannot move further; the same button on the other rows changes `offense.qb.progression` |
| offense | `offense-read-4-down` "Move RB later" | first / last row of the read order cannot move further; the same button on the other rows changes `offense.qb.progression` |
| whatif | `whatif-run-pair` "Run A and B on this seed" | works: changes sim,replay |
| whatif | `whatif-new-seed` "Pick another random seed and run both plays " | works: changes play,sim,compare,replay,history |
| whatif | `whatif-batch-run` "Run paired batch" | works: changes whatif |
| playbook | `playbook-undo` "Undo the last edit (Ctrl+Z)" | works: changes play,history |
| playbook | `playbook-redo` "Redo (Ctrl+Y)" | works: changes play,history |
| playbook | `playbook-history-0` "The play as it is now" | works: changes play,history |
| playbook | `playbook-import-text` "JSON text to import" | form input: read when its action button is pressed |
| playbook | `playbook-export-link` "A link that opens this play (works when the " | works: updates the panel |

## 4. Every control

"desktop / phone" = the 1440x900 mouse sweep and the 412x915 touch sweep. "reached by DOM click" means the real
pointer could not reach the control at that moment because it sat inside a collapsed section (the route library and
the waypoint editor start collapsed) or under a toast; the script then clicked it through the DOM. Opened normally
these controls take real taps (`tests/ui-offense/smoke.checks.mjs` taps them).

### Toolbar, transport bar, field controls, layers popover, panel chrome

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| `seed` "Random seed (same seed + same play = same re" | type | PlayConfig: `seed`; re-runs the simulation | n/a (the probe fixes its own seeds) - Run uses it | desktop: ok; phone: not shown in the swept states |
| `new-seed` "New random seed" | tap | PlayConfig: `seed` | n/a (the probe fixes its own seeds) - Run uses it | desktop: ok; phone: not shown in the swept states |
| `run` "Simulate the play (Space)" | tap | runs the simulation |  | desktop: ok; phone: ok |
| `playbook-toolbar` "Playbook" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `help` "Help: how the lab works, shortcuts, about th" | tap | view setting: `ui.activePanel` |  | desktop: ok; phone: not shown in the swept states |
| (in `toolbar`) "Toggle left sidebar" | tap | view setting: `ui.panels`; camera |  | desktop: ok; phone: not shown in the swept states |
| (in `toolbar`) "Toggle bottom panel" | tap | view setting: `ui.panels`; camera |  | desktop: ok; phone: not shown in the swept states |
| (in `toolbar`) "Toggle right sidebar" | tap | view setting: `ui.panels`; camera |  | desktop: ok; phone: not shown in the swept states |
| `formation` "Shotgun 2x2 (Doubles) Shotgun Trips Right Sh" | pick | PlayConfig: `name`, `offense.formationId`, `offense.players[i].align.dy`; camera | differs on 3/3 seeds | desktop: ok; phone: not shown in the swept states |
| `personnel` "00 01 10 11 12 13 20 21 22" | pick | PlayConfig: `name`, `offense.personnel`, `offense.formationId`; camera | differs on 3/3 seeds | desktop: ok; phone: not shown in the swept states |
| `concept` "Dagger Mesh Flood Smash Four Verticals Stick" | pick | PlayConfig: `name`, `offense.conceptId`, `offense.players[i].route.name`; camera | differs on 3/3 seeds | desktop: ok; phone: not shown in the swept states |
| `def-personnel` "4-3 Base 3-4 Base Nickel (4-2-5) Big Nickel " | pick | PlayConfig: `name`, `defense.personnel`, `defense.players[i].id`; camera | differs on 3/3 seeds | desktop: ok; phone: not shown in the swept states |
| `coverage` "Cover 0 Cover 1 Cover 1 Robber Cover 2 Cover" | pick | PlayConfig: `name`, `defense.coverageId`, `defense.players[i].align.dx`; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `quick-cover3` "Switch to Cover 3 and re-run the same seed" | tap | runs the simulation |  | desktop: ok; phone: ok |
| `quick-tampa2` "Switch to Tampa 2 and re-run the same seed" | tap | PlayConfig: `name`, `defense.coverageId`, `defense.players[i].align.dx`; re-runs the simulation | differs on 3/3 seeds | desktop: ok; phone: ok |
| `quick-quarters_match` "Switch to Quarters Match and re-run the same" | tap | PlayConfig: `name`, `defense.coverageId`, `defense.players[i].align.dy`; re-runs the simulation | differs on 3/3 seeds | desktop: ok; phone: ok |
| `zoom-in` "Zoom in (+)" | tap | camera |  | desktop: ok; phone: ok |
| `zoom-out` "Zoom out (-)" | tap | camera |  | desktop: ok; phone: ok |
| `fit` "Fit the play (F); press again for the whole " | tap | camera |  | desktop: ok; phone: ok |
| `rotate` "Rotate: offense attacks up / right" | tap | view setting: `ui.fieldOrientation`; camera |  | desktop: ok; phone: ok |
| `follow` "Track the ball during replay" | tap | view setting: `ui.follow`; camera |  | desktop: ok; phone: ok |
| `layers` "Overlays" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `stage`) "Close overlays" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `tool-select` "Select and drag players or route points" | tap | was already in that state in the first pass; second pass: works: changes ui |  | desktop: already in that state; phone: already in that state |
| `tool-draw` "Tap the field to lay a new route for the sel" | tap | view setting: `ui.tool` |  | desktop: ok; phone: ok |
| `snap` "Snap to a half-yard grid" | tap | view setting: `ui.snap` |  | desktop: ok; phone: ok |
| `undo` "Undo (Z)" | tap | disabled until it has something to act on; second pass: works: changes play,history |  | desktop: disabled; phone: disabled |
| `redo` "Redo (Y)" | tap | disabled until it has something to act on; second pass: works: changes play,history |  | desktop: disabled; phone: disabled |
| `restart` "Restart (R)" | tap | replay cursor / transport; camera |  | desktop: ok; phone: ok |
| (in `host-right`) "Collapse right sidebar" | tap | view setting: `ui.panels`; camera |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "Collapse left sidebar" | tap | view setting: `ui.panels`; camera |  | desktop: ok; phone: not shown in the swept states |
| `bottom-size` "Change bottom panel height" | tap | view setting: `ui.bottomSize`; camera |  | desktop: ok; phone: not shown in the swept states |
| (in `host-bottom`) "Collapse bottom panel" | tap | view setting: `ui.panels`; camera |  | desktop: ok; phone: not shown in the swept states |
| `step-back` "Step back one tick (Left arrow)" | tap | replay cursor / transport; camera |  | desktop: ok; phone: ok |
| `overlays-preset-default` "The view the app starts with." | tap | was already in that state in the first pass; second pass: works: changes overlays |  | desktop: already in that state; phone: already in that state |
| `overlays-preset-coverage` "Zones, man lines, leverage, separation and c" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-preset-protection` "The pocket, the rush and every block." | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-preset-qb` "Vision, read, lanes, windows and the ball." | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-preset-clean` "Routes only." | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-routes` "The routes as drawn. Numbers are the quarter" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-separation` "A ring around each eligible receiver out to " | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-zones` "Each zone defender's area and the landmark h" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-man` "Who each man defender, double or spy is assi" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-leverage` "Where each cover defender sits on his receiv" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-conflict` "Zone defenders caught between two receivers:" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-defense-focus` "Selected defender's job" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-qb-vision` "The quarterback's recorded field of vision a" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-lanes` "The line from the quarterback to each eligib" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-windows` "How open the quarterback rates each receiver" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-catch-point` "Where the quarterback projects each catch, t" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-pressure` "The pocket the blockers form around the quar" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-blocking` "Who is locked up with whom, and who is winni" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-trails` "Where every player has actually run so far. " | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-velocity` "An arrow showing where each player will be i" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-pursuit` "After the catch: the straight line each defe" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-film-focus` "Film highlight (replay only)" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-montecarlo-heat` "Monte Carlo heatmap" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-whatif-ghost` "Play A ghost" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-legend-toggle` "What the colours mean" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `stage`) "Player names" | tap | view setting: `ui.showNames` |  | desktop: ok; phone: ok |
| `draw-done` "Finish the route" | tap | view setting: `ui.tool` |  | desktop: ok; phone: ok |
| `play-pause` "Play (Space)" | tap | replay cursor / transport |  | desktop: ok; phone: ok |
| `step-forward` "Step forward one tick (Right arrow)" | tap | replay cursor / transport |  | desktop: ok; phone: ok |
| `loop` "Loop" | tap | replay cursor / transport |  | desktop: ok; phone: ok |
| `scrubber` "Replay position" | slide | replay cursor / transport |  | desktop: ok; phone: ok |
| `speed` "Playback speed" | pick | replay cursor / transport |  | desktop: ok; phone: ok |
| `edit` "Back to the play designer (E)" | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| `play-pause` "Pause (Space)" | tap | replay cursor / transport |  | desktop: ok; phone: ok |
| `to-replay` "Back to the replay" | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| `overflow` "More actions" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |
| `tab-design` "Design" | tap | view setting: `ui.activeSheet`; camera |  | desktop: not shown in the swept states; phone: ok |
| `sheet-size` "Expand / shrink sheet" | tap | view setting: `ui.sheetSize`; camera |  | desktop: not shown in the swept states; phone: ok |
| `sheet-close` "Close sheet" | tap | camera |  | desktop: not shown in the swept states; phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `tab-players` "Players" | tap | view setting: `ui.activeSheet`, `ui.sheetSize`; camera |  | desktop: not shown in the swept states; phone: ok |
| `tab-defense` "Defense" | tap | view setting: `ui.activeSheet`; camera |  | desktop: not shown in the swept states; phone: ok |
| `tab-replay` "Replay" | tap | view setting: `ui.activeSheet`; camera |  | desktop: not shown in the swept states; phone: ok |
| `tab-analyze` "Analyze" | tap | view setting: `ui.activeSheet`; camera |  | desktop: not shown in the swept states; phone: ok |
| `tab-more` "More" | tap | view setting: `ui.activeSheet`; camera |  | desktop: not shown in the swept states; phone: ok |

### Play (`play-setup`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| (in `host-left`) "OFFENSE" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| `panel-formation` "Shotgun 2x2 (Doubles) Shotgun Trips Right Sh" | pick | PlayConfig: `name`, `offense.formationId`, `offense.players[i].align.dy`; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `panel-personnel` "00 personnel: 0 RBs, 0 TEs, 5 WRs 01 personn" | pick | PlayConfig: `name`, `offense.personnel`, `offense.formationId`; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `panel-concept` "Dagger Mesh Flood Smash Four Verticals Stick" | pick | PlayConfig: `name`, `offense.conceptId`, `offense.players[i].route.name`; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `host-left`) "SITUATION 1st & 10 at OWN 35" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "Increase Down" | tap | PlayConfig: `situation.down` | 0/3 here; live in its scenario - note S | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "Decrease Distance" | tap | PlayConfig: `situation.distance` | 0/3 here; live in its scenario - note S | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "Increase Distance" | tap | PlayConfig: `situation.distance` | 0/3 here; live in its scenario - note S | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "Decrease Ball on" | tap | PlayConfig: `situation.losX`; camera | differs on 3/3 seeds | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "Increase Ball on" | tap | PlayConfig: `situation.losX`; camera | differs on 3/3 seeds | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "Left hash" | tap | PlayConfig: `situation.ballY`, `offense.players[i].align.dy`, `offense.players[i].align.dy`; camera | differs on 3/3 seeds | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "Middle" | tap | camera |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "Right hash" | tap | PlayConfig: `situation.ballY`, `offense.players[i].align.dy`, `offense.players[i].align.dy`; camera | differs on 3/3 seeds | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "ROUTES & PROGRESSION 5 routes" | tap | camera |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "1 ! Y Seam 34 yd" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "2 Z Dig 15 yd" | tap row | was already in that state in the first pass; second pass: hand-checked: tapping another row and then this one changes the selection / the report shown |  | desktop: already in that state; phone: not shown in the swept states |
| (in `host-left`) "3 H Shallow Cross 5 yd" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "4 X Comeback 15 yd" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "5 cd RB Check Release (check-release) 3 yd" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "Decrease Down" | tap | disabled until it has something to act on; second pass: works: changes play,history |  | desktop: disabled; phone: not shown in the swept states |
| (in `sheet-body`) "OFFENSE" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "SITUATION 1st & 10 at OWN 35" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Increase Down" | tap | PlayConfig: `situation.down` | 0/3 here; live in its scenario - note S | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Decrease Distance" | tap | PlayConfig: `situation.distance` | 0/3 here; live in its scenario - note S | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Increase Distance" | tap | PlayConfig: `situation.distance` | 0/3 here; live in its scenario - note S | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Decrease Ball on" | tap | PlayConfig: `situation.losX`; camera | differs on 3/3 seeds | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Increase Ball on" | tap | PlayConfig: `situation.losX`; camera | differs on 3/3 seeds | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Left hash" | tap | PlayConfig: `situation.ballY`, `offense.players[i].align.dy`, `offense.players[i].align.dy`; camera | differs on 3/3 seeds | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Middle" | tap | camera |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Right hash" | tap | PlayConfig: `situation.ballY`, `offense.players[i].align.dy`, `offense.players[i].align.dy`; camera | differs on 3/3 seeds | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "ROUTES & PROGRESSION 5 routes" | tap | camera |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "1 ! Y Seam 34 yd" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "2 Z Dig 15 yd" | tap row | was already in that state in the first pass; second pass: hand-checked: tapping another row and then this one changes the selection / the report shown |  | desktop: not shown in the swept states; phone: already in that state |
| (in `sheet-body`) "3 H Shallow Cross 5 yd" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "4 X Comeback 15 yd" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "5 cd RB Check Release (check-release) 3 yd" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Decrease Down" | tap | disabled until it has something to act on; second pass: works: changes play,history |  | desktop: not shown in the swept states; phone: disabled |

### Player (`inspector`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| (in `host-right`) "ALIGNMENT & ASSIGNMENT" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| (in `host-right`) "RECORDED STATE AT CURSOR" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| (in `host-right`) "Follow with camera" | tap | view setting: `ui.follow`; camera |  | desktop: ok; phone: not shown in the swept states |
| (in `sheet-body`) "ALIGNMENT & ASSIGNMENT" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "RECORDED STATE AT CURSOR" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Follow with camera" | tap | view setting: `ui.follow`; camera |  | desktop: not shown in the swept states; phone: ok |

### Decision Log (`decision-log`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| (in `host-bottom`) "All events" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| (in `host-bottom`) "QB decisions" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| (in `decision-log`) "0.00s: Ball is snapped." | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "0.00s: Pre-snap: single-high shell (FS 12.9 " | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "0.42s: Post-snap: single-high shell confirme" | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "0.42s: QB opens on Z (dig)." | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "1.03s: Z (dig) has not broken yet (1.2s to t" | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "1.03s: QB's eyes go to H (shallow cross)." | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "1.17s: QB sets his feet 8.1 yd deep." | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "1.28s: Window opens for H (shallow cross): 3" | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "1.42s: Window closes on H (shallow cross): R" | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "1.42s: Rusher RE is in the throwing lane to " | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "1.42s: QB's eyes go to X (comeback)." | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "2.03s: Safety SS occupies the throwing lane " | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "2.03s: QB's eyes go to RB (check release) - " | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "2.12s: Window opens for RB (check release): " | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "2.32s: Window closes on RB (check release): " | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "2.35s: RB (check release) is a low-percentag" | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "2.35s: QB commits to H (shallow cross): 2.2 " | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "2.90s: Ball released toward the anticipated " | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "0.68s: H rounds his break 30 degrees at 2.0 " | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "1.55s: RB rounds his break 47 degrees at -3." | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "2.27s: Z plants and breaks 90 degrees at 15." | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "2.47s: MIKE passes Y out of his zone to FS (" | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "2.52s: X plants and breaks 140 degrees at 15" | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "2.52s: NB passes Y out of his zone to FS (de" | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "2.77s: DT2 sheds RG with a speed move after " | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "3.07s: WILL passes H out of his zone to SS (" | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "3.13s: CB2 rallies to the throw from 41.3 yd" | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "3.15s: NB rallies to the throw from 25.9 yd," | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "3.15s: CB1 breaks on the ball from 13.9 yd, " | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "3.15s: FS rallies to the throw from 32.0 yd," | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "3.18s: WILL breaks on the ball from 10.7 yd," | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "3.18s: SS breaks on the ball from 8.4 yd, 0." | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "3.22s: MIKE rallies to the throw from 24.7 y" | tap | replay cursor / transport; design / replay mode |  | desktop: ok; phone: ok |
| (in `decision-log`) "3.92s: H makes the catch 5.7 yd downfield (b" | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `decision-log`) "6.80s: FS misses the tackle on H." | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `decision-log`) "7.43s: MIKE tackles H after a gain of 31.0 y" | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `decision-log`) "7.57s: Complete to H for 31.5 yd (5.7 in the" | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `sheet-body`) "All events" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "QB decisions" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |

### Roster (`roster`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| (in `host-left`) "Offense" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "Defense" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "QB 12 Cole Maddox Gun 5 drop" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "LT 72 Darius Whitlock Pass protect" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "LG 66 Owen Brandt Pass protect" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "C 61 Mateo Salcedo Pass protect" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "RG 64 Tyrell Odom Pass protect" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "RT 77 Lukas Varga Pass protect" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "X 11 Jalen Corbett Comeback" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "Z 14 Marcus Venn Dig" | tap row | was already in that state in the first pass; second pass: hand-checked: tapping another row and then this one changes the selection / the report shown |  | desktop: already in that state; phone: not shown in the swept states |
| (in `host-left`) "H 83 Eli Tanaka Shallow Cross" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "Y 87 Grant Kessler Seam" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "RB 28 Devon Sayre Check Release" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "LE 97 Marcus Oyelaran Rush edge right (conta" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "DT 93 Tobias Krane Rush A gap left" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "DT 99 Jalen Mercer-Holt Rush B gap right" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "RE 91 Dante Whitlock Rush edge left (contain" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "M 52 Colt Brannigan Hook (R) @ 10 yd" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "W 54 Isaiah Fontenot Hook (L) @ 10 yd" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "N 29 Tre Lockhart Curl-flat (R) @ 10 yd" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "C 24 Darius Vance Deep third (L) @ 15 yd" | tap row | was already in that state in the first pass; second pass: hand-checked: tapping another row and then this one changes the selection / the report shown |  | desktop: already in that state; phone: not shown in the swept states |
| (in `host-left`) "C 21 Micah Sorrell Deep third (R) @ 15 yd" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "FS 32 Elias Thorne Deep middle third @ 15 yd" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `host-left`) "SS 36 Jamal Rookwood Curl-flat (L) @ 10 yd" | tap row | selection |  | desktop: ok; phone: not shown in the swept states |
| (in `sheet-body`) "Offense" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Defense" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "QB 12 Cole Maddox Gun 5 drop" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "LT 72 Darius Whitlock Pass protect" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "LG 66 Owen Brandt Pass protect" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "C 61 Mateo Salcedo Pass protect" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "RG 64 Tyrell Odom Pass protect" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "RT 77 Lukas Varga Pass protect" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "X 11 Jalen Corbett Comeback" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Z 14 Marcus Venn Dig" | tap row | was already in that state in the first pass; second pass: hand-checked: tapping another row and then this one changes the selection / the report shown |  | desktop: not shown in the swept states; phone: already in that state |
| (in `sheet-body`) "H 83 Eli Tanaka Shallow Cross" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Y 87 Grant Kessler Seam" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "RB 28 Devon Sayre Check Release" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "LE 97 Marcus Oyelaran Rush edge right (conta" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "DT 93 Tobias Krane Rush A gap left" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "DT 99 Jalen Mercer-Holt Rush B gap right" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "RE 91 Dante Whitlock Rush edge left (contain" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "M 52 Colt Brannigan Hook (R) @ 10 yd" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "W 54 Isaiah Fontenot Hook (L) @ 10 yd" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "N 29 Tre Lockhart Curl-flat (R) @ 10 yd" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "C 24 Darius Vance Deep third (L) @ 15 yd" | tap row | was already in that state in the first pass; second pass: hand-checked: tapping another row and then this one changes the selection / the report shown |  | desktop: not shown in the swept states; phone: already in that state |
| (in `sheet-body`) "C 21 Micah Sorrell Deep third (R) @ 15 yd" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "FS 32 Elias Thorne Deep middle third @ 15 yd" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "SS 36 Jamal Rookwood Curl-flat (L) @ 10 yd" | tap row | selection |  | desktop: not shown in the swept states; phone: ok |

### Defense (`defense-setup`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| (in `host-right`) "DEFENSIVE CALL Cover 3" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| `defense-quick-cover3` "Switch to Cover 3" | tap | was already in that state in the first pass; second pass: works: changes play,history |  | desktop: already in that state; phone: already in that state |
| `defense-quick-tampa2` "Switch to Tampa 2" | tap | PlayConfig: `name`, `defense.coverageId`, `defense.players[i].align.dx` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-quick-quarters_match` "Switch to Quarters Match" | tap | PlayConfig: `name`, `defense.coverageId`, `defense.players[i].align.dy` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `panel-def-personnel` "4-3 Base 3-4 Base Nickel (4-2-5) Big Nickel " | pick | PlayConfig: `name`, `defense.personnel`, `defense.players[i].id`; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `panel-front` "Even (4-3 base) Over Under Odd / Okie (3-4) " | pick | PlayConfig: `defense.frontId`, `defense.players[i].align.dy`, `defense.players[i].assignment.lane`; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `panel-coverage` "Cover 0 Cover 1 Cover 1 Robber Cover 2 Cover" | pick | PlayConfig: `name`, `defense.coverageId`, `defense.players[i].align.dx` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-disguise` "None - line up honestly Two-high shell Two-h" | pick | PlayConfig: `defense.disguiseId`, `defense.players[i].align.dx`, `defense.players[i].align.dy` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `defense-check`) "COVERAGE CHECK Sound" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `defense-defender`) "SELECTED DEFENDER" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `defense-defender-LE` "LE: Rush edge right (contain)" | tap | selection |  | desktop: ok; phone: ok |
| (in `defense-defender`) "SELECTED DEFENDER LE" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `defense-defender-DT1` "DT1: Rush A gap left" | tap | selection |  | desktop: ok; phone: ok |
| (in `defense-defender`) "SELECTED DEFENDER DT1" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `defense-defender-DT2` "DT2: Rush B gap right" | tap | selection |  | desktop: ok; phone: ok |
| `defense-defender-RE` "RE: Rush edge left (contain)" | tap | selection |  | desktop: ok; phone: ok |
| (in `defense-defender`) "SELECTED DEFENDER RE" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `defense-defender-MIKE` "MIKE: Hook (R) @ 10 yd" | tap | selection |  | desktop: ok; phone: ok |
| (in `defense-defender`) "SELECTED DEFENDER MIKE" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `defense-defender-WILL` "WILL: Hook (L) @ 10 yd" | tap | selection |  | desktop: ok; phone: ok |
| (in `defense-defender`) "SELECTED DEFENDER WILL" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `defense-defender-NB` "NB: Curl-flat (R) @ 10 yd" | tap | selection |  | desktop: ok; phone: ok |
| (in `defense-defender`) "SELECTED DEFENDER NB" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `defense-defender-CB1` "CB1: Deep third (L) @ 15 yd" | tap | selection |  | desktop: ok; phone: ok |
| (in `defense-defender`) "SELECTED DEFENDER CB1" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `defense-defender-CB2` "CB2: Deep third (R) @ 15 yd" | tap | selection |  | desktop: ok; phone: ok |
| `defense-defender-FS` "FS: Deep middle third @ 15 yd" | tap | selection |  | desktop: ok; phone: ok |
| (in `defense-defender`) "SELECTED DEFENDER FS" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `defense-defender-SS` "SS: Curl-flat (L) @ 10 yd" | tap | selection |  | desktop: ok; phone: ok |
| (in `defense-defender`) "SELECTED DEFENDER SS" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `defense-job` "Follow the coverage call Man coverage on one" | pick | PlayConfig: `defense.players[i].align.dx`, `defense.players[i].align.dy`, `defense.players[i].assignment.type` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-zone` "Deep third (L) Deep middle third Deep third " | pick | PlayConfig: `defense.players[i].align.dx`, `defense.players[i].align.dy`, `defense.players[i].assignment.zone` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-zone-depth` | slide | PlayConfig: `defense.players[i].assignment.landmark.dx`, `defense.players[i].assignment.bounds.dx0`, `defense.players[i].assignment.bounds.dx1` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `defense-box-zone`) "Landmark depth (yards past the line) (number" | type | PlayConfig: `defense.players[i].assignment.landmark.dx`, `defense.players[i].assignment.bounds.dx0`, `defense.players[i].assignment.bounds.dx1` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-zone-lateral` | slide | PlayConfig: `defense.players[i].assignment.landmark.dy`, `defense.players[i].assignment.bounds.dy0`, `defense.players[i].assignment.bounds.dy1` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `defense-box-zone`) "Landmark side (+ left of the ball, - right) " | type | PlayConfig: `defense.players[i].assignment.landmark.dy`, `defense.players[i].assignment.bounds.dy0`, `defense.players[i].assignment.bounds.dy1` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-zone-width` | slide | PlayConfig: `defense.players[i].assignment.width`, `defense.players[i].assignment.bounds.dy0`, `defense.players[i].assignment.bounds.dy1` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `defense-box-zone`) "Zone width (sideline to sideline) (number)" | type | PlayConfig: `defense.players[i].assignment.width`, `defense.players[i].assignment.bounds.dy0`, `defense.players[i].assignment.bounds.dy1` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-zone-span` | slide | PlayConfig: `defense.players[i].assignment.depth`, `defense.players[i].assignment.bounds.dx0`, `defense.players[i].assignment.bounds.dx1` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `defense-box-zone`) "Zone depth (front to back) (number)" | type | PlayConfig: `defense.players[i].assignment.depth`, `defense.players[i].assignment.bounds.dx0`, `defense.players[i].assignment.bounds.dx1` | 0/3 here; live on other seeds / defenders - note D | desktop: ok; phone: ok |
| `defense-align-depth` | slide | PlayConfig: `defense.players[i].align.dx`, `defense.alignOverrides` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `defense-box-align`) "Depth off the ball (number)" | type | PlayConfig: `defense.players[i].align.dx`, `defense.alignOverrides` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-align-lateral` | slide | PlayConfig: `defense.players[i].align.dy`, `defense.alignOverrides` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `defense-box-align`) "Shade (+ left of the ball, - right) (number)" | type | PlayConfig: `defense.players[i].align.dy`, `defense.alignOverrides` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `defense-blitz`) "BLITZ BUILDER 4 rushers" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `defense-blitz-who` "MIKE - Hook (R) @ 10 yd WILL - Hook (L) @ 10" | pick | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `defense-blitz-lane` "The nearest open lane A gap left (center / l" | pick | was already in that state in the first pass; second pass: form input: read when its action button is pressed |  | desktop: already in that state; phone: already in that state |
| `defense-blitz-add` "Send him" | tap | PlayConfig: `defense.players[i].align.dx`, `defense.players[i].align.dy`, `defense.players[i].assignment.type`; selection | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-drop-who` "LE - Rush edge right (contain) DT1 - Rush A " | pick | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `defense-drop-zone` "The hook zone on his side Flat (L) Flat (R) " | pick | was already in that state in the first pass; second pass: form input: read when its action button is pressed |  | desktop: already in that state; phone: already in that state |
| `defense-drop-add` "Drop him" | tap | PlayConfig: `defense.players[i].assignment.type`, `defense.players[i].assignment.lane`, `defense.players[i].assignment.delay`; selection | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-rush-lane` "A gap left (center / left guard) A gap right" | pick | PlayConfig: `defense.players[i].assignment.lane`, `defense.overrides.DT1` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-rush-delay` | slide | PlayConfig: `defense.players[i].assignment.delay`, `defense.overrides.DT1` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `defense-box-rush`) "Delay before he comes (0 = at the snap) (num" | type | PlayConfig: `defense.players[i].assignment.delay`, `defense.overrides.DT1` | 0/3 here; live on other seeds / defenders - note D | desktop: ok; phone: ok |
| `defense-rush-move-auto` "He picks power or finesse from his own ratin" | tap | was already in that state in the first pass; second pass: hand-checked with a rusher selected: changes `defense.players[i].assignment.move` |  | desktop: already in that state; phone: already in that state |
| `defense-rush-move-power` "Bull rush: strength and power moves against " | tap | PlayConfig: `defense.players[i].assignment.move`, `defense.overrides.DT1` | 0/3 here; live on other seeds / defenders - note D | desktop: ok; phone: ok |
| `defense-rush-move-finesse` "Speed / finesse moves against the blocker's " | tap | PlayConfig: `defense.players[i].assignment.move`, `defense.overrides.DT1` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-rush-sim` "Fake it: show the rush, then drop into cover" | tap | PlayConfig: `defense.players[i].assignment.type`, `defense.players[i].assignment.move`, `defense.players[i].assignment.sim` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `defense-technique`) "TECHNIQUE (WHOLE DEFENSE)" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `defense-cushion` | slide | PlayConfig: `defense.cushion`, `defense.players[i].align.dx`, `defense.players[i].align.dx` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `defense-technique`) "Corner cushion (yards off the outside receiv" | type | PlayConfig: `defense.cushion`, `defense.players[i].align.dx`, `defense.players[i].align.dx` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-safety-depth` | slide | PlayConfig: `defense.safetyDepth`, `defense.players[i].align.dx` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `defense-technique`) "Safety depth (number)" | type | PlayConfig: `defense.safetyDepth`, `defense.players[i].align.dx` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-leverage-outside` "Outside" | tap | was already in that state in the first pass; second pass: works: changes play,history |  | desktop: already in that state; phone: already in that state |
| `defense-leverage-head` "Head-up" | tap | PlayConfig: `defense.cornerLeverage`, `defense.players[i].align.dy`, `defense.players[i].align.dy` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-leverage-inside` "Inside" | tap | PlayConfig: `defense.cornerLeverage`, `defense.players[i].align.dy`, `defense.players[i].align.dy` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-press-0` "Nobody presses" | tap | was already in that state in the first pass; second pass: works: changes play,history |  | desktop: already in that state; phone: already in that state |
| `defense-press-1` "Corners line up at 1 yard and jam" | tap | PlayConfig: `defense.pressLevel`, `defense.players[i].align.dx`, `defense.players[i].align.dy` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-press-2` "Corners and slot defenders press" | tap | PlayConfig: `defense.pressLevel`, `defense.players[i].align.dx`, `defense.players[i].align.dx` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-zoneparam-family` "Curl-flat Hook Deep third" | pick | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `defense-zoneparam-depth` | slide | PlayConfig: `defense.players[i].assignment.landmark.dx`, `defense.players[i].assignment.bounds.dx0`, `defense.players[i].assignment.bounds.dx1` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `defense-box-zoneparams`) "Drop depth (landmark, yards past the line) (" | type | PlayConfig: `defense.players[i].assignment.landmark.dx`, `defense.players[i].assignment.bounds.dx0`, `defense.players[i].assignment.bounds.dx1` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-zoneparam-width` | slide | PlayConfig: `defense.players[i].assignment.width`, `defense.players[i].assignment.bounds.dy0`, `defense.players[i].assignment.bounds.dy1` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `defense-box-zoneparams`) "Width (number)" | type | PlayConfig: `defense.players[i].assignment.width`, `defense.players[i].assignment.bounds.dy0`, `defense.players[i].assignment.bounds.dy1` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `defense-zoneparam-span` | slide | PlayConfig: `defense.players[i].assignment.depth`, `defense.players[i].assignment.bounds.dx0`, `defense.players[i].assignment.bounds.dx1` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `defense-box-zoneparams`) "Front-to-back size (number)" | type | PlayConfig: `defense.players[i].assignment.depth`, `defense.players[i].assignment.bounds.dx0`, `defense.players[i].assignment.bounds.dx1` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `defense-all`) "ALL ASSIGNMENTS" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `defense-assignments`) "LE Rush edge right (contain)" | tap row | selection |  | desktop: ok; phone: ok |
| (in `defense-assignments`) "DT1 Rush A gap left" | tap row | selection |  | desktop: ok; phone: ok |
| (in `defense-assignments`) "DT2 Rush B gap right" | tap row | selection |  | desktop: ok; phone: ok |
| (in `defense-assignments`) "RE Rush edge left (contain)" | tap row | selection |  | desktop: ok; phone: ok |
| (in `defense-assignments`) "MIKE Hook (R) @ 10 yd" | tap row | selection |  | desktop: ok; phone: ok |
| (in `defense-assignments`) "WILL Hook (L) @ 10 yd" | tap row | selection |  | desktop: ok; phone: ok |
| (in `defense-assignments`) "NB Curl-flat (R) @ 10 yd" | tap row | selection |  | desktop: ok; phone: ok |
| (in `defense-assignments`) "CB1 Deep third (L) @ 15 yd" | tap row | selection |  | desktop: ok; phone: ok |
| (in `defense-assignments`) "CB2 Deep third (R) @ 15 yd" | tap row | selection |  | desktop: ok; phone: ok |
| (in `defense-assignments`) "FS Deep middle third @ 15 yd" | tap row | selection |  | desktop: ok; phone: ok |
| (in `defense-assignments`) "SS Curl-flat (L) @ 10 yd" | tap row | selection |  | desktop: ok; phone: ok |
| `defense-reset-defense` "Remove custom jobs and spots and put techniq" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `defense-reset-defender` "Remove his custom job and hand-placed spot" | tap | disabled until it has something to act on; second pass: enabled once a defender has a custom job or spot; then changes the play (removes it) |  | desktop: disabled; phone: disabled |
| `defense-reset-custom` "Remove custom jobs and spots" | tap | disabled until it has something to act on; second pass: enabled once a defender has a custom job or spot; then changes the play (removes it) |  | desktop: disabled; phone: disabled |
| (in `sheet-body`) "DEFENSIVE CALL Cover 3" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |

### View (`view`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| (in `host-right`) "OVERLAYS" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| `overlays-preset-default-2` "The view the app starts with." | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-preset-coverage-2` "Zones, man lines, leverage, separation and c" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-preset-protection-2` "The pocket, the rush and every block." | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-preset-qb-2` "Vision, read, lanes, windows and the ball." | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-preset-clean-2` "Routes only." | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-routes-2` "The routes as drawn. Numbers are the quarter" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-separation-2` "A ring around each eligible receiver out to " | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-zones-2` "Each zone defender's area and the landmark h" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-man-2` "Who each man defender, double or spy is assi" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-leverage-2` "Where each cover defender sits on his receiv" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-conflict-2` "Zone defenders caught between two receivers:" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-defense-focus-2` "Selected defender's job" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-qb-vision-2` "The quarterback's recorded field of vision a" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-lanes-2` "The line from the quarterback to each eligib" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-windows-2` "How open the quarterback rates each receiver" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-catch-point-2` "Where the quarterback projects each catch, t" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-pressure-2` "The pocket the blockers form around the quar" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-blocking-2` "Who is locked up with whom, and who is winni" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-trails-2` "Where every player has actually run so far. " | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-velocity-2` "An arrow showing where each player will be i" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-pursuit-2` "After the catch: the straight line each defe" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-film-focus-2` "Film highlight (replay only)" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-montecarlo-heat-2` "Monte Carlo heatmap" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-toggle-whatif-ghost-2` "Play A ghost" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `overlays-legend-toggle-2` "What the colours mean" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `host-right`) "CAMERA" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| (in `host-right`) "Auto" | tap | view setting: `ui.fieldOrientation`; camera |  | desktop: ok; phone: not shown in the swept states |
| (in `host-right`) "Attack right" | tap | view setting: `ui.fieldOrientation`; camera |  | desktop: ok; phone: not shown in the swept states |
| (in `host-right`) "Attack up" | tap | view setting: `ui.fieldOrientation`; camera |  | desktop: ok; phone: not shown in the swept states |
| (in `host-right`) "Off" | tap | view setting: `ui.follow`; camera |  | desktop: ok; phone: not shown in the swept states |
| (in `host-right`) "Ball" | tap | view setting: `ui.follow` |  | desktop: ok; phone: not shown in the swept states |
| (in `host-right`) "Selected player" | tap | view setting: `ui.follow` |  | desktop: ok; phone: not shown in the swept states |
| (in `host-right`) "Fit play" | tap | camera |  | desktop: ok; phone: not shown in the swept states |
| (in `host-right`) "Whole field" | tap | camera |  | desktop: ok; phone: not shown in the swept states |
| (in `host-right`) "Show player names" | tap | view setting: `ui.showNames`; camera |  | desktop: ok; phone: not shown in the swept states |
| (in `host-right`) "EDITING" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| (in `host-right`) "Snap to half-yard grid" | tap | view setting: `ui.snap` |  | desktop: ok; phone: not shown in the swept states |
| (in `host-right`) "SIMULATION" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
|  | type | PlayConfig: `seed` | n/a (the probe fixes its own seeds) - Run uses it | desktop: ok; phone: not shown in the swept states |
| (in `host-right`) "New seed" | tap | PlayConfig: `seed` | n/a (the probe fixes its own seeds) - Run uses it | desktop: ok; phone: not shown in the swept states |
| (in `host-right`) "Reset to demo play" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| (in `host-right`) "KEYBOARD SHORTCUTS" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| (in `sheet-body`) "OVERLAYS" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "CAMERA" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Auto" | tap | view setting: `ui.fieldOrientation`; camera |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Attack right" | tap | view setting: `ui.fieldOrientation`; camera |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Attack up" | tap | view setting: `ui.fieldOrientation`; camera |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Off" | tap | view setting: `ui.follow`; camera |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Ball" | tap | view setting: `ui.follow` |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Selected player" | tap | view setting: `ui.follow` |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Fit play" | tap | camera |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Whole field" | tap | camera |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Show player names" | tap | view setting: `ui.showNames`; camera |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "EDITING" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Snap to half-yard grid" | tap | view setting: `ui.snap` |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "SIMULATION" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |
|  | type | PlayConfig: `seed` | n/a (the probe fixes its own seeds) - Run uses it | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "New seed" | tap | PlayConfig: `seed` | n/a (the probe fixes its own seeds) - Run uses it | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "Reset to demo play" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |

### Film Study (`film`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| `film-tab-telemetry` "Telemetry" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `film-tab-receivers` "Receivers" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `film-tab-diagnostics` "Diagnostics" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `film-diag-side-all` "Both sides" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `film-diag-side-offense` "Offense" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `film-diag-side-defense` "Defense" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `film-diag-category` "Topic" | pick | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `film-focus-clear` "Remove the rings around the highlighted play" | tap | disabled until it has something to act on; second pass: works: changes film |  | desktop: disabled; phone: disabled |
| (in `host-bottom`) "RESULT" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| `film-tel-result-outcome` "Jump the replay to 7.57s" | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| `film-tel-result-air` "Jump the replay to 3.92s" | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| `film-tel-result-yac` "Jump the replay to 3.92s" | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| `film-tel-result-tackler` "Jump the replay to 7.57s" | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| (in `host-bottom`) "QUARTERBACK" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| `film-tel-qb-ttt` "Jump the replay to 2.90s" | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| `film-tel-qb-target` "Jump the replay to 2.35s" | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-tel-qb-comp` "Jump the replay to 2.35s" | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| `film-tel-qb-int` "Jump the replay to 2.35s" | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `host-bottom`) "THE THROW" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| `film-tel-throw-commit` "Jump the replay to 2.35s" | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| `film-tel-throw-release` "Jump the replay to 2.90s" | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| `film-tel-throw-sep-commit` "Jump the replay to 2.35s" | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| `film-tel-throw-sep-release` "Jump the replay to 2.90s" | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-tel-throw-sep-arrival` "Jump the replay to 3.92s" | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-tel-throw-window` "Jump the replay to 1.80s" | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| `film-tel-throw-closest` "Jump the replay to 2.90s" | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-tel-throw-miss` "Jump the replay to 3.92s" | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| `film-tel-throw-heat` "Jump the replay to 2.90s" | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `host-bottom`) "COVERAGE" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| `film-tel-coverage-pre` "Jump the replay to 0.00s" | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| `film-tel-coverage-post` "Jump the replay to 0.42s" | tap | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `host-bottom`) "READ PROGRESSION Z > H > X > RB > H" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| `film-read-0` "Jump the replay to 0.42s" | tap | replay cursor / transport; design / replay mode; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| (in `host-bottom`) "POCKET AND PROTECTION 4 rushers" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| `film-rusher-LE` "LE RT 6.0 yd BLOCKED" | tap row | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-rusher-DT1` "DT1 C 5.4 yd BLOCKED" | tap row | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-rusher-DT2` "DT2 RG 5.5 yd BEAT HIS BLOCK, NO PRESSURE" | tap row | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-rusher-RE` "RE LT 6.4 yd BLOCKED" | tap row | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-rx-X` "X comeback 7.5 yd 0.00s" | tap row | selection |  | desktop: ok; phone: ok |
| `film-rx-Z` "Z dig 7.4 yd 0.00s" | tap row | was already in that state in the first pass; second pass: hand-checked: tapping another row and then this one changes the selection / the report shown |  | desktop: already in that state; phone: already in that state |
| `film-rx-H` "HTARGET shallow cross 6.3 yd 1.20s" | tap row | selection |  | desktop: ok; phone: ok |
| `film-rx-Y` "Y seam 4.5 yd 0.30s" | tap row | selection |  | desktop: ok; phone: ok |
| `film-rx-RB` "RB check release 5.6 yd 1.20s" | tap row | selection |  | desktop: ok; phone: ok |
| `film-rx-verdict` "Jump the replay to 1.03s" | tap | replay cursor / transport; design / replay mode; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-rx-all` "Draw every receiver's separation on the same" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `film-rx-release` "Jump the replay to 0.63s" | tap | replay cursor / transport; design / replay mode; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-rx-break-0` "Jump the replay to 2.27s" | tap | replay cursor / transport; design / replay mode; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-rx-maxsep` "Jump the replay to 0.63s" | tap | replay cursor / transport; design / replay mode; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-rx-sep-release` "Jump the replay to 2.90s" | tap | replay cursor / transport; design / replay mode; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-rx-sep-arrival` "Jump the replay to 3.92s" | tap | replay cursor / transport; design / replay mode; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-rx-catch` "Jump the replay to 1.03s" | tap | replay cursor / transport; design / replay mode; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-rx-nearest` "Jump the replay to 2.90s" | tap | replay cursor / transport; design / replay mode; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-rx-look-0` "Jump the replay to 0.42s" | tap | replay cursor / transport; design / replay mode; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-rx-decision-0` "Jump the replay to 0.42s" | tap | replay cursor / transport; design / replay mode; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| (in `sheet-body`) "RESULT" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "QUARTERBACK" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "THE THROW" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "COVERAGE" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "READ PROGRESSION Z > H > X > RB > H" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |
| (in `sheet-body`) "POCKET AND PROTECTION 4 rushers" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |

### Event Log (`film-events`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| `film-events-category` "Topic" | pick | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `film-events-player` "Player" | pick | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `film-events-search` "Search the log" | type | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `film-events-numbers` "Show the values the engine logged with each " | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `film-events-export` "Save the listed events as a text file" | tap | downloads a file |  | desktop: ok; phone: ok |
| `film-event-0` "0.42s READ START QB > Z QB opens on Z (dig)." | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-event-1` "1.03s READ REJECT QB > Z Z (dig) has not bro" | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-event-0` "0.42s READ START QB > Z QB opens on Z (dig)." | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-event-0` "0.00s PRESNAP READ QB Pre-snap: single-high " | tap | replay cursor / transport; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-event-1` "0.42s POSTSNAP CONFIRM QB Post-snap: single-" | tap | feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-event-4` "1.03s READ START QB > H QB's eyes go to H (s" | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-event-5` "1.17s DROPBACK SET QB QB sets his feet 8.1 y" | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-event-6` "1.28s WINDOW OPEN QB > H Window opens for H " | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-event-7` "1.42s WINDOW CLOSED QB > H Window closes on " | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-event-8` "1.42s LANE BLOCKED QB > H Rusher RE is in th" | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-event-9` "1.42s READ START QB > X QB's eyes go to X (c" | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-event-10` "2.03s LANE BLOCKED QB > X Safety SS occupies" | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film`; camera |  | desktop: ok; phone: ok |
| `film-event-11` "2.03s READ START QB > RB QB's eyes go to RB " | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film` |  | desktop: ok; phone: ok |
| `film-event-12` "2.12s WINDOW OPEN QB > RB Window opens for R" | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film` |  | desktop: ok; phone: ok |
| `film-event-13` "2.32s WINDOW CLOSED QB > RB Window closes on" | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film` |  | desktop: ok; phone: ok |
| `film-event-14` "2.35s READ REJECT QB > RB RB (check release)" | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film` |  | desktop: ok; phone: ok |
| `film-event-15` "2.35s THROW COMMIT QB > H QB commits to H (s" | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film` |  | desktop: ok; phone: ok |
| `film-event-16` "2.90s THROW RELEASE QB > H Ball released tow" | tap | replay cursor / transport; design / replay mode; selection; feature state `state.film` |  | desktop: ok; phone: ok |

### Attributes (`players`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| `players-tab-edit` "Edit" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-tab-roster` "Roster" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-tab-compare` "Match-up" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-compare-a` "Choose a player… QB · Cole Maddox LT · Dariu" | pick | was already in that state in the first pass; second pass: works: changes selection |  | desktop: already in that state; phone: already in that state |
| `players-compare-b` "Auto: his direct opponent QB · Cole Maddox L" | pick | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-compare-swap` "Swap" | tap | selection |  | desktop: ok; phone: ok |
| `players-compare-edit-a` "Edit A" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-pick` "Choose a player… QB · Cole Maddox LT · Dariu" | pick | was already in that state in the first pass; second pass: works: changes selection |  | desktop: already in that state; phone: already in that state |
| `players-archetype` "Deep Threat Possession Receiver Slot Receive" | pick | PlayConfig: `offense.players[i].archetype`, `offense.players[i].attrs.spd`, `offense.players[i].attrs.acc` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `players-tier-elite` "Archetype ratings +5 on everything his posit" | tap | PlayConfig: `offense.players[i].attrs.spd`, `offense.players[i].attrs.acc`, `offense.players[i].attrs.agi` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `players-tier-starter` "The archetype exactly as shipped: the baseli" | tap | was already in that state in the first pass; second pass: works: changes play,history |  | desktop: already in that state; phone: already in that state |
| `players-tier-backup` "Archetype ratings -10 on everything his posi" | tap | PlayConfig: `offense.players[i].attrs.spd`, `offense.players[i].attrs.acc`, `offense.players[i].attrs.agi` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `players-open-compare` "Match-up card" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-compare-edit-b` "Edit B" | tap | selection |  | desktop: ok; phone: ok |
| (in `players-view-edit`) "WHAT THE ENGINE DERIVES" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `players-view-edit`) "ATHLETIC 6 ratings" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-attr-spd` | slide | PlayConfig: `offense.players[i].attrs.spd` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `players-view-edit`) "Speed (number)" | type | PlayConfig: `offense.players[i].attrs.spd` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `players-attr-acc` | slide | PlayConfig: `offense.players[i].attrs.acc` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `players-view-edit`) "Acceleration (number)" | type | PlayConfig: `offense.players[i].attrs.acc` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `players-attr-agi` | slide | PlayConfig: `offense.players[i].attrs.agi` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `players-view-edit`) "Agility (number)" | type | PlayConfig: `offense.players[i].attrs.agi` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `players-attr-str` | slide | PlayConfig: `offense.players[i].attrs.str` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `players-view-edit`) "Strength (number)" | type | PlayConfig: `offense.players[i].attrs.str` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `players-attr-cod` | slide | PlayConfig: `offense.players[i].attrs.cod` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `players-view-edit`) "Change of Direction (number)" | type | PlayConfig: `offense.players[i].attrs.cod` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `players-attr-sta` | slide | PlayConfig: `offense.players[i].attrs.sta` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "Stamina (number)" | type | PlayConfig: `offense.players[i].attrs.sta` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "TECHNIQUE 12 ratings" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-attr-rel` | slide | PlayConfig: `offense.players[i].attrs.rel` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "Release (number)" | type | PlayConfig: `offense.players[i].attrs.rel` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| `players-attr-srr` | slide | PlayConfig: `offense.players[i].attrs.srr` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "Short Route Running (number)" | type | PlayConfig: `offense.players[i].attrs.srr` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| `players-attr-mrr` | slide | PlayConfig: `offense.players[i].attrs.mrr` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "Medium Route Running (number)" | type | PlayConfig: `offense.players[i].attrs.mrr` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| `players-attr-drr` | slide | PlayConfig: `offense.players[i].attrs.drr` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `players-view-edit`) "Deep Route Running (number)" | type | PlayConfig: `offense.players[i].attrs.drr` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `players-attr-cth` | slide | PlayConfig: `offense.players[i].attrs.cth` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "Catching (number)" | type | PlayConfig: `offense.players[i].attrs.cth` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| `players-attr-cit` | slide | PlayConfig: `offense.players[i].attrs.cit` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "Catch in Traffic (number)" | type | PlayConfig: `offense.players[i].attrs.cit` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| `players-attr-ctc` | slide | PlayConfig: `offense.players[i].attrs.ctc` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "Contested Catch (number)" | type | PlayConfig: `offense.players[i].attrs.ctc` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| `players-attr-pbk` | slide | PlayConfig: `offense.players[i].attrs.pbk` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "Pass Blocking (number)" | type | PlayConfig: `offense.players[i].attrs.pbk` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| `players-attr-rbk` | slide | PlayConfig: `offense.players[i].attrs.rbk` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "Run Blocking (number)" | type | PlayConfig: `offense.players[i].attrs.rbk` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| `players-attr-anc` | slide | PlayConfig: `offense.players[i].attrs.anc` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "Anchor (number)" | type | PlayConfig: `offense.players[i].attrs.anc` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| `players-attr-ftw` | slide | PlayConfig: `offense.players[i].attrs.ftw` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "Footwork (number)" | type | PlayConfig: `offense.players[i].attrs.ftw` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| `players-attr-bwr` | slide | PlayConfig: `offense.players[i].attrs.bwr` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "Blocking Awareness (number)" | type | PlayConfig: `offense.players[i].attrs.bwr` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "MENTAL 4 ratings" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-attr-awr` | slide | PlayConfig: `offense.players[i].attrs.awr` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `players-view-edit`) "Awareness (number)" | type | PlayConfig: `offense.players[i].attrs.awr` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `players-attr-prc` | slide | PlayConfig: `offense.players[i].attrs.prc` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "Play Recognition (number)" | type | PlayConfig: `offense.players[i].attrs.prc` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| `players-attr-rea` | slide | PlayConfig: `offense.players[i].attrs.rea` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `players-view-edit`) "Reaction Time (number)" | type | PlayConfig: `offense.players[i].attrs.rea` | differs on 1/3 seeds | desktop: ok; phone: ok |
| `players-attr-dis` | slide | PlayConfig: `offense.players[i].attrs.dis` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `players-view-edit`) "Discipline (number)" | type | PlayConfig: `offense.players[i].attrs.dis` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `players-view-edit`) "BODY height, weight, arms" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-body-heightIn` | slide | PlayConfig: `offense.players[i].body.heightIn` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "Height (number)" | type | PlayConfig: `offense.players[i].body.heightIn` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| `players-body-weightLb` | slide | PlayConfig: `offense.players[i].body.weightLb` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "Weight (number)" | type | PlayConfig: `offense.players[i].body.weightLb` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| `players-body-armIn` | slide | PlayConfig: `offense.players[i].body.armIn` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| (in `players-view-edit`) "Arm length (number)" | type | PlayConfig: `offense.players[i].body.armIn` | 0/3 for Z on this play; live for a player who uses it - note R | desktop: ok; phone: ok |
| `players-show-all` "Every rating is live in the engine; these ar" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `players-view-edit`) "SAVED PROFILES" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-profile-name` "Profile name" | type | was already in that state in the first pass; second pass: form input: read when its action button is pressed |  | desktop: already in that state; phone: already in that state |
| `players-profile-save` "Save profile" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `players-view-edit`) "SAVED PROFILES 1" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-profile-apply-0` "Apply" | tap | was already in that state in the first pass; second pass: hand-checked: applying a saved profile to another player changes his ratings |  | desktop: already in that state; phone: already in that state |
| `players-profile-delete-0` "Delete profile Marcus Venn custom" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-reset` "Restore the archetype, ratings and body this" | tap | disabled until it has something to act on; second pass: enabled once the player differs from his default; then restores him |  | desktop: disabled; phone: disabled |
| `players-roster-side-all` "All 22" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-roster-side-o` "Offense" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-roster-side-d` "Defense" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-sort-label` "Position label. Tap to sort." | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-sort-name` "Name. Tap to sort." | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-sort-ovr` "Average of the ratings his position uses (a " | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-sort-spd` "Speed. Tap to sort." | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-sort-acc` "Acceleration. Tap to sort." | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-sort-agi` "Agility. Tap to sort." | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-sort-str` "Strength. Tap to sort." | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-sort-awr` "Awareness. Tap to sort." | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-sort-rea` "Reaction time rating. Tap to sort." | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-sort-mph` "Derived top speed in miles per hour. Tap to " | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-row-CB1` "C Darius Vance 81.3 93 93 90 72 82 90 21.2" | tap row | selection |  | desktop: ok; phone: ok |
| `players-check-CB1` "Include Darius Vance in group edit" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-row-FS` "FS Elias Thorne 82.3 92 91 88 62 92 88 21.1" | tap row | selection |  | desktop: ok; phone: ok |
| `players-check-FS` "Include Elias Thorne in group edit" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-row-NB` "N Tre Lockhart 82.2 90 94 95 60 86 92 20.9" | tap row | selection |  | desktop: ok; phone: ok |
| `players-check-NB` "Include Tre Lockhart in group edit" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-row-CB2` "C Micah Sorrell 81.5 90 91 89 62 90 88 20.9" | tap row | selection |  | desktop: ok; phone: ok |
| `players-check-CB2` "Include Micah Sorrell in group edit" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-row-WILL` "W Isaiah Fontenot 78.3 87 88 85 74 88 88 20." | tap row | selection |  | desktop: ok; phone: ok |
| `players-check-WILL` "Include Isaiah Fontenot in group edit" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-row-SS` "SS Jamal Rookwood 80.9 86 87 80 82 86 84 20." | tap row | selection |  | desktop: ok; phone: ok |
| `players-check-SS` "Include Jamal Rookwood in group edit" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-row-RE` "RE Dante Whitlock 81.9 85 91 85 76 80 91 20." | tap row | selection |  | desktop: ok; phone: ok |
| `players-check-RE` "Include Dante Whitlock in group edit" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-row-MIKE` "M Colt Brannigan 75.3 80 82 74 88 90 84 20.1" | tap row | selection |  | desktop: ok; phone: ok |
| `players-check-MIKE` "Include Colt Brannigan in group edit" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-row-LE` "LE Marcus Oyelaran 80.2 76 80 70 93 80 82 19" | tap row | selection |  | desktop: ok; phone: ok |
| `players-check-LE` "Include Marcus Oyelaran in group edit" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-row-DT2` "DT Jalen Mercer-Holt 79.3 70 82 70 90 82 88 " | tap row | selection |  | desktop: ok; phone: ok |
| `players-check-DT2` "Include Jalen Mercer-Holt in group edit" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-row-DT1` "DT Tobias Krane 71.6 58 66 52 97 80 78 18.2" | tap row | selection |  | desktop: ok; phone: ok |
| `players-check-DT1` "Include Tobias Krane in group edit" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `players-view-roster`) "EDIT A GROUP" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-group-O` "Offense" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-group-D` "Defense" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-group-QB` "QB" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-group-WR` "WR" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-group-TE` "TE" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-group-RB` "RB" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-group-OL` "OL" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-group-DL` "DL" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-group-LB` "LB" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-group-DB` "DB" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-multi-clear` "Clear" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-multi-attr` "Speed Acceleration Agility Strength Change o" | pick | was already in that state in the first pass; second pass: form input: read when its action button is pressed |  | desktop: already in that state; phone: already in that state |
| `players-multi-mode-set` "Set to" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-multi-mode-shift` "Change by" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-multi-value` | type | was already in that state in the first pass; second pass: form input: read when its action button is pressed |  | desktop: already in that state; phone: already in that state |
| `players-reset-all` "Reset all 22" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `players-multi-tier-elite` "Archetype ratings +5 on everything his posit" | tap | disabled until it has something to act on; second pass: works: changes play,history |  | desktop: disabled; phone: disabled |
| `players-multi-tier-starter` "The archetype exactly as shipped: the baseli" | tap | disabled until it has something to act on; second pass: works: changes play,history |  | desktop: disabled; phone: disabled |
| `players-multi-tier-backup` "Archetype ratings -10 on everything his posi" | tap | disabled until it has something to act on; second pass: works: changes play,history |  | desktop: disabled; phone: disabled |
| `players-multi-apply` "Apply to selected" | tap | disabled until it has something to act on; second pass: works: changes play,history |  | desktop: disabled; phone: disabled |
| `players-multi-reset` "Reset selected" | tap | disabled until it has something to act on; second pass: works: changes play,history |  | desktop: disabled; phone: disabled |
| `players-archetype` "Press-Man Corner Zone Corner Slot / Nickel C" | pick | PlayConfig: `defense.players[i].archetype`, `defense.players[i].attrs.spd`, `defense.players[i].attrs.acc` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `players-attr-mcv` | slide | PlayConfig: `defense.players[i].attrs.mcv` | differs on 3/3 seeds | desktop: ok; phone: ok |

### Coaching Lab (`lab`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| (in `lab-panel`) "SEED 12345 · locked" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-seed` "Random seed: the same play with the same see" | type | PlayConfig: `seed` | n/a (the probe fixes its own seeds) - Run uses it | desktop: ok; phone: ok |
| `lab-seed-new` "Draw a new random seed" | tap | PlayConfig: `seed` | n/a (the probe fixes its own seeds) - Run uses it | desktop: ok; phone: ok |
| `lab-seed-lock` "Locked: every Run replays this seed. Unlocke" | tap | view setting: `ui.seedLock` |  | desktop: ok; phone: ok |
| (in `lab-panel`) "SEED 12345 · new each run" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-auto-rerun` "While a replay is on screen, changing a slid" | tap | feature state `state.lab` |  | desktop: ok; phone: ok |
| `lab-tab-params` "Engine sliders" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-tab-situation` "Situation" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `lab-panel`) "QUICK SITUATIONS" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-preset-backed_up` "1st & 10 on the own 3" | tap | PlayConfig: `situation.losX`; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-preset-midfield` "1st & 10 on the 50" | tap | PlayConfig: `situation.losX`, `defense.players[i].assignment.depth`, `defense.players[i].assignment.bounds.dx1`; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-preset-red_zone` "1st & 10 on the opponent 15" | tap | PlayConfig: `situation.losX`, `defense.players[i].assignment.depth`, `defense.players[i].assignment.bounds.dx1`; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-preset-goal_line` "1st & goal on the opponent 3" | tap | PlayConfig: `situation.losX`, `situation.distance`, `defense.players[i].assignment.depth`; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-preset-third_long` "3rd & 9 from the current spot" | tap | PlayConfig: `situation.down`, `situation.distance`; camera | differs on 2/3 seeds | desktop: ok; phone: ok |
| `lab-preset-two_minute` "4th quarter, 2:00 left, trailing by 4" | tap | PlayConfig: `situation.quarter`, `situation.clockSec`, `situation.scoreDiff` | differs on 2/3 seeds | desktop: ok; phone: ok |
| (in `lab-panel`) "DOWN AND DISTANCE" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-sit-down-1` "1st" | tap | was already in that state in the first pass; second pass: works: changes play,history |  | desktop: already in that state; phone: already in that state |
| `lab-sit-down-2` "2nd" | tap | PlayConfig: `situation.down` | 0/3 here; live in its scenario - note S | desktop: ok; phone: ok |
| `lab-sit-down-3` "3rd" | tap | PlayConfig: `situation.down` | differs on 2/3 seeds | desktop: ok; phone: ok |
| `lab-sit-down-4` "4th" | tap | PlayConfig: `situation.down` | differs on 2/3 seeds | desktop: ok; phone: ok |
| (in `lab-sit-distance`) "Decrease Yards to go" | tap | PlayConfig: `situation.distance` | 0/3 here; live in its scenario - note S | desktop: ok; phone: ok |
| (in `lab-sit-distance`) "Increase Yards to go" | tap | PlayConfig: `situation.distance` | 0/3 here; live in its scenario - note S | desktop: ok; phone: ok |
| (in `lab-panel`) "FIELD POSITION" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-sit-yard` | slide | PlayConfig: `situation.losX`, `defense.players[i].assignment.depth`, `defense.players[i].assignment.bounds.dx1`; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-panel`) "Ball on (yards from own goal line) (number)" | type | PlayConfig: `situation.losX`; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-sit-hash-L` "Left hash" | tap | PlayConfig: `situation.ballY`, `offense.players[i].align.dy`, `offense.players[i].align.dy`; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-sit-hash-M` "Middle" | tap | camera |  | desktop: ok; phone: ok |
| `lab-sit-hash-R` "Right hash" | tap | PlayConfig: `situation.ballY`, `offense.players[i].align.dy`, `offense.players[i].align.dy`; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-panel`) "CLOCK, SCORE AND TEMPO" | tap | camera |  | desktop: ok; phone: ok |
| `lab-sit-quarter-1` "1st" | tap | was already in that state in the first pass; second pass: works: changes play,history |  | desktop: already in that state; phone: already in that state |
| `lab-sit-quarter-2` "2nd" | tap | PlayConfig: `situation.quarter` | 0/3 here; live in its scenario - note S | desktop: ok; phone: ok |
| `lab-sit-quarter-3` "3rd" | tap | PlayConfig: `situation.quarter` | 0/3 here; live in its scenario - note S | desktop: ok; phone: ok |
| `lab-sit-quarter-4` "4th" | tap | PlayConfig: `situation.quarter` | 0/3 here; live in its scenario - note S | desktop: ok; phone: ok |
| `lab-sit-quarter-5` "OT" | tap | PlayConfig: `situation.quarter` | 0/3 here; live in its scenario - note S | desktop: ok; phone: ok |
| `lab-sit-clock` | slide | PlayConfig: `situation.clockSec` | 0/3 here; live in its scenario - note S | desktop: ok; phone: ok |
| (in `lab-panel`) "Time left in the quarter (seconds) (number)" | type | PlayConfig: `situation.clockSec` | 0/3 here; live in its scenario - note S | desktop: ok; phone: ok |
| (in `lab-sit-score`) "Decrease Score (offense minus defense)" | tap | PlayConfig: `situation.scoreDiff` | 0/3 here; live in its scenario - note S | desktop: ok; phone: ok |
| (in `lab-sit-score`) "Increase Score (offense minus defense)" | tap | PlayConfig: `situation.scoreDiff` | 0/3 here; live in its scenario - note S | desktop: ok; phone: ok |
| `lab-sit-off-aggr` | slide | PlayConfig: `situation.offAggression` | 0/3 here; live in its scenario - note S | desktop: ok; phone: ok |
| (in `lab-panel`) "Offensive aggressiveness (number)" | type | PlayConfig: `situation.offAggression` | 0/3 here; live in its scenario - note S | desktop: ok; phone: ok |
| `lab-sit-fatigue` | slide | PlayConfig: `situation.fatigue` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-panel`) "Starting fatigue (all players) (number)" | type | PlayConfig: `situation.fatigue` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-panel`) "WEATHER" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-sit-wind-x` | slide | PlayConfig: `situation.weather.windX` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-panel`) "Wind along the field (+ tailwind, - headwind" | type | PlayConfig: `situation.weather.windX` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-sit-wind-y` | slide | PlayConfig: `situation.weather.windY` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-panel`) "Crosswind (+ toward the offense's left, - ri" | type | PlayConfig: `situation.weather.windY` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-sit-rain` | slide | PlayConfig: `situation.weather.rain` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-panel`) "Rain (number)" | type | PlayConfig: `situation.weather.rain` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-sit-weather-reset` "No wind, no rain" | tap | was already in that state in the first pass; second pass: hand-checked with wind and rain set: clears `situation.wind` and `situation.rain` |  | desktop: already in that state; phone: already in that state |
| (in `lab-panel`) "WHAT THE SIMULATION REACTS TO" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-param-search` "e.g. reaction, wind, catch" | type | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-param-changed-only` "Changed only" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `lab-group-physics`) "MOVEMENT & PHYSICS" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-param-topSpeedScale` | slide | PlayConfig: `params.topSpeedScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-topSpeedScale`) "Top-speed scale (number)" | type | PlayConfig: `params.topSpeedScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-param-accelScale` | slide | PlayConfig: `params.accelScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-accelScale`) "Acceleration scale (number)" | type | PlayConfig: `params.accelScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-param-accelCurveExp` | slide | PlayConfig: `params.accelCurveExp` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-accelCurveExp`) "Acceleration curve shape (number)" | type | PlayConfig: `params.accelCurveExp` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-param-decelScale` | slide | PlayConfig: `params.decelScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-decelScale`) "Deceleration scale (number)" | type | PlayConfig: `params.decelScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-param-turnScale` | slide | PlayConfig: `params.turnScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-turnScale`) "Turning / lateral agility scale (number)" | type | PlayConfig: `params.turnScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-param-routeBreakPenalty` | slide | PlayConfig: `params.routeBreakPenalty` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-routeBreakPenalty`) "Route-break speed penalty (number)" | type | PlayConfig: `params.routeBreakPenalty` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-param-contactSlowdown` | slide | PlayConfig: `params.contactSlowdown` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-contactSlowdown`) "Contact / collision slowdown (number)" | type | PlayConfig: `params.contactSlowdown` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-group-perception`) "PERCEPTION & REACTION" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-param-reactionTimeScale` | slide | PlayConfig: `params.reactionTimeScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-reactionTimeScale`) "Reaction-time scale (number)" | type | PlayConfig: `params.reactionTimeScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-param-perceptionNoise` | slide | PlayConfig: `params.perceptionNoise` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-perceptionNoise`) "Perception noise (number)" | type | PlayConfig: `params.perceptionNoise` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-group-qb`) "QUARTERBACK" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-param-qbProcessingScale` | slide | PlayConfig: `params.qbProcessingScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-qbProcessingScale`) "QB processing time scale (number)" | type | PlayConfig: `params.qbProcessingScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-param-throwAccuracyScale` | slide | PlayConfig: `params.throwAccuracyScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-throwAccuracyScale`) "Throw accuracy scale (number)" | type | PlayConfig: `params.throwAccuracyScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-param-pressureSensitivity` | slide | PlayConfig: `params.pressureSensitivity` | differs on 2/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-pressureSensitivity`) "Pressure sensitivity (number)" | type | PlayConfig: `params.pressureSensitivity` | differs on 2/3 seeds | desktop: ok; phone: ok |
| `lab-param-anticipationScale` | slide | PlayConfig: `params.anticipationScale` | 0/3 here; live in its scenario - note P | desktop: ok; phone: ok |
| (in `lab-param-row-anticipationScale`) "Anticipation window scale (number)" | type | PlayConfig: `params.anticipationScale` | 0/3 here; live in its scenario - note P | desktop: ok; phone: ok |
| `lab-param-qbVisionHalfAngleDeg` | slide | PlayConfig: `params.qbVisionHalfAngleDeg` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-qbVisionHalfAngleDeg`) "QB vision cone half-angle (number)" | type | PlayConfig: `params.qbVisionHalfAngleDeg` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-param-qbRiskScale` | slide | PlayConfig: `params.qbRiskScale` | 0/3 here; live in its scenario - note P | desktop: ok; phone: ok |
| (in `lab-param-row-qbRiskScale`) "QB risk tolerance scale (number)" | type | PlayConfig: `params.qbRiskScale` | 0/3 here; live in its scenario - note P | desktop: ok; phone: ok |
| `lab-param-ballVelocityScale` | slide | PlayConfig: `params.ballVelocityScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-ballVelocityScale`) "Ball velocity scale (number)" | type | PlayConfig: `params.ballVelocityScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-group-coverage`) "COVERAGE" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-param-recognitionDelayScale` | slide | PlayConfig: `params.recognitionDelayScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-recognitionDelayScale`) "Coverage recognition delay scale (number)" | type | PlayConfig: `params.recognitionDelayScale` | differs on 2/3 seeds | desktop: ok; phone: ok |
| `lab-param-defCommErrorRate` | slide | PlayConfig: `params.defCommErrorRate` | 0/3 here; live in its scenario - note P | desktop: ok; phone: ok |
| (in `lab-param-row-defCommErrorRate`) "Defensive communication error rate (number)" | type | PlayConfig: `params.defCommErrorRate` | 0/3 here; live in its scenario - note P | desktop: ok; phone: ok |
| `lab-param-mentalErrorScale` | slide | PlayConfig: `params.mentalErrorScale` | 0/3 here; live in its scenario - note P | desktop: ok; phone: ok |
| (in `lab-param-row-mentalErrorScale`) "False-step / bite rate (number)" | type | PlayConfig: `params.mentalErrorScale` | 0/3 here; live in its scenario - note P | desktop: ok; phone: ok |
| `lab-param-zoneBreakAggression` | slide | PlayConfig: `params.zoneBreakAggression` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-zoneBreakAggression`) "Zone break aggression (number)" | type | PlayConfig: `params.zoneBreakAggression` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-param-tipReachScale` | slide | PlayConfig: `params.tipReachScale` | differs on 1/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-tipReachScale`) "Tip / deflection reach scale (number)" | type | PlayConfig: `params.tipReachScale` | 0/3 here; live in its scenario - note P | desktop: ok; phone: ok |
| (in `lab-group-line`) "LINE PLAY" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-param-rushWinRateScale` | slide | PlayConfig: `params.rushWinRateScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-rushWinRateScale`) "Pass-rush win-rate scale (number)" | type | PlayConfig: `params.rushWinRateScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-param-blockStrengthScale` | slide | PlayConfig: `params.blockStrengthScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-blockStrengthScale`) "Block strength scale (number)" | type | PlayConfig: `params.blockStrengthScale` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `lab-param-sackRange` | slide | PlayConfig: `params.sackRange` | 0/3 here; live in its scenario - note P | desktop: ok; phone: ok |
| (in `lab-param-row-sackRange`) "Sack contact range (number)" | type | PlayConfig: `params.sackRange` | 0/3 here; live in its scenario - note P | desktop: ok; phone: ok |
| (in `lab-group-catch`) "CATCHING" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-param-catchDifficulty` | slide | PlayConfig: `params.catchDifficulty` | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-catchDifficulty`) "Catch difficulty (number)" | type | PlayConfig: `params.catchDifficulty` | 0/3 here; live in its scenario - note P | desktop: ok; phone: ok |
| (in `lab-group-tackle`) "TACKLING" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-param-tackleDifficulty` | slide | PlayConfig: `params.tackleDifficulty` | differs on 2/3 seeds | desktop: ok; phone: ok |
| (in `lab-param-row-tackleDifficulty`) "Tackle difficulty (number)" | type | PlayConfig: `params.tackleDifficulty` | 0/3 here; live in its scenario - note P | desktop: ok; phone: ok |
| (in `lab-group-environment`) "ENVIRONMENT & CONDITIONS" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-open-situation` "Open the Situation view" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |

### Dev Diagnostics (`lab-diagnostics`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| (in `lab-diag-sec-players`) "PLAYERS AT THIS MOMENT" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-diag-team-all` "All 22" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-diag-team-O` "Offense" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-diag-team-D` "Defense" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `lab-diag-players`) "LE DE stance Rush edge R (contain) 0.0" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-players`) "DT1 DT stance Rush A L 0.0" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-players`) "DT2 DT stance Rush B R 0.0" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-players`) "RE DE stance Rush edge L (contain) 0.0" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-players`) "MIKE ILB stance Zone: hook R 0.0" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-players`) "WILL ILB stance Zone: hook L 0.0" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-players`) "NB NB stance Zone: curl flat R 0.0" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-players`) "CB1 CB stance Zone: deep third L 0.0" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-players`) "CB2 CB stance Zone: deep third R 0.0" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-players`) "FS S stance Zone: deep third M 0.0" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-players`) "SS S stance Zone: curl flat L 0.0" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-sec-qb`) "QUARTERBACK DECISION SCORES" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `lab-diag-evals`) "1.03s Rejected Z -0.62 11% 43% 5.7 0.0 touch" | tap row | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `lab-diag-evals`) "1.28s Window open H 0.54 79% 4% 4.3 3.6 out " | tap row | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `lab-diag-evals`) "1.42s Window closed H -0.24 30% 26% 4.8 2.3 " | tap row | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `lab-diag-evals`) "1.42s Lane blocked H -0.24 30% 26% 4.8 2.3 l" | tap row | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `lab-diag-evals`) "2.03s Lane blocked X -0.66 9% 45% 4.4 0.0 la" | tap row | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `lab-diag-evals`) "2.12s Window open RB 0.35 67% 7% 2.7 4.6 -" | tap row | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `lab-diag-evals`) "2.32s Window closed RB -0.05 34% 15% 4.1 1.3" | tap row | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `lab-diag-evals`) "2.35s Rejected RB -0.05 27% 13% 4.5 1.0 low " | tap row | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `lab-diag-evals`) "2.35s THROW H 0.60 87% 2% 2.2 3.2 -" | tap row | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `lab-diag-sec-transitions`) "STATE TRANSITIONS" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-diag-trans-all` "All players" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-diag-trans-selected` "Selected player" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `lab-diag-transitions`) "3.93s Z route block" | tap row | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `lab-diag-transitions`) "2.68s Z break route" | tap row | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `lab-diag-transitions`) "2.23s Z route break" | tap row | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `lab-diag-transitions`) "0.08s Z stance route" | tap row | replay cursor / transport; design / replay mode; camera |  | desktop: ok; phone: ok |
| (in `lab-diag-sec-perception`) "PERCEPTION DELAYS" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "QB QB 237 ms (14 ticks) 326 ms 292 ms per re" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "LT OL 224 ms (13 ticks) 322 ms - x0.99" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "LG OL 246 ms (15 ticks) 356 ms - x1.06" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "C OL 224 ms (13 ticks) 273 ms - x0.99" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "RG OL 277 ms (17 ticks) 417 ms - x1.11" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "RT OL 272 ms (16 ticks) 405 ms - x1.08" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "X WR 212 ms (13 ticks) 338 ms - x0.91" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "Z WR 225 ms (13 ticks) 414 ms - x1.05" | tap row | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "H WR 198 ms (12 ticks) 327 ms - x0.98" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "Y TE 215 ms (13 ticks) 333 ms - x0.90" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "RB RB 234 ms (14 ticks) 381 ms - x1.07" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "LE DE 219 ms (13 ticks) 336 ms 417 ms x0.94" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "DT1 DT 223 ms (13 ticks) 317 ms 441 ms x0.91" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "RE DE 203 ms (12 ticks) 362 ms 426 ms x0.99" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "MIKE ILB 222 ms (13 ticks) 284 ms 260 ms x0." | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "WILL ILB 209 ms (13 ticks) 302 ms 208 ms x0." | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "NB NB 188 ms (11 ticks) 306 ms 197 ms x0.93" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "CB1 CB 204 ms (12 ticks) 354 ms 230 ms x0.98" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "FS S 220 ms (13 ticks) 294 ms 199 ms x1.03" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-perception`) "SS S 219 ms (13 ticks) 302 ms 233 ms x0.97" | tap row | selection |  | desktop: ok; phone: ok |
| (in `lab-diag-sec-timing`) "FRAME TIMING AND SIMULATION SPEED" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-diag-benchmark` "Simulate this play on many seeds and time it" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `lab-diag-sec-checks`) "SELF-CHECKS" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-diag-determinism` "Simulate the same seed twice and compare the" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-diag-integrity` "Run a quick subset of the simulation integri" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `lab-diag-sliders` "Move each Coaching Lab slider to both ends a" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: disabled; phone: ok |
| `lab-diag-sliders-stop` "Stop" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |

### Designer (`offense`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| `offense-player-X` "Jalen Corbett - Comeback" | tap | selection |  | desktop: ok; phone: ok |
| `offense-player-Z` "Marcus Venn - Dig" | tap | selection |  | desktop: ok; phone: ok |
| `offense-player-H` "Eli Tanaka - Shallow Cross" | tap | selection |  | desktop: ok; phone: ok |
| `offense-player-Y` "Grant Kessler - Seam" | tap | selection |  | desktop: ok; phone: ok |
| `offense-player-RB` "Devon Sayre - Check Release" | tap | selection |  | desktop: ok; phone: ok |
| `offense-section-rules-toggle` "FORMATION RULES Legal" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `offense-checklist`) "Rule checklist" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-sandbox` "When on, an illegal formation is still simul" | tap | PlayConfig: `offense.sandbox` | 0/3 here; live in its scenario - note Q | desktop: ok; phone: ok |
| `offense-section-route-toggle` "ROUTE: Z Dig" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `offense-route-library`) "Route library (36 routes)" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-route-go` "Go: straight vertical release, full speed to" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.cut` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-fade` "Fade: outside release, fading 3.5 yards towa" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.dy` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-seam` "Seam: vertical up the seam to 34 yards, bend" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.cut` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-wheel` "Wheel: flat release 6 yards outside, then wh" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.dy` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-slant` "Slant: 3-yard stem, sharp 50-degree break in" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-dig` "Dig: 15-yard vertical stem, sharp 90-degree " | tap | PlayConfig: `offense.players[i].route.points.1.dy`, `offense.players[i].route.params.width` | differs on 2/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-post` "Post: 12-yard stem, 40-degree break toward t" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-skinny_post` "Skinny Post: 12-yard stem, thin 18-degree sp" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.cut` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-glance` "Glance: 8-yard stem, 25-degree glance inside" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.cut` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-out` "Out: 10-yard stem, sharp 95-degree break to " | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-corner` "Corner: 12-yard stem, 45-degree break to the" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-speed_out` "Speed Out: rolling speed cut at 5 yards, fla" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.cut` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-sail` "Sail: 12-yard stem, rounded 60-degree break " | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.cut` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-curl` "Curl: 12-yard stem, plant and curl back 2.5 " | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-hitch` "Hitch: 6-yard stem, stop and turn back to th" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-comeback` "Comeback: sell vertical to 16 yards, plant a" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-stop` "Stop: sell the go to 12 yards, then stop on " | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-drag` "Drag: flat inside release, dragging across t" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.dy` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-shallow_cross` "Shallow Cross: inside release under the line" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.dy` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-deep_cross` "Deep Cross: 6-yard stem, then a deep crosser" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.cut` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-over` "Over: vertical push, then over the top of th" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.dy` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-sluggo` "Sluggo: slant-and-go: 3-yard stem, sell the " | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-post_corner` "Post-Corner: 10-yard stem, three steps to th" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-corner_post` "Corner-Post: 10-yard stem, three steps to th" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-out_and_up` "Out-and-Up: 5-yard out for 4 yards, then tur" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-swing` "Swing: bow out of the backfield 12 yards wid" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.dy` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-texas` "Texas: widen 5 yards toward the flat, then b" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.dy` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-angle` "Angle: quick 3.5-yard outside stem to the li" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.dy` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-flat` "Flat: release flat to the sideline, 7 yards " | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.dy` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-check_release` "Check-and-Release: scan for a blitzer first," | tap | PlayConfig: `offense.players[i].role`, `offense.players[i].route.name`, `offense.players[i].route.points.0.dx` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-option` "Option: 6-yard stem, then break in or out aw" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-choice` "Choice: 10-yard stem, then out, curl or skin" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-whip` "Whip: slant in for three steps to 3.5 yards," | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.dy` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-pivot` "Pivot: work inside to 5 yards as if sitting " | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.dy` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-sit` "Sit: push to 5 yards, 2 yards inside, and si" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.dy` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-screen` "Screen: stay behind the line and drift 5 yar" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.0.dy` | differs on 3/3 seeds | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-route-param-depth-dec` "Less: Depth" | tap | PlayConfig: `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx`, `offense.players[i].route.params.depth` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-route-param-depth` "Depth" | type | PlayConfig: `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx`, `offense.players[i].route.params.depth` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-route-param-depth-inc` "More: Depth" | tap | PlayConfig: `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx`, `offense.players[i].route.params.depth` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-route-param-width-dec` "Less: Width" | tap | PlayConfig: `offense.players[i].route.points.1.dy`, `offense.players[i].route.params.width` | differs on 2/3 seeds | desktop: ok; phone: ok |
| `offense-route-param-width` "Width" | type | PlayConfig: `offense.players[i].route.points.1.dy`, `offense.players[i].route.params.width` | differs on 2/3 seeds | desktop: ok; phone: ok |
| `offense-route-param-width-inc` "More: Width" | tap | PlayConfig: `offense.players[i].route.points.1.dy`, `offense.players[i].route.params.width` | differs on 2/3 seeds | desktop: ok; phone: ok |
| `offense-route-param-breakAngle-dec` "Less: Break angle" | tap | PlayConfig: `offense.players[i].route.points.1.dx`, `offense.players[i].route.params.breakAngle` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-route-param-breakAngle` "Break angle" | type | PlayConfig: `offense.players[i].route.points.1.dx`, `offense.players[i].route.params.breakAngle` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-route-param-breakAngle-inc` "More: Break angle" | tap | PlayConfig: `offense.players[i].route.points.1.dx`, `offense.players[i].route.params.breakAngle` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-wp-0-select` "Highlight this waypoint on the field" | tap | selection |  | desktop: ok; phone: ok |
| `offense-wp-0-remove` "Delete waypoint 1" | tap | PlayConfig: `offense.players[i].route.points.0.dy`, `offense.players[i].route.points.1`, `offense.players[i].route.params` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-wp-0-depth-dec` "Less: Depth" | tap | PlayConfig: `offense.players[i].route.points.0.dx`, `offense.players[i].route.params` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-wp-0-depth` "Depth" | type | PlayConfig: `offense.players[i].route.points.0.dx`, `offense.players[i].route.params` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-wp-0-depth-inc` "More: Depth" | tap | PlayConfig: `offense.players[i].route.points.0.dx`, `offense.players[i].route.params` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-wp-0-lateral-dec` "Less: Lateral" | tap | PlayConfig: `offense.players[i].route.points.0.dy`, `offense.players[i].route.params` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-wp-0-lateral` "Lateral" | type | PlayConfig: `offense.players[i].route.points.0.dy`, `offense.players[i].route.params` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-wp-0-lateral-inc` "More: Lateral" | tap | PlayConfig: `offense.players[i].route.points.0.dy`, `offense.players[i].route.params` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-wp-0-cut` "Plants a foot and redirects: the quickest ch" | pick | PlayConfig: `offense.players[i].route.points.0.cut` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-wp-0-speed-dec` "Less: Speed in" | tap | PlayConfig: `offense.players[i].route.points.0.speed` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-wp-0-speed` "Speed in" | type | PlayConfig: `offense.players[i].route.points.0.speed` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-wp-0-speed-inc` "More: Speed in" | tap | was already in that state in the first pass; second pass: works: changes play |  | desktop: already in that state; phone: already in that state |
| `offense-wp-0-pause-dec` "Less: Hold" | tap | was already in that state in the first pass; second pass: works: changes play |  | desktop: already in that state; phone: already in that state |
| `offense-wp-0-pause` "Hold" | type | PlayConfig: `offense.players[i].route.points.0.pause` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-wp-0-pause-inc` "More: Hold" | tap | PlayConfig: `offense.players[i].route.points.0.pause` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-wp-add` "Add waypoint" | tap | PlayConfig: `offense.players[i].route.points.2`, `offense.players[i].route.params` | 0/3 here; live in its scenario - note P | desktop: ok; phone: ok |
| (in `offense-cut-help`) "What the cut types mean" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-release-delay-dec` "Less: Release delay" | tap | was already in that state in the first pass; second pass: works: changes play |  | desktop: already in that state; phone: already in that state |
| `offense-release-delay` "Release delay" | type | PlayConfig: `offense.players[i].route.releaseDelay` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-release-delay-inc` "More: Release delay" | tap | PlayConfig: `offense.players[i].route.releaseDelay` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-stem-straight` "Runs the stem straight up the field." | tap | was already in that state in the first pass; second pass: works: changes play,history |  | desktop: already in that state; phone: already in that state |
| `offense-stem-inside` "Leans the vertical stem toward the ball to w" | tap | PlayConfig: `offense.players[i].route.stem` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-stem-outside` "Leans the vertical stem toward the sideline " | tap | PlayConfig: `offense.players[i].route.stem` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-after-end` "After the last point" | pick | PlayConfig: `offense.players[i].route.afterEnd` | differs on 2/3 seeds | desktop: ok; phone: ok |
| `offense-option` "At the break he will" | pick | PlayConfig: `offense.players[i].route.option` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-route-copy-to` "Copy this route to" | pick | was already in that state in the first pass; second pass: form input: read when its action button is pressed |  | desktop: already in that state; phone: already in that state |
| `offense-route-copy` "Copy" | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.1.dx`, `offense.players[i].route.points.1.dy` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-route-mirror` "Flip the route left / right: an in-breaking " | tap | PlayConfig: `offense.players[i].route.name`, `offense.players[i].route.points.1.dy`, `offense.players[i].route.params` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-route-clear` "Remove the route: he stays in to block and l" | tap | PlayConfig: `offense.players[i].role`, `offense.players[i].route`, `offense.players[i].block` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-section-concept-toggle` "CONCEPT AND FORMATION Dagger" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-concept` "Concept" | pick | PlayConfig: `name`, `offense.conceptId`, `offense.players[i].route.name` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-flip-formation` "Everybody lines up on the other side; routes" | tap | PlayConfig: `name`, `offense.formationId`, `offense.players[i].align.dy`; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-mirror-play` "Flip the formation AND the protection call (" | tap | PlayConfig: `name`, `offense.formationId`, `offense.players[i].align.dy`; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-section-motion-toggle` "PRE-SNAP MOTION: Z None" | tap | camera |  | desktop: ok; phone: ok |
| `offense-motion-none` "He lines up and stays set until the snap." | tap | was already in that state in the first pass; second pass: works: changes play,history |  | desktop: already in that state; phone: already in that state |
| `offense-motion-jet` "Full-speed flat motion across the formation " | tap | PlayConfig: `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx`, `offense.players[i].motion` | engine refuses the play (illegal formation with this player; the Rules section explains it) - see note M | desktop: ok; phone: ok |
| `offense-motion-orbit` "Loops behind the quarterback and back; snapp" | tap | PlayConfig: `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx`, `offense.players[i].motion` | engine refuses the play (illegal formation with this player; the Rules section explains it) - see note M | desktop: ok; phone: ok |
| `offense-motion-return` "Starts inside, then returns toward his origi" | tap | PlayConfig: `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx`, `offense.players[i].motion` | engine refuses the play (illegal formation with this player; the Rules section explains it) - see note M | desktop: ok; phone: ok |
| `offense-motion-shift` "Moves to a new spot and resets for a full se" | tap | PlayConfig: `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx`, `offense.players[i].motion` | engine refuses the play (illegal formation with this player; the Rules section explains it) - see note M | desktop: ok; phone: ok |
| `offense-motion-across` "Crosses the formation to the opposite side a" | tap | PlayConfig: `offense.players[i].route.points.0.dx`, `offense.players[i].route.points.1.dx`, `offense.players[i].route.points.1.dy` | engine refuses the play (illegal formation with this player; the Rules section explains it) - see note M | desktop: ok; phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| (in `offense-motion-rules`) "Motion rules" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `offense-section-protection-toggle` "PROTECTION Half slide left" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-protection` "Protection call" | pick | PlayConfig: `offense.protection.scheme`, `offense.protection.notes` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-role-X-route` "Route: Releases into his route at the snap." | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: already in that state; phone: ok |
| `offense-role-X-check_release` "Check, then release: Pass-protects first. If" | tap | PlayConfig: `offense.players[i].role`, `offense.players[i].route.releaseDelay`, `offense.players[i].block` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-role-X-block` "Block: Stays in to pass-protect for the whol" | tap | PlayConfig: `offense.players[i].role`, `offense.players[i].route`, `offense.players[i].block` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-role-Z-route` "Route: Releases into his route at the snap." | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: already in that state |
| `offense-role-Z-check_release` "Check, then release: Pass-protects first. If" | tap | PlayConfig: `offense.players[i].role`, `offense.players[i].route.releaseDelay`, `offense.players[i].block` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-role-Z-block` "Block: Stays in to pass-protect for the whol" | tap | PlayConfig: `offense.players[i].role`, `offense.players[i].route`, `offense.players[i].block` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-role-H-route` "Route: Releases into his route at the snap." | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: already in that state |
| `offense-role-H-check_release` "Check, then release: Pass-protects first. If" | tap | PlayConfig: `offense.players[i].role`, `offense.players[i].route.releaseDelay`, `offense.players[i].block` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-role-H-block` "Block: Stays in to pass-protect for the whol" | tap | PlayConfig: `offense.players[i].role`, `offense.players[i].route`, `offense.players[i].block` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-role-Y-route` "Route: Releases into his route at the snap." | tap | was already in that state in the first pass; second pass: works: changes play,history |  | desktop: already in that state; phone: already in that state |
| `offense-role-Y-check_release` "Check, then release: Pass-protects first. If" | tap | PlayConfig: `offense.players[i].role`, `offense.players[i].route.releaseDelay`, `offense.players[i].block` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-role-Y-block` "Block: Stays in to pass-protect for the whol" | tap | PlayConfig: `offense.players[i].role`, `offense.players[i].route`, `offense.players[i].block` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-role-RB-route` "Route: Releases into his route at the snap." | tap | PlayConfig: `offense.players[i].role`, `offense.players[i].route.releaseDelay`, `offense.players[i].block` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-role-RB-check_release` "Check, then release: Pass-protects first. If" | tap | was already in that state in the first pass; second pass: works: changes play,history |  | desktop: already in that state; phone: already in that state |
| `offense-role-RB-block` "Block: Stays in to pass-protect for the whol" | tap | PlayConfig: `offense.players[i].role`, `offense.players[i].route`, `offense.qb.progression.4` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-hot` "Hot receiver" | pick | PlayConfig: `offense.qb.progression.3.kind` | 0/3 here; live in its scenario - note Q | desktop: ok; phone: ok |
| (in `offense-assignments`) "Individual assignments" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-block-LT` "LT blocks" | pick | was already in that state in the first pass; second pass: works: changes play,history |  | desktop: already in that state; phone: already in that state |
| `offense-block-LG` "LG blocks" | pick | was already in that state in the first pass; second pass: works: changes play,history |  | desktop: already in that state; phone: already in that state |
| `offense-block-C` "C blocks" | pick | was already in that state in the first pass; second pass: works: changes play,history |  | desktop: already in that state; phone: already in that state |
| `offense-block-RG` "RG blocks" | pick | was already in that state in the first pass; second pass: works: changes play,history |  | desktop: already in that state; phone: already in that state |
| `offense-block-RT` "RT blocks" | pick | was already in that state in the first pass; second pass: works: changes play,history |  | desktop: already in that state; phone: already in that state |
| `offense-block-RB` "RB blocks" | pick | was already in that state in the first pass; second pass: works: changes play,history |  | desktop: already in that state; phone: already in that state |
| `offense-section-qb-toggle` "QUARTERBACK READS Y → Z → H → X → RB" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-drop` "Drop" | pick | PlayConfig: `offense.qb.dropType` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-mode` "How he reads it" | pick | PlayConfig: `offense.qb.progressionMode` | 0/3 here; live in its scenario - note Q | desktop: ok; phone: ok |
| `offense-read-0-handle` "Move read 1, Y. Use the up and down arrow ke" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-read-0-select` "Select this receiver" | tap | selection |  | desktop: ok; phone: ok |
| `offense-read-0-down` "Move Y later" | tap | PlayConfig: `offense.qb.progression.0.targetId`, `offense.qb.progression.0.kind`, `offense.qb.progression.0.tag` | 0/3 here; live in its scenario - note Q | desktop: ok; phone: ok |
| `offense-read-0-remove` "Take Y out of the read order" | tap | PlayConfig: `offense.qb.progression.0.targetId`, `offense.qb.progression.0.kind`, `offense.qb.progression.0.tag` | 0/3 here; live in its scenario - note Q | desktop: ok; phone: ok |
| `offense-read-0-kind` "A shot play: peeked at first, and only throw" | pick | PlayConfig: `offense.qb.progression.0.kind` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-read-0-min-dec` "Less: Not before" | tap | was already in that state in the first pass; second pass: works: changes play |  | desktop: already in that state; phone: already in that state |
| `offense-read-0-min` "Not before" | type | PlayConfig: `offense.qb.progression.0.minTime` | 0/3 here; live in its scenario - note Q | desktop: ok; phone: ok |
| `offense-read-0-min-inc` "More: Not before" | tap | PlayConfig: `offense.qb.progression.0.minTime` | 0/3 here; live in its scenario - note Q | desktop: ok; phone: ok |
| `offense-read-1-handle` "Move read 2, Z. Use the up and down arrow ke" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-read-1-up` "Move Z earlier" | tap | PlayConfig: `offense.qb.progression.0.targetId`, `offense.qb.progression.0.kind`, `offense.qb.progression.0.tag` | 0/3 here; live in its scenario - note Q | desktop: ok; phone: ok |
| `offense-read-1-down` "Move Z later" | tap | PlayConfig: `offense.qb.progression.1.targetId`, `offense.qb.progression.1.tag`, `offense.qb.progression.1.keyDefender` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-read-1-remove` "Take Z out of the read order" | tap | PlayConfig: `offense.qb.progression.1.targetId`, `offense.qb.progression.1.tag`, `offense.qb.progression.1.keyDefender` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-read-1-kind` "A normal read, taken in order." | pick | PlayConfig: `offense.qb.progression.1.kind` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-read-2-handle` "Move read 3, H. Use the up and down arrow ke" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-read-2-up` "Move H earlier" | tap | PlayConfig: `offense.qb.progression.1.targetId`, `offense.qb.progression.1.tag`, `offense.qb.progression.1.keyDefender` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-read-2-down` "Move H later" | tap | PlayConfig: `offense.qb.progression.2.targetId`, `offense.qb.progression.2.tag`, `offense.qb.progression.3.targetId` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-read-2-remove` "Take H out of the read order" | tap | PlayConfig: `offense.qb.progression.2.targetId`, `offense.qb.progression.2.tag`, `offense.qb.progression.3.targetId` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-read-3-handle` "Move read 4, X. Use the up and down arrow ke" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-read-3-up` "Move X earlier" | tap | PlayConfig: `offense.qb.progression.2.targetId`, `offense.qb.progression.2.tag`, `offense.qb.progression.3.targetId` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `offense-read-3-down` "Move X later" | tap | PlayConfig: `offense.qb.progression.3.targetId`, `offense.qb.progression.3.kind`, `offense.qb.progression.3.tag` | 0/3 here; live in its scenario - note Q | desktop: ok; phone: ok |
| `offense-read-3-remove` "Take X out of the read order" | tap | PlayConfig: `offense.qb.progression.3.targetId`, `offense.qb.progression.3.kind`, `offense.qb.progression.3.tag` | differs on 2/3 seeds | desktop: ok; phone: ok |
| `offense-read-4-handle` "Move read 5, RB. Use the up and down arrow k" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-read-4-up` "Move RB earlier" | tap | PlayConfig: `offense.qb.progression.3.targetId`, `offense.qb.progression.3.kind`, `offense.qb.progression.3.tag` | 0/3 here; live in its scenario - note Q | desktop: ok; phone: ok |
| `offense-read-4-remove` "Take RB out of the read order" | tap | PlayConfig: `offense.qb.progression.4` | differs on 2/3 seeds | desktop: ok; phone: ok |
| `offense-read-4-kind` "The outlet: looked at last, after the real r" | pick | PlayConfig: `offense.qb.progression.4.kind` | differs on 2/3 seeds | desktop: ok; phone: ok |
| (in `offense-read-help`) "What the read types mean" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `offense-qb-style`) "Decision style" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-qb-aggressiveness` | slide | PlayConfig: `offense.qb.aggressiveness` | 0/3 here; live in its scenario - note Q | desktop: ok; phone: ok |
| (in `offense-qb-style`) "Aggressiveness (number)" | type | was already in that state in the first pass; second pass: hand-checked: typing 0.55 / 0.8 writes `offense.qb.<setting>` |  | desktop: already in that state; phone: already in that state |
| `offense-qb-riskTolerance` | slide | PlayConfig: `offense.qb.riskTolerance` | 0/3 here; live in its scenario - note Q | desktop: ok; phone: ok |
| (in `offense-qb-style`) "Risk tolerance (number)" | type | was already in that state in the first pass; second pass: hand-checked: typing 0.55 / 0.8 writes `offense.qb.<setting>` |  | desktop: already in that state; phone: already in that state |
| `offense-qb-minSeparation` | slide | PlayConfig: `offense.qb.minSeparation` | 0/3 here; live in its scenario - note Q | desktop: ok; phone: ok |
| (in `offense-qb-style`) "Separation he wants (number)" | type | was already in that state in the first pass; second pass: hand-checked: typing 0.55 / 0.8 writes `offense.qb.<setting>` |  | desktop: already in that state; phone: already in that state |
| `offense-qb-anticipation` | slide | PlayConfig: `offense.qb.anticipation` | 0/3 here; live in its scenario - note Q | desktop: ok; phone: ok |
| (in `offense-qb-style`) "Anticipation (number)" | type | was already in that state in the first pass; second pass: hand-checked: typing 0.55 / 0.8 writes `offense.qb.<setting>` |  | desktop: already in that state; phone: already in that state |
| `offense-read-0-up` "Move Y earlier" | tap | disabled until it has something to act on; second pass: first / last row of the read order cannot move further; the same button on the other rows changes `offense.qb.progression` |  | desktop: disabled; phone: disabled |
| `offense-read-4-down` "Move RB later" | tap | disabled until it has something to act on; second pass: first / last row of the read order cannot move further; the same button on the other rows changes `offense.qb.progression` |  | desktop: disabled; phone: disabled |
| `offense-section-route-toggle` "ROUTE: X Comeback" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-section-route-toggle` "ROUTE" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-section-route-toggle` "ROUTE: H Shallow Cross" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-section-route-toggle` "ROUTE: Y Seam" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-section-route-toggle` "ROUTE: RB Check Release" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `offense-section-motion-toggle` "PRE-SNAP MOTION None" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |

### Monte Carlo (`montecarlo`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| `montecarlo-tab-batch` "Batch" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-tab-matrix` "Coverage matrix" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-tab-heat` "Heatmaps" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-heat-layer` "Target locations Catch points Completion rat" | pick | overlay switches (view) |  | desktop: ok; phone: ok |
| `montecarlo-heat-cell-1` "1 yd" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-heat-toggle` "Heatmap on the field" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `montecarlo-n-10` "10" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-n-1000` "1,000" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-seed` "Play i of the batch uses a seed derived from" | type | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-run` "Run batch" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cancel` "Cancel" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `montecarlo-targets`) "H 8 100.0% (68-100) 100.0% (68-100) 16.8 134" | tap row | selection |  | desktop: ok; phone: ok |
| `montecarlo-pick` "A typical play (median yards) The best play " | pick | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-replay` "Replay it on the field" | tap | runs the simulation; camera |  | desktop: ok; phone: ok |
| `montecarlo-matrix-n-10` "10" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-matrix-n-1000` "1,000" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-matrix-run` "Run comparison" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-matrix-cancel` "Cancel" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `montecarlo-cov-section`) "COVERAGES TO TEST 15 of 15" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cov-all` "All" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cov-none` "None" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cov-cover0` "Man coverage with no deep safety: five rush," | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cov-cover1` "Man-free: man across with one deep middle sa" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cov-cover1_robber` "Man-free with a safety robbing the intermedi" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cov-cover2` "Two deep halves, five underneath: cloud corn" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cov-cover2_man` "Two deep halves over five-man trail coverage" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cov-tampa2` "Cover 2 with the MIKE running the deep middl" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cov-cover3` "Three deep, four under. Default rotation: Sk" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cov-cover3_buzz` "Three deep; the safety rotates down INSIDE t" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cov-cover3_sky` "Three deep; the safety rotates down OUTSIDE " | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cov-cover3_cloud` "Three deep with the strong corner in the fla" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cov-cover4_drop` "Spot-drop quarters: four deep, three under, " | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cov-quarters_match` "Pattern-matching quarters (MOD corners, safe" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cov-cover6` "Quarter-quarter-half: quarters to the passin" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cov-cover0_blitz` "All-out pressure: press man on every eligibl" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-cov-zone_blitz` "Five-man pressure with a dropping lineman: t" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-sort-label` "Sort by name" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-sort-completionPct` "Completion percentage (completions / pass at" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-sort-yardsPerPlay` "Average yards per play (sacks count as losse" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-sort-intPct` "Interceptions per dropback. Tap to sort." | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-sort-sackPct` "Sacks per dropback. Tap to sort." | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-sort-explosivePct` "Explosive plays (gains of 20+ yards) per dro" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-sort-firstDownPct` "Plays that reached the first-down marker for" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `montecarlo-load-cover0` "Load Cover 0 and replay a typical play (medi" | tap | PlayConfig: `name`, `defense.coverageId`, `defense.players[i].align.dx`; re-runs the simulation; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `montecarlo-cell-cover0-completionPct` "Cover 0: Completion percentage (completions " | tap | PlayConfig: `name`, `defense.coverageId`, `defense.players[i].align.dx`; re-runs the simulation; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `montecarlo-cell-cover0-yardsPerPlay` "Cover 0: Average yards per play (sacks count" | tap | PlayConfig: `name`, `defense.coverageId`, `defense.players[i].align.dx`; re-runs the simulation; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `montecarlo-cell-cover0-intPct` "Cover 0: Interceptions per dropback = 0.0% (" | tap | PlayConfig: `name`, `defense.coverageId`, `defense.players[i].align.dx`; re-runs the simulation; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `montecarlo-cell-cover0-sackPct` "Cover 0: Sacks per dropback = 0.0% (95% rang" | tap | PlayConfig: `name`, `defense.coverageId`, `defense.players[i].align.dx`; re-runs the simulation | differs on 3/3 seeds | desktop: ok; phone: ok |
| `montecarlo-cell-cover0-explosivePct` "Cover 0: Explosive plays (gains of 20+ yards" | tap | PlayConfig: `name`, `defense.coverageId`, `defense.players[i].align.dx`; re-runs the simulation | differs on 3/3 seeds | desktop: ok; phone: ok |
| `montecarlo-cell-cover0-firstDownPct` "Cover 0: Plays that reached the first-down m" | tap | PlayConfig: `name`, `defense.coverageId`, `defense.players[i].align.dx`; re-runs the simulation | differs on 3/3 seeds | desktop: ok; phone: ok |
| (in `montecarlo-heat-hot`) "5 yd downfield, 4 yd left of the ball 3 37.5" | tap row | overlay switches (view) |  | desktop: ok; phone: ok |

### What-If (`whatif`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| (in `whatif-panel`) "1 · PLAY A VS PLAY B" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `whatif-snapshot` "Remember the play exactly as it is now. Then" | tap | feature state `state.compare`; feature state `state.whatif` |  | desktop: ok; phone: ok |
| (in `whatif-panel`) "1 · PLAY A VS PLAY B same" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `whatif-swap` "The play in the editor becomes A, and A is l" | tap | PlayConfig: replaces the play; replay cursor / transport; selection; feature state `state.compare`; feature state `state.whatif` | not simulated by design (play name / same play loaded) | desktop: ok; phone: ok |
| `whatif-restore` "Go back to play A (undo brings B back)." | tap | PlayConfig: replaces the play; replay cursor / transport; selection | not simulated by design (play name / same play loaded) | desktop: ok; phone: ok |
| `whatif-clear` "Forget A" | tap | feature state `state.compare`; feature state `state.whatif` |  | desktop: ok; phone: ok |
| (in `whatif-panel`) "2 · SAME SEED, WATCHED TOGETHER" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `whatif-ghost` "Draw play A’s players as dashed violet outli" | tap | overlay switches (view) |  | desktop: ok; phone: ok |
| `whatif-split` "Two fields sharing one replay bar." | tap | feature state `state.whatif` |  | desktop: ok; phone: ok |
| (in `whatif-panel`) "3 · PAIRED BATCH: IS THE DIFFERENCE REAL?" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `whatif-batch-n` "50 seeds 100 seeds 200 seeds 500 seeds 1000 " | pick | feature state `state.whatif` |  | desktop: ok; phone: ok |
| (in `whatif-panel`) "4 · QUICK EXPERIMENT: CHANGE ONE THING" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `whatif-sweep-var` "Coverage Corner cushion Safety depth Press l" | pick | feature state `state.whatif` |  | desktop: ok; phone: ok |
| `whatif-sweep-metric` "Completion rate Yards per play First-down ra" | pick | feature state `state.whatif` |  | desktop: ok; phone: ok |
| `whatif-sweep-n` "20 plays 40 plays 100 plays 200 plays" | pick | feature state `state.whatif` |  | desktop: ok; phone: ok |
| `whatif-sweep-cov-cover0` "Cover 0" | tap | feature state `state.whatif` |  | desktop: ok; phone: ok |
| `whatif-sweep-cov-cover1_robber` "Cover 1 Robber" | tap | feature state `state.whatif` |  | desktop: ok; phone: ok |
| `whatif-sweep-cov-cover2_man` "Cover 2 Man" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `whatif-sweep-cov-tampa2` "Tampa 2" | tap | feature state `state.whatif` |  | desktop: ok; phone: ok |
| `whatif-sweep-cov-cover3_buzz` "Cover 3 Buzz" | tap | feature state `state.whatif` |  | desktop: ok; phone: ok |
| `whatif-sweep-cov-cover3_sky` "Cover 3 Sky" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `whatif-sweep-cov-cover3_cloud` "Cover 3 Cloud" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `whatif-sweep-cov-cover4_drop` "Cover 4 Drop" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `whatif-sweep-cov-quarters_match` "Quarters Match" | tap | feature state `state.whatif` |  | desktop: ok; phone: ok |
| `whatif-sweep-cov-cover0_blitz` "Cover 0 Blitz" | tap | feature state `state.whatif` |  | desktop: ok; phone: ok |
| `whatif-sweep-cov-zone_blitz` "Zone Blitz (Fire Zone)" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `whatif-sweep-run` "Run experiment" | tap | feature state `state.whatif` |  | desktop: ok; phone: ok |
| `whatif-sweep-cancel` "Cancel" | tap | feature state `state.whatif` |  | desktop: ok; phone: ok |
| (in `whatif-panel`) "4 · QUICK EXPERIMENT: CHANGE ONE THING 1 val" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `whatif-sweep-apply-0` "Set Coverage to Cover 0 in play B (undo brin" | tap | PlayConfig: `name`, `defense.coverageId`, `defense.players[i].align.dx` | differs on 3/3 seeds | desktop: ok; phone: ok |
| `whatif-run-pair` "Run A and B on this seed" | tap | disabled until it has something to act on; second pass: works: changes sim,replay |  | desktop: disabled; phone: disabled |
| `whatif-new-seed` "Pick another random seed and run both plays " | tap | disabled until it has something to act on; second pass: works: changes play,sim,compare,replay,history |  | desktop: disabled; phone: disabled |
| `whatif-batch-run` "Run paired batch" | tap | disabled until it has something to act on; second pass: works: changes whatif |  | desktop: disabled; phone: disabled |

### Playbook (`playbook`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| `playbook-name` "Name of the play you are editing" | type | PlayConfig: `name` | not simulated by design (play name / same play loaded) | desktop: ok; phone: ok |
| `playbook-save` "Save the play on the field to the playbook (" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `playbook-save-as` "Save as a new play (branch a variation)" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `playbook-new` "Start again from the demo play (Undo brings " | tap | PlayConfig: replaces the play; replay cursor / transport; selection | not simulated by design (play name / same play loaded) | desktop: ok; phone: ok |
| `playbook-tab-library` "My plays" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `playbook-tab-starter` "Starter" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `playbook-tab-share` "Share" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `playbook-tab-history` "History" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `playbook-undo` "Undo the last edit (Ctrl+Z)" | tap | disabled until it has something to act on; second pass: works: changes play,history |  | desktop: disabled; phone: disabled |
| `playbook-redo` "Redo (Ctrl+Y)" | tap | disabled until it has something to act on; second pass: works: changes play,history |  | desktop: disabled; phone: disabled |
| `playbook-history-0` "The play as it is now" | tap | disabled until it has something to act on; second pass: works: changes play,history |  | desktop: disabled; phone: disabled |
| `playbook-dialog-name` | type | PlayConfig: `name`; feature state `state.playbook` | not simulated by design (play name / same play loaded) | desktop: ok; phone: ok |
| `playbook-dialog-folder` "e.g. Red zone" | type | PlayConfig: `name`; feature state `state.playbook` | not simulated by design (play name / same play loaded) | desktop: ok; phone: ok |
| `playbook-search` "Search plays" | search | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `playbook-folder` "All plays dig No folder" | pick | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `playbook-sort` "Last changed Newest first Name (A to Z) Conc" | pick | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `playbook-open-pb-my2nv9ye-2` "Open "Trips Right Dagger vs Nickel Cover 3 (" | tap | PlayConfig: `name`; replay cursor / transport; selection; feature state `state.playbook` | not simulated by design (play name / same play loaded) | desktop: ok; phone: not shown in the swept states |
| `playbook-menu-pb-my2nv9ye-2` "More actions for Trips Right Dagger vs Nicke" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: not shown in the swept states |
| `playbook-starter-demo` "Put "Trips Right Dagger vs Nickel Cover 3" o" | tap | PlayConfig: replaces the play; replay cursor / transport; selection; feature state `state.playbook` | not simulated by design (play name / same play loaded) | desktop: ok; phone: ok |
| `playbook-starter-dagger` "Put "2x2 Dagger vs Nickel Quarters Match" on" | tap | PlayConfig: `id`, `name`, `offense.formationId`; replay cursor / transport; selection; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `playbook-starter-mesh` "Put "2x2 Mesh vs Nickel Cover 1" on the fiel" | tap | PlayConfig: `id`, `name`, `offense.formationId`; replay cursor / transport; selection; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `playbook-starter-flood` "Put "Trips Right Flood vs Nickel Cover 3 Sky" | tap | PlayConfig: `id`, `name`, `offense.conceptId`; replay cursor / transport; selection; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `playbook-starter-smash` "Put "2x2 Smash vs Nickel Cover 2" on the fie" | tap | PlayConfig: `id`, `name`, `offense.formationId`; replay cursor / transport; selection; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `playbook-starter-four_verticals` "Put "Spread Four Verticals vs Dime Cover 3" " | tap | PlayConfig: `id`, `name`, `offense.formationId`; replay cursor / transport; selection; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `playbook-starter-stick` "Put "Trips Right Stick vs Nickel Cover 2" on" | tap | PlayConfig: `id`, `name`, `offense.conceptId`; replay cursor / transport; selection; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `playbook-starter-drive` "Put "Bunch Right Drive vs Nickel Cover 1 Rob" | tap | PlayConfig: `id`, `name`, `offense.formationId`; replay cursor / transport; selection; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `playbook-starter-levels` "Put "Trips Left Levels vs Nickel Tampa 2" on" | tap | PlayConfig: `id`, `name`, `offense.formationId`; replay cursor / transport; selection; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `playbook-starter-mills` "Put "2x2 Mills vs Nickel Quarters Match" on " | tap | PlayConfig: `id`, `name`, `offense.formationId`; replay cursor / transport; selection; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `playbook-starter-y_cross` "Put "Gun Y-Off Y-Cross vs Nickel Cover 3 Buz" | tap | PlayConfig: `id`, `name`, `offense.formationId`; replay cursor / transport; selection; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `playbook-starter-sail` "Put "Singleback Sail vs 4-3 Base Cover 3" on" | tap | PlayConfig: `id`, `name`, `offense.formationId`; replay cursor / transport; selection; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `playbook-starter-scissors` "Put "Bunch Right Scissors vs Nickel Cover 4 " | tap | PlayConfig: `id`, `name`, `offense.formationId`; replay cursor / transport; selection; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `playbook-starter-shallow_cross` "Put "Tight Shallow Cross vs Nickel Cover 2 M" | tap | PlayConfig: `id`, `name`, `offense.formationId`; replay cursor / transport; selection; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `playbook-starter-hank` "Put "2x2 Hank vs Nickel Cover 6" on the fiel" | tap | PlayConfig: `id`, `name`, `offense.formationId`; replay cursor / transport; selection; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `playbook-starter-spacing` "Put "Empty Spacing vs Nickel Cover 3" on the" | tap | PlayConfig: `id`, `name`, `offense.formationId`; replay cursor / transport; selection; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `playbook-starter-hoss_y_juke` "Put "Empty Hoss Y-Juke vs Dime Cover 0 Blitz" | tap | PlayConfig: `id`, `name`, `offense.formationId`; replay cursor / transport; selection; camera | differs on 3/3 seeds | desktop: ok; phone: ok |
| `playbook-starter-add-all` "Adds every starter play to your playbook, in" | tap | feature state `state.playbook`; camera |  | desktop: ok; phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| (in `playbook-panel`) "EXPORT" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `playbook-export-scope-play` "This play" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `playbook-export-scope-playbook` "Whole playbook" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `playbook-export-download` "Save a .json file" | tap | downloads a file |  | desktop: ok; phone: ok |
| `playbook-export-copy` "Copy the JSON text to the clipboard" | tap | copies to the clipboard |  | desktop: ok; phone: ok |
| `playbook-export-show` "Show the JSON text here" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `playbook-export-text` "Exported JSON text" | type | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok (reached by DOM click: inside a collapsed section or under a toast at that moment); phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| (in `playbook-panel`) "IMPORT" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `playbook-import-file` "Pick a .json file exported from GRIDIRON LAB" | tap | opens the file chooser |  | desktop: ok; phone: ok |
| `playbook-import-text` "JSON text to import" | type | was already in that state in the first pass; second pass: form input: read when its action button is pressed |  | desktop: already in that state; phone: already in that state |
| `playbook-import-paste` "Import the text in the box" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `playbook-import-clipboard` "Fill the box with the clipboard text" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `playbook-panel`) "PICTURES (PNG)" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `playbook-png-overlays` "8 analysis overlays are on right now" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `playbook-png-field` "Picture of the field as shown" | tap | downloads a file |  | desktop: ok; phone: ok |
| `playbook-png-diagram` "Clean play diagram without overlays" | tap | downloads a file |  | desktop: ok; phone: ok |
| `playbook-png-card` "Diagram with title, formation, concept and c" | tap | downloads a file |  | desktop: ok; phone: ok |
| `playbook-png-download` "Download again" | tap | downloads a file |  | desktop: ok; phone: ok (reached by DOM click: inside a collapsed section or under a toast at that moment) |
| `playbook-export-link` "A link that opens this play (works when the " | tap | disabled until it has something to act on; second pass: works: updates the panel |  | desktop: disabled; phone: disabled |
| `playbook-open-pb-my2nvyeo-2` "Open "Trips Right Dagger vs Nickel Cover 3 (" | tap | PlayConfig: `name`; replay cursor / transport; selection; feature state `state.playbook` | not simulated by design (play name / same play loaded) | desktop: not shown in the swept states; phone: ok |
| `playbook-menu-pb-my2nvyeo-2` "More actions for Trips Right Dagger vs Nicke" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: not shown in the swept states; phone: ok |

### Help (`help`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| (in `help-panel`) "THE LAB LOOP" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| `help-show-hint` "Show the first-run hint again" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `help-panel`) "ABOUT THE NUMBERS" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `help-panel`) "WHERE THINGS ARE" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `help-panel`) "KEYBOARD SHORTCUTS" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `help-panel`) "TOUCH" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |
| (in `help-panel`) "ABOUT" | tap | panel view (tab, filter, section, preview, dialog or menu) |  | desktop: ok; phone: ok |

## Phase 4 additions (written by hand by the integrator; not from the scripted sweep)

### Conflicts (`conflict`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| `conflict-source-auto` / `-design` / `-recording` | tap | view setting `state.conflict.source` (design projection or the recorded run) | analysis only | smoke: ok / ok |
| `conflict-overlay` "Show on field" | tap | overlay toggle `state.overlays['conflict-binds']` | none (drawing) | smoke: ok / ok |
| `conflict-item-<id>` (one per card) | tap | `state.conflict.focusId`, selection, overlay on; over a recording: replay tick + pause | none | smoke: ok / ok |
| `conflict-n-20` / `-50` / `-100` | tap | plays per choice for Measure | changes the sample | smoke: ok / ok |
| `conflict-measure` | tap | starts the counterfactual batches in a worker (each choice of the defender re-simulated) | real engine runs | smoke: ok / ok |
| `conflict-cancel` | tap | cancels the running batches | | smoke: ok / ok |

### Optimizer (`optimizer`)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| `optimizer-objective` | select | what the search ranks by | re-ranks real runs | smoke: ok / ok |
| `optimizer-budget-quick` / `-standard` / `-deep` | tap | seeds per variation (training and held-out) | changes the sample | smoke: ok / ok |
| `optimizer-opponent-own` / `-mix` | tap | search against the play's own coverage or a weighted mix | changes the scenarios | smoke: ok / ok |
| `optimizer-cov-<id>`, `optimizer-weight-<id>` | tap / number | which coverages are in the mix and their weights | changes the scenarios | smoke: ok / ok |
| `optimizer-kind-<kind>` | tap | which kinds of single change are tried | changes the variation list | smoke: ok / ok |
| `optimizer-run` / `optimizer-cancel` | tap | starts / cancels the offensive search (worker, or slices on the page) | real engine runs | smoke: ok / ok |
| `optimizer-apply-<n>` | tap | applies that variation to the play: ONE undoable edit | PlayConfig | smoke: ok / ok |
| `optimizer-whatif-<n>` | tap | keeps the current play as A and loads the variation as B in What-If | feature state | smoke: ok / ok |
| `optimizer-show-all`, `optimizer-def-show-all` | tap | panel view | | smoke: ok / ok |
| `optimizer-def-run` / `optimizer-def-cancel` | tap | searches the defense's best answers | real engine runs | smoke: ok / ok |
| `optimizer-def-apply-<n>` | tap | sets that defensive call on the play (undoable) | PlayConfig | smoke: ok / ok |

### Phone context bar and system Back (phase 4 repairs)

| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |
| --- | --- | --- | --- | --- |
| `ctx-run` "Run" (design mode, phone only) | tap | runs the play (same action as the toolbar's Run) | runSim | - / smoke: ok |
| `ctx-rerun` (replay mode, phone only) | tap | new seed, then run | runSim | - / not in the smoke test |
| system Back (Android back gesture / browser back) | gesture | closes the open sheet, overlays popup, menu or dialog instead of leaving the app | none | - / smoke: ok (sheet, popup) |
| sheet header row | drag | same as the grab strip: drag the sheet between closed / half / full | none | - / not in the smoke test |
