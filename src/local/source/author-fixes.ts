import type { Diagnostic, SourceRange } from '../types';
import type { AuthorAnalysis } from './authoring';
import { localSignatureAt } from './author-functions';
import { readTagAt } from './authoring-syntax';

export interface AuthorQuickFix {
  kind: 'rename-attribute' | 'insert-argument' | 'remove-argument' | 'unquote-number';
  range: SourceRange;
  text: string;
}

/**
 * Offer one explicit edit only when the exact authored slot is known. Use the
 * analysis and diagnostic from the current document revision, never translated
 * message text. The host owns revision checks and the undo transaction.
 */
export function localQuickFixForDiagnostic(
  source: string, analysis: AuthorAnalysis, diagnostic: Diagnostic,
): AuthorQuickFix | undefined {
  const { code, range, params } = diagnostic;
  const { start, end } = range;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end || end > source.length) return;
  const token = source.slice(start, end);
  if (code === 'local.attribute.unknown' && diagnostic.messageKey === 'local.attribute.unknown.suggestion') {
    const replacement = params?.suggestion;
    if (token !== params?.name || typeof replacement !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(replacement)) return;
    // Locate the actual opening tag. Reject e.g. an existing attribute of the
    // suggested name, a stale span inside literal text or a duplicate spelling.
    const at = analysis.tokens.findIndex(t => t.kind === 'attribute' && t.range.start === start && t.range.end === end);
    for (let i = at - 1; i >= 0; i--) {
      const tag = analysis.tokens[i];
      if (tag.kind !== 'tag') continue;
      const opening = readTagAt(source, tag.range.start - 1);
      if (opening && opening.name === params.component
        && opening.attrs.some(attr => attr.nameRange.start === start && attr.name === token)
        && !opening.attrs.some(attr => attr.name === replacement)) {
        return { kind: 'rename-attribute', range, text: replacement };
      }
      break;
    }
    return;
  }
  if (code !== 'local.expression.expression-arity' && code !== 'local.expression.expression-type') return;
  const help = localSignatureAt(analysis, start);
  if (!help) return;
  const { declaration: fn, call } = help;
  if (call.close === undefined || source[call.close] !== ')' || source[call.open] !== '('
    || source.slice(call.nameRange.start, call.nameRange.end) !== fn.name
    || call.args.some(arg => arg.start === arg.end)) return;
  const same = (r: SourceRange) => r.start === start && r.end === end;
  if (code === 'local.expression.expression-type') {
    if (!call.args.some(same)) return;
    const literal = /^(["']|&quot;|&apos;)(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)\1$/.exec(token);
    if (literal && Number.isFinite(Number(literal[2]))) return { kind: 'unquote-number', range, text: literal[2] };
    return;
  }
  const arity = fn.parameters.length;
  if (call.args.length === arity + 1 && same(call.args[arity])) {
    const from = call.commas[arity - 1];
    if (source[from] === ',' && !source.slice(from + 1, start).trim() && !source.slice(end, call.close).trim()) {
      return { kind: 'remove-argument', range: { start: from, end }, text: '' };
    }
  }
  if (start === call.close && end === start + 1 && call.args.length === arity - 1) {
    // One missing trailing argument; do not guess a value or invent a capture.
    const name = fn.parameters[arity - 1].name;
    const binding = analysis.bindings.find(item => item.name === name);
    if (binding?.declarations.length !== 1 || binding.declaredKind !== 'number'
      || analysis.macros?.some(m => m.range.start <= start && start < m.range.end)
      || call.args.some(arg => source.slice(arg.start, arg.end) === name)) return;
    const insert = call.args.at(-1)?.end ?? start;
    return { kind: 'insert-argument', range: { start: insert, end: insert }, text: (call.args.length ? ', ' : '') + name };
  }
}
