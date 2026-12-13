import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { chromium, firefox, webkit, expect } from '@playwright/test';
import { createServer } from 'vite';
import { createLocalRuntime } from 'reactive-md';
import { createCompilerV3Session } from 'reactive-md/compiler/v3';
import { LocalReactiveDocument, LocalDocumentView } from 'reactive-md/react';
import { props } from '../tests/browser/v2-hydration-input.mjs';

const engine = process.env.PLAYWRIGHT_ENGINE ?? 'chromium';
const browserType = { chromium, firefox, webkit }[engine];
assert.ok(browserType, 'Expected chromium, firefox or webkit');
const server = await createServer({
  configFile: false, appType: 'custom', cacheDir: 'node_modules/.vite-v2-hydration',
  resolve: { alias: Object.fromEntries(['reactive-md/compiler/v3', 'reactive-md/react', 'reactive-md']
    .map(id => [id, fileURLToPath(import.meta.resolve(id))])) },
  server: { host: '127.0.0.1', port: 0 },
  optimizeDeps: { noDiscovery: true, include: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'] },
});
const hydrate = '/tests/browser/v2-hydration-fixture.tsx';
server.middlewares.use(async (request, response, next) => {
  if (!/^\/(?:v[23]|default)-(ssr|static)$/.test(request.url)) return next();
  try {
    const interactive = request.url.endsWith('-ssr');
    const v3 = request.url.startsWith('/v3-');
    const view = { ...props, ...(interactive ? {} : { mode: 'static' }),
      ...(request.url.startsWith('/v2-') ? { compilerBackend: 'v2' } : {}) };
    let runtime;
    if (v3) {
      const session = createCompilerV3Session();
      const result = session.compile(props.source);
      assert.ok(result.ok && session.stats.backend === 'v3');
      runtime = createLocalRuntime(result.document);
      session.dispose();
    }
    const markup = renderToString(runtime
      ? createElement(LocalDocumentView, { ...view, runtime, document: runtime.document })
      : createElement(LocalReactiveDocument, view), { identifierPrefix: 'rmd-v2-' });
    runtime?.dispose();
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
  for (const route of ['default-static', 'default-ssr', 'v2-static', 'v2-ssr', 'v3-static', 'v3-ssr']) {
    await staticPage.goto(base + route);
    await expect(staticPage.getByText('Server-ready badge')).toBeVisible();
    await expect(staticPage.getByText('Server row')).toBeVisible();
    await expect(staticPage.getByText('Current reader: Alice')).toBeVisible();
    assert.equal(await staticPage.locator('[data-rmd-component-load]').count(), 0);
  }
  await staticPage.close();

  for (const version of ['default', 'v2', 'v3']) {
    const page = await browser.newPage();
    const crashes = [];
    page.on('pageerror', error => crashes.push(String(error)));
    page.on('console', message => { if (message.type() === 'error') crashes.push(message.text()); });
    page.on('requestfailed', request => crashes.push(request.url() + ': ' + request.failure()?.errorText));
    await page.goto(base + version + '-ssr');
    try {
      await page.waitForFunction(() => !!window.v2Hydration);
    } catch (error) {
      throw new Error('Unable to hydrate ' + version + ': ' + crashes.join('; '), { cause: error });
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
    await page.close();
    console.log('PASS ' + engine + ' ' + version + ' SSR, script-free static output and hydration');
  }
} finally {
  await browser?.close();
  await server.close();
}
