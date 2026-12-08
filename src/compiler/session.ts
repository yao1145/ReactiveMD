/**
 * Incremental compile session entry.
 *
 * `reactive-md/compiler/session` exposes the stateful compile path for hosts
 * that keep one session per document: compile a snapshot, reuse unchanged
 * Markdown blocks across edits and dispose the session when the document goes
 * away. The session owns parser caches and the standard compile assembly, but
 * it creates no Worker, loads no React, theme implementation, CSS, or authoring
 * service/catalog modules, and performs no DOM access. The standard assembly
 * may carry preset authoring data such as localized titles and insertion text.
 *
 * This facade re-exports the existing implementation. It adds no logic and
 * does not depend on `reactive-md/compiler`, `reactive-md/compiler/standard`,
 * `reactive-md/authoring` or the root entry.
 */
export { createLocalCompileSession, LocalCompileSession } from '../local/compilation/session/incremental';
export type { LocalIncrementalStats } from '../local/compilation/session/incremental';
/**
 * Experimental worker session: V2 parser first, incremental V1 fallback for
 * syntax V2 has not migrated. Pass as `createSession` to
 * `startLocalCompileWorker` from `reactive-md`.
 */
export { createCompilerV2CompileSession } from '../local/compiler-v2/compile-session';
export type { LocalWorkerCompileSession } from '../local/compilation/session/worker-session';
export { localCompileOptionsKey } from '../assemblies/default-options';
export { localCompileCacheKey, type LocalCompileCacheKeyOptions } from '../assemblies/compile-cache-key';
