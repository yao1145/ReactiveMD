import { DEFAULT_MAX_LOCAL_MARKDOWN_DEPTH, DEFAULT_MAX_LOCAL_SYNTAX_NODES } from '../../contracts/limits';
import { withFinalStatus } from '../compilation/session/source-phase';
import { StaticMarkdownPublisher } from '../compiler-v2/static-markdown';
import { lowerSyntax } from '../compiler-v2/syntax';
import type { LocalCompileOptions, LocalCompileResult, LocalSourcePhase } from '../types';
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
  let assemblyPromise: Promise<ReturnType<typeof import('./semantics').createAssembly>> | undefined;
  const loadAssembly = () => assemblyPromise ??= import('./semantics').then(api => api.createAssembly(componentConfigKey));
  return async function compileColdV3(
    module: WebAssembly.Module, source: string, options?: LocalCompileOptions, phase?: LocalSourcePhase,
  ): Promise<ColdResult> {
    const start = performance.now();
    if (typeof source === 'string' && options === undefined && (phase === undefined || phase === 'final')) {
      const parser = new WasmParser(module);
      const records = parser.parse(source);
      if (typeof records !== 'string') {
        const scanned = performance.now();
        let assembly = usesComponents(source, records) ? await loadAssembly() : undefined;
        const loaded = performance.now();
        const staticOnly = !assembly && !source.includes('{{') && !source.includes('$') && !source.includes('\\(') && !source.includes('\\[')
          && !/reactive-md/i.test(source);
        const projection = assembly ? { ...markdown, components: assembly.components } : markdown;
        const revision = projectRevision(source, projection, records, staticOnly, true);
        // Without lexical nodes there are no controls, HTML, expressions or math.
        // Markdown links and GFM table cells use the same static dependencies.
        if (revision && 'nodes' in revision && revision.hasSemanticNodes === false
          && revision.syntaxNodes !== undefined && revision.syntaxNodes <= DEFAULT_MAX_LOCAL_SYNTAX_NODES) {
          const parsed = performance.now();
          const publisher = new StaticMarkdownPublisher(componentConfigKey);
          const result = withFinalStatus(publisher.publish(source, revision.nodes, revision.syntaxNodes), phase);
          return { result, route: 'static', stages: { parseMs: parsed - start, staticProjectionMs: performance.now() - parsed } };
        }
        if (revision && (revision.syntaxNodes ?? 0) <= DEFAULT_MAX_LOCAL_SYNTAX_NODES) {
          const facts = { hasElse: false, hasLegacyFence: false, hasDisplayMath: false };
          const ownedAttrs: Record<string, string>[] = [];
          const tree = 'nodes' in revision ? revision : {
            nodes: lowerSyntax(revision.tree, revision.lexicalSpans > 0, undefined, false, { facts, ownedAttrs }),
            diagnostics: [], syntaxNodes: revision.syntaxNodes, checkpointFacts: facts,
            hasAuthorOrDeclarations: revision.authorSpans > 0,
          };
          const parsed = performance.now();
          assembly ??= await loadAssembly();
          const { result, ready, evaluated } = await assembly.evaluate(source, tree, parserCapabilities,
            'nodes' in revision ? undefined : ownedAttrs);
          return { result: withFinalStatus(result, phase), route: 'accepted', stages: {
            parseMs: scanned - start + (parsed - loaded), assemblyMs: loaded - scanned + (ready - parsed),
            semanticMs: evaluated - ready, publicationMs: performance.now() - evaluated,
          } };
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
      return { result, route, stages: session.stats.stages ?? {} };
    } finally {
      session.dispose();
    }
  };
}
