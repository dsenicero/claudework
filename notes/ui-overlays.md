# Film-study overlays - hand-off notes

## Files
- `src/ui/features/overlays/geometry.js` - pure geometry (leverage, lane obstruction, pocket cup, time to QB,
  engagement state, intercept, pursuit quality, conflict finder). No DOM, no engine imports.
- `src/ui/features/overlays/derive.js` - `deriveRecording(rec)` (WeakMap-cached index of QB evaluations, throws,
  catches, line events, read order), `latestAt`, `throwAt`.
- `src/ui/features/overlays/catalog.js` - `PALETTE`, `OVERLAY_INFO` (labels, groups, descriptions, legends),
  `PRESETS`, `presetChanges`, `activePreset`, `sortGroups`, `legendFor`.
- `src/ui/features/overlays/draw.js` - the ten `draw(ctx, view)` functions, exported individually and as `DRAW`.
- `src/ui/features/overlays/index.js` - `registerOverlaysFeature(ctx)`, `OVERLAY_IDS`.
- `src/ui/overlayMenu.js` (shared, rewritten) - presets row, grouped chips, collapsible legend.
- `src/ui/styles/overlays.css` - menu styles, scoped under `.gl-overlays`.
- `tests/ui-overlays/geometry.test.js`, `catalog.test.js`, `smoke.checks.mjs`.

## Ids
Overlay ids: `separation`, `leverage`, `conflict`, `qb-vision`, `lanes`, `windows`, `catch-point`, `pressure`,
`blocking`, `pursuit` (all default OFF). No panel is registered: the menu lives in the Layers popover and the View panel.

data-gl: `layers` (opens the popover, existing), `overlay-chips` (menu container, existing),
`overlays-preset-default|coverage|protection|qb|clean`, `overlays-toggle-<overlayId>` (also `data-overlay="<id>"`),
`overlays-legend-toggle`, `overlays-legend`. The View panel holds a second instance of the menu; its values carry the
suffix `-2` (`overlay-chips-2`, `overlays-preset-qb-2`, ...) so every data-gl stays unique.

## Adding an overlay to the menu's legend / presets
Add an entry to `OVERLAY_INFO` in `catalog.js` (without `own: true` if another feature registers it) and, if wanted,
its id to a preset's `on` list. Overlays that are not in the catalogue still get a chip (under their own group) but
no legend, and presets leave them alone.

## Commands
```
node --test "tests/ui-overlays/*.test.js"
node scripts/build.mjs --out /tmp/gl-overlays/index.html
node scripts/smoke.mjs --file /tmp/gl-overlays/index.html --checks tests/ui-overlays/smoke.checks.mjs
```

## Frame time (headless Chromium, `renderer.stats.lastMs` = JS time to issue the canvas calls, not GPU raster)
- Desktop 1440x900, all 15 overlays on, whole default replay: mean 0.3-0.6 ms, p95 0.4-2.2 ms, max 3.9 ms (the
  higher figures include field redraws while the camera follows the ball). The ten new overlays together add about
  0.07 ms to the mean over no overlays at all.
- Mobile 412x915 @2.6x: mean 0.3-1.8 ms, p95 up to 8.6 ms on a cold first pass, 0.4 ms once warm.

## Not done / known limits
- Not recorded, so approximated (see DECISIONS.md): block contest progress, the engine's own time-to-QB and
  free-rusher flag (`metrics.rusherTime` / `rusherFree`), per-tick projected catch points. Adding them to
  `recording.js` `METRIC_FIELDS` would let `pressure` / `blocking` / `windows` show engine values every tick.
- Conflicts, blocking, pursuit, QB vision, windows and catch points are replay-only.
- Conflict highlights have no hysteresis (can flicker for a frame at a threshold).
- Labels can overlap in a crowded pile at low zoom; block-state words and blocked-rusher distances are only written
  at 15 px/yd or more (colour carries the state below that).
- `layout.js` does not call the popover menu's `update`; the menu now subscribes to the store itself.
