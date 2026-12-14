import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit, expect } from '@playwright/test';
import { build, preview } from 'vite';

// Run with two packed tarballs. The Vite tools come from this checkout; the
// Node, SSR, app and Worker imports resolve only from an independent npm tree.
const [engine, selector, output = 'artifacts/p4-plugins'] = process.argv.slice(2);
const soak = Number(process.env.RMD_SELECTOR_EDITS ?? 0);
assert.ok(Number.isSafeInteger(soak) && soak >= 0 && soak % 2 === 0, 'RMD_SELECTOR_EDITS must be even');
if (soak) assert.equal(typeof globalThis.gc, 'function', 'Long rename soak requires node --expose-gc');
assert.ok(engine && selector, 'node scripts/verify-p4-plugins.mjs ENGINE.tgz SELECTOR.tgz [output]');
const directory = mkdtempSync(join(tmpdir(), 'reactive-md-selector-'));
mkdirSync(output, { recursive: true });
const write = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const integrity = file => 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64');
const report = {
  engineSha256: digest(engine), selectorSha256: digest(selector), node: process.version,
  started: new Date().toISOString(), browsers: [], status: 'running',
};
const persist = () => write(join(output, 'report.json'), report);
persist();

function npm(...args) {
  const cli = process.env.npm_execpath || join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const flags = { cwd: directory, windowsHide: true, encoding: 'utf8' };
  return existsSync(cli)
    ? execFileSync(process.execPath, [cli, ...args], flags)
    : execFileSync('npm', args, flags);
}

const json = value => JSON.parse(JSON.stringify(value));
const visit = async (page, name, input) => page.evaluate(([name, input]) => window.pluginTest[name](input), [name, input]);

async function browserCheck(browserType, url, fixtures, oracle, strictMode) {
  const browser = await browserType.launch({ headless: true });
  const summary = { engine: browserType.name(), version: browser.version(), strictMode, frames: [] };
  report.browsers.push(summary);
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.goto(url);
    await page.waitForFunction(() => window.pluginTest !== undefined, null, { timeout: 10000 });
    await expect(page.locator('[data-discount-static]')).toContainText('15%');
    await expect(page.locator('#app')).toContainText('170');
    const inspect = () => visit(page, 'inspect');
    const select = page.locator('[data-discount="quote"]').first();
    const tap = async n => select.getByRole('button', { name: n + '%', exact: true }).click();
    const history = async n => expect(select).toHaveAttribute('data-discount-changes', String(n));
    const current = async n => expect(select.locator('output')).toHaveText(n + '%');
    const stale = async () => assert.deepEqual(await visit(page, 'attempt'), {
      ok: false, codes: ['local.runtime.state.stale-handle'],
    });
    const edit = async (name, source) => {
      const { result, analysis, ...stats } = await visit(page, 'edit', source);
      assert.deepStrictEqual(json({ result, analysis }), json(oracle(source)), name + ': real Worker JS oracle');
      summary.frames.push({ name, ok: result.ok, ...stats });
    };
    const { edits } = fixtures;
    await edit('single', edits.single);
    await current(15);
    await tap(20);
    await current(20);
    await history(1);
    await expect(page.locator('#app')).toContainText('160');
    const initial = await inspect();
    if (strictMode) assert.ok(initial.resources.mounts >= 2 && initial.resources.cleanups >= 1, 'StrictMode must replay effects');
    await edit('prefix', edits.prefix);
    await current(20);
    await history(1);
    await edit('pair', edits.pair);
    const second = page.locator('[data-discount="second"]');
    await second.getByRole('button', { name: '25%', exact: true }).click();
    await edit('reorder', edits.reorder);
    await current(20);
    await history(1);
    await expect(second.locator('output')).toHaveText('25%');
    await expect(second.locator('[data-discount-previous]')).toContainText('15%');
    await select.locator('[data-discount-previous]').click();
    await current(15);
    await history(2);
    await edit('beforeDelete', edits.single);
    await history(2);
    await visit(page, 'capture');
    await edit('removed', edits.removed);
    await expect(select).toHaveCount(0);
    await stale();
    await edit('undoDelete', edits.single);
    await history(2);
    await stale();
    await edit('duplicate', edits.duplicate);
    await expect(page.locator('[data-discount="quote"]')).toHaveCount(2);
    assert.ok((await inspect()).diagnostics.includes('local.runtime.state.duplicate-key'));
    await edit('undoDuplicate', edits.single);
    await expect(page.locator('[data-discount="quote"]')).toHaveCount(1);
    for (const [name, source] of fixtures.sequence.slice(-5)) {
      await edit(name, source);
      if (name === 'complete') {
        await history(2);
        await tap(20);
        await history(3);
      } else if (name === 'rename') {
        await expect(page.locator('[data-discount="other"]')).toHaveAttribute('data-discount-changes', '0');
      } else {
        await history(3);
        await current(20);
      }
    }
    await edit('restoreSample', edits.single);
    await history(3);
    const sidecar = (await inspect()).sidecar;
    const record = Object.values(sidecar.records).find(record => record.key.endsWith(':quote'));
    assert.equal(record.stateVersion, 2);
    await visit(page, 'capture');
    await visit(page, 'change', { documentId: 'quote-b', sidecar });
    await history(0);
    await stale();
    await visit(page, 'change', { documentId: 'quote-a', sidecar });
    await history(3);
    await stale();

    // A deliberate, schema-1 sidecar, followed by an unsupported newer one.
    record.data = 25;
    record.stateVersion = 1;
    await visit(page, 'change', { documentId: 'quote-a', sidecar });
    await history(1);
    await expect(select.locator('[data-discount-previous]')).toContainText('25%');
    await current(15);
    assert.equal((await inspect()).sidecar.records[record.key].stateVersion, 1, 'no write on mount');
    await tap(20);
    assert.equal((await inspect()).sidecar.records[record.key].stateVersion, 2);
    record.stateVersion = 3;
    await visit(page, 'change', { documentId: 'quote-a', sidecar });
    await history(0);
    await visit(page, 'capture');
    await visit(page, 'unload');
    await stale();
    const end = await inspect();
    assert.equal(end.resources.mounts, end.resources.cleanups);
    assert.equal(end.resources.timers, 0);
    assert.equal(end.resources.subscriptions, 0);
    for (const kind of ['restored', 'initialized', 'retained', 'released', 'migrated']) {
      assert.ok(end.events.some(event => event.kind === kind), 'missing lifecycle event: ' + kind);
    }
    assert.ok(end.events.every(event => Object.keys(event).every(key =>
      ['kind', 'reason', 'version', 'fromVersion'].includes(key))), 'lifecycle events must be metadata only');
    assert.ok(end.events.some(event => event.reason === 'unsupported-version'));
    await visit(page, 'change', { documentId: 'external', external: true });
    await history(0);
    assert.deepEqual(await visit(page, 'versionSwitch'), {
      saved: true, migrated: 19, stale: false, after: false, data: 19, version: 2,
    });
    if (soak && !strictMode && browserType.name() === 'chromium') {
      const cdp = await page.context().newCDPSession(page);
      summary.schemaChecks = [];
      const batchSize = Math.min(500, soak / 2);
      for (let edit = 0; edit < soak;) {
        const length = Math.min(batchSize, soak - edit);
        const row = await visit(page, 'schemaBatch', length);
        edit += length;
        assert.equal(row.steps, edit);
        assert.equal(row.migrations, Math.ceil(edit / 2));
        await cdp.send('HeapProfiler.collectGarbage');
        const { usedSize: heapUsed } = await cdp.send('Runtime.getHeapUsage');
        summary.schemaChecks.push({ ...row, edit, heapUsed });
        persist();
      }
      await visit(page, 'schemaBatch', 0);
      await cdp.detach();
    }
    await visit(page, 'capture');
    await visit(page, 'unload');
    assert.equal((await inspect()).schedulerJobs, 0);
    assert.equal((await visit(page, 'attempt')).ok, true, 'the host retains ownership of an injected registry');
    await visit(page, 'stop');
    const final = await inspect();
    assert.equal(final.resources.timers, 0);
    assert.equal(final.resources.subscriptions, 0);
    assert.deepEqual(final.errors, []);
    assert.deepEqual(errors, []);
    summary.lifecycle = [...new Set(end.events.map(event => event.kind + ':' + event.reason))];
    assert.ok(summary.frames.some(frame => frame.route?.startsWith('rust-')));
    assert.ok(summary.frames.some(frame => frame.route === 'shared-edit' || frame.route === 'js'));
    assert.ok(summary.frames.some(frame => frame.patch));
    summary.resources = final.resources;
    summary.status = 'passed';
    persist();
  } finally { await browser.close(); }
}

try {
  copyFileSync(engine, join(directory, 'engine.tgz'));
  copyFileSync(selector, join(directory, 'selector.tgz'));
  const deps = JSON.parse(readFileSync('package.json', 'utf8')).devDependencies;
  write(join(directory, 'package.json'), {
    name: 'selector-consumer', version: '1.0.0', private: true, type: 'module',
    dependencies: {
      react: deps.react, 'react-dom': deps['react-dom'],
      'reactive-md': 'file:engine.tgz', 'reactive-md-discount-selector': 'file:selector.tgz',
    },
  });
  const flags = ['--strict-peer-deps', '--ignore-scripts', '--prefer-offline', '--no-audit', '--no-fund'];
  npm('install', '--package-lock-only', ...flags);
  npm('ci', ...flags);
  npm('ls', '--all');
  report.lockSha256 = digest(join(directory, 'package-lock.json'));
  const { packages } = JSON.parse(readFileSync(join(directory, 'package-lock.json'), 'utf8'));
  report.installed = {};
  for (const [name, file] of [['reactive-md', engine], ['reactive-md-discount-selector', selector]]) {
    const entry = packages['node_modules/' + name];
    const manifest = JSON.parse(readFileSync(join(directory, 'node_modules', name, 'package.json'), 'utf8'));
    assert.equal(entry.integrity, integrity(file));
    assert.equal(entry.version, manifest.version);
    assert.equal(manifest.name, name);
    report.installed[name] = { version: entry.version, peers: manifest.peerDependencies, integrity: entry.integrity };
  }
  cpSync('tests/fixtures/p4-selector', directory, { recursive: true });
  copyFileSync('tests/fixtures/p4-nested-selector.mjs', join(directory, 'trace.mjs'));
  const { check, oracle } = await import(pathToFileURL(join(directory, 'check.mjs')));
  const fixtures = await import(pathToFileURL(join(directory, 'shared.mjs')));
  const { markup, ...results } = check();
  report.nodeChecks = results;
  persist();
  if (soak) {
    const { verifyLongRename } = await import(pathToFileURL(join(directory, 'long-rename.mjs')));
    await verifyLongRename(soak, progress => { report.longRename = progress; persist(); });
  }
  writeFileSync(join(directory, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"></head><body>'
    + '<main id="app">' + markup + '</main><script type="module" src="/app.mjs"></script></body></html>');
  const engines = { chromium, firefox, webkit };
  const requested = process.env.RMD_PLUGIN_BROWSERS?.split(',') ?? Object.keys(engines);
  for (const strict of [false, true]) {
    const config = { root: directory, configFile: false, publicDir: false, logLevel: 'error',
      define: { 'process.env.NODE_ENV': JSON.stringify(strict ? 'development' : 'production') } };
    await build({ ...config, build: { outDir: strict ? 'strict' : 'production' } });
    const server = await preview({ ...config, build: { outDir: strict ? 'strict' : 'production' },
      preview: { host: '127.0.0.1', port: 0, open: false } });
    try {
      const url = 'http://127.0.0.1:' + server.httpServer.address().port;
      for (const engine of strict ? ['chromium'] : requested) {
        assert.ok(Object.hasOwn(engines, engine));
        await browserCheck(engines[engine], url, fixtures, oracle, strict);
      }
    } finally { await server.close(); }
  }
  report.status = 'passed';
  console.log('PASS', report.browsers.map(test => test.engine + ':' + test.frames.length), resolve(output));
} catch (error) {
  report.status = 'failed';
  report.error = String(error.message).slice(0, 600);
  console.error('Independent consumer:', directory);
  throw error;
} finally {
  report.finished = new Date().toISOString();
  persist();
  // Retain failed consumers to reproduce errors. Only release the private
  // directory allocated by this run, never an input or shared npm directory.
  if (report.status === 'passed' && dirname(directory) === resolve(tmpdir())
    && directory.startsWith(join(tmpdir(), 'reactive-md-selector-'))) {
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}
