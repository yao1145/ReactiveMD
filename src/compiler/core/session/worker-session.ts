import type { LocalCompileOptions, LocalCompileResult, LocalSourcePhase } from '../../../local/types';
import type { LocalParseSession } from '../../../local/parsing/parse-session';
import type { SemanticCacheStats } from '../semantics/compiler-services';
import type { SemanticTaskStats } from '../semantics/semantic-graph';

export interface LocalIncrementalStats {
  /** Selected compiler for workers that support backend selection. */
  backend?: 'v2' | 'v3';
  /** Per-revision work, distinct from the session's selected backend. */
  route?: 'rust-blocks' | 'rust-hybrid' | 'rust-index' | 'shared-edit' | 'presentation' | 'cached' | 'js' | 'precompiled';
  mode: 'full' | 'incremental' | 'cached' | 'streaming';
  totalBlocks: number;
  compiledBlocks: number;
  reusedBlocks: number;
  compiledCharacters: number;
  fallbackReason?: string;
  /** Rejected syntax candidate in this invocation; the session can remain V3. */
  syntaxFallback?: { readonly reason: string; readonly offset: number };
  /** UTF-16 length delegated to the shared grammar in a hybrid revision. */
  fallbackCodeUnits?: number;
  /** Reason for opening or reconfiguring a revision session, when tracked. */
  sessionReason?: 'initial' | 'declarations' | 'options' | 'invalid-options' | 'observer';
  /** Block-index construction attempts during a call when tracked by the session. */
  cacheBuilds?: number;
  sharedNodes?: number;
  semantic?: SemanticCacheStats;
  /** Tasks executed or reused during the semantic pass, independently of parser scope. */
  semanticTasks?: SemanticTaskStats;
  parse?: Readonly<LocalParseSession['stats']>;
  stages?: Readonly<Record<string, number>>;
}

/**
 * Session surface the compile worker drives, including custom host sessions.
 * Kept free of transport imports so narrow session declarations stay clean.
 */
export interface LocalWorkerCompileSession {
  /** Accept declaration-only option changes without clearing authored syntax. */
  readonly supportsDocumentExpressionUpdates?: boolean;
  compile(source: string, options?: LocalCompileOptions, phase?: LocalSourcePhase): LocalCompileResult;
  /** Compiler-owned persistent result; internal callers treat it as read-only. */
  compileShared?(source: string, options?: LocalCompileOptions, phase?: LocalSourcePhase, collectPerformance?: boolean): LocalCompileResult;
  /** Resolves before the first full request can use an asynchronous backend. */
  readonly ready?: Promise<void>;
  /** False for sessions that do not need any background index preparation. */
  readonly hasPendingPreparation?: boolean;
  prepareAsync?(
    signal?: { readonly aborted: boolean },
    yieldTask?: () => Promise<void>,
  ): Promise<boolean>;
  readonly stats: Readonly<LocalIncrementalStats>;
  clear(): void;
  dispose(): void;
}
