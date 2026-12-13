import { inheritPresentationRevision, markPresentationRevision } from '../../../local/compilation/presentation-revision';
import { inheritStaticBlock, markStaticBlock, staticBlockIdentity } from '../../../local/compilation/static-block-identity';
import { replaceControlLabel } from './control-label-edit';
import { planFencedMarkdown } from '../../../local/parsing/fast-markdown';
import { SourceContext, walkLocalNodes } from '../../../local/source/source-context';
import { plainCompiledData } from '../publication/compiled-data';
import type { LocalCompileResult, LocalDocument, LocalNode, SourceRange } from '../../../local/types';
import type { ParsedLocal } from '../syntax/document-parser';
import type { SourceEdit } from './revision';

type Success = Extract<LocalCompileResult, { ok: true }>;

const editableRoots = new Set(['paragraph', 'heading', 'code', 'table', 'blockquote']);
const presentationNodes = new Set([
  ...editableRoots, 'text', 'inlineCode', 'strong', 'emphasis', 'delete', 'tableRow', 'tableCell', 'break',
  'link', 'list', 'listItem', 'thematicBreak',
]);
const proseEdit = /^[\p{L}\p{M}\p{N} .,!?:;，。！？：；、]*$/u;
const localSyntaxEdit = /^[^\r\n<>\[\]{}\x60]*$/u;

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
export function relocate(node: LocalNode, edit: SourceEdit, delta: number): LocalNode {
  const range = move(node.range, edit.from, edit.to, delta);
  if (range === node.range && !node.id.startsWith('macro:')) return node;
  const next = { ...node, range };
  if (node.children?.length) next.children = node.children.map(child => relocate(child, edit, delta));
  if (node.macroUseRange) next.macroUseRange = move(node.macroUseRange, edit.from, edit.to, delta);
  if (node.syntheticBoundary) next.syntheticBoundary = move(node.syntheticBoundary, edit.from, edit.to, delta);
  if (node.fallback) next.fallback = { ...node.fallback, range: move(node.fallback.range, edit.from, edit.to, delta) };
  if (node.type === 'tableRow' && !staticBlockIdentity(node)) markStaticBlock(node, {});
  inheritStaticBlock(node, next);
  return next;
}

function sameField(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = Object.keys(leftRecord);
  return keys.length === Object.keys(rightRecord).length
    && keys.every(key => Object.hasOwn(rightRecord, key) && sameField(leftRecord[key], rightRecord[key]));
}

function sameShiftedNode(left: LocalNode, right: LocalNode, edit: SourceEdit, delta: number): boolean {
  if (left === right) return true;
  if (left.id !== right.id || left.type !== right.type || left.fallback || right.fallback) return false;
  if (!sameField(move(left.range, edit.from, edit.to, delta), right.range)) return false;
  const keys = Object.keys(left) as (keyof LocalNode)[];
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every(key => {
    if (!Object.hasOwn(right, key)) return false;
    if (key === 'range') return true;
    if (key === 'macroUseRange' || key === 'syntheticBoundary') {
      const range = left[key];
      return sameField(range && move(range, edit.from, edit.to, delta), right[key]);
    }
    if (key === 'children') return left.children?.length === right.children?.length
      && (left.children?.every((child, index) => sameShiftedNode(child, right.children![index], edit, delta)) ?? true);
    return sameField(left[key], right[key]);
  });
}

/** The shared session may publish authored nodes once their dictionaries are plain. */
export class DocumentNodePublisher {
  private readonly nodes = new WeakMap<LocalNode, LocalNode>();
  private readonly attributes = new WeakMap<Record<string, string>, Record<string, string>>();

  publish(result: LocalCompileResult): LocalCompileResult {
    if (!result.ok || result.diagnostics.length || result.recoveries?.length
      || result.document.capabilities || result.document.extensions) return plainCompiledData(result);
    const nodes = result.document.nodes.map(node => {
      if (!staticBlockIdentity(node)) markStaticBlock(node, {});
      return this.node(node);
    });
    const owned = new Set<object>([nodes]);
    const deps = result.document.dependencies;
    if (deps && Object.getPrototypeOf(deps) === Object.prototype) owned.add(deps);
    return plainCompiledData({ ...result, document: { ...result.document, nodes } }, true, owned);
  }

  private node(input: LocalNode): LocalNode {
    const cached = this.nodes.get(input);
    if (cached) return cached;
    let attrs = input.attrs;
    if (attrs && Object.getPrototypeOf(attrs) !== Object.prototype) {
      let ordinary = this.attributes.get(attrs);
      if (!ordinary) {
        // Authored attribute values are strings. A spread defines data
        // properties (including "__proto__") without invoking setters.
        ordinary = { ...attrs };
        if (Object.isFrozen(attrs)) Object.freeze(ordinary);
        this.attributes.set(attrs, ordinary);
      }
      attrs = ordinary;
    }
    let children = input.children;
    if (children?.length) {
      for (let i = 0; i < children.length; i++) {
        const child = this.node(children[i]);
        if (child === children[i]) continue;
        if (children === input.children) children = children.slice();
        children[i] = child;
      }
    }
    const result = attrs !== input.attrs || children !== input.children
      ? { ...input, ...(attrs && { attrs }), ...(children && { children }) } : input;
    inheritStaticBlock(input, result);
    this.nodes.set(input, result);
    return result;
  }
}

/** A semantic pass can rebuild nodes even when their source and output stayed the same. */
export function preserveDocumentPublication(
  before: LocalDocument | undefined, after: LocalDocument, edit: SourceEdit, delta: number,
): void {
  after.nodes = after.nodes.map((node, index) => {
    const old = before?.nodes[index];
    if (old === node) return node;
    if (old?.id === node.id) {
      const identity = staticBlockIdentity(old);
      if (identity && identity === staticBlockIdentity(node)) {
        return old.range.start === node.range.start && old.range.end === node.range.end ? old : node;
      }
      if (old.range.start === node.range.start && old.range.end === node.range.end && sameField(old, node)) return old;
      if (delta && sameShiftedNode(old, node, edit, delta)) {
        inheritStaticBlock(old, node);
        if (staticBlockIdentity(node)) return node;
      }
    }
    markStaticBlock(node, {});
    return node;
  });
  if (!before) {
    markPresentationRevision(after, false);
    return;
  }
  function retain<K extends keyof LocalDocument>(key: K): boolean {
    if (!sameField(before![key], after[key])) return false;
    after[key] = before![key];
    return true;
  }
  let sameMetadata = true;
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)] as (keyof LocalDocument)[])) {
    if (key === 'source' || key === 'nodes') continue;
    if (!Object.hasOwn(before, key) || !Object.hasOwn(after, key) || !retain(key)) sameMetadata = false;
  }
  if (sameMetadata && before.nodes.length === after.nodes.length
    && before.nodes.every((node, index) => node.id === after.nodes[index].id && node.type === after.nodes[index].type)) {
    inheritPresentationRevision(before, after);
  } else markPresentationRevision(after, false);
}

function reconcile(
  before: LocalNode, after: LocalNode, start: number, previous: LocalNode | undefined, semantic: boolean,
): LocalNode | undefined {
  if ((!semantic && !presentationNodes.has(before.type)) || before.type !== after.type
    || before.fallback || before.synthetic || before.children?.length !== after.children?.length) return;
  const { id: _oldId, range: oldRange, children: oldChildren, ...oldFields } = before;
  const { id: _newId, range: newRange, children: newChildren, ...newFields } = after;
  const valueCanChange = previous && (before.type === 'text' || before.type === 'code' || before.type === 'inlineCode'
    || semantic && (before.type === 'interpolation' || before.type === 'rawBody'));
  const attrsCanChange = previous && semantic && (before.type === 'component' || before.type === 'hostComponent')
    && sameField(Object.keys(before.attrs ?? {}).sort(), Object.keys(after.attrs ?? {}).sort());
  const keys = Object.keys(oldFields) as Array<keyof typeof oldFields>;
  if (keys.length !== Object.keys(newFields).length
    || keys.some(key => !Object.hasOwn(newFields, key)
      || !(key === 'value' && valueCanChange || key === 'attrs' && attrsCanChange) && !sameField(oldFields[key], newFields[key]))) return;
  const range = { start: start + newRange.start, end: start + newRange.end };
  if (!previous && (oldRange.start !== range.start || oldRange.end !== range.end)) return;
  let children: LocalNode[] | undefined;
  if (oldChildren && newChildren) {
    children = [];
    for (let i = 0; i < oldChildren.length; i++) {
      const child = reconcile(oldChildren[i], newChildren[i], start, previous?.children?.[i], semantic);
      if (!child) return;
      children.push(child);
    }
  }
  if (oldRange.start === range.start && oldRange.end === range.end && sameField(oldFields, newFields)
    && (!children || children.every((child, i) => child === oldChildren![i]))) return before;
  return { ...newFields, id: before.id, range, ...(children && { children }) };
}

function containsContextualSyntax(text: string, root: LocalNode, component: boolean): boolean {
  const contextual = component ? /\[/g : /[\[<{}]/g;
  const literal: SourceRange[] = [];
  function collect(node: LocalNode): void {
    const range = node.range;
    if (node.type === 'inlineCode' || node.type === 'link'
      && /^\[[^\[\]\r\n]*\]\(/.test(text.slice(range.start - root.range.start, range.end - root.range.start))) literal.push(range);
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

interface PatchedBlock {
  nodes: LocalNode[];
  replacement: LocalNode;
  start: number;
  end: number;
}

function replaceRoots(nodes: LocalNode[], index: number, replacement: LocalNode, edit: SourceEdit, delta: number): LocalNode[] {
  return nodes.map((node, i) => i === index ? replacement : delta ? relocate(node, edit, delta) : node);
}

function editLeafPresentation(doc: LocalDocument, source: string, edit: SourceEdit): PatchedBlock | undefined {
  const index = doc.nodes.findIndex(node => node.range.start < edit.from && node.range.end >= edit.to);
  const node = doc.nodes[index];
  // Stock scalar controls use literal labels only as render properties.
  if (node?.type !== 'component' || node.name !== 'number' && node.name !== 'slider'
    || node.children?.length || node.fallback || !node.id.startsWith('local-')) return;
  const delta = source.length - doc.source.length;
  const replacement = replaceControlLabel(node, doc.source, source, {
    from: edit.from, oldTo: edit.to, newTo: edit.from + edit.inserted, delta,
  });
  if (!replacement) return;
  return { replacement, nodes: replaceRoots(doc.nodes, index, replacement, edit, delta),
    start: replacement.range.start, end: replacement.range.end };
}

/** The surrounding table supplies the column count. A bounded synthetic
 * header lets the normal Markdown parser handle escapes and inline syntax. */
function tableRowEdit(
  table: LocalNode, before: string, source: string, edit: SourceEdit, delta: number, parse: (source: string) => ParsedLocal,
): { replacement: LocalNode; start: number; end: number } | undefined {
  const rows = table.children;
  const width = rows?.[0]?.children?.length;
  if (!width || !rows) return;
  const index = rows.findIndex(row => row.range.start < edit.from && row.range.end >= edit.to);
  if (index <= 0) return;
  const row = rows[index];
  const { start, end } = row.range;
  const nextEnd = end + delta;
  const oldText = before.slice(start, end);
  const newText = source.slice(start, nextEnd);
  if (newText.length > 8192 || oldText.length > 8192
    || oldText[0] !== '|' || oldText.at(-1) !== '|' || containsContextualSyntax(oldText, row, false)) return;
  const prefix = '|' + ' x |'.repeat(width) + '\n|' + ' - |'.repeat(width) + '\n';
  function parseRow(text: string): LocalNode | undefined {
    const parsed = parse(prefix + text);
    const row = parsed.nodes[0]?.children?.[1];
    if (parsed.diagnostics.length || parsed.nodes.length !== 1 || parsed.nodes[0].type !== 'table'
      || parsed.nodes[0].children?.length !== 2 || row?.range.end !== prefix.length + text.length) return;
    return row;
  }
  const previous = parseRow(oldText);
  const offset = start - prefix.length;
  if (!previous || !reconcile(row, previous, offset, undefined, false)) return;
  const current = parseRow(newText);
  const nextRow = current && reconcile(row, current, offset, previous, false);
  if (!nextRow) return;
  const replacement = { ...table, range: { start: table.range.start, end: table.range.end + delta },
    children: replaceRoots(rows, index, nextRow, edit, delta) };
  return { replacement, start, end: nextEnd };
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

function wholeLine(source: string, start: number, end: number): boolean {
  return (start === 0 || lineEndBefore(source, start) < start)
    && (end === source.length || /[\r\n]/.test(source[end]));
}

function editBlock(
  nodes: LocalNode[], before: string, source: string, edit: SourceEdit, parse: (source: string) => ParsedLocal,
  semantic: boolean,
): PatchedBlock | undefined {
  const index = nodes.findIndex(node => (editableRoots.has(node.type)
    || semantic && (node.type === 'component' || node.type === 'hostComponent'))
    && node.id.startsWith('local-')
    && node.range.start <= edit.from && node.range.end >= edit.to);
  if (index === -1) return;
  const root = nodes[index];
  const { start, end } = root.range;
  const delta = source.length - before.length;
  const nextEnd = end + delta;
  const removed = before.slice(edit.from, edit.to);
  const inserted = source.slice(edit.from, edit.from + edit.inserted);
  const safeEdit = semantic ? localSyntaxEdit : proseEdit;
  if (root.type !== 'code' && (!safeEdit.test(removed) || !safeEdit.test(inserted))) return;
  if (root.type === 'table' && !semantic) {
    const row = tableRowEdit(root, before, source, edit, delta, parse);
    if (row) return { ...row, nodes: replaceRoots(nodes, index, row.replacement, edit, delta) };
  }
  if (end - start > 16_384 || nextEnd - start > 16_384) return;
  const oldText = before.slice(start, end);
  const newText = source.slice(start, nextEnd);
  if (oldText.includes('<!--') || newText.includes('<!--')) return;
  if (root.type === 'code') {
    const infoEnd = oldText.search(/[\r\n]/);
    if (edit.from - start >= 3 && edit.to - start <= infoEnd && !/[\r\n]/.test(inserted)
      && isolated(before, start, end) && isolated(source, start, nextEnd)
      && /^(?:\x60{3}(?!\x60)|~{3}(?!~))/.test(oldText)
      && oldText.slice(0, 3) === newText.slice(0, 3) && !/[\x60~]/.test(newText[3])) {
      const block = parse(newText);
      const node = block.nodes[0];
      if (block.nodes.length === 1 && node.type === 'code' && node.lang?.trim().toLowerCase() !== 'reactive-md'
        && node.range.end === newText.length && block.syntaxNodes === 1 && !block.diagnostics.length
        && root.lang?.trim().toLowerCase() !== 'reactive-md') {
        const replacement = { ...node, id: root.id, range: { start, end: nextEnd } };
        return { replacement, nodes: replaceRoots(nodes, index, replacement, edit, delta), start, end: nextEnd };
      }
    }
    if ((start > 0 && source[start - 1] !== '\n' && source[start - 1] !== '\r')
      || /[\r\n`~]/.test(removed + inserted)
      || edit.from - start <= oldText.search(/[\r\n]/)
      || edit.to - start > Math.max(oldText.lastIndexOf('\n'), oldText.lastIndexOf('\r'))) return;
  } else {
    const explicitQuote = root.type === 'blockquote' && oldText.split(/\r\n?|\n/).every(line => /^ {0,3}>/.test(line));
    const boundary = root.type === 'component' || root.type === 'hostComponent' || explicitQuote ? wholeLine : isolated;
    if (containsContextualSyntax(oldText, root, semantic)
      || !boundary(before, start, end) || !boundary(source, start, nextEnd)) return;
  }

  const parseBlock = (text: string): { node: LocalNode; count: number | undefined } | undefined => {
    if (root.type === 'code') {
      const plan = planFencedMarkdown(text);
      if (!plan) return;
      const [node] = plan.emit((type, start, end, extra) => ({
        type, id: root.id, range: { start, end }, ...extra,
      }));
      return { node, count: plan.nodeCount };
    }
    const parsed = parse(text);
    const node = parsed.nodes[0];
    return parsed.diagnostics.length === 0 && !parsed.recoveries?.length && parsed.nodes.length === 1
      && node.range.start === 0 && node.range.end === text.length ? { node, count: parsed.syntaxNodes } : undefined;
  };
  const oldBlock = parseBlock(oldText);
  if (!oldBlock || !reconcile(root, oldBlock.node, start, undefined, semantic)) return;
  const newBlock = parseBlock(newText);
  const replacement = newBlock && newBlock.count === oldBlock.count
    && reconcile(root, newBlock.node, start, oldBlock.node, semantic);
  if (!replacement) return;
  return { replacement, nodes: replaceRoots(nodes, index, replacement, edit, delta), start, end: nextEnd };
}

/** Rebase parser metadata along with canonical roots before a semantic pass. */
function updateDocumentSyntax(
  parsed: ParsedLocal, nodes: LocalNode[], edit: SourceEdit, delta: number,
): ParsedLocal {
  const range = (value: SourceRange) => move(value, edit.from, edit.to, delta);
  return { ...parsed, nodes,
    ...(parsed.versionDeclaration && { versionDeclaration: { ...parsed.versionDeclaration, range: range(parsed.versionDeclaration.range) } }),
    ...(parsed.themeRange && { themeRange: range(parsed.themeRange) }),
  };
}

/** Reparse one standalone presentation block from a document-scoped publication. */
export function editDocumentBlock(
  previous: Success, source: string, edit: SourceEdit, parse: (source: string) => ParsedLocal,
  stockNumericLabels: boolean, syntax?: ParsedLocal,
): { result: Success; replacement?: LocalNode; start: number; end: number } | undefined {
  const doc = previous.document;
  if (doc.capabilities || doc.extensions || doc.html) return;
  const patch = (syntax && editTrivia(syntax, doc, source, edit))
    ?? (stockNumericLabels ? editLeafPresentation(doc, source, edit) : undefined)
    ?? editBlock(doc.nodes, doc.source, source, edit, parse, false);
  if (!patch) return;
  if (patch.replacement && doc.componentDefinitions?.some(definition =>
    definition.rules?.some(rule => rule.kind === 'anchor' || rule.kind === 'navigation'))) {
    for (const node of walkLocalNodes([patch.replacement])) if (node.type === 'heading') return;
  }
  const document = relocateDocument(doc, source, patch.nodes, edit);
  if (patch.replacement) markStaticBlock(patch.replacement, {});
  const { replacement, start, end } = patch;
  return { result: { ...previous, document }, replacement, start, end };
}

/** Rebase positional metadata for presentation-only changes. */
export function relocateDocument(doc: LocalDocument, source: string, nodes: LocalNode[], edit: SourceEdit): LocalDocument {
  if (source.length === doc.source.length) return { ...doc, source, nodes };
  const delta = source.length - doc.source.length;
  const range = (value: SourceRange) => move(value, edit.from, edit.to, delta);
  const validations = delta && doc.validations?.some(item => item.range.end > edit.from)
    ? doc.validations.map(item => ({ ...item, range: range(item.range) })) : doc.validations;
  let dynamicConstraints = doc.dynamicConstraints;
  if (delta && dynamicConstraints) {
    dynamicConstraints = Object.fromEntries(Object.entries(dynamicConstraints).map(([id, constraints]) =>
      [id, Object.fromEntries(Object.entries(constraints).map(([name, constraint]) =>
        [name, constraint.offset < edit.to ? constraint : { ...constraint, offset: constraint.offset + delta }]))]));
  }
  return {
    ...doc, source,
    nodes,
    ...(delta && doc.versionDeclaration && { versionDeclaration: { ...doc.versionDeclaration, range: range(doc.versionDeclaration.range) } }),
    ...(delta && doc.themeRange && { themeRange: range(doc.themeRange) }),
    ...(delta && doc.computations && { computations: relocateEntries(doc.computations, range) }),
    ...(delta && doc.externals && { externals: relocateEntries(doc.externals, range) }),
    ...(validations && { validations }),
    ...(dynamicConstraints && { dynamicConstraints }),
  };
}

export function isolatedReference(source: string, start: number, end: number): boolean {
  const terminal = source.length - end <= 2 && /^(?:\r\n?|\n)$/.test(source.slice(end));
  return isolated(source, start, terminal ? source.length : end);
}

// An isolated definition can change Markdown anywhere, but not the lexical
// component program. Reparse the small set of potentially dependent blocks
// together, in source order, with the existing GFM grammar. Never guess which
// duplicate definition wins or which unresolved links become text.
function editReferenceDefinition(
  parsed: ParsedLocal, before: string, source: string, edit: SourceEdit,
  parse: (source: string) => ParsedLocal, maxNodes: number, referenceTheme?: () => string | undefined,
) {
  const { nodes, regionNodes, syntaxNodes, themeRange } = parsed;
  if (regionNodes === undefined || syntaxNodes === undefined || parsed.diagnostics.length
    || parsed.recoveries?.length || parsed.versionDeclaration) return;
  const target = nodes.findIndex(root => root.range.start <= edit.from && root.range.end >= edit.to);
  const oldRoot = nodes[target];
  if (!oldRoot || oldRoot.type !== 'definition' && oldRoot.type !== 'paragraph') return;
  const { start, end } = oldRoot.range;
  const delta = source.length - before.length;
  const nextEnd = end + delta;
  if (end - start > 2048 || nextEnd - start > 2048 || !isolatedReference(before, start, end)
    || !isolatedReference(source, start, nextEnd)) return;
  const previous = before.slice(start, end);
  const current = source.slice(start, nextEnd);
  const candidate = /^\[([a-z0-9-]{1,64})\]:[ \t]+[^\r\n<>{}$\x60\\]*$/i;
  const oldLabel = candidate.exec(previous)?.[1];
  const newLabel = candidate.exec(current)?.[1];
  if (!oldLabel || !newLabel) return;
  // A validated theme may reserve an ID before the Markdown region. Keep the
  // exact first line and its separating blank line outside both the edit and
  // the isolated reference slices. All other prologues use the full parser.
  if (themeRange || parsed.theme) {
    const theme = referenceTheme?.();
    if (!themeRange || !theme || parsed.theme !== theme || themeRange.start !== 0
      || regionNodes < 1 || regionNodes > syntaxNodes
      || before.slice(0, themeRange.end) !== '<theme name="' + theme + '">') return;
    const separator = before.startsWith('\r\n\r\n', themeRange.end) ? 4
      : before.startsWith('\n\n', themeRange.end) ? 2 : 0;
    const boundary = themeRange.end + separator;
    if (!separator || edit.from < boundary || !nodes.length || nodes[0].range.start < boundary
      || nodes[nodes.length - 1].range.end > before.length
      || before.slice(0, boundary) !== source.slice(0, boundary)) return;
  }

  // A URL/title change on a still-valid definition cannot alter reference
  // recognition. Its consumers carry source ranges, not copied destinations.
  if (oldRoot.type === 'definition' && oldLabel.toLowerCase() === newLabel.toLowerCase()) {
    const line = parse(current);
    const node = line.nodes[0];
    if (line.syntaxNodes === 1 && line.regionNodes === 0 && !line.diagnostics.length && !line.recoveries?.length
      && line.nodes.length === 1 && node.type === 'definition' && node.range.start === 0 && node.range.end === current.length) {
      const replacement = { ...node, id: oldRoot.id, range: { start, end: nextEnd } };
      const roots = replaceRoots(nodes, target, replacement, edit, delta);
      return { parsed: updateDocumentSyntax(parsed, roots, edit, delta), start, end: nextEnd, spans: 1 };
    }
  }

  // Restrict the slice to complete, isolated top-level Markdown roots. Any
  // bracket in an opaque or nested context makes the full grammar authoritative.
  const selected = new Map<number, number>();
  const repeated = new Map<string, number>();
  const offsets: number[] = [];
  const parts: string[] = [];
  let length = 0;
  let cursor = 0;
  for (const [i, root] of nodes.entries()) {
    const range = root.range;
    if (range.start < cursor || before.slice(cursor, range.start).includes('[')) return;
    cursor = range.end;
    const text = before.slice(range.start, range.end);
    if (!text.includes('[')) continue;
    // E.g. rows="{{ [1, 2] }}" belongs to a component tag, never Markdown.
    if (root.type === 'component' && text.startsWith('<') && text.lastIndexOf('[') < text.indexOf('>')) continue;
    if (root.type !== 'paragraph' && root.type !== 'definition' || !isolatedReference(before, range.start, range.end)
      || /[\r\n<>{}$\x60]/.test(text) || selected.size >= 128) return;
    // Equal isolated paragraphs have equal syntax in this scope. Keep every
    // definition, including duplicates, in the original order.
    if (root.type === 'paragraph' && i !== target && !text.includes(']:')) {
      const prior = repeated.get(text);
      if (prior !== undefined) {
        selected.set(i, prior);
        continue;
      }
      repeated.set(text, parts.length);
    }
    if (length + text.length > 8192) return;
    selected.set(i, parts.length);
    offsets.push(length);
    parts.push(text);
    length += text.length + 2;
  }
  const slot = selected.get(target);
  if (slot === undefined || before.slice(cursor).includes('[')) return;
  const old = parse(parts.join('\n\n'));
  parts[slot] = current;
  const next = parse(parts.join('\n\n'));
  if (old.syntaxNodes === undefined || next.syntaxNodes === undefined
    || [old, next].some(tree => tree.regionNodes !== 0 || tree.diagnostics.length || tree.recoveries?.length
      || tree.nodes.length !== parts.length || tree.themeRange || tree.versionDeclaration)) return;

  // Component IDs are allocated before Markdown IDs. A changed link may
  // add/remove children, so compute each following Markdown root's shift.
  let shift = 0;
  const roots: LocalNode[] = [];
  for (const [i, root] of nodes.entries()) {
    const piece = selected.get(i);
    if (piece === undefined) {
      roots.push(shiftMarkdown(root, regionNodes, 0, shift, edit, delta, i > target));
      continue;
    }
    const a = old.nodes[piece];
    const b = next.nodes[piece];
    const base = root.range.start - offsets[piece];
    if (a.range.start !== offsets[piece] || b.range.start !== offsets[piece] + (piece > slot ? delta : 0)
      || b.range.end - b.range.start !== parts[piece].length || !reconcile(root, a, base, undefined, true)) return;
    const prior = [...walkLocalNodes([root])];
    const idBase = Number(root.id.slice(6)) - Number(a.id.slice(6));
    let at = 0;
    for (const node of walkLocalNodes([a])) {
      const id = Number(node.id.slice(6)) + idBase;
      if (id < regionNodes || prior[at++].id !== 'local-' + id) return;
    }
    const oldSize = Number(a.id.slice(6)) - (piece ? Number(old.nodes[piece - 1].id.slice(6)) : -1);
    const newSize = Number(b.id.slice(6)) - (piece ? Number(next.nodes[piece - 1].id.slice(6)) : -1);
    shift += newSize - oldSize;
    const idShift = Number(root.id.slice(6)) + shift - Number(b.id.slice(6));
    const rangeShift = root.range.start + (i > target ? delta : 0) - b.range.start;
    roots.push(rebaseReference(b, idShift, rangeShift));
  }
  if (syntaxNodes + shift > maxNodes) return;
  const updated = updateDocumentSyntax(parsed, roots, edit, delta);
  updated.syntaxNodes = syntaxNodes + shift;
  updated.hasSemanticNodes = undefined;
  return { parsed: updated, start: 0, end: source.length, spans: selected.size };
}

function rebaseReference(node: LocalNode, idShift: number, rangeShift: number): LocalNode {
  return { ...node, id: 'local-' + (Number(node.id.slice(6)) + idShift),
    range: { start: node.range.start + rangeShift, end: node.range.end + rangeShift },
    ...(node.children && { children: node.children.map(child => rebaseReference(child, idShift, rangeShift)) }) };
}

// Lexical IDs precede all Markdown IDs, regardless of the changed root's
// position. Preserve immutable subtrees whenever neither domain moves.
function shiftMarkdown(
  node: LocalNode, regionNodes: number, regionDelta: number, markdownDelta: number,
  edit: SourceEdit, delta: number, suffix: boolean,
): LocalNode {
  if (!regionDelta && !markdownDelta && (!suffix || !delta)) return node;
  const id = Number(node.id.slice(6));
  const shift = id < regionNodes ? (suffix ? regionDelta : 0) : regionDelta + markdownDelta;
  const range = suffix ? move(node.range, edit.from, edit.to, delta) : node.range;
  // A region subtree is fully allocated before root Markdown. Renumbering
  // only later Markdown IDs cannot affect this subtree or its children.
  if (id < regionNodes && !shift && range === node.range) return node;
  let children: LocalNode[] | undefined;
  if (node.children) for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i];
    const shifted = shiftMarkdown(child, regionNodes, regionDelta, markdownDelta, edit, delta, suffix);
    if (child !== shifted) (children ??= node.children.slice())[i] = shifted;
  }
  if (!shift && range === node.range && !children) return node;
  return { ...node, id: 'local-' + (id + shift), range, ...(children && { children }) };
}

export function editDocumentSyntax(
  parsed: ParsedLocal, before: string, source: string, edit: SourceEdit, parse: (source: string) => ParsedLocal,
  maxNodes: number, features?: { append: boolean; references: boolean; referenceTheme?: () => string | undefined },
): { parsed: ParsedLocal; start: number; end: number; spans: number } | undefined {
  const patch = editBlock(parsed.nodes, before, source, edit, parse, true);
  if (!patch) {
    const references = features?.references && editReferenceDefinition(parsed, before, source, edit, parse, maxNodes, features.referenceTheme);
    return references || editWindow(parsed, before, source, edit, parse, maxNodes, !!features?.append);
  }
  return { parsed: updateDocumentSyntax(parsed, patch.nodes, edit, source.length - before.length),
    start: patch.start, end: patch.end, spans: 1 };
}

function isIndentedCode(node: LocalNode | undefined, source: string): boolean {
  return node?.type === 'code' && !/^ {0,3}[\x60~]/.test(source.slice(node.range.start, node.range.start + 4));
}

// Restart at an unchanged blank line, outside every top-level container.
// Include both neighbours when an edit consumes the separator between them.
function editWindow(
  parsed: ParsedLocal, before: string, source: string, edit: SourceEdit,
  parse: (source: string) => ParsedLocal, maxNodes: number, allowAppend: boolean,
) {
  const { nodes, regionNodes, syntaxNodes } = parsed;
  if (regionNodes === undefined || syntaxNodes === undefined
    || edit.from < (parsed.themeRange?.end ?? 0) || edit.from < (parsed.versionDeclaration?.range.end ?? 0)) return;
  const delta = source.length - before.length;
  const blank = /(?:\r\n|\n|\r(?!\n))[ \t]*(?:\r\n|\n|\r(?!\n))/g;
  let start = 0;
  let end = before.length;
  const base = Math.max(0, edit.from - 16384);
  const context = before.slice(base, edit.to + 16384);
  for (const split of context.matchAll(blank)) {
    const left = base + split.index;
    const right = left + split[0].length;
    if (right <= edit.from) start = right;
    if (left >= edit.to) {
      end = left;
      break;
    }
  }
  // Appending plain blocks after a complete final paragraph cannot turn
  // its unresolved links into references. Do not reparse that paragraph
  // with an empty definition index; restart at the newly inserted blank.
  const terminal = nodes.at(-1);
  if (allowAppend && edit.from === before.length && edit.to === before.length
    && terminal?.type === 'paragraph' && terminal.range.end === before.length
    && terminal.id === 'local-' + (syntaxNodes - 1)
    && terminal.children?.every(child => child.type === 'text' || child.type === 'link')
    && !/[<>{}`]/.test(before.slice(terminal.range.start))
    && /^(?:\r?\n){2}(?:#{1,6} )?[\p{L}\p{N}][\p{L}\p{M}\p{N} #.,!?\r\n]*$/u.test(source.slice(edit.from))) {
    start = end = before.length;
  }
  if (end - start > 16384 || start === 0 && end === before.length) return;
  let first = nodes.findIndex(node => node.range.end > start);
  if (first < 0) first = nodes.length;
  let last = first;
  while (last < nodes.length && nodes[last].range.start < end) last++;
  if (nodes[first]?.range.start < start || nodes[last - 1]?.range.end > end) return;
  // A blank line does not isolate an indented code continuation or a
  // following list marker. Keep both sides in the document grammar.
  if (isIndentedCode(nodes[first - 1], before) || isIndentedCode(nodes[last], before)) return;
  const oldText = before.slice(start, end);
  const newText = source.slice(start, end + delta);
  // References, unclosed fences and raw blocks can affect distant Markdown.
  const contextual = /<!--|(?:^|[\r\n]) {0,3}(?:~{3,}|\x60{3,}|\$\$)|<(?:theme|macro|use|script|style)\b/i;
  const changed = before.slice(edit.from, edit.to) + source.slice(edit.from, edit.from + edit.inserted);
  if (contextual.test(oldText) || contextual.test(newText)
    || oldText.includes('[') || newText.includes('[') && newText.includes(']')
    || /[<$\x60]/.test(changed)
    || /[{}]/.test(changed) && (/[{}]{2}/.test(oldText) || /[{}]{2}/.test(newText))
    || changed.includes('>') && (oldText.includes('<') || newText.includes('<'))) return;
  if (nodes[first - 1]?.type === 'list' || nodes[last]?.type === 'list') {
    if (/^(?:[ \t\r\n]|[-*+]|\d+[.)])/.test(newText) || !newText.trim()) return;
  }
  const old = parse(oldText);
  if (old.diagnostics.length || old.recoveries?.length || old.nodes.length !== last - first
    || old.nodes.some((node, index) => !reconcile(nodes[first + index], node, start, undefined, true))) return;
  const next = parse(newText);
  if (last < nodes.length && (isIndentedCode(nodes[last - 1], before) || isIndentedCode(next.nodes.at(-1), newText))) return;
  if (next.diagnostics.some(item => item.code !== 'local.attribute' || item.range.end >= newText.length)
    || next.recoveries?.length || next.versionDeclaration || next.themeRange
    || old.regionNodes === undefined || next.regionNodes === undefined
    || old.syntaxNodes === undefined || next.syntaxNodes === undefined) return;
  const count = syntaxNodes + next.syntaxNodes - old.syntaxNodes;
  if (count > maxNodes) return;
  const regionDelta = next.regionNodes - old.regionNodes;
  // The region scanner allocates tag bodies and expressions first. Root
  // Markdown follows in source order, including roots before the edit.
  let regionBase: number | undefined;
  let markdownBase: number | undefined;
  const original = [...walkLocalNodes(nodes.slice(first, last))];
  let index = 0;
  for (const node of walkLocalNodes(old.nodes)) {
    const local = Number(node.id.slice(6));
    const offset = Number(original[index++].id.slice(6)) - local;
    if (local < old.regionNodes) {
      regionBase ??= offset;
      if (regionBase !== offset) return;
    } else {
      markdownBase ??= offset + old.regionNodes;
      if (markdownBase !== offset + old.regionNodes) return;
    }
  }
  if (next.regionNodes && regionBase === undefined) return;
  if (markdownBase === undefined) {
    markdownBase = regionNodes;
    for (let i = first - 1; i >= 0; i--) {
      const id = Number(nodes[i].id.slice(6));
      if (id >= regionNodes) {
        markdownBase = id + 1;
        break;
      }
    }
  }
  for (const node of walkLocalNodes(next.nodes)) {
    const local = Number(node.id.slice(6));
    node.id = 'local-' + (local < next.regionNodes ? regionBase! + local
      : markdownBase + regionDelta + local - next.regionNodes);
    node.range = { start: start + node.range.start, end: start + node.range.end };
  }
  const markdownDelta = count - syntaxNodes - regionDelta;
  const outside = (node: LocalNode, suffix: boolean) =>
    shiftMarkdown(node, regionNodes, regionDelta, suffix ? markdownDelta : 0, edit, delta, suffix);
  const roots = [
    ...nodes.slice(0, first).map(node => outside(node, false)),
    ...next.nodes,
    ...nodes.slice(last).map(node => outside(node, true)),
  ];
  const updated = updateDocumentSyntax(parsed, roots, edit, delta);
  if (next.diagnostics.length) {
    const lineOffset = new SourceContext(source).lineIndexAt(start);
    updated.diagnostics = next.diagnostics.map(item => ({
      ...item, line: item.line + lineOffset,
      range: { start: item.range.start + start, end: item.range.end + start },
    }));
  }
  updated.syntaxNodes = count;
  updated.regionNodes = regionNodes + regionDelta;
  // Recompute optional semantic shortcuts after a structural change.
  updated.checkpointFacts = undefined;
  updated.hasAuthorOrDeclarations = undefined;
  updated.hasAuthorContent = undefined;
  updated.hasSemanticNodes = undefined;
  return { parsed: updated, start, end: end + delta, spans: next.nodes.length };
}

export function retainPresentationEdit(
  parsed: ParsedLocal, replacement: LocalNode | undefined, edit: SourceEdit, delta: number,
): ParsedLocal | undefined {
  if (!replacement) return updateDocumentSyntax(parsed, parsed.nodes.map(node => relocate(node, edit, delta)), edit, delta);
  const index = parsed.nodes.findIndex(node => node.id === replacement.id);
  if (index === -1) return;
  return updateDocumentSyntax(parsed, replaceRoots(parsed.nodes, index, replacement, edit, delta), edit, delta);
}

/** These edits shift coordinates without changing any rendered node. */
function editTrivia(parsed: ParsedLocal, doc: LocalDocument, source: string, edit: SourceEdit) {
  if (!/^[ \t\r\n]*$/.test(source.slice(edit.from, edit.from + edit.inserted))
    || !/^[ \t\r\n]*$/.test(doc.source.slice(edit.from, edit.to))) return;
  const index = parsed.nodes.findIndex(node => node.range.end > edit.from);
  const left = parsed.nodes[(index < 0 ? parsed.nodes.length : index) - 1];
  const right = parsed.nodes[index];
  const delta = source.length - doc.source.length;
  if (right?.type === 'heading' && left?.type !== 'list' && edit.to <= right.range.start
    && doc.source[right.range.start] === '#') {
    const end = right.range.start;
    let start = end;
    while (start > 0 && doc.source[start - 1] === ' ') start--;
    if (start <= edit.from && end - start <= 3 && isolated(doc.source, start, right.range.end)
      && /^ {0,3}$/.test(source.slice(start, end + delta))) {
      return { start, end: end + delta, replacement: undefined,
        nodes: doc.nodes.map(node => relocate(node, edit, delta)) };
    }
  }
  if (left?.type !== 'component'
    || left.range.start > 0 && lineEndBefore(doc.source, left.range.start) === left.range.start) return;
  const start = left.range.end;
  const end = parsed.nodes[index]?.range.start ?? doc.source.length;
  if (edit.to > end || end - start > 512 || end < doc.source.length && /[ \t]/.test(doc.source[end])) return;
  const gap = /^[ \t]*(?:\r\n|\r(?!\n)|\n)(?:[ \t]*(?:\r\n|\r(?!\n)|\n))+$/;
  if (!gap.test(doc.source.slice(start, end)) || !gap.test(source.slice(start, end + delta))) return;
  return { start, end: end + delta, replacement: undefined,
    nodes: doc.nodes.map(node => relocate(node, edit, delta)) };
}
