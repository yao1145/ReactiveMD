import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { createLocalConfig } from 'reactive-md/sdk';
import { readLocalCompileOptions } from '../artifacts/compiler-v3/assembly.js';
import { createLocalCompileSession } from '../artifacts/compiler-v3/compiler-v2.js';
import { createCompilerV3Session } from '../artifacts/compiler-v3/compiler-v3.js';

const wasm = new WebAssembly.Module(readFileSync(new URL('../artifacts/compiler-v3/compiler-v3.wasm', import.meta.url)));
const rounds = Number(process.argv[2] ?? 21);
assert.ok(Number.isSafeInteger(rounds) && rounds > 0);
const paths = process.argv.slice(3);
if (!paths.length) paths.push('artifacts/mixed-refs.md');

// Load the same TypeScript manifests as the browser fixture before timing.
const server = await createServer({
  configFile: false, server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  resolve: { alias: { 'reactive-md/sdk': fileURLToPath(import.meta.resolve('reactive-md/sdk')) } },
});
let options;
try {
  const { rating, note } = await server.ssrLoadModule('/examples/component-package/src/manifests.ts');
  const config = structuredClone(createLocalConfig({ components: [rating, note] }));
  const checked = readLocalCompileOptions({ config });
  assert.ok(checked.ok, checked.message);
  options = { config: checked.config, strict: true, markdownBreaks: true, enableCss: true,
    enableJavaScript: false, enableExtendedHtml: false };
} finally {
  await server.close();
}

function revisions(source) {
  const rows = [{ kind: 'open', source }];
  function change(kind, from, to) {
    const next = source.replace(from, to);
    assert.notEqual(next, source, 'Missing edit target ' + from);
    source = next;
    rows.push({ kind, source });
  }
  const mixed = source.includes('Interactive science notebook');
  const macro = source.includes('全语法压力文档');
  let title = mixed ? 'science notebook' : macro ? '全语法压力文档' : 'Budget';
  for (const char of '你好连续编辑') {
    change('text', title, title + char);
    title += char;
  }
  for (const char of '调节值') {
    const label = source.match(/<slider [^>]*?label="([^"]+)"/)?.[1];
    assert.ok(label, 'Expected a labelled slider');
    change('text', `label="${label}"`, `label="${label}${char}"`);
  }
  change('text', title, title + '🎯');
  change('text', title + '🎯', title + '焦点');
  const expressions = mixed
    ? ['gain0 * 5', 'gain0 * 3', 'gain1 * 3', 'unknownGain * 3', 'gain2 * 3']
    : macro
      ? ['{{ 12.5 }}', '{{ 13.5 }}', '{{ unitPrice * 30 }}', '{{ missing * 30 }}', '{{ unitPrice * 20 }}']
      : ['first + last', 'first + last * 2', 'first + row5 * 2', 'first + missing * 2', 'first + row8 * 2'];
  for (let i = 1; i < expressions.length; i++) change('semantic', expressions[i - 1], expressions[i]);
  if (mixed) change('structure', /^\[[^\]]+\]:\s*[^\r\n]+/m, '$&-new');
  change('structure', /\s*$/, '\n\n## Extra\n\nFirst\n\nSecond\n\nFinal');
  change('structure', 'First\n\nSecond', 'Second\n\nFirst');
  change('structure', '\n\nSecond', '');
  return rows;
}

function measure(create, rows, reference, samples) {
  const started = performance.now();
  const session = create();
  try {
    for (const [i, row] of rows.entries()) {
      const before = i ? performance.now() : started;
      const result = session.compileShared(row.source, options, 'final', Boolean(reference));
      const end = performance.now();
      if (reference) {
        assert.deepStrictEqual(result, reference[i], 'Revision ' + i);
        if (session.backendStats) {
          const { mode, compiledCharacters, reusedBlocks, semanticTasks, stages } = session.stats;
          const { reusedRecords, transferredCodeUnits } = session.backendStats;
          row.work = { mode, compiledCharacters, reusedBlocks, reusedRecords, transferredCodeUnits, stages,
            evaluated: semanticTasks?.evaluated, reused: semanticTasks?.reused };
        }
      }
      if (samples) {
        samples[row.kind].push(end - before);
        if (i === 1) {
          samples.first.push(end - before);
          samples.openAndFirst.push(end - started);
        }
      }
    }
  } finally {
    session.dispose();
  }
}

function summarize(samples) {
  return Object.fromEntries(Object.entries(samples).map(([name, values]) => {
    values = values.toSorted((a, b) => a - b);
    const percentile = p => Number(values[Math.ceil(values.length * p) - 1].toFixed(2));
    return [name, { p50: percentile(0.5), p95: percentile(0.95) }];
  }));
}

for (const path of paths) {
  const rows = revisions(readFileSync(path, 'utf8'));
  const reference = createLocalCompileSession();
  const expected = rows.map(row => {
    reference.clear();
    return reference.compileShared(row.source, options, 'final');
  });
  reference.dispose();
  const engines = { v2: createLocalCompileSession, v3: () => createCompilerV3Session(wasm) };
  const samples = () => ({ open: [], first: [], openAndFirst: [], text: [], semantic: [], structure: [] });
  const runs = { v2: samples(), v3: samples() };
  for (let round = -2; round < rounds; round++) {
    for (const name of round % 2 ? ['v3', 'v2'] : ['v2', 'v3']) {
      measure(engines[name], rows, round === -1 ? expected : undefined, round >= 0 ? runs[name] : undefined);
    }
  }
  console.log(JSON.stringify({ path, rounds, edits: rows.length - 1, unit: 'ms',
    ...(process.env.RMD_V3_RAW && { samples: runs }),
    v2: summarize(runs.v2), v3: summarize(runs.v3), work: rows.map(row => row.work) }));
}
