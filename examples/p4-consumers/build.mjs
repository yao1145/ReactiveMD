import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { renderToString } from 'react-dom/server';
import { build } from 'vite';
import { createQuote, identifierPrefix } from './ssr/view.mjs';
import { options, source } from './quote.mjs';

const input = ['index.html', 'browser/index.html', 'editor/index.html', 'ssr/index.html'];
if (existsSync('selector/index.html')) input.push('selector/index.html');

await build({
  base: '/guides/quote/',
  worker: { format: 'es' },
  build: {
    rolldownOptions: { input },
  },
});

const { runtime, view } = createQuote();
try {
  const markup = renderToString(view, { identifierPrefix });
  const file = 'dist/ssr/index.html';
  const template = await readFile(file, 'utf8');
  const slot = '<div id="quote"></div>';
  if (!template.includes(slot)) throw new Error('Missing SSR mount point');
  await writeFile(file, template.replace(slot, () => '<div id="quote">' + markup + '</div>'));
} finally {
  runtime.dispose();
}
await writeFile('dist/quote.reactive.md', source);
if (options.documentExpressionsV2) {
  await writeFile('dist/declarations.json', JSON.stringify(options.documentExpressionsV2));
}
