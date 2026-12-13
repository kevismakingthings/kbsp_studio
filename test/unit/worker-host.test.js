import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { workerHost } from '../../server/worker-host.js';
import { tmpDir } from '../support/node-host.js';

test('files stay inside the worker folder', async () => {
  const dir = tmpDir('kbsp-worker-');
  const host = workerHost(dir);
  await host.writeText('a/b.txt', 'hi');
  assert.equal(await host.readText('a/b.txt'), 'hi');
  assert.equal(fs.readFileSync(path.join(dir, 'a', 'b.txt'), 'utf8'), 'hi');
  assert.deepEqual((await host.stat('a/b.txt')).exists, true);
  await assert.rejects(() => host.readText('../x'));
  await assert.rejects(() => host.writeText('../x', 'no'));
  await assert.rejects(() => host.read('/etc/passwd'));
  await assert.rejects(() => host.remove('a/../../x'));
  assert.equal(fs.existsSync(path.join(dir, '..', 'x')), false);
});

test('secrets file is private', async () => {
  const dir = tmpDir('kbsp-worker-');
  const host = workerHost(dir);
  await host.secretSet('k', 'v');
  assert.equal(fs.statSync(path.join(dir, 'secrets.json')).mode & 0o777, 0o600);
  assert.equal(await host.secretGet('k'), 'v');
  await host.secretDelete('k');
  assert.equal(await host.secretGet('k'), null);
});

test('http round trip', async () => {
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ method: req.method, body: Buffer.concat(chunks).toString() })); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const host = workerHost(tmpDir('kbsp-worker-'));
    const res = await host.http({ method: 'POST', url: `http://127.0.0.1:${srv.address().port}/x`, json: { a: 1 } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json(), { method: 'POST', body: '{"a":1}' });
    const bin = await host.http({ url: `http://127.0.0.1:${srv.address().port}/`, binary: true });
    assert.ok(bin.bytes.length > 0);
  } finally { srv.close(); }
});

test('unknown command is refused', async () => {
  const host = workerHost(tmpDir('kbsp-worker-'));
  await assert.rejects(() => host.openUrl('https://example.com'), /Not available on the server: open_url/);
  await assert.rejects(() => host.setDataDir('/x'), /Not available on the server/);
  await host.configSet({ a: 1 });
  assert.deepEqual(await host.configGet(), { a: 1 });
  assert.equal((await host.info()).hostname, 'kbsp-sync');
});

test('a symlink out of the folder is refused', async () => {
  const dir = tmpDir('kbsp-worker-');
  const outside = tmpDir('kbsp-outside-');
  fs.writeFileSync(path.join(outside, 'f.txt'), 'secret');
  fs.symlinkSync(outside, path.join(dir, 'link'));
  const host = workerHost(dir);
  await assert.rejects(() => host.readText('link/f.txt'), /outside/);
  await assert.rejects(() => host.writeText('link/new.txt', 'x'), /outside/);
  await assert.rejects(() => host.list('link'), /outside/);
  assert.equal(fs.existsSync(path.join(outside, 'new.txt')), false);
});

test('empty paths are refused for write, rename and remove', async () => {
  const host = workerHost(tmpDir('kbsp-worker-'));
  await assert.rejects(() => host.writeText('', 'x'));
  await assert.rejects(() => host.remove(''));
  await assert.rejects(() => host.rename('', 'a'));
});

test('a damaged secrets or config file is an error, not an empty one', async () => {
  const dir = tmpDir('kbsp-worker-');
  const host = workerHost(dir);
  await host.secretSet('a', 'KEEP');
  fs.writeFileSync(path.join(dir, 'secrets.json'), '{"a":"KEE');
  await assert.rejects(() => host.secretSet('b', 'x'), (e) => /secrets\.json/.test(e.message) && !/KEE/.test(e.message));
  await assert.rejects(() => host.secretGet('a'), /secrets\.json/);
  await assert.rejects(() => host.secretDelete('a'), /secrets\.json/);
  assert.equal(fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8'), '{"a":"KEE');
  fs.writeFileSync(path.join(dir, 'config.json'), 'nope');
  await assert.rejects(() => host.configGet(), /config\.json/);
});

test('a dangling symlink out of the folder is refused', async () => {
  const dir = tmpDir('kbsp-worker-');
  const outside = tmpDir('kbsp-outside-');
  fs.symlinkSync(path.join(outside, 'newfile.txt'), path.join(dir, 'dangle'));
  const host = workerHost(dir);
  await assert.rejects(() => host.write('dangle', new Uint8Array([1]), { atomic: false }), /outside/);
  await assert.rejects(() => host.write('dangle', new Uint8Array([1])), /outside/);
  assert.equal(fs.existsSync(path.join(outside, 'newfile.txt')), false);
});

test('a secrets file that is not an object is damaged', async () => {
  const dir = tmpDir('kbsp-worker-');
  const host = workerHost(dir);
  for (const bad of ['[]', 'null', '"x"']) {
    fs.writeFileSync(path.join(dir, 'secrets.json'), bad);
    await assert.rejects(() => host.secretSet('a', 'b'), /secrets\.json/);
  }
});

test('a request that gets no full response is marked noResponse', async () => {
  const host = workerHost(tmpDir('kbsp-worker-'));
  const srv = http.createServer((req, res) => {
    if (req.url === '/drop') return req.socket.destroy(); // took the request, never answered
    res.writeHead(200, { 'content-length': '100' }); // headers, then the body is cut off
    res.write('only part');
    setTimeout(() => req.socket.destroy(), 20);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    await assert.rejects(host.http({ method: 'POST', url: base + '/drop', json: { a: 1 } }), (e) => e.noResponse === true && /^Network error: /.test(e.message));
    await assert.rejects(host.http({ url: base + '/cut' }), (e) => e.noResponse === true && /^Network error: /.test(e.message));
    await assert.rejects(host.http({ url: 'ftp://x' }), (e) => !e.noResponse);
  } finally {
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
  }
});
