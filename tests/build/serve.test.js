import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { startServer, resolveRequestPath, mimeType, DEFAULT_PORT, STRICT_CSP } from '../../scripts/serve.mjs';
import {
  VIEWPORTS, DEFAULT_CHECKS, DEFAULT_URL, toUrl, isLocalRequest, runChecks, parseArgs as smokeArgs, loadExtraChecks,
} from '../../scripts/smoke.mjs';
import { writeTree } from './helpers.js';

function request(port, urlPath, method = 'GET') {
  return new Promise((resolve, reject) => {
    // `path` is sent verbatim so traversal attempts are not normalised away by the client.
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('serve: static files, index fallback, MIME types, 404, traversal and dot-file protection', async () => {
  const tree = await writeTree({
    'root/index.html': '<!DOCTYPE html><title>home</title>',
    'root/src/app.js': 'export const a = 1;\n',
    'root/sub/index.html': 'sub index',
    'root/a b.txt': 'spaced',
    'root/.secret/key.txt': 'hidden',
    'outside.txt': 'must never be served',
  });
  const srv = await startServer({ root: tree.file('root'), port: 0, host: '127.0.0.1' });
  try {
    const home = await request(srv.port, '/');
    assert.equal(home.status, 200);
    assert.match(home.headers['content-type'], /^text\/html/);
    assert.equal(home.headers['cache-control'], 'no-store');
    assert.equal(home.body, '<!DOCTYPE html><title>home</title>');

    const js = await request(srv.port, '/src/app.js?v=1#frag');
    assert.equal(js.status, 200);
    assert.match(js.headers['content-type'], /^text\/javascript/);
    assert.equal(js.body, 'export const a = 1;\n');

    assert.equal((await request(srv.port, '/a%20b.txt')).body, 'spaced');
    assert.equal((await request(srv.port, '/sub/')).body, 'sub index');
    const redirect = await request(srv.port, '/sub');
    assert.equal(redirect.status, 301);
    assert.equal(redirect.headers.location, '/sub/');

    const head = await request(srv.port, '/index.html', 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.equal(head.headers['content-length'], String('<!DOCTYPE html><title>home</title>'.length));

    assert.equal((await request(srv.port, '/nope.html')).status, 404);
    assert.equal((await request(srv.port, '/index.html/x')).status, 404);
    assert.equal((await request(srv.port, '/', 'POST')).status, 405);
    for (const attack of ['/../outside.txt', '/%2e%2e/outside.txt', '/src/../../outside.txt', '/..%2foutside.txt', '/%5c..%5coutside.txt']) {
      const res = await request(srv.port, attack);
      assert.notEqual(res.status, 200, attack);
      assert.ok(!res.body.includes('must never be served'), attack);
    }
    assert.equal((await request(srv.port, '/.secret/key.txt')).status, 403);
    assert.equal((await request(srv.port, '/%E0%A4%A')).status, 403); // malformed escape
  } finally {
    await srv.close();
    await tree.cleanup();
  }
});

test('serve: helpers', () => {
  assert.equal(DEFAULT_PORT, 5173);
  assert.match(mimeType('x/Y.HTML'), /^text\/html/);
  assert.equal(mimeType('a.svg'), 'image/svg+xml');
  assert.equal(mimeType('a.unknown'), 'application/octet-stream');
  const root = path.resolve('/srv/root');
  assert.equal(resolveRequestPath(root, '/a/b.js?x=1'), path.join(root, 'a', 'b.js'));
  assert.equal(resolveRequestPath(root, '/'), root);
  assert.equal(resolveRequestPath(root, '/../../etc/passwd'), path.join(root, 'etc', 'passwd'));
  assert.equal(resolveRequestPath(root, '/.git/config'), null);
  assert.equal(resolveRequestPath(root, '/a%00b'), null);
});

test('smoke: exported configuration and pure helpers (no browser needed)', async () => {
  assert.deepEqual(VIEWPORTS.map((v) => [v.name, v.context.viewport.width, v.context.viewport.height]), [['desktop', 1440, 900], ['mobile', 412, 915]]);
  assert.equal(VIEWPORTS[1].context.hasTouch, true);
  assert.equal(VIEWPORTS[1].context.isMobile, true);
  assert.ok(DEFAULT_CHECKS.some((c) => c.name === 'boot flag'));
  assert.match(DEFAULT_URL, /^file:\/\/.*\/index\.html$/);
  assert.equal(toUrl('http://localhost:5173/'), 'http://localhost:5173/');
  assert.match(toUrl('some/file.html'), /^file:\/\/.*some\/file\.html$/);

  assert.equal(isLocalRequest('file:///x/index.html', 'file:///x/index.html'), true);
  assert.equal(isLocalRequest('data:text/plain,hi', 'file:///x/index.html'), true);
  assert.equal(isLocalRequest('blob:null/123', 'file:///x/index.html'), true);
  assert.equal(isLocalRequest('https://cdn.example.com/a.js', 'file:///x/index.html'), false);
  assert.equal(isLocalRequest('http://localhost:5173/a.js', 'http://localhost:5173/'), true);
  assert.equal(isLocalRequest('http://other.test/a.js', 'http://localhost:5173/'), false);

  const failures = await runChecks([
    { name: 'passes', run: async () => null },
    { name: 'one', run: async () => 'problem' },
    { name: 'many', run: async () => ['p1', 'p2'] },
    { name: 'throws', run: async () => { throw new Error('kaboom'); } },
    { name: 'ctx', run: async (ctx) => (ctx.marker === 7 ? null : 'ctx not passed') },
  ], { marker: 7 });
  assert.deepEqual(failures, ['[one] problem', '[many] p1', '[many] p2', '[throws] threw: kaboom']);

  const args = smokeArgs(['--url', 'http://localhost:5173/', '--only', 'mobile', '--out', 'shots']);
  assert.equal(args.url, 'http://localhost:5173/');
  assert.equal(args.only, 'mobile');
  assert.equal(args.outDir, path.resolve('shots'));
  assert.throws(() => smokeArgs(['--nope']), TypeError);

  const tree = await writeTree({
    'good.mjs': "export const checks = [{ name: 'x', run: async () => null }];\n",
    'bad.mjs': 'export const checks = [{ name: 1 }];\n',
  });
  try {
    assert.deepEqual(await loadExtraChecks(tree.file('missing.mjs')), []);
    assert.equal((await loadExtraChecks(tree.file('good.mjs'))).length, 1);
    await assert.rejects(loadExtraChecks(tree.file('bad.mjs')), TypeError);
  } finally {
    await tree.cleanup();
  }
});

test('serve: --csp sends the strict policy with HTML only; the policy allows no network, no eval and blob workers', async () => {
  const tree = await writeTree({ 'root/index.html': '<!DOCTYPE html><title>home</title>', 'root/a.js': '1;\n' });
  const plain = await startServer({ root: tree.file('root'), port: 0, host: '127.0.0.1' });
  const strict = await startServer({ root: tree.file('root'), port: 0, host: '127.0.0.1', csp: true });
  const custom = await startServer({ root: tree.file('root'), port: 0, host: '127.0.0.1', csp: "default-src 'self'" });
  try {
    assert.equal((await request(plain.port, '/')).headers['content-security-policy'], undefined);
    const home = await request(strict.port, '/');
    assert.equal(home.headers['content-security-policy'], STRICT_CSP);
    assert.equal(home.headers['x-content-type-options'], 'nosniff');
    assert.equal((await request(strict.port, '/a.js')).headers['content-security-policy'], undefined);
    assert.equal((await request(custom.port, '/index.html')).headers['content-security-policy'], "default-src 'self'");
    const d = Object.fromEntries(STRICT_CSP.split('; ').map((x) => [x.split(' ')[0], x.split(' ').slice(1).join(' ')]));
    assert.equal(d['default-src'], "'none'");
    assert.equal(d['connect-src'], "'none'");
    assert.equal(d['script-src'], "'unsafe-inline'", "inline only: no 'unsafe-eval', no host, no blob: scripts");
    assert.equal(d['worker-src'], 'blob:');
    assert.ok(!/https?:|\*|unsafe-eval/.test(STRICT_CSP));
  } finally {
    await plain.close();
    await strict.close();
    await custom.close();
    await tree.cleanup();
  }
});
