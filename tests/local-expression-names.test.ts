import { describe, expect, it } from 'vitest';
import {
  LocalExpressionError,
  RESERVED_NAMES,
  compileExpression,
} from '../src/local/evaluation/expression/compile';
import { compileLocal } from '../src/local/compilation/compiler';
import { createLocalRuntime } from '../src/local/runtime/runtime';
import type { LocalDocument, LocalNode, LocalValue, LocalValueKind } from '../src/local/types';

const NEW_FUNCTION_NAMES = [
  'number', 'string', 'range', 'join', 'split', 'dateAdd', 'formatDate', 'filter', 'map', 'sortBy',
] as const;

function evaluate(source: string, env: Record<string, LocalValue> = {}): LocalValue {
  return compileExpression(source).evaluate(env);
}

function failure(run: () => unknown): LocalExpressionError {
  try {
    run();
  } catch (error) {
    if (error instanceof LocalExpressionError) return error;
    throw error;
  }
  throw new Error('Expected a LocalExpressionError.');
}

function compile(source: string): LocalDocument {
  const result = compileLocal(source);
  if (!result.ok) {
    throw new Error(result.diagnostics.map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`).join('\n'));
  }
  return result.document;
}

function compileClean(source: string): LocalDocument {
  const result = compileLocal(source);
  expect(result.diagnostics).toEqual([]);
  if (!result.ok) throw new Error('Document did not compile.');
  return result.document;
}

function codes(source: string): string[] {
  return compileLocal(source).diagnostics.map((diagnostic) => diagnostic.code);
}

function all(nodes: LocalNode[]): LocalNode[] {
  return nodes.flatMap((node) => [node, ...all(node.children ?? [])]);
}

function find(document: LocalDocument, name: string): LocalNode {
  const match = all(document.nodes).find((node) => node.type === 'component' && node.name === name);
  if (!match) throw new Error(`Missing <${name}>`);
  return match;
}

interface CoexistenceCase {
  name: (typeof NEW_FUNCTION_NAMES)[number];
  source: string;
  values: Record<string, LocalValue>;
  kinds: Record<string, LocalValueKind>;
  result: LocalValue;
  resultKind: LocalValueKind;
}

const COEXISTENCE: CoexistenceCase[] = [
  {
    name: 'number',
    source: "number + number('2')",
    values: { number: 1 },
    kinds: { number: 'number' },
    result: 3,
    resultKind: 'number',
  },
  {
    name: 'string',
    source: 'string + string(3)',
    values: { string: 'a' },
    kinds: { string: 'string' },
    result: 'a3',
    resultKind: 'string',
  },
  {
    name: 'range',
    source: 'range[0] + range(1, 3)[0]',
    values: { range: [4, 5] },
    kinds: { range: 'number-array' },
    result: 5,
    resultKind: 'number',
  },
  {
    name: 'join',
    source: "join + join(a, '-')",
    values: { join: 'p', a: ['q', 'r'] },
    kinds: { join: 'string', a: 'array' },
    result: 'pq-r',
    resultKind: 'string',
  },
  {
    name: 'split',
    source: "split + split('a,b', ',')[0]",
    values: { split: 'p' },
    kinds: { split: 'string' },
    result: 'pa',
    resultKind: 'string',
  },
  {
    name: 'dateAdd',
    source: "dateAdd + dateAdd('2026-01-01', 1)",
    values: { dateAdd: 'due:' },
    kinds: { dateAdd: 'string' },
    result: 'due:2026-01-02',
    resultKind: 'string',
  },
  {
    name: 'formatDate',
    source: "formatDate + formatDate('2026-02-02')",
    values: { formatDate: 'on ' },
    kinds: { formatDate: 'string' },
    result: 'on Feb 2, 2026',
    resultKind: 'string',
  },
  {
    name: 'filter',
    source: 'filter + filter(values, item == 2)[0]',
    values: { filter: 10, values: [1, 2, 3] },
    kinds: { filter: 'number', values: 'number-array' },
    result: 12,
    resultKind: 'number',
  },
  {
    name: 'map',
    source: 'map + map(values, item * 2)[0]',
    values: { map: 1, values: [1, 2] },
    kinds: { map: 'number', values: 'number-array' },
    result: 3,
    resultKind: 'number',
  },
  {
    name: 'sortBy',
    source: "sortBy + sortBy(values, item, 'desc')[1]",
    values: { sortBy: 5, values: [1, 3, 2] },
    kinds: { sortBy: 'number', values: 'number-array' },
    result: 7,
    resultKind: 'number',
  },
];

describe('expression names shared by variables and functions', () => {
  it('reads a bare new function name as a variable beside a call', () => {
    for (const name of NEW_FUNCTION_NAMES) {
      expect(RESERVED_NAMES.has(name)).toBe(false);
    }
    for (const sample of COEXISTENCE) {
      const compiled = compileExpression(sample.source);
      expect(compiled.dependencies).toContain(sample.name);
      expect(compiled.evaluate(sample.values)).toEqual(sample.result);
      expect(compiled.inferType(sample.kinds)).toBe(sample.resultKind);
    }
  });

  it('does not record the function name as a dependency of a call', () => {
    expect(compileExpression("number('2')").dependencies).toEqual([]);
    expect(compileExpression("len(split('a,b', ','))").dependencies).toEqual([]);
    expect(evaluate("len(split('a,b', ','))")).toBe(2);
    expect(compileExpression('filter(values, item > 0)').dependencies).toEqual(['values']);
    expect(compileExpression('map(values, item + offset)').dependencies).toEqual(['values', 'offset']);
    expect(compileExpression("sortBy(values, len(item), 'desc')").dependencies).toEqual(['values']);
  });

  it('reports a missing variable rather than a syntax error for a bare new name', () => {
    expect(failure(() => evaluate('number')).code).toBe('expression-unknown-name');
    expect(failure(() => evaluate('range[0]')).code).toBe('expression-unknown-name');
  });

  it('compiles controls bound to new function names and renders both uses', () => {
    const document = compileClean(
      [
        '<number bind="number" label="N" initial="2">',
        '<number bind="dateAdd" label="D" initial="3">',
        '',
        'Sum: {{ number + dateAdd }}',
        "Parsed: {{ number + number('2') }}",
        'Bare: {{ dateAdd }}',
        "Shifted: {{ dateAdd('2026-01-01', 1) }}",
      ].join('\n'),
    );
    expect(Object.keys(document.bindings).sort()).toEqual(['dateAdd', 'number']);
    expect(document.initialState).toEqual({ dateAdd: 3, number: 2 });

    const runtime = createLocalRuntime(document);
    try {
      expect(runtime.text('Sum: {{ number + dateAdd }}')).toBe('Sum: 5');
      expect(runtime.text("Parsed: {{ number + number('2') }}")).toBe('Parsed: 4');
      expect(runtime.text('Bare: {{ dateAdd }}')).toBe('Bare: 3');
      expect(runtime.text("Shifted: {{ dateAdd('2026-01-01', 1) }}")).toBe('Shifted: 2026-01-02');
    } finally {
      runtime.dispose();
    }
  });

  it('compiles a declaration named range beside bare and called uses', () => {
    const document = compileClean(
      [
        '<const name="range" value="{{ 2 }}">',
        '<computed name="values" value="{{ range(1, 3) }}">',
        '',
        'Base: {{ range }}',
        'Count: {{ len(range(1, 3)) }}',
        'Sum: {{ sum(values) }}',
      ].join('\n'),
    );

    const runtime = createLocalRuntime(document);
    try {
      expect(runtime.text('Base: {{ range }}')).toBe('Base: 2');
      expect(runtime.text('Count: {{ len(range(1, 3)) }}')).toBe('Count: 2');
      expect(runtime.evaluate('values')).toEqual([1, 2]);
      expect(runtime.text('Sum: {{ sum(values) }}')).toBe('Sum: 3');
    } finally {
      runtime.dispose();
    }
  });

  it('keeps a bound number named number usable in arithmetic and calls', () => {
    const document = compileClean(
      [
        '<number bind="number" label="Number" initial="2">',
        '',
        'Triple: {{ number * 3 }}',
        "Mixed: {{ number + number('2') }}",
      ].join('\n'),
    );

    const runtime = createLocalRuntime(document);
    try {
      expect(runtime.text('Triple: {{ number * 3 }}')).toBe('Triple: 6');
      expect(runtime.text("Mixed: {{ number + number('2') }}")).toBe('Mixed: 4');
      expect(runtime.set(find(document, 'number'), 5)).toEqual([]);
      expect(runtime.text('Triple: {{ number * 3 }}')).toBe('Triple: 15');
      expect(runtime.text("Mixed: {{ number + number('2') }}")).toBe('Mixed: 7');
    } finally {
      runtime.dispose();
    }
  });

  it('keeps the older function names reserved and call-only', () => {
    expect(codes('<number bind="sum" label="S" initial="1">')).toContain('local.binding.reserved');
    expect(codes('<const name="sum" value="{{ 1 }}">')).toContain('local.computation.reserved');

    const bare = compileLocal('{{ sum }}');
    expect(bare.diagnostics.map((diagnostic) => diagnostic.code)).toContain('local.expression.expression-syntax');
    expect(bare.diagnostics.some((diagnostic) => diagnostic.message.includes('must be called with parentheses'))).toBe(true);

    const document = compile('{{ sum([1, 2]) }}');
    const runtime = createLocalRuntime(document);
    try {
      expect(runtime.text('{{ sum([1, 2]) }}')).toBe('3');
    } finally {
      runtime.dispose();
    }
  });
});
