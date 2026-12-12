import { DEFAULT_MAX_LOCAL_PARSE_WORK, MAX_LOCAL_DOCUMENT_LENGTH } from '../../contracts/limits';
import { inheritDocumentPresentation } from '../compilation/presentation-revision';
import { replaceControlLabel } from '../compilation/session/control-label-edit';
import { countRootNodes, shiftNodes } from '../compilation/session/prose-edit';
import { inheritStaticBlock, markStaticBlock } from '../compilation/static-block-identity';
import { relocate, relocateDocument } from '../compiler-v2/document-edit';
import type { CompilerV2Result } from '../compiler-v2/compiler';
import { createHeadingAnchors } from '../parsing/heading-anchors';
import type { sourceChange } from '../source/source-change';
import { walkLocalNodes } from '../source/source-context';
import type { LocalCompileResult, LocalDocument, LocalNode } from '../types';

type Change = ReturnType<typeof sourceChange>;
// The usual Latin/CJK input needs no Unicode property-table startup.
const common = /^[a-zA-Z0-9 ,!?\u3400-\u9fff\u3001\u3002\uff0c\uff01\uff1f]+$/;
const plain = /^[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d ,!?\u3001\u3002\uff0c\uff01\uff1f]+$/u;

function literal(value: string): boolean {
  if (value.endsWith('.')) {
    // A terminal period after a number can create an ordered list.
    if (/^\d+\.$/.test(value)) return false;
    value = value.slice(0, -1);
  }
  return common.test(value) || plain.test(value);
}

const counts = new WeakMap<LocalNode[], Uint32Array>();

// An insertion followed by a correction, deletion or composition update
// often restores the preceding width. Keep at most one alternate layout
// for the active leaf. Never retain a previous document or root array
// as a key through this value: that would chain the entire edit history.
interface Layout {
  readonly leaf: string;
  readonly width: number;
  readonly layers: LocalNode[][];
}
const layouts = new WeakMap<LocalNode[], Layout>();

/** Only accept unescaped, single-line literal text. Keep delimiters,
 * whitespace boundaries and all expression/markup tokens outside the edit. */
function replaceText(node: LocalNode, before: string, source: string, change: Change): LocalNode | undefined {
  const { start, end } = node.range;
  if (node.type !== 'text' || !node.value || node.value.length > 4096 || node.value !== before.slice(start, end)
    || !literal(node.value)) return;
  const value = source.slice(start, end + change.delta);
  if (!literal(value) || value.startsWith(' ') !== node.value.startsWith(' ')
    || value.endsWith(' ') !== node.value.endsWith(' ') || !value.trim()) return;
  return { ...node, value, range: { start, end: end + change.delta } };
}

interface Navigation {
  readonly explicit: Set<string>;
  readonly targets: string[];
  readonly candidates: LocalNode[];
}
const indexes = new WeakMap<LocalNode[], Navigation>();

/** Preserve canonical ordering and suffix allocation for duplicate slugs.
 * Only heading leaves can affect navigation on this presentation path. */
function validNavigation(before: LocalDocument, after: LocalDocument, root: LocalNode, replacement: LocalNode): boolean {
  if (!before.componentDefinitions?.some(d => d.rules?.some(r => r.kind === 'anchor' || r.kind === 'navigation'))) return true;
  let index = indexes.get(before.nodes);
  if (!index) {
    index = { explicit: new Set(), targets: [], candidates: [] };
    for (const node of walkLocalNodes(before.nodes)) {
      if (node.type !== 'component') {
        if (node.type === 'heading' || node.attrs?.id) index.candidates.push(node);
      } else if (node.name === 'anchor') {
        if (!node.attrs?.id) return false;
        index.explicit.add(node.attrs.id);
      } else if (node.name === 'jump') {
        if (!node.attrs?.to) return false;
        index.targets.push(node.attrs.to);
      }
    }
  }
  const candidates = index.candidates.slice();
  const at = candidates.findIndex(node => node.id === root.id);
  if (at < 0) return false;
  candidates[at] = replacement;
  const headings = new Set<string>();
  for (const id of createHeadingAnchors(after, 'v', false, [], candidates).ids.values()) {
    const slug = id.slice(2);
    if (index.explicit.has(slug)) return false;
    headings.add(slug);
  }
  if (index.targets.some(target => !headings.has(target) && !index.explicit.has(target))) return false;
  indexes.set(after.nodes, { ...index, candidates });
  return true;
}

function literalProse(root: LocalNode, before: string): boolean {
  const { start, end } = root.range;
  if (root.type === 'paragraph') {
    const child = root.children?.[0];
    if (root.children?.length === 1) return child?.range.start === start && child.range.end === end;
    // Inline expressions remain separate token nodes, so the edited
    // literal must keep the exact source surrounding their delimiters.
    return !!root.children?.length && root.children.every(item =>
      item.type === 'interpolation' || item.type === 'text' && !!item.value && literal(item.value));
  }
  if (root.type !== 'heading' || !root.children?.length || !/^#{1,6}[ \t]+$/.test(before.slice(start, root.children[0].range.start))) return false;
  return root.children.every(child => child.type === 'text' || child.type === 'interpolation');
}

/** Emphasis flanking stays intact when both sides of a word remain
 * letters. Reject link/reference contexts and every other inline owner. */
function styledWord(path: LocalNode[], source: string, previous: string, change: Change): LocalNode | undefined {
  if (path.length < 3 || path[0].type !== 'paragraph' || path[0].range.end - path[0].range.start > 4096
    || !path.slice(1, -1).every(n => n.type === 'strong' || n.type === 'emphasis' || n.type === 'delete')) return;
  const line = previous.slice(path[0].range.start, path[0].range.end);
  if (/[\r\n\[<\\&:@]/.test(line)) return;
  const leaf = path[path.length - 1];
  const word = /^\p{L}(?:[\p{L}\p{M}\p{N} ]*\p{L})?$/u;
  if (!leaf.value || !word.test(leaf.value)) return;
  const next = replaceText(leaf, previous, source, change);
  return next?.value && word.test(next.value) ? next : undefined;
}

function isTableBody(path: LocalNode[]): boolean {
  const [root, table, row, cell] = path;
  return path.length === 5 && root.type === 'component' && root.name === 'table'
    && Object.keys(root.attrs ?? {}).every(name => name === 'label')
    && table.type === 'table' && row.type === 'tableRow' && table.children?.[0] !== row
    && cell.type === 'tableCell' && cell.children?.length === 1;
}

/** Publish a path copy only for value-only changes in the stock final
 * grammar. The parser stays at its last real revision until the next
 * structural/semantic edit, which is rebased on that source. */
export function editPresentation(
  previous: LocalCompileResult, source: string, change: Change, blocks: number, profile: boolean,
): (CompilerV2Result & { sharedNodes?: number }) | undefined {
  // Stay within the conservative work envelope of a projected default
  // document. Custom budgets and recovery modes use the ordinary parser.
  if (!previous.ok || previous.diagnostics.length || previous.recoveries?.length || previous.transientDiagnostics?.length
    || change.oldTo - change.from + change.newTo - change.from > 512 || source.length > MAX_LOCAL_DOCUMENT_LENGTH
    || source.length * 80 > DEFAULT_MAX_LOCAL_PARSE_WORK) return;
  const doc = previous.document;
  if (doc.capabilities || doc.extensions || doc.html) return;
  const before = doc.source;
  const edit = { from: change.from, to: change.oldTo, inserted: change.newTo - change.from };
  const { delta } = change;
  const path: LocalNode[] = [];
  const indices: number[] = [];
  let layer: LocalNode[] | undefined = doc.nodes;
  while (layer?.length) {
    const index = layer.findIndex(n => n.range.start <= change.from && n.range.end >= change.oldTo);
    const node: LocalNode | undefined = layer[index];
    if (!node || !node.id.startsWith('local-') || node.synthetic || node.fallback || node.macroUseRange) return;
    indices.push(index);
    path.push(node);
    layer = node.children;
  }
  const root = path[0];
  const leaf = path.at(-1);
  if (!leaf) return;
  let next: LocalNode | undefined;
  if (leaf.type === 'component' && (leaf.name === 'number' || leaf.name === 'slider')
    && path.slice(0, -1).every(n => n.type === 'component' && n.name === 'panel')
    && leaf.attrs?.bind && !leaf.attrs.bind.startsWith('@')) {
    next = replaceControlLabel(leaf, before, source, change);
  } else if ((path.length === 2 && literalProse(root, before)) || isTableBody(path)) {
    next = replaceText(leaf, before, source, change);
  } else if (leaf.type === 'text') {
    next = styledWord(path, source, before, change);
  }
  if (!next) return;
  const previousLayout = layouts.get(doc.nodes);
  const layout = previousLayout?.leaf === leaf.id ? previousLayout : undefined;
  const restore = delta && layout?.width === next.range.end - next.range.start ? layout : undefined;
  const pureMarkdown = !doc.macroConfigKey && !doc.usedComponents?.length;
  const copy = (nodes: LocalNode[], depth: number, replacement: LocalNode) => {
    const index = indices[depth];
    const result = (restore?.layers[depth] ?? nodes).slice();
    result[index] = replacement;
    if (restore || !delta) return result;
    if (pureMarkdown && nodes === doc.nodes) {
      shiftNodes(result, index + 1, delta, inheritStaticBlock);
    } else {
      for (let i = 0; i < nodes.length; i++) {
        if (i !== index) result[i] = relocate(nodes[i], edit, delta);
      }
    }
    return result;
  };
  for (let i = path.length - 2; i >= 0; i--) {
    const parent = path[i];
    const children = copy(parent.children!, i + 1, next);
    next = { ...parent, children, range: { start: parent.range.start, end: parent.range.end + delta } };
  }
  const nodes = copy(doc.nodes, 0, next);
  const document = relocateDocument(doc, source, nodes, edit);
  if (root.type === 'heading' && !validNavigation(doc, document, root, next)) return;
  if (delta && nodes.length > 1) {
    layouts.set(nodes, { leaf: leaf.id, width: leaf.range.end - leaf.range.start,
      layers: [doc.nodes.slice(), ...path.slice(0, -1).map(node => node.children!)] });
  } else if (!delta && layout) layouts.set(nodes, layout);
  markStaticBlock(next, {});
  inheritDocumentPresentation(doc, document, next);
  let sharedNodes: number | undefined;
  if (profile && !delta) {
    const prefix = counts.get(doc.nodes) ?? countRootNodes(doc.nodes);
    counts.set(nodes, prefix);
    sharedNodes = prefix[nodes.length] - path.length;
  } else if (profile && !doc.macroConfigKey) {
    const prefix = counts.get(doc.nodes);
    if (prefix) counts.set(nodes, prefix);
    // Only siblings before the path retain their positions.
    sharedNodes = prefix ? prefix[indices[0]] : countRootNodes(doc.nodes.slice(0, indices[0]))[indices[0]];
    for (let i = 1; i < indices.length; i++) {
      if (indices[i]) sharedNodes += countRootNodes(path[i - 1].children!.slice(0, indices[i]))[indices[i]];
    }
  } else if (profile) {
    const prefix = counts.get(doc.nodes);
    if (prefix) counts.set(nodes, prefix);
    // The shape is unchanged. Count identities at corresponding positions;
    // shifted suffixes have new ranges, even with identical display values.
    let shared = 0;
    const visit = (old: LocalNode, newer: LocalNode) => {
      if (old === newer) shared++;
      old.children?.forEach((child, i) => visit(child, newer.children![i]));
    };
    for (let i = 0; i < nodes.length; i++) visit(doc.nodes[i], nodes[i]);
    sharedNodes = shared;
  }
  return {
    supported: true, result: { ...previous, document }, sharedNodes,
    work: { semantics: 'reused', reparsedFrom: leaf.range.start, reparsedTo: leaf.range.end + delta,
      scannedCodeUnits: leaf.range.end + delta - leaf.range.start, parsedSpans: 1, reusedSpans: Math.max(0, blocks - 1) },
  };
}
