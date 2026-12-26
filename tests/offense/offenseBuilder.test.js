import test from 'node:test';
import assert from 'node:assert/strict';
import { FIELD } from '../../src/core/constants.js';
import { ATTR_KEYS, derive } from '../../src/core/attributes.js';
import { buildOffense, defaultOffense, setConcept, checkOffense, receiverNumbering, DEFAULT_OFFENSE } from '../../src/offense/offenseBuilder.js';
import { PERSONNEL_IDS } from '../../src/offense/personnel.js';
import { listFormations } from '../../src/offense/formations.js';
import { CONCEPT_IDS } from '../../src/offense/concepts.js';

test('default offense is the contract-shaped 11 personnel Shotgun Trips Dagger', () => {
  const o = defaultOffense();
  assert.deepEqual(DEFAULT_OFFENSE, { formationId: 'gun_trips_r', personnel: '11', conceptId: 'dagger' });
  assert.deepEqual(Object.keys(o).sort(), ['conceptId', 'formationId', 'personnel', 'players', 'protection', 'qb', 'sandbox']);
  assert.equal(o.personnel, '11');
  assert.equal(o.formationId, 'gun_trips_r');
  assert.equal(o.conceptId, 'dagger');
  assert.equal(o.sandbox, false);
  assert.equal(o.players.length, 11);
  for (const p of o.players) {
    for (const k of ['id', 'pos', 'label', 'num', 'name', 'archetype', 'attrs', 'body', 'align', 'onLine', 'role', 'route', 'block', 'motion']) assert.ok(k in p, `${p.id}.${k}`);
    assert.ok(['route', 'block', 'check_release', 'qb'].includes(p.role));
    assert.ok(['WR', 'TE', 'RB', 'FB', 'QB', 'OL'].includes(p.pos));
    for (const k of ATTR_KEYS) assert.ok(p.attrs[k] >= 0 && p.attrs[k] <= 99);
    const d = derive(p);
    assert.ok(d.maxSpeed > 5 && d.maxSpeed < 12, 'core derive() accepts the player');
    if (p.route) for (const k of ['name', 'points', 'releaseDelay', 'stem', 'afterEnd', 'option']) assert.ok(k in p.route);
  }
  assert.ok(o.protection.scheme && typeof o.protection.notes === 'string');
  assert.deepEqual(o.qb.progression.map((e) => e.targetId), ['Y', 'Z', 'H', 'X', 'RB']);
  assert.equal(o.qb.dropType, 'gun_5');
  // serialisable and deterministic
  const json = JSON.stringify(o);
  assert.deepEqual(JSON.parse(json), o);
  assert.equal(JSON.stringify(defaultOffense()), json);
  assert.equal(checkOffense(o).legal, true);
});

test('buildOffense works for every personnel x formation x concept on any ball spot', () => {
  let n = 0;
  for (const pers of PERSONNEL_IDS) {
    for (const f of listFormations(pers)) {
      for (const c of CONCEPT_IDS) {
        const spot = ['L', 'M', 'R'][n % 3];
        const o = buildOffense({ formationId: f.id, personnel: pers, conceptId: c, ballY: spot });
        assert.equal(o.players.length, 11);
        assert.equal(o.formationId, f.id);
        assert.ok(o.players.filter((p) => p.route).length >= 3);
        const ballY = spot === 'L' ? FIELD.HASH_L : spot === 'R' ? FIELD.HASH_R : FIELD.CENTER_Y;
        assert.equal(checkOffense(o, { ballY }).legal, true, `${pers} ${f.id} ${c} ${spot}`);
        n++;
      }
    }
  }
  assert.ok(n > 2000);
});

test('options: ballY forms, unsupported formation fallback, alignment-only, roster, motion, sandbox', () => {
  const l = buildOffense({ ballY: 'L' });
  const m = buildOffense({ ballY: FIELD.CENTER_Y });
  const n = buildOffense({ ballY: FIELD.HASH_L });
  assert.deepEqual(l, n);
  assert.notDeepEqual(l.players.map((p) => p.align), m.players.map((p) => p.align));
  const fb = buildOffense({ formationId: 'i_form', personnel: '00' });
  assert.notEqual(fb.formationId, 'i_form');
  assert.ok(listFormations('00').some((f) => f.id === fb.formationId));
  assert.throws(() => buildOffense({ formationId: 'gun_2x2', personnel: '55' }));
  const bare = buildOffense({ conceptId: null });
  assert.equal(bare.conceptId, null);
  assert.equal(bare.players.filter((p) => p.route).length, 0);
  assert.deepEqual(bare.qb.progression, []);
  assert.ok(bare.players.every((p) => p.role === 'qb' || p.role === 'block'));
  const custom = defaultOffense().players.map((p) => (p.id === 'Z' ? { ...p, attrs: { ...p.attrs, spd: 99 }, name: 'Flash Gordon' } : p));
  const again = buildOffense({ formationId: 'gun_2x2', conceptId: 'smash', roster: custom });
  assert.equal(again.players.find((p) => p.id === 'Z').attrs.spd, 99);
  assert.equal(again.players.find((p) => p.id === 'Z').name, 'Flash Gordon');
  assert.equal(again.players.find((p) => p.id === 'Z').route.name, 'hitch');
  const mo = buildOffense({ motion: { playerId: 'H', type: 'jet' } });
  assert.equal(mo.players.find((p) => p.id === 'H').motion.type, 'jet');
  assert.equal(checkOffense(mo).legal, true);
  const sb = buildOffense({ sandbox: true });
  sb.players.find((p) => p.id === 'Z').onLine = false;
  const res = checkOffense(sb);
  assert.equal(res.legal, false);
  assert.equal(res.blocked, false);
});

test('setConcept swaps the concept but keeps alignments, attributes and QB tendencies', () => {
  const o = defaultOffense();
  o.qb.aggressiveness = 0.9;
  const s = setConcept(o, 'smash', { ballY: FIELD.CENTER_Y });
  assert.equal(s.conceptId, 'smash');
  assert.equal(s.qb.aggressiveness, 0.9);
  assert.deepEqual(s.players.map((p) => p.align), o.players.map((p) => p.align));
  assert.equal(o.conceptId, 'dagger');
  assert.equal(o.players.find((p) => p.id === 'Z').route.name, 'dig');
  assert.equal(s.players.find((p) => p.id === 'Z').route.name, 'hitch');
});

test('receiverNumbering is exported for concepts and the defense', () => {
  const n = receiverNumbering(defaultOffense().players);
  assert.deepEqual(n.R, ['Z', 'H', 'Y']);
  assert.deepEqual(n.L, ['X']);
  assert.equal(n.strong, 'R');
  assert.deepEqual(n.backs, ['RB']);
  assert.equal(n.byId.Z.number, 1);
});
