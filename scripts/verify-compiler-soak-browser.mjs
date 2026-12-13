import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build } from 'vite';
import { exported, identify } from './compiler-soak-package.mjs';

// Production React + real dedicated Worker. Use the public component package
// sample, keeping its two persistent-state controls mounted across revisions.
// This is a retention and parity gate, NOT a keyboard/paint benchmark.
const edits = Number(process.argv[2] ?? 10_000);
assert.ok(Number.isSafeInteger(edits) && edits >= 20 && edits % 20 === 0);
const output = resolve(process.argv[3] ?? 'artifacts/compiler-soak/browser.json');
await mkdir(dirname(output), { recursive: true });
const entries = ['reactive-md/compiler/session', 'reactive-md/react/runtime', 'reactive-md/react',
  'reactive-md/sdk', 'reactive-md/presets/default', 'reactive-md'];
async function bundle(entry) {
  const [result] = await build({
    configFile: false, publicDir: false, logLevel: 'error',
    resolve: { dedupe: ['react', 'react-dom'],
      alias: Object.fromEntries(entries.map(id => [id, fileURLToPath(exported(id))])) },
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: { write: false, lib: { entry: 'tests/browser/compiler-v3-' + entry + '.mjs', formats: ['es'] },
      rolldownOptions: { output: { codeSplitting: false } } },
  });
  return result.output.find(item => item.isEntry).code;
}
const fixture = await bundle('fixture');
const compiler = await bundle('default-worker');
const server = createServer((req, res) => {
  if (req.url === '/fixture.js' || req.url === '/soak/compiler.js') {
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    res.end(req.url === '/fixture.js' ? fixture : compiler);
  } else {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<div id="root"></div><script type="module" src="/fixture.js"></script>');
  }
});
await new Promise(resolveReady => server.listen(0, '127.0.0.1', resolveReady));
const report = { ...identify(), status: 'running', started: new Date().toISOString(), targetEdits: edits,
  method: 'One dedicated default V3 Worker, React DOM and fresh JS session reference per revision; recursive comparison of every own enumerable data field including source, status and diagnostics. CDP HeapProfiler.collectGarbage and Runtime.getHeapUsage on separate targets (bytes); no latency inference.',
  fixtureSha256: createHash('sha256').update(fixture).digest('hex'),
  workerSha256: createHash('sha256').update(compiler).digest('hex'),
  errors: [], checkpoints: [], counts: { edits: 0, comparisons: 0, patches: 0, invalid: 0 } };
const save = () => writeFile(output, JSON.stringify(report, null, 2) + '\n');

// Playwright exposes a page CDP session. The dedicated Worker is a separate
// target with its own V8 heap; never substitute page heap for Worker memory.
async function workerProtocol(browser, url) {
  const cdp = await browser.newBrowserCDPSession();
  const { targetInfos } = await cdp.send('Target.getTargets');
  const target = targetInfos.find(t => t.type === 'worker' && t.url === url);
  assert.ok(target, 'No Worker CDP target: ' + JSON.stringify(targetInfos.map(t => [t.type, t.url])));
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
  let id = 0;
  const jobs = new Map();
  cdp.on('Target.receivedMessageFromTarget', event => {
    if (event.sessionId !== sessionId) return;
    const message = JSON.parse(event.message);
    const job = jobs.get(message.id);
    if (!job) return;
    jobs.delete(message.id);
    if (message.error) job.reject(new Error(message.error.message));
    else job.resolve(message.result);
  });
  return {
    send(method) {
      const token = ++id;
      let timer;
      return new Promise((resolveJob, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out: ' + method)), 10_000);
        jobs.set(token, { resolve: resolveJob, reject });
        cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: token, method }) }).catch(reject);
      }).finally(() => { clearTimeout(timer); jobs.delete(token); });
    },
    close: () => cdp.detach(),
  };
}

async function collect(session) {
  await session.send('HeapProfiler.collectGarbage');
  return session.send('Runtime.getHeapUsage');
}

async function batch({ offset, length, initial }) {
  const fixture = window.fixture;
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  function equal(left, right, path) {
    if (Object.is(left, right)) return;
    check(left && right && typeof left === 'object' && typeof right === 'object', 'value: ' + path);
    check(Array.isArray(left) === Array.isArray(right), 'array: ' + path);
    const keys = Object.keys(left);
    check(keys.length === Object.keys(right).length, 'keys: ' + path);
    for (const key of keys) {
      check(Object.hasOwn(right, key), 'missing: ' + path + '.' + key);
      equal(left[key], right[key], path + '.' + key);
    }
  }
  const first = '<state-probe state-key="one">';
  const second = '<state-probe state-key="two">';
  const pair = first + '\n\n' + second;
  const swapped = second + '\n\n' + first;
  const entries = {};
  let source = initial;
  let patches = 0;
  let invalid = 0;
  for (let i = offset; i < offset + length; i += 20) {
    const token = String(i / 20);
    const changes = [
      ['Current score', 'Current score ' + token], ['Current score ' + token, 'Current score'],
      ['label="Score"', 'label="评分 ' + token + '"'], ['label="评分 ' + token + '"', 'label="Score"'],
      ['{{ score }}', '{{ missing }}', false], ['{{ missing }}', '{{ score * 2 }}'],
      ['{{ score * 2 }}', '{{ score }}'], [pair, swapped], [swapped, pair],
      [second, 'Placeholder ' + token], ['Placeholder ' + token, second],
      ['# Component', '## 新标题 🧪\n\n# Component'], ['## 新标题 🧪\n\n# Component', '# Component'],
      ['Notes', 'Notes ' + token], ['Notes ' + token, 'Notes'],
      ['{{ lock }}', '{{ missingLock }}', false], ['{{ missingLock }}', '{{ lock }}'],
      ['package sample', 'package sample v' + token], ['package sample v' + token, 'package sample α'],
      ['package sample α', 'package sample'],
    ];
    for (const [k, [from, to, valid = true]] of changes.entries()) {
      const revision = i + k + 1;
      const next = source.replace(from, to);
      check(next !== source, 'no-op edit at ' + revision);
      source = next;
      const row = await fixture.edit(from, to);
      if (valid) check(row.result.document?.source === source, 'wrong source at ' + revision);
      equal(row.result, row.expected, 'revision ' + revision);
      check(row.result.ok === valid, 'unexpected status at ' + revision);
      check(row.stats.backend === 'v3', 'unexpected backend at ' + revision);
      for (const key of ['parse', 'semantic']) {
        const size = row.stats[key]?.entries;
        if (size !== undefined) entries[key] = size;
      }
      if (row.patch) patches++;
      if (!valid) invalid++;
      const active = k === 9 ? 1 : 2;
      check(fixture.lifecycle.timers === active && fixture.lifecycle.subscriptions === active, 'lifecycle at ' + revision);
      check(document.querySelector('[data-probe="one"] button')?.textContent === '1', 'lost state at ' + revision);
      check(document.querySelector('[data-rating-value]')?.textContent === '4', 'lost binding at ' + revision);
    }
  }
  check(source === initial, 'incomplete edit/undo cycle');
  return { entries, patches, invalid, count: fixture.count, lifecycle: fixture.lifecycle, diagnostics: fixture.stateDiagnostics() };
}

let browser;
try {
  browser = await chromium.launch({ headless: true,
    ...(process.env.PLAYWRIGHT_CHANNEL && { channel: process.env.PLAYWRIGHT_CHANNEL }) });
  report.browser = browser.version();
  const page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  const url = 'http://127.0.0.1:' + server.address().port + '/soak';
  await page.goto(url);
  const first = await page.evaluate(() => window.fixture.edit());
  assert.deepStrictEqual(first.result, first.expected);
  assert.ok(first.result.ok);
  assert.equal(first.stats.backend, 'v3');
  report.counts.comparisons++;
  report.initialChars = first.result.document.source.length;
  await page.locator('[data-rating-up]').click();
  await page.locator('[data-probe="one"] button').first().click();
  const pageSession = await page.context().newCDPSession(page);
  const workerSession = await workerProtocol(browser, url + '/compiler.js');
  for (let i = 0; i < edits;) {
    const length = Math.min(500, edits - i);
    const sample = await page.evaluate(batch, { offset: i, length, initial: first.result.document.source });
    i += length;
    assert.equal(sample.count, i + 1);
    assert.deepEqual(sample.diagnostics, []);
    assert.deepEqual(report.errors, []);
    report.counts.comparisons += length;
    report.counts.edits += length;
    report.counts.patches += sample.patches;
    report.counts.invalid += sample.invalid;
    const worker = await collect(workerSession);
    const host = await collect(pageSession);
    const dom = await pageSession.send('Memory.getDOMCounters');
    report.checkpoints.push({ edit: i, worker, host, dom, entries: sample.entries, lifecycle: sample.lifecycle });
    console.log(i, 'worker/page', worker.usedSize, host.usedSize, 'nodes/listeners', dom.nodes, dom.jsEventListeners);
    await save();
  }
  const disposal = await page.evaluate(() => {
    const fixture = window.fixture;
    const original = fixture.save();
    fixture.switchDocument('another', original);
    const other = document.querySelector('[data-probe="one"] button')?.textContent;
    fixture.reload('sample', original);
    const restored = document.querySelector('[data-probe="one"] button')?.textContent;
    fixture.unload();
    return { other, restored, lifecycle: fixture.lifecycle };
  });
  assert.equal(disposal.other, '0');
  assert.equal(disposal.restored, '1');
  assert.equal(disposal.lifecycle.timers, 0);
  assert.equal(disposal.lifecycle.subscriptions, 0);
  assert.deepEqual(report.errors, []);
  report.disposal = disposal;
  await workerSession.close();
  await page.close();
  assert.equal(report.counts.edits, edits);
  assert.ok(report.counts.patches > 0);
  assert.equal(report.counts.comparisons, edits + 1);
  assert.equal(report.counts.invalid, edits / 10);
  const steady = report.checkpoints.filter(row => row.edit >= edits / 2);
  report.postWarmup = {};
  for (const key of ['worker', 'host']) {
    const sizes = steady.map(row => row[key].usedSize);
    report.postWarmup[key] = { startEdit: steady[0].edit, startBytes: sizes[0],
      endBytes: sizes.at(-1), deltaBytes: sizes.at(-1) - sizes[0],
      rangeBytes: Math.max(...sizes) - Math.min(...sizes) };
  }
  report.status = 'passed';
} finally {
  if (report.status !== 'passed') report.status = 'failed';
  report.finished = new Date().toISOString();
  await save();
  await browser?.close();
  server.close();
}
