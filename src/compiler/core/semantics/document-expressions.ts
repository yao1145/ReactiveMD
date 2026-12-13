import type { LocalDocumentExpressionContract } from '../../../sdk/document-expressions';
import { compileExpression, LocalExpressionError } from '../../../local/evaluation/expression/compile';
import type { InstalledExpressionFunction } from '../../../local/evaluation/expression/extensions';
import { inferAst } from '../../../local/evaluation/expression/inference';
import { Parser, type Ast } from '../../../local/evaluation/expression/syntax';
import { MAX_EXPRESSION_LENGTH } from '../../../local/evaluation/expression/values';
import { replaceEmbeddingNodes } from './compiler-embedding';
import type { CompileState } from './compiler-services';
import { expressionEnv } from './compiler-values';

// Keep this list explicit: accepting a new built-in must never implicitly make
// a callback, array transform, conditional or short-circuit operator available.
const math = new Set([
  'abs', 'sqrt', 'floor', 'ceil', 'round', 'min', 'max', 'pow', 'sin', 'cos', 'tan',
  'asin', 'acos', 'atan', 'exp', 'log', 'clamp',
]);

function numeric(node: Ast): void {
  switch (node.kind) {
    case 'literal': if (typeof node.value === 'number') return; break;
    case 'reference': return;
    case 'unary': if (node.operator !== '!') return numeric(node.operand); break;
    case 'binary':
      if (['+', '-', '*', '/', '%'].includes(node.operator)) {
        numeric(node.left);
        return numeric(node.right);
      }
      break;
    case 'call': if (math.has(node.name)) return node.args.forEach(numeric); break;
  }
  throw new LocalExpressionError('expression-type', 'Only eager numeric arguments and pure math calls are supported.', node.start);
}

/** No fallible operation may execute before the sole argument. */
function argumentFirst(node: Ast, offset: number): boolean {
  switch (node.kind) {
    case 'reference': return node.start === offset;
    case 'unary': return argumentFirst(node.operand, offset);
    case 'binary': return argumentFirst(node.left, offset)
      || (node.left.kind === 'literal' && argumentFirst(node.right, offset));
    case 'call':
      for (const item of node.args) if (item.kind !== 'literal') return argumentFirst(item, offset);
  }
  return false;
}

function prepare(contract: LocalDocumentExpressionContract) {
  const installed = new Map<string, InstalledExpressionFunction>();
  const templates = new Map<string, { before: string; after: string }>();
  for (const fn of contract.functions) {
    const { name, version, parameter, dependencies, body } = fn;
    const offsets: number[] = [];
    // No installed functions: recursion and cross-calls fail during binding.
    const parser = new Parser(body, (ref, offset) => { if (ref === parameter.name) offsets.push(offset); });
    const ast = parser.parse();
    numeric(ast);
    if (offsets.length !== 1 || !argumentFirst(ast, offsets[0])) {
      throw new TypeError(name + ' must evaluate its parameter once, before any fallible operation.');
    }
    const names = new Set([parameter.name, ...dependencies.map(dep => dep.name)]);
    if (names.size !== parser.dependencies.length || parser.dependencies.some(ref => !names.has(ref))) {
      throw new TypeError(name + ' body must use exactly its declared inputs.');
    }
    const types: Record<string, 'number'> = Object.create(null);
    for (const ref of names) types[ref] = 'number';
    if (inferAst(ast, types) !== 'number') throw new TypeError(name + ' must produce a number.');
    installed.set(name, { signature: { name, version, parameters: ['number'], dependencies, result: 'number' } });
    templates.set(name, { before: body.slice(0, offsets[0]), after: body.slice(offsets[0] + parameter.name.length) });
  }
  return { installed, templates };
}

function report(state: CompileState, error: unknown, base: number): void {
  const code = error instanceof LocalExpressionError ? error.code : 'invalid';
  const offset = error instanceof LocalExpressionError ? error.offset : 0;
  const detail = error instanceof Error ? error.message : 'Invalid document call';
  state.report('local.expression.' + code, 'Expression error: ' + detail, base + offset, undefined,
    { key: 'local.expression.error', params: { code, detail, near: state.source.slice(base, base + 32) } });
}

/**
 * Lower only complete, parsed inline calls on a copy of the node path. The
 * source, authored ranges, Markdown literals and retained parse are untouched.
 * Every downstream reader (dependency analysis, headings, SSR, React and
 * runtime) sees the same regular built-in expression. No executable extension
 * registry needs to be installed or cloned into the published document.
 */
export function lowerDocumentExpressions(state: CompileState, contract: LocalDocumentExpressionContract): (() => void) | undefined {
  let plan: ReturnType<typeof prepare>;
  try { plan = prepare(contract); }
  catch (error) {
    const detail = error instanceof Error ? error.message : 'Invalid declaration';
    state.report('local.options.invalid', { key: 'local.options.invalid.document-expressions', params: { detail } }, 0, 0);
    return undefined;
  }
  const calls: { ast: Ast; base: number }[] = [];
  let failed = false;
  let added = 0;
  state.nodes = replaceEmbeddingNodes(state.nodes, node => {
    if (failed || node.type !== 'interpolation' || !node.value) return;
    const expression = node.value.trim();
    const head = /^([A-Za-z_]\w*)\s*\(/.exec(expression);
    if (!head) return;
    const template = plan.templates.get(head[1]);
    if (!template) return;
    const raw = state.source.slice(node.range.start + 2, node.range.end - 2);
    const base = node.range.start + 2 + Math.max(0, raw.indexOf(expression));
    try {
      if (expression.length > MAX_EXPRESSION_LENGTH) {
        throw new LocalExpressionError('expression-budget', 'Document call exceeds the expression limit.', 0);
      }
      const ast = new Parser(expression, undefined, plan.installed).parse();
      if (ast.kind !== 'extension') {
        throw new LocalExpressionError('expression-type', 'Use a single document call as the whole interpolation.', 0);
      }
      numeric(ast.args[0]);
      const argument = expression.slice(head[0].length, -1);
      const value = template.before + '(' + argument + ')' + template.after;
      added += Math.max(0, value.length - expression.length);
      if (added > 256 * 1024 || calls.length >= 4096) {
        throw new LocalExpressionError('expression-budget', 'Document call expansion budget exceeded.', 0);
      }
      // Reparse with no extensions, enforcing aggregate AST/depth budgets.
      try { compileExpression(value); }
      catch { throw new LocalExpressionError('expression-budget', 'Expanded call exceeds the expression limit.', 0); }
      calls.push({ ast, base });
      return { ...node, value };
    } catch (error) {
      failed = true;
      report(state, error, base);
    }
  });
  if (failed) return undefined;
  return () => {
    // Check the authored signature first to keep type errors at original
    // source offsets, not offsets in the generated built-in expression.
    const env = expressionEnv(state);
    for (const call of calls) {
      try { inferAst(call.ast, env); }
      catch (error) { report(state, error, call.base); }
    }
  };
}
