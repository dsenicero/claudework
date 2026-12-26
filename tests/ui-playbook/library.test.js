// Playbook library model: pure operations on { schema, plays }.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultPlay, buildPlay } from '../../src/offense/playbuilder.js';
import {
  emptyLibrary, addPlay, updateEntryPlay, renameEntry, setEntryMeta, duplicateEntry, removeEntry, findEntry, uniqueName, cleanTags, cleanName,
  listFolders, listTags, queryLibrary, normalizeLibrary, stableStringify, samePlay, entrySummary, librarySize, NO_FOLDER, LIBRARY_SCHEMA, SORTS,
} from '../../src/ui/features/playbook/library.js';
import { importPlayValue } from '../../src/ui/features/playbook/exchange.js';

function sample() {
  let lib = emptyLibrary();
  lib = addPlay(lib, defaultPlay(), { name: 'Dagger base', folder: 'Base', tags: ['zone beater'], now: 100 }).library;
  lib = addPlay(lib, buildPlay({ conceptId: 'mesh', defense: { coverageId: 'cover1' } }), { name: 'Mesh vs man', folder: 'Red zone', tags: 'man beater, 3rd down', now: 200 }).library;
  lib = addPlay(lib, buildPlay({ conceptId: 'smash', defense: { coverageId: 'cover2' } }), { name: 'Smash', now: 300 }).library;
  return lib;
}

test('addPlay stores an independent copy, names it uniquely and never mutates the old library', () => {
  const lib0 = emptyLibrary();
  const play = defaultPlay();
  const a = addPlay(lib0, play, { name: '  My   play ', now: 5 });
  assert.equal(lib0.plays.length, 0);
  assert.equal(a.entry.name, 'My play');
  assert.equal(a.entry.play.name, 'My play', 'the stored play carries the entry name');
  assert.notEqual(a.entry.play, play);
  play.seed = 1;
  assert.notEqual(a.entry.play.seed, 1, 'later edits of the source do not reach the library');
  const b = addPlay(a.library, play, { name: 'my PLAY', now: 6 });
  assert.equal(b.entry.name, 'my PLAY (2)');
  const c = addPlay(b.library, play, { name: 'My play (2)', now: 7 });
  assert.equal(c.entry.name, 'My play (3)');
  assert.equal(new Set(c.library.plays.map((e) => e.id)).size, 3, 'ids are unique');
  assert.equal(c.library.schema, LIBRARY_SCHEMA);
  assert.equal(uniqueName(c.library, 'My play', a.entry.id), 'My play', 'an entry may keep its own name');
});

test('save, rename, folder / tags, branch and delete', () => {
  const lib = sample();
  const id = lib.plays[0].id;
  const edited = defaultPlay({ defense: { coverageId: 'tampa2' } });
  const saved = updateEntryPlay(lib, id, edited, 900);
  assert.equal(saved.entry.play.defense.coverageId, 'tampa2');
  assert.equal(saved.entry.name, 'Dagger base');
  assert.equal(saved.entry.play.name, 'Dagger base');
  assert.equal(saved.entry.updatedAt, 900);
  assert.equal(saved.entry.createdAt, 100);
  assert.equal(findEntry(lib, id).play.defense.coverageId, 'cover3', 'the old library is untouched');
  assert.equal(updateEntryPlay(lib, 'nope', edited, 1), null);

  const renamed = renameEntry(saved.library, id, 'Smash', 950);
  assert.equal(renamed.entry.name, 'Smash (2)', 'a rename cannot collide');
  assert.equal(renamed.entry.play.name, 'Smash (2)');

  const meta = setEntryMeta(renamed.library, id, { folder: ' Two minute ', tags: ['A', 'a', ' b ', '', '#c'] }, 960);
  assert.equal(meta.entry.folder, 'Two minute');
  assert.deepEqual(meta.entry.tags, ['A', 'b', 'c']);
  assert.deepEqual(meta.entry.play.tags, ['A', 'b', 'c']);

  const branch = duplicateEntry(meta.library, id, 970);
  assert.equal(branch.entry.parentId, id);
  assert.equal(branch.entry.name, 'Smash (3)');
  assert.equal(branch.entry.folder, 'Two minute');
  assert.notEqual(branch.entry.play, meta.entry.play);
  assert.ok(samePlay(branch.entry.play, meta.entry.play, true), 'a branch starts as the same design');
  assert.equal(branch.library.plays.length, 4);

  const gone = removeEntry(branch.library, id);
  assert.equal(gone.library.plays.length, 3);
  assert.equal(findEntry(gone.library, id), null);
  assert.ok(findEntry(gone.library, branch.entry.id), 'the branch survives its parent');
  assert.equal(removeEntry(gone.library, id), null);
});

test('folders, tags, search and sort', () => {
  const lib = sample();
  assert.deepEqual(listFolders(lib), ['Base', 'Red zone']);
  assert.deepEqual(listTags(lib), ['3rd down', 'man beater', 'zone beater']);
  const names = (o) => queryLibrary(lib, o).map((e) => e.name);
  assert.deepEqual(names({}), ['Smash', 'Mesh vs man', 'Dagger base'], 'default: last changed first');
  assert.deepEqual(names({ sort: 'name' }), ['Dagger base', 'Mesh vs man', 'Smash']);
  assert.deepEqual(names({ sort: 'created' }), ['Smash', 'Mesh vs man', 'Dagger base']);
  assert.deepEqual(names({ sort: 'concept' }), ['Dagger base', 'Mesh vs man', 'Smash']);
  assert.deepEqual(names({ sort: 'coverage' }), ['Mesh vs man', 'Smash', 'Dagger base']);
  assert.deepEqual(names({ folder: 'Red zone' }), ['Mesh vs man']);
  assert.deepEqual(names({ folder: NO_FOLDER }), ['Smash']);
  assert.deepEqual(names({ tag: 'MAN BEATER' }), ['Mesh vs man']);
  assert.deepEqual(names({ query: 'cover 2' }), ['Smash'], 'search reads the coverage');
  assert.deepEqual(names({ query: 'dagger' }), ['Dagger base']);
  assert.deepEqual(names({ query: 'red mesh' }), ['Mesh vs man'], 'every word must match (folder + name)');
  assert.deepEqual(names({ query: '3rd' }), ['Mesh vs man'], 'search reads tags');
  assert.deepEqual(names({ query: 'zzz' }), []);
  for (const s of SORTS) assert.equal(queryLibrary(lib, { sort: s.id }).length, 3);
  assert.deepEqual(entrySummary(lib.plays[1]), { formationId: 'gun_trips_r', personnel: '11', conceptId: 'mesh', defPersonnel: 'nickel', coverageId: 'cover1' });
});

test('cleanTags / cleanName', () => {
  assert.deepEqual(cleanTags('red zone, Red Zone; 3rd down\n  ,x'), ['red zone', '3rd down', 'x']);
  assert.deepEqual(cleanTags(null), []);
  assert.equal(cleanTags(Array.from({ length: 40 }, (_, i) => `t${i}`)).length, 12);
  assert.equal(cleanName(''), 'Untitled play');
  assert.equal(cleanName('x'.repeat(500)).length, 80);
});

test('stableStringify ignores key order; samePlay can ignore name and tags', () => {
  assert.equal(stableStringify({ b: 1, a: [2, { d: 3, c: undefined }] }), stableStringify({ a: [2, { d: 3 }], b: 1 }));
  const a = defaultPlay();
  const b = JSON.parse(JSON.stringify(a));
  b.name = 'Other';
  assert.equal(samePlay(a, b), false);
  assert.equal(samePlay(a, b, true), true);
  b.seed = 2;
  assert.equal(samePlay(a, b, true), false);
});

test('normalizeLibrary repairs what storage returns and drops unreadable entries', () => {
  const lib = sample();
  const raw = JSON.parse(JSON.stringify(lib));
  raw.plays.push({ id: 'junk', name: 'Junk', play: { offense: { players: [] } } });
  raw.plays.push('text');
  raw.plays.push({ id: raw.plays[0].id, name: 'Same id', play: raw.plays[0].play });
  const norm = normalizeLibrary(raw, importPlayValue);
  assert.equal(norm.dropped, 2);
  assert.equal(norm.library.plays.length, 4);
  assert.equal(new Set(norm.library.plays.map((e) => e.id)).size, 4, 'a repeated id is replaced');
  assert.deepEqual(norm.library.plays.slice(0, 3), lib.plays, 'good entries come back exactly as they were stored');
  for (const junk of [null, undefined, 7, 'x', [], {}, { plays: 'no' }]) {
    assert.deepEqual(normalizeLibrary(junk, importPlayValue), { library: emptyLibrary(), dropped: 0 });
  }
  assert.ok(librarySize(lib) > 30000);
});
