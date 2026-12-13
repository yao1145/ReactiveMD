import type { CompileState } from './compiler-services';
import { semanticTask } from './compiler-services';
import {
  expressionEnv,
  fullInterpolation,
  scanInterpolations,
  singleFullInterpolation,
  suggestName,
  typeName,
} from './compiler-values';
import { compileExpression, expressionDependencyOffset, LocalExpressionError, type LocalExpression } from '../../../local/evaluation/expression/compile';
import { datasetName } from '../../../local/evaluation/expression/internal-names';
import type { LocalBinding, LocalDocument, LocalNode, LocalValue, LocalValueKind } from '../../../local/types';
import { decodedAttribute, readTagAt } from '../../../local/source/authoring-syntax';
import { walkLocalNodes } from '../../../local/source/source-context';
import { kernelRules, type KernelRule } from '../../../contracts/component-kernel';
import { isKernelAnchorId, kernelNavigationIssues, type KernelNavigationTarget } from '../../../local/configuration/kernel-value-rules';
import { createHeadingAnchors } from '../../../local/parsing/heading-anchors';
import type { AttrMap, AttrState } from './compiler-structure';
import { MAX_LOCAL_DATA_TABLE_ROWS } from '../../../contracts/limits';
import type { ReportForNode } from './compiler-embedding';

export function validateExpressions(
  state: CompileState, rejectAttribute?: (node: LocalNode) => void, reportForNode?: ReportForNode,
  interpolations?: readonly LocalNode[],
): void {
  let expressionEnvironment: ReturnType<typeof expressionEnv> | undefined;
  let names: string[] | undefined;
  let attributeOwner: LocalNode | undefined;
  let reportInterpolation: CompileState['report'] | undefined;
  let reportTask = state.report;
  const report: CompileState['report'] = (code, ...args) => {
    if (reportInterpolation) reportInterpolation(code, ...args);
    else if (attributeOwner && rejectAttribute && !code.includes('budget')) rejectAttribute(attributeOwner);
    else reportTask(code, ...args);
  };

  const expressionError = (error: unknown, base: number): void => {
    if (error instanceof LocalExpressionError) {
      if (isTransformExpressionError(error)) {
        reportTransformExpressionError(report, state.source, error, base);
        return;
      }
      report(
        `local.expression.${error.code || 'invalid'}`,
        `Expression error: ${error.message}`,
        base + (Number.isFinite(error.offset) ? error.offset : 0),
        undefined,
        { key: 'local.expression.error', params: {
          detail: error.message, code: error.code || 'invalid',
          near: state.source.slice(Math.max(base, base + error.offset - 16), base + error.offset + 24),
        } },
      );
      return;
    }
    report('local.expression.invalid', { key: 'local.expression.error', params: { detail: error instanceof Error ? error.message : String(error), code: 'invalid' } }, base, undefined);
  };

  const validate = (
    expression: string,
    base: number,
    expected: 'text' | 'number' | 'boolean' | 'string',
    attribute?: { node: LocalNode; name: string; segment?: number },
  ): LocalValueKind | null => {
    if (!expression.trim()) {
      report('local.expression.empty', { key: 'local.expression.empty' }, base, undefined);
      return null;
    }
    let compiled: LocalExpression | null = null;
    try {
      compiled = state.semantic?.expression(expression) ?? compileExpression(expression);
    } catch (error) {
      expressionError(error, base);
      return null;
    }
    if (!compiled) return null;
    const env = expressionEnvironment ??= expressionEnv(state);
    let missing = false;
    for (const dependency of compiled.dependencies) {
      if (!Object.hasOwn(env, dependency)) {
        const dataset = datasetName(dependency);
        if (dataset !== undefined) {
          const start = base + (expressionDependencyOffset(compiled, dependency) ?? 0);
          const range = attribute && authoredDatasetRange(state.source, attribute, compiled, dependency);
          report('local.dataset.unknown', { key: 'dataset.unknown', params: { name: dataset } }, range?.start ?? start, range?.end ?? start + dataset.length);
          missing = true;
          continue;
        }
        const suggestion = suggestName(dependency, names ??= Object.keys(env));
        report('local.binding.unknown', suggestion
            ? { key: 'local.binding.unknown.suggestion', params: { name: dependency, suggestion } }
            : { key: 'local.binding.unknown', params: { name: dependency } }, base + Math.max(0, expression.indexOf(dependency)), undefined);
        missing = true;
      }
    }
    if (missing) return null;
    let kind: LocalValueKind;
    try {
      kind = state.semantic ? state.semantic.infer(compiled,env) : compiled.inferType(env);
    } catch (error) {
      expressionError(error, base);
      return null;
    }
    if (expected === 'number' && kind !== 'number') {
      report('local.type', { key: 'local.type.number', params: { kind: typeName(kind) } }, base, undefined);
    } else if (expected === 'boolean' && kind !== 'boolean') {
      report('local.type', { key: 'local.type.boolean', params: { kind: typeName(kind) } }, base, undefined);
    } else if (expected === 'string' && kind !== 'string') {
      report('local.type', { key: 'local.type.string', params: { kind: typeName(kind) } }, base, undefined);
    } else if (expected === 'text' && (kind === 'array' || kind === 'number-array')) {
      report('local.type', { key: 'local.type.array' }, base, undefined);
    }
    return kind;
  };

  for (const node of interpolations ?? walkLocalNodes(state.nodes)) {
    if (node.type !== 'interpolation') continue;
    const kind = semanticTask(state, 'interpolation', node, taskReport => {
        reportTask = taskReport;
        const raw = state.source.slice(node.range.start + 2, Math.max(node.range.start + 2, node.range.end - 2));
        const value = node.value ?? '';
        const leading = Math.max(0, raw.indexOf(value));
        const base = node.range.start + 2 + leading;
        reportInterpolation = reportForNode?.(node);
        return validate(value, base, 'text');
    }, [node.value]);
    state.expressionKinds.set(node.id, kind);
  }

  reportInterpolation = undefined;
  for (const entry of state.entries) {
    // Declaration values are expressions, not text templates; they are
    // validated by resolveComputations with their own dependency graph.
    if (entry.name === 'computed' || entry.name === 'const') continue;
    if (!Object.values(entry.node.attrs ?? {}).some(value => value.includes('{{'))
      && !kernelRules(entry.kernel).some(rule => rule.kind === 'require-full-interpolation')) continue;
    semanticTask(state, 'attribute-expressions', entry.node, taskReport => {
      reportTask = taskReport;
      attributeOwner = entry.node;
      const attrs = state.attrs.get(entry.node.id) ?? {};
      const scoped = new Set<string>();
      const fullRequired = new Set<string>();
      for (const rule of kernelRules(entry.kernel)) {
        if (rule.kind === 'scoped-expressions') for (const name of rule.attributes) scoped.add(name);
        else if (rule.kind === 'row-values') {
          scoped.add(rule.rows);
          scoped.add(rule.key);
        } else if (rule.kind === 'validation-rule') scoped.add(rule.when);
        else if (rule.kind === 'require-full-interpolation') for (const name of rule.attributes) fullRequired.add(name);
      }
      for (const [name, info] of Object.entries(attrs)) {
        const prop = entry.kernel.props[name];
        if (!prop || prop.static) continue;
        const attribute = { node: entry.node, name };
        // Row-scoped and rule attributes have their own environment and are
        // validated by validateDataTables / validateValidations.
        if (scoped.has(name)) continue;
        if (prop.kind === 'string') {
          if (entry.node.literalAttributes || entry.node.macroLiteralAttrs?.includes(name)) continue;
          if (prop.dynamic) {
            // A full interpolation is a typed string expression; a literal is a
            // static fallback and has no expression to validate.
            if (info.dynamic) validate(info.expression ?? '', info.expressionOffset ?? info.offset, 'string', attribute);
            continue;
          }
          if (!info.raw.includes('{{')) continue;
          const scanned = scanInterpolations(info.raw);
          for (const offset of scanned.unterminated) {
            report('local.interpolation', { key: 'local.interpolation.unclosed' }, info.offset + offset, undefined);
          }
          for (const [index, segment] of scanned.segments.entries()) {
            validate(segment.expression, info.offset + segment.start, 'text', { ...attribute, segment: index });
          }
          continue;
        }
        if (!info.dynamic) continue;
        if (prop.kind === 'number') {
          validate(info.expression ?? '', info.expressionOffset ?? info.offset, 'number', attribute);
        } else if (prop.kind === 'boolean') {
          validate(info.expression ?? '', info.expressionOffset ?? info.offset, 'boolean', attribute);
        } else if (prop.kind === 'enum') {
          validate(info.expression ?? '', info.expressionOffset ?? info.offset, 'string', attribute);
        }
      }
      for (const name of fullRequired) {
        const info = attrs[name];
        if (entry.node.literalAttributes && (entry.definition?.id === 'reactive-md/if' || entry.definition?.id === 'reactive-md/else')
          && name === 'when' && typeof info?.value === 'boolean') continue;
        if (info && !singleFullInterpolation(info.raw)) {
          report('local.attribute.interpolation', { key: 'local.attribute.interpolation', params: { name, component: entry.name } }, info.offset, undefined);
        }
      }
    }, [entry.name]);
  }
}

/** Heading targets exclude explicit anchors so collisions are order independent. */
function navigationHeadingSlugs(
  state: CompileState,
  bindings: Record<string, LocalBinding>,
  initialState: Record<string, LocalValue>,
): ReadonlySet<string> {
  const document: LocalDocument = {
    syntax: 'local', source: state.source, nodes: state.nodes, initialState, bindings,
    ...(Object.keys(state.computations).length ? { computations: state.computations } : {}),
  };
  const namespace = '__local_core_check__';
  const anchors = createHeadingAnchors(document, namespace, false);
  const slugs = new Set<string>();
  for (const id of anchors.ids.values()) slugs.add(id.slice(namespace.length + 1));
  return slugs;
}

/**
 * Validate static navigation targets after bindings are known. Heading slugs
 * can depend on initial interpolation values, and explicit anchors must be
 * unique with each other and with headings.
 */
export function validateNavigation(
  state: CompileState,
  bindings: Record<string, LocalBinding>,
  initialState: Record<string, LocalValue>,
  reportForNode?: ReportForNode,
): void {
  let headingSlugs: ReadonlySet<string> | undefined;
  let explicit: Set<string> | undefined;
  let targets: KernelNavigationTarget[] | undefined;
  let targetOwners: Map<number, LocalNode> | undefined;
  for (const entry of state.entries) {
    let anchorAttribute: string | undefined;
    let targetAttribute: string | undefined;
    for (const rule of kernelRules(entry.kernel)) {
      if (rule.kind === 'anchor') anchorAttribute ??= rule.id;
      else if (rule.kind === 'navigation') targetAttribute ??= rule.target;
      if (anchorAttribute !== undefined && targetAttribute !== undefined) break;
    }
    if (anchorAttribute === undefined && targetAttribute === undefined) continue;
    const attrs = state.attrs.get(entry.node.id);
    if (!attrs) continue;
    const anchor = anchorAttribute === undefined ? undefined : attrs[anchorAttribute];
    if (anchor) {
      const report = reportForNode?.(entry.node) ?? state.report;
      const id = typeof anchor.value === 'string' ? anchor.value : '';
      if (!id || !isKernelAnchorId(id)) {
        report('local.anchor.id', { key: 'local.anchor.id', params: { id } }, anchor.offset, undefined);
      } else {
        explicit ??= new Set();
        if (explicit.has(id)) {
          report('local.anchor.duplicate', { key: 'local.anchor.duplicate', params: { id } }, anchor.offset, undefined);
        } else {
          explicit.add(id);
        }
        headingSlugs ??= navigationHeadingSlugs(state, bindings, initialState);
        if (headingSlugs.has(id)) {
          report('local.anchor.duplicate', { key: 'local.anchor.heading-collision', params: { id } }, anchor.offset, undefined);
        }
      }
    }
    const target = targetAttribute === undefined ? undefined : attrs[targetAttribute];
    if (target) {
      if (reportForNode) (targetOwners ??= new Map()).set(target.offset, entry.node);
      (targets ??= []).push({
        name: entry.name,
        target: typeof target.value === 'string' ? target.value : '',
        offset: target.offset,
      });
    }
  }

  if (!targets) return;
  headingSlugs ??= navigationHeadingSlugs(state, bindings, initialState);
  for (const issue of kernelNavigationIssues(targets, explicit ?? new Set(), headingSlugs)) {
    const owner = targetOwners?.get(issue.start);
    const report = owner && reportForNode ? reportForNode(owner) : state.report;
    report(
      issue.code,
      issue.message,
      issue.start,
      issue.end,
      { key: issue.key, ...(issue.params ? { params: issue.params } : {}) },
    );
  }
}

interface ScopedExpression {
  compiled: LocalExpression;
  /** Null when dependencies were missing or inference was not requested. */
  kind: LocalValueKind | null;
}

/** Transform failures carry their own registered codes instead of local.expression.*. */
function isTransformExpressionError(error: LocalExpressionError): boolean {
  return error.code.startsWith('local.transform.') || error.code === 'local.budget.transform';
}

/** Keep the current offset math and source excerpt for transform failures. */
function reportTransformExpressionError(
  report: CompileState['report'],
  source: string,
  error: LocalExpressionError,
  base: number,
): void {
  const offset = Number.isFinite(error.offset) ? error.offset : 0;
  report(
    error.code,
    `Expression error: ${error.message}`,
    base + offset,
    undefined,
    { key: 'local.expression.error', params: {
      detail: error.message, code: error.code,
      near: source.slice(Math.max(base, base + error.offset - 16), base + error.offset + 24),
    } },
  );
}

function reportExpressionError(state: CompileState, error: unknown, base: number): void {
  if (error instanceof LocalExpressionError) {
    if (isTransformExpressionError(error)) {
      reportTransformExpressionError(state.report, state.source, error, base);
      return;
    }
    state.report(
      `local.expression.${error.code || 'invalid'}`,
      `Expression error: ${error.message}`,
      base + (Number.isFinite(error.offset) ? error.offset : 0),
    );
    return;
  }
  state.report(
    'local.expression.invalid',
    `Expression error: ${error instanceof Error ? error.message : String(error)}`,
    base,
  );
}

export function authoredDatasetRange(
  source: string,
  attribute: { node: LocalNode; name: string; segment?: number },
  expression: LocalExpression,
  dependency: string,
): { start: number; end: number } | undefined {
  const name = datasetName(dependency);
  if (name === undefined) return undefined;
  const tag = readTagAt(source, attribute.node.range.start);
  const range = tag?.attrs.find(item => item.name === attribute.name)?.valueRange;
  if (!range) return undefined;
  const decoded = decodedAttribute(source, range);
  const authored = attribute.segment === undefined
    ? fullInterpolation(decoded.text)
    : scanInterpolations(decoded.text).segments[attribute.segment];
  if (!authored) return undefined;
  try {
    // Macro expansion may change the length of identifiers in the expression.
    const original = authored.expression === expression.source ? expression : compileExpression(authored.expression);
    const offset = expressionDependencyOffset(original, dependency);
    if (offset === undefined) return undefined;
    return {
      start: decoded.offsets[authored.start + offset],
      end: decoded.offsets[authored.start + offset + name.length],
    };
  } catch {
    return undefined;
  }
}

/**
 * Compile one expression against a caller-provided type environment. Used by
 * the row scope of data tables and by validation rules; ordinary attributes
 * keep using the document environment in validateExpressions.
 */
export function validateScopedExpression(
  state: CompileState,
  expression: string,
  base: number,
  env: Record<string, LocalValueKind>,
  infer: boolean,
  attribute: { node: LocalNode; name: string },
): ScopedExpression | null {
  if (!expression.trim()) {
    state.report('local.expression.empty', 'Interpolation expression cannot be empty.', base);
    return null;
  }
  let compiled: LocalExpression;
  try {
    compiled = state.semantic?.expression(expression) ?? compileExpression(expression);
  } catch (error) {
    reportExpressionError(state, error, base);
    return null;
  }
  // Only an undeclared-name suggestion needs the whole environment.
  let names: string[] | undefined;
  let missing = false;
  for (const dependency of compiled.dependencies) {
    if (!Object.hasOwn(env, dependency)) {
      missing = true;
      const dataset = datasetName(dependency);
      if (dataset !== undefined) {
        const range = authoredDatasetRange(state.source, attribute, compiled, dependency);
        const start = base + (expressionDependencyOffset(compiled, dependency) ?? 0);
        state.report('local.dataset.unknown', { key: 'dataset.unknown', params: { name: dataset } }, range?.start ?? start, range?.end ?? start + dataset.length);
        continue;
      }
      const suggestion = suggestName(dependency, names ??= Object.keys(env));
      state.report(
        'local.binding.unknown',
        `Reference to undeclared parameter ${dependency}.${suggestion ? ` Did you mean ${suggestion}?` : ''}`,
        base + Math.max(0, expression.indexOf(dependency)),
      );
    }
  }
  if (missing || !infer) return { compiled, kind: null };
  let kind: LocalValueKind;
  try {
    kind = state.semantic ? state.semantic.infer(compiled,env) : compiled.inferType(env);
  } catch (error) {
    reportExpressionError(state, error, base);
    return null;
  }
  return { compiled, kind };
}

/** Require a whole-value `{{ expression }}` attribute; returns its expression. */
export function fullExpressionAttribute(
  info: AttrState | undefined,
  code: string,
  component: string,
  attribute: string,
  state: CompileState,
): { expression: string; base: number } | null {
  if (!info) return null;
  const full = fullInterpolation(info.raw);
  if (!full) {
    state.report(
      code,
      `<${component}> ${attribute} must be exactly one {{ expression }} interpolation.`,
      info.offset,
      info.offset + info.raw.length,
    );
    return null;
  }
  if (!full.expression) {
    state.report('local.expression.empty', 'Interpolation expression cannot be empty.', info.offset + full.start);
    return null;
  }
  return { expression: full.expression, base: info.offset + full.start };
}

export function dataTableMaxRows(attrs: AttrMap, rule: Extract<KernelRule, { kind: 'data-table' }>): number {
  const info = attrs[rule.maxRows];
  const fallback = Math.min(rule.defaultMaxRows, MAX_LOCAL_DATA_TABLE_ROWS);
  if (
    info && !info.dynamic
    && typeof info.value === 'number'
    && Number.isInteger(info.value)
    && info.value > 0
    && info.value <= MAX_LOCAL_DATA_TABLE_ROWS
  ) return info.value;
  return fallback;
}
