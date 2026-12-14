import type { LocalCompileResult } from '../types';
import { createCompilerV2CompileSession as createJsSession } from '../../compiler/frontends/javascript/compile-session';
import type { LocalWorkerCompileSession } from '../../compiler/core/session/worker-session';
import { compilerModule, type CompilerSelection } from './backend';
import { createCompilerV3SessionWithModule, type CompilerV3Stats } from '../../compiler/dispatch/wasm-session';

/** One stable backend per document. A fault replays the current revision in JS. */
export class LocalCompileSession implements LocalWorkerCompileSession {
  readonly supportsDocumentExpressionUpdates = true;
  private readonly selected: ReturnType<typeof createJsSession> | ReturnType<typeof createCompilerV3SessionWithModule>;

  constructor(selection?: CompilerSelection) {
    this.selected = selection?.backend === 'v2'
      ? createJsSession()
      : createCompilerV3SessionWithModule(compilerModule(selection));
  }

  get stats(): Readonly<CompilerV3Stats> {
    const stats = this.selected.stats;
    return { ...stats, backend: stats.backend ?? 'v2' };
  }

  compile(...args: Parameters<LocalWorkerCompileSession['compile']>): LocalCompileResult {
    return this.selected.compile(...args);
  }

  compileShared(...args: Parameters<NonNullable<LocalWorkerCompileSession['compileShared']>>): LocalCompileResult {
    return this.selected.compileShared(...args);
  }

  /** @deprecated Checkpoints are prepared during compilation. */
  get hasPendingPreparation(): boolean { return false; }
  /** @deprecated Checkpoints are prepared during compilation. */
  prepare(): boolean { return false; }
  /** @deprecated Checkpoints are prepared during compilation. */
  async prepareAsync(_signal?: { readonly aborted: boolean }, _yieldTask?: () => Promise<void>): Promise<boolean> {
    return false;
  }

  clear(): void { this.selected.clear(); }
  dispose(): void { this.selected.dispose(); }
}

/** Keep the historical session entry's return type and instanceof contract. */
export function createCompilerV2CompileSession(): LocalCompileSession {
  return new LocalCompileSession({ backend: 'v2' });
}

export function createLocalCompileSession(selection?: CompilerSelection): LocalCompileSession {
  return new LocalCompileSession(selection);
}
