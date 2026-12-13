import { expandLocalMacros as expand } from '../../core/semantics/compiler-macros';
import { collectLegacyFences as fences, validateConditionalBranches as branches } from '../../core/semantics/compiler-structure';
import { compileDocumentCapabilities as capabilities } from '../../core/semantics/compiler-capabilities';
import type { ParsedLocal } from '../../core/syntax/document-parser';
import type { LocalNode } from '../../../local/types';
import type { ColdSyntaxFacts } from './lower';

export * from '../../core/semantics/compiler-structure';

// Only for a fresh, one-shot projection. An unknown array (e.g. after an
// embedding rewrite) always goes through the canonical traversals.
type Proof = { noAuthor: boolean; noElse: boolean; noFence: boolean };
const proofs = new WeakMap<LocalNode[], Proof>();
export function registerMacroFacts(parsed: ParsedLocal, cold: ColdSyntaxFacts) {
  proofs.set(parsed.nodes, {
    noAuthor: !cold.hasAuthorContent,
    noElse: parsed.checkpointFacts?.hasElse === false,
    noFence: parsed.checkpointFacts?.hasLegacyFence === false,
  });
}

export function expandLocalMacros(...args: Parameters<typeof expand>) {
  const proof = proofs.get(args[0]);
  const result = expand(...args);
  // Clones retain node kinds, names and attribute keys. Hoisted private
  // arguments and computations cannot create any of these three constructs.
  if (result && proof) proofs.set(result.nodes, proof);
  return result;
}
export function collectLegacyFences(nodes: LocalNode[]) {
  return proofs.get(nodes)?.noFence ? [] : fences(nodes);
}
export function validateConditionalBranches(state: Parameters<typeof branches>[0]) {
  if (!proofs.get(state.nodes)?.noElse) branches(state);
}
export function compileDocumentCapabilities(...args: Parameters<typeof capabilities>) {
  if (!proofs.get(args[0].nodes)?.noAuthor) return capabilities(...args);
}
