# Playbook, storage, import / export - hand-off notes

Feature id `playbook`. Panel id `playbook` (region `left`, mobile tab `more`, order 900, title "Playbook").

## Files
- `src/ui/features/playbook/index.js` - `registerPlaybookFeature(ctx)`, `PLAYBOOK_PANEL_ID`; toolbar button,
  Ctrl/Cmd+S, autosave flush on pagehide, `storage` event reload, `#play=` link handling.
- `.../controller.js` - `createPlaybookController({ store, storage, now, setTimer, clearTimer })`, the
  `state.playbook` slice (`reducePlaybook`, action type `playbook/set`), `reduceOverlays` (`playbook/overlays`).
- `.../library.js` - pure library model (add / update / rename / meta / duplicate / remove / query / normalize).
- `.../exchange.js` - file format: export docs, `parseImportText`, `checkPlayShape`, `MIGRATIONS`, `mergeImport`.
- `.../starter.js` - `STARTER_PLAYS` (17), `buildStarterPlay(id)`.
- `.../historyLabels.js` - `describeChange(before, after)`, `historyTimeline(history, current)`.
- `.../diagram.js`, `.../card.js` - canvas drawing: thumbnail / diagram / play card / field-view capture.
- `.../panel.js` - the panel (tabs My plays / Starter / Share / History).
- `src/analysis/playHash.js` - pure and synchronous: `playToBytes`, `buildPlayHash`, `parsePlayHash`, `bytesToValue`,
  base64url helpers. `.../link.js` - the asynchronous half (`encodePlayHash`, `decodePlayHash`, deflate via
  CompressionStream); it is under src/ui because the src/analysis contract lint forbids async code.
- `src/ui/styles/playbook.css`.
- Tests: `tests/ui-playbook/{exchange,library,controller,history,hash,starter}.test.js` (44 tests),
  browser checks `tests/ui-playbook/smoke.checks.mjs` (7 checks per viewport).

## Shared-file edits
- `src/ui/features/index.js`: the import line and the `add('playbook', registerPlaybookFeature);` line. Nothing else.
- Not a file edit, but worth knowing: the toolbar button is a DOM insert into `.gl-topbar__toggles` at `onReady`.
  If toolbar.js renames that class the button silently disappears (the panel still works).

## State and storage
- `state.playbook = { currentId, dirty, rev, persisted, storageNote, restored }`. `rev` bumps whenever the
  library changes (the library itself lives in the controller, not in the store: it is large).
- localStorage (namespace `gridiron-lab:`): `playbook/library`, `playbook/autosave`, `playbook/prefs`.
- Reducer `playbook/overlays` replaces `state.overlays` wholesale; used only around a clean field capture.

## data-gl
Panel: `playbook-panel`, `playbook-name`, `playbook-status` (data-tone good | warn | muted), `playbook-save`,
`playbook-save-as`, `playbook-new`, `playbook-storage-note`, `playbook-tab-library|starter|share|history`.
My plays: `playbook-search`, `playbook-folder`, `playbook-sort`, `playbook-tags`, `playbook-tag-<slug>`,
`playbook-list`, `playbook-count`, `playbook-item-<id>`, `playbook-open-<id>`, `playbook-menu-<id>`,
`playbook-act-open|rename|duplicate|meta|export|copy|delete`.
Dialogs: `playbook-dialog-name|folder|tags|ok|cancel`, `playbook-confirm-ok|cancel`.
Starter: `playbook-starter-list`, `playbook-starter-item-<demo|conceptId>`, `playbook-starter-<demo|conceptId>`,
`playbook-starter-add-all`.
Share: `playbook-export-scope-play|playbook`, `playbook-export-download|copy|show|share|link|text`,
`playbook-import-file|text|paste|clipboard|result` (result has data-tone good | bad),
`playbook-png-overlays|field|diagram|card|preview|download|share|hint`.
History: `playbook-undo`, `playbook-redo`, `playbook-history`, `playbook-history-<index>` (data-offset = steps
from now; 0 is now, negative is undo, positive is redo).
Toolbar: `playbook-toolbar`, `playbook-toolbar-save|save-as|library|starter|share|history`.

## Verified
- `node --test "tests/ui-playbook/*.test.js"`: 44 / 44.
- `node scripts/smoke.mjs --file /tmp/gl-playbook/index.html --checks tests/ui-playbook/smoke.checks.mjs`:
  desktop 1440x900 and mobile 412x915 pass (core checks + 7 playbook checks each); screenshots reviewed.
- Extra one-off browser probes (not kept as checks): no horizontal overflow at 412 and 360 px in all four tabs;
  Ctrl+S and the toolbar menu save; a throwing `localStorage.setItem` shows the storage note; no control under
  40 px on touch.

## Open issues / limits
- A tampered file whose DEFENSE roster does not match its package is not refused: `normalizePlay` regenerates
  the defenders. Only the offense is pre-checked strictly.
- A stored library blob that cannot be read is reported in the panel but the next successful save overwrites it;
  there is no "download the damaged data" escape hatch.
- Two tabs: the other tab's library is reloaded on the `storage` event; two tabs editing the same entry are
  last-write-wins. Autosave is one slot shared by all tabs.
- Play links need the recipient to reach the same app URL; from a hand-copied file:// build that usually means
  the JSON route instead. Not tried on a real Android device: file picker, clipboard, Web Share and downloads
  were exercised only in headless Chromium (Web Share buttons appear only where `navigator.share` exists, so
  they were not exercised at all).
- History labels are derived from the difference between snapshots; coalesced drags show as one step, and an
  edit no rule recognises reads "Edit play: <field>".
- Thumbnails are redrawn from the play each time the list renders (no cache); fine for dozens of plays, not
  measured for hundreds.
- Modal buttons are tagged with data-gl by a DOM query after `w.modal` opens (the widget has no dataset option).
