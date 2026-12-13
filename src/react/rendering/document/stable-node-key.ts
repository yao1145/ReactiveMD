import type { LocalNode, LocalRuntime } from '../../../local/types';
import { componentContract, uniqueStateNode } from '../../../runtime-services/component-identity';
import { normalizeStateKey } from '../../../runtime-services/identity';

const runtimes = new WeakMap<LocalRuntime, number>();
let nextRuntime = 0;

/** Keep opted-in, explicitly keyed siblings mounted across insertions and reorder.
 * An ambiguous key must not cause two components to share a React slot. */
export function stableNodeKey(runtime: LocalRuntime, node: LocalNode, index: number): string {
  const slot = node.type + ':' + (node.name ?? '') + ':' + componentContract(runtime.document, node.name) + ':';
  const key = node.name && normalizeStateKey(node.attrs?.['state-key']);
  // A host may swap runtimes without unmounting the view. Positional slots
  // must also be scoped so unkeyed and duplicate-key plugins do not leak.
  let scope = runtimes.get(runtime);
  if (!scope) runtimes.set(runtime, scope = ++nextRuntime);
  if (!key || uniqueStateNode(runtime.document, key) !== node) return slot + scope + ':' + index;
  return slot + 'state:' + scope + ':' + key;
}
