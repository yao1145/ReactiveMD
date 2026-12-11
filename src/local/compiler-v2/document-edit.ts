import { inheritStaticBlock, markStaticBlock } from '../compilation/static-block-identity';
import { planFencedMarkdown } from '../parsing/fast-markdown';
import type { LocalCompileResult, LocalDocument, LocalNode, SourceRange } from '../types';
import type { ParsedLocal } from './document-parser';
import type { SourceEdit } from './revision';

type Success = Extract<LocalCompileResult, { ok: true }>;

const editableRoots = new Set(['paragraph', 'heading', 'code', 'table']);
const presentationNodes = new Set([
  ...editableRoots, 'text', 'inlineCode', 'strong', 'emphasis', 'delete', 'tableRow', 'tableCell', 'break',
]);
const proseEdit = /^[\p{L}\p{M}\p{N} .,!?:;，。！？：；、]*$/u;

function lineEndBefore(source: string, at: number): number {
  const last = source[at - 1];
  if (last === '\n') return at - (source[at - 2] === '\r' ? 2 : 1);
  return last === '\r' ? at - 1 : at;
}

function isolated(source: string, start: number, end: number): boolean {
  if (end !== source.length && !/^(?:\r\n|\n|\r(?!\n))(?:\r\n|\n|\r)/.test(source.slice(end, end + 4))) return false;
  if (start === 0) return true;
  const previousEnd = lineEndBefore(source, start);
  if (previousEnd === start) return false;
  if (previousEnd === 0 || lineEndBefore(source, previousEnd) < previousEnd) return true;
  // ATX headings terminate on their own line and cannot absorb a following
  // table or paragraph. Check only the immediately preceding source line.
  const previousStart = Math.max(source.lastIndexOf('\r', previousEnd - 1), source.lastIndexOf('\n', previousEnd - 1)) + 1;
  return /^ {0,3}#{1,6}(?:[ \t]|$)/.test(source.slice(previousStart, previousEnd));
}

function move(range: SourceRange, from: number, to: number, delta: number): SourceRange {
  if (!delta || range.end <= from) return range;
  if (range.start >= to) return { start: range.start + delta, end: range.end + delta };
  return { start: range.start, end: range.end + delta };
}

/** Update coordinates without changing the canonical IDs or mutating a published snapshot. */
function relocate(node: LocalNode, edit: SourceEdit, delta: number): LocalNode {
  const range = move(node.range, edit.from, edit.to, delta);
  const call = node.macroUseRange && move(node.macroUseRange, edit.from, edit.to, delta);
  if (range === node.range && !node.id.startsWith('macro:')) return node;
  const children = node.children?.map(child => relocate(child, edit, delta));
  const next = {
    ...node, range,
    ...(children && { children }),
    ...(call && { macroUseRange: call }),
  };
  inheritStaticBlock(node, next);
  return next;
}

function reconcile(
  before: LocalNode, after: LocalNode, start: number, sameValue: boolean,
): LocalNode | undefined {
  if (!presentationNodes.has(before.type) || before.type !== after.type
    || before.attrs || after.attrs || before.fallback || before.synthetic
    || before.depth !== after.depth || before.lang !== after.lang
    || before.children?.length !== after.children?.length
    || before.align?.join(',') !== after.align?.join(',')
    || ((sameValue || (before.type !== 'text' && before.type !== 'code')) && before.value !== after.value)) return;
  if (sameValue && (before.range.start !== start + after.range.start || before.range.end !== start + after.range.end)) return;
  let children: LocalNode[] | undefined;
  if (before.children && after.children) {
    children = [];
    for (let i = 0; i < before.children.length; i++) {
      const child = reconcile(before.children[i], after.children[i], start, sameValue);
      if (!child) return;
      children.push(child);
    }
  }
  const range = { start: start + after.range.start, end: start + after.range.end };
  return { ...before, range, ...(children && { children }), ...('value' in after && { value: after.value }) };
}

function containsContextualSyntax(text: string, root: LocalNode): boolean {
  const contextual = /[\[<{}]/g;
  const literal: SourceRange[] = [];
  function collect(node: LocalNode): void {
    if (node.type === 'inlineCode') literal.push(node.range);
    else node.children?.forEach(collect);
  }
  collect(root);
  let index = 0;
  for (const match of text.matchAll(contextual)) {
    const at = root.range.start + match.index;
    while (index < literal.length && literal[index].end <= at) index++;
    if (!literal[index] || at < literal[index].start) return true;
  }
  return false;
}

function relocateEntries<T extends { range: SourceRange }>(
  entries: Record<string, T>, range: (value: SourceRange) => SourceRange,
): Record<string, T> {
  let shifted: Record<string, T> | undefined;
  for (const [key, entry] of Object.entries(entries)) {
    const next = range(entry.range);
    if (entry.range !== next) {
      shifted ??= { ...entries };
      Object.defineProperty(shifted, key, { value: { ...entry, range: next }, enumerable: true, writable: true, configurable: true });
    }
  }
  return shifted ?? entries;
}

/** Reparse one standalone presentation block from a document-scoped publication. */
export function editDocumentBlock(
  previous: Success, source: string, edit: SourceEdit, parse: (source: string) => ParsedLocal,
): { result: Success; start: number; end: number } | undefined {
  const doc = previous.document;
  if (doc.capabilities || doc.extensions || doc.html) return;
  const index = doc.nodes.findIndex(node => editableRoots.has(node.type) && node.id.startsWith('local-')
    && node.range.start < edit.from && node.range.end >= edit.to);
  if (index === -1) return;
  const root = doc.nodes[index];
  const { start, end } = root.range;
  const delta = source.length - doc.source.length;
  const nextEnd = end + delta;
  if (end - start > 16_384 || nextEnd - start > 16_384) return;
  const oldText = doc.source.slice(start, end);
  const newText = source.slice(start, nextEnd);
  const removed = doc.source.slice(edit.from, edit.to);
  const inserted = source.slice(edit.from, edit.from + edit.inserted);
  if (root.type === 'code') {
    if ((start > 0 && source[start - 1] !== '\n' && source[start - 1] !== '\r')
      || /[\r\n`~]/.test(removed + inserted)
      || edit.from - start <= oldText.search(/[\r\n]/)
      || edit.to - start > Math.max(oldText.lastIndexOf('\n'), oldText.lastIndexOf('\r'))) return;
  } else if (!proseEdit.test(removed) || !proseEdit.test(inserted)
    // Reference labels and raw HTML may depend on syntax outside this block.
    || containsContextualSyntax(oldText, root)
    || !isolated(doc.source, start, end) || !isolated(source, start, nextEnd)) return;

  const parseBlock = (text: string): LocalNode | undefined => {
    if (root.type === 'code') {
      return planFencedMarkdown(text)?.emit((type, start, end, extra) => ({
        type, id: root.id, range: { start, end }, ...extra,
      }))[0];
    }
    const parsed = parse(text);
    const node = parsed.nodes[0];
    return parsed.diagnostics.length === 0 && !parsed.recoveries?.length && parsed.nodes.length === 1
      && node.range.start === 0 && node.range.end === text.length ? node : undefined;
  };
  const oldBlock = parseBlock(oldText);
  if (!oldBlock || !reconcile(root, oldBlock, start, true)) return;
  const newBlock = parseBlock(newText);
  const replacement = newBlock && reconcile(root, newBlock, start, false);
  if (!replacement) return;

  const range = (value: SourceRange) => move(value, edit.from, edit.to, delta);
  const validations = delta && doc.validations?.some(item => item.range.end > edit.from)
    ? doc.validations.map(item => ({ ...item, range: range(item.range) })) : doc.validations;
  const document: LocalDocument = {
    ...doc, source,
    nodes: doc.nodes.map((node, i) => i === index ? replacement : delta ? relocate(node, edit, delta) : node),
    ...(delta && doc.versionDeclaration && { versionDeclaration: { ...doc.versionDeclaration, range: range(doc.versionDeclaration.range) } }),
    ...(delta && doc.themeRange && { themeRange: range(doc.themeRange) }),
    ...(delta && doc.computations && { computations: relocateEntries(doc.computations, range) }),
    ...(delta && doc.externals && { externals: relocateEntries(doc.externals, range) }),
    ...(validations && { validations }),
  };
  markStaticBlock(replacement, {});
  return { result: { ...previous, document }, start, end: nextEnd };
}
