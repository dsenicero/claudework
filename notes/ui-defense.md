# Defensive coordinator editor - hand-off notes (feature `defense`)

Code: `src/ui/features/defense/` (`index.js` registration + pick flow, `model.js` pure model and mutators,
`panel.js` the panel, `overlay.js` field overlays, `notes.js` coverage / front texts), `src/ui/styles/defense.css`.
Tests: `tests/ui-defense/` (`model.test.js`, `behaviour.test.js`, `smoke.checks.mjs`, `helpers.js`).

## What it registers

| Kind | Id | Notes |
|---|---|---|
| Panel | `defense-setup` | REPLACES the core Defense panel (same id). Region right, phone tab `defense`. |
| Overlay | `defense-focus` | "Selected defender's job": his zone / man line / rush path / call landmark. Default on, group Defense. |
| Overlay | `defense-pick` | Hidden from the menu; rings eligible receivers while a pick is armed (design mode). |
| Reducer | `defense/setPick` | `state.defense = { pick: null | { defId, kind: 'man' | 'double' } }` |

Shared-file edits: one import line and one `add('defense', ...)` line in `src/ui/features/index.js`; one appended
section in `DECISIONS.md`. Nothing else outside the feature's own files.

## Play fields it writes

- `defense.personnel`, `frontId`, `coverageId`, `disguiseId`, `cushion`, `cornerLeverage`, `safetyDepth`, `pressLevel`
- `defense.overrides[defId]` - always a COMPLETE assignment (see `model.js` header)
- `defense.alignOverrides[defId]` - through `editor/edits.js` `movePlayer` / `resetDefenderSpot` (same as dragging)
- `defense.zoneParams[family]{depth,width,span}`, `defense.matchParams{carryDepth,underDepth,carryTo,commDelay,cornerTechnique}`

All edits go through `actions.updatePlay` / `setDefense` / `setCoverage`, so undo / redo and re-validation apply.

## Model API other features can use (`model.js`, pure, safe on frozen plays)

- `defenseInfo(play)` - call defaults vs current jobs, eligible numbering.
- `checkDefense(play)` -> `[{ level: 'error' | 'warn' | 'info', code, text, ids }]`; `checkSummary(issues)`.
- `vacatedBy(info, defId)`, `pressureChanges(info)`, `coverageCounts(play)`, `rotationNotes(play, n)`,
  `matchRuleNotes(assignment)`.
- Mutators for `updatePlay` (return true when something changed): `setJob`, `assignTarget`, `setZone`,
  `adjustZone`, `resetZoneShape`, `patchAssignment`, `setSimPressure`, `addBlitzer`, `dropRusher`,
  `resetDefender`, `resetDefense`, `setZoneParam`, `setMatchParam`.

## Selectors (`data-gl`)

Call: `defense-quick-cover3`, `defense-quick-tampa2`, `defense-quick-quarters_match`, `panel-def-personnel`,
`panel-front`, `panel-coverage`, `defense-disguise`, `defense-counts`, `defense-coverage-card`.

Check: `defense-check` (section), `defense-issues`, `defense-issue-<n>` (with `data-code`), `defense-issue-show-<n>`,
`defense-issue-none`.

Selected defender: `defense-defender` (section), `defense-defender-<ID>` (chips), `defense-now`, `defense-vacated`,
`defense-job`, `defense-pick-banner`, `defense-pick-cancel`, `defense-reset-defender`.
- man: `defense-man-target`, `defense-man-pick`, `defense-man-technique-press|off|trail`,
  `defense-man-leverage-inside|head|outside`, `defense-man-cushion`
- zone: `defense-zone`, `defense-zone-depth`, `defense-zone-lateral`, `defense-zone-width`, `defense-zone-span`,
  `defense-zone-reset`
- rush / blitz: `defense-rush-lane`, `defense-rush-delay`, `defense-rush-move-auto|power|finesse`, `defense-rush-sim`
- spy: `defense-spy-depth`; double: `defense-double-target`, `defense-double-pick`,
  `defense-double-role-over|under|inside|outside`; match corner: `defense-match-technique-MOD|MEG`
- alignment: `defense-align-depth`, `defense-align-lateral`, `defense-align-reset`

Blitz builder: `defense-blitz` (section), `defense-rush-summary`, `defense-blitz-who`, `defense-blitz-lane`,
`defense-blitz-preview`, `defense-blitz-add`, `defense-drop-who`, `defense-drop-zone`, `defense-drop-preview`,
`defense-drop-add`, `defense-pressure-changes`, `defense-pressure-<ID>`, `defense-pressure-undo-<ID>`.

Technique (whole defense): `defense-technique` (section), `defense-cushion`, `defense-safety-depth`,
`defense-leverage-outside|head|inside`, `defense-press-0|1|2`, `defense-zoneparam-family|depth|width|span`,
`defense-match-carryDepth|underDepth|carryTo|commDelay`, `defense-match-corner-MOD|MEG`.

All assignments: `defense-all` (section), `defense-assignments`, `defense-reset-custom`, `defense-reset-defense`.

## Running the checks

    node --test "tests/ui-defense/*.test.js"
    node scripts/build.mjs --out /tmp/gl-defense/index.html
    node scripts/smoke.mjs --file /tmp/gl-defense/index.html --skip-core --checks tests/ui-defense/smoke.checks.mjs

`tests/ui-defense/smoke.checks.mjs` is NOT auto-loaded by `scripts/smoke.mjs`; pass it with `--checks`.

## Not built / known limits

- Free-drawn polygon zones on the field (zones are rectangles adjusted with sliders).
- Custom personnel packages (only the six stock packages).
- Rush `contain` and the call-level `rushers` / `blitzers` lists are not exposed.
- The job picker shows "Follow the coverage call" for a quarters corner whose only change is MOD -> MEG (his
  technique control below it shows the real state).
- Standard-zone overrides are kept in step with the ball spot by a store subscriber of this feature, not by the
  engine; a play loaded and simulated without the UI uses the stored numbers as they are.
- `src/ui/panels/defenseSetup.js` is unused while this feature is registered.
