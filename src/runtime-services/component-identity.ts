import type { LocalDocument, LocalNode } from '../local/types';
import { walkLocalNodes } from '../local/source/source-context';
import { normalizeStateKey } from './identity';

const stateKeys = new WeakMap<LocalDocument, ReadonlyMap<string, LocalNode | null>>();
const contracts = new WeakMap<NonNullable<LocalDocument['extensions']>, ReadonlyMap<string, string>>();

/** A tag may be reused by another installed implementation. */
export function componentContract(document: LocalDocument, name?: string): string {
  const extensions = document.extensions;
  if (!name || !extensions || !Array.isArray(extensions.components)) return '';
  let byName = contracts.get(extensions);
  if (!byName) {
    const map = new Map<string, string>();
    for (const item of extensions.components) {
      if (item && typeof item.name === 'string') {
        map.set(item.name, JSON.stringify([item.id, item.version, item.digest]));
      }
    }
    contracts.set(extensions, byName = map);
  }
  return byName.get(name) ?? '';
}

/** React and runtime resets must agree on which identities are unambiguous. */
export function uniqueStateNode(document: LocalDocument, key: string): LocalNode | undefined {
  let keys = stateKeys.get(document);
  if (!keys) {
    const entries = new Map<string, LocalNode | null>();
    for (const node of walkLocalNodes(document.nodes)) {
      const name = node.name && normalizeStateKey(node.attrs?.['state-key']);
      if (name) entries.set(name, entries.has(name) ? null : node);
    }
    stateKeys.set(document, keys = entries);
  }
  return keys.get(key) ?? undefined;
}
