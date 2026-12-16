import { createLocalConfig } from '../src/sdk/config';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocalReactiveDocument } from '../src/react/rendering/document/LocalDocumentView';
import { applyLocalResultPatch } from '../src/compiler/transport/compile-patch';
import type { LocalCompilePatchResponse } from '../src/compiler/transport/worker';
import { describe, expect, it, vi } from 'vitest';
import {
  compileLocal, createLocalRuntime, readLocalPrecompiled, serializeLocalPrecompiled,
  startLocalCompileWorker, type LocalCompileOptions, type LocalCompileResponse, type LocalCompileWorkerScope,
} from '../src';
import { indexProgressiveRoots } from '../src/react/rendering/document/progressive-index';

const source = ['# First {{ total }}', '<computed name="total" value="{{ qty * 2 }}">',
  ...Array.from({length: 85}, (_, i) => '## Section ' + i),
  '<panel title="Control">\n<slider bind="qty" label="Quantity" min="0" max="10" initial="3">\n</panel>'].join('\n\n');

function compile(input = source, options?: LocalCompileOptions) {
  const result = compileLocal(input, options);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result;
}

describe('portable published IR', () => {
  it('round trips the full public result, including recovered diagnostics and exact UTF-16', async () => {
    for (const input of [source, 'A\r\n\r\n\ud800😀', '<panel title="Test">\nbody']) {
      const options = { strict: false };
      const result = compile(input, options);
      const file = await serializeLocalPrecompiled(result, options);
      const read = await readLocalPrecompiled(file, input, options);
      expect(read).toStrictEqual({ ok: true, result });
    }
  });

  it('rechecks source, permissions, strictness, budgets, registry and content', async () => {
    const file = await serializeLocalPrecompiled(compile());
    for (const options of [{ enableJavaScript: true }, { strict: false }, {limits: {maxSyntaxNodes: 5}}, {markdownBreaks:true}]) {
      expect(await readLocalPrecompiled(file, source, options)).toMatchObject({ok:false,reason:'options'});
    }
    expect(await readLocalPrecompiled(file, source+'!')).toMatchObject({ok:false,reason:'source'});
    expect(await readLocalPrecompiled(file, source, { config: createLocalConfig({ presets: [] }) }))
      .toMatchObject({ok:false,reason:'registry'});
    await expect(serializeLocalPrecompiled(compile(), {sourcePhase:'streaming'})).rejects.toThrow();
    for (const [key, reason] of [['engine','version'], ['format','version'], ['syntax','version'], ['registryDigest','registry']]) {
      const [header, payload] = file.split('\n');
      const altered = JSON.stringify({...JSON.parse(header), [key]:'other'})+'\n'+payload;
      expect(await readLocalPrecompiled(altered, source)).toMatchObject({ok:false,reason});
    }
    for (const input of ['not a file', file.slice(0,-2), file + ' ', file.replace('Section 6','Section 9')]) {
      expect(await readLocalPrecompiled(input, source)).toMatchObject({ok:false, reason:'corrupt'});
    }
  });

  it('opens the real runtime with the same bindings and activates the forward dependency outside page one', async () => {
    const file = await serializeLocalPrecompiled(compile());
    const read = await readLocalPrecompiled(file, source);
    if (!read.ok) throw new Error(read.reason);
    const doc = read.result.document;
    const deps = new Map(Object.entries(doc.dependencies!));
    const plan = indexProgressiveRoots(doc, deps);
    expect(plan.first?.has(0)).toBe(true);
    expect(plan.first?.has(doc.nodes.length - 1)).toBe(true);
    expect(plan.first?.has(46)).toBe(false);
    const runtime = createLocalRuntime(doc);
    expect(runtime.evaluate('total')).toBe(6);
    runtime.dispose();
    deps.set(doc.nodes[0].id, null);
    expect(indexProgressiveRoots(doc, deps).first).toBeNull();
  });

  it('restores one Worker baseline, re-analyzes it and recompiles corrupted artifacts', async () => {
    const result = compile();
    const valid = await serializeLocalPrecompiled(result);
    for (const file of [valid, valid.slice(0, -2)]) {
      const responses: LocalCompileResponse[] = [];
      const scope: LocalCompileWorkerScope = { onmessage: null, postMessage: r => responses.push(r) };
      const worker = startLocalCompileWorker(scope, { loadPrecompiled: () => file });
      scope.onmessage!({data:{ id: 1, source, documentId:'example', revision:1, includeAuthorAnalysis:true }});
      await vi.waitFor(() => expect(responses).toHaveLength(1));
      const response = responses[0];
      if (!response.ok) throw new Error(response.message);
      expect(response.result).toEqual(result);
      expect(response.analysis?.tokens.length).toBeGreaterThan(0);
      expect(response.metrics?.precompiledMs !== undefined).toBe(file === valid);
      const insert = '\n\n## Newly edited';
      scope.onmessage!({ data: {
        id: 2, documentId: 'example', protocol: 'patch-v1', baseRevision: 1, revision: 2,
        edit: { from: source.length, to: source.length, insert },
      } });
      const next: LocalCompileResponse | LocalCompilePatchResponse = responses[1] as LocalCompileResponse | LocalCompilePatchResponse;
      if (!next.ok) throw new Error(next.message);
      const edited = 'patch' in next ? applyLocalResultPatch(response.result, next.patch) : next.result;
      expect(edited).toEqual(compile(source + insert));
      worker.dispose();
    }
  });
});

describe('progressive rendering boundaries', () => {
  it('estimates the visual cost of nested panels and resolves a distant control', () => {
    const panel = '<panel title="Rows">\n' + Array.from({length: 8}, (_, i) =>
      '<input bind="field' + i + '" label="Field ' + i + '">').join('\n\n') + '\n</panel>';
    const doc = compile(['# Count {{ qty }}', panel, ...Array.from({length: 68}, (_, i) =>
      '## Section ' + i), '<slider bind="qty" label="Quantity" min="0" max="10" initial="3">'].join('\n\n')).document;
    const deps = new Map(Object.entries(doc.dependencies!));
    const first = indexProgressiveRoots(doc, deps, 720).first!;
    expect(first.has(0)).toBe(true);
    expect(first.has(1)).toBe(true);
    expect(first.has(10)).toBe(false);
    expect(first.has(doc.nodes.length - 1)).toBe(true);
    expect(indexProgressiveRoots(doc, deps, 1440).first!.has(10)).toBe(true);
  });

  it.each([
    ['paragraph', Array.from({length: 60}, () => '多行  ').join('\n')],
    ['code', ['~~~ts', ...Array.from({length: 60}, () => 'let x = 1;'), '~~~'].join('\n')],
    ['table', ['| key |', '| --- |', ...Array.from({length: 60}, () => '| value |')].join('\n')],
    ['list', Array.from({length: 60}, () => '- entry').join('\n')],
  ])('bounds the opening batch when one %s fills the viewport', (type, block) => {
    const doc = compile(['# Title', block, ...Array.from({length: 60}, (_, i) => '## Section ' + i)].join('\n\n')).document;
    expect(doc.nodes[1].type).toBe(type);
    const deps = new Map(Object.entries(doc.dependencies!));
    expect([...indexProgressiveRoots(doc, deps, 720).first!]).toEqual([0, 1]);
  });

  it('estimates long plain paragraphs without trusting source attributes or changing print output', () => {
    const long = '文'.repeat(1024);
    const source = ['# Title', long, 'short', ...Array.from({ length: 220 }, () => 'ordinary')].join('\n\n');
    const view = (mode: 'interactive' | 'static') =>
      renderToStaticMarkup(createElement(LocalReactiveDocument, { source, mode, progressive: true }));
    const html = view('interactive');
    expect(html.match(/data-rmd-prose-lines="\d+"/g)).toEqual(['data-rmd-prose-lines="32"']);
    expect(view('static')).not.toContain('data-rmd-prose-lines');
  });

  it('keeps full static and server trees even when progression is requested', () => {
    for (const mode of ['static', 'interactive'] as const) {
      const markup = (progressive: boolean) =>
        renderToStaticMarkup(createElement(LocalReactiveDocument, { source, mode, progressive }));
      const actual = markup(true);
      expect(actual).toBe(markup(false));
      expect(actual).toContain('Section 84');
      expect(actual).not.toContain('data-rmd-deferred');
    }
  });

  it('does not publish a stale artifact after a scope is evicted', async () => {
    let resolve!: (value: string) => void;
    const wait = new Promise<string>(done => { resolve = done; });
    const file = await serializeLocalPrecompiled(compile());
    const responses: LocalCompileResponse[] = [];
    const scope: LocalCompileWorkerScope = { onmessage: null, postMessage: r => responses.push(r) };
    const worker = startLocalCompileWorker(scope, {
      maxDocuments: 1, loadPrecompiled: id => id === 'old' ? wait : undefined,
    });
    scope.onmessage!({data:{ id: 1, source, documentId:'old', revision:1 }});
    scope.onmessage!({data:{ id: 2, source:'# New', documentId:'active', revision:1 }});
    resolve(file);
    await vi.waitFor(() => expect(responses.map(r => r.id)).toEqual([2]));
    worker.dispose();
  });
});
