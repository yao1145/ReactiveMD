import { readLocalCompileOptions } from '../../assemblies/default-options';
import { getLocalComponentDefinition } from '../../assemblies/default-registry';
import { DEFAULT_MAX_LOCAL_PARSE_WORK, MAX_LOCAL_DOCUMENT_LENGTH } from '../../contracts/limits';
import { inheritControlRevision, markControlRevision } from '../compilation/control-revision';
import { markStaticBlock, staticBlockIdentity } from '../compilation/static-block-identity';
import { inheritDocumentPresentation, inheritPresentationRevision, markPresentationRevision } from '../compilation/presentation-revision';
import { editControlLabel } from '../compilation/session/control-label-edit';
import { compileLocalWithParser } from '../compilation/compiler-pipeline';
import { compileLocalCore, invalidOptionsResult } from '../compilation/compiler-core';
import { compileLocalRecoveringTracked, compileLocalStreamingTracked } from '../compilation/streaming';
import { readEmbedding } from '../configuration/embedding';
import { compilerComponentConfigKey } from '../configuration/options-core';
import { LocalParseSession } from '../parsing/parse-session';
import { LocalSemanticCache } from '../compilation/session/semantic-cache';
import { SemanticGraph, type SemanticTaskStats } from '../compilation/session/semantic-graph';
import { compilePlotFormula, implicitGridSize, plotFormulaKind } from '../evaluation/math/latex';
import { sanitizeLocalHtmlFragment } from '../html/html';
import { sourceChange } from '../source/source-change';
import { plainCompiledData } from '../transport/compiled-data';
import type { LocalCompileOptions, LocalCompileResult, LocalNode, LocalSourcePhase } from '../types';
import { DocumentContextRequired, type BlockOptions } from './block-parser';
import { parseRevision, unchangedWork, type SourceEdit, type SyntaxRevision, type SyntaxWork } from './revision';
import { isFlatControlSnapshot, publishFlatControls } from './control-label';
import { parseDocumentSyntax, type ParsedLocal } from './document-parser';
import { DocumentNodePublisher, editDocumentSyntax, editDocumentBlock, preserveDocumentPublication, retainPresentationEdit } from './document-edit';
import { editNestedControlLabel, nestedNumericControls } from './nested-control-label';
import { SourceText } from './source-text';
import { editTableRow } from './table-edit';
import { lowerSyntax } from './syntax';
import { StaticMarkdownPublisher } from './static-markdown';
import { proseSnapshot, publishReusedProse, reuseAfterProseEdit, type ProseSnapshot } from './semantic-reuse';

export interface CompilerV2Result {
  readonly supported: true;
  readonly result: LocalCompileResult;
  readonly work: SyntaxWork & {
    readonly scope?: 'document';
    readonly semantics: 'static' | 'evaluated' | 'reused';
    readonly semanticTasks?: SemanticTaskStats;
    readonly documentTimings?: Readonly<Record<string, number>>;
  };
}

export interface CompilerV2Session {
  advancePresentation?(text: string, leaf: LocalNode): boolean;
  compile(collectPerformance?: boolean): CompilerV2Result;
  edit(from: number, to: number, insert: string, collectPerformance?: boolean): CompilerV2Result;
}

interface DocumentSyntax {
  source: string;
  parsed: ParsedLocal;
  pending?: { replacement: LocalNode; edit: SourceEdit; delta: number };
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

/** Compile a document through the V2 grammar. */
export function compileV2(
  source: string, options?: LocalCompileOptions, mark?: (stage: string) => void, backend?: ParserBackend,
): CompilerV2Result {
  return createSession(source, options, false, false, undefined, mark, backend).compile();
}

export function createCompilerV2Session(source: string, options?: LocalCompileOptions): CompilerV2Session {
  return createSession(source, options, true);
}

export type InitialParser = (source: string, options: BlockOptions) => SyntaxRevision | ParsedLocal | undefined;

interface ParserBackend {
  /** No checkpoint state is needed for a single pass through document grammar. */
  sourceIndex?: import('../compilation/compiler-services').LocalCompilerCoreServices['sourceIndex'];
  initial: InitialParser;
  advance(revision: SyntaxRevision, leaf: LocalNode, delta: number): SyntaxRevision | undefined;
  document(): LocalParseSession;
}

/** Internal rendering session. The consumer treats every publication as immutable. */
export function createCompilerV2SharedSession(
  source: string,
  options?: LocalCompileOptions,
  preview?: LocalSourcePhase,
  mark?: (stage: string) => void,
  backend?: ParserBackend,
): CompilerV2Session {
  return createSession(source, options, true, true, preview, mark, backend);
}

function createSession(
  initial: string,
  input: LocalCompileOptions | undefined,
  retain: boolean,
  shared = false,
  preview?: LocalSourcePhase,
  mark?: (stage: string) => void,
  backend?: ParserBackend,
): CompilerV2Session {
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
  const staticPublisher = checked.ok && options?.embedding === undefined
    ? new StaticMarkdownPublisher(checked.config || !options?.hostComponents ? compilerComponentConfigKey(checked) : undefined)
    : undefined;
  const invalidSource = typeof initial === 'string' ? undefined : { value: initial };
  let source = SourceText.from(invalidSource ? '' : initial);
  let revision: SyntaxRevision | undefined;
  let documentResult: CompilerV2Result | undefined;
  let documentEditWork: number | undefined;
  let documentSyntax: DocumentSyntax | undefined;
  let lastGood: { syntax: DocumentSyntax; result: CompilerV2Result; work: number } | undefined;
  let documentParser: LocalParseSession | undefined;
  let documentPublisher: DocumentNodePublisher | undefined;
  let retainedSemantics: LocalSemanticCache | undefined;
  const graph = retain && options?.embedding === undefined ? new SemanticGraph() : undefined;
  let retainedProse: ProseSnapshot | undefined;
  let retainedControls: Extract<LocalCompileResult, { ok: true }> | undefined;
  let retainedNested: typeof retainedControls;
  const canReuseControls = retain && checked.ok && options?.observer === undefined && options?.embedding === undefined
    && checked.componentByName.get('slider') === getLocalComponentDefinition('slider')
    && checked.componentByName.get('number') === getLocalComponentDefinition('number');
  const recovering = preview === 'streaming' || !!preview && checked.ok && !checked.strict;
  const fragmentOptions = preview === 'streaming' ? readLocalCompileOptions({ ...options, sourcePhase: 'streaming' }) : checked;
  const canProjectDocument = (retain || !!backend) && checked.ok && fragmentOptions.ok
    && options?.observer === undefined && options?.embedding === undefined
    && options?.hostComponents === undefined && options?.limits === undefined;
  // V3 can also retain authored syntax for validated plugin registries.
  // Reparse fragments with the same registry and run shared semantics.
  const canEditDocument = retain && canProjectDocument && (options?.config === undefined
    || !!backend && !!blockOptions && checked.strict);

  function publishControls(result: NonNullable<typeof retainedControls>, work: SyntaxWork & { semanticTasks?: SemanticTaskStats }, semantics: 'evaluated' | 'reused'): CompilerV2Result {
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
    const result = compileLocalCore(text, options, checked, { ...semantic, parser, sourceIndex: backend?.sourceIndex }, tree => {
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
      publishDependencies: backend !== undefined,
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

  function compileDocument(profile: boolean, patch?: ReturnType<typeof editDocumentSyntax>, initialTree?: ParsedLocal): CompilerV2Result {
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
    const parser = retain && checked.ok ? documentParser ??= backend?.document() ?? new LocalParseSession() : undefined;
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
    const outcome: CompilerV2Result = {
      supported: true, result: published,
      work: { scope: 'document', semantics: 'evaluated', reparsedFrom: 0, reparsedTo: source.length,
        scannedCodeUnits: source.length, parsedSpans: parsed?.nodes.length ?? 0, reusedSpans: 0,
        ...(semanticTasks && { semanticTasks }),
        ...(profile && recovered ? { documentTimings: recovered.timings } : {}) },
    };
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
  ): CompilerV2Result {
    documentResult = { supported: true, result, work: {
      scope: 'document', semantics, reparsedFrom: start, reparsedTo: end,
      scannedCodeUnits: end - start, parsedSpans: spans, reusedSpans: Math.max(0, total - spans),
      ...(semanticTasks && { semanticTasks }),
    } };
    return shared ? documentResult : { ...documentResult, result: plainCompiledData(result) };
  }

  function run(
    previous?: SyntaxRevision, edit?: SourceEdit, before?: ProseSnapshot, controls?: typeof retainedControls,
    nested?: typeof retainedNested, profile = false, original?: SourceText,
  ): CompilerV2Result {
    if (invalidSource || !checked.ok || !blockOptions || source.length > MAX_LOCAL_DOCUMENT_LENGTH || documentResult) {
      return compileDocument(profile);
    }
    // A definition edit can change a paragraph anywhere in the document.
    // Only a self-contained window may bypass re-indexing definitions.
    const referenceRow = backend && previous?.hasDocumentReferences && edit
      ? editTableRow(source, blockOptions, previous, edit) : undefined;
    if (previous?.hasDocumentReferences && !referenceRow) {
      const patch = bridgeCheckpoint(previous, original, edit, profile);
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
        // a full parse. Re-enter the V3 backend when there are no reusable
        // checkpoints instead of rebuilding the entire Markdown tree in JS.
        const candidate = backend && canProjectDocument && checked.strict && !previous
          ? backend.initial(source.toString(), blockOptions) : undefined;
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
        const patch = previous && bridgeCheckpoint(previous, original, edit, profile);
        if (patch) return patch;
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
    if (before && previous && edit) {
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
    const ownsFreshGraph = shared || (!!backend && !retain && options?.observer === undefined);
    const ownsNodes = ownsFreshGraph && !hasAuthorOrDeclarations && checked.embedding === readEmbedding(undefined) && options?.embedding === undefined;
    const canStrip = backend && ownsFreshGraph && hasAuthorOrDeclarations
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
    if (compiled.ok && (backend || owned)) {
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
    edit: SourceEdit | undefined, profile: boolean): CompilerV2Result | undefined {
    if (!original || !edit || !checked.ok || !canEditDocument || original.length * 32 >= checked.maxParseWork / 2
      || edit.to - edit.from + edit.inserted > 512) return;
    const output = { facts: { hasElse: false, hasLegacyFence: false, hasDisplayMath: false }, regionNodes: 0 };
    const nodes = lowerSyntax(previous.tree, previous.lexicalSpans > 0, undefined, false, output);
    const parsed = { nodes, diagnostics: [], syntaxNodes: previous.syntaxNodes, regionNodes: output.regionNodes };
    const text = source.toString();
    const patch = editDocumentSyntax(parsed, original.toString(), text, edit,
      part => parseDocumentSyntax(part, checked), checked.maxSyntaxNodes, !!backend);
    if (!patch) return;
    documentEditWork = text.length * 32;
    return compilePatch(text, patch, edit, profile);
  }

  function compilePatch(text: string, patch: NonNullable<ReturnType<typeof editDocumentSyntax>>,
    edit: SourceEdit, profile: boolean, previousDocument?: LocalCompileResult): CompilerV2Result {
    if (!checked.ok || recovering) return compileDocument(profile, patch);
    documentSyntax = patch.parsed.diagnostics.length ? undefined : { source: text, parsed: patch.parsed };
    const { result, semanticTasks } = runSemantics(text, () => compileLocalWithParser(text, options, checked,
      () => patch.parsed, semanticServices(), undefined, mark));
    if (profile) mark?.('publication-start');
    const published = shared
      ? (documentPublisher ??= new DocumentNodePublisher()).publish(result)
      : plainCompiledData(result);
    if (shared && published.ok) {
      preserveDocumentPublication(previousDocument?.ok ? previousDocument.document : undefined,
        published.document, edit, edit.inserted - (edit.to - edit.from));
    }
    if (profile) mark?.('publicationMs');
    return publishDocumentEdit(published, patch.start, patch.end, patch.parsed.nodes.length, 'evaluated', semanticTasks, patch.spans);
  }

  return {
    compile: profile => run(undefined, undefined, undefined, undefined, undefined, profile),
    advancePresentation: backend && ((text, leaf) => {
      if (!revision || documentResult) return false;
      const updated = backend.advance(revision, leaf, text.length - source.length);
      if (!updated) return false;
      revision = updated;
      source = SourceText.from(text);
      retainedControls = undefined;
      retainedNested = undefined;
      retainedProse = undefined;
      return true;
    }),
    edit(from, to, insert, profile) {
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
      } else if (lastGood && !(backend && documentSyntax?.source === original.toString() && documentEditWork !== undefined)) {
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
          const updated = previousDocument?.ok && !previousDocument.diagnostics.length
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
            const patch = editDocumentSyntax(documentSyntax.parsed, documentSyntax.source, text, edit, parse, checked.maxSyntaxNodes, !!backend);
            if (patch) return compilePatch(text, patch, edit, !!profile, previousDocument);
          }
        }
      }
      documentSyntax = undefined;
      return run(previous, edit, before, controls, nested, profile, original);
    },
  };
}
