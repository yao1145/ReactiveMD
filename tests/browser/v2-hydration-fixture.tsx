import { createElement, useEffect } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { LocalReactiveDocumentV2 } from '../../dist-library/reactive-md-react.js';
import { props } from './v2-hydration-input.mjs';

const container = document.getElementById('root')!;
const badge = container.querySelector('.local-badge');
const article = container.querySelector('article');
const errors: string[] = [];

function Fixture() {
  useEffect(() => {
    Object.assign(window, { v2Hydration: {
      errors,
      retainsServerContent: () => badge === container.querySelector('.local-badge')
        && article === container.querySelector('article'),
    } });
  }, []);
  return createElement(LocalReactiveDocumentV2, props);
}

hydrateRoot(container, createElement(Fixture), { identifierPrefix: 'rmd-v2-',
  onRecoverableError(error) { errors.push(String(error)); },
});
