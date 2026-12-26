// GRIDIRON LAB - browser checks for the offense designer panel. Run with
//   node scripts/smoke.mjs --file /tmp/gl-offense/index.html --skip-core --checks tests/ui-offense/smoke.checks.mjs
// One page per device (desktop 1440x900 mouse, mobile 412x915 touch). Controls are found by data-gl only and results
// are read from the store through window.__GL. No check depends on how a particular seed plays out.

import path from 'node:path';
import { mkdir } from 'node:fs/promises';

const isMobile = (device) => device.name === 'mobile';
const S = (gl) => `[data-gl="${gl}"]`;

async function frames(page, n = 2) {
  await page.evaluate((count) => new Promise((resolve) => {
    let left = count;
    const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick));
    requestAnimationFrame(tick);
  }), n);
}

async function press(page, device, gl) {
  const loc = page.locator(S(gl)).first();
  await loc.scrollIntoViewIfNeeded();
  if (isMobile(device)) await loc.tap();
  else await loc.click();
  await frames(page);
}

async function choose(page, gl, value) {
  const loc = page.locator(S(gl)).first();
  await loc.scrollIntoViewIfNeeded();
  await loc.selectOption(value);
  await frames(page);
}

const off = (page, pick, arg) => page.evaluate(new Function('arg', `const play = window.__GL.getState().play; const O = (id) => play.offense.players.find((p) => p.id === id); return (${pick})(play, O, arg);`), arg);

async function openPanel(page, device) {
  await page.evaluate((mobile) => {
    const G = window.__GL;
    if (mobile) G.dispatch(G.actions.openSheet('design', 'full', 'offense'));
    else G.dispatch(G.actions.setActivePanel('left', 'offense'));
  }, isMobile(device));
  await page.waitForSelector(S('offense-panel'));
  await frames(page, 3);
}

async function openSection(page, device, name) {
  const collapsed = await page.locator(`${S(`offense-section-${name}`)}.is-collapsed`).count();
  if (collapsed) await press(page, device, `offense-section-${name}-toggle`);
}

async function openDetails(page, device, gl) {
  const open = await page.locator(S(gl)).first().evaluate((d) => d.open);
  if (!open) {
    const sum = page.locator(`${S(gl)} > summary`).first();
    await sum.scrollIntoViewIfNeeded();
    if (isMobile(device)) await sum.tap();
    else await sum.click();
    await frames(page);
  }
}

async function shot(page, device, outDir, name) {
  await mkdir(outDir, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(outDir, `offense-${device.name}-${name}.png`) });
}

async function resetPlay(page) {
  await page.evaluate(() => {
    const G = window.__GL;
    while (G.getState().history.undo.length) G.dispatch(G.actions.undo());
    G.dispatch(G.actions.setMode('design'));
    G.dispatch(G.actions.select(null));
  });
  await frames(page);
}

function eq(actual, expected, what) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

export const checks = [
  {
    name: 'offense: feature registered, panel opens in its region, nothing scrolls sideways',
    async run({ page, device, outDir }) {
      const info = await page.evaluate(() => ({ features: window.__GL.features, errors: window.__GL.featureErrors, panels: window.__GL.listPanels().map((p) => `${p.id}:${p.region}:${p.mobileTab}`) }));
      if (info.features.indexOf('offense') < 0) return `offense feature not registered (${JSON.stringify(info.errors)})`;
      if (info.panels.indexOf('offense:left:design') < 0) return `panel 'offense' not registered in left / design: ${info.panels.join(' ')}`;
      await openPanel(page, device);
      const m = await page.evaluate(() => {
        const r = document.querySelector('[data-gl="offense-panel"]').getBoundingClientRect();
        return { w: Math.round(r.width), page: document.documentElement.scrollWidth, vw: window.innerWidth, right: Math.round(r.right) };
      });
      if (m.page > m.vw + 1) return `page scrolls sideways (${m.page} > ${m.vw})`;
      if (m.right > m.vw + 1 || m.w < 200) return `panel is ${m.w}px wide, right edge ${m.right} of ${m.vw}`;
      await shot(page, device, outDir, 'panel');
      return null;
    },
  },
  {
    name: 'offense: route editor - preset, shape, waypoint, release, stem, option, mirror, copy, clear',
    async run({ page, device, outDir }) {
      await resetPlay(page);
      await openPanel(page, device);
      await openSection(page, device, 'route');
      await press(page, device, 'offense-player-Z');
      eq(await page.evaluate(() => window.__GL.getState().selection.playerId), 'Z', 'chip selects the player');
      await openDetails(page, device, 'offense-route-library');
      const n = await page.locator(`${S('offense-route-library')} button[data-gl^="offense-route-"]`).count();
      if (n !== 36) return `route library shows ${n} routes, expected 36`;
      const svgs = await page.locator(`${S('offense-route-library')} button svg path`).count();
      if (svgs < 72) return `route thumbnails are missing (${svgs} paths)`;
      await shot(page, device, outDir, 'library');
      await press(page, device, 'offense-route-post');
      eq(await off(page, '(p, O) => O("Z").route.name'), 'post', 'preset route');
      const d0 = await off(page, '(p, O) => O("Z").route.params.depth');
      await press(page, device, 'offense-route-param-depth-inc');
      await press(page, device, 'offense-route-param-depth-inc');
      eq(await off(page, '(p, O) => O("Z").route.params.depth'), d0 + 1, 'depth stepper (two taps)');
      await page.locator(S('offense-route-param-width')).fill('7');
      await page.locator(S('offense-route-param-width')).press('Enter');
      await frames(page);
      eq(await off(page, '(p, O) => O("Z").route.params.width'), 7, 'typed width');
      await choose(page, 'offense-wp-0-cut', 'round');
      eq(await off(page, '(p, O) => O("Z").route.points[0].cut'), 'round', 'cut type');
      await press(page, device, 'offense-wp-0-pause-inc');
      eq(await off(page, '(p, O) => O("Z").route.points[0].pause'), 0.1, 'pause at a waypoint');
      await press(page, device, 'offense-wp-0-speed-dec');
      eq(await off(page, '(p, O) => O("Z").route.points[0].speed'), 0.95, 'speed into a waypoint');
      const lat = await off(page, '(p, O) => O("Z").route.points[1].dy');
      await press(page, device, 'offense-wp-1-lateral-inc');
      eq(await off(page, '(p, O) => [O("Z").route.points[1].dy, !!O("Z").route.params]'), [lat + 0.5, false], 'lateral stepper makes it a hand-shaped route');
      await press(page, device, 'offense-wp-add');
      eq(await off(page, '(p, O) => O("Z").route.points.length'), 3, 'add waypoint');
      await press(page, device, 'offense-wp-2-remove');
      eq(await off(page, '(p, O) => O("Z").route.points.length'), 2, 'remove waypoint');
      await press(page, device, 'offense-wp-1-select');
      eq(await page.evaluate(() => window.__GL.getState().selection.routePointIndex), 1, 'waypoint highlight');
      await press(page, device, 'offense-release-delay-inc');
      eq(await off(page, '(p, O) => O("Z").route.releaseDelay'), 0.1, 'release delay');
      await press(page, device, 'offense-stem-inside');
      eq(await off(page, '(p, O) => O("Z").route.stem'), 'inside', 'stem');
      await choose(page, 'offense-after-end', 'settle');
      eq(await off(page, '(p, O) => O("Z").route.afterEnd'), 'settle', 'after the route');
      await choose(page, 'offense-option', 'either_way');
      eq(await off(page, '(p, O) => [O("Z").route.option.kind, O("Z").route.option.alternatives.length]'), ['in_or_out', 2], 'option alternatives');
      await shot(page, device, outDir, 'route');
      await choose(page, 'offense-option', 'off');
      eq(await off(page, '(p, O) => O("Z").route.option'), null, 'option off');
      const before = await off(page, '(p, O) => O("Z").route.points[1].dy');
      await press(page, device, 'offense-route-mirror');
      const after = await off(page, '(p, O) => O("Z").route.points[1].dy');
      if (!(Math.sign(after) === -Math.sign(before))) return `mirror route: ${before} -> ${after}`;
      await choose(page, 'offense-route-copy-to', 'X');
      await press(page, device, 'offense-route-copy');
      eq(await off(page, '(p, O) => [O("X").route.name, O("X").route.points.length]'), ['post_mirrored', 2], 'copy route to X');
      await press(page, device, 'offense-route-clear');
      eq(await off(page, '(p, O) => [O("Z").route, O("Z").role, p.offense.qb.progression.some((r) => r.targetId === "Z")]'), [null, 'block', false], 'clear route');
      // a blocker gets a route back from the library
      await press(page, device, 'offense-route-corner');
      eq(await off(page, '(p, O) => [O("Z").route.name, O("Z").role, p.offense.qb.progression.some((r) => r.targetId === "Z")]'), ['corner', 'route', true], 'route from the library for a blocker');
      return null;
    },
  },
  {
    name: 'offense: concept on the current alignment, flip formation, mirror play',
    async run({ page, device, outDir }) {
      await resetPlay(page);
      await openPanel(page, device);
      await openSection(page, device, 'concept');
      await choose(page, 'offense-concept', 'smash');
      eq(await off(page, '(p) => p.offense.conceptId'), 'smash', 'concept');
      const fit = await page.locator(S('offense-concept-fit')).getAttribute('data-fit');
      if (['good', 'tough', 'neutral'].indexOf(fit) < 0) return `concept fit note missing (${fit})`;
      await shot(page, device, outDir, 'concept');
      const y0 = await off(page, '(p, O) => [O("Z").align.dy, p.offense.protection.scheme, p.offense.formationId]');
      await press(page, device, 'offense-flip-formation');
      const y1 = await off(page, '(p, O) => [O("Z").align.dy, p.offense.protection.scheme, p.offense.formationId]');
      eq(y1, [-y0[0], y0[1], 'gun_trips_l'], 'flip formation keeps the protection call');
      await press(page, device, 'offense-mirror-play');
      const y2 = await off(page, '(p, O) => [O("Z").align.dy, p.offense.protection.scheme, p.offense.formationId]');
      if (y2[0] !== y0[0] || y2[2] !== 'gun_trips_r') return `mirror play did not flip back: ${JSON.stringify(y2)}`;
      if (/_[lr]$/.test(y0[1]) && y2[1] === y0[1]) return `mirror play did not flip the protection call (${y2[1]})`;
      return null;
    },
  },
  {
    name: 'offense: motion editor - type, snap timing, end point, remove',
    async run({ page, device, outDir }) {
      await resetPlay(page);
      await openPanel(page, device);
      await press(page, device, 'offense-player-H');
      await openSection(page, device, 'motion');
      for (const t of ['jet', 'orbit', 'return', 'shift', 'across']) {
        await press(page, device, `offense-motion-${t}`);
        eq(await off(page, '(p, O) => O("H").motion && O("H").motion.type'), t, 'motion type');
      }
      await press(page, device, 'offense-motion-jet');
      eq(await off(page, '(p, O) => O("H").motion.snapOnMotion'), true, 'jet snaps on the motion');
      await press(page, device, 'offense-motion-snap');
      eq(await off(page, '(p, O) => O("H").motion.snapOnMotion'), false, 'snap timing toggle');
      const e0 = await off(page, '(p, O) => O("H").motion.points[O("H").motion.points.length - 1]');
      await press(page, device, 'offense-motion-lateral-dec');
      await press(page, device, 'offense-motion-depth-inc');
      const e1 = await off(page, '(p, O) => O("H").motion.points[O("H").motion.points.length - 1]');
      if (!(e1.dy < e0.dy && e1.dx < e0.dx)) return `motion end did not move: ${JSON.stringify(e0)} -> ${JSON.stringify(e1)}`;
      await shot(page, device, outDir, 'motion');
      const run = await page.evaluate(() => { const G = window.__GL; G.dispatch(G.actions.runSim({ autoplay: false })); const s = G.getState().sim; return { error: s.error, snapTick: s.recording && s.recording.meta.snapTick }; });
      if (run.error || !(run.snapTick > 0)) return `the engine did not run the motion (${JSON.stringify(run)})`;
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.setMode('design')));
      await frames(page);
      await press(page, device, 'offense-motion-none');
      eq(await off(page, '(p, O) => O("H").motion'), null, 'motion removed');
      return null;
    },
  },
  {
    name: 'offense: protection editor - scheme, roles, hot route, individual assignment',
    async run({ page, device, outDir }) {
      await resetPlay(page);
      await openPanel(page, device);
      await openSection(page, device, 'protection');
      await choose(page, 'offense-protection', 'max');
      eq(await off(page, '(p) => p.offense.protection.scheme'), 'max', 'scheme');
      await press(page, device, 'offense-role-RB-block');
      eq(await off(page, '(p, O) => [O("RB").role, O("RB").route]'), ['block', null], 'RB blocks');
      await press(page, device, 'offense-role-RB-route');
      eq(await off(page, '(p, O) => [O("RB").role, !!O("RB").route]'), ['route', true], 'RB releases');
      await press(page, device, 'offense-role-Y-check_release');
      eq(await off(page, '(p, O) => O("Y").role'), 'check_release', 'TE checks first');
      const count = await page.locator(S('offense-protection-count')).getAttribute('data-blockers');
      eq(count, '6', 'blocker count shown');
      await choose(page, 'offense-hot', 'H');
      eq(await off(page, '(p) => p.offense.qb.progression.filter((r) => r.kind === "hot").map((r) => r.targetId)'), ['H'], 'hot receiver');
      await openDetails(page, device, 'offense-assignments');
      await choose(page, 'offense-block-LT', 'LE');
      eq(await off(page, '(p, O) => O("LT").block'), { rule: 'man', targetId: 'LE' }, 'individual assignment');
      await shot(page, device, outDir, 'protection');
      await choose(page, 'offense-block-LT', 'auto');
      eq(await off(page, '(p, O) => O("LT").block'), { rule: 'auto' }, 'back to the call');
      return null;
    },
  },
  {
    name: 'offense: quarterback reads - drop, mode, drag to reorder, tags, key defender, style',
    async run({ page, device, context, outDir }) {
      await resetPlay(page);
      await openPanel(page, device);
      await openSection(page, device, 'qb');
      const order = () => off(page, '(p) => p.offense.qb.progression.map((r) => r.targetId)');
      const o0 = await order();
      await choose(page, 'offense-drop', 'uc_7');
      eq(await off(page, '(p) => p.offense.qb.dropType'), 'uc_7', 'drop type');
      if (await page.locator(S('offense-read-0-key')).count()) return 'key defender shown in a mode that ignores it';
      await choose(page, 'offense-mode', 'defender_key');
      eq(await off(page, '(p) => p.offense.qb.progressionMode'), 'defender_key', 'progression mode');
      await choose(page, 'offense-read-1-key', 'MIKE');
      eq(await off(page, '(p) => p.offense.qb.progression[1].keyDefender'), 'MIKE', 'key defender');
      await press(page, device, 'offense-read-0-down');
      eq(await order(), [o0[1], o0[0], ...o0.slice(2)], 'move a read down');
      await press(page, device, 'offense-read-1-up');
      eq(await order(), o0, 'move it back up');
      // drag read 3 above read 1 with a real pointer
      const from = await page.locator(S('offense-read-2-handle')).first();
      await from.scrollIntoViewIfNeeded();
      const a = await from.boundingBox();
      const b = await page.locator(S('offense-read-0')).first().boundingBox();
      const start = { x: a.x + a.width / 2, y: a.y + a.height / 2 };
      const end = { x: start.x, y: b.y + 4 };
      if (isMobile(device)) {
        const cdp = await context.newCDPSession(page);
        const pt = (p) => [{ x: Math.round(p.x), y: Math.round(p.y), id: 0, radiusX: 8, radiusY: 8, force: 1 }];
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(start) });
        for (let i = 1; i <= 8; i++) {
          await page.waitForTimeout(16);
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt({ x: start.x, y: start.y + ((end.y - start.y) * i) / 8 }) });
        }
        await page.waitForTimeout(60);
        await shot(page, device, outDir, 'dragging');
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await cdp.detach();
      } else {
        await page.mouse.move(start.x, start.y);
        await page.mouse.down();
        await page.mouse.move(start.x, (start.y + end.y) / 2, { steps: 4 });
        await page.mouse.move(end.x, end.y, { steps: 4 });
        await shot(page, device, outDir, 'dragging');
        await page.mouse.up();
      }
      await frames(page);
      eq(await order(), [o0[2], o0[0], o0[1], ...o0.slice(3)], 'drag to reorder');
      await choose(page, 'offense-read-1-kind', 'checkdown');
      eq(await off(page, '(p) => p.offense.qb.progression[1].kind'), 'checkdown', 'read tag');
      await press(page, device, 'offense-read-0-min-inc');
      eq(await off(page, '(p) => p.offense.qb.progression[0].minTime'), 0.1, 'not-before time');
      const gone = (await order())[2];
      await press(page, device, 'offense-read-2-remove');
      if ((await order()).indexOf(gone) >= 0) return 'remove read did nothing';
      await press(page, device, `offense-read-add-${gone}`);
      if ((await order()).indexOf(gone) < 0) return 'add read did nothing';
      await openDetails(page, device, 'offense-qb-style');
      await page.locator(S('offense-qb-aggressiveness')).first().evaluate((el) => {
        el.value = '0.8';
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await frames(page);
      eq(await off(page, '(p) => p.offense.qb.aggressiveness'), 0.8, 'aggressiveness slider');
      await shot(page, device, outDir, 'qb');
      const run = await page.evaluate(() => { const G = window.__GL; G.dispatch(G.actions.runSim({ autoplay: false })); return G.getState().sim.error; });
      if (run) return `the engine rejected the edited read order: ${run}`;
      return null;
    },
  },
  {
    name: 'offense: legality checker - illegal formation is explained, blocks Run, sandbox allows it, one-tap fix',
    async run({ page, device, outDir }) {
      await resetPlay(page);
      await openPanel(page, device);
      await openSection(page, device, 'rules');
      const status = () => page.locator(S('offense-legality')).first().evaluate((e) => ({ legal: e.dataset.legal, blocked: e.dataset.blocked, text: e.textContent }));
      eq((await status()).legal, 'true', 'the default play is legal');
      // the same edit the field drag makes: X steps back off the line
      await page.evaluate(() => {
        const G = window.__GL;
        G.dispatch(G.actions.updatePlay((d) => { const x = d.offense.players.find((p) => p.id === 'X'); x.align = { dx: -2, dy: x.align.dy }; x.onLine = false; }));
      });
      await frames(page, 3);
      const bad = await status();
      eq([bad.legal, bad.blocked], ['false', 'true'], 'illegal formation reported');
      if (!/7|seven/i.test(await page.locator(S('offense-issue-0')).first().innerText())) return 'the violation is not explained';
      await shot(page, device, outDir, 'illegal');
      const run1 = await page.evaluate(() => { const G = window.__GL; G.dispatch(G.actions.runSim({ autoplay: false })); return G.getState().sim.error; });
      if (!run1) return 'an illegal formation ran without sandbox';
      await press(page, device, 'offense-sandbox');
      eq(await off(page, '(p) => p.offense.sandbox'), true, 'sandbox flag');
      eq((await status()).blocked, 'false', 'sandbox does not block');
      const run2 = await page.evaluate(() => { const G = window.__GL; G.dispatch(G.actions.runSim({ autoplay: false })); const s = G.getState().sim; return { error: s.error, frames: s.recording ? s.recording.frames.length : 0 }; });
      if (run2.error || run2.frames < 10) return `sandbox did not let the play run (${JSON.stringify(run2)})`;
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.setMode('design')));
      await frames(page);
      await press(page, device, 'offense-sandbox');
      eq(await off(page, '(p) => p.offense.sandbox'), false, 'sandbox off again');
      await press(page, device, 'offense-fix-0');
      const fixed = await status();
      eq([fixed.legal, await off(page, '(p, O) => O("X").onLine')], ['true', true], 'one-tap fix');
      await openDetails(page, device, 'offense-checklist');
      const rows = await page.locator(`${S('offense-checklist')} li`).count();
      if (rows !== 6) return `rule checklist has ${rows} rows`;
      return null;
    },
  },
  {
    name: 'offense: an edit changes what the engine records (same seed), and undo restores the play',
    async run({ page, device }) {
      await resetPlay(page);
      await openPanel(page, device);
      const rec = () => page.evaluate(() => {
        const G = window.__GL;
        G.dispatch(G.actions.runSim({ autoplay: false }));
        const s = G.getState().sim;
        const out = { error: s.error, seed: s.seed, sig: s.recording ? JSON.stringify(s.recording.frames).length + ':' + JSON.stringify(s.recording.frames[s.recording.frames.length - 1]) : null };
        G.dispatch(G.actions.setMode('design'));
        return out;
      });
      const a = await rec();
      const play0 = await page.evaluate(() => JSON.stringify(window.__GL.getState().play));
      await openSection(page, device, 'route');
      await press(page, device, 'offense-player-Z');
      await openDetails(page, device, 'offense-route-library');
      await press(page, device, 'offense-route-go');
      const b = await rec();
      if (a.error || b.error) return `run failed: ${a.error || b.error}`;
      if (a.seed !== b.seed) return 'seed changed';
      if (a.sig === b.sig) return 'the recording did not change after the route was changed';
      await page.evaluate(() => { const G = window.__GL; G.dispatch(G.actions.undo()); });
      await frames(page);
      const play1 = await page.evaluate(() => JSON.stringify(window.__GL.getState().play));
      if (play0 !== play1) return 'one undo did not restore the play';
      return null;
    },
  },
  {
    name: 'offense: touch targets and width inside the panel',
    async run({ page, device }) {
      await resetPlay(page);
      await openPanel(page, device);
      await press(page, device, 'offense-player-H');
      for (const s of ['rules', 'route', 'concept', 'motion', 'protection', 'qb']) await openSection(page, device, s);
      await press(page, device, 'offense-motion-jet');
      for (const d of ['offense-route-library', 'offense-checklist', 'offense-assignments', 'offense-qb-style']) await openDetails(page, device, d);
      const min = isMobile(device) ? 40 : 28;
      const res = await page.evaluate((minPx) => {
        const root = document.querySelector('[data-gl="offense-panel"]');
        const rr = root.getBoundingClientRect();
        const small = [];
        const wide = [];
        root.querySelectorAll('button, select, input, summary').forEach((e) => {
          const r = e.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) return;
          const name = e.dataset.gl || e.className;
          // a control may be narrow when its row (stepper, toggle + label) is tall enough to hit
          const hit = e.type === 'range' || e.type === 'number' ? e.parentElement.getBoundingClientRect() : r;
          if (hit.height < minPx - 0.5) small.push(`${name} ${Math.round(hit.width)}x${Math.round(hit.height)}`);
          if (r.right > rr.right + 1 || r.left < rr.left - 1) wide.push(`${name} ${Math.round(r.left)}..${Math.round(r.right)} outside ${Math.round(rr.left)}..${Math.round(rr.right)}`);
        });
        return { small, wide, scroll: root.scrollWidth - root.clientWidth, count: root.querySelectorAll('[data-gl]').length };
      }, min);
      if (res.small.length) return `controls under ${min}px tall: ${res.small.slice(0, 8).join(', ')}`;
      if (res.wide.length) return `controls outside the panel: ${res.wide.slice(0, 6).join(', ')}`;
      if (res.scroll > 1) return `the panel scrolls sideways by ${res.scroll}px`;
      await resetPlay(page);
      return null;
    },
  },
];
