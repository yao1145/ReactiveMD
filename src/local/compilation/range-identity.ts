import type { LocalDocument, LocalNode } from '../types';

// A shared (read-only) Worker patch can translate a complete subtree without
// changing a single id, value or child. Keep that fact out of the wire format
// and public IR. Tokens NEVER refer to a predecessor, document or source text.
const identities = new WeakMap<LocalNode, object>();
const revisions = new WeakMap<LocalDocument, object>();
const translated = new WeakSet<LocalNode>();

export function rangeIdentity(node: LocalNode): object {
  let identity = identities.get(node);
  if (identity === undefined) identities.set(node, identity = {});
  return identity;
}

export function sameRangeIdentity(before: LocalNode, after: LocalNode): boolean {
  const identity = identities.get(before);
  return identity !== undefined && identities.get(after) === identity;
}

/** Internal: only for clones made by a verified suffix translation. */
export function inheritRangeIdentity(before: LocalNode, after: LocalNode): void {
  identities.set(after, rangeIdentity(before));
  translated.add(after);
}

export function isTranslated(node: LocalNode): boolean {
  return translated.has(node);
}

// A view can skip intermediate Worker replies, e.g. during a React transition.
// Propagate only the generation, not the document. No-op edits in the same
// generation never require another DOM location sweep.
export function recordRangeShift(before: LocalDocument, after: LocalDocument, changed: boolean): void {
  const revision = changed ? {} : revisions.get(before);
  if (revision) revisions.set(after, revision);
}

export function hasRangeShift(document: LocalDocument, previous?: LocalDocument): boolean {
  const revision = revisions.get(document);
  return revision !== undefined && (!previous || revisions.get(previous) !== revision);
}
