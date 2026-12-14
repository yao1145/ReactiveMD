import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect } from '@playwright/test';

async function exercise(page, checkQuote) {
  await checkQuote(page);
  await page.getByRole('button', { name: '20%', exact: true }).click();
  await checkQuote(page, 160);
  await page.locator('[data-discount-previous]').click();
  await checkQuote(page);
}

// A second project with its own directory registration, not a rewrite of the
// exported HTML. npm run can use the same pinned tools from the parent project.
function exportAt(project) {
  execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'export:selector'], {
    cwd: project, windowsHide: true, stdio: 'inherit',
  });
}

// The normal virtual host keeps its real paths. Only the two standalone
// payloads are portable. Build each pair once, independent of the browser.
let viteDigests;
async function standaloneDigests(root, forbidden) {
  const { createServer } = await import('vite');
  const { reactiveMd } = await import('reactive-md/vite');
  const server = await createServer({
    root, configFile: false, logLevel: 'error', plugins: [reactiveMd({ includeMinimal: true })],
    server: { middlewareMode: true }, optimizeDeps: { noDiscovery: true },
  });
  try {
    const { discovery } = await server.ssrLoadModule('virtual:reactive-md/host');
    assert.equal(discovery.plugins[0].file,
      realpathSync(resolve(root, 'plugin/discount-selector/index.ts')).replaceAll('\\', '/'));
    const hashes = {};
    for (const name of ['virtual:reactive-md/bundle', 'virtual:reactive-md-minimal-bundle']) {
      const { default: bundle } = await server.ssrLoadModule(name);
      assert.ok(!bundle.error, bundle.error);
      const text = JSON.stringify(bundle);
      assert.ok(!forbidden.some(path => text.includes(path)), name + ' leaks a project path');
      hashes[name] = createHash('sha256').update(text).digest('hex');
    }
    return hashes;
  } finally {
    await server.close();
  }
}

async function repeatExport() {
  const project = mkdtempSync(resolve('dist', '报价 副本-'));
  for (const file of ['package.json', 'selector/plugin/discount-selector/index.ts',
    'dist/selector.reactive.md', 'dist/declarations.json']) {
    const target = resolve(project, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(file, target);
  }
  exportAt(project);
  const root = realpathSync('.');
  const forbidden = [root, root.replaceAll('\\', '/'), JSON.stringify(root).slice(1, -1), pathToFileURL(root).href];
  for (const mode of ['static', 'interactive']) {
    const relative = 'dist/selector-' + mode + '.html';
    const first = readFileSync(relative);
    const second = readFileSync(resolve(project, relative));
    assert.ok(!forbidden.some(path => first.includes(path) || second.includes(path)),
      mode + ' export contains the absolute project root');
    assert.ok(first.equals(second), mode + ' export differs between project roots');
  }
  if (!viteDigests) {
    const first = await standaloneDigests(resolve('selector'), forbidden);
    const second = await standaloneDigests(resolve(project, 'selector'), forbidden);
    assert.deepEqual(first, second, 'Vite standalone bundles differ between project roots');
    viteDigests = first;
  }
  return resolve(project, 'dist/selector-interactive.html');
}

export async function checkSelector(browser, url, checkPage, checkQuote) {
  const sourceFile = resolve('dist/selector.reactive.md');
  const marker = 'EditedIn' + browser.browserType().name();
  await checkPage(browser, 'edit and download a plugin document', {}, async page => {
    await page.goto(url + 'selector/');
    await checkQuote(page);
    const rate = page.getByRole('button', { name: '20%', exact: true });
    const documentTop = () => rate.evaluate(button => button.getBoundingClientRect().top + window.scrollY);
    const before = await documentTop();
    await page.locator('.cm-content[contenteditable=true]').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' ' + marker);
    await expect(page.locator('article')).toContainText(marker);
    await exercise(page, checkQuote);
    assert.ok(Math.abs(await documentTop() - before) <= 1, 'Editing must not move the rate button under the pointer');
    const saving = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save source' }).click();
    await (await saving).saveAs(sourceFile);
    assert.ok(readFileSync(sourceFile, 'utf8').includes(marker));
  });

  // Build the downloaded bytes, not a pre-generated fixture or the in-memory preview.
  exportAt(process.cwd());
  const relocated = await repeatExport();
  for (const mode of ['static', 'interactive']) {
    const file = resolve('dist/selector-' + mode + '.html');
    if (mode === 'static') assert.doesNotMatch(readFileSync(file, 'utf8'), /<script\b/i);
    await checkPage(browser, 'plugin ' + mode, { offline: true, javaScriptEnabled: mode !== 'static' }, async page => {
      await page.goto(pathToFileURL(file).href);
      await expect(page.locator('article')).toContainText(marker);
      if (mode === 'static') {
        await expect(page.locator('[data-discount-static]')).toContainText('15%');
        await checkQuote(page);
      } else await exercise(page, checkQuote);
    });
  }
  await checkPage(browser, 'plugin relocated offline', { offline: true }, async page => {
    await page.goto(pathToFileURL(relocated).href);
    await expect(page.locator('article')).toContainText(marker);
    await exercise(page, checkQuote);
  });
  return { marker, exported: ['static', 'interactive'], relocatedByteIdentical: true, viteDigests, httpRequests: 0 };
}
