import type { LocalDocument } from '../../../local/types';
import type { ParsedLocal } from './document-parser';

// A publication identifies one immutable source/options revision. Never put
// the unexpanded tree on the wire or match snapshots by source text alone.
const snapshots = new WeakMap<LocalDocument, ParsedLocal>();

export function retainMacroSyntax(document: LocalDocument, parsed: ParsedLocal): void {
  if (parsed.versionDeclaration?.features?.includes('macros')
    && !parsed.diagnostics.length && !parsed.recoveries?.length) {
    snapshots.set(document, parsed);
  }
}

export function macroSyntax(document: LocalDocument): ParsedLocal | undefined {
  return snapshots.get(document);
}
