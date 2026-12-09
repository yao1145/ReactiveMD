/** Public full compiler, backed by the checkpoint grammar. */
import type { LocalCompileOptions, LocalCompileResult } from '../types';
import { plainCompiledData } from '../transport/compiled-data';
import { compileV2 } from '../compiler-v2/compiler';
import { compileObserved } from '../compiler-v2/document-compile';

// Keep one compiler-owned snapshot for the default immutable assembly.
// Publication still gives every call independent, mutable plain data.
let lastDefaultCompile: Extract<LocalCompileResult, { ok: true }> | undefined;

/** Compile to plain data that can cross a React Server Component boundary. */
export function compileLocal(source: string, options?: LocalCompileOptions): LocalCompileResult {
  if (options === undefined) {
    if (lastDefaultCompile && lastDefaultCompile.document.source === source) {
      return plainCompiledData(lastDefaultCompile);
    }
    const compiled = compileV2(source).result;
    lastDefaultCompile = compiled.ok ? compiled : undefined;
    return compiled.ok ? plainCompiledData(compiled) : compiled;
  }
  return compileObserved(options, mark => compileV2(source, options, mark).result);
}

export function compileLocalDocument(source: string, options?: LocalCompileOptions): LocalCompileResult {
  return compileLocal(source, options);
}
