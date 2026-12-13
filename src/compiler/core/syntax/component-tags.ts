import { scanInterpolationEnd } from '../../../local/parsing/lexical';

const TAG = /^<(\/?)([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?=[ \t/>])/;
const ATTRIBUTE = /[a-z][a-z0-9]*(?:-[a-z0-9]+)*/y;
const ENTITY: Readonly<Record<string, string>> = { quot: '"', apos: "'", amp: '&', lt: '<', gt: '>' };

export interface ComponentTag {
  readonly name: string;
  readonly end: number;
  readonly closing: boolean;
  readonly selfClosing: boolean;
  readonly attrs: Readonly<Record<string, string>>;
}

/** Read a single physical-line component tag with interpolation-aware quoting. */
export function componentTag(text: string, allowTail = false): ComponentTag | undefined {
  const prefix = TAG.exec(text);
  if (!prefix || prefix[2].length > 128) return;
  const [, close, name] = prefix;
  let offset = prefix[0].length;
  const attrs: Record<string, string> = Object.create(null);
  for (;;) {
    const before = offset;
    offset = skipSpace(text, offset);
    const selfClosing = text.startsWith('/>', offset);
    if (selfClosing || text[offset] === '>') {
      if (close && selfClosing) return;
      const end = offset + (selfClosing ? 2 : 1);
      if (!allowTail && skipSpace(text, end) !== text.length) return;
      return { name, end, attrs, closing: close === '/', selfClosing };
    }
    if (offset === before || close) return;
    ATTRIBUTE.lastIndex = offset;
    const attribute = ATTRIBUTE.exec(text)?.[0];
    if (!attribute || attribute.length > 128 || Object.hasOwn(attrs, attribute)) return;
    offset += attribute.length;
    const equals = skipSpace(text, offset);
    if (text[equals] !== '=') {
      attrs[attribute] = 'true';
      continue;
    }
    const start = skipSpace(text, equals + 1);
    const quote = text[start];
    if (quote !== '"' && quote !== "'") return;
    offset = start + 1;
    while (offset < text.length && text[offset] !== quote) {
      if (text[offset] === '{' && text[offset + 1] === '{') {
        offset = scanInterpolationEnd(text, offset, text.length);
        if (offset < 0) return;
      } else offset++;
    }
    if (text[offset] !== quote) return;
    const value = text.slice(start + 1, offset);
    attrs[attribute] = value.includes('&') ? value.replace(/&(quot|apos|amp|lt|gt);/g, (_, key: string) => ENTITY[key]) : value;
    offset++;
  }
}

function skipSpace(text: string, at: number): number {
  while (text[at] === ' ' || text[at] === '\t') at++;
  return at;
}
