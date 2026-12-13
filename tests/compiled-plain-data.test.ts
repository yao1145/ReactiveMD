import { describe, expect, it } from 'vitest';
import { compileLocal, createLocalRuntime } from '../src/local';
import { compileLocalDocument } from '../src/local/compilation/compiler';
import { createCompilerV2SharedSession } from '../src/compiler/frontends/javascript/compiler';
import { createCompilerV2CompileSession } from '../src/compiler/frontends/javascript/compile-session';
import { createLocalCompileSession } from '../src/compiler/frontends/javascript/compile-session';
import { plainCompiledData } from '../src/compiler/core/publication/compiled-data';
import { getLocalComponentDefinition } from '../src/assemblies/default-registry';

function expectPlainData(value: unknown, path = 'result', seen = new Set<object>()): void {
  expect(typeof value, path).not.toBe('function');
  expect(typeof value, path).not.toBe('symbol');
  if (!value || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  expect(Object.getPrototypeOf(value), path).toBe(Array.isArray(value) ? Array.prototype : Object.prototype);
  for (const [key, child] of Object.entries(value)) expectPlainData(child, `${path}.${key}`, seen);
}

const source = `<slider bind="n" label="Number" initial="2" min="0" max="10">
<coordinate bind-x="px" bind-y="py" label="Point" initial-x="1" initial-y="2">
<const name="offset" value="{{ 1 }}">
<computed name="total" value="{{ n + offset }}">

<div data-note="test">Total: {{ total }}</div>

<table label="Values">
| Name | Value |
| --- | --- |
| First | {{ n }} |
</table>`;

describe('public compiled data for React Server Components', () => {
  it('reuses only certified frozen dependency indexes and isolates mutable transport copies', () => {
    const result = compileLocal(source);
    if (!result.ok) throw Error('expected successful compilation');
    const dependencies = result.document.dependencies!;
    expect(Object.isFrozen(dependencies)).toBe(true);
    expect(Object.getPrototypeOf(dependencies)).toBe(Object.prototype);
    expect(plainCompiledData(result).document.dependencies).toBe(dependencies);
    const mutable = plainCompiledData(result, false).document.dependencies!;
    expect(mutable).toStrictEqual(dependencies);
    expect(mutable).not.toBe(dependencies);
    for (const [key, array] of Object.entries(dependencies)) {
      if (!array) continue;
      expect(Object.isFrozen(array)).toBe(true);
      expect(mutable[key]).not.toBe(array);
      expect(Object.isFrozen(mutable[key])).toBe(false);
    }
    const untrusted = Object.freeze({ dependencies: ['a'] });
    expect(plainCompiledData(untrusted).dependencies).not.toBe(untrusted.dependencies);
  });

  it.each([
    '# A heading\n\nA **static** paragraph.',
    '<slider bind="gain" label="Amount" initial="1" min="0" max="10">\n\nValue {{ gain }}',
  ])('publishes immutable dependency indexes on the one-shot path: %s', source => {
    const direct = compileLocal(source, undefined, { backend: 'v3' });
    if (!direct.ok) throw Error('expected successful compilation');
    const index = direct.document.dependencies!;
    expect(Object.isFrozen(index)).toBe(true);
    expect(Object.getPrototypeOf(index)).toBe(Object.prototype);
    for (const reads of Object.values(index)) if (reads) expect(Object.isFrozen(reads)).toBe(true);
    expect(plainCompiledData(direct).document.dependencies).toBe(index);
    const copy = plainCompiledData(direct, false);
    expect(copy.document.dependencies).not.toBe(index);
    expect(copy).toStrictEqual(direct);
    expect(compileLocal(source)).toStrictEqual(direct);
  });

  it('reuses immutable component manifests and copies them for mutable transport snapshots', () => {
    const definition = getLocalComponentDefinition('chart')!;
    const output = plainCompiledData({ definition });
    expectPlainData(output);
    expect(output.definition).toBe(definition);
    expect(Object.isFrozen(output.definition.props)).toBe(true);
    const mutable = plainCompiledData(output, false);
    expect(mutable.definition).not.toBe(definition);
    expect(Object.isFrozen(mutable.definition.props)).toBe(false);
  });

  it('returns only ordinary records and arrays at every depth', () => {
    const result = compileLocal(source);
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expectPlainData(result);
    if (!result.ok) return;
    expect(Object.isFrozen(result.document.dependencies)).toBe(true);
    for (const value of Object.values(result.document.dependencies!)) if (value) expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(result.document.tableShapes)).toBe(true);
    const runtime = createLocalRuntime(result.document);
    try {
      expect(runtime.evaluate('total')).toBe(3);
      runtime.setParameter('n', 4);
      expect(runtime.evaluate('total')).toBe(5);
    } finally { runtime.dispose(); }
    expectPlainData(result);
    const restored = JSON.parse(JSON.stringify(result.document));
    const restoredRuntime = createLocalRuntime(restored);
    try { expect(restoredRuntime.evaluate('total')).toBe(3); } finally { restoredRuntime.dispose(); }
  });

  it('publishes fresh checkpoint nodes without leaking mutable copies or shared kernel rules', () => {
    const text = [
      '<panel title="Measurements">',
      '',
      '<range-slider bind-start="low" bind-end="high" label="Range">',
      '<date bind="day" label="Date">',
      '',
      '<table label="Values">',
      '| Name | Value |',
      '| --- | --- |',
      '| Range start | {{ low }} |',
      '</table>',
      '',
      '</panel>',
    ].join('\n');
    const options = { strict: true };
    const v2 = createCompilerV2CompileSession();
    const other = createCompilerV2CompileSession();
    const reference = createLocalCompileSession();
    try {
      const canonical = reference.compile(text, options, 'final');
      const first = v2.compileShared(text, options, 'final');
      expect(first).toStrictEqual(canonical);
      expectPlainData(first);
      if (!first.ok || !canonical.ok) throw new Error('Expected a successful checkpoint compile');
      expect(Object.isFrozen(first.document.dependencies)).toBe(true);
      expect(Object.keys(first.document.dependencies!)).toEqual(Object.keys(canonical.document.dependencies!));
      expect(first.document.bindingSlots).toBeDefined();
      expect(first.document.tableShapes).toBeDefined();

      const publicResult = v2.compile(text, options, 'final');
      if (!publicResult.ok) throw new Error('Expected a mutable public result');
      publicResult.document.nodes[0].attrs!.title = 'Changed';
      publicResult.document.nodes[0].children!.pop();
      expect(v2.compileShared(text, options, 'final')).toStrictEqual(canonical);

      const date = first.document.nodes[0].children!.find(node => node.name === 'date')!;
      const rules = first.document.kernel!.valueRules[date.id];
      const dateRule = rules.find(rule => rule.kind === 'date');
      expect(dateRule).toBeDefined();
      if (dateRule?.kind === 'date') dateRule.min = 'changed';
      expect(other.compileShared(text, options, 'final')).toStrictEqual(canonical);
    } finally {
      v2.dispose();
      other.dispose();
      reference.dispose();
    }
  });

  it.each([
    ['~~~reactive-md\nold state config\n~~~', 'local.legacy'],
    ['<else>\n\nOtherwise.\n\n</else>', 'local.else'],
    [String.raw`Unrenderable $x\tag{A}$.`, 'local.math.display'],
  ])('retains the original diagnostic on an indexed checkpoint: %s', (suffix, code) => {
    const text = '<slider bind="n" label="Number">\n\n' + suffix;
    const result = createCompilerV2SharedSession(text).compile();
    expect(result.work.scope).toBeUndefined();
    expect(result.result).toStrictEqual(compileLocal(text));
    expect(result.result.diagnostics.map(item => item.code)).toContain(code);
  });

  it('forwards compileLocalDocument to compileLocal with the same result', () => {
    expect(compileLocalDocument(source)).toEqual(compileLocal(source));
    expect(compileLocalDocument(source, { markdownBreaks: true }))
      .toEqual(compileLocal(source, { markdownBreaks: true }));
  });

  it('keeps repeated default compiles independent of changes made by a caller', () => {
    const first = compileLocal(source);
    if (!first.ok) throw new Error(JSON.stringify(first.diagnostics));
    first.document.initialState.n = 99;
    first.document.nodes[0].attrs!.label = 'Changed';
    first.document.nodes.pop();
    first.diagnostics.push({ code: 'test', message: 'Changed', severity: 'warning', range: { start: 0, end: 0 }, line: 1, column: 1 });

    const next = compileLocal(source);
    expect(next).toEqual(compileLocal(source, {}));
    if (!next.ok) throw new Error(JSON.stringify(next.diagnostics));
    expect(next.document.initialState.n).toBe(2);
    expect(next.document.nodes[0].attrs?.label).toBe('Number');
    expect(next.diagnostics).toEqual([]);
  });

  it('normalizes native HTML and failed results as well', () => {
    expectPlainData(compileLocal('<p>Native</p>', {enableCss: true}));
    const failed = compileLocal('<slider bind="__proto__" label="Bad">');
    expect(failed.ok).toBe(false);
    expectPlainData(failed);
    expectPlainData(compileLocal('{{ missing }}'));
    expectPlainData(compileLocal('text', {markdownBreaks: 'bad'} as any));
  });

  it('keeps hostile keys as data without mutating Object.prototype', () => {
    const before = Object.getOwnPropertyNames(Object.prototype);
    expectPlainData(compileLocal('<span data-__proto__="x" data-constructor="y">Text</span>'));
    expect(Object.getOwnPropertyNames(Object.prototype)).toEqual(before);
  });

  it('preserves own special keys, undefined and shared frozen data without JSON coercion', () => {
    const record = Object.create(null);
    record.__proto__ = {sourceValue: true};
    record.constructor = 'source';
    record.optional = undefined;
    const output = plainCompiledData({first: record, second: record, frozen: Object.freeze([record])});
    expectPlainData(output);
    expect(Object.hasOwn(output.first, '__proto__')).toBe(true);
    expect(output.first.__proto__).toEqual({sourceValue: true});
    expect(output.first.constructor).toBe('source');
    expect(Object.hasOwn(output.first, 'optional')).toBe(true);
    expect(output.first.optional).toBeUndefined();
    expect(output.first).toBe(output.second);
    expect(output.first).toBe(output.frozen[0]);
    expect(Object.isFrozen(output.frozen)).toBe(true);
    expect(Object.getPrototypeOf(record)).toBeNull();
    expect(({} as any).sourceValue).toBeUndefined();
  });
});
