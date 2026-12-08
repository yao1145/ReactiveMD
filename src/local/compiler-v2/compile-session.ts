import { createLocalCompileSession, type LocalIncrementalStats } from '../compilation/session/incremental';
import { sourceChange } from '../source/source-change';
import { plainCompiledData } from '../transport/compiled-data';
import type { LocalWorkerCompileSession } from '../compilation/session/worker-session';
import type { LocalCompileOptions, LocalCompileResult, LocalSourcePhase } from '../types';
import { createCompilerV2SharedSession, type CompilerV2Result, type CompilerV2Session } from './compiler';

type SupportedResult = Extract<CompilerV2Result, { supported: true }>;

function statsOf(compiled: SupportedResult): LocalIncrementalStats {
  const { parsedSpans, reusedSpans, scannedCodeUnits } = compiled.work;
  return {
    mode: parsedSpans === 0 ? 'cached' : reusedSpans > 0 ? 'incremental' : 'full',
    totalBlocks: parsedSpans + reusedSpans,
    compiledBlocks: parsedSpans,
    reusedBlocks: reusedSpans,
    compiledCharacters: scannedCodeUnits,
  };
}

/** The phase declared on the options object; anything else keeps legacy semantics. */
function declaredPhase(options: LocalCompileOptions | undefined): LocalSourcePhase | undefined {
  try {
    const value = (options as { sourcePhase?: unknown } | undefined)?.sourcePhase;
    return value === 'streaming' || value === 'final' ? value : undefined;
  } catch {
    return undefined;
  }
}

function recovered(result: Extract<LocalCompileResult, { ok: true }>): boolean {
  return Object.hasOwn(result, 'recoveries') && result.recoveries !== undefined;
}

/**
 * Worker session that compiles through the V2 parser and falls back to the
 * incremental V1 session for syntax V2 has not migrated yet (or for snapshots
 * V2 declines, such as streaming and traced compiles).
 */
export function createCompilerV2CompileSession(): LocalWorkerCompileSession {
  let parser: CompilerV2Session | undefined;
  let parsedSource = '';
  let fallback: ReturnType<typeof createLocalCompileSession> | undefined;
  let disposed = false;
  let lastStats: LocalIncrementalStats = {
    mode: 'full', totalBlocks: 0, compiledBlocks: 0, reusedBlocks: 0, compiledCharacters: 0,
  };

  /** `null` means "not handled by V2"; the caller compiles through V1. */
  function compileV2(source: string, options?: LocalCompileOptions): LocalCompileResult | null {
    // Host callbacks cannot cross the worker boundary, but a direct caller may
    // still attach an observer; tracing only exists on the V1 pipeline.
    if (options?.observer !== undefined) return null;
    let compiled: CompilerV2Result;
    try {
      if (parser === undefined) {
        parser = createCompilerV2SharedSession(source, options);
        parsedSource = source;
        compiled = parser.compile();
      } else if (parsedSource === source) {
        compiled = parser.compile();
      } else {
        const edit = sourceChange(parsedSource, source);
        parsedSource = source;
        compiled = parser.edit(edit.from, edit.oldTo, source.slice(edit.from, edit.newTo));
      }
    } catch {
      // A session in an unknown state must not poison later revisions.
      parser = undefined;
      return null;
    }
    if (!compiled.supported) return null;
    lastStats = statsOf(compiled);
    return compiled.result;
  }

  function compileResult(source: string, options?: LocalCompileOptions, phase?: LocalSourcePhase): LocalCompileResult {
    if (disposed) throw new Error('Local compile session is disposed');
    const declared = phase === undefined ? declaredPhase(options) : phase;
    // An unspecified phase keeps the historical legacy-final semantics; only
    // streaming snapshots and unmigrated syntax reach the V1 fallback.
    if (declared === undefined || declared === 'final') {
      const compiled = compileV2(source, options);
      if (compiled !== null) {
        // Legacy calls keep the historical result shape without a status field.
        if (declared === undefined) return compiled;
        return compiled.ok
          ? { ...compiled, status: recovered(compiled) ? 'recovered' : 'valid' }
          : { ...compiled, status: 'failed' };
      }
    }
    fallback ??= createLocalCompileSession();
    const result = fallback.compileShared(source, options, phase);
    lastStats = fallback.stats;
    return result;
  }

  return {
    compile(source, options, phase) {
      return plainCompiledData(compileResult(source, options, phase));
    },
    compileShared(source, options, phase) {
      return compileResult(source, options, phase);
    },
    get stats() {
      return { ...lastStats };
    },
    clear() {
      parser = undefined;
      parsedSource = '';
      fallback?.dispose();
      fallback = undefined;
    },
    dispose() {
      disposed = true;
      parser = undefined;
      try {
        fallback?.dispose();
      } catch {
        /* a disposed session is already unusable */
      }
      fallback = undefined;
    },
  };
}
