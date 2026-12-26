// Browser checks for the film-study feature. Run against a private build:
//   node scripts/build.mjs --out /tmp/gl-film/index.html
//   node scripts/smoke.mjs --file /tmp/gl-film/index.html --skip-core --checks tests/analysis-film/smoke.checks.mjs
// Checks never depend on how a particular seed plays out: they only use whatever the run produced.

const tapOn = async (page, device, locator) => {
  await locator.scrollIntoViewIfNeeded();
  if (device === 'mobile') await locator.tap();
  else await locator.click();
};

const show = async (page, device, panel, tab) => {
  await page.evaluate(([p, t, d]) => {
    const g = window.__GL;
    if (d === 'mobile') g.dispatch(g.actions.openSheet(t, 'full', p));
    else {
      g.dispatch(g.actions.setUi({ bottomSize: 'l' }));
      g.dispatch(g.actions.setActivePanel('bottom', p));
    }
  }, [panel, tab, device]);
  await page.waitForTimeout(250);
};

const run = async (page) => {
  await page.evaluate(() => {
    const g = window.__GL;
    if (!g.getState().sim.recording) g.dispatch(g.actions.runSim({ autoplay: false }));
  });
  await page.waitForTimeout(300);
};

const state = (page) => page.evaluate(() => {
  const s = window.__GL.getState();
  return { tick: s.replay.tick, mode: s.mode, playing: s.replay.playing, sel: s.selection.playerId, focus: s.film ? s.film.focus : null, frames: s.sim.recording ? s.sim.recording.frames.length : 0 };
});

const isMobile = (device) => device === 'mobile' || (device && device.name === 'mobile') || (device && device.isMobile === true);

export const checks = [
  {
    name: 'film: feature registered (2 panels, focus overlay, no registration error)',
    run: async ({ page }) => {
      const r = await page.evaluate(() => ({
        f: window.__GL.features || [], e: window.__GL.featureErrors || [],
        panels: window.__GL.listPanels().map((p) => p.id), overlays: window.__GL.listOverlays().map((o) => o.id),
      }));
      if (!r.f.includes('film')) return 'film is not in __GL.features';
      if (r.e.some((x) => x.feature === 'film')) return 'film failed to register';
      if (!r.panels.includes('film') || !r.panels.includes('film-events')) return `panels missing: ${r.panels}`;
      if (!r.overlays.includes('film-focus')) return 'overlay film-focus missing';
      return null;
    },
  },
  {
    name: 'film: diagnostics list jumps the replay and highlights the players',
    run: async ({ page, device, outDir }) => {
      const d = isMobile(device) ? 'mobile' : 'desktop';
      await run(page);
      await show(page, d, 'film', 'analyze');
      await tapOn(page, d, page.locator('[data-gl="film-tab-diagnostics"]'));
      const items = page.locator('[data-gl^="film-diag-d"]');
      const n = await items.count();
      if (n < 3) return `only ${n} diagnostics`;
      // a line that names at least two players
      let pick = null;
      for (let i = 0; i < n && !pick; i++) {
        const txt = await items.nth(i).locator('.gl-film__dim').last().textContent().catch(() => '');
        if (txt && txt.includes(',')) pick = items.nth(i);
      }
      if (!pick) pick = items.first();
      const want = Number(await pick.getAttribute('data-tick'));
      await tapOn(page, d, pick);
      await page.waitForTimeout(150);
      const s = await state(page);
      if (s.tick !== want || s.mode !== 'replay' || s.playing) return `expected paused replay at ${want}, got ${JSON.stringify(s)}`;
      if (!s.focus || !s.focus.ids.length || s.sel !== s.focus.ids[0]) return `focus / selection not set: ${JSON.stringify(s)}`;
      if (outDir) await page.screenshot({ path: `${outDir}/film-${d}-diagnostics.png` });
      await tapOn(page, d, page.locator('[data-gl="film-diag-side-defense"]'));
      const sides = await page.locator('[data-gl^="film-diag-d"]').evaluateAll((els) => els.map((e) => e.dataset.side));
      if (sides.some((x) => x !== 'defense')) return 'defense filter shows offense items';
      await tapOn(page, d, page.locator('[data-gl="film-diag-side-all"]'));
      await tapOn(page, d, page.locator('[data-gl="film-focus-clear"]'));
      if ((await state(page)).focus !== null) return 'clear highlight did not clear';
      return null;
    },
  },
  {
    name: 'film: receiver report - one row per eligible, chart tap scrubs the replay',
    run: async ({ page, device, outDir }) => {
      const d = isMobile(device) ? 'mobile' : 'desktop';
      await run(page);
      await show(page, d, 'film', 'analyze');
      await tapOn(page, d, page.locator('[data-gl="film-tab-receivers"]'));
      await page.waitForTimeout(300);
      const rows = page.locator('tr[data-gl^="film-rx-"]');
      const want = await page.evaluate(() => window.__GL.getState().sim.recording.meta.receiverIdx.length);
      if (await rows.count() !== want) return `expected ${want} receiver rows, got ${await rows.count()}`;
      const id = await rows.nth(1).getAttribute('data-key');
      await tapOn(page, d, rows.nth(1));
      await page.waitForTimeout(250);
      if ((await state(page)).sel !== id) return `row tap did not select ${id}`;
      const chart = page.locator('[data-gl="film-chart-sep"]');
      await chart.scrollIntoViewIfNeeded();
      const box = await chart.boundingBox();
      if (!box || box.width < 200) return 'separation chart not laid out';
      const before = (await state(page)).tick;
      const x = box.x + box.width * (before > 0.5 * (await state(page)).frames ? 0.3 : 0.75);
      const y = box.y + box.height * 0.5;
      if (d === 'mobile') await page.touchscreen.tap(x, y);
      else await page.mouse.click(x, y);
      await page.waitForTimeout(250);
      const after = await state(page);
      if (after.tick === before) return `chart tap did not move the replay (still ${before})`;
      if (outDir) await page.screenshot({ path: `${outDir}/film-${d}-receivers.png` });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      return overflow ? 'page scrolls sideways' : null;
    },
  },
  {
    name: 'film: telemetry timestamps and rusher rows jump the replay',
    run: async ({ page, device, outDir }) => {
      const d = isMobile(device) ? 'mobile' : 'desktop';
      await run(page);
      await show(page, d, 'film', 'analyze');
      await tapOn(page, d, page.locator('[data-gl="film-tab-telemetry"]'));
      await page.waitForTimeout(300);
      const stamp = page.locator('[data-gl="film-tel-result-outcome"]');
      if (await stamp.count() !== 1) return 'play-result timestamp missing';
      const want = Number(await stamp.getAttribute('data-tick'));
      await tapOn(page, d, stamp);
      if ((await state(page)).tick !== want) return `timestamp did not jump to ${want}`;
      const rusher = page.locator('[data-gl^="film-rusher-"]').first();
      if (await rusher.count()) {
        await tapOn(page, d, rusher);
        const s = await state(page);
        if (!s.focus || !s.focus.ids.length) return 'rusher row did not focus';
      }
      if (outDir) await page.screenshot({ path: `${outDir}/film-${d}-telemetry.png` });
      return null;
    },
  },
  {
    name: 'film: event log filters, numbers and row jump',
    run: async ({ page, device, outDir }) => {
      const d = isMobile(device) ? 'mobile' : 'desktop';
      await run(page);
      await show(page, d, 'film-events', 'replay');
      const rows = page.locator('[data-gl^="film-event-"]');
      const total = await rows.count();
      const want = await page.evaluate(() => window.__GL.getState().sim.events.length);
      if (total !== want) return `log shows ${total} of ${want} events`;
      await page.locator('[data-gl="film-events-category"]').selectOption('qb');
      await page.waitForTimeout(100);
      const qb = await rows.count();
      if (!(qb > 0 && qb < total)) return `QB filter: ${qb} of ${total}`;
      await page.locator('[data-gl="film-events-player"]').selectOption('QB');
      await page.locator('[data-gl="film-events-search"]').fill('snap');
      await page.waitForTimeout(100);
      if (await rows.count() >= qb) return 'text search did not narrow the list';
      await page.locator('[data-gl="film-events-search"]').fill('');
      await page.locator('[data-gl="film-events-category"]').selectOption('all');
      await page.locator('[data-gl="film-events-player"]').selectOption('');
      await tapOn(page, d, page.locator('[data-gl="film-events-numbers"]'));
      await page.waitForTimeout(100);
      if (await page.locator('.gl-film__data').count() === 0) return 'numbers not shown';
      const last = rows.nth(Math.min(3, total - 1));
      const tick = Number(await last.getAttribute('data-tick'));
      await tapOn(page, d, last);
      if ((await state(page)).tick !== tick) return `row did not jump to ${tick}`;
      if (outDir) await page.screenshot({ path: `${outDir}/film-${d}-events.png` });
      await tapOn(page, d, page.locator('[data-gl="film-events-numbers"]'));
      return null;
    },
  },
];
