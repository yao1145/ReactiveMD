// The test host only supplies Playwright and Vite. Application imports must
// resolve against the isolated, production-only install in the argument.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build, preview } from 'vite';
import { chromium, firefox, webkit, expect } from '@playwright/test';

const root = resolve(process.argv[2]);
const pkg = createRequire(join(root, 'package.json'));
const context = createRequire(pkg.resolve('reactive-md/package.json'));
assert.equal(pkg.resolve('react'), context.resolve('react'));
assert.equal(pkg.resolve('react-dom'), context.resolve('react-dom'));
const modules = Object.keys(JSON.parse(readFileSync(join(root, 'package-lock.json'))).packages);
assert.deepEqual(modules.filter(path => path.endsWith('/react')), ['node_modules/react']);
assert.deepEqual(modules.filter(path => /\/(mafs|use-resize-observer|resize-observer-v10|mafs-resize)$/.test(path)), []);

writeFileSync(join(root, 'index.html'), '<!doctype html><meta charset="utf-8"><div id="app" style="width:760px"></div><script type="module" src="/app.js"></script>');
writeFileSync(join(root, 'app.js'), `
  import {createElement} from 'react';
  import {createRoot} from 'react-dom/client';
  import {LocalReactiveDocument} from 'reactive-md/react';
  import 'reactive-md/styles.css';
  const source = '<plot label="Curve" min="-5" max="5">\\n$$ y = x $$\\n</plot>';
  createRoot(document.getElementById('app')).render(createElement(LocalReactiveDocument, {source}));
`);
const config = { root, configFile: false, publicDir: false, logLevel: 'error' };
await build(config);
const server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } });
try {
  for (const [name, type] of Object.entries({ chromium, firefox, webkit })) {
    const browser = await type.launch({ headless: true });
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', err => errors.push(err.message));
      page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
      await page.goto(server.resolvedUrls.local[0]);
      const plot = page.locator('.local-mafs-plot .MafsView svg').first();
      await expect(plot).toBeVisible();
      const width = () => plot.evaluate(el => el.viewBox.baseVal.width);
      const checkPointer = async () => {
        const box = await plot.boundingBox();
        assert.ok(box && box.width > 200);
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        const marker = plot.locator('circle[r="4"]');
        await expect(marker).toHaveCount(1);
        const first = await marker.getAttribute('cx');
        await page.mouse.move(box.x + box.width / 2 + 6, box.y + box.height / 2);
        await expect.poll(() => marker.getAttribute('cx')).not.toBe(first);
        await page.mouse.move(0, 0);
        await expect(marker).toHaveCount(0);
      };
      await expect.poll(width).toBeGreaterThan(450);
      const wide = await width();
      await checkPointer();
      await page.locator('#app').evaluate(el => { el.style.width = '340px'; });
      await expect.poll(width).toBeLessThan(wide - 150);
      const narrow = await width();
      await checkPointer();
      await page.locator('#app').evaluate(el => { el.style.width = '760px'; });
      await expect.poll(width).toBe(wide);
      await checkPointer();
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ name, browser: browser.version(), react: pkg('react').version,
        viewBoxWidths: [wide, narrow, await width()], pointerTrackingChecks: 3 }));
    } finally { await browser.close(); }
  }
} finally { await server.close(); }
