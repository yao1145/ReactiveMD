import { LocalParseSession } from '../../../local/parsing/parse-session';
import type { LocalCompileOptions, LocalSourcePhase } from '../../../local/types';
import {
  compileRevision, createRevisionSession, createSharedRevisionSession, type CompilerFrontend,
} from '../../core/session/compiler';

export type {
  RevisionResult as CompilerV2Result, RevisionSession as CompilerV2Session,
} from '../../core/session/compiler';

/** Explicit JS builds never import the Wasm loader or its projection strategy. */
export const javascriptFrontend: CompilerFrontend = {
  backend: 'v2',
  document: () => new LocalParseSession(),
};

export function compileV2(source: string, options?: LocalCompileOptions, mark?: (stage: string) => void) {
  return compileRevision(javascriptFrontend, source, options, mark);
}

export function createCompilerV2Session(source: string, options?: LocalCompileOptions) {
  return createRevisionSession(javascriptFrontend, source, options);
}

export function createCompilerV2SharedSession(
  source: string, options?: LocalCompileOptions, preview?: LocalSourcePhase, mark?: (stage: string) => void,
) {
  return createSharedRevisionSession(javascriptFrontend, source, options, preview, mark);
}
