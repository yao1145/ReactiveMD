import { describe, expect, it } from 'vitest';
import {
  LocalExpressionError,
  MAX_TRANSFORM_DEPTH,
  MAX_TRANSFORM_ITERATIONS,
  MAX_TRANSFORM_STAGE_WORK,
  MAX_TRANSFORM_WORK,
  RESERVED_NAMES,
  compileExpression,
  createTransformStage,
  shareTransformStageKey,
  transformStageFor,
  transformStageKeyOf,
} from '../src/local/evaluation/expression/compile';
import type { LocalValue, LocalValueKind } from '../src/local';

function failure(run: () => unknown): LocalExpressionError {
  try {
    run();
  } catch (error) {
    if (error instanceof LocalExpressionError) return error;
    throw error;
  }
  throw new Error('Expected a LocalExpressionError.');
}

function evaluate(source: string, env: Record<string, LocalValue> = {}): LocalValue {
  return compileExpression(source).evaluate(env);
}

function infer(source: string, env: Record<string, LocalValueKind> = {}): LocalValueKind {
  return compileExpression(source).inferType(env);
}

describe('transform registration and arity', () => {
  it('registers filter, map and sortBy as callable, non-reserved names', () => {
    for (const name of ['filter', 'map', 'sortBy']) {
      expect(RESERVED_NAMES.has(name)).toBe(false);
    }
  });

  it('enforces the declared arities', () => {
    const invalid = [
      'filter(values)',
      'filter(values, item, 1)',
      'map(values)',
      'sortBy(values)',
      "sortBy(values, item, 'asc', 'x')",
    ];
    for (const source of invalid) {
      expect(failure(() => compileExpression(source)).code).toBe('expression-arity');
    }
  });

  it('keeps bare names readable next to calls of the same name', () => {
    expect(evaluate("filter + '!'", { filter: 'x' })).toBe('x!');
    expect(evaluate('sortBy', { sortBy: 7 })).toBe(7);
    expect(evaluate("map(values, upper(item))", { map: 'shadow', values: ['a'] })).toEqual(['A']);
    expect(compileExpression("filter(values, item == 'a')").dependencies).toEqual(['values']);
  });
});

describe('filter, map and sortBy semantics', () => {
  it('filters in source order over strings and numbers', () => {
    expect(evaluate("filter(values, item != 'b')", { values: ['a', 'b', 'c'] })).toEqual(['a', 'c']);
    expect(evaluate('filter(values, index % 2 == 0)', { values: [1, 2, 3, 4] })).toEqual([1, 3]);
    expect(evaluate('filter(values, item > limit)', { values: [1, 5, 9], limit: 4 })).toEqual([5, 9]);
  });

  it('maps in source order with item and index', () => {
    expect(evaluate('map(values, upper(item))', { values: ['a', 'b'] })).toEqual(['A', 'B']);
    expect(evaluate('map(values, item * 2 + index)', { values: [10, 20] })).toEqual([20, 41]);
  });

  it('sorts ascending and descending by string and number keys', () => {
    expect(evaluate('sortBy(values, item)', { values: ['b', 'c', 'a'] })).toEqual(['a', 'b', 'c']);
    expect(evaluate("sortBy(values, item, 'desc')", { values: ['b', 'c', 'a'] })).toEqual(['c', 'b', 'a']);
    expect(evaluate('sortBy(values, item)', { values: [3, 1, 2] })).toEqual([1, 2, 3]);
    expect(evaluate("sortBy(values, item, 'desc')", { values: [3, 1, 2] })).toEqual([3, 2, 1]);
  });

  it('sorts stably with duplicate keys in both directions', () => {
    expect(evaluate('sortBy(values, slice(item, 1))', { values: ['x1', 'y2', 'z1'] }))
      .toEqual(['x1', 'z1', 'y2']);
    expect(evaluate("sortBy(values, slice(item, 1), 'desc')", { values: ['x1', 'y2', 'z1'] }))
      .toEqual(['y2', 'x1', 'z1']);
    expect(evaluate('sortBy(values, index % 2)', { values: ['a', 'b', 'c', 'd'] }))
      .toEqual(['a', 'c', 'b', 'd']);
    expect(evaluate("sortBy(values, index % 2, 'desc')", { values: ['a', 'b', 'c', 'd'] }))
      .toEqual(['b', 'd', 'a', 'c']);
  });

  it('orders strings by Unicode code point, astral plane included', () => {
    const bmp = '\uE000';
    const astral = '\u{1F600}';
    expect(evaluate('sortBy(values, item)', { values: [astral, bmp] })).toEqual([bmp, astral]);
    expect(evaluate("sortBy(values, item, 'desc')", { values: [bmp, astral] })).toEqual([astral, bmp]);
  });

  it('returns fresh frozen arrays for every transform', () => {
    for (const source of ["filter(values, item == 'a')", 'map(values, item)', 'sortBy(values, item)']) {
      const result = evaluate(source, { values: ['a', 'b'] }) as string[];
      expect(Object.isFrozen(result)).toBe(true);
      expect(result).not.toBe(evaluate(source, { values: ['a', 'b'] }));
    }
  });

  it('returns frozen empty results without evaluating callbacks', () => {
    for (const source of ['filter(empty, item == 1)', 'map(empty, item + null)', 'sortBy(empty, item)']) {
      const result = evaluate(source, { empty: [] }) as number[];
      expect(result).toEqual([]);
      expect(Object.isFrozen(result)).toBe(true);
    }
  });

  it('feeds existing array consumers and other transforms', () => {
    expect(evaluate("join(filter(values, item != 'b'), '-')", { values: ['a', 'b', 'c'] })).toBe('a-c');
    expect(evaluate('sortBy(values, item)[0]', { values: ['b', 'a'] })).toBe('a');
    expect(evaluate('len(map(values, item * 2))', { values: [1, 2] })).toBe(2);
    expect(evaluate('sum(map(values, item * 2))', { values: [1, 2] })).toBe(6);
    expect(evaluate('filter(map(values, item * 2), item > 2)', { values: [1, 2, 3] })).toEqual([4, 6]);
  });
});

describe('transform diagnostics', () => {
  it('reports source, predicate, projection and key errors at the argument', () => {
    const cases = [
      { source: "filter('abc', item == 'a')", code: 'local.transform.source', argument: "'abc'" },
      { source: 'filter(1, item == 1)', code: 'local.transform.source', argument: '1' },
      { source: 'filter(values, index)', code: 'local.transform.predicate', argument: 'index' },
      { source: "map(values, index == 0 ? 1 : 'a')", code: 'local.transform.projection', argument: 'index' },
      { source: 'sortBy(values, len(item) > 0)', code: 'local.transform.key', argument: 'len' },
    ];
    for (const { source, code, argument } of cases) {
      const error = failure(() => evaluate(source, { values: ['a', 'b'] }));
      expect(error.code).toBe(code);
      expect(error.offset).toBe(source.indexOf(argument));
      expect(error.offset).not.toBe(0);
    }
  });

  it('propagates callback errors with their absolute offsets', () => {
    const source = 'map(values, 1 / (item - item))';
    const error = failure(() => evaluate(source, { values: [1] }));
    expect(error.code).toBe('expression-divide-by-zero');
    expect(error.offset).toBe(source.indexOf('1 /'));
  });

  it('requires the literal asc or desc order', () => {
    const invalid = "sortBy(values, item, 'up')";
    const first = failure(() => compileExpression(invalid));
    expect(first.code).toBe('local.transform.order');
    expect(first.offset).toBe(invalid.indexOf("'up'"));

    const nonLiteral = 'sortBy(values, item, order)';
    const second = failure(() => compileExpression(nonLiteral));
    expect(second.code).toBe('local.transform.order');
    expect(second.offset).toBe(nonLiteral.indexOf('order'));
  });
});

describe('iteration scope and dependencies', () => {
  it('shadows outer item and index inside callbacks', () => {
    expect(evaluate('map(values, item)', { item: 'outer', index: 9, values: ['a'] })).toEqual(['a']);
    expect(evaluate('map(values, index)', { index: 9, values: ['a', 'b'] })).toEqual([0, 1]);
  });

  it('reads outer item and index from a nested source argument', () => {
    expect(evaluate("map(values, len(filter(split(item, ''), item == 'x')))", { values: ['ax', 'bx'] }))
      .toEqual([1, 1]);
    expect(evaluate("map(values, len(filter(split(word, ''), index == 0)))", { values: ['a'], word: 'xyz' }))
      .toEqual([1]);
  });

  it('excludes item and index inside callbacks but keeps them outside', () => {
    expect(compileExpression("filter(values, item != 'x' && index >= 0)").dependencies).toEqual(['values']);
    expect(compileExpression('item + filter(values, item == item)').dependencies).toEqual(['item', 'values']);
    expect(compileExpression('index').dependencies).toEqual(['index']);
    expect(compileExpression('filter(values, contains(map(other, item), item))').dependencies)
      .toEqual(['values', 'other']);
    expect(compileExpression('filter(values, contains(item, prefix))').dependencies)
      .toEqual(['values', 'prefix']);
  });
});

describe('transform inference', () => {
  it('preserves source kinds and follows projection kinds', () => {
    expect(infer("filter(values, item != 'x')", { values: 'array' })).toBe('array');
    expect(infer('filter(values, item > 0)', { values: 'number-array' })).toBe('number-array');
    expect(infer('sortBy(values, item)', { values: 'array' })).toBe('array');
    expect(infer('sortBy(values, index)', { values: 'array' })).toBe('array');
    expect(infer('map(values, upper(item))', { values: 'array' })).toBe('array');
    expect(infer('map(values, len(item))', { values: 'array' })).toBe('number-array');
    expect(infer('map(values, item)', { values: 'number-array' })).toBe('number-array');
  });

  it('treats [] as a number array through transforms', () => {
    expect(infer('filter([], item > 0)')).toBe('number-array');
    expect(infer('sortBy([], item)')).toBe('number-array');
    expect(infer('map([], item)')).toBe('number-array');
  });

  it('still checks callbacks on empty literal sources', () => {
    expect(failure(() => infer('filter([], item)')).code).toBe('local.transform.predicate');
    expect(failure(() => infer('map([], item > 0)')).code).toBe('local.transform.projection');
    expect(failure(() => infer('sortBy([], item > 0)')).code).toBe('local.transform.key');
  });

  it('rejects non-array sources during inference', () => {
    expect(failure(() => infer('filter(name, item)', { name: 'string' })).code).toBe('local.transform.source');
    expect(failure(() => infer('sortBy(1, item)')).code).toBe('local.transform.source');
  });
});

describe('transform nesting depth', () => {
  it('allows depth 3 and rejects depth 4', () => {
    expect(MAX_TRANSFORM_DEPTH).toBe(3);
    expect(evaluate('map(map(map(values, item), item), item)', { values: [1] })).toEqual([1]);
    expect(compileExpression('map(filter(values, item), item)').dependencies).toEqual(['values']);

    const deep = 'map(map(map(map(values, item), item), item), item)';
    const error = failure(() => compileExpression(deep));
    expect(error.code).toBe('local.transform.depth');
    expect(error.offset).toBe(deep.lastIndexOf('map('));
  });

  it('counts transforms inside source arguments toward the depth', () => {
    const throughSource = 'map(filter(map(filter(values, item), item), item), item)';
    expect(failure(() => compileExpression(throughSource)).code).toBe('local.transform.depth');
  });
});

describe('transform budgets', () => {
  it('shares one iteration count across nested transforms', () => {
    expect(MAX_TRANSFORM_ITERATIONS).toBe(50_000);
    const error = failure(() => evaluate('map(range(0, 300), sum(map(range(0, 300), item)))'));
    expect(error.code).toBe('local.budget.transform');
  });

  it('stops repeated large-array reads after the work limit', () => {
    expect(MAX_TRANSFORM_WORK).toBe(1_000_000);
    const values = Array.from({ length: 10_000 }, (_, index) => index);
    const error = failure(() => evaluate('filter(values, len(values) > 0)', { values }));
    expect(error.code).toBe('local.budget.transform');
  });

  it('shares the temp-key character budget with string arrays', () => {
    const values = Array.from(
      { length: 1_000 },
      (_, index) => `${String(index).padStart(40, '0')}${'x'.repeat(20)}`,
    );
    // Each element holds 60 characters; doubled keys reach the 100,000 budget.
    const error = failure(() => evaluate('sortBy(values, item + item)', { values }));
    expect(error.code).toBe('local.budget.transform');
  });

  it('runs full-length inputs because each callback has its own step counter', () => {
    const mapped = evaluate('map(range(0, 10000), item * 2)') as number[];
    expect(mapped.length).toBe(10_000);
    expect(mapped[9_999]).toBe(19_998);
  });

  it('overflows a stage that is already exhausted', () => {
    expect(MAX_TRANSFORM_STAGE_WORK).toBe(5_000_000);
    const stage = createTransformStage();
    stage.work = MAX_TRANSFORM_STAGE_WORK;
    const expression = compileExpression('map(values, item)');
    const error = failure(() => expression.evaluate({ values: [1] }, stage));
    expect(error.code).toBe('local.budget.transform');
  });

  it('accumulates stage work across evaluations but not for plain expressions', () => {
    const stage = createTransformStage();
    const expression = compileExpression('map(values, item * 2)');
    expect(expression.evaluate({ values: [1, 2, 3] }, stage)).toEqual([2, 4, 6]);
    const first = stage.work;
    expect(first).toBeGreaterThan(0);
    expect(expression.evaluate({ values: [1, 2, 3] }, stage)).toEqual([2, 4, 6]);
    expect(stage.work).toBe(first * 2);

    const untouched = createTransformStage();
    expect(compileExpression('sum(values)').evaluate({ values: [1, 2, 3] }, untouched)).toBe(6);
    expect(untouched.work).toBe(0);
  });

  it('keeps one stage per runtime key and revision', () => {
    const runtime = {};
    const first = transformStageFor(runtime, 1);
    expect(transformStageFor(runtime, 1)).toBe(first);
    first.work = 42;
    const second = transformStageFor(runtime, 2);
    expect(second).not.toBe(first);
    expect(second.work).toBe(0);
    expect(transformStageFor(runtime, 1)).not.toBe(first);
    expect(transformStageFor(runtime, 1).work).toBe(0);
  });

  it('shares one stage between a runtime and its registered identity', () => {
    const runtime = {};
    const identity = {};
    expect(transformStageKeyOf(runtime)).toBe(runtime);
    shareTransformStageKey(runtime, identity);
    expect(transformStageKeyOf(runtime)).toBe(identity);
    expect(transformStageFor(transformStageKeyOf(runtime), 1))
      .toBe(transformStageFor(identity, 1));
  });
});
