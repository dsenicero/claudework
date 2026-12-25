#!/usr/bin/env node
// GRIDIRON LAB — tiny zero-dependency static file server for local development.
//
//   node scripts/serve.mjs            serves the repo root on http://localhost:5173
//   PORT=8080 node scripts/serve.mjs  port override (HOST overrides the bind address, default 0.0.0.0
//                                     so a phone on the same network can open the build)
//   node scripts/serve.mjs --csp      send the strictest Content-Security-Policy the single-file build can run
//                                     under (STRICT_CSP below) with every HTML response, to prove the page needs
//                                     nothing else: no network, no eval, no external script / style / font / image
//   node scripts/serve.mjs --root dir serve another directory (e.g. a private --out build)

import http from 'node:http';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..');
export const DEFAULT_PORT = 5173;

export const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
});

/**
 * The tightest policy the self-contained build works under. An inline bundle cannot avoid 'unsafe-inline' for its
 * one <script> and <style> (a hash or nonce would have to be issued by whoever serves the file); everything else is
 * closed: no network at all (connect-src 'none'), no eval, images only from data: / blob: (the inline favicon, PNG
 * export previews), workers only from blob: (the Monte Carlo workers are started from the page's own script text).
 */
export const STRICT_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'worker-src blob:',
  'child-src blob:',
  "connect-src 'none'",
  "font-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export function mimeType(file) {
  return MIME_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

/**
 * Maps a request URL to a file path inside `root`.
 * @returns {string|null} absolute path, or null when the URL is malformed or escapes the root.
 */
export function resolveRequestPath(root, requestUrl) {
  let pathname;
  try {
    pathname = decodeURIComponent(String(requestUrl).split(/[?#]/, 1)[0]);
  } catch {
    return null;
  }
  if (pathname.includes('\0')) return null;
  const base = path.resolve(root);
  const target = path.resolve(base, '.' + path.posix.normalize('/' + pathname.replace(/\\/g, '/')));
  if (target !== base && !target.startsWith(base + path.sep)) return null;
  // Never serve dot-files / dot-directories (.git, .env, ...).
  if (path.relative(base, target).split(path.sep).some((seg) => seg.startsWith('.') && seg.length > 1)) return null;
  return target;
}

/**
 * Creates (but does not start) the static server.
 * @param {{ root?: string, log?: (line: string) => void, csp?: string|boolean }} [opts]
 *        csp: a Content-Security-Policy value sent with HTML responses (true = STRICT_CSP)
 * @returns {import('node:http').Server}
 */
export function createStaticServer({ root = REPO_ROOT, log = null, csp = null } = {}) {
  const policy = csp === true ? STRICT_CSP : typeof csp === 'string' && csp ? csp : null;
  return http.createServer(async (req, res) => {
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
      res.end(req.method === 'HEAD' ? undefined : body);
      if (log) log(`${status} ${req.method} ${req.url}`);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'Method Not Allowed\n', { Allow: 'GET, HEAD' });
    let file = resolveRequestPath(root, req.url || '/');
    if (!file) return send(403, 'Forbidden\n');
    try {
      let info = await stat(file);
      if (info.isDirectory()) {
        const pathname = String(req.url).split(/[?#]/, 1)[0];
        if (!pathname.endsWith('/')) return send(301, 'Moved\n', { Location: pathname + '/' });
        file = path.join(file, 'index.html');
        info = await stat(file);
      }
      if (!info.isFile()) return send(404, 'Not Found\n');
      const headers = {
        'Content-Type': mimeType(file),
        'Content-Length': info.size,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      };
      if (policy && /^text\/html/.test(headers['Content-Type'])) headers['Content-Security-Policy'] = policy;
      res.writeHead(200, headers);
      if (log) log(`200 ${req.method} ${req.url}`);
      if (req.method === 'HEAD') return res.end();
      const stream = createReadStream(file);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return send(404, 'Not Found\n');
      return send(500, 'Internal Server Error\n');
    }
    return undefined;
  });
}

/**
 * Starts the server and resolves once it is listening.
 * @returns {Promise<{ server: import('node:http').Server, port: number, url: string, close: () => Promise<void> }>}
 */
export function startServer({ root = REPO_ROOT, port = DEFAULT_PORT, host = '0.0.0.0', log = null, csp = null } = {}) {
  return new Promise((resolve, reject) => {
    const server = createStaticServer({ root, log, csp });
    server.once('error', reject);
    server.listen(port, host, () => {
      const actual = server.address().port;
      resolve({
        server,
        port: actual,
        url: `http://localhost:${actual}/`,
        close: () => new Promise((done) => { server.close(() => done()); server.closeAllConnections?.(); }),
      });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT) || DEFAULT_PORT;
  const host = process.env.HOST || '0.0.0.0';
  const argv = process.argv.slice(2);
  const csp = argv.includes('--csp');
  const rootAt = argv.indexOf('--root');
  const root = rootAt >= 0 && argv[rootAt + 1] ? path.resolve(argv[rootAt + 1]) : REPO_ROOT;
  startServer({ root, port, host, csp, log: (line) => console.log(line) }).then(({ url }) => {
    console.log(`GRIDIRON LAB dev server: ${url}  (serving ${root}${csp ? ', strict Content-Security-Policy' : ''}, Ctrl+C to stop)`);
  }).catch((err) => {
    console.error(`serve failed: ${err.code === 'EADDRINUSE' ? `port ${port} is already in use (set PORT=...)` : err.message}`);
    process.exit(1);
  });
}
