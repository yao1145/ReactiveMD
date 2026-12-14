import { afterEach, describe, expect, it, vi } from 'vitest';
import { startLocalCompileWorker, type LocalCompileWorkerScope, type LocalCompileWorkerResponse } from '../src/compiler/transport/worker';
import { applyLocalResultPatch, applySharedLocalResultPatch, diffSourceEdit, LOCAL_RESULT_PATCH_PROTOCOL } from '../src/compiler/transport/compile-patch';
import { compileLocal } from '../src/local/compilation/compiler';
import { createLocalRuntime, updateLocalRuntime } from '../src/local/runtime/runtime';
import { analyzeResult, localWorkerOptionsKey } from '../src/compiler/transport/worker-job';
import { analyzeLocalSource } from '../src/local/source/authoring';
import { createLocalConfig } from '../src/sdk/config';
import { defineLocalTheme } from '../src/sdk/theme';
import type { LocalCompileOptions, LocalCompileResult } from '../src/local/types';
import * as projection from '../src/compiler/transport/author-translation';

afterEach(() => { vi.restoreAllMocks(); });
const protocol = LOCAL_RESULT_PATCH_PROTOCOL;
const tail = [
  '<slider bind="gain" label="读数 😀" initial="2" min="0" max="100">',
  'Result {{ gain * 5 }}.',
  'See [docs][ref].',
  '[ref]: /a "First"',
  ...Array.from({ length: 25 }, (_, i) => '## Run ' + i + '\n\nNote **' + i + '** {{ gain }}'),
].join('\n\n');
const body = (p: string) => '# Objective\n\n' + p + '\n\n' + tail;

function harness(backend: 'v2' | 'v3' = 'v3', options?: LocalCompileOptions) {
  const received: LocalCompileWorkerResponse[] = [];
  const scope: LocalCompileWorkerScope = {
    onmessage: null,
    postMessage(message) { received.push(message); },
  };
  const control = startLocalCompileWorker(scope, { backend });
  let id = 0;
  const send = (data: object) => {
    scope.onmessage!({ data: { includeAuthorAnalysis: true, protocol, id: ++id, ...data } });
    return received.at(-1)!;
  };
  const stream = (documentId: string, first: string) => {
    let current: LocalCompileResult;
    let source = first;
    let revision = 0;
    return (text = first, extra: object = {}) => {
      const payload = revision ? { edit: diffSourceEdit(source, text), baseRevision: revision,
        optionsKey: localWorkerOptionsKey(options), targetLength: text.length } : { source: text, options };
      const reply = send({ ...payload, documentId, revision: ++revision, ...extra });
      if (!reply.ok || 'flatResult' in reply) throw new Error(JSON.stringify(reply).slice(0, 300));
      current = 'patch' in reply ? applyLocalResultPatch(current, reply.patch)! : reply.result;
      source = text;
      expect(reply.documentId).toBe(documentId);
      expect(reply.revision).toBe(revision);
      expect(reply.analysis).toStrictEqual(analyzeResult(text, options, current));
      if (current.ok) {
        expect(current.document.source).toBe(text);
        expect(reply.analysis).toStrictEqual(analyzeLocalSource(text, options, {
          document: current.document, diagnostics: false,
        }));
      }
      return reply;
    };
  };
  return { control, send, stream };
}

describe('worker-owned author spans', () => {
  it('negotiates a compact paragraph, checks every suffix ID and preserves previous snapshots', () => {
    const { control, send } = harness();
    let source = body('First sample');
    const first = send({ documentId: 'A', revision: 1, source });
    if (!first.ok || !('result' in first) || !first.result.ok) throw new Error('expected full result');
    let current: LocalCompileResult = structuredClone(first.result);
    const runtime = createLocalRuntime(current.document);
    try {
      let revision = 1;
      for (const word of ['First sampleA', 'First sampleAB', 'First sample', '中文样本', '中文样本😀']) {
        const next = body(word);
        const reply = send({ documentId: 'A', baseRevision: revision, revision: ++revision,
          edit: diffSourceEdit(source, next), compactProse: true, optionsKey: localWorkerOptionsKey(undefined) });
        if (!reply.ok || !('patch' in reply)) throw new Error('expected patch');
        const wire = structuredClone(reply.patch) as import('../src/compiler/transport/compile-patch').ProsePatch;
        expect(wire.document.prose?.ids.length).toBeGreaterThan(10);
        const damaged = structuredClone(wire);
        damaged.document.prose!.ids = ['wrong'];
        expect(applySharedLocalResultPatch(current, damaged)).toBeNull();
        expect(applyLocalResultPatch(current, damaged)).toBeNull();
        expect(applyLocalResultPatch(current, { ...wire, diagnostics: [] })).toBeNull();
        expect(applyLocalResultPatch(current, wire)).toStrictEqual(compileLocal(next));
        const applied = applySharedLocalResultPatch(current, wire);
        if (!applied?.ok) throw new Error('expected valid patch');
        expect(applied).toStrictEqual(compileLocal(next));
        expect(updateLocalRuntime(runtime, applied.document).ok).toBe(true);
        expect(runtime.document).toStrictEqual(applied.document);
        expect(current.ok && current.document.source).toBe(source);
        current = applied;
        source = next;
      }
    } finally {
      runtime.dispose();
      control.dispose();
    }
  });

  it.each(['\n', '\r\n'])('agrees with exact author analysis through IME, ABA, undo, references and errors (%j)', eol => {
    const translate = vi.spyOn(projection, 'translateAuthorAnalysis');
    const { control, stream } = harness();
    const doc = (s: string) => body(s).replaceAll('\n', eol);
    const normal = doc('First sample');
    try {
      const a = stream('A', normal), b = stream('B', normal);
      const first = a();
      b();
      // Results must be detached even for an in-process Worker-like scope.
      first.analysis!.tokens[0].range.start = 123456;
      for (const word of ['First sampleA', 'First sampleAB', 'First sampleA', 'First sample', '中文样本', '中文样本😀', '中文样本', 'First sample']) {
        a(doc(word));
      }
      for (const text of [
        normal.replace('/a "First"', '/other "Second"'),
        normal.replace('[ref]:', '[other]:'),
        normal + eol + eol + '[ref]: /b',
        normal.replaceAll('gain', 'signal'),
        normal.replace('gain * 5', 'missing * 5'),
        normal.replace('gain * 5', 'gain +'),
        normal.replace('First sample', 'First <!-- comment --> sample'),
        normal.replace('First sample', 'First' + eol + eol + 'sample'),
      ]) { a(text); a(normal); a(doc('First sampleA')); a(normal); }
      b(doc('First sampleQ'));
      expect(translate.mock.results.filter(row => row.value != null).length).toBeGreaterThan(2);
    } finally { control.dispose(); }
  });

  it('does not reuse a different document, stale base, or changed registry', () => {
    const translate = vi.spyOn(projection, 'translateAuthorAnalysis');
    const { control, stream, send } = harness();
    try {
      const source = body('First sample');
      stream('A', source)();
      const edit = diffSourceEdit(source, body('First sampleQ'));
      for (const fields of [{ documentId: 'B' }, { baseRevision: 0 }, { optionsKey: 'other' }]) {
        const message = send({ edit, revision: 2, documentId: 'A', baseRevision: 1,
          optionsKey: localWorkerOptionsKey(undefined), ...fields });
        expect(message.ok).toBe(false);
      }
      expect(translate).not.toHaveBeenCalled();
    } finally { control.dispose(); }
  });

  it('shifts only active scopes after an untouched, registered theme', () => {
    const theme = defineLocalTheme({
      id: 'example/paper', name: 'paper', version: '1.0.0',
      css: [{ id: 'tokens', css: '[data-rmd-theme="paper"] { --ink: #111111; }' }],
    });
    const options = { config: createLocalConfig({ themes: [theme] }), strict: true, markdownBreaks: true };
    const translate = vi.spyOn(projection, 'translateAuthorAnalysis');
    const { control, stream } = harness('v3', options);
    const src = (value: string) => '<theme name="paper">\n\n' + body(value);
    try {
      const enter = stream('theme', src('First sample'));
      const initial = enter();
      expect(initial.analysis?.theme).toBe('paper');
      const baseline = structuredClone(initial.analysis);
      for (const value of ['A', 'AB', 'ABC', 'AB', 'A', '']) enter(src('First sample' + value));
      expect(initial.analysis).toStrictEqual(baseline);
      expect(translate.mock.results.filter(row => row.value != null).length).toBeGreaterThan(2);
      enter(src('First sample').replace('paper', 'unregistered'));
      enter(src('First sample'));
    } finally { control.dispose(); }
  });

  it('refuses diagnostics, oversized maps, macros, and function syntax', () => {
    const { control, stream } = harness();
    try {
      const first = stream('A', body('First sample'))();
      if (!('result' in first) || !first.analysis) throw new Error('expected complete analysis');
      const a = first.analysis;
      expect(projection.cacheAuthorAnalysis(first.result, a)).toStrictEqual(a);
      for (const extra of [
        { tokens: Array(8193).fill(a.tokens[0]) }, { bindings: Array(513).fill(a.bindings[0]) },
        { diagnostics: Array(1).fill(null) }, { macros: [] }, { functions: [] },
      ]) {
        expect(projection.cacheAuthorAnalysis(first.result, { ...a, ...extra })).toBeUndefined();
      }
    } finally { control.dispose(); }
  });

  it('leaves explicit JS on its original analysis path', () => {
    const translate = vi.spyOn(projection, 'translateAuthorAnalysis');
    const { control, stream } = harness('v2');
    try {
      const issue = stream('JS', body('First sample'));
      issue(); issue(body('First sampleQ'));
      expect(translate).not.toHaveBeenCalled();
    } finally { control.dispose(); }
  });
});
