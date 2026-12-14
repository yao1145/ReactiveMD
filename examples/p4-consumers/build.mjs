import { readFile, writeFile } from 'node:fs/promises';
import { renderToString } from 'react-dom/server';
import { build } from 'vite';
import { createQuote, identifierPrefix } from './ssr/view.mjs';
import { source } from './quote.mjs';

await build({
  base: '/guides/quote/',
  worker: { format: 'es' },
  build: {
    rolldownOptions: {
      input: ['index.html', 'browser/index.html', 'editor/index.html', 'ssr/index.html'],
    },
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
