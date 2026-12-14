/** UTF-16 positions in the authored expression. Arguments exclude surrounding whitespace. */
export interface DocumentCallSpan {
  name: string;
  start: number;
  nameEnd: number;
  open: number;
  close?: number;
  args: { start: number; end: number }[];
  commas: number[];
}

/**
 * Locate argument slots, including during editing. Never a grammar check: the
 * compiler still parses the whole call and checks its signature and budgets.
 * Callers pass the expression slice, starting at the callee, not Markdown.
 */
export function scanDocumentCall(source: string, start = 0): DocumentCallSpan | undefined {
  const head = /^([A-Za-z_]\w*)\s*\(/.exec(source.slice(start));
  if (!head) return;
  const name = head[1];
  const open = start + head[0].length - 1;
  const call: DocumentCallSpan = { name, start, nameEnd: start + name.length, open, args: [], commas: [] };
  let from = open + 1;
  const add = (end: number, last: boolean) => {
    while (from < end && /\s/.test(source[from])) from++;
    while (end > from && /\s/.test(source[end - 1])) end--;
    if (!last || call.commas.length || from < end) call.args.push({ start: from, end });
  };
  let depth = 0;
  let quote = '';
  for (let i = from; i < source.length; i++) {
    const char = source[i];
    if (quote) {
      if (char === '\\') i++;
      else if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '(' || char === '[') depth++;
    else if (!depth && char === ')') {
      add(i, true);
      call.close = i;
      return call;
    } else if (depth && (char === ')' || char === ']')) depth--;
    else if (!depth && char === ',') {
      add(i, false);
      call.commas.push(i);
      from = i + 1;
    }
  }
  add(source.length, true);
  return call;
}
