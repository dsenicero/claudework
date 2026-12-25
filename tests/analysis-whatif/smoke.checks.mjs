// What-If lab - browser checks. Run with:
//   node scripts/build.mjs --out /tmp/gl-whatif/index.html
//   node scripts/smoke.mjs --file /tmp/gl-whatif/index.html --skip-core --checks tests/analysis-whatif/smoke.checks.mjs
// Desktop 1440x900 (mouse) and mobile 412x915 (touch). Screenshots: <outDir>/whatif-<device>-<step>.png.
// No check depends on the outcome of a particular seed.

import path from 'node:path';
import { mkdir } from 'node:fs/promises';

const isMobile = (device) => device.name === 'mobile';
const sel = (id) => `[data-gl="${id}"]`;

async function press(page, device, id) {
  const loc = page.locator(sel(id)).first();
  await loc.scrollIntoViewIfNeeded();
  if (isMobile(device)) await loc.tap();
  else await loc.click();
  await page.waitForTimeout(80);
}

async function shot(page, device, outDir, name) {
  if (!outDir) return;
  await mkdir(outDir, { recursive: true });
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(outDir, `whatif-${device.name}-${name}.png`) });
}

async function openPanel(page, device, size) {
  await page.evaluate(([mobile, sz]) => {
    const g = window.__GL;
    if (mobile) g.dispatch(g.actions.openSheet('analyze', sz, 'whatif'));
    else {
      g.dispatch(g.actions.setActivePanel('bottom', 'whatif'));
      g.dispatch(g.actions.setUi({ bottomSize: 'l' }));
    }
  }, [isMobile(device), size || 'full']);
  await page.waitForSelector(sel('whatif-panel'), { state: 'visible' });
}

/** Share of canvas pixels that are not the first pixel's colour (0 = blank). */
const inked = (page, id) => page.evaluate((s) => {
  const c = document.querySelector(s);
  if (!c || !c.width) return -1;
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4 * 97) if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2] || d[i + 3] !== d[3]) n++;
  return n / (d.length / (4 * 97));
}, sel(id));

export const checks = [
  {
    name: 'whatif: registered, panel mounts, empty state explains itself',
    run: async ({ page, device, outDir }) => {
      const reg = await page.evaluate(() => ({ on: window.__GL.features.includes('whatif'), errors: window.__GL.featureErrors.filter((e) => e.feature === 'whatif') }));
      if (!reg.on || reg.errors.length) return `feature not registered: ${JSON.stringify(reg)}`;
      await openPanel(page, device);
      const status = await page.locator(sel('whatif-status')).innerText();
      if (!/No play A yet/.test(status)) return `unexpected empty status: ${status}`;
      for (const id of ['whatif-run-pair', 'whatif-batch-run', 'whatif-swap', 'whatif-clear']) {
        if (!(await page.locator(sel(id)).isDisabled())) return `${id} should be disabled without a play A`;
      }
      await shot(page, device, outDir, '1-empty');
      return null;
    },
  },
  {
    name: 'whatif: snapshot A, edit B, plain-English diff',
    run: async ({ page, device, outDir }) => {
      await press(page, device, 'whatif-snapshot');
      await page.evaluate(() => {
        const g = window.__GL;
        g.dispatch(g.actions.setCoverage('tampa2'));
        g.dispatch(g.actions.updatePlay((d) => { d.offense.players.find((p) => p.id === 'Z').attrs.spd = 70; }));
      });
      await page.waitForTimeout(120);
      const text = await page.locator(sel('whatif-diff')).innerText();
      if (!/Coverage Cover 3 \u2192 Tampa 2/.test(text)) return `coverage change missing from the diff: ${text}`;
      if (!/Z speed \d+ \u2192 70/.test(text)) return `attribute change missing from the diff: ${text}`;
      if (!/knock-on change/.test(text)) return 'the defense\'s own re-alignment is not summarised';
      await shot(page, device, outDir, '2-diff');
      return null;
    },
  },
  {
    name: 'whatif: same-seed run, timeline diff, ghost overlay and side-by-side pane share the transport',
    run: async ({ page, device, outDir }) => {
      await press(page, device, 'whatif-run-pair');
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.togglePlay(false)));
      const sync = await page.evaluate(() => {
        const s = window.__GL.getState();
        return { has: !!s.compare, same: s.compare && s.compare.seed === s.sim.seed, isA: s.compare && s.compare.play === s.whatif.a.play, mode: s.mode };
      });
      if (!sync.has || !sync.same || !sync.isA || sync.mode !== 'replay') return `A and B are not paired on one seed: ${JSON.stringify(sync)}`;
      const tl = await page.locator(sel('whatif-timeline')).innerText();
      if (!/Before the snap|First divergence|identical/.test(tl)) return `timeline diff missing: ${tl}`;
      if (!/ONE seed/.test(await page.locator(sel('whatif-single')).innerText())) return 'single-seed caveat missing';

      // ghost: a real overlay toggle
      await press(page, device, 'whatif-ghost');
      if (!(await page.evaluate(() => window.__GL.getState().overlays['whatif-ghost'] === true))) return 'ghost toggle did not switch the overlay on';
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.setReplayTick(120)));
      if (isMobile(device)) await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.openSheet('analyze', 'half', 'whatif')));
      await shot(page, device, outDir, '3-ghost');
      const errs = await page.evaluate(() => window.__GL.renderer.stats.overlayErrors);
      if (errs > 0) return `an overlay threw while drawing (${errs})`;

      // side by side
      if (isMobile(device)) await openPanel(page, device, 'full');
      await press(page, device, 'whatif-split');
      if (isMobile(device)) await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.closeSheet()));
      await page.waitForTimeout(500);
      const split = await page.evaluate(() => {
        const g = window.__GL;
        const pane = window.__GL_WHATIF.split;
        const r = pane.renderer();
        if (!r) return null;
        const a = document.querySelector('[data-gl="whatif-pane-canvas"]').getBoundingClientRect();
        const b = g.renderer.canvas.getBoundingClientRect();
        const mc = g.renderer.camera;
        const pc = r.camera;
        return {
          aRight: a.right, bLeft: b.left, aw: a.width, bw: b.width, ah: a.height, bh: b.height,
          cam: mc.cx === pc.cx && mc.cy === pc.cy && mc.zoom === pc.zoom && mc.rotation === pc.rotation,
          tickA: r.view.tick, tickB: g.renderer.view.tick, recA: r.view.recording === g.getState().compare.recording, recB: g.renderer.view.recording === g.getState().sim.recording,
        };
      });
      if (!split) return 'the side-by-side pane did not open';
      if (Math.abs(split.aw - split.bw) > 3 || Math.abs(split.ah - split.bh) > 1 || split.aRight > split.bLeft + 3) return `panes are not two equal halves: ${JSON.stringify(split)}`;
      if (!split.cam) return 'the A pane camera does not mirror the main camera';
      if (!split.recA || !split.recB) return 'the panes do not show A\'s and B\'s recordings';
      if (Math.abs(split.tickA - split.tickB) > 1e-6) return `cursors are not in step: ${split.tickA} vs ${split.tickB}`;
      if ((await inked(page, 'whatif-pane-canvas')) < 0.05) return 'the A pane canvas is blank';
      await shot(page, device, outDir, '4-split');
      // one transport drives both
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.setReplayTick(60)));
      await page.waitForTimeout(200);
      const moved = await page.evaluate(() => [window.__GL_WHATIF.split.renderer().view.tick, window.__GL.renderer.view.tick]);
      if (moved[0] !== 60 || moved[1] !== 60) return `scrubbing did not move both panes: ${moved}`;
      // zoom on the main field is mirrored
      await page.evaluate(() => window.__GL.renderer.zoomBy(1.4));
      await page.waitForTimeout(250);
      if (!(await page.evaluate(() => window.__GL.renderer.camera.zoom === window.__GL_WHATIF.split.renderer().camera.zoom))) return 'zoom is not mirrored in the A pane';
      await page.evaluate(() => window.__GL.renderer.fit('play', 0));
      // jump to the first divergence (when there is one)
      if (isMobile(device)) await openPanel(page, device, 'full');
      const first = await page.evaluate(() => /\d/.test(document.querySelector('[data-gl="whatif-jump"]').textContent));
      if (first) {
        await press(page, device, 'whatif-jump');
        const st = await page.evaluate(() => ({ tick: window.__GL.getState().replay.tick, playing: window.__GL.getState().replay.playing }));
        if (st.playing || !(st.tick >= 0)) return `jump did not park the replay: ${JSON.stringify(st)}`;
      }
      await press(page, device, 'whatif-split');
      if (await page.evaluate(() => window.__GL_WHATIF.split.isOpen())) return 'the pane did not close';
      const back = await page.evaluate(() => { const b = window.__GL.renderer.canvas.getBoundingClientRect(); const s = document.querySelector('[data-gl="stage"]').getBoundingClientRect(); return Math.abs(b.width - s.width) < 2; });
      if (!back) return 'the main field did not get its full width back';
      await press(page, device, 'whatif-ghost');
      return null;
    },
  },
  {
    name: 'whatif: paired batch gives a verdict with an interval',
    run: async ({ page, device, outDir }) => {
      await openPanel(page, device, 'full');
      await page.selectOption(sel('whatif-batch-n'), '50');
      await press(page, device, 'whatif-batch-run');
      await page.waitForFunction(() => { const b = window.__GL.getState().whatif.batch; return b && b.status !== 'running'; }, null, { timeout: 180000 });
      const b = await page.evaluate(() => { const x = window.__GL.getState().whatif.batch; return { status: x.status, n: x.report && x.report.n, mode: x.mode, error: x.error }; });
      if (b.status !== 'done' || b.n !== 50) return `batch did not finish: ${JSON.stringify(b)}`;
      const verdict = await page.locator(sel('whatif-verdict')).innerText();
      if (!/50 (paired )?seeds/.test(verdict)) return `verdict does not state the sample: ${verdict}`;
      if (!/not NFL statistics/.test(verdict)) return 'the simulated-estimate caveat is missing';
      const rows = await page.locator('.gl-whatif__table').first().locator('tbody tr').count();
      if (rows !== 8) return `expected 8 metric rows, got ${rows}`;
      await page.locator(sel('whatif-verdict')).scrollIntoViewIfNeeded();
      await shot(page, device, outDir, '5-batch');
      return null;
    },
  },
  {
    name: 'whatif: one-variable experiment charts the measure with error bars and can apply a value',
    run: async ({ page, device, outDir }) => {
      await page.selectOption(sel('whatif-sweep-var'), 'def.safetyDepth');
      await page.selectOption(sel('whatif-sweep-n'), '20');
      await page.waitForTimeout(200);
      const plan = await page.locator(sel('whatif-sweep-values')).innerText();
      if (!/Will try 5 values/.test(plan)) return `plan text: ${plan}`;
      await press(page, device, 'whatif-sweep-run');
      await page.waitForFunction(() => { const r = window.__GL.getState().whatif.sweepRun; return r && r.status !== 'running'; }, null, { timeout: 240000 });
      const run = await page.evaluate(() => { const r = window.__GL.getState().whatif.sweepRun; return { status: r.status, runs: r.runs.length, rows: r.runs.map((x) => x.rows.length), error: r.error }; });
      if (run.status !== 'done' || run.runs !== 5 || run.rows.some((n) => n !== 20)) return `experiment did not finish: ${JSON.stringify(run)}`;
      await page.locator(sel('whatif-sweep-chart')).scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      if ((await inked(page, 'whatif-sweep-chart')) <= 0) return 'the experiment chart is blank';
      await shot(page, device, outDir, '6-sweep');
      const before = await page.evaluate(() => window.__GL.getState().play.defense.safetyDepth);
      await press(page, device, 'whatif-sweep-apply-0');
      const after = await page.evaluate(() => window.__GL.getState().play.defense.safetyDepth);
      if (after === before) return 'applying a swept value did not change play B';
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.undo()));
      // coverage is a choice variable: chips instead of a range
      await page.selectOption(sel('whatif-sweep-var'), 'def.coverageId');
      await page.waitForTimeout(200); // panels repaint once per animation frame
      if (!(await page.locator(sel('whatif-sweep-coverages')).isVisible())) return 'coverage chips are not shown for the coverage variable';
      if (await page.locator(sel('whatif-sweep-from')).isVisible()) return 'the numeric range is still shown for a choice variable';
      await page.locator(sel('whatif-sweep-table')).scrollIntoViewIfNeeded();
      await shot(page, device, outDir, '7-sweep-table');
      return null;
    },
  },
  {
    name: 'whatif: touch targets and no sideways scrolling',
    run: async ({ page, device }) => {
      const out = await page.evaluate(() => ({
        wide: document.documentElement.scrollWidth > window.innerWidth + 1,
        small: Array.from(document.querySelectorAll('[data-gl^="whatif-"]')).filter((e) => /^(BUTTON|SELECT|INPUT|SUMMARY)$/.test(e.tagName) && e.offsetParent !== null && e.getBoundingClientRect().height < 39.5).map((e) => `${e.dataset.gl}:${Math.round(e.getBoundingClientRect().height)}`),
        dup: (() => { const seen = {}; const d = []; document.querySelectorAll('[data-gl^="whatif-"]').forEach((e) => { if (seen[e.dataset.gl]) d.push(e.dataset.gl); seen[e.dataset.gl] = 1; }); return d; })(),
      }));
      if (out.wide) return 'the page scrolls sideways';
      if (isMobile(device) && out.small.length) return `touch targets under 40px: ${out.small.join(', ')}`;
      if (out.dup.length) return `duplicate data-gl values: ${out.dup.join(', ')}`;
      await page.evaluate(() => { window.__GL_WHATIF.lab.clearA(); window.__GL.dispatch(window.__GL.actions.closeSheet()); });
      return null;
    },
  },
];
