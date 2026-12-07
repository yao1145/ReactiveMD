import {
  concatSequence,
  locateSequence,
  sequenceItems,
  sequenceOf,
  splitSequence,
  widthOfSequence,
  type Sequence,
} from './sequence';

interface TextPiece {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

function piece(text: string, start: number, end: number): Sequence<TextPiece> {
  return start === end ? null : sequenceOf([{ text, start, end }], (item) => item.end - item.start);
}

function splitText(tree: Sequence<TextPiece>, offset: number): [Sequence<TextPiece>, Sequence<TextPiece>] {
  const location = locateSequence(tree, offset);
  if (!location) return [tree, null];

  const [left, right] = splitSequence(tree, location.index);
  if (offset === location.start) return [left, right];

  const [, tail] = splitSequence(right, 1);
  const { text, start, end } = location.item;
  const middle = start + offset - location.start;
  return [
    concatSequence(left, piece(text, start, middle)),
    concatSequence(piece(text, middle, end), tail),
  ];
}

function sliceOffset(offset: number, length: number): number {
  const integer = Math.trunc(offset) || 0;
  return integer < 0 ? Math.max(0, length + integer) : Math.min(length, integer);
}

export class SourceText {
  private constructor(private readonly pieces: Sequence<TextPiece>) {}

  static from(text: string): SourceText {
    return new SourceText(piece(text, 0, text.length));
  }

  get length(): number {
    return widthOfSequence(this.pieces);
  }

  replace(from: number, to: number, insert: string): SourceText {
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || from > to || to > this.length) {
      throw new RangeError('Source edit range is out of bounds');
    }
    if (from === to && !insert.length) return this;

    const [before, rest] = splitText(this.pieces, from);
    const [, after] = splitText(rest, to - from);
    return new SourceText(concatSequence(concatSequence(before, piece(insert, 0, insert.length)), after));
  }

  charCodeAt(offset: number): number {
    const index = Math.trunc(offset) || 0;
    const location = locateSequence(this.pieces, index);
    if (!location) return NaN;
    return location.item.text.charCodeAt(location.item.start + index - location.start);
  }

  private *readChunks(from: number, remaining: number): IterableIterator<string> {
    const location = locateSequence(this.pieces, from);
    if (!location) return;

    let skip = from - location.start;
    for (const item of sequenceItems(this.pieces, location.index)) {
      const start = item.start + skip;
      const end = Math.min(item.end, start + remaining);
      yield item.text.slice(start, end);
      remaining -= end - start;
      if (!remaining) return;
      skip = 0;
    }
  }

  chunks(from = 0): IterableIterator<string> {
    return this.readChunks(from, this.length - from);
  }

  slice(start = 0, end = this.length): string {
    const from = sliceOffset(start, this.length);
    const length = sliceOffset(end, this.length) - from;
    return length > 0 ? Array.from(this.readChunks(from, length)).join('') : '';
  }

  toString(): string {
    return Array.from(this.chunks()).join('');
  }
}
