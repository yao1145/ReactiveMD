import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import {
  createLocalCompileSession, createLocalRuntime, LocalCompileScheduler, notifyLocalRuntime,
  startLocalCompileWorker, updateLocalRuntime, type LocalCompileOutcome, type LocalCompileWorker,
} from 'reactive-md';
import { LocalDocumentView, type LocalSourceTarget } from 'reactive-md/react';
import 'reactive-md/styles.css';

declare global {
  interface Window {
    measureControlEdits(count: number, edits: number, grows: boolean, navigate: boolean, workerCode?: string): Promise<unknown>;
  }
}

if (typeof window === 'undefined') startLocalCompileWorker();
else window.measureControlEdits = async (count, edits, grows, navigate, workerCode) => {
  const changed = Math.floor(count / 2);
  const lines = Array.from({ length: count }, (_, index) =>
    `<slider bind="v${index}" label="Value ${index}" initial="2" min="0" max="100">`);
  const source = (revision: number) => {
    const suffix = grows ? 'x'.repeat(revision) : String(revision).padStart(3, '0');
    lines[changed] = `<slider bind="v${changed}" label="Value ${changed} ${suffix}" initial="2" min="0" max="100">`;
    return lines.join('\n');
  };
  const session = createLocalCompileSession();
  const workerUrl = workerCode && URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' }));
  let onOutcome: ((result: LocalCompileOutcome) => void) | undefined;
  const scheduler = workerUrl ? new LocalCompileScheduler({
    createWorker: () => new Worker(workerUrl) as unknown as LocalCompileWorker,
    shareResults: true,
    timeoutMs: 30_000,
    onResult: result => onOutcome?.(result),
  }) : undefined;
  const compile = async (text: string) => {
    if (!scheduler) {
      const started = performance.now();
      const result = session.compileShared(text, undefined, 'final', true);
      return { result, compile: performance.now() - started, blocks: session.stats.compiledBlocks, patched: 0 };
    }
    const outcome = await new Promise<LocalCompileOutcome>(resolve => {
      onOutcome = resolve;
      scheduler.schedule(text, { strict: false }, undefined, 'final', { immediate: true, documentId: 'control-edits' });
    });
    if (outcome.mode !== 'worker') throw new Error('Compilation fell back to the main thread');
    return { result: outcome.result, compile: outcome.duration, blocks: outcome.metrics?.worker?.compiledBlocks ?? 0,
      patched: Number(outcome.metrics?.worker?.patchNodes !== undefined) };
  };
  const initial = (await compile(source(0))).result;
  if (!initial.ok) throw new Error('Invalid initial document');
  const runtime = createLocalRuntime(initial.document);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  let clicked: LocalSourceTarget | undefined;
  const onSourceNavigate = navigate ? (target: LocalSourceTarget) => { clicked = target; } : undefined;
  const render = () => root.render(<LocalDocumentView document={runtime.document} runtime={runtime} onSourceNavigate={onSourceNavigate} />);
  const warmups = 5;
  const samples = [];
  const firstControl = initial.document.nodes[0];
  try {
    if (runtime.set(firstControl, 13).length) throw new Error('Initial value write failed');
    flushSync(render);
    await document.fonts.ready;
    const firstInput = host.querySelector('input');
    const focused = host.querySelector<HTMLElement>('[role="slider"]');
    focused?.focus();
    if (!focused || document.activeElement !== focused) throw new Error('Could not focus the first control');
    for (let revision = 1; revision <= edits + warmups; revision++) {
      await new Promise(requestAnimationFrame);
      const nextSource = source(revision);
      const begin = performance.now();
      const { result: next, compile: compileMs, blocks, patched } = await compile(nextSource);
      const compiled = performance.now();
      if (!next.ok || !updateLocalRuntime(runtime, next.document, { notify: false }).ok) throw new Error('Update failed');
      const adopted = performance.now();
      flushSync(render);
      flushSync(() => notifyLocalRuntime(runtime));
      const committed = performance.now();
      void host.getBoundingClientRect();
      const layout = performance.now();
      const value = next.document.nodes[changed].attrs?.label;
      const last = next.document.nodes.at(-1)!;
      const location = navigate ? host.querySelector<HTMLElement>(`[data-rmd-source-node="${last.id}"]`) : null;
      const checks = {
        controlCount: host.querySelectorAll('input[type="range"]').length === count,
        label: host.textContent?.includes(String(value)),
        identity: firstInput === host.querySelector('input'),
        focus: document.activeElement === focused,
        value: firstInput?.value === '13',
        location: !navigate || (Number(location?.dataset.rmdSourceStart) === last.range.start
          && Number(location?.dataset.rmdSourceEnd) === last.range.end),
      };
      if (Object.values(checks).some(check => !check)) throw new Error(`Unexpected preview ${JSON.stringify(checks)}`);
      if (revision > warmups) samples.push({
        compile: compileMs,
        receive: compiled - begin,
        adoption: adopted - compiled,
        render: committed - adopted,
        layout: layout - committed,
        total: layout - begin,
        blocks,
        patched,
      });
    }
    if (navigate) {
      const last = runtime.document.nodes.at(-1)!;
      host.querySelector(`[data-rmd-source-node="${last.id}"]`)
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      if (clicked?.nodeId !== last.id || clicked.range.start !== last.range.start || clicked.range.end !== last.range.end) {
        throw new Error('Source navigation returned an outdated range');
      }
    }
    return samples;
  } finally {
    flushSync(() => root.unmount());
    host.remove();
    runtime.dispose();
    session.dispose();
    scheduler?.dispose();
    if (workerUrl) URL.revokeObjectURL(workerUrl);
  }
};
