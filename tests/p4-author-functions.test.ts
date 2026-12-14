import { describe, expect, it } from 'vitest';
import {
  analyzeLocalSource, completeLocalSource as complete, localQuickFixForDiagnostic, localSignatureAt,
  renameLocalBinding, type LocalCompileOptions, type SourceRange,
} from '../src/authoring';
import { compileLocal } from '../src/local';
import { validAuthorFunctions } from '../src/local/source/author-functions';
import {
  negotiateLocalDocumentExpressions, LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL,
  type LocalDocumentExpressionOfferV2,
} from '../src/sdk';
import fixture from './fixtures/p4-document-expressions.json';

const offer = fixture.offer as LocalDocumentExpressionOfferV2;
const options = { documentExpressionsV2: negotiateLocalDocumentExpressions(offer) };
const controls = fixture.source.slice(0, fixture.source.indexOf('<computed'));
const part = (source: string) => ({ start, end }: SourceRange) => source.slice(start, end);
const completeLocalSource = (source: string, offset: number, opts?: LocalCompileOptions) =>
  complete(source, offset, opts, { includeFunctions: true });
it('retains the closed public completion set until function support is requested', () => {
  const text = controls + '{{ dis';
  expect(complete(text, text.length, options)).not.toContainEqual(expect.objectContaining({ kind: 'function' }));
  expect(completeLocalSource(text, text.length, options)).toContainEqual(expect.objectContaining({ kind: 'function' }));
});
const signature = 'discount(price: number, rate: number): number';

function applyFix(source: string, opts: LocalCompileOptions = options) {
  const analysis = analyzeLocalSource(source, opts);
  const fix = analysis.diagnostics.map(d => localQuickFixForDiagnostic(source, analysis, d)).find(item => !!item);
  if (!fix) throw new Error(JSON.stringify(analysis.diagnostics));
  const text = source.slice(0, fix.range.start) + fix.text + source.slice(fix.range.end);
  expect(compileLocal(text, opts).diagnostics).toEqual([]);
  return { fix, text };
}

describe('public author signatures, references and exact edits', () => {
  it('returns only host metadata and raw references, including declarations removed by semantic lowering', () => {
    const source = fixture.source;
    const analysis = analyzeLocalSource(source, options);
    expect(analysis.diagnostics).toEqual([]);
    const fn = analysis.functions![0];
    expect(fn).toMatchObject({ signature, origin: 'host', version: '1.0.0', protocol: offer.protocols[0] });
    expect(fn).not.toHaveProperty('body');
    expect(fn.calls.map(call => part(source)(call.nameRange))).toEqual(['discount', 'discount']);
    expect(fn.calls.map(call => call.nameRange.start)).toEqual([source.indexOf('discount'), source.lastIndexOf('discount')]);
    for (const call of fn.calls) {
      expect(call.args.map(part(source))).toEqual(['price', 'rate']);
      expect(localSignatureAt(analysis, call.nameRange.start)?.activeParameter).toBeNull();
      expect(localSignatureAt(analysis, call.open + 1)?.activeParameter).toBe(0);
      expect(localSignatureAt(analysis, call.commas[0] + 1)?.activeParameter).toBe(1);
      expect(localSignatureAt(analysis, call.close!)?.activeParameter).toBe(1);
      expect(localSignatureAt(analysis, call.range.end)).toBeUndefined();
    }
    expect(validAuthorFunctions(structuredClone(analysis.functions!), source, options.documentExpressionsV2)).toBe(true);
    const malformed = structuredClone(analysis.functions!);
    malformed[0].calls[0].commas[0]++;
    expect(validAuthorFunctions(malformed, source, options.documentExpressionsV2)).toBe(false);
    for (const backend of ['v2', 'v3'] as const) {
      const result = compileLocal(source, options, { backend });
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      expect(analyzeLocalSource(source, options, { document: result.document, diagnostics: false })).toStrictEqual(analysis);
    }
    for (const name of ['price', 'rate']) {
      const binding = analysis.bindings.find(binding => binding.name === name)!;
      expect(binding.references.map(part(source))).toEqual([name, name]);
    }
    expect(analyzeLocalSource(source).functions).toBeUndefined();
  });

  it('offers only legal completions and moves the caret into a newly inserted call', () => {
    for (const text of ['中文🧾 {{ dis', '<computed name="total" value="{{ dis', '<const name="final" value="{{ dis']) {
      const items = completeLocalSource(text, text.length, options);
      expect(items).toContainEqual({ label: 'discount', detail: signature, kind: 'function', insertText: 'discount()',
        cursorOffset: 9, range: { start: text.length - 3, end: text.length } });
    }
    const filled = '{{ discount(price, rate) }}';
    expect(completeLocalSource(filled, 6, options)).toContainEqual(expect.objectContaining({ insertText: 'discount' }));
    for (const text of ['ordinary dis', '{{ "dis', '{{ min(dis', '{{ 2 + dis', '<number label="{{ dis',
      '<number bind="{{ dis', '<computed name="x" value="{{ &quot;dis', '~~~\n{{ dis\n~~~', String.raw`\{{ dis`]) {
      expect(completeLocalSource(text, text.indexOf('dis') + 3, options).filter(item => item.kind === 'function'), text).toEqual([]);
    }
    const prefix = controls + '{{ discount(price, ra';
    expect(completeLocalSource(prefix, prefix.length, options).map(c => c.label)).toContain('rate');
  });

  it('tracks the active argument after nested commas, quoted commas, entities and unclosed input', () => {
    for (const text of [
      '前缀🧾\r\n\r\n{{ discount(max(42, 90), ra',
      '{{ discount("string,)", ra }}',
      '<computed name="cost" value="{{ discount(&quot;x,y&quot;, ra) }}">',
      '<computed name="cost" value="{{ discount(price, ra">',
    ]) {
      const analysis = analyzeLocalSource(text, options);
      const help = localSignatureAt(analysis, text.lastIndexOf('ra') + 2);
      expect(help?.activeParameter, text).toBe(1);
      expect(part(text)(help!.call.args[1])).toBe('ra');
      expect(validAuthorFunctions(analysis.functions!, text, options.documentExpressionsV2)).toBe(true);
    }
  });

  it('does not carry a literal opening into later prose or offer calls in strings and larger expressions', () => {
    for (const text of ['{{ "{{ dis" }}', '{{ "unfinished {{ dis', '<computed name="cost" value="{{ &quot;{{ dis&quot; }}">',
      '{{ dis + 2 }}', '{{ discount(price, rate) + 2 }}']) {
      const at = text.indexOf('dis') + 3;
      expect(completeLocalSource(text, at, options).filter(item => item.kind === 'function'), text).toEqual([]);
    }
    for (const literal of ['~~~\n{{ price\n~~~', '<!-- {{ price -->']) {
      const text = controls + literal + '\n\npr';
      expect(completeLocalSource(text, text.length, options), text).toEqual([]);
    }
  });

  it('keeps function parameters, strings, opaque bodies, macro locals and code out of a document rename', () => {
    const outside = [
      '文字 price discount(price, rate)',
      '{{ "price" }}',
      '~~~rmd\n{{ discount(price, rate) }}\n~~~',
      '<raw-test>\n{{ discount(price, rate) }}\n</raw-test>',
      '<macro name="local">\n<number bind="price" label="Local">\n{{ price }}\n</macro>',
    ].join('\r\n\r\n');
    const opts: LocalCompileOptions = { ...options,
      hostComponents: [{ name: 'raw-test', form: 'container', props: {}, body: 'raw' }] };
    const text = '<!-- reactive-md: local-draft-4 + macros -->\r\n' + fixture.source + '\r\n\r\n' + outside;
    const analysis = analyzeLocalSource(text, opts);
    expect(analysis.functions![0].calls).toHaveLength(2);
    expect(analysis.bindings.find(b => b.name === 'price')!.references.map(part(text))).toEqual(['price', 'price']);
    const renamed = renameLocalBinding(text, 'price', 'subtotal', opts);
    expect(renamed.source.endsWith(outside)).toBe(true);
    expect(renamed.edits).toHaveLength(3);
    expect(renamed.source.match(/discount\(subtotal, rate\)/g)).toHaveLength(2);
    expect(() => renameLocalBinding(text, 'price', 'rate', opts)).toThrow(/already exists/);
    expect(completeLocalSource(text, text.lastIndexOf('discount(') + 3, opts)).toEqual([]);
  });

  it('supports v1 without fabricating references for an implicit capture', () => {
    const fn = offer.functions[0];
    const opts = { documentExpressions: negotiateLocalDocumentExpressions({
      ...offer, protocols: [LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL], functions: [{
        name: fn.name, version: fn.version, parameter: fn.parameters[0], dependencies: [fn.parameters[1]],
        body: fn.body, result: 'number',
      }],
    }) };
    const source = controls + '{{ discount(price) }}';
    const analysis = analyzeLocalSource(source, opts);
    expect(analysis.functions![0]).toMatchObject({ dependencies: ['rate'], signature: 'discount(price: number): number' });
    expect(analysis.bindings.find(b => b.name === 'rate')!.references).toEqual([]);
    const attr = '<computed name="total" value="{{ dis';
    expect(completeLocalSource(attr, attr.length, opts).filter(item => item.kind === 'function')).toEqual([]);
    expect(() => renameLocalBinding(source, 'rate', 'newRate', opts)).toThrow();
  });

  it('offers exact quick fixes and leaves ambiguous diagnostics untouched', () => {
    for (const [args, fixed, kind] of [
      ['price', 'price, rate', 'insert-argument'], ['price, rate, 5', 'price, rate', 'remove-argument'],
      ['price, "0"', 'price, 0', 'unquote-number'], ['price, &quot;2&quot;', 'price, 2', 'unquote-number'],
    ]) {
      const source = controls + '<computed name="cost" value="{{ discount(' + args + ') }}">';
      const { fix, text } = applyFix(source);
      expect(fix.kind).toBe(kind);
      expect(text).toBe(source.replace(args + ')', fixed + ')'));
    }
    const typo = '<number bind="amount" lable="Cost">';
    expect(applyFix(typo, {}).text).toBe(typo.replace('lable', 'label'));
    for (const text of ['{{ discount(10) }}', '{{ discount() }}', '{{ discount(20, "ten") }}',
      '<input bind="rate" label="Not numeric">\n\n{{ discount(10) }}',
      '<number bind="amount" label="X" lable="Cost">']) {
      const analysis = analyzeLocalSource(text, options);
      expect(analysis.diagnostics.length).toBeGreaterThan(0);
      expect(localQuickFixForDiagnostic(text, analysis, analysis.diagnostics[0])).toBeUndefined();
    }
  });
});
