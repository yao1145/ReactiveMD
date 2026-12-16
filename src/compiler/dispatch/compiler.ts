import type { LocalCompileOptions } from '../../local/types';
import { compilerModule, reportBackend, type CompilerInvocation, type CompilerReport } from '../../local/compilation/backend';
import { compileV2 } from '../frontends/javascript/compiler';
import { CompilerV3Session } from '../frontends/wasm';
import { compileSdkOneShot } from '../frontends/wasm/sdk-one-shot';

/** Keep one-shot status, recovery and observer semantics independent of sessions. */
export function compileOnce(source: string, options?: LocalCompileOptions, selection?: CompilerInvocation, mark?: (stage: string) => void) {
  const module = compilerModule(selection);
  let fallbackReason: CompilerReport['fallbackReason'] = selection?.backend === 'v2' ? undefined : 'wasm-load';
  if (module) {
    let compiler: CompilerV3Session | undefined;
    try {
      compiler = new CompilerV3Session(module, compileSdkOneShot);
      const { result, route, ...fallback } = compiler.compileSingle(source, options, mark);
      reportBackend(selection, { backend: 'v3', route, ...fallback });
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
