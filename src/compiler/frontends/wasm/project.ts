import type { BlockOptions } from '../../core/syntax/block-parser';
import { componentTag, type ComponentTag } from '../../core/syntax/component-tags';
import { indexDefinitions, parseInline } from './references';
import type { SyntaxRevision } from '../../core/incremental/revision';
import { sequenceOf } from '../../core/syntax/sequence';
import { coldLowering, type ColdSyntaxFacts } from './lower';
import { lowerSyntax, syntaxFacts, type GreenBlock, type GreenNode, type LoweringFragment } from '../../core/syntax/syntax';
import type { LocalNode } from '../../../local/types';
import type { ParsedLocal } from '../../core/syntax/document-parser';
import { componentKind, inlineComponents, readHeader, shiftFresh, singleLineComponent, type Prologue } from './tags';
import { plannedNodes } from './planned';
import { RECORD_WORDS } from './wasm';
import { LOCAL_HTML_NAMES } from '../../../contracts/html-names';
import { HTML_RAW_TEXT_ELEMENTS, HTML_VOID_ELEMENTS, htmlTagEnd } from '../../../local/html/html-policy';
import { HTML_TABLE_NAMES } from '../../../local/html/html-table-names';
import { mathTokenEnd, scanInterpolationEnd } from '../../../local/parsing/lexical';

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
  rejectedAt?: number;
  maxParseWork: number;
  retainedBlocks: number;
}

// Region-local IDs cannot escape into a document. Rebase positions into
// the containing checkpoint and let lowerSyntax allocate IDs in source order.
function regionNode({ id: _id, range, children, ...fields }: LocalNode, offset: number): GreenNode {
  return { ...fields, from: range.start + offset, to: range.end + offset,
    ...(children && { children: children.map(child => regionNode(child, offset)) }) };
}

// These indices match the Rust RegionReason discriminants.
const reasons = ['', 'list', 'quote', 'table', 'indent', 'context', 'fence'] as const;

// This only certifies boundaries; parseDocumentSyntax owns meaning and HTML
// policy. Do not guess at raw bodies, Markdown fences or ambiguous closes.
const fastNative = /^<(?:br|hr|span|u|mark|sub|sup)(?=[ \t/>])/;
const nativeTag = /<(\/?)([A-Za-z][A-Za-z0-9]*)(?=[ \t\r\n/>])/y;
const opaqueStart = /[`\\$]|\{\{/g;
function exposedTag(source: string, start: number, to: number, limit: number): boolean {
  const text = source.slice(start, to);
  if (/(?:^|\n)(?:[ \t]*~{3}| {4}|[ \t]*>)/.test(text)) return false;
  opaqueStart.lastIndex = 0;
  let token: RegExpExecArray | null;
  while ((token = opaqueStart.exec(text))) {
    const at = start + token.index;
    const unit = token[0];
    if (unit === '`') return false;
    const end = unit === '{{' ? scanInterpolationEnd(source, at, limit)
      : mathTokenEnd(source, at, limit) ?? (unit === '\\' ? at + 2 : at + 1);
    if (end < 0 || end > to) return false;
    opaqueStart.lastIndex = end - start;
  }
  return true;
}
function nativeBoundary(source: string, start: number, end: number, inline: boolean, options: BlockOptions): number | undefined {
  const stack: string[] = [];
  let at = inline ? source.indexOf('<', start) : start;
  while (at >= start && at < end) {
    nativeTag.lastIndex = at;
    const tag = nativeTag.exec(source);
    if (!tag) return;
    const name = tag[2].toLowerCase();
    const parent = stack.at(-1);
    if ((parent === 'pre' || parent === 'code') &&
      (tag[1] ? parent !== name : parent !== 'pre' || name !== 'code')) return;
    const html = LOCAL_HTML_NAMES.has(name) || HTML_TABLE_NAMES.has(name);
    const component = options.components.get(tag[2]);
    const root = !inline && !stack.length;
    if (HTML_RAW_TEXT_ELEMENTS.has(name) && name !== 'pre' && name !== 'code') return;
    if (!html && (root || !component || options.externalNames.has(tag[2])
      || component.structure.rule === 'raw-body')) return;
    const stop = htmlTagEnd(source, nativeTag.lastIndex, end);
    if (stop < 0) return;
    const attrs = source.slice(nativeTag.lastIndex, stop - 1);
    // `table` may be the interactive Markdown component. Let its existing
    // retained table-row path win unless the body starts with native markup.
    if (root && name === 'table' && component
      && !/^[ \t\r\n]*<(?:caption|colgroup|col|thead|tbody|tfoot|tr)(?=[ \t\r\n/>])/i
        .test(source.slice(stop, end))) return;
    if (tag[1]) {
      if (attrs.trim() || stack.pop() !== name) return;
    } else if (html ? !HTML_VOID_ELEMENTS.has(name) : component!.form !== 'leaf') {
      if (attrs.trimEnd().endsWith('/')) return;
      stack.push(name);
      if (stack.length > 32) return;
    }
    if (!inline && !stack.length) return stop;
    const next = source.indexOf('<', stop);
    // A tag-shaped delimiter in an opaque body must not close the island.
    if (!exposedTag(source, stop, next < 0 || next > end ? end : next, end)) return;
    at = next;
  }
  return inline && !stack.length ? end : undefined;
}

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
  let fragments: Map<GreenBlock, LoweringFragment> | undefined;
  let fragmentWork = 0;
  let lastFragment: { start: number; end: number; result: ParsedLocal } | undefined;
  function parseFragment(text: string, start: number, end: number): ParsedLocal | undefined {
    if (!hybrid || fragmentWork + source.length > hybrid.maxParseWork) return;
    // A region whose root count needs the general splice still uses the
    // exact parse we already read for the one-root checkpoint path.
    if (lastFragment?.start === start && lastFragment.end === end) return lastFragment.result;
    const result = hybrid.parse(text);
    fragmentWork += result.work?.parseWork ?? text.length;
    if (fragmentWork + source.length > hybrid.maxParseWork) return;
    lastFragment = { start, end, result };
    return result;
  }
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
    const parsed = parseFragment(text, start, end);
    if (!parsed || parsed.diagnostics.length || parsed.nodes.length !== 1 || parsed.nodes[0].type === 'code' || parsed.hasAuthorOrDeclarations
      || parsed.versionDeclaration || parsed.themeRange || parsed.checkpointFacts?.hasLegacyFence) return;
    hybrid.regions.push({ start, end, reason });
    return regionNode(parsed.nodes[0], start - base);
  }

  // Preserve the authoritative syntax subtree's allocation phases, not its
  // local IDs. Ordinary one-root Markdown regions keep editable checkpoints.
  function island(start: number, end: number, next: number, reason: string): boolean {
    if (!hybrid || stack.length || flat || staticTree || end - start > 65_536 || end <= start) return false;
    const text = source.slice(start, end);
    if (reason !== 'fence' && (text.includes('[^') || text.includes(']:')
      || hasDocumentReferences && text.includes('['))) return false;
    const parsed = parseFragment(text, start, end);
    if (!parsed || parsed.diagnostics.length || parsed.recoveries?.length || !parsed.nodes.length
      || parsed.versionDeclaration || parsed.themeRange || parsed.hasAuthorOrDeclarations
      || parsed.checkpointFacts?.hasLegacyFence || parsed.checkpointFacts?.hasElse
      || parsed.syntaxNodes === undefined || parsed.regionNodes === undefined || !parsed.checkpointFacts) return false;
    if (reason === 'fence' && (parsed.nodes.length !== 1 || parsed.nodes[0].type !== 'code')) return false;
    if (reason === 'html') {
      const pending = [...parsed.nodes];
      while (pending.length) {
        const n = pending.pop()!;
        if (n.fallback || n.synthetic || n.macroUseRange || n.type === 'hostComponent') return false;
        if (n.children) pending.push(...n.children);
      }
    }
    const block: GreenBlock = { width: next - start, syntaxNodes: parsed.syntaxNodes,
      hasLexical: parsed.regionNodes > 0, hasSemantics: true, hasAuthorOrDeclarations: false };
    (fragments ??= new Map()).set(block, { nodes: parsed.nodes, syntaxNodes: parsed.syntaxNodes,
      regionNodes: parsed.regionNodes, facts: parsed.checkpointFacts });
    syntaxNodes += parsed.syntaxNodes;
    blocks.push(block);
    hybrid.regions.push({ start, end, reason });
    return true;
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
    if (hybrid) hybrid.rejectedAt = start;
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
    const regionsBefore = hybrid?.regions.length;
    if (hybrid && !stack.length && (start === 0 || precededByBlank)
      && kind === Kind.Tag && /^<[A-Za-z]/.test(source.slice(start, start + 2))) {
      const line = source.slice(start, end);
      const existing = fastNative.test(line) && (
        /^<hr[ \t]*\/?>[ \t]*$/.test(line)
        || !!inlineComponents(line.replace(/[ \t]+$/, ''), inline)?.some(child => child.lexical)
      );
      const stop = existing ? undefined : nativeBoundary(source, start, Math.min(source.length, start + 65_536), false, options);
      if (stop !== undefined) {
        // Only a whole physical line with a proven following block break
        // can be spliced. A Tag record may also own inline token records.
        const lf = source.indexOf('\n', stop);
        const after = lf < 0 ? source.length : lf + 1;
        const last = lf < 0 ? after : source.charCodeAt(lf - 1) === 13 ? lf - 1 : lf;
        if (last >= stop && /^[ \t]*$/.test(source.slice(stop, last))) {
          let resume = cursor;
          while (resume < words.length && words[resume + 1] < after) resume += RECORD_WORDS;
          if ((after === source.length || words[resume + 1] === after && words[resume] === Kind.Blank)
            && island(start, last, after, 'html')) {
            cursor = resume;
            offset = after;
            continue;
          }
        }
      }
    }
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
            if ((start === 0 || precededByBlank) && (next === source.length || words[cursor] === Kind.Blank)
              && text.includes('<') && nativeBoundary(source, start, end, true, options) === end
              && island(start, end, next, 'html')) continue;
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
        const reason = reasons[argument];
        if (!reason) invalid();
        if (reason === 'fence' && island(start, next, next, reason)) continue;
        const local = fragment(start, end, reason);
        if (!local) {
          if (reason === 'context' && island(start, end, next, reason)) continue;
          return;
        }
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
    if (hybrid && hybrid.regions.length === regionsBefore) hybrid.retainedBlocks++;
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
  if (header.reserved || fragments) {
    // The lexical scanner consumes one ID per dropped header token. Keep
    // metadata in the document edit path so an edit can invalidate the prefix.
    const { reserved, ...metadata } = header;
    const facts = { hasElse: false, hasLegacyFence: false, hasDisplayMath: false };
    const output = { facts, regionNodes: 0 };
    const nodes = lowerSyntax(tree, lexicalSpans > 0,
      { firstSpan: 0, firstId: reserved, from: 0, to: source.length }, false, output, fragments);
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
