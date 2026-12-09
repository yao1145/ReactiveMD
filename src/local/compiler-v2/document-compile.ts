/** Document-wide compilation services for the checkpoint compiler and recovery. */
import type { LocalCompileOptions, LocalCompileResult, SourceRange } from '../types';
import { compileLocalCore, invalidOptionsResult } from '../compilation/compiler-core';
import { inspectLocalMathDisplay } from '../evaluation/math/display';
import { compilePlotFormula, implicitGridSize, plotFormulaKind } from '../evaluation/math/latex';
import { sanitizeLocalHtmlFragment } from '../html/html';
import { localCompileOptionsKey, readLocalCompileOptions } from '../../assemblies/default-options';
import { parseLocal } from '../parsing/parser';
import type { LocalCompilerCoreServices, LocalTrackedSemanticService, SemanticCacheStats } from '../compilation/compiler-services';
import type { InlinePlanLookup } from '../parsing/fast-markdown';
import type { SourceContext } from '../source/source-context';

/** Compiler-owned capture for editor sessions. Callers must copy before publishing. */
export interface LocalCompilerServices {
  parser?: {parse(source:string,options?:LocalCompileOptions,context?:SourceContext,rowPlans?:InlinePlanLookup,literalRanges?:readonly SourceRange[]):ReturnType<typeof parseLocal>};
  semantic?: LocalTrackedSemanticService;
  /**
   * Per-row inline plans from the previous revision. Checked before the
   * session LRU so large sequential row blocks cannot thrash it.
   */
  rowPlans?: InlinePlanLookup;
}
export function compileLocalTracked(
  source: string,
  options?: LocalCompileOptions,
  services?:LocalCompilerServices,
  literalRanges?: readonly SourceRange[],
  collectPerformance = false,
): {
  result: LocalCompileResult; parsed?: ReturnType<typeof parseLocal>;
  semantic?:SemanticCacheStats; timings:Record<string,number>;
} {
  let parsed: ReturnType<typeof parseLocal> | undefined;
  const now=()=>globalThis.performance?.now?.()??Date.now();
  const started=now(),timings:Record<string,number>={};let previous=started;
  let parsedAt: number | undefined;
  const mark = (name: string) => {
    if (name === 'parse-start') {
      if (collectPerformance) previous = now();
      return;
    }
    const time = now();
    timings[name] = time - previous;
    previous = time;
    if (collectPerformance && name === 'parseMs') parsedAt = time;
    if (parsedAt !== undefined && name === 'mathDisplayMs') timings.semanticMs = time - parsedAt;
  };
  services?.semantic?.begin(localCompileOptionsKey(options));
  const result = compileLocalInternal(source, options, tree => { parsed = tree; },services,mark,literalRanges);
  timings.totalMs=now()-started;
  return { result, parsed, ...(services?.semantic?{semantic:services.semantic.stats}:{}),timings };
}

/** Install the full compiler capabilities and reuse display checks when a session supplies a cache. */
function coreServices(services?: LocalCompilerServices): LocalCompilerCoreServices {
  return {
    ...(services?.parser ? { parser: services.parser } : {}),
    ...(services?.semantic ? { semantic: services.semantic } : {}),
    ...(services?.rowPlans ? { rowPlans: services.rowPlans } : {}),
    display: services?.semantic
      ? (source, block) => services.semantic!.display(source, block)
      : inspectLocalMathDisplay,
    htmlFragment: sanitizeLocalHtmlFragment,
    plotMath: { kind: plotFormulaKind, gridSize: implicitGridSize, compile: compilePlotFormula },
  };
}

function compileLocalInternal(
  source: string,
  options?: LocalCompileOptions,
  capture?: (tree: ReturnType<typeof parseLocal>) => void,
  services?:LocalCompilerServices,
  mark?:(name:string)=>void,
  literalRanges?: readonly SourceRange[],
): LocalCompileResult {
  const optionCheck = readLocalCompileOptions(options);
  if (!optionCheck.ok) return invalidOptionsResult(optionCheck);
  return compileLocalCore(source, options, optionCheck, coreServices(services), capture, mark, literalRanges);
}
