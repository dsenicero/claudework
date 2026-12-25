# Build tooling notes (for the integrator and the UI team)

## Contract correction
- `node --test tests/<area>/` (ARCHITECTURE §0.7) does not work on Node 22 (a directory argument is treated as a
  module path). Use a glob instead: `node --test "tests/<area>/*.test.js"`. `npm test` already uses a glob.

## Using the build
- `node scripts/build.mjs` -> `index.html` + `dist/index.html`. Flags: `--entry`, `--template`, `--css` (repeatable),
  `--out` (repeatable), `--extra id=entry.js` (repeatable), `--minify`, `--quiet`.
- Template slots: `/*__CSS__*/` (inside `<style>`), `/*__JS__*/` (inside `<script>`, exactly once) and optional
  `<!--__EXTRA_SCRIPTS__-->` (where worker blobs go; default is right before the main script).
- Web Worker: name the entry `src/ui/<name>.worker.js`; it is bundled separately and embedded as
  `<script type="text/plain" id="gl-worker-<name>">`. Start it with
  `new Worker(URL.createObjectURL(new Blob([document.getElementById('gl-worker-<name>').textContent], { type: 'text/javascript' })))`.
- Programmatic: `bundle({ entry, minify?, globalName?, root? })` and `buildHtml({ entry, template, css, outFiles, extraScripts, minify?, root? })`.
- Module rules enforced with `file:line` errors: relative specifiers with exact file names, named imports/exports only.
  Importing a name the target does not export is a build error.
- Imports inside an import cycle (and `export let` bindings) are linked through getters; everything else is a plain
  local const. Keep hot-path modules acyclic.

## Smoke test
- `node scripts/smoke.mjs [--url <url|file>] [--only desktop|mobile] [--out dir]`; screenshots in `test-results/`.
- Add app-specific checks in `tests/ui/smoke.checks.mjs`:
  `export const checks = [{ name, run: async ({ page, context, device, url }) => null | 'failure text' | ['...'] }];`
- The page must set `window.__GL_BOOT_OK = true` when boot finishes.

## Phase 3 additions (prep pass)
- CSS: the default build inlines `src/ui/styles.css` and then every `src/ui/styles/*.css` sorted by name
  (`discoverFeatureStyles()`); an explicit `--css` list replaces all of it.
- `--out <file>` writes ONLY the files given (private builds: `--out /tmp/gl-<feature>/index.html`).
- `src/ui/batch.worker.js` is embedded as `#gl-worker-batch`; start batches with `startBatch` (`src/ui/batchClient.js`).
- Smoke: `--file <built.html>` (screenshots next to it, in `<dir>/test-results`), `--checks <file.mjs>` (repeatable),
  `--skip-core`. Checks receive `outDir` in their context.
- `node tests/ui/harness/run.mjs [--out dir]` checks charts.js / storage.js / batchClient.js in real Chromium.
- Full details: docs/UI_GUIDE.md section 9.

## Phase 4 correction (integrator)
- Worker entries are NOT separate engine copies any more: they share the app's module registry
  (`bundle({ sharedEntries })`); the `#gl-worker-<name>` script elements are empty and marked `data-gl-shared`, and
  their `textContent` is a getter that assembles the worker source from the main script. The default build is
  minified (`--no-minify` to read it). See `notes/phase4-perf.md` for sizes and the measurements.
- `tests/ui/smoke.checks.mjs` now also covers the Conflicts and Optimizer panels and the phone repairs (landscape
  915x412, slider scroll guard, toasts, context bar at 360 px, overlays popup, system Back, the Monte Carlo gate).
