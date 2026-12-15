import type { BlockOptions } from '../../core/syntax/block-parser';
import { componentTag, type ComponentTag } from '../../core/syntax/component-tags';
import { indexDefinitions, parseInline } from './references';
import type { SyntaxRevision } from '../../core/incremental/revision';
import { sequenceOf } from '../../core/syntax/sequence';
import { coldLowering, type ColdSyntaxFacts } from './lower';
import { lowerSyntax, syntaxFacts, type GreenBlock, type GreenNode } from '../../core/syntax/syntax';
import type { LocalNode } from '../../../local/types';
import type { ParsedLocal } from '../../core/syntax/document-parser';
import { componentKind, inlineComponents, readHeader, shiftFresh, singleLineComponent, type Prologue } from './tags';
import { plannedNodes } from './planned';
import { RECORD_WORDS } from './wasm';

import { invalid, Kind, readGroup, readTable } from './structured';

interface Container {
  name: string;
  attrs: Readonly<Record<string, string>>;
  from: number;
  children: GreenNode[];
}

// A one-shot prose document has no lexical IDs or edit checkpoints.
// Build the final postorder snapshot directly, not a second temporary tree.
function proseSnapshot(source: string, words: Uint32Array): ParsedLocal | undefined {
  for (let at = 0; at < words.length; at += RECORD_WORDS) {
    if (words[at] !== Kind.Blank && words[at] !== Kind.TextBlock) return;
  }
  const nodes: LocalNode[] = [];
  let offset = 0;
  let id = 0;
  for (let at = 0; at < words.length; at += RECORD_WORDS) {
    const start = words[at + 1], end = words[at + 2], next = words[at + 3];
    const from = words[at + 4], to = words[at + 5], depth = words[at + 6];
    if (offset !== start || next <= start || next > source.length || end > next ||
      from < start || from > to || to > end || depth > 6) invalid();
    offset = next;
    if (words[at] === Kind.Blank) {
      if (depth) invalid();
      continue;
    }
    if (!depth && from === to) return;
    const children: LocalNode[] = from === to ? [] : [
      { type: 'text', id: 'local-' + id++, range: { start: from, end: to }, value: source.slice(from, to) },
    ];
    const range = { start, end };
    nodes.push(depth ? { type: 'heading', id: 'local-' + id++, range, depth, children }
      : { type: 'paragraph', id: 'local-' + id++, range, children });
  }
  if (offset !== source.length) invalid();
  return { nodes, syntaxNodes: id, diagnostics: [], hasSemanticNodes: false };
}

export interface RegionProjection {
  parse(text: string): ParsedLocal;
  regions: { start: number; end: number; reason: string }[];
}

// Region-local IDs cannot escape into a document. Rebase positions into
// the containing checkpoint and let lowerSyntax allocate IDs in source order.
function regionNode({ id: _id, range, children, ...fields }: LocalNode, offset: number): GreenNode {
  return { ...fields, from: range.start + offset, to: range.end + offset,
    ...(children && { children: children.map(child => regionNode(child, offset)) }) };
}

// The Wasm RegionReason discriminants occupy slots 1 through 4.
const reasons = ['', 'list', 'quote', 'table', 'indent'] as const;

export function projectRevision(source: string, options: BlockOptions, words: Uint32Array, staticOnly = false, cold?: ColdSyntaxFacts, hybrid?: RegionProjection): SyntaxRevision | ParsedLocal | undefined {
  if (staticOnly) {
    const prose = proseSnapshot(source, words);
    if (prose) return prose;
  }
  const possibleDefinitions = source.includes(']:');
  const references = possibleDefinitions ? indexDefinitions(source, words, Kind.Definition) : undefined;
  if (possibleDefinitions && !references) return;
  const hasDocumentReferences = !!references?.labels.size;
  const inline = { ...options, isolated: !source.includes('[^'), labels: references?.labels };
  const header: Prologue = { reserved: 0 };
  let inHeader = true;
  const blocks: GreenBlock[] = [];
  const flat = cold && coldLowering(cold, header);
  const planned = cold?.plan && plannedNodes(source, words, cold.plan, cold);
  const staticTree = staticOnly && !hasDocumentReferences;
  const stack: Container[] = [];
  let syntaxNodes = 0;
  let lexicalSpans = 0;
  let semanticSpans = 0;
  let authorSpans = 0;
  let base = 0;
  let offset = 0;
  let cursor = 0;
  let previousKind = Kind.Blank;

  function fragment(start: number, end: number, reason: string): GreenNode | undefined {
    if (!hybrid || !reason) return;
    const text = source.slice(start, end);
    if (text.includes('<') || text.includes('[^') || text.includes(']:')
      || hasDocumentReferences && text.includes('[')) return;
    // A preceding component can make a four-space continuation literal
    // code during document-wide shielding of math and interpolations.
    if (/^(?: {4}|[ \t]*\t)/m.test(text) && /\{\{|\$|\\\(/.test(text)) return;
    const parsed = hybrid.parse(text);
    if (parsed.diagnostics.length || parsed.nodes.length !== 1 || parsed.nodes[0].type === 'code' || parsed.hasAuthorOrDeclarations
      || parsed.versionDeclaration || parsed.themeRange || parsed.checkpointFacts?.hasLegacyFence) return;
    hybrid.regions.push({ start, end, reason });
    return regionNode(parsed.nodes[0], start - base);
  }

  function interpolated(start: number, end: number): GreenNode[] {
    const children: GreenNode[] = [];
    let at = start;
    while (words[cursor] === Kind.Interpolation) {
      const from = words[cursor + 1];
      const to = words[cursor + 2];
      if (from < at || to > end || from + 4 > to || words[cursor + 3] !== to
        || words[cursor + 4] !== from || words[cursor + 5] !== to || words[cursor + 6] !== 0) invalid();
      if (from > at) children.push({ type: 'text', from: at - base, to: from - base, value: source.slice(at, from) });
      children.push({ type: 'interpolation', from: from - base, to: to - base,
        value: source.slice(from + 2, to - 2).trim() });
      at = to;
      cursor += RECORD_WORDS;
    }
    if (at < end) children.push({ type: 'text', from: at - base, to: end - base, value: source.slice(at, end) });
    return children;
  }

  while (cursor < words.length) {
    const precededByBlank = previousKind === Kind.Blank;
    const kind = words[cursor];
    previousKind = kind;
    const start = words[cursor + 1];
    const end = words[cursor + 2];
    const next = words[cursor + 3];
    const bodyStart = words[cursor + 4];
    const bodyEnd = words[cursor + 5];
    const argument = words[cursor + 6];
    cursor += RECORD_WORDS;
    if (start !== offset || next <= start || next > source.length || end > next
      || bodyStart < start || bodyStart > bodyEnd || bodyEnd > end) invalid();
    if (!stack.length) base = start;
    offset = next;
    const from = start - base;
    const to = end - base;
    // A component body owns its Markdown definitions. Root labels must
    // not resolve references inside a nested scope (or vice versa).
    if (hasDocumentReferences && stack.length && kind !== Kind.Tag
      && /\[[^\[\]\r\n]+\](?!\()/.test(source.slice(start, end))) return;
    if (staticTree && (kind === Kind.Tag || kind === Kind.Math)) return;
    let node: GreenNode;
    if (kind === Kind.Tag && inHeader && readHeader(source, start, end, header)) {
      // Removing inline comment tokens leaves the original soft breaks.
      const separators: GreenNode[] = [];
      let last = end;
      if (source.startsWith('<!--', start)) {
        while (words[cursor] === Kind.Tag && source.startsWith('<!--', offset)) {
          if (source[last - 1] !== '>' || words[cursor + 1] !== offset
            || !readHeader(source, offset, words[cursor + 2], header)) return;
          separators.push({ type: options.markdownBreaks ? 'break' : 'text', from: last - start, to: offset - start,
            ...(!options.markdownBreaks && { value: source.slice(last, offset) }) });
          last = words[cursor + 2];
          offset = words[cursor + 3];
          cursor += RECORD_WORDS;
        }
        if (offset < source.length && words[cursor] !== Kind.Blank && words[cursor] !== Kind.Tag
          && !(words[cursor + 6] && source[offset] === '#')) return;
      }
      const paragraph: GreenNode | undefined = separators.length
        ? { type: 'paragraph', from: 0, to: last - start, children: separators } : undefined;
      const count = paragraph ? separators.length + 1 : 0;
      syntaxNodes += count;
      if (flat) { if (paragraph) flat.push(paragraph, start); }
      else blocks.push({ width: offset - start, node: paragraph, syntaxNodes: count,
        hasLexical: false, hasSemantics: false, hasAuthorOrDeclarations: false });
      continue;
    }
    if (kind !== Kind.Blank) inHeader = false;
    switch (kind) {
      case Kind.Blank:
        if (argument) invalid();
        if (flat) continue;
        if (!stack.length) blocks.push({
          width: next - start, syntaxNodes: 0, hasLexical: false, hasSemantics: false, hasAuthorOrDeclarations: false,
        });
        continue;
      case Kind.TextBlock:
      case Kind.InlineBlock: {
        if (argument > 6) invalid();
        let children: readonly GreenNode[];
        if (kind === Kind.TextBlock) {
          children = interpolated(bodyStart, bodyEnd);
        } else {
          const text = source.slice(start, end);
          const parsed = parseInline(text, bodyStart - start, bodyEnd - start, inline)
            ?? (bodyStart === start && bodyEnd === end && text.includes('<') ? inlineComponents(text, inline) : undefined);
          if (!parsed) {
            const local = fragment(start, end, 'inline');
            if (!local) return;
            node = local;
            break;
          }
          children = from ? shiftFresh(parsed, from) : parsed;
        }
        if (!argument && !children.length) return;
        node = argument ? { type: 'heading', depth: argument, from, to, children }
          : { type: 'paragraph', from, to, children };
        break;
      }
      case Kind.Region: {
        const local = fragment(start, end, reasons[argument]);
        if (!local) return;
        node = local;
        break;
      }
      case Kind.List:
      case Kind.Quote:
      case Kind.Table: {
        const group = kind === Kind.Table
          ? readTable(source, words, cursor - RECORD_WORDS, base, inline, !!cold)
          : readGroup(source, words, cursor - RECORD_WORDS, base, inline);
        if (!group) {
          const local = fragment(start, end, kind === Kind.List ? 'list' : kind === Kind.Quote ? 'quote' : 'table');
          if (!local) return;
          node = local;
          while (cursor < words.length && words[cursor + 1] < next) cursor += RECORD_WORDS;
          break;
        }
        node = group.node;
        cursor = group.cursor;
        break;
      }
      case Kind.Math:
        if (argument || bodyStart !== start + 2 || bodyEnd + 2 > end) invalid();
        node = { type: 'math', from, to: bodyEnd + 2 - base, value: source.slice(bodyStart, bodyEnd) };
        break;
      case Kind.Definition: {
        const definition = references?.nodes.get(start);
        if (!definition || stack.length || argument) return;
        node = definition;
        break;
      }
      case Kind.IndentedCode: {
        // Container indentation is relative to the common body prefix.
        if (stack.length) return;
        if (argument || bodyStart !== start + 4 || bodyEnd !== end) invalid();
        node = { type: 'code', from, to, lang: null,
          value: source.slice(bodyStart, end).replace(/([\r\n]) {4}/g, '$1') };
        break;
      }
      case Kind.Code: {
        if (argument < start + 3 || argument > bodyStart) invalid();
        const info = source.slice(argument, bodyStart).trim();
        node = { type: 'code', from, to, lang: /^[^ \t]+/.exec(info)?.[0] ?? null,
          value: source.slice(bodyStart, bodyEnd) };
        break;
      }
      case Kind.Rule:
        if (argument) invalid();
        node = { type: 'thematicBreak', from, to };
        break;
      case Kind.Tag: {
        if (planned && flat) {
          const group = planned(cursor - RECORD_WORDS, flat.serial);
          if (!group) return;
          flat.segment(group.node, group.size);
          cursor = group.cursor;
          offset = cursor < words.length ? words[cursor + 1] : source.length;
          continue;
        }
        const line = source.slice(start, end);
        let opening: ComponentTag | undefined;
        if (argument) {
          const count = ((argument & 0x7fffffff) >>> 22) - 1, tagEnd = argument & 0xfffff;
          const closing = !!(argument & 0x100000), selfClosing = !!(argument & 0x200000);
          if (count < 0 || count > 64 || (closing && (selfClosing || count)) ||
            bodyStart !== start + (closing ? 2 : 1) || bodyEnd <= bodyStart || bodyEnd >= tagEnd ||
            tagEnd > end || source[tagEnd - 1] !== '>') invalid();
          const attrs: Record<string, string> = Object.create(null);
          let previous = bodyEnd;
          for (let i = 0; i < count; i++, cursor += RECORD_WORDS) {
            const key = words[cursor + 1], keyEnd = words[cursor + 2];
            const value = words[cursor + 4], valueEnd = words[cursor + 5];
            if (words[cursor] !== Kind.Attribute || key <= previous || keyEnd <= key || value !== keyEnd + 2 ||
              valueEnd < value || valueEnd + 1 >= tagEnd || words[cursor + 3] !== valueEnd + 1 || words[cursor + 6]) invalid();
            const name = source.slice(key, keyEnd);
            if (Object.hasOwn(attrs, name)) return;
            attrs[name] = source.slice(value, valueEnd);
            previous = valueEnd;
          }
          const name = source.slice(bodyStart, bodyEnd);
          if (argument >>> 31) {
            const closeAt = end - name.length - 3;
            if (closing || selfClosing || words[cursor] !== Kind.TextBlock || words[cursor + 1] !== tagEnd ||
              words[cursor + 2] !== closeAt || words[cursor + 3] !== closeAt || words[cursor + 4] !== tagEnd ||
              words[cursor + 5] !== closeAt || words[cursor + 6] || closeAt <= tagEnd ||
              !source.startsWith('</' + name + '>', closeAt)) invalid();
            if (hasDocumentReferences && line.includes('[')) return;
            cursor += RECORD_WORDS;
            const content = interpolated(tagEnd, closeAt);
            const schema = options.components.get(name);
            const inline = schema?.form === 'inline';
            if ((inline || schema?.form === 'container') && schema?.structure.rule !== 'raw-body') {
              if (inline && ((!precededByBlank && stack.at(-1)?.children.length !== 0)
                || (next < source.length && words[cursor] !== Kind.Blank && !(stack.length
                  && source.startsWith('</' + stack.at(-1)!.name + '>', next))))) return;
              const children = inline ? content : [{ type: 'paragraph' as const, from: tagEnd - base,
                to: closeAt - base, children: content }];
              const pair: GreenNode = { ...componentKind(options, name, schema.form), name, attrs, from, to, lexical: true,
                discardedParagraph: inline, children };
              node = inline ? { type: 'paragraph', from, to, children: [pair] } : pair;
              break;
            }
          }
          opening = { name, closing, selfClosing, attrs, end: tagEnd - start };
        } else opening = componentTag(line, true);
        const tag = opening && (opening.end === line.length || /^[ \t]*$/.test(line.slice(opening.end)))
          ? opening : undefined;
        if (!tag || (tag.name === 'br' && !tag.closing && !options.components.has(tag.name))) {
          if (hasDocumentReferences && line.includes('[')) return;
          // A line-leading host tag can end a block before the rest of the
          // line, even for an inline manifest. Only project an exact pair.
          if (opening && options.externalNames.has(opening.name)
            && options.components.get(opening.name)?.form === 'inline') return;
          let paired = singleLineComponent(line, inline, opening);
          if (!paired) {
            const children = inlineComponents(line.replace(/[ \t]+$/, ''), inline);
            if (!children?.some(child => child.lexical)) return;
            paired = { type: 'paragraph', from: 0, to: line.length, children };
          }
          if (paired.type === 'paragraph') {
            if (!precededByBlank && stack.at(-1)?.children.length !== 0) return;
            if (next < source.length && words[cursor] !== Kind.Blank && !(stack.length
              && source.startsWith('</' + stack.at(-1)!.name + '>', next))) return;
          }
          node = from ? shiftFresh([paired], from)[0] : paired;
          break;
        }
        const schema = options.components.get(tag.name);
        const macros = header.versionDeclaration?.features?.includes('macros');
        if (tag.closing) {
          const frame = stack.pop();
          if (!frame || frame.name !== tag.name) return;
          node = { ...componentKind(options, frame.name, 'container'), name: frame.name, attrs: frame.attrs, lexical: true,
            from: frame.from, to: from + tag.end, children: frame.children };
        } else if (tag.name === 'hr' && !schema && !Object.keys(tag.attrs).length) {
          node = { type: 'thematicBreak', from, to: from + tag.end, attrs: tag.attrs, lexical: true };
        } else if (schema?.form === 'leaf' || macros && tag.name === 'use') {
          node = { ...componentKind(options, tag.name, 'leaf'), name: tag.name, attrs: tag.attrs, lexical: true, componentLeaf: true,
            from, to: from + tag.end, children: [] };
        } else if (!tag.selfClosing && (schema?.form === 'container' && schema.structure.rule !== 'raw-body'
          || macros && tag.name === 'macro')) {
          if (stack.length >= 100) return;
          stack.push({ name: tag.name, attrs: tag.attrs, from, children: [] });
          continue;
        } else return;
        break;
      }
      default: invalid();
    }
    if (flat && !stack.length) {
      flat.push(node, base);
      continue;
    }
    const parent = stack.at(-1);
    if (parent) {
      parent.children.push(node);
      continue;
    }
    const facts = syntaxFacts(node);
    syntaxNodes += facts.syntaxNodes;
    lexicalSpans += Number(facts.hasLexical);
    semanticSpans += Number(facts.hasSemantics);
    authorSpans += Number(facts.hasAuthorOrDeclarations);
    blocks.push({ width: next - base, node, ...facts });
  }
  if (offset !== source.length) invalid();
  if (stack.length) return;
  if (flat && cold) {
    // One-shot compilation never edits the block sequence. Gather counts,
    // lexical IDs and semantic facts during the one required lowering pass.
    const { reserved: _reserved, ...metadata } = header;
    const projected = flat.finish();
    if (staticTree && (projected.checkpointFacts.hasLegacyFence || projected.checkpointFacts.hasDisplayMath)) return;
    return { ...metadata, ...projected, diagnostics: [], hasSemanticNodes: !staticTree,
      hasAuthorOrDeclarations: cold.hasAuthorOrDeclarations };
  }
  const tree = sequenceOf(blocks, block => block.width);
  if (header.reserved) {
    // The lexical scanner consumes one ID per dropped header token. Keep
    // metadata in the document edit path so an edit can invalidate the prefix.
    const { reserved, ...metadata } = header;
    const facts = { hasElse: false, hasLegacyFence: false, hasDisplayMath: false };
    const output = { facts, regionNodes: 0 };
    const nodes = lowerSyntax(tree, lexicalSpans > 0,
      { firstSpan: 0, firstId: reserved, from: 0, to: source.length }, false, output);
    return { ...metadata, nodes, diagnostics: [], syntaxNodes: syntaxNodes + reserved,
      regionNodes: output.regionNodes, hasAuthorOrDeclarations: authorSpans > 0, checkpointFacts: facts };
  }
  return {
    ...(hasDocumentReferences ? { hasDocumentReferences: true as const } : {}),
    tree, syntaxNodes, lexicalSpans, semanticSpans, authorSpans,
    work: { reparsedFrom: 0, reparsedTo: source.length, scannedCodeUnits: source.length,
      parsedSpans: blocks.length, reusedSpans: 0 },
  };
}
