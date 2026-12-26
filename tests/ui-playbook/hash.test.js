// Share-by-link: a play packed into the URL fragment and back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultPlay, normalizePlay } from '../../src/offense/playbuilder.js';
import { hashPayload, bytesToBase64Url, base64UrlToBytes, playToBytes, buildPlayHash, parsePlayHash, bytesToValue, HASH_MAX_CHARS } from '../../src/analysis/playHash.js';
import { encodePlayHash, decodePlayHash, compressionAvailable } from '../../src/ui/features/playbook/link.js';
import { importPlayValue } from '../../src/ui/features/playbook/exchange.js';
import { STARTER_PLAYS, buildStarterPlay } from '../../src/ui/features/playbook/starter.js';
import { editedPlay, simulate } from './helpers.js';

const plain = (v) => JSON.parse(JSON.stringify(v));

test('base64url round trip for every byte value and length remainder', () => {
  for (const n of [0, 1, 2, 3, 4, 255, 256, 70000]) {
    const bytes = new Uint8Array(n);
    for (let i = 0; i < n; i++) bytes[i] = (i * 31 + 7) & 255;
    const text = bytesToBase64Url(bytes);
    assert.ok(/^[A-Za-z0-9_-]*$/.test(text), 'URL-safe alphabet, no padding');
    assert.deepEqual(base64UrlToBytes(text), bytes);
  }
  assert.throws(() => base64UrlToBytes('ab+c'));
});

test('a play survives the link (compressed and plain) and simulates identically', async () => {
  const play = editedPlay();
  for (const compress of [true, false]) {
    const enc = await encodePlayHash(play, { compress, maxChars: 1e6 });
    assert.equal(enc.ok, true, enc.error);
    assert.equal(enc.compressed, compress && compressionAvailable());
    assert.match(enc.hash, enc.compressed ? /^#play=z1\.[A-Za-z0-9_-]+$/ : /^#play=j1\.[A-Za-z0-9_-]+$/);
    assert.equal(enc.chars, enc.hash.length);
    const dec = await decodePlayHash(enc.hash);
    assert.equal(dec.ok, true, dec.error);
    assert.deepEqual(dec.value, plain(play));
    const res = importPlayValue(dec.value);
    assert.equal(res.ok, true);
    assert.deepEqual(plain(res.play), plain(normalizePlay(play)));
    const a = simulate(play, play.seed);
    const b = simulate(res.play, play.seed);
    assert.equal(b.result, a.result);
    assert.equal(b.frames, a.frames);
  }
});

test('a compressed link of any starter play fits the length that is offered as a link', async (t) => {
  if (!compressionAvailable()) return t.skip('CompressionStream is not available in this Node');
  let longest = 0;
  for (const s of STARTER_PLAYS) {
    const enc = await encodePlayHash(buildStarterPlay(s.id));
    assert.equal(enc.ok, true, `${s.id}: ${enc.error}`);
    longest = Math.max(longest, enc.chars);
  }
  assert.ok(longest < HASH_MAX_CHARS, `longest link ${longest}`);
  return null;
});

test('too long, missing and damaged links', async () => {
  const play = defaultPlay();
  const long = await encodePlayHash(play, { maxChars: 100 });
  assert.equal(long.ok, false);
  assert.match(long.error, /longer than the 100/);
  assert.match(long.error, /JSON file/);

  for (const none of ['', '#', '#other=1', null, undefined, '#playx=1']) assert.equal(await decodePlayHash(none), null, String(none));
  assert.equal(hashPayload('#a=1&play=z1.abc'), 'z1.abc');
  assert.equal(hashPayload('play=j1.x'), 'j1.x');

  const good = (await encodePlayHash(play, { maxChars: 1e6 })).hash;
  const bad = [good.slice(0, good.length - 300), `${good}!!`, '#play=', '#play=q9.abcd', '#play=z1.', `#play=j1.${bytesToBase64Url(new TextEncoder().encode('{"cut":'))}`];
  for (const h of bad) {
    const dec = await decodePlayHash(h);
    assert.equal(dec && dec.ok, false, h.slice(0, 30));
    assert.match(dec.error, /link/);
  }
});

test('the pure half: bytes, fragment and back without any compression', () => {
  const play = editedPlay();
  const raw = playToBytes(play);
  assert.equal(raw.ok, true);
  const built = buildPlayHash('j1', raw.bytes, 1e6);
  assert.equal(built.ok, true);
  assert.equal(built.chars, built.hash.length);
  const parsed = parsePlayHash(built.hash);
  assert.equal(parsed.kind, 'j1');
  assert.deepEqual(parsed.bytes, raw.bytes);
  assert.deepEqual(bytesToValue(parsed.bytes).value, plain(play));
  assert.equal(parsePlayHash('#nothing'), null);
  assert.equal(parsePlayHash('#play=j1.a+b').ok, false);
  assert.equal(bytesToValue(new Uint8Array([0xff, 0xfe, 0x7b])).ok, false);
  assert.equal(playToBytes(undefined).ok, false);
  const loop = {};
  loop.self = loop;
  assert.equal(playToBytes(loop).ok, false);
  assert.equal(buildPlayHash('j1', raw.bytes, 50).ok, false);
});
