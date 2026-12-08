import type { LocalNode } from '../types';

// Kept out of the serializable document. Only shared V2 publications certify
// this identity; external and transported documents have none.
const staticBlocks = new WeakMap<LocalNode, object>();
export const markStaticBlock = (node: LocalNode, identity: object): void => { staticBlocks.set(node, identity); };
export const staticBlockIdentity = (node: LocalNode): object | undefined => staticBlocks.get(node);

export function inheritStaticBlock(before: LocalNode, after: LocalNode): void {
  const identity = staticBlockIdentity(before);
  if (identity) markStaticBlock(after, identity);
}
