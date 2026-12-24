# Defense library - notes for the integrator

Contract-compatible; everything below is an addition or a naming point, not a breaking change.

1. **Files.** `src/defense/numbering.js` (formation analysis) is new next to the five files in ARCHITECTURE section 2.
   `tests/defense/fixtures.js` holds hand-built offensive alignments; `tests/defense/bundle.test.js` runs the project
   bundler over `src/defense/coverages.js`.
2. **Zone assignments carry `bounds: {dx0,dx1,dy0,dy1}`** (ball frame) next to `landmark / width / depth`. The landmark
   is NOT always the rectangle's centre (deep zones run from their floor to the end line; flats hang off the sideline).
   Consumers should use `zoneContains(zone, dx, dy)` / `zoneBounds(zone)` / `zoneOutline(zone, losX, ballY)` from
   `zones.js` rather than assuming a landmark-centred rectangle (those helpers fall back to centred for bare zones).
3. **Match assignments carry extra fields**: `zone` (base zone id, e.g. `deep_quarter_2`), `technique` (`'MOD'|'MEG'`
   on `q_corner`), `call` (`'base'|'solo'|'stress'`), optional `params` ({carryDepth, underDepth, carryTo, commDelay}).
   `matchRuleSpec(assignmentOrRuleId, overrides)` returns the trigger table the match brain should execute; trigger
   vocabulary is exported as `MATCH_WHEN` / `MATCH_THEN`.
4. **Zone-blitz dropper**: a down lineman with a plain `zone` assignment plus `fromLine: true`. linePlay must not treat
   him as a rusher (use `isRusher(assignment)`: `rush`, or `blitz` without `sim`).
5. **Second-level rushers** use `type:'blitz'` (lane, delay 0). The 3-4 fourth rusher (JACK) uses `type:'rush'`.
6. **Extra defender ids**: `NT` (3-down nose), `JACK` (3-4 weak edge backer), `DB6` (Quarter), `DT3`, `LB5`, `DB7`, `DB8`
   (custom packages only).
7. **Optional `play.defense` fields** read by `applyDefense` (all JSON-safe, all optional): `zoneParams`
   ({family: {depth, width, span, floor, inset}}), `matchParams`, `rushers` (number), `blitzers` ([defId]),
   `alignOverrides` ({[defId]: {dx, dy}}). `personnel` may be a custom package object.
8. **Ids.** Coverages: cover0, cover1, cover1_robber, cover2, cover2_man, tampa2, cover3, cover3_buzz, cover3_sky,
   cover3_cloud, cover4_drop, quarters_match, cover6, cover0_blitz, zone_blitz (`getCoverage` accepts loose spellings such
   as 'Tampa 2' / 'quarters'; unknown -> cover3). Fronts: even, over, under, odd, bear, wide9, tite, mint. Disguises:
   cover2_shell, cover2_squat, quarters_shell, cover1_shell, cover3_shell, cover0_shell, press_show, off_show.
   Packages: 43, 34, nickel, big_nickel, dime, dollar, quarter.
9. **For the QB pre-snap read**: `shownShell(coverageId, disguiseId)` gives the shell the offence sees; the real one is
   `COVERAGES[..].shell`. The QB should of course judge the shell from defender positions, not from these ids.
10. **playbuilder**: `buildDefense({personnel, frontId, coverageId, ...}, offense.players, situation)` returns the full
    `play.defense`; `applyDefense(play)` re-derives it after any edit (it keeps player objects whose id survives).
    The offense's `receiverNumbering` and this module's `analyseOffense` are independent implementations of the same
    outside-in rule; the defense only uses its own.
