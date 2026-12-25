// Dead-control sweep: activates every interactive control in every panel + the chrome and records what changed.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const file = process.argv[2];
const vpName = process.argv[3] || 'd1440';
const outFile = process.argv[4] || path.join(__dirname, `sweep-${vpName}.json`);
const onlyPanels = process.argv[5] ? process.argv[5].split(',') : null;
const VPS = {
  d1440: { viewport: { width: 1440, height: 900 } },
  d1024: { viewport: { width: 1024, height: 768 } },
  m412: { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
  m360: { viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
};
const mobile = vpName[0] === 'm';
const SCENARIOS = [
  { name: 'design, receiver Z selected', mode: 'design', select: 'Z' },
  { name: 'replay, receiver Z selected', mode: 'replay', select: 'Z' },
  { name: 'design, defender selected', mode: 'design', select: 'DEF' },
  { name: 'design, nobody selected', mode: 'design', select: null },
];
(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ ...VPS[vpName], acceptDownloads: true });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  const page = await context.newPage();
  const errors = [];
  const sig = { download: 0, chooser: 0, dialog: 0 };
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e.stack || e).slice(0, 400)));
  page.on('download', (d) => { sig.download++; d.cancel().catch(() => {}); });
  page.on('filechooser', () => { sig.chooser++; });
  page.on('dialog', (d) => { sig.dialog++; d.dismiss().catch(() => {}); });
  await page.goto('file://' + file);
  await page.waitForFunction(() => window.__GL_BOOT_OK === true);
  await page.evaluate(() => { const b = document.querySelector('[data-gl="help-hint-dismiss"]'); if (b) b.click(); });
  await page.evaluate(() => {
    const g = window.__GL;
    window.__SW = { base: g.getState().play, muts: 0, clip: 0, shareCalls: 0 };
    window.__SW.hash = () => { const out = []; for (const seed of [11, 22, 33]) { const r = g.dispatch(g.actions.runSim({ seed, autoplay: false, keepSeed: true })); const st = g.getState(); if (!r || st.sim.error) { out.push('ERR:' + st.sim.error); continue; } const f = r.recording.frames; out.push(JSON.stringify(r.result) + '|' + f.length + '|' + JSON.stringify(f[f.length - 1]) + JSON.stringify(f[Math.floor(f.length / 2)])); } g.dispatch(g.actions.setMode('design')); return out; };
    window.__SW.baseHash = window.__SW.hash();
    new MutationObserver((l) => { window.__SW.muts += l.length; }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    try { const o = navigator.clipboard.writeText.bind(navigator.clipboard); navigator.clipboard.writeText = (t) => { window.__SW.clip++; return o(t).catch(() => {}); }; } catch (e) {}
    const defs = g.getState().play.defense.players || [];
    window.__SW.def = (defs.find((p) => /^C/.test(p.id) || p.pos === 'CB') || defs[defs.length - 1] || {}).id;
  });
  const panels = await page.evaluate(() => window.__GL.listPanels().map((p) => ({ id: p.id, region: p.region, tab: p.mobileTab, title: p.title })));
  const targets = [{ id: 'chrome', title: 'Toolbar, transport bar and field controls', chrome: true }, ...panels].filter((t) => !onlyPanels || onlyPanels.includes(t.id));
  const results = [];

  async function restore(sc, t) {
    await page.keyboard.press('Escape').catch(() => {});
    await page.evaluate(({ sc, t, mobile }) => {
      const g = window.__GL; const a = g.actions;
      document.querySelectorAll('.gl-modal-backdrop, .gl-menu').forEach((n) => n.remove());
      if (g.getState().play !== window.__SW.base) g.dispatch(a.setPlay(window.__SW.base));
      if (sc.mode === 'replay') {
        const s = g.getState();
        if (!s.sim.recording || s.sim.stale || s.mode !== 'replay') g.dispatch(a.runSim({ seed: 12345, autoplay: false, keepSeed: true }));
        if (g.getState().replay.playing) g.dispatch(a.togglePlay(false));
        g.dispatch(a.setReplayTick(60));
      } else if (g.getState().mode !== 'design') g.dispatch(a.setMode('design'));
      const sel = sc.select === 'DEF' ? window.__SW.def : sc.select;
      if (g.getState().selection.playerId !== sel) g.dispatch(a.select(sel || null));
      if (!t.chrome) {
        if (mobile) { const u = g.getState().ui; if (u.activeSheet !== t.tab || u.sheetPanel[t.tab] !== t.id || u.sheetSize !== 'full') g.dispatch(a.openSheet(t.tab, 'full', t.id)); }
        else { g.dispatch(a.togglePanel(t.region, true)); g.dispatch(a.setActivePanel(t.region, t.id)); if (t.region === 'bottom') g.dispatch(a.setUi({ bottomSize: 'l' })); }
      } else if (mobile && g.getState().ui.activeSheet) g.dispatch(a.closeSheet());
    }, { sc, t, mobile });
    await page.waitForTimeout(60);
  }

  async function enumerate(t) {
    return page.evaluate(({ t }) => {
      const roots = t.chrome ? Array.from(document.querySelectorAll('.gl-toolbar, .gl-slot--ctx, .gl-fieldctl, .gl-layers, .gl-host__tools, .gl-tabbar, .gl-sheet__head .gl-host__tools, .gl-help-hint')) : Array.from(document.querySelectorAll(`[data-panel="${t.id}"], .gl-modal-backdrop, .gl-menu`));
      const out = []; const counts = {};
      document.querySelectorAll('[data-sweep]').forEach((n) => n.removeAttribute('data-sweep'));
      for (const root of roots) {
        for (const n of root.querySelectorAll('button, select, input, textarea, summary, [role="button"], [role="tab"], [role="row"][tabindex], tr[tabindex], a[href], [tabindex="0"]:not(canvas)')) {
          if (n.closest('[data-panel]') && t.chrome) continue;
          const r = n.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          const cs = getComputedStyle(n);
          if (cs.visibility === 'hidden' || cs.display === 'none') continue;
          const tag = n.tagName.toLowerCase();
          const type = tag === 'input' ? (n.type || 'text') : tag;
          const text = (n.getAttribute('aria-label') || n.title || n.innerText || n.placeholder || (n.closest('label') ? n.closest('label').innerText : '') || '').replace(/\s+/g, ' ').trim().slice(0, 48);
          let gl = n.getAttribute('data-gl') || '';
          if (!gl) { const p = n.closest('[data-gl]'); if (p && p !== n) gl = p.getAttribute('data-gl') + ' >'; }
          let key = `${gl}|${type}|${text}`;
          // per-row controls: collapse numeric / id suffixes so a list of 22 rows counts once per kind of control
          const kind = key.replace(/\d+(\.\d+)?/g, '#');
          counts[key] = (counts[key] || 0) + 1;
          if (counts[key] > 1) key += `|#${counts[key]}`;
          n.setAttribute('data-sweep', String(out.length));
          out.push({ i: out.length, key, kind, gl, type, text, section: n.classList.contains('gl-section__head') || tag === 'summary' || n.getAttribute('aria-expanded') !== null, disabled: !!n.disabled || n.getAttribute('aria-disabled') === 'true', w: Math.round(r.width), h: Math.round(r.height) });
        }
      }
      return out;
    }, { t });
  }

  const snap = () => page.evaluate(() => {
    const g = window.__GL; const s = g.getState(); const c = g.renderer.camera;
    window.__SW.prev = s; window.__SW.muts0 = window.__SW.muts; window.__SW.clip0 = window.__SW.clip;
    window.__SW.cam = JSON.stringify([c.zoom, c.cx, c.cy, c.version, c.rotation, g.renderer.orientation]);
    window.__SW.toast = document.querySelectorAll('.gl-toast').length;
  });
  const delta = () => page.evaluate(() => {
    const g = window.__GL; const s = g.getState(); const p = window.__SW.prev; const c = g.renderer.camera;
    const keys = []; for (const k of Object.keys(s)) if (s[k] !== p[k]) keys.push(k);
    const paths = [];
    if (s.play !== p.play) {
      const walk = (x, y, pre) => { if (paths.length >= 3 || x === y) return; if (typeof x !== 'object' || typeof y !== 'object' || !x || !y) { paths.push(pre); return; } for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) walk(x[k], y[k], pre ? pre + '.' + k : k); };
      walk(p.play, s.play, '');
    }
    const ui = []; if (s.ui !== p.ui) for (const k of Object.keys(s.ui)) if (JSON.stringify(s.ui[k]) !== JSON.stringify(p.ui[k])) ui.push(k);
    return { keys, paths, ui, muts: window.__SW.muts - window.__SW.muts0, clip: window.__SW.clip - window.__SW.clip0,
      cam: JSON.stringify([c.zoom, c.cx, c.cy, c.version, c.rotation, g.renderer.orientation]) !== window.__SW.cam, toast: document.querySelectorAll('.gl-toast').length - window.__SW.toast,
      modal: document.querySelectorAll('.gl-modal-backdrop, .gl-menu').length };
  });

  async function activate(c) {
    const loc = page.locator(`[data-sweep="${c.i}"]`).first();
    let how = 'click';
    try {
      if (c.type === 'select') {
        how = 'select';
        const v = await loc.evaluate((n) => { const o = Array.from(n.options).filter((x) => !x.disabled && x.value !== n.value); return o.length ? o[0].value : null; });
        if (v === null) return 'no-other-option';
        await loc.selectOption(v, { timeout: 1500 });
      } else if (c.type === 'range') {
        how = 'slide';
        await loc.evaluate((n) => { const min = Number(n.min || 0), max = Number(n.max || 100), step = Number(n.step) || 1; let v = Number(n.value) + step * Math.max(1, Math.round((max - min) / step / 4)); if (v > max) v = Number(n.value) - step * Math.max(1, Math.round((max - min) / step / 4)); if (v < min) v = min;
          const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(n, String(v)); n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true })); n.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); });
      } else if (c.type === 'number') {
        how = 'type';
        const v = await loc.evaluate((n) => { const cur = Number(n.value) || 0; const max = n.max !== '' ? Number(n.max) : Infinity; const step = Number(n.step) || 1; return String(cur + step <= max ? cur + step : cur - step); });
        await loc.fill(v, { timeout: 1500 }); await loc.press('Enter'); await loc.evaluate((n) => n.blur());
      } else if (c.type === 'text' || c.type === 'search' || c.type === 'textarea') {
        how = 'type';
        await loc.fill('dig', { timeout: 1500 }); await loc.press(c.type === 'textarea' ? 'Tab' : 'Enter').catch(() => {}); await loc.evaluate((n) => n.blur()).catch(() => {});
      } else if (c.type === 'file') {
        how = 'file'; await loc.evaluate((n) => n.click());
      } else if (mobile) { how = 'tap'; await loc.tap({ timeout: 1500 }); }
      else await loc.click({ timeout: 1500 });
    } catch (err) {
      const msg = String(err.message || err).split('\n')[0].slice(0, 120);
      try { await loc.evaluate((n) => n.click()); how += ` (not hit-testable: ${/intercept/.test(String(err.message)) ? 'covered by another element' : msg}; used DOM click)`; } catch (e2) { return 'gone'; }
    }
    return how;
  }

  for (const t of targets) {
    const seenKind = new Map(); const later = [];
    for (const sc of SCENARIOS) {
      let guard = 0; let revisit = 0;
      await restore(sc, t); await page.waitForTimeout(250);
      for (const k of later.splice(0)) seenKind.delete(k);
      const navs = [];
      while (guard++ < 400) {
        const list = await enumerate(t);
        let c = list.find((x) => !seenKind.has(x.kind) && !x.disabled) || list.find((x) => !seenKind.has(x.kind));
        if (!c) {
          // re-open internal tabs / sections to look for controls we have not seen yet
          if (revisit >= navs.length) break;
          const nav = navs[revisit++];
          const again = list.find((x) => x.kind === nav);
          if (again && !again.disabled) { await activate(again); await page.waitForTimeout(120); }
          continue;
        }
        if (c.disabled) { seenKind.set(c.kind, true); if (sc !== SCENARIOS[SCENARIOS.length - 1]) later.push(c.kind); results.push({ panel: t.id, scenario: sc.name, ...c, how: 'disabled', effect: null }); continue; }
        await snap();
        const e0 = errors.length; const s0 = { ...sig };
        const how = await activate(c);
        await page.waitForTimeout(140);
        let d = await delta().catch(() => null);
        if (d && !d.keys.length && !d.muts && !d.cam && !d.clip && sig.download === s0.download && sig.chooser === s0.chooser) { await page.waitForTimeout(500); d = await delta().catch(() => d); }
        seenKind.set(c.kind, true);
        if (d && d.keys.includes('play')) d.engine = await page.evaluate(() => { const g = window.__GL; if (g.getState().play === window.__SW.base) return 'reverted'; const h = window.__SW.hash(); if (h.some((x) => x.startsWith('ERR:'))) return 'sim refused: ' + h.find((x) => x.startsWith('ERR:')).slice(4, 80); let n = 0; for (let i = 0; i < h.length; i++) if (h[i] !== window.__SW.baseHash[i]) n++; return n + '/3'; }).catch((e) => 'hash failed');
        const eff = d ? { ...d, download: sig.download - s0.download, chooser: sig.chooser - s0.chooser, errors: errors.slice(e0) } : null;
        results.push({ panel: t.id, scenario: sc.name, ...c, how, effect: eff });
        const isNav = eff && eff.muts > 0 && !eff.keys.includes('play') && (c.type === 'button' || /tab|summary/.test(c.type) || c.type === 'div');
        if (isNav && !navs.includes(c.kind)) navs.push(c.kind);
        // undo view-local leftovers that would hide other controls: typed filters, collapsed sections, "changed only"
        if (/^(text|search|textarea)$/.test(c.type) || c.section || /changed-only|show-all|numbers/.test(c.gl)) {
          const l3 = await enumerate(t); const again = l3.find((x) => x.key === c.key);
          if (again) { const loc = page.locator(`[data-sweep="${again.i}"]`).first();
            if (/^(text|search|textarea)$/.test(c.type)) { await loc.fill('').catch(() => {}); await loc.press(c.type === 'textarea' ? 'Tab' : 'Enter').catch(() => {}); }
            else if (c.section) { const exp = await loc.getAttribute('aria-expanded').catch(() => null); if (exp === 'false' || c.type === 'summary') await loc.evaluate((n) => n.click()).catch(() => {}); }
            else await loc.evaluate((n) => n.click()).catch(() => {}); }
          await page.waitForTimeout(80);
        }
        await restore(sc, t);
        if (isNav && !c.section) { /* stay on the tab it opened: re-activate after the restore so its controls are enumerated next */
          const l2 = await enumerate(t); const again = l2.find((x) => x.key === c.key);
          if (again && /tab/.test(c.gl + c.type) ) { await activate(again); await page.waitForTimeout(100); }
        }
      }
    }
    const mine = results.filter((r) => r.panel === t.id);
    console.log(`${vpName} ${t.id}: ${mine.length} control kinds, ${mine.filter((r) => r.how === 'disabled').length} disabled, ${mine.filter((r) => r.effect && !r.effect.keys.length && !r.effect.muts && !r.effect.cam && !r.effect.clip && !r.effect.download && !r.effect.chooser).length} no-effect, ${mine.reduce((n, r) => n + (r.effect ? r.effect.errors.length : 0), 0)} errors`);
    fs.writeFileSync(outFile, JSON.stringify({ viewport: vpName, results, errors }, null, 1));
    await restore(SCENARIOS[3], t);
  }
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
