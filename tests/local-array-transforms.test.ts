import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { checkLocalUpgrade, compileLocal, createLocalRuntime, LocalExpressionError } from '../src/local';
import {
  compileExpression,
  createTransformStage,
  expressionValue,
  interpolate,
} from '../src/local/evaluation/expression/compile';
import { buildDataTableModel } from '../src/components/table/data-table-model';
import { LocalDocumentView } from '../src/react/rendering/document/LocalDocumentView';
import { renderLocalStaticDocument } from '../src/react/server';
import type { LocalDocument, LocalValue, LocalValueKind } from '../src/local/types';

/* --------------------------------------------------------------- helpers */

function compile(source: string): LocalDocument {
  const result = compileLocal(source);
  if (!result.ok) {
    throw new Error(result.diagnostics.map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`).join('\n'));
  }
  return result.document;
}

function codes(source: string): string[] {
  return compileLocal(source).diagnostics.map((diagnostic) => diagnostic.code);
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

function evaluate(source: string, env: Record<string, LocalValue> = {}): LocalValue {
  return compileExpression(source).evaluate(env);
}

function kind(source: string, env: Record<string, LocalValueKind> = {}): LocalValueKind {
  return compileExpression(source).inferType(env);
}

function typeFailure(source: string, env: Record<string, LocalValueKind> = {}): LocalExpressionError {
  return failure(() => compileExpression(source).inferType(env));
}

function render(document: LocalDocument, runtime: ReturnType<typeof createLocalRuntime>): string {
  return renderToStaticMarkup(
    createElement(LocalDocumentView, { document, runtime, mode: 'interactive' }),
  );
}

/* -------------------------------------------------------------- pipelines */

const PIPELINE = [
  '<const name="routes" value="{{ [\'ridge\', \'town\', \'forest\'] }}">',
  '<const name="distances" value="{{ [35.5, 48, 26] }}">',
  '<computed name="open" value="{{ filter(routes, item != \'forest\') }}">',
  '<computed name="ranked" value="{{ sortBy(map(distances, round(item * 1.2, 1)), item, \'desc\') }}">',
  '<select bind="route" label="Route" options="{{ open }}"></select>',
  '<data-table label="Ranked distances" rows="{{ ranked }}" key="{{ item }}">',
  '<column label="Distance" value="{{ item }}">',
  '<column label="Position" value="{{ index + 1 }}">',
  '<column label="Count" value="{{ len(ranked) }}">',
  '</data-table>',
].join('\n');

describe('array transform pipelines', () => {
  it('feeds filtered options and a sorted table from declarations', () => {
    const document = compile(PIPELINE);
    expect(document.computations?.open.type).toBe('array');
    expect(document.computations?.ranked.type).toBe('number-array');

    const runtime = createLocalRuntime(document);
    try {
      expect(runtime.evaluate('open')).toEqual(['ridge', 'town']);
      expect(runtime.evaluate('ranked')).toEqual([57.6, 42.6, 31.2]);

      const html = render(document, runtime);
      expect(html).toContain('Route');
      expect(html).toContain('ridge');
      expect(html).not.toContain('forest');
      expect(html).toContain('Ranked distances');
      expect(html).toContain('<td data-align="center" class="is-numeric">57.6</td>');
      expect(html).toContain('<td data-align="center" class="is-numeric">42.6</td>');
      expect(html).toContain('<td data-align="center" class="is-numeric">31.2</td>');
      expect(html).toContain('<td data-align="center" class="is-numeric">1</td>');
      expect(html).toContain('<td data-align="center" class="is-numeric">3</td>');
      expect(html).not.toContain('local-data-table-error');
      expect(html).not.toContain('local-data-table-cell-error');
      expect(html).not.toContain('No options');
    } finally {
      runtime.dispose();
    }
  });

  it('renders an empty string-array transform result as the option empty state', () => {
    const document = compile([
      '<const name="names" value="{{ [\'a\', \'b\'] }}">',
      '<const name="none" value="{{ filter(names, item == \'zzz\') }}">',
      '<select bind="pick" label="Empty" options="{{ none }}"></select>',
    ].join('\n'));
    const runtime = createLocalRuntime(document);
    try {
      expect(runtime.evaluate('none')).toEqual([]);
      const html = render(document, runtime);
      expect(html).toContain('No options');
      expect(html).not.toContain('Missing options');
      expect(html).toContain('data-rmd-empty-options=""');
    } finally {
      runtime.dispose();
    }
  });
});

/* -------------------------------------------------------- static typing */

describe('array transform static types', () => {
  it('preserves the source element kind and infers map results from the projection', () => {
    expect(kind('filter(values, item != \'x\')', { values: 'array' })).toBe('array');
    expect(kind('filter(values, item > 0)', { values: 'number-array' })).toBe('number-array');
    expect(kind('filter([], item > 0)')).toBe('number-array');
    expect(kind('sortBy(values, item)', { values: 'array' })).toBe('array');
    expect(kind('sortBy(values, item)', { values: 'number-array' })).toBe('number-array');
    expect(kind('sortBy([], item)')).toBe('number-array');
    expect(kind('map(values, item * 2)', { values: 'number-array' })).toBe('number-array');
    expect(kind('map(values, string(item))', { values: 'array' })).toBe('array');
    expect(kind('map(values, len(item))', { values: 'array' })).toBe('number-array');
    expect(kind('map([], item)')).toBe('number-array');
    expect(failure(() => kind('map(values, item * 2)', { values: 'array' })).code).toBe('expression-type');
  });

  it('type-checks callbacks on empty sources and invalid arguments', () => {
    expect(typeFailure('filter([], item)').code).toBe('local.transform.predicate');
    expect(typeFailure('map([], true)').code).toBe('local.transform.projection');
    expect(typeFailure('sortBy([], true)').code).toBe('local.transform.key');
    expect(typeFailure('filter(5, item > 0)').code).toBe('local.transform.source');
    expect(typeFailure("sortBy([1], item, 'up')").code).toBe('local.transform.order');
    expect(typeFailure('filter(names)', { names: 'array' }).code).toBe('expression-arity');
  });

  it('accepts three nested transforms and rejects deeper nesting with a source range', () => {
    const accepted = [
      '<const name="values" value="{{ [1, 2, 3] }}">',
      '<computed name="deep" value="{{ len(filter(values, contains(filter(values, contains(filter(values, item > 0), item)), item))) }}">',
    ].join('\n');
    expect(compileLocal(accepted).ok).toBe(true);

    const nested = [
      '<const name="values" value="{{ [1, 2, 3] }}">',
      '<computed name="tooDeep" value="{{ filter(values, filter(values, filter(values, filter(values, true)[0] > 0)[0] > 0)[0] > 0) }}">',
    ].join('\n');
    const result = compileLocal(nested);
    expect(result.ok).toBe(false);
    const diagnostic = result.diagnostics.find((item) => item.code === 'local.transform.depth');
    expect(diagnostic).toBeDefined();
    const starts = [...nested.matchAll(/filter\(/g)].map((match) => match.index as number);
    expect(starts).toHaveLength(4);
    expect(diagnostic?.range.start).toBe(starts[3]);
  });

  it('points a bad sort direction at the original argument', () => {
    const source = [
      '<const name="names" value="{{ [\'b\', \'a\'] }}">',
      '<computed name="sorted" value="{{ sortBy(names, item, \'sideways\') }}">',
    ].join('\n');
    const result = compileLocal(source);
    expect(result.ok).toBe(false);
    const diagnostic = result.diagnostics.find((item) => item.code === 'local.transform.order');
    expect(diagnostic).toBeDefined();
    expect(diagnostic?.range.start).toBe(source.indexOf("'sideways'"));
    expect(diagnostic?.messageKey).toBe('local.expression.error');
    expect(diagnostic?.params).toMatchObject({ code: 'local.transform.order' });
  });

  it('reports the remaining compile-time transform diagnostics', () => {
    const document = (expression: string) => [
      '<const name="names" value="{{ [\'b\', \'a\'] }}">',
      `<computed name="out" value="{{ ${expression} }}">`,
    ].join('\n');
    expect(codes(document('filter(5, item > 0)'))).toContain('local.transform.source');
    expect(codes(document('filter(names, 1)'))).toContain('local.transform.predicate');
    expect(codes(document('map(names, null)'))).toContain('local.transform.projection');
    expect(codes(document('sortBy(names, true)'))).toContain('local.transform.key');
  });
});

/* ------------------------------------------------------------ evaluation */

describe('array transform evaluation', () => {
  it('binds item and index in the iteration scope and reads outer names', () => {
    expect(evaluate("map(['a', 'b'], index * 10)")).toEqual([0, 10]);
    expect(evaluate('map(values, item * 10 + index)', { values: [4, 5] })).toEqual([40, 51]);
    expect(evaluate('map(values, offset + index)', { values: [4, 5], offset: 100 })).toEqual([100, 101]);
    expect(evaluate('filter(values, item == wanted)', { values: [1, 2, 3], wanted: 2 })).toEqual([2]);
  });

  it('lets a nested transform shadow item and index', () => {
    expect(evaluate('map([1, 2], filter([-1, 1], item > 0)[0] + item)')).toEqual([2, 3]);
    expect(evaluate('map(values, len(filter([10, 20], item > 10)))', { values: [1, 2] })).toEqual([1, 1]);
    expect(compileExpression('map(values, item + offset)').dependencies).toEqual(['values', 'offset']);
  });

  it('evaluates the source once and keeps enclosing getters lazy', () => {
    let sourceReads = 0;
    let offsetReads = 0;
    const env: Record<string, LocalValue> = {};
    Object.defineProperty(env, 'values', {
      enumerable: true,
      get() {
        sourceReads += 1;
        return [1, 2, 3];
      },
    });
    Object.defineProperty(env, 'offset', {
      enumerable: true,
      get() {
        offsetReads += 1;
        return 10;
      },
    });
    expect(compileExpression('map(values, offset + item)').evaluate(env)).toEqual([11, 12, 13]);
    expect(sourceReads).toBe(1);
    expect(offsetReads).toBe(3);
  });

  it('returns fresh frozen arrays and skips callbacks for empty sources', () => {
    const mapped = evaluate("map(['a', 'b'], item + '!')");
    expect(mapped).toEqual(['a!', 'b!']);
    expect(Object.isFrozen(mapped)).toBe(true);
    expect(() => (mapped as string[]).push('c')).toThrow(TypeError);

    expect(evaluate('filter([], 1 / zero > 1)', { zero: 0 })).toEqual([]);
    expect(evaluate('map([], 1 / zero)', { zero: 0 })).toEqual([]);
    expect(evaluate('sortBy([], 1 / zero)', { zero: 0 })).toEqual([]);
  });

  it('sorts strings by code point and numbers numerically in both directions', () => {
    expect(evaluate("sortBy(['b', 'A', 'a', 'B'], item)")).toEqual(['A', 'B', 'a', 'b']);
    expect(evaluate('sortBy([10, 2, 1], item)')).toEqual([1, 2, 10]);
    expect(evaluate("sortBy(['bb', 'a', 'cc', 'd'], len(item), 'desc')")).toEqual(['bb', 'cc', 'a', 'd']);
    expect(evaluate("sortBy(['bb', 'a', 'cc', 'd'], len(item))")).toEqual(['a', 'd', 'bb', 'cc']);
    expect(evaluate("sortBy(['b', 'a'], item, 'desc')")).toEqual(['b', 'a']);
  });

  it('fails the whole call when a callback fails', () => {
    const error = failure(() => evaluate('map(values, item == 2 ? 1 / 0 : item)', { values: [1, 2] }));
    expect(error.code).toBe('expression-divide-by-zero');
    expect(failure(() => evaluate('filter(values, item > wanted)', { values: [1], wanted: 'x' })).code)
      .toBe('expression-type');
  });

  it('keeps arrays out of text interpolation', () => {
    expect(expressionValue('{{ filter(values, item > 1) }}', { values: [1, 2, 3] })).toEqual([2, 3]);
    expect(failure(() => interpolate('Rows: {{ map(values, item) }}', { values: [1, 2] })).code)
      .toBe('expression-type');
  });
});

/* -------------------------------------------------------- table failures */

describe('array transform failures in tables', () => {
  it('clears the rows and shows an error when the row source fails', () => {
    const document = compile([
      '<const name="zeros" value="{{ [0, 1] }}">',
      '<data-table label="Broken" rows="{{ filter(zeros, 10 / item > 0) }}" key="{{ item }}">',
      '<column label="Value" value="{{ item }}">',
      '</data-table>',
    ].join('\n'));
    const runtime = createLocalRuntime(document);
    try {
      const html = render(document, runtime);
      expect(html).toContain('local-data-table-error');
      expect(html).toContain('Rows must evaluate to a list.');
      expect(html).not.toContain('<table');
    } finally {
      runtime.dispose();
    }
  });

  it('shows a cell error for a failing transform while other cells stay readable', () => {
    const document = compile([
      '<const name="zeros" value="{{ [0, 1] }}">',
      '<data-table label="Cells" rows="{{ zeros }}" key="{{ item }}">',
      '<column label="Value" value="{{ item }}">',
      '<column label="Guard" value="{{ len(filter(zeros, 10 / item > 0)) }}">',
      '</data-table>',
    ].join('\n'));
    const runtime = createLocalRuntime(document);
    try {
      const html = render(document, runtime);
      expect(html.match(/local-data-table-cell-error/g)).toHaveLength(2);
      expect(html).toContain('Cannot compute');
      expect(html).toContain('<td data-align="center" class="is-numeric">0</td>');
      expect(html).toContain('<td data-align="center" class="is-numeric">1</td>');
    } finally {
      runtime.dispose();
    }
  });
});

/* ---------------------------------------------------------------- budgets */

describe('array transform budgets', () => {
  it('gives independent evaluations and server renders their own budget', () => {
    const expression = 'len(map(range(0, 10000), item + 1))';
    const source = Array.from({ length: 45 }, (_, index) => `Block ${index}: {{ ${expression} }}`).join('\n\n');
    const document = compile(source);
    const runtime = createLocalRuntime(document);
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const result = renderLocalStaticDocument({ document, runtime });
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error('Expected a static document');
        expect(result.markup.match(/>10000<\/span>/g)).toHaveLength(45);
        expect(result.markup).not.toContain('local-error');
      }
      for (let attempt = 0; attempt < 85; attempt += 1) {
        expect(runtime.evaluate(expression)).toBe(10000);
      }
      expect(runtime.snapshot().revision).toBe(0);
    } finally {
      runtime.dispose();
    }
  });

  it('bounds the total work within each server render', () => {
    const source = Array.from({ length: 85 }, (_, index) =>
      `Block ${index}: {{ len(map(range(0, 10000), item + 1)) }}`).join('\n\n');
    const document = compile(source);
    const runtime = createLocalRuntime(document);
    try {
      const result = renderLocalStaticDocument({ document, runtime });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('Expected a static document');
      expect(result.markup).toContain('local-error');
      expect(result.markup).toContain('>10000</span>');
      expect(runtime.evaluate('len(map(range(0, 10000), item + 1))')).toBe(10000);
    } finally {
      runtime.dispose();
    }
  });

  it('fails one expression when shared iterations overflow', () => {
    const parts = Array.from(
      { length: 6 },
      () => 'len(filter(range(0, 10000), item >= 0))',
    ).join(' + ');
    const document = compile(`<computed name="blocked" value="{{ ${parts} }}">`);
    const runtime = createLocalRuntime(document);
    try {
      const error = failure(() => runtime.evaluate('blocked'));
      expect(error.code).toBe('local.budget.transform');
      expect(Object.hasOwn(runtime.snapshot().state, 'blocked')).toBe(false);
      expect(runtime.text('Independent: {{ len(range(0, 3)) }}')).toBe('Independent: 3');
    } finally {
      runtime.dispose();
    }
  });

  it('counts temporary sort-key characters against the string-array budget', () => {
    const values = ['x'.repeat(30_000), 'y'.repeat(30_000), 'z'.repeat(30_000)];
    const error = failure(() => compileExpression('sortBy(values, item + item)').evaluate({ values }));
    expect(error.code).toBe('local.budget.transform');
  });

  it('shares one transform stage across table builds and cells', () => {
    const guard = Array.from({ length: 16 }, () => 'item >= 0').join(' && ');
    const cell = `len(filter(range(0, 9000), ${guard}))`;
    const columns = Array.from({ length: 9 }, (_, index) => ({ label: `C${index}`, value: cell }));
    const runtime = {
      evaluate(): LocalValue {
        throw new Error('No document values are required.');
      },
    };

    const stage = createTransformStage();
    const crowded = buildDataTableModel({ rows: [1], columns, keyExpression: 'item', runtime, stage });
    expect(crowded.ok).toBe(true);
    if (!crowded.ok) return;
    const cells = crowded.model.rows[0].cells;
    expect(cells).toHaveLength(9);
    expect(cells[0]).toMatchObject({ ok: true, text: '9000' });
    expect(cells[cells.length - 1].ok).toBe(false);

    const fresh = buildDataTableModel({
      rows: [1],
      columns: [columns[0]],
      keyExpression: 'item',
      runtime,
      stage: createTransformStage(),
    });
    expect(fresh.ok).toBe(true);
    if (!fresh.ok) return;
    expect(fresh.model.rows[0].cells[0]).toMatchObject({ ok: true, text: '9000' });

    const exhausted = buildDataTableModel({
      rows: [1],
      columns: [columns[0]],
      keyExpression: 'item',
      runtime,
      stage,
    });
    expect(exhausted.ok).toBe(true);
    if (!exhausted.ok) return;
    expect(exhausted.model.rows[0].cells[0].ok).toBe(false);
  });
});

/* -------------------------------------------------------------- migration */

describe('transform names in draft-1 upgrade checks', () => {
  it('flags transform calls but keeps the names usable as bindings', () => {
    const upgradeCodes = (source: string) =>
      checkLocalUpgrade(source, { fromVersion: 'local-draft-1' }).diagnostics.map((diagnostic) => diagnostic.code);
    expect(upgradeCodes('{{ sortBy(values, item) }}')).toContain('local.upgrade.expression');
    expect(upgradeCodes('{{ filter(values, item > 0) }}')).toContain('local.upgrade.expression');
    expect(upgradeCodes("{{ join(map(values, item), '-') }}")).toContain('local.upgrade.expression');
    for (const name of ['filter', 'map', 'sortBy']) {
      expect(upgradeCodes(`<number bind="${name}" label="Bound" initial="1">`))
        .not.toContain('local.upgrade.reserved-binding');
    }
  });
});
