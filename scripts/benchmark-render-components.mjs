#!/usr/bin/env node
// Component render benchmark: measures source-to-DOM cost for the default
// component set through each checkout's React document entry.
// Use --all-builtins for the extended matrix (structural children are timed in their parents).
// Use --validate for a fixture smoke test or --compile to time compilation
// separately from runtime creation and React.
// --baseline-root=<checkout> adds an A/B run; --baseline-version=v2 compares
// two V2 checkouts instead of V2 against V1.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'vite';
import { javascriptCompilerPath, externalBaselineEngine, usesCanonicalReactCompiler } from './benchmark-compiler-checkout.mjs';

const scriptRoot = fileURLToPath(new URL('..', import.meta.url));
const option = name => process.argv.slice(2).find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const candidate = resolve(option('candidate-root') ?? scriptRoot);
const baseline = option('baseline-root') ? resolve(option('baseline-root')) : undefined;
const baselineVersion = externalBaselineEngine(baseline, candidate, option('baseline-version'));
const samples = Number(option('samples') ?? 3);
assert.ok(Number.isSafeInteger(samples) && samples > 0, '--samples must be a positive integer');
const channel = process.env.PLAYWRIGHT_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined);

const control = (tag, index, extra = '') => `<${tag} bind="v${index}" label="${tag} ${index}"${extra}>`;
const repeat = (count, make) => Array.from({ length: count }, (_, index) => make(index)).join('\n\n');

function tableBody(count, cell) {
  return Array.from({ length: count }, (_, index) => cell(index)).join('\n');
}

/** Return the rendered source plus the DOM expectations for one case. */
function fixture(kind, count) {
  switch (kind) {
    case 'markdown':
      return { source: repeat(count, index => `Paragraph ${index} with **bold** and _emphasis_ text.`),
        selector: 'p', expect: count, text: `Paragraph ${count - 1}` };
    case 'textarea':
      return { source: repeat(count, index => control('textarea', index, ' rows="3" initial="Notes"')),
        selector: 'textarea', expect: count };
    case 'choices':
    case 'radio-group':
    case 'multi-select':
    case 'quiz':
      return { source: repeat(count, index => (kind === 'quiz'
        ? `<quiz label="quiz ${index}" answer="b">` : control(kind, index)) + '\n'
          + `<option value="a">Alpha</option>\n<option value="b">Beta</option>\n</${kind}>`),
        selector: `.local-${kind}`, expect: count, text: `${kind} ${count - 1}` };
    case 'timer':
    case 'counter':
    case 'progress':
      return { source: repeat(count, index => kind === 'progress'
        ? `<progress label="progress ${index}" value="35">`
        : control(kind, index, kind === 'timer' ? ' duration="60"' : ' initial="2"')),
        selector: `.local-${kind}`, expect: count, text: `${kind} ${count - 1}` };
    case 'checklist':
      return { source: repeat(count, index => control(kind, index) + '\n- [x] First\n- [ ] Second\n</checklist>'),
        selector: '.local-checklist', expect: count, text: `checklist ${count - 1}` };
    case 'anchor-jump':
      return { source: repeat(count, index => `<jump to="target-${index}">Jump ${index}</jump>\n\n<anchor id="target-${index}">`),
        selector: '.local-jump', expect: count, text: `Jump ${count - 1}`,
        additional: [['.local-anchor', count]] };
    case 'text':
    case 'tooltip':
      return { source: repeat(count, index => `<${kind} ${kind === 'text' ? 'color="#000000"' : 'text="Tooltip detail"'}>Content ${index}</${kind}>`),
        selector: `.local-${kind}`, expect: count, text: `Content ${count - 1}` };
    case 'section':
    case 'grid':
      return { source: repeat(count, index => kind === 'section' ? `<section color="#000000">\nLayout ${index}.\n</section>`
        : `<grid>\n<card>\nLayout ${index}.\n</card>\n</grid>`),
        selector: `.local-${kind}`, expect: count, text: `Layout ${count - 1}` };
    case 'if-else':
      return { source: '<number bind="state" label="State" initial="1">\n\n'
          + repeat(count, index => `<if when="{{ state > 0 }}">\nShown ${index}.\n</if>\n<else>\nHidden.\n</else>`),
        selector: '.local-if:not(.local-else)', expect: count, text: `Shown ${count - 1}`,
        additional: [['.local-else[hidden]', count]] };
    case 'validation':
      return { source: '<number bind="state" label="State" initial="1">\n\n'
          + repeat(count, index => `<validation when="{{ state < 0 }}" fields="state" message="Problem ${index}">`),
        selector: '.local-validation-hint', expect: count, text: `Problem ${count - 1}` };
    case 'data-table':
      return { source: repeat(count, index => `<data-table label="Data ${index}" rows="{{ ['Jan', 'Feb', 'Mar'] }}" key="{{ item }}" max-rows="3">\n`
          + '<column label="Month" value="{{ item }}">\n<column label="Fee" value="{{ index * 100 + 100 }}">\n</data-table>'),
        selector: '.local-data-table', expect: count, text: 'Feb' };
    case 'slider':
      return { source: repeat(count, index => control('slider', index, ' initial="2" min="0" max="100"')),
        selector: '[data-rmd-slider="arc"]', expect: count, text: `slider ${count - 1}` };
    case 'number':
      return { source: repeat(count, index => control('number', index, ' initial="2" min="0" max="100"')),
        selector: '[data-rmd-component="number"]', expect: count, text: `number ${count - 1}` };
    case 'input':
      return { source: repeat(count, index => control('input', index, ` initial="value ${index}"`)),
        selector: '[data-rmd-component="input"]', expect: count, text: `input ${count - 1}` };
    case 'select':
      return { source: repeat(count, index => `${control('select', index, ' initial="a"')}\n` +
          '<option value="a">Alpha</option>\n<option value="b">Beta</option>\n</select>'),
        selector: '.local-select', expect: count, text: `select ${count - 1}` };
    case 'toggle':
      return { source: repeat(count, index => control('toggle', index, ' initial="true"')),
        selector: '[data-rmd-component="toggle"]', expect: count, text: `toggle ${count - 1}` };
    case 'checkbox':
      return { source: repeat(count, index => control('checkbox', index)),
        selector: '[data-rmd-component="checkbox"]', expect: count, text: `checkbox ${count - 1}` };
    case 'date':
      return { source: repeat(count, index => control('date', index)),
        selector: '.local-date', expect: count };
    case 'range-slider':
      return { source: repeat(count, index => `<range-slider bind-start="lo${index}" bind-end="hi${index}" label="range-slider ${index}">`),
        selector: '.local-range-slider', expect: count, text: `range-slider ${count - 1}` };
    case 'panel':
      return { source: repeat(count, index => `<panel title="panel ${index}">\nPanel body ${index}.\n</panel>`),
        selector: '.local-panel', expect: count, text: `panel ${count - 1}` };
    case 'card':
      return { source: repeat(count, index => `<card title="card ${index}">\nCard body ${index}.\n</card>`),
        selector: '.local-card', expect: count, text: `card ${count - 1}` };
    case 'tabs':
      return { source: repeat(count, index => `<tabs label="tabs ${index}">\n` +
          `<tab label="One">First ${index}.</tab>\n<tab label="Two">Second.</tab>\n<tab label="Three">Third.</tab>\n</tabs>`),
        selector: '[role="tablist"]', expect: count, text: `tabs ${count - 1}` };
    case 'badge':
      return { source: repeat(count, index => `<badge tone="success">badge ${index}</badge>`),
        selector: '.local-badge', expect: count, text: `badge ${count - 1}` };
    case 'alert':
      return { source: repeat(count, index => `<alert title="alert ${index}">\nAlert body.\n</alert>`),
        selector: '.local-alert', expect: count, text: `alert ${count - 1}` };
    case 'steps':
      return { source: repeat(count, index => `<steps label="steps ${index}">\n` +
          `<step label="One">First ${index}.</step>\n<step label="Two">Second.</step>\n<step label="Three">Third.</step>\n</steps>`),
        selector: '.local-steps', expect: count, text: `steps ${count - 1}` };
    case 'accordion':
      return { source: repeat(count, index => `<accordion label="accordion ${index}">\n` +
          '<disclosure label="One">First.</disclosure>\n<disclosure label="Two">Second.</disclosure>\n</accordion>'),
        selector: '.local-accordion', expect: count, text: `accordion ${count - 1}` };
    case 'table':
      return { source: `<table label="Table" page-size="${count}" searchable="false" sortable="false">\n` +
          `| Item | Cost |\n| --- | ---: |\n${tableBody(count, index => `| Item ${index} | ${index} |`)}\n</table>`,
        selector: '[data-rmd-component="table"]', expect: 1, text: `Item ${count - 1}` };
    case 'timeline':
      return { source: `<timeline title="Timeline">\n| Task | Start | Duration |\n| --- | ---: | ---: |\n` +
          `${tableBody(count, index => `| Task ${index} | ${index} | 1 |`)}\n</timeline>`,
        selector: '.local-visual-timeline', expect: 1, text: `Task ${count - 1}` };
    case 'chart':
      return { source: repeat(count, index => `<chart title="chart ${index}">\n` +
          '| Category | Value |\n| --- | ---: |\n| A | 1 |\n| B | 2 |\n| C | 3 |\n</chart>'),
        selector: '.local-visual-chart', expect: count, text: `chart ${count - 1}` };
    case 'plot':
      return { source: repeat(count, index => `<plot min="0" max="10" label="plot ${index}">\n$$ y = x $$\n</plot>`),
        selector: '.local-visual-plot', expect: count, text: `plot ${count - 1}` };
    case 'diagram':
      return { source: repeat(count, index => `<diagram label="diagram ${index}">\n` +
          `<node id="a${index}" label="Alpha">A</node>\n<node id="b${index}" label="Beta">B</node>\n` +
          `<edge from="a${index}" to="b${index}">\n</diagram>`),
        selector: '.local-visual-diagram', expect: count, text: `diagram ${count - 1}` };
    case 'coordinate':
      return { source: repeat(count, index => `<coordinate label="coordinate ${index}" bind-x="x${index}" bind-y="y${index}" initial-x="1" initial-y="2">`),
        selector: '[data-rmd-component="coordinate"]', expect: count };
    case 'gallery':
      return { source: repeat(count, index => `<gallery label="gallery ${index}" item-width="180">\n` +
          `<gallery-item label="Shot ${index}">\n\nCaption body.\n\n</gallery-item>\n` +
          `<gallery-item label="Detail ${index}">\n\nMore text.\n\n</gallery-item>\n</gallery>`),
        selector: '.rmd-gallery', expect: count, text: `gallery ${count - 1}` };
    default:
      throw new Error(`Unknown fixture ${kind}`);
  }
}

// Paired sizes give a marginal per-item cost; singles keep the matrix broad.
const definitions = [
  { id: 'markdown-1000', kind: 'markdown', count: 1000 },
  { id: 'input-1', kind: 'input', count: 1 },
  { id: 'card-1', kind: 'card', count: 1 },
  { id: 'select-1', kind: 'select', count: 1 },
  { id: 'chart-1', kind: 'chart', count: 1 },
  { id: 'plot-1', kind: 'plot', count: 1 },
  { id: 'diagram-1', kind: 'diagram', count: 1 },
  { id: 'date-1', kind: 'date', count: 1 },
  { id: 'slider-250', kind: 'slider', count: 250, pair: 'slider' },
  { id: 'slider-1000', kind: 'slider', count: 1000, pair: 'slider' },
  { id: 'select-100', kind: 'select', count: 100, pair: 'select' },
  { id: 'select-300', kind: 'select', count: 300, pair: 'select' },
  { id: 'card-150', kind: 'card', count: 150, pair: 'card' },
  { id: 'card-600', kind: 'card', count: 600, pair: 'card' },
  { id: 'table-250', kind: 'table', count: 250, pair: 'table', unit: 'rows' },
  { id: 'table-1000', kind: 'table', count: 1000, pair: 'table', unit: 'rows' },
  { id: 'number-500', kind: 'number', count: 500 },
  { id: 'input-500', kind: 'input', count: 500 },
  { id: 'toggle-500', kind: 'toggle', count: 500 },
  { id: 'checkbox-500', kind: 'checkbox', count: 500 },
  { id: 'date-300', kind: 'date', count: 300 },
  { id: 'range-slider-300', kind: 'range-slider', count: 300 },
  { id: 'panel-300', kind: 'panel', count: 300 },
  { id: 'tabs-200', kind: 'tabs', count: 200 },
  { id: 'badge-500', kind: 'badge', count: 500 },
  { id: 'alert-300', kind: 'alert', count: 300 },
  { id: 'steps-150', kind: 'steps', count: 150 },
  { id: 'accordion-200', kind: 'accordion', count: 200 },
  { id: 'timeline-300', kind: 'timeline', count: 300, unit: 'rows' },
  { id: 'chart-30', kind: 'chart', count: 30 },
  { id: 'plot-30', kind: 'plot', count: 30 },
  { id: 'diagram-30', kind: 'diagram', count: 30 },
  { id: 'coordinate-30', kind: 'coordinate', count: 30 },
  { id: 'gallery-20', kind: 'gallery', count: 20 },
  ...['textarea', 'choices', 'radio-group', 'multi-select', 'quiz', 'timer', 'counter',
    'progress', 'checklist', 'anchor-jump', 'text', 'tooltip', 'section', 'grid', 'if-else', 'validation', 'data-table']
    .map(kind => ({ id: kind + '-30', kind, count: 30, extended: true })),
];
for (const definition of definitions) {
  Object.assign(definition, fixture(definition.kind, definition.count));
  definition.input = { name: definition.id, source: definition.source,
    selector: definition.selector, count: definition.expect, text: definition.text, additional: definition.additional };
}
const cases = definitions.filter(definition =>
  option('cases') ? option('cases').split(',').includes(definition.id)
    : !definition.extended || process.argv.includes('--all-builtins'));
assert.ok(cases.length, 'No matching benchmark cases');

async function bundleCompiler(rolldown, checkout, input, name, directory) {
  const file = join(directory, `${name}.mjs`);
  const bundle = await rolldown({ input: join(checkout, input), platform: 'node' });
  try {
    await bundle.write({ file, format: 'esm', minify: false, codeSplitting: false });
  } finally {
    await bundle.close();
  }
  return file;
}

async function validate() {
  const { rolldown } = await import('rolldown');
  const directory = await mkdtemp(join(tmpdir(), 'rmd-render-components-'));
  try {
    const referenceFile = await bundleCompiler(rolldown, baseline ?? candidate,
      'src/local/compilation/compiler.ts', 'default-compile-reference', directory);
    const v2File = await bundleCompiler(rolldown, candidate, javascriptCompilerPath(candidate), 'v2', directory);
    const reference = await import(pathToFileURL(referenceFile).href);
    const v2 = await import(pathToFileURL(v2File).href);
    for (const scenario of cases) {
      const first = reference.compileLocal(scenario.source);
      assert.ok(first.ok, `${scenario.id}: reference compile failed: ${JSON.stringify(first.diagnostics?.slice(0, 2))}`);
      const second = v2.compileV2(scenario.source);
      assert.ok(second.supported, `${scenario.id}: the V2 compiler must handle the source`);
      assert.deepEqual(second.result, first, `${scenario.id}: V2 differs from document compilation`);
      console.log(`${scenario.id.padEnd(20)} V2 IR matches`);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv.includes('--validate')) {
  await validate();
  process.exit(0);
}

if (process.argv.includes('--compile')) {
  const { rolldown } = await import('rolldown');
  const directory = await mkdtemp(join(tmpdir(), 'rmd-component-compile-'));
  try {
    async function compiler(checkout, name, version) {
      if (version === 'v2') {
        const v2 = await import(pathToFileURL(await bundleCompiler(rolldown, checkout,
          javascriptCompilerPath(checkout), name + '-v2', directory)).href);
        return source => {
          const outcome = v2.createCompilerV2SharedSession(source).compile();
          assert.ok(outcome.supported, 'The V2 compiler must handle the source');
          return { path: 'v2', result: outcome.result };
        };
      }
      assert.equal(name, 'baseline', 'Only an external historical checkout can use the retired compiler');
      const v1File = await bundleCompiler(rolldown, checkout, 'src/local/compilation/session/incremental.ts', name + '-v1', directory);
      const { createLocalCompileSession } = await import(pathToFileURL(v1File).href);
      return source => {
        const session = createLocalCompileSession();
        try {
          return { path: 'v1', result: session.compileShared(source, undefined, 'final') };
        } finally {
          session.dispose();
        }
      };
    }
    const entries = {
      ...(baseline ? { baseline: await compiler(baseline, 'baseline', baselineVersion) } : {}),
      candidate: await compiler(candidate, 'candidate', 'v2'),
    };
    const report = { mode: 'compile', baselineVersion, node: process.version, samples, cases: [] };
    for (const scenario of cases) {
      const runs = Object.fromEntries(Object.keys(entries).map(key => [key, []]));
      for (let pass = -3; pass < samples; pass++) {
        const order = Object.entries(entries);
        if (pass % 2) order.reverse();
        for (const [key, compile] of order) {
          const start = performance.now();
          const { path, result } = compile(scenario.source);
          const compileMs = performance.now() - start;
          assert.ok(result.ok, `${scenario.id}: ${key} compilation failed`);
          if (pass >= 0) runs[key].push({ compileMs, path });
        }
      }
      const stats = Object.fromEntries(Object.entries(runs).map(([key, times]) => [
        key, { path: times[0].path, ...summarize(times).compileMs },
      ]));
      const result = { id: scenario.id, ...stats,
        speedup: baseline ? stats.baseline.median / stats.candidate.median : null };
      report.cases.push(result);
      console.log(JSON.stringify({ id: result.id, baselineMs: stats.baseline?.median,
        candidateMs: stats.candidate.median, speedup: result.speedup }));
    }
    if (option('output')) await writeFile(resolve(option('output')), JSON.stringify(report, null, 2) + '\n');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  process.exit(0);
}

const host = canonical => `
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { ${canonical ? 'LocalReactiveDocument' : 'LocalReactiveDocumentV2'} as Document } from '@bench/view';
import '@bench/styles';
const container = document.getElementById('root');
const root = createRoot(container);
function check(condition, message) {
  if (!condition) throw new Error(message);
}
const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(performance.now()))));
function waitFor(read, description) {
  const ready = read();
  if (ready !== false) return Promise.resolve(ready);
  return new Promise((done, reject) => {
    const observer = new MutationObserver(() => {
      const ready = read();
      if (ready !== false) finish(ready);
    });
    const timer = setTimeout(() => finish(undefined, new Error('Missing ' + description)), 30000);
    function finish(value, error) {
      observer.disconnect();
      clearTimeout(timer);
      if (error) reject(error);
      else done(value);
    }
    observer.observe(container, { attributes: true, childList: true, subtree: true, characterData: true });
  });
}
globalThis.measure = async input => {
  const priorResources = performance.getEntriesByType('resource').length;
  const start = performance.now();
  flushSync(() => root.render(createElement(Document, { source: input.source })));
  const committed = await waitFor(() => {
    const article = container.querySelector('article');
    if (!article) return false;
    if (article.querySelectorAll(input.selector).length !== input.count) return false;
    if (input.additional?.some(([selector, expected]) => article.querySelectorAll(selector).length !== expected)) return false;
    if (input.text && !article.textContent.includes(input.text)) return false;
    return performance.now();
  }, input.name + ' DOM');
  const article = container.querySelector('article');
  check(article, 'Document article is missing');
  const firstFrame = await frame();
  const lazyScripts = performance.getEntriesByType('resource').slice(priorResources)
    .filter(entry => new URL(entry.name).pathname.endsWith('.js'));
  return { sourceToCommitMs: committed - start, sourceToFrameMs: firstFrame - start,
    lazyScriptBytes: lazyScripts.reduce((total, entry) => total + entry.decodedBodySize, 0),
    lazyScriptWindowMs: lazyScripts.length ? Math.max(...lazyScripts.map(entry => entry.responseEnd))
      - Math.min(...lazyScripts.map(entry => entry.startTime)) : 0,
    domNodes: article.querySelectorAll('*').length,
    componentNodes: article.querySelectorAll(input.selector).length };
};
`;

function summarize(entries) {
  const metrics = Object.keys(entries[0]).filter(key => key.endsWith('Ms') || key.endsWith('Nodes') || key.endsWith('Bytes'));
  return Object.fromEntries(metrics.map(key => {
    const values = entries.map(entry => entry[key]);
    const sorted = [...values].sort((a, b) => a - b);
    return [key, { median: sorted[Math.ceil(sorted.length / 2) - 1],
      p95: sorted[Math.ceil(sorted.length * 0.95) - 1], samples: values }];
  }));
}

async function bundle(directory, checkout, key, version) {
  const entry = join(directory, 'index.html');
  const outDir = join(directory, key);
  const nodeModules = packageName => dirname(fileURLToPath(import.meta.resolve(`${packageName}/package.json`)));
  await build({
    root: directory, configFile: false, base: './', logLevel: 'error', mode: 'production',
    plugins: [{
      name: 'render-components-benchmark',
      resolveId(id) { if (id === '/bench.js' || id === '/probe.js') return '\0' + id.slice(1); },
      load(id) {
        if (id === '\0bench.js') return `
          const started = performance.now();
          import('/probe.js').then(() => { globalThis.startupMs = performance.now() - started; });
        `;
        if (id === '\0probe.js') return host(usesCanonicalReactCompiler(checkout, version));
      },
    }],
    oxc: { jsx: { runtime: 'automatic' } },
    resolve: { alias: {
      react: nodeModules('react'), 'react-dom': nodeModules('react-dom'),
      'decode-named-character-reference': fileURLToPath(import.meta.resolve('decode-named-character-reference')),
      '@bench/styles': join(checkout, 'src/styles.css'),
      '@bench/view': join(checkout, !usesCanonicalReactCompiler(checkout, version)
        ? 'src/react/rendering/document/LocalReactiveDocumentV2.tsx' : 'src/react/index.ts'),
    } },
    build: { outDir, rolldownOptions: { input: entry } },
  });
}

async function measure(browser, origin, version, scenario) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const browserMetrics = async () => {
      const { metrics } = await cdp.send('Performance.getMetrics');
      return Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
    };
    await page.goto(`${origin}/${version}/index.html`);
    await page.waitForFunction(() => globalThis.startupMs !== undefined);
    const startupMs = await page.evaluate(() => globalThis.startupMs);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const before = await browserMetrics();
    const output = await page.evaluate(input => globalThis.measure(input), scenario.input);
    const after = await browserMetrics();
    const styleMs = (after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000;
    const layoutMs = (after.LayoutDuration - before.LayoutDuration) * 1000;
    assert.ok(Number.isFinite(styleMs) && Number.isFinite(layoutMs), 'Chromium must expose style and layout metrics');
    assert.equal(output.componentNodes, scenario.expect, `${scenario.id}: rendered component count`);
    if (scenario.id === 'select-1') {
      const trigger = page.getByRole('combobox', { name: 'select 0' });
      await trigger.focus();
      await trigger.press('b');
      const shown = trigger.locator('[data-rmd-part="value"]');
      await shown.getByText('Beta').waitFor();
      await trigger.press('ArrowDown');
      await page.getByRole('option', { name: 'Alpha' }).click();
      await shown.getByText('Alpha').waitFor();
    }
    if (scenario.id === 'date-1') {
      const trigger = page.locator('.local-date [data-rmd-part="trigger"]');
      await trigger.press('ArrowDown');
      await page.getByRole('dialog', { name: 'date 0 calendar' }).waitFor();
      await page.keyboard.press('Escape');
      await page.waitForFunction(() =>
        document.querySelector('.local-date [data-rmd-part="trigger"]')?.getAttribute('aria-expanded') === 'false');
    }
    if (scenario.id === 'date-300') {
      const picker = page.getByLabel('date 0', { exact: true });
      await picker.click();
      const calendar = page.getByRole('dialog', { name: 'date 0 calendar' });
      await calendar.waitFor();
      await page.keyboard.press('Escape');
      await calendar.waitFor({ state: 'hidden' });
    }
    if (scenario.id === 'toggle-500') {
      const trigger = page.getByRole('checkbox', { name: 'toggle 0', exact: true });
      assert.equal(await trigger.isChecked(), true);
      await trigger.press('Space');
      assert.equal(await trigger.isChecked(), false);
    }
    if (scenario.id === 'checkbox-500') {
      const control = page.getByRole('checkbox', { name: 'checkbox 0', exact: true });
      assert.equal(await control.isChecked(), false);
      await control.check();
      assert.equal(await control.isChecked(), true);
    }
    assert.deepEqual(errors, []);
    return { initial: { startupMs, ...output, browserStyleMs: styleMs, browserLayoutMs: layoutMs,
      browserStyleLayoutMs: styleMs + layoutMs } };
  } finally {
    await page.close();
  }
}

const baselineKey = baselineVersion === 'v1' ? 'v1' : 'baseline';
const candidateKey = baselineVersion === 'v1' ? 'v2' : 'candidate';
const versions = baseline
  ? [{ key: baselineKey, root: baseline, version: baselineVersion },
    { key: candidateKey, root: candidate, version: 'v2' }]
  : [{ key: 'candidate', root: candidate, version: 'v2' }];

const temporaryRoot = resolve(tmpdir());
const directory = await mkdtemp(join(temporaryRoot, 'rmd-render-components-'));
const server = createServer(async (request, response) => {
  const file = resolve(directory, '.' + new URL(request.url, 'http://localhost').pathname);
  if (!file.startsWith(directory + sep)) return response.writeHead(404).end();
  try {
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
    const body = await readFile(file);
    response.setHeader('Content-Type', type[extname(file)] ?? 'application/octet-stream');
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
});

let browser;
try {
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'index.html'),
    '<!doctype html><html lang="en"><meta charset="utf-8"><title>ReactiveMD component benchmark</title><div id="root"></div><script type="module" src="/bench.js"></script></html>');
  for (const version of versions) await bundle(directory, version.root, version.key, version.version);
  await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true, channel });
  const head = (cwd, declared) => {
    if (declared) return declared;
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  };
  const report = {
    mode: 'components',
    methodology: [
      'Each checkout builds its React document entry with Vite production settings. Every sample opens a fresh page, loads the module graph, then renders one source revision through the checkout React document and waits for the expected component count and last label.',
      'sourceToCommitMs starts after module load and includes compilation, runtime adoption, lazy component-pack loading, React commit and style/layout through the commit. sourceToFrameMs ends two requestAnimationFrame callbacks later.',
      'Paired sizes produce a marginal per-item cost: (large median - small median) / (large count - small count). Charts, plots, diagrams and galleries hold several text/visual rows each, so their counts are page-level instances.',
    ],
    versions: {
      [candidateKey]: { version: 'v2', root: candidate,
        head: head(candidate, option('candidate-head')) },
      ...(baseline ? { [baselineKey]: { version: baselineVersion, root: baseline,
        head: head(baseline, option('baseline-head')) } } : {}),
    },
    browser: browser.version(), node: process.version, cpu: cpus()[0]?.model,
    pagesPerVersion: samples,
    cases: [],
  };
  if (option('output')) await mkdir(dirname(resolve(option('output'))), { recursive: true });
  for (const scenario of cases) {
    const runs = Object.fromEntries(versions.map(({ key }) => [key, []]));
    for (let sample = 0; sample < samples; sample += 1) {
      const order = sample % 2 ? [...versions].reverse() : versions;
      for (const { key } of order) {
        runs[key].push(await measure(browser, origin, key, scenario));
      }
    }
    const stats = Object.fromEntries(Object.entries(runs).map(([key, entries]) => [key, {
      initial: summarize(entries.map(entry => entry.initial)),
    }]));
    const speedup = baseline
      ? Object.fromEntries(Object.entries(stats[candidateKey].initial).map(([metric, value]) => [
        metric, value.median > 0 ? stats[baselineKey].initial[metric].median / value.median : null,
      ]))
      : null;
    report.cases.push({ id: scenario.id, kind: scenario.kind, count: scenario.count,
      unit: scenario.unit ?? 'components', ...stats, speedup, runs });
    console.log(JSON.stringify({ id: scenario.id, count: scenario.count, speedup }));
    if (option('output')) await writeFile(resolve(option('output')), JSON.stringify(report, null, 2) + '\n');
  }
  for (const pair of new Set(definitions.map(definition => definition.pair).filter(Boolean))) {
    const members = report.cases.filter(entry => definitions.find(definition =>
      definition.id === entry.id && definition.pair === pair)).sort((left, right) => left.count - right.count);
    if (members.length !== 2) continue;
    const [small, large] = members;
    report.cases.push({
      id: `marginal-${pair}`, derived: true, unit: large.unit,
      ...Object.fromEntries(versions.map(({ key }) => [key, (() => {
        const perItem = metric => {
          const delta = large[key].initial[metric].median - small[key].initial[metric].median;
          return delta / (large.count - small.count);
        };
        return { sourceToCommitMs: perItem('sourceToCommitMs'),
          sourceToFrameMs: perItem('sourceToFrameMs'),
          browserStyleLayoutMs: perItem('browserStyleLayoutMs'),
          domNodes: perItem('domNodes') };
      })()])),
    });
    console.log(JSON.stringify({ id: `marginal-${pair}`, unit: large.unit, ...Object.fromEntries(
      versions.map(({ key }) => [key, report.cases.at(-1)[key].sourceToCommitMs])) }));
  }
  if (option('output')) {
    await mkdir(dirname(resolve(option('output'))), { recursive: true });
    await writeFile(resolve(option('output')), JSON.stringify(report, null, 2) + '\n');
  }
} finally {
  await browser?.close();
  await new Promise(done => server.close(done));
  await rm(directory, { recursive: true, force: true });
}
