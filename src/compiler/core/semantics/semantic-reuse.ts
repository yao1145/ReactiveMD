import { countRootNodes, editProseLine } from '../incremental/prose-edit';
import { inheritStaticBlock, markStaticBlock, staticBlockIdentity } from '../../../local/compilation/static-block-identity';
import { plainCompiledData } from '../publication/compiled-data';
import type { LocalDocument } from '../../../local/types';
import type { LocalCompileResult } from '../../../local/types';
import type { SourceEdit, SyntaxRevision } from '../incremental/revision';
import { locateSequence, sequenceOf } from '../syntax/sequence';
import { lowerSyntax, type GreenBlock } from '../syntax/syntax';

type Success = Extract<LocalCompileResult, { ok: true }>;

export interface ProseSnapshot {
  readonly result: Success;
  readonly counts: Uint32Array;
  readonly publishedDependencies?: LocalDocument['dependencies'];
}

/** Retain only publications whose metadata is independent of surrounding Markdown positions. */
export function proseSnapshot(result: LocalCompileResult, published: LocalCompileResult): ProseSnapshot | undefined {
  if (!result.ok || !published.ok || result.diagnostics.length || result.recoveries?.length) return;
  const { document } = result;
  if (document.html || document.capabilities || document.versionDeclaration || document.themeRange
    || document.computations || document.externals || document.validations || document.dynamicConstraints
    || document.extensions || document.componentDefinitions?.some(definition =>
      definition.rules?.some(rule => rule.kind === 'anchor' || rule.kind === 'navigation'))) return;
  return { result, counts: countRootNodes(document.nodes), publishedDependencies: published.document.dependencies };
}

const patchableProseTypes = new Set(['heading', 'paragraph', 'text', 'emphasis', 'strong', 'delete', 'interpolation']);

function patchableProse(block: GreenBlock): boolean {
  if (!block.node) return false;
  if (!block.hasSemantics) return true;
  const pending = [block.node];
  while (pending.length) {
    const node = pending.pop()!;
    if (!patchableProseTypes.has(node.type) || node.attrs || node.lexical) return false;
    if (node.children) for (const child of node.children) pending.push(child);
  }
  return true;
}

export function reuseAfterProseEdit(
  previous: ProseSnapshot,
  source: string,
  before: SyntaxRevision,
  after: SyntaxRevision,
  edit: SourceEdit,
): ProseSnapshot | undefined {
  if (before.syntaxNodes !== after.syntaxNodes || before.lexicalSpans !== after.lexicalSpans) return;
  const old = locateSequence(before.tree, edit.from);
  const current = locateSequence(after.tree, edit.from);
  if (!old || !current || old.start !== current.start || !patchableProse(old.item) || !patchableProse(current.item)) return;
  const newTo = edit.from + edit.inserted;
  const { item, start } = current;
  const identity = staticBlockIdentity(previous.result.document.nodes[0]);
  const next = editProseLine(previous.result, source, {
    from: edit.from, oldTo: edit.to, newTo, delta: newTo - edit.to,
  }, 0, previous.counts, text => {
    if (!item.node || item.node.from !== 0 || item.node.to !== text.length
      || !source.startsWith(text, start)) return { nodes: [], diagnostics: [] };
    const syntax = sequenceOf([item], block => block.width);
    return { nodes: lowerSyntax(syntax, false), diagnostics: [], syntaxNodes: item.syntaxNodes };
  }, identity ? inheritStaticBlock : undefined);
  if (!next) return;
  if (identity) markStaticBlock(next.result.document.nodes[next.index], {});
  return { ...previous, result: next.result };
}

/** The compiled read index and its arrays are frozen. Share its plain form across neutral edits. */
export function publishReusedProse(snapshot: ProseSnapshot): Success {
  const { result, publishedDependencies } = snapshot;
  if (!publishedDependencies) return plainCompiledData(result);
  const output: Success = plainCompiledData({ ...result, document: { ...result.document, dependencies: undefined } });
  output.document.dependencies = publishedDependencies;
  return output;
}
