import { hydrateRoot } from 'react-dom/client';
import 'reactive-md/styles.css';
import { createQuote, identifierPrefix } from './view.mjs';

const { runtime, view } = createQuote();
const container = document.querySelector('#quote');
const article = container.querySelector('article');
const close = document.querySelector('#close');

// Count actual subscriptions to this runtime, including cleanup on unmount.
const subscribe = runtime.subscribe.bind(runtime);
let active = 0;
let registrations = 0;
runtime.subscribe = listener => {
  const stop = subscribe(listener);
  container.dataset.registrations = String(++registrations);
  container.dataset.active = String(++active);
  container.dataset.reused = String(article !== null && container.querySelector('article') === article);
  close.hidden = false;
  return () => { stop(); container.dataset.active = String(--active); };
};
const root = hydrateRoot(container, view, {
  identifierPrefix,
  onRecoverableError(error) { container.dataset.error = String(error); },
});
close.onclick = () => {
  root.unmount();
  runtime.dispose();
  close.hidden = true;
};
