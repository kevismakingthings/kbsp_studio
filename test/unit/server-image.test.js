// The server only logs when worker.js fails to import, so a file missing from the Docker image
// silently drops the worker. Walk what the server imports and check the Dockerfile copies it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dockerfile = fs.readFileSync(path.join(root, 'server/Dockerfile'), 'utf8');
const copies = [...dockerfile.matchAll(/^COPY\s+(\S+)\s+(\S+)\s*$/gm)].map((m) => m[1]).filter((src) => src !== 'server/package.json');
const covered = (rel) => copies.some((src) => (src.endsWith('/') ? rel.startsWith(src) : rel === src));

function walk(entry) {
  const files = new Set();
  const bare = new Set();
  const visit = (abs) => {
    if (files.has(abs)) return;
    files.add(abs);
    const code = fs.readFileSync(abs, 'utf8');
    const specs = [...code.matchAll(/\bimport\s+(?:[^'"()]*?\s+from\s+)?['"]([^'"]+)['"]/g), ...code.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
    for (const spec of specs) {
      if (spec.startsWith('.')) visit(path.resolve(path.dirname(abs), spec));
      else bare.add(spec);
    }
  };
  visit(entry);
  return { files, bare };
}

test('the server image has every file the worker imports', () => {
  const { files } = walk(path.join(root, 'server/index.js'));
  assert.ok([...files].some((f) => f.endsWith('worker.js')), 'the walk reaches worker.js');
  const missing = [...files].map((f) => path.relative(root, f)).filter((rel) => !covered(rel));
  assert.deepEqual(missing, [], 'not copied by server/Dockerfile');
});

test('every package the server imports is a dependency of the image', () => {
  const { bare } = walk(path.join(root, 'server/index.js'));
  const deps = Object.keys(JSON.parse(fs.readFileSync(path.join(root, 'server/package.json'), 'utf8')).dependencies || {});
  const pkg = (s) => (s.startsWith('@') ? s.split('/').slice(0, 2).join('/') : s.split('/')[0]);
  const missing = [...bare].filter((s) => !s.startsWith('node:') && !deps.includes(pkg(s)));
  assert.deepEqual(missing, [], 'imported but not in server/package.json dependencies');
});

test('the image installs from a lockfile that matches server/package.json', () => {
  assert.ok(copies.includes('server/package-lock.json'), 'server/Dockerfile copies the lockfile');
  assert.match(dockerfile, /^RUN npm ci\b/m, 'npm ci installs exactly what the lockfile says');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'server/package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'server/package-lock.json'), 'utf8'));
  assert.deepEqual(lock.packages[''].dependencies, pkg.dependencies, 'run npm install --package-lock-only for server/package.json');
  for (const [name, version] of Object.entries(pkg.dependencies)) assert.equal(lock.packages[`node_modules/${name}`].version, version);
});
