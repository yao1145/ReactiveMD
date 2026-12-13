// Run after build:lib. The base check also runs in an independent npm consumer.
// Add --browser from the checkout for full SSR-to-Worker hydration coverage.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { compileLocal, createLocalRuntime, createLocalStateFile, serializeLocalPrecompiled, startLocalCompileWorker } from 'reactive-md';
import { createLocalExportPlan, createLocalShareableHtml } from 'reactive-md/export';
import { LocalDocumentView, LocalReactiveDocument } from 'reactive-md/react';
import { getDefaultLocalConfig, LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL, negotiateLocalDocumentExpressions } from 'reactive-md/sdk';

const source = '<number bind="price" label="Price" initial="4">\n<number bind="rate" label="Rate" initial="3">\n\nTotal: {{ subtotal(price + 1) }}';
const declaration = body => negotiateLocalDocumentExpressions({
  target: 'document', protocols: [LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL], sdkRange: '^0.7.0',
  functions: [{ name: 'subtotal', version: '1.0.0', parameter: { name: 'amount', kind: 'number' },
    result: 'number', dependencies: [{ name: 'rate', kind: 'number' }], body }],
});
const options = { documentExpressions: declaration('amount * rate') };
const changed = { documentExpressions: declaration('amount + rate') };

function render(result) {
  assert.ok(result.ok, JSON.stringify(result.diagnostics));
  const runtime = createLocalRuntime(result.document);
  try { return renderToString(createElement(LocalDocumentView, { document: result.document, runtime })); }
  finally { runtime.dispose(); }
}

function verifyCli() {
  const bin = join(dirname(fileURLToPath(import.meta.resolve('reactive-md'))), '../bin/reactive-md.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'rmd-expression-cli-'));
  const path = join(dir, 'declarations.json');
  const lint = (input, expected, enabled = true) => {
    const result = spawnSync(process.execPath, [bin, 'lint', '--json', ...(enabled ? ['--document-expressions', path] : []), '-'],
      { encoding: 'utf8', input, windowsHide: true });
    assert.equal(result.status, expected, result.stderr + result.stdout);
    return JSON.parse(result.stdout)[0];
  };
  writeFileSync(path, JSON.stringify(options.documentExpressions));
  try {
    assert.equal(lint(source, 0).ok, true);
    assert.equal(lint(source, 1, false).ok, false);
    const unsupported = '<const name="total" value="{{ subtotal(1) }}">';
    assert.equal(lint(unsupported, 1).diagnostics[0].range.start, unsupported.indexOf('subtotal'));
    writeFileSync(path, JSON.stringify({ ...changed.documentExpressions, key: options.documentExpressions.key }));
    assert.equal(lint(source, 1).diagnostics[0].code, 'local.options.invalid');
  } finally { unlinkSync(path); rmdirSync(dir); }
}

async function verifyWorker(backend) {
  const worker = new Worker(new URL(import.meta.url), { workerData: { backend } });
  const stop = setTimeout(() => { void worker.terminate(); }, 20000);
  try {
    let id = 0;
    for (const [config, expected] of [[options, 15], [changed, 8], [options, 15]]) {
      const pending = once(worker, 'message');
      worker.postMessage({ id: ++id, source, options: config, includeAuthorAnalysis: true });
      const [message] = await pending;
      assert.equal(message.id, id);
      assert.equal(message.ok, true);
      assert.equal(message.incremental.backend, backend);
      if (backend === 'v3') assert.equal(message.incremental.route, 'rust-blocks');
      assert.equal(message.documentExpressionKey, config.documentExpressions.key);
      assert.ok(message.analysis.bindings.some(binding => binding.name === 'price'));
      assert.deepEqual(message.analysis.diagnostics, []);
      assert.deepEqual(message.result, compileLocal(source, config, { backend: 'v2' }));
      assert.ok(render(message.result).includes('class="local-interpolation">' + expected + '</span>'));
    }
  } finally { clearTimeout(stop); await worker.terminate(); }
}

async function verifyBrowser(markup) {
  const { build } = await import('vite');
  const { chromium, firefox, webkit, expect } = await import('@playwright/test');
  async function bundle(entry) {
    const [result] = await build({
      configFile: false, publicDir: false, logLevel: 'error',
      resolve: { dedupe: ['react', 'react-dom'], alias: Object.fromEntries(
        ['reactive-md/react', 'reactive-md'].map(name => [name, fileURLToPath(import.meta.resolve(name))]),
      ) },
      define: { 'process.env.NODE_ENV': JSON.stringify('production') },
      build: { write: false, lib: { entry: 'tests/browser/' + entry + '.mjs', formats: ['es'], fileName: () => 'test.js' },
        rolldownOptions: { output: { codeSplitting: false } } },
    });
    return result.output.find(item => item.isEntry).code;
  }
  const worker = await bundle('compiler-v3-default-worker');
  const pageScript = await bundle('document-expressions');
  const headingSource = source.replace('Total: ', '# Total ') + '\n\n[Jump](#total-15)\n\n# Total 15';
  const headingMarkup = renderToString(createElement(LocalReactiveDocument, {
    source: headingSource, compilerBackend: 'v3', compileOptions: options,
  }));
  const server = createServer((req, res) => {
    if (req.url === '/' || req.url === '/headings') {
      const body = req.url === '/' ? markup : headingMarkup;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!doctype html><meta charset="utf-8"><div id="root">' + body + '</div><script type="module" src="/page.js"></script>');
    } else if (req.url === '/page.js' || req.url === '/worker.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(req.url === '/page.js' ? pageScript : worker);
    } else res.writeHead(204).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const engines = { chromium, firefox, webkit };
  try {
    for (const name of process.env.PLAYWRIGHT_ENGINE ? [process.env.PLAYWRIGHT_ENGINE] : Object.keys(engines)) {
      const browser = await engines[name].launch({ headless: true,
        ...(name === 'chromium' && process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
      try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
        await page.addInitScript(input => { window.fixture = input; }, { source, options, changed, headingSource });
        await page.goto('http://127.0.0.1:' + server.address().port);
        await page.waitForFunction(() => window.ready || window.problem, undefined, { timeout: 12000 });
        assert.equal(await page.evaluate(() => window.problem), undefined);
        const value = page.locator('.local-interpolation');
        await expect(value).toHaveText('15');
        const price = page.getByLabel('Price');
        await price.fill('6');
        await price.blur();
        await expect(value).toHaveText('21');
        const rate = page.getByLabel('Rate');
        await rate.fill('4');
        await rate.blur();
        await expect(value).toHaveText('28');
        assert.equal(await page.evaluate(() => window.problem), undefined);
        assert.deepEqual(errors, []);
        console.log('PASS', name, 'SSR hydration, Worker scope change and live price/rate updates (15 → 21 → 28)');
        await page.goto('http://127.0.0.1:' + server.address().port + '/headings');
        await page.waitForFunction(() => window.ready || window.problem, undefined, { timeout: 12000 });
        assert.equal(await page.evaluate(() => window.problem), undefined);
        assert.deepEqual(errors, []);
        console.log('PASS', name, '20 same-source contract switches, SSR heading identity and duplicate fragment targets');
      } finally { await browser.close(); }
    }
  } finally { server.close(); }
}

if (isMainThread) {
  verifyCli();
  for (const backend of ['v2', 'v3']) await verifyWorker(backend);
  const compiled = compileLocal(source, options);
  const ssr = render(compiled);
  assert.equal(ssr, render(compileLocal(source, options, { backend: 'v2' })));
  const document = compiled.document;
  const config = getDefaultLocalConfig();
  const state = createLocalStateFile(document, document.initialState);
  assert.ok(createLocalExportPlan({ document, config, target: 'ssr' }).ok);
  for (const mode of ['static', 'interactive']) {
    assert.throws(() => createLocalShareableHtml({ document, config, source, state, mode, compileOptions: options,
      staticMarkup: ssr, css: '.local-interpolation { color: inherit; }' }), /local.extension.document-expressions/);
  }
  await assert.rejects(serializeLocalPrecompiled(compiled), /Document expressions/);
  console.log('PASS static, offline HTML and precompiled formats reject unportable contracts');
  console.log('PASS real CLI, v2/v3 Worker and SSR, source + contract isolation');
  if (process.argv.includes('--browser')) await verifyBrowser(ssr);
} else {
  const scope = { onmessage: null, postMessage: message => parentPort.postMessage(message) };
  startLocalCompileWorker(scope, { ...workerData, loadPrecompiled: () => assert.fail('Unexpected artifact access') });
  parentPort.on('message', data => scope.onmessage({ data }));
}
