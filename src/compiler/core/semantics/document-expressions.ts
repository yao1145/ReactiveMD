import type { AnyLocalDocumentExpressionContract } from '../../../sdk/document-expressions';
import type { ComputationInput } from '../../../local/evaluation/computations';
import { LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2 } from '../../../sdk/document-expressions';
import { compileExpression, LocalExpressionError } from '../../../local/evaluation/expression/compile';
import { scanDocumentCall, type DocumentCallSpan } from '../../../local/evaluation/expression/document-call';
import type { InstalledExpressionFunction } from '../../../local/evaluation/expression/extensions';
import { inferAst } from '../../../local/evaluation/expression/inference';
import { Parser, type Ast } from '../../../local/evaluation/expression/syntax';
import { MAX_EXPRESSION_LENGTH } from '../../../local/evaluation/expression/values';
import type { LocalNode, SourceRange } from '../../../local/types';
import { decodedAttribute, readTagAt } from '../../../local/source/authoring-syntax';
import { replaceEmbeddingNodes } from './compiler-embedding';
import { semanticTask, type CompileState } from './compiler-services';
import { expressionEnv, fullInterpolation } from './compiler-values';

// A new built-in must never implicitly enable callbacks or lazy evaluation.
const math = new Set([
  'abs', 'sqrt', 'floor', 'ceil', 'round', 'min', 'max', 'pow', 'sin', 'cos', 'tan',
  'asin', 'acos', 'atan', 'exp', 'log', 'clamp',
]);

/** Postorder is evaluation order for eager numeric expressions. */
function numeric(node: Ast, visit?: (node: Ast) => void): void {
  if (node.kind === 'literal' && typeof node.value === 'number') return;
  if (node.kind === 'unary' && node.operator !== '!') numeric(node.operand, visit);
  else if (node.kind === 'binary' && ['+', '-', '*', '/', '%'].includes(node.operator)) {
    numeric(node.left, visit);
    numeric(node.right, visit);
  } else if (node.kind === 'call' && math.has(node.name)) {
    for (const arg of node.args) numeric(arg, visit);
  } else if (node.kind !== 'reference') {
    throw new LocalExpressionError('expression-type', 'Only eager numeric arguments and pure math calls are supported.', node.start);
  }
  visit?.(node);
}

interface Template {
  /** Per-function identity: an unrelated declaration must not evict this call. */
  key: string;
  parts: string[];
  legacy: boolean;
}

interface Plan {
  installed: Map<string, InstalledExpressionFunction>;
  templates: Map<string, Template>;
}

const plans = new WeakMap<AnyLocalDocumentExpressionContract, Plan>();

function prepare(contract: AnyLocalDocumentExpressionContract): Plan {
  const prior = plans.get(contract);
  if (prior) return prior;
  const installed = new Map<string, InstalledExpressionFunction>();
  const templates = new Map<string, Template>();
  for (const fn of contract.functions) {
    const { name, version, dependencies, body } = fn;
    const parameters = 'parameter' in fn ? [fn.parameter] : fn.parameters;
    const names = new Set(parameters.map(p => p.name));
    // No installed functions: direct and indirect recursion fail even in
    // otherwise unused declarations. No interpretation of a host callback.
    const parser = new Parser(body);
    const ast = parser.parse();
    const parts: string[] = [];
    let cursor = 0;
    numeric(ast, node => {
      if (node.kind === 'reference' && names.has(node.name) && parameters[parts.length]?.name === node.name) {
        parts.push(body.slice(cursor, node.start));
        cursor = node.start + node.name.length;
      } else if (parts.length < parameters.length || (node.kind === 'reference' && names.has(node.name))) {
        throw new TypeError(name + ' must evaluate each parameter once, in order, before any fallible operation.');
      }
    });
    parts.push(body.slice(cursor));
    for (const dep of dependencies) names.add(dep.name);
    if (names.size !== parser.dependencies.length || parser.dependencies.some(ref => !names.has(ref))) {
      throw new TypeError(name + ' body must use exactly its declared inputs.');
    }
    const types: Record<string, 'number'> = Object.create(null);
    for (const ref of names) types[ref] = 'number';
    if (inferAst(ast, types) !== 'number') throw new TypeError(name + ' must produce a number.');
    installed.set(name, { signature: { name, version, parameters: parameters.map(p => p.kind), dependencies, result: 'number' } });
    templates.set(name, { parts, key: JSON.stringify(fn), legacy: 'parameter' in fn });
  }
  const plan = { installed, templates };
  plans.set(contract, plan);
  return plan;
}

interface Expansion {
  value: string;
  ast: Ast;
  call: DocumentCallSpan;
  /** Offset of each authored argument in the lowered expression. */
  offsets: number[];
}

function expand(expression: string, template: Template, plan: Plan): Expansion {
  if (expression.length > MAX_EXPRESSION_LENGTH) {
    throw new LocalExpressionError('expression-budget', 'Document call exceeds the expression limit.', 0);
  }
  const ast = new Parser(expression, undefined, plan.installed).parse();
  const call = scanDocumentCall(expression)!;
  if (ast.kind !== 'extension' || call.close !== expression.length - 1) {
    throw new LocalExpressionError('expression-type', 'Use a single document call as the whole expression.', 0);
  }
  const offsets: number[] = [];
  let value = template.parts[0];
  for (const [index, arg] of ast.args.entries()) {
    numeric(arg);
    // v1 retained whitespace between the parentheses in its published value.
    const { start, end } = template.legacy ? { start: call.open + 1, end: call.close } : call.args[index];
    offsets.push(value.length + 1);
    value += '(' + expression.slice(start, end) + ')' + template.parts[index + 1];
  }
  // Reparse without extensions to enforce aggregate AST/length/depth budgets.
  try { compileExpression(value); }
  catch { throw new LocalExpressionError('expression-budget', 'Expanded call exceeds the expression limit.', 0); }
  return { value, ast, call, offsets };
}

/** Replay only the declaration substitutions, never a whole Markdown parse. */
export function documentProjectionReader(contract: AnyLocalDocumentExpressionContract) {
  const plan = prepare(contract);
  let calls = 0;
  let added = 0;
  return (expression: string, value: string) => {
    const head = /^([A-Za-z_]\w*)\s*\(/.exec(expression);
    const template = head && plan.templates.get(head[1]);
    if (!template) return;
    if (++calls > 4096 || (added += Math.max(0, value.length - expression.length)) > 256 * 1024) {
      throw new TypeError('Document call expansion budget exceeded.');
    }
    const expected = expand(expression, template, plan);
    if (expected.value !== value) throw new TypeError('Lowered expression differs from the declaration.');
    return expected.ast;
  };
}

type Locate = (start: number, end: number) => SourceRange;

function locateSource(source: string, expression: string, base: number, node: LocalNode): Locate {
  if (node.type === 'component' && !source.startsWith(expression, base)) {
    const value = readTagAt(source, node.range.start)?.attrs.find(item => item.name === 'value')?.valueRange;
    if (value) {
      const decoded = decodedAttribute(source, value);
      const full = fullInterpolation(decoded.text);
      if (full?.expression === expression) {
        return (start, end) => ({ start: decoded.offsets[full.start + start], end: decoded.offsets[full.start + end] });
      }
    }
  }
  return (start, end) => ({ start: base + start, end: base + end });
}

function report(state: CompileState, error: unknown, expression: string, locate: Locate, arity: number): void {
  const code = error instanceof LocalExpressionError ? error.code : 'invalid';
  const offset = error instanceof LocalExpressionError ? error.offset : 0;
  const detail = error instanceof Error ? error.message : 'Invalid document call';
  const call = expression.length <= MAX_EXPRESSION_LENGTH ? scanDocumentCall(expression) : undefined;
  let range = { start: offset, end: offset + 1 };
  if (call && code === 'expression-arity' && offset === 0 && call.close !== undefined) {
    range = call.args[arity] ?? { start: call.close, end: call.close + 1 };
  } else if (call && code === 'expression-type') {
    range = call.args.find(arg => arg.start <= offset && arg.end > offset) ?? { start: 0, end: call.nameEnd };
  } else if (code === 'expression-unknown-name' || code === 'expression-unknown-function') {
    range.end = offset + (/^[a-zA-Z_]\w*/.exec(expression.slice(offset))?.[0].length ?? 1);
  }
  const { start, end } = locate(range.start, range.end);
  state.report('local.expression.' + code, 'Expression error: ' + detail, start, end,
    { key: 'local.expression.error', params: { code, detail, near: expression.slice(0, 32) } });
}

export interface DocumentCallPass {
  check(): void;
  declaration?(node: LocalNode, expression: string, base: number): {
    source: string;
    documentCall: NonNullable<ComputationInput['documentCall']>;
    authoredRange(offset: number): SourceRange;
  } | null | undefined;
}

/**
 * Lower calls on a copy of the node path. Keep authored syntax, ranges and
 * parser checkpoints immutable. The runtime sees only ordinary expressions.
 * Position-free graph products can survive a move; ranges and aggregate
 * expansion budgets are always recomputed for the current revision.
 */
export function lowerDocumentExpressions(state: CompileState, contract: AnyLocalDocumentExpressionContract): DocumentCallPass | undefined {
  let plan: Plan;
  try { plan = prepare(contract); }
  catch (error) {
    const detail = error instanceof Error ? error.message : 'Invalid declaration';
    state.report('local.options.invalid', { key: 'local.options.invalid.document-expressions', params: { detail } }, 0, 0);
    return;
  }
  const calls: { expansion: Expansion; expression: string; node: LocalNode; locate: Locate; template: Template }[] = [];
  let added = 0;
  let failed = false;
  function lower(node: LocalNode, expression: string, base: number) {
    const head = /^([A-Za-z_]\w*)\s*\(/.exec(expression);
    const template = head && plan.templates.get(head[1]);
    if (!template) return;
    if (failed) return null;
    const locate = locateSource(state.source, expression, base, node);
    try {
      const expansion = semanticTask(state, 'document-lower', node,
        () => expand(expression, template, plan), [expression, template.key]);
      added += Math.max(0, expansion.value.length - expression.length);
      if (added > 256 * 1024 || calls.length >= 4096) {
        throw new LocalExpressionError('expression-budget', 'Document call expansion budget exceeded.', 0);
      }
      calls.push({ expansion, expression, node, locate, template });
      return { expansion, locate, template };
    } catch (error) {
      failed = true;
      report(state, error, expression, locate, template.parts.length - 1);
      return null;
    }
  }
  state.nodes = replaceEmbeddingNodes(state.nodes, node => {
    if (failed || node.type !== 'interpolation' || !node.value) return;
    const expression = node.value.trim();
    const raw = state.source.slice(node.range.start + 2, node.range.end - 2);
    const base = node.range.start + 2 + Math.max(0, raw.indexOf(expression));
    const lowered = lower(node, expression, base);
    if (lowered) return { ...node, value: lowered.expansion.value };
  });
  if (failed) return;
  const pass: DocumentCallPass = {
    check() {
      const env = expressionEnv(state);
      for (const { expansion, expression, node, locate, template } of calls) {
        // Declarations infer the authored signature inside the computation
        // graph, before a derived value or a constant can consume the result.
        if (node.type === 'component') continue;
        try {
          semanticTask(state, 'document-arguments', node, () => inferAst(expansion.ast, env), [expression, template.key]);
        } catch (error) { report(state, error, expression, locate, template.parts.length - 1); }
      }
    },
  };
  // v1 remains inline-only: old Workers cannot silently change its semantics.
  if (contract.protocol === LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2) {
    pass.declaration = (node, expression, base) => {
      const lowered = lower(node, expression, base);
      if (!lowered) return lowered;
      const { expansion: { value, offsets, call, ast }, locate, template } = lowered;
      return {
        source: value,
        documentCall: {
          key: template.key,
          infer: env => inferAst(ast, env),
          report: error => report(state, error, expression, locate, template.parts.length - 1),
        },
        authoredRange(offset) {
          for (const [index, arg] of call.args.entries()) {
            const at = arg.start + offset - offsets[index];
            if (at < arg.start || at >= arg.end) continue;
            const length = /^[a-zA-Z_]\w*/.exec(expression.slice(at))?.[0].length ?? 1;
            return locate(at, Math.min(at + length, arg.end));
          }
          // Captures and body operations exist only in the host declaration.
          return locate(0, call.nameEnd);
        },
      };
    };
  }
  return pass;
}
