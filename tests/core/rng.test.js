import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRng, rngNext, rngRange, rngGauss, rngInt, hashSeed, forkRng } from '../../src/core/rng.js';

test('golden sequence for a fixed seed never changes', () => {
  const rng = makeRng(12345);
  const got = [];
  for (let i = 0; i < 5; i++) got.push(rngNext(rng));
  assert.deepEqual(got, [0.9797282677609473, 0.3067522644996643, 0.484205421525985, 0.817934412509203, 0.5094283693470061]);
  assert.equal(rng.s, 567906818);
  const g = makeRng(1);
  assert.equal(rngGauss(g), 1.4043387784152637);
  assert.equal(g.s, 3663131627);
  assert.equal(hashSeed('play', 7), 3408028092);
  assert.equal(forkRng(makeRng(5), 'x').s, 846626240);
});

test('state is a plain {s: uint32} object', () => {
  const rng = makeRng(-1);
  assert.deepEqual(Object.keys(rng), ['s']);
  assert.equal(rng.s, 4294967295);
  for (let i = 0; i < 1000; i++) {
    rngNext(rng);
    assert.ok(Number.isInteger(rng.s) && rng.s >= 0 && rng.s <= 4294967295);
  }
  assert.equal(makeRng(2 ** 32 + 7).s, 7);
  assert.equal(makeRng('abc').s, hashSeed('abc'));
  assert.equal(makeRng(1.5).s, hashSeed(1.5));
  assert.equal(makeRng().s, makeRng(undefined).s);
});

test('same seed -> same stream, different seeds -> different streams', () => {
  const a = makeRng(99);
  const b = makeRng(99);
  const c = makeRng(100);
  let diff = 0;
  for (let i = 0; i < 200; i++) {
    const x = rngNext(a);
    assert.equal(x, rngNext(b));
    if (x !== rngNext(c)) diff++;
  }
  assert.ok(diff > 195);
});

test('JSON round-trip of the state resumes the identical stream', () => {
  const rng = makeRng(424242);
  for (let i = 0; i < 37; i++) rngNext(rng);
  rngGauss(rng);
  const copy = JSON.parse(JSON.stringify(rng));
  const child1 = forkRng(rng, 'k');
  const child2 = forkRng(copy, 'k');
  assert.deepEqual(child1, child2);
  for (let i = 0; i < 500; i++) {
    assert.equal(rngNext(rng), rngNext(copy));
    assert.equal(rngGauss(rng), rngGauss(copy));
    assert.equal(rngInt(rng, 11), rngInt(copy, 11));
  }
});

test('uniform distribution sanity', () => {
  const rng = makeRng(2024);
  const N = 200000;
  const bins = new Array(10).fill(0);
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < N; i++) {
    const u = rngNext(rng);
    assert.ok(u >= 0 && u < 1);
    sum += u;
    sq += u * u;
    bins[Math.floor(u * 10)]++;
  }
  const mean = sum / N;
  assert.ok(Math.abs(mean - 0.5) < 0.005, 'mean ' + mean);
  assert.ok(Math.abs(sq / N - mean * mean - 1 / 12) < 0.003);
  for (const b of bins) assert.ok(Math.abs(b / N - 0.1) < 0.005, 'bin ' + b);
});

test('rngRange and rngInt stay in range and cover it', () => {
  const rng = makeRng(7);
  const seen = new Array(6).fill(0);
  for (let i = 0; i < 20000; i++) {
    const r = rngRange(rng, -3, 5);
    assert.ok(r >= -3 && r < 5);
    const k = rngInt(rng, 6);
    assert.ok(Number.isInteger(k) && k >= 0 && k < 6);
    seen[k]++;
  }
  for (const c of seen) assert.ok(c > 3000 && c < 3700);
  const before = makeRng(3);
  const after = makeRng(3);
  assert.equal(rngInt(after, 0), 0);
  assert.equal(rngInt(after, 1), 0);
  rngNext(before);
  rngNext(before);
  assert.equal(before.s, after.s, 'rngInt always consumes one draw');
});

test('rngGauss is standard normal and consumes exactly 2 draws', () => {
  const a = makeRng(555);
  const b = makeRng(555);
  for (let i = 0; i < 50; i++) {
    rngGauss(a);
    rngNext(b);
    rngNext(b);
    assert.equal(a.s, b.s);
  }
  const rng = makeRng(31337);
  const N = 200000;
  let sum = 0;
  let sq = 0;
  let within1 = 0;
  let beyond3 = 0;
  for (let i = 0; i < N; i++) {
    const g = rngGauss(rng);
    assert.ok(Number.isFinite(g));
    sum += g;
    sq += g * g;
    if (Math.abs(g) < 1) within1++;
    if (Math.abs(g) > 3) beyond3++;
  }
  const mean = sum / N;
  const variance = sq / N - mean * mean;
  assert.ok(Math.abs(mean) < 0.01, 'mean ' + mean);
  assert.ok(Math.abs(variance - 1) < 0.02, 'var ' + variance);
  assert.ok(Math.abs(within1 / N - 0.6827) < 0.01);
  assert.ok(Math.abs(beyond3 / N - 0.0027) < 0.001);
});

test('hashSeed is deterministic, order- and boundary-sensitive', () => {
  assert.equal(hashSeed('a', 1, 'b'), hashSeed('a', 1, 'b'));
  assert.notEqual(hashSeed('a', 'bc'), hashSeed('ab', 'c'));
  assert.notEqual(hashSeed('a', 'b'), hashSeed('b', 'a'));
  assert.notEqual(hashSeed(1), hashSeed('1'));
  assert.notEqual(hashSeed(), hashSeed(''));
  const seen = new Set();
  for (let i = 0; i < 20000; i++) {
    const h = hashSeed('batch', 12345, i);
    assert.ok(Number.isInteger(h) && h >= 0 && h <= 4294967295);
    seen.add(h);
  }
  assert.ok(seen.size >= 19999, 'no meaningful collisions over sequential play indices');
  // sequential per-play seeds give uncorrelated first draws
  let sum = 0;
  for (let i = 0; i < 20000; i++) sum += rngNext(makeRng(hashSeed('batch', 1, i)));
  assert.ok(Math.abs(sum / 20000 - 0.5) < 0.01);
});

test('forkRng: parent advances exactly once; children are independent', () => {
  const parent = makeRng(808);
  const twin = makeRng(808);
  const child = forkRng(parent, 'qb');
  rngNext(twin);
  assert.equal(parent.s, twin.s, 'fork costs the parent exactly one draw');
  assert.notEqual(child.s, parent.s);
  assert.deepEqual(Object.keys(child), ['s']);

  // drawing from the child does not disturb the parent
  const snapshot = parent.s;
  for (let i = 0; i < 100; i++) rngNext(child);
  assert.equal(parent.s, snapshot);

  // different labels from the same parent state -> different streams
  const p1 = makeRng(808);
  const p2 = makeRng(808);
  const ca = forkRng(p1, 'a');
  const cb = forkRng(p2, 'b');
  assert.notEqual(ca.s, cb.s);

  // same label, consecutive forks -> different streams
  const p3 = makeRng(808);
  assert.notEqual(forkRng(p3, 'a').s, forkRng(p3, 'a').s);

  // child and parent streams are uncorrelated
  const P = makeRng(99);
  const C = forkRng(P, 'child');
  const N = 50000;
  let sx = 0, sy = 0, sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < N; i++) {
    const x = rngNext(P);
    const y = rngNext(C);
    sx += x; sy += y; sxy += x * y; sxx += x * x; syy += y * y;
  }
  const cov = sxy / N - (sx / N) * (sy / N);
  const corr = cov / Math.sqrt((sxx / N - (sx / N) ** 2) * (syy / N - (sy / N) ** 2));
  assert.ok(Math.abs(corr) < 0.02, 'corr ' + corr);
});
