// Browser exercise of the Monte Carlo lab (not part of `node --test`; needs Playwright + a built page).
//
//   node scripts/build.mjs --out /tmp/gl-montecarlo/index.html
//   node tests/analysis-mc/browser.mjs --file /tmp/gl-montecarlo/index.html [--out /tmp/gl-montecarlo/shots] [--device desktop|mobile]
//
// Drives the real page from file:// at 1440x900 and at 412x915 (touch): runs and cancels a batch, checks the live
// statistics against a recount in the page, compares the worker path with the main-thread path, replays seeds,
// checks the stale flag, the heatmap overlay and the coverage matrix, then repeats the batch with Workers disabled
// (the file:// fallback). Screenshots go to --out: LOOK at them. Exit code 1 when a check fails.
// No check depends on the outcome of a particular seed.

import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { loadPlaywright, toUrl } from '../../scripts/smoke.mjs';

const args = process.argv.slice(2);
const arg = (name, fallback) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const file = arg('--file', '/tmp/gl-montecarlo/index.html');
const outDir = arg('--out', path.join(path.dirname(path.resolve(file)), 'shots'));
const only = arg('--device', 'both');
mkdirSync(outDir, { recursive: true });
const gl = (s) => `[data-gl="${s}"]`;
let failures = 0;

async function exercise(browser, dev, { noWorker = false } = {}) {
  const tag = noWorker ? `${dev}-noworker` : dev;
  const context = await browser.newContext(dev === 'desktop' ? { viewport: { width: 1440, height: 900 } } : { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });
  if (noWorker) await context.addInitScript(() => { window.Worker = undefined; });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  const check = (name, ok, detail) => {
    if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${tag}: ${name}${detail !== undefined ? ` ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
  };
  const shot = (name) => page.screenshot({ path: path.join(outDir, `${tag}-${name}.png`) });
  const tap = (s) => (dev === 'mobile' ? page.tap(gl(s)) : page.click(gl(s)));
  const openPanel = () => page.evaluate((d) => {
    const G = window.__GL;
    if (d === 'desktop') { G.dispatch(G.actions.setUi({ panels: { ...G.getState().ui.panels, bottom: true }, bottomSize: 'l' })); G.dispatch(G.actions.setActivePanel('bottom', 'montecarlo')); } else G.dispatch(G.actions.openSheet('analyze', 'full', 'montecarlo'));
  }, dev);
  const mc = (fn, a) => page.evaluate(fn, a);
  // Scroll the panel's own scroll container (never the page) so that the element is in view.
  const reveal = (sel) => page.evaluate((q) => {
    const el = document.querySelector(q);
    let host = el.parentElement;
    while (host && !(host.scrollHeight > host.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(host).overflowY))) host = host.parentElement;
    if (host) host.scrollTop += el.getBoundingClientRect().top - host.getBoundingClientRect().top - 60;
    let side = el.parentElement;
    while (side && !(side.scrollWidth > side.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(side).overflowX))) side = side.parentElement;
    if (side) side.scrollLeft += el.getBoundingClientRect().left - side.getBoundingClientRect().left - 130;
  }, sel);

  await page.goto(toUrl(file));
  await page.waitForFunction(() => window.__GL_BOOT_OK === true && !!window.__GL.montecarlo);
  check('feature registered without errors', await mc(() => window.__GL.features.includes('montecarlo') && !window.__GL.featureErrors.some((e) => e.feature === 'montecarlo')));
  await openPanel();
  await page.waitForSelector(gl('montecarlo-run'), { state: 'visible' });
  check('says "simulated estimate" before anything is run', /simulated estimate/i.test(await page.textContent(gl('montecarlo-estimate'))));
  await shot('0-empty');

  if (noWorker) {
    // file:// fallback: no Worker at all. The batch must still run, stay responsive (progress moves) and cancel.
    await tap('montecarlo-n-1000');
    await tap('montecarlo-run');
    await page.waitForFunction(() => window.__GL.montecarlo.state.batch.done >= 8);
    const a = await mc(() => window.__GL.montecarlo.state.batch.done);
    await page.waitForFunction((n) => window.__GL.montecarlo.state.batch.done > n + 3, a);
    check('main-thread fallback: progress advances while the page stays responsive', true, await page.textContent(gl('montecarlo-status')));
    check('main-thread fallback: status says where it runs', /main thread/.test(await page.textContent(gl('montecarlo-status'))));
    await shot('1-running');
    await tap('montecarlo-cancel');
    await page.waitForFunction(() => window.__GL.montecarlo.state.batch.status === 'cancelled', null, { timeout: 15000 });
    const c = await mc(() => { const b = window.__GL.montecarlo.state.batch; return { n: b.result.n, statsN: b.result.stats.n, mode: b.mode, idx: b.result.plays.every((r, k) => r.i === k) }; });
    check('main-thread fallback: cancel keeps exactly the finished plays (a prefix of the batch)', c.mode === 'main' && c.n === c.statsN && c.n < 1000 && c.idx, c);
    await tap('montecarlo-n-10');
    await tap('montecarlo-run');
    await page.waitForFunction(() => window.__GL.montecarlo.state.batch.status === 'done', null, { timeout: 60000 });
    check('main-thread fallback: a batch of 10 completes', (await mc(() => window.__GL.montecarlo.state.batch.result.n)) === 10);
    check('small-sample warning shown at N = 10', await page.isVisible(gl('montecarlo-warning')), await page.textContent(gl('montecarlo-warning')));
    await shot('2-batch-10');
    check('no console errors', errors.length === 0, errors);
    await context.close();
    return;
  }

  // ---- 1,000 plays: progress, live statistics, cancel ----------------------------------------------------------
  await tap('montecarlo-n-1000');
  await tap('montecarlo-run');
  await page.waitForFunction(() => { const b = window.__GL.montecarlo.state.batch; return b.done >= 60 && b.result && b.result.n > 0; });
  const live = await mc(() => { const b = window.__GL.montecarlo.state.batch; return { status: b.status, done: b.done, n: b.result.n, statsN: b.result.stats.n, mode: b.mode, workers: b.workers }; });
  check('live statistics while running, counted only from completed plays', live.status === 'running' && live.n > 0 && live.n <= live.done && live.n === live.statsN, live);
  const statusText = await page.textContent(gl('montecarlo-status'));
  check('status shows progress, plays/s and time left', /of 1,000 plays simulated/.test(statusText) && /plays\/s/.test(statusText) && /left/.test(statusText), statusText);
  check('Cancel is visible and Run is disabled while running', (await page.isVisible(gl('montecarlo-cancel'))) && (await page.isDisabled(gl('montecarlo-run'))));
  check('tiles show live numbers', /%/.test(await page.textContent(gl('montecarlo-stat-completionPct'))));
  await shot('1-running');
  await tap('montecarlo-cancel');
  await page.waitForFunction(() => window.__GL.montecarlo.state.batch.status === 'cancelled', null, { timeout: 15000 });
  const cancelled = await mc(() => { const b = window.__GL.montecarlo.state.batch; return { n: b.result.n, statsN: b.result.stats.n, cancelled: b.result.cancelled, requested: b.result.requested, unique: new Set(b.result.plays.map((r) => r.i)).size }; });
  check('cancel: partial result of exactly the finished plays', cancelled.cancelled && cancelled.n < 1000 && cancelled.n === cancelled.statsN && cancelled.unique === cancelled.n && cancelled.requested === 1000, cancelled);
  check('cancel: the status line says so', /Cancelled after/.test(await page.textContent(gl('montecarlo-status'))));
  check('Cancel hidden, Run enabled again', !(await page.isVisible(gl('montecarlo-cancel'))) && !(await page.isDisabled(gl('montecarlo-run'))));

  // ---- 100 plays to the end ------------------------------------------------------------------------------------
  await tap('montecarlo-n-100');
  await tap('montecarlo-run');
  await page.waitForFunction(() => window.__GL.montecarlo.state.batch.status === 'done', null, { timeout: 120000 });
  await page.waitForTimeout(250);
  const done = await mc(() => { const b = window.__GL.montecarlo.state.batch; return { n: b.result.n, mode: b.mode, workers: b.workers, small: b.small, comp: b.result.stats.completionPct, ypp: b.result.stats.yardsPerPlay, outcomes: b.result.stats.outcomes }; });
  check('100 plays simulated on background workers', done.n === 100 && done.mode === 'worker' && done.workers >= 1, { mode: done.mode, workers: done.workers, status: await page.textContent(gl('montecarlo-status')) });
  check('context line names the sample and says "simulated estimate"', /Simulated estimate from 100 plays/.test(await page.textContent(gl('montecarlo-context'))));
  check('completion tile shows the batch value with a 95% range', (await page.textContent(gl('montecarlo-stat-completionPct'))).includes(`${done.comp.toFixed(1)}%`) && /95% range/.test(await page.textContent(gl('montecarlo-stat-completionPct'))));
  check('yards/play tile shows the batch value', (await page.textContent(gl('montecarlo-stat-yardsPerPlay'))).includes(done.ypp.toFixed(1)));
  for (const k of ['yardsPerAttempt', 'intPct', 'sackPct', 'pressurePct', 'explosivePct', 'avgTimeToThrow', 'avgAirYards', 'avgYac']) check(`tile ${k} present`, await page.isVisible(gl(`montecarlo-stat-${k}`)));
  check('no small-sample warning at N = 100', !(await page.isVisible(gl('montecarlo-warning'))));
  const legendCount = await page.locator(`${gl('montecarlo-outcomes')} + ul li`).count();
  check('outcome distribution lists every outcome that happened', legendCount === Object.values(done.outcomes).filter((v) => v > 0).length, legendCount);
  check('target share table has rows', (await page.locator(`${gl('montecarlo-targets')} tbody tr`).count()) >= 2);
  check('target share table shows all seven columns', (await mc(() => Array.from(document.querySelectorAll('[data-gl="montecarlo-targets"] thead th')).filter((e) => e.offsetParent !== null).length)) === 7);
  await shot('2-batch');

  // worker path vs main-thread path, in this browser
  const agree = await mc(async () => {
    const G = window.__GL;
    const play = G.getState().play;
    const a = await G.montecarlo.startBatch(play, { n: 40, seedBase: 2024, spatial: true }).promise;
    const b = await G.montecarlo.startBatch(play, { n: 40, seedBase: 2024, spatial: true, useWorker: false }).promise;
    const again = await G.montecarlo.startBatch(play, { n: 40, seedBase: 2024, spatial: true }).promise;
    return { modes: [a.mode, b.mode], rows: JSON.stringify(a.plays) === JSON.stringify(b.plays), stats: JSON.stringify(a.stats) === JSON.stringify(b.stats), repeat: JSON.stringify(a.stats) === JSON.stringify(again.stats) && JSON.stringify(a.plays) === JSON.stringify(again.plays) };
  });
  check('worker and main-thread paths give identical rows and statistics', agree.modes[0] === 'worker' && agree.modes[1] === 'main' && agree.rows && agree.stats, agree);
  check('same play + first seed + N gives the identical batch again', agree.repeat);

  // ---- replay a play of the batch ------------------------------------------------------------------------------
  for (const kind of ['median', 'best', 'complete']) {
    await page.selectOption(gl('montecarlo-pick'), kind);
    await reveal(gl('montecarlo-replay'));
    await tap('montecarlo-replay');
    await page.waitForTimeout(150);
    const r = await mc((k) => {
      const G = window.__GL;
      const s = G.getState();
      const rows = G.montecarlo.state.batch.result.plays;
      const row = rows.find((x) => x.seed === s.sim.seed);
      return { mode: s.mode, found: !!row, same: !!row && row.outcome === s.sim.result.outcome && row.yards === s.sim.result.yards && row.ticks === s.sim.result.ticks, kind: k };
    }, kind);
    check(`"show me" ${kind}: the replay on the field is that exact play of the batch`, r.mode === 'replay' && r.found && r.same, r);
  }
  await reveal(gl('montecarlo-targets'));
  await page.waitForTimeout(250);
  await shot('3-batch-lower');

  // ---- results persist; stale flag ------------------------------------------------------------------------------
  check('not stale after replaying (the play itself did not change)', !(await page.isVisible(gl('montecarlo-stale'))));
  await mc(() => { const G = window.__GL; G.dispatch(G.actions.setDefense({ cushion: G.getState().play.defense.cushion === 4 ? 5 : 4 })); });
  await page.waitForTimeout(150);
  check('editing the play flags the batch as out of date, numbers stay on screen', (await page.isVisible(gl('montecarlo-stale'))) && (await page.isVisible(gl('montecarlo-stats'))), await page.textContent(gl('montecarlo-stale')));
  await mc(() => window.__GL.dispatch(window.__GL.actions.undo()));
  await page.waitForTimeout(150);
  check('undoing the edit clears the flag', !(await page.isVisible(gl('montecarlo-stale'))));
  // panel closed and re-opened: results are still there
  await mc((d) => { const G = window.__GL; if (d === 'desktop') G.dispatch(G.actions.setActivePanel('bottom', 'decision-log')); else G.dispatch(G.actions.closeSheet()); }, dev);
  await page.waitForTimeout(150);
  await openPanel();
  await page.waitForTimeout(250);
  check('results persist when the panel is closed and re-opened', (await page.isVisible(gl('montecarlo-stats'))) && /Simulated estimate from 100 plays/.test(await page.textContent(gl('montecarlo-context'))));

  // ---- heatmaps -------------------------------------------------------------------------------------------------
  await mc(() => window.__GL.dispatch(window.__GL.actions.setMode('design')));
  await tap('montecarlo-tab-heat');
  const pixels = () => mc(() => { const c = document.querySelector('[data-gl="field"]'); return c.toDataURL().length; });
  const before = await mc(() => { const c = document.querySelector('[data-gl="field"]'); return c.toDataURL(); });
  for (const layer of ['targets', 'catches', 'completion', 'interceptions', 'pressure', 'sacks', 'defenders']) {
    await page.selectOption(gl('montecarlo-heat-layer'), layer);
    await page.waitForTimeout(250);
    const info = await page.textContent(gl('montecarlo-heat-info'));
    const st = await mc(() => { const G = window.__GL; const l = G.montecarlo.heatLayer(); return { on: !!G.getState().overlays['montecarlo-heat'], n: l.n, sum: l.counts.reduce((a, b) => a + b, 0), plays: l.plays, errors: G.renderer.stats ? G.renderer.stats.overlayErrors : 0 }; });
    check(`heat layer ${layer}: overlay on, counts add up, labelled as an estimate`, st.on && st.n === st.sum && st.plays === 100 && /Simulated estimate/.test(info) && !st.errors, info);
    if (dev === 'mobile') await mc(() => window.__GL.dispatch(window.__GL.actions.closeSheet()));
    await page.waitForTimeout(250);
    if (layer === 'targets') check('the field canvas changed when the heatmap was switched on', (await mc(() => document.querySelector('[data-gl="field"]').toDataURL())) !== before, await pixels());
    await shot(`4-heat-${layer}`);
    if (dev === 'mobile') { await openPanel(); await page.waitForTimeout(150); }
  }
  await page.selectOption(gl('montecarlo-heat-layer'), 'targets');
  await page.waitForTimeout(200);
  const hotRows = page.locator(`${gl('montecarlo-heat-hot')} tbody tr`);
  check('busiest areas are listed', (await hotRows.count()) >= 1, await hotRows.first().textContent());
  if (dev === 'mobile') await hotRows.first().tap(); else await hotRows.first().click();
  await page.waitForTimeout(150);
  check('tapping an area rings that cell on the field', (await mc(() => window.__GL.montecarlo.state.settings.heatFocus)) >= 0);
  await tap('montecarlo-heat-cell-4');
  await page.waitForTimeout(150);
  check('cell size 4 yd rebuilds the grid', (await mc(() => window.__GL.montecarlo.heatLayer().grid.cell)) === 4);
  await shot('5-heat-panel');
  await tap('montecarlo-heat-toggle');
  await page.waitForTimeout(150);
  check('the switch turns the overlay off', !(await mc(() => window.__GL.getState().overlays['montecarlo-heat'])));
  check('the overlay has its own chip in the layers menu', await mc(() => window.__GL.listOverlays().some((o) => o.id === 'montecarlo-heat' && !o.hidden)));

  // ---- coverage matrix -----------------------------------------------------------------------------------------
  await tap('montecarlo-tab-matrix');
  await tap('montecarlo-matrix-n-10');
  await tap('montecarlo-matrix-run');
  await page.waitForFunction(() => window.__GL.montecarlo.state.matrix.status === 'done', null, { timeout: 240000 });
  await page.waitForTimeout(250);
  const m = await mc(() => { const r = window.__GL.montecarlo.state.matrix; const ids = Object.keys(r.result.byCoverage); return { ids, n: r.result.n, seedsSame: ids.every((id) => JSON.stringify(r.result.byCoverage[id].plays.map((p) => p.seed)) === JSON.stringify(r.result.byCoverage[ids[0]].plays.map((p) => p.seed))) }; });
  check('every coverage of the library was simulated with the same seeds', m.ids.length >= 10 && m.n === m.ids.length * 10 && m.seedsSame, { coverages: m.ids.length, plays: m.n });
  check('one table row per coverage', (await page.locator(`${gl('montecarlo-matrix')} tbody tr`).count()) === m.ids.length);
  check('every matrix row shows all six statistics under their headers', await mc(() => Array.from(document.querySelectorAll('[data-gl="montecarlo-matrix"] tbody tr')).every((tr) => Array.from(tr.children).filter((c) => c.offsetParent !== null).length === 7)));
  check('the page itself never scrolled', await mc(() => window.scrollY === 0 && document.documentElement.scrollTop === 0 && document.body.scrollTop === 0));
  check('best / worst calls are named', /Best call for the defense/.test(await page.textContent(gl('montecarlo-matrix-calls'))) && /Worst call for the defense/.test(await page.textContent(gl('montecarlo-matrix-calls'))));
  check('small-sample warning at 10 plays per coverage', await page.isVisible(gl('montecarlo-matrix-warning')));
  await reveal(gl('montecarlo-matrix-calls'));
  await page.waitForTimeout(200);
  await shot('6-matrix');
  const column = (key) => mc((k) => Array.from(document.querySelectorAll(`[data-gl="montecarlo-matrix"] tbody tr`)).map((tr) => parseFloat(tr.querySelector(`[data-gl$="-${k}"] .gl-montecarlo__cell-v`).textContent)), key);
  await tap('montecarlo-sort-completionPct');
  await page.waitForTimeout(150);
  const desc = await column('completionPct');
  check('sorting by a column: highest first', desc.every((v, i) => i === 0 || v <= desc[i - 1]), desc);
  await tap('montecarlo-sort-completionPct');
  await page.waitForTimeout(150);
  const asc = await column('completionPct');
  check('second tap flips the order', asc.every((v, i) => i === 0 || v >= asc[i - 1]), asc);
  // tap a cell: loads that coverage and replays one of its plays
  const target = m.ids.find((id) => id !== 'cover3') || m.ids[0];
  await reveal(gl(`montecarlo-cell-${target}-yardsPerPlay`));
  await tap(`montecarlo-cell-${target}-yardsPerPlay`);
  await page.waitForTimeout(250);
  const after = await mc((id) => {
    const G = window.__GL;
    const s = G.getState();
    const rows = G.montecarlo.state.matrix.result.byCoverage[id].plays;
    const row = rows.find((x) => x.seed === s.sim.seed);
    const sorted = rows.map((x) => x.yards).sort((a, b) => a - b);
    return { coverage: s.play.defense.coverageId, mode: s.mode, same: !!row && row.outcome === s.sim.result.outcome && row.yards === s.sim.result.yards, median: !!row && row.yards === sorted[(sorted.length - 1) >> 1] };
  }, target);
  check(`tapping a cell loads ${target} and replays its median-yards play exactly as simulated`, after.coverage === target && after.mode === 'replay' && after.same && after.median, after);
  check('loading a coverage from the matrix does not make the matrix stale', !(await page.isVisible(gl('montecarlo-matrix-stale'))));
  await shot('7-matrix-after-tap');
  // a chosen subset
  await mc(() => { const s = document.querySelector('[data-gl="montecarlo-cov-section"] .gl-section__head'); if (s.getAttribute('aria-expanded') !== 'true') s.click(); });
  await reveal(gl('montecarlo-cov-none'));
  await tap('montecarlo-cov-none');
  await tap('montecarlo-cov-cover1');
  await tap('montecarlo-cov-tampa2');
  await page.waitForTimeout(100);
  await shot('8-matrix-subset');
  await reveal(gl('montecarlo-matrix-run'));
  await tap('montecarlo-matrix-run');
  await page.waitForFunction(() => window.__GL.montecarlo.state.matrix.status === 'done', null, { timeout: 60000 });
  check('a chosen subset runs only those coverages', JSON.stringify(await mc(() => Object.keys(window.__GL.montecarlo.state.matrix.result.byCoverage))) === JSON.stringify(['cover1', 'tampa2']));
  await tap('montecarlo-tab-batch');
  await page.waitForTimeout(200);
  check('batch results flagged out of date after a different coverage was loaded', (await mc((id) => window.__GL.getState().play.defense.coverageId !== 'cover3' || id === 'cover3', target)) ? await page.isVisible(gl('montecarlo-stale')) : true);

  // ---- layout ---------------------------------------------------------------------------------------------------
  check('no horizontal page scroll', await mc(() => document.documentElement.scrollWidth <= window.innerWidth));
  if (dev === 'mobile') {
    const small = await mc(() => Array.from(document.querySelectorAll('[data-gl="montecarlo-panel"] button, [data-gl="montecarlo-panel"] select, [data-gl="montecarlo-panel"] input'))
      .filter((e) => e.offsetParent !== null).map((e) => ({ gl: e.dataset.gl || e.className, h: Math.round(e.getBoundingClientRect().height), w: Math.round(e.getBoundingClientRect().width) })).filter((r) => r.h < 40 || r.w < 40));
    check('touch targets are at least 40 px', small.length === 0, small);
    check('panel fits the 412 px sheet', await mc(() => document.querySelector('[data-gl="montecarlo-panel"]').getBoundingClientRect().width <= 412));
  }
  check('no console errors', errors.length === 0, errors);
  await context.close();
}

const playwright = await loadPlaywright();
if (!playwright) {
  console.error('Playwright is not available.');
  process.exit(2);
}
const browser = await playwright.chromium.launch();
try {
  for (const dev of ['desktop', 'mobile']) {
    if (only !== 'both' && only !== dev) continue;
    await exercise(browser, dev);
    await exercise(browser, dev, { noWorker: true });
  }
} finally {
  await browser.close();
}
console.log(failures === 0 ? '\nALL OK' : `\n${failures} CHECK(S) FAILED`);
console.log(`screenshots: ${outDir}`);
process.exit(failures === 0 ? 0 : 1);
