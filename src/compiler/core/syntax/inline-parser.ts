import { MAX_LOCAL_STRING_LENGTH } from '../../../contracts/limits';
import { mathTokenEnd, scanInterpolationEnd } from '../../../local/parsing/lexical';
import type { GreenNode } from './syntax';

interface InlineOptions {
  markdownBreaks?: boolean;
  gfm?: boolean;
  /** The caller has ruled out document-wide definitions and footnotes. */
  isolated?: boolean;
}

interface Delimiter {
  marker: '*' | '_' | '~';
  from: number;
  to: number;
  opens: boolean;
  closes: boolean;
  piece: number;
  size: number;
}

const punctuation = /[\p{P}\p{S}]/u;
const whitespace = /\s/;
const escapable = /[!-/:-@[-`{-~]/;
const maximumMathLength = Math.min(50_000, MAX_LOCAL_STRING_LENGTH);

function runEnd(text: string, from: number, end: number): number {
  let cursor = from + 1;
  while (cursor < end && text[cursor] === text[from]) cursor++;
  return cursor;
}

function delimiterAt(
  text: string, from: number, to: number, start: number, end: number,
  marker: Delimiter['marker'], piece: number, afterInterpolation: boolean, gfm: boolean,
): Delimiter {
  // Interpolation acts as a value boundary when it touches * or _.
  const before = from <= start ? '' : marker !== '~' && afterInterpolation ? 'a' : text[from - 1];
  const after = to >= end ? '' : marker !== '~' && text.startsWith('{{', to) ? 'a' : text[to];
  const beforeSpace = !before || whitespace.test(before);
  const afterSpace = !after || whitespace.test(after);
  const beforePunctuation = punctuation.test(before);
  const afterPunctuation = punctuation.test(after);
  const loosensAttention = gfm && marker !== '~';
  const left = (!afterSpace && (!afterPunctuation || beforeSpace || beforePunctuation))
    || (loosensAttention && after === '~');
  const right = (!beforeSpace && (!beforePunctuation || afterSpace || afterPunctuation))
    || (loosensAttention && before === '~');
  return {
    marker, from, to, piece, size: to - from,
    opens: left && (marker !== '_' || !right || beforeSpace || beforePunctuation),
    closes: right && (marker !== '_' || !left || afterSpace || afterPunctuation),
  };
}

function matches(opener: Delimiter, closer: Delimiter): boolean {
  if (opener.marker !== closer.marker) return false;
  if (opener.marker === '~') return opener.size === closer.size;
  const closeSize = closer.to - closer.from;
  return !((opener.closes || closer.opens) && closeSize % 3 !== 0
    && ((opener.to - opener.from) + closeSize) % 3 === 0);
}

function combineText(pieces: readonly GreenNode[]): GreenNode[] {
  const output: GreenNode[] = [];
  let from = 0;
  let to = 0;
  let fragments: string[] = [];
  for (const piece of pieces) {
    if (piece.type === 'text') {
      if (!fragments.length) from = piece.from;
      to = piece.to;
      fragments.push(piece.value!);
      continue;
    }
    if (fragments.length) {
      output.push({ type: 'text', from, to, value: fragments.join('') });
      fragments = [];
    }
    output.push(piece);
  }
  if (fragments.length) output.push({ type: 'text', from, to, value: fragments.join('') });
  return output;
}

const namedEntities: ReadonlyMap<string, string> = new Map([
  ['amp', '&'], ['AMP', '&'], ['apos', "'"], ['quot', '"'], ['QUOT', '"'],
  ['lt', '<'], ['LT', '<'], ['gt', '>'], ['GT', '>'], ['nbsp', '\u00a0'],
  ['copy', '©'], ['COPY', '©'], ['reg', '®'], ['REG', '®'],
  ['ndash', '–'], ['mdash', '—'], ['hellip', '…'],
]);

function readEntity(text: string, from: number, end: number): GreenNode | undefined {
  const match = /^&(?:#([0-9]{1,7})|#[xX]([A-Fa-f0-9]{1,6})|([A-Za-z]{2,8}));/
    .exec(text.slice(from, Math.min(end, from + 12)));
  if (!match) return;
  let value = namedEntities.get(match[3]);
  if (match[1] || match[2]) {
    const point = match[1] ? Number(match[1]) : Number.parseInt(match[2], 16);
    // The document grammar normalizes invalid controls, surrogates and noncharacters.
    if (point < 0x20 || (point >= 0x7f && point <= 0x9f)
      || (point >= 0xd800 && point <= 0xdfff) || (point >= 0xfdd0 && point <= 0xfdef)
      || (point & 0xffff) >= 0xfffe || point > 0x10ffff) return;
    value = String.fromCodePoint(point);
  }
  if (value === undefined) return;
  return { type: 'text', from, to: from + match[0].length, value };
}

function readBareLink(text: string, from: number, start: number, end: number): GreenNode | undefined {
  // Restrict this path to whitespace-bounded DNS names and unescaped ASCII
  // destinations. The GFM resolver handles delimiter and punctuation context.
  if (from > start && !whitespace.test(text[from - 1])) return;
  const token = /^[^ \t\r\n]+/.exec(text.slice(from, end))?.[0];
  if (!token) return;
  const value = token.replace(/[.,!?;:]+$/, '');
  if (!/^(?:https?:\/\/|(?=www\.))(?:[a-z0-9]+(?:-[a-z0-9]+)*\.)+[a-z]{2,}(?::[0-9]+)?(?:\/[a-z0-9/%#?=+.,:-]*)?$/i.test(value)) return;
  const to = from + value.length;
  const url = /^www\./i.test(value) ? 'http://' + value : value;
  return { type: 'link', from, to, url, title: null, children: [{ type: 'text', from, to, value }] };
}

/** Read a CommonMark inline range with offsets relative to its block source. */
export function parseInline(text: string, start: number, end: number, options: InlineOptions): GreenNode[] | undefined {
  const pieces: GreenNode[] = [];
  const openers: Delimiter[] = [];
  let cursor = start;
  let plainStart = start;
  let interpolationEnd = -1;
  let checks = 0;
  let hasEntities = false;
  let hasAttention = false;
  let hasStrikethrough = false;
  // A bounded search keeps mismatched or overlapping delimiter runs cheap.
  const searchLimit = (end - start) * 4 + 128;
  const flush = (to: number) => {
    if (plainStart < to) pieces.push({ type: 'text', from: plainStart, to, value: text.slice(plainStart, to) });
  };
  const emit = (node: GreenNode) => {
    flush(node.from);
    pieces.push(node);
    cursor = plainStart = node.to;
  };

  // Only syntax starts need dispatch. A run search leaves all intervening
  // prose in the pending text range, including UTF-16 surrogate pairs.
  const syntaxStarts = options.gfm
    ? /[*_~`{$\\[\]\r\n<&\0@]|https?:\/\/|www\.|:\/\//gi
    : /[*_`{$\\[\]\r\n<&\0]/g;

  const searchText = start === 0 && end === text.length ? text : text.slice(start, end + 7);
  while (cursor < end) {
    syntaxStarts.lastIndex = cursor - start;
    const matchAt = syntaxStarts.exec(searchText);
    if (!matchAt) break;
    let marker = start + matchAt.index;
    if (marker >= end) break;
    if (text[marker] === '\r' || text[marker] === '\n') {
      while (marker > cursor && /[ \t]/.test(text[marker - 1])) marker--;
    }
    cursor = marker;
    const current = text[cursor];
    const next = cursor + 1 < end ? text[cursor + 1] : '';
    if (current === '*' || current === '_' || (options.gfm && current === '~')) {
      const to = runEnd(text, cursor, end);
      if (current === '~' && to - cursor > 2) {
        cursor = to;
        continue;
      }
      if (current === '~') hasStrikethrough = true;
      else hasAttention = true;
      if (hasAttention && hasStrikethrough && !options.isolated) return;
      flush(cursor);
      const closer = delimiterAt(text, cursor, to, start, end, current, pieces.length, interpolationEnd === cursor, options.gfm === true);
      while (closer.closes && closer.from < closer.to) {
        let index = openers.length - 1;
        while (index >= 0) {
          if (++checks > searchLimit) return;
          if (matches(openers[index], closer)) break;
          index--;
        }
        if (index < 0) break;
        const opener = openers[index];
        const width = Math.min(2, opener.to - opener.from, closer.to - closer.from);
        const from = opener.to - width;
        const type = current === '~' ? 'delete' : width === 2 ? 'strong' : 'emphasis';
        const children = combineText(pieces.splice(opener.piece + 1));
        closer.from += width;
        opener.to = from;
        if (opener.from === opener.to) {
          pieces.pop();
          openers.length = index;
        } else {
          pieces[opener.piece] = { type: 'text', from: opener.from, to: from, value: text.slice(opener.from, from) };
          openers.length = index + 1;
        }
        pieces.push({ type, from, to: closer.from, children });
      }
      if (closer.from < to) {
        closer.piece = pieces.length;
        pieces.push({ type: 'text', from: closer.from, to, value: text.slice(closer.from, to) });
        if (closer.opens) openers.push(closer);
      }
      cursor = plainStart = to;
      continue;
    }
    if (current === '`') {
      const openEnd = runEnd(text, cursor, end);
      let close = text.indexOf('`', openEnd);
      while (close >= 0 && close < end) {
        if (++checks > searchLimit) return;
        const closeEnd = runEnd(text, close, end);
        if (closeEnd - close === openEnd - cursor) {
          let value = text.slice(openEnd, close);
          if (/^[ \r\n][\s\S]*[ \r\n]$/.test(value) && /[^ \r\n]/.test(value)) {
            value = value.replace(/^(?:\r\n|[\r\n ])/, '').replace(/(?:\r\n|[\r\n ])$/, '');
          }
          emit({ type: 'inlineCode', from: cursor, to: closeEnd, value });
          break;
        }
        close = text.indexOf('`', closeEnd);
      }
      if (cursor < openEnd) cursor = openEnd;
      continue;
    }
    if (current === '{' && next === '{') {
      interpolationEnd = scanInterpolationEnd(text, cursor, end);
      if (interpolationEnd < 0) return;
      if (options.gfm && (text[cursor - 1] === '~' || text[interpolationEnd] === '~')) return;
      emit({ type: 'interpolation', from: cursor, to: interpolationEnd, value: text.slice(cursor + 2, interpolationEnd - 2).trim() });
      continue;
    }
    if (current === '$' || (current === '\\' && next === '(')) {
      if (next === '$') return;
      const to = mathTokenEnd(text, cursor, end)!;
      const width = current === '$' ? 1 : 2;
      if (to > cursor + width) {
        const value = text.slice(cursor + width, to - width);
        // Adjacent delimiters and currency-like formulas depend on document
        // grammar rules for math inside Markdown.
        if (value.length > maximumMathLength || /[*_~]/.test(text[cursor - 1] ?? '')
          || /[*_~]/.test(text[to] ?? '')
          || (current === '$' && /\s$/.test(value) && /^\d[\d.,]*(?:[，、；：。！？]|[.,;:!?]\s|\s+(?:and|or|to|each|per|for)\b)/i.test(value))) return;
        emit({ type: 'inlineMath', from: cursor, to, value });
        continue;
      }
      if (current === '\\') return;
    }
    if (current === '\\') {
      if (next === '[' || next === '`' || (next === '\\' && text[cursor + 2] === '[')) return;
      if (escapable.test(next)) {
        emit({ type: 'text', from: cursor, to: cursor + 2, value: next });
        continue;
      }
    }
    if (current === '[') {
      // Destination escapes, nested labels, reference resolution and titles
      // remain with the document parser.
      const close = text.indexOf(']', cursor + 1);
      if (options.isolated && (close < 0 || close >= end || text[close + 1] !== '(')
        && !text.slice(cursor + 1, close < 0 ? end : close).includes('[')) {
        cursor++;
        continue;
      }
      if (close < 0 || close + 3 > end || text[close + 1] !== '(') return;
      const stop = text.indexOf(')', close + 2);
      if (stop < 0 || stop >= end || text[cursor - 1] === '!') return;
      const label = text.slice(cursor + 1, close);
      const url = text.slice(close + 2, stop);
      if (!/^[\p{L}\p{N} _*.,、/-]+$/u.test(label) || !/^[\p{L}\p{N}./:?=#%-]*$/u.test(url)) return;
      if (!options.isolated && /[、/]/.test(label)) return;
      const children = parseInline(text, cursor + 1, close, { ...options, gfm: false });
      if (!children) return;
      emit({ type: 'link', from: cursor, to: stop + 1, url, title: null, children });
      continue;
    }
    if (current === '\r' || current === '\n' || current === ' ' || current === '\t'
      || (current === '\\' && (next === '\r' || next === '\n'))) {
      const slash = current === '\\';
      let newline = cursor + Number(slash);
      while (newline < end && (text[newline] === ' ' || text[newline] === '\t')) newline++;
      if (newline >= end || (text[newline] !== '\r' && text[newline] !== '\n')) {
        cursor = Math.max(cursor + 1, newline);
        continue;
      }
      const to = newline + (text[newline] === '\r' && newline + 1 < end && text[newline + 1] === '\n' ? 2 : 1);
      // The block parser owns indentation, blank lines and the range end.
      if (to === end || /[ \t\r\n]/.test(text[to])) return;
      const spaces = text.slice(cursor, newline);
      if (slash || /^ {2,}$/.test(spaces)) {
        emit({ type: 'break', from: cursor, to });
      } else if (options.markdownBreaks) {
        flush(cursor);
        pieces.push({ type: 'break', from: newline, to });
        const before = pieces[pieces.length - 2];
        if (before?.type === 'text' && before.to === cursor) {
          pieces[pieces.length - 2] = { ...before, to: newline };
        }
        cursor = plainStart = to;
      } else {
        const from = plainStart < cursor || pieces.at(-1)?.type === 'text' ? cursor : newline;
        flush(cursor);
        pieces.push({ type: 'text', from, to, value: text.slice(newline, to) });
        cursor = plainStart = to;
      }
      continue;
    }
    if (options.isolated && (current === ']' || (current === '<' || current === '&') && /\s/.test(next))) {
      cursor++;
      continue;
    }
    if (options.isolated && current === '<') {
      const url = /^<(https?:\/\/[^\s<>\\&]+)>/i.exec(text.slice(cursor, end));
      if (!url) return;
      const to = cursor + url[0].length;
      emit({ type: 'link', from: cursor, to, url: url[1], title: null,
        children: [{ type: 'text', from: cursor + 1, to: to - 1, value: url[1] }] });
      continue;
    }
    if (current === '&') {
      const entity = readEntity(text, cursor, end);
      if (!entity) return;
      hasEntities = true;
      emit(entity);
      continue;
    }
    if (options.gfm && (current === 'h' || current === 'H' || current === 'w' || current === 'W')
      && /^(?:https?:\/\/|www\.)/i.test(text.slice(cursor, Math.min(end, cursor + 8)))) {
      const link = readBareLink(text, cursor, start, end);
      if (!link) return;
      emit(link);
      continue;
    }
    if (current === '<' || current === ']' || current === '\0'
      || (options.gfm && (current === '@' || text.startsWith('://', cursor)))) return;
    cursor++;
  }
  flush(end);
  const nodes = pieces.length <= 1 ? pieces : combineText(pieces);
  if (hasEntities && options.gfm) {
    const pending = [...nodes];
    while (pending.length) {
      const node = pending.pop()!;
      if (node.type === 'text' && /@|www\.|:\/\//i.test(node.value!)) return;
      if (node.type === 'link') continue;
      for (const child of node.children ?? []) pending.push(child);
    }
  }
  return nodes;
}
