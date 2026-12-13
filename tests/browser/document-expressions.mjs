import { createElement, useEffect } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { createLocalRuntime, LocalCompileScheduler } from 'reactive-md';
import { LocalDocumentView } from 'reactive-md/react';

const { source, options, changed } = window.fixture;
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
    for (const [config, expected] of [[options, 15], [changed, 8], [options, 15]]) {
      const outcome = await compile(config);
      if (outcome.mode !== 'worker' || !outcome.result.ok || !outcome.analysis?.bindings.length) {
        throw new Error('Worker did not complete document analysis: ' + JSON.stringify(outcome.result.diagnostics));
      }
      const doc = outcome.result.document;
      if (doc.documentExpressions?.key !== config.documentExpressions.key) throw new Error('Stale contract');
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

hydrate().catch(problem);
