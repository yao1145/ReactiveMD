import type { LocalDocument, LocalNode } from '../types';

interface PresentationRevision {
  readonly identity: object;
  // For stock nested controls, the node that last changed each rendered root.
  readonly roots?: readonly LocalNode[];
}

/** Shared results with unchanged runtime metadata and canonical node IDs. */
const revisions = new WeakMap<LocalDocument, PresentationRevision>();

export function markPresentationRevision(document: LocalDocument, trackRoots: boolean): void {
  revisions.set(document, { identity: {}, roots: trackRoots ? document.nodes : undefined });
}

export function inheritPresentationRevision(before: LocalDocument, after: LocalDocument, changedRoot?: number): void {
  const revision = revisions.get(before);
  if (!revision) return;
  if (revision.roots && changedRoot !== undefined) {
    const roots = revision.roots.slice();
    roots[changedRoot] = after.nodes[changedRoot];
    revisions.set(after, { ...revision, roots });
  } else {
    revisions.set(after, revision);
  }
}

export function presentationRevision(document: LocalDocument): PresentationRevision | undefined {
  return revisions.get(document);
}

export function samePresentationRevision(before: LocalDocument, after: LocalDocument): boolean {
  const previous = revisions.get(before);
  return previous !== undefined && previous.identity === revisions.get(after)?.identity;
}
