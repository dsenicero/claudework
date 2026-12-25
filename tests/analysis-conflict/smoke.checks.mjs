// Defensive Conflict Analyzer - browser checks. Run with:
//   node scripts/build.mjs --out /tmp/gl-conflict/index.html
//   node scripts/smoke.mjs --file /tmp/gl-conflict/index.html --skip-core --checks tests/analysis-conflict/smoke.checks.mjs
// Desktop 1440x900 (mouse) and mobile 412x915 (touch). Screenshots: <outDir>/conflict-<device>-<step>.png.
// The checks use Flood vs Cover 3 (the analyzer test suite pins that it flags a bind); none depends on a seed's outcome.

import path from 'node:path';
import { mkdir } from 'node:fs/promises';

const isMobile = (device) => device.name === 'mobile';
const sel = (id) => `[data-gl="${id}"]`;

async function press(page, device, locator) {
  await locator.scrollIntoViewIfNeeded();
  if (isMobile(device)) await locator.tap();
  else await locator.click();
  await page.waitForTimeout(120);
}

async function shot(page, device, outDir, name) {
  if (!outDir) return;
  await mkdir(outDir, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, `conflict-${device.name}-${name}.png`) });
}

async function openPanel(page, device) {
  await page.evaluate((mobile) => {
    const g = window.__GL;
    if (mobile) g.dispatch(g.actions.openSheet('analyze', 'full', 'conflict'));
    else {
      g.dispatch(g.actions.setActivePanel('bottom', 'conflict'));
      g.dispatch(g.actions.setUi({ bottomSize: 'l' }));
    }
  }, isMobile(device));
  await page.waitForSelector(sel('conflict-panel'), { state: 'visible' });
}

const view = (page) => page.evaluate(() => {
  const s = window.__GL.getState();
  return { focus: s.conflict ? s.conflict.focusId : null, selected: s.selection.playerId, overlay: !!s.overlays['conflict-binds'], mode: s.mode, tick: s.replay.tick, playing: s.replay.playing, snap: s.sim.recording ? s.sim.recording.meta.snapTick : null };
});

export const checks = [
  {
    name: 'conflict: registered; Flood vs Cover 3 lists a bind in plain English with a severity',
    run: async ({ page, device, outDir }) => {
      const reg = await page.evaluate(() => ({ on: window.__GL.features.includes('conflict'), errors: window.__GL.featureErrors.filter((e) => e.feature === 'conflict') }));
      if (!reg.on || reg.errors.length) return `feature not registered: ${JSON.stringify(reg)}`;
      await page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.setOffense({ conceptId: 'flood' })); g.dispatch(g.actions.setCoverage('cover3')); });
      await openPanel(page, device);
      const headline = await page.locator(sel('conflict-headline')).innerText();
      if (!/Flood vs Cover 3/.test(headline)) return `unexpected summary: ${headline}`;
      const count = await page.locator('.gl-conflict__head').count();
      if (count < 1) return 'no conflict cards';
      const text = await page.locator('.gl-conflict__text').first().innerText();
      if (!/open by \d+\.\d yd at \d\.\d s/.test(text)) return `the card does not say who comes open: ${text}`;
      const sev = await page.locator('.gl-conflict__sev b').first().innerText();
      if (!(Number(sev) > 0 && Number(sev) <= 100)) return `bad severity: ${sev}`;
      const box = await page.locator('.gl-conflict__head').first().boundingBox();
      if (!box || box.height < 40) return `card header is a ${box && box.height}px touch target`;
      if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) return 'page scrolls horizontally';
      await shot(page, device, outDir, '1-design');
      return null;
    },
  },
  {
    name: 'conflict: tap selects the defender, turns the overlay on and draws on the field; second tap releases',
    run: async ({ page, device, outDir }) => {
      const head = page.locator('.gl-conflict__head').first();
      const id = await head.evaluate((el) => el.parentElement.dataset.id);
      await press(page, device, head);
      const v = await view(page);
      if (v.focus !== id) return `focus is ${v.focus}, expected ${id}`;
      if (v.selected !== id.split(':')[1].split('+')[0]) return `selected ${v.selected} for ${id}`;
      if (!v.overlay) return 'overlay conflict-binds was not turned on';
      if (v.mode !== 'design') return `tapping a projected conflict changed the mode to ${v.mode}`;
      if (!(await page.locator(sel('conflict-measure')).count())) return 'the focused card has no Measure button';
      await page.waitForTimeout(200);
      const errs = await page.evaluate(() => window.__GL.renderer.stats.overlayErrors);
      if (errs) return `overlay errors: ${errs}`;
      await shot(page, device, outDir, '2-focus');
      await press(page, device, page.locator('.gl-conflict__head').first());
      if ((await view(page)).focus !== null) return 'second tap did not release the focus';
      await press(page, device, page.locator(sel('conflict-overlay')));
      if ((await view(page)).overlay) return '"Show on field" did not turn the overlay off';
      return null;
    },
  },
  {
    name: 'conflict: over a recorded run it reports the actual choice and the tap jumps the replay to the window',
    run: async ({ page, device, outDir }) => {
      await page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.runSim({ autoplay: false })); });
      await page.waitForTimeout(250);
      await press(page, device, page.locator(sel('conflict-source-recording')));
      const status = await page.locator(sel('conflict-status')).innerText();
      if (!/recorded run/.test(status)) return `not reading the recording: ${status}`;
      const n = await page.locator('.gl-conflict__head').count();
      if (n === 0) return null; // this seed's tracks hold no bind: nothing to jump to (the design check covers the list)
      if (!(await page.locator('.gl-conflict__actual').count())) return 'no "what he actually chose" line in recording mode';
      await press(page, device, page.locator('.gl-conflict__head').first());
      const v = await view(page);
      if (v.mode !== 'replay' || v.playing) return `replay not paused on the window: ${JSON.stringify(v)}`;
      if (!(v.tick > v.snap)) return `replay cursor ${v.tick} is not after the snap ${v.snap}`;
      if (!v.overlay || !v.selected) return `overlay/selection missing: ${JSON.stringify(v)}`;
      await page.waitForTimeout(200);
      const errs = await page.evaluate(() => window.__GL.renderer.stats.overlayErrors);
      if (errs) return `overlay errors: ${errs}`;
      await shot(page, device, outDir, '3-replay');
      return null;
    },
  },
  {
    name: 'conflict: Measure re-simulates each choice off the main thread and tabulates what happened',
    run: async ({ page, device, outDir }) => {
      await press(page, device, page.locator(sel('conflict-source-design')));
      await page.evaluate(() => window.__GL.dispatch({ type: 'conflict/focus', id: null }));
      await press(page, device, page.locator('.gl-conflict__head').first());
      await press(page, device, page.locator(sel('conflict-measure')));
      await page.waitForSelector(sel('conflict-result'), { timeout: 120000 });
      const rows = await page.locator(`${sel('conflict-result')} tbody tr`).count();
      if (rows < 3) return `expected "as called" plus one row per choice, got ${rows}`;
      const plays = await page.locator(`${sel('conflict-result')} tbody tr td:nth-child(2)`).allInnerTexts();
      if (plays.some((p) => p.trim() !== '20')) return `every choice should have 20 plays: ${plays}`;
      const verdict = await page.locator(sel('conflict-verdict')).innerText();
      if (!/^Measured:/.test(verdict)) return `no measured verdict: ${verdict}`;
      if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) return 'page scrolls horizontally';
      await page.locator(sel('conflict-result')).scrollIntoViewIfNeeded();
      await shot(page, device, outDir, '4-measured');
      // a single-route play flags nothing and says so
      await page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.setOffense({ conceptId: 'sail' })); });
      await page.waitForTimeout(150);
      const count = await page.locator(sel('conflict-count')).innerText();
      if (!/Conflicts \(\d+\)/.test(count)) return `count line missing: ${count}`;
      return null;
    },
  },
];
