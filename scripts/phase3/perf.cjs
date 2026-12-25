const { chromium } = require('playwright');
const fs = require('fs');
const file = process.argv[2];
const CASES = [
  { name: 'desktop 1440x900', ctx: { viewport: { width: 1440, height: 900 } }, throttle: 1 },
  { name: 'mobile 412x915 @2.625x, 4x CPU throttle', ctx: { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2.625 }, throttle: 4 },
];
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
(async () => {
  console.log('bundle', (fs.statSync(file).size / 1e6).toFixed(2), 'MB');
  const browser = await chromium.launch();
  for (const c of CASES) {
    const context = await browser.newContext(c.ctx);
    await context.addInitScript(() => { const f = () => { if (window.__GL_BOOT_OK === true) window.__BOOT_AT = performance.now(); else requestAnimationFrame(f); }; requestAnimationFrame(f); });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    if (c.throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: c.throttle });
    const boots = [];
    for (let i = 0; i < 3; i++) {
      await page.goto('file://' + file);
      await page.waitForFunction(() => window.__GL_BOOT_OK === true);
      boots.push(await page.evaluate(() => { const fp = performance.getEntriesByName('first-contentful-paint')[0]; return { fcp: window.__BOOT_AT, dcl: performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd }; }));
    }
    await page.evaluate(() => { const b = document.querySelector('[data-gl="help-hint-dismiss"]'); if (b) b.click(); });
    const r = await page.evaluate(async () => {
      const g = window.__GL; const a = g.actions;
      const simMs = []; for (let i = 0; i < 5; i++) { g.dispatch(a.runSim({ seed: 100 + i, autoplay: false })); simMs.push(g.getState().sim.ms); }
      g.dispatch(a.runSim({ seed: 12345, autoplay: false }));
      const last = g.getState().sim.recording.frames.length - 1;
      const run = () => { const out = []; for (let t = 0; t <= last; t += 2) { g.dispatch(a.setReplayTick(t)); const t0 = performance.now(); g.renderer.renderNow(); out.push(performance.now() - t0); } return out; };
      run();
      const base = run();
      for (const o of g.listOverlays()) g.dispatch(a.toggleOverlay(o.id, true));
      run();
      const all = run();
      // real playback: rAF frame intervals for 3 s with everything on
      g.dispatch(a.setReplayTick(0)); g.dispatch(a.togglePlay(true));
      const gaps = await new Promise((res) => { const out = []; let prev = performance.now(); const t0 = prev; const f = (now) => { out.push(now - prev); prev = now; if (now - t0 < 3000) requestAnimationFrame(f); else res(out); }; requestAnimationFrame(f); });
      g.dispatch(a.togglePlay(false));
      // edit latency: a slider-style play edit with the panels mounted
      g.dispatch(a.setMode('design'));
      const edit = []; for (let i = 0; i < 20; i++) { const t0 = performance.now(); g.dispatch(a.updatePlay((d) => { d.offense.players.find((p) => p.id === 'Z').attrs.spd = 60 + i; }, { coalesce: 'perf' })); edit.push(performance.now() - t0); }
      g.dispatch(a.endGesture());
      return { simMs, base, all, gaps, edit, overlays: g.listOverlays().length, oe: g.renderer.stats.overlayErrors };
    });
    const st = (a) => `mean ${(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2)} ms, p95 ${q(a, 0.95).toFixed(2)} ms, max ${Math.max(...a).toFixed(2)} ms`;
    console.log(`\n== ${c.name}`);
    console.log('  time to first render (navigation start -> first frame after boot, 3 loads):', boots.map((b) => Math.round(b.fcp)).join(' / '), 'ms; DOMContentLoaded end:', boots.map((b) => Math.round(b.dcl)).join(' / '), 'ms');
    console.log('  one simulation (store runSim):', r.simMs.map((x) => x.toFixed(0)).join(' / '), 'ms');
    console.log('  replay frame, default overlays:', st(r.base));
    console.log(`  replay frame, all ${r.overlays} overlays on:`, st(r.all), `(overlay errors ${r.oe})`);
    console.log('  live playback rAF interval, all overlays:', st(r.gaps.slice(2)), `=> ${(1000 / (r.gaps.slice(2).reduce((x, y) => x + y, 0) / (r.gaps.length - 2))).toFixed(0)} fps`);
    console.log('  play edit dispatch (slider step):', st(r.edit));
    // Monte Carlo
    await page.evaluate((m) => { const g = window.__GL; if (m) g.dispatch(g.actions.openSheet('analyze', 'full', 'montecarlo')); else { g.dispatch(g.actions.setActivePanel('bottom', 'montecarlo')); } }, !!c.ctx.isMobile);
    await page.waitForSelector('[data-gl="montecarlo-run"]', { state: 'visible' });
    await page.evaluate(() => document.querySelector('[data-gl="montecarlo-n-1000"]').click());
    const t0 = Date.now();
    await page.evaluate(() => document.querySelector('[data-gl="montecarlo-run"]').click());
    await page.waitForFunction(() => window.__GL.montecarlo.state.batch.status === 'done', null, { timeout: 600000 });
    const secs = (Date.now() - t0) / 1000;
    const b = await page.evaluate(() => { const x = window.__GL.montecarlo.state.batch; return { mode: x.mode, workers: x.workers, n: x.result.n }; });
    console.log(`  Monte Carlo 1,000 plays: ${secs.toFixed(1)} s = ${(b.n / secs).toFixed(0)} plays/s (${b.mode}, ${b.workers} workers)`);
    await context.close();
  }
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
