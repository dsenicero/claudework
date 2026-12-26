// GRIDIRON LAB - browser checks for the "lab" feature (Coaching Lab + Developer diagnostics).
//   node scripts/build.mjs --out /tmp/gl-lab/index.html
//   node scripts/smoke.mjs --file /tmp/gl-lab/index.html --skip-core --checks tests/ui-lab/smoke.checks.mjs
// One page per device (desktop 1440x900 mouse, mobile 412x915 touch); real clicks / taps on data-gl selectors, results
// read through window.__GL. No check depends on the outcome of a particular seed.
// Screenshots: <outDir>/lab-<device>-<params|situation|diagnostics|checks>.png

import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { PARAM_DEFS } from '../../src/core/params.js';

let OUT = null;
const isMobile = (device) => device.name === 'mobile';
const sel = (id) => `[data-gl="${id}"]`;
const state = (page, pick) => page.evaluate(new Function(`return (${pick})(window.__GL.getState())`));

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

async function setRange(page, id, value) {
  const loc = page.locator(sel(id)).first();
  await loc.scrollIntoViewIfNeeded();
  await loc.fill(String(value)); // fires input + change, like releasing the slider at that value
  await frames(page);
}

async function shot(page, device, name) {
  if (!OUT) return;
  await mkdir(OUT, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, `lab-${device.name}-${name}.png`) });
}

async function openPanel(page, device, id) {
  await page.evaluate(({ id: panel, mobile }) => {
    const g = window.__GL;
    if (mobile) g.dispatch(g.actions.openSheet('more', 'full', panel));
    else {
      g.dispatch(g.actions.setActivePanel(panel === 'lab' ? 'right' : 'bottom', panel));
      if (panel !== 'lab') g.dispatch(g.actions.setUi({ bottomSize: 'l' }));
    }
  }, { id, mobile: isMobile(device) });
  await frames(page, 4);
  await page.waitForSelector(sel(id === 'lab' ? 'lab-panel' : 'lab-diagnostics'), { state: 'visible' });
}

async function noSidewaysScroll(page) {
  const r = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
  return r.doc > r.win + 1 ? `page scrolls sideways (${r.doc} > ${r.win})` : null;
}

/** Elements matching `selector` that are visible and smaller than 40 px in height (touch targets). */
async function smallTargets(page, selector) {
  return page.evaluate((s) => {
    const bad = [];
    for (const el of document.querySelectorAll(s)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.height < 39.5) bad.push(`${el.dataset.gl || el.className} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return bad;
  }, selector);
}

export const checks = [
  {
    name: 'lab: feature registered, both panels exist',
    run: async ({ page, outDir }) => {
      OUT = outDir || null;
      const r = await page.evaluate(() => ({ f: window.__GL.features, e: window.__GL.featureErrors, p: window.__GL.listPanels().map((x) => `${x.id}:${x.mobileTab}`) }));
      if (!r.f.includes('lab')) return `lab did not register: ${JSON.stringify(r.e)}`;
      for (const id of ['lab:more', 'lab-diagnostics:more']) if (!r.p.includes(id)) return `panel ${id} missing (${r.p.join(', ')})`;
      return null;
    },
  },
  {
    name: 'lab: every engine parameter has a slider, a reset and an explanation',
    run: async ({ page, device }) => {
      await openPanel(page, device, 'lab');
      const found = await page.evaluate((keys) => keys.map((k) => {
        const row = document.querySelector(`[data-gl="lab-param-row-${k}"]`);
        const range = document.querySelector(`[data-gl="lab-param-${k}"]`);
        const reset = document.querySelector(`[data-gl="lab-param-reset-${k}"]`);
        const plain = row ? row.querySelector('.gl-lab__plain') : null;
        const mark = row ? row.querySelector('.gl-lab__default') : null;
        return { k, ok: !!(row && range && range.type === 'range' && reset && mark && plain && plain.textContent.length > 30), min: range ? Number(range.min) : null, max: range ? Number(range.max) : null, val: range ? Number(range.value) : null };
      }), PARAM_DEFS.map((d) => d.key));
      for (const d of PARAM_DEFS) {
        const f = found.find((x) => x.k === d.key);
        if (!f.ok) return `${d.key}: slider row incomplete`;
        if (f.min !== d.min || f.max !== d.max || Math.abs(f.val - d.default) > 1e-9) return `${d.key}: slider ${f.min}..${f.max} at ${f.val}, engine ${d.min}..${d.max} default ${d.default}`;
      }
      await shot(page, device, 'params');
      return noSidewaysScroll(page);
    },
  },
  {
    name: 'lab: a slider writes play.params, shows as changed, and Reset restores the default',
    run: async ({ page, device }) => {
      await setRange(page, 'lab-param-topSpeedScale', 1.2);
      if (await state(page, '(s) => s.play.params.topSpeedScale') !== 1.2) return 'play.params.topSpeedScale is not 1.2';
      const changed = await page.evaluate(() => document.querySelector('[data-gl="lab-param-row-topSpeedScale"]').classList.contains('is-changed'));
      if (!changed) return 'row not marked as changed';
      const badge = await page.locator(`${sel('lab-group-physics')} .gl-section__badge`).textContent();
      if (!/1 changed/.test(badge)) return `group badge says "${badge}"`;
      if (isMobile(device)) {
        const bad = await smallTargets(page, '.gl-lab button, .gl-lab input[type="range"], .gl-lab input[type="number"], .gl-lab input[type="text"]');
        if (bad.length) return `touch targets under 40 px: ${bad.slice(0, 6).join('; ')}`;
      }
      await press(page, device, sel('lab-param-reset-topSpeedScale'));
      if (await state(page, '(s) => Object.keys(s.play.params).length') !== 0) return 'Reset did not clear play.params';
      await setRange(page, 'lab-param-gravity', 12);
      await setRange(page, 'lab-param-accelScale', 1.3);
      await press(page, device, sel('lab-param-reset-all'));
      if (await state(page, '(s) => Object.keys(s.play.params).length') !== 0) return 'Reset all did not clear play.params';
      if (await state(page, '(s) => s.history.undo.length') < 4) return 'slider edits are not undoable';
      return null;
    },
  },
  {
    name: 'lab: search filters the sliders; wind effect says it is inactive while the wind is calm',
    run: async ({ page, device }) => {
      const box = page.locator(sel('lab-param-search'));
      await box.scrollIntoViewIfNeeded();
      await box.fill('wind effect');
      await frames(page);
      const visible = await page.evaluate(() => [...document.querySelectorAll('[data-gl^="lab-param-row-"]')].filter((r) => r.offsetParent !== null).map((r) => r.dataset.key));
      if (visible.length !== 1 || visible[0] !== 'windEffect') return `search "wind effect" shows ${visible.join(', ')}`;
      const note = page.locator(sel('lab-param-inactive-windEffect'));
      if (!(await note.isVisible())) return 'no "wind is calm" note on the wind effect slider';
      await box.fill('');
      await frames(page);
      void device;
      return null;
    },
  },
  {
    name: 'lab: on a replay a slider change re-runs the SAME seed and really changes the recording',
    run: async ({ page, device }) => {
      await press(page, device, sel('run'));
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.togglePlay(false)));
      const before = await page.evaluate(() => { const s = window.__GL.getState(); return { runId: s.sim.runId, seed: s.sim.seed, n: s.sim.recording.frames.length, last: JSON.stringify(s.sim.recording.frames[60].p) }; });
      await setRange(page, 'lab-param-topSpeedScale', 0.8);
      const after = await page.evaluate(() => { const s = window.__GL.getState(); return { runId: s.sim.runId, seed: s.sim.seed, stale: s.sim.stale, mode: s.mode, p: s.sim.play.params.topSpeedScale, last: JSON.stringify(s.sim.recording.frames[60].p) }; });
      if (after.runId !== before.runId + 1) return `expected one re-run, runId ${before.runId} -> ${after.runId}`;
      if (after.seed !== before.seed) return `seed changed ${before.seed} -> ${after.seed}`;
      if (after.stale || after.mode !== 'replay') return `after re-run: stale=${after.stale} mode=${after.mode}`;
      if (after.p !== 0.8) return 'the simulated play does not carry the slider value';
      if (after.last === before.last) return 'slower players, identical frame: the parameter did not reach the engine';
      await press(page, device, sel('lab-param-reset-all'));
      return null;
    },
  },
  {
    name: 'lab: situation editor - presets, down, distance, hash, clock, wind all write play.situation',
    run: async ({ page, device }) => {
      await press(page, device, sel('lab-tab-situation'));
      await press(page, device, sel('lab-preset-red_zone'));
      let s = await state(page, '(s) => s.play.situation');
      if (s.losX !== 95 || s.down !== 1 || s.distance !== 10) return `red zone preset gave ${JSON.stringify(s)}`;
      if ((await page.locator(sel('lab-preset-red_zone')).getAttribute('aria-pressed')) !== 'true') return 'active preset is not highlighted';
      await press(page, device, sel('lab-sit-down-3'));
      await press(page, device, `${sel('lab-sit-distance')} button >> nth=1`);
      await press(page, device, sel('lab-sit-hash-L'));
      await press(page, device, sel('lab-sit-quarter-4'));
      await setRange(page, 'lab-sit-clock', 120);
      await press(page, device, `${sel('lab-sit-score')} button >> nth=0`);
      await setRange(page, 'lab-sit-wind-x', 12);
      await setRange(page, 'lab-sit-yard', 60);
      s = await state(page, '(s) => s.play.situation');
      if (s.down !== 3) return `down ${s.down}`;
      if (s.distance !== 11) return `distance ${s.distance}`;
      if (Math.abs(s.ballY - 29.75) > 0.01) return `ballY ${s.ballY}`;
      if (s.quarter !== 4 || s.clockSec !== 120 || s.scoreDiff !== -1) return `clock/score ${s.quarter} ${s.clockSec} ${s.scoreDiff}`;
      if (Math.abs(s.weather.windX - 12 * 1760 / 3600) > 1e-6) return `windX ${s.weather.windX}`;
      if (s.losX !== 70) return `losX ${s.losX}`;
      const text = await page.locator(sel('lab-sit-summary')).textContent();
      if (!/3rd & 11 at OPP 40, left hash/.test(text) || !/12 mph tailwind/.test(text)) return `summary reads "${text}"`;
      const fx = await page.locator(sel('lab-sit-effects')).textContent();
      if (!/pressing/.test(fx) || !/sideline/.test(fx)) return `late-game effects read "${fx}"`;
      if (await state(page, '(s) => s.sim.stale') !== false) return 'situation edits on a replay did not re-run';
      if (await page.locator(`${sel('lab-sit-informational')} input, ${sel('lab-sit-informational')} button`).count() !== 0) return 'informational fields must not have controls';
      await shot(page, device, 'situation');
      if (isMobile(device)) {
        const bad = await smallTargets(page, '.gl-lab__situation button, .gl-lab__situation input[type="range"]');
        if (bad.length) return `touch targets under 40 px: ${bad.slice(0, 6).join('; ')}`;
      }
      // with wind set, the wind-effect slider is live
      await press(page, device, sel('lab-tab-params'));
      if (await page.locator(sel('lab-param-inactive-windEffect')).isVisible()) return 'wind effect still says inactive with a 12 mph wind';
      await press(page, device, sel('lab-open-situation'));
      if (!(await page.locator(sel('lab-sit-summary')).isVisible())) return '"Set wind and fatigue" did not open the Situation view';
      await press(page, device, sel('lab-sit-weather-reset'));
      if (await state(page, '(s) => s.play.situation.weather.windX') !== 0) return 'Calm and dry did not clear the wind';
      return noSidewaysScroll(page);
    },
  },
  {
    name: 'lab: seed controls - set, new, lock',
    run: async ({ page, device }) => {
      const input = page.locator(sel('lab-seed'));
      await input.scrollIntoViewIfNeeded();
      await input.fill('777');
      await input.press('Enter');
      await input.blur();
      await frames(page);
      if (await state(page, '(s) => s.play.seed') !== 777) return 'seed input did not set play.seed';
      await press(page, device, sel('lab-seed-new'));
      const fresh = await state(page, '(s) => s.play.seed');
      if (fresh === 777) return 'New seed did not change the seed';
      // locked (default): Run keeps the seed
      await press(page, device, sel('run'));
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.togglePlay(false)));
      if (await state(page, '(s) => s.sim.seed') !== fresh) return 'locked Run did not use the seed shown';
      await press(page, device, sel('lab-seed-lock'));
      if (await state(page, '(s) => s.ui.seedLock') !== false) return 'lock toggle did not unlock';
      if (!/Unlocked/.test(await page.locator(sel('lab-seed-note')).textContent())) return 'lock explanation did not change';
      await press(page, device, sel('run'));
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.togglePlay(false)));
      const st = await state(page, '(s) => ({ play: s.play.seed, sim: s.sim.seed, stale: s.sim.stale })');
      if (st.play === fresh || st.sim !== st.play || st.stale) return `unlocked Run: ${JSON.stringify(st)} (was ${fresh})`;
      await press(page, device, sel('lab-seed-lock'));
      if (await state(page, '(s) => s.ui.seedLock') !== true) return 'lock toggle did not lock again';
      await press(page, device, sel('run'));
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.togglePlay(false)));
      if (await state(page, '(s) => s.play.seed') !== st.play) return 'locked again, but Run changed the seed';
      return null;
    },
  },
  {
    name: 'lab: diagnostics follow the replay cursor (states, assignments, QB scores, transitions)',
    run: async ({ page, device }) => {
      await openPanel(page, device, 'lab-diagnostics');
      await page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.setMode('replay')); g.dispatch(g.actions.setReplayTick(90)); });
      await frames(page, 4);
      const rows = await page.evaluate(() => [...document.querySelectorAll('[data-gl="lab-diag-players"] tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent)));
      if (rows.length !== 22) return `players table has ${rows.length} rows`;
      const expect = await page.evaluate(() => { const s = window.__GL.getState(); const r = s.sim.recording; const f = r.frames[90]; return r.meta.playerIds.map((id, i) => [id, r.meta.states[f.p[i * r.meta.stride + 5]].replace(/_/g, ' ')]); });
      for (let i = 0; i < 22; i++) if (rows[i][0] !== expect[i][0] || rows[i][2] !== expect[i][1]) return `row ${i}: table ${rows[i][0]}/${rows[i][2]}, recording ${expect[i].join('/')}`;
      if (!rows.some((r) => /^Zone|^Man|^Match|^Rush|^Blitz/.test(r[3]))) return 'no defensive assignment text';
      if (!/tick 90 /.test(await page.locator(sel('lab-diag-where')).textContent())) return 'cursor line does not show tick 90';
      const cand = await page.locator(`${sel('lab-diag-candidates')} tbody tr`).count();
      if (cand < 3) return `candidate table has ${cand} rows`;
      const evals = await page.locator(`${sel('lab-diag-evals')} tbody tr`).count();
      const expectEvals = await page.evaluate(() => window.__GL.getState().sim.events.filter((e) => e.actor === 'QB' && e.target && e.data && typeof e.data.score === 'number').length);
      if (evals !== expectEvals) return `evaluation table has ${evals} rows, the event log has ${expectEvals} scored decisions`;
      if (evals > 0) {
        await press(page, device, `${sel('lab-diag-evals')} tbody tr >> nth=0`);
        const t = await page.evaluate(() => { const s = window.__GL.getState(); const e = s.sim.events.find((x) => x.actor === 'QB' && x.target && x.data && typeof x.data.score === 'number'); return [s.replay.tick, e.tick]; });
        if (t[0] !== t[1]) return `tapping an evaluation moved the replay to ${t[0]}, expected ${t[1]}`;
      }
      await press(page, device, sel('lab-diag-team-D'));
      if (await page.locator(`${sel('lab-diag-players')} tbody tr`).count() !== 11) return 'Defense filter does not show 11 rows';
      await press(page, device, `${sel('lab-diag-players')} tbody tr >> nth=4`);
      const selId = await state(page, '(s) => s.selection.playerId');
      if (!selId) return 'tapping a player row did not select him';
      await press(page, device, sel('lab-diag-team-all'));
      await press(page, device, `${sel('lab-diag-sec-transitions')} .gl-section__head`);
      await page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.setReplayTick(g.getState().sim.recording.frames.length - 1)); });
      await frames(page, 4);
      const tr = await page.locator(`${sel('lab-diag-transitions')} tbody tr`).count();
      if (tr < 10) return `transition list has ${tr} rows at the end of the play`;
      await press(page, device, sel('lab-diag-trans-selected'));
      const mine = await page.evaluate(() => [...document.querySelectorAll('[data-gl="lab-diag-transitions"] tbody tr')].map((r) => r.children[1].textContent));
      if (mine.some((id) => id !== selId)) return `"Selected player" shows other players: ${mine.join(',')}`;
      await press(page, device, sel('lab-diag-trans-all'));
      await press(page, device, `${sel('lab-diag-sec-perception')} .gl-section__head`);
      const perc = await page.evaluate(() => [...document.querySelectorAll('[data-gl="lab-diag-perception"] tbody tr')].map((r) => r.children[2].textContent));
      if (perc.length !== 22 || !perc.every((t) => /^\d+ ms \(\d+ ticks\)$/.test(t))) return `perception table: ${perc.length} rows, first "${perc[0]}"`;
      await page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.setReplayTick(90)); });
      await shot(page, device, 'diagnostics');
      return noSidewaysScroll(page);
    },
  },
  {
    name: 'lab: frame timing, benchmark, determinism self-check, integrity quick-check, slider check',
    run: async ({ page, device }) => {
      await page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.togglePlay(true)); });
      await page.waitForFunction(() => /^\d/.test(document.querySelector('[data-gl="lab-diag-fps"]').textContent) && Number(document.querySelector('[data-gl="lab-diag-frames"]').textContent) > 0, null, { timeout: 8000 });
      await page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.togglePlay(false)); });
      const simMs = await page.locator(sel('lab-diag-sim-ms')).textContent();
      if (!/ms for \d+ ticks/.test(simMs)) return `sim timing reads "${simMs}"`;
      const frameMs = await page.locator(sel('lab-diag-frame-ms')).textContent();
      if (!/^\d+\.\d\d ms$/.test(frameMs)) return `frame timing reads "${frameMs}"`;

      const recBefore = await page.evaluate(() => JSON.stringify(window.__GL.getState().sim.recording).length);
      await press(page, device, sel('lab-diag-determinism'));
      await page.waitForFunction(() => ['pass', 'fail'].includes(document.querySelector('[data-gl="lab-diag-determinism-result"]').dataset.status), null, { timeout: 30000 });
      const det = await page.locator(sel('lab-diag-determinism-result')).textContent();
      if (!/^PASS/.test(det) || !/fingerprint [0-9a-f]{8} both times/.test(det)) return `determinism: ${det}`;

      await press(page, device, sel('lab-diag-integrity'));
      await page.waitForFunction(() => ['pass', 'fail'].includes(document.querySelector('[data-gl="lab-diag-integrity-result"]').dataset.status), null, { timeout: 60000 });
      const items = await page.evaluate(() => [...document.querySelectorAll('[data-gl^="lab-diag-check-"]')].map((li) => `${li.dataset.gl.slice(15)}=${li.dataset.status}: ${li.querySelector('.gl-labdiag__detail').textContent}`));
      const failed = items.filter((t) => /=fail|=pending|=idle/.test(t));
      if (items.length !== 7 || failed.length) return `integrity: ${failed.join(' | ') || `${items.length} items`}`;
      if (!items.some((t) => /^replay-read-only=pass: The recording on screen/.test(t))) return `replay check did not use the recording on screen: ${items[2]}`;

      await press(page, device, sel('lab-diag-benchmark'));
      await page.waitForFunction(() => document.querySelector('[data-gl="lab-diag-benchmark-result"]').dataset.done === '1', null, { timeout: 90000 });
      const bench = await page.locator(sel('lab-diag-benchmark-result')).textContent();
      if (!/^\d+\.\d ms per play, \d+ plays per second \(30 plays/.test(bench)) return `benchmark reads "${bench}"`;

      await press(page, device, sel('lab-diag-sliders'));
      await page.waitForFunction(() => ['pass', 'skip', 'fail'].includes(document.querySelector('[data-gl="lab-diag-sliders-result"]').dataset.status), null, { timeout: 180000 });
      const sliderRows = await page.evaluate(() => [...document.querySelectorAll('[data-gl="lab-diag-sliders-table"] tbody tr')].map((r) => [...r.children].map((td) => td.textContent)));
      if (sliderRows.length !== PARAM_DEFS.length) return `slider check listed ${sliderRows.length} of ${PARAM_DEFS.length} sliders`;
      if (sliderRows.some((r) => r[1] === 'Error')) return `slider check error: ${sliderRows.find((r) => r[1] === 'Error').join(' ')}`;
      const live = sliderRows.filter((r) => r[1] === 'Live').length;
      if (live < 20) return `only ${live} sliders changed the play`;

      const recAfter = await page.evaluate(() => JSON.stringify(window.__GL.getState().sim.recording).length);
      if (recAfter !== recBefore) return 'the self-checks changed the recording on screen';
      if (await state(page, '(s) => s.sim.stale') !== false) return 'the self-checks edited the play';
      await page.locator(sel('lab-diag-integrity-result')).scrollIntoViewIfNeeded();
      await shot(page, device, 'checks');
      if (isMobile(device)) {
        const bad = await smallTargets(page, '.gl-labdiag button');
        if (bad.length) return `touch targets under 40 px: ${bad.slice(0, 6).join('; ')}`;
      }
      return noSidewaysScroll(page);
    },
  },
];
