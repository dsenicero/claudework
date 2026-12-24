// Shared helpers for the build tests (not a test file).
import vm from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bundle } from '../../scripts/build.mjs';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES = path.join(HERE, 'fixtures');
export const REPO_ROOT = path.resolve(HERE, '..', '..');

/** Evaluates a bundle built with `globalName` in a fresh node:vm context and returns { exports, context }. */
export function evalBundle(js, globalName = '__fx', sandbox = {}) {
  const context = vm.createContext({ ...sandbox });
  vm.runInContext(js, context, { filename: 'bundle.js' });
  return { exports: context[globalName], context };
}

/** Bundles `entry` and evaluates it; returns { exports, context, result }. */
export async function bundleAndEval(entry, opts = {}) {
  const result = await bundle({ entry, globalName: '__fx', ...opts });
  return { ...evalBundle(result.js, '__fx', opts.sandbox), result };
}

/** Writes { 'relative/name.mjs': source } into a fresh temp dir; returns { dir, file(name), cleanup }. */
export async function writeTree(files) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gl-build-test-'));
  for (const [name, source] of Object.entries(files)) {
    const file = path.join(dir, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, source);
  }
  return { dir, file: (name) => path.join(dir, name), cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/**
 * Runs the same module tree natively (ESM import) and bundled (node:vm) and returns both `run()` results
 * as JSON strings plus the evaluation logs written to `globalThis.__log`.
 */
export async function nativeVsBundle(files, entryName) {
  const tree = await writeTree(files);
  try {
    globalThis.__log = [];
    const native = await import(pathToFileURL(tree.file(entryName)).href);
    const nativeOut = JSON.stringify(await native.run());
    const nativeLog = JSON.stringify(globalThis.__log);
    const nativeKeys = Object.keys(native);
    delete globalThis.__log;
    const { exports, context, result } = await bundleAndEval(tree.file(entryName), { sandbox: { __log: [] } });
    const bundleOut = JSON.stringify(await exports.run());
    return {
      nativeOut, bundleOut, nativeLog, bundleLog: JSON.stringify(context.__log),
      nativeKeys, bundleKeys: Object.keys(exports), result,
    };
  } finally {
    await tree.cleanup();
  }
}
