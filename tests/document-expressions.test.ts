import { describe, expect, it, vi } from 'vitest';
import {
  analyzeLocalSource, compileLocal, createLocalCompileSession, createLocalRuntime, createShareableHtml,
  localCompileCacheKey, localCompileOptionsKey, LocalCompileScheduler, localWorkerOptionsKey,
  readLocalPrecompiled, serializeLocalPrecompiled, type LocalCompileOptions, type LocalCompileResult, type LocalNode,
} from '../src';
import {
  LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL as protocol, negotiateLocalDocumentExpressions as negotiate,
  type LocalDocumentExpressionOffer,
} from '../src/sdk';
import { snapshotCompileOptions } from '../src/compiler/transport/worker-job';
import { portableCompileOptions } from '../src/local/configuration/portable-options';
import { FakeWorker, negotiatedResponse, okResult } from './fixtures/compile-worker';

const signature = {
  name: 'subtotal', version: '1.0.0', parameter: { name: 'amount', kind: 'number' }, result: 'number',
  dependencies: [{ name: 'rate', kind: 'number' }], body: 'amount * rate',
} as const;
const offer: LocalDocumentExpressionOffer = { target: 'document', protocols: [protocol], sdkRange: '^0.7.0', functions: [signature] };
const make = (body: string = signature.body) => ({ documentExpressions: negotiate({ ...offer, functions: [{ ...signature, body }] }) });
const options = make();
const source = '<number bind="price" label="Price" initial="4">\n<number bind="rate" label="Rate" initial="3">\n\nTotal: {{ subtotal(price + 1) }}';

function call(result: LocalCompileResult) {
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const node = result.document.nodes.at(-1)?.children?.at(-1) as LocalNode;
  expect(node.type).toBe('interpolation');
  const runtime = createLocalRuntime(result.document);
  try { return runtime.evaluate(node.value!); }
  finally { runtime.dispose(); }
}

describe('declarative document expression protocol', () => {
  it('keeps normalized contracts and verified options keys separate from standalone handlers', () => {
    const first = options.documentExpressions;
    expect(make('  amount * rate  ').documentExpressions).toStrictEqual(first);
    const other = make('amount + rate');
    for (const key of [localCompileOptionsKey, localWorkerOptionsKey, (value?: LocalCompileOptions) => localCompileCacheKey(source, value)]) {
      expect(key(options)).not.toEqual(key(other));
      expect(key(options)).toEqual(key(structuredClone(options)));
      expect(key()).toEqual(key({ documentExpressions: undefined }));
    }
    expect(() => negotiate({ ...offer, protocols: ['unknown'] })).toThrow(/protocol/);
    expect(() => negotiate({ ...offer, sdkRange: '>=999.0.0' })).toThrow(/SDK/);
    expect(() => negotiate({ ...offer, functions: [signature, signature] })).toThrow(/duplicate/);
    const invalid = { documentExpressions: { ...first, functions: other.documentExpressions.functions } };
    expect(compileLocal(source, invalid).ok).toBe(false);
    expect(() => localCompileCacheKey(source, invalid)).toThrow(/key/);
    expect(() => localCompileCacheKey(source, options, { sourcePhase: 'streaming' })).toThrow(/final/);
    expect(localCompileOptionsKey(invalid)).not.toEqual(localCompileOptionsKey(options));
  });

  it('lowers only whole numeric calls and preserves source, dependencies and authored ranges', () => {
    const js = compileLocal(source, options, { backend: 'v2' });
    const onBackend = vi.fn();
    const wasm = compileLocal(source, options, { backend: 'v3', onBackend });
    expect(onBackend).toHaveBeenCalledWith({ backend: 'v3', route: 'rust-blocks' });
    expect(wasm).toStrictEqual(js);
    if (!wasm.ok) throw new Error(JSON.stringify(wasm.diagnostics));
    const doc = wasm.document;
    const node = doc.nodes.at(-1)!.children!.at(-1)!;
    expect(doc.source).toBe(source);
    expect(source.slice(node.range.start, node.range.end)).toBe('{{ subtotal(price + 1) }}');
    expect(doc.documentExpressions).toEqual({ protocol, key: options.documentExpressions.key });
    expect(doc.dependencies?.[node.id]).toEqual(['price', 'rate']);
    expect(node.value).toBe('(price + 1) * rate');
    const spaced = compileLocal(source.replace('subtotal(price + 1)', 'subtotal( price + 1 )'), options);
    expect(spaced.ok && spaced.document.nodes.at(-1)!.children!.at(-1)!.value).toBe('( price + 1 ) * rate');
    expect(JSON.stringify(doc)).not.toContain(signature.body);
    const runtime = createLocalRuntime(doc);
    expect(runtime.evaluate(node.value!)).toBe(15);
    expect(runtime.setParameter('price', 6)).toEqual([]);
    expect(runtime.evaluate(node.value!)).toBe(21);
    expect(runtime.setParameter('rate', 4)).toEqual([]);
    expect(runtime.evaluate(node.value!)).toBe(28);
    runtime.dispose();
    expect(analyzeLocalSource(source, options).diagnostics).toEqual([]);
    expect(compileLocal(source).ok).toBe(false);
    const plain = compileLocal('# Plain');
    expect(plain.ok && Object.hasOwn(plain.document, 'documentExpressions')).toBe(false);
    const literal = compileLocal('~~~\n{{ subtotal(rate) }}\n~~~', options);
    expect(literal.ok && literal.document.nodes[0].value).toContain('subtotal(rate)');
  });

  it.each(['v2', 'v3'] as const)('isolates exact hits, body changes, edits and unconfigured documents (%s)', backend => {
    const session = createLocalCompileSession({ backend });
    try {
      expect(call(session.compile(source, options))).toBe(15);
      expect(call(session.compile(source, options))).toBe(15);
      expect(session.stats.route).toBe('cached');
      const edited = source.replace('price + 1', 'price + 2');
      expect(call(session.compile(edited, options))).toBe(18);
      expect(call(session.compile(source, make('amount + rate')))).toBe(8);
      expect(session.compile(source).ok).toBe(false);
      expect(call(session.compile(source, options))).toBe(15);
      expect(session.compile('# Plain', options, 'streaming').ok).toBe(false);
    } finally { session.dispose(); }
  });

  it('checks even unused bodies; no recursion, repeated/fallible arguments, hidden names, lazy branches or arrays', () => {
    for (const body of ['amount * amount + rate', 'subtotal(amount) * rate', 'other(amount) * rate',
      'rate / amount', '1 / 0 + amount * rate', 'amount * rate * hidden', 'amount', 'amount * range(1, rate)']) {
      const result = compileLocal('# Plain', make(body));
      expect(result.ok, body).toBe(false);
      expect(result.diagnostics[0].code).toBe('local.options.invalid');
    }
    for (const bad of ['subtotal(1, 2)', 'subtotal(subtotal(1))', 'subtotal("x")', 'subtotal(false && 2)',
      'subtotal(1) + 1', 'true ? subtotal(1) : 0', 'subtotal(true ? 1 : 2)', 'subtotal([1, 2])']) {
      const text = source.replace('subtotal(price + 1)', bad);
      expect(compileLocal(text, options).ok, bad).toBe(false);
    }
    expect(call(compileLocal(source, make('round(amount * rate, 1)')))).toBe(15);
    expect(compileLocal(source, { ...options, strict: false }).ok).toBe(false);
    expect(compileLocal(source, { ...options, sourcePhase: 'streaming' }).ok).toBe(false);
    const large = source + '\n\n' + '{{ subtotal(price) }} '.repeat(4096);
    const over = compileLocal(large, options);
    expect(over.ok).toBe(false);
    expect(over.diagnostics.some(d => d.code.includes('budget'))).toBe(true);
  });

  it('locates compile-time and scoped errors at the authored invocation', () => {
    for (const name of ['const', 'computed']) {
      const text = '<' + name + ' name="total" value="{{ subtotal(2) }}">';
      const result = compileLocal(text, options);
      expect(result.ok).toBe(false);
      expect(result.diagnostics[0]).toMatchObject({
        code: 'local.expression.expression-unknown-function', range: { start: text.indexOf('subtotal') },
      });
    }
    const missing = 'Result {{ subtotal(missing) }}';
    expect(compileLocal(missing, options).diagnostics[0].range.start).toBe(missing.indexOf('missing'));
  });

  it('never posts executable configuration or invokes an accessor', () => {
    const fn = vi.fn();
    for (const value of [{ ...signature, fn }, Object.create(signature), Object.defineProperty({ ...signature }, 'body', { get: fn })]) {
      const malformed = { documentExpressions: { ...options.documentExpressions, functions: [value] } };
      expect(compileLocal(source, malformed).ok).toBe(false);
      const copy = structuredClone(snapshotCompileOptions(malformed));
      expect(copy).toMatchObject({ documentExpressions: null });
      expect(compileLocal(source, copy).ok).toBe(false);
    }
    expect(fn).not.toHaveBeenCalled();
  });

  it('rejects a legacy or stale worker even if the worker returns an apparently valid document', () => {
    const worker = new FakeWorker();
    const replies: LocalCompileResult[] = [];
    const scheduler = new LocalCompileScheduler({ createWorker: () => worker, onResult: reply => replies.push(reply.result) });
    try {
      scheduler.schedule('# Plain', options, undefined, undefined, { immediate: true });
      worker.receive(negotiatedResponse(worker.messages[0], okResult('# Plain')));
      scheduler.schedule(source, options, undefined, undefined, { immediate: true });
      worker.receive({ id: worker.messages[1].id, ok: true, duration: 1, documentExpressionKey: options.documentExpressions.key,
        result: compileLocal(source, make('amount + rate')) });
      expect(replies).toHaveLength(2);
      for (const result of replies) {
        expect(result.ok).toBe(false);
        expect(result.diagnostics[0].message).toContain('document expression contract');
      }
    } finally { scheduler.dispose(); }
  });

  it('checks fallback scope even when a legacy host ignores the new option', () => {
    const replies: LocalCompileResult[] = [];
    for (const legacy of [true, false]) {
      const scheduler = new LocalCompileScheduler({
        createWorker() { throw new Error('Unavailable'); },
        ...(legacy ? { fallbackCompile: (text: string) => okResult(text) } : {}),
        onResult: reply => replies.push(reply.result),
      });
      try { scheduler.schedule(source, options, undefined, undefined, { immediate: true }); }
      finally { scheduler.dispose(); }
    }
    expect(replies[0].ok).toBe(false);
    expect(replies[0].diagnostics[0].message).toContain('document expression contract');
    expect(call(replies[1])).toBe(15);
  });

  it('requires matching declarations for legacy precompile and portable exports', async () => {
    const result = compileLocal(source, options);
    const plain = compileLocal('# Plain');
    if (!result.ok || !plain.ok) throw new Error('Expected valid fixture');
    await expect(serializeLocalPrecompiled(result)).rejects.toThrow(/Document expressions/);
    await expect(serializeLocalPrecompiled(plain, options)).rejects.toThrow(/Document expressions/);
    const file = await serializeLocalPrecompiled(plain);
    expect(await readLocalPrecompiled(file, '# Plain', options)).toEqual({ ok: false, reason: 'options' });
    expect(portableCompileOptions(options)).toMatchObject(options);
    const legacy = await serializeLocalPrecompiled(result, options);
    expect(await readLocalPrecompiled(legacy, source, options)).toStrictEqual({ ok: true, result });
    expect(() => createShareableHtml({ compiled: result } as Parameters<typeof createShareableHtml>[0])).toThrow(/Document expressions/);
  });
});
