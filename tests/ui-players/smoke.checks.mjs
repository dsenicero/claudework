// GRIDIRON LAB - browser checks for the player attributes editor (feature "players").
//   node scripts/build.mjs --out /tmp/gl-players/index.html
//   node scripts/smoke.mjs --file /tmp/gl-players/index.html --checks tests/ui-players/smoke.checks.mjs [--skip-core]
// Runs on one page per device (desktop 1440x900 mouse, mobile 412x915 touch) with real clicks / taps. Controls are
// found by data-gl only; nothing depends on the outcome of a seed. Screenshots: <outDir>/players-<device>-<view>.png.

import path from 'node:path';
import { mkdir } from 'node:fs/promises';

const g = (id) => `[data-gl="${id}"]`;
const isMobile = (device) => device.name === 'mobile';

async function frames(page, n = 3) {
  await page.evaluate((count) => new Promise((resolve) => {
    let left = count;
    const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick));
    requestAnimationFrame(tick);
  }), n);
}

async function press(page, device, selector) {
  const loc = page.locator(selector).first();
  await loc.scrollIntoViewIfNeeded();
  if (isMobile(device)) await loc.tap();
  else await loc.click();
  await frames(page);
}

async function shot(page, device, outDir, name) {
  if (!outDir) return;
  await mkdir(outDir, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, `players-${device.name}-${name}.png`) });
}

const info = (page) => page.evaluate(() => {
  const s = window.__GL.getState();
  return { sel: s.selection.playerId, undo: s.history.undo.length, stale: s.sim.stale, mode: s.mode };
});
const rating = (page, id, key) => page.evaluate(([pid, k]) => {
  const p = window.__GL.getState().play;
  const hit = p.offense.players.concat(p.defense.players).find((x) => x.id === pid);
  return hit ? hit.attrs[k] : null;
}, [id, key]);

async function openPanel(page, device) {
  await page.evaluate((mobile) => {
    const { dispatch, actions } = window.__GL;
    if (mobile) dispatch(actions.openSheet('players', 'full', 'players'));
    else {
      if (!window.__GL.getState().ui.panels.right) dispatch(actions.togglePanel('right'));
      dispatch(actions.setActivePanel('right', 'players'));
    }
  }, isMobile(device));
  await page.waitForSelector(g('players-tab-edit'), { state: 'visible', timeout: 5000 });
  await frames(page);
}

export const checks = [
  {
    name: 'players: feature registered, panel opens',
    run: async ({ page, device }) => {
      const reg = await page.evaluate(() => ({ ok: window.__GL.features.indexOf('players') >= 0, errors: window.__GL.featureErrors.length }));
      if (!reg.ok || reg.errors) return `players feature not registered cleanly: ${JSON.stringify(reg)}`;
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.runSim({ autoplay: false })));
      await openPanel(page, device);
      return null;
    },
  },
  {
    name: 'players: a rating slider edits the play, updates the derived numbers, is one undo step and marks the run stale',
    run: async ({ page, device, outDir }) => {
      await press(page, device, g('players-tab-edit'));
      const id = await page.evaluate(() => window.__GL.getState().play.offense.players.find((p) => p.pos === 'WR').id);
      await page.selectOption(g('players-pick'), id);
      await page.waitForSelector(g('players-attr-spd'), { state: 'visible' });
      if ((await info(page)).sel !== id) return 'the player picker did not select the player';
      const start = await rating(page, id, 'spd');
      const before = await page.textContent(g('players-derived-maxSpeed'));
      const undo0 = (await info(page)).undo;
      const range = page.locator(g('players-attr-spd'));
      await range.scrollIntoViewIfNeeded();
      const box = await range.boundingBox();
      const y = box.y + box.height / 2;
      const x0 = box.x + 8 + ((box.width - 16) * start) / 99; // centre of the thumb
      await page.mouse.move(x0, y);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++) await page.mouse.move(x0 - i * 6, y); // a drag: many input events, one gesture
      await page.mouse.up();
      await frames(page);
      const now = await rating(page, id, 'spd');
      if (!(now < start)) return `dragging the speed slider left did not lower the rating (${start} -> ${now})`;
      const st = await info(page);
      if (st.undo !== undo0 + 1) return `a slider gesture made ${st.undo - undo0} undo steps`;
      if (!st.stale || st.mode !== 'design') return `the last run was not marked stale: ${JSON.stringify(st)}`;
      const after = await page.textContent(g('players-derived-maxSpeed'));
      if (after === before || !/yd\/s/.test(after) || !/mph/.test(after)) return `derived top speed did not update: "${before}" -> "${after}"`;
      if (!/default/.test(await page.textContent(g('players-effect-spd')))) return 'the "what this changes" line does not show the default';
      await shot(page, device, outDir, 'edit');
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.undo()));
      await frames(page);
      if ((await rating(page, id, 'spd')) !== start) return 'undo did not restore the rating';
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.redo()));
      await frames(page);
      if ((await rating(page, id, 'spd')) !== now) return 'redo did not re-apply the rating';
      return null;
    },
  },
  {
    name: 'players: archetype preset, tier and reset to default',
    run: async ({ page, device }) => {
      const id = (await info(page)).sel;
      const options = await page.locator(`${g('players-archetype')} option`).evaluateAll((els) => els.map((e) => e.value));
      const current = await page.inputValue(g('players-archetype'));
      const other = options.find((v) => v !== current);
      if (!other) return 'no second archetype for this position';
      await page.selectOption(g('players-archetype'), other);
      await frames(page);
      const arch = await page.evaluate((pid) => window.__GL.getState().play.offense.players.find((p) => p.id === pid).archetype, id);
      if (arch !== other) return `archetype ${arch}, expected ${other}`;
      const spd = await rating(page, id, 'spd');
      await press(page, device, g('players-tier-backup'));
      if ((await rating(page, id, 'spd')) !== Math.max(0, spd - 10)) return 'the backup tier did not lower speed by 10';
      if ((await page.getAttribute(g('players-tier-backup'), 'aria-pressed')) !== 'true') return 'the tier button is not shown as active';
      await press(page, device, g('players-reset'));
      const back = await page.evaluate((pid) => window.__GL.getState().play.offense.players.find((p) => p.id === pid).archetype, id);
      if (back !== current) return `reset left archetype ${back}, expected ${current}`;
      if (!(await page.locator(g('players-reset')).isDisabled())) return 'reset is still enabled on a default player';
      return null;
    },
  },
  {
    name: 'players: roster shows 22, sorts, selects on tap and edits a group in one undo step',
    run: async ({ page, device, outDir }) => {
      await press(page, device, g('players-tab-roster'));
      const n = await page.locator('[data-gl^="players-row-"]').count();
      if (n !== 22) return `${n} roster rows`;
      await press(page, device, g('players-sort-spd'));
      const order = await page.locator('[data-gl^="players-row-"]').evaluateAll((els) => els.map((e) => e.dataset.gl.replace('players-row-', '')));
      const speeds = [];
      for (const pid of order) speeds.push(await rating(page, pid, 'spd'));
      for (let i = 1; i < speeds.length; i++) if (speeds[i - 1] < speeds[i]) return `not sorted by speed: ${speeds.join(',')}`;
      const pickId = order[order.length - 1];
      await press(page, device, `${g(`players-row-${pickId}`)} td:nth-child(3)`);
      if ((await info(page)).sel !== pickId) return 'tapping a row did not select the player';
      await press(page, device, g('players-group-D'));
      const count = await page.textContent(g('players-multi-count'));
      if (!/^11 ticked/.test(count)) return `group chip ticked: ${count}`;
      const ids = await page.evaluate(() => window.__GL.getState().play.defense.players.map((p) => p.id));
      const before = [];
      for (const pid of ids) before.push(await rating(page, pid, 'spd'));
      const undo0 = (await info(page)).undo;
      await press(page, device, g('players-multi-tier-backup'));
      for (let i = 0; i < ids.length; i++) {
        const v = await rating(page, ids[i], 'spd');
        if (v !== Math.max(0, before[i] - 10)) return `${ids[i]} speed ${before[i]} -> ${v} after the backup tier`;
      }
      if ((await info(page)).undo !== undo0 + 1) return 'the group edit was not a single undo step';
      await shot(page, device, outDir, 'roster');
      await press(page, device, g('players-multi-reset'));
      for (let i = 0; i < ids.length; i++) if ((await rating(page, ids[i], 'spd')) !== before[i]) return `${ids[i]} was not reset`;
      await press(page, device, g('players-multi-clear'));
      return null;
    },
  },
  {
    name: 'players: match-up card compares the selected player with his opponent',
    run: async ({ page, device, outDir }) => {
      await press(page, device, g('players-tab-compare'));
      const id = await page.evaluate(() => window.__GL.getState().play.offense.players.find((p) => p.pos === 'WR').id);
      await page.selectOption(g('players-compare-a'), id);
      await page.waitForSelector(g('players-compare-table'), { state: 'visible' });
      const rows = await page.locator('[data-gl^="players-compare-row-"]').count();
      if (rows < 8) return `${rows} comparison rows`;
      const b = await page.textContent(g('players-compare-name-b'));
      if (!/^B: /.test(b)) return `no opponent picked: "${b}"`;
      if ((await page.textContent(g('players-compare-headline'))).length < 10) return 'no headline';
      await shot(page, device, outDir, 'matchup');
      await press(page, device, g('players-compare-swap'));
      if ((await info(page)).sel === id) return 'swap did not change player A';
      if (!(await page.textContent(g('players-compare-name-b'))).startsWith(`B: `)) return 'swap lost player B';
      return null;
    },
  },
  {
    name: 'players: fits the panel width; 40 px touch targets on the phone',
    run: async ({ page, device }) => {
      for (const view of ['edit', 'roster', 'compare']) {
        await press(page, device, g(`players-tab-${view}`));
        const r = await page.evaluate(() => {
          const root = document.querySelector('.gl-players');
          const small = [];
          root.querySelectorAll('button, select, input:not([type="checkbox"]), label.gl-players__check, [data-gl^="players-row-"]').forEach((el) => {
            const b = el.getBoundingClientRect();
            if (b.width > 0 && b.height > 0 && b.height < 39.5) small.push(`${el.dataset.gl || el.className} ${Math.round(b.height)}px`);
          });
          return { small, fits: root.scrollWidth <= Math.ceil(root.getBoundingClientRect().width) + 1, page: document.documentElement.scrollWidth <= window.innerWidth + 1 };
        });
        if (!r.fits || !r.page) return `${view}: content is wider than the panel`;
        if (isMobile(device) && r.small.length) return `${view}: touch targets under 40 px: ${r.small.slice(0, 6).join(', ')}`;
      }
      await press(page, device, g('players-tab-edit'));
      return null;
    },
  },
];
