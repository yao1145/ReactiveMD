import type { LocalValue } from '../../contracts/runtime-types';
import {
  DEFAULT_LOCAL_DATA_TABLE_ROWS,
  MAX_LOCAL_DATA_TABLE_COLUMNS,
  MAX_LOCAL_DATA_TABLE_ROWS,
  MAX_LOCAL_VALUE_CHARACTERS,
} from '../../contracts/limits';
import {
  compileExpression,
  createTransformStage,
  type LocalExpression,
  type TransformStage,
} from '../../local/evaluation/expression/compile';
import { generatedRowKey } from '../../local/evaluation/choice-values';
import {
  formatCurrency,
  formatNumber,
  formatPercent,
  formatScientific,
} from '../../local/evaluation/expression/formatting';

type Localize = (english: string, chinese: string) => string;

/* --------------------------------------------------------------- failures */

export type DataTableFailure =
  | 'label'
  | 'columns'
  | 'max-rows'
  | 'rows'
  | 'rows-budget'
  | 'key'
  | 'text-budget';

export class DataTableFailureError extends Error {
  readonly failure: DataTableFailure;

  constructor(failure: DataTableFailure) {
    super(failure);
    this.name = 'DataTableFailureError';
    this.failure = failure;
  }
}

/* ------------------------------------------------------------------- types */

/** Display formats a generated column may declare. `plain` keeps source text. */
export const DATA_TABLE_COLUMN_FORMATS = [
  'plain',
  'number',
  'percent',
  'scientific',
  'currency',
] as const;

export type DataTableColumnFormat = (typeof DATA_TABLE_COLUMN_FORMATS)[number];

/** Cell alignment for generated tables. `center` is the default. */
export const DATA_TABLE_ALIGNMENTS = ['left', 'center', 'right'] as const;

export type DataTableAlign = (typeof DATA_TABLE_ALIGNMENTS)[number];

/** A raw scalar kept alongside the display text for later chart consumption. */
export type DataTableCellValue = string | number | boolean | null;

export interface DataTableCell {
  /** False when evaluation or formatting failed; `text` stays empty. */
  ok: boolean;
  /** Display text: formatted for typed columns, plain otherwise. */
  text: string;
  /** Raw scalar value; never the formatted text. */
  value: DataTableCellValue;
  /** Finite numeric value when the raw value is a number, otherwise null. */
  numeric: number | null;
}

export interface DataTableRow {
  /** Internal encoded identity used as the React key and duplicate guard. */
  key: string;
  /** Scalar key exposed through the selection binding text. */
  keyValue: string | number;
  cells: DataTableCell[];
  /** Row-level alignment from the dynamic `row-align` expression, when valid. */
  align?: DataTableAlign | null;
}

export interface DataTableColumnSpec {
  label: string;
  value: string;
  summary?: 'sum' | 'average' | 'count';
  /** Static column alignment; overrides the row and table alignment. */
  align?: DataTableAlign;
  /** Defaults to `plain`. Unknown values fall back to plain text. */
  format?: DataTableColumnFormat;
  /** Fraction digit count, 0-20; each format applies its own default. */
  digits?: number;
  /** Three-letter uppercase currency code for `currency`; defaults to USD. */
  currency?: string;
  /** Supported `Intl` locale; defaults to en-US. */
  locale?: string;
}

export interface DataTableModel {
  columns: string[];
  rows: DataTableRow[];
  empty: boolean;
}

export type DataTableBuildResult =
  | { ok: true; model: DataTableModel }
  | { ok: false; failure: DataTableFailure };

export interface DataTableBuildOptions {
  readonly rows: readonly LocalValue[];
  readonly columns: readonly DataTableColumnSpec[];
  /** Required for selection tables; generated charts omit it and key by index. */
  readonly keyExpression?: string;
  /** Dynamic per-row alignment expression; evaluated with `item` and `index`. */
  readonly rowAlign?: string;
  /**
   * Author text for the empty-state cell of a genuinely empty data source.
   * Charged against the text budget instead of the default no-rows message.
   */
  readonly emptyText?: string;
  readonly runtime: { evaluate(expression: string): LocalValue };
  readonly maxRows?: number;
  readonly budget?: number;
  /**
   * Shared transform stage for every expression this build evaluates. Omitted
   * creates one for the call so a standalone build keeps the stage limit.
   */
  readonly stage?: TransformStage;
}

/* -------------------------------------------------------------- formatting */

/** Display a numeric value with a generated column format; null for plain. */
export function formatDataTableNumber(value: number, spec: DataTableColumnSpec): string | null {
  const format = spec.format && spec.format !== 'plain' ? spec.format : null;
  if (format === null) return null;
  try {
    return formatNumericCell(format, value, spec);
  } catch {
    return null;
  }
}

const DEFAULT_FORMAT_DIGITS: Record<Exclude<DataTableColumnFormat, 'plain'>, number> = {
  number: 2,
  percent: 0,
  scientific: 2,
  currency: 2,
};

export function isDataTableColumnFormat(value: unknown): value is DataTableColumnFormat {
  return typeof value === 'string'
    && (DATA_TABLE_COLUMN_FORMATS as readonly string[]).includes(value);
}

function formatNumericCell(
  format: Exclude<DataTableColumnFormat, 'plain'>,
  value: number,
  spec: DataTableColumnSpec,
): string {
  const digits = spec.digits ?? DEFAULT_FORMAT_DIGITS[format];
  const locale = spec.locale ?? 'en-US';
  switch (format) {
    case 'number':
      return formatNumber(value, digits, locale);
    case 'percent':
      return formatPercent(value, digits, locale);
    case 'scientific':
      return formatScientific(value, digits, locale);
    case 'currency':
      return formatCurrency(value, spec.currency ?? 'USD', digits, locale);
  }
}

/* ----------------------------------------------------------------- helpers */

function scalarText(value: LocalValue): string | null {
  if (value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return null;
}

interface EncodedDataTableKey {
  key: string;
  keyValue: string | number;
}

function encodeKey(value: LocalValue): EncodedDataTableKey | null {
  if (typeof value === 'string') {
    return value === '' ? null : { key: `s:${value}`, keyValue: value };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const keyValue = value === 0 ? 0 : value;
    return { key: `n:${keyValue}`, keyValue };
  }
  return null;
}

export function encodeDataTableKey(value: LocalValue): string | null {
  return encodeKey(value)?.key ?? null;
}

/** Public selection text for one row: the scalar key as a string. */
export function dataTableSelectionText(row: DataTableRow): string {
  return generatedRowKey(row.keyValue) ?? '';
}

/** Write a row's scalar key through the selection binding. */
export function writeDataTableSelection(
  row: DataTableRow,
  write: (value: string) => void,
): string {
  const value = dataTableSelectionText(row);
  write(value);
  return value;
}

/** Resolve the stored selection text to one row; unknown text selects nothing. */
export function selectedDataTableRow(
  model: DataTableModel,
  stored: string,
): DataTableRow | null {
  if (stored === '') return null;
  return model.rows.find((row) => dataTableSelectionText(row) === stored) ?? null;
}

function scopedEnvironment(
  runtime: { evaluate(expression: string): LocalValue },
  dependencies: readonly string[],
  locals: Record<string, LocalValue>,
): Record<string, LocalValue> {
  const environment: Record<string, LocalValue> = { ...locals };
  for (const name of dependencies) {
    if (Object.hasOwn(locals, name)) continue;
    Object.defineProperty(environment, name, {
      enumerable: true,
      configurable: true,
      get() {
        return runtime.evaluate(name);
      },
    });
  }
  return environment;
}

function rowArrayProblem(rows: readonly LocalValue[]): DataTableFailure | null {
  if (rows.length === 0) return null;
  const first = typeof rows[0];
  if (first !== 'string' && first !== 'number') return 'rows';
  for (const item of rows) {
    if (typeof item !== first) return 'rows';
    if (typeof item === 'number' && !Number.isFinite(item)) return 'rows';
  }
  return null;
}

export function evaluateDataTableRows(
  runtime: { evaluate(expression: string): LocalValue },
  expression: string,
  stage?: TransformStage,
): LocalValue[] {
  let compiled: LocalExpression;
  try {
    compiled = compileExpression(expression);
  } catch {
    throw new DataTableFailureError('rows');
  }
  // A caller-provided stage keeps the rows expression inside the table's (or
  // the document render's) shared transform budget.
  let value: LocalValue;
  try {
    value = compiled.evaluate(
      scopedEnvironment(runtime, compiled.dependencies, {}),
      stage ?? createTransformStage(),
    );
  } catch {
    throw new DataTableFailureError('rows');
  }
  if (!Array.isArray(value)) throw new DataTableFailureError('rows');
  const problem = rowArrayProblem(value);
  if (problem) throw new DataTableFailureError(problem);
  return value;
}

/* ------------------------------------------------------------------ build */

export function buildDataTableModel(options: DataTableBuildOptions): DataTableBuildResult {
  const { rows, columns, keyExpression, runtime } = options;
  const maxRows = options.maxRows ?? DEFAULT_LOCAL_DATA_TABLE_ROWS;
  const budget = options.budget ?? MAX_LOCAL_VALUE_CHARACTERS;
  // One stage spans key, row-align and every cell evaluation so transform work
  // accumulates across cells; a caller-provided stage joins the outer budget.
  const stage = options.stage ?? createTransformStage();

  if (
    !Number.isSafeInteger(maxRows)
    || maxRows <= 0
    || maxRows > MAX_LOCAL_DATA_TABLE_ROWS
  ) {
    return { ok: false, failure: 'max-rows' };
  }
  if (columns.length < 1 || columns.length > MAX_LOCAL_DATA_TABLE_COLUMNS) {
    return { ok: false, failure: 'columns' };
  }
  const rowsProblem = rowArrayProblem(rows);
  if (rowsProblem) return { ok: false, failure: rowsProblem };
  if (rows.length > maxRows) return { ok: false, failure: 'rows-budget' };

  let keyed: LocalExpression | null = null;
  if (keyExpression !== undefined) {
    try {
      keyed = compileExpression(keyExpression);
    } catch {
      return { ok: false, failure: 'key' };
    }
    const keyDependencies = keyed.dependencies;
    if (keyDependencies.length !== 1 || keyDependencies[0] !== 'item') {
      return { ok: false, failure: 'key' };
    }
  }

  const compiledColumns = columns.map((column) => {
    try {
      return { spec: column, expression: compileExpression(column.value) };
    } catch {
      return { spec: column, expression: null };
    }
  });

  let rowAlignment: LocalExpression | null = null;
  if (options.rowAlign !== undefined) {
    try {
      rowAlignment = compileExpression(options.rowAlign);
    } catch {
      rowAlignment = null;
    }
  }
  const rowAlign = (locals: Record<string, LocalValue>): DataTableAlign | null => {
    if (!rowAlignment) return null;
    try {
      const value = rowAlignment.evaluate(
        scopedEnvironment(runtime, rowAlignment.dependencies, locals),
        stage,
      );
      return typeof value === 'string' && (DATA_TABLE_ALIGNMENTS as readonly string[]).includes(value)
        ? value as DataTableAlign
        : null;
    } catch {
      return null;
    }
  };

  let textLength = 0;
  for (const column of columns) textLength += column.label.length;
  if (rows.length === 0) {
    const emptyText = options.emptyText;
    textLength += emptyText !== undefined && emptyText !== ''
      ? emptyText.length
      : Math.max('No rows'.length, '没有数据'.length);
  }
  if (textLength > budget) return { ok: false, failure: 'text-budget' };

  const charge = (length: number): void => {
    textLength += length;
    if (textLength > budget) throw new DataTableFailureError('text-budget');
  };
  const errorTextLength = Math.max('Cannot compute'.length, '无法计算'.length);
  const errorCell = (): DataTableCell =>
    ({ ok: false, text: '', value: null, numeric: null });

  const seen = new Set<string>();
  const modelRows: DataTableRow[] = [];

  try {
    for (let index = 0; index < rows.length; index += 1) {
      const item = rows[index];
      const locals: Record<string, LocalValue> = { item, index };

      const encoded: EncodedDataTableKey | null = keyed === null
        ? { key: `i:${index}`, keyValue: index }
        : (() => {
          try {
            return encodeKey(keyed.evaluate(locals, stage));
          } catch {
            return null;
          }
        })();
      if (encoded === null) return { ok: false, failure: 'key' };
      if (keyed !== null) {
        if (seen.has(encoded.key)) return { ok: false, failure: 'key' };
        charge(encoded.key.length);
        seen.add(encoded.key);
      }

      const cells: DataTableCell[] = [];
      for (const column of compiledColumns) {
        if (!column.expression) {
          charge(errorTextLength);
          cells.push(errorCell());
          continue;
        }
        let value: LocalValue;
        try {
          value = column.expression.evaluate(
            scopedEnvironment(runtime, column.expression.dependencies, locals),
            stage,
          );
        } catch {
          charge(errorTextLength);
          cells.push(errorCell());
          continue;
        }
        const plain = scalarText(value);
        if (plain === null) {
          charge(errorTextLength);
          cells.push(errorCell());
          continue;
        }
        const numeric = typeof value === 'number' && Number.isFinite(value) ? value : null;
        const format = isDataTableColumnFormat(column.spec.format) ? column.spec.format : 'plain';
        let text = plain;
        if (format !== 'plain') {
          if (value === null || value === '') {
            // Null and empty text stay empty cells; only incompatible non-empty
            // values are formatting errors.
            cells.push({ ok: true, text: '', value: value as DataTableCellValue, numeric: null });
            continue;
          }
          if (numeric === null) {
            // Formatting is display-only: keep the raw value, mark the cell.
            charge(errorTextLength);
            cells.push({
              ok: false,
              text: '',
              value: value as DataTableCellValue,
              numeric: null,
            });
            continue;
          }
          try {
            text = formatNumericCell(format, numeric, column.spec);
          } catch {
            charge(errorTextLength);
            cells.push({
              ok: false,
              text: '',
              value: value as DataTableCellValue,
              numeric,
            });
            continue;
          }
        }
        charge(text.length);
        cells.push({ ok: true, text, value: value as DataTableCellValue, numeric });
      }

      const align = rowAlign(locals);
      modelRows.push({
        key: encoded.key,
        keyValue: encoded.keyValue,
        cells,
        ...(align ? { align } : {}),
      });
    }
  } catch (error) {
    if (error instanceof DataTableFailureError) {
      return { ok: false, failure: error.failure };
    }
    return { ok: false, failure: 'rows' };
  }

  return {
    ok: true,
    model: {
      columns: columns.map((column) => column.label),
      rows: modelRows,
      empty: rows.length === 0,
    },
  };
}

/* ------------------------------------------------------------------- view */

export interface DataTableSortState {
  readonly column: number;
  readonly direction: 'asc' | 'desc';
}

export interface DataTablePageOptions {
  /** Case-insensitive search over computed cell display text. */
  readonly search?: string;
  readonly sort?: DataTableSortState | null;
  /** One-based page number; clamped to the available pages. */
  readonly page?: number;
  /** Positive integer page size; null or undefined disables paging. */
  readonly pageSize?: number | null;
}

export interface DataTablePage {
  /** Rows on the current page after search and sort. */
  readonly rows: DataTableRow[];
  /** All matched rows in source order, before sorting and pagination. */
  readonly filteredRows: readonly DataTableRow[];
  /** True when every non-empty computed cell of the column holds a finite number. */
  readonly numericColumns: boolean[];
  /** Row count after search and before paging. */
  readonly total: number;
  /** Clamped, one-based page number. */
  readonly page: number;
  readonly pageCount: number;
  readonly pageSize: number | null;
  readonly sort: DataTableSortState | null;
  readonly searching: boolean;
}

function compareCodePoints(left: string, right: string): number {
  const a = Array.from(left);
  const b = Array.from(right);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (a[index].codePointAt(0) ?? 0) - (b[index].codePointAt(0) ?? 0);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

function cellText(cell: DataTableCell | undefined): string {
  return cell?.ok ? cell.text : '';
}

function cellNumber(cell: DataTableCell | undefined): number {
  return cell?.ok && cell.numeric !== null ? cell.numeric : Number.NEGATIVE_INFINITY;
}

export function dataTableNumericColumns(model: DataTableModel): boolean[] {
  return model.columns.map((_label, column) => {
    let seen = false;
    for (const row of model.rows) {
      const cell = row.cells[column];
      if (!cell || !cell.ok || cell.text === '') continue;
      if (cell.numeric === null) return false;
      seen = true;
    }
    return seen;
  });
}

/** Cycle one header through ascending, descending and source order. */
export function cycleDataTableSort(
  current: DataTableSortState | null,
  column: number,
): DataTableSortState | null {
  if (!current || current.column !== column) return { column, direction: 'asc' };
  if (current.direction === 'asc') return { column, direction: 'desc' };
  return null;
}

export function buildDataTablePage(
  model: DataTableModel,
  options: DataTablePageOptions = {},
): DataTablePage {
  const numericColumns = dataTableNumericColumns(model);
  const query = (options.search ?? '').trim().toLowerCase();
  const searching = query !== '';
  const filtered = searching
    ? model.rows.filter((row) =>
        row.cells.some((cell) => cell.ok && cell.text.toLowerCase().includes(query)))
    : model.rows;

  const requested = options.sort;
  const sort = requested
    && Number.isInteger(requested.column)
    && requested.column >= 0
    && requested.column < model.columns.length
    ? requested
    : null;
  let ordered = filtered;
  if (sort) {
    const column = sort.column;
    const numeric = numericColumns[column] === true;
    const direction = sort.direction === 'desc' ? -1 : 1;
    // The source position breaks ties in both directions, so rows keep their
    // authored order when the compared cells are equal.
    ordered = filtered
      .map((row, position) => ({ row, position }))
      .sort((left, right) => {
        const a = cellNumber(left.row.cells[column]);
        const b = cellNumber(right.row.cells[column]);
        const result = numeric
          ? a === b ? 0 : a < b ? -1 : 1
          : compareCodePoints(cellText(left.row.cells[column]), cellText(right.row.cells[column]));
        return result === 0 ? left.position - right.position : result * direction;
      })
      .map((entry) => entry.row);
  }

  const requestedSize = options.pageSize;
  const pageSize = typeof requestedSize === 'number'
    && Number.isInteger(requestedSize)
    && requestedSize > 0
    ? requestedSize
    : null;
  const total = ordered.length;
  const pageCount = pageSize === null ? 1 : Math.max(1, Math.ceil(total / pageSize));
  const requestedPage = typeof options.page === 'number' && Number.isFinite(options.page)
    ? Math.floor(options.page)
    : 1;
  const page = Math.min(pageCount, Math.max(1, requestedPage));
  const rows = pageSize === null
    ? ordered
    : ordered.slice((page - 1) * pageSize, page * pageSize);

  return {
    rows,
    filteredRows: filtered,
    numericColumns,
    total,
    page,
    pageCount,
    pageSize,
    sort,
    searching,
  };
}

export function dataTableSummaries(
  rows: readonly DataTableRow[],
  columns: readonly DataTableColumnSpec[],
): (string | null)[] {
  return columns.map((column, index) => {
    if (!column.summary) return null;
    let total = 0;
    let numericCells = 0;
    for (const row of rows) {
      const cell = row.cells[index];
      if (!cell?.ok || cell.text === '') continue;
      if (column.summary === 'count') {
        total += 1;
      } else if (cell.numeric !== null) {
        total += cell.numeric;
        numericCells += 1;
      }
    }
    if (column.summary === 'average') {
      // An average over no numeric cells matches `average([])`: no value at
      // all, so the cell stays empty instead of printing a misleading zero.
      if (numericCells === 0) return null;
      const average = total / numericCells;
      if (!Number.isFinite(average)) return '';
      return formatDataTableNumber(average, column) ?? String(average);
    }
    if (!Number.isFinite(total)) return '';
    return column.summary === 'count' ? String(total) : formatDataTableNumber(total, column) ?? String(total);
  });
}

/* --------------------------------------------------------------- messages */

/**
 * Text of the single empty-state cell. A genuinely empty data source shows the
 * author's `empty` text when supplied and the localized default otherwise; a
 * search that matches no row keeps the localized no-matching message.
 */
export function dataTableEmptyMessage(
  model: Pick<DataTableModel, 'empty'>,
  emptyText: string | undefined,
  t: Localize,
): string {
  if (!model.empty) return t('No matching results', '没有匹配结果');
  return emptyText !== undefined && emptyText !== '' ? emptyText : t('No rows', '没有数据');
}

export function dataTableFailureMessage(t: Localize, failure: DataTableFailure): string {
  switch (failure) {
    case 'label':
      return t('Data table requires a label.', '数据表需要标签。');
    case 'columns':
      return t(
        `Data table requires between 1 and ${MAX_LOCAL_DATA_TABLE_COLUMNS} column definitions.`,
        `数据表需要 1 到 ${MAX_LOCAL_DATA_TABLE_COLUMNS} 个列定义。`,
      );
    case 'max-rows':
      return t(
        `max-rows must be a positive integer no greater than ${MAX_LOCAL_DATA_TABLE_ROWS}.`,
        `max-rows 必须是 1 到 ${MAX_LOCAL_DATA_TABLE_ROWS} 之间的整数。`,
      );
    case 'rows':
      return t('Rows must evaluate to a list.', '行数据必须计算为列表。');
    case 'rows-budget':
      return t('Too many rows for this table.', '此数据表的行数超过上限。');
    case 'key':
      return t('Every row needs a unique, non-empty key.', '每一行都需要唯一且非空的键。');
    case 'text-budget':
      return t('The table content exceeds the text budget.', '数据表内容超过文本上限。');
  }
}
