import { SharedCompileSession } from '../../core/session/compile-session';
import { javascriptFrontend } from './compiler';

/** A session pinned to JavaScript, including Worker fallback after a Wasm fault. */
export class LocalCompileSession extends SharedCompileSession {
  protected readonly frontend = javascriptFrontend;
}

export function createLocalCompileSession(): LocalCompileSession {
  return new LocalCompileSession();
}

export const createCompilerV2CompileSession = createLocalCompileSession;
