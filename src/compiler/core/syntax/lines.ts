import type { SourceText } from './source-text';

export interface PhysicalLine {
  readonly from: number;
  readonly end: number;
  readonly next: number;
  readonly text: string;
}

/** Read a piece cursor once, including CRLFs whose two code units straddle a piece. */
export class LineCursor {
  private readonly lines: Iterator<PhysicalLine>;
  private pending: PhysicalLine[] = [];
  private consumed = 0;
  inspectedTo: number;

  constructor(source: SourceText, from: number) {
    this.lines = physicalLines(source, from);
    this.inspectedTo = from;
  }

  peek(ahead = 0): PhysicalLine | undefined {
    const index = this.consumed + ahead;
    while (this.pending.length <= index) {
      const line = this.lines.next();
      if (line.done) return;
      this.pending.push(line.value);
      this.inspectedTo = line.value.next;
    }
    return this.pending[index];
  }

  take(): PhysicalLine | undefined {
    const line = this.peek();
    if (line) this.consumed++;
    if (this.consumed === this.pending.length) {
      this.pending.length = 0;
      this.consumed = 0;
    } else if (this.consumed >= 64 && this.consumed * 2 >= this.pending.length) {
      this.pending = this.pending.slice(this.consumed);
      this.consumed = 0;
    }
    return line;
  }
}

function* physicalLines(source: SourceText, from: number): Generator<PhysicalLine> {
  const ending = /\r\n?|\n/g;
  let start = from;
  let base = from;
  let text = '';
  let pendingCr: PhysicalLine | undefined;
  for (const chunk of source.chunks(from)) {
    let cursor = 0;
    if (pendingCr) {
      if (chunk[0] === '\n') cursor++;
      yield { ...pendingCr, next: pendingCr.next + cursor };
      start = base + cursor;
      pendingCr = undefined;
    }
    ending.lastIndex = cursor;
    for (let match = ending.exec(chunk); match; match = ending.exec(chunk)) {
      const end = base + match.index;
      const next = base + ending.lastIndex;
      const line = { from: start, end, next, text: text + chunk.slice(cursor, match.index) };
      text = '';
      cursor = ending.lastIndex;
      start = next;
      if (match[0] === '\r' && cursor === chunk.length) pendingCr = line;
      else yield line;
    }
    text += chunk.slice(cursor);
    base += chunk.length;
  }
  if (pendingCr) yield pendingCr;
  else if (start < base) yield { from: start, end: base, next: base, text };
}
