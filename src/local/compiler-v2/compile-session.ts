import { localCompileOptionsKey, readLocalCompileOptions } from '../../assemblies/default-options';
import type { LocalIncrementalStats } from '../compilation/session/incremental';
import { invalidSourcePhaseResult, optionSourcePhase, readSourcePhase, withFinalStatus } from '../compilation/session/source-phase';
import type { LocalWorkerCompileSession } from '../compilation/session/worker-session';
import { sourceChange } from '../source/source-change';
import { plainCompiledData } from '../transport/compiled-data';
import type { LocalCompileOptions, LocalCompileResult, LocalSourcePhase } from '../types';
import { createCompilerV2SharedSession, type CompilerV2Session } from './compiler';

interface Snapshot {
  readonly parser: CompilerV2Session;
  readonly key: string;
  readonly observer: LocalCompileOptions['observer'];
  source: string;
  result?: LocalCompileResult;
  blocks: number;
}

const emptyStats: LocalIncrementalStats = {
  mode: 'full', totalBlocks: 0, compiledBlocks: 0, reusedBlocks: 0, compiledCharacters: 0,
};

/** One V2 syntax session per document, with independent streaming and final revisions. */
export function createCompilerV2CompileSession(): LocalWorkerCompileSession & {
  compileShared(source: string, options?: LocalCompileOptions, phase?: LocalSourcePhase): LocalCompileResult;
} {
  let final: Snapshot | undefined;
  let streaming: Snapshot | undefined;
  let disposed = false;
  let lastStats = emptyStats;

  function compileShared(source: string, options?: LocalCompileOptions, phase?: LocalSourcePhase): LocalCompileResult {
    if (disposed) throw new Error('Local compile session is disposed');
    if (phase !== undefined && readSourcePhase(phase) === undefined) return invalidSourcePhaseResult();

    const optionPhase = optionSourcePhase(options);
    const effective = phase ?? optionPhase;
    const isStreaming = effective === 'streaming';
    const adjusted = effective === 'final' && optionPhase === 'streaming'
      ? { ...options, sourcePhase: 'final' as const }
      : options;
    // Validate before checking a semantic cache key. For example, unknown
    // limit names are absent from that key but still produce diagnostics.
    const cacheable = typeof source === 'string' && (adjusted === undefined || readLocalCompileOptions(adjusted).ok);
    const key = cacheable ? localCompileOptionsKey(adjusted) : '';
    const observer = adjusted?.observer;
    let snapshot = cacheable ? (isStreaming ? streaming : final) : undefined;
    if (!snapshot || snapshot.key !== key || snapshot.observer !== observer) {
      snapshot = {
        source, key, observer, blocks: 0,
        parser: createCompilerV2SharedSession(source, adjusted, effective ?? 'final'),
      };
    } else if (snapshot.source === source && snapshot.result?.ok) {
      const blocks = snapshot.blocks;
      lastStats = { mode: isStreaming ? 'streaming' : 'cached', totalBlocks: blocks,
        compiledBlocks: 0, reusedBlocks: isStreaming ? 0 : blocks, compiledCharacters: 0 };
      return withFinalStatus(snapshot.result, effective);
    }

    let compiled;
    try {
      if (snapshot.source === source) compiled = snapshot.parser.compile();
      else {
        const edit = sourceChange(snapshot.source, source);
        compiled = snapshot.parser.edit(edit.from, edit.oldTo, source.slice(edit.from, edit.newTo));
        snapshot.source = source;
      }
    } catch (error) {
      if (isStreaming) streaming = undefined;
      else final = undefined;
      throw error;
    }
    if (cacheable) {
      if (isStreaming) streaming = snapshot;
      else final = snapshot;
    }

    const { parsedSpans, reusedSpans, scannedCodeUnits } = compiled.work;
    snapshot.result = compiled.result;
    snapshot.blocks = parsedSpans + reusedSpans;
    lastStats = {
      mode: isStreaming ? 'streaming' : parsedSpans === 0 && scannedCodeUnits === 0
        ? 'cached' : reusedSpans > 0 ? 'incremental' : 'full',
      totalBlocks: snapshot.blocks,
      compiledBlocks: parsedSpans,
      reusedBlocks: isStreaming ? 0 : reusedSpans,
      compiledCharacters: scannedCodeUnits,
    };
    return withFinalStatus(compiled.result, effective);
  }

  function clear(): void {
    final = streaming = undefined;
    lastStats = emptyStats;
  }

  return {
    compile: (source, options, phase) => plainCompiledData(compileShared(source, options, phase)),
    compileShared,
    get stats() { return { ...lastStats }; },
    clear,
    dispose() {
      clear();
      disposed = true;
    },
  };
}
