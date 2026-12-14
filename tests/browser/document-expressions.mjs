import { createElement, useEffect, useState } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { createLocalRuntime, LocalCompileScheduler } from 'reactive-md';
import { LocalDocumentView, LocalReactiveDocument } from 'reactive-md/react';

const quote = location.pathname === '/quote';
const { source, options, changed } = quote ? window.fixture.quote : window.fixture;
const original = document.querySelector('.local-interpolation');
const problem = error => { window.problem = String(error); };

async function hydrate() {
  let receive;
  const scheduler = new LocalCompileScheduler({
    includeAuthorAnalysis: true,
    createWorker: () => new Worker('/worker.js', { type: 'module' }),
    onResult: result => receive(result),
  });
  const compile = config => new Promise(resolve => {
    receive = resolve;
    scheduler.schedule(source, config, undefined, undefined, { immediate: true });
  });
  try {
    let last;
    for (const [config, expected] of quote ? [[options, 170]] : [[options, 15], [changed, 8], [options, 15]]) {
      const outcome = await compile(config);
      if (outcome.mode !== 'worker' || !outcome.result.ok || !outcome.analysis?.bindings.length) {
        throw new Error('Worker did not complete document analysis: ' + JSON.stringify(outcome.result.diagnostics));
      }
      const doc = outcome.result.document;
      const field = quote ? 'documentExpressionsV2' : 'documentExpressions';
      if (doc[field]?.key !== config[field].key) throw new Error('Stale contract');
      const runtime = createLocalRuntime(doc);
      const value = runtime.evaluate(doc.nodes.at(-1).children.at(-1).value);
      if (value !== expected) throw new Error('Unexpected Worker result ' + value);
      runtime.dispose();
      last = doc;
    }
    const runtime = createLocalRuntime(last);
    function App() {
      useEffect(() => {
        if (original !== document.querySelector('.local-interpolation')) problem('Hydration replaced the SSR node');
        else window.ready = true;
      }, []);
      return createElement(LocalDocumentView, { document: last, runtime });
    }
    hydrateRoot(document.querySelector('#root'), createElement(App), { onRecoverableError: problem, onUncaughtError: problem });
  } finally { scheduler.dispose(); }
}

// With the same source, multiplying produces two "Total 15" headings.
// Adding produces "Total 8" and "Total 15": the link must switch owners.
function hydrateHeadings() {
  const first = document.querySelector('article h1');
  function HeadingChanges() {
    const [revision, setRevision] = useState(0);
    const alternate = revision % 2;
    useEffect(() => {
      const headings = document.querySelectorAll('article h1');
      const value = document.querySelector('.local-interpolation')?.textContent;
      const link = document.querySelector('article a')?.getAttribute('href');
      if (!revision && first !== headings[0]) return problem('Replaced the SSR heading');
      if (headings.length !== 2 || value !== (alternate ? '8' : '15')
        || !headings[0].id.endsWith('-total-' + value) || headings[0].id === headings[1].id
        || link !== '#' + headings[alternate].id) return problem('Stale heading target at revision ' + revision);
      if (revision < 20) setRevision(revision + 1);
      else window.ready = true;
    }, [revision, alternate]);
    return createElement(LocalReactiveDocument, {
      source: window.fixture.headingSource, compilerBackend: 'v3', compileOptions: alternate ? changed : options,
    });
  }
  hydrateRoot(document.querySelector('#root'), createElement(HeadingChanges), {
    onRecoverableError: problem, onUncaughtError: problem,
  });
}

if (location.pathname === '/headings') hydrateHeadings();
else hydrate().catch(problem);
