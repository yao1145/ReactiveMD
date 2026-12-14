import { describe, expect, it } from 'vitest';
import { compileLocal, createLocalCompileSession, createLocalRuntime, LocalCompileScheduler, startLocalCompileWorker,
  type LocalCompileOptions, type LocalCompileResult } from '../src';
import { analyzeResult } from '../src/compiler/transport/worker-job';
import type { LocalCompileWorkerResponse, LocalCompileWorkerScope } from '../src/compiler/transport/worker';
import { FakeWorker, negotiatedResponse, okResult } from './fixtures/compile-worker';
import {
  LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL, LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2,
  negotiateLocalDocumentExpressions as negotiate, type LocalDocumentExpressionOfferV2,
} from '../src/sdk';
import fixture from './fixtures/p4-document-expressions.json';

const offer = fixture.offer as LocalDocumentExpressionOfferV2;
const discount = offer.functions[0];
const options = { documentExpressionsV2: negotiate(offer) };
const source = fixture.source;
const computed = (expression: string, kind = 'computed') =>
  '<' + kind + ' name="total" value="{{ ' + expression + ' }}">';
const controls = source.slice(0, source.indexOf('<computed'));
const changed = (body: string) => ({ documentExpressionsV2: negotiate({ ...offer, functions: [{ ...discount, body }] }) });

describe('versioned document calls', () => {
  it('keeps the v1 slot closed and rejects mixed or mislabelled declarations', () => {
    const result = compileLocal(source, options);
    if (!result.ok) throw new Error('fixture');
    expect(result.document.documentExpressions).toBeUndefined();
    expect(result.document.documentExpressionsV2).toEqual({
      key: options.documentExpressionsV2.key, protocol: LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2,
    });
    const v1 = negotiate({ ...offer, protocols: [LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL], functions: [{
      name: 'double', version: '1.0.0', parameter: { name: 'amount', kind: 'number' },
      dependencies: [], result: 'number', body: 'amount * 2',
    }] });
    for (const value of [{ ...options, documentExpressions: v1 }, { documentExpressionsV2: v1 }]) {
      const invalid = compileLocal('Plain', value as LocalCompileOptions);
      expect(invalid.ok).toBe(false);
      expect(invalid.diagnostics[0].code).toBe('local.options.invalid');
    }
    // Accept the early JavaScript-only P4 option but never leak a v2
    // identity into a v1 document field.
    const early = Object.fromEntries([['documentExpressions', options.documentExpressionsV2]]);
    expect(compileLocal(source, early)).toStrictEqual(result);
  });

  it('never treats patch-v1 as v2 function support, or reuses an unconfirmed baseline', () => {
    const worker = new FakeWorker();
    const replies: LocalCompileResult[] = [];
    const scheduler = new LocalCompileScheduler({ createWorker: () => worker, onResult: r => replies.push(r.result) });
    try {
      scheduler.schedule(source, options, undefined, undefined, { immediate: true });
      worker.receive(negotiatedResponse(worker.messages[0], okResult(source)));
      expect(replies[0]).toMatchObject({ ok: false, diagnostics: [{ code: 'local.worker.compile' }] });
      expect(replies[0].diagnostics[0].message).toContain('Refresh the page and Worker assets together');
      scheduler.schedule(source + '!', options, undefined, undefined, { immediate: true });
      expect(worker.messages).toHaveLength(2);
      const response = negotiatedResponse(worker.messages[1], compileLocal(source + '!', options));
      if (!response.ok) throw new Error('unexpected fixture error');
      worker.receive({ ...response, documentExpressionKey: options.documentExpressionsV2.key });
      expect(replies[1]).toStrictEqual(compileLocal(source + '!', options));
    } finally { scheduler.dispose(); }
  });

  it('preserves the original wire contract and rejects ambiguous declarations', () => {
    expect(options.documentExpressionsV2.protocol).toBe(LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2);
    expect(options.documentExpressionsV2.functions[0].parameters.map(p => p.name)).toEqual(['price', 'rate']);
    expect(() => negotiate({ ...offer, protocols: [LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL] })).toThrow(/protocol/);
    for (const parameters of [[], [discount.parameters[0], discount.parameters[0]], Array(9).fill(discount.parameters[0])]) {
      expect(() => negotiate({ ...offer, functions: [{ ...discount, parameters }] })).toThrow();
    }
    expect(() => negotiate({ ...offer, functions: [{ ...discount, dependencies: discount.parameters }] })).toThrow(/shadows/);
    expect(() => negotiate({ ...offer, functions: [{ ...discount, body: 'p'.repeat(257) }] })).toThrow(/body/);
    for (const body of ['price + price - rate', 'rate - price', 'price * unknown + rate',
      'discount(price, rate)', 'price - other(rate)', 'sqrt(price) + rate', 'price + 1']) {
      expect(compileLocal('Unused', changed(body)).diagnostics[0].code, body).toBe('local.options.invalid');
    }
  });

  it('evaluates inline calls and derived totals against numeric oracles in both frontends', () => {
    const js = compileLocal(source, options, { backend: 'v2' });
    const wasm = compileLocal(source, options, { backend: 'v3' });
    expect(wasm).toStrictEqual(js);
    for (const result of [js, wasm]) {
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      const doc = result.document;
      const node = doc.nodes.at(-1)!.children!.find(item => item.type === 'interpolation')!;
      expect(doc.dependencies?.[node.id]).toEqual(['price', 'rate']);
      expect(doc.computations?.total.dependencies).toEqual(['price', 'rate']);
      expect(doc.computations?.total.source).toBe('(price) * (1 - (rate) / 100)');
      const runtime = createLocalRuntime(doc);
      try {
        for (const { rate, total } of fixture.values) {
          expect(runtime.setParameter('rate', rate)).toEqual([]);
          expect(runtime.evaluate(node.value!)).toBe(total);
          expect(runtime.evaluate('total')).toBe(total);
        }
      } finally { runtime.dispose(); }
      expect(doc.source).toBe(source);
    }
  });

  it('preserves grouping and reports exact authored slots after CRLF, CJK and astral characters', () => {
    for (const { expression, error, range } of fixture.calls) {
      const text = controls + '\r\n报价 🧾 {{ ' + expression + ' }}';
      const base = text.indexOf(expression);
      const result = compileLocal(text, options);
      if (error) {
        expect(result.diagnostics[0], expression).toMatchObject({
          code: error, range: { start: base + range[0], end: base + range[1] },
        });
        expect(result.ok).toBe(false);
      } else expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      expect(compileLocal(text, options, { backend: 'v2' })).toStrictEqual(result);
    }
  });

  it('checks a derived signature before a binary operator can blame the wrong operand', () => {
    const text = '<number bind="price" label="Price" initial="200">\r\n'
      + '<input bind="rate" label="Rate" initial="15">\r\n'
      + computed('discount(price, rate)');
    const start = text.lastIndexOf('rate');
    for (const backend of ['v2', 'v3'] as const) {
      const result = compileLocal(text, changed('price - rate'), { backend });
      expect(result.diagnostics[0]).toMatchObject({
        code: 'local.expression.expression-type', range: { start, end: start + 4 },
      });
    }
  });

  it('resolves consts, rejects dynamic reads and cycles, and keeps body captures out of source ranges', () => {
    const good = compileLocal('<const name="cost" value="{{ 200 }}">\n' + computed('discount(cost, 15)', 'const'), options);
    expect(good.ok && good.document.computations?.total.value).toBe(170);
    const dynamic = controls + computed('discount(200, rate)', 'const');
    const start = dynamic.lastIndexOf('rate');
    expect(compileLocal(dynamic, options).diagnostics[0]).toMatchObject({
      code: 'local.computation.const', range: { start, end: start + 4 },
    });
    const cycle = computed('discount(price, 15)') + '\n<computed name="price" value="{{ total }}">';
    expect(compileLocal(cycle, options).diagnostics[0].code).toBe('local.computation.cycle');
    const captures = { documentExpressionsV2: negotiate({ ...offer, functions: [{
      ...discount, parameters: [discount.parameters[0]], dependencies: [discount.parameters[1]],
    }] }) };
    for (const text of ['{{ discount(200) }}', computed('discount(200)')]) {
      const result = compileLocal(text, captures);
      expect(result.ok).toBe(false);
      const { start, end } = result.diagnostics[0].range;
      expect(text.slice(start, end)).toBe('discount');
    }
  });
});

const long = ['# Quote', 'Notes 🧾', source, ...Array.from({ length: 24 }, (_, i) => 'Detail ' + i)].join('\r\n\r\n');

function edits() {
  const list: [string, LocalCompileOptions | undefined][] = [[long, options]];
  const other = changed('price * (100 - rate) / 100');
  let seed = 0x504401;
  for (let i = 0; i < 24; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    let text = long.replace('Notes', 'Notes ' + i).replace('initial="15"', 'initial="' + (seed % 50) + '"');
    if (i % 6 === 2) text = text.replace('price, rate', 'price');
    if (i % 6 === 3) text = text.replace('price, rate', 'price, missing');
    if (i % 6 === 4) text = text.replace('bind="rate"', 'bind="other"');
    if (i % 6 === 5) text = text.replace('price, rate', 'price, total');
    list.push([text, options], [text, other], [text, undefined], [text, options], [long, options]);
  }
  return list;
}

describe.each(['v2', 'v3'] as const)('declaration-aware %s sessions', backend => {
  it('reuses unaffected syntax and semantics on source edits and declaration changes', () => {
    const session = createLocalCompileSession({ backend });
    try {
      const revised = long.replace('Notes', 'Terms');
      for (const [i, [text, config]] of ([
        [long, options], [revised, options], [revised, changed('price * (100 - rate) / 100')],
        [revised, options], [revised.replace('initial="15"', 'initial="20"'), options],
      ] as const).entries()) {
        const result = session.compile(text, config);
        expect(result).toStrictEqual(compileLocal(text, config, { backend }));
        expect(result.ok).toBe(true);
        if (i > 0) {
          expect(session.stats.reusedBlocks, JSON.stringify(session.stats)).toBeGreaterThan(0);
          expect(session.stats.semanticTasks?.reused, JSON.stringify(session.stats)).toBeGreaterThan(0);
        }
        if (i === 2 || i === 3) expect(session.stats).toMatchObject({
          mode: 'incremental', compiledCharacters: 0, sessionReason: 'declarations',
        });
      }
    } finally { session.dispose(); }
  });

  it('agrees with cold IR, diagnostics and author analysis after repair, removal and restoration', () => {
    const session = createLocalCompileSession({ backend });
    try {
      for (const [text, config] of edits()) {
        const result = session.compile(text, config);
        const cold = compileLocal(text, config, { backend });
        expect(result).toStrictEqual(cold);
        expect(analyzeResult(text, config, result)).toStrictEqual(analyzeResult(text, config, cold));
      }
    } finally { session.dispose(); }
  }, 30000);

  it('negotiates patches only under the exact declaration key and clears stale document baselines', () => {
    const worker = new FakeWorker();
    const replies: LocalCompileResult[] = [];
    const frames: LocalCompileWorkerResponse[] = [];
    const scope: LocalCompileWorkerScope = {
      onmessage: null, postMessage(message) { frames.push(structuredClone(message)); },
    };
    const control = startLocalCompileWorker(scope, { backend, maxDocuments: 1 });
    const scheduler = new LocalCompileScheduler({ createWorker: () => worker, onResult: reply => replies.push(reply.result) });
    try {
      const next = long.replace('Notes', 'Other notes');
      for (const [i, [documentId, text, config]] of ([
        ['a', long, options], ['a', next, options], ['a', next, changed('price - rate')],
        ['a', next.replace('price, rate', 'price'), options], ['b', '# Other', undefined], ['a', long, options],
      ] as const).entries()) {
        scheduler.schedule(text, config, undefined, undefined, { immediate: true, documentId });
        const request = structuredClone(worker.requests.at(-1)!);
        expect('edit' in request).toBe(i === 1);
        if (i === 1) {
          scope.onmessage!({ data: { ...request, optionsKey: 'different' } });
          expect(frames.pop()).toMatchObject({ ok: false, retryFull: true });
        }
        request.includeAuthorAnalysis = true;
        scope.onmessage!({ data: request });
        const frame = frames.pop()!;
        expect(frame.ok).toBe(true);
        if (i === 1) expect(frame).toMatchObject({ patch: { kind: 'result-patch' }, documentExpressionKey: options.documentExpressionsV2.key });
        if (i === 2) expect(frame).toMatchObject({ incremental: { sessionReason: 'declarations', compiledCharacters: 0 } });
        const cold = compileLocal(text, config, { backend });
        if (frame.ok) expect(frame.analysis).toStrictEqual(analyzeResult(text, config, cold));
        worker.receive(frame);
        expect(replies[i]).toStrictEqual(cold);
      }
    } finally { control.dispose(); scheduler.dispose(); }
  });
});
