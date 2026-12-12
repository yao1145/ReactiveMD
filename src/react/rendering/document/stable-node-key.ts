import type { LocalDocument, LocalNode, LocalRuntime } from '../../../local/types';
import { walkLocalNodes } from '../../../local/source/source-context';
import { normalizeStateKey } from '../../../runtime-services/identity';

const stateKeys = new WeakMap<LocalDocument, ReadonlyMap<string, LocalNode | null>>();
const runtimes = new WeakMap<LocalRuntime, number>();
let nextRuntime = 0;

/** Keep opted-in, explicitly keyed siblings mounted across insertions and reorder.
 * An ambiguous key must not cause two components to share a React slot. */
export function stableNodeKey(runtime: LocalRuntime, node: LocalNode, index: number): string {
  const slot = node.type + ':' + (node.name ?? '') + ':';
  const key = node.name && normalizeStateKey(node.attrs?.['state-key']);
  if (!key) return slot + index;
  const document = runtime.document;
  let keys = stateKeys.get(document);
  if (!keys) {
    const entries = new Map<string, LocalNode | null>();
    for (const child of walkLocalNodes(document.nodes)) {
      const name = child.name && normalizeStateKey(child.attrs?.['state-key']);
      if (name) entries.set(name, entries.has(name) ? null : child);
    }
    stateKeys.set(document, keys = entries);
  }
  if (keys.get(key) !== node) return slot + index;
  // A host may reuse the same view with a different document/runtime.
  let scope = runtimes.get(runtime);
  if (!scope) runtimes.set(runtime, scope = ++nextRuntime);
  return slot + 'state:' + scope + ':' + key;
}
