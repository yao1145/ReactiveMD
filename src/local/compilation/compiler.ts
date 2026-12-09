/** Public full compiler, backed by the checkpoint grammar. */
import type { LocalCompileOptions, LocalCompileResult } from '../types';
import { compileTraceStatus } from './compile-status';
import { plainCompiledData } from '../transport/compiled-data';
import { compileV2 } from '../compiler-v2/compiler';
import { createLocalTraceId, emitLocalDiagnostic, emitLocalTrace } from '../observability-core';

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
  const observer = options?.observer;
  const traceId = observer?.onTrace ? createLocalTraceId() : undefined;
  const started = traceId ? (globalThis.performance?.now() ?? Date.now()) : 0;
  let parseStartedAt: number | undefined;
  let parsedAt: number | undefined;
  let semanticEndedAt: number | undefined;
  const mark = traceId ? (stage: string) => {
    if (stage === 'parse-start') parseStartedAt = globalThis.performance?.now() ?? Date.now();
    if (stage === 'parseMs') parsedAt = globalThis.performance?.now() ?? Date.now();
    if (stage === 'mathDisplayMs') semanticEndedAt = globalThis.performance?.now() ?? Date.now();
  } : undefined;
  if (traceId) emitLocalTrace(observer, { type: 'compile-start', traceId, timestamp: Date.now() });
  const result = compileV2(source, options, mark).result;
  if (observer?.onDiagnostic) {
    for (const diagnostic of result.diagnostics) emitLocalDiagnostic(observer, diagnostic);
    for (const diagnostic of result.transientDiagnostics ?? []) emitLocalDiagnostic(observer, diagnostic);
  }
  if (traceId) {
    const durationMs = Math.max(0, Math.round((globalThis.performance?.now() ?? Date.now()) - started));
    emitLocalTrace(observer, { type: 'compile-end', traceId, timestamp: Date.now(), status: compileTraceStatus(result), durationMs,
      ...(parseStartedAt === undefined || parsedAt === undefined ? {} : { parseMs: Math.max(0, Math.round(parsedAt - parseStartedAt)) }),
      ...(parsedAt === undefined || semanticEndedAt === undefined ? {} : { semanticMs: Math.max(0, Math.round(semanticEndedAt - parsedAt)) }) });
  }
  return result;
}

export function compileLocalDocument(source: string, options?: LocalCompileOptions): LocalCompileResult {
  return compileLocal(source, options);
}
