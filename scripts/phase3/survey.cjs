const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const file = process.argv[2];
const outDir = process.argv[3] || path.join(__dirname, 'shots');
const only = process.argv[4] || '';
fs.mkdirSync(outDir, { recursive: true });
const VPS = [
  { name: 'd1440', viewport: { width: 1440, height: 900 } },
  { name: 'd1024', viewport: { width: 1024, height: 768 } },
  { name: 'm412', viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
  { name: 'm360', viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
];
(async () => {
  const browser = await chromium.launch();
  for (const vp of VPS) {
    if (only && !only.split(',').includes(vp.name)) continue;
    const { name, ...ctxOpts } = vp;
    const context = await browser.newContext(ctxOpts);
    const page = await context.newPage();
    const errs = [];
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errs.push(m.type() + ': ' + m.text().slice(0, 300)); });
    page.on('pageerror', (e) => errs.push('pageerror: ' + String(e.stack || e).slice(0, 400)));
    await page.goto('file://' + file);
    await page.waitForFunction(() => window.__GL_BOOT_OK === true);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(outDir, `${name}-00-boot.png`) });
    const panels = await page.evaluate(() => window.__GL.listPanels().map((p) => ({ id: p.id, region: p.region, tab: p.mobileTab, title: p.title })));
    const mobile = !!vp.isMobile;
    for (const mode of ['design', 'replay']) {
      if (mode === 'replay') await page.evaluate(() => { const g = window.__GL; g.dispatch(g.actions.closeSheet()); g.dispatch(g.actions.runSim({ autoplay: false, seed: 12345 })); g.dispatch(g.actions.setReplayTick(60)); });
      for (const p of panels) {
        await page.evaluate(({ p, mobile }) => {
          const g = window.__GL;
          if (mobile) g.dispatch(g.actions.openSheet(p.tab, 'full', p.id));
          else { g.dispatch(g.actions.togglePanel(p.region, true)); g.dispatch(g.actions.setActivePanel(p.region, p.id)); }
        }, { p, mobile });
        await page.waitForTimeout(250);
        const rep = await page.evaluate(({ id, mobile }) => {
          const el = document.querySelector(`[data-panel="${id}"]`);
          if (!el) return { missing: true };
          const host = el.parentElement;
          const hr = host.getBoundingClientRect();
          const out = { failed: !!el.querySelector('.gl-panel__error'), hostW: Math.round(hr.width), hostScrollW: host.scrollWidth, hostClientW: host.clientWidth, over: [], small: [], pageOver: document.documentElement.scrollWidth - document.documentElement.clientWidth };
          const scrollerAncestor = (n) => { for (let a = n.parentElement; a && a !== host; a = a.parentElement) { const cs = getComputedStyle(a); if (/(auto|scroll|hidden)/.test(cs.overflowX) ) return true; } return false; };
          const desc = (n) => (n.getAttribute('data-gl') || n.className || n.tagName).toString().slice(0, 60);
          for (const n of el.querySelectorAll('*')) {
            const r = n.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) continue;
            if ((r.right > hr.right + 2 || r.left < hr.left - 2) && !scrollerAncestor(n)) { if (out.over.length < 8) out.over.push(desc(n) + ' ' + Math.round(r.left - hr.left) + '..' + Math.round(r.right - hr.left)); }
            if (mobile && n.matches('button, input, select, textarea, [role="button"], [role="tab"], a[href], summary, label.gl-toggle')) {
              if (n.matches('input[type="checkbox"], input[type="radio"]') && n.closest('label')) continue;
              if (n.matches('input[type="file"]')) continue;
              if ((r.height < 39.5 || r.width < 39.5) && getComputedStyle(n).visibility !== 'hidden') { if (out.small.length < 10) out.small.push(desc(n) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height)); }
            }
          }
          return out;
        }, { id: p.id, mobile });
        const bad = rep.missing || rep.failed || rep.over.length || rep.small.length || rep.pageOver > 1 || rep.hostScrollW > rep.hostClientW + 1;
        if (bad) console.log(`[${name}/${mode}] ${p.id}:`, JSON.stringify(rep));
        await page.screenshot({ path: path.join(outDir, `${name}-${mode}-${p.id}.png`) });
      }
    }
    const st = await page.evaluate(() => ({ fe: window.__GL.featureErrors, oe: window.__GL.renderer.stats.overlayErrors }));
    console.log(`== ${name}: errors ${errs.length}`, JSON.stringify(st));
    for (const e of [...new Set(errs)].slice(0, 20)) console.log('   ', e);
    await context.close();
  }
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
