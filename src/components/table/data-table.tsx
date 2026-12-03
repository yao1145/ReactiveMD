import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { LocalRenderIssue } from '../../react/rendering/document/render-issue';
import {
  readComponentExpressionDependency,
  type LocalComponentContext,
  type LocalComponentContent,
} from '../../react/component-api';
import {
  FieldError,
  useAuthorComponentRoot,
  DEFAULT_LOCAL_DATA_TABLE_ROWS,
  MAX_LOCAL_DATA_TABLE_COLUMNS,
  MAX_LOCAL_DATA_TABLE_ROWS,
  boolAttr,
  textAttr,
  useComponentView,
  useResetToken,
  useWriter,
} from '../../react/component-utils';
import { DataTableFailureError, type DataTableFailure } from './data-table-model';
import { createTransformStage, currentTransformStage, withTransformStage } from '../../local/evaluation/expression/transform-budget';
import {
  DATA_TABLE_ALIGNMENTS,
  buildDataTableModel,
  buildDataTablePage,
  cycleDataTableSort,
  dataTableEmptyMessage,
  dataTableFailureMessage,
  dataTableSelectionText,
  dataTableSummaries,
  evaluateDataTableRows,
  isDataTableColumnFormat,
  selectedDataTableRow,
  writeDataTableSelection,
  type DataTableAlign,
  type DataTableBuildResult,
  type DataTableColumnSpec,
  type DataTableSortState,
} from './data-table-model';

export * from './data-table-model';

/* -------------------------------------------------------------- component */

const FULL_EXPRESSION = /^\s*\{\{([\s\S]*)\}\}\s*$/;
const MAX_COLUMN_DIGITS = 20;

function fullExpression(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const match = FULL_EXPRESSION.exec(raw);
  const source = match ? match[1].trim() : '';
  return source === '' ? null : source;
}

function isIgnorableChild(node: LocalComponentContent): boolean {
  return (
    node.kind === 'comment'
    || (node.kind === 'text' && node.text.trim() === '')
    || (node.kind === 'paragraph' && node.children.length === 0 && node.text.trim() === '')
  );
}

type ColumnFormatMetadata = Pick<
  DataTableColumnSpec,
  'format' | 'digits' | 'currency' | 'locale'
>;

function isDataTableAlign(value: unknown): value is DataTableAlign {
  return typeof value === 'string'
    && (DATA_TABLE_ALIGNMENTS as readonly string[]).includes(value);
}

/** Read the optional display format of one projected `<column>` child. */
function columnFormatMetadata(child: LocalComponentContent): ColumnFormatMetadata {
  const metadata: ColumnFormatMetadata = {};
  const format = child.props.format;
  if (isDataTableColumnFormat(format) && format !== 'plain') metadata.format = format;
  const digits = child.props.digits;
  if (
    typeof digits === 'number'
    && Number.isInteger(digits)
    && digits >= 0
    && digits <= MAX_COLUMN_DIGITS
  ) {
    metadata.digits = digits;
  }
  const currency = child.props.currency;
  if (typeof currency === 'string' && currency.trim() !== '' && currency.trim() !== 'USD') {
    metadata.currency = currency.trim();
  }
  const locale = child.props.locale;
  if (typeof locale === 'string' && locale.trim() !== '' && locale.trim() !== 'en-US') {
    metadata.locale = locale.trim();
  }
  return metadata;
}

interface ParsedDataTable {
  label: string;
  rows: string;
  key: string;
  maxRows: number;
  /** Table-wide static alignment; the model default is `center`. */
  align: DataTableAlign;
  /** Raw dynamic per-row alignment expression, when authored. */
  rowAlign?: string;
  columns: DataTableColumnSpec[];
}

type ParseResult =
  | { ok: true; table: ParsedDataTable }
  | { ok: false; failure: DataTableFailure };

function parseDataTable(context: LocalComponentContext): ParseResult {
  const label = textAttr(context, 'label', '').trim();
  if (label === '') return { ok: false, failure: 'label' };

  const rows = fullExpression(context.content.attrs.rows);
  if (!rows) return { ok: false, failure: 'rows' };
  const key = fullExpression(context.content.attrs.key);
  if (!key) return { ok: false, failure: 'key' };

  const rawMax = context.content.attrs['max-rows'];
  let maxRows = DEFAULT_LOCAL_DATA_TABLE_ROWS;
  if (rawMax !== undefined) {
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(rawMax.trim())) {
      return { ok: false, failure: 'max-rows' };
    }
    maxRows = Number(rawMax.trim());
    if (
      !Number.isSafeInteger(maxRows)
      || maxRows <= 0
      || maxRows > MAX_LOCAL_DATA_TABLE_ROWS
    ) {
      return { ok: false, failure: 'max-rows' };
    }
  }

  const align = isDataTableAlign(context.props.align) ? context.props.align : 'center';
  // `row-align` is a scoped expression prop: the resolved prop value is
  // unusable outside a row, so read the authored literal instead.
  const rowAlign = fullExpression(context.content.attrs['row-align']) ?? undefined;

  const children = context.content.children.filter((child) => !isIgnorableChild(child));
  const columns: DataTableColumnSpec[] = [];
  for (const child of children) {
    const columnChildren = child.children.filter((item) => !isIgnorableChild(item));
    if (
      child.kind !== 'component'
      || child.name !== 'column'
      || columnChildren.length > 0
    ) {
      return { ok: false, failure: 'columns' };
    }
    const columnLabel = (child.attrs.label ?? '').trim();
    const value = fullExpression(child.attrs.value);
    if (columnLabel === '' || !value) return { ok: false, failure: 'columns' };
    const summary = child.props.summary;
    const columnAlign = child.props.align;
    columns.push({
      label: columnLabel, value, ...columnFormatMetadata(child),
      ...(summary === 'sum' || summary === 'average' || summary === 'count' ? { summary } : {}),
      ...(isDataTableAlign(columnAlign) ? { align: columnAlign } : {}),
    });
  }
  if (columns.length < 1 || columns.length > MAX_LOCAL_DATA_TABLE_COLUMNS) {
    return { ok: false, failure: 'columns' };
  }

  return {
    ok: true,
    table: {
      label, rows, key, maxRows, align,
      ...(rowAlign !== undefined ? { rowAlign } : {}),
      columns,
    },
  };
}

function pageSizeAttr(context: LocalComponentContext): number | null {
  const value = context.props['page-size'];
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

export function DataTableView(context: LocalComponentContext): ReactNode {
  const authorRoot = useAuthorComponentRoot(context);
  const view = useComponentView(context);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<DataTableSortState | null>(null);
  const [page, setPage] = useState(1);
  const { write, error } = useWriter(context);
  useResetToken(context, () => {
    setSearch('');
    setSort(null);
    setPage(1);
  });

  const parsed = useMemo(() => parseDataTable(context), [context]);
  const emptyText = textAttr(context, 'empty', '').trim();
  const result = useMemo((): DataTableBuildResult | null => {
    if (!parsed.ok) return null;
    const runtime = {
      evaluate: (name: string) => readComponentExpressionDependency(context.runtime, name),
    };
    const stage = currentTransformStage() ?? createTransformStage();
    return withTransformStage(stage, () => {
      try {
        const rows = evaluateDataTableRows(runtime, parsed.table.rows, stage);
        return buildDataTableModel({
          rows,
          columns: parsed.table.columns,
          keyExpression: parsed.table.key,
          maxRows: parsed.table.maxRows,
          ...(emptyText !== '' ? { emptyText } : {}),
          ...(parsed.table.rowAlign !== undefined ? { rowAlign: parsed.table.rowAlign } : {}),
          runtime,
          stage,
        });
      } catch (cause) {
        const failure = cause instanceof DataTableFailureError ? cause.failure : 'rows';
        return { ok: false, failure };
      }
    });
  }, [context, parsed, emptyText]);

  const interactive = view.mode !== 'static';
  const searchable = interactive && boolAttr(context, 'searchable', false);
  const sortable = interactive && boolAttr(context, 'sortable', false);
  const selectable = context.content.attrs.bind !== undefined
    || context.content.attrs.initial !== undefined;
  const model = result?.ok ? result.model : null;
  const pageView = model
    ? buildDataTablePage(model, {
        search: searchable ? search : '',
        sort: sortable ? sort : null,
        page,
        pageSize: interactive ? pageSizeAttr(context) : null,
      })
    : null;
  const visiblePage = pageView === null ? null : pageView.page;

  // Reactive data changes can shrink the page list; keep the state in step with
  // the clamped page the reader actually sees.
  useEffect(() => {
    if (visiblePage !== null && visiblePage !== page) setPage(visiblePage);
  }, [visiblePage, page]);

  if (!parsed.ok) {
    const message = dataTableFailureMessage(view.t, parsed.failure);
    return (
      <LocalRenderIssue message={message}>
        <div {...authorRoot()} className="local-error local-data-table-error" role="alert">{message}</div>
      </LocalRenderIssue>
    );
  }
  if (!result || !result.ok || model === null || pageView === null) {
    const failure = result && !result.ok ? result.failure : 'rows';
    const message = dataTableFailureMessage(view.t, failure);
    return (
      <LocalRenderIssue message={message}>
        <div {...authorRoot()} className="local-error local-data-table-error" role="alert">{message}</div>
      </LocalRenderIssue>
    );
  }

  const selectedRow = selectable
    ? selectedDataTableRow(model, (() => {
        try {
          const stored = context.bindings.value.get();
          return typeof stored === 'string' ? stored : '';
        } catch {
          return '';
        }
      })())
    : null;
  const columnCount = model.columns.length + (selectable ? 1 : 0);
  const totalPages = pageView.pageCount;
  const summaries = dataTableSummaries(pageView.filteredRows, parsed.table.columns);
  const summaryLabel = view.t('Summary', '汇总');

  // Header and summary cells use column > table; body cells insert the dynamic
  // per-row value between them. Selection stays centered everywhere.
  const tableAlign = parsed.table.align;
  const columnAlign = (index: number): DataTableAlign =>
    parsed.table.columns[index]?.align ?? tableAlign;
  const bodyAlign = (index: number, rowAlign: DataTableAlign | null): DataTableAlign =>
    parsed.table.columns[index]?.align ?? rowAlign ?? tableAlign;

  const changeSort = (column: number) => {
    setPage(1);
    setSort((current) => cycleDataTableSort(current, column));
  };

  const sortAria = (column: number): 'ascending' | 'descending' | 'none' => {
    if (!sort || sort.column !== column) return 'none';
    return sort.direction === 'asc' ? 'ascending' : 'descending';
  };

  return (
    <div {...authorRoot()} className="md-table-scroll local-data-table-scroll" data-local-data-table="">
      {searchable ? (
        <label className="local-visual-search">
          <span>{view.t('Search', '搜索')}</span>
          <input
            type="search"
            value={search}
            placeholder={view.t('Search all columns', '搜索所有列')}
            aria-label={view.t(`Search ${parsed.table.label}`, `搜索${parsed.table.label}`)}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
        </label>
      ) : null}
      <table className="md-table local-data-table" aria-label={parsed.table.label}>
        <thead>
          <tr>
            {selectable ? (
              <th scope="col" data-align="center" className="local-visual-select-column">
                <span className="local-visual-sr-only">{view.t('Select', '选择')}</span>
              </th>
            ) : null}
            {model.columns.map((label, index) => (
              <th
                key={`column-${index}`}
                scope="col"
                data-align={columnAlign(index)}
                aria-sort={sortable ? sortAria(index) : undefined}
                className={pageView.numericColumns[index] ? 'is-numeric' : undefined}
              >
                {sortable ? (
                  <button
                    type="button"
                    className={`local-visual-sort-button${
                      sort && sort.column === index ? ' is-sorted' : ''
                    }`}
                    data-rmd-appearance="custom"
                    onClick={() => changeSort(index)}
                    title={view.t(
                      'Click to cycle ascending, descending and original order',
                      '点击切换升序、降序和原始顺序',
                    )}
                  >
                    {label}
                    {sort && sort.column === index ? (
                      <span className="local-visual-sort-marker" aria-hidden="true">
                        {sort.direction === 'asc' ? '▲' : '▼'}
                      </span>
                    ) : null}
                  </button>
                ) : (
                  label
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {model.empty || pageView.total === 0 ? (
            <tr>
              <td className="local-data-table-empty" data-align="center" colSpan={columnCount}>
                {dataTableEmptyMessage(model, emptyText, view.t)}
              </td>
            </tr>
          ) : (
            pageView.rows.map((row) => {
              const selected = selectedRow !== null && selectedRow.key === row.key;
              const selectionText = dataTableSelectionText(row);
              return (
                <tr
                  key={row.key}
                  className={selected ? 'is-selected' : undefined}
                  data-state={selected ? 'selected' : undefined}
                >
                  {selectable ? (
                    <td className="local-visual-select-cell" data-align="center">
                      {interactive ? (
                        <button
                          type="button"
                          className={`local-visual-select-button${selected ? ' is-selected' : ''}`}
                          data-rmd-appearance="custom"
                          aria-pressed={selected}
                          aria-label={view.t(
                            `Select row ${selectionText}`,
                            `选择行 ${selectionText}`,
                          )}
                          title={view.t(
                            `Select row ${selectionText}`,
                            `选择行 ${selectionText}`,
                          )}
                          onClick={() => writeDataTableSelection(row, write)}
                        >
                          <span aria-hidden="true">{selected ? '●' : '○'}</span>
                        </button>
                      ) : (
                        <span
                          className={`local-visual-select-button${selected ? ' is-selected' : ''}`}
                          aria-hidden="true"
                        >
                          {selected ? '●' : '○'}
                        </span>
                      )}
                    </td>
                  ) : null}
                  {row.cells.map((cell, index) => (
                    <td
                      key={`cell-${index}`}
                      data-align={bodyAlign(index, row.align ?? null)}
                      className={pageView.numericColumns[index] ? 'is-numeric' : undefined}
                    >
                      {cell.ok ? (
                        cell.text
                      ) : (
                        <LocalRenderIssue message={view.t('Cannot compute', '无法计算')}>
                          <span className="local-error local-data-table-cell-error">{view.t('Cannot compute', '无法计算')}</span>
                        </LocalRenderIssue>
                      )}
                    </td>
                  ))}
                </tr>
              );
            })
          )}
        </tbody>
        {summaries.some(value => value !== null) ? (
          <tfoot>
            <tr>
              {selectable ? <th scope="row" data-align="center">{summaryLabel}</th> : null}
              {summaries.map((value, index) => {
                const contents = value === ''
                  ? <LocalRenderIssue message={view.t('Cannot compute', '无法计算')}>
                      <span className="local-error">{view.t('Cannot compute', '无法计算')}</span>
                    </LocalRenderIssue>
                  : value;
                return index === 0 && !selectable ? (
                  <th key={index} scope="row" data-align={columnAlign(0)}>
                    {summaryLabel}{value !== null ? <> {contents}</> : null}
                  </th>
                ) : <td key={index} data-align={columnAlign(index)}>{contents}</td>;
              })}
            </tr>
          </tfoot>
        ) : null}
      </table>
      {totalPages > 1 ? (
        <nav className="local-visual-pagination" aria-label={view.t('Table pagination', '表格分页')}>
          <button
            type="button"
            className="md-button md-button-secondary"
            disabled={pageView.page <= 1}
            onClick={() => setPage(Math.max(1, pageView.page - 1))}
          >
            {view.t('Previous', '上一页')}
          </button>
          <span>
            {view.t(
              `Page ${pageView.page} of ${totalPages} · ${pageView.total} rows`,
              `第 ${pageView.page} / ${totalPages} 页 · 共 ${pageView.total} 行`,
            )}
          </span>
          <button
            type="button"
            className="md-button md-button-secondary"
            disabled={pageView.page >= totalPages}
            onClick={() => setPage(Math.min(totalPages, pageView.page + 1))}
          >
            {view.t('Next', '下一页')}
          </button>
        </nav>
      ) : null}
      <FieldError message={error} />
    </div>
  );
}
