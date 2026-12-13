import { validationEpoch, deferredRetry, needsSession } from './deferred';
import type { coldDefaults } from './preset';
import { readEmbedding } from '../../../local/configuration/embedding';
import type { ColdSyntaxFacts } from './lower';
import { compileLocalWithParser } from '../../core/semantics/compiler-pipeline';
import type { ParsedLocal } from '../../core/syntax/document-parser';
import { compilePlotFormula, implicitGridSize, plotFormulaKind } from '../../../local/evaluation/math/latex';
import { plainCompiledData } from '../../core/publication/compiled-data';
import type { LocalNode } from '../../../local/types';
import { registerMacroFacts } from './macro-phase';
import { staticRuns } from './static-runs';
import { certifiedDisplay } from './display-grammar';

const transformedDisplay = Symbol('transformed-display');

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

export function createAssembly(preset: ReturnType<typeof coldDefaults>) {
  // The independent assembly owns its default embedding identity.
  const options = { ...preset, embedding: readEmbedding(undefined)! };
  async function evaluate(source: string, parsed: ParsedLocal, parserCapabilities: readonly string[],
    cold: ColdSyntaxFacts) {
    const hasMath = parsed.checkpointFacts?.hasDisplayMath || parsed.versionDeclaration?.features?.includes('macros');
    const inspect = hasMath && !cold.displayFormulas.every(certifiedDisplay)
      ? (await import('../../../local/evaluation/math/display')).inspectLocalMathDisplay : undefined;
    // Repeated valid formulas have the same display diagnostics. Keep this
    // set local to the current call; malformed formulas still report at each site.
    const valid = new Set<string>();
    const display = hasMath ? ((formula: string, block = true) => {
      if (!inspect) {
        if (!certifiedDisplay(formula)) throw transformedDisplay;
        return [];
      }
      const key = (block ? 'B' : 'I') + formula;
      if (valid.has(key)) return [];
      const issues = inspect(formula, block);
      if (!issues.length && valid.size < 128) valid.add(key);
      return issues;
    }) : undefined;
    const ready = performance.now();
    const timings: Record<string, number> = {};
    let previous = ready;
    const ownsNodes = parsed.hasAuthorOrDeclarations === false;
    const runs = staticRuns(parsed.nodes);
    const active = runs ? { ...parsed, nodes: runs.members } : parsed;
    if (parsed.versionDeclaration?.features?.includes('macros') && !cold.plan) registerMacroFacts(active, cold);
    const result = compileLocalWithParser(source, undefined, options, () => active, {
      parserCapabilities, display, ownedCheckpointNodes: ownsNodes,
      plotMath: { kind: plotFormulaKind, gridSize: implicitGridSize, compile: compilePlotFormula },
    }, undefined, stage => {
      const now = performance.now();
      if (!stage.endsWith('-start')) timings['core.' + stage] = now - previous;
      previous = now;
    });
    if (runs && result.ok && !runs.publish(result.document)) return;
    const evaluated = performance.now();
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
    return { result: plainCompiledData(result, true, owned), ready, evaluated, timings };
  }
  return {
    async evaluate(...args: Parameters<typeof evaluate>) {
      const epoch = validationEpoch();
      try {
        const candidate = await evaluate(...args);
        if (epoch !== validationEpoch() && await deferredRetry(epoch)) return 'retry' as const;
        return candidate;
      } catch (error) {
        if (await deferredRetry(epoch, error)) return 'retry' as const;
        // A macro expansion or rewrite introduced an unverified formula.
        // Discard this private snapshot and recompile through the full entry.
        if (error !== transformedDisplay && error !== needsSession) throw error;
        return undefined;
      }
    },
  };
}
