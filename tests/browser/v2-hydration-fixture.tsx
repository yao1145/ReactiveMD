import { createElement, useEffect } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { createLocalRuntime } from 'reactive-md';
import { createCompilerV3Session } from 'reactive-md/compiler/v3';
import { LocalReactiveDocument, LocalDocumentView } from 'reactive-md/react';
import { props } from './v2-hydration-input.mjs';

const container = document.getElementById('root')!;
const badge = container.querySelector('.local-badge');
const article = container.querySelector('article');
const errors: string[] = [];

function createView() {
  if (location.pathname.startsWith('/v2-')) return createElement(LocalReactiveDocument, { ...props, compilerBackend: 'v2' });
  if (!location.pathname.startsWith('/v3-')) return createElement(LocalReactiveDocument, props);
  const session = createCompilerV3Session();
  const result = session.compile(props.source);
  if (!result.ok || session.stats.backend !== 'v3') throw new Error('Expected a V3 hydration document');
  const runtime = createLocalRuntime(result.document);
  session.dispose();
  return createElement(LocalDocumentView, { ...props, runtime, document: result.document });
}
const view = createView();

function Fixture() {
  useEffect(() => {
    Object.assign(window, { v2Hydration: {
      errors,
      retainsServerContent: () => badge === container.querySelector('.local-badge')
        && article === container.querySelector('article'),
    } });
  }, []);
  return view;
}

hydrateRoot(container, createElement(Fixture), { identifierPrefix: 'rmd-v2-',
  onRecoverableError(error) { errors.push(String(error)); },
});
