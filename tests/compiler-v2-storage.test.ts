import { describe, expect, it } from 'vitest';
import {
  concatSequence,
  locateSequence,
  sequenceItems,
  sequenceOf,
  sizeOfSequence,
  splitSequence,
  widthOfSequence,
  type Sequence,
} from '../src/compiler/core/syntax/sequence';
import { SourceText } from '../src/compiler/core/syntax/source-text';

function randomNumbers(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return Math.floor((state / 0x100000000) * limit);
  };
}

function checkBalance(tree: Sequence<unknown>): void {
  if (tree?.kind !== 'branch') return;
  expect(Math.abs(tree.left.height - tree.right.height)).toBeLessThanOrEqual(1);
  expect(tree.height).toBe(Math.max(tree.left.height, tree.right.height) + 1);
  expect(tree.width).toBe(tree.left.width + tree.right.width);
  expect(tree.size).toBe(tree.left.size + tree.right.size);
  checkBalance(tree.left);
  checkBalance(tree.right);
}

describe('compiler v2 weighted sequence', () => {
  it('splits at item indices, shares subtrees and leaves, and traverses a suffix', () => {
    const items = Array.from({ length: 128 }, (_, index) => index);
    const tree = sequenceOf(items, () => 1);
    if (tree?.kind !== 'branch') throw new Error('Expected a branch');

    const [left, right] = splitSequence(tree, 64);
    expect(left).toBe(tree.left);
    expect(right).toBe(tree.right);
    expect(splitSequence(tree, 0)[1]).toBe(tree);
    expect(splitSequence(tree, items.length)[0]).toBe(tree);
    expect(concatSequence(null, tree)).toBe(tree);
    expect(concatSequence(tree, null)).toBe(tree);
    expect(Array.from(sequenceItems(tree, 121))).toEqual(items.slice(121));
    expect(Array.from(sequenceItems(tree, items.length))).toEqual([]);
    expect(() => splitSequence(tree, -1)).toThrow(RangeError);
    expect(() => splitSequence(tree, 1.5)).toThrow(RangeError);
    expect(() => splitSequence(tree, 129)).toThrow(RangeError);
  });

  it('matches a deterministic model across insertions, removals, splits and weighted seeks', () => {
    const random = randomNumbers(443);
    let model: number[] = [];
    let tree: Sequence<number> = null;
    for (let turn = 0; turn < 250; turn++) {
      const index = random(model.length + 1);
      const deleteCount = random(Math.min(model.length - index, 8) + 1);
      const insert = Array.from({ length: random(11) }, () => random(5));
      const [left, prior]: [Sequence<number>, Sequence<number>] = splitSequence(tree, index);
      const [, right]: [Sequence<number>, Sequence<number>] = splitSequence(prior, deleteCount);
      expect(Array.from(sequenceItems(left))).toEqual(model.slice(0, index));
      expect(Array.from(sequenceItems(right))).toEqual(model.slice(index + deleteCount));
      model = [...model.slice(0, index), ...insert, ...model.slice(index + deleteCount)];
      tree = concatSequence(concatSequence(left, sequenceOf(insert, (item) => item)), right);

      const width = model.reduce((sum, item) => sum + item, 0);
      expect(sizeOfSequence(tree)).toBe(model.length);
      expect(widthOfSequence(tree)).toBe(width);
      expect(Array.from(sequenceItems(tree))).toEqual(model);
      expect(locateSequence(tree, width)).toBeUndefined();
      expect(locateSequence(tree, -1)).toBeUndefined();
      const suffix = random(model.length + 1);
      expect(Array.from(sequenceItems(tree, suffix))).toEqual(model.slice(suffix));
      const offset = random(width + 1);
      let start = 0;
      const found = model.findIndex((item) => {
        if (offset < start + item) return true;
        start += item;
        return false;
      });
      expect(locateSequence(tree, offset)).toEqual(found < 0 ? undefined : { item: model[found], index: found, start });
      checkBalance(tree);
    }
  });
});

describe('compiler v2 source text', () => {
  it('edits individual UTF-16 code units and keeps earlier versions readable', () => {
    const initial = SourceText.from('ab🧪cd');
    const edited = initial.replace(3, 4, '\udc00');
    expect(initial.toString()).toBe('ab🧪cd');
    expect(edited.toString()).toBe('ab\ud83e\udc00cd');
    expect(edited.length).toBe(6);
    expect(edited.charCodeAt(2)).toBe(0xd83e);
    expect(edited.charCodeAt(3)).toBe(0xdc00);
    expect(edited.charCodeAt(6)).toBeNaN();
    expect(Array.from(edited.chunks(2))).toEqual(['\ud83e', '\udc00', 'cd']);
    expect(Array.from(edited.chunks(6))).toEqual([]);
    expect(edited.slice(2, 4)).toBe('\ud83e\udc00');
    expect(edited.slice(-4, -2)).toBe('\ud83e\udc00');
    expect(edited.replace(1, 1, '')).toBe(edited);
    for (const [from, to] of [[-1, 2], [2, 1], [0, 7], [0, 1.5], [NaN, 1]]) {
      expect(() => edited.replace(from!, to!, '')).toThrow(RangeError);
    }
  });

  it('matches plain strings through deterministic edits and suffix reads', () => {
    const random = randomNumbers(902);
    const fragments = ['', 'abc', '🍰', '\ud83c', '\udf70', '\r\n', 'é', '\u0000'];
    const versions: { source: SourceText; model: string }[] = [];
    let model = fragments.join('');
    let source = SourceText.from(model);
    for (let turn = 0; turn < 500; turn++) {
      versions.push({ source, model });
      const from = random(model.length + 1);
      const to = from + random(Math.min(model.length - from, 3) + 1);
      const insert = fragments[random(fragments.length)]!;
      model = model.slice(0, from) + insert + model.slice(to);
      source = source.replace(from, to, insert);

      const start = random(model.length + 1);
      const end = start + random(model.length - start + 1);
      expect(source.length).toBe(model.length);
      expect(source.toString()).toBe(model);
      expect(source.slice(start, end)).toBe(model.slice(start, end));
      expect(source.charCodeAt(start)).toBe(model.charCodeAt(start));
      expect(Array.from(source.chunks(start)).join('')).toBe(model.slice(start));
      const prior = versions[random(versions.length)]!;
      expect(prior.source.toString()).toBe(prior.model);
    }
  });
});
