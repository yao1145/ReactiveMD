import {
  startLocalCompileWorkerWithSession, type LocalCompileWorkerScope,
  type LocalCompileWorkerControl, type LocalCompileWorkerOptions,
} from './transport/worker-handler';
import type { LocalWorkerCompileSession } from './core/session/worker-session';
import { createCompilerV3SessionWithModule, type CompilerV3CompileSession } from './v3-session';

export { createCompilerV3SessionWithModule };
export type { CompilerV3CompileSession, CompilerV3Stats } from './v3-session';

declare const __RMD_V3_INTEGRITY__: string;

/** Only fetch host-selected assets. A mismatched or unavailable build selects JS. */
export async function loadCompilerV3Module(
  url: URL | string, signal?: AbortSignal,
): Promise<WebAssembly.Module | null> {
  try {
    const response = await fetch(url, { integrity: __RMD_V3_INTEGRITY__, signal });
    if (!response.ok) return null;
    const type = response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();
    if (type === 'application/wasm' && typeof WebAssembly.compileStreaming === 'function') {
      return await WebAssembly.compileStreaming(response);
    }
    return await WebAssembly.compile(await response.arrayBuffer());
  } catch {
    return null;
  }
}

function deferredSession(module: Promise<WebAssembly.Module | null>): LocalWorkerCompileSession {
  let selected: CompilerV3CompileSession | undefined;
  let disposed = false;
  const ready = module.then(value => {
    if (!disposed) selected = createCompilerV3SessionWithModule(value);
  });
  return {
    get ready() { return selected ? undefined : ready; },
    get stats() { return selected!.stats; },
    compile: (...args) => selected!.compile(...args),
    supportsDocumentExpressionUpdates: true,
    compileShared: (...args) => selected!.compileShared(...args),
    clear: () => selected?.clear(),
    dispose() {
      disposed = true;
      selected?.dispose();
      selected = undefined;
    },
  };
}

/** Install the transport immediately; one verified download serves every document. */
export function startExternalCompilerV3Worker(
  url: URL | string, scope?: LocalCompileWorkerScope, options: LocalCompileWorkerOptions = {},
): LocalCompileWorkerControl {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  const module = loadCompilerV3Module(url, controller.signal).finally(() => clearTimeout(timeout));
  return startLocalCompileWorkerWithSession(scope, options,
    () => deferredSession(module), () => controller.abort());
}
