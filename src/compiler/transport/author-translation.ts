import type { AuthorAnalysis } from '../../local/source/authoring';
import { samePresentationRevision } from '../../local/compilation/presentation-revision';
import type { LocalCompileResult, LocalDocument, LocalNode, SourceRange } from '../../local/types';
import type { LocalResultPatch, LocalSourceEdit, ProsePatch } from './compile-patch';

// Keep a single bounded, private mapping in a Worker document context. The
// public response remains complete; nothing changes on the wire or in hosts.
const maxTokens = 8192;
const maxBindings = 512;
const literal = /^[\p{L}\p{M}\p{N} \t\p{Extended_Pictographic}\u200d]+$/u;

export function plainParagraph(node: LocalNode | undefined, source: string): LocalNode | undefined {
  if (node?.type !== 'paragraph' || node.children?.length !== 1 || node.attrs || node.macroUseRange
    || node.synthetic || node.fallback || node.range.end - node.range.start > 4096) return;
  const text = node.children[0];
  if (text.type !== 'text' || text.children?.length || text.macroUseRange || text.synthetic || text.fallback
    || text.range.start !== node.range.start || text.range.end !== node.range.end
    || !text.value || text.value !== source.slice(node.range.start, node.range.end) || !literal.test(text.value)) return;
  return text;
}

function supported(result: LocalCompileResult): result is Extract<LocalCompileResult, { ok: true }> {
  if (!result.ok || result.diagnostics.length || result.recoveries?.length || result.transientDiagnostics?.length) return false;
  const doc = result.document;
  return !doc.html && !doc.capabilities && !doc.macroConfigKey && !doc.versionDeclaration?.features?.includes('macros');
}

function sameTheme(a: LocalDocument, b: LocalDocument, before: number): boolean {
  const x = a.themeRange, y = b.themeRange;
  return a.theme === b.theme && (x && y
    ? x.start === y.start && x.end === y.end && x.end <= before
    : x === y);
}

// Never mutate ranges from an earlier response. A token overlapping the
// edited paragraph disproves the assumption that authoring saw only prose.
function copyAnalysis(input: AuthorAnalysis, span?: SourceRange, delta = 0): AuthorAnalysis | undefined {
  let valid = true;
  const move = (range: SourceRange): SourceRange => {
    const { start, end } = range;
    if (!span || end <= span.start) return { start, end };
    if (start < span.end) valid = false;
    return { start: start + delta, end: end + delta };
  };
  const tokens = input.tokens.map(({ kind, range }) => ({ kind, range: move(range) }));
  const bindings = input.bindings.map(binding => ({
    ...binding, declarations: binding.declarations.map(move), references: binding.references.map(move),
  }));
  if (!valid) return;
  return { ...input, tokens, bindings, diagnostics: [] };
}

export function cacheAuthorAnalysis(result: LocalCompileResult, analysis: AuthorAnalysis): AuthorAnalysis | undefined {
  if (!supported(result) || !analysis.tokens.length || analysis.tokens.length > maxTokens
    || analysis.bindings.length > maxBindings || analysis.diagnostics.length || analysis.functions || analysis.macros) return;
  let ranges = 0;
  for (const b of analysis.bindings) {
    ranges += b.declarations.length + b.references.length;
    if (ranges > maxTokens || b.name.length > 1024) return;
  }
  // A synchronous host using an in-process WorkerScope may mutate its response.
  return copyAnalysis(analysis);
}

/**
 * Only the Worker invokes this after validating the exact patch-v1 baseline,
 * options, successful presentation route and immutable session ownership.
 * Check the encoder's actual diff, not just the compiler's route label.
 */
export function translateAuthorAnalysis(
  seed: AuthorAnalysis, base: LocalCompileResult, result: LocalCompileResult,
  patch: LocalResultPatch, edit: LocalSourceEdit,
): AuthorAnalysis | undefined {
  const change = proseChange(base, result, patch, edit);
  return change && copyAnalysis(seed, change.span, change.delta);
}

// Emit only for a scheduler that can retain the presentation proof.
export function compactProsePatch(
  base: LocalCompileResult, result: LocalCompileResult, patch: LocalResultPatch, edit: LocalSourceEdit,
): ProsePatch | undefined {
  if (!base.ok || !result.ok || !patch.document.nodes || patch.document.nodes.length < 10) return;
  const change = proseChange(base, result, patch, edit);
  if (!change) return;
  const { index } = change;
  return {
    kind: patch.kind, protocol: patch.protocol,
    document: {
      source: edit,
      prose: {
        index, leaf: base.document.nodes[index].children![0].id,
        ids: base.document.nodes.slice(index).map(node => node.id),
      },
    },
  };
}

function proseChange(
  base: LocalCompileResult, result: LocalCompileResult, patch: LocalResultPatch, edit: LocalSourceEdit,
) {
  if (!supported(base) || !supported(result) || patch.diagnostics || patch.recoveries) return;
  const { source, nodes, removed, roots, values, records } = patch.document;
  if (!source || !nodes || roots || removed || source.from !== edit.from || source.to !== edit.to
    || source.insert !== edit.insert || source.insert.length + source.to - source.from > 512) return;
  // The presentation compiler moves computation and validation source spans.
  // Reject replacements to binding maps, permissions, extension manifests etc.
  if (values && Object.keys(values).some(k => k !== 'validations')) return;
  if (records && Object.keys(records).some(k => k !== 'computations')) return;
  const a = base.document, b = result.document;
  if (!samePresentationRevision(a, b)) return;
  const index = a.nodes.findIndex(node => node.type === 'paragraph' &&
    node.range.start <= edit.from && edit.to <= node.range.end);
  if (index < 0 || a.nodes.length !== b.nodes.length) return;
  const old = a.nodes[index], next = b.nodes[index];
  const oldText = plainParagraph(old, a.source), newText = plainParagraph(next, b.source);
  const delta = b.source.length - a.source.length;
  if (!oldText || !newText || !delta || delta !== edit.insert.length - (edit.to - edit.from)
    || old.id !== next.id || oldText.id !== newText.id || old.range.start !== next.range.start
    || old.range.end + delta !== next.range.end || !sameTheme(a, b, old.range.start)
    || nodes.length !== 1 + a.nodes.length - index || nodes[0].id !== old.id || nodes[1].id !== oldText.id
    || !nodes[0].data || !nodes[1].data || nodes[0].children || nodes[1].children) return;
  for (let i = 2; i < nodes.length; i++) {
    const entry = nodes[i];
    if (!entry.subtree || entry.shift !== delta || entry.id !== a.nodes[index + i - 1].id
      || entry.node || entry.data || entry.children) return;
  }
  return { index, delta, span: old.range };
}
