import { describe, expect, it } from 'vitest';
import { compileLocal } from '../src/local';
import type { LocalDocument, LocalNode } from '../src/local/types';
import type { LocalValue } from '../src/local/types';
import {
  buildDataTableModel,
  buildDataTablePage,
  cycleDataTableSort,
  dataTableEmptyMessage,
  dataTableNumericColumns,
  dataTableSelectionText,
  dataTableSummaries,
  selectedDataTableRow,
  writeDataTableSelection,
  type DataTableColumnFormat,
  type DataTableColumnSpec,
  type DataTableModel,
  type DataTableSortState,
} from '../src/components/table/data-table-model';
import {
  formatCurrency,
  formatNumber,
  formatPercent,
  formatScientific,
} from '../src/local/evaluation/expression/formatting';

const SUBJECTS = [
  '<multi-select bind="subjects" label="Subjects">',
  '<option value="chemistry">Chemistry</option>',
  '<option value="physics">Physics</option>',
  '</multi-select>',
].join('\n');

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

function all(nodes: LocalNode[]): LocalNode[] {
  return nodes.flatMap((node) => [node, ...all(node.children ?? [])]);
}

function tables(count: number, columns: number, maxRows = 100): string[] {
  return Array.from({ length: count }, (_, index) => [
    `<data-table label="Table ${index}" rows="{{ subjects }}" key="{{ item }}" max-rows="${maxRows}">`,
    ...Array.from({ length: columns }, (_, column) => `<column label="C${column}" value="{{ item }}">`),
    '</data-table>',
  ].join('\n'));
}

describe('data-table compilation', () => {
  it('accepts the canonical generated table and keeps plain nodes only', () => {
    const document = compile([
      SUBJECTS,
      '<data-table label="Selected topics" rows="{{ subjects }}" key="{{ item }}" max-rows="100">',
      '<column label="Topic" value="{{ item }}">',
      "<column label=\"Fee\" value=\"{{ item == 'chemistry' ? 100 : 80 }}\">",
      '<column label="Position" value="{{ index + 1 }}">',
      '</data-table>',
    ].join('\n'));
    const components = all(document.nodes).filter((node) => node.type === 'component');
    expect(components.filter((node) => node.name === 'data-table')).toHaveLength(1);
    expect(components.filter((node) => node.name === 'column')).toHaveLength(3);
    // This is the new syntax, not the legacy Markdown table/chart pipeline.
    expect(document.validations).toBeUndefined();
    expect(() => structuredClone(document)).not.toThrow();
  });

  it('lets row locals shadow same-named globals', () => {
    const document = compile([
      '<number bind="item" label="Item" initial="1" min="0" max="5">',
      SUBJECTS,
      '<data-table label="Rows" rows="{{ subjects }}" key="{{ item }}">',
      "<column label=\"Topic\" value=\"{{ item == 'chemistry' ? 'yes' : 'no' }}\">",
      '</data-table>',
    ].join('\n'));
    expect(all(document.nodes).filter((node) => node.name === 'data-table')).toHaveLength(1);
  });

  it('supports numeric rows and keeps generated values scoped', () => {
    const document = compile([
      '<computed name="nums" value="{{ [1, 2, 3] }}">',
      '<data-table label="Numbers" rows="{{ nums }}" key="{{ item }}">',
      '<column label="Value" value="{{ item + 1 }}">',
      '<column label="Index" value="{{ index }}">',
      '</data-table>',
    ].join('\n'));
    expect(all(document.nodes).filter((node) => node.name === 'data-table')).toHaveLength(1);
    expect(codes([
      '<computed name="nums" value="{{ [1, 2, 3] }}">',
      '<data-table label="Numbers" rows="{{ nums }}" key="{{ item }}">',
      '<column label="All" value="{{ nums }}">',
      '</data-table>',
    ].join('\n'))).toContain('local.data-table.value');
  });

  it('validates table structure and column labels', () => {
    expect(codes([
      SUBJECTS, '<data-table label="Empty" rows="{{ subjects }}" key="{{ item }}">', '</data-table>',
    ].join('\n'))).toContain('local.structure.children');
    expect(codes([
      SUBJECTS, '<data-table label="Wrong" rows="{{ subjects }}" key="{{ item }}"><panel></panel></data-table>',
    ].join('\n'))).toContain('local.structure.children');
    expect(codes([
      SUBJECTS,
      '<data-table label="Too many" rows="{{ subjects }}" key="{{ item }}">',
      ...Array.from({ length: 21 }, (_, index) => `<column label="C${index}" value="{{ item }}">`),
      '</data-table>',
    ].join('\n'))).toContain('local.budget.data-table.columns');
    expect(codes([
      SUBJECTS,
      '<data-table label="No label" rows="{{ subjects }}" key="{{ item }}">',
      '<column label="" value="{{ item }}">',
      '</data-table>',
    ].join('\n'))).toContain('local.data-table.column');
    expect(codes([
      SUBJECTS,
      '<data-table label="{{ item }}" rows="{{ subjects }}" key="{{ item }}">',
      '<column label="C" value="{{ item }}">',
      '</data-table>',
    ].join('\n'))).toContain('local.attribute.static');
    expect(codes([
      SUBJECTS,
      '<data-table label="Interpolated" rows="{{ subjects }}" key="{{ item }}">',
      '<column label="{{ item }}" value="{{ item }}">',
      '</data-table>',
    ].join('\n'))).toContain('local.attribute.static');
    expect(codes([
      SUBJECTS,
      '<data-table label="Empty text" rows="{{ subjects }}" key="{{ item }}" empty="{{ item }}">',
      '<column label="C" value="{{ item }}">',
      '</data-table>',
    ].join('\n'))).toContain('local.attribute.static');
  });

  it('validates rows, value and key expressions', () => {
    const base = (attributes: string, column = '<column label="C" value="{{ item }}">') => [
      SUBJECTS, `<data-table label="T" ${attributes}>`, column, '</data-table>',
    ].join('\n');
    expect(codes(base('key="{{ item }}"'))).toContain('local.attribute.required');
    expect(codes(base('rows="{{ subjects }}"'))).toContain('local.attribute.required');
    expect(codes(base('rows="subjects" key="{{ item }}"'))).toContain('local.data-table.rows');
    expect(codes(base('rows="{{ 3 }}" key="{{ item }}"'))).toContain('local.data-table.rows');
    expect(codes(base('rows="{{ missing }}" key="{{ item }}"'))).toContain('local.binding.unknown');
    expect(codes(base('rows="{{ item }}" key="{{ item }}"'))).toContain('local.binding.unknown');
    expect(codes(base('rows="{{ subjects }}" key="{{ \'fixed\' }}"'))).toContain('local.data-table.key');
    expect(codes(base('rows="{{ subjects }}" key="{{ index }}"'))).toContain('local.data-table.key');
    expect(codes(base("rows=\"{{ subjects }}\" key=\"{{ item + suffix }}\"")))
      .toContain('local.binding.unknown');
    expect(codes([
      '<const name="suffix" value="{{ \'x\' }}">',
      base('rows="{{ subjects }}" key="{{ item + suffix }}"'),
    ].join('\n'))).toContain('local.data-table.key');
    expect(codes(base("rows=\"{{ subjects }}\" key=\"{{ item == 'chemistry' }}\"")))
      .toContain('local.data-table.key');
    expect(codes(base('rows="{{ subjects }}" key="{{ item }}"', '<column label="C" value="{{ subjects }}">')))
      .toContain('local.data-table.value');
    expect(codes(base('rows="{{ subjects }}" key="{{ item }}"', '<column label="C" value="literal">')))
      .toContain('local.data-table.value');
  });

  it('validates max-rows bounds while keeping the default at 100', () => {
    const table = (maxRows: string) => [
      SUBJECTS,
      `<data-table label="T" rows="{{ subjects }}" key="{{ item }}" max-rows="${maxRows}">`,
      '<column label="C" value="{{ item }}">', '</data-table>',
    ].join('\n');
    expect(codes(table('1001'))).toContain('local.attribute.range');
    expect(codes(table('0'))).toContain('local.attribute.type');
    expect(codes(table('1.5'))).toContain('local.attribute.type');
  });

  it('enforces document row and cell budgets including hidden tables', () => {
    const rowCodes = codes([SUBJECTS, '<if when="{{ true }}">', ...tables(21, 1), '</if>'].join('\n'));
    expect(rowCodes).toContain('local.budget.data-table.rows');

    const cellCodes = codes([SUBJECTS, ...tables(11, 10)].join('\n'));
    expect(cellCodes).toContain('local.budget.data-table.cells');
    expect(cellCodes).not.toContain('local.budget.data-table.rows');
  });
});

/* ------------------------------------------------------------------ model */

const noGlobals = {
  evaluate(name: string): LocalValue {
    throw new Error(`Unknown value "${name}"`);
  },
};

function build(
  rows: LocalValue[],
  columns: DataTableColumnSpec[],
  keyExpression = 'item',
): ReturnType<typeof buildDataTableModel> {
  return buildDataTableModel({ rows, columns, keyExpression, runtime: noGlobals });
}

function modelOf(rows: LocalValue[], columns: DataTableColumnSpec[]): DataTableModel {
  const result = build(rows, columns);
  if (!result.ok) throw new Error(result.failure);
  return result.model;
}

function pageOf(
  model: DataTableModel,
  options: Parameters<typeof buildDataTablePage>[1] = {},
) {
  return buildDataTablePage(model, options);
}

const ASC: DataTableSortState = { column: 0, direction: 'asc' };
const DESC: DataTableSortState = { column: 0, direction: 'desc' };

describe('data-table typed cells', () => {
  it('formats typed columns while keeping the raw value and numeric value', () => {
    const model = modelOf([1000.5, 2000], [
      { label: 'Plain', value: 'item' },
      { label: 'Number', value: 'item', format: 'number', digits: 1, locale: 'de-DE' },
      { label: 'Share', value: 'item / 10000', format: 'percent', digits: 2 },
      { label: 'Tiny', value: 'item / 1000000', format: 'scientific', digits: 3 },
      { label: 'Total', value: 'item', format: 'currency', currency: 'USD', digits: 0 },
    ]);

    const first = model.rows[0];
    expect(first.cells[0]).toEqual({
      ok: true,
      text: '1000.5',
      value: 1000.5,
      numeric: 1000.5,
    });
    expect(first.cells[1]).toEqual({
      ok: true,
      text: formatNumber(1000.5, 1, 'de-DE'),
      value: 1000.5,
      numeric: 1000.5,
    });
    expect(first.cells[2].text).toBe(formatPercent(1000.5 / 10000, 2, 'en-US'));
    expect(first.cells[3].text).toBe(formatScientific(1000.5 / 1000000, 3, 'en-US'));
    expect(first.cells[4].text).toBe(formatCurrency(1000.5, 'USD', 0, 'en-US'));
    expect(first.cells.every((cell) => cell.ok)).toBe(true);
    // The formatted text is display-only; every cell keeps its raw number.
    const rawValues = [1000.5, 1000.5, 1000.5 / 10000, 1000.5 / 1000000, 1000.5];
    first.cells.forEach((cell, index) => {
      expect(cell.value).toBe(rawValues[index]);
      expect(cell.numeric).toBe(rawValues[index]);
    });
    expect(model.rows[1].cells[4].text).toBe(formatCurrency(2000, 'USD', 0, 'en-US'));
  });

  it('applies the documented digit defaults and configured currency and locale', () => {
    const model = modelOf([1234.5], [
      { label: 'Number', value: 'item', format: 'number' },
      { label: 'Share', value: '0.125', format: 'percent' },
      { label: 'Tiny', value: 'item', format: 'scientific' },
      { label: 'Total', value: 'item', format: 'currency', currency: 'EUR', locale: 'de-DE' },
    ]);
    const cells = model.rows[0].cells;
    expect(cells[0].text).toBe(formatNumber(1234.5));
    expect(cells[1].text).toBe(formatPercent(0.125));
    expect(cells[2].text).toBe(formatScientific(1234.5));
    expect(cells[3].text).toBe(formatCurrency(1234.5, 'EUR', 2, 'de-DE'));
    expect(cells[0].text).not.toBe('1234.5');
  });

  it('keeps null and empty text as empty cells in formatted columns', () => {
    const model = modelOf([1, 2], [
      { label: 'Null', value: 'item > 1 ? null : item', format: 'number' },
      { label: 'Empty', value: "item > 1 ? '' : item", format: 'number' },
    ]);
    expect(model.rows[0].cells[0]).toMatchObject({ ok: true, text: '1.00', value: 1, numeric: 1 });
    expect(model.rows[0].cells[1]).toMatchObject({ ok: true, text: '1.00', value: 1, numeric: 1 });
    expect(model.rows[1].cells[0]).toEqual({ ok: true, text: '', value: null, numeric: null });
    expect(model.rows[1].cells[1]).toEqual({ ok: true, text: '', value: '', numeric: null });
    expect(dataTableNumericColumns(model)).toEqual([true, true]);
  });

  it('marks one cell as Cannot compute when formatting is incompatible', () => {
    const strings = build(['abc', '12'], [
      { label: 'Topic', value: 'item' },
      { label: 'Amount', value: 'item', format: 'number' },
    ]);
    expect(strings.ok).toBe(true);
    if (!strings.ok) return;
    expect(strings.model.rows).toHaveLength(2);
    expect(strings.model.rows[0].cells[0]).toMatchObject({ ok: true, text: 'abc' });
    expect(strings.model.rows[0].cells[1]).toEqual({
      ok: false,
      text: '',
      value: 'abc',
      numeric: null,
    });
    expect(strings.model.rows[1].cells[1]).toMatchObject({ ok: false, value: '12' });

    const booleanValue = build([10], [
      { label: 'Flag', value: 'item > 5' },
      { label: 'Number', value: 'item > 5', format: 'number' },
    ]);
    expect(booleanValue.ok).toBe(true);
    if (!booleanValue.ok) return;
    expect(booleanValue.model.rows[0].cells[0].text).toBe('true');
    expect(booleanValue.model.rows[0].cells[1]).toMatchObject({ ok: false, value: true });

    const invalidLocale = build([10], [
      { label: 'Number', value: 'item', format: 'number', locale: 'xx-XX' },
    ]);
    expect(invalidLocale.ok).toBe(true);
    if (!invalidLocale.ok) return;
    expect(invalidLocale.model.rows[0].cells[0]).toMatchObject({
      ok: false,
      text: '',
      value: 10,
      numeric: 10,
    });

    const invalidCurrency = build([10], [
      { label: 'Total', value: 'item', format: 'currency', currency: 'usd' },
    ]);
    expect(invalidCurrency.ok).toBe(true);
    if (!invalidCurrency.ok) return;
    expect(invalidCurrency.model.rows[0].cells[0]).toMatchObject({
      ok: false,
      value: 10,
      numeric: 10,
    });
  });

  it('falls back to plain text for an unknown column format', () => {
    const model = modelOf([10], [
      { label: 'Odd', value: 'item', format: 'bogus' as DataTableColumnFormat },
    ]);
    expect(model.rows[0].cells[0]).toEqual({
      ok: true,
      text: '10',
      value: 10,
      numeric: 10,
    });
  });
});

describe('data-table keys and selection', () => {
  it('keeps typed keys plus a scalar key value for the selection text', () => {
    const numbers = modelOf([1, 2], [{ label: 'Value', value: 'item' }]);
    expect(numbers.rows.map((row) => row.key)).toEqual(['n:1', 'n:2']);
    expect(numbers.rows.map((row) => row.keyValue)).toEqual([1, 2]);

    const strings = modelOf(['1', '2'], [{ label: 'Value', value: 'item' }]);
    expect(strings.rows.map((row) => row.key)).toEqual(['s:1', 's:2']);
    expect(strings.rows.map((row) => row.keyValue)).toEqual(['1', '2']);

    // Both key types expose the same public selection text.
    expect(dataTableSelectionText(numbers.rows[0])).toBe('1');
    expect(dataTableSelectionText(strings.rows[0])).toBe('1');
  });

  it('keeps rows stable and raw across column changes and rebuilds', () => {
    const first = modelOf([3, 1, 2], [{ label: 'Value', value: 'item' }]);
    const reformatted = modelOf([3, 1, 2], [
      { label: 'Value', value: 'item', format: 'currency' },
    ]);
    expect(reformatted.rows.map((row) => row.key)).toEqual(['n:3', 'n:1', 'n:2']);
    expect(reformatted.rows.map((row) => row.key)).toEqual(first.rows.map((row) => row.key));
    expect(reformatted.rows.map((row) => row.keyValue)).toEqual([3, 1, 2]);
    expect(reformatted.rows.map((row) => row.cells[0].value)).toEqual([3, 1, 2]);
    expect(reformatted.rows.map((row) => row.cells[0].numeric)).toEqual([3, 1, 2]);
  });

  it('writes the row scalar key and resolves stored selection text', () => {
    const model = modelOf([1, 2], [{ label: 'Value', value: 'item' }]);
    const writes: string[] = [];
    const written = writeDataTableSelection(model.rows[1], (value) => writes.push(value));
    expect(written).toBe('2');
    expect(writes).toEqual(['2']);

    expect(selectedDataTableRow(model, '2')?.key).toBe('n:2');
    expect(selectedDataTableRow(model, '1')?.keyValue).toBe(1);
    expect(selectedDataTableRow(model, '')).toBeNull();
    expect(selectedDataTableRow(model, 'n:2')).toBeNull();
    expect(selectedDataTableRow(model, 'missing')).toBeNull();
  });
});

describe('data-table view state', () => {
  it('summarizes matching raw cells before pagination', () => {
    const columns: DataTableColumnSpec[] = [
      { label: 'Name', value: "'Group ' + string(item % 2)", summary: 'count' },
      { label: 'Amount', value: 'item * 2.5', summary: 'sum', format: 'currency' },
    ];
    const result = buildDataTableModel({ rows: [1, 2, 3], columns, keyExpression: 'item', runtime: { evaluate: () => null } });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const page = buildDataTablePage(result.model, { search: 'Group 1', pageSize: 1, page: 2 });
    expect(page.rows).toHaveLength(1);
    expect(dataTableSummaries(page.filteredRows, columns)).toEqual(['2', '$10.00']);
  });

  it('averages numeric cells only and formats like the column', () => {
    const columns: DataTableColumnSpec[] = [
      {
        label: 'Amount',
        value: "item % 2 == 0 ? 'n/a' : item",
        summary: 'average',
        format: 'currency',
        currency: 'USD',
      },
      {
        label: 'Rounded',
        value: 'item == 2 ? null : item',
        summary: 'average',
        format: 'number',
        digits: 1,
      },
    ];
    const model = modelOf([1, 2, 3, 4], columns);
    // The formatted 'n/a' cells fail and the null cell stays empty; neither
    // takes part in the average.
    expect(model.rows[1].cells[0]).toMatchObject({ ok: false, text: '' });
    expect(model.rows[1].cells[1]).toEqual({ ok: true, text: '', value: null, numeric: null });
    expect(dataTableSummaries(model.rows, columns)).toEqual([
      formatCurrency(2, 'USD', 2),
      formatNumber((1 + 3 + 4) / 3, 1),
    ]);
  });

  it('returns null for an average without numeric cells', () => {
    const amount: DataTableColumnSpec = { label: 'Amount', value: 'item', summary: 'average' };

    const empty = modelOf([], [amount]);
    expect(dataTableSummaries(empty.rows, [amount])).toEqual([null]);

    const text = modelOf(['a', 'b'], [amount]);
    expect(dataTableSummaries(text.rows, [amount])).toEqual([null]);

    const failed = modelOf(['abc', '12'], [{ ...amount, format: 'number' }]);
    expect(dataTableSummaries(failed.rows, [{ ...amount, format: 'number' }])).toEqual([null]);
  });

  it('marks a non-finite average as Cannot compute', () => {
    const columns: DataTableColumnSpec[] = [
      { label: 'Huge', value: 'item', summary: 'average' },
    ];
    const model = modelOf([1e308, 1.5e308], columns);
    expect(dataTableSummaries(model.rows, columns)).toEqual(['']);
  });

  it('keeps sum and count behavior beside average', () => {
    const columns: DataTableColumnSpec[] = [
      { label: 'Sum', value: "item == 2 ? 'n/a' : item", summary: 'sum' },
      { label: 'Count', value: "item == 2 ? 'n/a' : item", summary: 'count' },
      { label: 'Average', value: "item == 2 ? 'n/a' : item", summary: 'average' },
    ];
    const model = modelOf([1, 2, 3], columns);
    // Sum and average ignore the non-numeric text; count includes it.
    expect(dataTableSummaries(model.rows, columns)).toEqual(['4', '3', '2']);
  });
  it('cycles header sorting through ascending, descending and source order', () => {
    expect(cycleDataTableSort(null, 0)).toEqual(ASC);
    expect(cycleDataTableSort(ASC, 0)).toEqual(DESC);
    expect(cycleDataTableSort(DESC, 0)).toBeNull();
    expect(cycleDataTableSort(DESC, 1)).toEqual({ column: 1, direction: 'asc' });
  });

  it('sorts numeric columns by value and other columns by text', () => {
    const numeric = modelOf([10, 2, 1], [{ label: 'Value', value: 'item' }]);
    expect(dataTableNumericColumns(numeric)).toEqual([true]);
    expect(pageOf(numeric, { sort: ASC }).rows.map((row) => row.key))
      .toEqual(['n:1', 'n:2', 'n:10']);
    expect(pageOf(numeric, { sort: DESC }).rows.map((row) => row.key))
      .toEqual(['n:10', 'n:2', 'n:1']);

    const text = modelOf(['10', '2', '1'], [{ label: 'Value', value: 'item' }]);
    expect(dataTableNumericColumns(text)).toEqual([false]);
    expect(pageOf(text, { sort: ASC }).rows.map((row) => row.key))
      .toEqual(['s:1', 's:10', 's:2']);
    expect(pageOf(text, { sort: DESC }).rows.map((row) => row.key))
      .toEqual(['s:2', 's:10', 's:1']);

    // A single non-numeric cell keeps the whole column on text sorting.
    const mixed = modelOf(['9', 'x', '10'], [{ label: 'Value', value: 'item' }]);
    expect(dataTableNumericColumns(mixed)).toEqual([false]);
    expect(pageOf(mixed, { sort: ASC }).rows.map((row) => row.key))
      .toEqual(['s:10', 's:9', 's:x']);
  });

  it('keeps the source order for tied cells in both directions', () => {
    const ties = modelOf(['b', 'a', 'c'], [{ label: 'Same', value: '0' }]);
    expect(pageOf(ties, { sort: ASC }).rows.map((row) => row.key))
      .toEqual(['s:b', 's:a', 's:c']);
    expect(pageOf(ties, { sort: DESC }).rows.map((row) => row.key))
      .toEqual(['s:b', 's:a', 's:c']);
  });

  it('ignores an out-of-range sort column', () => {
    const model = modelOf(['b', 'a'], [{ label: 'Value', value: 'item' }]);
    expect(pageOf(model, { sort: { column: 3, direction: 'asc' } }).sort).toBeNull();
    expect(pageOf(model, { sort: { column: 3, direction: 'asc' } }).rows.map((row) => row.key))
      .toEqual(['s:b', 's:a']);
  });

  it('searches the displayed text case-insensitively', () => {
    const model = modelOf(['alpha', 'beta', 'gamma'], [{ label: 'Value', value: 'item' }]);
    expect(pageOf(model, { search: 'AM' }).rows.map((row) => row.key)).toEqual(['s:gamma']);
    expect(pageOf(model, { search: '  beta  ' }).rows.map((row) => row.key)).toEqual(['s:beta']);
    expect(pageOf(model, { search: '' }).total).toBe(3);
    expect(pageOf(model, { search: 'zzz' })).toMatchObject({ total: 0, rows: [] });

    const formatted = modelOf([1234.5, 50], [
      { label: 'Total', value: 'item', format: 'currency' },
    ]);
    const display = formatCurrency(1234.5);
    expect(pageOf(formatted, { search: '1,234' }).rows.map((row) => row.key))
      .toEqual(['n:1234.5']);
    expect(pageOf(formatted, { search: display }).rows.map((row) => row.key))
      .toEqual(['n:1234.5']);
    expect(pageOf(formatted, { search: '$' }).total).toBe(2);
  });

  it('pages filtered rows and clamps the page', () => {
    const model = modelOf(['a', 'b', 'c', 'd', 'e'], [{ label: 'Value', value: 'item' }]);
    expect(pageOf(model, { pageSize: 2 })).toMatchObject({ total: 5, page: 1, pageCount: 3 });
    expect(pageOf(model, { pageSize: 2 }).rows.map((row) => row.key))
      .toEqual(['s:a', 's:b']);
    expect(pageOf(model, { pageSize: 2, page: 2 }).rows.map((row) => row.key))
      .toEqual(['s:c', 's:d']);
    expect(pageOf(model, { pageSize: 2, page: 3 }).rows.map((row) => row.key))
      .toEqual(['s:e']);
    expect(pageOf(model, { pageSize: 2, page: 99 })).toMatchObject({ page: 3 });
    expect(pageOf(model, { pageSize: 2, page: 0 }).page).toBe(1);
    expect(pageOf(model, { pageSize: 2, page: Number.NaN }).page).toBe(1);
    expect(pageOf(model, { pageSize: null })).toMatchObject({
      total: 5,
      page: 1,
      pageCount: 1,
      pageSize: null,
    });
    expect(pageOf(model, { pageSize: null }).rows).toHaveLength(5);
    expect(pageOf(model, { pageSize: 0 }).pageSize).toBeNull();
    expect(pageOf(model, { pageSize: 2, search: 'e', page: 2 }))
      .toMatchObject({ total: 1, page: 1, pageCount: 1 });
  });
});

/* -------------------------------------------------------------- empty state */

describe('data-table empty state', () => {
  it('charges the custom empty text against the text budget', () => {
    const columns: DataTableColumnSpec[] = [{ label: 'C', value: 'item' }];
    const buildEmpty = (options: { emptyText?: string; budget?: number } = {}) =>
      buildDataTableModel({ rows: [], columns, runtime: noGlobals, ...options });

    // Label 'C' plus the seven-character default no-rows placeholder.
    expect(buildEmpty({ budget: 8 })).toMatchObject({ ok: true });
    expect(buildEmpty({ budget: 7 })).toEqual({ ok: false, failure: 'text-budget' });

    // A non-empty custom text replaces the default charge.
    expect(buildEmpty({ emptyText: 'x'.repeat(10), budget: 10 }))
      .toEqual({ ok: false, failure: 'text-budget' });
    expect(buildEmpty({ emptyText: 'x'.repeat(10), budget: 11 })).toMatchObject({ ok: true });

    // A blank value falls back to the default message charge.
    expect(buildEmpty({ emptyText: '', budget: 8 })).toMatchObject({ ok: true });
  });

  it('keeps the no-matching message for a filtered table', () => {
    const english = (message: string): string => message;
    const chinese = (_message: string, translated: string): string => translated;
    const model = modelOf(['a'], [{ label: 'Value', value: 'item' }]);
    expect(pageOf(model, { search: 'zzz' }).total).toBe(0);
    expect(dataTableEmptyMessage(model, 'Nothing here', english)).toBe('No matching results');
    expect(dataTableEmptyMessage(model, undefined, chinese)).toBe('没有匹配结果');

    const empty = modelOf([], [{ label: 'Value', value: 'item' }]);
    expect(dataTableEmptyMessage(empty, 'Nothing here', english)).toBe('Nothing here');
    expect(dataTableEmptyMessage(empty, undefined, english)).toBe('No rows');
    expect(dataTableEmptyMessage(empty, undefined, chinese)).toBe('没有数据');
    expect(dataTableEmptyMessage(empty, '', english)).toBe('No rows');
  });
});
