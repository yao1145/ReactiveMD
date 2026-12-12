import { createCompilerV2CompileSession } from '../local/compiler-v2/compile-session';
import {
  startLocalCompileWorkerWithSession, type LocalCompileWorkerScope,
  type LocalCompileWorkerControl, type LocalCompileWorkerOptions,
} from '../local/transport/worker-handler';

export { createCompilerV2CompileSession };

/** Explicit compatibility entry. No bundled Wasm, even in a dedicated Worker. */
export function startCompilerV2Worker(
  scope?: LocalCompileWorkerScope, options: LocalCompileWorkerOptions = {},
): LocalCompileWorkerControl {
  return startLocalCompileWorkerWithSession(scope, options, createCompilerV2CompileSession);
}
