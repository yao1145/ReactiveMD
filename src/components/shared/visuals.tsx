import {
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { DefaultChart } from '../chart/default-chart';
import { generatedRowKey } from '../../local/evaluation/choice-values';
import { createTransformStage, currentTransformStage, withTransformStage } from '../../local/evaluation/expression/transform-budget';
import { DiagramInspector, useDiagramInspector } from '../diagram/diagram-inspector';
import { MafsPlotSurface, type PlotSurfaceSegment } from '../plot/mafs-visuals';
import { useHydrated } from './use-hydrated';
import { VisualFrame } from './visual-frame';
import { SERIES_COLORS, formatAxisNumber, niceTicks, cellText, columnIsNumeric, selectionKeyIndex, rowSelectionKey, VisualMessage, Notes, VisualShell, type Localize } from './visual-helpers';
import { useAuthorComponentRoot } from '../../react/component-utils';
import { LocalRenderIssue, LocalRenderIssueScope } from '../../react/rendering/document/render-issue';
import {
  MAX_LOCAL_PLOT_CURVES,
  MAX_LOCAL_PLOT_POINTS,
  MAX_LOCAL_PLOT_STEPS,
  LatexError,
  LatexView,
  compileLatex,
  compilePlotFormula,
  createDiagramLayoutFallback,
  diagramEdgePath,
  diagramLayoutKey,
  formatLocalDiagnostic,
  implicitGridSize,
  layoutDiagram,
  plotFormulaKind,
  sampleImplicit,
  sampleParametric,
  samplePlot,
  samplePolar,
  type DiagramLayoutInput,
  type DiagramLayoutResult,
  type LatexEvaluationBudget,
  type LocalRenderMode,
  type LocalValue,
  type PlotPoint,
} from '../../react/component-utils';
import {
  readComponentExpressionDependency,
  type LocalComponentContext,
  type LocalComponentContent,
  type LocalComponentTableCell,
  type LocalComponentTableProjection,
} from '../../react/component-api';
import {
  DEFAULT_LOCAL_DATA_TABLE_ROWS,
  MAX_LOCAL_DATA_TABLE_COLUMNS,
  MAX_LOCAL_DATA_TABLE_ROWS,
  formatNumber,
  numberAttr,
  rawAttr,
  textAttr,
  useComponentView,
  useResetToken,
  useWriter,
} from '../../react/component-utils';
import {
  DataTableFailureError,
  buildDataTableModel,
  dataTableFailureMessage,
  evaluateDataTableRows,
  formatDataTableNumber,
  isDataTableColumnFormat,
  type DataTableCell,
  type DataTableColumnSpec,
  type DataTableFailure,
  type DataTableModel,
} from '../table/data-table-model';

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */

const CHART_WIDTH = 520;
const CHART_HEIGHT = 320;
const PLOT_WIDTH = 520;
const PLOT_HEIGHT = 320;
const DIAGRAM_NODE_WIDTH = 120;
const DIAGRAM_NODE_HEIGHT = 46;
const DIAGRAM_EDGE_LABEL_FONT_SIZE = 12.5;
const DIAGRAM_EDGE_LABEL_PAD_X = 5;
const DIAGRAM_EDGE_LABEL_PAD_Y = 3;
const DIAGRAM_EDGE_LABEL_MAX_WIDTH = 100;
const DIAGRAM_EDGE_LABEL_MAX_LINES = 2;
const DIAGRAM_EDGE_LABEL_LINE_HEIGHT = 15;


function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** UTF-16 prefix that never ends with half of a surrogate pair. */
function codeUnitPrefix(text: string, end: number): string {
  const prefix = text.slice(0, end);
  const last = prefix.charCodeAt(prefix.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? prefix.slice(0, -1) : prefix;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${codeUnitPrefix(text, Math.max(1, max - 1))}…` : text;
}

function AxisTitleLabel({ text, max }: { text: string; max: number }) {
  const characters = Array.from(text);
  const shown = characters.length > max
    ? `${characters.slice(0, Math.max(1, max - 1)).join('')}…` : text;
  return <tspan aria-label={text} data-rmd-overflow-text={shown !== text ? text : undefined}>{shown}</tspan>;
}

function wrapLabel(text: string, maxChars = 8, maxLines = 2): string[] {
  if (!text) return [''];
  const lines: string[] = [];
  let rest = text;
  while (rest && lines.length < maxLines - 1) {
    lines.push(rest.slice(0, maxChars));
    rest = rest.slice(maxChars);
  }
  if (rest || lines.length === 0) {
    lines.push(rest.length > maxChars ? `${codeUnitPrefix(rest, Math.max(1, maxChars - 1))}…` : rest);
  }
  return lines;
}


function chartDomain(values: number[], includeZero: boolean): { min: number; max: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1 };
  if (includeZero) {
    min = Math.min(min, 0);
    max = Math.max(max, 0);
  }
  if (min === max) {
    const pad = Math.abs(min) > 0 ? Math.abs(min) * 0.15 : 1;
    min -= pad;
    max += pad;
  } else {
    const pad = (max - min) * 0.06;
    min -= pad;
    max += pad;
    if (includeZero) {
      min = Math.min(min, 0);
      max = Math.max(max, 0);
    }
  }
  return { min, max };
}

function axisLeft(ticks: number[], hasTitle: boolean): number {
  return Math.max(46, ...ticks.map((tick) => formatAxisNumber(tick).length * 6 + (hasTitle ? 24 : 10)));
}

function focusNeighbor(
  event: ReactKeyboardEvent<SVGElement>,
  selector: string,
  direction: number,
): void {
  const current = event.currentTarget;
  const svg = current.ownerSVGElement ?? current.closest('svg');
  if (!svg) return;
  const items = Array.from(svg.querySelectorAll<SVGElement>(selector));
  const index = items.indexOf(current);
  if (index < 0 || items.length === 0) return;
  event.preventDefault();
  const next = items[(index + direction + items.length) % items.length];
  next?.focus();
}

function activationKey(event: ReactKeyboardEvent<SVGElement>): boolean {
  return event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar';
}

/* ------------------------------------------------------------------ */
/* Shared visual pieces                                                */
/* ------------------------------------------------------------------ */


interface LegendItem {
  name: string;
  color: string;
  detail?: string;
  disabled?: boolean;
}

function ChartLegend({
  items,
  hidden,
  onToggle,
  label,
  mode,
  t,
}: {
  items: LegendItem[];
  hidden: Set<number>;
  onToggle: (index: number) => void;
  label: string;
  mode: LocalRenderMode;
  t: Localize;
}) {
  const interactive = mode !== 'static';
  return (
    <div
      className={`local-visual-legend${interactive ? '' : ' local-static-legend'}`}
      role="group"
      aria-label={interactive ? label : t('Legend', '图例')}
      data-rmd-part="legend"
    >
      {items.map((item, index) => {
        const off = hidden.has(index);
        if (!interactive) {
          return (
            <span
              key={`${item.name}-${index}`}
              className="local-visual-legend-item local-static-legend-item"
            >
              <span
                className="local-visual-swatch"
                style={{ backgroundColor: item.color }}
                aria-hidden="true"
              />
              <span className="local-visual-legend-text">
                {item.name}
                {item.detail ? t(` (${item.detail})`, `（${item.detail}）`) : ''}
              </span>
            </span>
          );
        }
        return (
          <button
            key={`${item.name}-${index}`}
            type="button"
            className={`local-visual-legend-item${off ? ' is-off' : ''}`}
            data-rmd-appearance="custom"
            aria-pressed={!off}
            disabled={item.disabled}
            onClick={() => onToggle(index)}
            title={off ? t(`Show ${item.name}`, `显示 ${item.name}`) : t(`Hide ${item.name}`, `隐藏 ${item.name}`)}
          >
            <span
              className="local-visual-swatch"
              style={{ backgroundColor: item.color }}
              aria-hidden="true"
            />
            <span className="local-visual-legend-text">
              {item.name}
              {item.detail ? t(` (${item.detail})`, `（${item.detail}）`) : ''}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Chart                                                               */
/* ------------------------------------------------------------------ */

type ChartKind = 'bar' | 'line' | 'area' | 'scatter' | 'donut' | 'pie';
const CHART_KINDS: ChartKind[] = ['bar', 'line', 'area', 'scatter', 'donut', 'pie'];

interface ChartRow {
  index: number;
  label: string;
  xValue: number | null;
  values: (number | null)[];
  cells: readonly LocalComponentTableCell[];
  keyValue: string;
}

/** Static charts never toggle a series, so the legend gets a fixed empty set. */
const EMPTY_HIDDEN = new Set<number>();
function noopToggle(): void {}

function donutPath(cx: number, cy: number, outer: number, inner: number, start: number, end: number): string {
  const point = (radius: number, angle: number): [number, number] => [
    cx + radius * Math.cos(angle),
    cy + radius * Math.sin(angle),
  ];
  const [x0, y0] = point(outer, start);
  const [x1, y1] = point(outer, end);
  const [x2, y2] = point(inner, end);
  const [x3, y3] = point(inner, start);
  const large = end - start > Math.PI ? 1 : 0;
  if (inner === 0) return `M ${cx} ${cy} L ${x0} ${y0} A ${outer} ${outer} 0 ${large} 1 ${x1} ${y1} Z`;
  return [
    `M ${x0} ${y0}`,
    `A ${outer} ${outer} 0 ${large} 1 ${x1} ${y1}`,
    `L ${x2} ${y2}`,
    `A ${inner} ${inner} 0 ${large} 0 ${x3} ${y3}`,
    'Z',
  ].join(' ');
}

const CHART_FULL_EXPRESSION = /^\s*\{\{([\s\S]*)\}\}\s*$/;
const CHART_MAX_COLUMN_DIGITS = 20;
const CHART_NUMBER_LITERAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const CANNOT_COMPUTE = 'Cannot compute';

/** Inner expression of a full interpolation; null for any other attribute text. */
function fullExpression(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const match = CHART_FULL_EXPRESSION.exec(raw);
  const source = match ? match[1].trim() : '';
  return source === '' ? null : source;
}

function ignorableChild(node: LocalComponentContent): boolean {
  return (
    node.kind === 'comment'
    || (node.kind === 'text' && node.text.trim() === '')
    || (node.kind === 'paragraph' && node.children.length === 0 && node.text.trim() === '')
  );
}

/** Resolved prop when available, otherwise the raw authored attribute. */
function columnProp(child: LocalComponentContent, name: string): string | number | boolean | readonly string[] | readonly number[] | null {
  const resolved = child.props[name];
  if (resolved !== undefined && resolved !== null) return resolved;
  return child.attrs[name] ?? null;
}

/** Read the optional display format of one `<column>` child. */
function columnFormatMetadata(
  child: LocalComponentContent,
): Pick<DataTableColumnSpec, 'format' | 'digits' | 'currency' | 'locale'> {
  const metadata: Pick<DataTableColumnSpec, 'format' | 'digits' | 'currency' | 'locale'> = {};
  const format = columnProp(child, 'format');
  if (isDataTableColumnFormat(format) && format !== 'plain') metadata.format = format;
  const rawDigits = columnProp(child, 'digits');
  const digits = typeof rawDigits === 'string' && rawDigits.trim() !== ''
    ? Number(rawDigits)
    : rawDigits;
  if (
    typeof digits === 'number'
    && Number.isInteger(digits)
    && digits >= 0
    && digits <= CHART_MAX_COLUMN_DIGITS
  ) {
    metadata.digits = digits;
  }
  const currency = columnProp(child, 'currency');
  if (typeof currency === 'string' && currency.trim() !== '' && currency.trim() !== 'USD') {
    metadata.currency = currency.trim();
  }
  const locale = columnProp(child, 'locale');
  if (typeof locale === 'string' && locale.trim() !== '' && locale.trim() !== 'en-US') {
    metadata.locale = locale.trim();
  }
  return metadata;
}

type ChartColumnParse =
  | { ok: true; specs: DataTableColumnSpec[] }
  | { ok: false; failure: DataTableFailure };

/** Parse `<column>` children into model column declarations. */
function chartColumnSpecs(content: LocalComponentContent): ChartColumnParse {
  const children = content.children.filter((child) => !ignorableChild(child));
  const specs: DataTableColumnSpec[] = [];
  for (const child of children) {
    const columnChildren = child.children.filter((item) => !ignorableChild(item));
    if (
      child.kind !== 'component'
      || child.name !== 'column'
      || columnChildren.length > 0
    ) {
      return { ok: false, failure: 'columns' };
    }
    const rawLabel = columnProp(child, 'label');
    const label = typeof rawLabel === 'string' ? rawLabel.trim() : '';
    const rawValue = columnProp(child, 'value');
    const value = typeof rawValue === 'string' ? fullExpression(rawValue) : null;
    if (label === '' || !value) return { ok: false, failure: 'columns' };
    specs.push({ label, value, ...columnFormatMetadata(child) });
  }
  if (specs.length < 1 || specs.length > MAX_LOCAL_DATA_TABLE_COLUMNS) {
    return { ok: false, failure: 'columns' };
  }
  return { ok: true, specs };
}

/** Parsed `max-rows`; null when the attribute is not a usable row limit. */
function chartMaxRows(attrs: Readonly<Record<string, string>>): number | null {
  const raw = attrs['max-rows'];
  if (raw === undefined) return DEFAULT_LOCAL_DATA_TABLE_ROWS;
  if (!CHART_NUMBER_LITERAL.test(raw.trim())) return null;
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_LOCAL_DATA_TABLE_ROWS) return null;
  return value;
}

function chartHeaderCell(label: string): LocalComponentTableCell {
  return {
    text: label,
    value: label,
    kind: 'string',
    numeric: null,
    error: null,
    render: () => label,
  };
}

function chartDataCell(cell: DataTableCell): LocalComponentTableCell {
  if (!cell.ok) {
    return {
      text: '',
      value: cell.value as LocalValue,
      kind: 'error',
      numeric: cell.numeric,
      error: CANNOT_COMPUTE,
      render: () => CANNOT_COMPUTE,
    };
  }
  const value = cell.value;
  const kind = typeof value === 'number'
    ? 'number'
    : typeof value === 'boolean'
      ? 'boolean'
      : value === null ? 'null' : 'string';
  return {
    text: cell.text,
    value: value as LocalValue | undefined,
    kind,
    numeric: cell.numeric,
    error: null,
    render: () => cell.text,
  };
}

/** Project a generated model into the Markdown-table shape ChartView already reads. */
function chartTableProjection(model: DataTableModel): LocalComponentTableProjection {
  return {
    header: model.columns.map((label) => chartHeaderCell(label)),
    headerText: model.columns.slice(),
    rows: model.rows.map((row, index) => ({
      index,
      cells: row.cells.map((cell) => chartDataCell(cell)),
    })),
  };
}

type GeneratedChartSource =
  | {
    ok: true;
    table: LocalComponentTableProjection;
    specs: DataTableColumnSpec[];
    rowKeys: string[];
  }
  | { ok: false; failure: DataTableFailure };

/** Build the generated chart table from `rows` and `<column>` children. */
function buildGeneratedChartSource(context: LocalComponentContext): GeneratedChartSource {
  const rowsExpression = fullExpression(context.content.attrs.rows);
  if (!rowsExpression) return { ok: false, failure: 'rows' };
  const maxRows = chartMaxRows(context.content.attrs);
  if (maxRows === null) return { ok: false, failure: 'max-rows' };
  const columns = chartColumnSpecs(context.content);
  if (!columns.ok) return columns;
  const runtime = {
    evaluate: (name: string) => readComponentExpressionDependency(context.runtime, name),
  };
  const stage = currentTransformStage() ?? createTransformStage();
  return withTransformStage(stage, () => {
    let rows: LocalValue[];
    try {
      rows = evaluateDataTableRows(runtime, rowsExpression, stage);
    } catch (cause) {
      return {
        ok: false,
        failure: cause instanceof DataTableFailureError ? cause.failure : 'rows',
      };
    }
    const built = buildDataTableModel({ rows, columns: columns.specs, maxRows, runtime, stage });
    if (!built.ok) return built;
    return {
      ok: true,
      table: chartTableProjection(built.model),
      specs: columns.specs,
      rowKeys: built.model.rows.map((row) => row.key),
    };
  });
}

export function ChartView(context: LocalComponentContext) {
  const view = useComponentView(context);
  const { content, mode, t } = view;
  const staticMode = mode === 'static';
  const [chartResetToken, setChartResetToken] = useState(0);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const { write, error } = useWriter(context);
  useResetToken(context, () => {
    setChartResetToken(token => token + 1);
    setSelectionError(null);
  });

  const title =
    textAttr(context, 'title', '') ||
    textAttr(context, 'label', '') ||
    t('Chart', '图表');
  const kindRaw = String(context.props.kind ?? 'bar').trim().toLowerCase();
  const kind = (CHART_KINDS as string[]).includes(kindRaw) ? (kindRaw as ChartKind) : null;
  const xLabel = textAttr(context, 'x-label', '');
  const yLabel = textAttr(context, 'y-label', '');
  // A generated chart reads `rows` plus `<column>` children instead of a
  // Markdown table; both sources feed the same projection the chart math uses.
  let table: LocalComponentTableProjection | null = null;
  let columnSpecs: readonly DataTableColumnSpec[] | null = null;
  let generatedRowKeys: readonly string[] | null = null;
  let generatedFailure: DataTableFailure | null = null;
  const generated = rawAttr(content, 'rows') !== undefined;
  if (generated) {
    const source = buildGeneratedChartSource(context);
    if (source.ok) {
      table = source.table;
      columnSpecs = source.specs;
      generatedRowKeys = source.rowKeys;
    } else {
      generatedFailure = source.failure;
    }
  } else {
    table = context.children.table();
  }

  if (generatedFailure !== null) {
    return (
      <VisualShell context={context}>
        <VisualFrame className="local-visual-chart" label={title}>
          <VisualMessage message={dataTableFailureMessage(t, generatedFailure)} kind="alert" />
        </VisualFrame>
      </VisualShell>
    );
  }

  if (!table || table.header.length === 0) {
    return (
      <VisualShell context={context}>
        <VisualFrame className="local-visual-chart" label={title}>
          <VisualMessage
            message={t('chart body requires a non-empty Markdown table.', 'chart 正文需要一个非空的 Markdown 表格。')}
            kind="alert"
          />
        </VisualFrame>
      </VisualShell>
    );
  }

  const header = table.headerText.map((text) => text.trim());
  const keyIndex = selectionKeyIndex(rawAttr(content, 'key'), header);
  const rawKeyText = (cell: LocalComponentTableCell | undefined): string => {
    if (!cell) return '';
    const value = cell.value;
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    return '';
  };
  const generatedKeyValues = generated && keyIndex >= 0
    ? table.rows.map((row) => generatedRowKey(row.cells[keyIndex]?.value) ?? '')
    : null;
  let generatedKeyProblem: 'empty' | 'duplicate' | null = null;
  if (generatedKeyValues !== null) {
    if (generatedKeyValues.some((value) => value === '')) generatedKeyProblem = 'empty';
    else if (new Set(generatedKeyValues).size !== generatedKeyValues.length) generatedKeyProblem = 'duplicate';
  }
  const selectionEnabled = keyIndex >= 0 && (generatedKeyValues === null || generatedKeyProblem === null);
  const selectedRowKey = (() => {
    if (!selectionEnabled) return '';
    try {
      const value = context.runtime.get(content);
      return typeof value === 'string' ? value : '';
    } catch {
      return '';
    }
  })();
  const writeSelection = (value: string) => {
    setSelectionError(null);
    const ok = write(value);
    if (!ok) setSelectionError(error ?? t('Cannot write', '无法写入'));
  };
  const sourceRows = table.rows.map((row, position) => ({
    index: row.index,
    cells: row.cells,
    texts: header.map((_name, column) => cellText(row.cells[column], t)),
    // Generated rows write the raw key value, never the formatted display text;
    // without a key column they keep the stable model identity.
    keyValue: selectionEnabled
      ? (generatedKeyValues ? generatedKeyValues[position] : rowSelectionKey(keyIndex, row, t))
      : generatedRowKeys?.[position] ?? '',
  }));

  if (!kind) {
    return (
      <VisualShell context={context}>
        <VisualFrame className="local-visual-chart" label={title}>
          <VisualMessage message={t(`Unknown chart type "${kindRaw}".`, `未知图表类型“${kindRaw}”。`)} kind="alert" />
        </VisualFrame>
      </VisualShell>
    );
  }

  const notes: string[] = [];
  if (generatedKeyProblem !== null) {
    notes.push(t(
      'Generated chart key values must be non-empty and unique; row selection is disabled.',
      '生成图表的 key 值必须非空且唯一；行选择已停用。',
    ));
  }
  const errors: string[] = [];
  const xName = (rawAttr(content, 'x') ?? '').trim();
  const xIndex = xName ? header.indexOf(xName) : 0;
  if (xIndex < 0 || xIndex >= header.length) {
    errors.push(t(`x column "${xName}" does not exist.`, `x 列“${xName}”不存在。`));
  }
  const yNames = (rawAttr(content, 'y') ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);

  let yIndexes: number[] = [];
  if (kind === 'donut' || kind === 'pie') {
    if (yNames.length > 1) {
      errors.push(t('donut can only use one numeric column; specify a single column in y.', 'donut 只能使用一个数值列，请在 y 中指定唯一列。'));
    } else if (yNames.length === 1) {
      const index = header.indexOf(yNames[0]);
      if (index < 0) errors.push(t(`y column "${yNames[0]}" does not exist.`, `y 列“${yNames[0]}”不存在。`));
      else yIndexes = [index];
    } else if (header.length === 2) {
      yIndexes = [1];
    } else {
      errors.push(t('A donut chart with more than two columns must use y to specify the single numeric column.', 'donut 多于两列时必须用 y 指定唯一数值列。'));
    }
  } else if (yNames.length > 0) {
    for (const name of yNames) {
      const index = header.indexOf(name);
      if (index < 0) errors.push(t(`y column "${name}" does not exist.`, `y 列“${name}”不存在。`));
      else if (!yIndexes.includes(index)) yIndexes.push(index);
    }
  } else {
    yIndexes = header.map((_name, index) => index).filter((index) => index !== xIndex);
  }

  if (errors.length === 0 && yIndexes.length === 0) {
    errors.push(t('Chart requires at least one numeric series.', '图表至少需要一个数值系列。'));
  }

  if (errors.length > 0) {
    return (
      <VisualShell context={context}>
        <VisualFrame className={`local-visual-chart local-visual-chart-${kind}`} label={title}>
          {errors.map((message, index) => (
            <VisualMessage key={`${message}-${index}`} message={message} kind="alert" />
          ))}
        </VisualFrame>
      </VisualShell>
    );
  }

  const seriesNames = yIndexes.map((index) => header[index] || t(`Series ${index + 1}`, `系列 ${index + 1}`));
  // Generated charts keep their column declarations so hover readouts can use
  // the authored display format; Markdown tables have no declared formats.
  const valueFormats: readonly DataTableColumnSpec[] | undefined = columnSpecs === null
    ? undefined
    : yIndexes.map((index) => columnSpecs[index]);
  const staticValueText = (position: number, value: number): string => {
    const spec = valueFormats?.[position];
    const formatted = spec === undefined ? null : formatDataTableNumber(value, spec);
    return formatted ?? formatNumber(value);
  };
  let invalidValues = 0;
  let negativeValues = 0;
  const rows: ChartRow[] = sourceRows.map((source) => {
    const xCell = source.cells[xIndex];
    // Column formats are display-only; category axis labels use the raw x value.
    const label = (generated ? rawKeyText(xCell) : source.texts[xIndex])
      || t(`Item ${source.index + 1}`, `第 ${source.index + 1} 项`);
    const xValue = xCell && xCell.numeric !== null ? xCell.numeric : null;
    const values = yIndexes.map((column) => {
      const cell = source.cells[column];
      if (!cell || cell.kind === 'empty') {
        invalidValues += 1;
        return null;
      }
      if (cell.numeric === null) {
        invalidValues += 1;
        return null;
      }
      if ((kind === 'donut' || kind === 'pie') && cell.numeric < 0) negativeValues += 1;
      return cell.numeric;
    });
    return { index: source.index, label, xValue, values, cells: source.cells, keyValue: source.keyValue };
  });

  if (invalidValues > 0) {
    notes.push(t(
      `${invalidValues} values are empty or cannot be computed; gaps are kept in the chart.`,
      `${invalidValues} 个数值为空或无法计算，图表中保留空缺。`,
    ));
  }
  for (const column of yIndexes) {
    if (!columnIsNumeric(table, column)) {
      notes.push(t(
        `Column "${header[column]}" is not purely numeric; non-numeric values are treated as gaps.`,
        `列“${header[column]}”不是纯数值列，非数值按空缺处理。`,
      ));
    }
  }
  if ((kind === 'donut' || kind === 'pie') && negativeValues > 0) {
    notes.push(t(
      `Donut values must be non-negative; ignored ${negativeValues} negative values.`,
      `环形图数值必须非负，已忽略 ${negativeValues} 个负值。`,
    ));
  }
  if (kind === 'scatter' && !columnIsNumeric(table, xIndex)) {
    notes.push(t(
      `scatter horizontal axis column "${header[xIndex]}" requires numeric values.`,
      `scatter 的横轴列“${header[xIndex]}”需要数值。`,
    ));
  }

  if (!staticMode) {
    const numericX = kind === 'scatter' || ((kind === 'line' || kind === 'area') && columnIsNumeric(table, xIndex));
    if (numericX && rows.some(row => row.xValue === null)) {
      const skipped = rows.filter(row => row.xValue === null).length;
      notes.push(t(`${skipped} rows have an empty or non-numeric horizontal axis and are not plotted.`, `${skipped} 行横轴为空或不是数值，未参与绘制。`));
    }
    return <VisualShell context={context}>
      {/* `DefaultChart` owns the `data-rmd-component="chart"` hook, so the
          wrapping figure only carries its layout class. */}
      <VisualFrame className={`local-visual-chart local-visual-chart-${kind}`} label={title}>
        <DefaultChart kind={kind} title={title} xLabel={xLabel} yLabel={yLabel}
          rows={rows} seriesNames={seriesNames} numericX={numericX}
          valueFormats={valueFormats}
          selectionEnabled={selectionEnabled} selectedRowKey={selectedRowKey}
          onSelect={writeSelection} resetToken={chartResetToken} t={t} />
        {selectionError ? <VisualMessage message={selectionError} kind="alert" /> : null}
        <Notes notes={notes} />
      </VisualFrame>
    </VisualShell>;
  }

  // Static output keeps the plain data graphic: no legend buttons, no marks
  // that take focus, and no hover readout.
  const legendItems: LegendItem[] = seriesNames.map((name, position) => ({
    name,
    color: SERIES_COLORS[position % SERIES_COLORS.length],
  }));

  if (kind === 'donut' || kind === 'pie') {
    const values = rows.map((row) => row.values[0]);
    const positive = values.map((value) => (value !== null && value >= 0 ? value : 0));
    const visibleTotal = positive.reduce((sum, value) => sum + value, 0);
    const sliceLegend: LegendItem[] = rows.map((row, index) => ({
      name: row.label,
      color: SERIES_COLORS[index % SERIES_COLORS.length],
      detail: values[index] === null ? '—' : staticValueText(0, values[index] as number),
      disabled: positive[index] <= 0,
    }));

    if (visibleTotal <= 0) {
      return (
        <VisualShell context={context}>
          <VisualFrame className={`local-visual-chart local-visual-chart-${kind}`} label={title} component="chart">
            <VisualMessage message={t('No share to display', '暂无占比')} />
            <Notes notes={notes} />
            <ChartLegend
              items={sliceLegend}
              hidden={EMPTY_HIDDEN}
              onToggle={noopToggle}
              label={t('Legend', '图例')}
              mode={mode}
              t={t}
            />
          </VisualFrame>
        </VisualShell>
      );
    }

    const cx = 170;
    const cy = 120;
    const outer = 92;
    const inner = kind === 'pie' ? 0 : 62;
    let angle = -Math.PI / 2;
    const slices: {
      key: string;
      label: string;
      value: number;
      start: number;
      end: number;
      color: string;
    }[] = [];
    rows.forEach((row, index) => {
      const value = positive[index];
      if (value <= 0) return;
      const sweep = (value / visibleTotal) * Math.PI * 2;
      const start = angle;
      const end = angle + sweep;
      angle = end;
      slices.push({
        key: `donut:${index}`,
        label: row.label,
        value,
        start,
        end,
        color: SERIES_COLORS[index % SERIES_COLORS.length],
      });
    });

    return (
      <VisualShell context={context}>
        <VisualFrame
          className={`local-visual-chart local-visual-chart-${kind} local-static-chart`}
          label={title}
          component="chart"
        >
          <div className="local-visual-svg-wrap" data-rmd-part="plot">
            <svg
              className="local-visual-svg"
              viewBox="0 0 340 240"
              role="group"
              aria-label={t(`${title}, ${kind} chart, ${rows.length} items`, `${title}，${kind === 'pie' ? '饼图' : '环形图'}，共 ${rows.length} 项`)}
            >
              {kind === 'donut' ? <g className="local-visual-donut-center" aria-hidden="true">
                <text x={cx} y={cy - 2} textAnchor="middle" className="local-visual-donut-total">
                  {formatNumber(visibleTotal)}
                </text>
                <text x={cx} y={cy + 18} textAnchor="middle" className="local-visual-donut-caption">
                  {truncate(seriesNames[0], 14)}
                </text>
              </g> : null}
              {slices.map((slice) => {
                const sliceClass = 'local-visual-donut-slice';
                if (slice.end - slice.start >= Math.PI * 2 - 1e-6) {
                  return (
                    <circle
                      key={slice.key}
                      className={sliceClass}
                      cx={cx}
                      cy={cy}
                      r={kind === 'pie' ? outer : (outer + inner) / 2}
                      fill="none"
                      style={{ stroke: slice.color, fill: kind === 'pie' ? slice.color : 'none' }}
                      strokeWidth={kind === 'pie' ? 0 : outer - inner}
                    >
                      <title>{t(`${slice.label}: ${staticValueText(0, slice.value)}`, `${slice.label}：${staticValueText(0, slice.value)}`)}</title>
                    </circle>
                  );
                }
                return (
                  <path
                    key={slice.key}
                    className={sliceClass}
                    d={donutPath(cx, cy, outer, inner, slice.start, slice.end)}
                    style={{ fill: slice.color }}
                  >
                    <title>{t(`${slice.label}: ${staticValueText(0, slice.value)}`, `${slice.label}：${staticValueText(0, slice.value)}`)}</title>
                  </path>
                );
              })}
            </svg>
          </div>
          <ChartLegend
            items={sliceLegend}
            hidden={EMPTY_HIDDEN}
            onToggle={noopToggle}
            label={t('Legend', '图例')}
            mode={mode}
            t={t}
          />
          <Notes notes={notes} />
        </VisualFrame>
      </VisualShell>
    );
  }

  const visiblePositions = seriesNames.map((_name, position) => position);

  const numericColumnX = columnIsNumeric(table, xIndex);
  const useNumericX = kind === 'scatter' ? true : kind === 'line' || kind === 'area' ? numericColumnX : false;
  const plottableRows = useNumericX ? rows.filter((row) => row.xValue !== null) : rows;
  if (useNumericX && plottableRows.length < rows.length) {
    notes.push(t(
      `${rows.length - plottableRows.length} rows have an empty or non-numeric horizontal axis and are not plotted.`,
      `${rows.length - plottableRows.length} 行横轴为空或不是数值，未参与绘制。`,
    ));
  }

  const allValues: number[] = [];
  for (const row of plottableRows) {
    for (const position of visiblePositions) {
      const value = row.values[position];
      if (value !== null) allValues.push(value);
    }
  }

  if (plottableRows.length === 0) {
    return (
      <VisualShell context={context}>
        <VisualFrame className={`local-visual-chart local-visual-chart-${kind}`} label={title} component="chart">
          <VisualMessage message={t('No data rows to plot', '没有可绘制的数据行')} />
          <Notes notes={notes} />
          <ChartLegend items={legendItems} hidden={EMPTY_HIDDEN} onToggle={noopToggle} label={t('Legend', '图例')} mode={mode} t={t} />
        </VisualFrame>
      </VisualShell>
    );
  }
  if (allValues.length === 0) {
    return (
      <VisualShell context={context}>
        <VisualFrame className={`local-visual-chart local-visual-chart-${kind}`} label={title} component="chart">
          <VisualMessage message={t('No values to read', '没有可读取的数值')} />
          <Notes notes={notes} />
          <ChartLegend items={legendItems} hidden={EMPTY_HIDDEN} onToggle={noopToggle} label={t('Legend', '图例')} mode={mode} t={t} />
        </VisualFrame>
      </VisualShell>
    );
  }

  const includeZero = kind === 'bar' || kind === 'area';
  const yDomain = chartDomain(allValues, includeZero);
  const yTicks = niceTicks(yDomain.min, yDomain.max, 5);
  const plotLeft = axisLeft(yTicks, Boolean(yLabel));
  const plotRight = CHART_WIDTH - 14;
  const plotTop = 16;
  const plotBottom = CHART_HEIGHT - 46;
  const plotWidth = plotRight - plotLeft;
  const plotHeight = plotBottom - plotTop;
  const yOf = (value: number) => plotTop + ((yDomain.max - value) / (yDomain.max - yDomain.min)) * plotHeight;
  const zeroY = yOf(Math.max(yDomain.min, Math.min(yDomain.max, 0)));

  const xDomain = useNumericX && plottableRows.length > 0
    ? chartDomain(
        plottableRows.map((row) => row.xValue).filter((value): value is number => value !== null),
        false,
      )
    : null;
  const bandWidth = plotWidth / Math.max(1, rows.length);
  const categoryX = (index: number) => plotLeft + bandWidth * (index + 0.5);
  const numericXOf = (value: number) => plotLeft + ((value - xDomain!.min) / (xDomain!.max - xDomain!.min)) * plotWidth;
  const xOfRow = (row: ChartRow, rowIndex: number): number | null => {
    if (xDomain) return row.xValue === null ? null : numericXOf(row.xValue);
    return categoryX(rowIndex);
  };

  const xTicks: number[] = [];
  if (xDomain) {
    xTicks.push(...niceTicks(xDomain.min, xDomain.max, 5));
  } else {
    const step = Math.max(1, Math.ceil(rows.length / 6));
    for (let index = 0; index < rows.length; index += step) xTicks.push(index);
    const last = rows.length - 1;
    if (last >= 0 && xTicks[xTicks.length - 1] !== last) {
      if (xTicks.length > 1 && last - xTicks[xTicks.length - 1] < step * 0.6) {
        xTicks[xTicks.length - 1] = last;
      } else {
        xTicks.push(last);
      }
    }
  }

  const xPositionOfTick = (tick: number) =>
    xDomain
      ? plotLeft + ((tick - xDomain.min) / (xDomain.max - xDomain.min)) * plotWidth
      : categoryX(tick);

  const selectedRow = (row: ChartRow) =>
    selectionEnabled && row.keyValue !== '' && row.keyValue === selectedRowKey;

  const barMarks: ReactNode[] = [];
  if (kind === 'bar') {
    const groupWidth = bandWidth * 0.76;
    const barWidth = Math.max(1, groupWidth / Math.max(1, visiblePositions.length));
    rows.forEach((row, rowIndex) => {
      visiblePositions.forEach((position, visibleIndex) => {
        const value = row.values[position];
        if (value === null) return;
        const x = plotLeft + bandWidth * rowIndex + (bandWidth - groupWidth) / 2 + visibleIndex * barWidth;
        const height = Math.max(1, Math.abs(yOf(value) - zeroY));
        const y = value >= 0 ? zeroY - height : zeroY;
        const width = Math.max(1.5, barWidth - 1);
        const radius = Math.min(4, width / 2, height / 2);
        const selected = selectedRow(row);
        barMarks.push(
          <rect
            key={`bar-${position}-${row.index}`}
            className={`local-visual-bar${selected ? ' is-selected' : ''}`}
            x={x}
            y={y}
            width={width}
            height={height}
            rx={radius}
            data-rmd-part="mark"
            style={{ fill: SERIES_COLORS[position % SERIES_COLORS.length], rx: `min(var(--rmd-chart-bar-radius), ${Math.min(width, height) / 2}px)` }}
          >
            <title>{t(`${seriesNames[position]}, ${row.label}: ${staticValueText(position, value)}`, `${seriesNames[position]}，${row.label}：${staticValueText(position, value)}`)}</title>
          </rect>,
        );
      });
    });
  }

  const lineMarks: ReactNode[] = [];
  const areaMarks: ReactNode[] = [];
  const pointMarks: ReactNode[] = [];

  if (kind === 'line' || kind === 'area') {
    for (const position of visiblePositions) {
      const segments: { row: ChartRow; value: number; x: number; y: number }[][] = [];
      let current: { row: ChartRow; value: number; x: number; y: number }[] = [];
      const flush = () => {
        if (current.length > 0) segments.push(current);
        current = [];
      };
      rows.forEach((row, rowIndex) => {
        const value = row.values[position];
        const x = xOfRow(row, rowIndex);
        if (value === null || x === null) {
          flush();
          return;
        }
        current.push({ row, value, x, y: yOf(value) });
      });
      flush();

      for (const segment of segments) {
        if (segment.length >= 2) {
          const d = segment.map((entry, index) => `${index === 0 ? 'M' : 'L'} ${entry.x} ${entry.y}`).join(' ');
          lineMarks.push(
            <path
              key={`line-${position}-${segment[0].row.index}`}
              className="local-visual-line"
              d={d}
              fill="none"
              style={{ stroke: SERIES_COLORS[position % SERIES_COLORS.length] }}
              strokeWidth={2.4}
              strokeLinejoin="round"
              strokeLinecap="round"
            />,
          );
          if (kind === 'area') {
            const baseline = zeroY;
            const first = segment[0];
            const last = segment[segment.length - 1];
            const area = `M ${first.x} ${baseline} ${segment.map((entry) => `L ${entry.x} ${entry.y}`).join(' ')} L ${last.x} ${baseline} Z`;
            areaMarks.push(
              <path
                key={`area-${position}-${first.row.index}`}
                className="local-visual-area"
                d={area}
                style={{ fill: SERIES_COLORS[position % SERIES_COLORS.length] }}
              />,
            );
          }
        }
        for (const entry of segment) {
          const selected = selectedRow(entry.row);
          pointMarks.push(
            <g key={`point-${position}-${entry.row.index}`} className="local-visual-point-group">
              <circle
                className="local-visual-hit"
                cx={entry.x}
                cy={entry.y}
                r={12}
                fill="transparent"
              >
                <title>{t(`${seriesNames[position]}, ${entry.row.label}: ${staticValueText(position, entry.value)}`, `${seriesNames[position]}，${entry.row.label}：${staticValueText(position, entry.value)}`)}</title>
              </circle>
              <circle
                className={`local-visual-point${selected ? ' is-selected' : ''}`}
                cx={entry.x}
                cy={entry.y}
                r={4.5}
                data-rmd-part="mark"
                style={{
                  fill: SERIES_COLORS[position % SERIES_COLORS.length],
                  stroke: 'var(--rmd-chart-mark-stroke, var(--surface))',
                }}
                strokeWidth={1.5}
                pointerEvents="none"
              />
            </g>,
          );
        }
      }
    }
  }

  if (kind === 'scatter') {
    rows.forEach((row, rowIndex) => {
      const x = xOfRow(row, rowIndex);
      if (x === null) return;
      visiblePositions.forEach((position) => {
        const value = row.values[position];
        if (value === null) return;
        const y = yOf(value);
        const selected = selectedRow(row);
        pointMarks.push(
          <g key={`scatter-${position}-${row.index}`} className="local-visual-point-group">
            <circle
              className="local-visual-hit"
              cx={x}
              cy={y}
              r={15}
              fill="transparent"
            >
              <title>{t(`${seriesNames[position]}, ${row.label}: ${staticValueText(position, value)}`, `${seriesNames[position]}，${row.label}：${staticValueText(position, value)}`)}</title>
            </circle>
            <circle
              className={`local-visual-point${selected ? ' is-selected' : ''}`}
              cx={x}
              cy={y}
              r={6}
              data-rmd-part="mark"
              style={{
                fill: SERIES_COLORS[position % SERIES_COLORS.length],
                stroke: 'var(--rmd-chart-mark-stroke, var(--surface))',
              }}
              strokeWidth={1.5}
              pointerEvents="none"
            />
          </g>,
        );
      });
    });
  }

  const ariaLabel = t(
    `${title}, ${kind} chart, ${rows.length} items, ${visiblePositions.length} series`,
    `${title}，${kind} 图，共 ${rows.length} 项，${visiblePositions.length} 个系列`,
  );

  return (
    <VisualShell context={context}>
      <VisualFrame
        className={`local-visual-chart local-visual-chart-${kind} local-static-chart`}
        label={title}
        component="chart"
      >
        <div className="local-visual-svg-wrap" data-rmd-part="plot">
          <svg
            className="local-visual-svg"
            viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
            role="group"
            aria-label={ariaLabel}
          >
            {yTicks.map((tick) => (
              <g key={`y-${tick}`}>
                <line className="local-visual-grid-line" x1={plotLeft} x2={plotRight} y1={yOf(tick)} y2={yOf(tick)} />
                <text className="local-visual-axis-label" x={plotLeft - 6} y={yOf(tick)} textAnchor="end" dominantBaseline="central">
                  {formatAxisNumber(tick)}
                </text>
              </g>
            ))}
            {yDomain.min < 0 && yDomain.max > 0 ? (
              <line className="local-visual-zero-line" x1={plotLeft} x2={plotRight} y1={zeroY} y2={zeroY} />
            ) : null}
            <line className="local-visual-axis-line" x1={plotLeft} x2={plotRight} y1={plotBottom} y2={plotBottom} />
            {xTicks.map((tick) => {
              const x = xPositionOfTick(tick);
              const labelText = xDomain ? formatAxisNumber(tick) : truncate(rows[tick]?.label ?? '', 8);
              return (
                <g key={`x-${tick}`}>
                  <line className="local-visual-tick" x1={x} x2={x} y1={plotBottom} y2={plotBottom + 5} />
                  <text className="local-visual-axis-label" x={x} y={plotBottom + 19} textAnchor="middle">
                    {labelText}
                    {!xDomain && rows[tick] ? <title>{rows[tick].label}</title> : null}
                  </text>
                </g>
              );
            })}
            {xLabel ? (
              <text className="local-visual-axis-title" x={(plotLeft + plotRight) / 2} y={CHART_HEIGHT - 2} textAnchor="middle">
                <AxisTitleLabel text={xLabel} max={Math.max(8, Math.floor((plotRight - plotLeft) / 12))} />
              </text>
            ) : null}
            {yLabel ? (
              <text
                className="local-visual-axis-title"
                transform={`translate(12 ${(plotTop + plotBottom) / 2}) rotate(-90)`}
                textAnchor="middle"
              >
                <AxisTitleLabel text={yLabel} max={Math.max(8, Math.floor((plotBottom - plotTop) / 12))} />
              </text>
            ) : null}
            {areaMarks}
            {lineMarks}
            {barMarks}
            {pointMarks}
          </svg>
        </div>
        <ChartLegend items={legendItems} hidden={EMPTY_HIDDEN} onToggle={noopToggle} label={t('Legend', '图例')} mode={mode} t={t} />
        <Notes notes={notes} />
      </VisualFrame>
    </VisualShell>
  );
}

/* ------------------------------------------------------------------ */
/* Function plot                                                       */
/* ------------------------------------------------------------------ */

interface PlotMath {
  id: string;
  source: string;
  scope?: Readonly<Record<string, string>>;
  environment?: Record<string, LocalValue>;
}

interface PlotCurve {
  source: string;
  kind: 'explicit' | 'parametric' | 'polar' | 'implicit';
  /** Explicit y(x), parametric x(t), polar r(theta), or implicit F(x, y). */
  expression: ReturnType<typeof compileLatex> | null;
  /** Parametric y(t). */
  yExpression: ReturnType<typeof compileLatex> | null;
  points: PlotPoint[];
  /** Implicit contour polylines; empty for point-sampled curves. */
  segments: { x: number; y: number }[][];
  endpoint: number | null;
  error: string | null;
}

type PlotSampleResult =
  | { ok: true; curves: PlotCurve[]; notes: string[] }
  | { ok: false; message: string };

interface PlotBudgetState {
  revision: number;
  requestedPoints: Map<string, number>;
  evaluation: LatexEvaluationBudget;
}

const PLOT_SAMPLE_CACHE_LIMIT = 64;
const documentPlotBudgets = new WeakMap<object, PlotBudgetState>();
const documentPlotSamples = new WeakMap<object, Map<string, PlotSampleResult>>();

function plotBudgetState(runtime: object, revision: number): PlotBudgetState {
  let budget = documentPlotBudgets.get(runtime);
  if (!budget || budget.revision !== revision) {
    budget = {
      revision,
      requestedPoints: new Map(),
      evaluation: { steps: 0, limit: MAX_LOCAL_PLOT_STEPS },
    };
    documentPlotBudgets.set(runtime, budget);
  }
  return budget;
}

function plotSampleCache(runtime: object): Map<string, PlotSampleResult> {
  let samples = documentPlotSamples.get(runtime);
  if (!samples) {
    samples = new Map();
    documentPlotSamples.set(runtime, samples);
  }
  return samples;
}

function cachePlotSample(
  samples: Map<string, PlotSampleResult>,
  cacheKey: string,
  result: PlotSampleResult,
): PlotSampleResult {
  if (samples.size >= PLOT_SAMPLE_CACHE_LIMIT) {
    const oldest = samples.keys().next().value;
    if (oldest !== undefined) samples.delete(oldest);
  }
  samples.set(cacheKey, result);
  return result;
}

function plotEnvironmentKey(
  mathItems: readonly PlotMath[],
  environment: Record<string, LocalValue>,
  revision: number,
  read: (name: string) => LocalValue,
): string {
  return mathItems
    .map((child) => {
      try {
        const formula = compilePlotFormula(child.source);
        if (child.scope) {
          const scoped: Record<string, LocalValue> = {};
          for (const name of formula.dependencies) {
            if (!Object.hasOwn(child.scope, name)) continue;
            try { scoped[name] = read(child.scope[name]); }
            catch { /* Match the plot evaluator's missing-parameter behavior. */ }
          }
          child.environment = scoped;
        }
        return JSON.stringify(formula.dependencies.map(name => (child.environment ?? environment)[name] ?? null));
      } catch {
        return `\u0003${revision}`;
      }
    })
    .join('\u0001');
}

function sampleDocumentPlot(
  nodeId: string,
  cacheKey: string,
  mathItems: readonly PlotMath[],
  documentEnvironment: Record<string, LocalValue>,
  min: number,
  max: number,
  samples: number,
  runtimeKey: object,
  revision: number,
  t: Localize,
): PlotSampleResult {
  const sampleCache = plotSampleCache(runtimeKey);
  const cached = sampleCache.get(cacheKey);
  if (cached) return cached;

  const budget = plotBudgetState(runtimeKey, revision);

  const fail = (message: string): PlotSampleResult => {
    const result: PlotSampleResult = { ok: false, message };
    return cachePlotSample(sampleCache, cacheKey, result);
  };

  if (mathItems.length > MAX_LOCAL_PLOT_CURVES) {
    return fail(t(
      `plot supports at most ${MAX_LOCAL_PLOT_CURVES} curves, but has ${mathItems.length}.`,
      `plot 最多支持 ${MAX_LOCAL_PLOT_CURVES} 条曲线，当前为 ${mathItems.length} 条。`,
    ));
  }

  const requested = mathItems.reduce((sum, item) => {
    const kind = plotFormulaKind(item.source) ?? 'explicit';
    return sum + (kind === 'implicit' ? implicitGridSize(samples) ** 2 : samples);
  }, 0);
  budget.requestedPoints.set(nodeId, requested);
  let total = 0;
  for (const value of budget.requestedPoints.values()) total += value;
  if (total > MAX_LOCAL_PLOT_POINTS) {
    return fail(t(
      `The document's plot sample count exceeds the limit: ${total} requested, at most ${MAX_LOCAL_PLOT_POINTS} allowed. Reduce curves or samples.`,
      `整篇文档的绘图采样点超过上限：已请求 ${total} 个，最多 ${MAX_LOCAL_PLOT_POINTS} 个。请减少曲线或采样数。`,
    ));
  }

  const notes: string[] = [];
  const budgetFailure: { message: string | null } = { message: null };
  const curves: PlotCurve[] = mathItems.map((mathItem, index) => {
    const source = mathItem.source.trim();
    const environment = mathItem.environment ?? documentEnvironment;
    const failed = (cause: unknown): PlotCurve => {
      if (cause instanceof LatexError && cause.code === 'latex-budget') {
        budgetFailure.message = cause.message;
        return {
          source, kind: 'explicit', expression: null, yExpression: null,
          points: [], segments: [], endpoint: null, error: cause.message,
        };
      }
      notes.push(t(
        `Curve ${index + 1}: cannot compute (${errorMessage(cause)}).`,
        `曲线 ${index + 1}：无法计算（${errorMessage(cause)}）。`,
      ));
      return {
        source, kind: 'explicit', expression: null, yExpression: null,
        points: [], segments: [], endpoint: null, error: errorMessage(cause),
      };
    };
    try {
      const formula = compilePlotFormula(source);
      if (formula.kind === 'polar') {
        const result = samplePolar(formula.expression, environment, min, max, samples, budget.evaluation);
        return {
          source, kind: 'polar', expression: formula.expression, yExpression: null,
          points: result.points, segments: [], endpoint: result.endpoint, error: null,
        };
      }
      if (formula.kind === 'parametric') {
        if (!formula.yExpression) {
          throw new LatexError('latex-syntax', 'Parametric formulas need both x(t) and y(t).', 0);
        }
        const result = sampleParametric(
          formula.expression, formula.yExpression, environment, min, max, samples, budget.evaluation,
        );
        return {
          source, kind: 'parametric', expression: formula.expression, yExpression: formula.yExpression,
          points: result.points, segments: [], endpoint: result.endpoint, error: null,
        };
      }
      if (formula.kind === 'implicit') {
        const segments = sampleImplicit(
          formula.expression, environment, min, max, min, max,
          implicitGridSize(samples), budget.evaluation,
        );
        return {
          source, kind: 'implicit', expression: formula.expression, yExpression: null,
          points: [], segments, endpoint: null, error: null,
        };
      }
      const result = samplePlot(formula.expression, environment, min, max, samples, budget.evaluation);
      return {
        source, kind: 'explicit', expression: formula.expression, yExpression: null,
        points: result.points, segments: [], endpoint: result.endpoint, error: null,
      };
    } catch (cause) {
      return failed(cause);
    }
  });
  if (budgetFailure.message !== null) {
    return fail(t(
      `Plot computation exceeded the shared execution budget: ${budgetFailure.message}`,
      `绘图计算超过共享执行预算：${budgetFailure.message}`,
    ));
  }

  const result: PlotSampleResult = { ok: true, curves, notes };
  return cachePlotSample(sampleCache, cacheKey, result);
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function plotSegments(
  points: { x: number; y: number | null }[],
  ySpan: number,
  medianAbs: number,
  medianDelta: number,
): { x: number; y: number }[][] {
  const segments: { x: number; y: number }[][] = [];
  let current: { x: number; y: number }[] = [];
  const shouldBreak = (previous: { x: number; y: number }, next: { x: number; y: number }): boolean => {
    const delta = Math.abs(next.y - previous.y);
    const asymptote = previous.y * next.y < 0 && Math.min(Math.abs(previous.y), Math.abs(next.y)) > Math.max(1, medianAbs * 8);
    const jump = delta > ySpan * 0.8 && delta > Math.max(medianDelta, 1e-9) * 10;
    return asymptote || jump;
  };
  for (const point of points) {
    if (point.y === null) {
      if (current.length > 0) segments.push(current);
      current = [];
      continue;
    }
    const next = { x: point.x, y: point.y };
    const previous = current[current.length - 1];
    if (previous && shouldBreak(previous, next)) {
      segments.push(current);
      current = [];
    }
    current.push(next);
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

function parametricSegments(
  points: PlotPoint[],
  xDomain: { min: number; max: number },
  yDomain: { min: number; max: number },
): { x: number; y: number }[][] {
  const xSpan = xDomain.max - xDomain.min || 1;
  const ySpan = yDomain.max - yDomain.min || 1;
  const distances: number[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    if (previous.y === null || current.y === null) continue;
    if (!Number.isFinite(previous.x) || !Number.isFinite(current.x)) continue;
    distances.push(Math.hypot(
      (current.x - previous.x) / xSpan,
      (current.y - previous.y) / ySpan,
    ));
  }
  const threshold = Math.max(median(distances) * 6, 0.35);
  const segments: { x: number; y: number }[][] = [];
  let current: { x: number; y: number }[] = [];
  for (const point of points) {
    if (point.y === null || !Number.isFinite(point.x)) {
      if (current.length > 0) segments.push(current);
      current = [];
      continue;
    }
    const next = { x: point.x, y: point.y };
    const previous = current[current.length - 1];
    if (previous && Math.hypot((next.x - previous.x) / xSpan, (next.y - previous.y) / ySpan) > threshold) {
      segments.push(current);
      current = [];
    }
    current.push(next);
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

export function PlotView(context: LocalComponentContext) {
  const recoverRenderErrors = useContext(LocalRenderIssueScope) !== null;
  const view = useComponentView(context);
  const { content, mode, locale, t } = view;
  const staticMode = mode === 'static';
  const hydrated = useHydrated();
  // Mafs keeps pointer and grid work in the browser. Server rendering, the
  // hydration pass and static output keep the SVG plot, which also carries the
  // same legend and readout.
  const useMafs = hydrated && !staticMode;
  const [activeX, setActiveX] = useState<number | null>(null);
  const [focusedCurve, setFocusedCurve] = useState<number | null>(null);
  useResetToken(context, () => {
    setActiveX(null);
    setFocusedCurve(null);
  });

  const readoutId = useId();
  const label = textAttr(context, 'label', '') || t('Function plot', '函数图');
  const xLabel = textAttr(context, 'x-label', 'x');
  const yLabel = textAttr(context, 'y-label', 'y');
  const min = context.content.attrs.min === undefined ? -10 : numberAttr(context, 'min', -10);
  const max = context.content.attrs.max === undefined ? 10 : numberAttr(context, 'max', 10);
  const samples = Math.min(2000, Math.max(2, Math.floor(numberAttr(context, 'points', numberAttr(context, 'samples', 200)))));
  const mathItems: PlotMath[] = context.children.math().map((item) => ({
    id: item.id,
    source: item.text,
    scope: item.macroMathScope,
  }));
  let environment: Record<string, LocalValue> = {};
  let revision = 0;
  try {
    const snapshot = context.runtime.snapshot();
    environment = { ...snapshot.state } as Record<string, LocalValue>;
    revision = snapshot.revision;
  } catch {
    environment = {};
  }
  const mathKey = mathItems.map((child) => `${child.id}\u0000${child.source}`).join('\u0001');
  const cacheKey = `${content.id}\u0000${min}\u0000${max}\u0000${samples}\u0000${locale}\u0000${mathKey}`;
  const environmentKey = plotEnvironmentKey(mathItems, environment, revision,
    name => context.runtime.evaluate(name) as LocalValue);
  const sampleKey = `${cacheKey}\u0002${environmentKey}`;
  const runtimeKey = context.runtime.identity;

  const sampled = useMemo<PlotSampleResult>(() => {
    if (mathItems.length === 0 || min === null || max === null || !(max > min)) {
      return { ok: true, curves: [], notes: [] };
    }
    return sampleDocumentPlot(
      content.id,
      sampleKey,
      mathItems,
      environment,
      min,
      max,
      samples,
      runtimeKey,
      revision,
      t,
    );
  }, [cacheKey, environmentKey, content.id, runtimeKey, t]);

  if (mathItems.length === 0) {
    return (
      <VisualShell context={context}>
        <VisualFrame className="local-visual-plot" label={label}>
          <VisualMessage message={t('plot body requires one or more $$ formula blocks.', 'plot 正文需要一个或多个 $$ 公式块。')} kind="alert" />
        </VisualFrame>
      </VisualShell>
    );
  }
  if (min === null || max === null || !(max > min)) {
    return (
      <VisualShell context={context}>
        <VisualFrame className="local-visual-plot" label={label}>
          <VisualMessage message={t('plot min must be less than max.', 'plot 的 min 必须小于 max。')} kind="alert" />
        </VisualFrame>
      </VisualShell>
    );
  }
  if (!sampled.ok) {
    return (
      <VisualShell context={context}>
        <VisualFrame className="local-visual-plot" label={label}>
          <VisualMessage message={sampled.message} kind="alert" />
        </VisualFrame>
      </VisualShell>
    );
  }

  const { curves, notes } = sampled;
  const finitePoints = curves
    .flatMap((curve) => [...curve.points, ...curve.segments.flat()])
    .filter((point): point is PlotPoint & { y: number } =>
      point.y !== null && Number.isFinite(point.y) && Number.isFinite(point.x));
  if (recoverRenderErrors) {
    const failure = curves.find(curve => curve.error !== null)?.error;
    if (failure || finitePoints.length === 0) {
      return <LocalRenderIssue message={failure || t('No plottable values in the current range', '当前范围内没有可绘制的值')} />;
    }
  }
  const hasFittedCurves = curves.some((curve) => curve.kind !== 'explicit');
  const hasExplicitCurves = curves.some((curve) => curve.kind === 'explicit');
  const xDomain = hasFittedCurves
    ? chartDomain(
        [...finitePoints.map((point) => point.x), ...(hasExplicitCurves ? [min, max] : [])],
        false,
      )
    : { min, max };

  const legend = (
    <div className="local-visual-plot-legend" role="list" aria-label={t('Curve legend', '曲线图例')}>
      {curves.map((curve, index) => (
        <div
          key={`curve-legend-${index}`}
          className={`local-visual-plot-legend-item${focusedCurve === index ? ' is-focused' : ''}`}
          role="listitem"
        >
          <span className="local-visual-swatch" style={{ backgroundColor: SERIES_COLORS[index % SERIES_COLORS.length] }} aria-hidden="true" />
          {useMafs ? (
            <button
              type="button"
              className="local-visual-plot-legend-button"
              aria-pressed={focusedCurve === index}
              title={t('Focus this curve', '聚焦这条曲线')}
              onClick={() => setFocusedCurve((current) => (current === index ? null : index))}
            >
              <span className="local-visual-plot-legend-text">
                <span className="local-visual-plot-formula"><LatexView source={curve.source} /></span>
              </span>
            </button>
          ) : (
            <span className="local-visual-plot-legend-text">
              <span className="local-visual-plot-formula"><LatexView source={curve.source} /></span>
            </span>
          )}
        </div>
      ))}
    </div>
  );

  if (finitePoints.length === 0) {
    return (
      <VisualShell context={context}>
        <VisualFrame className="local-visual-plot" label={label}>
          <VisualMessage message={t('No plottable values in the current range', '当前范围内没有可绘制的值')} />
          <Notes notes={notes} />
          {legend}
        </VisualFrame>
      </VisualShell>
    );
  }

  const yValues = finitePoints.map((point) => point.y);
  const yDomain = chartDomain(yValues, false);
  const yTicks = niceTicks(yDomain.min, yDomain.max, 5);
  const xTicks = niceTicks(xDomain.min, xDomain.max, 5);
  const plotLeft = axisLeft(yTicks, Boolean(yLabel));
  const plotRight = PLOT_WIDTH - 14;
  const plotTop = 16;
  const plotBottom = PLOT_HEIGHT - 46;
  const plotWidth = plotRight - plotLeft;
  const plotHeight = plotBottom - plotTop;
  const xOf = (x: number) => plotLeft + ((x - xDomain.min) / (xDomain.max - xDomain.min)) * plotWidth;
  const yOf = (y: number) => plotTop + ((yDomain.max - y) / (yDomain.max - yDomain.min)) * plotHeight;

  const explicitPoints = curves
    .filter((curve) => curve.kind === 'explicit')
    .flatMap((curve) => curve.points)
    .filter((point): point is PlotPoint & { y: number } =>
      point.y !== null && Number.isFinite(point.y) && Number.isFinite(point.x));
  const medianAbs = median(explicitPoints.map((point) => Math.abs(point.y)));
  const consecutiveDeltas: number[] = [];
  for (const curve of curves) {
    if (curve.kind !== 'explicit') continue;
    for (let index = 1; index < curve.points.length; index += 1) {
      const previous = curve.points[index - 1];
      const current = curve.points[index];
      if (previous.y !== null && current.y !== null) {
        consecutiveDeltas.push(Math.abs(current.y - previous.y));
      }
    }
  }
  const medianDelta = median(consecutiveDeltas);
  const ySpan = yDomain.max - yDomain.min;
  const curveSegments = curves.map((curve) => {
    if (curve.kind === 'implicit') return curve.segments;
    if (curve.kind === 'parametric' || curve.kind === 'polar') return parametricSegments(curve.points, xDomain, yDomain);
    return plotSegments(curve.points, ySpan, medianAbs, medianDelta);
  });

  const readoutBudget: LatexEvaluationBudget = { steps: 0, limit: MAX_LOCAL_PLOT_STEPS };
  const valueAt = (curve: PlotCurve, x: number): number | null => {
    if (!curve.expression || curve.kind !== 'explicit') return null;
    try {
      const curveEnvironment = mathItems[curves.indexOf(curve)]?.environment ?? environment;
      const value = curve.expression.evaluate(x, curveEnvironment, readoutBudget);
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    } catch {
      return null;
    }
  };
  const nearestPoint = (curve: PlotCurve, x: number): PlotPoint | null => {
    let best: PlotPoint | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    const consider = (point: PlotPoint): void => {
      if (point.y === null || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
      const distance = Math.abs(point.x - x);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = point;
      }
    };
    for (const point of curve.points) consider(point);
    for (const segment of curve.segments) for (const point of segment) consider(point);
    return best;
  };

  const clampX = (value: number) => Math.max(xDomain.min, Math.min(xDomain.max, value));
  const step = (xDomain.max - xDomain.min) / 100;

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0) return;
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    setActiveX(xDomain.min + ratio * (xDomain.max - xDomain.min));
  };

  const handleKeyDown = (event: ReactKeyboardEvent<Element>) => {
    const multiplier = event.shiftKey ? 10 : 1;
    let next: number | null = activeX;
    if (event.key === 'ArrowRight') next = (activeX ?? (xDomain.min + xDomain.max) / 2) + step * multiplier;
    else if (event.key === 'ArrowLeft') next = (activeX ?? (xDomain.min + xDomain.max) / 2) - step * multiplier;
    else if (event.key === 'Home') next = xDomain.min;
    else if (event.key === 'End') next = xDomain.max;
    else return;
    event.preventDefault();
    event.stopPropagation();
    setActiveX(clampX(next));
  };

  const readX = staticMode || activeX === null ? null : clampX(activeX);
  const surfaceSegments: PlotSurfaceSegment[] = [];
  for (let curveIndex = 0; curveIndex < curveSegments.length; curveIndex += 1) {
    for (const points of curveSegments[curveIndex]) {
      if (points.length > 1) surfaceSegments.push({ curve: curveIndex, points });
    }
  }
  const curvePointAt = (curveIndex: number, x: number): { x: number; y: number } | null => {
    const curve = curves[curveIndex];
    if (!curve) return null;
    const explicitValue = valueAt(curve, x);
    if (explicitValue !== null) return { x, y: explicitValue };
    const nearest = nearestPoint(curve, x);
    return nearest && nearest.y !== null ? { x: nearest.x, y: nearest.y } : null;
  };
  const plotLabel = t(
    `${label}, range ${formatNumber(min)} to ${formatNumber(max)}, ${samples} samples`,
    `${label}，区间 ${formatNumber(min)} 到 ${formatNumber(max)}，${samples} 个采样点`,
  );
  const readout = readX === null
    ? t(
        `Range [${formatNumber(min)}, ${formatNumber(max)}] · ${samples} samples; use arrow keys or pointer to read values`,
        `区间 [${formatNumber(min)}, ${formatNumber(max)}] · ${samples} 个采样点；用方向键或指针读取数值`,
      )
    : `${t(`x = ${formatNumber(readX)}; `, `x = ${formatNumber(readX)}；`)}${curves
        .map((curve, index) => {
          const explicitValue = valueAt(curve, readX);
          const point = explicitValue === null ? nearestPoint(curve, readX) : null;
          const value = explicitValue ?? point?.y ?? null;
          const status = curve.error
            ? t('cannot compute', '无法计算')
            : value === null
              ? t('undefined', '无定义')
              : formatNumber(value);
          return t(`Curve ${index + 1}: `, `曲线 ${index + 1}：`) + status;
        })
        .join(t('; ', '；'))}`;

  const activeMarks = readX === null
    ? null
    : curves.map((curve, index) => {
        const explicitValue = valueAt(curve, readX);
        const point = explicitValue === null ? nearestPoint(curve, readX) : null;
        const value = explicitValue ?? point?.y ?? null;
        if (value === null) return null;
        const markX = point && explicitValue === null ? point.x : readX;
        return (
          <circle
            key={`active-${index}`}
            className="local-visual-active-point"
            cx={xOf(markX)}
            cy={yOf(value)}
            r={4.5}
            style={{
              fill: SERIES_COLORS[index % SERIES_COLORS.length],
              stroke: 'var(--rmd-chart-mark-stroke, var(--surface))',
            }}
            strokeWidth={1.5}
          />
        );
      });

  return (
    <VisualShell context={context}>
      <VisualFrame className="local-visual-plot" label={label} component="plot">
        {staticMode ? null : (
          <div
            className={useMafs ? 'local-visual-readout local-visual-sr-only' : 'local-visual-readout'}
            id={readoutId}
            aria-live="polite"
            data-rmd-part="readout"
          >
            {readout}
          </div>
        )}
        <div className="local-visual-svg-wrap" data-rmd-part="plot">
          {useMafs ? (
            <MafsPlotSurface
              label={plotLabel}
              readoutId={readoutId}
              xDomain={xDomain}
              yDomain={yDomain}
              segments={surfaceSegments}
              colors={SERIES_COLORS}
              focused={focusedCurve}
              onFocusedChange={setFocusedCurve}
              onActiveXChange={setActiveX}
              curvePointAt={curvePointAt}
              onKeyDown={handleKeyDown}
              onFocus={() => setActiveX((current) => current ?? (xDomain.min + xDomain.max) / 2)}
              onBlur={() => setActiveX(null)}
            />
          ) : (
          <svg
            className="local-visual-svg"
            viewBox={`0 0 ${PLOT_WIDTH} ${PLOT_HEIGHT}`}
            role="group"
            aria-label={plotLabel}
            aria-describedby={staticMode ? undefined : readoutId}
            tabIndex={staticMode ? undefined : 0}
            onPointerMove={staticMode ? undefined : handlePointerMove}
            onPointerLeave={staticMode ? undefined : () => setActiveX(null)}
            onFocus={staticMode ? undefined : () => setActiveX((current) => current ?? (xDomain.min + xDomain.max) / 2)}
            onBlur={staticMode ? undefined : () => setActiveX(null)}
            onKeyDown={staticMode ? undefined : handleKeyDown}
          >
            {yTicks.map((tick) => (
              <g key={`y-${tick}`}>
                <line className="local-visual-grid-line" x1={plotLeft} x2={plotRight} y1={yOf(tick)} y2={yOf(tick)} />
                <text className="local-visual-axis-label" x={plotLeft - 6} y={yOf(tick)} textAnchor="end" dominantBaseline="central">
                  {formatAxisNumber(tick)}
                </text>
              </g>
            ))}
            {yDomain.min < 0 && yDomain.max > 0 ? (
              <line className="local-visual-zero-line" x1={plotLeft} x2={plotRight} y1={yOf(0)} y2={yOf(0)} />
            ) : null}
            <line className="local-visual-axis-line" x1={plotLeft} x2={plotRight} y1={plotBottom} y2={plotBottom} />
            <line className="local-visual-axis-line" x1={plotLeft} x2={plotLeft} y1={plotTop} y2={plotBottom} />
            {xTicks.map((tick) => (
              <g key={`x-${tick}`}>
                <line className="local-visual-tick" x1={xOf(tick)} x2={xOf(tick)} y1={plotBottom} y2={plotBottom + 5} />
                <text className="local-visual-axis-label" x={xOf(tick)} y={plotBottom + 19} textAnchor="middle">
                  {formatAxisNumber(tick)}
                </text>
              </g>
            ))}
            {xLabel ? (
              <text className="local-visual-axis-title" x={(plotLeft + plotRight) / 2} y={PLOT_HEIGHT - 2} textAnchor="middle">
                <AxisTitleLabel text={xLabel} max={Math.max(8, Math.floor((plotRight - plotLeft) / 12))} />
              </text>
            ) : null}
            {yLabel ? (
              <text
                className="local-visual-axis-title"
                transform={`translate(12 ${(plotTop + plotBottom) / 2}) rotate(-90)`}
                textAnchor="middle"
              >
                <AxisTitleLabel text={yLabel} max={Math.max(8, Math.floor((plotBottom - plotTop) / 12))} />
              </text>
            ) : null}
            {curveSegments.map((segments, curveIndex) =>
              segments.map((segment, segmentIndex) => {
                if (segment.length < 2) return null;
                const d = segment.map((point, index) => `${index === 0 ? 'M' : 'L'} ${xOf(point.x)} ${yOf(point.y)}`).join(' ');
                return (
                  <path
                    key={`curve-${curveIndex}-${segmentIndex}`}
                    className="local-visual-plot-line"
                    d={d}
                    fill="none"
                    style={{ stroke: SERIES_COLORS[curveIndex % SERIES_COLORS.length] }}
                    strokeWidth={2.4}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                );
              }),
            )}
            {readX !== null ? (
              <line className="local-visual-guide" x1={xOf(readX)} x2={xOf(readX)} y1={plotTop} y2={plotBottom} />
            ) : null}
            {activeMarks}
          </svg>
          )}
        </div>
        <Notes notes={notes} />
        {legend}
      </VisualFrame>
    </VisualShell>
  );
}

/* ------------------------------------------------------------------ */
/* Diagram                                                             */
/* ------------------------------------------------------------------ */

type DiagramTone = 'neutral' | 'success' | 'warning';

interface DiagramModelNode {
  id: string;
  label: string;
  tone: DiagramTone;
  children: readonly LocalComponentContent[];
}

interface DiagramModelEdge {
  key: string;
  from: string;
  to: string;
  label: string;
}

const DIAGRAM_WIDE_CHAR =
  /[ᄀ-ᅟ⺀-〿぀-㏿㐀-䶿一-鿿가-힯豈-﫿︰-﹏＀-｠￠-￦]/u;

function estimateDiagramTextWidth(text: string): number {
  let em = 0;
  for (const char of text) {
    if (DIAGRAM_WIDE_CHAR.test(char)) em += 1;
    else if (/\s/u.test(char)) em += 0.3;
    else em += 0.58;
  }
  return em * DIAGRAM_EDGE_LABEL_FONT_SIZE;
}

function fitDiagramLabelLine(text: string, maxWidth: number, fontScale = 1): string {
  if (estimateDiagramTextWidth(text) * fontScale <= maxWidth) return text;
  let line = '';
  for (const char of text) {
    if (estimateDiagramTextWidth(`${line}${char}…`) * fontScale > maxWidth) break;
    line += char;
  }
  return `${line.trimEnd()}…`;
}

function wrapDiagramLabel(label: string, maxWidth = DIAGRAM_EDGE_LABEL_MAX_WIDTH, fontScale = 1): string[] {
  const lines: string[] = [];
  let line = '';
  for (const char of label) {
    if (line && estimateDiagramTextWidth(line + char) * fontScale > maxWidth) {
      lines.push(line);
      line = char;
    } else {
      line += char;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= DIAGRAM_EDGE_LABEL_MAX_LINES) return lines;
  const kept = lines.slice(0, DIAGRAM_EDGE_LABEL_MAX_LINES);
  kept[DIAGRAM_EDGE_LABEL_MAX_LINES - 1] = fitDiagramLabelLine(
    lines.slice(DIAGRAM_EDGE_LABEL_MAX_LINES - 1).join(''),
    maxWidth,
    fontScale,
  );
  return kept;
}

interface DiagramLabelMetrics {
  width: number;
  height: number;
  lines: string[];
}

function diagramLabelMetrics(label: string): DiagramLabelMetrics {
  const lines = wrapDiagramLabel(label);
  const width = lines.reduce((widest, line) => Math.max(widest, estimateDiagramTextWidth(line)), 0);
  return {
    width: width + DIAGRAM_EDGE_LABEL_PAD_X * 2,
    height: lines.length * DIAGRAM_EDGE_LABEL_LINE_HEIGHT + DIAGRAM_EDGE_LABEL_PAD_Y * 2,
    lines,
  };
}

export function DiagramView(context: LocalComponentContext) {
  const view = useComponentView(context);
  const { content, mode, t } = view;
  const interactive = mode !== 'static';
  // Every interactive diagram shares one implementation and one inspector; the
  // static pass keeps the plain node/edge list without focusable marks.
  const [inspectorReset, setInspectorReset] = useState(0);
  const [zoom, setZoom] = useState(1);
  const inspector = useDiagramInspector(interactive && context.visible, inspectorReset);
  const [localSelected, setLocalSelected] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  useResetToken(context, () => {
    setInspectorReset(value => value + 1);
    setZoom(1);
    setLocalSelected(null);
    setWriteError(null);
  });

  const instanceId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const markerId = `local-diagram-arrow-${instanceId}`;
  const descriptionId = `local-diagram-description-${instanceId}`;
  const tooltipId = `local-diagram-tooltip-${instanceId}`;
  const title = textAttr(context, 'label', '') || t('Diagram', '图解');
  const directionRaw = String(context.props.direction ?? 'right').trim().toLowerCase();
  const direction = directionRaw === 'down' ? 'down' : 'right';
  const componentChildren = content.children.filter((child) => child.kind === 'component');

  const notes: string[] = [];
  const nodes: DiagramModelNode[] = [];
  const seenIds = new Set<string>();
  for (const child of componentChildren) {
    if (child.name !== 'node') continue;
    const id = (child.attrs.id ?? '').trim();
    if (!id) {
      notes.push(t('Ignored a node without an id.', '已忽略缺少 id 的节点。'));
      continue;
    }
    if (seenIds.has(id)) {
      notes.push(t(`Duplicate node id ${id}; ignored the later node.`, `节点 id 重复（${id}），已忽略后一个节点。`));
      continue;
    }
    seenIds.add(id);
    const toneRaw = String(child.props.tone ?? 'neutral').trim();
    const tone: DiagramTone = toneRaw === 'success' || toneRaw === 'warning' ? toneRaw : 'neutral';
    const label = typeof child.props.label === 'string'
      ? child.props.label
      : (child.attrs.label ?? id);
    nodes.push({ id, label: label || id, tone, children: child.children });
  }

  const edges: DiagramModelEdge[] = [];
  const edgeKeys = new Set<string>();
  for (const child of componentChildren) {
    if (child.name !== 'edge') continue;
    const from = (child.attrs.from ?? '').trim();
    const to = (child.attrs.to ?? '').trim();
    if (!from || !to || !seenIds.has(from) || !seenIds.has(to)) {
      notes.push(t(`Edge ${from || '?'} → ${to || '?'} references a missing endpoint; ignored.`, `连线 ${from || '?'} → ${to || '?'} 缺少端点，已忽略。`));
      continue;
    }
    const label = typeof child.props.label === 'string' ? child.props.label : '';
    const key = `${from}\u0000${to}\u0000${label}`;
    if (edgeKeys.has(key)) {
      notes.push(t(`Duplicate edge: ${from} → ${to}${label ? ` (${label})` : ''}; ignored.`, `重复连线：${from} → ${to}${label ? `（${label}）` : ''}，已忽略。`));
      continue;
    }
    edgeKeys.add(key);
    edges.push({ key, from, to, label });
  }

  const layoutInput: DiagramLayoutInput = {
    direction,
    nodes: nodes.map((entry) => ({ id: entry.id, width: interactive ? 164 : DIAGRAM_NODE_WIDTH, height: interactive ? 64 : DIAGRAM_NODE_HEIGHT })),
    edges: edges.map((edge) => {
      const metrics = edge.label ? diagramLabelMetrics(edge.label) : null;
      return {
        id: edge.key,
        from: edge.from,
        to: edge.to,
        label: edge.label,
        labelWidth: metrics?.width,
        labelHeight: metrics?.height,
      };
    }),
  };
  const layoutKey = diagramLayoutKey(layoutInput);
  const fallbackLayout = useMemo(() => createDiagramLayoutFallback(layoutInput), [layoutKey]);
  const [resolvedLayout, setResolvedLayout] = useState<{ key: string; layout: DiagramLayoutResult } | null>(null);
  useEffect(() => {
    if (layoutInput.nodes.length === 0) return undefined;
    let active = true;
    layoutDiagram(layoutInput)
      .then((result) => {
        if (active) setResolvedLayout({ key: layoutKey, layout: result });
      })
      .catch(() => {
        /* The fallback already provides a usable layout. */
      });
    return () => {
      active = false;
    };
  }, [layoutKey]);
  const layout = resolvedLayout && resolvedLayout.key === layoutKey ? resolvedLayout.layout : fallbackLayout;

  if (nodes.length === 0) {
    return (
      <VisualShell context={context}>
        <VisualFrame className="local-visual-diagram" label={title}>
          <VisualMessage message="diagram requires at least one node." kind="alert" />
          <Notes notes={notes} />
        </VisualFrame>
      </VisualShell>
    );
  }

  let runtimeSelected: string | null = null;
  try {
    const value = context.runtime.get(content);
    if (typeof value === 'string') runtimeSelected = value;
  } catch {
    runtimeSelected = null;
  }
  const ids = new Set(nodes.map((entry) => entry.id));
  const initialAttr = (content.attrs.initial ?? '').trim();
  const fallbackId = initialAttr && ids.has(initialAttr) ? initialAttr : nodes[0].id;
  const selectedId =
    runtimeSelected && ids.has(runtimeSelected)
      ? runtimeSelected
      : localSelected && ids.has(localSelected)
        ? localSelected
        : fallbackId;
  const inspectedNode = interactive ? nodes.find(entry => entry.id === inspector.active?.id) : undefined;
  const relatedIds = new Set<string>();
  if (inspectedNode) {
    relatedIds.add(inspectedNode.id);
    for (const edge of edges) {
      if (edge.from === inspectedNode.id || edge.to === inspectedNode.id) {
        relatedIds.add(edge.from); relatedIds.add(edge.to);
      }
    }
  }
  const staticSelectedId =
    runtimeSelected && ids.has(runtimeSelected)
      ? runtimeSelected
      : initialAttr && ids.has(initialAttr)
        ? initialAttr
        : null;

  const select = (id: string) => {
    setLocalSelected(id);
    setWriteError(null);
    const diagnostics = context.runtime.set(content, id);
    if (diagnostics.length > 0) {
      setWriteError(diagnostics.map((diagnostic) => t(formatLocalDiagnostic(diagnostic, 'en'), formatLocalDiagnostic(diagnostic, 'zh'))).join('; '));
    }
  };

  const edgePaths: ReactNode[] = [];
  const edgeLabels: ReactNode[] = [];

  for (const edge of edges) {
    const edgeLayout = layout.edges.get(edge.key);
    if (!edgeLayout || edgeLayout.sections.length === 0) continue;
    const path = diagramEdgePath(edgeLayout.sections);
    const related = inspectedNode && (edge.from === inspectedNode.id || edge.to === inspectedNode.id);
    const edgeClass = inspectedNode ? related ? ' is-related' : ' is-muted' : '';
    edgePaths.push(
      <g key={`edge-${edge.key}`} className={`local-visual-edge${edgeClass}`}>
        <path
          d={path}
          fill="none"
          style={{ stroke: related ? 'var(--accent)' : 'var(--ink-muted)' }}
          strokeWidth={related ? 2 : 1.6}
          markerEnd={`url(#${markerId})`}
        />
      </g>,
    );
    if (!edge.label) continue;
    const labelBox = edgeLayout.label;
    if (!labelBox) continue;
    const label = diagramLabelMetrics(edge.label);
    const labelX = labelBox.x + labelBox.width / 2;
    const labelY = labelBox.y + labelBox.height / 2;
    edgeLabels.push(
      <g key={`edge-label-${edge.key}`} className={`local-visual-edge-label-group${edgeClass}`}>
        <text className="local-visual-edge-label" x={labelX} y={labelY} textAnchor="middle" dominantBaseline="middle">
          {label.lines.map((line, index) => (
            <tspan
              key={index}
              x={labelX}
              y={labelY + (index - (label.lines.length - 1) / 2) * DIAGRAM_EDGE_LABEL_LINE_HEIGHT}
            >
              {line}
            </tspan>
          ))}
        </text>
      </g>,
    );
  }

  return (
    <VisualShell context={context}>
      <VisualFrame
        className={`local-visual-diagram${interactive ? ' rmd-diagram' : ' local-static-diagram'}`}
        label={title}
        component="diagram"
      >
        {interactive ? <div className="rmd-diagram-toolbar" data-rmd-part="toolbar">
          <span>{t(`${nodes.length} nodes · ${edges.length} connections`, `${nodes.length} 个节点 · ${edges.length} 条连线`)}</span>
          <div className="rmd-diagram-zoom" role="group" aria-label={t('Diagram zoom', '图解缩放')}>
            <button type="button" data-rmd-appearance="custom" aria-label={t('Zoom out', '缩小图解')} disabled={zoom <= .2} onClick={() => { inspector.close(); setZoom(value => Math.max(.2, Math.round((value - .15) * 100) / 100)); }}>−</button>
            <button type="button" data-rmd-appearance="custom" aria-label={t('Reset zoom', '重置缩放')} onClick={() => { inspector.close(); setZoom(1); }}>{Math.round(zoom * 100)}%</button>
            <button type="button" data-rmd-appearance="custom" aria-label={t('Zoom in', '放大图解')} disabled={zoom >= 1.6} onClick={() => { inspector.close(); setZoom(value => Math.min(1.6, Math.round((value + .15) * 100) / 100)); }}>+</button>
            <button type="button" data-rmd-appearance="custom" onClick={event => { inspector.close(); const available = event.currentTarget.closest('figure')?.querySelector('.rmd-diagram-stage')?.clientWidth ?? layout.width; setZoom(Math.max(.2, Math.min(1.25, (available - 24) / layout.width))); }}>{t('Fit', '适应宽度')}</button>
          </div>
        </div> : null}
        <div className={`local-visual-svg-wrap${interactive ? ' rmd-diagram-stage' : ''}`} data-rmd-part="plot">
          <svg
            className="local-visual-svg local-visual-diagram-svg"
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            width={interactive ? layout.width * zoom : layout.width}
            height={interactive ? layout.height * zoom : layout.height}
            role="group"
            aria-label={
              interactive
                ? t(`${title}, with ${nodes.length} nodes and ${edges.length} edges; focus a node to inspect and press Enter to select`, `${title}，共 ${nodes.length} 个节点、${edges.length} 条连线；聚焦查看说明，回车选择节点`)
                : t(
                    `${title}, with ${nodes.length} nodes and ${edges.length} edges`,
                    `${title}，共 ${nodes.length} 个节点、${edges.length} 条连线`,
                  )
            }
            aria-describedby={descriptionId}
          >
            <defs>
              <marker
                id={markerId}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="8"
                markerHeight="8"
                markerUnits="userSpaceOnUse"
                orient="auto-start-reverse"
              >
                <path d="M 1 1 L 9 5 L 1 9 L 3 5 Z" style={{ fill: 'var(--ink-muted)' }} />
              </marker>
            </defs>
            {edgePaths}
            {nodes.map((entry) => {
              const position = layout.nodes.get(entry.id);
              if (!position) return null;
              const selected = interactive
                ? entry.id === selectedId
                : staticSelectedId !== null && entry.id === staticSelectedId;
              const lines = interactive
                ? wrapDiagramLabel(entry.label.replace(/\s+/gu, ' ').trim(), position.width - 32, 13 / DIAGRAM_EDGE_LABEL_FONT_SIZE)
                : wrapLabel(entry.label, 8, 2);
              return (
                <g
                  key={`node-${entry.id}`}
                  className={`local-visual-node local-visual-node-${entry.tone}${selected ? ' is-selected' : ''}${inspectedNode?.id === entry.id ? ' is-active' : ''}${inspectedNode && !relatedIds.has(entry.id) ? ' is-muted' : ''}`}
                  data-diagram-node={interactive ? '' : undefined}
                  data-rmd-part="node"
                  transform={`translate(${position.x} ${position.y})`}
                  role={interactive ? 'button' : undefined}
                  tabIndex={interactive ? 0 : undefined}
                  aria-pressed={interactive ? selected : undefined}
                  aria-label={interactive ? entry.label : undefined}
                  aria-haspopup={interactive ? 'dialog' : undefined}
                  aria-expanded={interactive ? inspectedNode?.id === entry.id : undefined}
                  aria-controls={interactive && inspectedNode?.id === entry.id ? tooltipId : undefined}
                  aria-describedby={interactive && inspectedNode?.id === entry.id ? `${tooltipId}-body` : undefined}
                  onPointerEnter={interactive ? event => inspector.show(entry.id, event.currentTarget, 'pointer') : undefined}
                  onPointerLeave={interactive ? () => inspector.leave() : undefined}
                  onFocus={interactive ? event => inspector.show(entry.id, event.currentTarget, 'focus') : undefined}
                  onBlur={interactive ? () => inspector.leave('focus') : undefined}
                  onClick={interactive ? event => { select(entry.id); inspector.show(entry.id, event.currentTarget, 'click'); } : undefined}
                  onKeyDown={
                    interactive
                      ? (event: ReactKeyboardEvent<SVGElement>) => {
                          if (activationKey(event)) {
                            event.preventDefault();
                            select(entry.id);
                            inspector.show(entry.id, event.currentTarget, 'click');
                            return;
                          }
                          if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                            focusNeighbor(event, '[data-diagram-node]', 1);
                          } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                            focusNeighbor(event, '[data-diagram-node]', -1);
                          }
                        }
                      : undefined
                  }
                >
                  {interactive ? null : <title>{entry.label}</title>}
                  <rect
                    className="local-visual-node-shape"
                    x={-position.width / 2}
                    y={-position.height / 2}
                    width={position.width}
                    height={position.height}
                    rx={interactive ? 12 : 10}
                  />
                  <text className="local-visual-node-text" textAnchor="middle">
                    {lines.map((line, lineIndex) => (
                      <tspan key={lineIndex} x={0} y={(lineIndex - (lines.length - 1) / 2) * 16 + 4}>
                        {line}
                      </tspan>
                    ))}
                  </text>
                </g>
              );
            })}
            {edgeLabels}
          </svg>
        </div>
        {interactive ? <>
          <p className="rmd-diagram-hint">{t('Hover or focus to inspect · Click to select · Esc to close', '悬浮或聚焦查看说明 · 点击选择 · Esc 关闭')}</p>
          {inspectedNode ? <DiagramInspector inspector={inspector} id={tooltipId} title={inspectedNode.label} tone={inspectedNode.tone} closeLabel={t('Close node details', '关闭节点说明')}>
            {inspectedNode.children.length ? view.render(inspectedNode.children) : <p>{t('This node has no description.', '此节点没有说明。')}</p>}
          </DiagramInspector> : null}
        </> : (
          <div className="local-visual-diagram-detail local-static-diagram-detail">
            <dl className="local-static-diagram-nodes">
              {nodes.map((entry) => (
                <div key={`static-node-${entry.id}`} className="local-static-diagram-node">
                  <dt>{entry.label}</dt>
                  <dd>
                    {entry.children.length > 0 ? (
                      view.render(entry.children)
                    ) : (
                      <span>{t('This node has no description.', '此节点没有说明。')}</span>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        )}
        <ul id={descriptionId} className="local-visual-sr-only" aria-label={t('Nodes and edges', '节点与连线')}>
          {nodes.map((entry) => (
            <li key={`description-node-${entry.id}`}>{entry.label}</li>
          ))}
          {edges.map((edge) => {
            const from = nodes.find((entry) => entry.id === edge.from);
            const to = nodes.find((entry) => entry.id === edge.to);
            return (
              <li key={`description-edge-${edge.key}`}>
                {from?.label ?? edge.from} → {to?.label ?? edge.to}
                {edge.label ? ` (${edge.label})` : ''}
              </li>
            );
          })}
        </ul>
        {writeError ? <VisualMessage message={writeError} kind="alert" /> : null}
        <Notes notes={notes} />
      </VisualFrame>
    </VisualShell>
  );
}

/* ------------------------------------------------------------------ */
/* Node / column placeholders (parents own their rendering)            */
/* ------------------------------------------------------------------ */

export function NodeView(context: LocalComponentContext) {
  const authorRoot = useAuthorComponentRoot(context);
  const view = useComponentView(context);
  return <div className="local-tabpanel-body" {...authorRoot()}>{view.render()}</div>;
}
