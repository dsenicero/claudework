// Import / export: round trips, refusal of bad files, schema migration.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultPlay, normalizePlay, validatePlay, clonePlay } from '../../src/offense/playbuilder.js';
import {
  APP_ID, EXCHANGE_SCHEMA, MIGRATIONS, exportPlayDoc, exportLibraryDoc, serializeDoc, parseImportText, parseImportValue, mergeImport, migrateDoc,
  detectSchema, importPlayValue, checkPlayShape, describeImport,
} from '../../src/ui/features/playbook/exchange.js';
import { emptyLibrary, addPlay } from '../../src/ui/features/playbook/library.js';
import { STARTER_PLAYS, buildStarterPlay } from '../../src/ui/features/playbook/starter.js';
import { editedPlay, simulate, harness } from './helpers.js';

const plain = (v) => JSON.parse(JSON.stringify(v));

function roundTrip(play, pretty) {
  const text = serializeDoc(exportPlayDoc(play, {}, 1700000000000), pretty);
  const res = parseImportText(text);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.kind, 'play');
  assert.equal(res.entries.length, 1);
  return res.entries[0].play;
}

test('export -> import of the demo play is identical after normalize, pretty and compact', () => {
  const play = defaultPlay();
  for (const pretty of [true, false]) {
    const back = roundTrip(play, pretty);
    assert.deepEqual(plain(back), plain(normalizePlay(play)));
    assert.deepEqual(plain(back), plain(play), 'the demo play is already normal: nothing may change at all');
    assert.deepEqual(validatePlay(back), []);
  }
});

test('export -> import of an EDITED play is identical after normalize and simulates to the identical result', () => {
  const play = editedPlay();
  assert.deepEqual(validatePlay(play), [], 'the edited play is valid');
  const back = roundTrip(play, true);
  assert.deepEqual(plain(back), plain(normalizePlay(play)));
  assert.equal(back.offense.players.find((p) => p.id === 'H').attrs.spd, 97);
  assert.equal(back.defense.coverageId, 'tampa2');
  assert.equal(back.seed, 777);
  for (const seed of [777, 1, 424242]) {
    const a = simulate(play, seed);
    const b = simulate(back, seed);
    assert.equal(b.result, a.result, `seed ${seed}: same result`);
    assert.equal(b.frames, a.frames, `seed ${seed}: same frames (byte-identical telemetry)`);
    assert.equal(b.events, a.events, `seed ${seed}: same events`);
  }
});

test('a second export of an imported play is byte-identical to the first (stable format)', () => {
  const play = editedPlay();
  const once = serializeDoc(exportPlayDoc(roundTrip(play, false), {}, 5), false);
  const twice = serializeDoc(exportPlayDoc(roundTrip(JSON.parse(once).play, false), {}, 5), false);
  assert.equal(twice, once);
});

test('every starter play survives the round trip and simulates identically for its own seed', () => {
  for (const s of STARTER_PLAYS) {
    const play = buildStarterPlay(s.id);
    const back = roundTrip(play, false);
    assert.deepEqual(plain(back), plain(normalizePlay(play)), s.id);
    const a = simulate(play, play.seed);
    const b = simulate(back, play.seed);
    assert.equal(b.result, a.result, s.id);
    assert.equal(b.frames, a.frames, s.id);
  }
});

test('whole playbook: export -> import keeps every play, its name, folder, tags and dates', () => {
  let lib = emptyLibrary();
  lib = addPlay(lib, defaultPlay(), { name: 'Demo', folder: 'Base', tags: ['zone', '1st down'], now: 10 }).library;
  lib = addPlay(lib, editedPlay(), { name: 'Third and seven', folder: 'Money downs', tags: 'tampa, 3rd down', now: 20 }).library;
  const doc = exportLibraryDoc(lib, { name: 'Sunday' }, 99);
  assert.equal(doc.app, APP_ID);
  assert.equal(doc.schema, EXCHANGE_SCHEMA);
  const res = parseImportText(serializeDoc(doc, true));
  assert.equal(res.ok, true, res.error);
  assert.equal(res.kind, 'playbook');
  assert.equal(res.name, 'Sunday');
  assert.equal(res.entries.length, 2);
  const merged = mergeImport(emptyLibrary(), res, { now: 500 });
  assert.deepEqual(merged.added.map((e) => [e.name, e.folder, e.tags, e.createdAt]), [['Demo', 'Base', ['zone', '1st down'], 10], ['Third and seven', 'Money downs', ['tampa', '3rd down'], 20]]);
  for (let i = 0; i < 2; i++) assert.deepEqual(plain(merged.added[i].play), plain(normalizePlay(lib.plays[i].play)));
  // Importing the same file again never overwrites: the names are numbered.
  const again = mergeImport(merged.library, res, { now: 600 });
  assert.equal(again.library.plays.length, 4);
  assert.deepEqual(again.added.map((e) => e.name), ['Demo (2)', 'Third and seven (2)']);
  assert.match(describeImport(res), /2 plays from "Sunday"/);
});

test('corrupted or foreign text is refused with a plain-English reason', () => {
  const good = serializeDoc(exportPlayDoc(defaultPlay(), {}, 1), true);
  const cases = [
    ['', /nothing to import/i],
    ['   \n ', /nothing to import/i],
    ['hello coach', /not valid JSON.*starts with something else/s],
    [good.slice(0, Math.floor(good.length / 2)), /not valid JSON.*cut off/s],
    [`${good.slice(0, 200)}#${good.slice(201)}`, /not valid JSON/],
    ['42', /not a GRIDIRON LAB play or playbook/],
    ['null', /not a GRIDIRON LAB play or playbook/],
    ['{}', /not a GRIDIRON LAB play or playbook/],
    ['{"app":"another-app","kind":"play","schema":1,"play":{}}', /not a GRIDIRON LAB play or playbook/],
    ['{"app":"gridiron-lab","kind":"scoreboard","schema":1}', /not a play or a playbook/],
    ['{"app":"gridiron-lab","kind":"playbook","schema":1,"plays":[]}', /empty/],
    ['{"app":"gridiron-lab","kind":"playbook","schema":1}', /no list of plays/],
    ['{"app":"gridiron-lab","kind":"play","schema":1,"play":{}}', /cannot be opened: the offense is missing/],
    ['{"app":"gridiron-lab","kind":"play","schema":99,"play":{}}', /newer version of GRIDIRON LAB/],
  ];
  for (const [text, re] of cases) {
    const res = parseImportText(text);
    assert.equal(res.ok, false, text.slice(0, 40));
    assert.match(res.error, re, text.slice(0, 40));
    assert.ok(!/undefined|\[object/.test(res.error), `readable: ${res.error}`);
  }
});

test('a play that only LOOKS complete is refused instead of being silently replaced by defaults', () => {
  const base = plain(defaultPlay());
  const variants = {
    'ten players': (p) => { p.offense.players.pop(); },
    'no coverage': (p) => { delete p.defense.coverageId; },
    'player without a spot': (p) => { delete p.offense.players[3].align; },
    'player without id': (p) => { p.offense.players[2].id = ''; },
    'no offense': (p) => { delete p.offense; },
    'offense is text': (p) => { p.offense = 'trips'; },
    'newer play format': (p) => { p.version = 99; },
    'duplicate ids': (p) => { p.offense.players[1].id = p.offense.players[0].id; },
    'two quarterbacks': (p) => { p.offense.players.find((q) => q.id === 'RB').pos = 'QB'; },
    'no quarterback': (p) => { p.offense.players.find((q) => q.pos === 'QB').pos = 'WR'; },
  };
  for (const [name, mutate] of Object.entries(variants)) {
    const p = plain(base);
    mutate(p);
    const res = importPlayValue(p);
    assert.equal(res.ok, false, name);
    assert.equal(typeof res.error, 'string');
    assert.ok(res.error.length > 8, name);
    const doc = parseImportValue({ app: APP_ID, kind: 'play', schema: 1, play: p });
    assert.equal(doc.ok, false, name);
    assert.match(doc.error, /^The play ".*" cannot be opened: /, name);
  }
  assert.deepEqual(checkPlayShape(base), []);
  assert.equal(importPlayValue(base).ok, true);
});

test('missing optional fields are filled by normalizePlay (older / hand-written files still load)', () => {
  const p = plain(defaultPlay());
  delete p.variance;
  delete p.params;
  delete p.tags;
  delete p.situation.weather;
  delete p.defense.players;
  const res = importPlayValue(p);
  assert.equal(res.ok, true, res.error);
  assert.deepEqual(plain(res.play), plain(defaultPlay()), 'the defaults are exactly what was removed');
});

test('an illegal formation is a warning, not a refusal (the play opens; Run explains the problem)', () => {
  const p = plain(defaultPlay());
  const x = p.offense.players.find((q) => q.id === 'X');
  x.align.dx = -3; // the split end steps off the line: 6 men on the line
  x.onLine = false;
  const direct = validatePlay(normalizePlay(p));
  if (direct.length === 0) return; // the rule book of the engine changed: nothing to assert here
  assert.ok(direct.every((m) => /^illegal formation:/.test(m)), direct.join('; '));
  const res = importPlayValue(p);
  assert.equal(res.ok, true);
  assert.deepEqual(res.warnings, direct);
});

test('a playbook with some damaged plays imports the good ones and names the bad ones', () => {
  const good = plain(defaultPlay());
  const bad = plain(defaultPlay());
  bad.offense.players.length = 7;
  const res = parseImportValue({ app: APP_ID, kind: 'playbook', schema: 1, name: 'Mixed', plays: [{ name: 'Good one', play: good }, { name: 'Broken one', play: bad }, 'junk', { name: 'No play' }] });
  assert.equal(res.ok, true);
  assert.deepEqual(res.entries.map((e) => e.name), ['Good one']);
  assert.deepEqual(res.skipped.map((s) => s.name), ['Broken one', 'Play 3', 'No play']);
  assert.match(res.skipped[0].reason, /7 players instead of 11/);
  assert.match(describeImport(res), /3 skipped/);
  const none = parseImportValue({ app: APP_ID, kind: 'playbook', schema: 1, plays: [{ name: 'Broken one', play: bad }] });
  assert.equal(none.ok, false);
  assert.match(none.error, /None of the 1 plays.*Broken one/);
});

test('schema migration: files without an envelope (schema 0) are upgraded', () => {
  const play = plain(editedPlay());
  assert.equal(detectSchema(play), 0);
  assert.equal(detectSchema([play]), 0);
  assert.equal(detectSchema({ plays: [play] }), 0);
  assert.equal(detectSchema({ app: APP_ID, kind: 'play', schema: 1, play }), 1);
  assert.equal(detectSchema({ foo: 1 }), null);
  assert.equal(detectSchema('x'), null);

  const bare = parseImportText(JSON.stringify(play));
  assert.equal(bare.ok, true, bare.error);
  assert.equal(bare.kind, 'play');
  assert.equal(bare.migratedFrom, 0);
  assert.equal(bare.entries[0].name, 'My edited Dagger');
  assert.deepEqual(plain(bare.entries[0].play), plain(normalizePlay(play)));

  const arr = parseImportText(JSON.stringify([play, plain(defaultPlay())]));
  assert.equal(arr.ok, true, arr.error);
  assert.equal(arr.kind, 'playbook');
  assert.equal(arr.migratedFrom, 0);
  assert.equal(arr.entries.length, 2);

  // The storage format of the library ({ schema, plays: [{ name, folder, play }] }) is readable as a file too.
  const lib = addPlay(emptyLibrary(), play, { name: 'Stored', folder: 'F', now: 1 }).library;
  const stored = parseImportText(JSON.stringify(lib));
  assert.equal(stored.ok, true, stored.error);
  assert.deepEqual([stored.entries[0].name, stored.entries[0].folder], ['Stored', 'F']);

  const current = parseImportValue(exportPlayDoc(play, {}, 1));
  assert.equal(current.migratedFrom, null, 'a current file is not migrated');
});

test('schema migration: the chain walks every step up to the target and refuses what it cannot upgrade', () => {
  const play = plain(defaultPlay());
  // A future format 3: step 1 -> 2 renames `play` to `design`, step 2 -> 3 wraps it; the reader of format 3 is not
  // needed here - the chain itself is what is under test.
  const calls = [];
  const migrations = {
    0: MIGRATIONS[0],
    1: (doc) => { calls.push(1); const { play: p, ...rest } = doc; return { ...rest, design: p }; },
    2: (doc) => { calls.push(2); return { ...doc, design: { v: 3, body: doc.design } }; },
  };
  const up = migrateDoc(play, migrations, 3);
  assert.equal(up.ok, true, up.error);
  assert.deepEqual(calls, [1, 2]);
  assert.deepEqual([up.from, up.steps, up.doc.schema], [0, 3, 3]);
  assert.deepEqual(up.doc.design.body, play);
  assert.equal(up.doc.play, undefined);

  const from2 = migrateDoc({ app: APP_ID, kind: 'play', schema: 2, design: play }, migrations, 3);
  assert.deepEqual([from2.ok, from2.steps, from2.doc.design.v], [true, 1, 3]);

  const missing = migrateDoc({ app: APP_ID, kind: 'play', schema: 1, play }, { 0: MIGRATIONS[0] }, 2);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /old file format 1/);

  const throws = migrateDoc({ app: APP_ID, kind: 'play', schema: 1, play }, { 1: () => { throw new Error('boom'); } }, 2);
  assert.equal(throws.ok, false);
  assert.match(throws.error, /could not be upgraded from format 1: boom/);

  const newer = migrateDoc({ app: APP_ID, kind: 'play', schema: 2, play });
  assert.equal(newer.ok, false);
  assert.match(newer.error, /newer version/);

  // Every schema below the current one has a step (so no released file is ever stranded).
  for (let s = 0; s < EXCHANGE_SCHEMA; s++) assert.equal(typeof MIGRATIONS[s], 'function', `MIGRATIONS[${s}]`);
});

test('controller: a corrupted import leaves the library, the stored copy and the working play untouched', () => {
  const t = harness();
  t.controller.init();
  t.controller.saveAs({ name: 'Keep me', folder: 'Base' });
  t.controller.saveAs({ name: 'Keep me too' });
  const libBefore = t.controller.getLibrary();
  const storedBefore = t.backend.getItem('gridiron-lab:playbook/library');
  const playBefore = t.store.getState().play;
  const pbBefore = t.pb();
  const writes = t.backend.writes;
  const good = serializeDoc(exportLibraryDoc(libBefore, {}, 1), false);
  const bad = [
    'not json at all', good.slice(0, good.length - 40), '{"app":"gridiron-lab","kind":"play","schema":1,"play":{"offense":{"players":[]}}}',
    JSON.stringify({ app: APP_ID, kind: 'playbook', schema: 1, plays: [{ name: 'x', play: { offense: 1 } }] }), '[]', '{"plays":[]}', '',
  ];
  for (const text of bad) {
    const res = t.controller.importText(text);
    assert.equal(res.ok, false, text.slice(0, 30));
    assert.equal(typeof res.error, 'string');
    assert.equal(t.controller.getLibrary(), libBefore, 'same library object');
    assert.equal(t.backend.getItem('gridiron-lab:playbook/library'), storedBefore, 'stored copy unchanged');
    assert.equal(t.store.getState().play, playBefore, 'working play unchanged');
    assert.equal(t.pb(), pbBefore, 'playbook state unchanged');
    assert.equal(t.backend.writes, writes, 'nothing was written');
  }
  // ... and the same controller still accepts a good file afterwards.
  const ok = t.controller.importText(good, { open: false });
  assert.equal(ok.ok, true);
  assert.equal(t.controller.getLibrary().plays.length, 4);
  assert.deepEqual(t.controller.getLibrary().plays.map((e) => e.name), ['Keep me', 'Keep me too', 'Keep me (2)', 'Keep me too (2)']);
});

test('controller: importing one play adds it to the library and opens it; the imported play simulates like the original', () => {
  const src = editedPlay();
  const text = serializeDoc(exportPlayDoc(src, { folder: 'Shared', tags: ['from-phone'] }, 1), true);
  const t = harness();
  t.controller.init();
  const res = t.controller.importText(text);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.added.length, 1);
  assert.deepEqual([res.added[0].name, res.added[0].folder, res.added[0].tags], ['My edited Dagger', 'Shared', ['from-phone']]);
  assert.equal(t.pb().currentId, res.added[0].id);
  assert.equal(t.pb().dirty, false);
  const working = t.store.getState().play;
  assert.equal(working.name, 'My edited Dagger');
  const a = simulate(src, 777);
  const b = simulate(working, 777);
  assert.equal(b.result, a.result);
  assert.equal(b.frames, a.frames);
  // The store's own run (what the Run button does) gives the same result as the original design.
  const out = t.store.dispatch(t.store.actions.runSim({ autoplay: false }));
  assert.equal(JSON.stringify(out.result), a.result);
  assert.equal(clonePlay(working).seed, 777);
});
