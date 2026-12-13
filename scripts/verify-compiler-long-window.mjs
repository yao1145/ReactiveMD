import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';
import { exported, identify } from './compiler-soak-package.mjs';

const { createLocalCompileSession } = await import(exported('reactive-md'));
const { createCompilerV2CompileSession } = await import(exported('reactive-md/compiler/v2'));

// An additional long-document check, not a keyboard or rendering benchmark.
// Compile every unique input in a fresh JS session once, outside the V3
// revision chain. A finite oracle bounds the reference's own retained heap.
assert.equal(typeof globalThis.gc, 'function', 'Run with node --expose-gc');
const edits = Number(process.argv[2] ?? 10_000);
assert.ok(Number.isSafeInteger(edits) && edits > 0);
const output = resolve(process.argv[3] ?? 'artifacts/compiler-soak/long.json');
const options = { strict: true, markdownBreaks: true };
const intro = 'Observation follows ';
const groups = Array.from({ length: 32 }, (_, i) => [
  '## Experiment ' + i,
  '<slider bind="count' + i + '" label="Sample ' + i + '" initial="2" min="0" max="100">',
  'Result {{ count' + i + ' * 2 }} and [methods][ref].',
  'Sample series ' + i + ': ' + 'The filtered signal was compared with the stable baseline for the matching time interval. '.repeat(13),
  '| Field | Reading |\n| :---- | ------: |\n| alpha | ' + i + ' |\n| beta | {{ count' + i + ' }} |',
  '- fresh reading\n- reference reading\n- delta',
].join('\n\n'));
const brief = [intro + '00000.', '# Repeated analysis', ...groups, '[ref]: https://example.org/base'].join('\n\n');
const initial = brief + '\n\n' + 'p'.repeat(Math.max(0, 50_000 - brief.length - 2));
const variants = [initial];
for (const [from, to] of [
  ['00000.', '00000. 🧪'],
  ['Sample 16"', 'Sample 16A"'],
  ['count12 * 2', 'count12 * 7'],
  ['alpha | 26', 'alpha | 26.75'],
  ['reference reading', 'reference reading with notes'],
  ['Experiment 30', 'Experiment 30 repeated'],
  ['example.org/base', 'example.org/next'],
]) variants.push(variants.at(-1).replace(from, to));
// Go out and back. Each adjacent pair differs by just one local edit,
// including the boundary between the final undo and the next cycle.
const forward = [...variants.keys()];
const sequence = [...forward, ...forward.slice(1, -1).reverse()];
assert.equal(new Set(variants).size, variants.length);
const expected = variants.map(source => {
  const fresh = createCompilerV2CompileSession();
  try {
    const result = fresh.compile(source, options, 'final');
    assert.ok(result.ok, JSON.stringify(result.diagnostics));
    return result;
  } finally { fresh.dispose(); }
});
const report = { ...identify(), started: new Date().toISOString(), node: process.version,
  method: 'One local V3 session; separate fresh V2 oracle per distinct source, retained for exact deep comparison. Two explicit GC turns, host includes oracle.',
  initialChars: initial.length, blocks: expected[0].document.nodes.length, sliders: groups.length,
  distinctOracles: expected.length, sequence, edits: 0, comparisons: 0, routes: {}, checkpoints: [] };
const session = createLocalCompileSession();
async function heap() {
  await turn(); globalThis.gc();
  await turn(); globalThis.gc();
  return process.memoryUsage().heapUsed;
}
function verify(i) {
  const index = sequence[i % sequence.length];
  const actual = session.compileShared(variants[index], options, 'final', true);
  assert.equal(session.stats.backend, 'v3');
  assert.deepStrictEqual(actual, expected[index]);
  report.comparisons++;
  report.routes[session.stats.route] = (report.routes[session.stats.route] ?? 0) + 1;
}
await mkdir(dirname(output), { recursive: true });
const save = () => writeFile(output, JSON.stringify(report, null, 2) + '\n');
try {
  for (let i = 0; i <= edits; i++) {
    verify(i);
    report.edits = i;
    if (i % 500 !== 0 && i !== edits) continue;
    const row = { edit: i, heapUsed: await heap(), semantic: session.stats.semantic?.entries,
      parse: session.stats.parse?.entries };
    report.checkpoints.push(row);
    console.log(i, report.initialChars, row.heapUsed, row.semantic, row.parse);
    await save();
  }
  assert.equal(report.comparisons, edits + 1);
  const steady = report.checkpoints.filter(row => row.edit >= edits / 2);
  const sizes = steady.map(row => row.heapUsed);
  report.postWarmup = { session: { startEdit: steady[0].edit, startBytes: sizes[0],
    endBytes: sizes.at(-1), deltaBytes: sizes.at(-1) - sizes[0],
    rangeBytes: Math.max(...sizes) - Math.min(...sizes) } };
  report.status = 'passed';
} finally {
  session.dispose();
  report.disposedHeapUsed = await heap();
  report.finished = new Date().toISOString();
  report.status ??= 'failed';
  await save();
}
