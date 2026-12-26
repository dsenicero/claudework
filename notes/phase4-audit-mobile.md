# Phase 4 audit - mobile touch ergonomics (Android Chrome)

Read-only audit. Nothing under `src/`, `tests/`, `scripts/` or `docs/` was edited.

## What was run

- Build: `node scripts/build.mjs --out /tmp/gl-audit-mobile/index.html` (4.56 MB, OK).
- Playwright (headless Chromium, `hasTouch`, `isMobile`, `deviceScaleFactor 2.625`) at 412x915, 360x640, 393x851,
  915x412, 640x360 and 800x1280. Taps via `page.touchscreen.tap`; drags, pinches and long-presses via CDP
  `Input.dispatchTouchEvent` (real touch pipeline, so `touch-action` and native range behaviour apply).
- Scripts: `/tmp/gl-audit-mobile/scripts/s1..s15.mjs` (+ `lib.mjs`). Screenshots: `/tmp/gl-audit-mobile/shots/`.
- No console errors or page errors in any run.

Not verifiable in headless Chromium (reported as such, not as findings): the on-screen keyboard (IME) and how the
visual viewport pans when it opens, pull-to-refresh, the system back-swipe, long-press text selection (a CDP
long-press produced no selection), real notch insets.

## Workflow walk at 412x915 (one-handed)

| step | taps | result |
| --- | --- | --- |
| open, dismiss hint | 1 | OK |
| run the demo play | 1 | OK, but Run is at y 4-44 (top of a 915 px screen, out of thumb reach) |
| scrub replay | drag | OK (scrubber 284x36, touch-action pan-y) |
| toggle overlays (layers button) | 2 | works, but the popup covers the field (M6) |
| one-tap Tampa 2 / Quarters | 1 each | OK, re-runs same seed; buttons 74x40 / 115x40 at y 54 |
| select receiver + redraw route | 1 + 1 (Draw) + n taps + 1 (Done) | works; pan and pinch in draw mode add no points; Done is clipped (M3) |
| drag route handle / long-press cut menu | drag / hold | OK, menu items 186x40 |
| drag a defender | drag | OK, survives Run |
| edit an attribute | 3 + scroll 514 px + drag | works; sliders change when the list is scrolled (M1) |
| Monte Carlo 100 | 4 | 4.0 s; progress and results are below the fold of the half sheet (M4) |
| coverage matrix | 3 | OK; 585 px table scrolls sideways inside 384 px |
| What-If A/B | snapshot 1, change 1, run 1 | OK |
| save to playbook | 3 | OK; dialog is desktop-sized (M7) |
| export JSON (copy text) | 4 | OK, 17,362 chars on the clipboard |
| import by paste | 2 | OK; bad JSON is refused with a toast |

All 22 player markers are selectable by a centred tap at the default framing (linemen are 10 px apart, so a real
finger needs a pinch-zoom first). Pinch-zoom works (8.8 -> 26.5 px/yd), page scale stays 1, the page never scrolls.

## Findings

### C1 (critical) - landscape phone 915x412 gets the desktop layout and the field has zero height

`[l915] layout desktop stage 387x0@134` (s12). Shot `01-l915-boot.png`: toolbars, three panel hosts, no field.
Cause: `MOBILE_QUERY` is width-only (`max-width: 899.98px`), so a 412x915 phone rotated to landscape is "desktop".
Fix: treat short viewports as mobile, e.g. `(max-width: 899.98px), (max-height: 599.98px)` in `layout.js` and the
matching landscape media query in `styles.css` (`@media (max-height: 480px)` without the width condition).

### M1 (major) - scrolling a sheet with a finger on a slider silently changes the value

`.gl-range { touch-action: pan-y }` lets the sheet scroll, but the native range jumps to the touch point on
touchstart. A vertical swipe starting on the track both scrolls and sets the value:

- Attributes: `agi 88 -> 23`, sheet scrollTop 681 -> 902, one undo entry (s6, shot `06-p412-slider-after-scroll.png`).
- Coaching Lab: `lab-param-decelScale 1 -> 1.41`, play changed, no toast (s13, shot `13-p412-lab-after-scroll.png`).

The Attributes list has 22 full-width sliders (316 of 412 px) and the Coaching Lab 31, so a scrolling thumb lands on
one almost every time. The play is edited without the user noticing, which changes every later result.
Fix: on touch layouts only let the thumb start a change (ignore pointerdown on the track; or wrap the range and
commit only after a horizontal move > 8 px), or give the scroll gutter to the left of sliders.

### M2 (major) - landscape 640x360: the sheet hides the whole field, no one-tap coverages, layers unreachable

- Half sheet leaves 12 px of field in design mode and -12 px in replay mode (s12, s13; shot `12-l640-sheet-half.png`).
- `.gl-ribbon { display: none }` in the landscape media query: `coverage`, `quick-tampa2`, `quick-quarters_match`
  all have width 0 (s13). Coverage can only be changed inside the Defense sheet, which hides the field.
- Field controls are taller (6 x 42 px) than the 212 px stage: `follow` is clipped and `layers` is not hittable
  (s12; shot `01-l640-boot.png`).

Fix: in landscape dock the sheet to the side (about 45 % width, full height), lay the field controls out in two
columns or a row, and keep the three quick-coverage buttons (e.g. in the context bar's free space).

### M3 (major) - the context bar overflows: "Done" and "Replay" are cut off

`draw-done` is 83 px wide at x 338 and `to-replay` 92 px at x 338 on every phone width: 9-18 px off-screen at 412,
28-37 px at 393, and only 22 px visible at 360 (s12 `OFFSCREEN-RIGHT`; shots `12-p360-draw.png`,
`04-p412-design-half-fit.png`). Fix: icon-only Done / Replay on mobile, or drop the Select / Draw text labels below
400 px, and let `.gl-ctx` shrink (`min-width: 0` on the segmented control).

### M4 (major) - Monte Carlo gives no visible feedback in the half sheet

After tapping Run batch in the half sheet the progress bar, status line and results are below the fold: first result
tile at y 900 with the sheet body ending at y 802 (412x915), 597 vs 527 at 360x640 (s7). The only change on screen
is a Cancel button appearing and disappearing (shots `07-p412-mc-running.png`, `07-p412-mc-done-half.png`). Same for
the coverage matrix. Fix: scroll the status line into view when a run starts and the first result tile when it ends
(or switch the sheet to full), and make the progress line sticky under the tab strip.

### M5 (major) - 360x640: the half sheet has a 134 px body and covers two field buttons

Sheet 242 px = grab 24 + header 83 (the four Analyze tabs and the five More tabs wrap to two rows) + body 134.
Monte Carlo shows only its disclaimer (shot `12-p360-sheet-half.png`). The sheet also covers `follow` and `layers`
(s12 `fieldctl w/ half sheet`). Fix: one-row horizontally scrolling tab strip (`flex-wrap: nowrap; overflow-x: auto`),
and collapse the field controls into one button when the visible field is shorter than they are.

### M6 (major) - the layers popup covers the field it controls

On 412x915 the popup is 342x657 over a 412x701 stage and stays open after each toggle, so the overlay just switched
on cannot be seen (s3; shot `03-p412-layers.png`). 24 chips, content 912 px in a 655 px scroller.
Fix: on mobile open More > View as a half sheet instead (the same chips already live there), or make the popup a
short horizontally scrolling chip strip at the bottom of the stage.

### M7 (major) - dialogs and menus do not get the mobile sizes

The Save dialog renders with desktop metrics on a phone: inputs 342x34 at 13 px, `playbook-dialog-cancel` 70x34,
`playbook-dialog-ok` 57x34 (s9; shot `09-p412-save-dialog.png`). The `.gl-app.is-mobile` rules (`--gl-ctl: 40px`,
16 px inputs) do not reach it. The name input is focused on open (`activeElement = playbook-dialog-name`), so the
keyboard opens at once; the modal spans y 280-635 with Save / Cancel at y 584 (keyboard overlap inferred, not
verifiable headless). Fix: put the `is-mobile` class on a common ancestor of `.gl-modals` (or key the sizes off
`@media (pointer: coarse)`), align the modal to the top on mobile, and do not autofocus text inputs on touch.

### Minor

- **m1 Toasts sit on the context bar.** `.gl-toasts` is at `bottom: 76px`: a toast is at y 781-839 (412x915) and
  covers `tool-select`, `tool-draw`, `snap`, `undo`, `redo` (the transport in replay) for 2.6 s; two stack to y 732.
  Toasts take pointer events, so a tap on Undo dismisses the toast instead (s9, s11). Fix: place toasts above the
  context bar (measure it) or at the top under the ribbon; `pointer-events: none` except for an action button.
- **m2 Small text and contrast.** Base font is 13 px; 10-11 px text is everywhere: tab-bar labels 10.5 px,
  `.gl-stage__mode` 10 px, table headers 10 px, `.gl-offense__lib-name` 10 px (36 route names),
  `.gl-film__tag` 10 px, `.gl-montecarlo__tile-label/-note` 10 px, field labels / section titles / badges 11 px,
  chart text 11 px (`charts.js:349`), `.gl-scrub__time` 11 px. Contrast: `--gl-muted` passes (5.85:1 on surface),
  `--gl-faint` #5d6b79 fails AA at these sizes: 3.33:1 on `--gl-surface`, 3.08:1 on `--gl-surface-2`
  (`.gl-field__hint`, `.gl-lab__now`, `.gl-lab__range`, `.gl-labdiag__rule`, `.gl-montecarlo__tile-note`,
  `.gl-players__was`); white on `--gl-def` is 3.30:1. Fix: raise `--gl-fs-xs` to 12 px on mobile, 10 px rules to
  12 px, and lighten `--gl-faint` to about #8494a4 for text uses.
- **m3 Sheet handle.** `sheet-handle` is 410x24 and the 40 px header below it does not drag (a 250 px swipe on the
  header left the sheet at half; s4). Fix: let the header row drag too, or make the grab strip 40 px.
- **m4 Primary actions out of thumb reach.** Run / Re-run (y 4-44) and the quick coverages (y 54-94) are at the top
  of a 915 px screen; the bottom bars hold no Run. Fix: a Run button in the context bar on mobile.
- **m5 Unlabelled snap switch.** `.gl-ctx--design .gl-switch__label { display: none }` leaves a bare 42x40 toggle
  with no text or icon (shot `04-p412-draw3.png`). Fix: a magnet / grid icon.
- **m6 First-run hint buttons clipped.** At 360x640 and 640x360 the card is taller than the stage: "Got it" and
  "Open help" show 33 of 40 px (s12; shot `01-p360-boot-hint.png`). Fix: `max-height` + scrolling body with a
  fixed footer.
- **m7 Android Back leaves the app.** No `popstate` / `pushState` anywhere in `src/ui`; Back with a sheet, menu or
  dialog open exits the page. Work is not lost: after a reload the edited play came back ("Picked up where you left
  off", s13). Fix: push a history entry when a sheet / dialog opens and close it on `popstate`.
- **m8 The shell can be scrolled out of place.** With the full sheet open at 360x640, `.gl-app`
  (`overflow: hidden`) has 29 px of hidden overflow: `scrollIntoView({block:'center'})` moved the whole app up 29 px
  with no way to drag it back (s15; visible in shot `07-p360-mc-hist-tap.png`). A plain `focus()` did not trigger
  it; a keyboard-driven scroll might. Fix: `overflow: clip` on `#app` / `.gl-app`, or reset `scrollTop` on `scroll`.
- **m9 Rows 39.3-39.8 px.** Clickable table rows (roster, read order, defense rules, diagnostics) are a fraction
  under 40 px. Fix: `min-height: 40px` on `.gl-app.is-mobile .gl-table tr.is-clickable td`.

## Checked and fine

- No interactive element under 40x40 in the mobile shell or in any of the 17 panels at 412x915, apart from the
  36 px-high range inputs (20 px thumb), the rows in m9, the sheet handle (m3) and the dialogs (M7).
- Chip spacing 6 px; overflow menu and cut menu items 40 px high.
- No horizontal page overflow at any width; wide tables scroll sideways inside their own wrapper by touch.
- No nested vertical scroll traps inside the sheet; a vertical swipe on a chart scrolls the sheet; a tap on the
  histogram shows its tooltip (11 px text).
- Pinch, two-finger pan and one-finger pan do not move the page; double-tap does not zoom; `overscroll-behavior:
  none` and `touch-action: manipulation` are set; the canvas cancels `contextmenu`.
- Sheet inputs and selects are 16 px on mobile. Tablet 800x1280 uses the mobile shell and reads well.
- Charts at 360 px are legible (shot `07-p360-mc-hist-tap.png`).
