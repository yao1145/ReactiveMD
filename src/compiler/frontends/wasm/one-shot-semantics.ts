import { compileLocalWithParser } from '../../core/semantics/compiler-pipeline';
import type { LocalCompilerCoreServices } from '../../core/semantics/compiler-services';
import type { SinglePassDefaults } from '../../core/session/compiler';
import type { ParsedLocal } from '../../core/syntax/document-parser';
import { plainCompiledData } from '../../core/publication/compiled-data';
import { compilePlotFormula, implicitGridSize, plotFormulaKind } from '../../../local/evaluation/math/latex';
import type { LocalNode } from '../../../local/types';
import type { ColdSyntaxFacts } from './lower';
import { staticRuns } from './static-runs';

// Expansion and declaration stripping retain the fresh AST or clone its
// records. No plugin or editor owns these nodes. Only attrs can have a null
// prototype; macro scopes and source ranges are ordinary records.
function normalizeNodes(nodes: LocalNode[]): boolean {
  for (const node of nodes) {
    if (node.fallback || node.synthetic || node.type === 'hostComponent') return false;
    if (node.attrs && Object.getPrototypeOf(node.attrs) === null) {
      if (!Object.isExtensible(node.attrs)) return false;
      Object.setPrototypeOf(node.attrs, Object.prototype);
    }
    if (node.children && !normalizeNodes(node.children)) return false;
  }
  return true;
}

/** The SDK provides synchronous services. The cold experiment loads them on
 * demand first; evaluation, budget checks and publication are otherwise shared. */
export function evaluateOneShot(
  source: string, parsed: ParsedLocal, options: SinglePassDefaults, cold: ColdSyntaxFacts,
  services: LocalCompilerCoreServices,
  hooks?: {
    registerMacroFacts(parsed: ParsedLocal, cold: ColdSyntaxFacts): void;
    mark(stage: string): void;
    beforePublish(): void;
  },
) {
  const ownsNodes = parsed.hasAuthorOrDeclarations === false;
  const runs = staticRuns(parsed.nodes);
  const active = runs ? { ...parsed, nodes: runs.members } : parsed;
  if (parsed.versionDeclaration?.features?.includes('macros') && !cold.plan) hooks?.registerMacroFacts(active, cold);
  const result = compileLocalWithParser(source, undefined, options, () => active, {
    ...services, ownedCheckpointNodes: ownsNodes,
    plotMath: { kind: plotFormulaKind, gridSize: implicitGridSize, compile: compilePlotFormula },
  }, undefined, hooks?.mark);
  if (runs && result.ok && !runs.publish(result.document)) return;
  hooks?.beforePublish();
  // Only freshly lowered, unreplaced nodes belong to this one-shot call.
  // Do not normalize attribute maps until all semantic lookups have ended.
  let owned: Set<object> | undefined;
  if (result.ok && !result.diagnostics.length) {
    const { nodes, dependencies } = result.document;
    owned = new Set();
    if (ownsNodes && nodes === parsed.nodes) {
      for (const map of cold.ownedAttrs) Object.setPrototypeOf(map, Object.prototype);
      owned.add(nodes);
    } else if (normalizeNodes(nodes)) owned.add(nodes);
    // The dependency writer already freezes every string-array value.
    if (dependencies) {
      const published = Object.getPrototypeOf(dependencies) === null
        ? Object.freeze({ ...dependencies }) : dependencies;
      result.document.dependencies = published;
      owned.add(published);
    }
  }
  // Built-in definitions came from this build's frozen snapshot.
  if (result.ok && result.document.componentDefinitions) {
    (owned ??= new Set()).add(result.document.componentDefinitions);
  }
  return plainCompiledData(result, true, owned);
}
