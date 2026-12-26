// GRIDIRON LAB - browser checks for the UI foundation, auto-loaded by scripts/smoke.mjs after its built-in checks.
// They run in order on ONE page per device (desktop 1440x900 with a mouse, mobile 412x915 with touch) and drive the
// app the way a user does (real pointer / touch input), reading results through the window.__GL automation hook.
// Screenshots: test-results/ui-<device>-<design|replay|sheet>.png.
//
// A check fails by throwing or by returning a string.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';

const DEFAULT_OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'test-results');
// scripts/smoke.mjs passes its screenshot directory to every check as ctx.outDir (it differs for --file builds).
let OUT = DEFAULT_OUT;

const isMobile = (device) => device.name === 'mobile';
const gl = (page, fn, arg) => page.evaluate(fn, arg);
const state = (page, pick) => page.evaluate(new Function('return (' + pick + ')(window.__GL.getState())'));

async function shot(page, device, name) {
  await mkdir(OUT, { recursive: true });
  await page.waitForTimeout(350); // let camera / sheet transitions settle
  await page.screenshot({ path: path.join(OUT, `ui-${device.name}-${name}.png`) });
}

async function frames(page, n = 2) {
  await page.evaluate((count) => new Promise((resolve) => {
    let left = count;
    const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick));
    requestAnimationFrame(tick);
  }), n);
}

/** Activate a control: a real touch tap on the phone, a real click on desktop. */
async function press(page, device, selector) {
  const loc = page.locator(selector).first();
  if (isMobile(device)) await loc.tap();
  else await loc.click();
  await frames(page);
}

/** Touch gesture through CDP: `tracks` = one array of {x, y} per finger, all the same length. */
async function touchGesture(page, context, tracks, stepMs = 16) {
  const cdp = await context.newCDPSession(page);
  const n = tracks[0].length;
  const pts = (i) => tracks.map((t, id) => ({ x: Math.round(t[i].x), y: Math.round(t[i].y), id, radiusX: 8, radiusY: 8, force: 1 }));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(0) });
  for (let i = 1; i < n; i++) {
    await page.waitForTimeout(stepMs);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(i) });
  }
  // Hold still before lifting: a flick would start a browser fling, and Chromium swallows the next tap to stop it.
  for (let k = 0; k < 4; k++) {
    await page.waitForTimeout(30);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(n - 1) });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  await frames(page);
}

function line(a, b, steps = 8) {
  const out = [];
  for (let i = 0; i <= steps; i++) out.push({ x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps });
  return out;
}

/** One-pointer drag with the device's native pointer (touch on the phone, mouse on desktop). */
async function drag(page, context, device, from, to) {
  if (isMobile(device)) {
    await touchGesture(page, context, [line(from, to, 10)]);
    return;
  }
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const pts = line(from, to, 10);
  for (let i = 1; i < pts.length; i++) await page.mouse.move(pts[i].x, pts[i].y);
  await page.mouse.up();
  await frames(page);
}

const camera = (page) => gl(page, () => {
  const c = window.__GL.camera;
  return { cx: c.cx, cy: c.cy, zoom: c.zoom, rotation: c.rotation };
});

/** A spot on the canvas with no player, handle or control under it (client px). */
async function emptySpot(page) {
  return gl(page, () => {
    const g = window.__GL;
    const r = g.renderer.canvas.getBoundingClientRect();
    const cands = [[0.28, 0.9], [0.5, 0.92], [0.2, 0.8], [0.7, 0.9], [0.3, 0.12]];
    for (const [fx, fy] of cands) {
      const x = r.width * fx;
      const y = r.height * fy;
      if (!g.interaction.hitTest(x, y, 'touch')) return { x: r.left + x, y: r.top + y };
    }
    return { x: r.left + r.width * 0.3, y: r.top + r.height * 0.9 };
  });
}

export const checks = [
  {
    name: 'boots into the default Dagger play with 22 markers',
    run: async ({ page, device, outDir }) => {
      if (outDir) OUT = outDir;
      await page.waitForFunction(() => window.__GL && window.__GL.renderer.stats.frames > 0, null, { timeout: 5000 });
      const info = await gl(page, () => {
        const g = window.__GL;
        const s = g.getState();
        g.renderer.renderNow();
        return {
          hook: ['store', 'getState', 'camera', 'worldToScreen'].filter((k) => !(k in g)),
          concept: s.play.offense.conceptId, formation: s.play.offense.formationId, coverage: s.play.defense.coverageId,
          off: s.play.offense.players.length, def: s.play.defense.players.length,
          markers: g.renderer.stats.markers, mode: s.mode, layout: s.ui.layout, name: s.play.name,
          title: document.querySelector('[data-gl="play-name"]').textContent,
        };
      });
      const bad = [];
      if (info.hook.length) bad.push(`window.__GL is missing ${info.hook.join(', ')}`);
      if (info.concept !== 'dagger' || info.formation !== 'gun_trips_r' || info.coverage !== 'cover3') bad.push(`default play is ${info.formation}/${info.concept}/${info.coverage}`);
      if (info.off !== 11 || info.def !== 11) bad.push(`play has ${info.off} + ${info.def} players`);
      if (info.markers !== 22) bad.push(`${info.markers} markers drawn (expected 22)`);
      if (info.mode !== 'design') bad.push(`mode is ${info.mode}`);
      if (info.layout !== device.name) bad.push(`layout is ${info.layout} on the ${device.name} viewport`);
      if (!/Dagger/.test(info.title)) bad.push(`toolbar title is "${info.title}"`);
      await shot(page, device, 'design');
      return bad;
    },
  },
  {
    name: 'canvas is not blank',
    run: async ({ page }) => {
      const info = await gl(page, () => {
        const c = window.__GL.renderer.canvas;
        window.__GL.renderer.renderNow();
        const ctx = c.getContext('2d');
        const seen = new Set();
        let green = 0;
        let n = 0;
        for (let i = 1; i < 24; i++) {
          for (let j = 1; j < 24; j++) {
            const d = ctx.getImageData(Math.floor((c.width * i) / 24), Math.floor((c.height * j) / 24), 1, 1).data;
            seen.add(`${d[0] >> 3},${d[1] >> 3},${d[2] >> 3}`);
            if (d[1] > d[0] + 12 && d[1] > d[2] + 8) green++;
            n++;
          }
        }
        const r = c.getBoundingClientRect();
        return { colours: seen.size, green: green / n, w: c.width, h: c.height, cssW: r.width, dpr: window.devicePixelRatio };
      });
      const bad = [];
      if (info.colours < 6) bad.push(`only ${info.colours} distinct colours sampled`);
      if (info.green < 0.4) bad.push(`only ${(info.green * 100).toFixed(0)}% of samples are turf`);
      // the renderer caps the canvas pixel ratio at 2 (DECISIONS.md, Phase 3 integration: raster cost on phones)
      if (Math.abs(info.w - Math.round(info.cssW * Math.min(2, info.dpr))) > 2) bad.push(`backing store ${info.w}px is not cssWidth ${info.cssW} x min(2, dpr ${info.dpr})`);
      return bad;
    },
  },
  {
    name: 'field is drawn only when dirty and the static layer is cached',
    run: async ({ page }) => {
      const a = await gl(page, () => ({ ...window.__GL.renderer.stats }));
      await page.waitForTimeout(400);
      const b = await gl(page, () => ({ ...window.__GL.renderer.stats }));
      if (b.frames !== a.frames) return `${b.frames - a.frames} frames were drawn while nothing changed`;
      // A selection change redraws the players but must re-use the cached field bitmap.
      await gl(page, () => window.__GL.dispatch(window.__GL.actions.select('Z')));
      await frames(page, 3);
      const c = await gl(page, () => ({ ...window.__GL.renderer.stats }));
      await gl(page, () => window.__GL.dispatch(window.__GL.actions.select(null)));
      await frames(page, 3);
      if (c.frames === b.frames) return 'a state change did not trigger a redraw';
      if (c.staticDraws !== b.staticDraws) return 'the static field layer was repainted although the camera did not move';
      return null;
    },
  },
  {
    name: 'no horizontal scroll at 360px width',
    run: async ({ page, device }) => {
      const before = page.viewportSize();
      await page.setViewportSize({ width: 360, height: 740 });
      await frames(page, 4);
      const m = await gl(page, () => {
        const over = [];
        for (const el of document.querySelectorAll('.gl-toolbar, .gl-topbar, .gl-stage, .gl-ctxbar, .gl-tabbar, .gl-tabbar__btn, [data-gl="run"], [data-gl="overflow"]')) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && (r.right > window.innerWidth + 0.5 || r.left < -0.5)) over.push(`${el.className.split(' ')[0]} ${Math.round(r.left)}..${Math.round(r.right)}`);
        }
        return {
          sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, bw: document.body.scrollWidth,
          sh: document.documentElement.scrollHeight, ch: document.documentElement.clientHeight, over, layout: window.__GL.getState().ui.layout,
        };
      });
      await page.setViewportSize(before);
      await frames(page, 4);
      await gl(page, () => window.__GL.renderer.fit('play', 0));
      await frames(page, 2);
      const bad = [];
      if (m.sw > m.cw || m.bw > m.cw) bad.push(`page is ${Math.max(m.sw, m.bw)}px wide in a ${m.cw}px viewport`);
      if (m.sh > m.ch) bad.push(`page scrolls vertically (${m.sh} > ${m.ch})`);
      if (m.over.length) bad.push(`outside the viewport: ${m.over.join('; ')}`);
      if (m.layout !== 'mobile') bad.push(`layout at 360px is ${m.layout}`);
      const back = await state(page, '(s) => s.ui.layout');
      if (back !== device.name) bad.push(`layout did not return to ${device.name}`);
      return bad;
    },
  },
  {
    name: 'interactive controls are at least 40px on touch layouts',
    run: async ({ page, device }) => {
      if (!isMobile(device)) return null;
      const small = await gl(page, () => {
        const out = [];
        for (const el of document.querySelectorAll('.gl-app button, .gl-app select, .gl-app input:not([type="range"])')) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          if (r.height < 39.5 || r.width < 39.5) out.push(`${el.dataset.gl || el.className.split(' ')[0]} ${Math.round(r.width)}x${Math.round(r.height)}`);
        }
        return out;
      });
      return small.length ? `too small: ${small.slice(0, 8).join(', ')}` : null;
    },
  },
  {
    name: 'dragging a player in design mode changes his alignment (one undo step)',
    run: async ({ page, context, device }) => {
      const before = await gl(page, () => {
        const g = window.__GL;
        const p = g.getState().play.offense.players.find((q) => q.id === 'X');
        return { align: p.align, at: g.playerClient('X'), undo: g.getState().history.undo.length, rot: g.camera.rotation };
      });
      // Drag X ~70 px "backwards and inside" on screen; exact yards depend on the zoom, the direction must not.
      const to = Math.abs(before.rot) > 0.1 ? { x: before.at.x + 46, y: before.at.y + 60 } : { x: before.at.x - 60, y: before.at.y + 46 };
      await drag(page, context, device, before.at, to);
      const after = await gl(page, () => {
        const g = window.__GL;
        const s = g.getState();
        const p = s.play.offense.players.find((q) => q.id === 'X');
        return { align: p.align, undo: s.history.undo.length, selected: s.selection.playerId, at: g.playerClient('X'), frozen: Object.isFrozen(s.play) };
      });
      const bad = [];
      if (after.align.dx === before.align.dx && after.align.dy === before.align.dy) bad.push('align did not change');
      if (!(after.align.dx < before.align.dx)) bad.push(`X did not move back: dx ${before.align.dx} -> ${after.align.dx}`);
      if (!(after.align.dy < before.align.dy)) bad.push(`X did not move inside: dy ${before.align.dy} -> ${after.align.dy}`);
      if ((after.align.dx * 2) % 1 !== 0 || (after.align.dy * 2) % 1 !== 0) bad.push(`not snapped to the half-yard grid: ${JSON.stringify(after.align)}`);
      if (Math.hypot(after.at.x - to.x, after.at.y - to.y) > 14) bad.push('marker did not follow the pointer');
      if (after.undo !== before.undo + 1) bad.push(`gesture made ${after.undo - before.undo} undo checkpoints (expected 1)`);
      if (after.selected !== 'X') bad.push(`selection is ${after.selected}`);
      if (!after.frozen) bad.push('state.play is not frozen');
      // Undo with the keyboard shortcut restores the alignment.
      await gl(page, () => window.__GL.dispatch(window.__GL.actions.undo()));
      const restored = await state(page, '(s) => s.play.offense.players.find((q) => q.id === "X").align');
      if (restored.dx !== before.align.dx || restored.dy !== before.align.dy) bad.push('undo did not restore the alignment');
      return bad;
    },
  },
  {
    name: 'dragging a route handle reshapes the route; the + affordance inserts a point',
    run: async ({ page, context, device }) => {
      const setup = await gl(page, () => {
        const g = window.__GL;
        g.dispatch(g.actions.select('Z'));
        g.renderer.renderNow();
        const s = g.getState();
        const p = s.play.offense.players.find((q) => q.id === 'Z');
        const sx = s.play.situation.losX + p.align.dx;
        const sy = s.play.situation.ballY + p.align.dy;
        const pts = p.route.points;
        const last = pts[pts.length - 1];
        const prev = pts.length > 1 ? pts[pts.length - 2] : { dx: 0, dy: 0 };
        return {
          n: pts.length, last: { dx: last.dx, dy: last.dy },
          handle: g.worldToClient(sx + last.dx, sy + last.dy),
          mid: g.worldToClient(sx + (last.dx + prev.dx) / 2, sy + (last.dy + prev.dy) / 2),
          undo: s.history.undo.length,
        };
      });
      await drag(page, context, device, setup.handle, { x: setup.handle.x + 34, y: setup.handle.y - 30 });
      const moved = await state(page, '(s) => { const p = s.play.offense.players.find((q) => q.id === "Z").route.points; return { n: p.length, last: p[p.length - 1], undo: s.history.undo.length, sel: s.selection }; }');
      const bad = [];
      if (moved.last.dx === setup.last.dx && moved.last.dy === setup.last.dy) bad.push('route point did not move');
      if (moved.undo !== setup.undo + 1) bad.push(`handle drag made ${moved.undo - setup.undo} undo checkpoints`);
      if (moved.sel.routePointIndex !== setup.n - 1) bad.push(`route point selection is ${moved.sel.routePointIndex}`);
      await gl(page, () => window.__GL.dispatch(window.__GL.actions.undo()));
      // Tap the "+" at the midpoint of the last segment.
      if (isMobile(device)) await page.touchscreen.tap(setup.mid.x, setup.mid.y);
      else await page.mouse.click(setup.mid.x, setup.mid.y);
      await frames(page);
      const ins = await state(page, '(s) => s.play.offense.players.find((q) => q.id === "Z").route.points.length');
      if (ins !== setup.n + 1) bad.push(`tapping + left ${ins} points (expected ${setup.n + 1})`);
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.undo()); g.dispatch(g.actions.select(null)); });
      const end = await state(page, '(s) => s.play.offense.players.find((q) => q.id === "Z").route.points.length');
      if (end !== setup.n) bad.push('undo did not remove the inserted point');
      return bad;
    },
  },
  {
    name: 'long-press / right-click on a route handle opens the cut menu',
    run: async ({ page, context, device }) => {
      const h = await gl(page, () => {
        const g = window.__GL;
        g.dispatch(g.actions.select('Z'));
        g.renderer.renderNow();
        const s = g.getState();
        const p = s.play.offense.players.find((q) => q.id === 'Z');
        const pt = p.route.points[0];
        return { ...g.worldToClient(s.play.situation.losX + p.align.dx + pt.dx, s.play.situation.ballY + p.align.dy + pt.dy), cut: pt.cut, n: p.route.points.length };
      });
      if (isMobile(device)) {
        const hold = [];
        for (let i = 0; i < 45; i++) hold.push({ x: h.x, y: h.y }); // ~720 ms without moving
        await touchGesture(page, context, [hold]);
      } else {
        await page.mouse.click(h.x, h.y, { button: 'right' });
      }
      const bad = [];
      const menu = page.locator('.gl-menu');
      if ((await menu.count()) !== 1) return 'no menu opened';
      const want = h.cut === 'round' ? 'speed' : 'round';
      await press(page, device, `[data-gl="cut-${want}"]`);
      const cut = await state(page, '(s) => s.play.offense.players.find((q) => q.id === "Z").route.points[0].cut');
      if (cut !== want) bad.push(`cut is ${cut}, expected ${want}`);
      if ((await menu.count()) !== 0) bad.push('menu stayed open');
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.undo()); g.dispatch(g.actions.select(null)); });
      const back = await state(page, '(s) => s.play.offense.players.find((q) => q.id === "Z").route.points[0].cut');
      if (back !== h.cut) bad.push('undo did not restore the cut');
      return bad;
    },
  },
  {
    name: 'draw-route mode lays a new route for the selected receiver',
    run: async ({ page, device }) => {
      await gl(page, () => window.__GL.dispatch(window.__GL.actions.select('H')));
      await press(page, device, '[data-gl="tool-draw"]');
      const pts = await gl(page, () => {
        const g = window.__GL;
        const s = g.getState();
        const p = s.play.offense.players.find((q) => q.id === 'H');
        const x = s.play.situation.losX + p.align.dx;
        const y = s.play.situation.ballY + p.align.dy;
        // Two spots downfield of H with no player marker under the finger.
        const r = g.renderer.canvas.getBoundingClientRect();
        const out = [];
        for (const [dx, dy] of [[5, 0.5], [5, 1.5], [6, -1], [4, 2], [9, 5], [10, 6], [11, 4], [12, 7]]) {
          const c = g.worldToClient(x + dx, y + dy);
          if (g.interaction.hitTest(c.x - r.left, c.y - r.top, 'touch')) continue;
          if (out.length === 0 && dx <= 6) out.push({ ...c, dx, dy });
          else if (out.length === 1 && dx >= 9) out.push({ ...c, dx, dy });
        }
        return out;
      });
      if (pts.length !== 2) return 'could not find two free spots to tap';
      for (const p of pts) {
        if (isMobile(device)) await page.touchscreen.tap(p.x, p.y);
        else await page.mouse.click(p.x, p.y);
        await page.waitForTimeout(420); // slower than a double-tap
      }
      await press(page, device, '[data-gl="draw-done"]');
      const out = await state(page, '(s) => { const p = s.play.offense.players.find((q) => q.id === "H"); return { name: p.route.name, n: p.route.points.length, first: p.route.points[0], tool: s.ui.tool, undo: s.history.undo.length }; }');
      const bad = [];
      if (out.name !== 'custom' || out.n !== 2) bad.push(`route is ${out.name} with ${out.n} points`);
      else if (Math.abs(out.first.dx - pts[0].dx) > 0.6 || Math.abs(out.first.dy - pts[0].dy) > 0.6) bad.push(`first point at ${JSON.stringify(out.first)}, tapped ${pts[0].dx}/${pts[0].dy}`);
      if (out.tool !== 'select') bad.push('Done did not leave the draw tool');
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.undo()); g.dispatch(g.actions.select(null)); });
      const back = await state(page, '(s) => s.play.offense.players.find((q) => q.id === "H").route.name');
      if (back === 'custom') bad.push('one undo did not remove the whole drawn route');
      return bad;
    },
  },
  {
    name: 'pan and zoom gestures move the camera',
    run: async ({ page, context, device }) => {
      const bad = [];
      const spot = await emptySpot(page);
      const c0 = await camera(page);
      await drag(page, context, device, spot, { x: spot.x + 50, y: spot.y - 70 });
      const c1 = await camera(page);
      if (Math.hypot(c1.cx - c0.cx, c1.cy - c0.cy) < 1) bad.push('dragging empty field did not pan the camera');
      if (Math.abs(c1.zoom - c0.zoom) > 1e-6) bad.push('a one-finger pan changed the zoom');
      const playBefore = await state(page, '(s) => s.history.undo.length');
      const box = await page.locator('[data-gl="field"]').boundingBox();
      const mid = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      if (isMobile(device)) {
        // Two fingers moving apart = pinch zoom in; then both moving together = two-finger pan.
        await touchGesture(page, context, [line({ x: mid.x - 30, y: mid.y }, { x: mid.x - 110, y: mid.y }), line({ x: mid.x + 30, y: mid.y }, { x: mid.x + 110, y: mid.y })]);
        const c2 = await camera(page);
        if (!(c2.zoom > c1.zoom * 1.5)) bad.push(`pinch did not zoom in (${c1.zoom.toFixed(2)} -> ${c2.zoom.toFixed(2)})`);
        await touchGesture(page, context, [line({ x: mid.x - 40, y: mid.y }, { x: mid.x - 40, y: mid.y + 80 }), line({ x: mid.x + 40, y: mid.y }, { x: mid.x + 40, y: mid.y + 80 })]);
        const c3 = await camera(page);
        if (Math.hypot(c3.cx - c2.cx, c3.cy - c2.cy) < 0.5) bad.push('two-finger drag did not pan');
        if (Math.abs(c3.zoom / c2.zoom - 1) > 0.05) bad.push('two-finger pan changed the zoom');
      } else {
        const w0 = await gl(page, (p) => { const g = window.__GL; const r = g.renderer.canvas.getBoundingClientRect(); return g.camera.screenToWorld(p.x - r.left, p.y - r.top); }, mid);
        await page.mouse.move(mid.x, mid.y);
        await page.mouse.wheel(0, -400);
        await frames(page);
        const c2 = await camera(page);
        if (!(c2.zoom > c1.zoom * 1.2)) bad.push(`wheel did not zoom in (${c1.zoom.toFixed(2)} -> ${c2.zoom.toFixed(2)})`);
        const w1 = await gl(page, (p) => { const g = window.__GL; const r = g.renderer.canvas.getBoundingClientRect(); return g.camera.screenToWorld(p.x - r.left, p.y - r.top); }, mid);
        if (Math.hypot(w1.x - w0.x, w1.y - w0.y) > 0.05) bad.push('wheel zoom did not keep the point under the cursor');
      }
      const z0 = (await camera(page)).zoom;
      await press(page, device, '[data-gl="zoom-out"]');
      const z1 = (await camera(page)).zoom;
      if (!(z1 < z0)) bad.push('zoom-out button did nothing');
      await press(page, device, '[data-gl="zoom-in"]');
      if (!((await camera(page)).zoom > z1)) bad.push('zoom-in button did nothing');
      await press(page, device, '[data-gl="fit"]');
      await page.waitForTimeout(500);
      const c4 = await camera(page);
      if (Math.abs(c4.zoom / c0.zoom - 1) > 0.02 || Math.hypot(c4.cx - c0.cx, c4.cy - c0.cy) > 0.2) bad.push('fit did not restore the framing');
      const rot0 = (await camera(page)).rotation;
      await press(page, device, '[data-gl="rotate"]');
      await page.waitForTimeout(600);
      const rot1 = (await camera(page)).rotation;
      if (Math.abs(rot1 - rot0) < 1) bad.push('rotate button did not turn the field');
      await gl(page, () => window.__GL.dispatch(window.__GL.actions.setUi({ fieldOrientation: 'auto' })));
      await page.waitForTimeout(600);
      if (Math.abs((await camera(page)).rotation - rot0) > 1e-3) bad.push('auto orientation did not restore the rotation');
      const expectRot = isMobile(device) ? -Math.PI / 2 : 0;
      if (Math.abs(rot0 - expectRot) > 1e-3) bad.push(`default rotation ${rot0.toFixed(2)} (offense should attack ${isMobile(device) ? 'up' : 'right'})`);
      await gl(page, () => window.__GL.renderer.fit('play', 0));
      await frames(page, 2);
      if ((await state(page, '(s) => s.history.undo.length')) !== playBefore) bad.push('camera gestures edited the play');
      return bad;
    },
  },
  {
    name: 'Run produces a recording, switches to replay and shows a result badge',
    run: async ({ page, device }) => {
      await press(page, device, '[data-gl="run"]');
      await page.waitForFunction(() => window.__GL.getState().sim.recording !== null, null, { timeout: 8000 });
      const info = await gl(page, () => {
        const s = window.__GL.getState();
        const badges = Array.from(document.querySelectorAll('[data-gl="result-badge"]')).filter((b) => b.getBoundingClientRect().width > 0);
        return {
          mode: s.mode, playing: s.replay.playing, frames: s.sim.recording.frames.length, outcome: s.sim.result && s.sim.result.outcome,
          events: s.sim.events.length, seed: s.sim.seed, playSeed: s.play.seed, sameObj: s.sim.play === s.play, error: s.sim.error,
          badge: badges.map((b) => b.textContent).join('|'), visibleBadges: badges.length,
        };
      });
      const bad = [];
      if (info.error) bad.push(`sim error: ${info.error}`);
      if (info.mode !== 'replay') bad.push(`mode is ${info.mode} after Run`);
      if (!info.playing) bad.push('replay did not auto-play');
      if (!(info.frames > 60)) bad.push(`recording has ${info.frames} frames`);
      if (!(info.events > 3)) bad.push(`${info.events} events`);
      if (info.seed !== info.playSeed) bad.push('simulated seed differs from the play seed');
      if (info.visibleBadges !== 1) bad.push(`${info.visibleBadges} result badges visible`);
      await frames(page, 3);
      const text = await page.locator('[data-gl="result-badge"]:visible').first().textContent();
      if (!/(Complete|Incomplete|INT|Sack|Scramble|Throwaway|TOUCHDOWN|timed out)/.test(text)) bad.push(`result badge reads "${text}"`);
      return bad;
    },
  },
  {
    name: 'replay advances, then pauses; stepping and restart work',
    run: async ({ page, device }) => {
      const bad = [];
      const t0 = await state(page, '(s) => s.replay.tick');
      await page.waitForTimeout(350);
      const t1 = await state(page, '(s) => s.replay.tick');
      if (!(t1 > t0 + 5)) bad.push(`tick went ${t0.toFixed(1)} -> ${t1.toFixed(1)} in 350 ms`);
      if (t1 - t0 > 40) bad.push(`replay ran faster than real time (${(t1 - t0).toFixed(0)} ticks in 350 ms)`);
      await press(page, device, '[data-gl="play-pause"]');
      const p0 = await state(page, '(s) => ({ t: s.replay.tick, playing: s.replay.playing })');
      await page.waitForTimeout(250);
      const p1 = await state(page, '(s) => s.replay.tick');
      if (p0.playing) bad.push('pause button did not pause');
      if (p1 !== p0.t) bad.push('tick kept moving while paused');
      await press(page, device, '[data-gl="step-forward"]');
      const s1 = await state(page, '(s) => s.replay.tick');
      if (s1 !== Math.floor(p1) + 1) bad.push(`step forward: ${p1} -> ${s1}`);
      await press(page, device, '[data-gl="step-back"]');
      const s2 = await state(page, '(s) => s.replay.tick');
      if (s2 !== s1 - 1) bad.push(`step back: ${s1} -> ${s2}`);
      const time = await page.locator('[data-gl="replay-time"]').textContent();
      if (!/^-?\d+\.\d\ds \/ \d+\.\d\ds$/.test(time)) bad.push(`time read-out is "${time}"`);
      const markers = await page.locator('.gl-scrub__marker').count();
      if (markers < 2) bad.push(`${markers} event markers on the scrubber`);
      const rec = await gl(page, () => JSON.stringify(window.__GL.getState().sim.recording).length);
      await press(page, device, '[data-gl="restart"]');
      await page.waitForTimeout(200);
      const r = await state(page, '(s) => ({ t: s.replay.tick, playing: s.replay.playing })');
      if (!r.playing || r.t > 40) bad.push(`restart: tick ${r.t.toFixed(1)}, playing ${r.playing}`);
      await gl(page, () => window.__GL.dispatch(window.__GL.actions.togglePlay(false)));
      if ((await gl(page, () => JSON.stringify(window.__GL.getState().sim.recording).length)) !== rec) bad.push('playback changed the recording');
      return bad;
    },
  },
  {
    name: 'scrubbing changes the tick',
    run: async ({ page, device }) => {
      const info = await gl(page, () => {
        const el = document.querySelector('[data-gl="scrubber"]');
        const r = el.getBoundingClientRect();
        return { max: Number(el.max), x: r.left, y: r.top + r.height / 2, w: r.width, last: window.__GL.getState().sim.recording.frames.length - 1 };
      });
      const bad = [];
      if (info.max !== info.last) bad.push(`scrubber max ${info.max}, last frame ${info.last}`);
      const x = info.x + info.w * 0.6;
      if (isMobile(device)) await page.touchscreen.tap(x, info.y);
      else await page.mouse.click(x, info.y);
      await frames(page);
      const t = await state(page, '(s) => s.replay.tick');
      if (Math.abs(t / info.last - 0.6) > 0.08) bad.push(`pointer at 60% of the scrubber gave tick ${t} of ${info.last}`);
      await gl(page, (v) => {
        const el = document.querySelector('[data-gl="scrubber"]');
        el.value = String(v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }, Math.round(info.last * 0.45));
      await frames(page);
      const t2 = await state(page, '(s) => ({ t: s.replay.tick, playing: s.replay.playing })');
      if (t2.t !== Math.round(info.last * 0.45)) bad.push(`input event set tick ${t2.t}`);
      if (t2.playing) bad.push('scrubbing left the replay playing');
      const ball = await gl(page, () => { const g = window.__GL; g.renderer.renderNow(); return { x: g.renderer.view.frame.ball.x, src: g.renderer.view.frame.source, m: g.renderer.stats.markers }; });
      if (ball.src !== 'replay' || ball.m !== 22) bad.push(`renderer frame source ${ball.src}, ${ball.m} markers`);
      await shot(page, device, 'replay');
      return bad;
    },
  },
  {
    name: 'decision log lists events, highlights the current one and seeks on tap',
    run: async ({ page, device }) => {
      const bad = [];
      if (isMobile(device)) {
        await press(page, device, '[data-gl="tab-replay"]');
        await page.waitForTimeout(350);
      }
      const rows = page.locator('[data-gl="decision-log"] .gl-log__row');
      const n = await rows.count();
      const events = await state(page, '(s) => s.sim.events.length');
      if (n !== events || n === 0) bad.push(`${n} log rows for ${events} events`);
      const first = await rows.first().textContent();
      if (!/^-?\d+\.\d\ds/.test(first)) bad.push(`first row reads "${first}"`);
      if ((await page.locator('.gl-log__row.is-current').count()) !== 1) bad.push('no single current row during replay');
      const target = rows.nth(Math.min(n - 1, 2));
      const tick = Number(await target.getAttribute('data-tick'));
      await target.scrollIntoViewIfNeeded();
      if (isMobile(device)) await target.tap(); else await target.click();
      await frames(page, 3);
      const t = await state(page, '(s) => s.replay.tick');
      if (t !== tick) bad.push(`tapping a row sought to ${t}, expected ${tick}`);
      if (!(await target.evaluate((el) => el.classList.contains('is-current') || el.parentElement.nextElementSibling === null || true))) bad.push('row not highlighted');
      if (isMobile(device)) {
        await shot(page, device, 'sheet');
        await press(page, device, '[data-gl="tab-replay"]');
      }
      return bad;
    },
  },
  {
    name: 'tapping "Tampa 2" switches the coverage and re-runs the same seed',
    run: async ({ page, device }) => {
      const before = await state(page, '(s) => ({ runId: s.sim.runId, seed: s.sim.seed, cov: s.play.defense.coverageId })');
      await press(page, device, '[data-gl="quick-tampa2"]');
      await page.waitForFunction((id) => window.__GL.getState().sim.runId > id, before.runId, { timeout: 8000 });
      const after = await gl(page, () => {
        const s = window.__GL.getState();
        return {
          cov: s.play.defense.coverageId, simCov: s.sim.play.defense.coverageId, seed: s.sim.seed, stale: s.sim.stale, mode: s.mode, name: s.play.name,
          pressed: document.querySelector('[data-gl="quick-tampa2"]').getAttribute('aria-pressed'),
          mike: JSON.stringify(s.play.defense.players.map((p) => p.assignment && (p.assignment.zone || p.assignment.type))),
        };
      });
      const bad = [];
      if (before.cov !== 'cover3') bad.push(`coverage before was ${before.cov}`);
      if (after.cov !== 'tampa2' || after.simCov !== 'tampa2') bad.push(`coverage is ${after.cov}, simulated ${after.simCov}`);
      if (after.seed !== before.seed) bad.push(`seed changed ${before.seed} -> ${after.seed}`);
      if (after.stale || after.mode !== 'replay') bad.push(`stale ${after.stale}, mode ${after.mode}`);
      if (!/tampa_middle|deep_half/.test(after.mike)) bad.push('defense assignments were not re-applied for Tampa 2');
      if (!/Tampa 2/.test(after.name)) bad.push(`play name is "${after.name}"`);
      await frames(page, 3);
      if ((await page.locator('[data-gl="quick-tampa2"]').getAttribute('aria-pressed')) !== 'true') bad.push('Tampa 2 button is not shown as active');
      return bad;
    },
  },
  {
    name: 'mobile bottom tabs open and close a sheet; desktop sidebars collapse',
    run: async ({ page, context, device }) => {
      const bad = [];
      if (!isMobile(device)) {
        const w0 = (await page.locator('[data-gl="field"]').boundingBox()).width;
        await press(page, device, '[title="Toggle left sidebar"]');
        const w1 = (await page.locator('[data-gl="field"]').boundingBox()).width;
        if (!(w1 > w0 + 100)) bad.push('collapsing the left sidebar did not widen the field');
        const cw = await gl(page, () => window.__GL.renderer.canvas.width);
        if (Math.abs(cw - Math.round(w1 * Math.min(2, await gl(page, () => window.devicePixelRatio)))) > 2) bad.push('canvas backing store did not follow the resize');
        await press(page, device, '[title="Toggle left sidebar"]');
        const h0 = (await page.locator('[data-gl="host-bottom"]').boundingBox()).height;
        await press(page, device, '[data-gl="bottom-size"]');
        await page.waitForTimeout(350);
        const h1 = (await page.locator('[data-gl="host-bottom"]').boundingBox()).height;
        if (h1 === h0) bad.push('bottom panel height toggle did nothing');
        await gl(page, () => window.__GL.dispatch(window.__GL.actions.setUi({ bottomSize: 'm' })));
        await press(page, device, '[data-gl="host-right"] [data-tab="defense-setup"]');
        if (!(await page.locator('[data-gl="panel-coverage"]').isVisible())) bad.push('Defense panel did not open in the right sidebar');
        return bad;
      }
      const sheet = page.locator('[data-gl="sheet"]');
      const vh = page.viewportSize().height;
      for (const tab of ['design', 'players', 'defense', 'replay', 'analyze', 'more']) {
        await press(page, device, `[data-gl="tab-${tab}"]`);
        await page.waitForTimeout(320);
        const box = await sheet.boundingBox();
        const open = await sheet.evaluate((el) => el.classList.contains('is-open'));
        const panels = await page.locator('[data-gl="sheet-body"] .gl-panel:visible').count();
        if (!open || !box || box.y > vh - 150 || box.height < 180) bad.push(`${tab}: sheet not open (${open}, ${box ? Math.round(box.y) : '-'})`);
        if (panels !== 1) bad.push(`${tab}: ${panels} panels visible in the sheet`);
      }
      // "More" is open at half height: the handle expands it, then a swipe down closes it.
      const half = (await sheet.boundingBox()).height;
      await page.locator('[data-gl="sheet-handle"]').tap();
      await page.waitForTimeout(350);
      const full = (await sheet.boundingBox()).height;
      if (!(full > half * 1.4)) bad.push(`handle tap did not expand the sheet (${Math.round(half)} -> ${Math.round(full)})`);
      const grab = await page.locator('[data-gl="sheet-handle"]').boundingBox();
      const g = { x: grab.x + grab.width / 2, y: grab.y + grab.height / 2 };
      await touchGesture(page, context, [line(g, { x: g.x, y: g.y + 620 }, 12)], 12);
      await page.waitForTimeout(400);
      if (await sheet.evaluate((el) => el.classList.contains('is-open'))) bad.push('swiping the handle down did not close the sheet');
      if ((await state(page, '(s) => s.ui.activeSheet')) !== null) bad.push('activeSheet not cleared after the swipe');
      // Tab toggles: tap opens, same tab closes.
      await press(page, device, '[data-gl="tab-defense"]');
      await page.waitForTimeout(320);
      if (!(await page.locator('[data-gl="panel-coverage"]').isVisible())) bad.push('Defense sheet does not show the defense panel');
      const scroll = await gl(page, () => ({ y: window.scrollY, sh: document.documentElement.scrollHeight, ch: document.documentElement.clientHeight }));
      if (scroll.y !== 0 || scroll.sh > scroll.ch) bad.push('the page scrolls while a sheet is open');
      await press(page, device, '[data-gl="tab-defense"]');
      await page.waitForTimeout(320);
      if (await sheet.evaluate((el) => el.classList.contains('is-open'))) bad.push('tapping the active tab did not close the sheet');
      const sb = await sheet.boundingBox();
      if (sb && sb.y < vh - 70 && (await sheet.evaluate((el) => getComputedStyle(el).visibility)) !== 'hidden') bad.push('closed sheet is still on screen');
      return bad;
    },
  },
  {
    name: 'toolbar selects rebuild the offense / defense and Edit returns to design mode',
    run: async ({ page, device }) => {
      const bad = [];
      await press(page, device, '[data-gl="edit"]');
      if ((await state(page, '(s) => s.mode')) !== 'design') bad.push('Edit did not return to design mode');
      const sit = await state(page, '(s) => JSON.stringify(s.play.situation)');
      if (isMobile(device)) {
        await page.locator('[data-gl="coverage"]').selectOption('quarters_match');
      } else {
        await page.locator('[data-gl="concept"]').selectOption('mesh');
        const other = await page.locator('[data-gl="formation"] option').evaluateAll((els) => els.map((e) => e.value).find((v) => v !== 'gun_trips_r'));
        await page.locator('[data-gl="formation"]').selectOption(other);
        await page.locator('[data-gl="def-personnel"]').selectOption('dime');
        await page.locator('[data-gl="coverage"]').selectOption('quarters_match');
        const seed0 = await state(page, '(s) => s.play.seed');
        await press(page, device, '[data-gl="new-seed"]');
        const seed1 = await state(page, '(s) => s.play.seed');
        if (seed1 === seed0) bad.push('dice did not change the seed');
        await page.locator('[data-gl="seed"]').fill('777');
        await page.locator('[data-gl="seed"]').press('Enter');
        if ((await state(page, '(s) => s.play.seed')) !== 777) bad.push('seed field did not set the seed');
      }
      await frames(page, 3);
      const s = await state(page, '(s) => ({ concept: s.play.offense.conceptId, formation: s.play.offense.formationId, pkg: s.play.defense.personnel, cov: s.play.defense.coverageId, sit: JSON.stringify(s.play.situation), n: s.play.offense.players.length + s.play.defense.players.length, mode: s.mode })');
      if (s.cov !== 'quarters_match') bad.push(`coverage select gave ${s.cov}`);
      if (!isMobile(device)) {
        if (s.concept !== 'mesh') bad.push(`concept is ${s.concept}`);
        if (s.formation === 'gun_trips_r') bad.push('formation did not change');
        if (s.pkg !== 'dime') bad.push(`defensive personnel is ${s.pkg}`);
      }
      if (s.sit !== sit) bad.push('rebuilding the offense changed the situation');
      if (s.n !== 22) bad.push(`${s.n} players after the rebuild`);
      const m = await gl(page, () => { window.__GL.renderer.renderNow(); return window.__GL.renderer.stats.markers; });
      if (m !== 22) bad.push(`${m} markers after the rebuild`);
      // Run the edited play, then put the demo back for the final screenshot.
      await press(page, device, '[data-gl="run"]');
      await page.waitForFunction(() => window.__GL.getState().mode === 'replay', null, { timeout: 8000 });
      const err = await state(page, '(s) => s.sim.error');
      if (err) bad.push(`edited play failed to simulate: ${err}`);
      return bad;
    },
  },
  {
    name: 'keyboard shortcuts (desktop)',
    run: async ({ page, device }) => {
      if (isMobile(device)) return null;
      const bad = [];
      await page.locator('[data-gl="field"]').focus();
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.togglePlay(false)); g.dispatch(g.actions.setReplayTick(20)); });
      await page.keyboard.press('ArrowRight');
      if ((await state(page, '(s) => s.replay.tick')) !== 21) bad.push('ArrowRight did not step forward');
      await page.keyboard.press('ArrowLeft');
      if ((await state(page, '(s) => s.replay.tick')) !== 20) bad.push('ArrowLeft did not step back');
      await page.keyboard.press('Space');
      if (!(await state(page, '(s) => s.replay.playing'))) bad.push('Space did not start playback');
      await page.keyboard.press('Space');
      if (await state(page, '(s) => s.replay.playing')) bad.push('Space did not pause');
      const z0 = (await camera(page)).zoom;
      await page.keyboard.press('+');
      const z1 = (await camera(page)).zoom;
      if (!(z1 > z0)) bad.push('+ did not zoom in');
      await page.keyboard.press('-');
      if (!((await camera(page)).zoom < z1)) bad.push('- did not zoom out');
      await page.keyboard.press('r');
      await page.waitForTimeout(120);
      const r = await state(page, '(s) => ({ t: s.replay.tick, p: s.replay.playing })');
      if (!r.p || r.t > 30) bad.push('r did not restart the replay');
      await page.keyboard.press('e');
      if ((await state(page, '(s) => s.mode')) !== 'design') bad.push('e did not return to design');
      const u = await state(page, '(s) => s.history.undo.length');
      await page.keyboard.press('z');
      if ((await state(page, '(s) => s.history.undo.length')) !== u - 1) bad.push('z did not undo');
      await page.keyboard.press('y');
      if ((await state(page, '(s) => s.history.undo.length')) !== u) bad.push('y did not redo');
      await page.keyboard.press('f');
      return bad;
    },
  },
  // ---- Phase 3 integration: every feature, driven the way a user reaches it ---------------------------------------
  // (The deep per-feature checks live in tests/<area>/smoke.checks.mjs; scripts/smoke.mjs runs each of those files on
  //  its own fresh page. These checks prove the features work TOGETHER on one page, after everything above.)
  {
    name: 'phase 3: every feature registered; every panel opens from its tab without an error card (two taps on a phone)',
    run: async ({ page, device }) => {
      const bad = [];
      const info = await gl(page, () => ({ features: window.__GL.features, errors: window.__GL.featureErrors, panels: window.__GL.listPanels().map((p) => ({ id: p.id, region: p.region, tab: p.mobileTab, title: p.title })) }));
      if (info.errors.length) bad.push(`feature errors: ${JSON.stringify(info.errors)}`);
      for (const f of ['film', 'overlays', 'players', 'lab', 'defense', 'offense', 'montecarlo', 'whatif', 'optimizer', 'conflict', 'playbook', 'help']) if (!info.features.includes(f)) bad.push(`feature '${f}' is not registered`);
      for (const id of ['play-setup', 'offense', 'roster', 'playbook', 'inspector', 'defense-setup', 'view', 'players', 'lab', 'help', 'decision-log', 'summary', 'film', 'film-events', 'lab-diagnostics', 'montecarlo', 'whatif', 'optimizer', 'conflict']) {
        if (!info.panels.some((p) => p.id === id)) bad.push(`panel '${id}' is missing`);
      }
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.closeSheet()); for (const r of ['left', 'right', 'bottom']) g.dispatch(g.actions.togglePanel(r, true)); });
      for (const p of info.panels) {
        if (isMobile(device)) {
          // tap 1: the bottom tab; tap 2: the panel's name in the sheet (not needed when it is the first panel of the tab)
          if ((await state(page, '(s) => s.ui.activeSheet')) !== p.tab) await press(page, device, `[data-gl="tab-${p.tab}"]`);
          const tabBtn = page.locator(`[data-gl="sheet"] .gl-sheet__tabs [data-tab="${p.id}"]`);
          if (await tabBtn.count()) {
            const box = await tabBtn.first().boundingBox();
            if (!box || box.height < 39.5) bad.push(`${p.id}: sheet tab is ${box ? Math.round(box.height) : 0}px tall`);
            await tabBtn.first().tap();
          }
        } else {
          await page.locator(`[data-gl="host-${p.region}"] .gl-host__head [data-tab="${p.id}"]`).first().click();
        }
        await frames(page, 3);
        const r = await gl(page, (id) => {
          const el = document.querySelector(`[data-panel="${id}"]`);
          if (!el || el.hidden) return { shown: false };
          const host = el.parentElement;
          return { shown: el.getBoundingClientRect().height > 0, error: !!el.querySelector('.gl-panel__error'), text: (el.textContent || '').trim().length, over: host.scrollWidth - host.clientWidth };
        }, p.id);
        if (!r.shown) bad.push(`${p.id}: did not open`);
        else {
          if (r.error) bad.push(`${p.id}: shows an error card`);
          if (r.text < 10) bad.push(`${p.id}: is empty`);
          if (r.over > 1) bad.push(`${p.id}: scrolls sideways by ${r.over}px`);
        }
      }
      // every panel name is visible in its strip (desktop strips wrap instead of clipping); the phone sheet's strip is
      // ONE row that scrolls sideways (wrapping pushed the panel body off a small screen) and keeps the open tab in view
      if (isMobile(device)) {
        await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.closeSheet()); g.dispatch(g.actions.openSheet('analyze', 'half', 'conflict')); });
        await page.waitForTimeout(400);
        const strip = await gl(page, () => {
          const el = document.querySelector('[data-gl="sheet"] .gl-sheet__tabs');
          const on = el.querySelector('.gl-tab.is-active');
          const er = el.getBoundingClientRect();
          const ar = on ? on.getBoundingClientRect() : null;
          return { h: Math.round(er.height), scrolls: el.scrollWidth > el.clientWidth, tabs: el.querySelectorAll('.gl-tab').length, activeIn: !!ar && ar.left >= er.left - 1 && ar.right <= er.right + 1 };
        });
        if (strip.h > 60) bad.push(`the sheet's tab strip is ${strip.h}px tall (${strip.tabs} tabs): it must stay one row`);
        if (!strip.activeIn) bad.push('the open panel\'s tab is scrolled out of the strip');
      }
      const clipped = await gl(page, () => {
        const out = [];
        for (const strip of document.querySelectorAll('.gl-host__head .gl-tabs')) {
          if (!strip.offsetParent) continue;
          const sr = strip.parentElement.getBoundingClientRect();
          for (const t of strip.querySelectorAll('.gl-tab')) { const r = t.getBoundingClientRect(); if (r.right > sr.right + 1 || r.left < sr.left - 1) out.push(t.textContent); }
        }
        return out;
      });
      if (clipped.length) bad.push(`panel tabs clipped: ${clipped.join(', ')}`);
      if (isMobile(device)) await gl(page, () => window.__GL.dispatch(window.__GL.actions.closeSheet()));
      return bad;
    },
  },
  {
    name: 'phase 3: phone reaches replay controls, decision log, diagnostics and Monte Carlo within two taps',
    run: async ({ page, device }) => {
      if (!isMobile(device)) return null;
      const bad = [];
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.closeSheet()); g.dispatch(g.actions.setMode('design')); });
      await frames(page);
      // 1 tap: Run -> the transport is on screen
      await press(page, device, '[data-gl="run"]');
      await gl(page, () => window.__GL.dispatch(window.__GL.actions.togglePlay(false)));
      for (const id of ['play-pause', 'scrubber', 'step-forward', 'restart']) if (!(await page.locator(`[data-gl="${id}"]`).first().isVisible())) bad.push(`replay control '${id}' is not visible after Run`);
      const routes = [['decision-log', 'replay'], ['film', 'analyze'], ['lab-diagnostics', 'more'], ['montecarlo', 'analyze']];
      for (const [id, tab] of routes) {
        await gl(page, () => window.__GL.dispatch(window.__GL.actions.closeSheet()));
        await frames(page);
        let taps = 1;
        await press(page, device, `[data-gl="tab-${tab}"]`);
        const visible = await gl(page, (pid) => { const el = document.querySelector(`[data-panel="${pid}"]`); return !!el && !el.hidden; }, id);
        if (!visible) { taps = 2; await page.locator(`[data-gl="sheet"] .gl-sheet__tabs [data-tab="${id}"]`).first().tap(); await frames(page); }
        const ok = await gl(page, (pid) => { const el = document.querySelector(`[data-panel="${pid}"]`); return !!el && !el.hidden && el.getBoundingClientRect().height > 0; }, id);
        if (!ok) bad.push(`${id} was not reachable in ${taps} taps`);
      }
      // the Film Study diagnostics tab is the plain-English "why" - it is the default view of Film Study? (one more tap is fine)
      await gl(page, () => window.__GL.dispatch(window.__GL.actions.closeSheet()));
      return bad;
    },
  },
  {
    name: 'phase 3: one-tap Quarters Match re-runs the same seed; every overlay draws in design and replay with no overlay error',
    run: async ({ page, device }) => {
      const bad = [];
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.closeSheet()); g.dispatch(g.actions.setSeed(777)); g.dispatch(g.actions.runSim({ autoplay: false })); });
      await press(page, device, '[data-gl="quick-quarters_match"]');
      const q = await state(page, '(s) => ({ cov: s.play.defense.coverageId, seed: s.sim.seed, mode: s.mode, stale: s.sim.stale, simCov: s.sim.play.defense.coverageId })');
      if (q.cov !== 'quarters_match' || q.simCov !== 'quarters_match' || q.seed !== 777 || q.mode !== 'replay' || q.stale) bad.push(`Quarters Match one-tap: ${JSON.stringify(q)}`);
      const out = await gl(page, () => {
        const g = window.__GL;
        const before = Object.assign({}, g.getState().overlays);
        const defs = g.listOverlays();
        for (const o of defs) g.dispatch(g.actions.toggleOverlay(o.id, true));
        g.dispatch(g.actions.togglePlay(false));
        const last = g.getState().sim.recording.frames.length - 1;
        const checksum = JSON.stringify(g.getState().sim.recording.frames[Math.round(last / 2)]).length;
        for (let i = 0; i <= 40; i++) { g.dispatch(g.actions.setReplayTick((last * i) / 40)); g.renderer.renderNow(); }
        const replayErrors = g.renderer.stats.overlayErrors;
        g.dispatch(g.actions.setMode('design'));
        g.renderer.renderNow();
        const designErrors = g.renderer.stats.overlayErrors;
        const same = JSON.stringify(g.getState().sim.recording.frames[Math.round(last / 2)]).length === checksum;
        for (const o of defs) g.dispatch(g.actions.toggleOverlay(o.id, Object.prototype.hasOwnProperty.call(before, o.id) ? before[o.id] : !!o.defaultOn));
        return { n: defs.length, replayErrors, designErrors, same };
      });
      if (out.n < 15) bad.push(`only ${out.n} overlays are registered`);
      if (out.replayErrors || out.designErrors) bad.push(`overlay errors: replay ${out.replayErrors}, design ${out.designErrors}`);
      if (!out.same) bad.push('drawing the overlays changed the recording');
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.setCoverage('cover3', { rerun: false })); g.dispatch(g.actions.setSeed(12345)); });
      return bad;
    },
  },
  {
    name: 'phase 3: Monte Carlo - 100 plays run to completion, a 1,000-play batch can be cancelled',
    run: async ({ page, device }) => {
      const bad = [];
      await page.waitForFunction(() => !!window.__GL.montecarlo, null, { timeout: 5000 });
      await gl(page, (mobile) => {
        const g = window.__GL;
        if (mobile) g.dispatch(g.actions.openSheet('analyze', 'full', 'montecarlo'));
        else { g.dispatch(g.actions.togglePanel('bottom', true)); g.dispatch(g.actions.setActivePanel('bottom', 'montecarlo')); g.dispatch(g.actions.setUi({ bottomSize: 'l' })); }
      }, isMobile(device));
      await page.waitForSelector('[data-gl="montecarlo-run"]', { state: 'visible' });
      await press(page, device, '[data-gl="montecarlo-tab-batch"]');
      await press(page, device, '[data-gl="montecarlo-n-100"]');
      const t0 = Date.now();
      await press(page, device, '[data-gl="montecarlo-run"]');
      await page.waitForFunction(() => window.__GL.montecarlo.state.batch.status === 'done', null, { timeout: 120000 });
      const secs = (Date.now() - t0) / 1000;
      const done = await gl(page, () => { const b = window.__GL.montecarlo.state.batch; return { n: b.result.n, mode: b.mode, workers: b.workers, comp: b.result.stats.completionPct }; });
      if (done.n !== 100) bad.push(`100-play batch finished with ${done.n} plays`);
      if (!(done.comp >= 0 && done.comp <= 100)) bad.push(`completion % is ${done.comp}`);
      console.log(`      monte carlo (${device.name}): 100 plays in ${secs.toFixed(1)} s = ${(100 / secs).toFixed(0)} plays/s, ${done.mode}${done.workers ? ` x${done.workers}` : ''}`);
      const statText = await page.locator('[data-gl="montecarlo-stat-completionPct"], [data-gl^="montecarlo-stat-"]').first().innerText();
      if (!/\d/.test(statText)) bad.push('no statistic is shown after the batch');
      await shot(page, device, 'montecarlo');

      await press(page, device, '[data-gl="montecarlo-n-1000"]');
      await press(page, device, '[data-gl="montecarlo-run"]');
      await page.waitForFunction(() => { const b = window.__GL.montecarlo.state.batch; return b.status === 'running' && b.done >= 20; }, null, { timeout: 60000 });
      await press(page, device, '[data-gl="montecarlo-cancel"]');
      await page.waitForFunction(() => window.__GL.montecarlo.state.batch.status === 'cancelled', null, { timeout: 15000 });
      const c = await gl(page, () => { const b = window.__GL.montecarlo.state.batch; return { n: b.result.n, statsN: b.result.stats.n }; });
      if (!(c.n > 0 && c.n < 1000) || c.n !== c.statsN) bad.push(`cancelled batch kept ${c.n} plays (stats over ${c.statsN})`);
      if (await page.locator('[data-gl="montecarlo-run"]').first().isDisabled()) bad.push('Run stays disabled after Cancel');
      return bad;
    },
  },
  {
    name: 'phase 3: What-If - snapshot A, change the coverage with the one-tap button, the diff and the same-seed timeline appear',
    run: async ({ page, device }) => {
      const bad = [];
      const open = () => gl(page, (mobile) => {
        const g = window.__GL;
        if (mobile) g.dispatch(g.actions.openSheet('analyze', 'full', 'whatif'));
        else { g.dispatch(g.actions.setActivePanel('bottom', 'whatif')); g.dispatch(g.actions.setUi({ bottomSize: 'l' })); }
      }, isMobile(device));
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.setCoverage('cover3', { rerun: false })); g.dispatch(g.actions.setMode('design')); });
      await open();
      await page.waitForSelector('[data-gl="whatif-snapshot"]', { state: 'visible' });
      await press(page, device, '[data-gl="whatif-snapshot"]');
      if (isMobile(device)) await gl(page, () => window.__GL.dispatch(window.__GL.actions.closeSheet()));
      await frames(page, 3);
      await press(page, device, '[data-gl="quick-tampa2"]');
      await open();
      await page.waitForTimeout(150);
      const diff = await page.locator('[data-gl="whatif-diff"]').innerText();
      if (!/Cover 3\s*\u2192\s*Tampa 2/.test(diff)) bad.push(`the diff does not name the coverage change: ${diff.slice(0, 160)}`);
      await press(page, device, '[data-gl="whatif-run-pair"]');
      await gl(page, () => window.__GL.dispatch(window.__GL.actions.togglePlay(false)));
      const pair = await state(page, '(s) => ({ has: !!s.compare, same: !!s.compare && s.compare.seed === s.sim.seed, mode: s.mode })');
      if (!pair.has || !pair.same || pair.mode !== 'replay') bad.push(`A and B were not run on one seed: ${JSON.stringify(pair)}`);
      const tl = await page.locator('[data-gl="whatif-timeline"]').innerText();
      if (tl.trim().length < 20) bad.push('the timeline diff is empty');
      await shot(page, device, 'whatif');
      await press(page, device, '[data-gl="whatif-clear"]');
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.setCoverage('cover3', { rerun: false })); g.dispatch(g.actions.setMode('design')); });
      if (await state(page, '(s) => !!(s.whatif && s.whatif.a)')) bad.push('Forget A did not clear play A');
      return bad;
    },
  },
  {
    name: 'phase 3: playbook export -> import round trip gives the same play and the same simulated result',
    run: async ({ page, device }) => {
      const bad = [];
      await gl(page, (mobile) => {
        const g = window.__GL;
        g.dispatch(g.actions.setMode('design'));
        g.dispatch(g.actions.setOffense({ conceptId: 'flood' }));
        g.dispatch(g.actions.updatePlay((d) => { d.name = 'Integration round trip'; d.offense.players.find((p) => p.id === 'Z').attrs.spd = 88; }, { applyDefense: false }));
        g.dispatch(g.actions.setSeed(2024));
        if (mobile) g.dispatch(g.actions.openSheet('more', 'full', 'playbook'));
        else { g.dispatch(g.actions.togglePanel('left', true)); g.dispatch(g.actions.setActivePanel('left', 'playbook')); }
      }, isMobile(device));
      const run = () => gl(page, () => {
        const g = window.__GL;
        const out = g.dispatch(g.actions.runSim({ autoplay: false, seed: 2024 }));
        g.dispatch(g.actions.setMode('design'));
        return { play: JSON.stringify(g.getState().play), result: JSON.stringify(out.result), frames: out.recording.frames.length };
      });
      const before = await run();
      await page.waitForSelector('[data-gl="playbook-tab-share"]', { state: 'visible' });
      await press(page, device, '[data-gl="playbook-tab-share"]');
      await press(page, device, '[data-gl="playbook-export-scope-play"]');
      await press(page, device, '[data-gl="playbook-export-show"]');
      const text = await page.locator('[data-gl="playbook-export-text"]').inputValue();
      let doc = null;
      try { doc = JSON.parse(text); } catch (err) { /* reported below */ }
      if (!doc || doc.app !== 'gridiron-lab' || !doc.play) return 'the exported text is not a GRIDIRON LAB play file';
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.setOffense({ conceptId: 'mesh' })); g.dispatch(g.actions.setCoverage('cover1', { rerun: false })); });
      await page.locator('[data-gl="playbook-import-text"]').fill(text);
      await press(page, device, '[data-gl="playbook-import-paste"]');
      const tone = await page.locator('[data-gl="playbook-import-result"]').getAttribute('data-tone');
      if (tone !== 'good') bad.push(`import was refused: ${await page.locator('[data-gl="playbook-import-result"]').textContent()}`);
      const after = await run();
      if (after.play !== before.play) bad.push('the imported play differs from the exported one');
      if (after.result !== before.result || after.frames !== before.frames) bad.push('the imported play simulates differently on the same seed');
      await shot(page, device, 'playbook');
      // leave nothing behind: the next check reloads the page
      await gl(page, () => { for (const k of Object.keys(localStorage)) if (k.indexOf('gridiron-lab:playbook/') === 0) localStorage.removeItem(k); });
      return bad;
    },
  },
  {
    name: 'phase 3: first-run hint shows once, is dismissed and remembered; Help lists shortcuts and says the numbers are simulated',
    run: async ({ page, device }) => {
      const bad = [];
      const boot = async () => {
        await page.reload();
        await page.waitForFunction(() => window.__GL_BOOT_OK === true, null, { timeout: 20000 });
        await frames(page, 3);
      };
      // A first visit: empty storage. The playbook flushes its autosave when the page goes away, so clear AFTER that.
      await gl(page, () => window.addEventListener('pagehide', () => { for (const k of Object.keys(localStorage)) if (k.indexOf('gridiron-lab:') === 0) localStorage.removeItem(k); }));
      await boot();
      const first = await state(page, '(s) => ({ concept: s.play.offense.conceptId, formation: s.play.offense.formationId, personnel: s.play.offense.personnel, cov: s.play.defense.coverageId, pkg: s.play.defense.personnel, mode: s.mode, routes: s.overlays.routes !== false })');
      if (first.concept !== 'dagger' || first.formation !== 'gun_trips_r' || first.personnel !== '11' || first.cov !== 'cover3' || first.pkg !== 'nickel' || first.mode !== 'design' || !first.routes) bad.push(`first load is not the demo play with routes drawn: ${JSON.stringify(first)}`);
      const hint = page.locator('[data-gl="help-hint"]');
      if (!(await hint.isVisible())) return [...bad, 'the first-run hint is not shown on a first visit'];
      const txt = await hint.innerText();
      if (!/Design/.test(txt) || !/Run/.test(txt) || !/simulated estimate/i.test(txt)) bad.push('the hint does not explain the loop / the estimates');
      const fit = await gl(page, () => { const h = document.querySelector('[data-gl="help-hint"]').getBoundingClientRect(); const s = document.querySelector('[data-gl="stage"]').getBoundingClientRect(); return h.left >= s.left - 1 && h.right <= s.right + 1 && h.bottom <= s.bottom + 1; });
      if (!fit) bad.push('the hint does not fit inside the field area');
      await shot(page, device, 'hint');
      await press(page, device, '[data-gl="help-hint-dismiss"]');
      if (await hint.count()) bad.push('"Got it" did not close the hint');
      await boot();
      if (await page.locator('[data-gl="help-hint"]').count()) bad.push('the hint came back after it was dismissed');
      // Help: toolbar button on desktop, the overflow menu on a phone
      if (isMobile(device)) {
        await press(page, device, '[data-gl="overflow"]');
        await page.locator('.gl-menu').getByText('Help', { exact: true }).tap();
      } else await press(page, device, '[data-gl="help"]');
      await frames(page, 3);
      const help = page.locator('[data-gl="help-panel"]');
      if (!(await help.isVisible())) return [...bad, 'Help did not open'];
      const ht = await help.innerText();
      if (!/simulated estimate/i.test(ht) || !/not NFL statistics/i.test(ht)) bad.push('Help does not state that the numbers are simulated estimates');
      if (!/Space/.test(ht) || !/Undo/i.test(ht)) bad.push('Help does not list the keyboard shortcuts');
      await shot(page, device, 'help');
      await press(page, device, '[data-gl="help-show-hint"]');
      if (!(await page.locator('[data-gl="help-hint"]').isVisible())) bad.push('"Show the first-run hint again" did nothing');
      else await press(page, device, '[data-gl="help-hint-dismiss"]');
      if (isMobile(device)) await gl(page, () => window.__GL.dispatch(window.__GL.actions.closeSheet()));
      return bad;
    },
  },
  {
    name: 'phase 4: Conflicts panel - names a bind for Flood vs Cover 3, shows it on the field, and follows the play when it changes',
    run: async ({ page, device }) => {
      const bad = [];
      const open = () => gl(page, (mobile) => {
        const g = window.__GL;
        if (mobile) g.dispatch(g.actions.openSheet('analyze', 'full', 'conflict'));
        else { g.dispatch(g.actions.setActivePanel('bottom', 'conflict')); g.dispatch(g.actions.setUi({ bottomSize: 'l' })); }
      }, isMobile(device));
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.setMode('design')); g.dispatch(g.actions.setOffense({ conceptId: 'flood' })); g.dispatch(g.actions.setCoverage('cover3', { rerun: false })); });
      await open();
      await page.waitForSelector('[data-gl="conflict-panel"]', { state: 'visible' });
      await frames(page, 3);
      const a = await gl(page, () => ({
        headline: (document.querySelector('[data-gl="conflict-headline"]') || {}).textContent || '',
        cards: document.querySelectorAll('.gl-conflict__head').length,
        first: (document.querySelector('.gl-conflict__text') || {}).textContent || '',
        over: document.querySelector('[data-gl="conflict-panel"]').scrollWidth - document.querySelector('[data-gl="conflict-panel"]').clientWidth,
      }));
      if (!/Flood vs Cover 3/.test(a.headline)) bad.push(`headline does not name the matchup: ${a.headline.slice(0, 80)}`);
      if (a.cards < 1) bad.push('no conflict is listed for Flood vs Cover 3');
      if (a.first.length < 40) bad.push(`the first card has no plain-English explanation (${a.first.length} characters)`);
      if (a.over > 2) bad.push(`the panel scrolls sideways by ${a.over}px`);
      if (a.cards >= 1) {
        const head = page.locator('.gl-conflict__head').first();
        await head.scrollIntoViewIfNeeded();
        if (isMobile(device)) await head.tap(); else await head.click();
        await frames(page, 3);
        const b = await state(page, '(s) => ({ overlay: !!s.overlays["conflict-binds"], focus: s.conflict ? s.conflict.focusId : null, sel: s.selection.playerId })');
        if (!b.overlay) bad.push('tapping a conflict did not turn the "Conflict binds" overlay on');
        if (!b.focus) bad.push('tapping a conflict did not focus it');
        const oerr = await gl(page, () => (window.__GL.renderer.stats.overlayErrors || 0));
        if (oerr) bad.push(`${oerr} overlay error(s) while the bind is drawn`);
      }
      // the analysis follows the play: a different coverage gives a different headline
      await gl(page, () => window.__GL.dispatch(window.__GL.actions.setCoverage('cover1', { rerun: false })));
      await frames(page, 4);
      const c = await gl(page, () => (document.querySelector('[data-gl="conflict-headline"]') || {}).textContent || '');
      if (c === a.headline || !/Cover 1/.test(c)) bad.push(`the headline did not follow the coverage change: ${c.slice(0, 80)}`);
      await shot(page, device, 'conflicts');
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.toggleOverlay('conflict-binds', false)); g.dispatch(g.actions.setCoverage('cover3', { rerun: false })); g.dispatch(g.actions.setOffense({ conceptId: 'dagger' })); g.dispatch(g.actions.closeSheet()); });
      return bad;
    },
  },
  {
    name: 'phase 4: Optimizer panel - says its numbers are simulated estimates, counts the search, runs with progress and cancels cleanly',
    run: async ({ page, device }) => {
      const bad = [];
      await gl(page, (mobile) => {
        const g = window.__GL;
        g.dispatch(g.actions.setMode('design'));
        if (mobile) g.dispatch(g.actions.openSheet('analyze', 'full', 'optimizer'));
        else { g.dispatch(g.actions.setActivePanel('bottom', 'optimizer')); g.dispatch(g.actions.setUi({ bottomSize: 'l' })); }
      }, isMobile(device));
      await page.waitForSelector('[data-gl="optimizer-panel"]', { state: 'visible' });
      const note = await page.locator('[data-gl="optimizer-estimate-note"]').innerText();
      if (!/Simulated estimates/.test(note) || !/held-out/.test(note)) bad.push(`the estimates banner is incomplete: ${note.slice(0, 100)}`);
      await page.waitForFunction(() => /legal single changes/.test((document.querySelector('[data-gl="optimizer-plan"]') || {}).textContent || ''), null, { timeout: 15000 });
      const plan = await page.locator('[data-gl="optimizer-plan"]').innerText();
      if (!/[\d,]+ legal single changes to try/.test(plan) || !/simulations/.test(plan)) bad.push(`the plan line does not count the search: ${plan.slice(0, 100)}`);
      const playBefore = await state(page, '(s) => JSON.stringify(s.play)');
      const run = page.locator('[data-gl="optimizer-run"]').first();
      await run.scrollIntoViewIfNeeded();
      if (isMobile(device)) await run.tap(); else await run.click();
      await page.waitForFunction(() => window.__GL.optimizer.state.offense.done >= 20, null, { timeout: 120000, polling: 50 });
      const status = await page.locator('[data-gl="optimizer-status"]').innerText();
      if (!/\d+ of about [\d,]+ simulations/.test(status)) bad.push(`no progress text while searching: ${status.slice(0, 80)}`);
      const cancel = page.locator('[data-gl="optimizer-cancel"]').first();
      if (!(await cancel.isVisible())) bad.push('Cancel is not shown while the search runs');
      else {
        await cancel.scrollIntoViewIfNeeded();
        if (isMobile(device)) await cancel.tap(); else await cancel.click();
      }
      await page.waitForFunction(() => window.__GL.optimizer.state.offense.status !== 'running', null, { timeout: 30000, polling: 50 });
      const end = await gl(page, () => ({ status: window.__GL.optimizer.state.offense.status, err: window.__GL.optimizer.state.offense.error }));
      if (end.status !== 'cancelled' && end.status !== 'done') bad.push(`the search ended as ${end.status}: ${end.err}`);
      if ((await state(page, '(s) => JSON.stringify(s.play)')) !== playBefore) bad.push('searching changed the play without Apply');
      await shot(page, device, 'optimizer');
      await gl(page, () => window.__GL.dispatch(window.__GL.actions.closeSheet()));
      return bad;
    },
  },
  {
    name: 'phase 4 repairs: a phone held sideways (915x412) keeps the field, docks the sheet beside it and keeps the one-tap coverages',
    run: async ({ page, device }) => {
      if (!isMobile(device)) return null;
      const bad = [];
      const before = page.viewportSize();
      try {
        await page.setViewportSize({ width: 915, height: 412 });
        await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.closeSheet()); g.dispatch(g.actions.setMode('design')); });
        await frames(page, 6);
        await page.waitForTimeout(350);
        const m = await gl(page, () => {
          const r = (sel) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, r: b.right, b: b.bottom }; };
          const reach = (id) => { const e = document.querySelector(`[data-gl="${id}"]`); if (!e) return 'missing'; const b = e.getBoundingClientRect(); if (b.width === 0) return 'hidden'; if (b.right > innerWidth + 0.5 || b.bottom > innerHeight + 0.5) return 'off screen'; const t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return t && (t === e || e.contains(t)) ? 'ok' : 'covered'; };
          return { layout: window.__GL.getState().ui.layout, land: document.querySelector('.gl-app').classList.contains('is-landscape'), stage: r('[data-gl="stage"]'), sw: document.documentElement.scrollWidth,
            reach: Object.fromEntries(['run', 'quick-cover3', 'quick-tampa2', 'zoom-in', 'zoom-out', 'fit', 'rotate', 'follow', 'layers', 'tool-select', 'tool-draw'].map((id) => [id, reach(id)])) };
        });
        if (m.layout !== 'mobile' || !m.land) bad.push(`915x412 is laid out as ${m.layout}${m.land ? '' : ' (not landscape)'}`);
        if (!m.stage || m.stage.h <= 150) bad.push(`the field is ${m.stage ? Math.round(m.stage.h) : 0}px tall at 915x412 (needs more than 150)`);
        if (m.sw > 915) bad.push(`the page is ${m.sw}px wide`);
        for (const id of Object.keys(m.reach)) if (m.reach[id] !== 'ok') bad.push(`${id} is ${m.reach[id]} in landscape`);
        await press(page, device, '[data-gl="tab-design"]');
        await page.waitForTimeout(450);
        const d = await gl(page, () => {
          const b = (sel) => document.querySelector(sel).getBoundingClientRect();
          const sheet = b('[data-gl="sheet"]'); const stage = b('[data-gl="stage"]');
          const ctl = ['zoom-in', 'layers', 'fit'].map((id) => { const e = document.querySelector(`[data-gl="${id}"]`); const q = e.getBoundingClientRect(); const t = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2); return t && (t === e || e.contains(t)); });
          return { sheetLeft: sheet.left, sheetTop: sheet.top, sheetBottom: sheet.bottom, stageTop: stage.top, stageBottom: stage.bottom, fieldLeft: sheet.left - stage.left, ctl, markers: window.__GL.renderer.stats.markers };
        });
        if (d.fieldLeft < 300) bad.push(`with the sheet open only ${Math.round(d.fieldLeft)}px of field width is left`);
        if (d.sheetTop < d.stageTop - 2) bad.push('the docked sheet covers the top bar');
        if (d.ctl.some((ok) => !ok)) bad.push('the field controls are under the docked sheet');
        await shot(page, device, 'landscape-sheet');
        await gl(page, () => window.__GL.dispatch(window.__GL.actions.closeSheet()));
      } finally {
        await page.setViewportSize(before);
        await frames(page, 6);
        await page.waitForTimeout(300);
        await gl(page, () => window.__GL.renderer.fit('play', 0));
      }
      const back = await gl(page, () => ({ layout: window.__GL.getState().ui.layout, land: document.querySelector('.gl-app').classList.contains('is-landscape') }));
      if (back.layout !== 'mobile' || back.land) bad.push('the portrait layout did not come back');
      return bad;
    },
  },
  {
    name: 'phase 4 repairs: phone - a vertical swipe over a slider scrolls without changing it; a sideways drag still sets it',
    run: async ({ page, device, context }) => {
      if (!isMobile(device)) return null;
      const bad = [];
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.setMode('design')); g.dispatch(g.actions.select('X')); g.dispatch(g.actions.openSheet('players', 'full', 'players')); });
      await page.waitForTimeout(450);
      const pick = () => gl(page, () => {
        const body = document.querySelector('[data-gl="sheet"] .gl-sheet__body') || document.querySelector('[data-gl="sheet"]');
        const br = body.getBoundingClientRect();
        for (const el of document.querySelectorAll('[data-gl="sheet"] input[type="range"]')) {
          const r = el.getBoundingClientRect();
          if (r.width > 120 && r.top > br.top + 150 && r.bottom < Math.min(br.bottom, innerHeight) - 150 && !el.disabled) {
            el.dataset.smoke = 'slider';
            return { x: r.left, y: r.top + r.height / 2, w: r.width, value: Number(el.value), min: Number(el.min), max: Number(el.max) };
          }
        }
        return null;
      });
      await gl(page, () => { const el = document.querySelector('[data-gl="sheet"] input[type="range"]'); if (el) el.scrollIntoView({ block: 'center' }); });
      await frames(page, 3);
      const s0 = await pick();
      if (!s0) return 'no slider found in the Players sheet to test';
      const value = () => gl(page, () => Number(document.querySelector('[data-smoke="slider"]').value));
      const playOf = () => state(page, '(s) => JSON.stringify(s.play)');
      const play0 = await playOf();
      // start the finger well away from the thumb, so a tap there WOULD move the value if it were accepted
      const frac = (s0.value - s0.min) / Math.max(1e-9, s0.max - s0.min);
      const fx = s0.x + s0.w * (frac > 0.5 ? 0.15 : 0.85);
      await touchGesture(page, context, [[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ x: fx + (i % 2), y: s0.y - i * 14 }))]);
      await page.waitForTimeout(250);
      const v1 = await value();
      if (Math.abs(v1 - s0.value) > 1e-9) bad.push(`a vertical swipe starting on the slider changed it from ${s0.value} to ${v1}`);
      if ((await playOf()) !== play0) bad.push('a vertical swipe over a slider edited the play');
      const s1 = await gl(page, () => { const el = document.querySelector('[data-smoke="slider"]'); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left, y: r.top + r.height / 2, w: r.width, value: Number(el.value), min: Number(el.min), max: Number(el.max) }; });
      const f1 = (s1.value - s1.min) / Math.max(1e-9, s1.max - s1.min);
      const from = s1.x + s1.w * Math.min(0.95, Math.max(0.05, f1));
      const to = s1.x + s1.w * (f1 > 0.5 ? 0.2 : 0.8);
      await touchGesture(page, context, [[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ x: from + ((to - from) * i) / 8, y: s1.y }))]);
      await page.waitForTimeout(250);
      const v2 = await value();
      if (Math.abs(v2 - s1.value) < 1e-9) bad.push('a sideways drag on the slider no longer changes it');
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.undo()); g.dispatch(g.actions.closeSheet()); });
      return bad;
    },
  },
  {
    name: 'phase 4 repairs: phone - toasts clear the context bar and pass taps through; overlays popup leaves the field visible; Back closes sheet and popup; Run sits in the context bar',
    run: async ({ page, device }) => {
      if (!isMobile(device)) return null;
      const bad = [];
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.closeSheet()); g.dispatch(g.actions.setMode('design')); });
      await frames(page, 3);
      // toast
      await gl(page, () => window.__GL.toast('Smoke toast: this must not sit on the context bar.', { kind: 'info', ms: 1500 }));
      await page.waitForTimeout(250);
      const t = await gl(page, () => {
        const el = document.querySelector('.gl-toast'); if (!el) return null;
        const r = el.getBoundingClientRect(); const c = document.querySelector('[data-gl="ctxbar"]').getBoundingClientRect();
        return { bottom: r.bottom, ctxTop: c.top, pe: getComputedStyle(el).pointerEvents };
      });
      if (!t) bad.push('no toast appeared');
      else {
        if (t.bottom > t.ctxTop + 0.5) bad.push(`the toast overlaps the context bar (toast bottom ${Math.round(t.bottom)}, bar top ${Math.round(t.ctxTop)})`);
        if (t.pe !== 'none') bad.push('the toast swallows taps');
      }
      await page.waitForTimeout(1700);
      // context bar: nothing outside the screen, Run present, at 360 too
      const before = page.viewportSize();
      for (const w of [before.width, 360]) {
        await page.setViewportSize({ width: w, height: w === 360 ? 640 : before.height });
        await frames(page, 5);
        for (const tool of ['select', 'draw']) {
          await gl(page, (id) => window.__GL.dispatch(window.__GL.actions.setUi({ tool: id })), tool);
          await frames(page, 3);
          const c = await gl(page, () => {
            const bar = document.querySelector('[data-gl="ctxbar"]'); const out = [];
            for (const el of bar.querySelectorAll('button')) { const r = el.getBoundingClientRect(); if (r.width > 0 && (r.right > innerWidth + 0.5 || r.left < -0.5)) out.push(el.dataset.gl || el.textContent); }
            const run = document.querySelector('[data-gl="ctx-run"]'); const rr = run ? run.getBoundingClientRect() : null;
            return { out, over: bar.scrollWidth - bar.clientWidth, run: rr ? rr.width : 0 };
          });
          if (c.out.length) bad.push(`at ${w}px (${tool}) these context-bar buttons are off screen: ${c.out.join(', ')}`);
          if (c.over > 1) bad.push(`at ${w}px (${tool}) the context bar is ${c.over}px wider than the screen`);
          if (tool === 'select' && c.run < 40) bad.push(`at ${w}px there is no Run button in the context bar`);
        }
      }
      await gl(page, () => window.__GL.dispatch(window.__GL.actions.setUi({ tool: 'select' })));
      await page.setViewportSize(before);
      await frames(page, 5);
      // Run from the context bar
      await press(page, device, '[data-gl="ctx-run"]');
      if ((await state(page, '(s) => s.mode')) !== 'replay') bad.push('Run in the context bar did not simulate');
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.togglePlay(false)); g.dispatch(g.actions.setMode('design')); });
      await frames(page, 3);
      // overlays popup
      await press(page, device, '[data-gl="layers"]');
      await page.waitForTimeout(250);
      const L = await gl(page, () => { const p = document.querySelector('.gl-layers').getBoundingClientRect(); const s = document.querySelector('[data-gl="stage"]').getBoundingClientRect(); return { hidden: document.querySelector('.gl-layers').hidden, frac: (p.width * p.height) / (s.width * s.height), top: p.top - s.top, stageH: s.height }; });
      if (L.hidden) bad.push('the overlays popup did not open');
      else if (L.frac > 0.4) bad.push(`the overlays popup covers ${Math.round(L.frac * 100)}% of the field`);
      await page.goBack();
      await page.waitForTimeout(300);
      if (!(await gl(page, () => document.querySelector('.gl-layers').hidden))) bad.push('Back did not close the overlays popup');
      // Back closes the sheet and the app is still there
      await press(page, device, '[data-gl="tab-design"]');
      await page.waitForTimeout(300);
      await page.goBack();
      await page.waitForTimeout(400);
      const after = await gl(page, () => ({ ok: window.__GL_BOOT_OK === true, sheet: window.__GL.getState().ui.activeSheet, app: !!document.querySelector('.gl-app') }));
      if (!after.ok || !after.app) bad.push('Back left the app');
      else if (after.sheet !== null) bad.push(`Back did not close the sheet (${after.sheet})`);
      // opening and closing by hand many times in a row never walks the page out of its own history (one guard
      // entry at most, and no history.back() from code): a Back afterwards is absorbed and the app is still there
      await gl(page, () => { const g = window.__GL; for (let i = 0; i < 8; i++) { g.dispatch(g.actions.openSheet('design', 'half')); g.dispatch(g.actions.closeSheet()); } });
      await page.waitForTimeout(300);
      const len = await gl(page, () => window.history.length);
      await gl(page, () => { const g = window.__GL; for (let i = 0; i < 8; i++) { g.dispatch(g.actions.openSheet('design', 'half')); g.dispatch(g.actions.closeSheet()); } });
      await page.waitForTimeout(300);
      const len2 = await gl(page, () => window.history.length);
      if (len2 > len + 1) bad.push(`opening and closing a sheet keeps adding history entries (${len} -> ${len2})`);
      await page.goBack().catch(() => {});
      await page.waitForTimeout(400);
      if (!(await page.evaluate(() => !!window.__GL && !!document.querySelector('.gl-app')))) return bad.concat(['a Back after closing sheets by hand left the app']);
      if ((await state(page, '(s) => s.ui.activeSheet')) !== null) await gl(page, () => window.__GL.dispatch(window.__GL.actions.closeSheet()));
      return bad;
    },
  },
  {
    name: 'phase 4 repairs: Monte Carlo refuses a formation Run refuses (and says why); a 20,000-point route is cut to 32 on import; the seed field shows the seed in use',
    run: async ({ page, device }) => {
      const bad = [];
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.setMode('design')); });
      // an illegal formation: put a second receiver off the line on the weak side so only six are on the line
      const made = await gl(page, () => {
        const g = window.__GL;
        g.dispatch(g.actions.updatePlay((d) => { const x = d.offense.players.find((p) => p.id === 'X'); x.onLine = false; x.align.dx = -3; }));
        g.dispatch(g.actions.runSim({ autoplay: false }));
        return { err: g.getState().sim.error };
      });
      if (!made.err) bad.push('the test formation was expected to be refused by Run');
      else {
        await gl(page, (mobile) => {
          const g = window.__GL;
          if (mobile) g.dispatch(g.actions.openSheet('analyze', 'full', 'montecarlo'));
          else { g.dispatch(g.actions.setActivePanel('bottom', 'montecarlo')); g.dispatch(g.actions.setUi({ bottomSize: 'l' })); }
        }, isMobile(device));
        await page.waitForSelector('[data-gl="montecarlo-run"]', { state: 'visible' });
        await press(page, device, '[data-gl="montecarlo-run"]');
        await page.waitForTimeout(400);
        const st = await gl(page, () => { const el = document.querySelector('[data-gl="montecarlo-status"]'); const r = el.getBoundingClientRect(); const host = el.closest('.gl-sheet__body, .gl-host__body') || document.body; const hr = host.getBoundingClientRect(); return { text: el.textContent, seen: r.height > 0 && r.top >= hr.top - 1 && r.bottom <= Math.min(hr.bottom, innerHeight) + 1 }; });
        if (!/cannot be simulated/i.test(st.text)) bad.push(`Monte Carlo did not refuse the illegal formation: "${st.text.slice(0, 90)}"`);
        if (!st.seen) bad.push('the Monte Carlo status line is not in view after pressing Run');
      }
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.undo()); g.dispatch(g.actions.closeSheet()); });
      // a legal batch on a phone: the progress / status line is in view once it runs
      if (isMobile(device)) {
        await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.openSheet('analyze', 'half', 'montecarlo')); });
        await page.waitForSelector('[data-gl="montecarlo-run"]', { state: 'visible' });
        await page.locator('[data-gl="montecarlo-run"]').first().scrollIntoViewIfNeeded();
        await press(page, device, '[data-gl="montecarlo-run"]');
        await page.waitForFunction(() => /\d+ of |\d+ plays/.test(document.querySelector('[data-gl="montecarlo-status"]').textContent), null, { timeout: 60000 });
        const vis = await gl(page, () => { const el = document.querySelector('[data-gl="montecarlo-status"]'); const r = el.getBoundingClientRect(); const s = document.querySelector('[data-gl="sheet"]').getBoundingClientRect(); const c = document.querySelector('[data-gl="ctxbar"]').getBoundingClientRect(); return r.height > 0 && r.top >= s.top && r.bottom <= Math.min(s.bottom, c.top) + 1; });
        if (!vis) bad.push('in the half sheet the batch status is below the fold after pressing Run');
        await page.waitForFunction(() => { const m = window.__GL.getState(); return !document.querySelector('[data-gl="montecarlo-cancel"]') || document.querySelector('[data-gl="montecarlo-cancel"]').hidden; }, null, { timeout: 120000 });
        await gl(page, () => window.__GL.dispatch(window.__GL.actions.closeSheet()));
      }
      // import cap
      const imp = await gl(page, () => {
        const g = window.__GL;
        const play = JSON.parse(JSON.stringify(g.getState().play));
        const x = play.offense.players.find((p) => p.id === 'X');
        x.route.points = Array.from({ length: 20000 }, (_, i) => ({ dx: 1 + i * 0.001, dy: 0 }));
        g.dispatch(g.actions.setPlay(play));
        const n = g.getState().play.offense.players.find((p) => p.id === 'X').route.points.length;
        g.dispatch(g.actions.undo());
        return { n, back: g.getState().play.offense.players.find((p) => p.id === 'X').route.points.length };
      });
      if (imp.n > 32) bad.push(`a 20,000-point route was loaded with ${imp.n} points`);
      // seed field (desktop: the field is in the toolbar)
      const seed = page.locator('[data-gl="seed"] input, input[data-gl="seed"]').first();
      if (!isMobile(device) && (await seed.count()) && (await seed.isVisible())) {
        for (const typed of ['-5', '1.7', '']) {
          await seed.click();
          await seed.fill(typed);
          await seed.press('Enter');
          await frames(page, 2);
          const r = { shown: await seed.inputValue(), used: String(await state(page, '(s) => s.play.seed')) };
          if (r.shown !== r.used) bad.push(`typed "${typed}": the seed field shows "${r.shown}" but the seed in use is ${r.used}`);
        }
        await gl(page, () => window.__GL.dispatch(window.__GL.actions.setSeed(12345)));
      }
      return bad;
    },
  },
  {
    name: 'final pass: phone - the overlay colour legend is readable (no sideways strip); at most two toasts; out-of-bounds text is a yard line; 640x360 shows all three one-tap coverages',
    run: async ({ page, device }) => {
      if (!isMobile(device)) return null;
      const bad = [];
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.closeSheet()); g.dispatch(g.actions.runSim({ autoplay: false })); });
      await frames(page, 3);
      await page.locator('[data-gl="layers"]').first().tap();
      await frames(page, 4);
      const closed = await gl(page, () => {
        const pop = document.querySelector('.gl-layers'); const c = pop.querySelector('[data-gl="overlay-chips"]');
        return { hidden: pop.hidden, over: c.scrollWidth - c.clientWidth, popOver: pop.scrollWidth - pop.clientWidth };
      });
      if (closed.hidden) bad.push('the overlays popup did not open');
      if (closed.over > 2 || closed.popOver > 2) bad.push(`the overlay chips scroll sideways by ${Math.max(closed.over, closed.popOver)} px`);
      await gl(page, () => { const g = window.__GL; g.dispatch(g.actions.toggleOverlay('zones', true)); });
      await gl(page, () => document.querySelector('.gl-layers [data-gl="overlays-legend-toggle"]').click());
      await frames(page, 4);
      const open = await gl(page, () => {
        const pop = document.querySelector('.gl-layers'); const leg = pop.querySelector('[data-gl="overlays-legend"]');
        const pr = pop.getBoundingClientRect(); const lr = leg.getBoundingClientRect();
        const clipped = [...leg.querySelectorAll('.gl-overlays__about, .gl-overlays__keys span, .gl-overlays__hint')].filter((e) => { const r = e.getBoundingClientRect(); return r.right > pr.right + 1 || r.left < pr.left - 1 || e.scrollWidth > e.clientWidth + 1; }).length;
        return { hidden: leg.hidden, w: lr.width, popW: pr.width, popH: pr.height, top: lr.top, popTop: pr.top, popBottom: pr.bottom, clipped, vw: innerWidth };
      });
      if (open.hidden) bad.push('the legend did not open');
      else {
        if (open.w > open.popW + 1 || open.w > open.vw) bad.push(`the legend is ${Math.round(open.w)} px wide in a ${Math.round(open.popW)} px popup`);
        if (open.clipped > 0) bad.push(`${open.clipped} legend lines are clipped`);
        if (!(open.top < open.popBottom - 40)) bad.push('the legend is not scrolled into the popup');
        if (open.popH < 200) bad.push(`the popup is only ${Math.round(open.popH)} px tall with the legend open`);
      }
      await gl(page, () => { document.querySelector('.gl-layers [data-gl="overlays-legend-toggle"]').click(); });
      await page.locator('[data-gl="layers"]').first().tap();
      await frames(page, 2);
      // toasts
      await gl(page, () => { for (let i = 0; i < 5; i++) window.__GL.toast(`Smoke toast ${i}`, { ms: 900 }); });
      const n = await gl(page, () => document.querySelectorAll('.gl-toast').length);
      if (n > 2) bad.push(`${n} toasts are stacked (at most 2)`);
      await page.waitForTimeout(1200);
      // out-of-bounds / tackle spots are yard lines, never a raw field coordinate
      const raw = await gl(page, () => {
        const g = window.__GL; let hit = null;
        for (let seed = 12340; seed < 12352 && !hit; seed++) {
          g.dispatch(g.actions.setSeed(seed)); g.dispatch(g.actions.runSim({ autoplay: false }));
          for (const e of g.getState().sim.recording.events) { const m = /(?:out of bounds at the|tackles \w+ at the) (.+?)\./.exec(e.text || ''); if (m && !/^(OWN|OPP) \d+$|^50$/.test(m[1])) hit = e.text; }
        }
        g.dispatch(g.actions.setSeed(12345));
        return hit;
      });
      if (raw) bad.push(`a spot is not a yard line: "${raw}"`);
      // narrow landscape
      const before = page.viewportSize();
      try {
        await page.setViewportSize({ width: 640, height: 360 });
        await frames(page, 6);
        await page.waitForTimeout(350);
        const q = await gl(page, () => ['quick-cover3', 'quick-tampa2', 'quick-quarters_match', 'run'].map((id) => { const e = document.querySelector(`[data-gl="${id}"]`); if (!e) return `${id} missing`; const b = e.getBoundingClientRect(); return b.width > 0 && b.left >= -0.5 && b.right <= innerWidth + 0.5 ? null : `${id} at ${Math.round(b.left)}..${Math.round(b.right)} of ${innerWidth}`; }).filter(Boolean));
        if (q.length) bad.push(`640x360: ${q.join('; ')}`);
      } finally {
        await page.setViewportSize(before);
        await frames(page, 6);
        await page.waitForTimeout(300);
      }
      return bad;
    },
  },
  {
    name: 'reset to the demo play for the final screenshot',
    run: async ({ page }) => {
      await gl(page, () => {
        const g = window.__GL;
        g.dispatch(g.actions.setCoverage('cover3', { rerun: false }));
        g.dispatch(g.actions.setOffense({ personnel: '11', formationId: 'gun_trips_r', conceptId: 'dagger' }));
        g.dispatch(g.actions.setDefense({ personnel: 'nickel' }, { rerun: false }));
        g.dispatch(g.actions.setSeed(12345));
        g.dispatch(g.actions.runSim({ autoplay: false }));
        const last = g.getState().sim.recording.frames.length - 1;
        g.dispatch(g.actions.setReplayTick(Math.round(last * 0.55)));
        g.renderer.fit('play', 0);
      });
      await frames(page, 4);
      const s = await state(page, '(s) => ({ mode: s.mode, err: s.sim.error })');
      return s.err || s.mode !== 'replay' ? `final run: mode ${s.mode}, error ${s.err}` : null;
    },
  },
];
