// Browser checks for the film-study overlays and the overlay menu.
//   node scripts/build.mjs --out /tmp/gl-overlays/index.html
//   node scripts/smoke.mjs --file /tmp/gl-overlays/index.html --skip-core --checks tests/ui-overlays/smoke.checks.mjs
// Nothing here depends on the outcome of a particular seed.

import path from 'node:path';

const CATALOGUE = ['routes', 'zones', 'man', 'trails', 'velocity', 'separation', 'leverage', 'conflict', 'qb-vision', 'lanes', 'windows', 'catch-point', 'pressure', 'blocking', 'pursuit'];
const OWN = ['separation', 'leverage', 'conflict', 'qb-vision', 'lanes', 'windows', 'catch-point', 'pressure', 'blocking', 'pursuit'];

async function press(page, device, selector) {
  const loc = page.locator(selector).first();
  if (device && device.name === 'mobile') await loc.tap();
  else await loc.click();
}

export const checks = [
  {
    name: 'overlays: feature registered, every overlay present, none broken',
    run: async ({ page }) => {
      const r = await page.evaluate(() => ({
        features: window.__GL.features, errors: window.__GL.featureErrors,
        ids: window.__GL.listOverlays().map((o) => o.id),
      }));
      const problems = [];
      if (!r.features.includes('overlays')) problems.push(`feature not registered: ${JSON.stringify(r.errors)}`);
      for (const id of OWN) if (!r.ids.includes(id)) problems.push(`overlay ${id} missing`);
      return problems.length ? problems : null;
    },
  },
  {
    name: 'overlays: menu presets switch real toggles and light up; legend lists what is on',
    run: async ({ page, device }) => {
      const problems = [];
      await press(page, device, '[data-gl="layers"]');
      await page.waitForSelector('[data-gl="overlays-preset-qb"]', { state: 'visible', timeout: 5000 });
      await press(page, device, '[data-gl="overlays-preset-qb"]');
      let s = await page.evaluate(() => ({
        ov: window.__GL.getState().overlays,
        active: Array.from(document.querySelectorAll('[data-gl="overlay-chips"] [data-gl^="overlays-preset-"].is-active')).map((b) => b.dataset.gl),
        pressed: Array.from(document.querySelectorAll('[data-gl="overlay-chips"] [data-gl^="overlays-toggle-"][aria-pressed="true"]')).map((b) => b.dataset.overlay),
      }));
      for (const id of ['qb-vision', 'lanes', 'windows', 'catch-point']) if (s.ov[id] !== true) problems.push(`QB study did not switch ${id} on`);
      if (s.ov.zones !== false) problems.push('QB study did not switch zones off');
      if (s.active.join() !== 'overlays-preset-qb') problems.push(`active preset chips: ${s.active.join()}`);
      // Other features may register overlays of their own (presets leave those alone): look at the catalogue ones.
      const mine = s.pressed.filter((id) => CATALOGUE.includes(id)).sort();
      if (mine.join() !== ['catch-point', 'lanes', 'qb-vision', 'routes', 'windows'].join()) problems.push(`pressed chips: ${s.pressed.join()}`);
      // A single toggle leaves no preset lit.
      await press(page, device, '[data-gl="overlays-toggle-pressure"]');
      s = await page.evaluate(() => ({
        on: window.__GL.getState().overlays.pressure,
        active: document.querySelectorAll('[data-gl="overlay-chips"] [data-gl^="overlays-preset-"].is-active').length,
      }));
      if (s.on !== true || s.active !== 0) problems.push(`after toggling pressure: on=${s.on}, lit presets=${s.active}`);
      await press(page, device, '[data-gl="overlays-legend-toggle"]');
      const legend = await page.evaluate(() => Array.from(document.querySelectorAll('[data-gl="overlays-legend"] .gl-overlays__name')).map((e) => e.textContent));
      if (legend.length !== 6 || !legend.some((t) => t.startsWith('Pressure'))) problems.push(`legend rows: ${legend.join(' | ')}`);
      const small = await page.evaluate(() => Array.from(document.querySelectorAll('[data-gl="overlay-chips"] button')).filter((b) => b.getBoundingClientRect().height < (document.querySelector('.gl-app').classList.contains('is-mobile') ? 40 : 28)).length);
      if (small) problems.push(`${small} menu buttons are too small to tap`);
      await press(page, device, '[data-gl="overlays-preset-default"]');
      const back = await page.evaluate(() => { const G = window.__GL; const st = G.getState(); return G.listOverlays().filter((o) => !o.hidden).filter((o) => (st.overlays[o.id] === undefined ? o.defaultOn : st.overlays[o.id]) !== o.defaultOn).map((o) => o.id); });
      if (back.length) problems.push(`Default preset left ${back.join()} changed`);
      await press(page, device, '[data-gl="layers"]');
      return problems.length ? problems : null;
    },
  },
  {
    name: 'overlays: all overlays on through a whole replay - no overlay error, frame time under budget, recording untouched',
    run: async ({ page, device, outDir }) => {
      const r = await page.evaluate(() => {
        const G = window.__GL;
        for (const o of G.listOverlays()) if (!o.hidden) G.dispatch(G.actions.toggleOverlay(o.id, true));
        G.renderer.renderNow(); // design mode with everything on
        const designErrors = G.renderer.stats.overlayErrors;
        G.dispatch(G.actions.runSim({ autoplay: false }));
        const rec = G.getState().sim.recording;
        const before = JSON.stringify(rec.result) + rec.frames.length + JSON.stringify(rec.frames[rec.frames.length >> 1]);
        const ms = [];
        for (let t = 0; t < rec.frames.length; t++) {
          G.dispatch(G.actions.setReplayTick(t + 0.5));
          G.renderer.renderNow();
          ms.push(G.renderer.stats.lastMs);
        }
        const after = JSON.stringify(rec.result) + rec.frames.length + JSON.stringify(rec.frames[rec.frames.length >> 1]);
        ms.sort((a, b) => a - b);
        G.dispatch(G.actions.setReplayTick(Math.min(rec.frames.length - 1, 110)));
        G.renderer.renderNow();
        return {
          designErrors, errors: G.renderer.stats.overlayErrors, broken: G.listOverlays().filter((o) => o.broken).map((o) => o.id),
          same: before === after, mean: ms.reduce((a, b) => a + b, 0) / ms.length, p95: ms[Math.floor(ms.length * 0.95)], max: ms[ms.length - 1],
        };
      });
      if (outDir) await page.screenshot({ path: path.join(outDir, `overlays-${device.name}-all.png`) });
      await page.evaluate(() => { const G = window.__GL; for (const o of G.listOverlays()) if (!o.hidden) G.dispatch(G.actions.toggleOverlay(o.id, o.defaultOn)); G.dispatch(G.actions.setMode('design')); });
      const problems = [];
      if (r.designErrors || r.errors || r.broken.length) problems.push(`overlay errors: design ${r.designErrors}, total ${r.errors}, broken ${r.broken.join()}`);
      if (!r.same) problems.push('the recording changed while overlays were drawn');
      // Budget: 8 ms on desktop for a typical frame (p95); generous ceiling for the software-rendered phone viewport.
      const budget = device.name === 'mobile' ? 20 : 8;
      if (r.p95 > budget) problems.push(`frame time p95 ${r.p95.toFixed(2)} ms > ${budget} ms (mean ${r.mean.toFixed(2)}, max ${r.max.toFixed(2)})`);
      console.log(`      overlays frame time (${device.name}, all on): mean ${r.mean.toFixed(2)} ms, p95 ${r.p95.toFixed(2)} ms, max ${r.max.toFixed(2)} ms`);
      return problems.length ? problems : null;
    },
  },
];
