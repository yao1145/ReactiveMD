import type { LocalCompileResult, LocalNode } from '../../../local/types';
import type { ParsedLocal } from '../syntax/document-parser';
import type { sourceChange } from '../../../local/source/source-change';

type Success = Extract<LocalCompileResult, { ok: true }>;

/** The count stays valid as long as each edited paragraph keeps its tree shape. */
export function countRootNodes(roots: readonly LocalNode[]): Uint32Array {
  const counts = new Uint32Array(roots.length + 1);
  const stack: LocalNode[] = [];
  for (let index = 0; index < roots.length; index++) {
    let count = counts[index];
    stack.push(roots[index]);
    while (stack.length) {
      const node = stack.pop()!;
      count++;
      if (node.children) for (const child of node.children) stack.push(child);
    }
    counts[index + 1] = count;
  }
  return counts;
}

const proseCharacters = /^[\p{L}\p{M}\p{N} \t.,!?，。！？、]*$/u;
const proseTypes = new Set(['paragraph', 'heading', 'text', 'strong', 'emphasis', 'delete', 'interpolation']);

function isolatedLine(source: string, start: number, end: number): boolean {
  return (start === 0 || /\r?\n\r?\n$/.test(source.slice(Math.max(0, start - 4), start)))
    && (end === source.length || /^\r?\n\r?\n/.test(source.slice(end, end + 4)));
}

/**
 * Verify the isolated parse before retaining IDs and the dependency index.
 * Interpolations must keep the same expression, and only text values can
 * change. Referencing, HTML and code constructs use the block compiler.
 */
function reconcile(before: LocalNode, after: LocalNode, offset: number, shared: { count: number }): LocalNode | undefined {
  if (!proseTypes.has(before.type) || before.type !== after.type || before.depth !== after.depth
    || (before.type !== 'text' && before.value !== after.value)) return undefined;
  if (before.children?.length !== after.children?.length) return undefined;
  let children = before.children;
  if (before.children && after.children) {
    for (let index = 0; index < before.children.length; index++) {
      const child = reconcile(before.children[index], after.children[index], offset, shared);
      if (!child) return undefined;
      if (child !== before.children[index]) {
        if (children === before.children) children = before.children.slice();
        children![index] = child;
      }
    }
  }
  const start = offset + after.range.start, end = offset + after.range.end;
  if (children === before.children && before.value === after.value && start === before.range.start && end === before.range.end) {
    shared.count++;
    return before;
  }
  return { ...before, range: { start, end }, ...(children ? { children } : {}), ...(after.type === 'text' ? { value: after.value } : {}) };
}

/** Move source ranges for roots after the edit. Their semantic data is unchanged. */
export function shiftNodes(nodes: LocalNode[], start: number, offset: number,
  onRoot?: (before: LocalNode, after: LocalNode) => void): void {
  function shift(node: LocalNode): LocalNode {
    const { start, end } = node.range;
    const next = { ...node, range: { start: start + offset, end: end + offset } };
    if (node.children?.length) {
      const children = new Array<LocalNode>(node.children.length);
      for (let i = 0; i < children.length; i++) children[i] = shift(node.children[i]);
      next.children = children;
    } else if (node.children) next.children = [];
    if (node.fallback) {
      const { start, end } = node.fallback.range;
      next.fallback = { ...node.fallback, range: { start: start + offset, end: end + offset } };
    }
    return next;
  }
  for (let index = start; index < nodes.length; index++) {
    const node = nodes[index];
    const next = shift(node);
    onRoot?.(node, next);
    nodes[index] = next;
  }
}

/** Patch a validated, isolated prose line without rebuilding document metadata. */
export function editProseLine(
  previous: Success, source: string, edit: ReturnType<typeof sourceChange>, lastContextEnd: number, counts: Uint32Array,
  parse: (text: string) => ParsedLocal,
  onShiftRoot?: (before: LocalNode, after: LocalNode) => void,
): { result: Success; sharedNodes: number; characters: number; index: number } | undefined {
  if (edit.delta !== 0 && edit.from < lastContextEnd) return undefined;
  const before = previous.document.source;
  if (edit.oldTo - edit.from > 512 || edit.newTo - edit.from > 512
    || !proseCharacters.test(before.slice(edit.from, edit.oldTo)) || !proseCharacters.test(source.slice(edit.from, edit.newTo))) return undefined;
  const roots = previous.document.nodes;
  let low = 0, high = roots.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (roots[middle].range.end < edit.oldTo) low = middle + 1;
    else high = middle;
  }
  const root = roots[low];
  if (!root || (root.type !== 'paragraph' && root.type !== 'heading') || root.range.start > edit.from) return undefined;
  const { start, end } = root.range;
  const nextEnd = end + edit.delta;
  if (end - start > 4096 || nextEnd - start > 4096 || nextEnd <= start
    || !isolatedLine(before, start, end) || !isolatedLine(source, start, nextEnd)) return undefined;
  const oldLine = before.slice(start, end);
  if (/[\r\n\[<>\\`]/.test(oldLine)) return undefined;
  const text = source.slice(start, nextEnd);
  const parsed = parse(text);
  const paragraph = parsed.nodes[0];
  if (parsed.diagnostics.length || parsed.recoveries?.length || parsed.nodes.length !== 1
    || paragraph.range.start !== 0 || paragraph.range.end !== text.length
    || parsed.syntaxNodes !== counts[low + 1] - counts[low]) return undefined;
  const shared = { count: 0 };
  const replacement = reconcile(root, paragraph, start, shared);
  if (!replacement) return undefined;
  const nodes = roots.slice();
  nodes[low] = replacement;
  if (edit.delta) shiftNodes(nodes, low + 1, edit.delta, onShiftRoot);
  const sharedNodes = counts[low] + shared.count + (edit.delta ? 0 : counts[roots.length] - counts[low + 1]);
  const result = { ...previous, document: { ...previous.document, source, nodes } };
  return { result, sharedNodes, characters: text.length, index: low };
}
