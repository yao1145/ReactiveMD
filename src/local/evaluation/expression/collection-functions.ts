import { LocalFunctionError } from './formatting';
import { MAX_LOCAL_ARRAY_LENGTH } from '../../../contracts/limits';

/**
 * Deterministic aggregates and numeric ranges for the local expression
 * language. Inputs are already validated as finite numbers by the evaluator;
 * these helpers only guard the computed result. Empty-array semantics live
 * here so `sum([])` is `0` while the other aggregates return `null`.
 */

function nonFinite(): never {
  throw new LocalFunctionError('expression-number', 'The result is not a finite number.');
}

function requireFiniteMember(value: number): number {
  if (!Number.isFinite(value)) {
    throw new LocalFunctionError('expression-value', 'Numeric array members must be finite numbers.');
  }
  return value;
}

export function sumNumberArray(values: readonly number[]): number {
  let total = 0;
  for (const value of values) total += requireFiniteMember(value);
  if (!Number.isFinite(total)) nonFinite();
  return total;
}

export function averageNumberArray(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const total = sumNumberArray(values);
  const average = total / values.length;
  if (!Number.isFinite(average)) nonFinite();
  return average;
}

export function minNumberArray(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let result = requireFiniteMember(values[0]);
  for (let index = 1; index < values.length; index += 1) {
    const value = requireFiniteMember(values[index]);
    if (value < result) result = value;
  }
  return result;
}

export function maxNumberArray(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let result = requireFiniteMember(values[0]);
  for (let index = 1; index < values.length; index += 1) {
    const value = requireFiniteMember(values[index]);
    if (value > result) result = value;
  }
  return result;
}

/**
 * Start-inclusive, end-exclusive numeric range. A positive step walks upward
 * and a negative step walks downward. Candidates are built as
 * `start + index * step` and walked while the represented value is strictly
 * before `end`; counting by division is not reliable because it overestimates
 * when the quotient rounds up (for example `(8.9 - 0) / 0.00089`). The
 * comparison uses the represented values, so a distinct value one ULP below
 * the endpoint is still returned. A step too small to change the current
 * value is a domain error rather than a run of duplicates, and the item limit
 * is enforced on the 10,001st value while exactly MAX_LOCAL_ARRAY_LENGTH
 * values are accepted.
 */
export function rangeNumbers(start: number, end: number, step: number): number[] {
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(step)) {
    throw new LocalFunctionError('expression-value', 'range bounds and step must be finite numbers.');
  }
  if (step === 0) {
    throw new LocalFunctionError('expression-domain', 'range step must not be zero.');
  }
  const forward = step > 0;
  const span = forward ? end - start : start - end;
  if (!(span > 0)) return [];

  const values: number[] = [];
  for (let index = 0; ; index += 1) {
    const value = start + index * step;
    if (!Number.isFinite(value)) {
      throw new LocalFunctionError('expression-number', 'The range value is not a finite number.');
    }
    const remaining = forward ? end - value : value - end;
    if (!(remaining > 0)) break;
    if (values.length > 0) {
      const previous = values[values.length - 1];
      if (forward ? !(value > previous) : !(value < previous)) {
        throw new LocalFunctionError(
          'expression-domain',
          'range step is too small to advance at this magnitude.',
        );
      }
    }
    if (values.length >= MAX_LOCAL_ARRAY_LENGTH) {
      throw new LocalFunctionError(
        'expression-budget',
        `range result would exceed the ${MAX_LOCAL_ARRAY_LENGTH}-item limit.`,
      );
    }
    values.push(value);
  }
  return values;
}
