import type { LocalNode } from '../types';

// Kept out of the serializable document. Only the V2 shared static publisher
// supplies immutable syntax identities; external/transported documents have none.
const staticBlocks = new WeakMap<LocalNode, object>();
export const markStaticBlock = (node: LocalNode, identity: object): void => { staticBlocks.set(node, identity); };
export const staticBlockIdentity = (node: LocalNode): object | undefined => staticBlocks.get(node);
