import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { exported, identify } from './compiler-soak-package.mjs';

const { createLocalCompileSession } = await import(exported('reactive-md'));
const { createCompilerV2CompileSession } = await import(exported('reactive-md/compiler/v2'));

// Adversarial small input: exceed the semantic LRU before halfway, then
// continue to insert misses and verify that eviction preserves semantics.
assert.equal(typeof globalThis.gc, 'function', 'Run with node --expose-gc');
const output = resolve(process.argv[2] ?? 'artifacts/compiler-soak/churn.json');
const report = { ...identify(), started: new Date().toISOString(), node: process.version, capacity: 16_384,
  comparisons: 0, edits: 0, checkpoints: [] };
async function heap() {
  await turn();
  globalThis.gc();
  await turn();
  globalThis.gc();
  return process.memoryUsage().heapUsed;
}
function input(i) {
  return '<slider bind="n" label="N" initial="2" min="0" max="100">\n\n'
    + 'Values {{ n * ' + i + ' }}, {{ n + ' + i + ' }} and {{ n - ' + i + ' }}.\n\n'
    + 'Reference [item][r].\n\n[r]: https://example.org';
}
const session = createLocalCompileSession();
function verify(i) {
  const source = input(i);
  const result = session.compileShared(source, {}, 'final', true);
  assert.ok(result.ok);
  assert.equal(session.stats.backend, 'v3');
  const fresh = createCompilerV2CompileSession();
  try { assert.deepStrictEqual(result, fresh.compile(source, {}, 'final')); }
  finally { fresh.dispose(); }
  report.comparisons++;
}
try {
  for (let i = 0; i <= 10_000; i++) {
    verify(i);
    report.edits = i;
    if (i % 500 !== 0) continue;
    const entries = session.stats.semantic?.entries;
    assert.ok(entries > 0 && entries <= report.capacity);
    if (i >= 5_000) assert.equal(entries, report.capacity);
    const row = { edit: i, semantic: entries, parse: session.stats.parse?.entries, heapUsed: await heap() };
    report.checkpoints.push(row);
    console.log(i, row.semantic, row.heapUsed);
  }
  // Revisit an evicted expression and ensure a fresh compilation, not stale state.
  verify(1);
  assert.ok(session.stats.semantic.expressionsCompiled > 0);
  session.clear();
  report.clearedHeapUsed = await heap();
  verify(0);
  assert.ok(session.stats.semantic.entries < 100);
  report.status = 'passed';
} finally {
  session.dispose();
  report.disposedHeapUsed = await heap();
  report.finished = new Date().toISOString();
  report.status ??= 'failed';
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
}
