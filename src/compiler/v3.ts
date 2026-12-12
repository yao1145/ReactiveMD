import {
  startLocalCompileWorkerWithSession, type LocalCompileWorkerScope,
  type LocalCompileWorkerControl, type LocalCompileWorkerOptions,
} from '../local/transport/worker-handler';
import { createLocalCompileSession } from '../local/compilation/dispatch';
import type { CompilerV3CompileSession } from './v3-session';

export type { CompilerV3CompileSession, CompilerV3Stats } from './v3-session';

/** Explicit spelling of the synchronous, Wasm-first session. */
export function createCompilerV3Session(): CompilerV3CompileSession {
  return createLocalCompileSession({ backend: 'v3' });
}

/** Install the standard full/patch protocol with a shared, embedded Wasm module. */
export function startCompilerV3Worker(
  scope?: LocalCompileWorkerScope, options: LocalCompileWorkerOptions = {},
): LocalCompileWorkerControl {
  return startLocalCompileWorkerWithSession(scope, options, createCompilerV3Session);
}
