import { createElement, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import {
  applyLocalResultPatch, createLocalRuntime, diffSourceEdit, LOCAL_RESULT_PATCH_PROTOCOL, updateLocalRuntime,
} from 'reactive-md';
import { createCompilerV2CompileSession } from 'reactive-md/compiler/session';
import { LocalDocumentView, createReactConfig, defineReactComponent } from 'reactive-md/react';
import { useComponentState } from 'reactive-md/react/runtime';
import { createLocalConfig, defineLocalComponent } from 'reactive-md/sdk';
import { defaultPreset } from 'reactive-md/presets/default';
import { Note, RatingControl, RatingStatic } from '../../examples/component-package/src/components';
import { note, rating } from '../../examples/component-package/src/manifests';
import { paper } from '../../examples/component-package/src/theme';
import sample from '../../examples/component-package/sample/document.reactive.md?raw';

// Exercise persistent state and ephemeral React identity independently of bindings.
const probe = defineLocalComponent({
  id: 'example/state-probe', name: 'state-probe', version: '1.0.0', form: 'leaf',
  protocol: 'reactive-md-component/v1', props: { 'state-key': { kind: 'string' } },
  capabilities: { interactive: true, static: true, ssr: true, offline: true },
});
const lifecycle = { mounts: 0, timers: 0, subscriptions: 0, events: 0 };
function Probe(context) {
  const state = useComponentState(context, {
    initial: () => 0, version: 1, validate: Number.isSafeInteger, autoSave: true,
  });
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    lifecycle.mounts++;
    lifecycle.timers++;
    lifecycle.subscriptions++;
    const onEvent = () => { lifecycle.events++; };
    const timer = setInterval(() => {}, 1000);
    window.addEventListener('probe', onEvent);
    return () => {
      clearInterval(timer);
      lifecycle.timers--;
      window.removeEventListener('probe', onEvent);
      lifecycle.subscriptions--;
    };
  }, []);
  return createElement('section', { 'data-probe': context.props['state-key'] },
    createElement('button', { onClick: () => state.setValue(state.value + 1) }, String(state.value)),
    createElement('button', { onClick: () => setMenu(!menu) }, 'menu'),
    menu && createElement('input', { defaultValue: 'selection' }));
}
const config = createLocalConfig({ presets: [defaultPreset], components: [rating, note, probe], themes: [paper] });
const reactConfig = createReactConfig(config, { components: [
  defineReactComponent(rating, { render: RatingControl, renderStatic: RatingStatic }),
  defineReactComponent(note, { render: Note, renderStatic: Note }),
  defineReactComponent(probe, { render: Probe }),
] });
const options = { config, strict: true, markdownBreaks: true, enableCss: true,
  enableExtendedHtml: false, enableJavaScript: false };
const root = createRoot(document.querySelector('#root'));
const workerStart = performance.now();
const worker = new Worker(location.pathname + '/compiler.js', { type: 'module' });
const pending = new Map();
let startupError;
worker.onerror = event => {
  startupError = new Error(event.message + ' at ' + event.filename + ':' + event.lineno);
  for (const job of pending.values()) job.reject(startupError);
  pending.clear();
};
let serial = 0;
let runtime;
let current;
worker.onmessage = ({ data }) => {
  const job = pending.get(data.id);
  if (!job) throw new Error('Unexpected response ' + data.id);
  pending.delete(data.id);
  job.resolve(data);
};

function request(fields) {
  if (startupError) throw startupError;
  const id = ++serial;
  const frame = { protocol: LOCAL_RESULT_PATCH_PROTOCOL, documentId: 'sample', collectPerformance: true, id, ...fields };
  let timer;
  return new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Worker timed out on ' + id)), 10000);
    pending.set(id, { resolve, reject });
    worker.postMessage(frame);
  }).finally(() => {
    pending.delete(id);
    clearTimeout(timer);
  });
}

function render(result, documentId = 'sample', componentState) {
  if (runtime) updateLocalRuntime(runtime, result.document);
  else runtime = createLocalRuntime(result.document, { documentId, componentState });
  flushSync(() => root.render(createElement(LocalDocumentView, {
    document: result.document, runtime, reactConfig, stableComponentKeys: true,
  })));
}
function unload() {
  flushSync(() => root.render(null));
  runtime?.dispose();
  runtime = undefined;
}
function reload(documentId, componentState) {
  unload();
  render(current.result, documentId, componentState);
}
// Exercise hosts which swap runtimes in place without unmounting the root.
function switchDocument(documentId, componentState) {
  const previous = runtime;
  runtime = undefined;
  render(current.result, documentId, componentState);
  previous?.dispose();
}

async function edit(from, to) {
  const source = current ? current.source.replace(from, to) : sample.trimEnd()
    + '\n\n<state-probe state-key="one">\n\n<state-probe state-key="two">';
  const revision = (current?.revision ?? 0) + 1;
  const started = performance.now();
  const response = await request(current
    ? { revision, baseRevision: current.revision, edit: diffSourceEdit(current.source, source), targetLength: source.length }
    : { revision, source, options, sourcePhase: 'final' });
  const received = performance.now();
  if (!response.ok || response.revision !== revision || response.documentId !== 'sample') {
    throw new Error(response.message ?? 'Unexpected worker revision');
  }
  const timing = response.timing;
  const result = response.patch ? applyLocalResultPatch(current.result, response.patch) : response.result;
  if (!result) throw new Error('Invalid result patch');
  current = { source, revision, result };
  if (result.ok) render(result);
  const committed = performance.now();
  // Keep the reference compilation out of benchmark frames; the functional
  // matrix compares every revision before the timed pages are opened.
  let expected;
  if (!timing) {
    const fresh = createCompilerV2CompileSession();
    expected = fresh.compileShared(source, options, 'final');
    fresh.dispose();
  }
  return { result, expected, stats: response.incremental, patch: !!response.patch,
    ...(timing && { startup: { moduleMs: timing.moduleMs, instanceMs: timing.instanceMs, assetMs: timing.assetMs,
      queueMs: timing.received - (performance.timeOrigin + started),
      returnMs: performance.timeOrigin + received - timing.sent,
      compileMs: response.metrics.compileMs, commitMs: committed - received,
      workerToDomMs: committed - workerStart, navigationToDomMs: committed } }),
    workerMs: received - started, commitMs: committed - started };
}


async function checkHybrid() {
  let result;
  let previous;
  const observations = [];
  const source = '# Before 🎯\n\n<p id="note">Hello</p>\n\nText\n- one\n\n- two\n\n# After';
  for (const [index, text] of [source, source.replace('After', 'Afterwards'), source.replace('Hello', 'Hi')].entries()) {
    const response = await request({ documentId: 'hybrid-probe', revision: index + 1, ...(index === 0
      ? { source: text, sourcePhase: 'final' }
      : { baseRevision: index, edit: diffSourceEdit(previous, text), targetLength: text.length }) });
    if (!response.ok) throw new Error('Hybrid worker failed: ' + response.message);
    result = response.patch ? applyLocalResultPatch(result, response.patch) : response.result;
    if (!result) throw new Error('Bad hybrid worker result patch');
    const oracle = createCompilerV2CompileSession();
    const expected = oracle.compileShared(text, undefined, 'final');
    oracle.dispose();
    observations.push({ expected, result, metrics: response.metrics, stats: response.incremental });
    previous = text;
  }
  return observations;
}

window.fixture = {
  edit, request, checkHybrid, lifecycle, switchDocument, reload, unload, reset: () => runtime.reset(runtime.document.nodes.find(node => node.attrs?.['state-key'] === 'one')),
  save: () => runtime.services.state.snapshot(),
  stateDiagnostics: () => runtime.services.state.diagnostics(),
  get count() { return serial; },
};
