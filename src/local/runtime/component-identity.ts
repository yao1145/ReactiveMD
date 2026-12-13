import type { RuntimeCore } from './runtime-document';
import { componentContract, uniqueStateNode } from '../../runtime-services/component-identity';
import { normalizeStateKey } from '../../runtime-services/identity';

export function componentStateScope(core: RuntimeCore, nodeId: string): string | undefined {
  const node = core.nodeIndex.get(nodeId);
  if (!node) return undefined;
  return JSON.stringify([node.type, node.name, normalizeStateKey(node.attrs?.['state-key']),
    componentContract(core.document, node.name)]);
}

/** Reset epochs are live UI state, not persisted data. Drop removed instances. */
export function migrateResetTokens(
  tokens: Map<string, number>, previous: RuntimeCore, next: RuntimeCore,
): Map<string, number> {
  if (!tokens.size) return tokens;
  const retained = new Map<string, number>();
  for (const [id, epoch] of tokens) {
    const before = previous.nodeIndex.get(id);
    if (!before) continue;
    const key = normalizeStateKey(before.attrs?.['state-key']);
    let after = next.nodeIndex.get(id);
    if (key !== normalizeStateKey(after?.attrs?.['state-key'])) {
      if (!key || uniqueStateNode(previous.document, key) !== before) continue;
      after = uniqueStateNode(next.document, key);
    }
    if (after && after.name === before.name && after.type === before.type
      && componentContract(previous.document, before.name) === componentContract(next.document, after.name)) {
      retained.set(after.id, epoch);
    }
  }
  return retained;
}
