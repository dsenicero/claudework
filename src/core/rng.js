// Seeded PRNG for GRIDIRON LAB (contract section 3).
// mulberry32: the ENTIRE generator state is one uint32 held in a plain object `{ s }`, so a world snapshot
// (JSON round trip, structured clone, manual copy) resumes the identical stream.

const UINT32 = 4294967296;

function fmix32(h) {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

function hashString(str, h) {
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Hash any mix of strings / numbers / booleans into a uint32. Order-sensitive; part boundaries are significant
 * (`hashSeed('ab','c') !== hashSeed('a','bc')`). Used to derive per-play seeds in batches.
 */
export function hashSeed(...parts) {
  let h = 0x811c9dc5;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const str = typeof p === 'number' ? (Object.is(p, -0) ? '0' : String(p)) : String(p);
    h = hashString(typeof p === 'number' ? 'n' : 's', h);
    h = hashString(str, h);
    h ^= 0x1f; // part separator (cannot appear via charCode xor + multiply alignment of a normal string end)
    h = Math.imul(h, 0x01000193) >>> 0;
    h = fmix32(h + i + 1);
  }
  return fmix32(h);
}

/** Create a generator. Integer seeds are used as-is (mod 2^32); anything else is hashed. */
export function makeRng(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed) && Math.floor(seed) === seed) {
    return { s: seed >>> 0 };
  }
  return { s: hashSeed(seed === undefined ? 0 : seed) };
}

/** Uniform float in [0, 1). Advances the state by exactly one step. */
export function rngNext(rng) {
  let t = (rng.s = (rng.s + 0x6d2b79f5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / UINT32;
}

/** Uniform float in [lo, hi). One draw. */
export function rngRange(rng, lo, hi) {
  return lo + (hi - lo) * rngNext(rng);
}

/** Standard normal via Box-Muller. Always consumes exactly 2 draws; there is no cached spare value. */
export function rngGauss(rng) {
  const u1 = 1 - rngNext(rng); // (0, 1] so log() is finite
  const u2 = rngNext(rng);
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(6.283185307179586 * u2);
}

/** Uniform integer in 0..n-1 (0 when n <= 1). One draw. */
export function rngInt(rng, n) {
  const m = Math.floor(n);
  const u = rngNext(rng);
  if (!(m > 1)) return 0;
  return Math.floor(u * m);
}

/**
 * Independent child stream. Advances the parent by exactly one draw; children forked with different labels
 * from the same parent state are decorrelated, and the child never shares state with the parent.
 */
export function forkRng(rng, label) {
  rng.s = (rng.s + 0x6d2b79f5) >>> 0;
  let t = rng.s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const draw = (t ^ (t >>> 14)) >>> 0;
  const lab = hashSeed(label === undefined ? '' : label);
  return { s: fmix32((draw ^ Math.imul(lab, 0x9e3779b1)) + 0x7f4a7c15) };
}

/**
 * Counter-based noise: a uint32 from (seed, a, b) with NO state and NO draw from a generator. This is the one
 * sanctioned source of pseudo-random values outside world.rng draws: perception (velocity-read noise) and the
 * quarterback's evaluation (hurried-look and misread noise) key it on the play seed plus what is being judged, so an
 * analysis pass can evaluate a target without consuming, or depending on the position of, the play's rng stream.
 * The same (seed, a, b) always gives the same value.
 */
export function rngHash(seed, a, b) {
  let x = (seed ^ Math.imul(a + 1, 0x9e3779b1) ^ Math.imul(b + 1, 0x85ebca6b)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
}

/** Roughly unit-variance value in about [-2.45, 2.45] from an rngHash value (the sum of its two 16-bit halves as uniforms). */
export function rngHashNormal(hv) {
  return ((hv & 0xffff) / 65536 + (hv >>> 16) / 65536 - 1) * 2.449489742783178;
}
