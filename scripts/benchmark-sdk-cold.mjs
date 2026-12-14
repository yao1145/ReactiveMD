#!/usr/bin/env node
/**
 * Compare two *installed* release candidates, not source trees or direct dist paths.
 * node scripts/benchmark-sdk-cold.mjs BASE_CONSUMER NEXT_CONSUMER report.json [21] [fixture.md]
 * Use --p4-notebook in place of fixture.md for the 50,416-code-unit P3 notebook.
 * A sample has a fresh Node process and normal filesystem caches. The stopwatch
 * starts immediately before import; Node startup + receiving input are excluded.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { cpus, platform, release } from 'node:os';
import { resolve } from 'node:path';
import { deserialize } from 'node:v8';
import { mixed } from './benchmark-mixed-fixture.mjs';

// This self-contained worker uses the same root entry as the editor bootstrap.
// The outer duration includes thread startup, session setup and structured clone.
function workerMain() {
  const { parentPort, workerData } = require('node:worker_threads');
  (async () => {
    const start = performance.now();
    const api = await import(workerData.entry);
    const imported = performance.now();
    const scope = {
      onmessage: null,
      postMessage(response) {
        const done = performance.now();
        if (!response.ok) throw Error(response.message);
        const { backend, route, mode, reusedBlocks } = response.incremental;
        if (backend !== 'v3' || mode !== 'full' || reusedBlocks !== 0) throw Error('Expected a fresh Worker revision');
        parentPort.postMessage({
          selection: { backend, route },
          result: response.result,
          times: { import: imported - start, compile: done - imported, total: done - start },
        });
      },
    };
    const controller = api.startLocalCompileWorker(scope);
    try {
      scope.onmessage({ data: { id: 1, source: workerData.source } });
    } finally {
      controller.dispose();
    }
  })().catch(error => { throw error; });
}

async function sample() {
  const { readFileSync } = await import('node:fs');
  const { serialize } = await import('node:v8');
  const { source, priming, mode, worker } = JSON.parse(readFileSync(0, 'utf8'));

  let result;
  let times;
  let selection;
  if (mode === 'worker') {
    const entry = import.meta.resolve('reactive-md');
    if (!entry.includes('/node_modules/reactive-md/')) throw Error('Expected an installed SDK');
    const { Worker } = await import('node:worker_threads');
    const { once } = await import('node:events');
    const start = performance.now();
    const thread = new Worker(worker, { eval: true, execArgv: [], workerData: { source, entry } });
    try {
      const [response] = await once(thread, 'message');
      const end = performance.now();
      ({ result, times, selection } = response);
      times.roundtrip = end - start;
    } finally {
      await thread.terminate();
    }
  } else {
    if (mode === 'no-wasm') globalThis.WebAssembly = undefined;
    const start = performance.now();
    const api = await import('reactive-md');
    const imported = performance.now();
    if (mode === 'warmed') {
      for (const doc of priming) {
        if (doc === source || !api.compileLocal(doc).ok) throw Error('Invalid warm-up');
      }
    }
    const ready = performance.now();
    result = mode === 'js' ? api.compileLocal(source, undefined, { backend: 'v2' }) : api.compileLocal(source);
    const done = performance.now();
    if (!import.meta.resolve('reactive-md').includes('/node_modules/reactive-md/')) throw Error('Expected an installed SDK');
    times = { import: imported - start, compile: done - ready };
    if (mode !== 'warmed') times.total = done - start;
    // Check selection after the timer, with no dependency on the last-result cache.
    const expected = mode === 'js' || mode === 'no-wasm' ? 'v2' : 'v3';
    const fresh = api.compileLocal(source, undefined, {
      ...(mode === 'js' && { backend: 'v2' }), onBackend: report => { selection = report; },
    });
    const { default: assert } = await import('node:assert/strict');
    assert.equal(selection.backend, expected);
    assert.deepStrictEqual(fresh, result);
  }
  process.stdout.write(serialize({ result, times, selection }));
}

const [before, after, report, countText = '21', path] = process.argv.slice(2);
assert.ok(before && after && report, 'Pass BASE_CONSUMER NEXT_CONSUMER report.json [21] [fixture.md]');
const count = Number(countText);
assert.ok(Number.isSafeInteger(count) && count > 0, 'Sample count must be a positive integer');
const notebook = path === '--p4-notebook';
// The same experiment body as the Demo fixture, without its external theme.
const source = notebook ? mixed(29, true).split('\n\n').slice(1).join('\n\n')
  : path ? readFileSync(path, 'utf8') : mixed(26, true);
if (notebook) {
  assert.equal(source.length, 50_416);
  assert.equal(createHash('sha256').update(source).digest('hex'),
    '935b0b0402f9cb5276b44fbf07bcdf20328d85f64c9f2d6348ecd647bb83b873');
}
const priming = Array.from({ length: 5 }, (_, i) => mixed(i + 1, false));
const quantiles = values => {
  const sorted = values.toSorted((x, y) => x - y);
  return Object.fromEntries((notebook ? [25, 50, 75, 95] : [50, 95]).map(p => [p, +sorted[Math.ceil(p / 100 * sorted.length) - 1].toFixed(2)]));
};
const dirs = [before, after].map(dir => realpathSync(dir));
assert.notEqual(...dirs);
const modes = ['default', 'warmed', 'js', 'no-wasm', 'worker'];
const samples = [];
const candidates = dirs.map(dir => {
  const lock = JSON.parse(readFileSync(resolve(dir, 'package-lock.json'), 'utf8'));
  const info = lock.packages['node_modules/reactive-md'];
  assert.ok(info.integrity && !info.link, 'Expected an npm-installed tarball, not a link');
  assert.ok(info.resolved?.startsWith('file:') && info.resolved.endsWith('.tgz'), 'Expected a local packed tarball');
  const packed = readFileSync(resolve(dir, info.resolved.slice('file:'.length)));
  assert.equal(info.integrity, 'sha512-' + createHash('sha512').update(packed).digest('base64'));
  return { version: info.version, integrity: info.integrity, bytes: packed.length,
    sha256: createHash('sha256').update(packed).digest('hex') };
});
const data = {
  node: process.version, cpu: cpus()[0]?.model, os: platform() + ' ' + release(),
  source: { chars: source.length, sha256: createHash('sha256').update(source).digest('hex') },
  candidates, count, samples,
};
const script = '(' + sample.toString() + ')()';
const worker = '(' + workerMain.toString() + ')()';
const reference = new Map();
let oracle;
for (let i = 0; i < count; i++) {
  for (let j = 0; j < modes.length; j++) {
    const mode = modes[(i + j) % modes.length];
    for (let k = 0; k < dirs.length; k++) {
      const candidate = (k + i + j) % dirs.length;
      const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: dirs[candidate], env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: '1' },
        input: JSON.stringify({ mode, worker, source, priming }),
        timeout: 120_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
      });
      assert.ifError(run.error);
      assert.equal(run.status, 0, run.stderr.toString());
      const { result, times, selection } = deserialize(run.stdout);
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics.slice(0, 3)));
      if (!reference.has(mode)) reference.set(mode, result);
      assert.deepStrictEqual(result, reference.get(mode), 'Full result mismatch: ' + mode);
      // Worker includes session status; compare all IR/diagnostics/recoveries across modes.
      const common = { ok: result.ok, document: result.document, diagnostics: result.diagnostics, recoveries: result.recoveries ?? [] };
      oracle ??= common;
      assert.deepStrictEqual(common, oracle, 'Cross-entry result mismatch: ' + mode);
      samples.push({ candidate, mode, i, ...selection, ...times });
    }
  }
  writeFileSync(report, JSON.stringify(data));
  console.error('Verified ' + samples.length + '/' + (modes.length * dirs.length * count) + ' samples');
}
data.summary = Object.fromEntries(modes.map(mode => [mode, dirs.map((_, candidate) => {
  const rows = samples.filter(s => s.mode === mode && s.candidate === candidate);
  return Object.fromEntries(['import', 'compile', 'total', 'roundtrip'].filter(k => k in rows[0])
    .map(key => [key, quantiles(rows.map(s => s[key]))]));
})]));
writeFileSync(report, JSON.stringify(data, null, 2) + '\n');
console.log(JSON.stringify(data.summary, null, 2));
