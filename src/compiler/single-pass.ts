import { WasmParser } from '../local/compiler-v3/wasm';
import { compilerModule, reportBackend, type CompilerInvocation, type CompilerReport } from '../local/compilation/backend';

/**
 * Narrow single-pass factories deliberately do not import the checkpoint
 * compiler, its default preset or Worker transport. Supply the same UTF-16
 * index to their capability-specific grammar without retaining source text.
 */
export function singlePassIndex(selection?: CompilerInvocation) {
  const snapshot = { backend: selection?.backend, onBackend: selection?.onBackend };
  let reason: CompilerReport['fallbackReason'];
  let parser: WasmParser | null | undefined;
  return (source: string) => {
    const js = () => { reportBackend(snapshot, { backend: 'v2', route: 'js', ...(reason && { fallbackReason: reason }) }); return undefined; };
    if (parser === null) return js();
    try {
      if (!parser) {
        const module = compilerModule(snapshot);
        if (!module) {
          parser = null;
          reason = snapshot.backend === 'v2' ? undefined : 'wasm-load';
          return js();
        }
        parser = new WasmParser(module);
      }
      const index = parser.index(source);
      parser.clear();
      reportBackend(snapshot, { backend: 'v3', route: 'rust-index' });
      return index;
    } catch {
      reason = parser ? 'wasm-session' : 'wasm-init';
      parser = null;
      return js();
    }
  };
}
