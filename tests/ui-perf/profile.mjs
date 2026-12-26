#!/usr/bin/env node
// GRIDIRON LAB - canvas performance profile (not part of `npm test`; numbers go in notes/phase4-perf.md).
//
//   node scripts/build.mjs --out /tmp/gl-perf/index.html
//   node tests/ui-perf/profile.mjs /tmp/gl-perf/index.html [--only phone|desktop] [--seconds 4] [--json]
//
// What it measures, per device profile (desktop 1440x900; phone 412x915 @2.625 with the CPU throttled 4x through
// CDP Emulation.setCPUThrottlingRate):
//   * live playback with EVERY overlay on: requestAnimationFrame intervals (-> fps), looped replay
//   * the same with the default overlays
//   * JavaScript time of one renderer frame (renderer.stats.lastMs) for both overlay sets
//   * where the main thread spends the playback (CDP Profiler: script vs native "(program)" = raster/compositing)
//   * main-thread THREAD time per frame from a trace (BeginMainFrame and its parts). "commit" is where software
//     canvas rasterisation lands. Thread time is not stretched by other processes competing for the cores, so this
//     is the number to compare between builds on a busy machine; fps is wall-clock and suffers from any load.
// Headless Chromium rasterises in software, so the fps here is a floor for comparison between builds, not a
// prediction for a phone GPU.

import path from 'node:path';
import { loadPlaywright, toUrl } from '../../scripts/smoke.mjs';

export const PROFILES = Object.freeze({
  desktop: { name: 'desktop 1440x900', context: { viewport: { width: 1440, height: 900 } }, throttle: 1 },
  phone: {
    name: 'phone 412x915 @2.625, CPU 4x slower',
    context: { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, hasTouch: true, isMobile: true },
    throttle: 4,
  },
});

const stat = (a) => {
  if (!a.length) return { n: 0, mean: 0, p50: 0, p95: 0, max: 0 };
  const s = a.slice().sort((x, y) => x - y);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
  return { n: a.length, mean: a.reduce((x, y) => x + y, 0) / a.length, p50: q(0.5), p95: q(0.95), max: s[s.length - 1] };
};

/** Runs inside the page: play the replay in a loop for `ms` and collect rAF intervals + renderer frame times. */
function playbackProbe(ms) {
  const g = window.__GL;
  const a = g.actions;
  g.dispatch(a.setReplayTick(0));
  if (!g.getState().replay.loop && a.setLoop) g.dispatch(a.setLoop(true));
  g.dispatch(a.togglePlay(true));
  const f0 = g.renderer.stats.frames;
  return new Promise((resolve) => {
    const gaps = [];
    const js = [];
    let prev = performance.now();
    const t0 = prev;
    const step = (now) => {
      gaps.push(now - prev);
      js.push(g.renderer.stats.lastMs);
      prev = now;
      if (now - t0 < ms) requestAnimationFrame(step);
      else {
        const playing = g.getState().replay.playing;
        g.dispatch(a.togglePlay(false));
        resolve({ gaps: gaps.slice(3), js: js.slice(3), frames: g.renderer.stats.frames - f0, seconds: (now - t0) / 1000, stillPlaying: playing });
      }
    };
    requestAnimationFrame(step);
  });
}

export async function profileOne(browser, url, profile, opts = {}) {
  const seconds = opts.seconds || 4;
  const context = await browser.newContext(profile.context);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  if (profile.throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.throttle });
  await page.goto(url);
  await page.waitForFunction(() => window.__GL_BOOT_OK === true);
  await page.evaluate(() => { const b = document.querySelector('[data-gl="help-hint-dismiss"]'); if (b) b.click(); });
  const setup = await page.evaluate(() => {
    const g = window.__GL;
    g.dispatch(g.actions.runSim({ seed: 12345, autoplay: false }));
    const s = g.getState();
    const c = g.renderer.canvas;
    return { mode: s.mode, frames: s.sim.recording ? s.sim.recording.frames.length : 0, loop: s.replay.loop, canvas: [c.width, c.height], overlays: g.listOverlays().length };
  });
  const base = await page.evaluate(playbackProbe, seconds * 1000);
  const overlayCount = await page.evaluate(() => {
    const g = window.__GL;
    let n = 0;
    for (const o of g.listOverlays()) { if (!o.hidden) { g.dispatch(g.actions.toggleOverlay(o.id, true)); n++; } }
    return n;
  });
  await page.evaluate(playbackProbe, 600); // warm-up with everything on
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.start');
  const all = await page.evaluate(playbackProbe, seconds * 1000);
  const { profile: cpu } = await cdp.send('Profiler.stop');
  // Self time per category from the sampling profile.
  const byId = new Map(cpu.nodes.map((n) => [n.id, n]));
  const self = new Map();
  const dts = cpu.timeDeltas || [];
  for (let i = 0; i < cpu.samples.length; i++) {
    const n = byId.get(cpu.samples[i]);
    const fn = n.callFrame.functionName || '(anonymous)';
    const key = fn === '(program)' || fn === '(idle)' || fn === '(garbage collector)' ? fn : 'script';
    self.set(key, (self.get(key) || 0) + (dts[i] || 0) / 1000);
    if (key === 'script') self.set(`fn:${fn}`, (self.get(`fn:${fn}`) || 0) + (dts[i] || 0) / 1000);
  }
  const top = [...self].filter(([k]) => k.startsWith('fn:')).sort((x, y) => y[1] - x[1]).slice(0, 12).map(([k, v]) => `${k.slice(3)} ${v.toFixed(0)}ms`);
  const stats = await page.evaluate(() => ({ ...window.__GL.renderer.stats }));
  // Thread time per main frame, default overlays and all overlays.
  const traced = {};
  for (const mode of ['default', 'all']) {
    await page.evaluate((m) => { const g = window.__GL; for (const o of g.listOverlays()) if (!o.hidden) g.dispatch(g.actions.toggleOverlay(o.id, m === 'all' ? true : o.defaultOn)); }, mode);
    await page.evaluate(playbackProbe, 500);
    await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'cc', 'blink'] });
    await page.evaluate(playbackProbe, Math.min(seconds, 3) * 1000);
    const events = JSON.parse((await browser.stopTracing()).toString()).traceEvents || [];
    const acc = {};
    let n = 0;
    for (const e of events) {
      if (e.ph !== 'X') continue;
      acc[e.name] = (acc[e.name] || 0) + (e.tdur || 0) / 1000;
      if (e.name === 'ProxyMain::BeginMainFrame') n++;
    }
    const per = (k) => (n ? (acc[k] || 0) / n : 0);
    traced[mode] = {
      frames: n, total: per('ProxyMain::BeginMainFrame'), commit: per('Commit'), raf: per('FireAnimationFrame'),
      styleLayout: per('LocalFrameView::UpdateStyleAndLayout'), paint: per('Paint'),
    };
  }
  await context.close();
  const fps = (r) => (r.gaps.length ? 1000 / stat(r.gaps).mean : 0);
  return {
    profile: profile.name, setup, overlayCount,
    defaultOverlays: { fps: fps(base), gap: stat(base.gaps), js: stat(base.js), drawn: base.frames, seconds: base.seconds },
    allOverlays: { fps: fps(all), gap: stat(all.gaps), js: stat(all.js), drawn: all.frames, seconds: all.seconds },
    cpu: { script: self.get('script') || 0, program: self.get('(program)') || 0, idle: self.get('(idle)') || 0, gc: self.get('(garbage collector)') || 0, top },
    rendererStats: stats, traced,
  };
}

export async function runProfile(file, opts = {}) {
  const playwright = await loadPlaywright();
  if (!playwright) return { skipped: 'Playwright is not installed' };
  const browser = await playwright.chromium.launch();
  try {
    const out = [];
    for (const key of Object.keys(PROFILES)) {
      if (opts.only && opts.only !== key) continue;
      out.push(await profileOne(browser, toUrl(file), PROFILES[key], opts));
    }
    return { results: out };
  } finally {
    await browser.close();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  const val = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  if (!file) { console.error('usage: node tests/ui-perf/profile.mjs <built index.html> [--only phone|desktop] [--seconds n] [--json]'); process.exit(2); }
  const fileArg = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && (args[i - 1] === '--only' || args[i - 1] === '--seconds')))[0];
  runProfile(fileArg, { only: val('--only'), seconds: Number(val('--seconds')) || 4 }).then((r) => {
    if (r.skipped) { console.log(`skipped: ${r.skipped}`); return; }
    if (args.includes('--json')) { console.log(JSON.stringify(r.results, null, 1)); return; }
    const f = (s) => `mean ${s.mean.toFixed(2)} p50 ${s.p50.toFixed(2)} p95 ${s.p95.toFixed(2)} max ${s.max.toFixed(1)} ms`;
    for (const x of r.results) {
      console.log(`\n== ${x.profile}   canvas ${x.setup.canvas.join('x')}, recording ${x.setup.frames} frames`);
      console.log(`  playback, default overlays : ${x.defaultOverlays.fps.toFixed(1)} fps   rAF gap ${f(x.defaultOverlays.gap)}   frame JS ${f(x.defaultOverlays.js)}`);
      console.log(`  playback, all ${x.overlayCount} overlays  : ${x.allOverlays.fps.toFixed(1)} fps   rAF gap ${f(x.allOverlays.gap)}   frame JS ${f(x.allOverlays.js)}`);
      console.log(`  main thread during all-overlay playback: script ${x.cpu.script.toFixed(0)} ms, native (program) ${x.cpu.program.toFixed(0)} ms, gc ${x.cpu.gc.toFixed(0)} ms, idle ${x.cpu.idle.toFixed(0)} ms`);
      console.log(`  top script self time: ${x.cpu.top.join(', ')}`);
      for (const m of ['default', 'all']) {
        const t = x.traced[m];
        console.log(`  main-thread time per frame, ${m} overlays: ${t.total.toFixed(1)} ms  (canvas raster/commit ${t.commit.toFixed(1)}, rAF callbacks ${t.raf.toFixed(1)}, style+layout ${t.styleLayout.toFixed(1)}, paint ${t.paint.toFixed(1)})  -> room for ${(1000 / Math.max(t.total, 0.001)).toFixed(0)} fps`);
      }
      console.log(`  renderer: quality ${x.rendererStats.quality === undefined ? 'n/a (fixed)' : `${x.rendererStats.quality} of full at the end, ${x.rendererStats.qualityChanges} switches`}, field repaints ${x.rendererStats.staticDraws}, scene rebuilds ${x.rendererStats.sceneDraws === undefined ? 'n/a' : x.rendererStats.sceneDraws}, frames ${x.rendererStats.frames}`);
    }
  }).catch((e) => { console.error(e); process.exit(1); });
}
