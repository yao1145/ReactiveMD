import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import react from '@vitejs/plugin-react';
import { build } from 'vite';

const { values } = parseArgs({ options: {
  baseline: { type: 'string' },
  candidate: { type: 'string', default: 'dist-library' },
  edits: { type: 'string', default: '15' },
  'worker-only': { type: 'boolean' },
  output: { type: 'string', default: 'artifacts/perf-control-edits/results.json' },
} });
assert.ok(values.baseline, 'Pass --baseline with a saved dist-library directory');
const edits = Number(values.edits);
assert.ok(Number.isSafeInteger(edits) && edits > 0 && edits <= 100);
const root = resolve('artifacts/perf-control-edits');
const libraries = { before: values.baseline, after: values.candidate };
const cases = [
  { controls: 1000, grows: false, navigate: false },
  { controls: 1000, grows: true, navigate: false },
  { controls: 5000, grows: false, navigate: false },
  { controls: 5000, grows: true, navigate: false },
  { controls: 5000, grows: true, navigate: true },
  { controls: 5000, grows: true, navigate: true, worker: true },
].filter(fixture => !values['worker-only'] || fixture.worker);

for (const [variant, library] of Object.entries(libraries)) {
  await build({
    configFile: false,
    plugins: [react()],
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'error',
    resolve: { alias: [
      { find: /^reactive-md$/, replacement: resolve(library, 'reactive-md.js') },
      { find: /^reactive-md\/react$/, replacement: resolve(library, 'reactive-md-react.js') },
      { find: /^reactive-md\/styles\.css$/, replacement: resolve(library, 'reactive-md.css') },
    ] },
    build: {
      outDir: resolve(root, `browser-${variant}`),
      lib: {
        entry: resolve('scripts/benchmark-stages/control-edits.tsx'),
        formats: ['iife'], name: 'ControlEditBenchmark', fileName: () => 'benchmark.js', cssFileName: 'benchmark',
      },
    },
  });
}

function summarize(samples) {
  return Object.fromEntries(Object.keys(samples[0]).map(key => {
    const sorted = samples.map(sample => sample[key]).sort((left, right) => left - right);
    return [key, { median: sorted[Math.ceil(edits * .5) - 1], p95: sorted[Math.ceil(edits * .95) - 1] }];
  }));
}

const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL ?? 'msedge' });
try {
  const results = [];
  for (const [index, fixture] of cases.entries()) {
    const variants = {};
    for (const variant of index % 2 ? ['after', 'before'] : ['before', 'after']) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      try {
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const bundle = resolve(root, `browser-${variant}`);
        await page.addStyleTag({ path: resolve(bundle, 'benchmark.css') });
        await page.addScriptTag({ path: resolve(bundle, 'benchmark.js') });
        assert.deepEqual(errors, []);
        const workerCode = fixture.worker ? await readFile(resolve(bundle, 'benchmark.js'), 'utf8') : undefined;
        const samples = await page.evaluate(({ controls, grows, navigate, edits, workerCode }) =>
          window.measureControlEdits(controls, edits, grows, navigate, workerCode), { ...fixture, edits, workerCode });
        assert.equal(samples.length, edits);
        assert.deepEqual(errors, []);
        variants[variant] = { summary: summarize(samples), samples };
      } finally {
        await page.close();
      }
    }
    results.push({ ...fixture, variants });
    console.log(JSON.stringify({ ...fixture, before: variants.before.summary, after: variants.after.summary }));
  }
  const output = resolve(values.output);
  await mkdir(resolve(output, '..'), { recursive: true });
  await writeFile(output, JSON.stringify({ node: process.version, cpu: cpus()[0]?.model,
    browser: browser.version(), edits, warmups: 5, results }, null, 2) + '\n');
} finally {
  await browser.close();
}
