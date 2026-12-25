// GRIDIRON LAB - a play packed into a URL fragment ("#play=z1.<data>"), so a play can be shared as a link to the
// single-file app. Pure, synchronous and DOM-free: the text <-> bytes <-> fragment steps only. The one step that
// needs the platform (deflate through CompressionStream, which is asynchronous) lives in
// src/ui/features/playbook/link.js, which composes these functions.
//
//   playToBytes(play)                 -> { ok, bytes } | { ok: false, error }         utf8(JSON)
//   buildPlayHash(kind, bytes, max)   -> { ok, hash, chars } | { ok: false, chars, error }
//   parsePlayHash(hash)               -> null (no play in the fragment) | { ok, kind, bytes } | { ok: false, error }
//   bytesToValue(bytes)               -> { ok, value } | { ok: false, error }
//
// Formats:   z1.<base64url(deflate-raw(utf8(JSON)))>     compressed (about 5,000 characters for a full play)
//            j1.<base64url(utf8(JSON))>                  plain, used when the platform cannot compress
// The decoded value is UNTRUSTED JSON: the caller must validate it exactly like an imported file.

export const HASH_KEY = 'play';
/** Longest fragment offered as a link. Longer ones tend to be cut by chat and mail apps. */
export const HASH_MAX_CHARS = 16000;

const CHUNK = 0x8000;

/** Uint8Array -> base64url text (no padding). */
export function bytesToBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** base64url text -> Uint8Array. Throws on characters that are not base64url. */
export function base64UrlToBytes(text) {
  const s = String(text);
  if (/[^A-Za-z0-9_-]/.test(s)) throw new Error('unexpected character');
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** What a link that cannot be read says. */
export const HASH_DAMAGED = 'The play link is damaged (it was probably cut short when it was copied). Ask for the JSON file instead.';

/** The play as UTF-8 JSON bytes. */
export function playToBytes(play) {
  let json;
  try {
    json = JSON.stringify(play);
  } catch (err) {
    return { ok: false, error: `The play could not be packed (${err && err.message ? err.message : err}).` };
  }
  if (typeof json !== 'string') return { ok: false, error: 'There is no play to pack.' };
  return { ok: true, bytes: new TextEncoder().encode(json) };
}

/**
 * The fragment for packed bytes. kind: 'z1' (bytes are deflate-raw) | 'j1' (bytes are the JSON itself).
 * `ok: false` when it would be longer than maxChars (default HASH_MAX_CHARS) - offer the JSON file instead.
 */
export function buildPlayHash(kind, bytes, maxChars) {
  const max = Number.isFinite(maxChars) ? maxChars : HASH_MAX_CHARS;
  const hash = `#${HASH_KEY}=${kind}.${bytesToBase64Url(bytes)}`;
  if (hash.length > max) {
    return { ok: false, chars: hash.length, error: `This play makes a link of ${hash.length} characters, longer than the ${max} most apps pass on. Share the JSON file instead.` };
  }
  return { ok: true, hash, chars: hash.length };
}

/** The packed text after "play=" in a fragment like "#play=z1.abc" or "#a=1&play=z1.abc"; null when there is none. */
export function hashPayload(hash) {
  const s = String(hash === null || hash === undefined ? '' : hash).replace(/^#/, '');
  if (!s) return null;
  const parts = s.split('&');
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].indexOf(`${HASH_KEY}=`) === 0) return parts[i].slice(HASH_KEY.length + 1);
  }
  return null;
}

/** Split a fragment into its format and bytes. null when the fragment carries no play at all. Never throws. */
export function parsePlayHash(hash) {
  const payload = hashPayload(hash);
  if (payload === null) return null;
  const dot = payload.indexOf('.');
  const kind = dot > 0 ? payload.slice(0, dot) : '';
  const data = dot > 0 ? payload.slice(dot + 1) : '';
  if ((kind !== 'z1' && kind !== 'j1') || !data) {
    return { ok: false, error: 'The play link is not in a format this version understands. Ask for the JSON file instead.' };
  }
  try {
    return { ok: true, kind, bytes: base64UrlToBytes(data) };
  } catch {
    return { ok: false, error: HASH_DAMAGED };
  }
}

/** UTF-8 JSON bytes -> value. */
export function bytesToValue(bytes) {
  try {
    return { ok: true, value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) };
  } catch {
    return { ok: false, error: HASH_DAMAGED };
  }
}
