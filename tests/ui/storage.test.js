// src/ui/storage.js: JSON storage with the in-memory fallback (file helpers need a browser; see the smoke run).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStorage, safeFileName, STORAGE_NAMESPACE, storageGet, storageSet, storageRemove, storageKeys, storageInfo, downloadFile } from '../../src/ui/storage.js';

function fakeBackend({ quota = Infinity, broken = false } = {}) {
  const map = new Map();
  return {
    map,
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => { if (broken) throw new Error('SecurityError'); return map.has(k) ? map.get(k) : null; },
    setItem: (k, v) => {
      if (broken) { const e = new Error('denied'); e.name = 'SecurityError'; throw e; }
      let size = 0;
      for (const [kk, vv] of map) if (kk !== k) size += vv.length;
      if (size + v.length > quota) { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; }
      map.set(k, String(v));
    },
    removeItem: (k) => { if (broken) throw new Error('SecurityError'); map.delete(k); },
  };
}

test('round trip through a working backend, namespaced keys', () => {
  const be = fakeBackend();
  const s = createStorage(be);
  assert.deepEqual(s.info(), { available: true, persistent: true, reason: '' });
  assert.deepEqual(s.set('playbook/plays', [{ name: 'Dagger', seed: 7 }]), { ok: true, persisted: true, error: null });
  assert.ok(be.map.has(`${STORAGE_NAMESPACE}playbook/plays`));
  assert.deepEqual(s.get('playbook/plays', null), [{ name: 'Dagger', seed: 7 }]);
  assert.equal(s.get('missing', 'fallback'), 'fallback');
  s.set('lab/params', { a: 1 });
  be.map.set('someone-else', '1');
  assert.deepEqual(s.keys(), ['lab/params', 'playbook/plays']);
  assert.deepEqual(s.keys('playbook/'), ['playbook/plays']);
  assert.deepEqual(s.remove('playbook/plays'), { ok: true, persisted: true });
  assert.equal(s.get('playbook/plays', null), null);
  assert.ok(be.map.has('someone-else'), 'foreign keys are never touched');
});

test('corrupt and unserialisable values', () => {
  const be = fakeBackend();
  const s = createStorage(be);
  be.map.set(`${STORAGE_NAMESPACE}bad`, '{not json');
  assert.equal(s.get('bad', 42), 42);
  const loop = {};
  loop.self = loop;
  const r = s.set('loop', loop);
  assert.equal(r.ok, false);
  assert.equal(r.persisted, false);
  assert.match(r.error, /serialise/);
  assert.equal(s.set('undef', undefined).ok, false);
  assert.equal(s.set('nul', null).ok, true);
  assert.equal(s.get('nul', 'x'), null);
});

test('quota exceeded: the value is kept in memory and reported as not persisted', () => {
  const be = fakeBackend({ quota: 40 });
  const s = createStorage(be);
  assert.equal(s.set('small', 'ok').persisted, true);
  const big = 'x'.repeat(200);
  const r = s.set('big', big);
  assert.equal(r.ok, true);
  assert.equal(r.persisted, false);
  assert.match(r.error, /full/);
  assert.equal(s.get('big', null), big, 'still readable this session');
  assert.ok(!be.map.has(`${STORAGE_NAMESPACE}big`));
  assert.deepEqual(s.keys(), ['big', 'small']);
  // an in-memory value shadows an older persisted one until a write succeeds again
  s.set('small', big);
  assert.equal(s.get('small', null), big);
  assert.equal(s.set('small', 'v2').persisted, true);
  assert.equal(s.get('small', null), 'v2');
  s.remove('big');
  assert.equal(s.get('big', null), null);
});

test('blocked or missing backend: memory-only store that still works', () => {
  for (const s of [createStorage(fakeBackend({ broken: true })), createStorage(null)]) {
    const info = s.info();
    assert.equal(info.available, false);
    assert.equal(info.persistent, false);
    assert.ok(info.reason.length > 0);
    const r = s.set('k', { v: 1 });
    assert.equal(r.ok, true);
    assert.equal(r.persisted, false);
    assert.match(r.error, /session only/);
    assert.deepEqual(s.get('k', null), { v: 1 });
    assert.deepEqual(s.keys(), ['k']);
    s.remove('k');
    assert.equal(s.get('k', 'gone'), 'gone');
  }
});

test('module-level helpers work without a browser (memory fallback) and downloadFile reports it cannot run', () => {
  assert.equal(storageSet('test/x', [1, 2]).ok, true);
  assert.deepEqual(storageGet('test/x', null), [1, 2]);
  assert.ok(storageKeys('test/').includes('test/x'));
  storageRemove('test/x');
  assert.equal(storageGet('test/x', 'none'), 'none');
  assert.equal(typeof storageInfo().available, 'boolean');
  assert.equal(downloadFile('a.json', '{}'), false);
});

test('safeFileName', () => {
  assert.equal(safeFileName('Trips Right: Dagger vs Cover 3.json'), 'Trips-Right-Dagger-vs-Cover-3.json');
  assert.equal(safeFileName('../../etc/passwd'), '....etcpasswd');
  assert.equal(safeFileName('   '), 'gridiron-lab');
  assert.equal(safeFileName('..', 'play'), 'play');
  assert.equal(safeFileName(null), 'gridiron-lab');
  assert.ok(safeFileName('x'.repeat(300)).length <= 80);
});
