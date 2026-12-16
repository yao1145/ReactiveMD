import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium, firefox, webkit, expect } from '@playwright/test';
import { build } from 'vite';

// Optionally exercise the npm-packed installation built by test:boundary.
const consumer = process.env.RMD_V3_CONSUMER;
function exported(id) {
  if (!consumer) return fileURLToPath(import.meta.resolve(id));
  const directory = join(consumer, 'node_modules/reactive-md');
  const pkg = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  const entry = pkg.exports[id.replace(/^reactive-md/, '.')];
  return join(directory, typeof entry === 'string' ? entry : entry.import);
}
const worker = readFileSync(new URL('../artifacts/compiler-v3/compiler-v3-worker.js', import.meta.url));
const wasm = readFileSync(exported('reactive-md/compiler/v3.wasm'));
let requests = 0;
function asset(req, res) {
  requests++;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', req.url.endsWith('?mime') ? 'application/octet-stream' : 'application/wasm');
  res.setHeader('Cache-Control', 'public,max-age=86400,immutable');
  if (req.url.endsWith('?missing')) { res.writeHead(404).end(); return; }
  if (req.url.endsWith('?delay')) {
    res.setHeader('Cache-Control', 'no-store');
    setTimeout(() => res.end(wasm), 250);
    return;
  }
  res.end(req.url.endsWith('?corrupt') ? Buffer.concat([wasm, Buffer.of(0)]) : wasm);
}
async function packageWorker(entry) {
  return build({
    configFile: false, publicDir: false, logLevel: 'error', base: '/preview/',
    resolve: { alias: Object.fromEntries(['reactive-md/compiler/v3-external', 'reactive-md/compiler/v3.wasm', 'reactive-md/compiler/v3', 'reactive-md/compiler/v2', ...(entry === 'default' ? ['reactive-md'] : [])]
      .map(id => [id, exported(id)])) },
    build: {
      write: false, assetsInlineLimit: 0,
      rolldownOptions: { input: 'tests/browser/compiler-v3-' + entry + '-worker.mjs', output: { codeSplitting: false } },
    },
  });
}
const embedded = (await packageWorker('embedded')).output.find(item => item.isEntry).code;
const automatic = (await packageWorker('default')).output.find(item => item.isEntry).code;
const js = (await packageWorker('js')).output.find(item => item.isEntry).code;
assert.ok(automatic.includes(wasm.toString('base64').slice(0, 128)));
assert.ok(!js.includes(wasm.toString('base64').slice(0, 128)));
const externalBundle = await packageWorker('external');
const external = externalBundle.output.find(item => item.isEntry).code;
const binary = externalBundle.output.find(item => item.fileName.endsWith('.wasm'));
const assetPath = '/preview/' + binary.fileName;
assert.match(assetPath, /assets\/[^/]+-[a-z0-9_-]+\.wasm$/i);
assert.deepEqual(Buffer.from(binary.source), wasm);
assert.ok(!external.includes(wasm.toString('base64').slice(0, 128)));
console.log('gzip bytes', { embedded: gzipSync(embedded).length, external: gzipSync(external).length,
  wasm: gzipSync(wasm).length, assetPath });
const imports = ['reactive-md/react/runtime', 'reactive-md/react', 'reactive-md/sdk', 'reactive-md/presets/default',
  'reactive-md/compiler/session', 'reactive-md'];
const [bundle] = await build({
  configFile: false, publicDir: false, logLevel: 'error',
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: Object.fromEntries(imports.map(id => [id, exported(id)])),
  },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    write: false,
    lib: { entry: 'tests/browser/compiler-v3-fixture.mjs', formats: ['es'], fileName: () => 'fixture.js' },
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
const fixture = bundle.output.find(item => item.isEntry).code;
// Exercise the actual loader and replay path without changing the binary.
// Each test worker has its own global object and WebAssembly constructors.
const faults = {
  '/abi/compiler.js': 'api.abi_version = () => -1;',
  '/trap/compiler.js': `
    let calls = 0;
    for (const name of ['parse_document', 'parse_edit']) {
      api[name] = (...args) => {
        if (++calls === 2) throw new WebAssembly.RuntimeError('simulated parser trap');
        return native[name](...args);
      };
    }`,
};
// Instrument just the benchmark workers. Keep timings separate from compiler
// phases: the first round trip includes queueing and can overlap the download.
function instrumentWorker() {
  const timing = {};
  for (const [name, metric] of [['Module', 'moduleMs'], ['Instance', 'instanceMs']]) {
    WebAssembly[name] = new Proxy(WebAssembly[name], {
      construct(target, args) {
        const before = performance.now();
        try { return Reflect.construct(target, args); }
        finally { timing[metric] = performance.now() - before; }
      },
    });
  }
  const stream = WebAssembly.compileStreaming;
  WebAssembly.compileStreaming = async (...args) => {
    const before = performance.now();
    try { return await stream(...args); }
    finally { timing.moduleMs = performance.now() - before; }
  };
  self.addEventListener('message', () => { timing.received = performance.timeOrigin + performance.now(); });
  const post = self.postMessage.bind(self);
  self.postMessage = data => {
    const resource = performance.getEntriesByType('resource').find(entry => entry.name.includes('.wasm'));
    post({ ...data, timing: { ...timing, assetMs: resource?.duration ?? 0,
      sent: performance.timeOrigin + performance.now() } });
  };
}

const modes = ['external', 'wrong-mime', 'cdn', 'external-csp', 'missing', 'corrupt', 'race'];
const cdn = createServer(asset);
const server = createServer((req, res) => {
  if (req.url.split('?')[0] === assetPath) return asset(req, res);
  if (req.url.endsWith('/compiler.js')) {
    res.setHeader('Content-Type', 'text/javascript');
    res.setHeader('Cache-Control', 'public,max-age=86400,immutable');
    if (req.url.endsWith('csp/compiler.js')) res.setHeader('Content-Security-Policy', "script-src 'self'");
    if (req.url.startsWith('/bench-')) res.write('(' + instrumentWorker.toString() + ')();\n');
    if (Object.hasOwn(faults, req.url)) {
      res.write(`
        const Instance = WebAssembly.Instance;
        WebAssembly.Instance = function (...args) {
          const native = new Instance(...args).exports;
          const api = { ...native };
          ${faults[req.url]}
          return { exports: api };
        };
      `);
    }
    res.end(req.url === '/standalone/compiler.js' ? worker : req.url === '/default/compiler.js' ? automatic
      : req.url === '/js/compiler.js' ? js : (modes.includes(req.url.split('/')[1]) || req.url.startsWith('/bench-external/'))
      ? external.replaceAll('__TEST_CDN_PORT__', JSON.stringify(String(cdn.address().port))) : embedded);
  } else if (req.url === '/fixture.js') {
    res.setHeader('Content-Type', 'text/javascript');
    res.end(fixture);
  } else {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<div id="root"></div><script type="module" src="/fixture.js"></script>');
  }
});
await new Promise(resolve => cdn.listen(0, '127.0.0.1', resolve));
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  const engine = process.env.PLAYWRIGHT_ENGINE ?? 'chromium';
  browser = await ({ chromium, firefox, webkit }[engine]).launch({ headless: true,
    ...(engine === 'chromium' && process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
  for (const mode of ['default', 'js', 'wasm', 'standalone', 'csp', 'abi', 'trap', ...modes]) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:' + server.address().port + '/' + mode);
    assert.deepEqual(errors, []);
    let patches = 0;
    let fallback = { csp: 'wasm-load', abi: 'wasm-init', 'external-csp': 'wasm-load',
      missing: 'wasm-load', corrupt: 'wasm-load' }[mode];
    if (mode === 'race') {
      const revisions = await page.evaluate(async () => {
        const worker = new Worker('/race/compiler.js', { type: 'module' });
        const replies = [];
        try {
          return await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Startup race timed out')), 5000);
            worker.onerror = event => reject(new Error(event.message));
            worker.onmessage = ({ data }) => {
              replies.push([data.revision, data.result?.document.source]);
              if (data.revision === 3) {
                clearTimeout(timer);
                resolve(replies);
              }
            };
            for (let i = 1; i <= 3; i++) worker.postMessage({
              id: i, documentId: 'race', source: 'newest ' + i, revision: i, protocol: 'patch-v1',
            });
          });
        } finally { worker.terminate(); }
      });
      assert.deepEqual(revisions, [[3, 'newest 3']]);
    }
    async function edit(from, to, valid = true) {
      const { expected, result, stats, patch, workerMs, commitMs } =
        await page.evaluate(args => window.fixture.edit(...args), [from, to]);
      assert.deepStrictEqual(result, expected);
      assert.equal(result.ok, valid);
      assert.equal(stats.backend, fallback || mode === 'js' ? 'v2' : 'v3');
      assert.equal(stats.fallbackReason, fallback);
      if (patch) patches++;
      return { stats, workerMs, commitMs };
    }
    const open = await edit();
    assert.equal(open.stats.route, fallback || mode === 'js' ? 'js' : 'rust-blocks');
    const value = page.locator('[data-rating-value]');
    await expect(value).toHaveText('3');
    const up = page.locator('[data-rating-up]');
    await up.click();
    await up.click();
    await expect(value).toHaveText('5');
    assert.equal(await page.evaluate(() => window.fixture.count), 1);
    if (mode === 'default' || mode === 'wasm' || mode === 'external') {
      const hybrid = await page.evaluate(() => window.fixture.checkHybrid());
      for (const row of hybrid) assert.deepStrictEqual(row.result, row.expected);
      assert.equal(hybrid[0].metrics.backend, 'v3');
      assert.equal(hybrid[0].metrics.route, 'rust-hybrid');
      assert.equal(hybrid[0].metrics.fallbackCodeUnits, '<p id="note">Hello</p>'.length + 'Text\n- one\n\n- two'.length);
      assert.equal(hybrid[0].metrics.syntaxFallback, undefined);
      assert.ok(hybrid.slice(1).every(row => ['presentation', 'rust-hybrid', 'shared-edit'].includes(row.stats.route)),
        JSON.stringify(hybrid.slice(1).map(row => row.stats)));
    }

    // WebKit does not focus buttons on pointer click. Establish the same
    // keyboard focus before testing that a source edit preserves it.
    await up.focus();
    await expect(up).toBeFocused();
    const other = await page.evaluate(() => window.fixture.request({
      documentId: 'other', source: 'Other document', revision: 1,
    }));
    assert.equal(other.result.document.source, 'Other document');
    if (mode === 'wasm' || mode === 'external') {
      const transition = await page.evaluate(async () => {
        const request = args => window.fixture.request({ documentId: 'stream', ...args });
        const source = '<number bind="n" label="Count" initial="3">\n\nValue {{ n';
        const partial = await request({ source, sourcePhase: 'streaming', revision: 1 });
        const patch = await request({ baseRevision: 1, revision: 2, edit: { from: 0, to: 0, insert: 'x' } });
        const final = await request({ source: source + ' }}', sourcePhase: 'final', revision: 3 });
        return [partial.result.status, patch.code, final.result.status, final.incremental.backend];
      });
      assert.deepEqual(transition, ['partial', 'phase-mismatch', 'valid', 'v3']);
    }
    if (mode === 'trap') {
      fallback = 'wasm-session';
      await edit('<theme name="paper">', '<theme name="default">');
      await expect(value).toHaveText('5');
    }
    const first = await edit('Current score', '当前得分');
    await expect(up).toBeFocused();
    await expect(value).toHaveText('5');
    const label = await edit('label="Score"', 'label="评分"');
    await expect(page.getByRole('group', { name: '评分' })).toBeVisible();
    await expect(value).toHaveText('5');
    if (mode === 'wasm') {
      assert.ok(open.stats.wasm.accepted > 0);
      assert.equal(label.stats.wasm.presentationEdits, 2);
    }
    const stale = await page.evaluate(() => window.fixture.request({
      revision: 99, baseRevision: 1, edit: { from: 0, to: 0, insert: 'stale' },
    }));
    assert.equal(stale.code, 'stale-base');
    assert.equal(stale.retryFull, true);
    await edit('{{ score }}', '{{ missing }}', false);
    await expect(value).toHaveText('5');
    await edit('{{ missing }}', '{{ score * 2 }}');
    await expect(value).toHaveText('5');
    if (mode === 'wasm' || mode === 'external') {
      const probe = page.locator('[data-probe="one"]');
      const progress = probe.getByRole('button').first();
      await progress.click();
      await probe.getByText('menu').click();
      const input = probe.locator('input');
      await input.focus();
      await input.evaluate(el => el.setSelectionRange(1, 6));
      const life = await page.evaluate(() => window.fixture.lifecycle);
      await edit('# Component package sample', '## 插入标题 🎯\n\n# Component package sample');
      await expect(input).toBeFocused();
      assert.deepEqual(await input.evaluate(el => [el.selectionStart, el.selectionEnd]), [1, 6]);
      assert.deepEqual(await page.evaluate(() => window.fixture.lifecycle), life);
      await expect(progress).toHaveText('1');
      await expect(value).toHaveText('5');
      const firstProbe = '<state-probe state-key="one">';
      const secondProbe = '<state-probe state-key="two">';
      const second = page.locator('[data-probe="two"] button').first();
      await edit(firstProbe + '\n\n' + secondProbe, secondProbe + '\n\n' + firstProbe);
      assert.deepEqual(await page.locator('[data-probe]').evaluateAll(nodes => nodes.map(n => n.dataset.probe)), ['two', 'one']);
      await expect(input).toBeFocused();
      assert.deepEqual(await input.evaluate(el => [el.selectionStart, el.selectionEnd]), [1, 6]);
      assert.deepEqual(await page.evaluate(() => window.fixture.lifecycle), life);
      // An old snapshot can hide a duplicate writer: save both keys *after* moving.
      await progress.click();
      await second.click();
      const saved = await page.evaluate(() => window.fixture.save());
      assert.equal(saved.records['doc:sample:state:one'].data, 2);
      assert.equal(saved.records['doc:sample:state:two'].data, 1);
      assert.deepEqual(await page.evaluate(() => window.fixture.stateDiagnostics()), []);
      await page.evaluate(s => window.fixture.switchDocument('other', s), saved);
      await expect(progress).toHaveText('0');
      await expect(input).toHaveCount(0);
      await expect(second).toHaveText('0');
      await page.evaluate(s => window.fixture.reload('sample', s), saved);
      await expect(progress).toHaveText('2');
      await expect(second).toHaveText('1');
      await edit(secondProbe, 'Removed');
      const active = await page.evaluate(() => {
        window.dispatchEvent(new Event('probe'));
        return window.fixture.lifecycle;
      });
      assert.deepEqual([active.subscriptions, active.timers, active.events], [1, 1, 1]);
      await edit('Removed', secondProbe);
      await expect(second).toHaveText('1');
      await second.click();
      await expect(second).toHaveText('2');
      assert.equal(await page.evaluate(() => window.fixture.save().records['doc:sample:state:two'].data), 2);
      await page.evaluate(() => window.fixture.reset());
      await expect(progress).toHaveText('0');
      await expect(second).toHaveText('2');
      await progress.click();
      await edit(secondProbe + '\n\n' + firstProbe, firstProbe + '\n\n' + secondProbe);
      await expect(progress).toHaveText('1');
      await expect(second).toHaveText('2');
      assert.deepEqual(await page.evaluate(() => window.fixture.stateDiagnostics()), []);
      await up.click();
      await up.click();
    }
    await edit('max="5"', 'max="4"');
    await expect(value).toHaveText('3');
    await edit('bind="score"', 'bind="stars"', false);
    await edit('{{ score * 2 }}', '{{ stars * 2 }}');
    await expect(value).toHaveText('3');
    if (mode === 'external' && engine === 'chromium') {
      const before = requests;
      await page.context().setOffline(true);
      const backend = await page.evaluate(async () => {
        const worker = new Worker('/external/compiler.js', { type: 'module' });
        try {
          return await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Offline worker timed out')), 5000);
            worker.onerror = event => reject(new Error(event.message));
            worker.onmessage = ({ data }) => { clearTimeout(timer); resolve(data.incremental.backend); };
            worker.postMessage({ id: 1, source: 'Offline' });
          });
        } finally { worker.terminate(); }
      });
      assert.equal(backend, 'v3');
      assert.equal(requests, before);
      await page.context().setOffline(false);
    }
    const disposed = await page.evaluate(() => {
      window.fixture.unload();
      return window.fixture.lifecycle;
    });
    assert.deepEqual([disposed.subscriptions, disposed.timers], [0, 0]);
    assert.ok(patches > 0);
    assert.deepEqual(errors, []);
    console.log(mode, { patches, openToCommitMs: open.commitMs, firstWorkerMs: first.workerMs,
      firstEditToCommitMs: first.commitMs });
    await page.close();
  }
  const rounds = Number(process.env.RMD_V3_BROWSER_ROUNDS ?? 0);
  assert.ok(Number.isSafeInteger(rounds) && rounds >= 0);
  if (rounds) {
    const samples = { embedded: [], external: [] };
    for (let i = 0; i < rounds; i++) {
      for (const name of i % 2 ? ['external', 'embedded'] : ['embedded', 'external']) {
        const page = await browser.newPage();
        // Chromium may report identical requestStart, responseStart and
        // responseEnd for a module Worker. responseEnd is already relative
        // to startTime; this measures the whole request including queueing.
        let workerRequestMs;
        page.on('requestfinished', request => {
          if (!request.url().endsWith('/compiler.js')) return;
          const { responseEnd } = request.timing();
          if (responseEnd > 0) workerRequestMs = responseEnd;
        });
        await page.goto('http://127.0.0.1:' + server.address().port + '/bench-' + name);
        const timing = await page.evaluate(async () => {
          const { startup, stats } = await window.fixture.edit();
          const firstFrame = await new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())));
          const up = document.querySelector('[data-rating-up]');
          up.click();
          await new Promise(resolve => requestAnimationFrame(resolve));
          const interactive = performance.now();
          if (document.querySelector('[data-rating-value]').textContent !== '4' || stats.backend !== 'v3') {
            throw new Error('Expected an interactive V3 result');
          }
          return { ...startup, firstFrame, interactive };
        });
        if (engine === 'chromium') {
          await page.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length > 0);
          timing.fcp = await page.evaluate(() => performance.getEntriesByName('first-contentful-paint')[0].startTime);
        }
        if (workerRequestMs !== undefined) timing.workerRequestMs = workerRequestMs;
        // Measure the transfer separately so that it cannot warm the actual
        // worker or contaminate first paint, DOM or interaction samples.
        timing.scriptFetchMs = await page.evaluate(async () => {
          const start = performance.now();
          const response = await fetch(location.pathname + '/compiler.js', { cache: 'no-store' });
          if (!response.ok || !(await response.arrayBuffer()).byteLength) throw new Error('Missing worker');
          return performance.now() - start;
        });
        samples[name].push(timing);
        await page.close();
      }
    }
    for (const [name, rows] of Object.entries(samples)) {
      const summary = {};
      for (const key of Object.keys(rows[0])) {
        const values = rows.map(row => row[key]).filter(Number.isFinite).sort((a, b) => a - b);
        if (values.length) summary[key] = [0.5, 0.95].map(p => +values[Math.ceil(values.length * p) - 1].toFixed(2));
      }
      console.log(JSON.stringify({ engine, name, rounds, summary, ...(process.env.RMD_V3_RAW && { rows }) }));
    }
  }
} finally {
  await browser?.close();
  server.close();
  cdn.close();
}
