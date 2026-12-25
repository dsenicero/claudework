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
  features/index.js     registerFeatures(ctx): the Phase 3 features plug in here                  (section 9)
  features/<feature>/   one directory per Phase 3 feature
  styles/*.css          one stylesheet per feature, inlined after styles.css                      (section 9.3)
  charts.js             canvas line chart / bar chart / heat grid                                 (section 9.5)
  storage.js            localStorage JSON with fallback, file download / open                     (section 9.6)
  batchClient.js        Monte Carlo batches in a Web Worker with a main-thread fallback           (section 9.7)
  batch.worker.js       the worker entry (embedded in index.html by the build)
```

**Phase 3 engineers: section 9 is your contract.** It replaces the "call it from `main.js` / add to `styles.css`"
advice in sections 1 and 6 for feature work.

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

- Core styles live in `styles.css`. Phase 3 feature styles go in `src/ui/styles/<feature>.css` (section 9.3), scoped
  under your own class (`.gl-myfeature ...`); do not edit `styles.css` for a feature.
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
- **How `scripts/smoke.mjs` runs the files.** The built-in checks plus `tests/ui/smoke.checks.mjs` (foundation checks,
  then the "phase 3:" integration checks) run in order on ONE page per device. Every feature file
  `tests/<area>/smoke.checks.mjs` is discovered automatically and runs on its OWN fresh page and browser context, so a
  feature's leftovers cannot break another feature. `--checks <file>` runs only the named feature files,
  `--skip-features` none, `--skip-core` skips `tests/ui/smoke.checks.mjs`. The first-run hint is dismissed with its
  own button right after each load (do not use an init script that writes `localStorage`: on `file://` it races the
  storage load on reload and loses keys).
- `tests/analysis-mc/browser.mjs --file <built.html>` is the long Monte Carlo browser exercise (workers on / off,
  10,000 plays); it is not part of the smoke run.

## 9. Phase 3 feature guide

Nine features are built in parallel in one tree. Everything below exists so that they do not collide.

### 9.1 The nine features and what each one owns

| feature | scope | source directory | CSS file | tests | suggested home (desktop region / mobile tab) |
| --- | --- | --- | --- | --- | --- |
| `film` | telemetry, receiver table, diagnostics, event log | `src/ui/features/film/` | `styles/film.css` | `tests/analysis-film/` | bottom / `replay` |
| `overlays` | analysis overlays on the field | `src/ui/features/overlays/` | `styles/overlays.css` | `tests/ui-overlays/` | overlays only (chips appear automatically); a legend panel, if any: right / `more` |
| `players` | attributes + archetypes | `src/ui/features/players/` | `styles/players.css` | `tests/ui-players/` | left / `players` |
| `lab` | coaching params, situation, dev diagnostics | `src/ui/features/lab/` | `styles/lab.css` | `tests/ui-lab/` | right / `more` |
| `defense` | defensive rules editor | `src/ui/features/defense/` | `styles/defense.css` | `tests/ui-defense/` (`tests/defense/` is the engine's) | right / `defense` |
| `offense` | protection, QB progression, route editing, motion | `src/ui/features/offense/` | `styles/offense.css` | `tests/ui-offense/` (`tests/offense/` is the engine's) | left / `design` |
| `montecarlo` | batch runs, distributions, coverage matrix | `src/ui/features/montecarlo/` | `styles/montecarlo.css` | `tests/analysis-mc/` | bottom / `analyze` |
| `whatif` | A/B comparison + side-by-side | `src/ui/features/whatif/` | `styles/whatif.css` | `tests/analysis-whatif/` | bottom / `analyze` |
| `playbook` | storage, import / export, PNG | `src/ui/features/playbook/` | `styles/playbook.css` | `tests/ui-playbook/` | left / `more` |

Pure, DOM-free logic goes in `src/analysis/<feature>*.js` (unit-tested with `node --test`); DOM code stays under
`src/ui/features/<feature>/`. Namespaces, all prefixed with your feature id:

| thing | convention | example |
| --- | --- | --- |
| panel ids | `<feature>` or `<feature>-<part>` | `film-telemetry`, `montecarlo` |
| overlay ids | `<feature>-<name>` for other features; the `overlays` feature owns bare analysis names | `whatif-ghost`, `separation` |
| reducer action types / state keys | `<feature>/<verb>` and `state.<feature>` | `whatif/setB`, `state.whatif` |
| CSS classes | `.gl-<feature>`, `.gl-<feature>__part` | `.gl-film__row` |
| `data-gl` values | `<feature>-<control>` | `montecarlo-run` |
| storage keys | `<feature>/<name>` | `playbook/plays` |
| panel `order` | core panels use 10-90; features use 100 + their row above x 100 (film 100-199, overlays 200-299, players 300-399, lab 400-499, defense 500-599, offense 600-699, montecarlo 700-799, whatif 800-899, playbook 900-999) | |

### 9.2 `registerFeatures(ctx)` - how a feature is switched on

`src/ui/features/index.js` exports `registerFeatures(ctx)`. `main.js` calls it once during boot: after
`registerBasicOverlays()` / `registerCorePanels()` and after the store exists, **before** the layout and the renderer
are created. Your feature exports one function from `src/ui/features/<feature>/index.js`:

```js
// src/ui/features/film/index.js
import { mountTelemetry } from './telemetryPanel.js';

export function registerFilmFeature(ctx) {
  ctx.registerPanel({ id: 'film-telemetry', title: 'Telemetry', icon: 'chart', region: 'bottom', mobileTab: 'replay', order: 100, mount: mountTelemetry });
  ctx.registerReducer('film/setFocus', (state, action) => ({ ...state, film: { ...(state.film || {}), focus: action.playerId } }));
  ctx.onReady(({ renderer, layout }) => { /* anything that needs the canvas */ });
}
```

and you switch it on by replacing **your** reserved comment line in each of the two marked regions of
`features/index.js` (one import line, one call line; names are already written there):

```js
// ---- imports ...
import { registerFilmFeature } from './film/index.js';
// ---- calls ...
  add('film', registerFilmFeature);
```

Re-read the file right before editing, change only your two lines, and check afterwards that the other features'
lines are still there. The function names are fixed: `registerFilmFeature`, `registerOverlaysFeature`,
`registerPlayersFeature`, `registerLabFeature`, `registerDefenseFeature`, `registerOffenseFeature`,
`registerMonteCarloFeature`, `registerWhatIfFeature`, `registerPlaybookFeature`.

`ctx` (FeatureContext):

| member | what it is |
| --- | --- |
| `store`, `dispatch`, `getState`, `subscribe` | the app store and shortcuts to it (`subscribe` lives as long as the app; inside a panel use the panel's own `ctx.subscribe`) |
| `actions` | action creators of `store.js` (section 2) |
| `registerReducer(type, reducer)` | add your own state slice; a reducer must cope with `state.<feature>` being `undefined` the first time |
| `registerPanel(def)`, `registerOverlay(def)` | sections 3 and 4 |
| `h`, `w`, `fmt`, `icon`, `toast` | element builder, widgets, formatters, `icon(name, size)`, `toast(msg, opts)` |
| `renderer()`, `layout()` | the renderer / layout, or `null` until the app is ready |
| `onReady(fn)` | `fn({ store, renderer, layout })` once layout + renderer exist and the first frame is drawn (immediately if already ready) |

Rules: only register at registration time (no DOM work - panels build their DOM lazily in `mount`, the rest goes in
`onReady`). A feature that throws while registering is skipped and logged with `console.error` (so the smoke test
fails), and listed in `window.__GL.featureErrors`; `window.__GL.features` lists the ones that registered.

Panels get their place from the definition: `region` (`left` / `right` / `bottom`) picks the desktop host, where the
panels of a region share a tab strip sorted by `order`; `mobileTab` (`design`, `players`, `defense`, `replay`,
`analyze`, `more`) picks the bottom-sheet tab on a phone, where several panels in one tab get a tab strip inside the
sheet. The same element is moved between the two, so design for 260-600 px wide and test at 412 px in the sheet.
Prefer ONE panel per feature with `w.section` / `w.tabs` inside over several panels: nine features share three
regions and six tabs. Available icon names: see `icons.js` (`chart`, `list`, `film`, `users`, `player`, `shield`,
`route`, `target`, `grid`, `eye`, `layers`, `info`, `football`, `swap`, `edit`, ...).

### 9.3 Per-feature CSS

`scripts/build.mjs` inlines `src/ui/styles.css` and then every `src/ui/styles/*.css`, sorted by file name
(`_base.css` first - it documents the rules and styles the shared chart helper). Create
`src/ui/styles/<feature>.css`; it is picked up automatically, no registration. Scope every rule under `.gl-<feature>`,
use the `--gl-*` tokens, hang layout differences off `.gl-app.is-mobile` / `.gl-app.is-desktop`, no `@import`, no
`url()` to anything outside the file. Never edit `styles.css` or `_base.css`.

### 9.4 Building and testing without clobbering anybody

```
node scripts/build.mjs --out /tmp/gl-<feature>/index.html       # writes ONLY that file (no ./index.html, no dist/)
node scripts/smoke.mjs --file /tmp/gl-<feature>/index.html       # core checks; screenshots in /tmp/gl-<feature>/test-results/
node scripts/smoke.mjs --file /tmp/gl-<feature>/index.html --skip-core --checks tests/<area>/smoke.checks.mjs
node --test "tests/<area>/*.test.js"                             # glob form; the directory form does not work
```

- `--out` may be repeated; with no `--out` the build writes `index.html` + `dist/index.html` (integrator only).
- `smoke.mjs --file <path>` tests that file (default: `./index.html`). Screenshots go to `<dir of the file>/test-results`
  unless `--out <dir>` is given. `--checks <file>` (repeatable) adds your own checks file
  (`export const checks = [{ name, run: async ({ page, context, device, url, outDir }) => null | 'problem' }]`);
  `--skip-core` leaves out `tests/ui/smoke.checks.mjs` (about 25 s) while you iterate. Run the full set before you report.
- Your own Playwright script works too: `chromium.launch()`, `page.goto('file:///tmp/gl-<feature>/index.html')`,
  wait for `window.__GL_BOOT_OK === true`, desktop 1440x900 and mobile `{ viewport: { width: 412, height: 915 },
  hasTouch: true, isMobile: true }`. Take screenshots and look at them.

**`data-gl` convention:** every interactive control you add (button, toggle, select, slider, tab, table row that can
be clicked, chart canvas) gets a stable `data-gl="<feature>-<control>"` attribute -
`h('button', { dataset: { gl: 'montecarlo-run' } })`; every widget takes the same `dataset: { gl: '...' }` option,
charts take `gl: '...'`. Repeated items add their id: `players-attr-spd`, `defense-rule-<id>`. Tests select by `data-gl`, never by
text or class, so labels can be reworded freely. Values are unique in the page and never reused for another control.

### 9.5 `charts.js` - line chart, bar chart, heat grid

Canvas charts in the app's dark theme: device-pixel-ratio aware, redrawn on resize (`ResizeObserver`), tooltip on
mouse hover, on touch tap / drag, and from the keyboard (focus the chart, arrow keys, Esc). All three return a
controller; append `chart.el`, feed it with `chart.set(data)`, call `chart.destroy()` in your panel's `destroy()`.
A chart only displays numbers you computed from recordings, results or batch rows.

```js
import { lineChart, barChart, heatGrid, chartColor } from '../../charts.js';

const sep = lineChart({ title: 'Separation', xLabel: 'Time (s)', yLabel: 'Yards', yZero: true, gl: 'film-separation' });
el.appendChild(sep.el);
sep.set({ series: [{ name: 'Z', points: [{ x: 0, y: 1.2 }, { x: 0.1, y: 1.3 }] }], markers: [{ x: 2.6, label: 'Throw' }] });
```

| function | options | `set(data)` |
| --- | --- | --- |
| `lineChart(opts)` | `title, height (180), xLabel, yLabel, xFormat(v, step), yFormat(v, step), xMin, xMax, yMin, yMax, yZero, emptyText, ariaLabel, gl, onHover({ index, x } or null)` | `{ series: [{ name, color?, points: [{ x, y }] }], markers?: [{ x, label?, color? }], xLabel?, yLabel?, xMin?, xMax?, yMin?, yMax? }` - points in ascending x; `y: null` leaves a gap |
| `barChart(opts)` | `title, height (180), horizontal, stacked, valueLabel, categoryLabel, format(v, step), valueLabels, min, max, barHeight (26), emptyText, ariaLabel, gl, onSelect({ index, category })` | `{ categories: [text], series: [{ name, color?, values: [n or null], colors?: [per bar] }] }` - bars start at zero, negative values go below / left |
| `heatGrid(opts)` | `title, cellHeight (34), scale: 'sequential' or 'diverging', min, max, center (0), format(v), showValues (true), valueLabel, emptyText, ariaLabel, gl, onSelect({ row, col, rowLabel, colLabel, value })` | `{ rows: [text], cols: [text], values: [[n or null]] }`; `chart.select(row, col)` rings a cell |

All return `{ el, canvas, set, redraw, destroy }` (`heatGrid` adds `select`). `set(null)` or data without a finite
number shows `emptyText`. `horizontal: true` bar charts and heat grids grow in height with their rows - best for long
names in the 412 px sheet. `onSelect` fires on click / tap / Enter: use it only for a real action (select a player,
open a coverage's batch), otherwise leave it out.

Pure helpers (no DOM, unit-tested in `tests/ui/charts.test.js`): `niceNum`, `niceTicks(min, max, count, { integer })` ->
`{ min, max, step, ticks }`, `ticksWithin`, `linearScale(d0, d1, r0, r1, { clamp })` (+ `.invert`),
`bandScale(count, r0, r1, padding)` -> `{ step, bandwidth, start(i), center(i), index(px) }`, `extent(values, accessor)`,
`formatTick(v, step)`, `nearestIndex(sortedXs, x)`, `truncateToWidth(text, maxWidth, measure)`, `mixHex`,
`sequentialColor(t)`, `divergingColor(t)`, `inkOn(hex)`, `plotMargins(width, height, opts)`, `CHART_COLORS`,
`chartColor(i)`.

Colour rules, so every panel reads the same:

- Series colours come from `chartColor(i)`: eight hues in a fixed order (blue, orange, aqua, yellow, magenta, green,
  violet, red), checked for colour-blind separation on `--gl-surface`. A ninth series is the neutral "other" grey -
  fold small series together instead of inventing hues. Give a series an explicit `color` when filtering could change
  its index: colour follows the entity (receiver, coverage), not its rank.
- Magnitude = `sequentialColor` (one blue hue, lighter = more). Signed difference = `divergingColor` (blue below,
  grey at the centre, red above). Never a rainbow. One value axis per chart: two measures = two charts.
- `--gl-good` / `--gl-warn` / `--gl-bad` stay reserved for outcome tones (with a text label, never colour alone).
- Charts with two or more series show a legend automatically; pair a chart with a `w.table` when the exact numbers
  matter (the canvas itself is a single `role="img"` for screen readers).

### 9.6 `storage.js` - browser storage and files

```js
import { storageGet, storageSet, downloadJson, openJsonFile } from '../../storage.js';

const saved = storageGet('playbook/plays', []);
const r = storageSet('playbook/plays', plays);        // { ok, persisted, error }
if (!r.persisted) ctx.toast(r.error || 'Saved for this session only - export a file to keep it.', { kind: 'warn' });
```

| function | result |
| --- | --- |
| `storageGet(key, fallback)` | parsed JSON, or `fallback` when missing / corrupt / unreadable |
| `storageSet(key, value)` | `{ ok, persisted, error }` - `persisted: false` means "kept in memory for this tab only" (storage blocked or full): say so to the user |
| `storageRemove(key)`, `storageKeys(prefix?)`, `storageInfo()` | `{ ok, persisted }`, sorted keys, `{ available, persistent, reason }` |
| `createStorage(backend?, namespace?)` | the same API (`get / set / remove / keys / info`) over any Storage-like backend; `createStorage(null)` is memory-only (tests) |
| `downloadFile(name, data, type?)`, `downloadJson(name, value)` | `true` when the browser was asked to save (Blob URL + temporary `<a download>`; works from `file://`) |
| `canvasToPngBlob(canvas)` | `Promise<Blob>`; then `downloadFile('play.png', blob)` |
| `openFile({ accept, multiple })` | `Promise<File[]>` (`[]` on cancel) through a hidden `<input type="file" data-gl="file-input">`; **call it from a click / tap handler** |
| `openTextFile({ accept })`, `openJsonFile({ accept })` | `{ name, text }` / `{ name, value }` or `{ name, error }` (plain-English reason for bad JSON), `null` on cancel |
| `safeFileName(name, fallback)`, `readFileText(file)` | |

Keys are stored as `gridiron-lab:<key>`; use `<feature>/<name>`. Always validate what you load (an imported file is
untrusted): run a play through the engine's `validatePlay` before `actions.setPlay`. Storage holds PlayConfigs and
view settings - never results presented as if they were fresh simulations.

### 9.7 Heavy batches: the Web Worker and its fallback

**Never run a large batch synchronously on the main thread.** Use `startBatch` from `src/ui/batchClient.js`; it picks
the worker when it can and falls back by itself:

```js
import { startBatch } from '../../batchClient.js';

const job = startBatch(ctx.getState().play, {
  n: 500, seedBase: play.seed, coverageIds,            // same options as src/analysis/montecarlo.js
  onProgress(done, total, mode) { bar.set(done / total); },
});
cancelBtn.onclick = () => job.cancel();
const result = await job.promise;   // BatchResult { n, requested, cancelled, seedBase, plays, stats, byCoverage?, mode }
```

- `startBatch(play, { n, seedBase?, coverageIds?, chunk?, onProgress?(done, total, mode), useWorker? })`
  -> `{ promise, cancel(), mode() }`. `mode` is `'worker'` or `'main'`. After `cancel()` the promise still resolves,
  with `cancelled: true` and the rows / statistics of exactly the plays that finished (integrity rule 12). It rejects
  only when the batch cannot run at all (invalid play).
- Several batches may run at once (each gets its own worker), e.g. play A and play B of a comparison.
- Every statistic you show must come from `result.stats` / `result.byCoverage` / `result.plays` (or `aggregate(rows)`
  over a subset of the rows) - never from an estimate.

How it works, exactly:

1. **Build.** `scripts/build.mjs` (default entry only) finds every `src/ui/<name>.worker.js`, bundles each as its own
   classic script and embeds it, inert, as `<script type="text/plain" id="gl-worker-<name>">...</script>` just before
   the main script. `src/ui/batch.worker.js` therefore becomes `#gl-worker-batch`. (Custom `--entry` builds add
   workers explicitly with `--extra gl-worker-batch=src/ui/batch.worker.js`.)
2. **Start.** `createBatchWorker()` does
   `new Worker(URL.createObjectURL(new Blob([document.getElementById('gl-worker-batch').textContent], { type: 'text/javascript' })))`.
   No file is fetched, so this works from `file://` (verified in Chromium at desktop and phone size by
   `tests/ui/harness/run.mjs`).
3. **Protocol.** worker -> page `{ type: 'ready' }` on load; page -> worker
   `{ type: 'run', id, play, opts: { n, seedBase, coverageIds, chunk } }` and `{ type: 'cancel', id }`; worker -> page
   `{ type: 'progress', id, done, total }`, `{ type: 'done', id, result }`, `{ type: 'error', id, message }`. The worker
   calls `runBatch` from `src/analysis/montecarlo.js` (chunked, so a cancel message is delivered between chunks).
4. **Fallback.** If `Worker`, `Blob` or the embedded script is missing, if the `Worker` constructor throws (some
   browsers refuse workers under `file://`), if the worker reports a load error, or if it has not said `ready` within
   4 s, the same batch runs on the main thread through `runBatch(play, { chunk: 4, onProgress, shouldCancel })`, which
   yields to the browser between chunks so the progress bar paints and the cancel button works. Both paths produce
   identical rows (a batch is a pure function of play, n, seedBase and coverageIds); `workerSupport()` -> `{ ok, reason }`
   tells you which one you will get if you want to show it.

Need a different heavy job (an optimizer sweep, a what-if matrix)? Prefer composing `startBatch` calls. If you truly
need another worker, add `src/ui/<name>.worker.js` (it is embedded automatically as `#gl-worker-<name>`), model it on
`batch.worker.js` (export the handler for unit tests, install it only when `self.importScripts` exists) and keep the
same fallback.

**Phase 4 correction to the build description above.** Worker entries are no longer bundled as separate copies of the
engine. They are part of the app's one module registry (`bundle({ sharedEntries })` in `scripts/build.mjs`); the
`<script type="text/plain" id="gl-worker-<name>" data-gl-shared>` elements in the built page are empty and their
`textContent` is provided by a getter that assembles the worker source from the main script. `createBatchWorker()`
is unchanged (it still reads `textContent` and starts a Blob worker), a new worker entry costs a few kB instead of
about 1 MB, and the default build is minified (`--no-minify` for a readable one). Details: `notes/phase4-perf.md`.

### 9.7b Phase 4 panels and phone rules

- **Conflicts** (`src/ui/features/conflict/`, analysis in `src/analysis/conflict.js`): bottom region / phone tab
  Analyze. Names the defender a route combination puts in a bind, a severity, and who comes open for each choice;
  "Measure with the engine" re-simulates each choice in a worker. Its overlay is `conflict-binds` ("Conflict
  binds"). The older positional highlight from the overlays feature keeps its id `conflict` but is now labelled
  "Stretched zones (live)" and says in its description that the panel is the analysis.
- **Optimizer** (`src/ui/features/optimizer/`, analysis in `src/analysis/optimizer.js` and `counterplay.js`):
  bottom region / phone tab Analyze. Every legal single change to the play, scored on training seeds, leaders
  re-tested on held-out seeds; Apply is one undoable edit. Also the defense's best answers.
- **Phone layout** is chosen by `MOBILE_QUERY` = narrow OR short (`(max-width: 899.98px), (max-height: 599.98px)`).
  `.is-landscape` (short and wider than tall) docks the sheet to the right of the field; `.is-short-stage` folds the
  field controls into two columns. `<html class="gl-mobile">` lets dialogs, menus and toasts (which live outside
  `.gl-app`) size for touch.
- The sheet's panel strip is one row that scrolls sideways; keep panel titles short.
- **Sliders** ignore a touch until it has moved `SLIDER_DRAG_PX` sideways, so a vertical scroll that starts on a
  slider changes nothing. Do not add your own touch handlers to a `w.slider`.
- **Back**: anything transient you open yourself should call `holdBack(closeFn)` from `widgets.js` and call the
  returned release function when it closes; `w.modal`, `w.menu`, the sheet and the overlays popup already do.
- **Toasts** never take taps and sit above the context bar (`--gl-toast-bottom`).
- `w.numberInput` writes the stored value back into the field on Enter / blur; give it the value your reducer
  actually kept via `set(v)`.
- Do not autofocus a text input in a dialog on a phone (`w.isTouchLayout()`): the keyboard covers the buttons.

### 9.8 Checklist before you report

- `node --test "tests/<area>/*.test.js"` green; a private `--out` build boots (`smoke.mjs --file`) with no console errors.
- Every control changes a real PlayConfig field the engine consumes, or a real view setting. No cosmetic controls.
- Every control has a `data-gl`; touch targets are at least 40 px; the panel works at 412 px inside the sheet and in
  a desktop sidebar; nothing scrolls sideways.
- You edited only your own files plus your two lines in `features/index.js`; `DECISIONS.md` (append) and
  `notes/ui-<feature>.md` are written.

## 10. Phase 3 as integrated

Ten features are registered in `features/index.js` (the nine of section 9.1 plus `help`). Where everything lives:

| panel id | title | desktop region | phone tab | feature |
| --- | --- | --- | --- | --- |
| `play-setup` | Play | left | Design | core |
| `roster` | Roster | left | Players | core |
| `offense` | Designer | left | Design | offense |
| `playbook` | Playbook | left | More | playbook |
| `inspector` | Player | right | Players | core |
| `defense-setup` | Defense | right | Defense | defense (replaces the core panel of the same id) |
| `view` | View | right | More | core (overlay menu from `overlayMenu.js`) |
| `players` | Attributes | right | Players | players |
| `lab` | Coaching Lab | right | More | lab |
| `help` | Help | right | More | help |
| `decision-log` | Decision Log | bottom | Replay | core |
| `summary` | Summary | bottom | Analyze | core |
| `film` | Film Study | bottom | Analyze | film |
| `film-events` | Event Log | bottom | Replay | film |
| `lab-diagnostics` | Dev Diagnostics | bottom | More | lab |
| `montecarlo` | Monte Carlo | bottom | Analyze | montecarlo |
| `whatif` | What-If | bottom | Analyze | whatif |

- **Tab strips wrap.** The sidebars and the phone sheet hold more panels than fit on one line, so their strips wrap
  onto a second row instead of scrolling (sidebar tabs show the name only, the bottom strip keeps icons). Every panel
  is one tap away on desktop and at most two taps on a phone (bottom tab, then the panel name); the smoke check
  "phase 3: every feature registered..." fails if a tab is clipped. Keep titles short when you add a panel.
- **Help** (`features/help/`): the Help panel (lab loop, about the numbers, where things are, shortcuts from
  `SHORTCUT_HELP`, touch gestures) and the first-run hint, a dismissible card over the field remembered under the
  storage key `help/seen`. It closes by itself on the first Run. Open Help with the toolbar `data-gl="help"` button
  (desktop), the overflow menu (phone) or `openHelp(store)`. `data-gl`: `help-panel`, `help-estimates`,
  `help-show-hint`, `help-hint`, `help-hint-dismiss`, `help-hint-open`.
- **Narrow phones.** Below 400 px the one-tap coverage ribbon tightens so Cover 3 / Tampa 2 / Quarters Match all stay
  on screen.
- **Control inventory.** `notes/phase3-controls.md` lists every control with the state it writes. When you add a
  control, it must appear there with a real target (a PlayConfig field the engine consumes, a view setting, or an
  action).
- **Per-feature hand-off notes** with the full `data-gl` lists: `notes/ui-<feature>.md`; integration results and
  measured performance: `notes/phase3-integration.md`.

