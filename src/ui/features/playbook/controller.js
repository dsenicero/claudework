// GRIDIRON LAB - playbook controller (feature "playbook"): the library in memory, its copy in browser storage, the
// link between the working play and a saved entry, and the autosave of the working play. No DOM: it runs under
// node:test with a real store and a memory storage.
//
// State published in the store (so panels re-render through store.subscribe):
//   state.playbook = { currentId (entry the working play belongs to, or null), dirty (working play differs from that
//                      entry), rev (bumped whenever the library changes), persisted (false = browser storage refused
//                      the last write, the data lives in this tab only), storageNote (plain-English reason),
//                      restored (null | { name, savedAt }: the session that was restored at start-up) }
//
// Storage keys:  playbook/library   the Library (library.js)
//                playbook/autosave  { schema, savedAt, currentId, play }   the working play, written 0.6 s after the
//                                   last edit and when the page is hidden
// The controller stores PlayConfigs only. It never stores or replays a simulation result.

import { storageGet, storageSet, storageRemove, storageKeys } from '../../storage.js';
import { defaultPlay } from '../../../offense/playbuilder.js';
import {
  emptyLibrary, normalizeLibrary, addPlay, updateEntryPlay, renameEntry, setEntryMeta, duplicateEntry, removeEntry, findEntry, samePlay,
  cleanName, cleanTags, librarySize,
} from './library.js';
import { importPlayValue, parseImportText, parseImportValue, mergeImport, exportPlayDoc, exportLibraryDoc, serializeDoc } from './exchange.js';
import { buildStarterPlay } from './starter.js';

export const PLAYBOOK_KEYS = Object.freeze({ library: 'playbook/library', autosave: 'playbook/autosave', prefs: 'playbook/prefs' });
export const AUTOSAVE_SCHEMA = 1;
export const AUTOSAVE_MS = 600;
/** Browsers give a site about 5 million characters of localStorage; warn well before that. */
export const STORAGE_WARN_CHARS = 3500000;

export const PLAYBOOK_INITIAL = Object.freeze({ currentId: null, dirty: false, rev: 0, persisted: true, storageNote: '', restored: null });

/** Reducer for { type: 'playbook/set', patch }. */
export function reducePlaybook(state, action) {
  const cur = state.playbook || PLAYBOOK_INITIAL;
  const patch = action && action.patch ? action.patch : {};
  let changed = false;
  for (const k of Object.keys(patch)) if (cur[k] !== patch[k]) changed = true;
  if (!changed && state.playbook) return state;
  return { ...state, playbook: { ...cur, ...patch } };
}

/** Reducer for { type: 'playbook/overlays', overlays }: swap the overlay switches as a whole (clean PNG capture). */
export function reduceOverlays(state, action) {
  const next = action && action.overlays && typeof action.overlays === 'object' ? action.overlays : null;
  return !next || next === state.overlays ? state : { ...state, overlays: next };
}

export function playbookState(state) {
  return state.playbook || PLAYBOOK_INITIAL;
}

const sharedStorage = { get: storageGet, set: storageSet, remove: storageRemove, keys: storageKeys };

/**
 * createPlaybookController({ store, storage? ({ get, set, remove, keys }), now? () => ms, setTimer?, clearTimer? })
 * Call init() once (it loads the library and restores the autosaved play), then use the methods. Every method that
 * changes the library returns { ok, persisted, error, ... } - `persisted: false` must be shown to the user.
 */
export function createPlaybookController(opts) {
  const o = opts || {};
  const store = o.store;
  const actions = store.actions;
  const storage = o.storage || sharedStorage;
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const setTimer = typeof o.setTimer === 'function' ? o.setTimer : (fn, ms) => setTimeout(fn, ms);
  const clearTimer = typeof o.clearTimer === 'function' ? o.clearTimer : (id) => clearTimeout(id);

  let library = emptyLibrary();
  let timer = null;
  let started = false;
  // Which entry does a given play object (a state of the undo history) belong to, and was it equal to the entry?
  // Following this map keeps "Save" pointed at the right entry when the user undoes across an Open.
  const origin = new WeakMap(); // play -> { id, cleanRev }
  const entryRev = {}; // entry id -> number, bumped when the entry's stored play changes

  const set = (patch) => store.dispatch({ type: 'playbook/set', patch });
  const pb = () => playbookState(store.getState());
  const revOf = (id) => entryRev[id] || 0;

  function persist(next) {
    library = next;
    const r = storage.set(PLAYBOOK_KEYS.library, next);
    const size = librarySize(next);
    let note = '';
    if (!r.persisted) note = `${r.error || 'Browser storage is unavailable.'} Your playbook is safe only until this tab closes: export the playbook file (Share tab) to keep it.`;
    else if (size > STORAGE_WARN_CHARS) note = `The playbook is getting large (${Math.round(size / 1000).toLocaleString('en-US')} thousand characters of about 5 million the browser allows). Export it and delete plays you no longer need.`;
    set({ rev: pb().rev + 1, persisted: !!r.persisted, storageNote: note });
    return { ok: !!r.ok, persisted: !!r.persisted, error: r.persisted ? null : note };
  }

  function markClean(id) {
    origin.set(store.getState().play, { id, cleanRev: revOf(id) });
    set({ currentId: id, dirty: false });
  }

  function writeAutosave() {
    timer = null;
    const state = store.getState();
    const cur = pb();
    // Settle "dirty": an undo back to the saved design is clean again.
    if (cur.currentId) {
      const entry = findEntry(library, cur.currentId);
      const clean = !!entry && samePlay(state.play, entry.play);
      if (clean) origin.set(state.play, { id: entry.id, cleanRev: revOf(entry.id) });
      if (clean === cur.dirty) set({ dirty: !clean });
    }
    return storage.set(PLAYBOOK_KEYS.autosave, { schema: AUTOSAVE_SCHEMA, savedAt: now(), currentId: pb().currentId, play: state.play });
  }

  function onPlayChange(play) {
    const cur = pb();
    let rec = origin.get(play);
    if (!rec) {
      rec = { id: cur.currentId, cleanRev: -1 }; // a new edit: it descends from the current entry and is not saved
      origin.set(play, rec);
    }
    const id = rec.id && findEntry(library, rec.id) ? rec.id : null;
    const dirty = id !== null && rec.cleanRev !== revOf(id);
    if (id !== cur.currentId || dirty !== cur.dirty) set({ currentId: id, dirty });
    if (timer !== null) clearTimer(timer);
    timer = setTimer(writeAutosave, AUTOSAVE_MS);
  }

  /** Load the library and restore the autosaved working play. -> { plays, dropped, restored } */
  function init() {
    if (started) return { plays: library.plays.length, dropped: 0, restored: null };
    started = true;
    store.dispatch({ type: 'playbook/set', patch: {} });
    const raw = storage.get(PLAYBOOK_KEYS.library, null);
    const norm = normalizeLibrary(raw, importPlayValue);
    library = norm.library;
    let note = '';
    if (raw === null && typeof storage.keys === 'function' && storage.keys(PLAYBOOK_KEYS.library).indexOf(PLAYBOOK_KEYS.library) >= 0) {
      note = 'The saved playbook in this browser is damaged and could not be read. Import your last exported playbook file to get your plays back.';
    } else if (norm.dropped > 0) {
      note = `${norm.dropped} saved play${norm.dropped === 1 ? ' was' : 's were'} damaged and could not be read.`;
    }
    set({ rev: pb().rev + 1, storageNote: note });

    let restored = null;
    const auto = storage.get(PLAYBOOK_KEYS.autosave, null);
    if (auto && typeof auto === 'object' && auto.play) {
      const res = importPlayValue(auto.play);
      if (res.ok) {
        const entry = typeof auto.currentId === 'string' ? findEntry(library, auto.currentId) : null;
        if (!samePlay(res.play, store.getState().play)) {
          store.dispatch(actions.setPlay(res.play));
          restored = { name: res.play.name, savedAt: Number.isFinite(auto.savedAt) ? auto.savedAt : null };
        }
        const play = store.getState().play;
        if (entry) {
          const clean = samePlay(play, entry.play);
          origin.set(play, { id: entry.id, cleanRev: clean ? revOf(entry.id) : -1 });
          set({ currentId: entry.id, dirty: !clean, restored });
        } else set({ restored });
      }
    }
    if (!origin.get(store.getState().play)) origin.set(store.getState().play, { id: pb().currentId, cleanRev: -1 });
    store.subscribe((s) => s.play, onPlayChange);
    return { plays: library.plays.length, dropped: norm.dropped, restored };
  }

  /** Write the autosave now (page is being hidden / closed). */
  function flush() {
    if (timer !== null) {
      clearTimer(timer);
      writeAutosave();
    }
  }

  function openPlay(play, id) {
    store.dispatch(actions.setPlay(play, { keepHistory: true })); // keepHistory: Undo brings the previous play back
    if (id) markClean(id);
    else {
      origin.set(store.getState().play, { id: null, cleanRev: -1 });
      set({ currentId: null, dirty: false });
    }
  }

  /** Rename the working play without an undo step (used when an entry is saved under / renamed to another name). */
  function syncWorkingName(name, tags) {
    const play = store.getState().play;
    if (play.name === name && (!tags || JSON.stringify(play.tags) === JSON.stringify(tags))) return;
    store.dispatch(actions.updatePlay((d) => {
      d.name = name;
      if (tags) d.tags = tags.slice();
    }, { checkpoint: false, applyDefense: false, keepMode: true }));
  }

  const api = {
    init,
    flush,
    getLibrary: () => library,
    currentEntry: () => findEntry(library, pb().currentId),

    /** Save the working play over its entry. -> { ok, needName: true } when it has no entry yet (use saveAs). */
    save() {
      const id = pb().currentId;
      const entry = findEntry(library, id);
      if (!entry) return { ok: false, needName: true };
      const play = store.getState().play;
      // The entry keeps its own name unless the user renamed the play in the editor.
      let lib = library;
      if (play.name !== entry.name) {
        const rn = renameEntry(lib, id, play.name, now());
        if (rn) lib = rn.library;
      }
      const r = updateEntryPlay(lib, id, play, now());
      entryRev[id] = revOf(id) + 1;
      const p = persist(r.library);
      syncWorkingName(r.entry.name, null);
      markClean(id);
      return { ...p, entry: r.entry };
    },

    /** Save the working play as a NEW entry (a branch of the current one when there is one). */
    saveAs(meta) {
      const m = meta || {};
      const play = store.getState().play;
      const r = addPlay(library, play, { name: cleanName(m.name || play.name), folder: m.folder, tags: m.tags !== undefined ? m.tags : play.tags, now: now(), parentId: pb().currentId });
      const p = persist(r.library);
      syncWorkingName(r.entry.name, r.entry.tags);
      markClean(r.entry.id);
      return { ...p, entry: r.entry };
    },

    /** Open a saved play in the editor. */
    load(id) {
      const entry = findEntry(library, id);
      if (!entry) return { ok: false, error: 'That play is no longer in the playbook.' };
      openPlay(entry.play, entry.id);
      return { ok: true, entry };
    },

    /** Open a starter play (it is not a library entry until the user saves it). */
    loadStarter(id) {
      const play = buildStarterPlay(id);
      if (!play) return { ok: false, error: 'Unknown starter play.' };
      openPlay(play, null);
      return { ok: true, play: store.getState().play };
    },

    /** Start over from the demo play. */
    newPlay() {
      openPlay(defaultPlay(), null);
      return { ok: true };
    },

    rename(id, name) {
      const wasClean = pb().currentId === id && !pb().dirty;
      const r = renameEntry(library, id, name, now());
      if (!r) return { ok: false, error: 'That play is no longer in the playbook.' };
      if (wasClean) entryRev[id] = revOf(id) + 1;
      const p = persist(r.library);
      if (pb().currentId === id) {
        syncWorkingName(r.entry.name, null);
        if (wasClean) markClean(id);
      }
      return { ...p, entry: r.entry };
    },

    setMeta(id, patch) {
      const wasClean = pb().currentId === id && !pb().dirty;
      const r = setEntryMeta(library, id, patch, now());
      if (!r) return { ok: false, error: 'That play is no longer in the playbook.' };
      if (wasClean) entryRev[id] = revOf(id) + 1;
      const p = persist(r.library);
      if (pb().currentId === id) {
        syncWorkingName(r.entry.name, r.entry.tags);
        if (wasClean) markClean(id);
      }
      return { ...p, entry: r.entry };
    },

    /** Branch: an independent copy of an entry. */
    duplicate(id) {
      const r = duplicateEntry(library, id, now());
      if (!r) return { ok: false, error: 'That play is no longer in the playbook.' };
      return { ...persist(r.library), entry: r.entry };
    },

    remove(id) {
      const r = removeEntry(library, id);
      if (!r) return { ok: false, error: 'That play is no longer in the playbook.' };
      const p = persist(r.library);
      if (pb().currentId === id) set({ currentId: null, dirty: false });
      return p;
    },

    /**
     * Import JSON text (a play or a playbook). A file that cannot be used changes NOTHING: the library object, the
     * stored copy and the working play all stay as they were, and the result carries the reason.
     * opts: { open (default true): open the play in the editor when the file holds exactly one }
     */
    importText(text, iopts) {
      return api.importResult(parseImportText(text), iopts);
    },

    importValue(value, iopts) {
      return api.importResult(parseImportValue(value), iopts);
    },

    importResult(result, iopts) {
      if (!result || !result.ok) return result || { ok: false, error: 'Nothing to import.' };
      const merged = mergeImport(library, result, { now: now() });
      const p = persist(merged.library);
      const open = !iopts || iopts.open !== false;
      if (open && merged.added.length === 1) openPlay(merged.added[0].play, merged.added[0].id);
      return { ...result, added: merged.added, persisted: p.persisted, storageError: p.error };
    },

    /** Open a play that came from a link without adding it to the library. -> { ok, error? } */
    openShared(value) {
      const res = importPlayValue(value);
      if (!res.ok) return { ok: false, error: `The play in this link cannot be opened: ${res.error}.` };
      openPlay(res.play, null);
      return { ok: true, play: store.getState().play, warnings: res.warnings };
    },

    /** Export documents (exchange.js). `pretty` for files. */
    exportWorkingPlay(pretty) {
      const entry = api.currentEntry();
      const play = store.getState().play;
      const doc = exportPlayDoc(play, { name: play.name, folder: entry ? entry.folder : '', tags: entry ? entry.tags : play.tags }, now());
      return { doc, text: serializeDoc(doc, pretty), name: doc.name };
    },
    exportEntry(id, pretty) {
      const entry = findEntry(library, id);
      if (!entry) return null;
      const doc = exportPlayDoc(entry.play, { name: entry.name, folder: entry.folder, tags: entry.tags }, now());
      return { doc, text: serializeDoc(doc, pretty), name: doc.name };
    },
    exportLibrary(pretty) {
      const doc = exportLibraryDoc(library, { name: 'My playbook' }, now());
      return { doc, text: serializeDoc(doc, pretty), name: doc.name, count: library.plays.length };
    },

    /** Another tab changed the stored library: read it again. */
    reloadLibrary() {
      const norm = normalizeLibrary(storage.get(PLAYBOOK_KEYS.library, null), importPlayValue);
      library = norm.library;
      const cur = pb();
      const still = cur.currentId && findEntry(library, cur.currentId) ? cur.currentId : null;
      set({ rev: cur.rev + 1, currentId: still, dirty: still ? true : false });
      if (timer === null) timer = setTimer(writeAutosave, AUTOSAVE_MS);
    },

    cleanTags,
  };
  return api;
}
