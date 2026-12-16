import { createLocalCompileSession } from '../frontends/javascript/compile-session';
import type { LocalIncrementalStats, LocalWorkerCompileSession } from '../core/session/worker-session';
import { CompilerV3Session } from '../frontends/wasm/index';

export interface CompilerV3Stats extends LocalIncrementalStats {
  readonly backend: 'v2' | 'v3';
  readonly wasm?: {
    readonly accepted: number;
    readonly indexed: number;
    /** Local Markdown reparses for this revision, in UTF-16 source coordinates. */
    readonly fallbackRegions: readonly { readonly start: number; readonly end: number; readonly reason: string }[];
    readonly fallbackCodeUnits: number;
    /** Root syntax blocks retained by the block projector in this invocation. */
    readonly retainedBlocks: number;
    readonly presentationEdits: number;
    readonly reusedRecords: number;
    readonly transferredCodeUnits: number;
    readonly fallbacks: Readonly<Record<string, number>>;
    /** The rejected candidate for this invocation, not a V2 backend switch. */
    readonly latestFallback?: { readonly reason: string; readonly offset: number };
  };
}

export interface CompilerV3CompileSession extends LocalWorkerCompileSession {
  readonly stats: Readonly<CompilerV3Stats>;
  compileShared: NonNullable<LocalWorkerCompileSession['compileShared']>;
}

/** Synchronous session. Each document owns its parser and fallback state. */
export function createCompilerV3SessionWithModule(module: WebAssembly.Module | null): CompilerV3CompileSession {
  let fallbackReason = 'wasm-load';
  let disposed = false;
  function initialize() {
    if (module) {
      try {
        return new CompilerV3Session(module);
      } catch {
        fallbackReason = 'wasm-init';
      }
    }
    return createLocalCompileSession();
  }
  let session = initialize();

  // The transport applies UTF-16 edits before calling the compiler. A
  // failed instance can replay this revision without requesting a new base.
  function run(method: 'compile' | 'compileShared', args: Parameters<typeof session.compileShared>) {
    try {
      return session[method](...args);
    } catch (error) {
      if (disposed || !(session instanceof CompilerV3Session)) throw error;
      session.dispose();
      fallbackReason = 'wasm-session';
      session = createLocalCompileSession();
      return session[method](...args);
    }
  };
  return {
    supportsDocumentExpressionUpdates: true,
    compile: (...args) => run('compile', args),
    compileShared: (...args) => run('compileShared', args),
    get stats(): CompilerV3Stats {
      return session instanceof CompilerV3Session
        ? { ...session.stats, backend: 'v3', wasm: session.backendStats }
        : { ...session.stats, backend: 'v2', fallbackReason };
    },
    clear: () => session.clear(),
    dispose() {
      disposed = true;
      session.dispose();
    },
  };
}
