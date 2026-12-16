import { readLocalCompileOptions } from '../../../assemblies/default-options';
import { getLocalComponentDefinition } from '../../../assemblies/default-registry';
import { DEFAULT_MAX_LOCAL_PARSE_WORK, MAX_LOCAL_DOCUMENT_LENGTH } from '../../../contracts/limits';
import { inheritControlRevision, markControlRevision } from '../../../local/compilation/control-revision';
import { markStaticBlock, staticBlockIdentity } from '../../../local/compilation/static-block-identity';
import { inheritDocumentPresentation, inheritPresentationRevision, markPresentationRevision } from '../../../local/compilation/presentation-revision';
import { editControlLabel } from '../incremental/control-label-edit';
import { compileLocalWithParser } from '../semantics/compiler-pipeline';
import { compileLocalCore, invalidOptionsResult } from '../semantics/compiler-core';
import { compileLocalRecoveringTracked, compileLocalStreamingTracked } from './streaming';
import { readEmbedding } from '../../../local/configuration/embedding';
import { compilerComponentConfigKey } from '../../../local/configuration/options-core';
import type { LocalParseSession } from '../../../local/parsing/parse-session';
import { LocalSemanticCache } from '../semantics/semantic-cache';
import { SemanticGraph, type SemanticTaskStats } from '../semantics/semantic-graph';
import { compilePlotFormula, implicitGridSize, plotFormulaKind } from '../../../local/evaluation/math/latex';
import { sanitizeLocalHtmlFragment } from '../../../local/html/html';
import { sourceChange } from '../../../local/source/source-change';
import { plainCompiledData } from '../publication/compiled-data';
import type { LocalCompileOptions, LocalCompileResult, LocalNode, LocalSourcePhase } from '../../../local/types';
import { DocumentContextRequired, type BlockOptions } from '../syntax/block-parser';
import { parseRevision, unchangedWork, type SourceEdit, type SyntaxRevision, type SyntaxWork } from '../incremental/revision';
import { isFlatControlSnapshot, publishFlatControls } from '../incremental/control-label';
import { retainMacroSyntax } from '../syntax/authored-syntax';
import { parseDocumentSyntax, type ParsedLocal } from '../syntax/document-parser';
import { DocumentNodePublisher, editDocumentSyntax, editDocumentBlock, preserveDocumentPublication, retainPresentationEdit } from '../incremental/document-edit';
import { editNestedControlLabel, nestedNumericControls } from '../incremental/nested-control-label';
import { SourceText } from '../syntax/source-text';
import { editTableRow } from '../incremental/table-edit';
import { lowerSyntax } from '../syntax/syntax';
import { StaticMarkdownPublisher } from '../publication/static-markdown';
import { proseSnapshot, publishReusedProse, reuseAfterProseEdit, type ProseSnapshot } from '../semantics/semantic-reuse';

export interface RevisionResult {
  readonly supported: true;
  readonly result: LocalCompileResult;
  readonly work: SyntaxWork & {
    readonly scope?: 'document';
    readonly semantics: 'static' | 'evaluated' | 'reused';
    readonly semanticTasks?: SemanticTaskStats;
    readonly documentTimings?: Readonly<Record<string, number>>;
  };
}

export interface RevisionSession {
  /** Reuse only authored syntax and dependency-tracked semantics. */
  withDocumentExpressions?(options: LocalCompileOptions): RevisionSession;
  /** Read the retained caches only for opt-in performance instrumentation. */
  cacheStats(): { parse?: LocalParseSession['stats']; semantic?: LocalSemanticCache['stats'] };
  advancePresentation?(text: string, leaf: LocalNode): boolean;
  compile(collectPerformance?: boolean): RevisionResult;
  edit(from: number, to: number, insert: string, collectPerformance?: boolean, publication?: LocalCompileResult): RevisionResult;
}

interface DocumentSyntax {
  source: string;
  parsed: ParsedLocal;
  pending?: { replacement: LocalNode; edit: SourceEdit; delta: number };
}

interface DeclarationReplay {
  graph?: SemanticGraph;
  semantic?: LocalSemanticCache;
  revision?: SyntaxRevision;
  parsed?: ParsedLocal;
}

// A run of presentation edits in one paragraph shifts the same suffix.
// Materialize the authored tree once when a subsequent parse needs it.
function materializeSyntax(syntax: DocumentSyntax): DocumentSyntax | undefined {
  const pending = syntax.pending;
  if (!pending) return syntax;
  const parsed = retainPresentationEdit(syntax.parsed, pending.replacement, pending.edit, pending.delta);
  return parsed && { source: syntax.source, parsed };
}

function retainSyntax(syntax: DocumentSyntax, text: string, edit: SourceEdit, replacement?: LocalNode): DocumentSyntax | undefined {
  const { pending } = syntax;
  const delta = text.length - syntax.source.length;
  if (replacement?.type === 'paragraph' && (!pending || pending.replacement.id === replacement.id)) {
    return {
      source: text, parsed: syntax.parsed,
      pending: { replacement, delta: delta + (pending?.delta ?? 0), edit: pending?.edit ?? edit },
    };
  }
  const current = materializeSyntax(syntax);
  const parsed = current && retainPresentationEdit(current.parsed, replacement, edit, delta);
  return parsed && { source: text, parsed };
}

// Top-level declarations disappear during semantic publication. In the common
// case the remaining nodes are the exact objects lowered for this revision:
// no rewritten children, synthetic output or retained parser objects.
function onlyStrippedDeclarations(input: LocalNode[], output: LocalNode[]): boolean {
  let at = 0;
  for (const node of input) {
    if (node === output[at]) {
      at++;
    } else if (node.type !== 'component' || (node.name !== 'const' && node.name !== 'computed'
      && node.name !== 'external' && node.name !== 'dataset')) {
      return false;
    }
  }
  return at === output.length;
}

let defaultOptions: ReturnType<typeof readLocalCompileOptions> | undefined;

/** Single-pass compilation: do not retain parser state or public snapshots. */
export function compileRevision(
  frontend: CompilerFrontend, source: string, options?: LocalCompileOptions, mark?: (stage: string) => void,
): RevisionResult {
  return createSession(frontend, source, options, false, false, undefined, mark).compile();
}

export function createRevisionSession(frontend: CompilerFrontend, source: string, options?: LocalCompileOptions): RevisionSession {
  return createSession(frontend, source, options, true);
}

/** Only the unconfigured one-shot API can accept a proven final product.
 * Custom options and edit sessions must take the normal semantic path. */
export type SinglePassDefaults = Extract<ReturnType<typeof readLocalCompileOptions>, { ok: true }>;
export interface SinglePassPublication {
  readonly publication: LocalCompileResult;
  readonly syntaxNodes: number;
  readonly semantics: 'static' | 'evaluated';
}

export type InitialParser = (
  source: string, options: BlockOptions, singlePass: SinglePassDefaults | undefined, parseRegion: (text: string) => ParsedLocal, maxParseWork: number,
) => SyntaxRevision | ParsedLocal | SinglePassPublication | undefined;

/** Frontends own parser construction. Both use the same edit and publication pipeline. */
export interface CompilerFrontend {
  readonly backend: NonNullable<import('./worker-session').LocalIncrementalStats['backend']>;
  document(): LocalParseSession;
  /** Optional projected syntax; rejection uses the shared checkpoint grammar. */
  readonly projection?: SyntaxProjection;
}

interface SyntaxProjection {
  /** No checkpoint state is needed for a single pass through document grammar. */
  sourceIndex?: import('../semantics/compiler-services').LocalCompilerCoreServices['sourceIndex'];
  initial: InitialParser;
  advance(revision: SyntaxRevision, leaf: LocalNode, delta: number): SyntaxRevision | undefined;
}

/** Internal rendering session. The consumer treats every publication as immutable. */
export function createSharedRevisionSession(
  frontend: CompilerFrontend,
  source: string,
  options?: LocalCompileOptions,
  preview?: LocalSourcePhase,
  mark?: (stage: string) => void,
): RevisionSession {
  return createSession(frontend, source, options, true, true, preview, mark);
}

function createSession(
  frontend: CompilerFrontend,
  initial: string,
  input: LocalCompileOptions | undefined,
  retain: boolean,
  shared = false,
  preview?: LocalSourcePhase,
  mark?: (stage: string) => void,
  replay?: DeclarationReplay,
): RevisionSession {
  const projection = frontend.projection;
  const checked = input === undefined
    ? defaultOptions ??= readLocalCompileOptions(undefined)
    : readLocalCompileOptions(input);
  const options = checked.ok && input ? Object.freeze({ ...input }) : input;
  const blockOptions: BlockOptions | undefined = !checked.ok || checked.sourcePhase === 'streaming' || preview === 'streaming'
    || checked.maxParseWork !== DEFAULT_MAX_LOCAL_PARSE_WORK || options?.embedding !== undefined
    || options?.observer !== undefined || (preview && !checked.strict) ? undefined : {
    markdownBreaks: checked.markdownBreaks,
    gfm: true,
    maxMarkdownDepth: checked.maxMarkdownDepth,
    components: checked.schemaByName,
    externalNames: checked.externalComponentNames,
  };
  const staticPublisher = checked.ok && !checked.documentExpressions && options?.embedding === undefined
    ? new StaticMarkdownPublisher(checked.config || !options?.hostComponents ? compilerComponentConfigKey(checked) : undefined)
    : undefined;
  const invalidSource = typeof initial === 'string' ? undefined : { value: initial };
  let source = SourceText.from(invalidSource ? '' : initial);
  let revision = replay?.revision;
  let authored = replay?.parsed;
  let documentResult: RevisionResult | undefined;
  let documentEditWork: number | undefined;
  let documentSyntax: DocumentSyntax | undefined;
  let lastGood: { syntax: DocumentSyntax; result: RevisionResult; work: number } | undefined;
  let documentParser: LocalParseSession | undefined;
  let documentPublisher: DocumentNodePublisher | undefined;
  let retainedSemantics = replay?.semantic;
  const graph = replay?.graph ?? (retain && options?.embedding === undefined ? new SemanticGraph() : undefined);
  // Do not retain the previous session's parse after the first revision.
  replay = undefined;
  let retainedProse: ProseSnapshot | undefined;
  let retainedControls: Extract<LocalCompileResult, { ok: true }> | undefined;
  let retainedNested: typeof retainedControls;
  const canReuseControls = retain && checked.ok && options?.observer === undefined && options?.embedding === undefined
    && checked.componentByName.get('slider') === getLocalComponentDefinition('slider')
    && checked.componentByName.get('number') === getLocalComponentDefinition('number');
  const recovering = preview === 'streaming' || !!preview && checked.ok && !checked.strict;
  const editFeatures = projection ? { append: true, references: checked.ok && checked.strict && !recovering } : undefined;
  const fragmentOptions = preview === 'streaming' ? readLocalCompileOptions({ ...options, sourcePhase: 'streaming' }) : checked;
  const canProjectDocument = (retain || !!projection) && checked.ok && fragmentOptions.ok
    && options?.observer === undefined && options?.embedding === undefined
    && options?.hostComponents === undefined && options?.limits === undefined;
  // Projection-capable sessions can retain authored syntax for validated plugin registries.
  // Reparse fragments with the same registry and run shared semantics.
  const canEditDocument = retain && canProjectDocument && (options?.config === undefined
    || !!projection && !!blockOptions && checked.strict);

  // A theme is layout-only here. Keep raw HTML (including aliases lowered to
  // Markdown), external components and unknown tags on the full grammar.
  function stockThemeBody(text: string): boolean {
    if (!checked.ok) return false;
    for (const match of text.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9_.:-]*)/g)) {
      const name = match[1];
      if (name === 'theme' || name === 'const' || name === 'computed') continue;
      const stock = getLocalComponentDefinition(name);
      const active = checked.componentByName.get(name);
      if (!stock || !active || checked.externalComponentNames.has(name)
        || active.id !== stock.id || active.version !== stock.version || active.protocol !== stock.protocol) return false;
    }
    return true;
  }

  function publishControls(result: NonNullable<typeof retainedControls>, work: SyntaxWork & { semanticTasks?: SemanticTaskStats }, semantics: 'evaluated' | 'reused'): RevisionResult {
    retainedControls = result;
    return { supported: true, result: shared ? result : publishFlatControls(result), work: { ...work, semantics } };
  }

  function compileOptionsCheckedDocument(text: string, parser?: LocalParseSession): {
    result: LocalCompileResult;
    parsed?: ParsedLocal;
  } {
    if (!checked.ok) return { result: invalidOptionsResult(checked) };
    const semantic = semanticServices();
    let parsed: ParsedLocal | undefined;
    const result = compileLocalCore(text, options, checked, { ...semantic, parser, sourceIndex: retain ? undefined : projection?.sourceIndex }, tree => {
      // Semantic compilation can remove declaration nodes and rebuild children.
      // Retain authored syntax before semantic stages can rewrite it.
      parsed = canEditDocument && !tree.diagnostics.length
        ? { ...tree, plans: undefined }
        : tree;
    }, mark);
    return { result, parsed };
  }

  function semanticServices() {
    const semantic = retain ? retainedSemantics ??= new LocalSemanticCache() : new LocalSemanticCache();
    if (checked.ok) semantic.begin(checked.componentConfigKey);
    return {
      graph,
      semantic,
      publishDependencies: projection !== undefined,
      display: (value: string, block: boolean) => semantic.display(value, block),
      htmlFragment: sanitizeLocalHtmlFragment,
      plotMath: { kind: plotFormulaKind, gridSize: implicitGridSize, compile: compilePlotFormula },
    };
  }

  function runSemantics(text: string, compile: () => LocalCompileResult) {
    graph?.begin(typeof text === 'string' ? text : '');
    const result = compile();
    const semanticTasks = graph?.end();
    return { result, semanticTasks: semanticTasks && (semanticTasks.evaluated || semanticTasks.reused) ? semanticTasks : undefined };
  }

  function compileDocument(profile: boolean, patch?: ReturnType<typeof editDocumentSyntax>, initialTree?: ParsedLocal): RevisionResult {
    if (documentResult) {
      const { work, result } = documentResult;
      return {
        supported: true, result: shared ? result : plainCompiledData(result),
        work: { scope: 'document', semantics: 'reused', reparsedFrom: 0, reparsedTo: 0,
          scannedCodeUnits: 0, parsedSpans: 0, reusedSpans: work.parsedSpans + work.reusedSpans },
      };
    }
    documentSyntax = undefined;
    const text = invalidSource ? invalidSource.value : source.toString();
    const parser = retain && checked.ok ? documentParser ??= frontend.document() : undefined;
    const services = parser ? {
      parser: patch ? {
        parse(...args: Parameters<LocalParseSession['parse']>) {
          return args[4]?.length ? parser.parse(...args) : patch.parsed;
        },
      } : parser,
      semantic: retainedSemantics ??= new LocalSemanticCache(),
    } : undefined;
    const collectPerformance = profile || options?.observer?.onTrace !== undefined;
    const recovered = preview === 'streaming'
      ? compileLocalStreamingTracked(text, options, services, collectPerformance)
      : preview && checked.ok && !checked.strict
        ? compileLocalRecoveringTracked(text, options, services, collectPerformance)
        : undefined;
    let parsed: ParsedLocal | undefined;
    const compiled = recovered ?? runSemantics(text, () => {
      if (initialTree && checked.ok) {
        parsed = initialTree;
        return compileLocalWithParser(text, options, checked, () => initialTree, semanticServices(), undefined, mark);
      }
      const pass = compileOptionsCheckedDocument(text, parser);
      parsed = pass.parsed;
      return pass.result;
    });
    if (recovered) parsed = recovered.parsed;
    const semanticTasks = 'semanticTasks' in compiled ? compiled.semanticTasks : undefined;
    if (profile) mark?.('publication-start');
    const published = shared && canEditDocument && !recovered
      ? (documentPublisher ??= new DocumentNodePublisher()).publish(compiled.result)
      : plainCompiledData(compiled.result);
    if (profile) mark?.('publicationMs');
    const outcome: RevisionResult = {
      supported: true, result: published,
      work: { scope: 'document', semantics: 'evaluated', reparsedFrom: 0, reparsedTo: source.length,
        scannedCodeUnits: source.length, parsedSpans: parsed?.nodes.length ?? 0, reusedSpans: 0,
        ...(semanticTasks && { semanticTasks }),
        ...(profile && recovered ? { documentTimings: recovered.timings } : {}) },
    };
    if (shared && !recovered && parsed && published.ok) retainMacroSyntax(published.document, parsed);
    if (patch && recovered?.attempts === 1 && parsed === patch.parsed) {
      if (!parsed.diagnostics.length && !published.transientDiagnostics?.length) documentSyntax = { source: text, parsed };
      else documentEditWork = undefined;
      return publishDocumentEdit(published, patch.start, patch.end, parsed.nodes.length, 'evaluated', undefined, patch.spans);
    }
    if (retain && checked.ok) {
      const work = initialTree ? text.length * 64 : parsed?.work?.parseWork;
      documentEditWork = canEditDocument && parsed && !parsed.diagnostics.length && !parsed.recoveries?.length
        && !recovered?.literalRanges.length && !published.transientDiagnostics?.length
        ? work : undefined;
      if (documentEditWork !== undefined && parsed) {
        documentSyntax = { source: text, parsed };
      }
      if (shared && documentEditWork !== undefined && published.ok) {
        markPresentationRevision(published.document, false);
        for (const node of published.document.nodes) if (!staticBlockIdentity(node)) markStaticBlock(node, {});
      }
      documentResult = outcome;
      if (!shared) return { ...outcome, result: plainCompiledData(outcome.result) };
    }
    return outcome;
  }

  function publishDocumentEdit(result: LocalCompileResult, start: number, end: number, total: number,
    semantics: 'evaluated' | 'reused', semanticTasks?: SemanticTaskStats, spans = 1,
  ): RevisionResult {
    documentResult = { supported: true, result, work: {
      scope: 'document', semantics, reparsedFrom: start, reparsedTo: end,
      scannedCodeUnits: end - start, parsedSpans: spans, reusedSpans: Math.max(0, total - spans),
      ...(semanticTasks && { semanticTasks }),
    } };
    return shared ? documentResult : { ...documentResult, result: plainCompiledData(result) };
  }

  function run(
    previous?: SyntaxRevision, edit?: SourceEdit, before?: ProseSnapshot, controls?: typeof retainedControls,
    nested?: typeof retainedNested, profile = false, original?: SourceText, publication?: LocalCompileResult,
  ): RevisionResult {
    if (invalidSource || !checked.ok || !blockOptions || source.length > MAX_LOCAL_DOCUMENT_LENGTH || documentResult) {
      return compileDocument(profile);
    }
    // A definition edit can change a paragraph anywhere in the document.
    // Only a self-contained window may bypass re-indexing definitions.
    const referenceRow = projection && previous?.hasDocumentReferences && edit
      ? editTableRow(source, blockOptions, previous, edit) : undefined;
    if (previous?.hasDocumentReferences && !referenceRow) {
      const patch = bridgeCheckpoint(previous, original, edit, profile, publication);
      if (patch) return patch;
      previous = undefined;
      edit = undefined;
    }
    let work: SyntaxWork;
    try {
      if (referenceRow) {
        revision = referenceRow;
        work = referenceRow.work;
      } else if (revision) work = unchangedWork(revision);
      else {
        mark?.('checkpoint-start');
        // A failed document patch or a changed reference registry requires
        // a full parse. Re-enter the projection strategy when there are no reusable
        // checkpoints instead of rebuilding the entire Markdown tree in JS.
        const singlePass = !retain && input === undefined && !mark ? checked : undefined;
        const candidate = projection && canProjectDocument && checked.strict && !previous
          ? projection.initial(source.toString(), blockOptions, singlePass, text => parseDocumentSyntax(text, checked), checked.maxParseWork) : undefined;
        if (candidate && 'publication' in candidate) {
          if (!singlePass || candidate.syntaxNodes > checked.maxSyntaxNodes) return compileDocument(profile);
          const text = source.toString();
          return { supported: true, result: candidate.publication, work: {
            reparsedFrom: 0, reparsedTo: text.length, scannedCodeUnits: text.length,
            parsedSpans: candidate.publication.ok ? candidate.publication.document.nodes.length : 0,
            reusedSpans: 0, semantics: candidate.semantics,
          } };
        }
        if (candidate && 'nodes' in candidate) {
          mark?.('checkpointMs');
          return compileDocument(profile, undefined, candidate);
        }
        revision = candidate ?? parseRevision(source, blockOptions, previous, edit);
        mark?.('checkpointMs');
        work = revision.work;
      }
    } catch (error) {
      if (error instanceof DocumentContextRequired) {
        const patch = previous && bridgeCheckpoint(previous, original, edit, profile, publication);
        if (patch) return patch;
        // A JS checkpoint can reject a nested container that the Wasm arena
        // can still reparse locally. Retry once without the JS checkpoint.
        if (previous && projection && canProjectDocument && checked.strict) {
          return run(undefined, undefined, undefined, undefined, undefined, profile);
        }
        return compileDocument(profile);
      }
      throw error;
    }
    const tree = revision.tree;
    const syntaxNodes = revision.syntaxNodes;
    if (syntaxNodes > checked.maxSyntaxNodes) {
      revision = undefined;
      return compileDocument(profile);
    }

    if (retainedControls) return publishControls(retainedControls, work, 'reused');
    if (retainedNested) return { supported: true, result: retainedNested, work: { ...work, semantics: 'reused' } };
    const text = source.toString();
    if (nested && previous && edit && previous.syntaxNodes === syntaxNodes) {
      const newTo = edit.from + edit.inserted;
      const changed = editNestedControlLabel(nested.document, text, {
        from: edit.from, oldTo: edit.to, newTo, delta: newTo - edit.to,
      });
      if (changed) {
        const document = { ...nested.document, source: text, nodes: changed.nodes };
        retainedNested = { ...nested, document };
        inheritPresentationRevision(nested.document, document, changed.index);
        return { supported: true, result: retainedNested, work: { ...work, semantics: 'reused' } };
      }
    }
    if (controls && previous && edit && previous.syntaxNodes === syntaxNodes) {
      const newTo = edit.from + edit.inserted;
      const changed = editControlLabel(controls, text, {
        from: edit.from, oldTo: edit.to, newTo, delta: newTo - edit.to,
      });
      if (changed) {
        if (shared) inheritControlRevision(controls.document, changed.result.document);
        return publishControls(changed.result, work, 'reused');
      }
    }
    if (staticPublisher && revision.semanticSpans === 0) {
      mark?.('parse-start');
      mark?.('parseMs');
      const result = staticPublisher.compile(text, revision, shared, previous);
      mark?.('staticProjectionMs');
      return { supported: true, result, work: { ...work, semantics: 'static' } };
    }
    if (!checked.documentExpressions && before && previous && edit) {
      const reused = reuseAfterProseEdit(before, text, previous, revision, edit);
      if (reused) {
        retainedProse = reused;
        if (shared) inheritPresentationRevision(before.result.document, reused.result.document);
        return {
          supported: true, result: shared ? reused.result : publishReusedProse(reused),
          work: { ...work, semantics: 'reused' },
        };
      }
    }
    const hasLexical = revision.lexicalSpans !== 0;
    const hasAuthorOrDeclarations = revision.authorSpans !== 0;
    // Checkpoint nodes and attribute records are freshly lowered. For the
    // read-only shared path, publish these nodes instead of copying them a
    // second time. Generic parsing/rewrites and mutable retained sessions keep
    // the defensive copy. Other metadata still needs it (e.g. cached rules).
    // A single-shot Wasm invocation has no editor checkpoints to alias.
    // Public calls still own their mutable node arrays and attribute maps.
    const ownsFreshGraph = shared || (!!projection && !retain && options?.observer === undefined);
    const ownsNodes = ownsFreshGraph && !hasAuthorOrDeclarations && checked.embedding === readEmbedding(undefined) && options?.embedding === undefined;
    const canStrip = projection && ownsFreshGraph && hasAuthorOrDeclarations
      && checked.embedding === readEmbedding(undefined) && options?.embedding === undefined;
    const attrs = ownsNodes || canStrip ? [] as Record<string, string>[] : undefined;
    const checkpointFacts = { hasElse: false, hasLegacyFence: false, hasDisplayMath: false };
    let lowered: LocalNode[] | undefined;
    const parse = () => ({
      nodes: lowered = lowerSyntax(tree, hasLexical, undefined, false, { ownedAttrs: attrs, facts: checkpointFacts }),
      diagnostics: [], syntaxNodes, hasAuthorOrDeclarations, checkpointFacts,
    });
    const { result: compiled, semanticTasks } = runSemantics(text, () => compileLocalWithParser(text, options, checked, parse,
      { ...semanticServices(), ownedCheckpointNodes: ownsNodes }, undefined, mark));
    let owned: Set<object> | undefined;
    if (attrs && compiled.ok && compiled.diagnostics.length === 0 && lowered
      && (ownsNodes ? compiled.document.nodes === lowered
        : !compiled.document.capabilities && !compiled.document.extensions && !compiled.document.macroConfigKey
          && !compiled.document.html && onlyStrippedDeclarations(lowered, compiled.document.nodes))) {
      // Normalize these fresh dictionaries only after semantics, keeping
      // inherited properties out of every validation/diagnostic lookup.
      for (const attributeMap of attrs) Object.setPrototypeOf(attributeMap, Object.prototype);
      owned = new Set([compiled.document.nodes]);
    }
    if (compiled.ok && (projection || owned)) {
      const dependencies = compiled.document.dependencies;
      if (dependencies && Object.getPrototypeOf(dependencies) === Object.prototype) (owned ??= new Set()).add(dependencies);
    }
    if (profile) mark?.('publication-start');
    const published = plainCompiledData(compiled, true, owned);
    if (profile) mark?.('publicationMs');
    if (canReuseControls && isFlatControlSnapshot(published)) {
      if (shared) markControlRevision(published.document);
      return publishControls(published, semanticTasks ? { ...work, semanticTasks } : work, 'evaluated');
    }
    if (retain && options?.embedding === undefined) {
      retainedProse = proseSnapshot(shared ? published : compiled, published);
      if (shared && retainedProse) {
        const doc = retainedProse.result.document;
        if (!doc.bindingSlots && !doc.choiceConstraints && !doc.kernel?.retentionExclusions.length
          && !Object.keys(doc.bindings).some(name => name.startsWith('@'))) {
          const nested = canReuseControls && checked.componentByName.get('panel') === getLocalComponentDefinition('panel')
            && doc.usedComponents?.includes('panel') === true && nestedNumericControls(doc);
          markPresentationRevision(doc, nested);
          if (!nested) for (const node of doc.nodes) markStaticBlock(node, {});
          if (nested) {
            retainedNested = retainedProse.result;
            retainedProse = undefined;
          }
        }
      }
    }
    return { supported: true, result: published, work: { ...work, semantics: 'evaluated', ...(semanticTasks && { semanticTasks }) } };
  }

  function bridgeCheckpoint(previous: SyntaxRevision, original: SourceText | undefined,
    edit: SourceEdit | undefined, profile: boolean, publication?: LocalCompileResult): RevisionResult | undefined {
    if (!original || !edit || !checked.ok || !canEditDocument || original.length * 32 >= checked.maxParseWork / 2
      || edit.to - edit.from + edit.inserted > 512) return;
    if (profile) mark?.('checkpoint-start');
    const output = { facts: { hasElse: false, hasLegacyFence: false, hasDisplayMath: false }, regionNodes: 0 };
    const nodes = lowerSyntax(previous.tree, previous.lexicalSpans > 0, undefined, false, output);
    // Preserve certified facts across a value-only or reference edit. An
    // arbitrary structural window explicitly clears them in editWindow.
    const parsed = { nodes, diagnostics: [], syntaxNodes: previous.syntaxNodes, regionNodes: output.regionNodes,
      ...(projection && { hasAuthorOrDeclarations: previous.authorSpans > 0, checkpointFacts: output.facts }) };
    const text = source.toString();
    const patch = editDocumentSyntax(parsed, original.toString(), text, edit,
      part => parseDocumentSyntax(part, checked), checked.maxSyntaxNodes, editFeatures);
    if (!patch) return;
    documentEditWork = text.length * 32;
    // The first document patch follows a checkpoint publication, not a
    // documentResult. Reconcile only an exact source revision; presentation
    // edits can otherwise leave the parser behind the visible document.
    const prior = shared && projection && publication?.ok && publication.document.source === original.toString()
      ? publication : undefined;
    return compilePatch(text, patch, edit, profile, prior);
  }

  function compilePatch(text: string, patch: NonNullable<ReturnType<typeof editDocumentSyntax>>,
    edit: SourceEdit, profile: boolean, previousDocument?: LocalCompileResult): RevisionResult {
    if (!checked.ok || recovering) return compileDocument(profile, patch);
    documentSyntax = patch.parsed.diagnostics.length ? undefined : { source: text, parsed: patch.parsed };
    const { result, semanticTasks } = runSemantics(text, () => compileLocalWithParser(text, options, checked,
      () => patch.parsed, { ...semanticServices(), ownedCheckpointNodes: !!projection
        && patch.parsed.hasAuthorOrDeclarations === false && !!patch.parsed.checkpointFacts }, undefined, mark));
    if (profile) mark?.('publication-start');
    const published = shared
      ? (documentPublisher ??= new DocumentNodePublisher()).publish(result)
      : plainCompiledData(result);
    if (shared && published.ok) {
      retainMacroSyntax(published.document, patch.parsed);
      preserveDocumentPublication(previousDocument?.ok ? previousDocument.document : undefined,
        published.document, edit, edit.inserted - (edit.to - edit.from));
    }
    if (profile) mark?.('publicationMs');
    return publishDocumentEdit(published, patch.start, patch.end, patch.parsed.nodes.length, 'evaluated', semanticTasks, patch.spans);
  }

  return {
    cacheStats: () => ({
      ...(documentParser && { parse: documentParser.stats }),
      ...(retainedSemantics && { semantic: retainedSemantics.stats }),
    }),
    withDocumentExpressions: checked.ok && checked.documentExpressions && shared && !recovering
      ? next => createSession(frontend, source.toString(), next, true, true, preview, mark, {
        graph, semantic: retainedSemantics,
        revision: documentResult ? undefined : revision,
        parsed: documentSyntax && !documentSyntax.pending && documentSyntax.source === source.toString()
          ? documentSyntax.parsed : undefined,
      }) : undefined,
    compile: profile => {
      if (!authored) return run(undefined, undefined, undefined, undefined, undefined, profile);
      const tree = authored;
      authored = undefined;
      const pass = compileDocument(!!profile, undefined, tree);
      return { ...pass, work: { ...pass.work, parsedSpans: 0, reusedSpans: tree.nodes.length,
        scannedCodeUnits: 0, reparsedFrom: 0, reparsedTo: 0 } };
    },
    advancePresentation: projection && ((text, leaf) => {
      if (!revision || documentResult) return false;
      const updated = projection.advance(revision, leaf, text.length - source.length);
      if (!updated) return false;
      revision = updated;
      source = SourceText.from(text);
      retainedControls = undefined;
      retainedNested = undefined;
      retainedProse = undefined;
      return true;
    }),
    edit(from, to, insert, profile, publication) {
      authored = undefined;
      if (invalidSource) throw new TypeError('Document source must be a string.');
      const updated = source.replace(from, to, insert);
      if (updated === source) return run(undefined, undefined, undefined, undefined, undefined, profile);
      const change = sourceChange(source.slice(from, to), insert);
      if (change.oldTo === change.from && change.newTo === change.from) return run(undefined, undefined, undefined, undefined, undefined, profile);
      const original = source;
      source = updated;
      const previous = revision;
      const before = retainedProse;
      let edit = {
        from: from + change.from,
        to: from + change.oldTo,
        inserted: change.newTo - change.from,
      };
      const controls = retainedControls;
      const nested = retainedNested;
      if (shared && documentResult?.result.ok && documentSyntax && documentEditWork !== undefined) {
        lastGood = { syntax: documentSyntax, result: documentResult, work: documentEditWork };
      } else if (revision || documentResult?.result.ok) {
        lastGood = undefined;
      } else if (lastGood && !(projection && documentSyntax?.source === original.toString() && documentEditWork !== undefined)) {
        // A V3 semantic error can leave complete authored syntax for the
        // current source. Rebase on the last good tree only if it was lost.
        const rebased = sourceChange(lastGood.syntax.source, updated.toString());
        edit = { from: rebased.from, to: rebased.oldTo, inserted: rebased.newTo - rebased.from };
        documentSyntax = lastGood.syntax;
        documentResult = lastGood.result;
        documentEditWork = lastGood.work;
      }
      const previousDocument = documentResult?.result;
      revision = undefined;
      documentResult = undefined;
      retainedProse = undefined;
      retainedControls = undefined;
      retainedNested = undefined;
      if (checked.ok && documentEditWork !== undefined && (previousDocument?.ok || documentSyntax)
        && source.length <= MAX_LOCAL_DOCUMENT_LENGTH
        && edit.to - edit.from + edit.inserted <= 512) {
        // Leave room for each changed string's contribution to the document
        // scans and the isolated block passes. Recheck the full budget once
        // repeated edits consume this allowance.
        documentEditWork += (edit.to - edit.from + edit.inserted + 1) * 32;
        if (documentEditWork < checked.maxParseWork / 2) {
          const text = source.toString();
          const parse = (part: string) => parseDocumentSyntax(part, fragmentOptions);
          const pendingRoot = documentSyntax?.pending?.replacement;
          if (documentSyntax && pendingRoot && (edit.from <= pendingRoot.range.start || edit.to >= pendingRoot.range.end)) {
            documentSyntax = materializeSyntax(documentSyntax);
          }
          const updated = !checked.documentExpressions && previousDocument?.ok && !previousDocument.diagnostics.length
            && editDocumentBlock(previousDocument, text, edit, parse, canReuseControls,
              documentSyntax?.pending ? undefined : documentSyntax?.parsed);
          if (updated && previousDocument?.ok) {
            const { result, replacement, start, end } = updated;
            if (documentSyntax) documentSyntax = retainSyntax(documentSyntax, text, edit, replacement);
            if (shared) {
              const before = previousDocument.document;
              const after = result.document;
              inheritDocumentPresentation(before, after, replacement);
            }
            return publishDocumentEdit(result, start, end, result.document.nodes.length, 'reused');
          }
          if (documentSyntax) documentSyntax = materializeSyntax(documentSyntax);
          if (documentSyntax) {
            if (profile) mark?.('checkpoint-start');
            const theme = documentSyntax.parsed.theme;
            const prior = previousDocument?.ok && !previousDocument.diagnostics.length
              && !previousDocument.recoveries?.length ? previousDocument.document : undefined;
            const themed = editFeatures?.references && theme && prior?.theme === theme
              && prior.source === documentSyntax.source && !prior.capabilities && !prior.extensions
              && !prior.macroConfigKey && !prior.html && !prior.documentExpressions && !prior.documentExpressionsV2
              && !checked.config?.replacements.length && checked.config?.themes.some(item => item.name === theme);
            const patch = editDocumentSyntax(documentSyntax.parsed, documentSyntax.source, text, edit,
              parse, checked.maxSyntaxNodes, themed ? {
                ...editFeatures, referenceTheme: () => stockThemeBody(prior.source) ? theme : undefined,
              } : editFeatures);
            if (patch) return compilePatch(text, patch, edit, !!profile, previousDocument);
          }
        }
      }
      documentSyntax = undefined;
      return run(previous, edit, before, controls, nested, profile, original, publication);
    },
  };
}
