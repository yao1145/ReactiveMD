import {
  startLocalCompileWorkerWithSession, type LocalCompileWorkerScope,
  type LocalCompileWorkerControl, type LocalCompileWorkerOptions,
} from '../local/transport/worker-handler';
import { createCompilerV3SessionWithModule, type CompilerV3CompileSession } from './v3-session';

export type { CompilerV3CompileSession, CompilerV3Stats } from './v3-session';

declare const __RMD_V3_WASM__: string;

let compiled: WebAssembly.Module | null | undefined;

function loadModule() {
  if (compiled !== undefined) return compiled;
  try {
    const bytes = Uint8Array.from(atob(__RMD_V3_WASM__), char => char.charCodeAt(0));
    compiled = new WebAssembly.Module(bytes);
  } catch {
    compiled = null;
  }
  return compiled;
}

/** Synchronous opt-in session using the embedded module. */
export function createCompilerV3Session(): CompilerV3CompileSession {
  return createCompilerV3SessionWithModule(loadModule());
}

/** Install the standard full/patch protocol with a shared, embedded Wasm module. */
export function startCompilerV3Worker(
  scope?: LocalCompileWorkerScope, options: LocalCompileWorkerOptions = {},
): LocalCompileWorkerControl {
  return startLocalCompileWorkerWithSession(scope, options, createCompilerV3Session);
}
