# Offense designer (Phase 3) - hand-off notes

Files: `src/ui/features/offense/{index,panel,edits,legality,catalog}.js`, `src/ui/styles/offense.css`,
`tests/ui-offense/{edits,legality,catalog}.test.js`, `tests/ui-offense/helpers.mjs`,
`tests/ui-offense/smoke.checks.mjs` (browser checks).

Panel: id `offense`, title "Designer", region `left`, mobile tab `design`, order 600. Root `[data-gl="offense-panel"]`.

## Run

    node --test "tests/ui-offense/*.test.js"
    node scripts/build.mjs --out /tmp/gl-offense/index.html
    node scripts/smoke.mjs --file /tmp/gl-offense/index.html --skip-core --checks tests/ui-offense/smoke.checks.mjs

The browser checks are NOT picked up by a plain `node scripts/smoke.mjs`; pass `--checks`.

## Selectors (data-gl)

- Sections: `offense-section-<rules|route|concept|motion|protection|qb>`, header button `...-toggle`.
- Player chips: `offense-player-<ID>`.
- Rules: `offense-legality` (data-legal, data-blocked, data-tone), `offense-issue-<n>` (data-code),
  `offense-fix-<n>` (data-fix), `offense-checklist` (details), `offense-sandbox`.
- Route: `offense-route-library` (details), `offense-route-<templateId>` x36, `offense-route-param-<depth|width|breakAngle>`
  (+ `-dec` / `-inc`), `offense-wp-<i>`, `offense-wp-<i>-<select|depth|lateral|cut|speed|pause|remove>` (numeric ones
  + `-dec` / `-inc`), `offense-wp-add`, `offense-release-delay`, `offense-stem-<straight|inside|outside>`,
  `offense-after-end`, `offense-option`, `offense-route-mirror`, `offense-route-copy-to`, `offense-route-copy`,
  `offense-route-clear`, `offense-cut-help`.
- Concept: `offense-concept`, `offense-concept-fit` (data-fit), `offense-flip-formation`, `offense-mirror-play`.
- Motion: `offense-motion-<none|jet|orbit|return|shift|across>`, `offense-motion-snap`, `offense-motion-depth`,
  `offense-motion-lateral`, `offense-motion-rules`.
- Protection: `offense-protection`, `offense-protection-count` (data-blockers, data-rushers),
  `offense-role-<ID>-<route|check_release|block>`, `offense-hot`, `offense-assignments` (details), `offense-block-<ID>`.
- Quarterback: `offense-drop`, `offense-mode`, `offense-reads`, `offense-read-<i>` (data-target, data-kind),
  `offense-read-<i>-<handle|select|up|down|remove|kind|min|key>`, `offense-read-add-<ID>`, `offense-qb-style` (details),
  `offense-qb-<aggressiveness|riskTolerance|minSeparation|anticipation>`, `offense-read-help`.

## Things to know

- Every numeric stepper reads the live store value at click time; typed values are clamped and snapped to the step.
- The panel rebuilds its dynamic lists when `state.play` or the selection changes and restores focus by data-gl.
  It never rebuilds while a read is being dragged.
- `edits.js` helpers mutate a draft and return false / null / -1 / undefined when nothing changed; wrap them as
  `actions.updatePlay((d) => { helper(d, ...); })` (a mutator must not return the helper's value).
- Not built because the engine has no field for it: an independent drop depth (fixed per drop type).
- Hot receiver only changes a play when the quarterback perceives a free rusher; key defender only in the
  High-low / Defender-key modes (the control is hidden otherwise).
