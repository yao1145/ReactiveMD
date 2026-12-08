import { useState, type ReactNode } from 'react';
import { DefaultChart } from '../chart/default-chart';
import { generatedRowKey } from '../../local/evaluation/choice-values';
import { createTransformStage, currentTransformStage, withTransformStage } from '../../local/evaluation/expression/transform-budget';
import { VisualFrame } from './visual-frame';
import {
  SERIES_COLORS,
  formatAxisNumber,
  niceTicks,
  cellText,
  columnIsNumeric,
  selectionKeyIndex,
  rowSelectionKey,
  VisualMessage,
  Notes,
  VisualShell,
  type Localize,
} from './visual-helpers';
import { type LocalRenderMode, type LocalValue } from '../../react/component-utils';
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
import { AxisTitleLabel, axisLeft, chartDomain, codeUnitPrefix } from './visual-axis';

const CHART_WIDTH = 520;

const CHART_HEIGHT = 320;

function truncate(text: string, max: number): string {
  return text.length > max ? `${codeUnitPrefix(text, Math.max(1, max - 1))}…` : text;
}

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
