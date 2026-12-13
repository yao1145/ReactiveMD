import type { NormalizedComponent } from '../../../contracts/component-kernel';
import { MAX_LOCAL_STRING_LENGTH } from '../../../contracts/limits';
import type { GreenBlock, GreenNode } from './syntax';
import { shiftNodes, syntaxFacts } from './syntax';
import { checkpointReference, type CheckpointReferences } from './checkpoint-references';
import { componentTag, type ComponentTag } from './component-tags';
import { parseInline } from './inline-parser';
import { LineCursor, type PhysicalLine } from './lines';
import { sequenceOf } from './sequence';
import type { SourceText } from './source-text';

const BLANK = /^[ \t]*$/;
const HEADING = /^(#{1,6})(?:[ \t]+|$)/;
const SETEXT = /^(=+|-+)[ \t]*$/;
const RULE = /^(?:\*(?:[ \t]*\*){2,}|-(?:[ \t]*-){2,}|_(?:[ \t]*_){2,})[ \t]*$/;
const ITEM = /^([-+*]|[0-9]{1,9}[.)])([ \t]+|$)/;
const FENCE = /^(`{3,}(?!`)(?=[^`]*$)|~{3,})(.*)$/;
const QUOTE = /^>[ \t]?/;
const MAX_MATH_SOURCE = Math.min(50_000, MAX_LOCAL_STRING_LENGTH);

export interface BlockOptions {
  readonly markdownBreaks: boolean;
  readonly gfm: boolean;
  readonly maxMarkdownDepth: number;
  readonly components: ReadonlyMap<string, NormalizedComponent>;
  readonly externalNames: ReadonlySet<string>;
}

/** A checkpoint cannot resolve this construct independently of its document. */
export class DocumentContextRequired extends Error {
  constructor(readonly offset: number, readonly reason: string) {
    super(reason);
  }
}

interface ContainerFrame {
  readonly name: string;
  readonly type: 'component' | 'hostComponent' | 'div';
  readonly from: number;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: GreenNode[];
}

/** The same block state machine runs from document start or a top-level checkpoint. */
export class BlockParser {
  private readonly lines: LineCursor;
  position: number;

  constructor(private readonly source: SourceText, from: number, private readonly options: BlockOptions,
    private readonly references?: CheckpointReferences,
  ) {
    this.lines = new LineCursor(source, from);
    this.position = from;
  }

  get inspectedTo(): number { return this.lines.inspectedTo; }

  read(): GreenBlock | undefined {
    const first = this.lines.peek();
    if (!first) return;
    const base = first.from;
    if (BLANK.test(first.text)) {
      this.skipBlankLines();
      return {
        width: this.position - base, syntaxNodes: 0, hasLexical: false, hasSemantics: false, hasAuthorOrDeclarations: false,
      };
    }

    const definition = this.references?.definitions.get(base);
    if (definition) {
      const after = this.lines.peek(1);
      if (definition.to !== first.text.length || after && !BLANK.test(after.text)) {
        throw new DocumentContextRequired(base, 'Multiline reference definition');
      }
      this.take();
      this.references!.seen++;
      return { width: this.position - base, ...syntaxFacts(definition), node: definition };
    }

    const frames: ContainerFrame[] = [];
    for (let line = this.lines.peek(); line; line = this.lines.peek()) {
      if (BLANK.test(line.text)) {
        this.skipBlankLines();
        continue;
      }
      let node: GreenNode;
      if (line.text[0] === '<') {
        const tag = componentTag(line.text, true);
        if (!tag) throw new DocumentContextRequired(line.from, 'HTML, inline or multiline tag syntax');
        const open = frames.at(-1);
        if (tag.closing) {
          if (!open || open.name !== tag.name || !BLANK.test(line.text.slice(tag.end))) {
            throw new DocumentContextRequired(line.from, 'Mismatched container close');
          }
          frames.pop();
          this.take();
          node = {
            type: open.type, from: open.from, to: line.from + tag.end - base,
            attrs: open.attrs, children: open.children, lexical: true,
            ...(open.type === 'div' ? {} : { name: tag.name }),
            ...(open.type === 'hostComponent' ? { hostForm: 'container' } : {}),
          };
        } else {
          const schema = this.options.components.get(tag.name);
          const host = this.options.externalNames.has(tag.name);
          const trailing = line.text.slice(tag.end);
          const nativeDiv = tag.name === 'div' && !schema && Object.keys(tag.attrs).length === 0;
          const paired = !tag.selfClosing && (nativeDiv || schema?.form === 'container' && schema.structure.rule !== 'raw-body');
          if (paired && !BLANK.test(trailing)) {
            node = this.inlineContainer(line, tag, base, nativeDiv, host);
          } else if (schema?.form === 'inline' && !host && !tag.selfClosing) {
            node = this.standaloneInline(line, tag, base, open?.name);
          } else if (schema?.form === 'leaf' && BLANK.test(trailing)) {
            this.take();
            node = {
              type: host ? 'hostComponent' : 'component',
              from: line.from - base, to: line.from + tag.end - base,
              name: tag.name, attrs: tag.attrs, children: [], lexical: true, componentLeaf: true,
              ...(host ? { hostForm: 'leaf' } : {}),
            };
          } else if (paired) {
            if (frames.length >= 100) throw new DocumentContextRequired(line.from, 'Container nesting budget');
            frames.push({
              name: tag.name,
              type: nativeDiv ? 'div' : host ? 'hostComponent' : 'component',
              from: line.from - base, attrs: tag.attrs, children: [],
            });
            this.take();
            continue;
          } else if (tag.name === 'hr' && !schema && BLANK.test(trailing) && Object.keys(tag.attrs).length === 0) {
            this.take();
            node = { type: 'thematicBreak', from: line.from - base, to: line.from + tag.end - base, attrs: tag.attrs, lexical: true };
          } else {
            throw new DocumentContextRequired(line.from, 'Component or native HTML form');
          }
        }
      } else {
        node = this.markdown(line, base, frames.length === 0);
      }
      const parent = frames.at(-1);
      if (parent) parent.children.push(node);
      else return { width: this.position - base, ...syntaxFacts(node), node };
    }
    throw new DocumentContextRequired(base, 'Unclosed container');
  }

  private inlineContainer(line: PhysicalLine, tag: ComponentTag, base: number, nativeDiv: boolean, host: boolean): GreenNode {
    const closeAt = line.text.lastIndexOf('</');
    const close = closeAt >= tag.end ? componentTag(line.text.slice(closeAt)) : undefined;
    if (!close?.closing || close.name !== tag.name) throw new DocumentContextRequired(line.from, 'Inline container close');
    const text = line.text.slice(tag.end, closeAt);
    const paragraphs: GreenNode[] = [];
    if (!BLANK.test(text)) {
      if (/^[ \t]/.test(text) || startsBlock(text)) throw new DocumentContextRequired(line.from + tag.end, 'Inline container body');
      paragraphs.push({
        type: 'paragraph', from: line.from + tag.end - base, to: line.from + closeAt - base,
        children: this.inlines(line.text, tag.end, trimEnd(line.text, tag.end, closeAt), line.from, base),
      });
    }
    this.take();
    return {
      type: nativeDiv ? 'div' : host ? 'hostComponent' : 'component',
      from: line.from - base, to: line.from + closeAt + close.end - base,
      attrs: tag.attrs, children: paragraphs, lexical: true,
      ...(nativeDiv ? {} : { name: tag.name }),
      ...(host ? { hostForm: 'container' } : {}),
    };
  }

  private standaloneInline(line: PhysicalLine, tag: ComponentTag, base: number, parent?: string): GreenNode {
    const next = this.lines.peek(1);
    if (next && !BLANK.test(next.text)) {
      const close = parent && componentTag(next.text);
      if (!close || !close.closing || close.name !== parent) {
        throw new DocumentContextRequired(line.from, 'Inline component in a multiline paragraph');
      }
    }
    const closeAt = line.text.lastIndexOf('</');
    const close = closeAt >= tag.end ? componentTag(line.text.slice(closeAt)) : undefined;
    if (!close?.closing || close.name !== tag.name) throw new DocumentContextRequired(line.from, 'Inline container close');
    const body = line.text.slice(tag.end, closeAt);
    if (/^[ \t]/.test(body) || startsBlock(body)) throw new DocumentContextRequired(line.from + tag.end, 'Inline container body');
    const children = this.inlines(line.text, tag.end, trimEnd(line.text, tag.end, closeAt), line.from, base);
    const from = line.from - base;
    this.take();
    return {
      type: 'paragraph', from, to: line.end - base,
      children: [{
        type: 'component', from, to: from + closeAt + close.end,
        name: tag.name, attrs: tag.attrs, children, lexical: true, discardedParagraph: children.length > 0,
      }],
    };
  }

  private take(): PhysicalLine {
    const line = this.lines.take()!;
    this.position = line.next;
    return line;
  }

  private skipBlankLines(): void {
    for (let line = this.lines.peek(); line && BLANK.test(line.text); line = this.lines.peek()) this.take();
  }

  private inlines(text: string, start: number, end: number, from: number, base: number): readonly GreenNode[] {
    return inlineRange(text, start, end, from, base, this.options);
  }

  private isInlineComponent(text: string): boolean {
    if (text[0] !== '<') return false;
    const tag = componentTag(text, true);
    return tag !== undefined && !tag.closing && this.options.components.get(tag.name)?.form === 'inline';
  }

  private markdown(line: PhysicalLine, base: number, atRoot: boolean): GreenNode {
    const from = line.from - base;
    const to = line.end - base;
    const heading = HEADING.exec(line.text);
    if (heading) {
      this.take();
      const content = line.text.slice(heading[0].length);
      const trimmed = content.replace(/(?:^|[ \t]+)#+[ \t]*$|[ \t]+$/g, '');
      return { type: 'heading', from, to, depth: heading[1].length,
        children: this.inlines(line.text, heading[0].length, heading[0].length + trimmed.length, line.from, base) };
    }
    if (RULE.test(line.text)) {
      this.take();
      return { type: 'thematicBreak', from, to };
    }
    const fence = FENCE.exec(line.text);
    if (fence) return this.fencedCode(base, fence);
    if (line.text.startsWith('$$')) return this.displayMath(base);
    if (ITEM.test(line.text)) return this.list(base);
    if (QUOTE.test(line.text)) return this.quote(base);
    if (this.options.gfm && line.text.includes('|')) {
      const next = this.lines.peek(1);
      if (next?.text.includes('|') && /^[ \t|:-]+$/.test(next.text)) {
        return this.table(line, base);
      }
    }
    return this.paragraph(base, atRoot);
  }

  private paragraph(base: number, atRoot: boolean): GreenNode {
    const first = this.lines.peek()!;
    let last = first;
    let depth = 0;
    let textEnd = first.end;
    this.requireUnindented(first);
    this.take();
    for (let line = this.lines.peek(); line && !BLANK.test(line.text); line = this.lines.peek()) {
      const underline = SETEXT.exec(line.text);
      if (underline) {
        depth = underline[1][0] === '=' ? 1 : 2;
        last = this.take();
        break;
      }
      if (startsBlock(line.text)) {
        if (this.isInlineComponent(line.text)) {
          throw new DocumentContextRequired(line.from, 'Inline component in a multiline paragraph');
        }
        const item = ITEM.exec(line.text);
        if (!RULE.test(line.text) && item && (item[2] === '' || item[1].length > 1 && Number.parseInt(item[1], 10) !== 1)) {
          throw new DocumentContextRequired(line.from, 'List interruption of a paragraph');
        }
        break;
      }
      if (this.options.gfm && line.text.includes('|') && this.lines.peek(1)?.text.includes('|')) {
        throw new DocumentContextRequired(line.from, 'Table interruption of a paragraph');
      }
      this.requireUnindented(line);
      last = this.take();
      textEnd = last.end;
    }

    const text = textEnd === first.end ? first.text : this.source.slice(first.from, textEnd);
    const end = trimEnd(text);
    const reference = atRoot && !depth && last === first && end === text.length && this.references
      && checkpointReference(text, this.references.labels);
    const children = reference || this.inlines(text, 0, end, first.from, base);
    if (!children.length) throw new DocumentContextRequired(first.from, 'Empty Markdown paragraph');
    return { type: depth ? 'heading' : 'paragraph', from: first.from - base, to: last.end - base,
      ...(depth ? { depth } : {}), children };
  }

  private requireUnindented(line: PhysicalLine): void {
    if (/^[ \t\uFEFF]/.test(line.text)) throw new DocumentContextRequired(line.from, 'Indented Markdown or a leading BOM');
  }

  private fencedCode(base: number, fence: RegExpExecArray): GreenNode {
    const open = this.take();
    const [delimiter, info] = [fence[1], fence[2]];
    const lang = /^[^ \t]+/.exec(info.trim())?.[0] ?? null;
    if (lang && /[\\&]/.test(lang)) throw new DocumentContextRequired(open.from, 'Escaped code fence info');
    let bodyEnd = open.next;
    for (let line = this.lines.peek(); line; line = this.lines.peek()) {
      const close = /^ {0,3}(`+|~+)[ \t]*$/.exec(line.text)?.[1];
      this.take();
      if (close && close[0] === delimiter[0] && close.length >= delimiter.length) {
        return { type: 'code', from: open.from - base, to: line.end - base, lang,
          value: this.source.slice(open.next, bodyEnd) };
      }
      bodyEnd = line.end;
    }
    throw new DocumentContextRequired(open.from, 'Unclosed code fence');
  }

  private displayMath(base: number): GreenNode {
    const open = this.take();
    let line = open;
    let bodyEnd: number | undefined;
    for (;;) {
      const text = line.text;
      for (let index = line === open ? 2 : 0; index < text.length - 1; index++) {
        if (text[index] === '\\') index++;
        else if (text.startsWith('$$', index)) {
          if (!BLANK.test(text.slice(index + 2))) throw new DocumentContextRequired(line.from + index, 'Display math followed by text');
          bodyEnd = line.from + index;
          break;
        }
      }
      if (bodyEnd !== undefined) break;
      const next = this.lines.peek();
      if (!next) throw new DocumentContextRequired(open.from, 'Unclosed display math');
      line = this.take();
    }
    const value = this.source.slice(open.from + 2, bodyEnd);
    if (value.length > MAX_MATH_SOURCE) throw new DocumentContextRequired(open.from, 'Display math budget');
    return { type: 'math', from: open.from - base, to: bodyEnd + 2 - base, value };
  }

  private list(base: number): GreenNode {
    const first = this.lines.peek()!;
    const marker = ITEM.exec(first.text)![1];
    const ordered = marker.length > 1;
    const style = marker.at(-1);
    const isMatching = (mark: string) => (mark.length > 1) === ordered && mark.at(-1) === style;
    const items: GreenNode[] = [];
    let end = first.end;

    for (let line = first; line; line = this.lines.peek()!) {
      if (RULE.test(line.text)) break;
      const item = ITEM.exec(line.text);
      if (!item || !isMatching(item[1])) break;
      const start = item[0].length;
      const task = this.options.gfm ? /^\[([ xX])\][ \t]+/.exec(line.text.slice(start)) : null;
      const content = start + (task?.[0].length ?? 0);
      const value = line.text.slice(content);
      if (!value || item[2] !== ' ' || startsBlock(value) || /^[ \t]/.test(value) || value.includes('|')) {
        throw new DocumentContextRequired(line.from + start, 'Nested or empty list item');
      }
      if (this.options.maxMarkdownDepth < 1) throw new DocumentContextRequired(line.from, 'Markdown nesting budget');
      const to = line.end - base;
      const paragraph: GreenNode = {
        type: 'paragraph', from: line.from + content - base, to,
        children: this.inlines(line.text, content, trimEnd(line.text), line.from, base),
      };
      items.push({ type: 'listItem', from: line.from - base, to,
        checked: task ? task[1] !== ' ' : null, children: [paragraph] });
      end = this.take().end;
    }

    const next = this.lines.peek();
    if (next && BLANK.test(next.text)) {
      let i = 1;
      while (this.lines.peek(i) && BLANK.test(this.lines.peek(i)!.text)) i++;
      const after = this.lines.peek(i);
      const nextMarker = after && ITEM.exec(after.text)?.[1];
      if (after && (nextMarker && isMatching(nextMarker) || /^[ \t]/.test(after.text))) {
        throw new DocumentContextRequired(after.from, 'Loose list or indented continuation');
      }
    } else if (next && (!startsBlock(next.text) || this.isInlineComponent(next.text))) {
      throw new DocumentContextRequired(next.from, 'Lazy list continuation');
    }
    return { type: 'list', from: first.from - base, to: end - base, ordered,
      start: ordered ? Number.parseInt(marker, 10) : null, children: items };
  }

  private quote(base: number): GreenNode {
    const line = this.take();
    const prefix = QUOTE.exec(line.text)![0].length;
    const next = this.lines.peek();
    const content = line.text.slice(prefix);
    if (!content || startsBlock(content) || /^[ \t]/.test(content)
      || next && !BLANK.test(next.text)
        && (!startsBlock(next.text) || QUOTE.test(next.text) || this.isInlineComponent(next.text))) {
      throw new DocumentContextRequired(line.from, 'Nested or multiline Markdown quote');
    }
    if (this.options.maxMarkdownDepth < 1) throw new DocumentContextRequired(line.from, 'Markdown nesting budget');
    const to = line.end - base;
    return { type: 'blockquote', from: line.from - base, to, children: [{
      type: 'paragraph', from: line.from + prefix - base, to,
      children: this.inlines(line.text, prefix, trimEnd(line.text), line.from, base),
    }] };
  }

  private table(first: PhysicalLine, base: number): GreenNode {
    const delimiter = this.lines.peek(1)!;
    const header = cells(first.text);
    const alignment = cells(delimiter.text);
    if (!header?.length || !alignment || alignment.length !== header.length) {
      throw new DocumentContextRequired(first.from, 'Nonrectangular table');
    }
    const align = alignment.map(({ from, to }) => {
      const text = delimiter.text.slice(from, to);
      if (!/^:?-+:?$/.test(text)) throw new DocumentContextRequired(delimiter.from + from, 'Table delimiter');
      return text.startsWith(':') ? text.endsWith(':') ? 'center' as const : 'left' as const : text.endsWith(':') ? 'right' as const : null;
    });
    const heading = tableRow(this.take(), base, header, this.options);
    let end = this.take().end;
    const from = this.position - base;
    const rows: GreenBlock[] = [];
    let syntaxNodes = 0;
    let lexicalRows = 0;
    for (let line = this.lines.peek(); line && !BLANK.test(line.text); line = this.lines.peek()) {
      if (this.isInlineComponent(line.text)) {
        throw new DocumentContextRequired(line.from, 'Inline component in a table continuation');
      }
      if (startsBlock(line.text)) break;
      const row = parseTableDataRow(line, header.length, this.options);
      if (!row) throw new DocumentContextRequired(line.from, 'Nonrectangular table row');
      rows.push(row);
      syntaxNodes += row.syntaxNodes;
      lexicalRows += Number(row.hasLexical);
      end = this.take().end;
    }
    return {
      type: 'table', from: first.from - base, to: end - base, align, children: [heading],
      tableBody: { from, columns: header.length, rows: sequenceOf(rows, block => block.width), syntaxNodes, lexicalRows },
    };
  }
}

function inlineRange(text: string, start: number, end: number, from: number, base: number, options: BlockOptions): readonly GreenNode[] {
  const parsed = parseInline(text, start, end, options);
  if (!parsed) throw new DocumentContextRequired(from + start, 'Inline syntax');
  return shiftNodes(parsed, from - base);
}

function tableRow(line: PhysicalLine, base: number, parts: readonly Cell[], options: BlockOptions): GreenNode {
  return {
    type: 'tableRow', from: line.from - base, to: line.end - base,
    children: parts.map(({ left, right, from, to }, index) => ({
      type: 'tableCell', from: line.from + left - base,
      to: index === parts.length - 1 ? line.end - base : line.from + right - base,
      children: inlineRange(line.text, from, to, line.from, base, options),
    })),
  };
}

export function parseTableDataRow(line: PhysicalLine, columns: number, options: BlockOptions): GreenBlock | undefined {
  const parts = cells(line.text);
  if (!parts || parts.length !== columns) return;
  const node = tableRow(line, line.from, parts, options);
  return { node, width: line.next - line.from, ...syntaxFacts(node) };
}

function startsBlock(text: string): boolean {
  return HEADING.test(text) || RULE.test(text) || FENCE.test(text) || ITEM.test(text) || QUOTE.test(text)
    || text[0] === '<' || text.startsWith('$$');
}

function trimEnd(text: string, start = 0, end = text.length): number {
  while (end > start && (text[end - 1] === ' ' || text[end - 1] === '\t')) end--;
  return end;
}

interface Cell {
  left: number;
  right: number;
  from: number;
  to: number;
}

function cells(text: string): Cell[] | undefined {
  if (text[0] !== '|' || text.at(-1) !== '|' || text.includes('\\') || text.includes('`')) return;
  const result: Cell[] = [];
  let left = 0;
  for (let right = 1; right < text.length; right++) {
    if (text[right] !== '|') continue;
    let from = left + 1;
    while (from < right && (text[from] === ' ' || text[from] === '\t')) from++;
    result.push({ left, right, from, to: trimEnd(text, from, right) });
    left = right;
  }
  return result;
}
