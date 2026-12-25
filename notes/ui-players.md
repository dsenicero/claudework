# Player attributes editor - hand-off notes (feature `players`)

## Files
- `src/ui/features/players/edits.js` - pure helpers (no DOM): relevance per position, edits on a draft play,
  tiers, reset, profiles, derived read-outs, roster rows + sorting, match-up card.
- `src/ui/features/players/panel.js` - the panel DOM (`mountPlayersPanel`).
- `src/ui/features/players/index.js` - `registerPlayersFeature(ctx)`, `PLAYERS_PANEL_ID`.
- `src/ui/styles/players.css` - styles, all under `.gl-players`.
- `tests/ui-players/edits.test.js` - 15 unit tests (`node --test "tests/ui-players/*.test.js"`, about 5 s).
- `tests/ui-players/smoke.checks.mjs` - 6 browser checks per viewport
  (`node scripts/smoke.mjs --file <build> --checks tests/ui-players/smoke.checks.mjs`).
- Shared file: two lines in `src/ui/features/index.js` (import + `add('players', ...)`). Nothing else.

## Panel
`players` - title "Attributes", icon `player`, region `right`, mobile tab `players`, order 300.

## data-gl selectors
- Views: `players-tab-edit`, `players-tab-roster`, `players-tab-compare`; containers `players-view-edit|roster|compare`.
- Edit: `players-pick` (player select), `players-archetype`, `players-archetype-doc`, `players-tier-elite|starter|backup`,
  `players-reset`, `players-open-compare`, `players-modified`, `players-derived` (+ `players-derived-<metric>`, e.g.
  `players-derived-maxSpeed`), `players-attr-<key>` (the range input of each rating, e.g. `players-attr-spd`),
  `players-effect-<key>` (its "what this changes" line), `players-body-heightIn|weightLb|armIn`,
  `players-show-all`, `players-profile-name`, `players-profile-save`, `players-profile-apply-<i>`,
  `players-profile-delete-<i>`, `players-profiles`.
- Roster: `players-roster-side-all|o|d`, `players-roster` (table), `players-sort-<column>` (label, name, ovr, spd, acc,
  agi, str, awr, rea, mph), `players-row-<playerId>`, `players-check-<playerId>`, `players-sort-note`,
  `players-group-<O|D|QB|WR|TE|RB|OL|DL|LB|DB>`, `players-multi-clear`, `players-multi-count`,
  `players-multi-tier-elite|starter|backup`, `players-multi-attr`, `players-multi-mode-set|shift`,
  `players-multi-value`, `players-multi-apply`, `players-multi-reset`, `players-reset-all`.
- Match-up: `players-compare-a`, `players-compare-b`, `players-compare-swap`, `players-compare-edit-a|b`,
  `players-compare-headline`, `players-compare-why`, `players-compare-name-a|b`, `players-compare-table`,
  `players-compare-row-<i>` (with `data-edge="a|b|even|none"`).

## Reusing the pure helpers
Other features can import from `edits.js`: `derivedFor(play, player)` (derive with the play's params and fatigue),
`METRICS` / `metric(key)` (label + formatter + "higher is better" per derived number), `matchup(play, aId, bId)`,
`defaultOpponent(play, id)`, `groupIds(play, 'DB')`, `applyTier(draft, ids, 'elite')`, `resetPlayers(draft, ids)`.
All edit functions take the draft that `actions.updatePlay` hands to its mutator and return `true` when they changed
something.

## Things to know
- The panel repaints from `update(state)` (rAF-coalesced by the layout), so a test must wait a frame after a dispatch
  before reading text; the smoke checks do.
- The rating sliders reuse `w.slider`; its number box has no `data-gl` of its own (find it next to
  `players-attr-<key>` inside `.gl-players__slider`).
- Keyboard arrows on a slider fire `change` on every press: one undo step per press. A pointer / touch drag is one.
- Attribute edits survive coverage, front and personnel changes for defenders whose id stays in the package
  (`syncRoster` keeps them); a defender who leaves the package and comes back is rebuilt from his default.
  Checked through the store: edited ratings also survive `setOffense` formation, concept and personnel changes
  for players whose id stays in the line-up, and `setCoverage`.

## Not done / open
- No position substitutions, roster creation or per-player fatigue (see DECISIONS.md).
- Custom profiles are browser-local and are not included in playbook export / import.
- In zone coverage the automatic match-up opponent is the nearest defender at the snap, not who ends up covering him.
- The roster table has ten columns and scrolls sideways inside its own wrapper at 412 px (the page does not).
- Verified in headless Chromium at 1440x900 and 412x915 touch from `file://`; not on a physical Android device.
