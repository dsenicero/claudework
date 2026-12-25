#!/usr/bin/env node
// Browser check of the shared Phase 3 helpers: node tests/ui/harness/run.mjs [--out <dir>]
// Bundles tests/ui/harness/helpersDemo.js (with the batch worker embedded) into <dir>/helpers.html, opens it from
// file:// in Chromium at desktop and phone size and verifies charts (render, hover, tap, keyboard, resize), storage,
// the download / open-file helpers and the worker + main-thread batch paths. Screenshots: <dir>/helpers-<device>.png.
import path from 'node:path';
import os from 'node:os';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { buildHtml, discoverFeatureStyles, DEFAULTS } from '../../../scripts/build.mjs';
import { loadPlaywright, VIEWPORTS, collectPageFailures } from '../../../scripts/smoke.mjs';

const argOut = process.argv.indexOf('--out');
const outDir = path.resolve(argOut > 0 ? process.argv[argOut + 1] : path.join(os.tmpdir(), 'gl-helpers'));
const file = path.join(outDir, 'helpers.html');
await mkdir(outDir, { recursive: true });
await buildHtml({
  entry: 'tests/ui/harness/helpersDemo.js', template: DEFAULTS.template, css: [DEFAULTS.css, ...await discoverFeatureStyles()],
  outFiles: [file], extraScripts: [{ id: 'gl-worker-batch', entry: 'src/ui/batch.worker.js' }],
});
const pw = await loadPlaywright();
if (!pw) { console.log('helpers harness: SKIPPED (Playwright is not installed)'); process.exit(0); }
const browser = await pw.chromium.launch();
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); };
const url = pathToFileURL(file).href;

for (const device of VIEWPORTS) {
  const context = await browser.newContext({ ...device.context, acceptDownloads: true });
  const page = await context.newPage();
  const failures = collectPageFailures(page, url);
  const tag = (m) => `[${device.name}] ${m}`;
  await page.goto(url);
  await page.waitForFunction(() => window.__DEMO_OK === true);
  await page.waitForTimeout(250);
  const touch = !!device.context.hasTouch;

  // 1. every chart painted something, at the device pixel ratio, without overflowing the page
  const info = await page.evaluate(() => [...document.querySelectorAll('canvas.gl-chart__canvas')].map((c) => {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let painted = 0;
    for (let i = 3; i < d.length; i += 4 * 7) if (d[i] > 0) painted++;
    const r = c.getBoundingClientRect();
    return { gl: c.dataset.gl, painted, ratio: c.width / r.width, w: r.width, h: r.height };
  }));
  check(info.length === 7, tag(`expected 7 charts, found ${info.length}`));
  const dpr = device.context.deviceScaleFactor || 1;
  for (const c of info) {
    if (c.gl === 'demo-empty') check(c.painted === 0, tag('empty chart should paint nothing'));
    else check(c.painted > 50, tag(`${c.gl} looks blank (${c.painted})`));
    check(Math.abs(c.ratio - dpr) < 0.05, tag(`${c.gl} backing store ratio ${c.ratio.toFixed(2)} != dpr ${dpr}`));
  }
  check(await page.evaluate(() => !document.querySelector('[data-gl="demo-empty"]').parentNode.querySelector('.gl-chart__empty').hidden), tag('empty text hidden'));
  check(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), tag('horizontal overflow'));

  // 2. tooltip: hover (mouse) or tap (touch) on the line chart, the bars and a heat cell
  const tipOf = (gl) => page.evaluate((g) => {
    const t = document.querySelector(`[data-gl="${g}"]`).parentNode.querySelector('.gl-chart__tip');
    return t.hidden ? null : t.textContent;
  }, gl);
  const point = async (gl, fx, fy) => {
    const box = await page.locator(`[data-gl="${gl}"]`).boundingBox();
    return { x: box.x + box.width * fx, y: box.y + box.height * fy };
  };
  const poke = async (gl, fx, fy) => {
    await page.locator(`[data-gl="${gl}"]`).scrollIntoViewIfNeeded();
    const p = await point(gl, fx, fy);
    if (touch) await page.touchscreen.tap(p.x, p.y); else await page.mouse.move(p.x, p.y);
    await page.waitForTimeout(80);
  };
  await poke('demo-line', 0.6, 0.5);
  let tip = await tipOf('demo-line');
  check(tip && /Time \(s\): \d/.test(tip) && /Z dig/.test(tip) && /H seam/.test(tip), tag(`line tooltip: ${tip}`));
  await poke('demo-bars', 0.6, 0.3);
  tip = await tipOf('demo-bars');
  check(tip && /X \(post\)/.test(tip) && /22%/.test(tip), tag(`bar tooltip: ${tip}`));
  check(touch ? (await tipOf('demo-line')) === null : true, tag('tapping another chart should close the first tooltip'));
  await poke('demo-heat', 0.95, 0.9);
  tip = await tipOf('demo-heat');
  check(tip && /Smash × Cover 0/.test(tip) && /41/.test(tip), tag(`heat tooltip: ${tip}`));
  // click / tap selects (a real callback): bar category and heat cell
  if (!touch) {
    const p = await point('demo-heat', 0.95, 0.9);
    await page.mouse.click(p.x, p.y);
    const q = await point('demo-bars', 0.6, 0.3);
    await page.mouse.click(q.x, q.y);
  } else {
    await poke('demo-bars', 0.6, 0.3);
  }
  const sel = await page.evaluate(() => ({ cell: window.__DEMO.selectedCell, bar: window.__DEMO.selectedBar }));
  check(sel.cell && sel.cell.rowLabel === 'Smash' && sel.cell.colLabel === 'Cover 0' && sel.cell.value === 41, tag(`heat onSelect: ${JSON.stringify(sel.cell)}`));
  check(sel.bar && sel.bar.category === 'X (post)', tag(`bar onSelect: ${JSON.stringify(sel.bar)}`));
  // keyboard
  await page.locator('[data-gl="demo-grouped"]').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(80);
  tip = await tipOf('demo-grouped');
  check(tip && /Cover 2/.test(tip) && /Play A/.test(tip) && /Play B/.test(tip), tag(`keyboard tooltip: ${tip}`));
  await page.keyboard.press('Escape');
  await poke('demo-line', 0.6, 0.5);
  await poke('demo-heat', 0.5, 0.6);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.locator('.gl-panel').evaluate((el) => { el.scrollTop = 0; });
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(outDir, `helpers-${device.name}.png`), fullPage: false });
  await page.locator('.gl-panel').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(outDir, `helpers-${device.name}-2.png`), fullPage: false });

  // 3. resize: the canvases follow their container
  if (!touch) {
    await page.setViewportSize({ width: 520, height: 800 });
    await page.waitForTimeout(250);
    const w = await page.evaluate(() => { const c = document.querySelector('[data-gl="demo-line"]'); return { css: c.getBoundingClientRect().width, px: c.width, parent: c.parentNode.clientWidth }; });
    check(Math.abs(w.css - w.parent) < 1 && Math.abs(w.px - Math.round(w.parent)) < 2, tag(`resize: ${JSON.stringify(w)}`));
    await page.setViewportSize(device.context.viewport);
  }

  // 4. storage (real localStorage under file://)
  const st = await page.evaluate(() => {
    const s = window.__DEMO.storage;
    const set = s.storageSet('demo/x', { a: [1, 2, 3] });
    const got = s.storageGet('demo/x', null);
    const raw = localStorage.getItem('gridiron-lab:demo/x');
    s.storageRemove('demo/x');
    return { info: s.storageInfo(), set, got, raw, after: s.storageGet('demo/x', 'gone') };
  });
  check(st.info.available && st.set.persisted && st.got.a.length === 3 && st.raw === '{"a":[1,2,3]}' && st.after === 'gone', tag(`storage: ${JSON.stringify(st)}`));

  // 5. download + open file
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('[data-gl="demo-download"]').click()]);
  check(download.suggestedFilename() === 'Demo-play-export.json', tag(`download name ${download.suggestedFilename()}`));
  const saved = path.join(outDir, `download-${device.name}.json`);
  await download.saveAs(saved);
  check(JSON.parse(await readFile(saved, 'utf8')).n === 3, tag('download content'));
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('[data-gl="demo-open"]').click()]);
  await chooser.setFiles(saved);
  await page.waitForFunction(() => window.__DEMO.opened !== undefined);
  const opened = await page.evaluate(() => window.__DEMO.opened);
  check(opened && opened.value && opened.value.hello === 'world', tag(`openJsonFile: ${JSON.stringify(opened)}`));
  const badFile = path.join(outDir, 'bad.json');
  await writeFile(badFile, '{oops');
  await page.evaluate(() => { window.__DEMO.opened = undefined; });
  const [chooser2] = await Promise.all([page.waitForEvent('filechooser'), page.locator('[data-gl="demo-open"]').click()]);
  await chooser2.setFiles(badFile);
  await page.waitForFunction(() => window.__DEMO.opened !== undefined);
  const bad = await page.evaluate(() => window.__DEMO.opened);
  check(bad && typeof bad.error === 'string' && /not valid JSON/.test(bad.error), tag(`bad JSON: ${JSON.stringify(bad)}`));

  // 6. batches: a real Web Worker from the Blob URL under file://, identical rows on the main thread, cancel
  const batch = await page.evaluate(async () => {
    const support = window.__DEMO.workerSupport();
    const t0 = performance.now();
    const viaWorker = await window.__DEMO.runBatch({ n: 60, seedBase: 77 });
    const t1 = performance.now();
    const onMain = await window.__DEMO.runBatch({ n: 60, seedBase: 77, useWorker: false });
    const t2 = performance.now();
    const cancelled = await window.__DEMO.runBatch({ n: 400, seedBase: 77, cancelAt: 40 });
    return {
      support, workerMode: viaWorker.mode, mainMode: onMain.mode, n: viaWorker.n, progress: viaWorker.progress,
      same: JSON.stringify(viaWorker.plays) === JSON.stringify(onMain.plays) && JSON.stringify(viaWorker.stats) === JSON.stringify(onMain.stats),
      cancelled: { mode: cancelled.mode, n: cancelled.n, flag: cancelled.cancelled, requested: cancelled.requested },
      workerMs: Math.round(t1 - t0), mainMs: Math.round(t2 - t1),
    };
  });
  console.log(tag(`batch ${JSON.stringify(batch)}`));
  check(batch.support.ok, tag(`worker support: ${batch.support.reason}`));
  check(batch.workerMode === 'worker' && batch.mainMode === 'main' && batch.n === 60 && batch.progress >= 2, tag('batch modes'));
  check(batch.same, tag('worker and main-thread batches differ'));
  check(batch.cancelled.flag === true && batch.cancelled.n >= 40 && batch.cancelled.n < 400, tag(`cancel: ${JSON.stringify(batch.cancelled)}`));

  await page.waitForTimeout(200);
  for (const f of failures) problems.push(tag(f));
  await context.close();
}
await browser.close();
if (problems.length) {
  console.error(`helpers harness: FAILED\n  - ${problems.join('\n  - ')}`);
  process.exit(1);
}
console.log(`helpers harness: OK (${outDir})`);
