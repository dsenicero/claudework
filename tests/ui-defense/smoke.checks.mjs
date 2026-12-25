// GRIDIRON LAB - browser checks for the defensive coordinator editor (src/ui/features/defense).
//
//   node scripts/build.mjs --out /tmp/gl-defense/index.html
//   node scripts/smoke.mjs --file /tmp/gl-defense/index.html --skip-core --checks tests/ui-defense/smoke.checks.mjs
//
// Runs on desktop 1440x900 (mouse) and mobile 412x915 (touch). Controls are found by data-gl only; nothing here
// depends on the outcome of a simulated play. Screenshots: <outDir>/defense-<device>-<name>.png.

import path from 'node:path';
import { mkdir } from 'node:fs/promises';

let OUT = null;
const isMobile = (device) => device.name === 'mobile';
const gl = (sel) => `[data-gl="${sel}"]`;
const defense = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__GL.getState().play.defense)));

async function frames(page, n = 2) {
  await page.evaluate((count) => new Promise((resolve) => {
    let left = count;
    const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick));
    requestAnimationFrame(tick);
  }), n);
}

async function shot(page, device, name) {
  if (!OUT) return;
  await mkdir(OUT, { recursive: true });
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(OUT, `defense-${device.name}-${name}.png`) });
}

async function press(page, device, selector) {
  const loc = page.locator(selector).first();
  await loc.scrollIntoViewIfNeeded();
  if (isMobile(device)) await loc.tap();
  else await loc.click();
  await frames(page);
}

/** Move a range slider the way a user does: value + input (while dragging) + change (released). */
async function slide(page, selector, value) {
  await page.locator(selector).first().scrollIntoViewIfNeeded();
  await page.evaluate(({ sel, v }) => {
    const el = document.querySelector(sel);
    el.focus();
    el.value = String(v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.blur();
  }, { sel: selector, v: value });
  await frames(page);
}

async function openSection(page, device, name) {
  const sec = page.locator(gl(name));
  if (await sec.evaluate((el) => el.classList.contains('is-collapsed'))) await press(page, device, `${gl(name)} .gl-section__head`);
}

async function openPanel(page, device, size) {
  if (isMobile(device)) {
    await page.evaluate((s) => { const g = window.__GL; g.dispatch(g.actions.openSheet('defense', s)); }, size || 'full');
    await page.waitForTimeout(350);
  } else {
    await press(page, device, '[data-gl="host-right"] [data-tab="defense-setup"]');
  }
}

async function reset(page) {
  await page.evaluate(() => {
    const g = window.__GL;
    g.dispatch(g.actions.setMode('design'));
    g.dispatch(g.actions.setDefense({ personnel: 'nickel', frontId: 'over', coverageId: 'cover3', disguiseId: null, cushion: 7, cornerLeverage: 'outside', safetyDepth: 12, pressLevel: 0 }, { rerun: false }));
    g.dispatch(g.actions.updatePlay((d) => { d.defense.overrides = {}; delete d.defense.alignOverrides; delete d.defense.zoneParams; delete d.defense.matchParams; }));
    g.dispatch({ type: 'defense/setPick', pick: null });
    g.dispatch(g.actions.select(null));
  });
  await frames(page);
}

export const checks = [
  {
    name: 'defense: the feature registered and its panel replaces the core Defense panel',
    run: async ({ page, device, outDir }) => {
      OUT = outDir || OUT;
      const bad = [];
      const info = await page.evaluate(() => ({
        features: window.__GL.features, errors: window.__GL.featureErrors,
        panels: window.__GL.listPanels().filter((p) => p.mobileTab === 'defense' || p.id.indexOf('defense') === 0).map((p) => p.id),
        overlays: window.__GL.listOverlays().map((o) => o.id),
      }));
      if (info.features.indexOf('defense') < 0) bad.push(`defense is not registered (${JSON.stringify(info.errors)})`);
      if (info.panels.filter((id) => id === 'defense-setup').length !== 1) bad.push(`expected exactly one defense-setup panel, got ${info.panels}`);
      for (const id of ['defense-focus', 'defense-pick']) if (info.overlays.indexOf(id) < 0) bad.push(`overlay ${id} missing`);
      await reset(page);
      await openPanel(page, device);
      for (const id of ['panel-def-personnel', 'panel-front', 'panel-coverage', 'defense-quick-cover3', 'defense-quick-tampa2', 'defense-quick-quarters_match', 'defense-disguise', 'defense-coverage-card', 'defense-issues']) {
        if ((await page.locator(gl(id)).count()) !== 1) bad.push(`control ${id} is missing or duplicated`);
      }
      const card = await page.locator(gl('defense-coverage-card')).innerText();
      if (!/strong against/i.test(card) || !/weak spots/i.test(card) || card.length < 200) bad.push('coverage card has no rules / strengths / weaknesses text');
      await shot(page, device, 'call');
      return bad.length ? bad.join('; ') : null;
    },
  },
  {
    name: 'defense: one-tap coverages, disguise and whole-defense technique change the play',
    run: async ({ page, device }) => {
      const bad = [];
      await reset(page);
      await openPanel(page, device);
      await press(page, device, gl('defense-quick-tampa2'));
      let d = await defense(page);
      if (d.coverageId !== 'tampa2') bad.push(`Tampa 2 button gave ${d.coverageId}`);
      if (!/MIKE/.test(await page.locator(gl('defense-coverage-card')).innerText())) bad.push('Tampa 2 card does not explain the MIKE');
      await press(page, device, gl('defense-quick-quarters_match'));
      d = await defense(page);
      if (d.coverageId !== 'quarters_match') bad.push(`Quarters button gave ${d.coverageId}`);
      await openSection(page, device, 'defense-technique');
      await slide(page, gl('defense-match-carryDepth'), 12);
      await press(page, device, gl('defense-match-corner-MEG'));
      d = await defense(page);
      if (!d.matchParams || d.matchParams.carryDepth !== 12 || d.matchParams.cornerTechnique !== 'MEG') bad.push(`match thresholds not stored: ${JSON.stringify(d.matchParams)}`);
      if (d.players.find((p) => p.id === 'CB2').assignment.technique !== 'MEG') bad.push('MEG did not reach the corner');
      await press(page, device, gl('defense-quick-cover3'));
      await page.locator(gl('defense-disguise')).selectOption('cover2_shell');
      await frames(page);
      await press(page, device, gl('defense-press-1'));
      await slide(page, gl('defense-cushion'), 4);
      await slide(page, gl('defense-zoneparam-depth'), 13);
      d = await defense(page);
      if (d.coverageId !== 'cover3' || d.disguiseId !== 'cover2_shell') bad.push(`disguise not stored: ${d.coverageId} / ${d.disguiseId}`);
      if (d.pressLevel !== 0.5 || d.cushion !== 4) bad.push(`technique not stored: press ${d.pressLevel}, cushion ${d.cushion}`);
      if (!d.zoneParams || Object.keys(d.zoneParams).length !== 1) bad.push(`zone drop not stored: ${JSON.stringify(d.zoneParams)}`);
      const ss = d.players.find((p) => p.id === 'SS');
      if (!(ss.align.dx >= 10)) bad.push(`two-high disguise did not move the strong safety back (${ss.align.dx})`);
      await shot(page, device, 'technique');
      return bad.length ? bad.join('; ') : null;
    },
  },
  {
    name: 'defense: give a defender a man job, pick the receiver by tapping him on the field, set technique',
    run: async ({ page, device }) => {
      const bad = [];
      await reset(page);
      await openPanel(page, device);
      await press(page, device, gl('defense-defender-MIKE'));
      if ((await page.evaluate(() => window.__GL.getState().selection.playerId)) !== 'MIKE') bad.push('the MIKE button did not select him');
      await page.locator(gl('defense-job')).selectOption('man');
      await frames(page);
      let d = await defense(page);
      if (!d.overrides.MIKE || d.overrides.MIKE.type !== 'man') return `job select did not store a man override: ${JSON.stringify(d.overrides)}`;
      const first = d.overrides.MIKE.targetId;
      const other = first === 'X' ? 'Z' : 'X';
      await press(page, device, gl('defense-man-pick'));
      if (!(await page.locator(gl('defense-pick-banner')).isVisible())) bad.push('no "tap a receiver" banner');
      await page.waitForTimeout(400); // the sheet drops to half height on a phone
      await shot(page, device, 'pick');
      const pt = await page.evaluate((id) => window.__GL.playerClient(id), other);
      const top = await page.evaluate(({ x, y }) => { const e = document.elementFromPoint(x, y); return e ? e.tagName : null; }, pt);
      if (top !== 'CANVAS') return `receiver ${other} is not reachable on the field (covered by ${top})`;
      if (isMobile(device)) await page.touchscreen.tap(pt.x, pt.y);
      else await page.mouse.click(pt.x, pt.y);
      await frames(page, 3);
      d = await defense(page);
      const st = await page.evaluate(() => ({ sel: window.__GL.getState().selection.playerId, pick: window.__GL.getState().defense.pick }));
      if (!d.overrides.MIKE || d.overrides.MIKE.targetId !== other) bad.push(`tapping ${other} did not make him the target: ${JSON.stringify(d.overrides.MIKE)}`);
      if (st.sel !== 'MIKE' || st.pick !== null) bad.push(`after the pick: selection ${st.sel}, pick ${JSON.stringify(st.pick)}`);
      await openPanel(page, device);
      await press(page, device, gl('defense-man-leverage-outside'));
      await slide(page, gl('defense-man-cushion'), 9);
      d = await defense(page);
      if (d.overrides.MIKE.leverage !== 'outside' || d.overrides.MIKE.cushion !== 9) bad.push(`leverage / cushion not stored: ${JSON.stringify(d.overrides.MIKE)}`);
      const mike = d.players.find((p) => p.id === 'MIKE');
      if (Math.abs(mike.align.dx - 9) > 0.01) bad.push(`MIKE does not line up at his 9 yd cushion (${mike.align.dx})`);
      await press(page, device, gl('defense-man-technique-press'));
      d = await defense(page);
      if (d.overrides.MIKE.technique !== 'press' || d.overrides.MIKE.cushion !== 1) bad.push(`press not stored: ${JSON.stringify(d.overrides.MIKE)}`);
      const vac = await page.locator(gl('defense-vacated')).innerText();
      if (!/left open/i.test(vac) || !/hook/i.test(vac)) bad.push(`no vacated-zone warning for the MIKE: "${vac}"`);
      const issues = await page.locator(`${gl('defense-issues')} li`).evaluateAll((els) => els.map((e) => e.dataset.code));
      if (issues.indexOf('zone_vacated') < 0) bad.push(`coverage check does not report the empty hook: ${issues}`);
      await shot(page, device, 'defender');
      await press(page, device, gl('defense-reset-defender'));
      d = await defense(page);
      if (d.overrides.MIKE) bad.push('Reset defender left the override in place');
      return bad.length ? bad.join('; ') : null;
    },
  },
  {
    name: 'defense: zone job with adjustable landmark, alignment sliders, blitz builder, run, reset defense',
    run: async ({ page, device }) => {
      const bad = [];
      await reset(page);
      await openPanel(page, device);
      await press(page, device, gl('defense-defender-WILL'));
      await page.locator(gl('defense-job')).selectOption('zone');
      await frames(page);
      await page.locator(gl('defense-zone')).selectOption('robber');
      await frames(page);
      await slide(page, gl('defense-zone-depth'), 14);
      await slide(page, gl('defense-zone-width'), 18);
      let d = await defense(page);
      const z = d.overrides.WILL;
      if (!z || z.zone !== 'robber' || z.landmark.dx !== 14 || z.width !== 18 || !z.edited) bad.push(`zone edit not stored: ${JSON.stringify(z)}`);
      await slide(page, gl('defense-align-depth'), 8);
      d = await defense(page);
      if (!d.alignOverrides || !d.alignOverrides.WILL || d.alignOverrides.WILL.dx !== 8) bad.push(`alignment slider did not write alignOverrides: ${JSON.stringify(d.alignOverrides)}`);
      await shot(page, device, 'zone');

      await openSection(page, device, 'defense-blitz');
      await page.locator(gl('defense-blitz-who')).selectOption('NB');
      await frames(page);
      const preview = await page.locator(gl('defense-blitz-preview')).innerText();
      if (!/curl-flat/i.test(preview)) bad.push(`blitz preview does not name what NB leaves: "${preview}"`);
      await press(page, device, gl('defense-blitz-add'));
      await page.locator(gl('defense-drop-who')).selectOption('LE');
      await frames(page);
      await press(page, device, gl('defense-drop-add'));
      d = await defense(page);
      if (!d.overrides.NB || d.overrides.NB.type !== 'blitz') bad.push(`NB was not sent: ${JSON.stringify(d.overrides.NB)}`);
      if (!d.overrides.LE || d.overrides.LE.type !== 'zone' || !d.overrides.LE.fromLine) bad.push(`LE was not dropped: ${JSON.stringify(d.overrides.LE)}`);
      const changes = await page.locator(gl('defense-pressure-changes')).innerText();
      if (!/NB/.test(changes) || !/LE/.test(changes) || !/empty|vacat|left/i.test(changes)) bad.push(`pressure list lacks the warning: "${changes}"`);
      await shot(page, device, 'blitz');

      // the custom defense is what gets simulated
      await press(page, device, gl('run'));
      await page.waitForTimeout(150);
      const sim = await page.evaluate(() => {
        const s = window.__GL.getState();
        return { has: !!s.sim.recording, error: s.sim.error, ov: s.sim.play ? Object.keys(s.sim.play.defense.overrides).sort() : [], nb: s.sim.play ? s.sim.play.defense.players.find((p) => p.id === 'NB').assignment.type : null };
      });
      if (!sim.has || sim.error) bad.push(`the edited defense did not simulate: ${sim.error}`);
      if (sim.ov.join(',') !== 'LE,NB,WILL' || sim.nb !== 'blitz') bad.push(`simulated play lost the custom jobs: ${sim.ov} / ${sim.nb}`);
      await page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.togglePlay(false)); g.dispatch(g.actions.setMode('design')); });
      await frames(page);

      await openPanel(page, device);
      await openSection(page, device, 'defense-all');
      await press(page, device, gl('defense-reset-defense'));
      d = await defense(page);
      if (Object.keys(d.overrides).length !== 0 || d.alignOverrides) bad.push(`Reset defense left ${JSON.stringify(d.overrides)} / ${JSON.stringify(d.alignOverrides)}`);
      const sound = await page.locator(gl('defense-issue-none')).count();
      if (sound !== 1) bad.push('the plain call is not reported as sound after the reset');
      return bad.length ? bad.join('; ') : null;
    },
  },
  {
    name: 'defense: panel fits its host (no sideways scroll) and touch targets are at least 40 px on the phone',
    run: async ({ page, device }) => {
      const bad = [];
      await reset(page);
      await openPanel(page, device);
      await press(page, device, gl('defense-defender-CB1'));
      for (const s of ['defense-blitz', 'defense-technique', 'defense-all']) await openSection(page, device, s);
      const m = await page.evaluate((mobile) => {
        const panel = document.querySelector('.gl-defense');
        const host = panel.parentElement;
        const small = [];
        if (mobile) {
          for (const el of panel.querySelectorAll('button, select, input[type="number"]')) {
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) continue; // hidden box
            if (el.classList.contains('gl-section__head')) continue;
            if (r.height < 39.5) small.push(`${el.dataset.gl || el.className}:${Math.round(r.height)}`);
          }
        }
        return { panelW: panel.scrollWidth, clientW: panel.clientWidth, hostScroll: host.scrollWidth - host.clientWidth, docScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth, small };
      }, isMobile(device));
      if (m.panelW > m.clientW + 1) bad.push(`panel content is wider than the panel (${m.panelW} > ${m.clientW})`);
      if (m.hostScroll > 1 || m.docScroll > 0) bad.push(`sideways scroll: host ${m.hostScroll}, page ${m.docScroll}`);
      if (m.small.length) bad.push(`touch targets under 40 px: ${m.small.slice(0, 8).join(', ')}`);
      await shot(page, device, 'all');
      await reset(page);
      if (isMobile(device)) await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.closeSheet()));
      return bad.length ? bad.join('; ') : null;
    },
  },
];
