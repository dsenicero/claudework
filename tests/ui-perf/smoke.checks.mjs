// GRIDIRON LAB - robustness and canvas-performance checks of the single-file build (Phase 4).
//
// Picked up automatically by `node scripts/smoke.mjs` as the group "ui-perf" (one fresh page + context per viewport):
//   node scripts/build.mjs --out /tmp/gl-perf/index.html
//   node scripts/smoke.mjs --file /tmp/gl-perf/index.html --skip-core --checks tests/ui-perf/smoke.checks.mjs
//
// Every check that needs a special environment (request interception, blocked storage, blocked workers, a
// Content-Security-Policy) opens its OWN page with page-scoped init scripts / routes, so nothing leaks into the
// shared page or into other check files.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, STRICT_CSP } from '../../scripts/serve.mjs';

const BOOT_MS = 30000;
const BATCH_MS = 240000;

/** Opens a fresh page in the same context. prepare(page) runs before navigation. Returns { page, problems, close }. */
async function openPage(context, url, prepare) {
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console.error: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`uncaught: ${e && e.message ? e.message : e}`));
  if (prepare) await prepare(page);
  await page.goto(url, { waitUntil: 'load', timeout: BOOT_MS });
  const booted = await page.waitForFunction(() => window.__GL_BOOT_OK !== undefined, null, { timeout: BOOT_MS }).then(() => page.evaluate(() => window.__GL_BOOT_OK === true)).catch(() => false);
  if (!booted) problems.push(`the app did not boot: ${await page.evaluate(() => String(window.__GL_BOOT_ERROR || window.__GL_BOOT_OK)).catch(() => 'unknown')}`);
  await page.evaluate(() => { const b = document.querySelector('[data-gl="help-hint-dismiss"]'); if (b) b.click(); }).catch(() => {});
  return { page, problems, booted, close: () => page.close().catch(() => {}) };
}

/** Runs a Monte Carlo batch of `n` plays through the lab panel (the path a user takes) and returns its outcome. */
async function runBatch(page, device, n) {
  await page.evaluate((mobile) => {
    const g = window.__GL;
    if (mobile) g.dispatch(g.actions.openSheet('analyze', 'full', 'montecarlo'));
    else g.dispatch(g.actions.setActivePanel('bottom', 'montecarlo'));
  }, !!device.context.isMobile);
  await page.waitForSelector(`[data-gl="montecarlo-n-${n}"]`, { state: 'attached', timeout: 10000 });
  await page.evaluate((k) => { document.querySelector(`[data-gl="montecarlo-n-${k}"]`).click(); }, n);
  await page.evaluate(() => { document.querySelector('[data-gl="montecarlo-run"]').click(); });
  await page.waitForFunction(() => { const b = window.__GL.montecarlo.state.batch; return b.status === 'done' || b.status === 'error'; }, null, { timeout: BATCH_MS });
  return page.evaluate(() => {
    const b = window.__GL.montecarlo.state.batch;
    return { status: b.status, mode: b.mode, workers: b.workers, n: b.result ? b.result.n : 0, stats: b.result ? JSON.stringify(b.result.stats) : '', error: b.error || '' };
  });
}

const simulate = (page, seed) => page.evaluate((s) => {
  const g = window.__GL;
  g.dispatch(g.actions.runSim({ seed: s, autoplay: false }));
  const st = g.getState();
  return { error: st.sim.error || null, frames: st.sim.recording ? st.sim.recording.frames.length : 0, result: JSON.stringify(st.sim.result || null) };
}, seed);

const frames = (page, n) => page.evaluate((k) => new Promise((res) => { let i = 0; const f = () => { if (++i >= k) res(); else requestAnimationFrame(f); }; requestAnimationFrame(f); }), n);

let rotated = null;     // measurements of the rotated layout (set by the rotation check, read by the next one)
let workerStats = null; // statistics of the 100-play worker batch, compared with the blocked-worker run below

export const checks = [
  {
    name: 'robust: the page makes NO network request (every request is intercepted), also while simulating and running a worker batch',
    run: async ({ context, device, url }) => {
      const seen = [];
      const o = await openPage(context, url, async (page) => {
        await page.route('**/*', (route) => {
          const u = route.request().url();
          seen.push(u);
          // Only the document itself may be loaded; anything else is refused (and reported below).
          if (u === url) route.continue();
          else route.abort();
        });
        page.on('request', (r) => { if (!seen.includes(r.url())) seen.push(r.url()); });
      });
      const bad = [...o.problems];
      try {
        if (!o.booted) return bad;
        const sim = await simulate(o.page, 4242);
        if (sim.error || sim.frames < 10) bad.push(`simulation failed: ${sim.error || `${sim.frames} frames`}`);
        const batch = await runBatch(o.page, device, 100);
        if (batch.status !== 'done' || batch.n !== 100) bad.push(`batch ended ${batch.status} with ${batch.n} plays ${batch.error}`);
        if (/^file:/.test(url) && batch.mode !== 'worker') bad.push(`the batch ran in mode '${batch.mode}', expected the shared-bundle workers to start from file://`);
        workerStats = batch.mode === 'worker' ? batch.stats : null;
        await o.page.waitForTimeout(300);
        // Blob URLs (the worker) and data: URLs (the favicon) never leave the page; nothing else may appear.
        const outside = seen.filter((u) => u !== url && !/^(blob|data|about):/i.test(u));
        if (outside.length) bad.push(`requests besides the document: ${[...new Set(outside)].slice(0, 5).join(', ')}`);
        if (!seen.includes(url)) bad.push('the interception did not see the document request (the check is not measuring anything)');
        const net = await o.page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((u) => !/^(blob|data):/i.test(u)));
        if (net.length) bad.push(`resource timing lists fetched resources: ${net.slice(0, 5).join(', ')}`);
      } finally {
        await o.close();
      }
      return bad;
    },
  },
  {
    name: 'robust: with Workers blocked the same batch runs on the main thread and gives identical statistics',
    run: async ({ context, device, url }) => {
      const variants = [
        ['no Worker constructor', () => { try { Object.defineProperty(window, 'Worker', { value: undefined, configurable: true, writable: true }); } catch (e) { window.Worker = undefined; } }],
        ['Worker constructor throws', () => { window.Worker = function BlockedWorker() { throw new DOMException('Workers are blocked', 'SecurityError'); }; }],
      ];
      const bad = [];
      for (const [label, init] of variants) {
        const o = await openPage(context, url, (page) => page.addInitScript(init));
        try {
          bad.push(...o.problems.map((p) => `${label}: ${p}`));
          if (!o.booted) continue;
          const batch = await runBatch(o.page, device, 100);
          if (batch.status !== 'done' || batch.n !== 100) bad.push(`${label}: batch ended ${batch.status} with ${batch.n} plays ${batch.error}`);
          if (batch.mode !== 'main') bad.push(`${label}: mode is '${batch.mode}', expected 'main'`);
          if (workerStats && batch.stats !== workerStats) bad.push(`${label}: main-thread statistics differ from the worker run of the same batch`);
        } finally {
          await o.close();
        }
        if (device.context.isMobile) break; // one variant is enough on the slow profile
      }
      return bad;
    },
  },
  {
    name: 'robust: with localStorage blocked (access throws) the app boots, simulates and says nothing on the console',
    run: async ({ context, url }) => {
      const bad = [];
      for (const [label, init] of [
        ['getter throws', () => { Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('The operation is insecure.', 'SecurityError'); } }); }],
        ['every method throws', () => {
          const deny = () => { throw new DOMException('QuotaExceededError', 'QuotaExceededError'); };
          Object.defineProperty(window, 'localStorage', { configurable: true, value: { getItem: deny, setItem: deny, removeItem: deny, key: deny, clear: deny, get length() { return deny(); } } });
        }],
      ]) {
        const o = await openPage(context, url, (page) => page.addInitScript(init));
        try {
          bad.push(...o.problems.map((p) => `${label}: ${p}`));
          if (!o.booted) continue;
          const sim = await simulate(o.page, 77);
          if (sim.error || sim.frames < 10) bad.push(`${label}: simulation failed: ${sim.error || `${sim.frames} frames`}`);
          // An edit that features persist (overlay toggle, selection) must not throw either.
          await o.page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.toggleOverlay('velocity', true)); g.dispatch(g.actions.select('Z')); g.dispatch(g.actions.setMode('design')); });
          await frames(o.page, 3);
          bad.push(...o.problems.filter((p) => !bad.includes(`${label}: ${p}`)).map((p) => `${label}: ${p}`));
        } finally {
          await o.close();
        }
      }
      return [...new Set(bad)];
    },
  },
  {
    name: 'robust: served under the strict Content-Security-Policy (no network, no eval, blob workers only) everything still works',
    run: async ({ context, device, url }) => {
      if (!/^file:/.test(url)) return null; // needs the file on disk to serve it
      const file = fileURLToPath(url);
      const srv = await startServer({ root: path.dirname(file), port: 0, host: '127.0.0.1', csp: true });
      const bad = [];
      try {
        const pageUrl = `${srv.url}${path.basename(file)}`;
        const violations = [];
        const o = await openPage(context, pageUrl, async (page) => {
          await page.addInitScript(() => {
            window.__cspViolations = [];
            document.addEventListener('securitypolicyviolation', (e) => window.__cspViolations.push(`${e.violatedDirective} ${e.blockedURI}`));
          });
          page.on('response', (r) => { if (r.url() === pageUrl && r.headers()['content-security-policy'] !== STRICT_CSP) violations.push('the document was not served with the strict policy'); });
        });
        try {
          bad.push(...o.problems, ...violations);
          if (o.booted) {
            const sim = await simulate(o.page, 99);
            if (sim.error || sim.frames < 10) bad.push(`simulation failed: ${sim.error || `${sim.frames} frames`}`);
            const batch = await runBatch(o.page, device, 100);
            if (batch.status !== 'done' || batch.n !== 100) bad.push(`batch ended ${batch.status} with ${batch.n} plays ${batch.error}`);
            if (batch.mode !== 'worker') bad.push(`under the policy the batch ran in mode '${batch.mode}' (worker-src blob: should allow the workers)`);
            const v = await o.page.evaluate(() => window.__cspViolations);
            if (v.length) bad.push(`policy violations: ${[...new Set(v)].slice(0, 5).join(' | ')}`);
            bad.push(...o.problems.filter((p) => !bad.includes(p)));
          }
        } finally {
          await o.close();
        }
      } finally {
        await srv.close();
      }
      return [...new Set(bad)];
    },
  },
  {
    name: 'robust: viewport meta suits Android (device width, no zoom, safe-area cover) and text inputs are >= 16 px on a phone',
    run: async ({ page, device }) => {
      const bad = [];
      const info = await page.evaluate(() => {
        const m = document.querySelector('meta[name="viewport"]');
        const small = [];
        const smallSelects = [];
        for (const el of document.querySelectorAll('input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=color]), select, textarea')) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          const px = parseFloat(getComputedStyle(el).fontSize);
          if (px < 16) (el.tagName === 'SELECT' ? smallSelects : small).push(`${el.dataset.gl || el.className || el.tagName} ${px}px`);
        }
        const root = getComputedStyle(document.documentElement);
        return {
          viewport: m ? m.getAttribute('content') : null, count: document.querySelectorAll('meta[name="viewport"]').length, small, smallSelects,
          safeB: root.getPropertyValue('--gl-safe-b'), vw: window.innerWidth, docW: document.documentElement.clientWidth, scale: window.visualViewport ? window.visualViewport.scale : 1,
        };
      });
      if (info.count !== 1) bad.push(`${info.count} viewport meta tags`);
      const v = info.viewport || '';
      for (const need of ['width=device-width', 'initial-scale=1', 'viewport-fit=cover']) if (!v.replace(/\s/g, '').includes(need)) bad.push(`viewport meta lacks ${need}: "${v}"`);
      if (info.scale !== 1) bad.push(`the visual viewport is zoomed (${info.scale})`);
      if (info.docW !== info.vw) bad.push(`layout width ${info.docW} differs from the window width ${info.vw}`);
      if (!/env\(\s*safe-area-inset-bottom/.test(info.safeB) && info.safeB.trim() !== '0px') bad.push(`--gl-safe-b is "${info.safeB}" (expected env(safe-area-inset-bottom, 0px))`);
      // Android Chrome does not zoom on focus, but a font below 16 px makes iOS Safari and some Android WebViews zoom
      // in (user-scalable=no is ignored there), so controls that bring up the keyboard must be >= 16 px on a phone.
      // A <select> opens the native picker instead (no zoom on Android): reported, not failed.
      if (device.context.isMobile && info.small.length) bad.push(`text inputs below 16 px on a phone (zoom on focus): ${info.small.slice(0, 6).join(', ')}`);
      if (device.context.isMobile && info.smallSelects.length) console.log(`      note (${device.name}): ${info.smallSelects.length} <select> below 16 px (iOS Safari would zoom on focus; Android does not): ${info.smallSelects.slice(0, 4).join(', ')}`);
      return bad;
    },
  },
  {
    name: 'robust: rotating the device (portrait <-> landscape) re-lays-out the field without losing the play, the replay position or the selection',
    run: async ({ page, device }) => {
      const bad = [];
      rotated = null;
      const size = page.viewportSize();
      const snap = () => page.evaluate(() => {
        const g = window.__GL;
        const s = g.getState();
        const c = g.renderer.canvas;
        const r = c.getBoundingClientRect();
        g.renderer.renderNow();
        const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        const seen = new Set();
        for (let i = 0; i < px.length; i += 4 * 997) seen.add((px[i] << 16) | (px[i + 1] << 8) | px[i + 2]);
        return {
          play: JSON.stringify(s.play), mode: s.mode, tick: s.replay.tick, sel: s.selection.playerId, frames: s.sim.recording ? s.sim.recording.frames.length : 0,
          orientation: g.renderer.orientation, cw: c.width, ch: c.height, cssW: Math.round(r.width), cssH: Math.round(r.height), ratio: g.renderer.pixelRatio,
          colours: seen.size, markers: g.renderer.stats.markers, layout: s.ui.layout, vw: window.innerWidth, vh: window.innerHeight, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      await page.evaluate(() => {
        const g = window.__GL;
        g.dispatch(g.actions.runSim({ seed: 2024, autoplay: false }));
        g.dispatch(g.actions.setReplayTick(90));
        g.dispatch(g.actions.select('Z'));
      });
      await frames(page, 3);
      const a = await snap();
      try {
        await page.setViewportSize({ width: size.height, height: size.width });
        await page.evaluate(() => { window.dispatchEvent(new Event('orientationchange')); });
        await frames(page, 6);
        await page.waitForTimeout(250);
        const b = await snap();
        for (const k of ['play', 'mode', 'tick', 'sel', 'frames']) if (a[k] !== b[k]) bad.push(`${k} changed when the device was rotated`);
        if (Math.abs(b.cw - b.cssW * b.ratio) > 2 || Math.abs(b.ch - b.cssH * b.ratio) > 2) bad.push(`after rotating, the backing store ${b.cw}x${b.ch} does not match the element ${b.cssW}x${b.cssH} x ${b.ratio}`);
        if (b.cssW === a.cssW && b.cssH === a.cssH) bad.push('the canvas kept its size after the rotation');
        if (b.cssH >= 120 && (b.colours < 8 || b.markers < 11)) bad.push(`after rotating the field looks empty (${b.colours} colours, ${b.markers} markers)`);
        if (b.overflow > 1) bad.push(`after rotating the page overflows sideways by ${b.overflow}px`);
        rotated = b;
        if (device.context.isMobile && a.orientation === b.orientation) bad.push(`the field orientation stayed '${b.orientation}' (auto should follow portrait / landscape on a phone)`);
        await page.setViewportSize(size);
        await page.evaluate(() => { window.dispatchEvent(new Event('orientationchange')); });
        await frames(page, 6);
        await page.waitForTimeout(250);
        const c = await snap();
        for (const k of ['play', 'mode', 'tick', 'sel', 'frames', 'orientation', 'cssW', 'cssH', 'cw', 'ch', 'layout']) if (a[k] !== c[k]) bad.push(`${k} is not restored after rotating back (${String(a[k]).slice(0, 40)} -> ${String(c[k]).slice(0, 40)})`);
      } finally {
        await page.setViewportSize(size);
      }
      return bad;
    },
  },
  {
    // Reported by the check above. This one is about the LAYOUT (src/ui/layout.js + styles.css), not the renderer.
    name: 'robust: after rotating, the field is still usable (at least 120 CSS px tall and wide)',
    run: async () => {
      if (!rotated) return 'the rotation check did not get far enough to measure the rotated layout';
      const b = rotated;
      if (b.cssW < 120 || b.cssH < 120) {
        return `rotated to ${b.vw}x${b.vh} the layout is '${b.layout}' and the field canvas is ${b.cssW}x${b.cssH} CSS px: the field cannot be seen `
          + '(the desktop layout is chosen by width alone - MOBILE_QUERY in src/ui/layout.js - and its panels fill a short viewport)';
      }
      return null;
    },
  },
  {
    name: 'canvas: a hidden page draws nothing (pending frame cancelled) and one frame is drawn when it is shown again',
    run: async ({ page }) => {
      const bad = [];
      const setHidden = (h) => page.evaluate((hidden) => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
        document.dispatchEvent(new Event('visibilitychange'));
      }, h);
      await page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.runSim({ seed: 2024, autoplay: false })); g.dispatch(g.actions.setReplayTick(10)); });
      await frames(page, 3);
      try {
        await setHidden(true);
        const before = await page.evaluate(() => window.__GL.renderer.stats.frames);
        await page.evaluate(() => { const g = window.__GL; for (let t = 20; t < 60; t += 5) g.dispatch(g.actions.setReplayTick(t)); g.renderer.requestRender(); });
        await frames(page, 5);
        const during = await page.evaluate(() => ({ frames: window.__GL.renderer.stats.frames, hidden: window.__GL.renderer.hidden }));
        if (!during.hidden) bad.push('the renderer does not know the page is hidden');
        if (during.frames !== before) bad.push(`${during.frames - before} frames were drawn while the page was hidden`);
        await setHidden(false);
        await frames(page, 4);
        const after = await page.evaluate(() => ({ frames: window.__GL.renderer.stats.frames, tick: window.__GL.renderer.view.tick }));
        if (after.frames === during.frames) bad.push('nothing was drawn when the page became visible again');
        if (after.tick !== 55) bad.push(`the frame drawn after the page was shown again is at tick ${after.tick}, expected the latest (55)`);
      } finally {
        await page.evaluate(() => { delete document.hidden; delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); });
      }
      // The replay clock must not fast-forward through the time the page was away (frame time is capped).
      const jump = await page.evaluate(() => new Promise((res) => {
        const g = window.__GL;
        g.dispatch(g.actions.setReplayTick(0));
        g.dispatch(g.actions.togglePlay(true));
        setTimeout(() => {
          const t0 = g.getState().replay.tick;
          const until = performance.now() + 700;
          while (performance.now() < until) { /* a blocked main thread stands in for a suspended page */ }
          requestAnimationFrame(() => requestAnimationFrame(() => {
            const t1 = g.getState().replay.tick;
            g.dispatch(g.actions.togglePlay(false));
            res(t1 - t0);
          }));
        }, 200);
      }));
      if (jump > 20) bad.push(`after 0.7 s away the replay jumped ${jump.toFixed(1)} ticks (more than the 0.1 s per frame cap allows)`);
      return bad;
    },
  },
  {
    name: 'canvas: playback re-uses the cached field and scene layers, and the picture is back at full resolution when it stops',
    run: async ({ page, device }) => {
      const bad = [];
      const follow = await page.evaluate(() => {
        const g = window.__GL;
        const was = g.getState().ui.follow;
        g.dispatch(g.actions.runSim({ seed: 12345, autoplay: false }));
        g.dispatch(g.actions.setUi({ follow: 'none' })); // a resting camera: the field layer must not be repainted
        g.renderer.fit('play', 0);
        g.dispatch(g.actions.setReplayTick(0));
        return was;
      });
      await frames(page, 4);
      const run = (floor) => page.evaluate((f) => new Promise((res) => {
        const g = window.__GL;
        g.renderer.setQualityFloor(f);
        g.renderer.renderNow();
        const s0 = { ...g.renderer.stats };
        g.dispatch(g.actions.setReplayTick(0));
        g.dispatch(g.actions.togglePlay(true));
        const gaps = [];
        let prev = performance.now();
        const t0 = prev;
        let low = g.renderer.pixelRatio;
        const step = (now) => {
          gaps.push(now - prev);
          prev = now;
          low = Math.min(low, g.renderer.pixelRatio);
          if (now - t0 < 1800 && g.getState().replay.playing) requestAnimationFrame(step);
          else {
            g.dispatch(g.actions.togglePlay(false));
            const s1 = { ...g.renderer.stats };
            setTimeout(() => {
              const c = g.renderer.canvas;
              const r = c.getBoundingClientRect();
              res({
                frames: s1.frames - s0.frames, staticDraws: s1.staticDraws - s0.staticDraws, sceneDraws: s1.sceneDraws - s0.sceneDraws,
                changes: s1.qualityChanges - s0.qualityChanges, low, ratioAfter: g.renderer.pixelRatio, full: Math.min(2, window.devicePixelRatio || 1),
                cw: c.width, cssW: r.width, fps: 1000 / (gaps.slice(2).reduce((x, y) => x + y, 0) / Math.max(1, gaps.length - 2)), errors: s1.overlayErrors,
              });
            }, 500);
          }
        };
        requestAnimationFrame(step);
      }), floor);
      const pinned = await run(0);
      if (pinned.frames < 5) bad.push(`only ${pinned.frames} frames were drawn in 1.8 s of playback`);
      // Camera at rest (follow off): the field is never repainted; the scene layer only when an assignment changes
      // and for the quality switches (none here: the floor is pinned at full resolution).
      if (pinned.staticDraws !== 0) bad.push(`the field layer was repainted ${pinned.staticDraws} times during playback with a resting camera`);
      if (pinned.sceneDraws > 6) bad.push(`the scene layer (zones, routes) was rebuilt ${pinned.sceneDraws} times in ${pinned.frames} frames`);
      if (pinned.changes !== 0 || pinned.low !== pinned.full) bad.push(`setQualityFloor(0) did not pin the resolution (${pinned.changes} changes, lowest ratio ${pinned.low})`);
      const free = await run(3);
      if (free.low < 1) bad.push(`the governor went below one device pixel per CSS pixel (${free.low})`);
      if (free.ratioAfter !== free.full) bad.push(`0.5 s after playback stopped the pixel ratio is ${free.ratioAfter}, not the full ${free.full}`);
      if (Math.abs(free.cw - Math.round(free.cssW * free.full)) > 2) bad.push(`after playback the backing store is ${free.cw}px for ${free.cssW} CSS px x ${free.full}`);
      if (free.errors) bad.push(`${free.errors} overlay errors`);
      await page.evaluate((f) => { const g = window.__GL; g.dispatch(g.actions.setUi({ follow: f })); g.renderer.setQualityFloor(3); }, follow);
      console.log(`      canvas (${device.name}): playback ${pinned.fps.toFixed(0)} fps pinned at ${pinned.full}x, ${free.fps.toFixed(0)} fps with the governor (lowest ${free.low}x, ${free.changes} switches); field repaints ${pinned.staticDraws}, scene rebuilds ${pinned.sceneDraws} in ${pinned.frames} frames`);
      return bad;
    },
  },
];
