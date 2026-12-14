import type { AnyLocalDocumentExpressionContract } from '../../sdk/document-expressions';
import type { SourceRange } from '../types';
import { scanDocumentCall } from '../evaluation/expression/document-call';
import { MAX_EXPRESSION_LENGTH } from '../evaluation/expression/values';

/** Half-open UTF-16 positions in the original Markdown, including CRLF. */
export interface AuthorFunctionCall {
  range: SourceRange;
  nameRange: SourceRange;
  open: number;
  close?: number;
  commas: number[];
  args: SourceRange[];
}

export interface AuthorFunction {
  name: string;
  origin: 'host';
  version: string;
  protocol: AnyLocalDocumentExpressionContract['protocol'];
  parameters: readonly { name: string; kind: 'number' }[];
  result: 'number';
  signature: string;
  /** Implicit host dependencies have no fictitious source reference. */
  dependencies: string[];
  calls: AuthorFunctionCall[];
}

export interface AuthorSignatureHelp {
  declaration: AuthorFunction;
  call: AuthorFunctionCall;
  /** Zero-based; null on the function name. Excess arguments keep their actual index. */
  activeParameter: number | null;
}

export function authorFunctions(contract: AnyLocalDocumentExpressionContract): AuthorFunction[] {
  return contract.functions.map(fn => {
    const parameters = 'parameter' in fn ? [fn.parameter] : fn.parameters;
    return {
      name: fn.name, origin: 'host', protocol: contract.protocol, version: fn.version,
      parameters, result: fn.result, dependencies: fn.dependencies.map(dep => dep.name),
      signature: fn.name + '(' + parameters.map(p => p.name + ': ' + p.kind).join(', ') + '): ' + fn.result,
      calls: [],
    };
  });
}

/** Only the outer call of a complete expression is a document function.
 * The shared scanner also retains partial slots while typing. Attribute
 * entities are mapped back to their raw UTF-16 positions here, exactly once. */
export function recordAuthorCall(
  declarations: AuthorFunction[], source: string, start: number, end: number, offsets?: readonly number[],
): void {
  if (end - start > MAX_EXPRESSION_LENGTH || start >= end) return;
  const inner = source.slice(start, end);
  const at = inner.search(/\S/);
  if (at < 0) return;
  const call = scanDocumentCall(inner, at);
  if (!call) return;
  const fn = declarations.find(item => item.name === call.name);
  if (!fn || call.close !== undefined && inner.slice(call.close + 1).trim()) return;
  const position = (i: number) => offsets?.[start + i] ?? start + i;
  const raw = (start: number, end: number) => ({ start: position(start), end: position(end) });
  fn.calls.push({
    range: raw(at, call.close === undefined ? inner.length : call.close + 1),
    nameRange: raw(at, call.nameEnd), open: position(call.open),
    ...(call.close === undefined ? {} : { close: position(call.close) }),
    args: call.args.map(arg => raw(arg.start, arg.end)),
    commas: call.commas.map(position),
  });
}

/** Query an existing analysis without parsing or compiling on cursor movement. */
export function localSignatureAt(
  analysis: { functions?: readonly AuthorFunction[] }, offset: number,
): AuthorSignatureHelp | undefined {
  if (!Number.isSafeInteger(offset) || offset < 0) return;
  for (const declaration of analysis.functions ?? []) {
    const calls = declaration.calls;
    let lo = 0, hi = calls.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (calls[mid].range.start <= offset) lo = mid + 1;
      else hi = mid;
    }
    const call = calls[lo - 1];
    if (!call || offset > (call.close ?? call.range.end)) continue;
    let activeParameter: number | null = null;
    if (offset > call.open) {
      activeParameter = 0;
      while (activeParameter < call.commas.length && call.commas[activeParameter] < offset) activeParameter++;
    }
    return { declaration, call, activeParameter };
  }
}

/** Validate optional Worker data before a host uses spans for navigation or edits. */
export function validAuthorFunctions(
  declarations: readonly AuthorFunction[], source: string, contract?: AnyLocalDocumentExpressionContract,
): boolean {
  if (!contract || !Array.isArray(declarations) || declarations.length !== contract.functions.length) return false;
  const expected = authorFunctions(contract);
  let total = 0;
  for (const [index, fn] of declarations.entries()) {
    const ref = expected[index];
    if (!fn || fn.name !== ref.name || fn.version !== ref.version || fn.origin !== 'host'
      || fn.protocol !== ref.protocol || fn.result !== ref.result || fn.signature !== ref.signature
      || !Array.isArray(fn.parameters) || fn.parameters.length !== ref.parameters.length
      || !Array.isArray(fn.dependencies) || fn.dependencies.length !== ref.dependencies.length
      || !Array.isArray(fn.calls) || (total += fn.calls.length) > source.length) return false;
    if (!ref.parameters.every((p, i) => fn.parameters[i]?.name === p.name && fn.parameters[i]?.kind === p.kind)
      || !ref.dependencies.every((dep, i) => fn.dependencies[i] === dep)) return false;
    let previous = -1;
    for (const call of fn.calls as AuthorFunctionCall[]) {
      if (!call || !call.range || !call.nameRange || !Array.isArray(call.args) || !Array.isArray(call.commas)) return false;
      const { start, end } = call.range;
      const stop = call.close ?? end;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(stop)
        || !Number.isSafeInteger(call.open) || start <= previous || end > source.length
        || call.nameRange.start !== start || call.nameRange.end !== start + ref.name.length
        || source.slice(start, call.nameRange.end) !== ref.name || call.open < call.nameRange.end
        || source[call.open] !== '(' || call.open >= stop
        || call.close !== undefined && (stop + 1 !== end || source[stop] !== ')')
        || call.commas.length !== Math.max(0, call.args.length - 1) || call.args.length > end - start) return false;
      let from = call.open + 1;
      for (const [i, arg] of call.args.entries()) {
        const to = call.commas[i] ?? stop;
        if (!arg || !Number.isSafeInteger(arg.start) || !Number.isSafeInteger(arg.end) || !Number.isSafeInteger(to)
          || arg.start < from || arg.end < arg.start || arg.end > to || to > stop
          || i < call.commas.length && source[to] !== ',') return false;
        from = to + 1;
      }
      previous = start;
    }
  }
  return true;
}
