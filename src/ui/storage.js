// GRIDIRON LAB - browser storage and file helpers shared by the Phase 3 features (docs/UI_GUIDE.md section 9.6).
//
//   storageGet(key, fallback)        -> parsed JSON value, or `fallback` when missing / unreadable / corrupt
//   storageSet(key, value)           -> { ok, persisted, error }   persisted:false = kept in memory only (this tab)
//   storageRemove(key)               -> { ok, persisted }
//   storageKeys(prefix?)             -> [key] (without the namespace), sorted
//   storageInfo()                    -> { available, persistent, reason }    is localStorage really usable?
//   createStorage(backend?, ns?)     -> the same five functions over any Storage-like backend (tests, sessionStorage)
//   downloadFile(name, data, type?)  -> true when the browser was asked to save the file (string | Blob | ArrayBuffer)
//   downloadJson(name, value)        -> downloadFile(name, pretty JSON, 'application/json')
//   canvasToPngBlob(canvas)          -> Promise<Blob>           (for PNG export: await it, then downloadFile)
//   openFile({ accept?, multiple? }) -> Promise<File[]>         ([] when the user cancels)
//   openTextFile({ accept? })        -> Promise<{ name, text } | null>
//   openJsonFile({ accept? })        -> Promise<{ name, value } | { name, error } | null>
//
// Keys are namespaced ("gridiron-lab:" + key) so the app never reads another page's data on a shared origin (every
// file:// page shares one). Use "<feature>/<name>" keys, e.g. storageSet('playbook/plays', [...]).
//
// Fallback: when localStorage is missing, blocked (some browsers deny it under file://, private modes) or full
// (QuotaExceededError), values are kept in an in-memory Map for the life of the tab and `persisted` is false - tell
// the user ("Saved for this session only - export a file to keep it") instead of pretending it was saved.
//
// Nothing here touches the simulation: it stores and loads PlayConfigs and view settings, never outcomes.

export const STORAGE_NAMESPACE = 'gridiron-lab:';

function defaultBackend() {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return null;
    return localStorage; // the getter itself can throw (SecurityError) when storage is blocked
  } catch {
    return null;
  }
}

/**
 * A JSON key-value store over `backend` (anything with getItem / setItem / removeItem / key / length; default: the
 * page's localStorage) with an in-memory fallback. Pass `null` for a memory-only store.
 */
export function createStorage(backend, namespace) {
  const ns = typeof namespace === 'string' ? namespace : STORAGE_NAMESPACE;
  const store = backend === undefined ? defaultBackend() : backend;
  const memory = new Map(); // key -> JSON text; holds what the backend could not take, and shadows it
  let probe = null;

  function info() {
    if (probe) return probe;
    if (!store) {
      probe = { available: false, persistent: false, reason: 'This browser does not offer local storage here.' };
      return probe;
    }
    try {
      const k = `${ns}__probe__`;
      store.setItem(k, '1');
      store.removeItem(k);
      probe = { available: true, persistent: true, reason: '' };
    } catch (err) {
      probe = { available: false, persistent: false, reason: `Local storage is blocked or full (${err && err.name ? err.name : 'error'}).` };
    }
    return probe;
  }

  function get(key, fallback) {
    let text = null;
    if (memory.has(key)) text = memory.get(key);
    else if (store) {
      try { text = store.getItem(ns + key); } catch { text = null; }
    }
    if (text === null || text === undefined) return fallback;
    try {
      const v = JSON.parse(text);
      return v === undefined ? fallback : v;
    } catch {
      return fallback; // corrupt entry: behave as if it was never saved
    }
  }

  function set(key, value) {
    let text;
    try {
      text = JSON.stringify(value);
    } catch (err) {
      return { ok: false, persisted: false, error: `Could not serialise the value (${err && err.message ? err.message : err}).` };
    }
    if (text === undefined) return { ok: false, persisted: false, error: 'Nothing to save (the value is undefined).' };
    if (store) {
      try {
        store.setItem(ns + key, text);
        memory.delete(key);
        return { ok: true, persisted: true, error: null };
      } catch (err) {
        memory.set(key, text);
        const quota = !!err && (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED' || err.code === 22 || err.code === 1014);
        return { ok: true, persisted: false, error: quota ? 'Browser storage is full - kept for this session only.' : 'Browser storage is unavailable - kept for this session only.' };
      }
    }
    memory.set(key, text);
    return { ok: true, persisted: false, error: 'Browser storage is unavailable - kept for this session only.' };
  }

  function remove(key) {
    memory.delete(key);
    if (!store) return { ok: true, persisted: false };
    try {
      store.removeItem(ns + key);
      return { ok: true, persisted: true };
    } catch {
      return { ok: true, persisted: false };
    }
  }

  function keys(prefix) {
    const want = typeof prefix === 'string' ? prefix : '';
    const out = new Set();
    for (const k of memory.keys()) if (k.startsWith(want)) out.add(k);
    if (store) {
      try {
        for (let i = 0; i < store.length; i++) {
          const full = store.key(i);
          if (typeof full === 'string' && full.startsWith(ns + want) && full !== `${ns}__probe__`) out.add(full.slice(ns.length));
        }
      } catch { /* unreadable backend: memory keys only */ }
    }
    return [...out].sort();
  }

  return { get, set, remove, keys, info };
}

let shared = null;
function sharedStorage() {
  if (!shared) shared = createStorage();
  return shared;
}

/** Read a JSON value saved with storageSet; `fallback` when it is missing or unreadable. */
export function storageGet(key, fallback) {
  return sharedStorage().get(key, fallback);
}

/** Save a JSON-serialisable value. -> { ok, persisted, error }: check `persisted` before telling the user it is saved. */
export function storageSet(key, value) {
  return sharedStorage().set(key, value);
}

export function storageRemove(key) {
  return sharedStorage().remove(key);
}

export function storageKeys(prefix) {
  return sharedStorage().keys(prefix);
}

export function storageInfo() {
  return sharedStorage().info();
}

/** A file name that is safe on every OS: keeps letters, digits, dot, dash, underscore; collapses the rest to "-". */
export function safeFileName(name, fallback) {
  const s = String(name === null || name === undefined ? '' : name).normalize('NFKD').replace(/[^\w.\- ]+/g, '').trim().replace(/\s+/g, '-').replace(/-+/g, '-').slice(0, 80);
  return s && !/^\.+$/.test(s) ? s : (fallback || 'gridiron-lab');
}

/**
 * Ask the browser to save `data` as a file called `name`. Works from file:// (Blob URL + a temporary <a download>).
 * data: string | Blob | ArrayBuffer | typed array. Returns false when the page cannot create downloads.
 */
export function downloadFile(name, data, type) {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) return false;
  const blob = data instanceof Blob ? data : new Blob([data], { type: type || 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeFileName(name);
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  // Revoke late: some mobile browsers start reading the blob only after the click handler has returned.
  setTimeout(() => {
    if (a.parentNode) a.parentNode.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1500);
  return true;
}

/** Download `value` as an indented .json file. */
export function downloadJson(name, value) {
  return downloadFile(name, `${JSON.stringify(value, null, 2)}\n`, 'application/json');
}

/** PNG bytes of a canvas (toBlob with a toDataURL fallback). Rejects when the canvas cannot be read. */
export function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    try {
      if (typeof canvas.toBlob === 'function') {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The picture could not be created.'))), 'image/png');
        return;
      }
      const dataUrl = canvas.toDataURL('image/png');
      const bin = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      resolve(new Blob([bytes], { type: 'image/png' }));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Show the system file picker (a hidden <input type="file">). MUST be called from a user gesture (click / tap).
 * Resolves with the chosen File objects, or [] when the user cancels.
 * opts = { accept: '.json,application/json', multiple: false }
 */
export function openFile(opts) {
  const o = opts || {};
  return new Promise((resolve) => {
    if (typeof document === 'undefined') { resolve([]); return; }
    const input = document.createElement('input');
    input.type = 'file';
    if (o.accept) input.accept = o.accept;
    if (o.multiple) input.multiple = true;
    input.dataset.gl = 'file-input';
    input.tabIndex = -1;
    input.setAttribute('aria-hidden', 'true');
    input.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0';
    let settled = false;
    const finish = (files) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('focus', onFocus);
      if (input.parentNode) input.parentNode.removeChild(input);
      resolve(files);
    };
    // No reliable "cancel" everywhere: the modern event where it exists, plus "the window is focused again and
    // nothing was chosen" as the fallback (with a delay, because `change` can arrive after `focus`).
    const onFocus = () => setTimeout(() => { if (!input.files || input.files.length === 0) finish([]); }, 1000);
    input.addEventListener('change', () => finish(Array.from(input.files || [])));
    input.addEventListener('cancel', () => finish([]));
    window.addEventListener('focus', onFocus);
    document.body.appendChild(input);
    input.click();
  });
}

/** Read a File / Blob as text. */
export function readFileText(file) {
  if (file && typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('The file could not be read.'));
    reader.readAsText(file);
  });
}

/** Pick one file and read it as text. -> { name, text } | null (cancelled). */
export async function openTextFile(opts) {
  const files = await openFile({ accept: opts && opts.accept, multiple: false });
  if (!files.length) return null;
  return { name: files[0].name, text: await readFileText(files[0]) };
}

/**
 * Pick one .json file and parse it. -> { name, value } | { name, error: 'plain-English reason' } | null (cancelled).
 * Never throws on a bad file: show `error` to the user. Validate `value` yourself before using it.
 */
export async function openJsonFile(opts) {
  const picked = await openTextFile({ accept: (opts && opts.accept) || '.json,application/json' });
  if (!picked) return null;
  try {
    return { name: picked.name, value: JSON.parse(picked.text) };
  } catch (err) {
    return { name: picked.name, error: `"${picked.name}" is not valid JSON (${err && err.message ? err.message : err}).` };
  }
}
