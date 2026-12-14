// Verify the production files without a dev server, source aliases or a network service.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit, expect } from '@playwright/test';

const engines = { chromium, firefox, webkit };
const selected = process.argv.slice(2);
const root = resolve('dist');
const base = '/guides/quote/';
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
const report = { base, browsers: {} };
const requests = [];
let failure;

// All pages run sequentially. Inject resource failures at the HTTP boundary.
const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname === '/favicon.ico') { res.writeHead(204).end(); return; }
  const name = pathname.slice(base.length) + (pathname.endsWith('/') ? 'index.html' : '');
  const file = resolve(root, name);
  if (!pathname.startsWith(base) || !file.startsWith(root + sep) || !mime[extname(file)]) {
    res.writeHead(404).end();
    return;
  }
  requests.push(pathname);
  let bytes;
  try { bytes = readFileSync(file); }
  catch { res.writeHead(404).end(); return; }
  if (failure === 'csp') res.setHeader('Content-Security-Policy', "script-src 'self'");
  if (name.endsWith('.wasm')) {
    if (failure === 'missing') { res.writeHead(404).end(); return; }
    if (failure === 'corrupt') bytes = Buffer.concat([bytes, Buffer.of(0)]);
  }
  res.setHeader('Content-Type', mime[extname(file)]);
  res.end(bytes);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = 'http://127.0.0.1:' + server.address().port + base;

async function checkPage(browser, name, options, check) {
  requests.length = 0;
  const page = await browser.newPage(options);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => {
    if (/^https?:/.test(req.url()) && (options.offline || !req.url().startsWith(url))) {
      errors.push('Unexpected request: ' + req.url());
    }
  });
  try {
    const data = await check(page);
    assert.deepEqual(errors, []);
    console.log('PASS', browser.browserType().name(), name);
    return data;
  } catch (error) {
    console.error(name, { errors, requests, body: (await page.locator('body').innerText()).slice(0, 500) });
    throw error;
  } finally { await page.close(); }
}

async function moveRate(page) {
  const slider = page.getByRole('slider', { name: 'Rate' });
  for (let i = 0; i < 5; i++) await slider.press('ArrowRight');
}

async function checkQuote(page, value = 170) {
  await expect(page.locator('.local-document')).toContainText('报价 🧾 ' + value + ' / ' + value);
}

async function browserESM(browser, scenario, expected) {
  return checkPage(browser, scenario, {}, async page => {
    const noWorker = scenario.startsWith('no-worker');
    failure = scenario.endsWith('csp') ? 'csp' : scenario;
    await page.addInitScript(disabled => {
      window.quoteWorkers = [];
      window.Worker = disabled ? undefined : class extends Worker {
        constructor(url, options) {
          super(url, options);
          window.quoteWorkers.push({ path: new URL(url).pathname, type: options?.type });
        }
      };
    }, noWorker);
    await page.goto(url + 'browser/');
    await expect(page.locator('#status')).toHaveText(expected);
    await expect(page.locator('output')).toHaveText('170');
    await moveRate(page);
    await expect(page.locator('output')).toHaveText('160');
    const workers = await page.evaluate(() => window.quoteWorkers);
    const binaries = requests.filter(p => p.endsWith('.wasm'));
    assert.equal(workers.length, noWorker ? 0 : 1);
    assert.equal(binaries.length, noWorker ? 0 : 1);
    if (!noWorker) {
      assert.equal(workers[0].type, 'module');
      assert.ok(workers[0].path.startsWith(base + 'assets/') && requests.includes(workers[0].path));
      assert.deepEqual(readFileSync(resolve(root, binaries[0].slice(base.length))),
        readFileSync(new URL(import.meta.resolve('reactive-md/compiler/v3.wasm'))));
    }
    return { expected, workers, binaries };
  });
}

async function editor(browser) {
  return checkPage(browser, 'edit, save, switch and unmount', {}, async page => {
    await page.addInitScript(() => {
      const active = new Set();
      window.workerStats = { started: 0, active: 0 };
      window.Worker = class extends Worker {
        constructor(...args) {
          super(...args);
          active.add(this);
          window.workerStats.started++;
          window.workerStats.active = active.size;
        }
        terminate() {
          active.delete(this);
          window.workerStats.active = active.size;
          super.terminate();
        }
      };
    });
    await page.goto(url + 'editor/');
    const button = name => page.getByRole('button', { name, exact: true });
    const input = page.locator('.cm-content[contenteditable=true]');
    const preview = page.getByRole('region', { name: 'Preview' });
    const marker = 'rmd0123456789xyz';
    await checkQuote(page);
    await input.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' ' + marker);
    await page.keyboard.insertText(' 中文🧾');
    await expect(preview).toContainText(marker + ' 中文🧾');
    await moveRate(page);
    await checkQuote(page, 160);
    await button('Save').click();
    await button('Open B').click();
    await checkQuote(page);
    await expect(preview).not.toContainText(marker);
    await expect(input).not.toContainText(marker);
    await input.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' otherDraft');
    await button('Open A').click();
    await expect(input).toContainText(marker + ' 中文🧾');
    await expect(preview).not.toContainText('otherDraft');
    await checkQuote(page, 160);
    await button('Close').click();
    await expect(input).toHaveCount(0);
    await expect(preview).toHaveCount(0);
    await page.waitForFunction(() => window.workerStats.active === 0, undefined, { timeout: 5000 });
    const workers = await page.evaluate(() => window.workerStats);
    assert.ok(workers.started > 0);
    await page.reload();
    await checkQuote(page, 160);
    await expect(preview).toContainText(marker + ' 中文🧾');
    return workers;
  });
}

async function hydrate(browser) {
  const text = await checkPage(browser, 'server markup without JS', { javaScriptEnabled: false }, async page => {
    await page.goto(url + 'ssr/');
    await checkQuote(page);
    return page.locator('#quote article').innerText();
  });
  return checkPage(browser, 'hydrate once and dispose', {}, async page => {
    await page.goto(url + 'ssr/');
    const view = page.locator('#quote');
    await expect(view).toHaveAttribute('data-active', '1');
    assert.equal(await view.locator('article').innerText(), text);
    await moveRate(page);
    await checkQuote(page, 160);
    assert.equal(await view.getAttribute('data-error'), null);
    await expect(view).toHaveAttribute('data-reused', 'true');
    await expect(view).toHaveAttribute('data-registrations', '1');
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(view).toHaveAttribute('data-active', '0');
    return { reused: true, subscriptions: 1, afterClose: 0 };
  });
}

async function exports(browser) {
  const staticFile = resolve(root, 'static.html');
  assert.doesNotMatch(readFileSync(staticFile, 'utf8'), /<script\b/i);
  await checkPage(browser, 'scriptless static file', { offline: true, javaScriptEnabled: false }, async page => {
    await page.goto(pathToFileURL(staticFile).href);
    await checkQuote(page);
  });
  const file = pathToFileURL(resolve(root, 'offline.html')).href;
  await checkPage(browser, 'offline file without JS', { offline: true, javaScriptEnabled: false }, async page => {
    await page.goto(file);
    await checkQuote(page);
  });
  for (const run of [1, 2]) {
    await checkPage(browser, 'offline open ' + run, { offline: true }, async page => {
      await page.goto(file);
      await expect(page.locator('[data-reactive-md-compile]')).toHaveAttribute('data-reactive-md-compile', 'precompiled');
      await checkQuote(page);
      await moveRate(page);
      await checkQuote(page, 160);
    });
  }
  return { scriptless: true, opens: 2, httpRequests: 0 };
}

try {
  for (const name of selected.length ? selected : Object.keys(engines)) {
    assert.ok(Object.hasOwn(engines, name), 'Expected chromium, firefox or webkit');
    const browser = await engines[name].launch({ headless: true });
    const result = report.browsers[name] = { version: browser.version(), esm: {} };
    try {
      for (const [scenario, expected] of Object.entries({
        normal: 'worker / v3', csp: 'worker / v2', corrupt: 'worker / v2', missing: 'worker / v2',
        'no-worker': 'fallback / v3', 'no-worker-csp': 'fallback / v2',
      })) result.esm[scenario] = await browserESM(browser, scenario, expected);
      failure = undefined;
      result.editor = await editor(browser);
      result.ssr = await hydrate(browser);
      result.html = await exports(browser);
      if (existsSync('selector/verify.mjs')) {
        const { checkSelector } = await import('./selector/verify.mjs');
        result.selector = await checkSelector(browser, url, checkPage, checkQuote);
      }
    } finally { await browser.close(); }
  }
  report.verified = true;
} finally {
  server.close();
  writeFileSync('dist/consumer-check.json', JSON.stringify(report, null, 2) + '\n');
}
