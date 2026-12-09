import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { chromium, firefox, webkit, expect } from '@playwright/test';
import { createServer } from 'vite';
import { LocalReactiveDocumentV2 } from 'reactive-md/react';
import { props } from '../tests/browser/v2-hydration-input.mjs';

const engine = process.env.PLAYWRIGHT_ENGINE ?? 'chromium';
const browserType = { chromium, firefox, webkit }[engine];
assert.ok(browserType, 'Expected chromium, firefox or webkit');
const server = await createServer({
  configFile: false, appType: 'custom', cacheDir: 'node_modules/.vite-v2-hydration',
  server: { host: '127.0.0.1', port: 0 },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'] },
});
const hydrate = '/tests/browser/v2-hydration-fixture.tsx';
server.middlewares.use(async (request, response, next) => {
  if (request.url !== '/v2-ssr' && request.url !== '/v2-static') return next();
  try {
    const interactive = request.url === '/v2-ssr';
    const markup = renderToString(createElement(LocalReactiveDocumentV2,
      interactive ? props : { ...props, mode: 'static' }), { identifierPrefix: 'rmd-v2-' });
    assert.doesNotMatch(markup, /data-rmd-component-load=/);
    const script = interactive ? '<script type="module" src="' + hydrate + '"></script>' : '';
    const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>V2 SSR</title></head>'
      + '<body><div id="root">' + markup + '</div>' + script + '</body></html>';
    assert.ok(interactive || !/<script\b/i.test(html));
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(interactive ? await server.transformIndexHtml(request.url, html) : html);
  } catch (error) { next(error); }
});
let browser;
try {
  await server.listen();
  const base = server.resolvedUrls.local[0];
  browser = await browserType.launch({ headless: true,
    ...(engine === 'chromium' && process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
  });
  const staticPage = await browser.newPage({ javaScriptEnabled: false });
  for (const route of ['v2-static', 'v2-ssr']) {
    await staticPage.goto(base + route);
    await expect(staticPage.getByText('Server-ready badge')).toBeVisible();
    await expect(staticPage.getByText('Server row')).toBeVisible();
    await expect(staticPage.getByText('Current reader: Alice')).toBeVisible();
    assert.equal(await staticPage.locator('[data-rmd-component-load]').count(), 0);
  }
  await staticPage.close();

  const page = await browser.newPage();
  const crashes = [];
  page.on('pageerror', error => crashes.push(String(error)));
  page.on('console', message => { if (message.type() === 'error') crashes.push(message.text()); });
  page.on('requestfailed', request => crashes.push(request.url() + ': ' + request.failure()?.errorText));
  await page.goto(base + 'v2-ssr');
  try {
    await page.waitForFunction(() => !!window.v2Hydration);
  } catch (error) {
    throw new Error('Unable to hydrate V2: ' + crashes.join('; '), { cause: error });
  }
  const reader = page.getByRole('textbox', { name: 'Reader name' });
  await expect(reader).toHaveValue('Alice');
  await reader.fill('Ada');
  await expect(page.getByText('Current reader: Ada')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Preferred color' })).toBeVisible();
  const hydrated = await page.evaluate(() => ({
    errors: window.v2Hydration.errors,
    retained: window.v2Hydration.retainsServerContent(),
  }));
  assert.deepEqual(hydrated, { errors: [], retained: true });
  assert.deepEqual(crashes, []);
  console.log('PASS ' + engine + ' V2 SSR, script-free static output and hydration');
} finally {
  await browser?.close();
  await server.close();
}
