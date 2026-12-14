import {
  compileExpression,
  createTransformStage,
  expressionDependencyOffset,
  localValueBudgetError,
  LocalExpressionError,
  MAX_TRANSFORM_STAGE_WORK,
  type LocalExpression,
} from './expression/compile';
import type {
  LocalComputation,
  LocalValue,
  LocalValueKind,
  SourceRange,
} from '../types';
import type { LocalDiagnosticDetails } from '../configuration/diagnostics';
import { currentMacroArgumentStage } from './expression/evaluation';
import type { TransformStage } from './expression/transform-budget';
import { MAX_LOCAL_DIAGNOSTICS } from '../../contracts/limits';
import { datasetName, isMacroArgument } from './expression/internal-names';
import type { SemanticGraph } from '../../compiler/core/semantics/semantic-graph';

/**
 * Declarations are resolved in one bounded pass: every expression is compiled
 * once, the dependency graph is topologically ordered with an iterative Kahn
 * walk (no recursion over long chains), and types are inferred once per node.
 * `const` values are evaluated statically so authors see domain errors at
 * compile time; the runtime evaluates `computed` values once per revision.
 */

export interface ComputationInput {
  name: string;
  kind: 'computed' | 'const';
  /** Trimmed expression between `{{` and `}}`. */
  source: string;
  /** Absolute source offset of the expression, used for diagnostics. */
  expressionOffset: number;
  /** Generated arithmetic is internal; project failures to the authored call. */
  authoredRange?: (offset: number) => SourceRange;
  /** Validate the authored arguments before relying on the lowered arithmetic. */
  documentCall?: {
    key: string;
    infer(env: Record<string, LocalValueKind>): LocalValueKind;
    report(error: unknown): void;
  };
  nodeId: string;
  range: { start: number; end: number };
  /** Map dataset dependencies to the original attribute text for diagnostics. */
  datasetRange?: (expression: LocalExpression, dependency: string) => SourceRange | undefined;
  /** A dataset's precomputed cell index. */
  value?: string[];
}

export type ComputationReport = (
  code: string,
  message: string | LocalDiagnosticDetails,
  start: number,
  end?: number,
  details?: LocalDiagnosticDetails,
) => void;

export interface ResolvedComputations {
  computations: Record<string, LocalComputation>;
  kinds: Record<string, LocalValueKind>;
  /** Dependency-safe order, excluding declarations that could not resolve. */
  order: string[];
  expressions: Map<string, LocalExpression>;
  constValues: Record<string, LocalValue>;
}

function dependencyRange(input: ComputationInput, compiled: LocalExpression | undefined, dependency: string) {
  const offset = compiled ? expressionDependencyOffset(compiled, dependency) : undefined;
  const at = offset ?? Math.max(0, input.source.indexOf(dependency));
  return input.authoredRange?.(at) ?? { start: input.expressionOffset + at, end: undefined };
}

/** Transform failures keep their registered codes instead of `local.expression.*`. */
function isTransformExpressionError(error: LocalExpressionError): boolean {
  return error.code.startsWith('local.transform.') || error.code === 'local.budget.transform';
}

function expressionError(
  report: ComputationReport,
  error: unknown,
  input: ComputationInput,
  code = 'local.expression',
): void {
  const base = input.expressionOffset;
  if (error instanceof LocalExpressionError) {
    const at = Number.isFinite(error.offset) ? error.offset : 0;
    const range = input.authoredRange?.(at);
    const offset = range?.start ?? base + at;
    if (isTransformExpressionError(error)) {
      report(
        error.code,
        `Expression error: ${error.message}`,
        offset,
        undefined,
        { key: 'local.expression.error', params: { detail: error.message, code: error.code } },
      );
      return;
    }
    report(
      `${code}.${error.code || 'invalid'}`,
      `Expression error: ${error.message}`,
      offset,
      range?.end,
    );
    return;
  }
  report(
    `${code}.invalid`,
    `Expression error: ${error instanceof Error ? error.message : String(error)}`,
    base,
  );
}

function normalizeError(error: unknown): LocalExpressionError {
  return error instanceof LocalExpressionError
    ? error
    : new LocalExpressionError('expression-eval', error instanceof Error ? error.message : String(error), 0);
}

interface Graph {
  order: string[];
  cyclic: string[];
}

/** Iterative Kahn walk; `depsOf` must only return names in `names`. */
function graphOrder(names: string[], depsOf: (name: string) => string[]): Graph {
  const present = new Set(names);
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const name of names) indegree.set(name, 0);
  for (const name of names) {
    for (const dependency of depsOf(name)) {
      if (!present.has(dependency)) continue;
      indegree.set(name, (indegree.get(name) ?? 0) + 1);
      const list = dependents.get(dependency);
      if (list) list.push(name);
      else dependents.set(dependency, [name]);
    }
  }
  const queue: string[] = [];
  for (const name of names) if ((indegree.get(name) ?? 0) === 0) queue.push(name);
  const order: string[] = [];
  for (let head = 0; head < queue.length; head += 1) {
    const name = queue[head];
    order.push(name);
    for (const dependent of dependents.get(name) ?? []) {
      const next = (indegree.get(dependent) ?? 0) - 1;
      indegree.set(dependent, next);
      if (next === 0) queue.push(dependent);
    }
  }
  const emitted = new Set(order);
  const cyclic = names.filter((name) => !emitted.has(name));
  return { order, cyclic };
}

/**
 * Topological order for metadata that has already been validated. The runtime
 * uses this to evaluate a hand-built document without trusting declaration
 * order; unresolved names are reported through `cyclic`.
 */
export function orderComputations(
  computations: Readonly<Record<string, { dependencies: readonly string[] }>>,
): { order: string[]; cyclic: string[] } {
  const names = Object.keys(computations);
  const present = new Set(names);
  return graphOrder(names, (name) => {
    const meta = computations[name];
    return meta ? meta.dependencies.filter((dependency) => present.has(dependency)) : [];
  });
}

export function resolveComputationGraph(
  inputs: ComputationInput[],
  controls: Record<string, LocalValueKind>,
  report: ComputationReport,
  externalNames: ReadonlySet<string> = new Set(),
  cache?:{expression(source:string):LocalExpression;infer(expression:LocalExpression,env:Record<string,LocalValueKind>):LocalValueKind},
  incremental?: SemanticGraph,
): ResolvedComputations {
  const expressions = new Map<string, LocalExpression>();
  const dependencies = new Map<string, string[]>();
  const byName = new Map<string, ComputationInput>();
  const names: string[] = [];
  const failed = new Set<string>();

  for (const input of inputs) {
    if (byName.has(input.name)) {
      // The compiler rejects duplicates before resolution; keep the first.
      continue;
    }
    byName.set(input.name, input);
    names.push(input.name);
  }
  const present = new Set(names);

  for (const name of names) {
    const input = byName.get(name)!;
    if (input.value !== undefined) {
      dependencies.set(name, []);
      continue;
    }
    let compiled: LocalExpression;
    try {
      compiled = cache?.expression(input.source) ?? compileExpression(input.source);
    } catch (error) {
      expressionError(report, error, input);
      failed.add(name);
      continue;
    }
    expressions.set(name, compiled);
    dependencies.set(name, [...compiled.dependencies]);
  }

  // Unknown references are reported once, at the expression, before any type
  // inference so a missing name never turns into an opaque "unknown name".
  for (const name of names) {
    if (failed.has(name)) continue;
    for (const dependency of dependencies.get(name) ?? []) {
      if (present.has(dependency) || Object.hasOwn(controls, dependency)) continue;
      const dataset = datasetName(dependency);
      const input = byName.get(name)!;
      const compiled = expressions.get(name);
      const range = (dataset !== undefined && compiled ? input.datasetRange?.(compiled, dependency) : undefined)
        ?? dependencyRange(input, compiled, dependency);
      const start = range.start;
      report(
        dataset === undefined ? 'local.computation.unknown' : 'local.dataset.unknown',
        dataset === undefined ? `Reference to undeclared parameter ${dependency} in computation "${name}".`
          : { key: 'dataset.unknown', params: { name: dataset } },
        start,
        dataset === undefined ? range.end : range.end ?? start + dataset.length,
      );
      failed.add(name);
      break;
    }
  }

  // `const` may only read other constants; reading a control or a computed
  // value is a static error. Mark direct violations first, then propagate to
  // constants that depend on an invalid constant (the indirect restriction).
  const invalidConst = new Set<string>();
  for (const name of names) {
    if (failed.has(name)) continue;
    const input = byName.get(name)!;
    if (input.kind !== 'const') continue;
    for (const dependency of dependencies.get(name) ?? []) {
      const dependencyKind = present.has(dependency) ? byName.get(dependency)!.kind : null;
      const range = dependencyRange(input, expressions.get(name), dependency);
      if (Object.hasOwn(controls, dependency)) {
        report(
          'local.computation.const',
          `Constant "${name}" cannot depend on ${externalNames.has(dependency) ? 'external data' : 'control parameter'} "${dependency}".`,
          range.start, range.end,
        );
        invalidConst.add(name);
      } else if (dependencyKind === 'computed') {
        report(
          'local.computation.const',
          `Constant "${name}" cannot depend on computed value "${dependency}".`,
          range.start, range.end,
        );
        invalidConst.add(name);
      }
    }
  }

  const { order, cyclic } = graphOrder(names, (name) => dependencies.get(name) ?? []);
  if (cyclic.length > 0) {
    const remaining = new Set(cyclic);
    // Follow dependency edges once to locate an actual cycle. Every remaining
    // declaration is still marked unresolved so nothing depends on it.
    const path: string[] = [];
    const seen = new Map<string, number>();
    let current = cyclic[0];
    while (!seen.has(current)) {
      seen.set(current, path.length);
      path.push(current);
      const next = (dependencies.get(current) ?? []).find((dependency) => remaining.has(dependency));
      if (next === undefined) break;
      current = next;
    }
    const cycle = seen.has(current) ? path.slice(seen.get(current)!) : [cyclic[0]];
    const summary = cycle.slice(0, 12).join(' → ') + (cycle.length > 12 ? ' → …' : ` → ${cycle[0]}`);
    for (const name of cycle.slice(0, MAX_LOCAL_DIAGNOSTICS)) {
      const input = byName.get(name)!;
      report(
        'local.computation.cycle',
        `Computation "${name}" is part of a dependency cycle: ${summary}.`,
        input.range.start,
        input.range.end,
      );
    }
    for (const name of cyclic) failed.add(name);
  }

  for (const name of order) {
    if (failed.has(name)) continue;
    if (byName.get(name)!.kind !== 'const' || invalidConst.has(name)) continue;
    if ((dependencies.get(name) ?? []).some((dependency) => {
      if (!present.has(dependency)) return false;
      const dependencyInput = byName.get(dependency)!;
      return dependencyInput.kind === 'const' && invalidConst.has(dependency);
    })) {
      const input = byName.get(name)!;
      report(
        'local.computation.const',
        `Constant "${name}" indirectly depends on a value that is not a constant.`,
        input.expressionOffset,
      );
      invalidConst.add(name);
    }
  }

  const kinds: Record<string, LocalValueKind> = {};
  const typeEnv: Record<string, LocalValueKind> = { ...controls };
  incremental?.sync('declared-input-kind', new Map(Object.entries(controls)));
  incremental?.removeOutputs('computed-kind', present);
  for (const name of order) {
    if (failed.has(name)) continue;
    const input = byName.get(name)!;
    if ((dependencies.get(name) ?? []).some((dependency) => failed.has(dependency))) {
      failed.add(name);
      continue;
    }
    const compiled = expressions.get(name)!;
    try {
      const infer = () => input.documentCall ? input.documentCall.infer(typeEnv)
        : cache ? cache.infer(compiled, typeEnv) : compiled.inferType(typeEnv);
      const kind = input.value !== undefined ? 'array' : incremental
        ? incremental.run('computation-type:' + name, [input.source, input.documentCall?.key,
          ...compiled.dependencies.map(dependency => present.has(dependency))], report, () => {
          for (const dependency of compiled.dependencies) {
            incremental.read(present.has(dependency) ? 'computed-kind' : 'declared-input-kind', dependency);
          }
          return infer();
        })
        : infer();
      kinds[name] = kind;
      typeEnv[name] = kind;
      incremental?.write('computed-kind', name, kind);
    } catch (error) {
      if (input.documentCall) input.documentCall.report(error);
      else expressionError(report, error, input);
      failed.add(name);
    }
  }

  // Constants are fully static; evaluate them once in dependency order so a
  // division by zero or an out-of-domain function is a compile diagnostic.
  // One stage covers the pass: every constant shares the transform work
  // budget of this compile evaluation.
  const constStage = createTransformStage();
  const constValues: Record<string, LocalValue> = {};
  const constEnv: Record<string, LocalValue> = {};
  // A constant that fails is already reported. Later constants read it
  // through a getter that throws this marker so they are skipped silently,
  // while branches that never read it still evaluate.
  const failedConstRead = new Error('failed constant read');
  incremental?.removeOutputs('const-value', present);
  const markFailedConst = (name: string) => {
    failed.add(name);
    incremental?.write('const-value', name, failedConstRead);
    Object.defineProperty(constEnv, name, {
      enumerable: true,
      configurable: true,
      get() {
        throw failedConstRead;
      },
    });
  };
  for (const name of order) {
    if (failed.has(name) || byName.get(name)!.kind !== 'const' || invalidConst.has(name)) continue;
    const input = byName.get(name)!;
    const compiled = expressions.get(name)!;
    try {
      let value: LocalValue;
      if (input.value !== undefined) value = input.value;
      else if (incremental) {
        const priorWork = constStage.work;
        const product = incremental.run('constant:' + name, [input.source], report, () => {
          for (const dependency of compiled.dependencies) incremental.read('const-value', dependency);
          // The running stage is used on a miss so budget errors retain the
          // same expression offset and partial work charge as a full pass.
          const value = compiled.evaluate(constEnv, constStage);
          return { value, work: constStage.work - priorWork };
        }, cached => priorWork + cached.work <= MAX_TRANSFORM_STAGE_WORK);
        constStage.work = priorWork + product.work;
        value = product.value;
      } else value = compiled.evaluate(constEnv, constStage);
      const budget = localValueBudgetError(value);
      if (budget) {
        report('local.computation.budget', `Constant "${name}": ${budget}`, input.expressionOffset);
        markFailedConst(name);
        continue;
      }
      constValues[name] = Array.isArray(value) ? value.slice() : value;
      constEnv[name] = constValues[name];
      incremental?.write('const-value', name, value);
    } catch (error) {
      if (error === failedConstRead) {
        markFailedConst(name);
        continue;
      }
      const normalized = normalizeError(error);
      const offset = Number.isFinite(normalized.offset) ? normalized.offset : 0;
      const range = input.authoredRange?.(offset);
      report(
        'local.computation.expression',
        `Constant "${name}" cannot be evaluated: ${normalized.message}`,
        range?.start ?? input.expressionOffset + offset, range?.end,
      );
      markFailedConst(name);
    }
  }

  const computations: Record<string, LocalComputation> = {};
  for (const name of names) {
    const input = byName.get(name)!;
    if (failed.has(name) || kinds[name] === undefined) continue;
    const meta: LocalComputation = {
      name,
      kind: input.kind,
      source: input.source,
      dependencies: [...(dependencies.get(name) ?? [])],
      type: kinds[name],
      nodeId: input.nodeId,
      range: { ...input.range },
    };
    if (input.kind === 'const' && Object.hasOwn(constValues, name)) {
      meta.value = constValues[name];
    }
    computations[name] = meta;
  }

  return { computations, kinds, order: order.filter((name) => !failed.has(name)), expressions, constValues };
}

export interface ComputationEvaluation {
  values: Record<string, LocalValue>;
  environment: Record<string, LocalValue>;
}

/**
 * Evaluate `computed` declarations against a control snapshot. Constants are
 * supplied from their static values and are never recalculated. Failures are
 * recorded rather than thrown; later declarations see a getter that rethrows
 * the original error only when the failing name is actually read, which keeps
 * short-circuited branches and independent consumers working.
 */
export function evaluateComputations(
  computations: Record<string, LocalComputation>,
  order: string[],
  expressions: Map<string, LocalExpression>,
  controls: Record<string, LocalValue>,
  constValues: Record<string, LocalValue>,
  unavailable: ReadonlyMap<string, LocalExpressionError> = new Map(),
  transactionStage?: TransformStage,
): ComputationEvaluation {
  const values: Record<string, LocalValue> = {};
  // One transaction shares one stage, so transform work accumulates across
  // every computed value and every trial evaluation for one control snapshot.
  const stage = transactionStage ?? createTransformStage();
  const env: Record<string, LocalValue> = {};
  for (const [key, value] of Object.entries(controls)) env[key] = value;
  for (const [key, error] of unavailable) {
    Object.defineProperty(env, key, {
      enumerable: true,
      configurable: true,
      get() {
        throw error;
      },
    });
  }
  for (const [key, value] of Object.entries(constValues)) {
    if (datasetName(key) === undefined) values[key] = value;
    env[key] = value;
  }
  for (const name of order) {
    const meta = computations[name];
    if (!meta || meta.kind === 'const') continue;
    const compiled = expressions.get(name);
    if (!compiled) continue;
    const evaluate = (evaluationStage = stage) => {
      const value = compiled.evaluate(env, evaluationStage);
      const budget = localValueBudgetError(value);
      if (budget) throw new LocalExpressionError('expression-budget', budget, 0);
      return value;
    };
    if (isMacroArgument(name)) {
      let outcome: { value: LocalValue } | { error: LocalExpressionError } | undefined;
      Object.defineProperty(env, name, {
        get() {
          if (!outcome) {
            try { outcome = { value: evaluate(currentMacroArgumentStage() ?? stage) }; }
            catch (error) { outcome = { error: normalizeError(error) }; }
          }
          if ('error' in outcome) throw outcome.error;
          return outcome.value;
        },
      });
      continue;
    }
    try {
      values[name] = env[name] = evaluate();
    } catch (error) {
      const normalized = normalizeError(error);
      Object.defineProperty(env, name, {
        configurable: true,
        get() { throw normalized; },
      });
    }
  }
  return { values, environment: env };
}

