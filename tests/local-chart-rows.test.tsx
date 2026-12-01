import { describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { compileLocal } from '../src/local/compilation/compiler';
import { createLocalRuntime } from '../src/local/runtime/runtime';
import { LocalVisual } from '../src/react/rendering/visuals';
import { renderLegacyComponent } from '../src/react/rendering/legacy-component-adapter';
import { formatChartValue } from '../src/components/chart/default-chart';
import type { LocalDocument, LocalNode, LocalRuntime, LocalValue } from '../src/local/types';
import type { LocalRenderMode } from '../src/react/rendering/render-types';

let serial = 0;
const range = { start: 0, end: 0 };

function node(type: string, extra: Partial<LocalNode> = {}): LocalNode {
  return { type, id: `chart-rows-node-${serial++}`, range, ...extra };
}

const component = (
  name: string,
  attrs: Record<string, string>,
  children: LocalNode[] = [],
): LocalNode => node('component', { name, attrs, children });

function compile(source: string): { document: LocalDocument; runtime: LocalRuntime } {
  const result = compileLocal(source);
  if (!result.ok) {
    throw new Error(result.diagnostics.map((item) => item.message).join('; '));
  }
  return { document: result.document, runtime: createLocalRuntime(result.document) };
}

function findVisual(nodes: LocalNode[], name: string): LocalNode {
  for (const item of nodes) {
    if (item.type === 'component' && item.name === name) return item;
    if (item.children) {
      try {
        return findVisual(item.children, name);
      } catch {
        // Keep looking in sibling nodes.
      }
    }
  }
  throw new Error(`Missing visual component <${name}>`);
}

/** Minimal recursive renderer so the fixture does not depend on LocalDocumentView. */
function childRenderer(runtime: LocalRuntime) {
  return (nodes: LocalNode[] = []): ReactNode =>
    nodes.map((child) => {
      if (child.type === 'text' || child.type === 'inlineCode') return child.value ?? '';
      if (child.type === 'interpolation') {
        try {
          const value = runtime.evaluate((child.value ?? '').trim());
          return value === null ? '' : Array.isArray(value) ? '' : String(value);
        } catch {
          return 'Cannot compute';
        }
      }
      if (child.children && child.children.length > 0) {
        return <span key={child.id}>{childRenderer(runtime)(child.children)}</span>;
      }
      return child.value ?? null;
    });
}

function mount(source: string, mode: LocalRenderMode = 'interactive'): string {
  const { document, runtime } = compile(source);
  try {
    const chart = findVisual(document.nodes, 'chart');
    return renderToStaticMarkup(
      <LocalVisual node={chart} runtime={runtime} mode={mode} visible render={childRenderer(runtime)} />,
    );
  } finally {
    runtime.dispose();
  }
}

/** Fixture runtime for hand-built nodes; selection reads and writes use state. */
function createRuntime(initial: Record<string, LocalValue> = {}): LocalRuntime {
  const state: Record<string, LocalValue> = { ...initial };
  const listeners = new Set<() => void>();
  const evaluate = (expression: string): LocalValue => {
    const source = expression.trim();
    if (Object.hasOwn(state, source)) return state[source];
    if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(source)) return Number(source);
    throw new Error(`unknown expression: ${source}`);
  };
  return {
    document: {
      syntax: 'local',
      source: '',
      nodes: [],
      initialState: { ...initial },
      bindings: {},
    } as LocalDocument,
    snapshot: () => ({ revision: 0, state }),
    get: (target: LocalNode) => state[target.attrs?.bind ?? `@${target.id}`] ?? null,
    set: (target: LocalNode, value: LocalValue) => {
      state[target.attrs?.bind ?? `@${target.id}`] = value;
      for (const listener of listeners) listener();
      return [];
    },
    setMany: () => [],
    evaluate,
    text: (template: string) =>
      template.replace(/\{\{([\s\S]*?)\}\}/g, (_match: string, expression: string) =>
        String(evaluate(expression.trim()) ?? '')),
    reset: () => {},
    resetToken: () => 0,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose: () => {},
  } as unknown as LocalRuntime;
}

function mountLegacyChart(
  visual: LocalNode,
  runtime: LocalRuntime,
  locale: 'en' | 'zh',
): string {
  return renderToStaticMarkup(
    renderLegacyComponent('chart', {
      node: visual,
      runtime,
      mode: 'interactive',
      visible: true,
      locale,
    }) as ReactNode,
  );
}

const REVENUE = [
  '<const name="months" value="{{ range(1, 4) }}">',
  '<chart kind="bar" title="Revenue" rows="{{ months }}" x="Month" y="Revenue">',
  '<column label="Month" value="{{ item }}">',
  '<column label="Revenue" value="{{ item * 10 }}">',
  '</chart>',
].join('\n');

const CURRENCY = [
  '<const name="months" value="{{ range(1, 3) }}">',
  '<chart kind="bar" title="Sales" rows="{{ months }}" x="Month" y="Revenue">',
  '<column label="Month" value="{{ item }}">',
  '<column label="Revenue" value="{{ item * 1000 }}" format="currency" currency="USD" digits="2">',
  '</chart>',
].join('\n');

describe('generated chart rows', () => {
  it('uses dataset lookups in generated columns and in the selection key', () => {
    const source = [
      '<dataset name="stations" key="id">',
      '| id | Name | Jobs |',
      '| --- | --- | --- |',
      '| bikes | Bikes | 8 |',
      '</dataset>',
      '',
      '<chart kind="bar" rows="{{ [\'bikes\'] }}" x="Station" y="Jobs" key="Station" bind="picked" initial="Bikes">',
      '<column label="Station" value="{{ lookup(stations, item, \'Name\') }}">',
      '<column label="Jobs" value="{{ number(lookup(stations, item, \'Jobs\') ?? \'0\') }}">',
      '</chart>',
    ].join('\n');
    const { document, runtime } = compile(source);
    try {
      const html = mountLegacyChart(findVisual(document.nodes, 'chart'), runtime, 'en');
      expect(html).toContain('aria-label="Jobs, Bikes: 8"');
      expect(html).toContain('local-visual-bar is-selected');
    } finally {
      runtime.dispose();
    }
  });

  it('renders bars, legend and labels from rows and column declarations', () => {
    const html = mount(REVENUE);

    expect(html).toContain('<svg');
    expect(html).toContain('rmd-chart-legend');
    expect(html).toContain('Revenue');
    expect(html.match(/data-rmd-part="bar"/g)?.length ?? 0).toBe(3);
    expect(html).toContain('aria-label="Revenue, 1: 10"');
    expect(html).toContain('aria-label="Revenue, 2: 20"');
    expect(html).toContain('aria-label="Revenue, 3: 30"');
    expect(html).not.toContain('chart body requires');
    expect(html).not.toContain('Rows must evaluate to a list.');
  });

  it('keeps the same generated graphics in static mode', () => {
    const html = mount(REVENUE, 'static');

    expect(html).toContain('<svg');
    expect(html).toContain('local-static-legend-item');
    expect(html.match(/class="local-visual-bar/g)?.length ?? 0).toBe(3);
    expect(html).not.toContain('<button');
    expect(html).not.toContain('tabindex');
  });

  it('formats static SVG titles with the column format', () => {
    const html = mount(CURRENCY, 'static');

    expect(html).toContain('<title>Revenue, 1: $1,000.00</title>');
    expect(html).toContain('<title>Revenue, 2: $2,000.00</title>');
  });

  it('keeps category axis labels unformatted when the x column declares a format', () => {
    const source = [
      '<const name="amounts" value="{{ range(1000, 1003) }}">',
      '<chart kind="bar" rows="{{ amounts }}" x="Amount" y="Revenue">',
      '<column label="Amount" value="{{ item }}" format="number" digits="0">',
      '<column label="Revenue" value="{{ item }}">',
      '</chart>',
    ].join('\n');
    const html = mount(source);

    expect(html).toMatch(/rmd-chart-axis-label[^>]*>1000</);
    expect(html).not.toMatch(/rmd-chart-axis-label[^>]*>1,000</);
  });

  it('formats the interactive readout values with the column format', () => {
    const html = mount(CURRENCY);

    expect(html).toContain('aria-label="Revenue, 1: $1,000.00"');
    expect(html).toContain('aria-label="Revenue, 2: $2,000.00"');

    expect(formatChartValue(1234.5, {
      label: 'Revenue',
      value: 'item',
      format: 'currency',
      currency: 'USD',
      digits: 2,
    })).toBe('$1,234.50');
    expect(formatChartValue(0.125, { label: 'Share', value: 'item', format: 'percent' }))
      .toBe('13%');
    // Plain columns and unusable formats keep the chart's compact text.
    expect(formatChartValue(1234.5, { label: 'Revenue', value: 'item' })).toBe('1234.5');
    expect(formatChartValue(1234.5, {
      label: 'Revenue',
      value: 'item',
      format: 'currency',
      currency: 'usd',
    })).toBe('1234.5');
  });

  it('shows the empty state for an empty row list', () => {
    const html = mount([
      '<const name="none" value="{{ [] }}">',
      '<chart kind="bar" title="Empty" rows="{{ none }}" x="Month" y="Revenue">',
      '<column label="Month" value="{{ item }}">',
      '<column label="Revenue" value="{{ item }}">',
      '</chart>',
    ].join('\n'));

    expect(html).toContain('No data rows to plot');
  });

  it('reports invalid rows, columns and max-rows with localized messages', () => {
    const columns = [component('column', { label: 'Month', value: '{{ item }}' })];
    const invalidRows = component('chart', { kind: 'bar', rows: '{{ data }}' }, columns);
    const rowsFailure = mountLegacyChart(invalidRows, createRuntime({ data: 42 }), 'zh');
    expect(rowsFailure).toContain('行数据必须计算为列表。');

    const invalidColumns = component('chart', { kind: 'bar', rows: '{{ data }}' });
    const columnsFailure = mountLegacyChart(invalidColumns, createRuntime({ data: [1, 2] }), 'zh');
    expect(columnsFailure).toContain('列定义');

    const tooManyRows = mount([
      '<const name="months" value="{{ range(1, 4) }}">',
      '<chart kind="bar" title="Limited" rows="{{ months }}" max-rows="2" x="Month" y="Revenue">',
      '<column label="Month" value="{{ item }}">',
      '<column label="Revenue" value="{{ item }}">',
      '</chart>',
    ].join('\n'));
    expect(tooManyRows).toContain('Too many rows for this table.');
  });

  it('selects generated rows by the configured key column', () => {
    // Generated charts currently have no compile-time key option list, so the
    // fixture seeds the stored selection directly and checks the view mapping.
    const visual = component(
      'chart',
      {
        kind: 'bar',
        title: 'Picked',
        rows: '{{ data }}',
        x: 'Month',
        y: 'Revenue',
        key: 'Month',
        bind: 'picked',
      },
      [
        component('column', { label: 'Month', value: '{{ item }}' }),
        component('column', { label: 'Revenue', value: '{{ item * 10 }}' }),
      ],
    );
    const html = mountLegacyChart(
      visual,
      createRuntime({ data: [1, 2, 3], picked: '2' }),
      'en',
    );

    expect(html).toContain('data-chart-selectable');
    expect(html.match(/data-chart-selectable=""[^>]*aria-pressed="true"/g)?.length ?? 0).toBe(1);
    expect(html).toContain('aria-label="Revenue, 2: 20"');
    expect(html).toContain('local-visual-bar is-selected');
  });

  it('selects by raw key values when the key column is formatted', () => {
    const source = [
      '<const name="values" value="{{ [1000, 2000] }}">',
      '<chart kind="bar" rows="{{ values }}" key="Key" bind="picked" initial="1000">',
      '<column label="Key" value="{{ item }}" format="number" digits="0">',
      '<column label="Revenue" value="{{ item }}">',
      '</chart>',
    ].join('\n');
    const { document, runtime } = compile(source);
    const html = mountLegacyChart(findVisual(document.nodes, 'chart'), runtime, 'en');
    expect(html).toContain('data-chart-selectable');
    expect(html.match(/data-chart-selectable=""[^>]*aria-pressed="true"/g)?.length ?? 0).toBe(1);
    expect(html).toContain('local-visual-bar is-selected');
  });
});
