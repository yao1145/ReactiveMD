// Run against either this build or the clean npm consumer from test:boundary.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, firefox, webkit, expect } from '@playwright/test';

const directory = mkdtempSync(join(tmpdir(), 'reactive-md-offline-ir-'));
const cli = process.env.RMD_V3_CONSUMER
  ? join(process.env.RMD_V3_CONSUMER, 'node_modules/reactive-md/bin/reactive-md.mjs')
  : fileURLToPath(new URL('../bin/reactive-md.mjs', import.meta.url));
const input = join(directory, 'handoff.reactive.md');
const source = [
  '# Offline handoff', '', '<slider bind="n" label="Seats" min="1" max="5" initial="2">',
  '', 'Count: {{ n }}', '', '~~~text', '</script><script>window.leaked = true</script>', '~~~',
].join('\n');
writeFileSync(input, source);
function exportHtml(mode) {
  const output = join(directory, mode + '.html');
  const result = spawnSync(process.execPath, [cli, 'build', input, '--mode', mode, '-o', output],
    { cwd: directory, encoding: 'utf8', windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return readFileSync(output, 'utf8');
}
const interactive = exportHtml('interactive');
const staticFile = exportHtml('static');
assert.doesNotMatch(staticFile, /<script\b/i);
assert.doesNotMatch(interactive, /__RMD_OFFLINE_IR_SHA256/);
const payloadPattern = /(<script type="application\/reactive-md\+json" data-reactive-md-auto>)([\s\S]*?)(<\/script>)/;
const original = JSON.parse(interactive.match(payloadPattern)[2]);
const [, ir] = JSON.parse(original.precompiled);
assert.equal(ir.document.source, source);
assert.ok(ir.document.bindings.n && ir.document.nodes.length);
// Use the same actual installed package and standalone runtime as the CLI.
// The one-shot SDK omits status; an explicit final session includes it.
const root = dirname(dirname(cli));
const entry = name => import(pathToFileURL(join(root, 'dist-library', name)).href);
const api = await entry('reactive-md.js');
const server = await entry('reactive-md-react-server.js');
const runtimeScript = readFileSync(join(root, 'dist-standalone/reactive-md-standalone.js'), 'utf8');
const css = readFileSync(join(root, 'dist-library/reactive-md.css'), 'utf8');
function finalHtml(kind) {
  const compileOptions = { sourcePhase: 'final' };
  const session = api.createLocalCompileSession();
  try {
    const compiled = kind === 'single' ? api.compileLocal(source, compileOptions) : session.compile(source, compileOptions);
    assert.ok(compiled.ok);
    const { document } = compiled;
    const runtime = api.createLocalRuntime(document);
    try {
      const rendered = server.renderLocalStaticDocument({ document, runtime });
      assert.ok(rendered.ok);
      const html = api.createShareableHtml({ title: 'Final', source, compiled, compileOptions, css, runtimeScript,
        state: api.createLocalStateFile(document, document.initialState), staticMarkup: rendered.markup });
      const payload = JSON.parse(html.match(payloadPattern)[2]);
      assert.equal(payload.compileOptions.sourcePhase, 'final');
      assert.equal(JSON.parse(payload.precompiled)[1].status, kind === 'single' ? undefined : 'valid');
      return html;
    } finally { runtime.dispose(); }
  } finally { session.dispose(); }
}
const engine = process.env.PLAYWRIGHT_ENGINE ?? 'chromium';
const browser = await ({ chromium, firefox, webkit }[engine]).launch({ headless: true });
try {
  for (const scenario of ['valid', 'missing', 'corrupt', 'forged', 'options', 'blocked']) {
    const payload = structuredClone(original);
    if (scenario === 'missing') delete payload.precompiled;
    if (scenario === 'corrupt' || scenario === 'blocked') payload.precompiled = '{';
    if (scenario === 'options') payload.compileOptions.strict = false;
    if (scenario === 'forged') {
      // Source and state are intact; attempt to change only the published IR.
      const [key, replacement] = JSON.parse(payload.precompiled.replaceAll('Offline handoff', 'Injected content'));
      replacement.document.source = source;
      payload.precompiled = JSON.stringify([key, replacement]);
      assert.notEqual(payload.precompiled, original.precompiled);
      payload.pin = 'sha256:' + createHash('sha256').update(payload.precompiled, 'utf16le').digest('hex');
    }
    const file = join(directory, scenario + '.html');
    writeFileSync(file, interactive.replace(payloadPattern, (_, start, _json, end) =>
      start + JSON.stringify(payload).replaceAll('<', '\\u003c') + end));
    const page = await browser.newPage({ offline: true });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (/^https?:/.test(request.url())) errors.push(request.url()); });
    await page.addInitScript(blocked => {
      // The default CLI policy permits inline runtime JS, not Wasm compilation.
      // Count attempts, not successes: a source miss must replay under that CSP.
      window.attempts = 0;
      if (blocked) window.WebAssembly = undefined;
      else WebAssembly.Module = new Proxy(WebAssembly.Module, {
        construct(target, args) { window.attempts++; return Reflect.construct(target, args); },
      });
    }, scenario === 'blocked');
    await page.goto(pathToFileURL(file).href);
    await expect(page.locator('[data-reactive-md-compile]')).toHaveAttribute('data-reactive-md-compile',
      scenario === 'valid' ? 'precompiled' : 'source');
    await expect(page.getByRole('heading', { name: 'Offline handoff' })).toBeVisible();
    await page.getByRole('slider', { name: 'Seats' }).press('ArrowRight');
    await expect(page.locator('.local-document')).toContainText('Count: 3');
    assert.equal(await page.evaluate(() => Boolean(window.leaked)), false);
    assert.equal(await page.evaluate(() => window.attempts > 0), !['valid', 'blocked'].includes(scenario));
    assert.deepEqual(errors, []);
    await page.close();
    console.log('PASS', engine, 'offline', scenario);
  }
  for (const kind of ['single', 'session']) {
    const path = join(directory, 'final-' + kind + '.html');
    writeFileSync(path, finalHtml(kind));
    const page = await browser.newPage({ offline: true });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (/^https?:/.test(request.url())) errors.push(request.url()); });
    await page.goto(pathToFileURL(path).href);
    await expect(page.locator('[data-reactive-md-compile]')).toHaveAttribute('data-reactive-md-compile', 'precompiled');
    await page.getByRole('slider', { name: 'Seats' }).press('ArrowRight');
    await expect(page.locator('.local-document')).toContainText('Count: 3');
    assert.deepEqual(errors, []);
    await page.close();
    console.log('PASS', engine, 'offline explicit final', kind);
  }
  const page = await browser.newPage({ offline: true, javaScriptEnabled: false });
  await page.goto(pathToFileURL(join(directory, 'static.html')).href);
  await expect(page.locator('.local-document')).toContainText('Count: 2');
  console.log('PASS', engine, 'script-free static file');
} finally { await browser.close(); }
