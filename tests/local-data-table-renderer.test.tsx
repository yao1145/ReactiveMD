import {
  DataTableView,
  renderLegacyComponent,
} from '../src/react/rendering/legacy-component-adapter';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { compileLocal } from '../src/local/compilation/compiler';
import { createLocalRuntime } from '../src/local/runtime/runtime';
import {
  buildDataTableModel,
  buildDataTablePage,
  dataTableEmptyMessage,
  encodeDataTableKey,
  evaluateDataTableRows,
} from '../src/react/rendering/table/data-table';
import {
  formatCurrency,
  formatPercent,
} from '../src/local/evaluation/expression/formatting';
import { defaultLocalize } from '../src/react/localization';
import type { LocalNode, LocalRuntime, LocalValue } from '../src/local/types';

/* ------------------------------------------------------------- fixtures */

function fakeRuntime(values: Record<string, LocalValue>): Pick<LocalRuntime, 'evaluate'> {
  return {
    evaluate(name: string): LocalValue {
      if (!Object.hasOwn(values, name)) throw new Error(`Unknown value "${name}"`);
      return values[name];
    },
  };
}

function columnNode(
  index: number,
  label: string,
  value: string,
  attrs: Record<string, string> = {},
): LocalNode {
  return {
    type: 'component',
    id: `column-${index}`,
    name: 'column',
    range: { start: 10 + index * 10, end: 15 + index * 10 },
    attrs: { label, value, ...attrs },
  };
}

function dataTableNode(options: {
  attrs?: Record<string, string | undefined>;
  children?: LocalNode[];
} = {}): LocalNode {
  const attrs: Record<string, string> = {
    label: 'Selected topics',
    rows: '{{ subjects }}',
    key: '{{ item }}',
  };
  for (const [name, value] of Object.entries(options.attrs ?? {})) {
    if (value !== undefined) attrs[name] = value;
  }
  return {
    type: 'component',
    id: 'table-1',
    name: 'data-table',
    range: { start: 0, end: 9 },
    attrs,
    children: options.children ?? [columnNode(0, 'Topic', '{{ item }}')],
  };
}

function renderTable(node: LocalNode, values: Record<string, LocalValue> = {}): string {
  return renderToStaticMarkup(
    <DataTableView node={node} visible runtime={fakeRuntime(values)} t={defaultLocalize} />,
  );
}

/**
 * Runtime with real binding state, so a stored selection value reaches the
 * view exactly like a mounted document (the plain fixture runtime has none).
 */
function statefulRuntime(
  values: Record<string, LocalValue>,
  state: Record<string, LocalValue> = {},
): LocalRuntime {
  const store: Record<string, LocalValue> = { ...state };
  return {
    get: (node: LocalNode): LocalValue =>
      Object.hasOwn(store, node.id) ? store[node.id] : null,
    set: (node: LocalNode, next: LocalValue): [] => {
      store[node.id] = next;
      return [];
    },
    setMany: (node: LocalNode, next: Record<string, LocalValue>): [] => {
      for (const [slot, value] of Object.entries(next)) store[`${node.id}:${slot}`] = value;
      return [];
    },
    evaluate: (name: string): LocalValue => {
      if (!Object.hasOwn(values, name)) throw new Error(`Unknown value "${name}"`);
      return values[name];
    },
    snapshot: () => ({ revision: 0, state: {} }),
    validate: () => [],
    text: (template: string) => template,
    reset: (node: LocalNode) => {
      delete store[node.id];
    },
    resetToken: () => 0,
  } as unknown as LocalRuntime;
}

function renderStateful(
  node: LocalNode,
  values: Record<string, LocalValue>,
  state: Record<string, LocalValue> = {},
  mode: 'interactive' | 'static' = 'interactive',
): string {
  return renderToStaticMarkup(
    <>
      {renderLegacyComponent('data-table', {
        node,
        runtime: statefulRuntime(values, state),
        mode,
        visible: true,
        t: defaultLocalize,
      })}
    </>,
  );
}

function findComponentNode(nodes: LocalNode[], name: string): LocalNode | null {
  for (const node of nodes) {
    if (node.type === 'component' && node.name === name) return node;
    const found = findComponentNode(node.children ?? [], name);
    if (found) return found;
  }
  return null;
}

/* --------------------------------------------------------------- renderer */

describe('data-table rendering', () => {
  it('renders native table semantics, an accessible label and horizontal scrolling', () => {
    const html = renderTable(dataTableNode(), {
      subjects: ['chemistry', 'physics'],
    });

    expect(html).toContain('class="md-table-scroll local-data-table-scroll"');
    expect(html).toContain('<table class="md-table local-data-table" aria-label="Selected topics">');
    expect(html).toContain('<thead>');
    expect(html).toContain('<th scope="col" data-align="center">Topic</th>');
    expect(html).toContain('<tbody>');
    expect(html).toContain('chemistry');
    expect(html).toContain('physics');
  });

  it('shows one error block and no stale rows when rows cannot be resolved', () => {
    const html = renderTable(dataTableNode({ attrs: { rows: '{{ 5 }}' } }));
    expect(html).toContain('local-data-table-error');
    expect(html).toContain('Rows must evaluate to a list.');
    expect(html).not.toContain('<table');
    expect(html).not.toContain('chemistry');
  });

  it('rejects a row list larger than max-rows before rendering any row', () => {
    const html = renderTable(dataTableNode({ attrs: { 'max-rows': '2' } }), {
      subjects: ['one', 'two', 'three'],
    });
    expect(html).toContain('Too many rows for this table.');
    expect(html).not.toContain('<table');
    expect(html).not.toContain('one');
  });

  it('keeps independent cells when one cell expression fails', () => {
    const html = renderTable(
      dataTableNode({
        children: [
          columnNode(0, 'Topic', '{{ item }}'),
          columnNode(1, 'Ratio', '{{ 10 / index }}'),
        ],
      }),
      { subjects: ['alpha', 'beta', 'gamma'] },
    );

    expect(html.match(/local-data-table-cell-error/g)).toHaveLength(1);
    expect(html).toContain('Cannot compute');
    expect(html).toContain('alpha');
    expect(html).toContain('beta');
    expect(html).toContain('gamma');
    expect(html).toContain('>10<');
    expect(html).toContain('>5<');
  });

  it('keeps the headers and shows an explicit empty state', () => {
    const html = renderTable(dataTableNode(), { subjects: [] });
    expect(html).toContain('<th scope="col" data-align="center">Topic</th>');
    expect(html).toContain('local-data-table-empty');
    expect(html).toContain('No rows');
  });

  it('shows the author empty text for a genuinely empty data source', () => {
    const node = dataTableNode({ attrs: { empty: '  No topics yet  ' } });
    const html = renderTable(node, { subjects: [] });
    expect(html).toContain('class="local-data-table-empty"');
    expect(html).toContain('>No topics yet</td>');
    expect(html).not.toContain('No rows');

    const staticHtml = renderStateful(node, { subjects: [] }, {}, 'static');
    expect(staticHtml).toContain('>No topics yet</td>');

    const blank = renderTable(dataTableNode({ attrs: { empty: '   ' } }), { subjects: [] });
    expect(blank).toContain('No rows');
  });

  it('keeps the no-matching message when a search removes every row', () => {
    const node = dataTableNode({ attrs: { empty: 'No topics yet', searchable: 'true' } });
    const html = renderTable(node, { subjects: ['chemistry', 'physics'] });
    expect(html).toContain('chemistry');
    expect(html).not.toContain('No topics yet');

    const result = buildDataTableModel({
      rows: ['chemistry', 'physics'],
      columns: [{ label: 'Topic', value: 'item' }],
      keyExpression: 'item',
      runtime: fakeRuntime({}),
    });
    if (!result.ok) throw new Error(result.failure);
    expect(result.model.empty).toBe(false);
    expect(buildDataTablePage(result.model, { search: 'math' }).total).toBe(0);
    expect(dataTableEmptyMessage(result.model, 'No topics yet', defaultLocalize))
      .toBe('No matching results');
  });

  it('rejects duplicate row keys instead of reusing or dropping rows', () => {
    const html = renderTable(dataTableNode(), { subjects: ['same', 'same'] });
    expect(html).toContain('Every row needs a unique, non-empty key.');
    expect(html).not.toContain('<table');
  });

  it('rejects a non-column child definition', () => {
    const html = renderTable(
      dataTableNode({
        children: [
          columnNode(0, 'Topic', '{{ item }}'),
          { type: 'text', id: 'stray', range: { start: 30, end: 35 }, value: 'stray' },
        ],
      }),
      { subjects: ['a'] },
    );
    expect(html).toContain('column definitions');
    expect(html).not.toContain('<table');
  });

  it('rejects a missing label and an invalid max-rows value', () => {
    const missing = renderTable(dataTableNode({ attrs: { label: ' ' } }), { subjects: ['a'] });
    expect(missing).toContain('Data table requires a label.');

    const invalid = renderTable(dataTableNode({ attrs: { 'max-rows': '0' } }), {
      subjects: ['a'],
    });
    expect(invalid).toContain('max-rows must be a positive integer');
    expect(invalid).not.toContain('<table');
  });
});

/* --------------------------------------------------------- typed display */

describe('data-table typed display', () => {
  it('renders a native footer with a formatted sum and a count', () => {
    const html = renderTable(dataTableNode({
      children: [
        columnNode(0, 'Topic', '{{ item }}', { summary: 'count' }),
        columnNode(1, 'Fee', '{{ (index + 1) * 10 }}', { summary: 'sum', format: 'currency' }),
      ],
    }), { subjects: ['Math', 'Chemistry'] });
    expect(html).toMatch(/<tfoot>.*Summary.*2.*\$30\.00.*<\/tfoot>/);
  });
  it('renders formatted text and aligns numeric columns', () => {
    const html = renderTable(
      dataTableNode({
        children: [
          columnNode(0, 'Topic', '{{ item }}'),
          columnNode(1, 'Total', '{{ item }}', {
            format: 'currency',
            currency: 'USD',
            digits: '2',
          }),
          columnNode(2, 'Share', '{{ 0.125 }}', {
            format: 'percent',
            digits: '1',
            locale: 'de-DE',
          }),
          columnNode(3, 'Plain', '{{ item }}'),
        ],
      }),
      { subjects: [1234.5] },
    );

    expect(html).toContain(formatCurrency(1234.5));
    expect(html).toContain(formatPercent(0.125, 1, 'de-DE'));
    expect(html).toContain(`<td data-align="center" class="is-numeric">${formatCurrency(1234.5)}</td>`);
    expect(html).toContain(`<td data-align="center" class="is-numeric">${formatPercent(0.125, 1, 'de-DE')}</td>`);
    // The plain column keeps String(value); formatting is display-only.
    expect(html).toContain('>1234.5<');
  });

  it('marks an incompatible formatted cell without failing the row', () => {
    const html = renderTable(
      dataTableNode({
        children: [
          columnNode(0, 'Topic', '{{ item }}'),
          columnNode(1, 'Amount', '{{ item }}', { format: 'number' }),
        ],
      }),
      { subjects: ['alpha', 'beta'] },
    );

    expect(html.match(/local-data-table-cell-error/g)).toHaveLength(2);
    expect(html).toContain('Cannot compute');
    expect(html).toContain('alpha');
    expect(html).toContain('beta');
  });
});

/* -------------------------------------------------------------- alignment */

describe('data-table alignment', () => {
  it('centers headers, body cells and the summary row by default', () => {
    const html = renderTable(
      dataTableNode({
        children: [
          columnNode(0, 'Topic', '{{ item }}', { summary: 'count' }),
          columnNode(1, 'Fee', '{{ (index + 1) * 10 }}', { summary: 'sum' }),
        ],
      }),
      { subjects: ['Math', 'Chemistry'] },
    );

    expect(html).toContain('<th scope="col" data-align="center">Topic</th>');
    expect(html).toContain('<th scope="col" data-align="center" class="is-numeric">Fee</th>');
    expect(html).toContain('<td data-align="center">Math</td>');
    expect(html).toContain('<td data-align="center">Chemistry</td>');
    expect(html).toMatch(
      /<tfoot><tr><th scope="row" data-align="center">Summary 2<\/th><td data-align="center">30<\/td><\/tr><\/tfoot>/,
    );
  });

  it('applies the static table align to headers, body cells and the summary', () => {
    const html = renderTable(
      dataTableNode({
        attrs: { align: 'left' },
        children: [columnNode(0, 'Topic', '{{ item }}', { summary: 'count' })],
      }),
      { subjects: ['Math'] },
    );

    expect(html).toContain('<th scope="col" data-align="left">Topic</th>');
    expect(html).toContain('<td data-align="left">Math</td>');
    expect(html).toMatch(/<th scope="row" data-align="left">Summary 1<\/th>/);
  });

  it('keeps a sortable header cell on the table alignment', () => {
    const html = renderTable(
      dataTableNode({ attrs: { align: 'right', sortable: 'true' } }),
      { subjects: ['chemistry'] },
    );
    expect(html).toContain('<th scope="col" data-align="right" aria-sort="none">');
  });

  it('lets a column align override the table align', () => {
    const html = renderTable(
      dataTableNode({
        attrs: { align: 'left' },
        children: [
          columnNode(0, 'Topic', '{{ item }}'),
          columnNode(1, 'Fee', '{{ (index + 1) * 10 }}', { align: 'right', summary: 'sum' }),
        ],
      }),
      { subjects: ['Math'] },
    );

    expect(html).toContain('<th scope="col" data-align="left">Topic</th>');
    expect(html).toContain('<th scope="col" data-align="right" class="is-numeric">Fee</th>');
    expect(html).toContain('<td data-align="left">Math</td>');
    expect(html).toContain('<td data-align="right" class="is-numeric">10</td>');
    expect(html).toMatch(
      /<tfoot><tr><th scope="row" data-align="left">Summary<\/th><td data-align="right">10<\/td><\/tr><\/tfoot>/,
    );
  });

  it('applies the row-align expression to body cells only', () => {
    const html = renderTable(
      dataTableNode({
        attrs: { 'row-align': "{{ index % 2 == 0 ? 'left' : 'right' }}" },
        children: [columnNode(0, 'Topic', '{{ item }}', { summary: 'count' })],
      }),
      { subjects: ['alpha', 'beta'] },
    );

    expect(html).toContain('<th scope="col" data-align="center">Topic</th>');
    expect(html).toContain('<td data-align="left">alpha</td>');
    expect(html).toContain('<td data-align="right">beta</td>');
    expect(html).toMatch(/<th scope="row" data-align="center">Summary 2<\/th>/);
  });

  it('keeps a column align ahead of the row align', () => {
    const html = renderTable(
      dataTableNode({
        attrs: { 'row-align': "{{ index == 0 ? 'left' : 'right' }}" },
        children: [
          columnNode(0, 'Topic', '{{ item }}', { align: 'center' }),
          columnNode(1, 'Position', '{{ index }}'),
        ],
      }),
      { subjects: ['alpha', 'beta'] },
    );

    // Column 0 keeps its static center; column 1 follows the row expression.
    expect(html).toContain('<td data-align="center">alpha</td>');
    expect(html).toContain('<td data-align="left" class="is-numeric">0</td>');
    expect(html).toContain('<td data-align="center">beta</td>');
    expect(html).toContain('<td data-align="right" class="is-numeric">1</td>');
  });

  it('falls back to the table align when row-align is invalid or fails', () => {
    const invalid = renderTable(
      dataTableNode({ attrs: { align: 'right', 'row-align': "{{ 'justify' }}" } }),
      { subjects: ['alpha'] },
    );
    expect(invalid).toContain('<td data-align="right">alpha</td>');

    const failing = renderTable(
      dataTableNode({ attrs: { 'row-align': '{{ missing }}' } }),
      { subjects: ['alpha'] },
    );
    expect(failing).toContain('<td data-align="center">alpha</td>');
  });

  it('keeps selection cells centered under every alignment', () => {
    const html = renderTable(
      dataTableNode({
        attrs: { align: 'left', bind: 'picked', 'row-align': "{{ 'right' }}" },
      }),
      { subjects: ['alpha'] },
    );
    expect(html).toContain('<th scope="col" data-align="center" class="local-visual-select-column">');
    expect(html).toContain('<td class="local-visual-select-cell" data-align="center">');
  });

  it('keeps the empty state centered regardless of the table align', () => {
    const html = renderTable(dataTableNode({ attrs: { align: 'left' } }), { subjects: [] });
    expect(html).toContain('class="local-data-table-empty" data-align="center"');
  });

  it('renders average summaries with the column format', () => {
    const html = renderTable(
      dataTableNode({
        children: [columnNode(0, 'Fee', '{{ item * 2 }}', { summary: 'average' })],
      }),
      { subjects: [1, 2] },
    );
    expect(html).toMatch(/<tfoot><tr><th scope="row" data-align="center">Summary 3<\/th><\/tr><\/tfoot>/);
  });
});

/* ------------------------------------------- compiled document regression */

describe('data-table through the compiled document path', () => {
  it('reads datasets from row sources, row alignment and column expressions', () => {
    const result = compileLocal([
      '<dataset name="stations" key="id">',
      '| id | Lead | Align |',
      '| --- | --- | --- |',
      '| bikes | Sam | right |',
      '</dataset>',
      '',
      '<data-table label="Rows" rows="{{ [lookup(stations, \'bikes\', \'id\')] }}" key="{{ item }}"',
      ' row-align="{{ lookup(stations, item, \'Align\') }}">',
      '<column label="Lead" value="{{ lookup(stations, item, \'Lead\') }}">',
      '</data-table>',
    ].join('\n'));
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const table = findComponentNode(result.document.nodes, 'data-table');
    if (!table) throw new Error('Missing data-table');
    const runtime = createLocalRuntime(result.document);
    try {
      for (const mode of ['interactive', 'static'] as const) {
        const html = renderToStaticMarkup(renderLegacyComponent('data-table', {
          node: table,
          runtime,
          mode,
          visible: true,
          t: defaultLocalize,
        }));
        expect(html).toContain('<td data-align="right">Sam</td>');
      }
    } finally {
      runtime.dispose();
    }
  });

  it('resolves scoped row-align without eager evaluation and renders average summaries', () => {
    const result = compileLocal([
      '<const name="values" value="{{ [1, 2] }}">',
      '<data-table label="Rows" rows="{{ values }}" key="{{ item }}" align="left"' +
        ' row-align="{{ index % 2 == 0 ? \'left\' : \'right\' }}">',
      '<column label="Value" value="{{ item }}">',
      '<column label="Double" value="{{ item * 2 }}" summary="average" format="number" digits="0">',
      '</data-table>',
    ].join('\n'));
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const findTable = (nodes: LocalNode[]): LocalNode | null => findComponentNode(nodes, 'data-table');
    const table = findTable(result.document.nodes);
    if (!table) throw new Error('Missing data-table');
    const runtime = createLocalRuntime(result.document);
    try {
      const html = renderToStaticMarkup(
        <>
          {renderLegacyComponent('data-table', {
            node: table,
            runtime,
            mode: 'interactive',
            visible: true,
            t: defaultLocalize,
          })}
        </>,
      );
      expect(html).toContain('<th scope="col" data-align="left" class="is-numeric">Value</th>');
      expect(html).toContain('<td data-align="left" class="is-numeric">1</td>');
      expect(html).toContain('<td data-align="right" class="is-numeric">4</td>');
      expect(html).toMatch(/<tfoot><tr><th scope="row" data-align="left">Summary<\/th><td data-align="left">3<\/td><\/tr><\/tfoot>/);
      expect(html).not.toContain('local-error');
    } finally {
      runtime.dispose();
    }
  });

  it('renders the static empty text from a compiled document in both modes', () => {
    const result = compileLocal([
      '<const name="values" value="{{ [] }}">',
      '<data-table label="Rows" rows="{{ values }}" key="{{ item }}" empty="No entries yet">',
      '<column label="Value" value="{{ item }}">',
      '</data-table>',
    ].join('\n'));
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const table = findComponentNode(result.document.nodes, 'data-table');
    if (!table) throw new Error('Missing data-table');
    const runtime = createLocalRuntime(result.document);
    try {
      for (const mode of ['interactive', 'static'] as const) {
        const html = renderToStaticMarkup(
          <>
            {renderLegacyComponent('data-table', {
              node: table,
              runtime,
              mode,
              visible: true,
              t: defaultLocalize,
            })}
          </>,
        );
        expect(html).toMatch(/<td class="local-data-table-empty"[^>]*>No entries yet<\/td>/);
        expect(html).not.toContain('No rows');
      }
    } finally {
      runtime.dispose();
    }
  });
});

/* -------------------------------------------------- search, sort, paging */

describe('data-table interactions', () => {
  it('adds the search field only when searchable is set', () => {
    const values = { subjects: ['chemistry', 'physics'] };
    expect(renderTable(dataTableNode(), values)).not.toContain('local-visual-search');
    const html = renderTable(dataTableNode({ attrs: { searchable: 'true' } }), values);
    expect(html).toContain('class="local-visual-search"');
    expect(html).toContain('type="search"');
    expect(html).toContain('aria-label="Search Selected topics"');
  });

  it('adds sortable header buttons only when sortable is set', () => {
    const values = { subjects: ['chemistry'] };
    expect(renderTable(dataTableNode(), values)).not.toContain('local-visual-sort-button');
    expect(renderTable(dataTableNode(), values)).not.toContain('aria-sort');
    const html = renderTable(dataTableNode({ attrs: { sortable: 'true' } }), values);
    expect(html).toContain('class="local-visual-sort-button"');
    expect(html).toContain('aria-sort="none"');
    expect(html).toContain('Click to cycle ascending, descending and original order');
  });

  it('shows one page and pagination controls when page-size is set', () => {
    const node = dataTableNode({ attrs: { 'page-size': '2' } });
    const html = renderTable(node, {
      subjects: ['chemistry', 'physics', 'biology'],
    });
    expect(html).toContain('chemistry');
    expect(html).toContain('physics');
    expect(html).not.toContain('biology');
    expect(html).toContain('class="local-visual-pagination"');
    expect(html).toContain('Page 1 of 2 · 3 rows');
    expect(html).toContain('disabled=""');

    const all = renderTable(dataTableNode(), {
      subjects: ['chemistry', 'physics', 'biology'],
    });
    expect(all).toContain('biology');
    expect(all).not.toContain('local-visual-pagination');
  });

  it('omits the selection column without an explicit bind or initial attribute', () => {
    const values = { subjects: ['chemistry'] };
    expect(renderTable(dataTableNode(), values)).not.toContain('local-visual-select-column');
    expect(renderTable(dataTableNode({ attrs: { bind: 'picked' } }), values))
      .toContain('local-visual-select-column');
    expect(renderTable(dataTableNode({ attrs: { initial: 'chemistry' } }), values))
      .toContain('local-visual-select-column');
  });

  it('marks the row that matches the stored selection text', () => {
    const node = dataTableNode({ attrs: { bind: 'picked' } });
    const values = { subjects: ['chemistry', 'physics'] };

    const idle = renderStateful(node, values);
    expect(idle.match(/aria-pressed="false"/g)).toHaveLength(2);
    expect(idle).toContain('aria-label="Select row chemistry"');
    expect(idle).not.toContain('data-state="selected"');

    const selected = renderStateful(node, values, { 'table-1': 'physics' });
    expect(selected.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(selected).toContain('data-state="selected"');
    expect(selected).toContain('local-visual-select-button is-selected');
    expect(selected).toContain('aria-label="Select row physics"');
  });

  it('keeps the selection marker in static mode without interactive controls', () => {
    const node = dataTableNode({ attrs: { bind: 'picked' } });
    const html = renderStateful(
      node,
      { subjects: ['chemistry', 'physics'] },
      { 'table-1': 'physics' },
      'static',
    );

    expect(html).toContain('data-state="selected"');
    expect(html).toContain('local-visual-select-button is-selected');
    expect(html).not.toContain('<button');
  });

  it('moves the highlight when the stored selection changes', () => {
    const node = dataTableNode({ attrs: { bind: 'picked' } });
    const values = { subjects: ['chemistry', 'physics'] };

    const first = renderStateful(node, values, { 'table-1': 'chemistry' });
    expect(first).toMatch(
      /<tr[^>]*data-state="selected"[^>]*>.*?Select row chemistry.*?<\/tr>/s,
    );
    expect(first.match(/aria-pressed="true"/g)).toHaveLength(1);

    const second = renderStateful(node, values, { 'table-1': 'physics' });
    expect(second).toMatch(
      /<tr[^>]*data-state="selected"[^>]*>.*?Select row physics.*?<\/tr>/s,
    );
    expect(second.match(/aria-pressed="true"/g)).toHaveLength(1);
  });

  it('shows no selection when the stored value matches no row', () => {
    const node = dataTableNode({ attrs: { bind: 'picked' } });
    const html = renderStateful(node, { subjects: ['chemistry'] }, { 'table-1': 'missing' });
    expect(html).not.toContain('aria-pressed="true"');
    expect(html).not.toContain('data-state="selected"');
    expect(html).toContain('aria-pressed="false"');
  });
});

/* ------------------------------------------------------------------ model */

describe('data-table model', () => {
  it('encodes primitive keys with their type and normalizes negative zero', () => {
    expect(encodeDataTableKey(1)).toBe('n:1');
    expect(encodeDataTableKey('1')).toBe('s:1');
    expect(encodeDataTableKey(-0)).toBe('n:0');
    expect(encodeDataTableKey(0)).toBe('n:0');
    expect(encodeDataTableKey('')).toBeNull();
    expect(encodeDataTableKey(Number.NaN)).toBeNull();
    expect(encodeDataTableKey(Number.POSITIVE_INFINITY)).toBeNull();
    expect(encodeDataTableKey(true)).toBeNull();
    expect(encodeDataTableKey(null)).toBeNull();
  });

  it('resolves rows through dependency getters', () => {
    const runtime = fakeRuntime({ subjects: ['a', 'b'] });
    expect(evaluateDataTableRows(runtime, 'subjects')).toEqual(['a', 'b']);
    expect(() => evaluateDataTableRows(runtime, '5')).toThrow();
    expect(() => evaluateDataTableRows(runtime, 'missing')).toThrow();
  });

  it('requires the key to depend on item only', () => {
    const runtime = fakeRuntime({});
    const base = {
      rows: ['a'] as LocalValue[],
      columns: [{ label: 'A', value: 'item' }],
      runtime,
    };
    expect(buildDataTableModel({ ...base, keyExpression: 'item' })).toMatchObject({ ok: true });
    expect(buildDataTableModel({ ...base, keyExpression: 'index' })).toEqual({
      ok: false,
      failure: 'key',
    });
    expect(
      buildDataTableModel({ ...base, keyExpression: 'item + suffix' }),
    ).toEqual({ ok: false, failure: 'key' });
  });

  it('rejects duplicate, empty and non-finite keys', () => {
    const runtime = fakeRuntime({});
    const build = (rows: LocalValue[]) =>
      buildDataTableModel({
        rows,
        columns: [{ label: 'A', value: 'item' }],
        keyExpression: 'item',
        runtime,
      });
    expect(build(['same', 'same'])).toEqual({ ok: false, failure: 'key' });
    expect(build([''])).toEqual({ ok: false, failure: 'key' });
    expect(build([Number.NaN])).toEqual({ ok: false, failure: 'rows' });
  });

  it('enforces row, column and max-rows budgets before building cells', () => {
    const runtime = fakeRuntime({});
    const columns = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ label: `C${index}`, value: 'item' }));
    const base = { columns: columns(1), runtime, keyExpression: 'item' };

    expect(buildDataTableModel({ ...base, rows: ['a', 'b', 'c'], maxRows: 2 })).toEqual({
      ok: false,
      failure: 'rows-budget',
    });
    expect(buildDataTableModel({ ...base, rows: ['a'], maxRows: 0 })).toEqual({
      ok: false,
      failure: 'max-rows',
    });
    expect(buildDataTableModel({ ...base, rows: ['a'], maxRows: 1_001 })).toEqual({
      ok: false,
      failure: 'max-rows',
    });
    expect(
      buildDataTableModel({ rows: ['a'], columns: [], runtime, keyExpression: 'item' }),
    ).toEqual({ ok: false, failure: 'columns' });
    expect(
      buildDataTableModel({
        rows: ['a'],
        columns: columns(21),
        runtime,
        keyExpression: 'item',
      }),
    ).toEqual({ ok: false, failure: 'columns' });
  });

  it('enforces the cumulative text budget across the whole table', () => {
    const runtime = fakeRuntime({
      s1: 'a'.repeat(60_000),
      s2: 'b'.repeat(60_000),
    });
    expect(
      buildDataTableModel({
        rows: ['x'],
        columns: [
          { label: 'A', value: 's1' },
          { label: 'B', value: 's2' },
        ],
        keyExpression: 'item',
        runtime,
      }),
    ).toEqual({ ok: false, failure: 'text-budget' });

    expect(
      buildDataTableModel({
        rows: ['x'],
        columns: [{ label: 'ABC', value: 'item' }],
        keyExpression: 'item',
        runtime,
        budget: 3,
      }),
    ).toEqual({ ok: false, failure: 'text-budget' });

    expect(
      buildDataTableModel({
        rows: ['x'],
        columns: [{ label: 'AB', value: 'item' }],
        keyExpression: 'item',
        runtime,
        budget: 6,
      }),
    ).toMatchObject({ ok: true });
  });

  it('isolates cell failures and produces an explicit empty model', () => {
    const runtime = fakeRuntime({});
    const result = buildDataTableModel({
      rows: ['a', 'b'],
      columns: [
        { label: 'Ratio', value: '10 / index' },
        { label: 'Topic', value: 'item' },
      ],
      keyExpression: 'item',
      runtime,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.model.empty).toBe(false);
    expect(result.model.rows[0].cells[0]).toEqual({
      ok: false,
      text: '',
      value: null,
      numeric: null,
    });
    expect(result.model.rows[0].cells[1]).toEqual({
      ok: true,
      text: 'a',
      value: 'a',
      numeric: null,
    });
    expect(result.model.rows[1].cells[0]).toEqual({
      ok: true,
      text: '10',
      value: 10,
      numeric: 10,
    });
    expect(result.model.rows[1].cells[1]).toEqual({
      ok: true,
      text: 'b',
      value: 'b',
      numeric: null,
    });

    const empty = buildDataTableModel({
      rows: [],
      columns: [{ label: 'Topic', value: 'item' }],
      keyExpression: 'item',
      runtime,
    });
    expect(empty).toEqual({
      ok: true,
      model: { columns: ['Topic'], rows: [], empty: true },
    });
  });
});
