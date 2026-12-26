#!/usr/bin/env node
// GRIDIRON LAB — browser smoke test for the built, self-contained index.html.
//
//   node scripts/smoke.mjs [--url <url-or-file>] [--file <built.html>] [--out test-results] [--only desktop|mobile]
//                          [--checks <file.mjs>]... [--skip-core]
//
//   --file <path>     test that built file instead of ./index.html (same as --url with a path). Unless --out is also
//                     given, screenshots then go to `<dir of the file>/test-results`, so parallel private builds
//                     (`node scripts/build.mjs --out /tmp/gl-x/index.html`) never overwrite each other's pictures.
//   --checks <file>   also load `export const checks = [...]` from that file (repeatable), after the core checks.
//   --skip-core       do not load tests/ui/smoke.checks.mjs (the built-in boot checks still run) - for fast feature loops.
//   --skip-features   do not auto-load the per-feature check files.
//
// Check files and pages: the core checks (built-in + tests/ui/smoke.checks.mjs) run in order on ONE page per device.
// Every feature check file `tests/<area>/smoke.checks.mjs` (auto-discovered, sorted by path) then runs on its OWN fresh
// page and browser context per device, so one feature's leftovers (saved plays, edited ratings, open sheets) can never
// break another feature's checks. Passing --checks runs ONLY the named feature files (after the core checks).
// The first-run help hint covers part of the field, so it is dismissed with its own button right after the load;
// the hint's own check (tests/ui/smoke.checks.mjs) clears the remembered flag and reloads.
//
// Loads file://<repo>/index.html in headless Chromium (Playwright) at a desktop and a mobile viewport and
// fails on any console error, uncaught page error, failed request, HTTP error response, or any request
// that leaves the page (the build must be fully self-contained). Verifies `window.__GL_BOOT_OK === true`
// and saves screenshots to test-results/.
//
// Playwright is an optional, globally installed tool — when it cannot be loaded the smoke test prints a
// skip message and exits 0 (set SMOKE_STRICT=1 to turn a skip into a failure).
//
// Extending: add checks without editing this file by creating `tests/ui/smoke.checks.mjs` that exports
//   export const checks = [{ name: 'field canvas renders', run: async ({ page, device, url }) => { ... } }];
// A check fails by throwing, or by returning a string / array of strings describing the problem(s).
// The helpers below are exported for custom runners.

import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..');
export const DEFAULT_URL = pathToFileURL(path.join(REPO_ROOT, 'index.html')).href;
export const DEFAULT_OUT_DIR = path.join(REPO_ROOT, 'test-results');
export const EXTRA_CHECKS_FILE = path.join(REPO_ROOT, 'tests', 'ui', 'smoke.checks.mjs');

/** Feature check files: tests/<area>/smoke.checks.mjs for every area except tests/ui (the core file), sorted. */
export function discoverFeatureCheckFiles(root = REPO_ROOT) {
  const dir = path.join(root, 'tests');
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const f = path.join(dir, name, 'smoke.checks.mjs');
    if (name !== 'ui' && existsSync(f)) out.push(f);
  }
  return out;
}

/**
 * The first-run help hint covers part of the field: dismiss it the way a user does (its "Got it" button, which is
 * remembered in localStorage for the rest of the context). tests/ui/smoke.checks.mjs has the hint's own check.
 * (An init script that writes localStorage is NOT an option: on file:// it races the storage load on reload and
 * drops the keys the page wrote before.)
 */
export async function dismissFirstRunHint(page) {
  await page.waitForFunction(() => window.__GL_BOOT_OK !== undefined, null, { timeout: 10000 }).catch(() => {});
  await page.evaluate(() => {
    const b = document.querySelector('[data-gl="help-hint-dismiss"]');
    if (b) b.click();
  }).catch(() => {});
}

/** Devices exercised by the smoke test: `context` is passed to browser.newContext(). */
export const VIEWPORTS = Object.freeze([
  Object.freeze({ name: 'desktop', context: Object.freeze({ viewport: Object.freeze({ width: 1440, height: 900 }) }) }),
  Object.freeze({
    name: 'mobile',
    context: Object.freeze({
      viewport: Object.freeze({ width: 412, height: 915 }),
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 2.625,
    }),
  }),
]);

/** Checks run on every device after the page has loaded. */
export const DEFAULT_CHECKS = Object.freeze([
  Object.freeze({
    name: 'boot flag',
    run: async ({ page }) => {
      try {
        await page.waitForFunction(() => window.__GL_BOOT_OK === true, null, { timeout: 10000 });
      } catch {
        const value = await page.evaluate(() => String(window.__GL_BOOT_OK)).catch(() => 'unavailable');
        return `window.__GL_BOOT_OK is ${value} (expected true) — the app did not finish booting`;
      }
      return null;
    },
  }),
  Object.freeze({
    name: 'app root rendered',
    run: async ({ page }) => {
      const info = await page.evaluate(() => {
        const el = document.getElementById('app');
        return el ? { children: el.childNodes.length, text: (el.textContent || '').trim().length } : null;
      });
      if (!info) return '#app element is missing';
      if (info.children === 0 && info.text === 0) return '#app is empty after boot';
      return null;
    },
  }),
  Object.freeze({
    name: 'no horizontal overflow',
    run: async ({ page }) => {
      const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      return m.sw > m.cw + 1 ? `page overflows horizontally (scrollWidth ${m.sw} > clientWidth ${m.cw})` : null;
    },
  }),
]);

/**
 * Loads Playwright from the local project or the global npm root.
 * @returns {Promise<object|null>} the playwright module (with `.chromium`), or null when unavailable.
 */
export async function loadPlaywright() {
  const usable = (mod) => {
    const m = mod && mod.chromium ? mod : mod && mod.default && mod.default.chromium ? mod.default : null;
    return m;
  };
  try {
    const m = usable(await import('playwright'));
    if (m) return m;
  } catch { /* fall through to the global install */ }
  const roots = [];
  if (process.env.NODE_PATH) roots.push(...process.env.NODE_PATH.split(path.delimiter).filter(Boolean));
  roots.push(path.resolve(path.dirname(process.execPath), '..', 'lib', 'node_modules'));
  roots.push(path.resolve(path.dirname(process.execPath), 'node_modules'));
  try {
    roots.push(execFileSync('npm', ['root', '-g'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim());
  } catch { /* npm not available */ }
  for (const root of roots) {
    if (!root) continue;
    for (const name of ['playwright', 'playwright-core']) {
      try {
        const require = createRequire(path.join(root, 'noop.js'));
        const m = usable(require(path.join(root, name)));
        if (m) return m;
      } catch { /* try the next location */ }
    }
  }
  return null;
}

/** Accepts a URL or a file path; returns a URL string. */
export function toUrl(target) {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) return target;
  return pathToFileURL(path.resolve(target)).href;
}

/** True for requests that stay inside the page / local origin. */
export function isLocalRequest(requestUrl, pageUrl) {
  if (/^(data|blob|about|file):/i.test(requestUrl)) return true;
  try {
    return new URL(requestUrl).origin === new URL(pageUrl).origin && !/^file:/i.test(pageUrl);
  } catch {
    return false;
  }
}

/**
 * Subscribes to everything that counts as a runtime failure on `page`.
 * @returns {string[]} live array of failure descriptions (filled as events arrive)
 */
export function collectPageFailures(page, pageUrl) {
  const failures = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const loc = msg.location();
      failures.push(`console.error: ${msg.text()}${loc && loc.lineNumber ? ` (line ${loc.lineNumber})` : ''}`);
    }
  });
  page.on('pageerror', (err) => failures.push(`uncaught error: ${err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : err}`));
  page.on('requestfailed', (req) => failures.push(`request failed: ${req.url()} (${req.failure() ? req.failure().errorText : 'unknown'})`));
  page.on('request', (req) => {
    if (!isLocalRequest(req.url(), pageUrl)) failures.push(`external request (build must be self-contained): ${req.url()}`);
  });
  page.on('response', (res) => {
    if (res.status() >= 400) failures.push(`HTTP ${res.status()}: ${res.url()}`);
  });
  return failures;
}

/** Runs `checks` against a loaded page and returns the failures they report. */
export async function runChecks(checks, ctx) {
  const failures = [];
  for (const check of checks) {
    try {
      const out = await check.run(ctx);
      const list = Array.isArray(out) ? out : out ? [out] : [];
      for (const item of list) failures.push(`[${check.name}] ${item}`);
    } catch (err) {
      failures.push(`[${check.name}] threw: ${err && err.message ? err.message : err}`);
    }
  }
  return failures;
}

/**
 * Loads the page on one device, runs the checks and takes a screenshot.
 * @returns {Promise<{ name:string, ok:boolean, failures:string[], screenshot:string|null }>}
 */
export async function smokeDevice(browser, { url = DEFAULT_URL, device, checks = DEFAULT_CHECKS, outDir = DEFAULT_OUT_DIR, settleMs = 300, shotName = 'smoke' } = {}) {
  const context = await browser.newContext({ ...device.context });
  const page = await context.newPage();
  const failures = collectPageFailures(page, url);
  let screenshot = null;
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 30000 });
    await dismissFirstRunHint(page);
    failures.push(...await runChecks(checks, { page, context, device, url, outDir }));
    await page.waitForTimeout(settleMs); // let late console errors / rejected promises surface
    if (outDir) {
      await mkdir(outDir, { recursive: true });
      screenshot = path.join(outDir, `${shotName}-${device.name}.png`);
      await page.screenshot({ path: screenshot, fullPage: false });
    }
  } catch (err) {
    failures.push(`navigation failed: ${err && err.message ? err.message.split('\n')[0] : err}`);
  } finally {
    await context.close();
  }
  return { name: device.name, ok: failures.length === 0, failures: [...failures], screenshot };
}

/** Imports the optional project checks file; returns [] when it does not exist. */
export async function loadExtraChecks(file = EXTRA_CHECKS_FILE) {
  if (!existsSync(file)) return [];
  const mod = await import(pathToFileURL(file).href);
  if (!Array.isArray(mod.checks)) throw new TypeError(`${file} must export an array named 'checks'`);
  for (const c of mod.checks) {
    if (!c || typeof c.name !== 'string' || typeof c.run !== 'function') {
      throw new TypeError(`${file}: every check needs { name: string, run: async (ctx) => ... }`);
    }
  }
  return mod.checks;
}

/**
 * Full smoke run.
 * @returns {Promise<{ ok:boolean, skipped:boolean, reason?:string, results:object[] }>}
 */
export async function runSmoke({ url = DEFAULT_URL, viewports = VIEWPORTS, checks = DEFAULT_CHECKS, groups = [], outDir = DEFAULT_OUT_DIR, log = console.log } = {}) {
  if (/^file:/i.test(url) && !existsSync(fileURLToPath(url))) {
    return { ok: false, skipped: false, reason: `${fileURLToPath(url)} does not exist — run \`node scripts/build.mjs\` first`, results: [] };
  }
  const playwright = await loadPlaywright();
  if (!playwright) {
    return { ok: true, skipped: true, reason: 'Playwright is not installed (looked for a local and a global `playwright` package)', results: [] };
  }
  let browser;
  try {
    browser = await playwright.chromium.launch();
  } catch (err) {
    const msg = err && err.message ? err.message.split('\n')[0] : String(err);
    if (/Executable doesn't exist|playwright install/i.test(err && err.message ? err.message : '')) {
      return { ok: true, skipped: true, reason: `Chromium for Playwright is not installed (${msg})`, results: [] };
    }
    return { ok: false, skipped: false, reason: `could not launch Chromium: ${msg}`, results: [] };
  }
  const results = [];
  try {
    for (const device of viewports) {
      const r = await smokeDevice(browser, { url, device, checks, outDir });
      results.push(r);
      const size = `${device.context.viewport.width}x${device.context.viewport.height}`;
      log(`${r.ok ? 'PASS' : 'FAIL'}  ${device.name} ${size}${r.screenshot ? `  -> ${path.relative(REPO_ROOT, r.screenshot)}` : ''}`);
      for (const f of r.failures) log(`      - ${f}`);
      // feature groups: each on a fresh page + context
      for (const g of groups) {
        const t0 = Date.now();
        const gr = await smokeDevice(browser, { url, device, checks: g.checks, outDir, shotName: `smoke-${g.name}` });
        gr.name = `${device.name}:${g.name}`;
        results.push(gr);
        log(`${gr.ok ? 'PASS' : 'FAIL'}  ${device.name} ${size}  [${g.name}] ${g.checks.length} checks, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        for (const f of gr.failures) log(`      - ${f}`);
      }
    }
  } finally {
    await browser.close();
  }
  return { ok: results.every((r) => r.ok), skipped: false, results };
}

export function parseArgs(argv) {
  const opts = { url: DEFAULT_URL, outDir: DEFAULT_OUT_DIR, only: null, checkFiles: [], skipCore: false, skipFeatures: false };
  let file = null;
  let outGiven = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new TypeError(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--url') opts.url = toUrl(value());
    else if (a === '--file') { file = path.resolve(value()); opts.url = toUrl(file); }
    else if (a === '--out') { opts.outDir = path.resolve(value()); outGiven = true; }
    else if (a === '--checks') opts.checkFiles.push(path.resolve(value()));
    else if (a === '--skip-core') opts.skipCore = true;
    else if (a === '--skip-features') opts.skipFeatures = true;
    else if (a === '--only') opts.only = value();
    else throw new TypeError(`unknown argument '${a}'`);
  }
  if (file && !outGiven) opts.outDir = path.join(path.dirname(file), 'test-results');
  return opts;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const viewports = opts.only ? VIEWPORTS.filter((v) => v.name === opts.only) : VIEWPORTS;
  if (!viewports.length) throw new TypeError(`--only: unknown viewport '${opts.only}' (have: ${VIEWPORTS.map((v) => v.name).join(', ')})`);
  const checks = [...DEFAULT_CHECKS, ...(opts.skipCore ? [] : await loadExtraChecks())];
  for (const f of opts.checkFiles) if (!existsSync(f)) throw new TypeError(`--checks: ${f} does not exist`);
  const files = opts.checkFiles.length ? opts.checkFiles : opts.skipFeatures ? [] : discoverFeatureCheckFiles();
  const groups = [];
  for (const f of files) groups.push({ name: path.basename(path.dirname(f)), checks: [...DEFAULT_CHECKS.slice(0, 1), ...await loadExtraChecks(f)] });
  const total = checks.length + groups.reduce((n, g) => n + g.checks.length, 0);
  console.log(`smoke: ${opts.url}`);
  const out = await runSmoke({ url: opts.url, viewports, checks, groups, outDir: opts.outDir });
  if (out.skipped) {
    console.log(`smoke: SKIPPED — ${out.reason}`);
    return process.env.SMOKE_STRICT === '1' ? 1 : 0;
  }
  if (!out.ok) {
    console.error(`smoke: FAILED${out.reason ? ` — ${out.reason}` : ''}`);
    return 1;
  }
  console.log(`smoke: OK (${viewports.length} viewport${viewports.length === 1 ? '' : 's'}, ${total} checks each: ${checks.length} core + ${groups.length} feature file${groups.length === 1 ? '' : 's'})`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }).catch((err) => {
    console.error(`smoke: FAILED — ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
  });
}
