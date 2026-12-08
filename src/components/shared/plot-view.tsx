import {
  useContext,
  useId,
  useMemo,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { MafsPlotSurface, type PlotSurfaceSegment } from '../plot/mafs-visuals';
import { useHydrated } from './use-hydrated';
import { VisualFrame } from './visual-frame';
import {
  SERIES_COLORS,
  AxisTitleLabel,
  chartDomain,
  axisLeft,
  formatAxisNumber,
  niceTicks,
  VisualMessage,
  Notes,
  VisualShell,
  type Localize,
} from './visual-helpers';
import { LocalRenderIssue, LocalRenderIssueScope } from '../../react/rendering/document/render-issue';
import {
  MAX_LOCAL_PLOT_CURVES,
  MAX_LOCAL_PLOT_POINTS,
  MAX_LOCAL_PLOT_STEPS,
  LatexError,
  LatexView,
  compileLatex,
  compilePlotFormula,
  implicitGridSize,
  plotFormulaKind,
  sampleImplicit,
  sampleParametric,
  samplePlot,
  samplePolar,
  formatNumber,
  numberAttr,
  textAttr,
  useComponentView,
  useResetToken,
  type LatexEvaluationBudget,
  type LocalValue,
  type PlotPoint,
} from '../../react/component-utils';
import type { LocalComponentContext } from '../../react/component-api';

const PLOT_WIDTH = 520;
const PLOT_HEIGHT = 320;

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

interface PlotMath {
  id: string;
  source: string;
  scope?: Readonly<Record<string, string>>;
  environment?: Record<string, LocalValue>;
  formula?: ReturnType<typeof compilePlotFormula>;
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
  totalRequestedPoints: number;
  evaluation: LatexEvaluationBudget;
}

const PLOT_SAMPLE_CACHE_LIMIT = 64;
const documentPlotBudgets = new WeakMap<object, PlotBudgetState>();
const documentPlotSamples = new WeakMap<object, Map<string, PlotSampleResult>>();
const documentPlotFormulas = new WeakMap<object, Map<string, ReturnType<typeof compilePlotFormula>>>();

function plotBudgetState(runtime: object, revision: number): PlotBudgetState {
  let budget = documentPlotBudgets.get(runtime);
  if (!budget || budget.revision !== revision) {
    budget = {
      revision,
      requestedPoints: new Map(),
      totalRequestedPoints: 0,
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
  runtime: object,
  revision: number,
  read: (name: string) => LocalValue,
): string {
  let formulas = documentPlotFormulas.get(runtime);
  if (!formulas) documentPlotFormulas.set(runtime, formulas = new Map());
  const cache = formulas;
  return mathItems
    .map((child) => {
      try {
        const recipe = child.source.trim();
        let formula = cache.get(recipe);
        if (!formula) {
          formula = compilePlotFormula(recipe);
          if (cache.size === PLOT_SAMPLE_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
          cache.set(recipe, formula);
        }
        child.formula = formula;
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
    const kind = item.formula?.kind ?? plotFormulaKind(item.source) ?? 'explicit';
    return sum + (kind === 'implicit' ? implicitGridSize(samples) ** 2 : samples);
  }, 0);
  budget.totalRequestedPoints += requested - (budget.requestedPoints.get(nodeId) ?? 0);
  budget.requestedPoints.set(nodeId, requested);
  const total = budget.totalRequestedPoints;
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
      const formula = mathItem.formula ?? compilePlotFormula(source);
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
  const runtimeKey = context.runtime.identity;
  const environmentKey = plotEnvironmentKey(mathItems, environment, runtimeKey, revision,
    name => context.runtime.evaluate(name) as LocalValue);
  const sampleKey = `${cacheKey}\u0002${environmentKey}`;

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
