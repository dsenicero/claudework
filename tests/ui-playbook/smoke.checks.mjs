// GRIDIRON LAB - browser checks for the playbook feature (library, starter plays, import / export, PNG, history,
// autosave, link).
//   node scripts/build.mjs --out /tmp/gl-playbook/index.html
//   node scripts/smoke.mjs --file /tmp/gl-playbook/index.html --checks tests/ui-playbook/smoke.checks.mjs [--skip-core]
// One page per device (desktop 1440x900 mouse, mobile 412x915 touch), real clicks / taps, controls found by data-gl
// only. Nothing depends on the outcome of a seed. Screenshots: <outDir>/playbook-<device>-<view>.png; the exported
// pictures are written next to them as playbook-<device>-export-<kind>.png.

import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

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
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(outDir, `playbook-${device.name}-${name}.png`) });
}

const info = (page) => page.evaluate(() => {
  const s = window.__GL.getState();
  const lib = JSON.parse(localStorage.getItem('gridiron-lab:playbook/library') || '{"plays":[]}');
  return {
    name: s.play.name, concept: s.play.offense.conceptId, coverage: s.play.defense.coverageId, seed: s.play.seed,
    currentId: s.playbook.currentId, dirty: s.playbook.dirty, persisted: s.playbook.persisted, note: s.playbook.storageNote,
    undo: s.history.undo.length, redo: s.history.redo.length,
    stored: lib.plays.map((e) => ({ id: e.id, name: e.name, folder: e.folder, tags: e.tags, parentId: e.parentId })),
  };
});

async function openPanel(page, device, tab) {
  await page.evaluate((mobile) => {
    const { dispatch, actions, getState } = window.__GL;
    if (mobile) dispatch(actions.openSheet('more', 'full', 'playbook'));
    else {
      if (!getState().ui.panels.left) dispatch(actions.togglePanel('left'));
      dispatch(actions.setActivePanel('left', 'playbook'));
    }
  }, isMobile(device));
  await page.waitForSelector(g('playbook-panel'), { state: 'visible', timeout: 5000 });
  if (tab) await press(page, device, g(`playbook-tab-${tab}`));
  await frames(page);
}

async function dialog(page, device, values) {
  await page.waitForSelector(g('playbook-dialog-ok'), { state: 'visible', timeout: 5000 });
  for (const [field, value] of Object.entries(values)) await page.locator(g(`playbook-dialog-${field}`)).fill(value);
  await press(page, device, g('playbook-dialog-ok'));
  await page.waitForSelector(g('playbook-dialog-ok'), { state: 'detached', timeout: 5000 });
}

async function entryAction(page, device, id, action) {
  await press(page, device, g(`playbook-menu-${id}`));
  await page.waitForSelector(g(`playbook-act-${action}`), { state: 'visible', timeout: 5000 });
  await press(page, device, g(`playbook-act-${action}`));
}

async function download(page, device, selector) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), press(page, device, selector)]);
  const file = await dl.path();
  return { name: dl.suggestedFilename(), bytes: await readFile(file) };
}

const isPng = (bytes) => bytes.length > 1000 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
const pngSize = (bytes) => ({ w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) });

const shared = {}; // per device: values handed from one check to the next

/** First differing path between two JSON strings (for failure messages). */
function firstDiff(a, b) {
  const walk = (x, y, p) => {
    if (x === y) return null;
    if (typeof x !== 'object' || typeof y !== 'object' || x === null || y === null) return `${p}: ${JSON.stringify(x)} -> ${JSON.stringify(y)}`;
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) { const d = walk(x[k], y[k], `${p}.${k}`); if (d) return d; }
    return null;
  };
  try { return walk(JSON.parse(a), JSON.parse(b), 'play') || 'key order only'; } catch (e) { return 'unparseable'; }
}

export const checks = [
  {
    name: 'playbook: registered, toolbar entry opens the panel, nothing is stored before the first edit',
    run: async ({ page, device }) => {
      const reg = await page.evaluate(() => ({
        ok: window.__GL.features.indexOf('playbook') >= 0, errors: window.__GL.featureErrors.length,
        panel: window.__GL.listPanels().some((p) => p.id === 'playbook'), slice: !!window.__GL.getState().playbook,
      }));
      if (!reg.ok || reg.errors || !reg.panel || !reg.slice) return `playbook feature not registered cleanly: ${JSON.stringify(reg)}`;
      // Start from a known state whatever the earlier checks did.
      await page.evaluate(() => {
        for (const k of Object.keys(localStorage)) if (k.indexOf('gridiron-lab:playbook/') === 0) localStorage.removeItem(k);
      });
      await page.reload();
      await page.waitForFunction(() => window.__GL_BOOT_OK === true, null, { timeout: 20000 });
      const first = await info(page);
      if (first.concept !== 'dagger' || first.coverage !== 'cover3' || first.currentId !== null) return `fresh start is not the demo play: ${JSON.stringify(first)}`;
      const box = await page.locator(g('playbook-toolbar')).boundingBox();
      if (!box || box.width < 30 || box.height < 30) return `toolbar button missing or too small: ${JSON.stringify(box)}`;
      if (isMobile(device) && (box.width < 40 || box.height < 40)) return `toolbar button under 40 px on touch: ${JSON.stringify(box)}`;
      await press(page, device, g('playbook-toolbar'));
      await page.waitForSelector(g('playbook-toolbar-library'), { state: 'visible', timeout: 5000 });
      await press(page, device, g('playbook-toolbar-library'));
      await page.waitForSelector(g('playbook-panel'), { state: 'visible', timeout: 5000 });
      const empty = await page.locator(`${g('playbook-list')} .gl-empty`).count();
      if (empty !== 1) return 'an empty playbook should explain how to save a play';
      return null;
    },
  },
  {
    name: 'playbook: save, edit, save again, branch, rename, folder + tags, search, delete',
    run: async ({ page, device, outDir }) => {
      await openPanel(page, device, 'library');
      await press(page, device, g('playbook-save'));
      await dialog(page, device, { name: 'Smoke Dagger', folder: 'Base', tags: 'zone, first down' });
      let s = await info(page);
      if (s.stored.length !== 1 || s.stored[0].name !== 'Smoke Dagger' || s.stored[0].folder !== 'Base' || s.stored[0].tags.join('|') !== 'zone|first down') return `save as: ${JSON.stringify(s.stored)}`;
      if (s.currentId !== s.stored[0].id || s.dirty || s.name !== 'Smoke Dagger') return `after save the play is not linked / clean: ${JSON.stringify(s)}`;
      const id = s.stored[0].id;
      if ((await page.locator(g('playbook-status')).getAttribute('data-tone')) !== 'good') return 'status should say saved';
      if (!(await page.locator(g('playbook-save')).isDisabled())) return 'Save should be disabled while nothing changed';

      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.setCoverage('tampa2', { rerun: false })));
      await frames(page);
      s = await info(page);
      if (!s.dirty) return 'an edit should mark the play as changed';
      if ((await page.locator(g('playbook-status')).getAttribute('data-tone')) !== 'warn') return 'status should warn about unsaved edits';
      if (await page.locator('.gl-playbook-toolbar__dot').isHidden()) return 'toolbar dot should show unsaved edits';
      await press(page, device, g('playbook-save'));
      s = await info(page);
      if (s.dirty || s.stored.length !== 1) return `save should overwrite the entry: ${JSON.stringify(s)}`;
      const storedCov = await page.evaluate(() => JSON.parse(localStorage.getItem('gridiron-lab:playbook/library')).plays[0].play.defense.coverageId);
      if (storedCov !== 'tampa2') return `stored play was not updated: ${storedCov}`;

      await entryAction(page, device, id, 'duplicate');
      s = await info(page);
      if (s.stored.length !== 2 || s.stored[1].parentId !== id || s.stored[1].name !== 'Smoke Dagger (2)') return `branch: ${JSON.stringify(s.stored)}`;
      const branchId = s.stored[1].id;
      await entryAction(page, device, branchId, 'rename');
      await dialog(page, device, { name: 'Smoke variation' });
      await entryAction(page, device, branchId, 'meta');
      await dialog(page, device, { folder: 'Experiments', tags: 'wip' });
      s = await info(page);
      const b = s.stored.find((e) => e.id === branchId);
      if (b.name !== 'Smoke variation' || b.folder !== 'Experiments' || b.tags.join() !== 'wip') return `rename / meta: ${JSON.stringify(b)}`;

      await page.locator(g('playbook-search')).fill('experiments');
      await frames(page);
      let rows = await page.locator(`${g('playbook-list')} [role="listitem"]`).count();
      if (rows !== 1) return `search for a folder name should leave 1 row, got ${rows}`;
      await page.locator(g('playbook-search')).fill('');
      await page.locator(g('playbook-folder')).selectOption('Base');
      await frames(page);
      rows = await page.locator(`${g('playbook-list')} [role="listitem"]`).count();
      if (rows !== 1) return `folder filter should leave 1 row, got ${rows}`;
      await page.locator(g('playbook-folder')).selectOption('');
      await page.locator(g('playbook-sort')).selectOption('name');
      await frames(page);
      const thumbs = await page.evaluate(() => Array.from(document.querySelectorAll('[data-gl="playbook-list"] canvas')).map((c) => {
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        const seen = new Set();
        for (let i = 0; i < d.length; i += 16) seen.add(`${d[i]},${d[i + 1]},${d[i + 2]}`);
        return seen.size;
      }));
      if (thumbs.length !== 2 || thumbs.some((n) => n < 4)) return `thumbnails are not drawn: ${JSON.stringify(thumbs)}`;
      await shot(page, device, outDir, 'library');

      // Open the branch, then delete it (with the confirmation).
      await press(page, device, g(`playbook-open-${branchId}`));
      s = await info(page);
      if (s.currentId !== branchId || s.name !== 'Smoke variation' || s.dirty) return `open: ${JSON.stringify(s)}`;
      await entryAction(page, device, branchId, 'delete');
      await page.waitForSelector(g('playbook-confirm-ok'), { state: 'visible', timeout: 5000 });
      await press(page, device, g('playbook-confirm-cancel'));
      if ((await info(page)).stored.length !== 2) return 'cancelling the confirmation must not delete';
      await entryAction(page, device, branchId, 'delete');
      await press(page, device, g('playbook-confirm-ok'));
      s = await info(page);
      if (s.stored.length !== 1 || s.currentId !== null || s.name !== 'Smoke variation') return `delete: ${JSON.stringify(s)}`;
      return null;
    },
  },
  {
    name: 'playbook: starter playbook has 17 plays, one tap puts one on the field and Run works',
    run: async ({ page, device, outDir }) => {
      await openPanel(page, device, 'starter');
      const n = await page.locator(`${g('playbook-starter-list')} [role="listitem"]`).count();
      if (n !== 17) return `expected 17 starter plays, got ${n}`;
      await shot(page, device, outDir, 'starter');
      const before = await info(page);
      await press(page, device, g('playbook-starter-mesh'));
      let s = await info(page);
      if (s.concept !== 'mesh' || s.currentId !== null) return `starter Mesh did not load: ${JSON.stringify(s)}`;
      if (s.undo !== before.undo + 1) return 'loading a starter play should be one undo step';
      const ran = await page.evaluate(() => {
        const out = window.__GL.dispatch(window.__GL.actions.runSim({ autoplay: false }));
        const st = window.__GL.getState();
        return { ok: !!out && !!st.sim.result && !st.sim.error, error: st.sim.error };
      });
      if (!ran.ok) return `the starter play does not simulate: ${ran.error}`;
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.setMode('design')));
      await press(page, device, g('playbook-starter-demo'));
      s = await info(page);
      if (s.concept !== 'dagger' || s.coverage !== 'cover3') return `starter demo did not load: ${JSON.stringify(s)}`;
      return null;
    },
  },
  {
    name: 'playbook: JSON export (download, copy) and import (paste, file) round-trip; bad files change nothing',
    run: async ({ page, device, context, outDir }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
      await openPanel(page, device, 'share');
      // A distinctive play to send around.
      await page.evaluate(() => {
        const { dispatch, actions } = window.__GL;
        dispatch(actions.setOffense({ conceptId: 'smash' }));
        dispatch(actions.setCoverage('cover2', { rerun: false }));
        dispatch(actions.setSeed(4242));
        dispatch(actions.updatePlay((d) => { d.name = 'Round trip Smash'; d.offense.players.find((p) => p.id === 'X').attrs.spd = 71; }, { applyDefense: false }));
      });
      await frames(page);
      const original = await page.evaluate(() => {
        const out = window.__GL.dispatch(window.__GL.actions.runSim({ autoplay: false }));
        window.__GL.dispatch(window.__GL.actions.setMode('design'));
        return { play: JSON.stringify(window.__GL.getState().play), result: JSON.stringify(out.result), frames: out.recording.frames.length };
      });

      const file = await download(page, device, g('playbook-export-download'));
      if (!/Round-trip-Smash\.gridiron-play\.json$/.test(file.name)) return `unexpected file name ${file.name}`;
      const text = file.bytes.toString('utf8');
      const doc = JSON.parse(text);
      if (doc.app !== 'gridiron-lab' || doc.kind !== 'play' || doc.schema !== 1 || JSON.stringify(doc.play) !== original.play) return 'the downloaded file does not hold the play on the field';
      if (outDir) {
        await mkdir(outDir, { recursive: true });
        await writeFile(path.join(outDir, `playbook-${device.name}-export-play.json`), file.bytes);
      }

      await press(page, device, g('playbook-export-copy'));
      const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => null));
      if (clip !== null) {
        if (JSON.stringify(JSON.parse(clip).play) !== original.play) return 'the copied text does not hold the play on the field';
      } else {
        // Clipboard blocked in this browser: the text must then be shown for copying by hand.
        const shown = await page.locator(g('playbook-export-text')).inputValue();
        if (JSON.stringify(JSON.parse(shown).play) !== original.play) return 'copy was blocked and the fallback text is wrong';
      }
      await press(page, device, g('playbook-export-show'));
      await frames(page);

      // Bad input first: nothing may change.
      const before = await info(page);
      const storedBefore = await page.evaluate(() => localStorage.getItem('gridiron-lab:playbook/library'));
      for (const bad of ['this is not json', text.slice(0, 900), '{"app":"gridiron-lab","kind":"play","schema":1,"play":{"offense":{"players":[]}}}', '{"app":"gridiron-lab","kind":"play","schema":7,"play":{}}']) {
        await page.locator(g('playbook-import-text')).fill(bad);
        await press(page, device, g('playbook-import-paste'));
        const tone = await page.locator(g('playbook-import-result')).getAttribute('data-tone');
        const msg = await page.locator(g('playbook-import-result')).textContent();
        if (tone !== 'bad' || !/Nothing was imported/.test(msg)) return `bad text was not refused clearly: ${tone} ${msg}`;
        const after = await info(page);
        const storedAfter = await page.evaluate(() => localStorage.getItem('gridiron-lab:playbook/library'));
        if (storedAfter !== storedBefore || after.name !== before.name || after.undo !== before.undo) return `a refused import changed something (${bad.slice(0, 20)})`;
      }
      await shot(page, device, outDir, 'import-refused');

      // Change the play on the field, then bring the exported one back by pasting the text.
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.setOffense({ conceptId: 'mesh' })));
      await page.locator(g('playbook-import-text')).fill(text);
      await press(page, device, g('playbook-import-paste'));
      if ((await page.locator(g('playbook-import-result')).getAttribute('data-tone')) !== 'good') return `paste import failed: ${await page.locator(g('playbook-import-result')).textContent()}`;
      let s = await info(page);
      if (s.stored.length !== before.stored.length + 1 || s.name !== 'Round trip Smash' || s.concept !== 'smash' || s.seed !== 4242) return `paste import: ${JSON.stringify(s)}`;
      const again = await page.evaluate(() => {
        const out = window.__GL.dispatch(window.__GL.actions.runSim({ autoplay: false }));
        window.__GL.dispatch(window.__GL.actions.setMode('design'));
        return { play: JSON.stringify(window.__GL.getState().play), result: JSON.stringify(out.result), frames: out.recording.frames.length };
      });
      if (again.play !== original.play) return 'the imported play is not identical to the exported one';
      if (again.result !== original.result || again.frames !== original.frames) return 'the imported play does not simulate to the identical result for the same seed';

      // Whole playbook: download, then import the FILE through the file picker.
      await press(page, device, g('playbook-export-scope-playbook'));
      const book = await download(page, device, g('playbook-export-download'));
      const bookDoc = JSON.parse(book.bytes.toString('utf8'));
      if (bookDoc.kind !== 'playbook' || bookDoc.plays.length !== s.stored.length) return `playbook file: ${bookDoc.kind} ${bookDoc.plays && bookDoc.plays.length}`;
      await press(page, device, g('playbook-export-scope-play'));
      const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 10000 }), press(page, device, g('playbook-import-file'))]);
      await chooser.setFiles({ name: 'gridiron-lab-playbook.json', mimeType: 'application/json', buffer: book.bytes });
      await page.waitForFunction((n) => JSON.parse(localStorage.getItem('gridiron-lab:playbook/library')).plays.length === n, s.stored.length * 2, { timeout: 10000 });
      const s2 = await info(page);
      if (new Set(s2.stored.map((e) => e.name)).size !== s2.stored.length) return `imported names must not collide: ${JSON.stringify(s2.stored.map((e) => e.name))}`;
      // A damaged file through the picker is refused too.
      const [chooser2] = await Promise.all([page.waitForEvent('filechooser', { timeout: 10000 }), press(page, device, g('playbook-import-file'))]);
      await chooser2.setFiles({ name: 'broken.json', mimeType: 'application/json', buffer: book.bytes.subarray(0, 500) });
      await page.waitForFunction(() => document.querySelector('[data-gl="playbook-import-result"]').dataset.tone === 'bad', null, { timeout: 10000 });
      if ((await info(page)).stored.length !== s2.stored.length) return 'a damaged file changed the library';
      shared[device.name] = { original };
      return null;
    },
  },
  {
    name: 'playbook: PNG export - field view (with / without overlays), diagram and play card are real pictures',
    run: async ({ page, device, outDir }) => {
      await openPanel(page, device, 'share');
      const sizes = {};
      for (const kind of ['card', 'diagram', 'field']) {
        const file = await download(page, device, g(`playbook-png-${kind}`));
        if (!/\.png$/.test(file.name) || !isPng(file.bytes)) return `${kind}: not a PNG (${file.name}, ${file.bytes.length} bytes)`;
        sizes[kind] = pngSize(file.bytes);
        if (outDir) {
          await mkdir(outDir, { recursive: true });
          await writeFile(path.join(outDir, `playbook-${device.name}-export-${kind}.png`), file.bytes);
        }
        if (await page.locator(g('playbook-png-preview')).isHidden()) return `${kind}: no preview shown`;
      }
      if (sizes.card.w !== 1080 || sizes.card.h !== 1350) return `card size ${JSON.stringify(sizes.card)}`;
      if (sizes.diagram.w !== 1080) return `diagram size ${JSON.stringify(sizes.diagram)}`;
      const canvas = await page.evaluate(() => ({ w: window.__GL.renderer.canvas.width, h: window.__GL.renderer.canvas.height }));
      if (sizes.field.w !== canvas.w || sizes.field.h !== canvas.h) return `field picture ${JSON.stringify(sizes.field)} is not the canvas ${JSON.stringify(canvas)}`;

      // Without overlays: the zones overlay is switched on, the capture differs from the one with overlays, and the
      // user's overlay settings are the same afterwards.
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.toggleOverlay('zones', true, false)));
      await frames(page);
      const withOv = await download(page, device, g('playbook-png-field'));
      await press(page, device, g('playbook-png-overlays'));
      if ((await page.locator(g('playbook-png-overlays')).getAttribute('aria-checked')) !== 'false') return 'the overlays switch did not turn off';
      const overlaysBefore = await page.evaluate(() => JSON.stringify(window.__GL.getState().overlays));
      const without = await download(page, device, g('playbook-png-field'));
      const overlaysAfter = await page.evaluate(() => JSON.stringify(window.__GL.getState().overlays));
      if (overlaysAfter !== overlaysBefore) return `capturing without overlays changed the overlay settings: ${overlaysBefore} -> ${overlaysAfter}`;
      if (Buffer.compare(withOv.bytes, without.bytes) === 0) return 'the picture without overlays is identical to the one with overlays';
      if (outDir) await writeFile(path.join(outDir, `playbook-${device.name}-export-field-clean.png`), without.bytes);
      await press(page, device, g('playbook-png-overlays'));
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.toggleOverlay('zones', false, false)));
      await press(page, device, g('playbook-png-card'));
      await page.locator(g('playbook-png-preview')).scrollIntoViewIfNeeded();
      await shot(page, device, outDir, 'share');
      return null;
    },
  },
  {
    name: 'playbook: history lists every edit with a label and jumps to any step',
    run: async ({ page, device, outDir }) => {
      await openPanel(page, device, 'history');
      await page.evaluate(() => {
        const { dispatch, actions } = window.__GL;
        dispatch(actions.setCoverage('quarters_match', { rerun: false }));
        dispatch(actions.setSituation({ down: 3, distance: 8 }));
        dispatch(actions.setSeed(31337));
      });
      await frames(page);
      const rows = await page.evaluate(() => Array.from(document.querySelectorAll('[data-gl="playbook-history"] button')).map((b) => ({
        gl: b.dataset.gl, offset: Number(b.dataset.offset), label: b.querySelector('.gl-playbook__step-label').textContent, current: b.getAttribute('aria-current') === 'step', h: b.getBoundingClientRect().height,
      })));
      const st = await info(page);
      if (rows.length !== st.undo + st.redo + 1) return `history rows ${rows.length} != undo ${st.undo} + redo ${st.redo} + 1`;
      if (!rows[0].current || rows[0].offset !== 0) return 'the newest row should be "now"';
      const labels = rows.slice(0, 3).map((r) => r.label);
      if (!/^Seed: \d+ \u2192 31337$/.test(labels[0]) || !/^Situation: 3rd & 8$/.test(labels[1]) || !/^Coverage: Quarters Match$/.test(labels[2])) return `labels: ${JSON.stringify(labels)}`;
      if (rows.some((r) => !r.label || /^Edit play$/.test(r.label))) return `an unlabelled step: ${JSON.stringify(rows.map((r) => r.label))}`;
      if (isMobile(device) && rows.some((r) => r.h < 40)) return 'history rows are under 40 px on touch';
      await shot(page, device, outDir, 'history');
      // Jump back to just before the three edits, then forward again.
      await press(page, device, g(`playbook-history-${rows.length - 1 - 3}`));
      let s = await info(page);
      if (s.coverage === 'quarters_match' || s.seed === 31337 || s.redo !== st.redo + 3) return `jump back: ${JSON.stringify(s)}`;
      await press(page, device, g(`playbook-history-${rows.length - 1}`));
      s = await info(page);
      if (s.coverage !== 'quarters_match' || s.seed !== 31337 || s.redo !== st.redo) return `jump forward: ${JSON.stringify(s)}`;
      await press(page, device, g('playbook-undo'));
      if ((await info(page)).seed === 31337) return 'Undo button did nothing';
      await press(page, device, g('playbook-redo'));
      if ((await info(page)).seed !== 31337) return 'Redo button did nothing';
      return null;
    },
  },
  {
    name: 'playbook: the working play is autosaved and restored on reload; a play link opens the play',
    run: async ({ page, device, context, outDir }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
      await openPanel(page, device, 'library');
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.updatePlay((d) => { d.name = 'Left on the field'; }, { applyDefense: false })));
      const left = await page.evaluate(() => JSON.stringify(window.__GL.getState().play));
      const lib = (await info(page)).stored.length;
      await page.waitForFunction(() => {
        const a = JSON.parse(localStorage.getItem('gridiron-lab:playbook/autosave') || 'null');
        return !!a && a.play.name === 'Left on the field';
      }, null, { timeout: 5000 });
      await page.reload();
      await page.waitForFunction(() => window.__GL_BOOT_OK === true, null, { timeout: 20000 });
      const back = await page.evaluate(() => JSON.stringify(window.__GL.getState().play));
      if (back !== left) return `the play was not restored exactly after a reload (${firstDiff(left, back)})`;
      let s = await info(page);
      if (s.stored.length !== lib) return `the library did not survive the reload (${s.stored.length} of ${lib})`;
      if (s.undo !== 0) return 'a restored session starts with an empty history';
      await openPanel(page, device, 'library');
      await shot(page, device, outDir, 'restored');

      // Link: pack the play that is on the field, open the link in this tab, the play arrives intact.
      await openPanel(page, device, 'share');
      await press(page, device, g('playbook-export-link'));
      let link = await page.evaluate(() => navigator.clipboard.readText().catch(() => null));
      if (!link || link.indexOf('#play=') < 0) link = await page.locator(g('playbook-export-text')).inputValue();
      if (!/#play=(z1|j1)\.[A-Za-z0-9_-]+$/.test(link)) return `no play link was produced: ${String(link).slice(0, 80)}`;
      await page.evaluate(() => window.__GL.dispatch(window.__GL.actions.setOffense({ conceptId: 'four_verticals' })));
      await page.goto(link);
      await page.reload();
      await page.waitForFunction(() => window.__GL_BOOT_OK === true, null, { timeout: 20000 });
      await page.waitForFunction(() => window.__GL.getState().play.name === 'Left on the field' && window.__GL.getState().play.offense.conceptId !== 'four_verticals', null, { timeout: 10000 }).catch(() => {});
      const viaLink = await page.evaluate(() => JSON.stringify(window.__GL.getState().play));
      if (viaLink !== left) return 'the play from the link is not the play that was shared';
      s = await info(page);
      if (s.currentId !== null) return 'a play opened from a link must not be linked to a library entry';
      // A damaged link is refused and the play stays.
      await page.goto(`${link.slice(0, link.length - 200)}`);
      await page.reload();
      await page.waitForFunction(() => window.__GL_BOOT_OK === true, null, { timeout: 20000 });
      await page.waitForTimeout(400);
      if ((await page.evaluate(() => JSON.stringify(window.__GL.getState().play))) !== left) return `a damaged link changed the play (${firstDiff(left, await page.evaluate(() => JSON.stringify(window.__GL.getState().play)))})`;

      // Leave the browser as we found it for whatever runs next.
      await page.evaluate(() => {
        for (const k of Object.keys(localStorage)) if (k.indexOf('gridiron-lab:playbook/') === 0) localStorage.removeItem(k);
      });
      await page.goto(String(page.url()).split('#')[0]);
      await page.reload();
      await page.waitForFunction(() => window.__GL_BOOT_OK === true, null, { timeout: 20000 });
      s = await info(page);
      if (s.concept !== 'dagger' || s.stored.length !== 0) return `cleanup failed: ${JSON.stringify(s)}`;
      return null;
    },
  },
];
