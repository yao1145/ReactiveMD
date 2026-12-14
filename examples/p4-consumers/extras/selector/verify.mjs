import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect } from '@playwright/test';

async function exercise(page, checkQuote) {
  await checkQuote(page);
  await page.getByRole('button', { name: '20%', exact: true }).click();
  await checkQuote(page, 160);
  await page.locator('[data-discount-previous]').click();
  await checkQuote(page);
}

export async function checkSelector(browser, url, checkPage, checkQuote) {
  const sourceFile = resolve('dist/selector.reactive.md');
  const marker = 'EditedIn' + browser.browserType().name();
  await checkPage(browser, 'edit and download a plugin document', {}, async page => {
    await page.goto(url + 'selector/');
    await checkQuote(page);
    await page.locator('.cm-content[contenteditable=true]').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' ' + marker);
    await expect(page.locator('article')).toContainText(marker);
    await exercise(page, checkQuote);
    const saving = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save source' }).click();
    await (await saving).saveAs(sourceFile);
    assert.ok(readFileSync(sourceFile, 'utf8').includes(marker));
  });

  // Build the downloaded bytes, not a pre-generated fixture or the in-memory preview.
  execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'export:selector'], {
    windowsHide: true, stdio: 'inherit',
  });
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
  return { marker, exported: ['static', 'interactive'], httpRequests: 0 };
}
