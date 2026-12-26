// Optimizer + defensive counterplay - browser checks. Run with:
//   node scripts/build.mjs --out /tmp/gl-optimizer/index.html
//   node scripts/smoke.mjs --file /tmp/gl-optimizer/index.html --skip-core --checks tests/analysis-optimizer/smoke.checks.mjs
// Desktop 1440x900 (mouse) and mobile 412x915 (touch). Screenshots: <outDir>/optimizer-<device>-<step>.png.
// No check depends on which variation or call wins: the checks look at the machinery (progress, cancel, the page
// staying responsive, both numbers shown, Apply being one undoable edit), never at an outcome of the simulation.

import path from 'node:path';
import { mkdir } from 'node:fs/promises';

const isMobile = (device) => device.name === 'mobile';
const sel = (id) => `[data-gl="${id}"]`;
/** Longest gap between two animation frames that still counts as "the page did not freeze". */
const MAX_FRAME_GAP_MS = 400;

async function press(page, device, id) {
  const loc = page.locator(sel(id)).first();
  await loc.scrollIntoViewIfNeeded();
  if (isMobile(device)) await loc.tap();
  else await loc.click();
  await page.waitForTimeout(80);
}

async function shot(page, device, outDir, name, id) {
  if (!outDir) return;
  await mkdir(outDir, { recursive: true });
  if (id) await page.locator(sel(id)).first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(outDir, `optimizer-${device.name}-${name}.png`) });
}

async function openPanel(page, device) {
  await page.evaluate((mobile) => {
    const g = window.__GL;
    if (mobile) g.dispatch(g.actions.openSheet('analyze', 'full', 'optimizer'));
    else {
      g.dispatch(g.actions.setActivePanel('bottom', 'optimizer'));
      g.dispatch(g.actions.setUi({ bottomSize: 'l' }));
    }
  }, isMobile(device));
  await page.waitForSelector(sel('optimizer-panel'), { state: 'visible' });
}

/** Start recording the longest gap between animation frames (the page's own heartbeat). */
const watchFrames = (page) => page.evaluate(() => {
  const w = { max: 0, last: performance.now(), on: true, frames: 0 };
  window.__optFrames = w;
  const tick = (t) => {
    if (!w.on) return;
    w.max = Math.max(w.max, t - w.last);
    w.last = t;
    w.frames++;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});

const stopFrames = (page) => page.evaluate(() => {
  const w = window.__optFrames;
  w.on = false;
  return { max: Math.round(w.max), frames: w.frames };
});

const slot = (page, key) => page.evaluate((k) => {
  const s = window.__GL.optimizer.state[k];
  const r = s.result;
  return {
    status: s.status, done: s.done, total: s.total, mode: s.mode, error: s.error,
    plays: r ? r.plays : 0, complete: r ? r.complete : false, cancelled: r ? r.cancelled : false,
    ranked: r ? r.ranked.length : 0, simulated: r ? r.ranked.filter((x) => x.train.n > 0).length : 0,
    retested: r ? r.ranked.filter((x) => x.heldOut).length : 0, headline: r ? r.headline : '',
    trainSeeds: r ? r.seeds.trainSeeds : [], heldOutSeeds: r ? r.seeds.heldOutSeeds : [],
  };
}, key);

const waitStatus = (page, key, statuses, timeout) => page.waitForFunction(([k, list]) => list.includes(window.__GL.optimizer.state[k].status), [key, statuses], { timeout: timeout || 240000, polling: 100 });

export const checks = [
  {
    name: 'optimizer: registered, panel mounts, labelled as simulated estimates, counts the legal variations',
    run: async ({ page, device, outDir }) => {
      const reg = await page.evaluate(() => ({ on: window.__GL.features.includes('optimizer'), errors: window.__GL.featureErrors.filter((e) => e.feature === 'optimizer'), hook: !!window.__GL.optimizer }));
      if (!reg.on || reg.errors.length || !reg.hook) return `feature not registered: ${JSON.stringify(reg)}`;
      await openPanel(page, device);
      const note = await page.locator(sel('optimizer-estimate-note')).innerText();
      if (!/Simulated estimates/.test(note) || !/held-out/.test(note) || !/NFL statistic/.test(note)) return `the estimates banner is missing or incomplete: ${note}`;
      await page.waitForFunction((s) => /legal single changes/.test(document.querySelector(s).textContent), sel('optimizer-plan'), { timeout: 10000 });
      const plan = await page.locator(sel('optimizer-plan')).innerText();
      const m = /^([\d,]+) legal single changes to try against 1 coverage: about ([\d,]+) simulations/.exec(plan);
      if (!m || Number(m[1].replace(/,/g, '')) < 20) return `unexpected plan line: ${plan}`;
      if (!/defensive changes to try/.test(await page.locator(sel('optimizer-def-plan')).innerText())) return 'the defensive plan line is missing';
      for (const id of ['optimizer-objective', 'optimizer-budget-quick', 'optimizer-budget-standard', 'optimizer-budget-deep', 'optimizer-opponent-own', 'optimizer-opponent-mix', 'optimizer-run', 'optimizer-def-run']) {
        if (!(await page.locator(sel(id)).count())) return `control missing: ${id}`;
      }
      if (await page.locator(sel('optimizer-cancel')).isVisible()) return 'Cancel is visible although nothing runs';
      // nothing overflows the panel sideways (phone especially)
      const wide = await page.evaluate((s) => {
        const el = document.querySelector(s);
        return el.scrollWidth - el.clientWidth;
      }, sel('optimizer-panel'));
      if (wide > 2) return `the panel scrolls sideways by ${wide}px`;
      await shot(page, device, outDir, '1-setup');
      return null;
    },
  },
  {
    name: 'optimizer: every setup control changes what is searched (objective, budget, coverage mix, kinds of change)',
    run: async ({ page, device }) => {
      const planNumbers = async () => {
        await page.waitForTimeout(600);
        await page.waitForFunction((s) => /legal single changes|No legal variation/.test(document.querySelector(s).textContent), sel('optimizer-plan'), { timeout: 10000 });
        const t = await page.locator(sel('optimizer-plan')).innerText();
        const m = /^([\d,]+) legal single changes to try against (\d+) coverages?: about ([\d,]+) simulations/.exec(t);
        return m ? { variations: Number(m[1].replace(/,/g, '')), scenarios: Number(m[2]), plays: Number(m[3].replace(/,/g, '')) } : { variations: 0, scenarios: 0, plays: 0 };
      };
      const base = await planNumbers();
      // budget
      await press(page, device, 'optimizer-budget-standard');
      const std = await planNumbers();
      if (!(std.plays > base.plays)) return `Standard is not a bigger search than Quick: ${JSON.stringify([base, std])}`;
      await press(page, device, 'optimizer-budget-quick');
      // kinds of change
      await press(page, device, 'optimizer-kind-concept');
      const fewer = await planNumbers();
      if (!(fewer.variations < base.variations)) return `switching the concept changes off did not remove variations: ${JSON.stringify([base, fewer])}`;
      await press(page, device, 'optimizer-kind-concept');
      // coverage mix
      await press(page, device, 'optimizer-opponent-mix');
      const mix = await planNumbers();
      if (mix.scenarios < 2 || !(mix.plays > base.plays)) return `the coverage mix did not add scenarios: ${JSON.stringify(mix)}`;
      const opts = await page.evaluate(() => window.__GL.optimizer.optionsFor('offense'));
      if (!Array.isArray(opts.coverages) || opts.coverages.length !== mix.scenarios) return `the mix is not what the search is handed: ${JSON.stringify(opts)}`;
      const first = opts.coverages[0].id;
      await press(page, device, `optimizer-cov-${first}`);
      const less = await planNumbers();
      if (less.scenarios !== mix.scenarios - 1) return `removing a coverage chip did not shrink the mix: ${JSON.stringify(less)}`;
      await press(page, device, `optimizer-cov-${first}`);
      await press(page, device, 'optimizer-opponent-own');
      // objective
      await page.locator(`${sel('optimizer-objective')} select, select${sel('optimizer-objective')}`).first().selectOption('completion');
      await page.waitForTimeout(120);
      const obj = await page.evaluate(() => window.__GL.optimizer.optionsFor('offense').objective);
      if (obj !== 'completion') return `the objective select did not change the search objective: ${obj}`;
      if (!/completion/i.test(await page.locator(sel('optimizer-objective-doc')).innerText())) return 'the objective is not explained';
      await page.locator(`${sel('optimizer-objective')} select, select${sel('optimizer-objective')}`).first().selectOption('yards');
      await page.waitForTimeout(120);
      return null;
    },
  },
  {
    name: 'optimizer: a running search shows progress, never freezes the page, and Cancel keeps the partial result',
    run: async ({ page, device, outDir }) => {
      await openPanel(page, device);
      await watchFrames(page);
      await press(page, device, 'optimizer-run');
      await page.waitForFunction(() => window.__GL.optimizer.state.offense.done >= 60, null, { timeout: 120000, polling: 50 });
      if (!(await page.locator(sel('optimizer-cancel')).isVisible())) return 'Cancel is not shown while the search runs';
      if (!(await page.locator(sel('optimizer-run')).isDisabled())) return 'Run is not disabled while the search runs';
      const status = await page.locator(sel('optimizer-status')).innerText();
      if (!/\d+ of about [\d,]+ simulations/.test(status)) return `no progress text: ${status}`;
      await shot(page, device, outDir, '2-running', 'optimizer-status');
      await press(page, device, 'optimizer-cancel');
      await waitStatus(page, 'offense', ['cancelled', 'done', 'error'], 20000);
      const frames = await stopFrames(page);
      const s = await slot(page, 'offense');
      if (s.status !== 'cancelled') return `expected a cancelled search, got ${JSON.stringify({ status: s.status, error: s.error })}`;
      if (!(s.plays >= 60) || s.complete || !s.cancelled) return `the partial result is wrong: ${JSON.stringify(s)}`;
      if (s.simulated === 0) return 'a cancelled search shows no simulated variation';
      if (s.retested !== 0) return 'a search cancelled during training claims held-out numbers';
      if (!/^Cancelled after \d+ simulations/.test(s.headline) || !/not validated/.test(s.headline)) return `the cancelled headline does not say what it is: ${s.headline}`;
      if (frames.max > MAX_FRAME_GAP_MS) return `the page froze for ${frames.max} ms during the search (${frames.frames} frames, ${s.mode})`;
      if (!(await page.locator(sel('optimizer-results')).isVisible())) return 'the partial ranking is not shown';
      await shot(page, device, outDir, '3-cancelled', 'optimizer-headline');
      return null;
    },
  },
  {
    name: 'optimizer: without workers the search runs in slices on the page and still does not freeze it',
    run: async ({ page, device }) => {
      await page.evaluate(() => {
        window.__optWorker = window.Worker;
        window.Worker = undefined;
      });
      try {
        await watchFrames(page);
        await press(page, device, 'optimizer-run');
        await page.waitForFunction(() => window.__GL.optimizer.state.offense.done >= 40, null, { timeout: 120000, polling: 50 });
        const mode = await page.evaluate(() => window.__GL.optimizer.state.offense.mode);
        await press(page, device, 'optimizer-cancel');
        await waitStatus(page, 'offense', ['cancelled', 'done', 'error'], 20000);
        const frames = await stopFrames(page);
        if (mode !== 'main') return `expected the main-thread fallback, got mode ${mode}`;
        if (!/on this page/.test(await page.locator(sel('optimizer-status')).innerText()) && (await slot(page, 'offense')).status !== 'cancelled') return 'the fallback is not announced';
        if (frames.max > MAX_FRAME_GAP_MS) return `the page froze for ${frames.max} ms in the main-thread fallback (${frames.frames} frames)`;
      } finally {
        await page.evaluate(() => { window.Worker = window.__optWorker; });
      }
      return null;
    },
  },
  {
    name: 'optimizer: a finished search reports training AND held-out numbers on disjoint seeds; Apply is one undoable edit',
    run: async ({ page, device, outDir }) => {
      await watchFrames(page);
      await press(page, device, 'optimizer-run');
      await waitStatus(page, 'offense', ['done', 'error', 'cancelled']);
      const frames = await stopFrames(page);
      const s = await slot(page, 'offense');
      if (s.status !== 'done' || !s.complete) return `the search did not finish: ${JSON.stringify({ status: s.status, error: s.error })}`;
      if (frames.max > MAX_FRAME_GAP_MS) return `the page froze for ${frames.max} ms during the full search (${s.mode})`;
      if (s.retested < 1) return 'nothing was re-tested on held-out seeds';
      const train = new Set(s.trainSeeds);
      if (s.heldOutSeeds.length === 0 || s.heldOutSeeds.some((x) => train.has(x))) return 'held-out seeds are not disjoint from the training seeds';
      // row 1 carries both numbers, the interval and a plain-English verdict
      const row = page.locator(sel('optimizer-row-1'));
      const text = await row.innerText();
      if (!/on training \(\d+ seeds?\)/.test(text)) return `row 1 has no training number: ${text}`;
      if (!/\+\/- [\d.]+ on held-out \(\d+ seeds?\)/.test(text)) return `row 1 has no held-out number with its interval: ${text}`;
      if (!/Holds up|Within the noise|Did not hold up/.test(text)) return `row 1 has no verdict: ${text}`;
      if (!/current play first; \d+ paired seeds/.test(text)) return `row 1 has no measured before / after line: ${text}`;
      if (!/Simulated estimates/.test(await page.locator(sel('optimizer-caveat')).innerText())) return 'the result carries no caveat';
      // a result the engine made implausibly good says so on its row (whether there is one depends on the seeds)
      const warned = await page.evaluate(() => window.__GL.optimizer.state.offense.result.ranked.slice(0, 8).filter((r) => r.warning).map((r) => r.rank));
      for (const rk of warned) {
        if (!/Too good to be true/.test(await page.locator(sel(`optimizer-warning-${rk}`)).innerText())) return `row ${rk} does not show its plausibility warning`;
      }
      if (!/Current play - .* training seeds, .* held-out seeds/.test(await page.locator(sel('optimizer-baseline')).innerText())) return 'the baseline line is missing';
      await shot(page, device, outDir, '4-results', 'optimizer-headline');
      await shot(page, device, outDir, '5-table', 'optimizer-row-1');

      // Apply: the live offense becomes exactly the variation that was simulated; one Undo brings the old play back.
      const before = await page.evaluate(() => ({ offense: JSON.stringify(window.__GL.getState().play.offense), undo: window.__GL.getState().history.undo.length }));
      await press(page, device, 'optimizer-apply-1');
      const after = await page.evaluate(() => {
        const g = window.__GL;
        const r = g.optimizer.state.offense.result.ranked[0];
        const strip = (o) => JSON.stringify(o, (k, v) => (k === 'notes' ? undefined : v));
        return { offense: JSON.stringify(g.getState().play.offense), same: strip(g.getState().play.offense) === strip(r.play.offense), undo: g.getState().history.undo.length, stale: g.optimizer.isStale('offense', g.getState().play) };
      });
      if (after.offense === before.offense) return 'Apply did not change the play';
      if (!after.same) return 'the applied play is not the variation that was simulated';
      if (after.undo !== before.undo + 1) return `Apply is not exactly one undo step (${before.undo} -> ${after.undo})`;
      if (!after.stale) return 'the result is not marked stale after the play changed';
      await page.waitForTimeout(150);
      if (!(await page.locator(sel('optimizer-stale')).isVisible())) return 'the stale warning is not shown';
      if (!(await page.locator(sel('optimizer-apply-1')).isDisabled())) return 'Apply stays enabled on a stale result';
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.undo()));
      await page.waitForTimeout(150);
      const undone = await page.evaluate(() => JSON.stringify(window.__GL.getState().play.offense));
      if (undone !== before.offense) return 'Undo did not bring the old play back';
      if (await page.locator(sel('optimizer-stale')).isVisible()) return 'the stale warning stays after Undo';
      return null;
    },
  },
  {
    name: 'optimizer: "Send to What-If as B" keeps the current play as A and loads the variation as B',
    run: async ({ page, device, outDir }) => {
      if (!(await page.locator(sel('optimizer-whatif-1')).count())) return 'the What-If button is missing although the What-If lab is registered';
      const before = await page.evaluate(() => JSON.stringify(window.__GL.getState().play.offense));
      await press(page, device, 'optimizer-whatif-1');
      await page.waitForTimeout(300);
      const st = await page.evaluate(() => {
        const g = window.__GL;
        const s = g.getState();
        return { a: s.whatif && s.whatif.a ? JSON.stringify(s.whatif.a.play.offense) : null, b: JSON.stringify(s.play.offense), panel: !!document.querySelector('[data-gl="whatif-panel"]') };
      });
      if (st.a !== before) return 'play A is not the play as it was';
      if (st.b === before) return 'play B is not the variation';
      if (!st.panel || !(await page.locator(sel('whatif-panel')).isVisible())) return 'the What-If panel was not opened';
      await shot(page, device, outDir, '6-whatif');
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.undo()));
      await page.waitForTimeout(100);
      if ((await page.evaluate(() => JSON.stringify(window.__GL.getState().play.offense))) !== before) return 'Undo did not bring the play back after the hand-over';
      return null;
    },
  },
  {
    name: 'optimizer: best defensive answers - every coverage is tried, reasons are measured, Apply sets the call (undoable)',
    run: async ({ page, device, outDir }) => {
      await openPanel(page, device);
      await watchFrames(page);
      await press(page, device, 'optimizer-def-run');
      await waitStatus(page, 'defense', ['done', 'error', 'cancelled']);
      const frames = await stopFrames(page);
      const s = await slot(page, 'defense');
      if (s.status !== 'done') return `the defensive search did not finish: ${JSON.stringify({ status: s.status, error: s.error })}`;
      if (frames.max > MAX_FRAME_GAP_MS) return `the page froze for ${frames.max} ms during the defensive search`;
      const info = await page.evaluate(() => {
        const r = window.__GL.optimizer.state.defense.result;
        const cov = r.ranked.filter((x) => x.kind === 'coverage');
        return { coverages: cov.length, allSimulated: cov.every((x) => x.train.n > 0), current: r.current.coverageId, library: window.__GL.optimizer.state.defense.result.calls };
      });
      if (info.coverages < 10 || !info.allSimulated) return `not every coverage was simulated: ${JSON.stringify(info)}`;
      const card = page.locator(sel('optimizer-def-answer-1'));
      const text = await card.innerText();
      if (!/Offense .*on training \(\d+ seeds?\)/.test(text)) return `answer 1 has no training number: ${text}`;
      if (!/Measured on \d+ simulated dropbacks? of each call on identical seeds/.test(text)) return `answer 1 has no measured reason: ${text}`;
      if (!/Lower is better for the defense/.test(await page.locator(sel('optimizer-def-baseline')).innerText())) return 'the defensive baseline line is missing';
      await shot(page, device, outDir, '7-defense', 'optimizer-def-headline');
      const before = await page.evaluate(() => ({ d: JSON.stringify(window.__GL.getState().play.defense), undo: window.__GL.getState().history.undo.length }));
      await press(page, device, 'optimizer-def-apply-1');
      const after = await page.evaluate(() => {
        const g = window.__GL;
        const res = g.optimizer.state.defense.result;
        const el = document.querySelector('[data-gl="optimizer-def-answer-1"]');
        const r = res.ranked.find((x) => x.id === el.dataset.id);
        const d = g.getState().play.defense;
        return { changed: JSON.stringify(d), patched: Object.keys(r.patch).every((k) => d[k] === r.patch[k]), aligned: JSON.stringify(d.players.map((p) => [p.id, p.align, p.assignment])) === JSON.stringify(r.play.defense.players.map((p) => [p.id, p.align, p.assignment])), undo: g.getState().history.undo.length };
      });
      if (after.changed === before.d) return 'Apply this call did not change the defense';
      if (!after.patched || !after.aligned) return 'the applied defense is not the call that was simulated';
      if (after.undo !== before.undo + 1) return 'Apply this call is not exactly one undo step';
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.undo()));
      await page.waitForTimeout(100);
      if ((await page.evaluate(() => JSON.stringify(window.__GL.getState().play.defense))) !== before.d) return 'Undo did not bring the old call back';
      return null;
    },
  },
];
