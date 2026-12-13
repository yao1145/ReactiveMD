import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { createLocalConfig } from 'reactive-md/sdk';
import { createLocalCompileSession } from 'reactive-md/compiler/session';
import { createCompilerV2CompileSession } from 'reactive-md/compiler/v2';
const rounds = Number(process.argv[2] ?? 21);
assert.ok(Number.isSafeInteger(rounds) && rounds > 0);
const paths = process.argv.slice(3);
const references = paths[0] === '--references';
if (references) paths.shift();
if (!paths.length) paths.push(references ? 'generated:references' : 'artifacts/mixed-refs.md');

// Load the same TypeScript manifests as the browser fixture before timing.
const server = await createServer({
  configFile: false, server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  resolve: { alias: { 'reactive-md/sdk': fileURLToPath(import.meta.resolve('reactive-md/sdk')) } },
});
let options;
try {
  const { rating, note } = await server.ssrLoadModule('/examples/component-package/src/manifests.ts');
  // Reuse a validated, immutable SDK registry just like a live Worker scope;
  // mutable structured clones would charge full registry validation per keypress.
  const config = createLocalConfig({ components: [rating, note] });
  options = { config, strict: true, markdownBreaks: true, enableCss: true,
    enableJavaScript: false, enableExtendedHtml: false };
} finally {
  await server.close();
}

// node scripts/benchmark-compiler-v3-edits.mjs 21 --references [mixed.md]
// Keep the original replay intact. Distinguish a destination edit from
// invalidating the winning definition, which can affect every use at once.
const definition = '[source]: https://example.com "Source"';
function referenceFixture() {
  const groups = Array.from({ length: 26 }, (_, i) => [
    '## Experiment ' + i,
    'A **local** document combines observations and reusable interactive controls. '.repeat(5),
    '<slider bind="gain' + i + '" label="Gain" initial="2" min="0" max="100">',
    'Signal {{ gain' + i + ' * 5 }}.',
    'A [cross reference][source] remains valid when defined after the whole document.',
  ].join('\n\n'));
  return [...groups, definition].join('\n\n');
}

function referenceRevisions(source) {
  assert.ok(source.includes(definition), 'Expected the [source] definition in the mixed fixture');
  const url = '[source]: https://alternate.com "Changed"';
  const duplicate = '[Source]: https://second.org "Other"';
  const cases = [
    ['open', definition], ['url', url], ['invalid', url + '-new'], ['repair', url],
    ['duplicate-add', url + '\n\n' + duplicate],
    ['winner-invalid', url + '-new\n\n' + duplicate],
    ['winner-repair', url + '\n\n' + duplicate],
    ['swap', duplicate + '\n\n' + url],
    ['rename-second', duplicate + '\n\n' + url.replace('[source]', '[other]')],
    ['remove-second', url], ['rename-label', url.replace('[source]', '[renamed]')],
    ['repair-label', definition],
    ['append', definition + '\n\n## Extra\n\nFirst\n\nSecond\n\nThird'],
    ['reorder', definition + '\n\n## Extra\n\nSecond\n\nFirst\n\nThird'],
    ['delete', definition + '\n\n## Extra\n\nFirst\n\nThird'],
  ];
  const rows = cases.map(([kind, line]) => ({ kind, source: source.replace(definition, line) }));
  rows.push({ kind: 'cached', source: rows.at(-1).source });
  return rows;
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
    change('attribute', `label="${label}"`, `label="${label}${char}"`);
  }
  change('text', title, title + '🎯');
  change('text', title + '🎯', title + '焦点');
  const expressions = mixed
    ? ['gain0 * 5', 'gain0 * 3', 'gain1 * 3', 'unknownGain * 3', 'gain2 * 3']
    : macro
      ? ['{{ 12.5 }}', '{{ 13.5 }}', '{{ unitPrice * 30 }}', '{{ missing * 30 }}', '{{ unitPrice * 20 }}']
      : ['first + last', 'first + last * 2', 'first + row5 * 2', 'first + missing * 2', 'first + row8 * 2'];
  for (let i = 1; i < expressions.length; i++) {
    change(i === 3 ? 'error' : i === 4 ? 'repair' : 'semantic', expressions[i - 1], expressions[i]);
  }
  if (mixed) change('structure', /^\[[^\]]+\]:\s*[^\r\n]+/m, '$&-new');
  change('structure', /\s*$/, '\n\n## Extra\n\nFirst\n\nSecond\n\nFinal');
  change('structure', 'First\n\nSecond', 'Second\n\nFirst');
  change('structure', '\n\nSecond', '');
  rows.push({ kind: 'cached', source });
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
        if (session.stats.wasm) {
          const { mode, compiledCharacters, reusedBlocks, semanticTasks, stages } = session.stats;
          const { reusedRecords, transferredCodeUnits } = session.stats.wasm;
          row.work = { mode, route: session.stats.route, compiledCharacters, reusedBlocks, reusedRecords, transferredCodeUnits, stages,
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
    const percentile = p => Number(values[Math.ceil(values.length * p) - 1].toFixed(name === 'cached' ? 4 : 2));
    return [name, { p50: percentile(0.5), p95: percentile(0.95) }];
  }));
}

for (const path of paths) {
  const source = path === 'generated:references' ? referenceFixture() : readFileSync(path, 'utf8');
  const rows = references ? referenceRevisions(source) : revisions(source);
  const reference = createCompilerV2CompileSession();
  const expected = rows.map(row => {
    reference.clear();
    return reference.compileShared(row.source, options, 'final');
  });
  reference.dispose();
  const engines = { v2: createCompilerV2CompileSession, v3: createLocalCompileSession };
  const probe = engines.v3();
  assert.equal(probe.stats.backend, 'v3', 'Default backend fell back; refusing to label it V3');
  probe.dispose();
  const samples = () => Object.fromEntries(['open', 'first', 'openAndFirst', ...rows.map(row => row.kind)]
    .map(kind => [kind, []]));
  const runs = { v2: samples(), v3: samples() };
  for (let round = -2; round < rounds; round++) {
    for (const name of round % 2 ? ['v3', 'v2'] : ['v2', 'v3']) {
      measure(engines[name], rows, round === -1 ? expected : undefined, round >= 0 ? runs[name] : undefined);
    }
  }
  console.log(JSON.stringify({ path, rounds, edits: rows.length - 2, unit: 'ms',
    ...(process.env.RMD_V3_RAW && { samples: runs }),
    v2: summarize(runs.v2), v3: summarize(runs.v3), work: rows.map(row => references ? { kind: row.kind, ...row.work } : row.work) }));
}
