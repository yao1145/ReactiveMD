import { DEFAULT_COMPONENT_DEFINITIONS } from '../../presets/default-components';
import { DEFAULT_COMPILER_PRESET, readCompilerConfig } from '../../sdk/compiler-config';
import { readOptionCheck } from '../configuration/options-core';
import { compileLocalWithParser } from '../compilation/compiler-pipeline';
import type { ParsedLocal } from '../compiler-v2/document-parser';
import { compilePlotFormula, implicitGridSize, plotFormulaKind } from '../evaluation/math/latex';
import { plainCompiledData } from '../transport/compiled-data';

// Only used after the Rust block parser accepts a document. Loading remark,
// Lezer or an HTML parser here would make every cold session pay for them.
export function createAssembly(componentConfigKey: string) {
  // This key was computed from the same default assembly at build time.
  // Custom options always take the ordinary validated session route.
  const checked = readOptionCheck(undefined, {
    defaults: DEFAULT_COMPONENT_DEFINITIONS, defaultConfigKey: componentConfigKey,
    preset: DEFAULT_COMPILER_PRESET, readConfig: readCompilerConfig, configKey: config => config.key,
  });
  if (!checked.ok) throw new Error(checked.message);
  const options = checked;
  async function evaluate(source: string, parsed: ParsedLocal, parserCapabilities: readonly string[],
    attrs?: Record<string, string>[]) {
    const inspect = parsed.checkpointFacts?.hasDisplayMath
      ? (await import('../evaluation/math/display')).inspectLocalMathDisplay : undefined;
    // Repeated valid formulas have the same display diagnostics. Keep this
    // set local to the current call; malformed formulas still report at each site.
    const valid = new Set<string>();
    const display = inspect && ((formula: string, block = true) => {
      const key = (block ? 'B' : 'I') + formula;
      if (valid.has(key)) return [];
      const issues = inspect(formula, block);
      if (!issues.length && valid.size < 128) valid.add(key);
      return issues;
    });
    const ready = performance.now();
    const ownsNodes = attrs !== undefined && parsed.hasAuthorOrDeclarations === false;
    const result = compileLocalWithParser(source, undefined, options, () => parsed, {
      parserCapabilities, display, ownedCheckpointNodes: ownsNodes,
      plotMath: { kind: plotFormulaKind, gridSize: implicitGridSize, compile: compilePlotFormula },
    });
    const evaluated = performance.now();
    // Only freshly lowered, unreplaced nodes belong to this one-shot call.
    // Do not normalize attribute maps until all semantic lookups have ended.
    let owned: Set<object> | undefined;
    if (ownsNodes && result.ok && !result.diagnostics.length && result.document.nodes === parsed.nodes) {
      for (const map of attrs) Object.setPrototypeOf(map, Object.prototype);
      owned = new Set([parsed.nodes]);
      const dependencies = result.document.dependencies;
      if (dependencies && Object.getPrototypeOf(dependencies) === Object.prototype) owned.add(dependencies);
    }
    return { result: plainCompiledData(result, true, owned), ready, evaluated };
  }
  return { components: checked.schemaByName, evaluate };
}
