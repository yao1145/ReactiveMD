import type { CompilerReport } from '../../../local/compilation/backend';
import { DEFAULT_MAX_LOCAL_SYNTAX_NODES, MAX_LOCAL_DOCUMENT_LENGTH } from '../../../contracts/limits';
import { LocalParseSession } from '../../../local/parsing/parse-session';
import { SourceContext, type LexicalIndex } from '../../../local/source/source-context';
import { SharedCompileSession } from '../../core/session/compile-session';
import { compileRevision, type CompilerFrontend, type InitialParser } from '../../core/session/compiler';
import { advancePresentation, editPresentation } from './live-edit';
import { projectRevision, type RegionProjection } from './project';
import type { compileSdkOneShot } from './sdk-one-shot';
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
export class CompilerV3Session extends SharedCompileSession {
  private presentationEdits = 0;
  private retainedBlocks = 0;
  private latestFallback?: { reason: Fallback; offset: number };
  private route: 'js' | 'rust-blocks' | 'rust-hybrid' | 'rust-index' | 'presentation' = 'js';

  override compileShared(...args: Parameters<SharedCompileSession['compileShared']>) {
    this.route = 'js';
    this.regions = [];
    this.retainedBlocks = 0;
    this.latestFallback = undefined;
    return super.compileShared(...args);
  }

  override get stats(): SharedCompileSession['stats'] {
    const stats = super.stats;
    const route = stats.route === 'cached' || stats.mode === 'cached' ? 'cached'
      : this.route === 'js' && stats.mode === 'incremental' ? 'shared-edit' : this.route;
    return { ...stats, backend: 'v3', route,
      ...(this.latestFallback && { syntaxFallback: { ...this.latestFallback } }),
      ...(this.regions.length && { fallbackCodeUnits: this.regions.reduce((sum, r) => sum + r.end - r.start, 0) }),
    };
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
  private regions: RegionProjection['regions'] = [];
  private readonly fallbacks: Record<Fallback, number> = { context: 0, fence: 0, capacity: 0, projection: 0 };

  constructor(module: WebAssembly.Module, private readonly single?: typeof compileSdkOneShot, scanned?: WasmParser) {
    super();
    this.parser = scanned ?? new WasmParser(module);
  }

  /** Counts accepted block revisions, shared grammar indexes and rejected candidates independently. */
  get backendStats() {
    return {
      accepted: this.accepted, indexed: this.indexed, presentationEdits: this.presentationEdits,
      reusedRecords: this.parser?.reusedRecords ?? 0, transferredCodeUnits: this.parser?.transferredCodeUnits ?? 0,
      retainedBlocks: this.retainedBlocks,
      fallbacks: { ...this.fallbacks },
      ...(this.latestFallback && { latestFallback: { ...this.latestFallback } }),
      fallbackRegions: this.regions.map(region => ({ ...region })),
      fallbackCodeUnits: this.regions.reduce((sum, region) => sum + region.end - region.start, 0),
    };
  }

  private readonly initial: InitialParser = (source, options, singlePass, parseRegion, maxParseWork) => {
    const stages = this.parserTimings;
    const start = stages ? performance.now() : 0;
    let records = this.parser!.parse(source, stages);
    const scanned = stages ? performance.now() : 0;
    if (stages) stages.scanMs = scanned - start - (stages.transferMs ?? 0);
    if (typeof records === 'string') {
      this.fallbacks[records]++;
      this.latestFallback = { reason: records, offset: this.parser!.fallbackOffset };
      return;
    }
    if (singlePass && this.single) {
      const product = this.single(this.parser!, source, records, singlePass);
      if (product) {
        this.accepted++;
        this.route = 'rust-blocks';
        return product;
      }
      // Planning may grow Wasm memory, invalidating its borrowed record view.
      if (source.length && !records.byteLength) {
        records = this.parser!.parse(source);
        if (typeof records === 'string') {
          this.fallbacks[records]++;
          this.latestFallback = { reason: records, offset: this.parser!.fallbackOffset };
          return;
        }
      }
    }
    const hybrid: RegionProjection = { parse: parseRegion, regions: [], maxParseWork, retainedBlocks: 0 };
    const revision = projectRevision(source, options, records, false, undefined, hybrid);
    if (stages) stages.projectionMs = performance.now() - scanned;
    if (!revision) {
      this.fallbacks.projection++;
      this.latestFallback = { reason: 'projection', offset: hybrid.rejectedAt ?? 0 };
      return;
    }
    if ((revision.syntaxNodes ?? 0) > DEFAULT_MAX_LOCAL_SYNTAX_NODES) {
      this.fallbacks.capacity++;
      this.latestFallback = { reason: 'capacity', offset: 0 };
      // Let the shared budget check enter document parsing directly.
      return 'nodes' in revision ? undefined : revision;
    }
    this.regions = hybrid.regions;
    this.retainedBlocks = hybrid.retainedBlocks;
    if (this.regions.length && !this.retainedBlocks) {
      // Wasm found boundaries but the shared parser supplied all syntax.
      // Preserve the result and measure it without claiming Rust coverage.
      this.route = 'js';
    } else {
      this.accepted++;
      this.route = this.regions.length ? 'rust-hybrid' : 'rust-blocks';
    }
    return revision;
  };

  private readonly index = (text: string) => {
    this.indexed++;
    this.regions = [];
    this.route = 'rust-index';
    return this.parser!.index(text, this.parserTimings);
  };

  /** Single-shot compilation retains no session snapshots or editing services. */
  compileSingle(source: string, options?: Parameters<typeof compileRevision>[2], mark?: (stage: string) => void) {
    const { result } = compileRevision(this.frontend, source, options, mark);
    const route: CompilerReport['route'] = this.route === 'presentation' ? 'js' : this.route;
    const { syntaxFallback, fallbackCodeUnits } = this.stats;
    return { result, route, ...(syntaxFallback && { syntaxFallback }),
      ...(fallbackCodeUnits !== undefined && { fallbackCodeUnits }) };
  }

  protected readonly frontend: CompilerFrontend = {
    backend: 'v3',
    document: () => new IndexedDocumentSession(this.index),
    projection: { initial: this.initial, advance: advancePresentation, sourceIndex: this.index },
  };

  override clear(): void {
    super.clear();
    this.regions = [];
    this.retainedBlocks = 0;
    this.latestFallback = undefined;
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
