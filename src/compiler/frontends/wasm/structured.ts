import type { BlockOptions } from '../../core/syntax/block-parser';
import { parseInline } from './references';
import { sequenceOf } from '../../core/syntax/sequence';
import { shiftNodes, syntaxFacts, type GreenBlock, type GreenNode } from '../../core/syntax/syntax';
import { RECORD_WORDS } from './wasm';

export const enum Kind {
  Blank, TextBlock, InlineBlock, Code, Tag, Rule, Interpolation, List, Quote, Item, Table, Cell, Math, Definition, IndentedCode, Attribute, Region,
}

export function invalid(): never {
  throw new Error('Invalid compiler V3 syntax arena');
}

function unescapePipes(node: GreenNode): GreenNode {
  if (node.children) return { ...node, children: node.children.map(unescapePipes) };
  if (node.type === 'inlineCode' || node.type === 'interpolation') {
    return { ...node, value: node.value!.replace(/\\\|/g, '|') };
  }
  return node;
}

export function readTable(source: string, words: Uint32Array, owner: number, base: number, options: BlockOptions, flat = false) {
  const start = words[owner + 1];
  const end = words[owner + 2];
  const next = words[owner + 3];
  const separator = words[owner + 4];
  const body = words[owner + 5];
  const columns = words[owner + 6];
  if (!columns || separator <= start || body <= separator || columns > words.length / RECORD_WORDS) invalid();
  const alignment = [null, 'left', 'right', 'center'] as const;
  const align: (typeof alignment[number])[] = [];
  const rows: GreenBlock[] = [];
  const flatRows: GreenNode[] = [];
  let syntaxNodes = 0;
  let lexicalRows = 0;
  let cursor = owner + RECORD_WORDS;
  let header: GreenNode | undefined;
  let row = start;
  while (row < end) {
    const origin = row === start || flat ? base : row;
    const children: GreenNode[] = [];
    let left = row;
    for (let column = 0; column < columns; column++, cursor += RECORD_WORDS) {
      const right = words[cursor + 2];
      const from = words[cursor + 4];
      const to = words[cursor + 5];
      const arg = words[cursor + 6];
      if (words[cursor] !== Kind.Cell || words[cursor + 1] !== left || right <= left || right > end
        || from <= left || to < from || to > right || words[cursor + 3] !== right + Number(column < columns - 1)) invalid();
      if (row === separator) {
        if (arg > 3) invalid();
        align.push(alignment[arg]);
      } else {
        let content: readonly GreenNode[];
        if (arg === 6) {
          if (to - from < 4 || !source.startsWith('{{', from) || !source.startsWith('}}', to - 2)) invalid();
          content = [{ type: 'interpolation', from: from - origin, to: to - origin,
            value: source.slice(from + 2, to - 2).trim() }];
        } else if (arg === 4 || arg === 5) {
          const code = arg === 5;
          if (code && to - from < 3) invalid();
          content = to === from ? [] : [{ type: code ? 'inlineCode' : 'text', from: from - origin, to: to - origin,
            value: code ? source.slice(from + 1, to - 1) : source.slice(from, to) }];
        } else {
          if (arg) invalid();
          const value = source.slice(from, to);
          const parsed = parseInline(value, 0, value.length, options);
          if (!parsed) return;
          content = shiftNodes(value.includes('\\|') ? parsed.map(unescapePipes) : parsed, from - origin);
        }
        children.push({ type: 'tableCell', from: left - origin, to: right - origin, children: content });
      }
      left = right;
    }
    const after = left === end ? next : left + (source.startsWith('\r\n', left) ? 2 : 1);
    if (row === separator) {
      if (left !== end && after !== body) invalid();
    } else {
      const node: GreenNode = { type: 'tableRow', from: row - origin, to: left - origin, children };
      if (row === start) {
        if (after !== separator) invalid();
        header = node;
      } else if (flat) {
        flatRows.push(node);
      } else {
        const facts = syntaxFacts(node);
        rows.push({ width: after - row, node, ...facts });
        syntaxNodes += facts.syntaxNodes;
        lexicalRows += Number(facts.hasLexical);
      }
    }
    row = after;
  }
  if (!header || row !== next || align.length !== columns) invalid();
  if (flat) {
    const node: GreenNode = { type: 'table', from: start - base, to: end - base, align, children: [header, ...flatRows] };
    return { node, cursor };
  }
  const node: GreenNode = { type: 'table', from: start - base, to: end - base, align, children: [header],
    tableBody: { from: (rows.length ? body : next) - base, columns,
      rows: sequenceOf(rows, item => item.width), syntaxNodes, lexicalRows } };
  return { node, cursor };
}

// Keep the physical newline, but remove each quote prefix before parsing
// emphasis, links and code spans that can extend over multiple lines.
function quoteBody(source: string, words: Uint32Array, owner: number, base: number, options: BlockOptions) {
  const count = words[owner + 6];
  const segments: { offset: number; delta: number }[] = [];
  let value = '';
  for (let i = 1; i <= count; i++) {
    const part = owner + i * RECORD_WORDS;
    const start = words[part + 4];
    segments.push({ offset: value.length, delta: start - base - value.length });
    value += source.slice(start, words[part + (i === count ? 5 : 3)]);
  }
  const children = parseInline(value, 0, value.length, options);
  if (!children) return;
  function offset(at: number) {
    let low = 0;
    let high = segments.length;
    while (low + 1 < high) {
      const mid = (low + high) >>> 1;
      if (segments[mid].offset <= at) low = mid;
      else high = mid;
    }
    return segments[low].delta;
  }
  function remap(node: GreenNode): GreenNode {
    return { ...node, from: node.from + offset(node.from), to: node.to + offset(node.to - 1),
      ...(node.children && { children: node.children.map(remap) }) };
  }
  return children.map(remap);
}

export function readGroup(
  source: string, words: Uint32Array, owner: number, base: number, options: BlockOptions, depth = 0,
): { node: GreenNode; cursor: number } | undefined {
  if (depth > 32 || depth * 2 + 3 > options.maxMarkdownDepth) return;
  const quote = words[owner] === Kind.Quote;
  const start = words[owner + 1];
  const end = words[owner + 2];
  const count = words[owner + 6];
  if (count === 0 || count > words.length / RECORD_WORDS) invalid();
  let cursor = owner + RECORD_WORDS;
  let offset = start;
  const items: GreenNode[] = [];
  const marker = words[owner + 4];
  const indent = marker - start;
  const limit = cursor + count * RECORD_WORDS;
  if (limit > words.length || marker > end) invalid();
  while (cursor < limit) {
    const lineEnd = words[cursor + 2];
    let next = words[cursor + 3];
    const from = words[cursor + 4];
    const to = words[cursor + 5];
    const task = words[cursor + 6];
    if (words[cursor] !== Kind.Item || words[cursor + 1] !== offset + indent || lineEnd > end || next < lineEnd
      || from <= offset || to <= from || to > lineEnd || (quote ? task < 1 || task > 32 || task !== words[owner + RECORD_WORDS + 6] : task > 2)) invalid();
    cursor += RECORD_WORDS;
    if (!quote) {
      const value = source.slice(from, to);
      const parsed = parseInline(value, 0, value.length, options);
      if (!parsed) return;
      const children: GreenNode[] = [
        { type: 'paragraph', from: from - base, to: lineEnd - base, children: shiftNodes(parsed, from - base) },
      ];
      if (cursor < limit && words[cursor] === Kind.List) {
        if (words[cursor + 1] !== next || words[cursor + 2] > end) invalid();
        const child = readGroup(source, words, cursor, base, options, depth + 1);
        if (!child) return;
        next = words[cursor + 3];
        children.push(child.node);
        cursor = child.cursor;
      }
      items.push({ type: 'listItem', from: offset + indent - base, to: children.at(-1)!.to,
        checked: task ? task === 2 : null, children });
    }
    offset = next;
  }
  if (cursor !== limit || offset !== words[owner + 3]) invalid();
  const from = marker - base;
  const to = end - base;
  let node: GreenNode;
  if (quote) {
    const children = quoteBody(source, words, owner, base, options);
    if (!children) return;
    const depth = words[owner + RECORD_WORDS + 6];
    const prefixes: number[] = [];
    let at = start;
    for (let i = 0; i < depth; i++) {
      if (source[at] !== '>') invalid();
      prefixes.push(at++ - base);
      if (source[at] === ' ' || source[at] === '\t') at++;
    }
    if (at !== words[owner + RECORD_WORDS + 4]) invalid();
    node = { type: 'paragraph', from: at - base, to, children };
    for (let i = depth - 1; i >= 0; i--) {
      node = { type: 'blockquote', from: prefixes[i], to, children: [node] };
    }
  } else {
    const number = Number.parseInt(source.slice(marker, marker + 10), 10);
    const ordered = Number.isFinite(number);
    node = { type: 'list', from, to, ordered, start: ordered ? number : null, children: items };
  }
  return { node, cursor };
}
