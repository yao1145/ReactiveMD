import type { LocalDocument } from '../types';

// Keep this proof off public documents and transport payloads. Only the
// compiler can establish that a revision changed presentation and ranges.
const revisions = new WeakMap<LocalDocument, object>();

export function markControlRevision(document: LocalDocument): void {
  revisions.set(document, {});
}

export function inheritControlRevision(before: LocalDocument, after: LocalDocument): void {
  const revision = revisions.get(before);
  if (revision) revisions.set(after, revision);
}

export function isControlRevision(document: LocalDocument): boolean {
  return revisions.has(document);
}

export function controlRevisionIdentity(document: LocalDocument): object {
  return revisions.get(document) ?? document;
}

export function sameControlRevision(before: LocalDocument, after: LocalDocument): boolean {
  const revision = revisions.get(before);
  return revision !== undefined && revision === revisions.get(after);
}

