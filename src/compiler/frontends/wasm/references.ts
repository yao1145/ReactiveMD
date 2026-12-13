import type { BlockOptions } from '../../core/syntax/block-parser';
import { parseInline as commonInline } from '../../core/syntax/inline-parser';
import type { GreenNode } from '../../core/syntax/syntax';
import { RECORD_WORDS } from './wasm';

export type InlineOptions = BlockOptions & { isolated?: boolean; labels?: ReadonlySet<string> };

// Index complete physical lines only. A candidate inside a fence, a list,
// or a continued paragraph cannot be used as a document-wide definition.
const definition = /^\[([a-z0-9-]{1,64})\]:[ \t]+([a-z0-9./:?=#%_~+-]+)(?:[ \t]+"([^"\\&<>\r\n{}$\x60\0]+)")?$/i;

/** A value-only edit cannot change reference recognition or precedence. */
export function editDefinition(before: string, after: string) {
  const previous = definition.exec(before);
  const current = definition.exec(after);
  if (!previous || !current || previous[1].toLowerCase() !== current[1].toLowerCase()) return;
  return { url: current[2], title: current[3] ?? null };
}

export function indexDefinitions(source: string, words: Uint32Array, kind: number) {
  const nodes = new Map<number, GreenNode>();
  const labels = new Set<string>();
  let at = 0;
  for (const match of source.matchAll(/^[ \t>]*\[[^\r\n]+\]:[^\r\n]*/gm)) {
    while (at < words.length && words[at + 1] < match.index) at += RECORD_WORDS;
    if (words[at] !== kind || words[at + 1] !== match.index || words[at + 2] !== match.index + match[0].length
      || nodes.size >= 128) return;
    const parsed = definition.exec(match[0]);
    if (!parsed) return;
    labels.add(parsed[1].toLowerCase());
    nodes.set(match.index, { type: 'definition', from: 0, to: match[0].length,
      url: parsed[2], title: parsed[3] ?? null });
  }
  return { nodes, labels };
}

// Keep destination escaping, nested labels and delimiter runs spanning a
// reference with the full grammar. Never resolve text inside code or math.
function links(text: string, start: number, end: number, options: InlineOptions) {
  const value = text.slice(start, end);
  const nodes: GreenNode[] = [];
  const token = /[^\x00-\x7f]/.test(value)
    ? /(!?)\[([\p{L}\p{N} .,、《》/-]{1,999})\](?:\[([a-z0-9-]{0,64})\]|\(([a-z0-9./:?=#%_~+-]+)(?:[ \t]+"([^"\\&<>\r\n{}$\x60\0]+)")?\))?/giu
    : /(!?)\[([a-z0-9 .,、《》/-]{1,999})\](?:\[([a-z0-9-]{0,64})\]|\(([a-z0-9./:?=#%_~+-]+)(?:[ \t]+"([^"\\&<>\r\n{}$\x60\0]+)")?\))?/giu;
  let pos = 0;
  function prose(to: number) {
    const part = value.slice(pos, to);
    if (/[*_~\x60$\\[\]\r\n<>&\0@{}]|www\.|:\/\//i.test(part)) return false;
    if (part) nodes.push({ type: 'text', from: start + pos, to: start + to, value: part });
    return true;
  }
  for (const item of value.matchAll(token)) {
    if (!prose(item.index)) return;
    const [all, image, label, identifier, url, title] = item;
    const from = start + item.index;
    const to = from + all.length;
    const reference = url === undefined;
    if (label !== label.trim() || /www\./i.test(label) || text[to] === '(' && reference
      || reference && !options.labels?.has((identifier || label).toLowerCase())) return;
    const target = reference ? {} : { url, title: title ?? null };
    if (image) {
      nodes.push({ type: reference ? 'imageReference' : 'image', from, to, alt: label, ...target });
    } else {
      nodes.push({ type: reference ? 'linkReference' : 'link', from, to, ...target,
        children: [{ type: 'text', from: from + 1, to: from + 1 + label.length, value: label }] });
    }
    pos = to - start;
  }
  if (pos && prose(value.length)) return nodes;
}

// A space-bounded run of word-only strong spans cannot interact with
// adjacent delimiters or autolinks. Any other syntax is parsed normally.
function simpleProse(text: string, start: number, end: number): GreenNode[] | undefined {
  const value = text.slice(start, end);
  if (/[_~\x60{$\\[\]\r\n<&\0@]|www\.|:\/\//i.test(value)) return;
  if (!value.includes('*')) return value ? [{ type: 'text', from: start, to: end, value }] : [];
  const nodes: GreenNode[] = [];
  let at = 0;
  while (at < value.length) {
    const from = value.indexOf('*', at);
    if (from < 0) {
      nodes.push({ type: 'text', from: at + start, to: end, value: value.slice(at) });
      break;
    }
    if (value[from + 1] !== '*' || (from && value[from - 1] !== ' ')) return;
    const close = value.indexOf('*', from + 2);
    if (close < 0 || value[close + 1] !== '*' || (close + 2 < value.length && value[close + 2] !== ' ')) return;
    const word = value.slice(from + 2, close);
    if (!/^[a-zA-Z0-9\u3400-\u9fff]+$/.test(word)) return;
    if (from > at) nodes.push({ type: 'text', from: start + at, to: start + from, value: value.slice(at, from) });
    nodes.push({ type: 'strong', from: start + from, to: start + close + 2,
      children: [{ type: 'text', from: start + from + 2, to: start + close, value: word }] });
    at = close + 2;
  }
  return nodes;
}

export function parseInline(text: string, start: number, end: number, options: InlineOptions) {
  const simple = simpleProse(text, start, end);
  if (simple) return simple;
  if (options.labels?.size && /\[[^\[\]\r\n]+\](?!\()/.test(text.slice(start, end))) {
    return links(text, start, end, options);
  }
  const parsed = commonInline(text, start, end, options);
  return parsed ?? (text.includes('[') ? links(text, start, end, options) : undefined);
}
