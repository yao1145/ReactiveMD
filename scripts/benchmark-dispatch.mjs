/**
 * Alternate clean Node processes for the real synchronous root entry.
 * “compile” starts after import, with no existing module/session/source cache.
 * The optional RMD_V3_CONSUMER points at the npm installation from test:boundary.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const worker = process.argv[2] === '--sample';
if (worker) {
  const [, , , version, file, auditRoute] = process.argv;
  const source = readFileSync(file, 'utf8');
  const consumer = process.env.RMD_V3_CONSUMER;
  let specifier = 'reactive-md';
  if (consumer) {
    const directory = resolve(consumer, 'node_modules/reactive-md');
    const entry = JSON.parse(readFileSync(resolve(directory, 'package.json'), 'utf8')).exports['.'];
    specifier = pathToFileURL(resolve(directory, typeof entry === 'string' ? entry : entry.import)).href;
  }
  // Both hosts call exactly compileLocal(source). The JS host lacks Wasm;
  // neither bypasses the default publication path by passing extra options.
  if (version === 'js') globalThis.WebAssembly = undefined;
  const started = performance.now();
  const { compileLocal } = await import(specifier);
  const before = performance.now();
  const result = compileLocal(source);
  const end = performance.now();
  let route;
  if (auditRoute === 'audit') {
    const reports = [];
    const probe = compileLocal(source, undefined, { onBackend: info => reports.push(info) });
    assert.equal(reports.length, 1);
    assert.equal(reports[0].backend, version === 'js' ? 'v2' : 'v3');
    assert.deepStrictEqual(result, probe);
    route = reports[0].route;
  }
  // Compare every property, including undefined, -0 and diagnostics. Property
  // insertion order is immaterial and canonicalization is outside the timer.
  const hash = createHash('sha256');
  function visit(value) {
    if (value === null || typeof value !== 'object') {
      hash.update(typeof value + ':' + (Object.is(value, -0) ? '-0' : JSON.stringify(value)) + ';');
      return;
    }
    hash.update(Array.isArray(value) ? '[' : '{');
    for (const key of Object.keys(value).sort()) { hash.update(JSON.stringify(key)); visit(value[key]); }
    hash.update(Array.isArray(value) ? ']' : '}');
  }
  visit(result);
  console.log(JSON.stringify({ import: before - started, compile: end - before, total: end - started,
    route, digest: hash.digest('hex'), ok: result.ok, diagnostics: result.diagnostics.length }));
} else {
  const rounds = Number(process.argv[2] ?? 21);
  assert.ok(Number.isSafeInteger(rounds) && rounds > 0);
  const files = process.argv.slice(3);
  assert.ok(files.length, 'Usage: node scripts/benchmark-dispatch.mjs 21 path/to/document.md ...');
  const runner = fileURLToPath(import.meta.url);
  function summarize(samples) {
    return Object.fromEntries(['import', 'compile', 'total'].map(key => {
      const sorted = samples.map(s => s[key]).sort((a, b) => a - b);
      return [key, [0.5, 0.95].map(q => Number(sorted[Math.ceil(sorted.length * q) - 1].toFixed(2)))];
    }));
  }
  for (const file of files) {
    const runs = { js: [], auto: [] };
    let digest;
    for (let i = 0; i < rounds; i++) {
      for (const engine of i % 2 ? ['auto', 'js'] : ['js', 'auto']) {
        const result = spawnSync(process.execPath, [runner, '--sample', engine, resolve(file), i === 0 ? 'audit' : 'timed'], {
          windowsHide: true, encoding: 'utf8', timeout: 120_000,
        });
        assert.ifError(result.error);
        assert.equal(result.status, 0, result.stderr);
        const sample = JSON.parse(result.stdout);
        digest ??= sample.digest;
        assert.equal(sample.digest, digest, 'Different IR or diagnostics for ' + file);
        runs[engine].push(sample);
      }
    }
    const { ok, route, diagnostics } = runs.auto[0];
    console.log(JSON.stringify({ file, codeUnits: readFileSync(file, 'utf8').length, ok, diagnostics, digest,
      rounds, unit: 'ms', quantiles: ['P50', 'P95'], route,
      js: summarize(runs.js), auto: summarize(runs.auto), ...(process.env.RMD_V3_RAW && { runs }) }));
  }
}
