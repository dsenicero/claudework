# Phase 4 hand-off: canvas performance, bundle size, build hardening

Files I own and changed: `scripts/build.mjs`, `scripts/serve.mjs`, `src/ui/renderer/{renderer,overlays,basicOverlays,players}.js`,
`src/ui/batchClient.js`, `src/ui/{batch,montecarlo}.worker.js` (comments only), `tests/build/*`, `tests/ui-perf/*`.
Design reasons are in `DECISIONS.md` ("Phase 4 - canvas performance, bundle size, build hardening").

## 1. Bundle

| | before | after |
|---|---|---|
| `index.html` | 4,781,423 bytes (app 2.33 MB + two worker bundles of 1.06 MB) | 1.93 MB minified (default), 2.47 MB with `--no-minify` |
| engine copies | 3 | 1 |

- Worker entries are part of the app's module registry (`bundle({ sharedEntries })`). The `<script type="text/plain"
  id="gl-worker-batch|montecarlo" data-gl-shared>` elements are empty; their `textContent` is a getter installed by
  the bundle that returns `self.__GL_ENTRY='<id>';` + the main script. Existing callers that read
  `document.getElementById(id).textContent` keep working unchanged (the Monte Carlo runner does this; the optimizer runner goes through `createBatchWorker`).
  New helpers in `ui/batchClient.js`: `embeddedWorkerSource(id)`, `createEmbeddedWorker(id)`.
- From `file://` the smoke run reports "worker x3" for Monte Carlo on both viewports; with `Worker` removed or
  `Blob`/`createObjectURL` failing the client falls back to the main thread (unit tests + browser check).
- `minifyJs` / `minifyCss` (exported from `scripts/build.mjs`): white space and comments only, verified by
  re-tokenizing every module; a module that fails verification is emitted unminified with a warning. No warnings
  today. `node scripts/build.mjs --no-minify` gives a readable build for debugging.
- `tests/build/budget.test.js`: 2,500,000-byte budget, one engine copy, worker source runs only its entry, no
  network API in the bundle.
- `buildHtml({ extraScripts })` still exists with the old semantics (a separate bundle per script) for
  `tests/ui/harness`.

## 2. Canvas

What changed (details and trade-offs in DECISIONS.md): scene layer for static overlay parts, no caching while the
camera moves, adaptive backing-store resolution while animating (full resolution at rest and for `renderNow()`),
no `shadowBlur`, batched and thinned trails, cached font strings, skipped frames when nothing changed, rAF paused
while the page is hidden, re-measure on `orientationchange`.

New overlay API (optional, layer `'under'` only), see the header of `src/ui/renderer/overlays.js`:
`staticKey(view)` returns a string (or null) and `drawStatic(ctx, view)` paints the part that only depends on what
the key names. Features with heavy static geometry (coverage shells, landmarks, protection scheme, conflict binds)
can adopt it; none of the feature overlays do yet, and they are the bulk of the remaining "all overlays" cost.

`renderer.stats`: `frames, staticDraws, sceneDraws, directDraws, skipped, quality, qualityChanges, lastMs`.
`window.__GL.renderer.setQualityFloor(0)` pins full resolution.

### Numbers (headless Chromium, software raster, phone 412x915 @ DPR 2.625 with 4x CPU throttle; desktop 1440x900)

Measured with `node tests/ui-perf/profile.mjs --file <build> [--only phone|desktop] [--seconds n] [--json]`.
The machine was shared with other engineers' test runs (load average 4 to 11 on 4 cores), so wall-clock fps moved a
lot between runs; "main ms/frame" is thread time from the trace and is the steadier number.

| scenario | before | after |
|---|---|---|
| phone, playback, default overlays | 12.7-23.9 fps; quiet run 20.6 fps, 41.5 ms/frame (commit 28.2) | 24.7-41.1 fps; quiet run 38.5 fps, 33.8 ms/frame (commit 11.8) |
| phone, playback, all overlays | 11-18.9 fps; quiet run 18.9 fps, 48.4 ms/frame (commit 33.7) | 18.5-31.9 fps; quiet run 21.5 fps, 31.0 ms/frame (commit 14.7) |
| phone, continuous pan | 27 fps, 34-37 ms/frame | 48-52 fps, 18-19 ms/frame |
| desktop, playback default / all | 59.7 / 60.0 fps (56.5 / 48.7 under load), 7.5 / 8.7 ms/frame | 60.0 / 60.0 fps, 6.6 / 8.1 ms/frame |

Honest reading: the default-overlay phone target (>= 30 fps throttled) is met in a quiet run and usually under
load; the ALL-overlays phone case is NOT reliably at 30 fps (21-32). On the phone the governor ends at 1 device
pixel per CSS pixel during playback in this environment (software raster); on a GPU-rasterised real phone it should
stay higher, but nothing was measured on a physical device. Of the remaining all-overlay frame about 10 ms is
per-tick work outside the renderer (feature overlays that redraw static geometry every frame, DOM updates of
transport/scrubber/panels on every replay tick).

## 3. Robustness (browser checks in `tests/ui-perf/smoke.checks.mjs`, picked up by `scripts/smoke.mjs`)

| check | result |
|---|---|
| no network: every request intercepted, only the document itself is loaded | pass (both viewports) |
| Workers blocked (`Worker` undefined) -> batch runs on the main thread | pass |
| `localStorage` throwing on access -> app boots, plays, edits | pass |
| strict CSP (`serve.mjs --csp`), no violation events, worker starts from blob | pass |
| viewport meta (`width=device-width, initial-scale=1`, `viewport-fit=cover`, zoom not disabled) | pass |
| rotation keeps play, seed, replay tick, selection, overlays | pass |
| after rotation the field is still usable | desktop pass, MOBILE FAIL (see open issue 1) |
| hidden page: no frames drawn, replay does not jump on return | pass |
| canvas layers: field not repainted during playback, quality back to full at rest | pass |

## Open issues (not in my files unless stated)

1. **Phone landscape is broken.** 915x412 matches the desktop layout (`MOBILE_QUERY = (max-width: 899.98px)` in
   `src/ui/layout.js` and the matching CSS) and the field canvas gets 0 px height. State survives, the field does
   not. My check "robust: after rotating, the field is still usable" fails on the mobile viewport because of this
   and should stay as is until the layout handles short wide screens (e.g. add `(max-height: 520px)` to the query).
2. All-overlays playback on the throttled phone is below 30 fps in most runs. Next steps: feature overlays adopt
   `staticKey/drawStatic`; throttle per-tick DOM updates during playback.
3. `docs/UI_GUIDE.md` 9.7 and `notes/build.md` still describe one engine bundle per worker.
4. Ribbon coverage `<select>` computes to 13 px font on phones (`styles.css`), which makes iOS Safari zoom on focus;
   irrelevant for Android Chrome.
5. Strict CSP needs `'unsafe-inline'` for script and style (single-file app); a host wanting more must send a hash.
6. Z-order change: route paths and zone shapes are now beneath all per-frame 'under' overlays.
7. Not verified on a physical Android device; all browser evidence is headless Chromium with Playwright emulation.
8. The CLI now minifies by default. Stack traces in a default build have collapsed indentation but the same line
   structure per statement; use `--no-minify` when debugging.

## How to re-run

```
node --test "tests/build/*.test.js" "tests/ui-perf/*.test.js"
node scripts/build.mjs --out /tmp/gl-perf/index.html
node scripts/smoke.mjs --file /tmp/gl-perf/index.html --skip-core --checks tests/ui-perf/smoke.checks.mjs
node tests/ui-perf/profile.mjs --file /tmp/gl-perf/index.html
```
