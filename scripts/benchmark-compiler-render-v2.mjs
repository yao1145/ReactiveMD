import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'vite';
import { fixture } from './benchmark-compiler-stress.mjs';
import { javascriptCompilerPath, externalBaselineEngine, usesCanonicalReactCompiler } from './benchmark-compiler-checkout.mjs';

const scriptRoot = fileURLToPath(new URL('..', import.meta.url));
const option = name => process.argv.slice(2).find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
assert.ok(option('baseline-root'), 'Pass --baseline-root=<pinned checkout>');
const baseline = resolve(option('baseline-root'));
const candidate = resolve(option('candidate-root') ?? scriptRoot);
const baselineVersion = externalBaselineEngine(baseline, candidate, option('baseline-version'));
const [baselineKey, candidateKey] = baselineVersion === 'v1' ? ['v1', 'v2'] : ['baseline', 'candidate'];
const mode = option('mode') ?? 'integrated';
assert.ok(['integrated', 'direct', 'post-compile'].includes(mode), 'Use --mode=integrated, --mode=direct, or --mode=post-compile');
const layout = option('layout') ?? 'viewport';
assert.ok(['viewport', 'complete'].includes(layout), 'Use --layout=viewport or --layout=complete');
const samples = Number(option('samples') ?? 7);
const edits = Number(option('edits') ?? 7);
const warmups = Number(option('warmups') ?? 2);
assert.ok(Number.isSafeInteger(samples) && samples > 0 && Number.isSafeInteger(edits) && edits > 0);
assert.ok(Number.isSafeInteger(warmups) && warmups >= 0);
const channel = process.env.PLAYWRIGHT_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined);

const cases = [
  { name: 'controls-1000', kind: 'controls', size: 1_000 },
  { name: 'controls-5000', kind: 'controls', size: 5_000 },
  { name: 'article-600', kind: 'article', size: 600 },
  ...(option('cases')?.split(',').includes('article-600-prose')
    ? [{ name: 'article-600-prose', kind: 'article', size: 600, prose: true }] : []),
  ...['static-article-600', 'static-article-600-overwrite'].filter(name => option('cases')?.split(',').includes(name))
    .map(name => ({ name, kind: 'static-article', size: 600, overwrite: name.endsWith('overwrite') })),
  ...(option('cases')?.split(',').includes('nested-controls-1000')
    ? [{ name: 'nested-controls-1000', kind: 'controls', size: 1_000, nested: true }] : []),
].filter(scenario => !option('cases') || option('cases').split(',').includes(scenario.name));
assert.ok(cases.length, 'No matching scenarios');

// V1 and V2 run the same host logic. For manual phase timing, compile each
// snapshot with the shared session used by React (if the checkout supplies one).
const directHost = `
import { useLayoutEffect } from 'react';
import { LocalDocumentView } from '@bench/view';
import { createLocalRuntime, updateLocalRuntime, notifyLocalRuntime } from '@bench/runtime';
import * as compiler from '@bench/compiler';

let session;
let runtime;
function Document({ document, runtime, notify }) {
  useLayoutEffect(() => {
    if (notify) notifyLocalRuntime(runtime);
  });
  return createElement(LocalDocumentView, { document, runtime });
}
let prepared;
function compile({ source, edit }) {
  let result;
  let work;
  if (compiler.createLocalCompileSession) {
    session ??= compiler.createLocalCompileSession();
    result = session.compileShared(source);
  } else {
    const createSession = compiler.createCompilerV2SharedSession ?? compiler.createCompilerV2Session;
    const next = session ? session.edit(edit.from, edit.to, edit.insert) : (session = createSession(source)).compile();
    if (!next.supported) throw new Error(JSON.stringify(next));
    work = next.work;
    result = next.result;
  }
  check(result.ok && result.document.source === source, 'Compile failed or returned stale source');
  return { document: result.document, work };
}
globalThis.prepare = input => {
  const start = performance.now();
  prepared = compile(input);
  return performance.now() - start;
};
function render(input, start) {
  const { document, work } = prepared ?? compile(input);
  prepared = undefined;
  check(document.source === input.source, 'Prepared document does not match the source revision');
  const compiled = performance.now();
  let notify = false;
  if (runtime) {
    const update = updateLocalRuntime(runtime, document, { notify: false });
    check(update.ok && update.changed, 'Runtime did not adopt the revised document');
    notify = update.changed;
  } else {
    runtime = createLocalRuntime(document);
  }
  const adopted = performance.now();
  flushSync(() => root.render(createElement(Document, { document, runtime, notify })));
  return { compileMs: compiled - start, runtimeMs: adopted - compiled,
    reactCommitMs: performance.now() - adopted, work };
}
`;
const integratedHost = canonical => `
import { ${canonical ? 'LocalReactiveDocument' : 'LocalReactiveDocumentV2'} as Document } from '@bench/view';
function render({ source }) {
  flushSync(() => root.render(createElement(Document, { source })));
  return {};
}
globalThis.checkStaticTransitions = () => {
  const show = (source, props = {}) => flushSync(() => root.render(createElement(Document, { source, ...props })));
  const text = '## Duplicate\\n\\nFirst paragraph.\\n\\n## Duplicate\\n\\nLast paragraph.';
  const headings = () => Array.from(container.querySelectorAll('h2'));
  show(text);
  const [first, second] = headings();
  check(second.id === first.id + '-1', 'Duplicate heading anchor');
  const last = container.querySelector('article > p:last-child');
  const next = text.replace('## Duplicate', '## Renamed');
  show(next);
  check(headings()[1] === second && second.id.endsWith('-duplicate'), 'Shifted duplicate slug refreshes without remount');
  show(next, { onSourceNavigate() {} });
  check(container.querySelector('article > p:last-child') === last, 'Navigation keeps the paragraph mounted');
  check(Number(last.dataset.rmdSourceStart) === next.indexOf('Last paragraph.'), 'Source navigation has current UTF-16 offset');
  show(next);
  check(!last.hasAttribute('data-rmd-source-start'), 'Disabled navigation clears range');
  show(next + '\\n\\n- [x] Checked', { mode: 'static' });
  check(container.querySelector('[role="img"]'), 'Static task marker');
  show(next + '\\n\\n- [x] Checked', { mode: 'interactive' });
  check(container.querySelector('input[type="checkbox"]')?.checked, 'Interactive task marker');
  show(next + '\\n\\n<slider bind="n" label="N" initial="2">');
  check(container.querySelector('article > p:last-of-type')?.textContent === 'Last paragraph.'
    && container.querySelector('[role="slider"],input[type="range"]'), 'Switching to reactive output preserves content and activates controls');
};
`;
const commonHarness = `
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import '@bench/styles';
const container = document.getElementById('root');
const root = createRoot(container);
let seen;
let article;
function labelText(node) {
  const labelledBy = node?.getAttribute('aria-labelledby');
  return labelledBy ? document.getElementById(labelledBy)?.textContent
    : node?.getAttribute('aria-label') ?? node?.labels?.[0]?.textContent ?? node?.textContent;
}
function check(condition, message) {
  if (!condition) throw new Error(message);
}
const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
function waitForCommit(current, description, onCommit) {
  function read() {
    const time = performance.now();
    return current() ? onCommit(time) : undefined;
  }
  const ready = read();
  if (ready) return ready;
  return new Promise((done, reject) => {
    const observer = new MutationObserver(() => {
      const ready = read();
      if (ready) finish(ready);
    });
    const timer = setTimeout(() => finish(undefined, new Error('Missing ' + description)), 15000);
    function finish(ready, error) {
      observer.disconnect();
      clearTimeout(timer);
      if (error) reject(error);
      else done(ready);
    }
    observer.observe(container, { attributes: true, childList: true, subtree: true, characterData: true });
  });
}
globalThis.measure = async input => {
  const { name, selector, count, index, additionalCounts } = input;
  const start = performance.now();
  const phases = render(input, start);
  const revisionIsCurrent = () => labelText(container.querySelector('article')?.querySelector(selector)) === name;
  function measureFrames(committed) {
    return { committed, secondFrame: frame().then(() => performance.now()) };
  }
  const first = waitForCommit(revisionIsCurrent, 'first viewport revision ' + name, measureFrames);
  const full = waitForCommit(() => {
    if (!revisionIsCurrent()) return false;
    const current = container.querySelector('article');
    return current.querySelectorAll(selector).length === count
      && additionalCounts.every(([selector, count]) => current.querySelectorAll(selector).length === count);
  }, 'full DOM revision ' + name, measureFrames);
  const firstViewport = Promise.resolve(first).then(commit => commit.secondFrame).then(time => {
    const rect = container.querySelector('article')?.querySelector(selector)?.getBoundingClientRect();
    check(rect && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth,
      'Edited revision is outside the first viewport');
    return time;
  });
  const [firstCommit, fullCommit, firstViewportFrame] = await Promise.all([first, full, firstViewport]);
  const fullFrame = await fullCommit.secondFrame;
  const nextArticle = container.querySelector('article');
  check(nextArticle && (!article || article === nextArticle), 'Article must remain mounted');
  const node = nextArticle.querySelectorAll(selector);
  check(node.length === count, 'Incorrect DOM count ' + node.length);
  check(labelText(node[index]) === name, 'Missing visible revision ' + name);
  if (seen) check(seen === node[index], 'Edited DOM node remounted');
  article = nextArticle;
  seen = node[index];
  const prefix = ${JSON.stringify(mode === 'post-compile' ? 'postCompileTo' : 'sourceTo')};
  if (prefix === 'postCompileTo') delete phases.compileMs;
  return { ...phases,
    [prefix + 'CommitMs']: firstCommit.committed - start,
    [prefix + 'FrameMs']: firstViewportFrame - start,
    [prefix + 'FullCommitMs']: fullCommit.committed - start,
    [prefix + 'FullFrameMs']: fullFrame - start,
    domNodes: nextArticle.querySelectorAll('*').length, mountedItems: node.length };
};
`;

function scenarioInput({ kind, size, nested, overwrite, prose }, sample) {
  // The edited control is above the fold so the frame presents the change.
  // Distinct labels avoid reusing an identical initial source between samples.
  let first = kind === 'static-article'
    ? Array.from({ length: size }, (_, i) => `## Section ${i + 1}\n\nA local document with **Markdown** and ordinary explanatory text.\n\n- Read the text\n- Revise the paragraph\n`).join('\n')
    : fixture(kind, size);
  if (nested) {
    const controls = first.split('\n');
    const panels = [];
    for (let offset = 0; offset < controls.length; offset += 10) {
      panels.push('<panel>\n<panel>\n' + controls.slice(offset, offset + 10).join('\n') + '\n</panel>\n</panel>');
    }
    first = panels.join('\n\n');
  }
  const index = 0;
  const original = kind === 'controls' ? 'Value 0' : prose ? 'A local document with ' : 'Section 1\n';
  const label = iteration => `Sample ${sample} revision ${iteration}${!overwrite && iteration % 2 ? ' updated' : ''}`;
  const from = first.indexOf(original);
  const selector = kind === 'controls' ? '[role="slider"], input[type="range"]:not([aria-hidden="true"])' : prose ? ':scope > p > span:first-child' : 'h2';
  const makeText = name => prose || kind === 'controls' ? name : `${name}\n`;
  let source = first.slice(0, from) + makeText(label(0)) + first.slice(from + original.length);
  const count = size;
  const additionalCounts = kind !== 'controls' ? [[':scope > p', size], [':scope > ul', size]] : [];
  const revisions = [{ source, name: label(0), selector, count, index, additionalCounts }];
  for (let index = 1; index <= warmups + edits; index += 1) {
    const to = from + makeText(label(index - 1)).length;
    const name = label(index);
    const insert = makeText(name);
    source = source.slice(0, from) + insert + source.slice(to);
    revisions.push({ ...revisions[0], source, name, edit: { from, to, insert } });
  }
  return revisions;
}

function summarize(entries) {
  const metrics = Object.keys(entries[0]).filter(key => key.endsWith('Ms'));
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
      name: 'compiler-render-benchmark',
      resolveId(id) { if (id === '/bench.js' || id === '/probe.js') return '\0' + id.slice(1); },
      load(id) {
        if (id === '\0bench.js') return `
          const started = performance.now();
          import('/probe.js').then(() => { globalThis.startupMs = performance.now() - started; });
        `;
        if (id === '\0probe.js') return (mode === 'integrated' ? integratedHost(usesCanonicalReactCompiler(checkout, version)) : directHost) + commonHarness;
      },
    }],
    oxc: { jsx: { runtime: 'automatic' } },
    resolve: { alias: {
      react: nodeModules('react'), 'react-dom': nodeModules('react-dom'),
      'decode-named-character-reference': fileURLToPath(import.meta.resolve('decode-named-character-reference')),
      '@bench/styles': join(checkout, 'src/styles.css'),
      '@bench/view': join(checkout, mode === 'integrated' && !usesCanonicalReactCompiler(checkout, version)
        ? 'src/react/rendering/document/LocalReactiveDocumentV2.tsx' : 'src/react/index.ts'),
      '@bench/runtime': join(checkout, 'src/local/runtime/runtime.ts'),
      '@bench/compiler': join(checkout, version === 'v1'
        ? 'src/local/compilation/session/incremental.ts' : javascriptCompilerPath(checkout)),
    } },
    build: { outDir, rolldownOptions: { input: entry } },
  });
}

async function measure(browser, base, version, scenario, sample) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    async function browserMetrics() {
      const { metrics } = await cdp.send('Performance.getMetrics');
      return Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
    }
    await page.goto(`${base}/${version}/index.html`);
    await page.waitForFunction(() => globalThis.startupMs !== undefined);
    const startupMs = await page.evaluate(() => globalThis.startupMs);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    if (layout === 'complete') {
      await page.addStyleTag({ content: '#root article, #root article * { content-visibility: visible !important; }' });
    }
    const outputs = [];
    const revisions = scenarioInput(scenario, sample);
    for (const [index, revision] of revisions.entries()) {
      const precompileMs = mode === 'post-compile'
        ? await page.evaluate(input => globalThis.prepare(input), revision) : undefined;
      const before = await browserMetrics();
      const output = await page.evaluate(input => globalThis.measure(input), revision);
      const after = await browserMetrics();
      const styleMs = (after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000;
      const layoutMs = (after.LayoutDuration - before.LayoutDuration) * 1000;
      assert.ok(Number.isFinite(styleMs) && Number.isFinite(layoutMs), 'Chromium must expose style and layout metrics');
      if (scenario.kind === 'controls') {
        const slider = page.getByRole('slider', { name: revision.name, exact: true });
        assert.equal(await slider.count(), 1, 'Edited accessible slider name');
        assert.ok(await slider.isVisible(), 'Edited slider is visible');
        const readValue = () => slider.evaluate(node => node.getAttribute('aria-valuenow') ?? node.value);
        assert.equal(await readValue(), index === 0 ? '2' : '3', 'Interactive value survived the source edit');
        if (index === 0) {
          await slider.press('ArrowRight');
          assert.equal(await readValue(), '3', 'Rendered slider responds to keyboard input');
          await slider.blur();
        }
      } else if (scenario.kind === 'static-article') {
        assert.equal(await page.locator('article > p > strong').count(), scenario.size);
        assert.equal(await page.locator('article > h2').last().textContent(), `Section ${scenario.size}`);
      } else {
        const paragraphs = page.locator('article > p');
        assert.match(await paragraphs.first().textContent(), /computed value 2/);
        assert.match(await paragraphs.last().textContent(), new RegExp(`computed value ${2 * scenario.size},`));
      }
      outputs.push({
        ...output, browserStyleMs: styleMs, browserLayoutMs: layoutMs, browserStyleLayoutMs: styleMs + layoutMs,
        ...(precompileMs === undefined ? {} : { precompileMs }),
      });
    }
    if (sample === 0 && scenario.kind === 'controls') {
      const last = page.getByRole('slider', { name: `Value ${scenario.size - 1}`, exact: true });
      await last.focus();
      await last.press('ArrowRight');
      const focused = await last.evaluate(node => {
        const rect = node.getBoundingClientRect();
        return { active: document.activeElement === node, onScreen: rect.bottom > 0 && rect.top < innerHeight,
          value: node.getAttribute('aria-valuenow') ?? node.value };
      });
      assert.deepEqual(focused, { active: true, onScreen: true, value: '3' }, 'Last control focuses and works after scrolling');
      await last.blur();
      await page.emulateMedia({ media: 'print' });
      const printVisibility = await last.evaluate(node => getComputedStyle(node.closest('[data-rmd-slider="arc"]') ?? node).contentVisibility);
      assert.equal(printVisibility, 'visible', 'Printing keeps the full slider layout');
    }
    if (sample === 0 && scenario.kind === 'article') {
      const slider = page.getByRole('slider', { name: 'Parameter', exact: true });
      const paragraphs = page.locator('article > p');
      await slider.press('ArrowRight');
      await page.waitForFunction(expected => [...document.querySelectorAll('article > p')].at(-1)?.textContent
        .includes('computed value ' + expected + ','), 3 * scenario.size);
      assert.match(await paragraphs.first().textContent(), /computed value 3,/);
      const previous = revisions.at(-1);
      const nextName = 'Reactive state retained';
      const from = previous.source.indexOf(previous.name);
      const to = from + previous.name.length;
      await page.evaluate(input => globalThis.measure(input), {
        ...previous, name: nextName, edit: { from, to, insert: nextName },
        source: previous.source.slice(0, from) + nextName + previous.source.slice(to),
      });
      assert.match(await paragraphs.first().textContent(), /computed value 3,/);
      assert.match(await paragraphs.last().textContent(), new RegExp('computed value ' + 3 * scenario.size + ','));
      await slider.press('ArrowLeft');
      await page.waitForFunction(expected => [...document.querySelectorAll('article > p')].at(-1)?.textContent
        .includes('computed value ' + expected + ','), 2 * scenario.size);
    }
    if (mode === 'integrated' && sample === 0 && scenario.kind === 'static-article') {
      await page.evaluate(() => globalThis.checkStaticTransitions());
    }
    assert.deepEqual(errors, []);
    return { initial: { ...outputs[0], startupMs }, edits: outputs.slice(1 + warmups) };
  } finally {
    await page.close();
  }
}

const temporaryRoot = resolve(tmpdir());
const directory = await mkdtemp(join(temporaryRoot, 'rmd-compiler-render-'));
assert.equal(dirname(directory), temporaryRoot);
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
  await writeFile(join(directory, 'index.html'),
    '<!doctype html><html lang="en"><meta charset="utf-8"><title>ReactiveMD benchmark</title><div id="root"></div><script type="module" src="/bench.js"></script></html>');
  await bundle(directory, baseline, baselineKey, baselineVersion);
  await bundle(directory, candidate, candidateKey, 'v2');
  await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true, channel });
  const head = (cwd, declared) => {
    if (declared) return declared;
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  };
  const report = {
    mode, layout,
    methodology: [
      'Each Vite production build uses a fresh browser context for each initial render and alternates checkout order. Integrated passes source to the checkout’s React document. Direct compiles source, adopts the compiled document into the runtime, and synchronously flushes the default document view. Post-compile uses the same host as direct and prepares each revision in a separate browser call before the timed adoption.',
      'Commit and frame metrics track the edited item in the first viewport. Full commit also requires the expected number of rendered items. Each frame metric ends two requestAnimationFrame callbacks after the corresponding commit and includes frame scheduling.',
      'Chromium DevTools style and layout durations cover the measured render and its frame work through the full DOM frame. Viewport layout keeps the checkout’s CSS. Complete layout disables content-visibility skipping across the article. Startup measures cold local module loading and evaluation separately.',
    ],
    versions: {
      [baselineKey]: { version: baselineVersion, root: baseline, head: head(baseline, option('baseline-head')) },
      [candidateKey]: { version: 'v2', root: candidate, head: head(candidate, option('candidate-head')) },
    },
    browser: browser.version(), node: process.version, cpu: cpus()[0]?.model,
    pagesPerVersion: samples, warmupEditsPerPage: warmups, measuredEditsPerPage: edits,
    cases: [],
  };
  for (const scenario of cases) {
    const runs = { [baselineKey]: [], [candidateKey]: [] };
    for (let sample = 0; sample < samples; sample += 1) {
      for (const version of sample % 2 ? [candidateKey, baselineKey] : [baselineKey, candidateKey]) {
        runs[version].push(await measure(browser, origin, version, scenario, sample));
      }
    }
    const stats = Object.fromEntries(Object.entries(runs).map(([version, entries]) => [version, {
      initial: summarize(entries.map(entry => entry.initial)),
      edits: summarize(entries.flatMap(entry => entry.edits)),
    }]));
    const speedup = Object.fromEntries(['initial', 'edits'].map(phase => [
      phase, Object.fromEntries(Object.entries(stats[candidateKey][phase]).map(([key, metric]) => [
        key, metric.median > 0 ? stats[baselineKey][phase][key].median / metric.median : null,
      ])),
    ]));
    report.cases.push({ ...scenario, ...stats, speedup, runs });
    console.log(JSON.stringify({ name: scenario.name, speedup }));
    if (option('output')) await writeFile(resolve(option('output')), JSON.stringify(report, null, 2) + '\n');
  }
} finally {
  await browser?.close();
  await new Promise(done => server.close(done));
  await rm(directory, { recursive: true, force: true });
}
