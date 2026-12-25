// Playbook controller: library <-> storage, the link between the working play and its entry, autosave / restore,
// storage that refuses writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultPlay } from '../../src/offense/playbuilder.js';
import { movePlayer } from '../../src/ui/editor/edits.js';
import { PLAYBOOK_KEYS, PLAYBOOK_INITIAL, reducePlaybook } from '../../src/ui/features/playbook/controller.js';
import { samePlay } from '../../src/ui/features/playbook/library.js';
import { harness, fakeBackend, actions, simulate } from './helpers.js';

const KEY = (k) => `gridiron-lab:${k}`;
const nudge = (store, id, by) => store.dispatch(actions.updatePlay((d) => {
  const p = d.offense.players.find((q) => q.id === id);
  movePlayer(d, id, p.align.dx, p.align.dy + by, { snap: 0 });
}));

test('reducer: state.playbook appears on the first action and only changes when a value changes', () => {
  const s0 = { other: 1 };
  const s1 = reducePlaybook(s0, { patch: {} });
  assert.deepEqual(s1.playbook, PLAYBOOK_INITIAL);
  assert.equal(reducePlaybook(s1, { patch: { dirty: false } }), s1);
  assert.equal(reducePlaybook(s1, { patch: { dirty: true } }).playbook.dirty, true);
});

test('save as -> edit -> save: the entry follows the working play and "dirty" tells the truth', () => {
  const t = harness();
  t.controller.init();
  assert.deepEqual([t.pb().currentId, t.pb().dirty], [null, false]);
  assert.deepEqual(t.controller.save(), { ok: false, needName: true }, 'a play without an entry needs a name first');

  const a = t.controller.saveAs({ name: 'Dagger v1', folder: 'Base', tags: 'zone' });
  assert.equal(a.persisted, true);
  assert.equal(t.pb().currentId, a.entry.id);
  assert.equal(t.pb().dirty, false);
  assert.equal(t.store.getState().play.name, 'Dagger v1', 'the working play takes the saved name');
  assert.equal(t.store.getState().history.undo.length, 0, 'saving is not an undo step');
  assert.ok(JSON.parse(t.backend.getItem(KEY(PLAYBOOK_KEYS.library))).plays.length === 1, 'written to storage');

  nudge(t.store, 'Z', -1);
  assert.equal(t.pb().dirty, true);
  const s = t.controller.save();
  assert.equal(s.entry.id, a.entry.id);
  assert.equal(t.pb().dirty, false);
  assert.ok(samePlay(t.controller.currentEntry().play, t.store.getState().play));
  assert.equal(t.controller.getLibrary().plays.length, 1, 'Save overwrites, it does not add');

  // Undo back to the saved design is clean again once the autosave pass has compared them.
  nudge(t.store, 'Z', -1);
  assert.equal(t.pb().dirty, true);
  t.store.dispatch(actions.undo());
  assert.equal(t.pb().dirty, false, 'the play object that was saved is known to be clean');

  // Renaming the play in the editor and saving renames the entry.
  t.store.dispatch(actions.updatePlay((d) => { d.name = 'Dagger v2'; }, { applyDefense: false }));
  t.controller.save();
  assert.equal(t.controller.currentEntry().name, 'Dagger v2');
});

test('save as on a saved play branches it; open / undo keeps Save pointed at the right entry', () => {
  const t = harness();
  t.controller.init();
  const a = t.controller.saveAs({ name: 'A' });
  nudge(t.store, 'X', 1);
  const b = t.controller.saveAs({ name: 'B' });
  assert.equal(b.entry.parentId, a.entry.id);
  assert.equal(t.controller.getLibrary().plays.length, 2);
  assert.equal(t.pb().currentId, b.entry.id);
  assert.ok(!samePlay(a.entry.play, b.entry.play, true));

  const before = t.store.getState().history.undo.length;
  assert.equal(t.controller.load(a.entry.id).ok, true);
  assert.equal(t.pb().currentId, a.entry.id);
  assert.equal(t.pb().dirty, false);
  assert.equal(t.store.getState().play.name, 'A');
  assert.equal(t.store.getState().history.undo.length, before + 1, 'opening a play is an undo step');

  t.store.dispatch(actions.undo());
  assert.equal(t.store.getState().play.name, 'B');
  assert.equal(t.pb().currentId, b.entry.id, 'after undoing the Open, Save would write B again - not A');
  assert.equal(t.pb().dirty, false);
  t.store.dispatch(actions.redo());
  assert.equal(t.pb().currentId, a.entry.id);

  assert.equal(t.controller.load('missing').ok, false);
  const st = t.controller.loadStarter('starter-mesh');
  assert.equal(st.ok, true);
  assert.equal(t.pb().currentId, null, 'a starter play is not a library entry');
  assert.equal(t.store.getState().play.offense.conceptId, 'mesh');
  t.controller.newPlay();
  assert.ok(samePlay(t.store.getState().play, defaultPlay()));
});

test('rename, folder / tags, duplicate and delete go through to storage', () => {
  const t = harness();
  t.controller.init();
  const a = t.controller.saveAs({ name: 'A' });
  const stored = () => JSON.parse(t.backend.getItem(KEY(PLAYBOOK_KEYS.library))).plays;

  const r = t.controller.rename(a.entry.id, 'Alpha');
  assert.equal(r.entry.name, 'Alpha');
  assert.equal(t.store.getState().play.name, 'Alpha', 'the play on the field is the entry: it is renamed too');
  assert.equal(t.pb().dirty, false, 'a rename alone does not make the play dirty');
  assert.equal(stored()[0].name, 'Alpha');

  t.controller.setMeta(a.entry.id, { folder: 'Third down', tags: 'x, y' });
  assert.deepEqual([stored()[0].folder, stored()[0].tags], ['Third down', ['x', 'y']]);
  assert.equal(t.pb().dirty, false);

  const d = t.controller.duplicate(a.entry.id);
  assert.equal(d.entry.name, 'Alpha (2)');
  assert.equal(d.entry.parentId, a.entry.id);
  assert.equal(stored().length, 2);
  assert.equal(t.pb().currentId, a.entry.id, 'branching does not switch the working play');

  assert.equal(t.controller.remove(a.entry.id).persisted, true);
  assert.equal(stored().length, 1);
  assert.equal(t.pb().currentId, null, 'the play on the field stays, but it is no longer linked to an entry');
  assert.equal(t.store.getState().play.name, 'Alpha');
  assert.equal(t.controller.remove(a.entry.id).ok, false);
  assert.equal(t.controller.rename('nope', 'x').ok, false);
});

test('autosave: the working play is written after edits and restored by a new session', () => {
  const backend = fakeBackend();
  const t = harness({ backend });
  t.controller.init();
  assert.equal(backend.getItem(KEY(PLAYBOOK_KEYS.autosave)), null, 'nothing is written before the first edit');
  const a = t.controller.saveAs({ name: 'Session play' });
  nudge(t.store, 'H', 2);
  t.store.dispatch(actions.setCoverage('quarters_match'));
  t.tick();
  const auto = JSON.parse(backend.getItem(KEY(PLAYBOOK_KEYS.autosave)));
  assert.equal(auto.currentId, a.entry.id);
  assert.equal(auto.play.defense.coverageId, 'quarters_match');
  const left = t.store.getState().play;

  // "Reload": a new store and controller over the same storage.
  const t2 = harness({ backend });
  const info = t2.controller.init();
  assert.equal(info.plays, 1);
  assert.equal(info.restored.name, 'Session play');
  const back = t2.store.getState().play;
  assert.ok(samePlay(back, left), 'the restored play is the play that was left');
  assert.equal(t2.pb().currentId, a.entry.id);
  assert.equal(t2.pb().dirty, true, 'it had unsaved edits, and still has');
  assert.equal(t2.store.getState().history.undo.length, 0);
  const x = simulate(left, 99);
  const y = simulate(back, 99);
  assert.equal(y.result, x.result);
  assert.equal(y.frames, x.frames, 'the restored play simulates identically');

  // flush() writes immediately (page hidden) and a clean session restores as clean.
  t2.controller.save();
  t2.controller.flush();
  const t3 = harness({ backend });
  t3.controller.init();
  assert.equal(t3.pb().currentId, a.entry.id);
  assert.equal(t3.pb().dirty, false);
});

test('autosave: a damaged autosave or library is ignored, the app starts on the demo play', () => {
  const backend = fakeBackend();
  backend.setItem(KEY(PLAYBOOK_KEYS.autosave), '{"schema":1,"play":{"offense":{"players":[1,2,3]}}}');
  backend.setItem(KEY(PLAYBOOK_KEYS.library), '{"schema":1,"plays":[{"id":"a","name":"bad","play":{}}, 5]}');
  const t = harness({ backend });
  const info = t.controller.init();
  assert.equal(info.restored, null);
  assert.equal(info.dropped, 2);
  assert.ok(samePlay(t.store.getState().play, defaultPlay()));
  assert.match(t.pb().storageNote, /2 saved plays were damaged/);

  const b2 = fakeBackend();
  b2.setItem(KEY(PLAYBOOK_KEYS.autosave), 'not json');
  b2.setItem(KEY(PLAYBOOK_KEYS.library), '{{{{');
  const t2 = harness({ backend: b2 });
  assert.equal(t2.controller.init().restored, null);
  assert.equal(t2.controller.getLibrary().plays.length, 0);
  assert.match(t2.pb().storageNote, /damaged and could not be read/);
});

test('storage that is full: the playbook keeps working in memory and says so', () => {
  const backend = fakeBackend();
  const t = harness({ backend });
  t.controller.init();
  t.controller.saveAs({ name: 'Fits' });
  assert.equal(t.pb().persisted, true);
  assert.equal(t.pb().storageNote, '');
  backend.full = true;
  const r = t.controller.saveAs({ name: 'Does not fit' });
  assert.equal(r.ok, true, 'the play is kept');
  assert.equal(r.persisted, false);
  assert.match(r.error, /full/i);
  assert.match(r.error, /export the playbook file/i);
  assert.equal(t.pb().persisted, false);
  assert.equal(t.controller.getLibrary().plays.length, 2, 'the session still has both plays');
  assert.equal(JSON.parse(backend.getItem(KEY(PLAYBOOK_KEYS.library))).plays.length, 1, 'the stored copy is the last one that fitted');
  assert.equal(t.controller.exportLibrary(false).count, 2, 'and the export holds everything');
  backend.full = false;
  t.controller.duplicate(r.entry.id);
  assert.equal(t.pb().persisted, true, 'the warning clears as soon as a write succeeds');
  assert.equal(JSON.parse(backend.getItem(KEY(PLAYBOOK_KEYS.library))).plays.length, 3);
});

test('a shared play (from a link) is validated like a file and opened without being saved', () => {
  const t = harness();
  t.controller.init();
  const bad = t.controller.openShared({ offense: { players: [] }, defense: {} });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /cannot be opened/);
  assert.ok(samePlay(t.store.getState().play, defaultPlay()));
  const ok = t.controller.openShared(JSON.parse(JSON.stringify(defaultPlay({ defense: { coverageId: 'tampa2' } }))));
  assert.equal(ok.ok, true);
  assert.equal(t.store.getState().play.defense.coverageId, 'tampa2');
  assert.equal(t.controller.getLibrary().plays.length, 0);
  assert.equal(t.pb().currentId, null);
});
