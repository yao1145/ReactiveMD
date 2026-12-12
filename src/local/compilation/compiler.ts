/** Public full compiler, backed by the checkpoint grammar. */
import type { LocalCompileOptions, LocalCompileResult } from '../types';
import { plainCompiledData } from '../transport/compiled-data';
import { compileV2 } from '../compiler-v2/compiler';
import { compileObserved } from '../compiler-v2/document-compile';
import { compilerModule, reportBackend, type CompilerInvocation, type CompilerReport } from './backend';
import { CompilerV3Session } from '../compiler-v3';

/** Keep one-shot status, recovery and observer semantics independent of sessions. */
function compileOnce(source: string, options?: LocalCompileOptions, selection?: CompilerInvocation, mark?: (stage: string) => void) {
  const module = compilerModule(selection);
  let fallbackReason: CompilerReport['fallbackReason'] = selection?.backend === 'v2' ? undefined : 'wasm-load';
  if (module) {
    let compiler: CompilerV3Session | undefined;
    try {
      compiler = new CompilerV3Session(module);
      const { result, route } = compiler.compileSingle(source, options, mark);
      reportBackend(selection, { backend: 'v3', route });
      return result;
    } catch {
      fallbackReason = compiler ? 'wasm-session' : 'wasm-init';
      // No partial graph escapes. Replay the original input and capability set.
    } finally {
      compiler?.dispose();
    }
  }
  const result = compileV2(source, options, mark).result;
  reportBackend(selection, { backend: 'v2', route: 'js', ...(fallbackReason && { fallbackReason }) });
  return result;
}

// Keep one compiler-owned snapshot for the default immutable assembly.
// Publication still gives every call independent, mutable plain data.
let lastDefaultCompile: Extract<LocalCompileResult, { ok: true }> | undefined;

/** Compile to plain data that can cross a React Server Component boundary. */
export function compileLocal(source: string, options?: LocalCompileOptions, selection?: CompilerInvocation): LocalCompileResult {
  if (options === undefined && selection === undefined) {
    if (lastDefaultCompile && lastDefaultCompile.document.source === source) {
      return plainCompiledData(lastDefaultCompile);
    }
    const compiled = compileOnce(source);
    lastDefaultCompile = compiled.ok ? compiled : undefined;
    return compiled.ok ? plainCompiledData(compiled) : compiled;
  }
  return compileObserved(options, mark => compileOnce(source, options, selection, mark));
}

export function compileLocalDocument(source: string, options?: LocalCompileOptions, selection?: CompilerInvocation): LocalCompileResult {
  return compileLocal(source, options, selection);
}
