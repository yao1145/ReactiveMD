import type { LocalCompileOptions, LocalCompileResult, LocalSourcePhase } from '../../types';
import type { LocalIncrementalStats } from './incremental';

/**
 * Session surface the compile worker drives; both shipped sessions satisfy it.
 * Kept free of transport imports so narrow session declarations stay clean.
 */
export interface LocalWorkerCompileSession {
  compile(source: string, options?: LocalCompileOptions, phase?: LocalSourcePhase): LocalCompileResult;
  /** Compiler-owned persistent result; internal callers treat it as read-only. */
  compileShared?(source: string, options?: LocalCompileOptions, phase?: LocalSourcePhase, collectPerformance?: boolean): LocalCompileResult;
  prepareAsync?(
    signal?: { readonly aborted: boolean },
    yieldTask?: () => Promise<void>,
  ): Promise<boolean>;
  readonly stats: Readonly<LocalIncrementalStats>;
  clear(): void;
  dispose(): void;
}
