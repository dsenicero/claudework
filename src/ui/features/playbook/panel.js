// GRIDIRON LAB - the Playbook panel (feature "playbook"): My plays / Starter / Share / History.
// All logic lives in controller.js, library.js, exchange.js, historyLabels.js and card.js; this file is DOM only.

import { downloadFile, canvasToPngBlob, openTextFile, safeFileName, storageGet, storageSet } from '../../storage.js';
import { getFormation } from '../../../offense/formations.js';
import { getConcept } from '../../../offense/concepts.js';
import { getCoverage } from '../../../defense/coverages.js';
import { encodePlayHash } from './link.js';
import { queryLibrary, listFolders, listTags, entrySummary, librarySize, SORTS, NO_FOLDER, NAME_MAX, FOLDER_MAX } from './library.js';
import { describeImport } from './exchange.js';
import { STARTER_PLAYS, buildStarterPlay, starterBlurb } from './starter.js';
import { historyTimeline, jumpSteps } from './historyLabels.js';
import { playCardCanvas, diagramCanvas, fieldViewCanvas, analysisOverlaysOn } from './card.js';
import { playbookState, PLAYBOOK_KEYS } from './controller.js';

const TABS = [
  { value: 'library', label: 'My plays', dataset: { gl: 'playbook-tab-library' } },
  { value: 'starter', label: 'Starter', dataset: { gl: 'playbook-tab-starter' } },
  { value: 'share', label: 'Share', dataset: { gl: 'playbook-tab-share' } },
  { value: 'history', label: 'History', dataset: { gl: 'playbook-tab-history' } },
];
const THUMB_W = 76;
const THUMB_H = 60;

function summaryLine(play) {
  const s = entrySummary({ play });
  const f = getFormation(s.formationId);
  const c = s.conceptId ? getConcept(s.conceptId) : null;
  const cov = s.coverageId ? getCoverage(s.coverageId) : null;
  return `${f ? f.name.replace(/^Shotgun\s+/i, '').replace(/\s*\(.*\)$/, '') : 'Custom'} \u00b7 ${c ? c.name : 'Custom'} vs ${cov ? cov.label : '?'}`;
}

function when(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Copy text. Resolves true when the browser confirmed the copy. */
async function copyText(text) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through to the selection-based copy */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return !!ok;
  } catch {
    return false;
  }
}

/**
 * createPlaybookMount(controller, bridge) -> mount(el, ctx) for registerPanel.
 * `bridge` ({ panel, pending }) lets the toolbar entry reach the mounted panel: bridge.panel = { showTab, save, saveAs,
 * makePng } while it is mounted; a function left in bridge.pending is called once with that object after the mount.
 */
export function createPlaybookMount(controller, bridge) {
  return function mount(el, ctx) {
    const { h, w, actions, dispatch, getState, toast } = ctx;
    const prefs = { tab: 'library', sort: 'updated', ...(storageGet(PLAYBOOK_KEYS.prefs, null) || {}) };
    if (!TABS.some((t) => t.value === prefs.tab)) prefs.tab = 'library';
    if (!SORTS.some((s) => s.id === prefs.sort)) prefs.sort = 'updated';
    const view = { query: '', folder: '', tag: '', scope: 'play', overlays: true };
    const thumbs = new Map(); // key -> { stamp, canvas }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const savePrefs = () => storageSet(PLAYBOOK_KEYS.prefs, { tab: prefs.tab, sort: prefs.sort });

    const report = (r, okText) => {
      if (!r) return;
      if (r.ok === false && r.error) toast(r.error, { kind: 'bad', ms: 5000 });
      else if (r.persisted === false) toast(r.error || 'Kept for this session only - browser storage is unavailable.', { kind: 'bad', ms: 6000 });
      else if (okText) toast(okText, { kind: 'good' });
    };

    function thumb(key, stamp, play) {
      const hit = thumbs.get(key);
      if (hit && hit.stamp === stamp) return hit.canvas;
      let canvas;
      try {
        canvas = diagramCanvas(play, THUMB_W, THUMB_H, dpr, { pad: 2 * dpr, labels: false });
      } catch {
        canvas = document.createElement('canvas');
      }
      canvas.className = 'gl-playbook__thumb';
      canvas.setAttribute('aria-hidden', 'true');
      thumbs.set(key, { stamp, canvas });
      return canvas;
    }

    // ---- dialogs ------------------------------------------------------------------------------------------------

    function tagButtons(m, okGl, cancelGl) {
      const btns = m.el.querySelectorAll('.gl-modal__foot .gl-btn');
      if (btns[0]) btns[0].dataset.gl = cancelGl;
      if (btns[1]) btns[1].dataset.gl = okGl;
    }

    /** Ask for a name (and optionally folder + tags). Resolves { name, folder, tags } or null. */
    function askDetails(o) {
      return new Promise((resolve) => {
        const name = w.textInput({ label: 'Name', value: o.name || '', dataset: { gl: 'playbook-dialog-name' } });
        name.input.maxLength = NAME_MAX;
        const folder = o.withMeta ? w.textInput({ label: 'Folder (optional)', value: o.folder || '', placeholder: 'e.g. Red zone', dataset: { gl: 'playbook-dialog-folder' } }) : null;
        const tags = o.withMeta ? w.textInput({ label: 'Tags (optional, separated by commas)', value: (o.tags || []).join(', '), placeholder: 'e.g. 3rd down, vs zone', dataset: { gl: 'playbook-dialog-tags' } }) : null;
        if (folder) {
          folder.input.maxLength = FOLDER_MAX;
          const known = listFolders(controller.getLibrary());
          if (known.length) {
            const id = 'gl-playbook-folders';
            folder.input.setAttribute('list', id);
            folder.el.appendChild(h('datalist', { id }, known.map((f) => h('option', { value: f }))));
          }
        }
        const body = h('div', { class: 'gl-playbook__dialog' }, o.hint ? h('p', { class: 'gl-playbook__hint', text: o.hint }) : null, o.nameOnly === false ? null : name.el, folder && folder.el, tags && tags.el);
        const m = w.modal({
          title: o.title,
          body,
          actions: [{ label: 'Cancel', value: null }, { label: o.okLabel || 'Save', value: 'ok', variant: 'primary' }],
          onClose: (v) => {
            if (v !== 'ok') return resolve(null);
            return resolve({ name: name.input.value, folder: folder ? folder.input.value : undefined, tags: tags ? tags.input.value : undefined });
          },
        });
        tagButtons(m, 'playbook-dialog-ok', 'playbook-dialog-cancel');
        body.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' && ev.target && ev.target.tagName === 'INPUT') {
            ev.preventDefault();
            m.close('ok');
          }
        });
        const first = o.nameOnly === false && folder ? folder.input : name.input;
        // (not on a phone: focusing a text field there opens the keyboard over the dialog's own buttons)
        if (!w.isTouchLayout()) {
          first.focus();
          first.select();
        }
      });
    }

    function askConfirm(title, message, okLabel) {
      return new Promise((resolve) => {
        const m = w.modal({
          title,
          body: message,
          actions: [{ label: 'Cancel', value: false }, { label: okLabel, value: true, variant: 'danger', autofocus: true }],
          onClose: (v) => resolve(v === true),
        });
        tagButtons(m, 'playbook-confirm-ok', 'playbook-confirm-cancel');
      });
    }

    // ---- actions ------------------------------------------------------------------------------------------------

    async function doSaveAs() {
      const play = getState().play;
      const cur = controller.currentEntry();
      const d = await askDetails({
        title: cur ? 'Save as a new play' : 'Save to my playbook', okLabel: 'Save', withMeta: true,
        name: cur ? `${play.name} (variation)` : play.name, folder: cur ? cur.folder : '', tags: cur ? cur.tags : play.tags,
        hint: cur ? `A new, independent copy branched from "${cur.name}". The original stays as it is.` : 'The play on the field is stored in this browser. Export a file from the Share tab to keep a copy outside the browser.',
      });
      if (!d) return;
      const r = controller.saveAs(d);
      report(r, `Saved "${r.entry.name}"`);
    }

    function doSave() {
      const r = controller.save();
      if (r.needName) return doSaveAs();
      report(r, `Saved "${r.entry.name}"`);
      return null;
    }

    function doOpen(id) {
      const r = controller.load(id);
      report(r, r.ok ? `Opened "${r.entry.name}" - Undo brings the previous play back` : null);
    }

    async function doRename(entry) {
      const d = await askDetails({ title: 'Rename play', okLabel: 'Rename', name: entry.name });
      if (!d || !d.name.trim()) return;
      report(controller.rename(entry.id, d.name), 'Renamed');
    }

    async function doMeta(entry) {
      const d = await askDetails({ title: `Folder and tags: ${entry.name}`, okLabel: 'Apply', withMeta: true, nameOnly: false, folder: entry.folder, tags: entry.tags });
      if (!d) return;
      report(controller.setMeta(entry.id, { folder: d.folder, tags: d.tags }), 'Updated');
    }

    function doDuplicate(entry) {
      const r = controller.duplicate(entry.id);
      report(r, r.entry ? `Branched as "${r.entry.name}"` : null);
    }

    async function doDelete(entry) {
      const ok = await askConfirm('Delete this play?', `"${entry.name}" will be removed from the playbook in this browser. This cannot be undone (the play on the field is not touched).`, 'Delete');
      if (!ok) return;
      report(controller.remove(entry.id), `Deleted "${entry.name}"`);
    }

    function fileNameFor(name, ext) {
      return `${safeFileName(name, 'play')}.${ext}`;
    }

    function doExportEntry(entry, how) {
      const x = controller.exportEntry(entry.id, how === 'file');
      if (!x) return;
      if (how === 'file') {
        if (downloadFile(fileNameFor(x.name, 'gridiron-play.json'), `${x.text}\n`, 'application/json')) toast(`Downloading "${x.name}"`);
        else toast('This browser cannot download files. Use Copy text instead.', { kind: 'bad' });
      } else copyText(x.text).then((ok) => toast(ok ? `Copied "${x.name}" as JSON text` : 'Copy was blocked by the browser. Use the Share tab to see the text.', { kind: ok ? 'good' : 'bad' }));
    }

    function entryMenu(entry, anchor) {
      w.menu({
        label: `Actions for ${entry.name}`,
        anchor,
        items: [
          { label: 'Open', icon: 'play', dataset: { gl: 'playbook-act-open' }, onSelect: () => doOpen(entry.id) },
          { label: 'Rename\u2026', icon: 'edit', dataset: { gl: 'playbook-act-rename' }, onSelect: () => doRename(entry) },
          { label: 'Duplicate (branch)', icon: 'swap', dataset: { gl: 'playbook-act-duplicate' }, onSelect: () => doDuplicate(entry) },
          { label: 'Folder and tags\u2026', icon: 'list', dataset: { gl: 'playbook-act-meta' }, onSelect: () => doMeta(entry) },
          'separator',
          { label: 'Download JSON file', icon: 'chevronDown', dataset: { gl: 'playbook-act-export' }, onSelect: () => doExportEntry(entry, 'file') },
          { label: 'Copy JSON text', icon: 'layers', dataset: { gl: 'playbook-act-copy' }, onSelect: () => doExportEntry(entry, 'copy') },
          'separator',
          { label: 'Delete\u2026', icon: 'trash', danger: true, dataset: { gl: 'playbook-act-delete' }, onSelect: () => doDelete(entry) },
        ],
      });
    }

    // ---- header: the working play ---------------------------------------------------------------------------------

    const nameInput = w.textInput({ label: 'Play on the field', dataset: { gl: 'playbook-name' }, title: 'Name of the play you are editing', onChange: (v) => {
      const name = v.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
      if (!name || name === getState().play.name) return nameInput.set(getState().play.name);
      dispatch(actions.updatePlay((d) => { d.name = name; }, { applyDefense: false }));
      return null;
    } });
    nameInput.input.maxLength = NAME_MAX;
    const status = h('div', { class: 'gl-playbook__status', dataset: { gl: 'playbook-status' }, attrs: { role: 'status' } });
    const saveBtn = w.button({ label: 'Save', variant: 'primary', title: 'Save the play on the field to the playbook (Ctrl+S)', dataset: { gl: 'playbook-save' }, onClick: doSave });
    const saveAsBtn = w.button({ label: 'Save as\u2026', title: 'Save as a new play (branch a variation)', dataset: { gl: 'playbook-save-as' }, onClick: doSaveAs });
    const newBtn = w.button({ label: 'New', title: 'Start again from the demo play (Undo brings this play back)', dataset: { gl: 'playbook-new' }, onClick: () => {
      controller.newPlay();
      toast('Demo play loaded - Undo brings the previous play back');
    } });
    const note = h('div', { class: 'gl-playbook__note', dataset: { gl: 'playbook-storage-note' }, hidden: true, attrs: { role: 'alert' } });
    const head = h('div', { class: 'gl-playbook__head' }, nameInput.el, status, h('div', { class: 'gl-playbook__actions' }, saveBtn.el, saveAsBtn.el, newBtn.el), note);

    const tabs = w.segmented({ label: 'Playbook sections', options: TABS, value: prefs.tab, class: 'gl-playbook__tabs', onChange: (v) => showTab(v) });

    // ---- My plays -------------------------------------------------------------------------------------------------

    const search = h('input', { class: 'gl-input', type: 'search', placeholder: 'Search name, tag, concept, coverage', dataset: { gl: 'playbook-search' }, attrs: { 'aria-label': 'Search plays', autocomplete: 'off', spellcheck: 'false' } });
    search.addEventListener('input', () => {
      view.query = search.value;
      renderLibrary();
    });
    const folderSel = w.select({ label: 'Folder', compact: true, options: [], dataset: { gl: 'playbook-folder' }, onChange: (v) => {
      view.folder = v;
      renderLibrary();
    } });
    const sortSel = w.select({ label: 'Sort', compact: true, options: SORTS.map((s) => ({ value: s.id, label: s.label })), value: prefs.sort, dataset: { gl: 'playbook-sort' }, onChange: (v) => {
      prefs.sort = v;
      savePrefs();
      renderLibrary();
    } });
    const tagRow = h('div', { class: 'gl-playbook__tags', dataset: { gl: 'playbook-tags' }, attrs: { role: 'group', 'aria-label': 'Filter by tag' } });
    const list = h('div', { class: 'gl-playbook__list', dataset: { gl: 'playbook-list' }, attrs: { role: 'list' } });
    const count = h('div', { class: 'gl-playbook__count', dataset: { gl: 'playbook-count' } });
    const libraryView = h('div', { class: 'gl-playbook__view' },
      h('div', { class: 'gl-playbook__filters' }, search, h('div', { class: 'gl-playbook__row' }, folderSel.el, sortSel.el)), tagRow, list, count);

    function itemRow(o) {
      const open = h('button', { class: 'gl-playbook__open', type: 'button', title: o.title, dataset: { gl: o.openGl } },
        o.thumb,
        h('span', { class: 'gl-playbook__text' },
          h('span', { class: 'gl-playbook__name', text: o.name }),
          h('span', { class: 'gl-playbook__sub', text: o.sub }),
          o.extra ? h('span', { class: 'gl-playbook__extra', text: o.extra }) : null));
      open.addEventListener('click', o.onOpen);
      const row = h('div', { class: `gl-playbook__item${o.current ? ' is-current' : ''}`, dataset: { gl: o.gl }, attrs: { role: 'listitem' } }, open, o.menu || null);
      return row;
    }

    function renderLibrary() {
      const lib = controller.getLibrary();
      const cur = playbookState(getState());
      const folders = listFolders(lib);
      if (view.folder && view.folder !== NO_FOLDER && folders.indexOf(view.folder) < 0) view.folder = '';
      folderSel.setOptions([{ value: '', label: 'All plays' }].concat(folders.map((f) => ({ value: f, label: f })), folders.length ? [{ value: NO_FOLDER, label: 'No folder' }] : []), view.folder);
      const tags = listTags(lib);
      if (view.tag && !tags.some((t) => t.toLowerCase() === view.tag.toLowerCase())) view.tag = '';
      w.clear(tagRow);
      tagRow.hidden = tags.length === 0;
      for (const t of tags) {
        const on = view.tag.toLowerCase() === t.toLowerCase();
        tagRow.appendChild(w.chip({ label: `#${t}`, pressed: on, dataset: { gl: `playbook-tag-${t.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` }, onChange: (v) => {
          view.tag = v ? t : '';
          renderLibrary();
        } }).el);
      }
      const rows = queryLibrary(lib, { query: view.query, folder: view.folder, tag: view.tag, sort: prefs.sort });
      w.clear(list);
      if (lib.plays.length === 0) {
        list.appendChild(w.emptyState('No saved plays yet', 'Press Save to keep the play that is on the field, or open a ready-made play from the Starter tab.'));
      } else if (rows.length === 0) {
        list.appendChild(w.emptyState('No play matches', 'Clear the search, the folder or the tag filter to see every play.'));
      }
      for (const e of rows) {
        const isCur = cur.currentId === e.id;
        const menuBtn = w.button({ icon: 'more', variant: 'ghost', title: `More actions for ${e.name}`, dataset: { gl: `playbook-menu-${e.id}` }, onClick: () => entryMenu(e, menuBtn.el) });
        const extra = [e.folder, e.tags.map((t) => `#${t}`).join(' '), when(e.updatedAt)].filter(Boolean).join(' \u00b7 ');
        list.appendChild(itemRow({
          gl: `playbook-item-${e.id}`, openGl: `playbook-open-${e.id}`, current: isCur,
          title: `Open "${e.name}" in the editor`,
          thumb: thumb(e.id, `${e.updatedAt}|${e.name}`, e.play),
          name: e.name,
          sub: summaryLine(e.play),
          extra: `${isCur ? (cur.dirty ? 'On the field, edited \u00b7 ' : 'On the field \u00b7 ') : ''}${extra}`,
          onOpen: () => doOpen(e.id),
          menu: menuBtn.el,
        }));
      }
      const kb = Math.max(1, Math.round(librarySize(lib) / 1000));
      w.setText(count, lib.plays.length === 0 ? '' : `${rows.length === lib.plays.length ? lib.plays.length : `${rows.length} of ${lib.plays.length}`} play${lib.plays.length === 1 ? '' : 's'} \u00b7 about ${kb.toLocaleString('en-US')} KB of browser storage${cur.persisted ? '' : ' (NOT saved: this tab only)'}`);
    }

    // ---- Starter --------------------------------------------------------------------------------------------------

    const starterList = h('div', { class: 'gl-playbook__list', dataset: { gl: 'playbook-starter-list' }, attrs: { role: 'list' } });
    const addAll = w.button({ label: 'Copy all 17 into My plays', title: 'Adds every starter play to your playbook, in the folder "Starter"', dataset: { gl: 'playbook-starter-add-all' }, onClick: () => {
      const entries = STARTER_PLAYS.map((s) => {
        const play = buildStarterPlay(s.id);
        return { name: play.name, folder: 'Starter', tags: [], createdAt: null, updatedAt: null, play };
      });
      const r = controller.importResult({ ok: true, kind: 'playbook', name: 'Starter playbook', entries, skipped: [], warnings: [], migratedFrom: null }, { open: false });
      if (r.persisted === false) toast(r.storageError, { kind: 'bad', ms: 6000 });
      else toast(`${r.added.length} starter plays copied into My plays (folder "Starter")`, { kind: 'good' });
    } });
    const starterView = h('div', { class: 'gl-playbook__view' },
      h('p', { class: 'gl-playbook__hint', text: 'Seventeen ready-made plays: the demo and one for each concept. Tap one to put it on the field. They are built from the same formation, concept and coverage libraries as the toolbar - nothing about them is scripted.' }),
      starterList, h('div', { class: 'gl-playbook__actions' }, addAll.el));
    let starterBuilt = false;

    function renderStarter() {
      if (starterBuilt) return;
      starterBuilt = true;
      for (const s of STARTER_PLAYS) {
        const play = buildStarterPlay(s.id);
        starterList.appendChild(itemRow({
          gl: `playbook-starter-item-${s.id.replace(/^starter-/, '')}`, openGl: `playbook-starter-${s.id.replace(/^starter-/, '')}`,
          title: `Put "${play.name}" on the field`,
          thumb: thumb(s.id, 'starter', play),
          name: play.name,
          sub: s.demo ? 'Demo play' : `${getConcept(s.conceptId).name} concept`,
          extra: starterBlurb(s.id),
          onOpen: () => {
            const r = controller.loadStarter(s.id);
            if (r.ok) toast(`"${r.play.name}" is on the field - press Run`, { kind: 'good' });
          },
        }));
      }
    }

    // ---- Share: export / import / pictures ------------------------------------------------------------------------

    const exportText = h('textarea', { class: 'gl-input gl-playbook__textarea', readOnly: true, hidden: true, rows: 5, dataset: { gl: 'playbook-export-text' }, attrs: { 'aria-label': 'Exported JSON text', spellcheck: 'false' } });
    const scope = w.segmented({ label: 'What to export', value: 'play', class: 'gl-playbook__scope', options: [
      { value: 'play', label: 'This play', dataset: { gl: 'playbook-export-scope-play' } },
      { value: 'playbook', label: 'Whole playbook', dataset: { gl: 'playbook-export-scope-playbook' } },
    ], onChange: (v) => {
      view.scope = v;
      scope.set(v);
      exportText.hidden = true;
      linkBtn.setDisabled(v !== 'play');
    } });
    const exportDoc = (pretty) => (view.scope === 'play' ? controller.exportWorkingPlay(pretty) : controller.exportLibrary(pretty));
    const emptyBook = () => {
      if (view.scope === 'playbook' && controller.getLibrary().plays.length === 0) {
        toast('Your playbook is empty - save a play first, or export "This play".', { kind: 'bad' });
        return true;
      }
      return false;
    };
    const showText = (text) => {
      exportText.value = text;
      exportText.hidden = false;
      exportText.focus();
      exportText.select();
    };
    const dlBtn = w.button({ label: 'Download file', variant: 'primary', title: 'Save a .json file', dataset: { gl: 'playbook-export-download' }, onClick: () => {
      if (emptyBook()) return;
      const x = exportDoc(true);
      const name = view.scope === 'play' ? fileNameFor(x.name, 'gridiron-play.json') : 'gridiron-lab-playbook.json';
      if (downloadFile(name, `${x.text}\n`, 'application/json')) toast(view.scope === 'play' ? `Downloading "${x.name}"` : `Downloading the playbook (${x.count} plays)`);
      else {
        showText(x.text);
        toast('This browser cannot download files - the text is shown below instead.', { kind: 'bad' });
      }
    } });
    const copyBtn = w.button({ label: 'Copy text', title: 'Copy the JSON text to the clipboard', dataset: { gl: 'playbook-export-copy' }, onClick: async () => {
      if (emptyBook()) return;
      const x = exportDoc(false);
      const ok = await copyText(x.text);
      if (ok) toast(`Copied ${view.scope === 'play' ? `"${x.name}"` : `the playbook (${x.count} plays)`} as JSON text - paste it into a message or a file`, { kind: 'good' });
      else {
        showText(x.text);
        toast('The browser blocked the copy - the text is selected below, copy it by hand.', { kind: 'bad', ms: 5000 });
      }
    } });
    const showBtn = w.button({ label: 'Show text', title: 'Show the JSON text here', dataset: { gl: 'playbook-export-show' }, onClick: () => {
      if (emptyBook()) return;
      if (!exportText.hidden) {
        exportText.hidden = true;
        return;
      }
      showText(exportDoc(false).text);
    } });
    const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
    const shareBtn = canShare ? w.button({ label: 'Share\u2026', title: 'Send the JSON through another app', dataset: { gl: 'playbook-export-share' }, onClick: async () => {
      if (emptyBook()) return;
      const x = exportDoc(false);
      try {
        await navigator.share({ title: x.name, text: x.text });
      } catch (err) {
        if (!err || err.name !== 'AbortError') toast('Sharing did not work here - use Copy text or Download file.', { kind: 'bad' });
      }
    } }) : null;
    const linkBtn = w.button({ label: 'Copy link', title: 'A link that opens this play (works when the app is on a web address or the same file path)', dataset: { gl: 'playbook-export-link' }, onClick: async () => {
      const r = await encodePlayHash(getState().play);
      if (!r.ok) return toast(r.error, { kind: 'bad', ms: 6000 });
      const url = `${String(window.location.href).split('#')[0]}${r.hash}`;
      const ok = await copyText(url);
      if (ok) toast(`Link copied (${r.chars.toLocaleString('en-US')} characters). It opens this play in GRIDIRON LAB.`, { kind: 'good', ms: 4500 });
      else {
        showText(url);
        toast('The browser blocked the copy - the link is selected below, copy it by hand.', { kind: 'bad', ms: 5000 });
      }
      return null;
    } });
    const exportSec = w.section({ title: 'Export' },
      h('p', { class: 'gl-playbook__hint', text: 'A JSON file holds the complete design (players, ratings, routes, defense, situation, seed). The same seed gives the same result on any device.' }),
      scope.el, h('div', { class: 'gl-playbook__actions' }, dlBtn.el, copyBtn.el, shareBtn && shareBtn.el, showBtn.el, linkBtn.el), exportText);

    const importText = h('textarea', { class: 'gl-input gl-playbook__textarea', rows: 4, placeholder: 'Or paste the JSON text of a play or a playbook here', dataset: { gl: 'playbook-import-text' }, attrs: { 'aria-label': 'JSON text to import', spellcheck: 'false', autocomplete: 'off' } });
    const importResult = h('div', { class: 'gl-playbook__result', dataset: { gl: 'playbook-import-result' }, hidden: true, attrs: { role: 'status', 'aria-live': 'polite' } });
    function showImport(r, source) {
      importResult.hidden = false;
      importResult.dataset.tone = r.ok ? 'good' : 'bad';
      if (!r.ok) {
        w.setText(importResult, `Nothing was imported${source ? ` from ${source}` : ''}. ${r.error}`);
        toast('Import failed - nothing was changed', { kind: 'bad' });
        return;
      }
      const opened = r.added.length === 1 ? ' It is now on the field.' : ' Find them under My plays.';
      w.setText(importResult, `Imported ${describeImport(r)}.${opened}${r.persisted === false ? ` ${r.storageError}` : ''}`);
      toast(`Imported ${r.added.length} play${r.added.length === 1 ? '' : 's'}`, { kind: r.persisted === false ? 'bad' : 'good' });
    }
    const fileBtn = w.button({ label: 'Choose file\u2026', variant: 'primary', title: 'Pick a .json file exported from GRIDIRON LAB', dataset: { gl: 'playbook-import-file' }, onClick: async () => {
      let picked;
      try {
        picked = await openTextFile({});
      } catch (err) {
        showImport({ ok: false, error: `The file could not be read (${err && err.message ? err.message : err}).` });
        return;
      }
      if (!picked) return;
      showImport(controller.importText(picked.text), `"${picked.name}"`);
    } });
    const pasteBtn = w.button({ label: 'Import pasted text', title: 'Import the text in the box', dataset: { gl: 'playbook-import-paste' }, onClick: () => {
      const r = controller.importText(importText.value);
      showImport(r, 'the pasted text');
      if (r.ok) importText.value = '';
    } });
    const canRead = typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.readText === 'function';
    const clipBtn = canRead ? w.button({ label: 'Paste from clipboard', title: 'Fill the box with the clipboard text', dataset: { gl: 'playbook-import-clipboard' }, onClick: async () => {
      try {
        const t = await navigator.clipboard.readText();
        if (!t) return toast('The clipboard is empty.', { kind: 'bad' });
        importText.value = t;
        toast('Pasted - press "Import pasted text"');
      } catch {
        toast('The browser did not allow reading the clipboard. Long-press the box and choose Paste.', { kind: 'bad', ms: 5000 });
      }
      return null;
    } }) : null;
    const importSec = w.section({ title: 'Import' },
      h('p', { class: 'gl-playbook__hint', text: 'Imported plays are added to My plays; nothing is overwritten. A file that is damaged or not from GRIDIRON LAB is refused and your playbook stays exactly as it was.' }),
      h('div', { class: 'gl-playbook__actions' }, fileBtn.el), importText, h('div', { class: 'gl-playbook__actions' }, pasteBtn.el, clipBtn && clipBtn.el), importResult);

    const preview = h('div', { class: 'gl-playbook__preview', dataset: { gl: 'playbook-png-preview' }, hidden: true });
    let lastPng = null; // { blob, name }
    async function makePng(kind) {
      const state = getState();
      const play = state.mode === 'replay' && state.sim.play ? state.sim.play : state.play;
      let canvas;
      let name;
      try {
        if (kind === 'field') {
          const renderer = ctx.renderer();
          if (!renderer) return toast('The field is not ready yet.', { kind: 'bad' });
          canvas = fieldViewCanvas(renderer, ctx.store, { overlays: view.overlays });
          name = fileNameFor(`${play.name}-field`, 'png');
        } else if (kind === 'diagram') {
          canvas = diagramCanvas(play, 1080, 1080, 1, { pad: 14 });
          name = fileNameFor(`${play.name}-diagram`, 'png');
        } else {
          const sim = state.sim;
          const fresh = sim.result && !sim.stale && sim.play === play;
          canvas = playCardCanvas(play, fresh ? { resultLine: `${ctx.fmt.result(sim.result, sim.play).text} (simulated, seed ${sim.seed})` } : null);
          name = fileNameFor(`${play.name}-card`, 'png');
        }
        const blob = await canvasToPngBlob(canvas);
        lastPng = { blob, name };
        w.clear(preview);
        canvas.className = 'gl-playbook__png';
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', `Preview of ${name}`);
        const again = w.button({ label: 'Download again', size: 'sm', dataset: { gl: 'playbook-png-download' }, onClick: () => downloadFile(lastPng.name, lastPng.blob, 'image/png') });
        let shareImg = null;
        try {
          const file = typeof File === 'function' ? new File([blob], name, { type: 'image/png' }) : null;
          if (file && canShare && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
            shareImg = w.button({ label: 'Share picture\u2026', size: 'sm', dataset: { gl: 'playbook-png-share' }, onClick: () => navigator.share({ files: [file], title: play.name }).catch(() => {}) });
          }
        } catch { /* sharing files is optional */ }
        preview.appendChild(canvas);
        preview.appendChild(h('div', { class: 'gl-playbook__actions' }, h('span', { class: 'gl-playbook__sub', text: `${name} \u00b7 ${canvas.width} x ${canvas.height} px \u00b7 ${Math.max(1, Math.round(blob.size / 1024))} KB` }), again.el, shareImg && shareImg.el));
        preview.hidden = false;
        if (downloadFile(name, blob, 'image/png')) toast(`Downloading ${name}`);
        else toast('This browser cannot download files - long-press the preview to save it.', { kind: 'bad', ms: 5000 });
      } catch (err) {
        toast(`The picture could not be made (${err && err.message ? err.message : err}).`, { kind: 'bad', ms: 5000 });
      }
      return null;
    }
    const overlayToggle = w.toggle({ label: 'Include analysis overlays in the field view', value: true, dataset: { gl: 'playbook-png-overlays' }, onChange: (v) => {
      view.overlays = !!v;
      overlayToggle.set(view.overlays);
    } });
    const pngSec = w.section({ title: 'Pictures (PNG)' },
      h('p', { class: 'gl-playbook__hint', dataset: { gl: 'playbook-png-hint' }, text: 'Field view: the field exactly as it is on screen now (zoom, replay moment). Diagram: a clean whiteboard drawing of the design. Play card: the diagram with title, formation, concept, coverage and the read order.' }),
      overlayToggle.el,
      h('div', { class: 'gl-playbook__actions' },
        w.button({ label: 'Field view', title: 'Picture of the field as shown', dataset: { gl: 'playbook-png-field' }, onClick: () => makePng('field') }).el,
        w.button({ label: 'Diagram', title: 'Clean play diagram without overlays', dataset: { gl: 'playbook-png-diagram' }, onClick: () => makePng('diagram') }).el,
        w.button({ label: 'Play card', variant: 'primary', title: 'Diagram with title, formation, concept and coverage', dataset: { gl: 'playbook-png-card' }, onClick: () => makePng('card') }).el),
      preview);
    const shareView = h('div', { class: 'gl-playbook__view' }, exportSec.el, importSec.el, pngSec.el);

    // ---- History --------------------------------------------------------------------------------------------------

    const undoBtn = w.button({ label: 'Undo', icon: 'undo', title: 'Undo the last edit (Ctrl+Z)', dataset: { gl: 'playbook-undo' }, onClick: () => dispatch(actions.undo()) });
    const redoBtn = w.button({ label: 'Redo', icon: 'redo', title: 'Redo (Ctrl+Y)', dataset: { gl: 'playbook-redo' }, onClick: () => dispatch(actions.redo()) });
    const historyList = h('div', { class: 'gl-playbook__history', dataset: { gl: 'playbook-history' }, attrs: { role: 'list' } });
    const historyView = h('div', { class: 'gl-playbook__view' },
      h('p', { class: 'gl-playbook__hint', text: 'Every edit of the play, newest first. Tap a line to go back (or forward) to the play as it was right after that edit. Opening another play is a step too, so it can be undone.' }),
      h('div', { class: 'gl-playbook__actions' }, undoBtn.el, redoBtn.el), historyList);
    let historyKey = null;

    function renderHistory() {
      const state = getState();
      const key = state.history;
      undoBtn.setDisabled(state.history.undo.length === 0);
      redoBtn.setDisabled(state.history.redo.length === 0);
      if (key === historyKey && historyList.dataset.play === state.play.name) return;
      historyKey = key;
      historyList.dataset.play = state.play.name;
      const rows = historyTimeline(state.history, state.play);
      w.clear(historyList);
      for (let i = rows.length - 1; i >= 0; i--) {
        const r = rows[i];
        const tag = r.current ? 'Now' : r.offset < 0 ? `Undo ${-r.offset}` : `Redo ${r.offset}`;
        const b = h('button', {
          class: `gl-playbook__step${r.current ? ' is-current' : ''}${r.offset > 0 ? ' is-future' : ''}`, type: 'button', disabled: r.current,
          title: r.current ? 'The play as it is now' : `Go to the play as it was after: ${r.label}`,
          dataset: { gl: `playbook-history-${r.index}`, offset: String(r.offset) }, attrs: { role: 'listitem', 'aria-current': r.current ? 'step' : null },
        }, h('span', { class: 'gl-playbook__step-n', text: String(r.index) }), h('span', { class: 'gl-playbook__step-label', text: r.label }), h('span', { class: 'gl-playbook__step-tag', text: tag }));
        b.addEventListener('click', () => {
          for (const type of jumpSteps(r.offset)) dispatch(actions[type]());
        });
        historyList.appendChild(b);
      }
    }

    // ---- wiring ---------------------------------------------------------------------------------------------------

    const views = { library: libraryView, starter: starterView, share: shareView, history: historyView };
    function showTab(id) {
      prefs.tab = views[id] ? id : 'library';
      tabs.set(prefs.tab);
      for (const k of Object.keys(views)) views[k].hidden = k !== prefs.tab;
      savePrefs();
      refresh();
    }

    function refreshHead() {
      const state = getState();
      const cur = playbookState(state);
      const entry = controller.currentEntry();
      nameInput.set(state.play.name);
      let text;
      let tone;
      if (!entry) {
        text = 'Not in your playbook yet. It is autosaved in this browser, and Save keeps it as a named play.';
        tone = 'idle';
      } else if (cur.dirty) {
        text = `Edited since it was saved as "${entry.name}". Save overwrites it; Save as keeps both.`;
        tone = 'warn';
      } else {
        text = `Saved in your playbook${entry.folder ? ` (folder "${entry.folder}")` : ''}.`;
        tone = 'good';
      }
      w.setText(status, text);
      status.dataset.tone = tone;
      saveBtn.setLabel(entry ? 'Save' : 'Save\u2026');
      saveBtn.setDisabled(!!entry && !cur.dirty);
      note.hidden = !cur.storageNote;
      w.setText(note, cur.storageNote || '');
    }

    function refresh() {
      refreshHead();
      if (prefs.tab === 'library') renderLibrary();
      else if (prefs.tab === 'starter') renderStarter();
      else if (prefs.tab === 'history') renderHistory();
      else {
        const n = analysisOverlaysOn(getState()).length;
        overlayToggle.el.title = n ? `${n} analysis overlay${n === 1 ? ' is' : 's are'} on right now` : 'No analysis overlay is on right now';
      }
    }

    el.appendChild(h('div', { class: 'gl-playbook', dataset: { gl: 'playbook-panel' } }, head, tabs.el, libraryView, starterView, shareView, historyView));
    showTab(prefs.tab);

    ctx.subscribe((s) => [s.playbook, s.play.name], refresh);
    ctx.subscribe((s) => [s.history, s.play], () => {
      if (prefs.tab === 'history') renderHistory();
    });

    const api = { showTab, save: doSave, saveAs: doSaveAs, makePng };
    if (bridge) {
      bridge.panel = api;
      const pending = bridge.pending;
      bridge.pending = null;
      if (typeof pending === 'function') pending(api);
    }
    return {
      destroy() {
        thumbs.clear();
        if (bridge && bridge.panel === api) bridge.panel = null;
      },
    };
  };
}
