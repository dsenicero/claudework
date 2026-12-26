// Second pass of the dead-control sweep: every control that showed no effect because it was already in that state
// (or was disabled) is re-tested after a neighbouring control / a set-up step changed the state first.
const { chromium } = require('playwright');
const fs = require('fs');
const file = process.argv[2];
const sweeps = ['sweep-d1440.json', 'sweep-m412.json'].map((f) => JSON.parse(fs.readFileSync(__dirname + '/' + f)));
const dead = new Map();
const okKinds = new Set();
for (const s of sweeps) for (const r of s.results) { const e = r.effect; if (e && (e.keys.length || e.muts || e.cam || e.clip || e.download || e.chooser)) okKinds.add(r.panel + '|' + r.kind); }
for (const s of sweeps) for (const r of s.results) { const e = r.effect; const k = r.panel + '|' + r.kind; if (okKinds.has(k)) continue; if (r.how === 'disabled' || (e && !e.keys.length && !e.muts && !e.cam && !e.clip && !e.download && !e.chooser)) dead.set(k, r); }
const PRE = [
  [/^players-multi-/, async (page) => { await page.click('[data-gl="players-tab-roster"]'); await page.waitForTimeout(150); await page.locator('[data-gl^="players-check-"]').first().click(); await page.locator('[data-gl^="players-check-"]').nth(3).click(); await page.waitForTimeout(100); }],
  [/^whatif-(run-pair|new-seed|batch-run|swap|restore|clear|jump|ghost|split)/, async (page) => { await page.click('[data-gl="whatif-snapshot"]'); await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.setCoverage('tampa2', { rerun: false }))); await page.waitForTimeout(150); }],
  [/^playbook-history-/, async (page) => { await page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.updatePlay((d) => { d.situation.down = 2; })); g.dispatch(g.actions.updatePlay((d) => { d.situation.down = 3; })); }); await page.click('[data-gl="playbook-tab-history"]'); await page.waitForTimeout(200); }],
  [/^playbook-(undo|redo)/, async (page) => { await page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.updatePlay((d) => { d.situation.down = 2; })); g.dispatch(g.actions.updatePlay((d) => { d.situation.down = 3; })); g.dispatch(g.actions.undo()); }); await page.click('[data-gl="playbook-tab-history"]'); await page.waitForTimeout(200); }],
  [/^playbook-/, async (page) => { await page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.updatePlay((d) => { d.situation.down = 2; })); }); }],
  [/^film-/, async (page) => { await page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.runSim({ seed: 12345, autoplay: false })); g.dispatch({ type: 'film/focus', ids: ['Z'], label: 'test' }); }); }],
  [/^lab-diag|^montecarlo-|^film/, async (page) => { await page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.runSim({ seed: 12345, autoplay: false })); }); }],
  [/^(undo|redo)$/, async (page) => { await page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.updatePlay((d) => { d.situation.down = 2; })); g.dispatch(g.actions.updatePlay((d) => { d.situation.down = 3; })); g.dispatch(g.actions.undo()); }); }],
  [/^defense-reset|^players-reset|^lab-param-reset|^lab-group-reset|^offense-/, async (page) => { await page.evaluate(() => { const g = window.__GL; const a = g.actions; g.dispatch(a.updatePlay((d) => { d.defense.alignOverrides = d.defense.alignOverrides || {}; const P = d.defense.players.find((p) => p.id === window.__DEF); d.defense.alignOverrides[window.__DEF] = { dx: 9, dy: P.align.dy }; d.offense.players.find((p) => p.id === 'Z').attrs.spd = 61; d.params = d.params || {}; d.params.catchDifficulty = 1.4; d.params.topSpeedScale = 1.05; })); }); }],
];
const SETUP = {
  'undo': "g.dispatch(a.updatePlay((d)=>{d.situation.down=2}))",
  'redo': "g.dispatch(a.updatePlay((d)=>{d.situation.down=2}));g.dispatch(a.undo())",
  'playbook-undo': "g.dispatch(a.updatePlay((d)=>{d.situation.down=2}))",
  'playbook-redo': "g.dispatch(a.updatePlay((d)=>{d.situation.down=2}));g.dispatch(a.undo())",
  'playbook-history-1': "g.dispatch(a.updatePlay((d)=>{d.situation.down=2}));g.dispatch(a.updatePlay((d)=>{d.situation.down=3}))",
  'defense-reset-defender': "g.dispatch(a.select(window.__DEF));g.dispatch(a.updatePlay((d)=>{d.defense.alignOverrides=d.defense.alignOverrides||{};d.defense.alignOverrides[window.__DEF]={dx:9,dy:d.defense.players.find(p=>p.id===window.__DEF).align.dy}}))",
  'defense-reset-custom': "g.dispatch(a.select(window.__DEF));g.dispatch(a.updatePlay((d)=>{d.defense.alignOverrides=d.defense.alignOverrides||{};d.defense.alignOverrides[window.__DEF]={dx:9,dy:d.defense.players.find(p=>p.id===window.__DEF).align.dy}}))",
  'players-reset': "g.dispatch(a.select('Z'));g.dispatch(a.updatePlay((d)=>{d.offense.players.find(p=>p.id==='Z').attrs.spd=61}))",
  'lab-param-reset-all': "g.dispatch(a.updatePlay((d)=>{d.params=d.params||{};d.params.catchDifficulty=1.4}))",
  'lab-diag-sliders': "g.dispatch(a.runSim({seed:12345,autoplay:false}))",
  'film-focus-clear': "g.dispatch(a.runSim({seed:12345,autoplay:false}));g.dispatch({type:'film/focus',ids:['Z'],label:'test'})",
  'whatif-jump': "g.dispatch(a.runSim({seed:12345,autoplay:false}))",
};
(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const out = [];
  const load = async () => {
    await page.goto('file://' + file);
    await page.waitForFunction(() => window.__GL_BOOT_OK === true);
    await page.evaluate(() => { const b = document.querySelector('[data-gl="help-hint-dismiss"]'); if (b) b.click(); const g = window.__GL; const defs = g.getState().play.defense.players; window.__DEF = (defs.find((p) => /^C/.test(p.id)) || defs[0]).id; g.dispatch(g.actions.setUi({ bottomSize: 'l' })); });
  };
  const openPanel = (id) => page.evaluate((id) => { const g = window.__GL; const p = g.listPanels().find((x) => x.id === id); if (p) { g.dispatch(g.actions.togglePanel(p.region, true)); g.dispatch(g.actions.setActivePanel(p.region, id)); } }, id);
  const reveal = async (panel, glv) => {
    const sel = `[data-gl="${glv}"]`;
    for (let pass = 0; pass < 12; pass++) {
      if (await page.locator(sel).first().isVisible().catch(() => false)) return true;
      const did = await page.evaluate(({ panel, pass }) => {
        const root = document.querySelector(`[data-panel="${panel}"]`) || document;
        const closed = root.querySelectorAll('.gl-section.is-collapsed > .gl-section__head, details:not([open]) > summary');
        if (closed.length) { closed.forEach((n) => n.click()); return 'sections'; }
        const tabs = Array.from(root.querySelectorAll('[data-gl*="-tab-"], [role="tab"]')).filter((n) => n.offsetParent);
        if (tabs.length) { tabs[pass % tabs.length].click(); return 'tab'; }
        return null;
      }, { panel, pass });
      await page.waitForTimeout(150);
      if (!did) break;
    }
    return page.locator(sel).first().isVisible().catch(() => false);
  };
  const fp = () => page.evaluate(() => { window.__P = window.__GL.getState(); window.__M = 0; if (!window.__MO) { window.__MO = new MutationObserver((l) => { window.__M += l.length; }); window.__MO.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true }); } });
  const changed = () => page.evaluate(() => { const s = window.__GL.getState(); const k = Object.keys(s).filter((x) => s[x] !== window.__P[x]); return { keys: k, muts: window.__M }; });

  // 1. controls that were already in their state: change the state with a neighbour first
  for (const r of dead.values()) { try {
    const glv = r.gl && !/ >$/.test(r.gl) ? r.gl : null;
    await load();
    await page.evaluate((sc) => { const g = window.__GL; g.dispatch(g.actions.select(/defend/.test(sc) ? window.__DEF : /nobody/.test(sc) ? null : 'Z')); }, r.scenario);
    if (r.panel !== 'chrome') await openPanel(r.panel); else if (/overlays-/.test(r.gl)) await page.click('[data-gl="layers"]');
    await page.waitForTimeout(200);
    for (const [re, fn] of PRE) if (re.test(r.gl || '')) { try { await fn(page); } catch (e) {} break; }
    let res;
    const label = r.text.replace(/"/g, '');
    const byLabel = page.locator(`[data-panel="${r.panel}"] [aria-label^="${label}"], [data-panel="${r.panel}"] [title^="${label}"]`).first();
    if (r.type === 'number') {
      const loc = glv ? page.locator(`[data-gl="${glv}"]`).first() : byLabel;
      if (glv) await reveal(r.panel, glv); else await page.evaluate((p) => document.querySelectorAll(`[data-panel="${p}"] .gl-section.is-collapsed > .gl-section__head`).forEach((n) => n.click()), r.panel);
      if (!(await loc.count())) { out.push({ ...r, verdict: 'NOT FOUND' }); continue; }
      const lim = await loc.evaluate((n) => ({ min: n.min === '' ? 0 : Number(n.min), max: n.max === '' ? 100 : Number(n.max), cur: Number(n.value) }));
      const mid = (lim.min + lim.max) / 2; const v2 = Math.abs(lim.cur - mid) < 1e-9 ? lim.min + (lim.max - lim.min) * 0.75 : mid;
      await fp(); await loc.fill(String(v2)); await loc.press('Enter'); await loc.evaluate((n) => n.blur()).catch(() => {}); await page.waitForTimeout(200); res = await changed();
      out.push({ ...r, verdict: res.keys.length ? `works: changes ${res.keys.join(',')} (typing ${v2})` : res.muts ? 'works: updates the panel' : 'STILL NO EFFECT' }); continue;
    }
    if (!glv && r.type !== 'tr' && await byLabel.count()) {
      const dis = await byLabel.isDisabled().catch(() => false);
      if (dis) { // steppers at their limit: press the opposite button first
        const opp = label.startsWith('Decrease') ? label.replace('Decrease', 'Increase') : label.replace('Increase', 'Decrease');
        await page.locator(`[data-panel="${r.panel}"] [aria-label^="${opp}"], [data-panel="${r.panel}"] [title^="${opp}"]`).first().click().catch(() => {});
        await page.waitForTimeout(120);
      }
      await fp(); await page.locator(`[data-panel="${r.panel}"] [aria-label^="${label}"], [data-panel="${r.panel}"] [title^="${label}"]`).first().click().catch(() => {}); await page.waitForTimeout(200); res = await changed();
      out.push({ ...r, verdict: res.keys.length ? `works${dis ? ' once off its limit' : ''}: changes ${res.keys.join(',')}` : res.muts ? 'works: updates the panel' : 'STILL NO EFFECT' }); continue;
    }
    if (!glv) {
      // table rows: select another row first, then this one (matched by its text)
      const row = page.locator(`[data-panel="${r.panel}"] tr[tabindex]`).filter({ hasText: r.text.split(' ').slice(0, 2).join(' ') }).first();
      const other = page.locator(`[data-panel="${r.panel}"] tr[tabindex]`).first();
      if (!(await row.count())) { out.push({ ...r, verdict: 'NOT FOUND' }); continue; }
      await other.click(); await page.waitForTimeout(80); await fp(); await row.click(); await page.waitForTimeout(150); res = await changed();
    } else {
      if (!(await reveal(r.panel, glv))) { out.push({ ...r, verdict: 'NOT FOUND' }); continue; }
      const loc = page.locator(`[data-gl="${glv}"]`).first();
      if (r.type === 'select') {
        const vals = await loc.evaluate((n) => Array.from(n.options).filter((o) => !o.disabled).map((o) => o.value));
        await loc.selectOption(vals[vals.length - 1]); await page.waitForTimeout(80); await fp(); await loc.selectOption(vals.find((v) => v !== vals[vals.length - 1] && v !== '') || vals[0]); await page.waitForTimeout(150); res = await changed();
        if (!res.keys.length && !res.muts) res.note = 'form input: read when its action button is pressed';
      } else if (r.type === 'text') {
        res = { keys: [], muts: 0, note: 'form input: read when its action button is pressed' };
      } else {
        // neighbour: another enabled button in the same group
        const nb = await loc.evaluate((n) => { const sibs = Array.from(n.parentElement.querySelectorAll('button')).filter((x) => x !== n && !x.disabled && x.offsetParent); if (!sibs.length) return null; const pick = sibs[sibs.length - 1]; pick.setAttribute('data-nb', '1'); return true; });
        if (nb) { await page.locator('[data-nb="1"]').first().click(); await page.waitForTimeout(100); await page.evaluate(() => { const c = document.querySelector('[data-gl$="confirm-cancel"], .gl-modal-backdrop button'); document.querySelectorAll('.gl-modal-backdrop, .gl-menu').forEach((n) => n.remove()); }); await page.evaluate(() => document.querySelectorAll('[data-nb]').forEach((n) => n.removeAttribute('data-nb'))); await page.waitForTimeout(150); }
        if (!(await reveal(r.panel, glv))) { out.push({ ...r, verdict: 'NOT FOUND after neighbour' }); continue; }
        if (await page.locator(`[data-gl="${glv}"]`).first().isDisabled()) { out.push({ ...r, verdict: 'STILL DISABLED after set-up' }); continue; }
        await fp(); await page.locator(`[data-gl="${glv}"]`).first().click(); await page.waitForTimeout(200); res = await changed();
      }
    }
    out.push({ ...r, verdict: res.keys.length ? `works: changes ${res.keys.join(',')}` : res.muts ? 'works: updates the panel' : res.note || 'STILL NO EFFECT' });
  } catch (err) { out.push({ ...r, verdict: 'SCRIPT ERROR ' + String(err.message).split('\n')[0].slice(0, 80) }); } }
  // 2. disabled controls: do the thing that should enable them
  for (const [glv, js] of Object.entries(SETUP)) {
    await load();
    const panel = glv.startsWith('playbook') ? 'playbook' : glv.startsWith('defense') ? 'defense-setup' : glv.startsWith('players') ? 'players' : glv.startsWith('lab-diag') ? 'lab-diagnostics' : glv.startsWith('lab') ? 'lab' : glv.startsWith('film') ? 'film' : glv.startsWith('whatif') ? 'whatif' : null;
    if (glv === 'whatif-jump') { await openPanel('whatif'); await page.click('[data-gl="whatif-snapshot"]'); await page.click('[data-gl="quick-tampa2"]'); await openPanel('whatif'); await page.click('[data-gl="whatif-run-pair"]'); await page.waitForTimeout(300); }
    else await page.evaluate((code) => { const g = window.__GL; const a = g.actions; eval(code); }, js);
    if (panel) await openPanel(panel);
    await page.waitForTimeout(250);
    const found = panel ? await reveal(panel, glv) : await page.locator(`[data-gl="${glv}"]`).first().isVisible();
    if (!found) { out.push({ panel: panel || 'chrome', key: glv, verdict: 'NOT FOUND' }); continue; }
    const loc = page.locator(`[data-gl="${glv}"]`).first();
    if (await loc.isDisabled()) { out.push({ panel: panel || 'chrome', key: glv, verdict: 'STILL DISABLED after set-up' }); continue; }
    await fp(); await loc.click(); await page.waitForTimeout(400); const res = await changed();
    out.push({ panel: panel || 'chrome', key: glv, verdict: res.keys.length ? `enabled after set-up; changes ${res.keys.join(',')}` : res.muts ? 'enabled after set-up; updates the panel' : 'ENABLED BUT NO EFFECT' });
  }
  fs.writeFileSync(__dirname + '/verify.json', JSON.stringify(out, null, 1));
  for (const o of out) console.log(`${o.panel.padEnd(16)} ${String(o.key).slice(0, 60).padEnd(60)} ${o.verdict}`);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
