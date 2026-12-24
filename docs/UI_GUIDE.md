# GRIDIRON LAB - UI guide

The contract for everybody who adds to the user interface. Read sections 2-4 before writing a panel or an overlay.
Everything is vanilla ES modules + DOM + Canvas 2D + inline SVG: no framework, no external asset, named exports only
(no default exports, `export *`, `import *` or dynamic `import()`), and the import graph must stay acyclic.

```
src/ui/
  main.js               boot: registers overlays + panels, creates store / layout / renderer / editor / toolbar / replay
  store.js              application state, actions, reducers, undo / redo, the runSim effect      (section 2)
  layout.js             desktop shell + mobile shell (tab bar, bottom sheet), mounts panels      (sections 3, 7)
  panels/registry.js    registerPanel                                                             (section 3)
  panels/*.js           core panels (decisionLog.js is the reference example)
  renderer/overlays.js  registerOverlay                                                           (section 4)
  renderer/*.js         camera, field, players, frame decoding, renderer loop, basic overlays
  editor/*.js           pointer interaction (interaction.js) and pure play edits (edits.js)
  replay/*.js           replay clock (player.js) and transport bar (transport.js)
  widgets.js            element builder `h` and the reusable controls                             (section 5)
  styles.css            the only stylesheet: tokens + components                                  (section 6)
  toolbar.js, overlayMenu.js, shortcuts.js, icons.js, format.js
```

## 1. Boot

`scripts/build.mjs` bundles `src/ui/main.js` and `styles.css` into `index.template.html` (slots `/*__CSS__*/` and
`/*__JS__*/` - keep them). `boot(root)` in `main.js` runs once and, after the first frame is on screen, sets
`window.__GL_BOOT_OK = true`. If boot throws, `__GL_BOOT_OK` is `false`, `__GL_BOOT_ERROR` holds the stack and a
visible error box is shown.

To plug a feature in, export one `registerXxx()` function from your module and call it from `main.js` (overlays) or
`panels/index.js` `registerCorePanels()` (panels) **before** the layout is created. Registering later also works: the
layout and the overlay menu listen to the registries.

`window.__GL` is the debugging / automation hook (not an API for application code):
`{ store, actions, getState, dispatch, camera, renderer, layout, interaction, replay, worldToScreen, worldToClient,
playerClient(id), registerPanel, registerOverlay, listPanels, listOverlays, destroy }`.

## 2. Store

`createStore()` returns `{ getState, dispatch, subscribe, actions, registerReducer }`. State is immutable: reducers
return new objects and the play is deep-frozen, so "did it change" is always `===`.

### State shape

```
play        PlayConfig (frozen). The single source of truth for the design.
selection   { playerId | null, routePointIndex (-1 = none) }
mode        'design' | 'replay'
sim         { recording, result, events, play (the frozen play that was simulated), seed, ms, runId, stale, error }
compare     null | { label, recording, play, result, events, seed }   a captured run for A/B panels (state only, no UI yet)
replay      { tick (fractional recording frame), playing, speed (0.1 .. 4), loop }
overlays    { [overlayId]: boolean }                            absent = the overlay's defaultOn
ui          { layout: 'desktop' | 'mobile', panels: { left, right, bottom }, bottomSize: 's' | 'm' | 'l',
              activePanel: { left, right, bottom }, activeSheet: tabId | null, sheetSize: 'half' | 'full', sheetPanel,
              fieldOrientation: 'auto' | 'right' | 'up', tool: 'select' | 'draw', snap, showNames,
              follow: 'off' | 'ball' | 'player' }
history     { undo: [play...], redo: [play...], gesture }       at most 100 entries
```

Helpers exported next to it: `findPlayer(play, id)`, `overlayOn(state, id, defaultOn)`, `lastTick(state)`,
`replayTime(state)` (seconds since the snap), `autoPlayName(play)`, `SPEEDS`, `QUICK_COVERAGES`.

### Reading

```js
const off = store.subscribe((s) => s.sim.result, (result, previous, state) => { ... });
store.subscribe((s) => [s.mode, s.replay.tick], cb);   // arrays are compared element by element
store.subscribe(cb);                                    // every change
```

Callbacks run synchronously after the dispatch that changed the selected value. Inside a panel use `ctx.subscribe`
(same signature) so the subscription dies with the panel.

### Writing: use the action creators

| action | effect |
| --- | --- |
| `updatePlay(mutator, opts)` | Edit the play. `mutator(draft)` gets a private deep clone - mutate it. `opts.coalesce: 'key'` makes successive updates share ONE undo step until `endGesture()` (drags, sliders); `checkpoint: false` skips undo; `applyDefense: false` skips re-aligning the defense. |
| `setPlay(play)` | Replace the play (load / reset). Clears undo unless `{ keepHistory: true }`. |
| `setOffense({ formationId, personnel, conceptId })` | Rebuild the offense, keeping situation, defense settings and seed. |
| `setDefense({ personnel, frontId, coverageId, disguiseId, cushion, cornerLeverage, safetyDepth, pressLevel })` | Patch the defense and re-align it. |
| `setCoverage(id)` | Switch coverage; if a simulation exists it is re-run with the same seed (the Cover 3 -> Tampa 2 comparison). |
| `setSituation(patch)`, `setSeed(n)`, `newSeed()` | Down / distance / ball spot / hash, and the seed. |
| `runSim({ seed?, autoplay? })` | Simulate the play (synchronously, a few ms), store the recording, switch to replay. |
| `setMode`, `setReplayTick`, `stepReplay(+-n)`, `togglePlay`, `setSpeed`, `setLoop` | Replay cursor. Editing the play while replaying returns to design mode and marks the run `stale`. |
| `select(playerId, routePointIndex?)` | Selection (`null` clears). |
| `toggleOverlay(id, value?, defaultOn?)` | Overlay visibility. |
| `setUi(patch)`, `togglePanel`, `setActivePanel`, `openSheet(tab, size?, panelId?)`, `closeSheet` | Chrome. |
| `undo`, `redo`, `endGesture`, `captureCompare(label)`, `clearCompare` | |

### Adding an action

1. A play edit needs no new action: write a pure function of a draft play (see `editor/edits.js`) and dispatch
   `actions.updatePlay((draft) => myEdit(draft, ...))`. You get undo, validation-safe defense re-alignment and
   staleness for free.
2. New state of your own: `store.registerReducer('myFeature/set', (state, action) => ({ ...state, myFeature: ... }))`
   and dispatch `{ type: 'myFeature/set', ... }`. Reducers must be pure and must not mutate `state`. Namespace the type
   and the state key with your feature name; built-in types cannot be replaced.
3. If the action belongs to everybody (a new toolbar verb), add a creator to `actions` and a reducer to `REDUCERS` in
   `store.js`, with a unit test in `tests/ui/store.test.js`.

### Rules that protect determinism

- Only `store.js` calls the engine (`runPlay(clonePlay(play), { seed })`). No other UI module imports `src/sim/engine.js`
  or a simulation subsystem, and nothing calls `step` to "advance" a replay.
- Recordings, results and events are read-only. Replay is `recording` + `replay.tick`; never write to a recording.
- The UI may use `performance.now`, `Date`, `requestAnimationFrame` and `Math.random` for presentation (animation,
  new-seed button). None of it may reach the simulation except as an explicit seed stored in the play.

## 3. Panels

```js
// src/ui/panels/myPanel.js
import { registerPanel } from './registry.js';

function mount(el, ctx) {
  const { h, w, fmt, actions } = ctx;
  const out = h('div', { class: 'gl-myfeature' });
  el.appendChild(w.section({ title: 'My section' }, out).el);
  ctx.subscribe((s) => s.sim.result, (r) => { out.textContent = r ? fmt.result(r, ctx.getState().play).text : ''; },
    { fireNow: true });
  return {
    update(state) {},   // optional: called on every state change while the panel is VISIBLE (rAF-coalesced)
    destroy() {},       // optional
  };
}

export function registerMyPanel() {
  registerPanel({ id: 'my-panel', title: 'My panel', icon: 'chart', region: 'right', mobileTab: 'analyze', order: 50, mount });
}
```

- `id` unique (re-registering replaces), `title` tab text, `icon` a name from `icons.js`.
- `region`: `'left' | 'right' | 'bottom'` - the desktop host. Panels of a region share a tab strip, ordered by `order`.
- `mobileTab`: `'design' | 'players' | 'defense' | 'replay' | 'analyze' | 'more'` - which bottom-sheet tab shows it on a
  phone. Several panels in one tab get a tab strip inside the sheet.
- `mount(el, ctx)` runs lazily, the first time the panel becomes visible, exactly once per layout. The same element is
  moved between the desktop host and the mobile sheet when the layout changes, so never assume a width: design for
  260 px to 600 px, and let content scroll vertically (the host scrolls, not your panel).
- `ctx`: `{ store, dispatch, getState, actions, h, w (widgets), fmt (formatters), icon(name, size), toast(msg, opts),
  subscribe(selector, cb, opts), requestRender(), renderer() }`.
- A panel that throws in `mount` or `update` is replaced by an error card; the rest of the app keeps working.
- Do not re-render on every replay tick unless you show per-tick data. Subscribe to the narrowest selector
  (`decisionLog.js` only moves its highlight when the index of the current event changes).
- Empty state: `w.emptyState(title, hint)`.

Core panels: `play-setup`, `roster` (left); `inspector`, `defense-setup`, `view` (right); `decision-log`, `summary` (bottom).

## 4. Overlays

```js
import { registerOverlay } from '../renderer/overlays.js';

registerOverlay({
  id: 'separation', label: 'Separation', group: 'Analysis', defaultOn: false,
  layer: 'under',                 // 'under' = below the player markers (default), 'over' = above them
  modes: ['replay'],              // optional
  order: 100,
  draw(ctx, view) {
    const a = view.playerById('Z');
    if (!a) return;
    const p = view.toScreen(a.x, a.y);        // pass a third argument to reuse an object in hot loops
    ctx.strokeStyle = '#35d0ba';
    ctx.beginPath(); ctx.arc(p.x, p.y, 3 * view.zoom, 0, Math.PI * 2); ctx.stroke();
  },
});
```

- A chip appears automatically in the layers menu and in the View panel, under `group`. `hidden: true` = no chip.
- `ctx` is in CSS pixels (device-pixel-ratio already applied). Convert field yards with `view.toScreen(x, y, out)`;
  `view.zoom` is pixels per yard; `view.camera.headingToScreen(h)` converts a heading. The field can be rotated
  (attack right on desktop, attack up on a portrait phone): never assume +x is right.
- `view`: `{ camera, toScreen, zoom, markerRadius, width, height, dpr, now, state, mode, play, recording, tick, frame,
  selection, showNames, assignments, losX, ballY, firstDownX, playerById(id) }`.
  `frame.players[i]`: `{ idx, id, team: 'O' | 'D', pos, label, x, y, vx, vy, speed, heading, state, ... }` and
  `frame.ball` - identical in design mode (line-up) and replay mode (decoded, interpolated). `assignments` maps
  defender id -> current assignment and follows mid-play changes in replay.
- `draw` runs every rendered frame: no allocation in loops, no DOM, no state changes. Each overlay is wrapped in
  `ctx.save()` / `ctx.restore()`, so styles, transforms and clips you set do not leak. An overlay that throws is
  switched off for the session and counted in `renderer.stats.overlayErrors`; the field keeps rendering.
- The renderer only draws when something changed (store change, camera move, animation). If your overlay depends on
  something else, call `renderer.requestRender()`.
- Built in (`basicOverlays.js`): `zones`, `man`, `routes`, `trails`, `velocity`, plus hidden editor adornments.

## 5. Widgets and formatters

`h(tag, props, ...children)` builds elements (`class`, `dataset`, `aria*`, `on*` handlers, `style` object; no HTML
strings - never use `innerHTML` with data). Controls return `{ el, set(...) }` so state changes update them in place:

`button`, `iconButton`, `chip`, `toggle`, `select`, `slider`, `stepper`, `numberInput`, `textInput`, `segmented`, `tabs`,
`section` (collapsible), `field` (label + control), `table`, `progress`, `emptyState`, `toast`, `modal`, `confirm`, `menu`.
Option lists are documented above each function in `widgets.js`. All are keyboard accessible and at least 40 px tall
on touch layouts.

`fmt` (`format.js`): `num`, `yards` (+17 / -6), `time` (2.61s), `pct`, `titleCase`, `routeName`, `downDistance`,
`yardLine`, `lateral`, `depth`, `event` (the engine's `formatEvent`), `result(result, play)` ->
`{ text, tone: 'good' | 'bad' | 'neutral', headline, detail }`. Use them: numbers must read the same in every panel.

Stable `data-gl` attributes exist for automation (`run`, `seed`, `result-badge`, `scrubber`, `play-pause`, `step-back`,
`step-forward`, `restart`, `speed`, `loop`, `edit`, `undo`, `redo`, `tool-select`, `tool-draw`, `snap`, `zoom-in`,
`zoom-out`, `fit`, `rotate`, `follow`, `layers`, `overlay-chips`, `formation`, `personnel`, `concept`, `def-personnel`,
`coverage`, `decision-log`, `field`, `stage`, `tabbar`, `tab-<id>`, `sheet`, `sheet-handle`, `sheet-size`,
`sheet-close`, `overflow`). Add one to anything a smoke check needs to find: `h('button', { dataset: { gl: 'my-thing' } })`.

## 6. Styling

One stylesheet, dark theme, all classes prefixed `gl-`. Use the tokens; do not hard-code colours or sizes in panels.

| token | use |
| --- | --- |
| `--gl-bg`, `--gl-surface`, `--gl-surface-2`, `--gl-surface-3`, `--gl-raise` | page, panels, controls, hover, popups |
| `--gl-border`, `--gl-border-strong` | hairlines |
| `--gl-fg`, `--gl-fg-2`, `--gl-muted`, `--gl-faint` | text, from primary to disabled |
| `--gl-accent` (+ `-ink`, `-soft`, `-line`) | primary action, selection, focus |
| `--gl-good`, `--gl-warn`, `--gl-bad`, `--gl-info` | outcome tones |
| `--gl-off`, `--gl-def` | offense (light) and defense (red) identity |
| `--gl-radius`, `--gl-radius-sm`, `--gl-radius-lg`, `--gl-gap`, `--gl-pad` | geometry |
| `--gl-hit` (40 px) | minimum touch target; `--gl-ctl` is the control height (34 px desktop, 40 px mobile) |
| `--gl-font`, `--gl-mono`, `--gl-fs`, `--gl-fs-sm`, `--gl-fs-lg` | type; use `--gl-mono` + tabular numbers for times |
| `--gl-safe-t/r/b/l` | safe-area insets (notch, home indicator) |

- Add feature styles to `styles.css` in a clearly marked block, scoped under your own class (`.gl-myfeature ...`).
- Layout-specific rules hang off `.gl-app.is-desktop` / `.gl-app.is-mobile` (set by `layout.js` from
  `(max-width: 899.98px)`), not off your own media queries, so a panel inside the mobile sheet is styled as mobile.
- The page never scrolls (`overscroll-behavior: none`; pull-to-refresh is off). Only panel hosts and the sheet body
  scroll. Nothing may cause horizontal scrolling at 360 px (a smoke check enforces it).
- Canvas colours live in `renderer/field.js`, `players.js` and `basicOverlays.js`; reuse the accent / tone hex values.
- `:focus-visible` rings and `prefers-reduced-motion` are handled globally; do not remove outlines.

## 7. Layouts and the mobile sheet

**Desktop (>= 900 px):** toolbar and play ribbon on top, left and right sidebars, the field with the context bar
(design tools or replay transport) under it, and a bottom panel with three heights. Sidebars collapse from the
toolbar buttons; between 900 and 1280 px the sidebars are narrower and the scrubber sits on its own row.

**Mobile (< 900 px):** full-bleed field, compact toolbar (Run + overflow menu), coverage quick-switch row, context bar,
tab bar. A tab opens the **bottom sheet** with that tab's panels:

- The sheet rises from behind the context bar, so the transport / design tools stay usable while it is open.
- Two heights: `half` (about 46 % of the space) and `full` (up to just under the toolbar). Drag the handle or tap it to
  switch; drag down past half to close; tapping the active tab closes it. `ui.activeSheet`, `ui.sheetSize`.
- While a sheet is open the renderer gets a bottom inset, so "fit" and ball-follow frame the play in the part of the
  field that is still visible.
- Portrait phones default to attack-up orientation (`ui.fieldOrientation: 'auto'`); landscape and desktop attack right.
- Field gestures: one finger drags a player / handle or pans, two fingers pinch-zoom, long-press on a route handle
  opens the cut menu. Hit radius is at least 22 px for touch. In draw-route mode a tap must land on a marker to pick
  a player; anywhere else adds a route point.

## 8. Testing

- **Unit tests, `tests/ui/*.test.js`** (`node --test "tests/ui/*.test.js"`): no DOM. Everything with logic is
  written to run in Node - the store, registries, camera math, `editor/edits.js`, the replay clock (inject `raf`,
  `caf`, `now`), frame decoding, formatters. Keep new logic in pure functions and test them there. `format.test.js`
  also scans `src/ui` for module-rule violations (default exports, engine imports outside the store, `innerHTML`).
- **Browser smoke, `tests/ui/smoke.checks.mjs`**: loaded by `node scripts/smoke.mjs` after `node scripts/build.mjs`,
  run at desktop 1440x900 and mobile 412x915 (touch). Each check is `{ name, run({ page, device, ... }) }`; add checks
  for your feature there or in your own `tests/<area>/smoke.checks.mjs`. Use `data-gl` selectors and `window.__GL`
  (`__GL.playerClient('Z')` gives client coordinates for pointer gestures). Screenshots go to `test-results/`
  (`ui-<device>-design.png`, `-replay.png`, `-sheet.png`): look at them before you call a UI change done.
- A check must not depend on the outcome of a particular seed: the simulation is tuned continuously.
