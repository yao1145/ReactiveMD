import { DEFAULT_MAX_LOCAL_MARKDOWN_DEPTH, DEFAULT_MAX_LOCAL_SYNTAX_NODES } from '../../../contracts/limits';
import { withFinalStatus } from '../../core/session/source-phase';
import { StaticMarkdownPublisher } from '../../core/publication/static-markdown';
import type { ColdSyntaxFacts } from './lower';
import type { LocalCompileOptions, LocalCompileResult, LocalSourcePhase } from '../../../local/types';
import { directCompiler } from './direct';
import { freezeManifest } from './preset';
import { projectRevision } from './project';
import { Kind } from './structured';
import { RECORD_WORDS, WasmParser } from './wasm';

const markdown = {
  components: new Map(), externalNames: new Set<string>(), gfm: true, markdownBreaks: false,
  maxMarkdownDepth: DEFAULT_MAX_LOCAL_MARKDOWN_DEPTH,
};

interface ColdResult {
  result: LocalCompileResult;
  route: string;
  semanticRoute: 'static' | 'direct' | 'shared' | 'session';
  stages: Record<string, number | undefined>;
}

function usesComponents(source: string, words: Uint32Array): boolean {
  if (!source.includes('<')) return false;
  for (let at = 0; at < words.length; at += RECORD_WORDS) {
    if (words[at] === Kind.Tag) return true;
    if (words[at] === Kind.InlineBlock && /<[a-z][a-z0-9-]*(?:\s|\/?>)/i.test(source.slice(words[at + 4], words[at + 5]))) return true;
  }
  return false;
}

/** One-shot, compiler-owned snapshot. Defer the standard assembly until the source needs it. */
export function coldCompiler(componentConfigKey: string, parserCapabilities: readonly string[]) {
  let defaults: ReturnType<typeof directCompiler> | undefined;
  const preset = () => defaults ??= directCompiler(componentConfigKey);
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
    if (typeof source === 'string' && options === undefined && (phase === undefined || phase === 'final')) {
      const parser = new WasmParser(module);
      let records = parser.parse(source);
      if (typeof records !== 'string') {
        const scanned = performance.now();
        const hasTags = usesComponents(source, records);
        const direct = hasTags ? preset() : undefined;
        const loaded = performance.now();
        const staticOnly = !hasTags && !source.includes('{{') && !source.includes('$') && !source.includes('\\(') && !source.includes('\\[')
          && !/reactive-md/i.test(source);
        const projection = direct ? { ...markdown, components: direct.options.schemaByName } : markdown;
        const cold: ColdSyntaxFacts = { ownedAttrs: [], displayFormulas: [], hasAuthorOrDeclarations: false };
        if (direct && records.length > 256 * RECORD_WORDS && !source.includes('<!--')) {
          const candidate = parser.plan(records, (forms, data) => direct.forms(source, forms, data));
          records = candidate.records;
          cold.plan = candidate.ops;
        }
        const revision = projectRevision(source, projection, records, staticOnly, cold);
        // Without lexical nodes there are no controls, HTML, expressions or math.
        // Markdown links and GFM table cells use the same static dependencies.
        if (revision && 'nodes' in revision && revision.hasSemanticNodes === false
          && revision.syntaxNodes !== undefined && revision.syntaxNodes <= DEFAULT_MAX_LOCAL_SYNTAX_NODES) {
          const parsed = performance.now();
          const publisher = new StaticMarkdownPublisher(componentConfigKey);
          const result = withFinalStatus(publisher.publish(source, revision.nodes, revision.syntaxNodes), phase);
          return { result, route: 'static', semanticRoute: 'static', stages: { parseMs: parsed - start, staticProjectionMs: performance.now() - parsed } };
        }
        if (revision && 'nodes' in revision && (revision.syntaxNodes ?? 0) <= DEFAULT_MAX_LOCAL_SYNTAX_NODES) {
          const parsed = performance.now();
          if (direct) {
            const product = direct.compile(source, revision, cold);
            if (product) {
              const evaluated = performance.now();
              return { result: withFinalStatus(product, phase), route: 'accepted', semanticRoute: 'direct', stages: {
                scanMs: scanned - start, projectionMs: parsed - loaded,
                parseMs: scanned - start + (parsed - loaded), assemblyMs: loaded - scanned,
                planned: cold.plan ? 1 : 0, semanticMs: evaluated - parsed, directMs: evaluated - parsed, publicationMs: performance.now() - evaluated,
              } };
            }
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
    const { createCompilerV3Session } = await import('./index');
    const session = createCompilerV3Session(module);
    try {
      const result = session.compileShared(source, options, phase, true);
      const { accepted, indexed, fallbacks } = session.backendStats;
      const route = accepted ? 'accepted' : indexed ? 'indexed'
        : Object.keys(fallbacks).find(key => fallbacks[key as keyof typeof fallbacks]) ?? 'bypass';
      return { result, route, semanticRoute: 'session', stages: session.stats.stages ?? {} };
    } finally {
      session.dispose();
    }
  };
}
