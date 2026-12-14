import { createElement, StrictMode, useEffect } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, hydrateRoot } from 'react-dom/client';
import {
  createLocalRuntime, updateLocalRuntime, diffSourceEdit, applyLocalResultPatch, LOCAL_RESULT_PATCH_PROTOCOL,
} from 'reactive-md';
import { createLocalRuntimeServices } from 'reactive-md/runtime';
import { LocalDocumentView, createReactConfig, defineReactComponent } from 'reactive-md/react';
import { useComponentState } from 'reactive-md/react/runtime';
import { createDiscountSelector } from 'reactive-md-discount-selector/react';
import { discountSelector } from 'reactive-md-discount-selector';
import { host, options } from './shared.mjs';

let current, runtime, root, previousHandle, latestHandle, latestContext, hostServices;
const events = [];
const resources = { mounts: 0, cleanups: 0, timers: 0, subscriptions: 0 };
const errors = [];
const implementation = createDiscountSelector(event => {
  if (!Object.isFrozen(event)) errors.push('Lifecycle event must be immutable');
  events.push(event);
  if (events.length > 80) events.shift();
});

// Instrument actual mounted selectors, not compiler records. The test-only
// timer and subscription make missed cleanup visible without polluting the
// packaged selector or scheduling work in SSR and static export.
function Observed(context) {
  const registry = runtime.services.state;
  const handle = context.services.state;
  useEffect(() => {
    if (context.props['state-key'] === 'quote' && !handle.duplicate) {
      latestHandle = handle;
      latestContext = context;
    }
  }, [handle]);
  useEffect(() => {
    resources.mounts++;
    resources.timers++;
    resources.subscriptions++;
    const cancel = context.services.scheduler.every(1000, () => {});
    const unsubscribe = registry.subscribe(() => {});
    return () => {
      cancel();
      unsubscribe();
      resources.cleanups++;
      resources.timers--;
      resources.subscriptions--;
    };
  }, [registry]);
  return createElement(implementation.render, context);
}
const reactConfig = createReactConfig(host.config, { components: [
  defineReactComponent(discountSelector, { render: Observed, renderStatic: implementation.renderStatic }),
] });
const worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
let requestId = 0;
function request(frame) {
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    const timer = setTimeout(() => reject(new Error('Worker timeout at ' + id)), 15000);
    worker.onmessage = ({ data }) => {
      clearTimeout(timer);
      if (data.id !== id || !data.ok || data.revision !== id) reject(new Error(JSON.stringify(data).slice(0, 360)));
      else resolve(data);
    };
    worker.onerror = event => { clearTimeout(timer); reject(new Error(event.message)); };
    worker.postMessage({ ...frame, id, revision: id, documentId: 'quote-a',
      protocol: LOCAL_RESULT_PATCH_PROTOCOL, includeAuthorAnalysis: true, collectPerformance: true });
  });
}

const container = document.getElementById('app');
function render(result, documentId = 'quote-a', componentState, external = false) {
  if (runtime) {
    if (!updateLocalRuntime(runtime, result.document).ok) throw new Error('runtime update failed');
  } else {
    hostServices = external ? createLocalRuntimeServices({ documentId, sourceDigest: 'p4-host' }) : undefined;
    runtime = createLocalRuntime(result.document, { documentId, componentState, services: hostServices });
  }
  const element = createElement(StrictMode, null, createElement(LocalDocumentView, {
    document: result.document, runtime, reactConfig, stableComponentKeys: true, staticFirst: true,
  }));
  if (!root && container.hasChildNodes()) {
    root = hydrateRoot(container, element, { onRecoverableError: error => errors.push(error.message) });
  } else {
    root ??= createRoot(container);
    flushSync(() => root.render(element));
  }
}
async function edit(source) {
  const response = await request(current
    ? { baseRevision: current.revision, edit: diffSourceEdit(current.source, source), targetLength: source.length }
    : { source, options, sourcePhase: 'final' });
  const result = response.patch ? applyLocalResultPatch(current.result, response.patch) : response.result;
  if (!result) throw new Error('Invalid Worker patch');
  current = { result, source, revision: response.revision };
  if (result.ok) render(result);
  return { result, analysis: response.analysis, patch: !!response.patch, route: response.incremental?.route,
    mode: response.incremental?.mode, fallbacks: response.incremental?.wasm?.fallbacks };
}
function unload() {
  root?.unmount();
  root = undefined;
  runtime?.dispose();
  runtime = undefined;
}
function change({ documentId, sidecar, external }) {
  const before = runtime;
  runtime = undefined;
  render(current.result, documentId, sidecar, external);
  before?.dispose();
}
function attempt() {
  const response = previousHandle.save({ previous: 99, changes: 999 }, { version: 2 });
  previousHandle.clear();
  return { ok: response.ok, codes: response.diagnostics.map(d => d.code) };
}

// Hold the exact same keyed host service across a live schema replacement.
// An old *hook* must stop writing even though the injected registry is live.
function versionSwitch() {
  const probe = createRoot(document.createElement('div'));
  let api;
  function Schema({ version }) {
    api = useComponentState(latestContext, {
      version, initial: () => 0, validate: Number.isInteger,
      migrate: (number, from) => from === 1 ? number + 1 : undefined,
      onLifecycle: () => { throw new Error('ignored observer'); },
    });
    return null;
  }
  const mount = version => flushSync(() => probe.render(
    createElement(StrictMode, null, createElement(Schema, { version }))));
  mount(1);
  const first = api;
  let saved;
  flushSync(() => { saved = first.save(18).ok; });
  mount(2);
  const second = api;
  const migrated = second.value;
  const stale = first.save(100).ok;
  flushSync(() => second.save());
  first.clear();
  probe.unmount();
  const after = second.save(100).ok;
  second.clear();
  const record = latestHandle.load();
  return { saved, migrated, stale, after, data: record.data, version: record.stateVersion };
}

// Optional sustained run. Keep a single root, mounted component, document
// key and host registry. Alternate an upgrade and a clean reset to v1.
let loop;
function schemaBatch(length) {
  if (!loop) {
    const root = createRoot(document.createElement('div'));
    let state;
    let steps = 0;
    let migrations = 0;
    function Schema({ version }) {
      state = useComponentState(latestContext, {
        version, initial: () => 0, validate: Number.isInteger,
        migrate: (number, from) => from === 1 ? number + 1 : undefined,
        onLifecycle: event => { if (event.kind === 'migrated') migrations++; },
      });
      return null;
    }
    const mount = version => flushSync(() => root.render(createElement(Schema, { version })));
    latestHandle.clear();
    mount(1);
    flushSync(() => state.save(18));
    loop = {
      batch(count) {
        for (let i = 0; i < count; i++) {
          const previous = state;
          const version = ++steps % 2 ? 2 : 1;
          if (version === 1) latestHandle.clear();
          mount(version);
          if (state.value !== (version === 2 ? 19 : 0)) throw new Error('Wrong schema at ' + steps);
          if (previous.save(99).diagnostics[0]?.code !== 'local.runtime.state.stale-handle') {
            throw new Error('Expired schema wrote through at ' + steps);
          }
          flushSync(() => state.save(version === 2 ? 19 : 18));
          previous.clear();
          const record = latestHandle.load();
          if (record?.stateVersion !== version || record.data !== (version === 2 ? 19 : 18)) {
            throw new Error('Inconsistent saved state at ' + steps);
          }
        }
        return { steps, migrations };
      },
      finish() {
        root.unmount();
        if (state.save(0).ok) throw new Error('Unmounted writer was not revoked');
        latestHandle.clear();
      },
    };
  }
  if (length > 0) return loop.batch(length);
  loop.finish();
  loop = undefined;
}
window.pluginTest = {
  edit, unload, change, attempt, versionSwitch, schemaBatch,
  capture: () => { previousHandle = latestHandle; },
  inspect: () => ({
    events, errors, resources, schedulerJobs: (runtime?.services ?? hostServices)?.scheduler.size ?? 0,
    diagnostics: runtime?.services.state.diagnostics().map(d => d.code),
    sidecar: runtime?.services.state.snapshot(),
  }),
  stop: () => {
    unload();
    worker.terminate();
    hostServices?.scheduler.dispose();
  },
};
