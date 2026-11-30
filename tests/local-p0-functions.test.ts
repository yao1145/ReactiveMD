import { describe, expect, it } from 'vitest';
import {
  LocalExpressionError,
  RESERVED_NAMES,
  compileExpression,
} from '../src/local/evaluation/expression/compile';
import { compileLocal } from '../src/local/compilation/compiler';
import { createLocalRuntime } from '../src/local/runtime/runtime';
import type { LocalValue, LocalValueKind } from '../src/local/types';

function evaluate(source: string, env: Record<string, LocalValue> = {}): LocalValue {
  return compileExpression(source).evaluate(env);
}

function infer(source: string, env: Record<string, LocalValueKind> = {}): LocalValueKind {
  return compileExpression(source).inferType(env);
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

describe('P0 conversion and collection functions', () => {
  it('keeps the new function names callable without reserving them', () => {
    for (const name of ['number', 'string', 'join', 'split', 'range', 'dateAdd', 'formatDate']) {
      expect(RESERVED_NAMES.has(name)).toBe(false);
    }
    for (const name of ['sum', 'formatNumber', 'dateDiff', 'trim']) {
      expect(RESERVED_NAMES.has(name)).toBe(true);
    }
    for (const source of [
      'number()', 'string()', "join()", "split('a')", 'range(1)',
      "dateAdd('2026-01-01')", 'formatDate()', "split('a', ',', ',')",
    ]) {
      expect(failure(() => compileExpression(source)).code).toBe('expression-arity');
    }
  });

  it('parses numbers strictly from decimal text', () => {
    expect(evaluate("number('12.5')")).toBe(12.5);
    expect(evaluate("number(' -1e3 ')")).toBe(-1000);
    expect(evaluate("number('+2')")).toBe(2);
    expect(evaluate("number('.5')")).toBe(0.5);
    expect(evaluate("number('1.')")).toBe(1);
    expect(infer("number('1')")).toBe('number');
    expect(infer('number(n)', { n: 'string' })).toBe('number');
    expect(failure(() => infer('number(n)', { n: 'number' })).code).toBe('expression-type');

    for (const text of ['', '   ', '1,000', '0x10', 'Infinity', 'NaN', '1e999']) {
      expect(failure(() => evaluate(`number('${text}')`)).code).toBe('expression-domain');
    }
    expect(failure(() => evaluate('number(1)')).code).toBe('expression-type');
    expect(failure(() => evaluate('number(null)')).code).toBe('expression-type');
  });

  it('converts scalars to text', () => {
    expect(evaluate("string('x')")).toBe('x');
    expect(evaluate('string(12.5)')).toBe('12.5');
    expect(evaluate('string(true)')).toBe('true');
    expect(evaluate('string(null)')).toBe('');
    expect(infer('string(1)')).toBe('string');
    expect(infer('string(true)')).toBe('string');
    expect(infer('string(null)')).toBe('string');
    expect(failure(() => infer('string(a)', { a: 'array' })).code).toBe('expression-type');
    expect(failure(() => evaluate('string(a)', { a: ['x'] })).code).toBe('expression-type');
  });

  it('joins string and numeric arrays', () => {
    expect(evaluate("join(['a', 'b'], '-')")).toBe('a-b');
    expect(evaluate("join(['a', 'b'])")).toBe('a,b');
    expect(evaluate("join([1, 2, 3], ' / ')")).toBe('1 / 2 / 3');
    expect(evaluate("join([], '-')")).toBe('');
    expect(evaluate("join([1, -0], ',')")).toBe('1,0');
    expect(infer("join(a, '-')", { a: 'array' })).toBe('string');
    expect(infer("join(a, '-')", { a: 'number-array' })).toBe('string');
    expect(failure(() => infer("join(a, '-')", { a: 'string' })).code).toBe('expression-type');
    expect(failure(() => evaluate("join(1, '-')")).code).toBe('expression-type');
    expect(failure(() => evaluate("join(['a'], 1)")).code).toBe('expression-type');

    const values = Array.from({ length: 9999 }, () => '0123456789');
    expect(failure(() => evaluate("join(a, 'x')", { a: values })).code).toBe('expression-budget');
  });

  it('splits by literal separators or code points', () => {
    expect(evaluate("split('a,b,c', ',')")).toEqual(['a', 'b', 'c']);
    expect(evaluate("split('a,', ',')")).toEqual(['a', '']);
    expect(evaluate("split('', ',')")).toEqual(['']);
    expect(evaluate("split('abc', 'x')")).toEqual(['abc']);
    expect(evaluate("split('ab', '')")).toEqual(['a', 'b']);
    expect(evaluate("split('😀a', '')")).toEqual(['😀', 'a']);
    expect(infer("split('a', ',')")).toBe('array');
    expect(infer("split('a', ',')[0]")).toBe('string');
    expect(infer("len(split('a', ','))")).toBe('number');
    expect(failure(() => evaluate("split(1, ',')")).code).toBe('expression-type');
    expect(failure(() => evaluate("split('a', 1)")).code).toBe('expression-type');
    expect(failure(() => evaluate('split(a, ",")', { a: ','.repeat(10_000) })).code).toBe('expression-budget');
  });

  it('generates bounded numeric ranges', () => {
    expect(evaluate('range(1, 4)')).toEqual([1, 2, 3]);
    expect(evaluate('range(0, 1, 0.25)')).toEqual([0, 0.25, 0.5, 0.75]);
    expect(evaluate('range(3, 0, -1)')).toEqual([3, 2, 1]);
    expect(evaluate('range(0, 0)')).toEqual([]);
    expect(evaluate('range(0, 5, -1)')).toEqual([]);
    expect(evaluate('range(-1, 1, 2)')).toEqual([-1]);
    expect(evaluate('range(0, 0.3, 0.1)')).toHaveLength(3);
    const tenths = evaluate('range(0, 1, 0.1)') as number[];
    expect(tenths).toHaveLength(10);
    expect(tenths[0]).toBe(0);
    expect(tenths[9] < 1).toBe(true);
    expect(infer('range(1, 4)')).toBe('number-array');
    expect(evaluate('sum(range(1, 4))')).toBe(6);
    expect(evaluate('len(range(1, 4))')).toBe(3);
    expect(infer('range(1, 4)[0]')).toBe('number');
    expect(failure(() => evaluate("range(0, '1')")).code).toBe('expression-type');
    expect(failure(() => evaluate("range(0, 1, '1')")).code).toBe('expression-type');
    expect(failure(() => evaluate('range(0, 5, 0)')).code).toBe('expression-domain');
    expect(failure(() => evaluate('range(0, 10001)')).code).toBe('expression-budget');
  });

  it('rounds to a requested number of decimals', () => {
    expect(evaluate('round(2.5)')).toBe(3);
    expect(evaluate('round(-2.5)')).toBe(-2);
    expect(evaluate('round(2.5, 0)')).toBe(3);
    expect(evaluate('round(-2.5, 0)')).toBe(-2);
    expect(evaluate('round(1.2345, 2)')).toBe(1.23);
    expect(evaluate('round(-1.2345, 2)')).toBe(-1.23);
    expect(evaluate('round(1234.567, 1)')).toBe(1234.6);
    expect(evaluate('round(1e21, 2)')).toBe(1e21);
    expect(evaluate('round(1e308, 2)')).toBe(1e308);
    expect(infer('round(1.2, 2)')).toBe('number');
    expect(failure(() => evaluate('round(1.2, -1)')).code).toBe('expression-domain');
    expect(failure(() => evaluate('round(1.2, 1.5)')).code).toBe('expression-domain');
    expect(failure(() => evaluate('round(1.2, 21)')).code).toBe('expression-domain');
    expect(failure(() => evaluate("round(1.2, '2')")).code).toBe('expression-type');
    expect(failure(() => compileExpression('round(1, 2, 3)')).code).toBe('expression-arity');
  });

  it('adds calendar days and units', () => {
    expect(evaluate("dateAdd('2026-01-30', 3)")).toBe('2026-02-02');
    expect(evaluate("dateAdd('2026-01-01', -1)")).toBe('2025-12-31');
    expect(evaluate("dateAdd('2024-02-28', 1)")).toBe('2024-02-29');
    expect(evaluate("dateAdd('2026-01-01', 36, 'hours')")).toBe('2026-01-02');
    expect(evaluate("dateAdd('2026-01-01', 12, 'hours')")).toBe('2026-01-01');
    expect(evaluate("dateAdd('2026-01-01', 1.5, 'days')")).toBe('2026-01-02');
    expect(infer("dateAdd('2026-01-01', 1)")).toBe('string');
    expect(failure(() => evaluate("dateAdd('2026-02-30', 1)")).code).toBe('expression-domain');
    expect(failure(() => evaluate("dateAdd('', 1)")).code).toBe('expression-domain');
    expect(failure(() => evaluate("dateAdd('2026-01-01', 1, 'weeks')")).code).toBe('expression-domain');
    expect(failure(() => evaluate("dateAdd('9999-12-31', 1)")).code).toBe('expression-domain');
    expect(failure(() => evaluate("dateAdd('0001-01-01', -1)")).code).toBe('expression-domain');
    expect(failure(() => evaluate("dateAdd('2026-01-01', '1')")).code).toBe('expression-type');
  });

  it('formats calendar dates with explicit locales', () => {
    expect(evaluate("formatDate('2026-02-02')")).toBe('Feb 2, 2026');
    expect(evaluate("formatDate('2026-02-02', 'en-US')")).toBe('Feb 2, 2026');
    expect(evaluate("formatDate('2026-02-02', 'zh-CN')")).toBe('2026年2月2日');
    expect(infer("formatDate('2026-02-02')")).toBe('string');
    expect(failure(() => evaluate("formatDate('2026-02-30')")).code).toBe('expression-domain');
    expect(failure(() => evaluate("formatDate('2026-02-02', 'xx-XX')")).code).toBe('expression-domain');
    expect(failure(() => evaluate('formatDate(2026)')).code).toBe('expression-type');
  });

  it('feeds ranges, joins and converted values into documents', () => {
    const source = [
      '<const name="months" value="{{ range(1, 4) }}">',
      '<computed name="labels" value="{{ join(months, \' / \') }}">',
      '<data-table label="Months" rows="{{ months }}" key="{{ item }}">',
      '<column label="Month" value="{{ item }}">',
      '</data-table>',
      '',
      'Labels: {{ labels }}',
      'Next: {{ dateAdd(\'2026-01-30\', 3) }}',
      'Parsed: {{ number(\'12.5\') * 2 }}',
      'Parts: {{ len(split(\'a,b,c\', \',\')) }}',
      'Rounded: {{ round(number(\'12.346\'), 2) }}',
    ].join('\n');
    const result = compileLocal(source);
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    if (!result.ok) return;
    const runtime = createLocalRuntime(result.document);
    try {
      expect(runtime.text('{{ labels }}')).toBe('1 / 2 / 3');
      expect(runtime.text("{{ dateAdd('2026-01-30', 3) }}")).toBe('2026-02-02');
      expect(runtime.text("{{ number('12.5') * 2 }}")).toBe('25');
      expect(runtime.text("{{ len(split('a,b,c', ',')) }}")).toBe('3');
      expect(runtime.text("{{ round(number('12.346'), 2) }}")).toBe('12.35');
      expect(runtime.text('{{ sum(months) }}')).toBe('6');
    } finally {
      runtime.dispose();
    }
  });
});
