import { withFinalStatus } from '../../core/session/source-phase';
import type { ColdSyntaxFacts } from './lower';
import type { LocalCompileOptions, LocalCompileResult, LocalSourcePhase } from '../../../local/types';
import { directCompiler, type DirectProfile } from './direct';
import { coldDefaults, freezeManifest } from './preset';
import { projectRevision } from './project';
import { projectOneShot, publishOneShot, usesComponents } from './one-shot';
import { WasmParser } from './wasm';

declare const __RMD_V3_PROFILE__: string;

interface ColdResult {
  result: LocalCompileResult;
  route: string;
  semanticRoute: 'static' | 'direct' | 'shared' | 'session';
  stages: Record<string, number | undefined>;
}

/** One-shot, compiler-owned snapshot. Defer the standard assembly until the source needs it. */
export function coldCompiler(componentConfigKey: string, parserCapabilities: readonly string[]) {
  let defaults: ReturnType<typeof directCompiler> | undefined;
  const preset = () => defaults ??= directCompiler(coldDefaults(componentConfigKey), JSON.parse(__RMD_V3_PROFILE__) as DirectProfile);
  let assemblyPromise: Promise<ReturnType<typeof import('./semantics').createAssembly>> | undefined;
  const loadAssembly = () => assemblyPromise ??= import('./semantics').then(api => {
    const { options } = preset();
    freezeManifest(options.registry);
    return api.createAssembly(options);
  });
  return async function compileColdV3(
    module: WebAssembly.Module, source: string, options?: LocalCompileOptions, phase?: LocalSourcePhase,
  ): Promise<ColdResult> {
    const start = performance.now();
    let parser: WasmParser | undefined;
    if (typeof source === 'string' && options === undefined && (phase === undefined || phase === 'final')) {
      parser = new WasmParser(module);
      const scannedRecords = parser.parse(source);
      if (typeof scannedRecords !== 'string') {
        const scanned = performance.now();
        const hasTags = usesComponents(source, scannedRecords);
        const direct = hasTags ? preset() : undefined;
        const loaded = performance.now();
        const candidate = projectOneShot(parser, source, scannedRecords, direct);
        if (candidate) {
          const { revision, cold, records, options: projection, staticOnly } = candidate;
          const parsed = performance.now();
          const product = publishOneShot(source, candidate, direct, componentConfigKey);
          if (product?.strategy === 'static') {
            const result = withFinalStatus(product.result, phase);
            return { result, route: 'static', semanticRoute: 'static', stages: { parseMs: parsed - start, staticProjectionMs: performance.now() - parsed } };
          }
          if (product) {
            const evaluated = performance.now();
            return { result: withFinalStatus(product.result, phase), route: 'accepted', semanticRoute: 'direct', stages: {
              scanMs: scanned - start, projectionMs: parsed - loaded,
              parseMs: scanned - start + (parsed - loaded), assemblyMs: loaded - scanned,
              planned: cold.plan ? 1 : 0, semanticMs: evaluated - parsed, directMs: evaluated - parsed, publicationMs: performance.now() - evaluated,
            } };
          }
          const assembly = await loadAssembly();
          let complete = await assembly.evaluate(source, revision, parserCapabilities, cold);
          if (complete === 'retry') {
            const fresh: ColdSyntaxFacts = { ownedAttrs: [], displayFormulas: [], hasAuthorOrDeclarations: false };
            const restored = projectRevision(source, projection, records, staticOnly, fresh);
            complete = restored && 'nodes' in restored
              ? await assembly.evaluate(source, restored, parserCapabilities, fresh) : undefined;
          }
          if (complete && complete !== 'retry') {
            const { result, ready, evaluated, timings } = complete;
            return { result: withFinalStatus(result, phase), route: 'accepted', semanticRoute: 'shared', stages: {
              ...timings, scanMs: scanned - start, projectionMs: parsed - loaded,
              parseMs: scanned - start + (parsed - loaded), assemblyMs: loaded - scanned + (ready - parsed),
              semanticMs: evaluated - ready, publicationMs: performance.now() - evaluated,
            } };
          }
        }
      }
    }
    const { CompilerV3Session } = await import('./index');
    // The one-shot policy can decline a valid arena (including hybrids).
    // Keep that scanner/input rather than transferring and scanning again.
    const session = new CompilerV3Session(module, undefined, parser);
    try {
      const result = session.compileShared(source, options, phase, true);
      const { accepted, indexed, fallbacks, fallbackCodeUnits } = session.backendStats;
      const route = accepted ? 'accepted' : indexed ? 'indexed' : fallbackCodeUnits ? 'js'
        : Object.keys(fallbacks).find(key => fallbacks[key as keyof typeof fallbacks]) ?? 'bypass';
      return { result, route, semanticRoute: 'session', stages: session.stats.stages ?? {} };
    } finally {
      session.dispose();
    }
  };
}
