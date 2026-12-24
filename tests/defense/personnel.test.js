import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PACKAGES, PACKAGE_BY_ID, getPackage, buildRoster, syncRoster, rosterMatches, makeCustomPackage, unitOf, countUnits,
  defaultFrontFor, DEF_UNIT_BY_POS,
} from '../../src/defense/personnel.js';
import { ATTR_KEYS, getArchetype } from '../../src/core/attributes.js';
import { FRONT_BY_ID } from '../../src/defense/fronts.js';

const EXPECT = { 43: [4, 3, 4], 34: [3, 4, 4], nickel: [4, 2, 5], big_nickel: [4, 2, 5], dime: [4, 1, 6], dollar: [3, 2, 6], quarter: [3, 1, 7] };

test('all seven named packages exist with the documented DL-LB-DB counts', () => {
  assert.deepEqual(PACKAGES.map((p) => p.id), ['43', '34', 'nickel', 'big_nickel', 'dime', 'dollar', 'quarter']);
  for (const id of Object.keys(EXPECT)) {
    const p = PACKAGE_BY_ID[id];
    assert.deepEqual([p.dl, p.lb, p.db], EXPECT[id], id);
    assert.equal(p.slots.length, 11);
    assert.ok(p.doc.length > 20);
    assert.ok(FRONT_BY_ID[p.defaultFront], 'default front exists for ' + id);
    assert.equal(defaultFrontFor(id), p.defaultFront);
  }
});

test('big nickel carries three safeties; nickel a slot corner', () => {
  assert.equal(PACKAGE_BY_ID.big_nickel.slots.filter((s) => s.pos === 'S').length, 3);
  assert.equal(PACKAGE_BY_ID.nickel.slots.filter((s) => s.pos === 'S').length, 2);
  assert.equal(PACKAGE_BY_ID.nickel.slots.filter((s) => s.pos === 'NB').length, 1);
  assert.equal(PACKAGE_BY_ID.quarter.slots.filter((s) => unitOf(s) === 'DB').length, 7);
});

test('rosters: 11 unique contract-shaped players with real archetypes, all attrs, names and unique numbers', () => {
  for (const pk of PACKAGES) {
    const r = buildRoster(pk.id);
    assert.equal(r.length, 11);
    assert.equal(new Set(r.map((p) => p.id)).size, 11, 'unique ids ' + pk.id);
    assert.equal(new Set(r.map((p) => p.num)).size, 11, 'unique numbers ' + pk.id);
    assert.equal(new Set(r.map((p) => p.name)).size, 11, 'unique names ' + pk.id);
    for (const p of r) {
      assert.ok(DEF_UNIT_BY_POS[p.pos], p.id + ' pos');
      assert.ok(getArchetype(p.archetype), p.id + ' archetype ' + p.archetype);
      for (const k of ATTR_KEYS) assert.ok(Number.isFinite(p.attrs[k]), p.id + ' attr ' + k);
      assert.ok(p.body.heightIn > 60 && p.body.weightLb > 150 && p.body.armIn > 25);
      assert.ok(typeof p.name === 'string' && p.name.includes(' '));
      assert.ok(typeof p.label === 'string' && p.label.length > 0);
      assert.ok(Number.isInteger(p.num) && p.num > 0 && p.num < 100);
      assert.deepEqual(p.align, { dx: 0, dy: 0 });
      assert.equal(p.assignment, null);
    }
    assert.deepEqual(countUnits(r), { dl: pk.dl, lb: pk.lb, db: pk.db });
  }
});

test('roster generation is deterministic and returns fresh objects', () => {
  const a = buildRoster('nickel');
  const b = buildRoster('nickel');
  assert.deepEqual(a, b);
  a[0].attrs.spd = 1;
  assert.notEqual(b[0].attrs.spd, 1);
});

test('contract ids are used', () => {
  const ids = (k) => buildRoster(k).map((p) => p.id);
  assert.deepEqual(ids('43'), ['LE', 'DT1', 'DT2', 'RE', 'SAM', 'MIKE', 'WILL', 'CB1', 'CB2', 'FS', 'SS']);
  assert.deepEqual(ids('nickel'), ['LE', 'DT1', 'DT2', 'RE', 'MIKE', 'WILL', 'NB', 'CB1', 'CB2', 'FS', 'SS']);
  assert.ok(ids('dime').includes('DB5'));
  assert.ok(ids('quarter').includes('DB6'));
});

test('aliases and fallbacks', () => {
  assert.equal(getPackage('4-3').id, '43');
  assert.equal(getPackage('3-4').id, '34');
  assert.equal(getPackage('Big Nickel').id, 'big_nickel');
  assert.equal(getPackage('NICKEL').id, 'nickel');
  assert.equal(getPackage('nonsense').id, 'nickel');
  assert.equal(getPackage(undefined).id, 'nickel');
});

test('roster overrides', () => {
  const r = buildRoster('nickel', { overrides: { NB: { archetype: 's_hybrid', name: 'Test Guy', num: 7, attrs: { spd: 99 } } } });
  const nb = r.find((p) => p.id === 'NB');
  assert.equal(nb.archetype, 's_hybrid');
  assert.equal(nb.name, 'Test Guy');
  assert.equal(nb.num, 7);
  assert.equal(nb.attrs.spd, 99);
});

test('custom package by counts', () => {
  const p = makeCustomPackage({ dl: 5, lb: 2, db: 4, label: 'Goal line' });
  assert.deepEqual([p.dl, p.lb, p.db], [5, 2, 4]);
  assert.equal(p.custom, true);
  assert.equal(p.defaultFront, 'bear');
  const r = buildRoster(p);
  assert.equal(r.length, 11);
  assert.equal(new Set(r.map((x) => x.id)).size, 11);
  assert.equal(new Set(r.map((x) => x.num)).size, 11);
  const light = buildRoster({ dl: 2, lb: 3, db: 6 });
  assert.deepEqual(countUnits(light), { dl: 2, lb: 3, db: 6 });
  const heavyDb = buildRoster({ dl: 2, lb: 0, db: 9 });
  assert.deepEqual(countUnits(heavyDb), { dl: 2, lb: 0, db: 9 });
  assert.equal(new Set(heavyDb.map((x) => x.name)).size, 11);
  assert.throws(() => makeCustomPackage({ dl: 5, lb: 5, db: 5 }));
  assert.throws(() => makeCustomPackage({ dl: 6, lb: 4, db: 1 }));
});

test('custom package by slots', () => {
  const slots = ['LE', 'DT1', 'RE', 'MIKE', 'WILL', 'NB', 'CB1', 'CB2', 'FS', 'SS'].map((id) => ({ id }));
  slots.push({ id: 'ROVER', pos: 'S', name: 'Rover Man', num: 9 });
  const p = makeCustomPackage({ id: 'rover', slots });
  assert.deepEqual([p.dl, p.lb, p.db], [3, 2, 6]);
  const r = buildRoster(p);
  const rover = r.find((x) => x.id === 'ROVER');
  assert.equal(rover.pos, 'S');
  assert.equal(rover.name, 'Rover Man');
  assert.ok(getArchetype(rover.archetype));
  assert.equal(getPackage(p), p);
  assert.throws(() => makeCustomPackage({ slots: slots.slice(0, 10) }));
  assert.throws(() => makeCustomPackage({ slots: slots.slice(0, 10).concat([{ id: 'LE' }]) }));
  assert.throws(() => makeCustomPackage({ slots: slots.slice(0, 10).concat([{ id: 'Q', pos: 'XX' }]) }));
});

test('syncRoster keeps edited players whose id survives a package change', () => {
  const r = buildRoster('nickel');
  r.find((p) => p.id === 'CB1').attrs.spd = 77;
  assert.ok(rosterMatches(r, 'nickel'));
  assert.ok(!rosterMatches(r, 'dime'));
  const d = syncRoster(r, 'dime');
  assert.ok(rosterMatches(d, 'dime'));
  assert.equal(d.find((p) => p.id === 'CB1').attrs.spd, 77);
  assert.ok(d.find((p) => p.id === 'DB5'));
  assert.ok(!d.find((p) => p.id === 'WILL'));
  assert.equal(new Set(d.map((p) => p.num)).size, 11);
  assert.equal(syncRoster(null, '43').length, 11);
});
