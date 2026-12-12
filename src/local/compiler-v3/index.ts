import type { CompilerReport } from '../compilation/backend';
import { DEFAULT_MAX_LOCAL_SYNTAX_NODES, MAX_LOCAL_DOCUMENT_LENGTH } from '../../contracts/limits';
import { LocalParseSession } from '../parsing/parse-session';
import { SourceContext, type LexicalIndex } from '../source/source-context';
import { LocalCompileSession } from '../compiler-v2/compile-session';
import { compileV2, createCompilerV2SharedSession, type InitialParser } from '../compiler-v2/compiler';
import { advancePresentation, editPresentation } from './live-edit';
import { projectRevision } from './project';
import { WasmParser, type Fallback } from './wasm';

/** The full grammar consumes the same UTF-16 buffer for HTML, author
 * blocks, nested Markdown and literal-range recovery. */
class IndexedDocumentSession extends LocalParseSession {
  private current?: SourceContext;

  constructor(private readonly index: (source: string) => LexicalIndex) {
    super();
  }

  override parse(...args: Parameters<LocalParseSession['parse']>) {
    const source = args[0];
    if (typeof source === 'string' && source.length <= MAX_LOCAL_DOCUMENT_LENGTH) {
      if (this.current?.source !== source) this.current = new SourceContext(source, this.index(source));
      args[2] = this.current;
    }
    return super.parse(...args);
  }
}

/** Wasm-assisted session. The host can share a compiled module across documents. */
export class CompilerV3Session extends LocalCompileSession {
  private presentationEdits = 0;
  private route: 'js' | 'rust-blocks' | 'rust-index' | 'presentation' = 'js';

  override compileShared(...args: Parameters<LocalCompileSession['compileShared']>) {
    this.route = 'js';
    return super.compileShared(...args);
  }

  override get stats(): LocalCompileSession['stats'] {
    const stats = super.stats;
    const route = stats.route === 'cached' || stats.mode === 'cached' ? 'cached'
      : this.route === 'js' && stats.mode === 'incremental' ? 'shared-edit' : this.route;
    return { ...stats, backend: 'v3', route };
  }
  protected override editPresentation: typeof editPresentation = (...args) => {
    const patch = editPresentation(...args);
    if (patch) { this.presentationEdits++; this.route = 'presentation'; }
    return patch;
  };

  protected override recordEdit: WasmParser['recordEdit'] =
    (before, after, edit) => this.parser?.recordEdit(before, after, edit);

  private parser?: WasmParser;
  private accepted = 0;
  private indexed = 0;
  private readonly fallbacks: Record<Fallback, number> = { context: 0, fence: 0, capacity: 0, projection: 0 };

  constructor(module: WebAssembly.Module) {
    super();
    this.parser = new WasmParser(module);
  }

  /** Counts accepted block revisions, shared grammar indexes and rejected candidates independently. */
  get backendStats() {
    return {
      accepted: this.accepted, indexed: this.indexed, presentationEdits: this.presentationEdits,
      reusedRecords: this.parser?.reusedRecords ?? 0, transferredCodeUnits: this.parser?.transferredCodeUnits ?? 0,
      fallbacks: { ...this.fallbacks },
    };
  }

  private readonly initial: InitialParser = (source, options) => {
    const stages = this.parserTimings;
    const start = stages ? performance.now() : 0;
    const records = this.parser!.parse(source, stages);
    const scanned = stages ? performance.now() : 0;
    if (stages) stages.scanMs = scanned - start - (stages.transferMs ?? 0);
    if (typeof records === 'string') {
      this.fallbacks[records]++;
      return;
    }
    const revision = projectRevision(source, options, records);
    if (stages) stages.projectionMs = performance.now() - scanned;
    if (!revision) {
      this.fallbacks.projection++;
      return;
    }
    if ((revision.syntaxNodes ?? 0) > DEFAULT_MAX_LOCAL_SYNTAX_NODES) {
      this.fallbacks.capacity++;
      // Let the shared budget check enter document parsing directly.
      return 'nodes' in revision ? undefined : revision;
    }
    this.accepted++;
    this.route = 'rust-blocks';
    return revision;
  };

  private readonly index = (text: string) => {
    this.indexed++;
    this.route = 'rust-index';
    return this.parser!.index(text, this.parserTimings);
  };

  /** Single-shot compilation retains no session snapshots or editing services. */
  compileSingle(source: string, options?: Parameters<typeof compileV2>[1], mark?: (stage: string) => void) {
    const { result } = compileV2(source, options, mark, {
      initial: this.initial, advance: advancePresentation, sourceIndex: this.index, document: () => new LocalParseSession(),
    });
    const route: CompilerReport['route'] = this.route === 'presentation' ? 'js' : this.route;
    return { result, route };
  }

  protected override createParser: typeof createCompilerV2SharedSession = (source, options, preview, mark) =>
    createCompilerV2SharedSession(source, options, preview, mark, {
      initial: this.initial,
      advance: advancePresentation,
      document: () => new IndexedDocumentSession(this.index),
    });

  override clear(): void {
    super.clear();
    this.route = 'js';
    this.parser?.clear();
  }

  override dispose(): void {
    super.dispose();
    this.parser = undefined;
  }
}

export function createCompilerV3Session(module: WebAssembly.Module): CompilerV3Session {
  return new CompilerV3Session(module);
}
