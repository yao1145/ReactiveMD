/** Host policy, not document syntax. Do not include this in IR/config hashes. */
export type CompilerBackend = 'auto' | 'v2' | 'v3';
export interface CompilerReport {
  /** Selected backend and the work done for this revision are distinct. */
  readonly backend: 'v2' | 'v3';
  readonly route: 'rust-blocks' | 'rust-hybrid' | 'rust-index' | 'js';
  readonly fallbackReason?: 'wasm-load' | 'wasm-init' | 'wasm-session';
  /** Syntax fallback does not imply a V2 backend switch. Offset is UTF-16. */
  readonly syntaxFallback?: { readonly reason: string; readonly offset: number };
  /** UTF-16 length delegated to the shared grammar in a hybrid revision. */
  readonly fallbackCodeUnits?: number;
}

export interface CompilerSelection {
  /** auto (default) and v3 try the bundled Wasm; v2 never instantiates it. */
  readonly backend?: CompilerBackend;
}

/** Single-pass APIs expose work without adding transport fields to the IR. */
export interface CompilerInvocation extends CompilerSelection {
  readonly onBackend?: (report: CompilerReport) => void;
}

export function reportBackend(selection: CompilerInvocation | undefined, report: CompilerReport): void {
  try { selection?.onBackend?.(report); } catch { /* Telemetry cannot affect the result. */ }
}

declare const __RMD_V3_WASM__: string;
let compiled: WebAssembly.Module | null | undefined;

/** Compiled code is reusable. Linear memory and parser state belong to one session. */
export function compilerModule(selection?: CompilerSelection): WebAssembly.Module | null {
  if (selection?.backend === 'v2') return null;
  if (compiled !== undefined) return compiled;
  try {
    const binary = atob(__RMD_V3_WASM__);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    compiled = new WebAssembly.Module(bytes);
  } catch {
    // WebAssembly, atob or dynamic code generation may be unavailable.
    compiled = null;
  }
  return compiled;
}
