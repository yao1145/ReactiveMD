import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { analyzeLocalSource, renameLocalBinding } from 'reactive-md/authoring';
import { createCompilerV3Session } from 'reactive-md/compiler/v3';
import { createLocalRuntime } from 'reactive-md';
import { oracle } from './check.mjs';
import { edits, options } from './shared.mjs';

// Bounded snapshot oracle: collect each distinct long input once in a fresh
// explicit JS session. The incremental session sees all revisions in order.
export async function verifyLongRename(editsCount, save) {
  const sections = Array.from({ length: 28 }, (_, i) => [
    '## 方案 ' + i + ' 🧾',
    'Discount {{ rate }}%; comparison {{ price * (1 - rate / 100) }}.',
    '| Input | Previous |\n|:------|---------:|\n| Discount | {{ rate }} |',
    ('The comparison is a local estimate, updated by the same selector. ').repeat(27),
  ].join('\n\n'));
  const source = [edits.single, ...sections].join('\n\n').replaceAll('\n', '\r\n');
  assert.ok(source.length >= 50000, 'Expected a long mixed document');
  const rename = renameLocalBinding(source, 'rate', 'memberRate', options);
  assert.equal(rename.edits.length, 2 + 3 * sections.length);
  assert.equal(renameLocalBinding(rename.source, 'memberRate', 'rate', options).source, source);
  const broken = rename.source.replace('bind="memberRate"', 'bind="otherRate"');
  const shifted = '前言 🧾\r\n\r\n' + rename.source;
  const variants = [source, rename.source, broken, shifted];
  const expected = variants.map(text => oracle(text));
  assert.deepEqual(expected.map(item => item.result.ok), [true, true, false, true]);
  for (const { result } of expected) {
    if (!result.ok) continue;
    const runtime = createLocalRuntime(result.document);
    try {
      assert.equal(runtime.evaluate('total'), 170);
      assert.deepEqual(runtime.set(result.document.nodes.find(node => node.name === 'discount-selector'), 20), []);
      assert.equal(runtime.evaluate('total'), 160);
    } finally { runtime.dispose(); }
  }
  const sequence = [0, 1, 2, 1, 3, 1];
  const started = Date.now();
  const report = { sourceLength: source.length, referencesChanged: rename.edits.length,
    method: 'Single V3 session, four finite fresh V2 oracles, full result and author analysis. Two forced GC turns, including reference snapshots.',
    edits: 0, invalid: 0, comparisons: 0, routes: {}, checkpoints: [], sessions: 1 };
  const session = createCompilerV3Session();
  async function measure() {
    await turn(); globalThis.gc();
    await turn(); globalThis.gc();
    return process.memoryUsage().heapUsed;
  }
  function verify(edit) {
    const index = sequence[edit % sequence.length];
    const text = variants[index];
    const result = session.compileShared(text, options, 'final', true);
    const analysis = analyzeLocalSource(text, options, {
      ...(result.ok ? { document: result.document } : {}), diagnostics: false,
    });
    assert.deepStrictEqual(result, expected[index].result);
    assert.deepStrictEqual(analysis, expected[index].analysis);
    assert.equal(session.stats.backend, 'v3');
    const route = session.stats.route;
    report.routes[route] = (report.routes[route] ?? 0) + 1;
    if (!result.ok) report.invalid++;
    report.comparisons++;
    report.edits = edit;
  }
  try {
    for (let i = 0; i <= editsCount; i++) {
      verify(i);
      if (i % 500 && i !== editsCount && i !== editsCount / 2) continue;
      const row = { edit: i, heapUsed: await measure(), parse: session.stats.parse?.entries,
        semantic: session.stats.semantic?.entries, elapsedMs: Date.now() - started };
      report.checkpoints.push(row);
      save(report);
      console.log('Selector rename:', i, 'edits /', report.invalid, 'expected errors in', row.elapsedMs, 'ms');
    }
    assert.equal(report.comparisons, editsCount + 1);
    report.status = 'passed';
  } finally {
    session.dispose();
    report.afterDispose = await measure();
    report.status ??= 'failed';
    save(report);
  }
}
