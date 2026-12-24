import test from 'node:test';
import assert from 'node:assert/strict';
import { PERSONNEL, PERSONNEL_IDS, parsePersonnel, skillIds, personnelSlots, defaultRoster, makeOffPlayer, playerType, getPersonnel, isPersonnel } from '../../src/offense/personnel.js';
import { ATTR_KEYS, getArchetype } from '../../src/core/attributes.js';

test('nine standard groupings with RB/TE/WR counts from the code', () => {
  assert.deepEqual(PERSONNEL_IDS, ['00', '01', '10', '11', '12', '13', '20', '21', '22']);
  for (const id of PERSONNEL_IDS) {
    const p = PERSONNEL[id];
    assert.equal(p.rb, Number(id[0]));
    assert.equal(p.te, Number(id[1]));
    assert.equal(p.wr, 5 - p.rb - p.te);
    assert.equal(p.skill.length, 5);
    const slots = personnelSlots(id);
    assert.equal(slots.length, 11);
    assert.equal(slots.filter((s) => s.pos === 'WR').length, p.wr);
    assert.equal(slots.filter((s) => s.pos === 'TE').length, p.te);
    assert.equal(slots.filter((s) => s.pos === 'RB' || s.pos === 'FB').length, p.rb);
    assert.equal(slots.filter((s) => s.pos === 'OL').length, 5);
    assert.equal(slots.filter((s) => s.pos === 'QB').length, 1);
  }
  assert.deepEqual(PERSONNEL['11'].skill, ['X', 'Z', 'H', 'Y', 'RB']);
  assert.deepEqual(PERSONNEL['21'].skill, ['X', 'Z', 'Y', 'RB', 'FB']);
  assert.deepEqual(PERSONNEL['20'].skill, ['X', 'Z', 'H', 'RB', 'HB']);
  assert.deepEqual(PERSONNEL['13'].skill, ['X', 'Y', 'U', 'V', 'RB']);
  assert.deepEqual(PERSONNEL['00'].skill, ['X', 'Z', 'H', 'F', 'W']);
});

test('parsePersonnel rejects impossible codes', () => {
  assert.equal(parsePersonnel('33'), null);
  assert.equal(parsePersonnel('abc'), null);
  assert.equal(parsePersonnel('1'), null);
  assert.equal(isPersonnel('11'), true);
  assert.equal(isPersonnel('45'), null === parsePersonnel('45') ? false : true);
  assert.deepEqual(skillIds('02'), ['X', 'Z', 'H', 'Y', 'U']);
  assert.equal(getPersonnel('02').wr, 3);
  assert.equal(getPersonnel('99'), null);
});

test('default roster: unique ids, numbers and names; complete attrs/body; legal jersey ranges; deterministic', () => {
  for (const id of PERSONNEL_IDS) {
    const r = defaultRoster(id);
    assert.equal(r.length, 11);
    assert.equal(new Set(r.map((p) => p.id)).size, 11);
    assert.equal(new Set(r.map((p) => p.num)).size, 11);
    assert.equal(new Set(r.map((p) => p.name)).size, 11);
    for (const p of r) {
      assert.ok(getArchetype(p.archetype), `${p.id} archetype ${p.archetype}`);
      assert.equal(getArchetype(p.archetype).pos, p.pos);
      for (const k of ATTR_KEYS) assert.equal(typeof p.attrs[k], 'number');
      assert.ok(p.body.heightIn > 0 && p.body.weightLb > 0 && p.body.armIn > 0);
      const ineligibleNum = p.num >= 50 && p.num <= 79;
      assert.equal(ineligibleNum, p.pos === 'OL', `${p.id} #${p.num}`);
      assert.ok(p.name.split(' ').length >= 2);
      assert.equal(p.label, p.id);
      assert.equal(p.route, null);
      assert.equal(p.motion, null);
    }
    assert.equal(r[0].id, 'QB');
    assert.equal(r[0].role, 'qb');
    assert.deepEqual(r.slice(1, 6).map((p) => p.id), ['LT', 'LG', 'C', 'RG', 'RT']);
    assert.deepEqual(JSON.stringify(defaultRoster(id)), JSON.stringify(r));
  }
  assert.throws(() => defaultRoster('77'));
});

test('makeOffPlayer overrides and playerType', () => {
  const p = makeOffPlayer('X', { num: 1, name: 'Test Guy', attrs: { spd: 99 }, body: { weightLb: 200 }, archetype: 'wr_slot' });
  assert.equal(p.num, 1);
  assert.equal(p.attrs.spd, 99);
  assert.equal(p.body.weightLb, 200);
  assert.equal(p.archetype, 'wr_slot');
  assert.equal(playerType('HB'), 'RB');
  assert.equal(playerType('FB'), 'FB');
  assert.equal(playerType({ id: 'Q9', pos: 'TE' }), 'TE');
  assert.equal(makeOffPlayer('LT').block.rule, 'auto');
  assert.equal(makeOffPlayer('ZZ').pos, 'WR');
  const fresh = defaultRoster('11', { overrides: { QB: { archetype: 'qb_scrambler' } } });
  assert.equal(fresh[0].archetype, 'qb_scrambler');
});
