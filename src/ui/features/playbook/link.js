// GRIDIRON LAB - playbook: play links. The asynchronous half of src/analysis/playHash.js: deflate / inflate through
// the platform's CompressionStream (browsers, Node 18+), with a plain fallback where it is missing.
//
//   encodePlayHash(play, { compress, maxChars }) -> Promise<{ ok, hash, chars, compressed } | { ok: false, error }>
//   decodePlayHash(hash) -> Promise<null (no play in the fragment) | { ok: true, value } | { ok: false, error }>
import { playToBytes, buildPlayHash, parsePlayHash, bytesToValue, HASH_DAMAGED } from '../../../analysis/playHash.js';

/** Can this platform compress links? */
export function compressionAvailable() {
  return typeof CompressionStream === 'function' && typeof DecompressionStream === 'function' && typeof Response === 'function' && typeof Blob === 'function';
}

async function pipe(bytes, stream) {
  const buf = await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer();
  return new Uint8Array(buf);
}

/** Pack a play into "#play=...". Compressed when the platform can (opts.compress === false forces plain). */
export async function encodePlayHash(play, opts) {
  const o = opts || {};
  const raw = playToBytes(play);
  if (!raw.ok) return raw;
  if (o.compress !== false && compressionAvailable()) {
    let packed = null;
    try {
      packed = await pipe(raw.bytes, new CompressionStream('deflate-raw'));
    } catch {
      packed = null; // an old browser that has the class but not 'deflate-raw'
    }
    if (packed) return { ...buildPlayHash('z1', packed, o.maxChars), compressed: true };
  }
  return { ...buildPlayHash('j1', raw.bytes, o.maxChars), compressed: false };
}

/** Unpack a fragment. Resolves null when the fragment carries no play at all. Never rejects. */
export async function decodePlayHash(hash) {
  const parsed = parsePlayHash(hash);
  if (parsed === null || !parsed.ok) return parsed;
  let bytes = parsed.bytes;
  if (parsed.kind === 'z1') {
    if (!compressionAvailable()) return { ok: false, error: 'This browser cannot open compressed play links. Ask for the JSON file instead.' };
    try {
      bytes = await pipe(bytes, new DecompressionStream('deflate-raw'));
    } catch {
      return { ok: false, error: HASH_DAMAGED };
    }
  }
  return bytesToValue(bytes);
}
