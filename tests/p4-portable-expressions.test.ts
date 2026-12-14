import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  compileLocal, createLocalCompileSession, createLocalStateFile, createShareableHtml, readLocalPrecompiled, serializeLocalPrecompiled,
  startLocalCompileWorker, type LocalCompileResult, type LocalCompileWorkerScope, type LocalCompileResponse,
} from '../src';
import { createLocalExportPlan } from '../src/export';
import { OFFLINE_IR_PIN } from '../src/precompiled';
import { getDefaultLocalConfig, negotiateLocalDocumentExpressions as negotiate, type LocalDocumentExpressionOfferV2 } from '../src/sdk';
import quote from './fixtures/p4-document-expressions.json';

const offer = quote.offer as LocalDocumentExpressionOfferV2;
const options = { documentExpressionsV2: negotiate(offer) };
const different = { documentExpressionsV2: negotiate({ ...offer, functions: [{ ...offer.functions[0], body: 'price - rate' }] }) };
const { source } = quote;
const result = compileLocal(source, options);
if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
const compiled = result;

function tamper(file: string, mutate: (result: Extract<LocalCompileResult, {ok: true}>) => void) {
  const [header, payload] = file.split('\n');
  const altered = JSON.parse(payload);
  mutate(altered);
  const text = JSON.stringify(altered);
  return JSON.stringify({ ...JSON.parse(header), checksum: createHash('sha256').update(text).digest('hex') }) + '\n' + text;
}

describe('portable numeric declarations', () => {
  for (const phase of [undefined, 'final'] as const) {
    it('seals both one-shot and session function IR: ' + (phase ?? 'implicit'), async () => {
      const opts = { ...options, ...(phase && { sourcePhase: phase }) };
      const session = createLocalCompileSession();
      try {
        for (const compiled of [compileLocal(source, opts), session.compile(source, opts)]) {
          if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
          const file = await serializeLocalPrecompiled(compiled, opts);
          expect(await readLocalPrecompiled(file, source, opts)).toStrictEqual({ ok: true, result: compiled });
          const html = createShareableHtml({
            source, compiled, title: 'Quote', css: 'body{}', staticMarkup: '<p>170</p>',
            compileOptions: opts, runtimeScript: JSON.stringify(OFFLINE_IR_PIN),
            state: createLocalStateFile(compiled.document, compiled.document.initialState),
          });
          expect(html).toContain('"precompiled":');
          expect(html).not.toContain(OFFLINE_IR_PIN);
        }
      } finally { session.dispose(); }
    });
  }

  it('rejects stale cached values for a numeric constant', async () => {
    const text = '<const name="base" value="{{ 200 }}">\n<const name="quote" value="{{ discount(base, 15) }}">';
    const result = compileLocal(text, options);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const file = await serializeLocalPrecompiled(result, options);
    const changed = tamper(file, ({ document }) => { document.computations!.quote.value = 185; });
    expect(await readLocalPrecompiled(changed, text, options)).toEqual({ ok: false, reason: 'corrupt' });
  });

  it('requires exact lowering and complete read sets even with a matching transport checksum', async () => {
    const file = await serializeLocalPrecompiled(compiled, options);
    expect(await readLocalPrecompiled(file, source, structuredClone(options))).toStrictEqual({ ok: true, result: compiled });
    expect(await readLocalPrecompiled(file, source, different)).toEqual({ ok: false, reason: 'options' });
    expect(await readLocalPrecompiled(file, source)).toEqual({ ok: false, reason: 'options' });
    for (const bad of [
      tamper(file, ({ document }) => { delete document.documentExpressionsV2; }),
      tamper(file, ({ document }) => {
        Object.assign(document, { documentExpressions: document.documentExpressionsV2 });
        delete document.documentExpressionsV2;
      }),
      tamper(file, ({ document }) => { document.documentExpressionsV2 = { ...document.documentExpressionsV2!, key: 'other' }; }),
      tamper(file, ({ document }) => { Object.assign(document.documentExpressionsV2!, { protocol: 'reactive-md-document-expressions/v1' }); }),
      tamper(file, ({ document }) => { delete document.dependencies; }),
      tamper(file, ({ document }) => { delete document.bindings.rate; }),
      tamper(file, ({ document }) => { document.computations!.total.dependencies.pop(); }),
      tamper(file, ({ document }) => { document.computations!.total.source = 'price - rate'; }),
      tamper(file, ({ document }) => { document.nodes.at(-1)!.children!.find(n => n.type === 'interpolation')!.value = 'price - rate'; }),
    ]) expect(await readLocalPrecompiled(bad, source, options)).toEqual({ ok: false, reason: 'corrupt' });
    await expect(serializeLocalPrecompiled(compiled, different)).rejects.toThrow(/Document expressions/);
  });

  it('restores an exact Worker artifact; a changed contract or missing dependency uses source instead', async () => {
    const file = await serializeLocalPrecompiled(compiled, options);
    const stale = tamper(file, ({ document }) => { delete document.dependencies; });
    for (const [payload, config, hit] of [[file, options, true], [file, different, false], [stale, options, false]] as const) {
      const responses: LocalCompileResponse[] = [];
      const scope: LocalCompileWorkerScope = { onmessage: null, postMessage: frame => responses.push(frame) };
      const worker = startLocalCompileWorker(scope, { loadPrecompiled: () => payload });
      try {
        scope.onmessage!({ data: { id: 1, source, options: config, documentId: 'quote', revision: 1, includeAuthorAnalysis: true } });
        await vi.waitFor(() => expect(responses).toHaveLength(1));
        const frame = responses[0];
        if (!frame.ok) throw new Error(frame.message);
        expect(frame.result).toStrictEqual(compileLocal(source, config));
        expect(frame.incremental?.route === 'precompiled').toBe(hit);
        expect(frame.documentExpressionKey).toBe(config.documentExpressionsV2.key);
        expect(frame.analysis?.tokens.length).toBeGreaterThan(0);
      } finally { worker.dispose(); }
    }
  });

  it('exports script-free static output and pins interactive IR to verified declarations', () => {
    const config = getDefaultLocalConfig();
    const document = compiled.document;
    const plan = { document, config, target: 'static' as const };
    expect(createLocalExportPlan({ ...plan, compileOptions: options }).ok).toBe(true);
    expect(createLocalExportPlan({ ...plan, compileOptions: different }).ok).toBe(false);
    const input = {
      compiled, title: 'Quote', source, css: 'body{}', staticMarkup: '<p>170</p>',
      compileOptions: options, state: createLocalStateFile(document, document.initialState),
    };
    const html = createShareableHtml({ ...input, mode: 'static' });
    expect(html).toContain('<p>170</p>');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('documentExpressions');
    expect(() => createShareableHtml({ ...input, mode: 'static', compileOptions: different })).toThrow(/Document expressions/);
    const interactive = createShareableHtml({ ...input, mode: 'interactive', runtimeScript: JSON.stringify(OFFLINE_IR_PIN) });
    expect(interactive).toContain('"precompiled":');
    expect(interactive).toContain(options.documentExpressionsV2.key);
    expect(interactive).not.toContain(OFFLINE_IR_PIN);
  });
});
