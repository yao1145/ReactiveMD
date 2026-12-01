import { describe, expect, it } from 'vitest';
import { LocalExpressionError, compileExpression } from '../src/local/evaluation/expression/compile';
import type { LocalValue } from '../src/local/types';

function evaluate(source: string): LocalValue {
  return compileExpression(source).evaluate({});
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

function isStrictlyIncreasing(values: readonly number[]): boolean {
  for (let index = 1; index < values.length; index += 1) {
    if (!(values[index] > values[index - 1])) return false;
  }
  return true;
}

describe('range iterative construction', () => {
  it('returns exactly 10000 values when the division estimate rounds up', () => {
    const values = evaluate('range(0, 8.9, 0.00089)') as number[];
    expect(values).toHaveLength(10_000);
    expect(values[0]).toBe(0);
    expect(values[9999]).toBe(0.00089 * 9999);
    expect(values[9999] < 8.9).toBe(true);
    expect(isStrictlyIncreasing(values)).toBe(true);
  });

  it('accepts exactly the item limit and rejects the 10,001st value', () => {
    const exact = evaluate('range(0, 10000)') as number[];
    expect(exact).toHaveLength(10_000);
    expect(exact[9_999]).toBe(9_999);
    expect(failure(() => evaluate('range(0, 10001)')).code).toBe('expression-budget');

    // 0.00089 * 10000 is exactly 8.9, so the next candidate needs a 10,001st slot.
    const error = failure(() => evaluate('range(0, 8.90089, 0.00089)'));
    expect(error.code).toBe('expression-budget');
  });

  it('compares represented values at the exclusive endpoint', () => {
    // Three steps of 0.3 represent as 0.8999999999999999, which is below the
    // represented end (0.9), so it remains a distinct in-range value.
    const values = evaluate('range(0, 0.9, 0.3)') as number[];
    expect(values).toHaveLength(4);
    expect(values[2]).toBe(0.6);
    expect(values[3]).toBe(0.8999999999999999);
    expect(values[3] < 0.9).toBe(true);

    // A near-span step must not lose a representable value below the end.
    expect(evaluate('range(0, 1, 0.9999999999999999)')).toEqual([0, 0.9999999999999999]);
    expect(evaluate('range(0, 1, 0.9999999999999998)')).toHaveLength(2);
  });

  it('keeps the documented fractional boundaries', () => {
    expect(evaluate('range(0, 0.3, 0.1)')).toHaveLength(3);
    expect(evaluate('range(0, 1, 0.1)')).toHaveLength(10);
    expect(evaluate('range(3, 0, -1)')).toEqual([3, 2, 1]);
    expect(evaluate('range(0, 5, -1)')).toEqual([]);
    expect(evaluate('range(-1, 1, 2)')).toEqual([-1]);
  });

  it('emits distinct representable values above 2^53', () => {
    // End-exclusive: 10000000000000004 is the endpoint and is not emitted.
    const two = evaluate('range(1e16, 10000000000000004, 2)') as number[];
    expect(two).toHaveLength(2);
    expect(new Set(two).size).toBe(2);
    expect(two).toEqual([1e16, 1e16 + 2]);

    // With the next representable endpoint, all three stepped values appear.
    const three = evaluate('range(1e16, 10000000000000006, 2)') as number[];
    expect(three).toHaveLength(3);
    expect(new Set(three).size).toBe(3);
    expect(three).toEqual([1e16, 1e16 + 2, 1e16 + 4]);

    const negative = evaluate('range(-1e16, -10000000000000006, -2)') as number[];
    expect(negative).toHaveLength(3);
    expect(new Set(negative).size).toBe(3);
    expect(negative).toEqual([-1e16, -1e16 - 2, -1e16 - 4]);

    // A step larger than the span must still return the in-range start value.
    expect(evaluate('range(1e16, 10000000000000002, 100)')).toEqual([1e16]);
  });

  it('rejects a step that cannot advance as a domain error', () => {
    const positive = failure(() => evaluate('range(1e16, 10000000000000004, 1)'));
    expect(positive.code).toBe('expression-domain');
    expect(positive.message).toMatch(/advance/i);

    const negative = failure(() => evaluate('range(-1e16, -10000000000000004, -1)'));
    expect(negative.code).toBe('expression-domain');
    expect(negative.message).toMatch(/advance/i);
  });

  it('rejects a non-finite generated value as a number error', () => {
    const error = failure(() => evaluate('range(1.7e308, 1.79e308, 1e308)'));
    expect(error.code).toBe('expression-number');
  });
});

describe('dateAdd sub-millisecond amounts', () => {
  it('keeps negative fractions in the containing millisecond', () => {
    expect(evaluate("dateAdd('1970-01-01', -0.5, 'milliseconds')")).toBe('1969-12-31');
    expect(evaluate("dateAdd('2026-01-01', -0.5, 'milliseconds')")).toBe('2025-12-31');
  });

  it('keeps positive fractions on the starting day', () => {
    expect(evaluate("dateAdd('1970-01-01', 0.5, 'milliseconds')")).toBe('1970-01-01');
    expect(evaluate("dateAdd('2026-01-01', 0.5, 'milliseconds')")).toBe('2026-01-01');
  });

  it('keeps ordinary negative fractional day and hour offsets', () => {
    expect(evaluate("dateAdd('2026-01-01', -0.5, 'days')")).toBe('2025-12-31');
    expect(evaluate("dateAdd('2026-01-01', -1.5, 'days')")).toBe('2025-12-30');
    expect(evaluate("dateAdd('2026-01-01', -0.75, 'hours')")).toBe('2025-12-31');
    expect(evaluate("dateAdd('2026-01-02', -36.5, 'hours')")).toBe('2025-12-31');
  });

  it('rejects a sub-millisecond result outside the calendar range', () => {
    expect(failure(() => evaluate("dateAdd('0001-01-01', -0.5, 'milliseconds')")).code)
      .toBe('expression-domain');
  });

  it('preserves the day boundary for offsets smaller than the epoch timestamp precision', () => {
    expect(evaluate("dateAdd('2026-01-01', -0.00001, 'milliseconds')")).toBe('2025-12-31');
    expect(evaluate("dateAdd('2026-01-01', 86399999.99999, 'milliseconds')")).toBe('2026-01-01');
    expect(evaluate("dateAdd('2026-01-01', -5e-324, 'milliseconds')")).toBe('2025-12-31');
    expect(failure(() => evaluate("dateAdd('0001-01-01', -0.001, 'milliseconds')")).code)
      .toBe('expression-domain');
  });
});
