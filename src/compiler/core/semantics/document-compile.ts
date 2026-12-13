/** Document-wide compilation services for the checkpoint compiler and recovery. */
import type { LocalCompileOptions, LocalCompileResult, SourceRange } from '../../../local/types';
import { compileLocalCore, invalidOptionsResult } from './compiler-core';
import { compileTraceStatus } from '../diagnostics/compile-status';
import { createLocalTraceId, emitLocalDiagnostic, emitLocalTrace } from '../../../local/observability-core';
import { plainCompiledData } from '../publication/compiled-data';
import { inspectLocalMathDisplay } from '../../../local/evaluation/math/display';
import { compilePlotFormula, implicitGridSize, plotFormulaKind } from '../../../local/evaluation/math/latex';
import { sanitizeLocalHtmlFragment } from '../../../local/html/html';
import { localCompileOptionsKey, readLocalCompileOptions } from '../../../assemblies/default-options';
import { parseLocal } from '../../../local/parsing/parser';
import type { LocalCompilerCoreServices, LocalTrackedSemanticService, SemanticCacheStats } from './compiler-services';
import type { InlinePlanLookup } from '../../../local/parsing/fast-markdown';
import type { SourceContext } from '../../../local/source/source-context';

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

/** Shared observed-compilation envelope without owning a parser or a cache. */
export function compileObserved(
  options: LocalCompileOptions | undefined,
  compile: (mark?: (stage: string) => void) => LocalCompileResult,
): LocalCompileResult {
  const observer = options?.observer;
  const traceId = observer?.onTrace ? createLocalTraceId() : undefined;
  const started = traceId ? (globalThis.performance?.now() ?? Date.now()) : 0;
  let parseStartedAt: number | undefined;
  let parsedAt: number | undefined;
  let semanticEndedAt: number | undefined;
  const mark = traceId ? (stage: string) => {
    if (stage === 'parse-start') parseStartedAt = globalThis.performance?.now() ?? Date.now();
    if (stage === 'parseMs') parsedAt = globalThis.performance?.now() ?? Date.now();
    if (stage === 'mathDisplayMs') semanticEndedAt = globalThis.performance?.now() ?? Date.now();
  } : undefined;
  if (traceId) emitLocalTrace(observer, { type: 'compile-start', traceId, timestamp: Date.now() });
  const result = compile(mark);
  if (observer?.onDiagnostic) {
    for (const diagnostic of result.diagnostics) emitLocalDiagnostic(observer, diagnostic);
    for (const diagnostic of result.transientDiagnostics ?? []) emitLocalDiagnostic(observer, diagnostic);
  }
  if (traceId) {
    const durationMs = Math.max(0, Math.round((globalThis.performance?.now() ?? Date.now()) - started));
    emitLocalTrace(observer, { type: 'compile-end', traceId, timestamp: Date.now(), status: compileTraceStatus(result), durationMs,
      ...(parseStartedAt === undefined || parsedAt === undefined ? {} : { parseMs: Math.max(0, Math.round(parsedAt - parseStartedAt)) }),
      ...(parsedAt === undefined || semanticEndedAt === undefined ? {} : { semanticMs: Math.max(0, Math.round(semanticEndedAt - parsedAt)) }) });
  }
  return result;
}

/**
 * Authoring diagnostics already depend on document-wide syntax. Keep that
 * narrow entry free of editor checkpoint/session dependencies.
 */
export function compileDocumentForAnalysis(source: string, options?: LocalCompileOptions): LocalCompileResult {
  return compileObserved(options, mark => plainCompiledData(
    compileLocalInternal(source, options, undefined, undefined, mark),
  ));
}
