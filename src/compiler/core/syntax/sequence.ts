interface Leaf<T> {
  readonly kind: 'leaf';
  readonly item: T;
  readonly width: number;
  readonly size: 1;
  readonly height: 1;
}

interface Branch<T> {
  readonly kind: 'branch';
  readonly left: Node<T>;
  readonly right: Node<T>;
  readonly width: number;
  readonly size: number;
  readonly height: number;
}

type Node<T> = Leaf<T> | Branch<T>;
export type Sequence<T> = Node<T> | null;

export function widthOfSequence(tree: Sequence<unknown>): number {
  return tree?.width ?? 0;
}

export function sizeOfSequence(tree: Sequence<unknown>): number {
  return tree?.size ?? 0;
}

function branch<T>(left: Node<T>, right: Node<T>): Branch<T> {
  return {
    kind: 'branch',
    left,
    right,
    width: left.width + right.width,
    size: left.size + right.size,
    height: 1 + Math.max(left.height, right.height),
  };
}

export function sequenceOf<T>(items: readonly T[], widthOf: (item: T) => number): Sequence<T> {
  function build(from: number, to: number): Node<T> {
    if (to - from === 1) {
      const item = items[from]!;
      const width = widthOf(item);
      if (!Number.isSafeInteger(width) || width < 0) {
        throw new RangeError('Sequence item width must be a nonnegative safe integer');
      }
      return { kind: 'leaf', item, width, size: 1, height: 1 };
    }
    const middle = from + Math.floor((to - from) / 2);
    return branch(build(from, middle), build(middle, to));
  }

  return items.length ? build(0, items.length) : null;
}

function balance<T>(left: Node<T>, right: Node<T>): Branch<T> {
  if (left.kind === 'branch' && left.height > right.height + 1) {
    const inner = left.right;
    if (inner.kind === 'branch' && inner.height > left.left.height) {
      return branch(branch(left.left, inner.left), branch(inner.right, right));
    }
    return branch(left.left, branch(inner, right));
  }
  if (right.kind === 'branch' && right.height > left.height + 1) {
    const inner = right.left;
    if (inner.kind === 'branch' && inner.height > right.right.height) {
      return branch(branch(left, inner.left), branch(inner.right, right.right));
    }
    return branch(branch(left, inner), right.right);
  }
  return branch(left, right);
}

function join<T>(left: Node<T>, right: Node<T>): Branch<T> {
  if (left.kind === 'branch' && left.height > right.height + 1) {
    return balance(left.left, join(left.right, right));
  }
  if (right.kind === 'branch' && right.height > left.height + 1) {
    return balance(join(left, right.left), right.right);
  }
  return branch(left, right);
}

export function concatSequence<T>(left: Sequence<T>, right: Sequence<T>): Sequence<T> {
  if (!left) return right;
  if (!right) return left;
  return join(left, right);
}

export function splitSequence<T>(tree: Sequence<T>, index: number): [Sequence<T>, Sequence<T>] {
  if (!Number.isSafeInteger(index) || index < 0 || index > sizeOfSequence(tree)) {
    throw new RangeError('Sequence index is out of bounds');
  }

  function split(node: Sequence<T>, position: number): [Sequence<T>, Sequence<T>] {
    if (!node || position === 0) return [null, node];
    if (position === node.size) return [node, null];
    if (node.kind === 'leaf') throw new RangeError('Sequence index is out of bounds');

    const leftSize = node.left.size;
    if (position < leftSize) {
      const [before, after] = split(node.left, position);
      return [before, concatSequence(after, node.right)];
    }
    if (position > leftSize) {
      const [before, after] = split(node.right, position - leftSize);
      return [concatSequence(node.left, before), after];
    }
    return [node.left, node.right];
  }

  return split(tree, index);
}

export function locateSequence<T>(
  tree: Sequence<T>,
  offset: number,
): { item: T; index: number; start: number } | undefined {
  if (!tree || !Number.isSafeInteger(offset) || offset < 0 || offset >= tree.width) return;

  let index = 0;
  let start = 0;
  let node = tree;
  while (node.kind === 'branch') {
    if (offset < start + node.left.width) {
      node = node.left;
    } else {
      index += node.left.size;
      start += node.left.width;
      node = node.right;
    }
  }
  return { item: node.item, index, start };
}

export function* sequenceItems<T>(tree: Sequence<T>, from = 0): IterableIterator<T> {
  if (!tree || from >= tree.size) return;
  const pending: Node<T>[] = [tree];
  let skip = from;
  while (pending.length) {
    const node = pending.pop()!;
    if (skip >= node.size) {
      skip -= node.size;
    } else if (node.kind === 'branch') {
      pending.push(node.right, node.left);
    } else {
      yield node.item;
    }
  }
}
