import { validationEpoch, deferredRetry, needsSession } from './deferred';
import type { SinglePassDefaults } from '../../core/session/compiler';
import { readEmbedding } from '../../../local/configuration/embedding';
import type { ColdSyntaxFacts } from './lower';
import { evaluateOneShot } from './one-shot-semantics';
import type { ParsedLocal } from '../../core/syntax/document-parser';
import { registerMacroFacts } from './macro-phase';
import { certifiedDisplay } from './display-grammar';

const transformedDisplay = Symbol('transformed-display');

export function createAssembly(preset: SinglePassDefaults) {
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
    let evaluated = ready;
    const result = evaluateOneShot(source, parsed, options, cold, { parserCapabilities, display }, {
      registerMacroFacts,
      mark(stage) {
        const now = performance.now();
        if (!stage.endsWith('-start')) timings['core.' + stage] = now - previous;
        previous = now;
      },
      beforePublish() { evaluated = performance.now(); },
    });
    return result && { result, ready, evaluated, timings };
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
