import type { LocalDocument, LocalNode } from '../types';

interface PresentationRevision {
  readonly identity: object;
  /** Anchor and footnote projections survive ordinary prose edits. */
  readonly projection: object;
  // For stock nested controls, the node that last changed each rendered root.
  readonly roots?: readonly LocalNode[];
  /** Root objects for built-in views that do not expose source positions. */
  readonly renderRoots?: LocalNode[];
}

/** Shared results with unchanged runtime metadata and canonical node IDs. */
const revisions = new WeakMap<LocalDocument, PresentationRevision>();

export function markPresentationRevision(document: LocalDocument, trackRoots: boolean): void {
  revisions.set(document, { identity: {}, projection: {}, roots: trackRoots ? document.nodes : undefined });
}

export function inheritDocumentPresentation(before: LocalDocument, after: LocalDocument, replacement?: LocalNode): void {
  const revision = revisions.get(before);
  if (!revision) return;
  const previous = revision.renderRoots ?? before.nodes;
  let renderRoots = previous;
  if (replacement) {
    renderRoots = previous.slice();
    renderRoots[after.nodes.indexOf(replacement)] = replacement;
  }
  const projection = !replacement || replacement.type === 'paragraph' || replacement.type === 'code'
    || replacement.type === 'table' ? revision.projection : {};
  revisions.set(after, { identity: revision.identity, projection, renderRoots });
}

export function inheritPresentationRevision(before: LocalDocument, after: LocalDocument, changedRoot?: number): void {
  const revision = revisions.get(before);
  if (!revision) return;
  if (revision.roots && changedRoot !== undefined) {
    const roots = revision.roots.slice();
    roots[changedRoot] = after.nodes[changedRoot];
    revisions.set(after, { ...revision, roots });
  } else {
    revisions.set(after, { identity: revision.identity, projection: {} });
  }
}

export function presentationRevision(document: LocalDocument): PresentationRevision | undefined {
  return revisions.get(document);
}

export function samePresentationRevision(before: LocalDocument, after: LocalDocument): boolean {
  const previous = revisions.get(before);
  return previous !== undefined && previous.identity === revisions.get(after)?.identity;
}
