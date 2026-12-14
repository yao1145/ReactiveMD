import { LocalCompileScheduler, createLocalRuntime } from 'reactive-md';
import { options, source } from '../quote.mjs';

const status = document.querySelector('#status');
const slider = document.querySelector('input');
const output = document.querySelector('output');
let runtime;

const scheduler = new LocalCompileScheduler({
  createWorker: () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }),
  onResult({ result, mode, metrics }) {
    if (!result.ok) {
      status.textContent = result.diagnostics.map(d => d.code + ': ' + d.message).join('\n');
      return;
    }
    status.textContent = mode + ' / ' + (metrics.worker ?? metrics.main).backend;
    runtime = createLocalRuntime(result.document);
    slider.value = String(runtime.getParameter('rate'));
    slider.disabled = false;
    slider.oninput = () => runtime.setParameter('rate', slider.valueAsNumber);
    const show = () => { output.value = String(runtime.evaluate('total')); };
    runtime.subscribe(show);
    show();
  },
});
scheduler.schedule(source, options);
addEventListener('pagehide', event => {
  if (event.persisted) return;
  scheduler.dispose();
  runtime?.dispose();
});
