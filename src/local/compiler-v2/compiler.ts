import { readLocalCompileOptions } from '../../assemblies/default-options';
import { getLocalComponentDefinition } from '../../assemblies/default-registry';
import { DEFAULT_MAX_LOCAL_PARSE_WORK, MAX_LOCAL_DOCUMENT_LENGTH } from '../../contracts/limits';
import { inheritControlRevision, markControlRevision } from '../compilation/control-revision';
import { markStaticBlock } from '../compilation/static-block-identity';
import { inheritPresentationRevision, markPresentationRevision } from '../compilation/presentation-revision';
import { editControlLabel } from '../compilation/session/control-label-edit';
import { compileLocalWithParser } from '../compilation/compiler-pipeline';
import { compileLocalCore, invalidOptionsResult } from '../compilation/compiler-core';
import { compileLocalRecoveringTracked, compileLocalStreamingTracked } from '../compilation/streaming';
import { readEmbedding } from '../configuration/embedding';
import { compilerComponentConfigKey } from '../configuration/options-core';
import { LocalParseSession } from '../parsing/parse-session';
import { LocalSemanticCache } from '../compilation/session/semantic-cache';
import { compilePlotFormula, implicitGridSize, plotFormulaKind } from '../evaluation/math/latex';
import { sanitizeLocalHtmlFragment } from '../html/html';
import { sourceChange } from '../source/source-change';
import { plainCompiledData } from '../transport/compiled-data';
import type { LocalCompileOptions, LocalCompileResult, LocalNode, LocalSourcePhase } from '../types';
import { DocumentContextRequired, type BlockOptions } from './block-parser';
import { parseRevision, unchangedWork, type SourceEdit, type SyntaxRevision, type SyntaxWork } from './revision';
import { isFlatControlSnapshot, publishFlatControls } from './control-label';
import { parseDocumentSyntax, type ParsedLocal } from './document-parser';
import { editDocumentBlock } from './document-edit';
import { editNestedControlLabel, nestedNumericControls } from './nested-control-label';
import { SourceText } from './source-text';
import { lowerSyntax } from './syntax';
import { StaticMarkdownPublisher } from './static-markdown';
import { proseSnapshot, publishReusedProse, reuseAfterProseEdit, type ProseSnapshot } from './semantic-reuse';

export interface CompilerV2Result {
  readonly supported: true;
  readonly result: LocalCompileResult;
  readonly work: SyntaxWork & {
    readonly scope?: 'document';
    readonly semantics: 'static' | 'evaluated' | 'reused';
    readonly documentTimings?: Readonly<Record<string, number>>;
  };
}

export interface CompilerV2Session {
  compile(collectPerformance?: boolean): CompilerV2Result;
  edit(from: number, to: number, insert: string, collectPerformance?: boolean): CompilerV2Result;
}

let defaultOptions: ReturnType<typeof readLocalCompileOptions> | undefined;

/** Compile a document through the V2 grammar. */
export function compileV2(
  source: string, options?: LocalCompileOptions, mark?: (stage: string) => void,
): CompilerV2Result {
  return createSession(source, options, false, false, undefined, mark).compile();
}

export function createCompilerV2Session(source: string, options?: LocalCompileOptions): CompilerV2Session {
  return createSession(source, options, true);
}

export type InitialParser = (source: string, options: BlockOptions) => SyntaxRevision | ParsedLocal | undefined;

interface ParserBackend {
  initial: InitialParser;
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
  let documentParser: LocalParseSession | undefined;
  let retainedSemantics: LocalSemanticCache | undefined;
  let retainedProse: ProseSnapshot | undefined;
  let retainedControls: Extract<LocalCompileResult, { ok: true }> | undefined;
  let retainedNested: typeof retainedControls;
  const canReuseControls = retain && checked.ok && options?.observer === undefined && options?.embedding === undefined
    && checked.componentByName.get('slider') === getLocalComponentDefinition('slider')
    && checked.componentByName.get('number') === getLocalComponentDefinition('number');
  const canEditDocument = retain && checked.ok && checked.strict && preview !== 'streaming'
    && options?.observer === undefined && options?.embedding === undefined && options?.config === undefined
    && options?.hostComponents === undefined && options?.limits === undefined;

  function publishControls(result: NonNullable<typeof retainedControls>, work: SyntaxWork, semantics: 'evaluated' | 'reused'): CompilerV2Result {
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
    const result = compileLocalCore(text, options, checked, { ...semantic, parser }, tree => { parsed = tree; }, mark);
    return { result, parsed };
  }

  function semanticServices() {
    const semantic = retain ? retainedSemantics ??= new LocalSemanticCache() : new LocalSemanticCache();
    if (checked.ok) semantic.begin(checked.componentConfigKey);
    return {
      semantic,
      display: (value: string, block: boolean) => semantic.display(value, block),
      htmlFragment: sanitizeLocalHtmlFragment,
      plotMath: { kind: plotFormulaKind, gridSize: implicitGridSize, compile: compilePlotFormula },
    };
  }

  function compileDocument(profile: boolean, initialTree?: ParsedLocal): CompilerV2Result {
    if (documentResult) {
      const { work, result } = documentResult;
      return {
        supported: true, result: shared ? result : plainCompiledData(result),
        work: { scope: 'document', semantics: 'reused', reparsedFrom: 0, reparsedTo: 0,
          scannedCodeUnits: 0, parsedSpans: 0, reusedSpans: work.parsedSpans + work.reusedSpans },
      };
    }
    const text = invalidSource ? invalidSource.value : source.toString();
    const services = retain && checked.ok ? {
      parser: documentParser ??= backend?.document() ?? new LocalParseSession(),
      semantic: retainedSemantics ??= new LocalSemanticCache(),
    } : undefined;
    const collectPerformance = profile || options?.observer?.onTrace !== undefined;
    const recovered = preview === 'streaming'
      ? compileLocalStreamingTracked(text, options, services, collectPerformance)
      : preview && checked.ok && !checked.strict
        ? compileLocalRecoveringTracked(text, options, services, collectPerformance)
        : undefined;
    const compiled = recovered ?? (initialTree && checked.ok ? {
      result: compileLocalWithParser(text, options, checked, () => initialTree, semanticServices(), undefined, mark),
      parsed: initialTree,
    } : compileOptionsCheckedDocument(text, services?.parser));
    const published = plainCompiledData(compiled.result);
    const outcome: CompilerV2Result = {
      supported: true, result: published,
      work: { scope: 'document', semantics: 'evaluated', reparsedFrom: 0, reparsedTo: source.length,
        scannedCodeUnits: source.length, parsedSpans: compiled.parsed?.nodes.length ?? 0, reusedSpans: 0,
        ...(profile && recovered ? { documentTimings: recovered.timings } : {}) },
    };
    if (retain && checked.ok) {
      const work = compiled.parsed?.work?.parseWork;
      documentEditWork = canEditDocument && published.ok && !published.diagnostics.length && !published.recoveries?.length
        ? work : undefined;
      if (shared && documentEditWork !== undefined && published.ok) {
        markPresentationRevision(published.document, false);
        for (const node of published.document.nodes) markStaticBlock(node, {});
      }
      documentResult = outcome;
      if (!shared) return { ...outcome, result: plainCompiledData(outcome.result) };
    }
    return outcome;
  }

  function run(
    previous?: SyntaxRevision, edit?: SourceEdit, before?: ProseSnapshot, controls?: typeof retainedControls,
    nested?: typeof retainedNested, profile = false,
  ): CompilerV2Result {
    if (invalidSource || !checked.ok || !blockOptions || source.length > MAX_LOCAL_DOCUMENT_LENGTH || documentResult) {
      return compileDocument(profile);
    }
    // A definition edit can change a paragraph anywhere in the document.
    if (previous?.hasDocumentReferences) { previous = undefined; edit = undefined; }
    let work: SyntaxWork;
    try {
      if (revision) work = unchangedWork(revision);
      else {
        mark?.('checkpoint-start');
        const candidate = backend && canEditDocument && checked.strict && !previous && !edit
          ? backend.initial(source.toString(), blockOptions) : undefined;
        if (candidate && 'nodes' in candidate) {
          mark?.('checkpointMs');
          return compileDocument(profile, candidate);
        }
        revision = candidate ?? parseRevision(source, blockOptions, previous, edit);
        mark?.('checkpointMs');
        work = revision.work;
      }
    } catch (error) {
      if (error instanceof DocumentContextRequired) return compileDocument(profile);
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
    const ownsNodes = shared && !hasAuthorOrDeclarations && checked.embedding === readEmbedding(undefined) && options?.embedding === undefined;
    const attrs = ownsNodes ? [] as Record<string, string>[] : undefined;
    const checkpointFacts = { hasElse: false, hasLegacyFence: false, hasDisplayMath: false };
    let lowered: LocalNode[] | undefined;
    const parse = () => ({
      nodes: lowered = lowerSyntax(tree, hasLexical, undefined, false, { ownedAttrs: attrs, facts: checkpointFacts }),
      diagnostics: [], syntaxNodes, hasAuthorOrDeclarations, checkpointFacts,
    });
    const compiled = compileLocalWithParser(text, options, checked, parse,
      { ...semanticServices(), ownedCheckpointNodes: ownsNodes }, undefined, mark);
    let owned: Set<object> | undefined;
    if (attrs && compiled.ok && compiled.diagnostics.length === 0 && compiled.document.nodes === lowered) {
      // Normalize these fresh dictionaries only after semantics, keeping
      // inherited properties out of every validation/diagnostic lookup.
      for (const attributeMap of attrs) Object.setPrototypeOf(attributeMap, Object.prototype);
      owned = new Set([compiled.document.nodes]);
      const dependencies = compiled.document.dependencies;
      if (dependencies && Object.getPrototypeOf(dependencies) === Object.prototype) owned.add(dependencies);
    }
    const published = plainCompiledData(compiled, true, owned);
    if (canReuseControls && isFlatControlSnapshot(published)) {
      if (shared) markControlRevision(published.document);
      return publishControls(published, work, 'evaluated');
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
    return { supported: true, result: published, work: { ...work, semantics: 'evaluated' } };
  }

  return {
    compile: profile => run(undefined, undefined, undefined, undefined, undefined, profile),
    edit(from, to, insert, profile) {
      if (invalidSource) throw new TypeError('Document source must be a string.');
      const updated = source.replace(from, to, insert);
      if (updated === source) return run(undefined, undefined, undefined, undefined, undefined, profile);
      const change = sourceChange(source.slice(from, to), insert);
      if (change.oldTo === change.from && change.newTo === change.from) return run(undefined, undefined, undefined, undefined, undefined, profile);
      source = updated;
      const previous = revision;
      const before = retainedProse;
      const edit = {
        from: from + change.from,
        to: from + change.oldTo,
        inserted: change.newTo - change.from,
      };
      const controls = retainedControls;
      const nested = retainedNested;
      const previousDocument = documentResult?.result;
      revision = undefined;
      documentResult = undefined;
      retainedProse = undefined;
      retainedControls = undefined;
      retainedNested = undefined;
      if (checked.ok && documentEditWork !== undefined && previousDocument?.ok
        && source.length <= MAX_LOCAL_DOCUMENT_LENGTH
        && edit.to - edit.from + edit.inserted <= 512) {
        // Leave room for each changed string's contribution to the document
        // scans and the isolated block passes. Recheck the full budget once
        // repeated edits consume this allowance.
        documentEditWork += (edit.to - edit.from + edit.inserted + 1) * 32;
        if (documentEditWork < checked.maxParseWork / 2) {
          const updated = editDocumentBlock(previousDocument, source.toString(), edit,
            text => parseDocumentSyntax(text, checked));
          if (updated) {
            const { result, start, end } = updated;
            if (shared) {
              const before = previousDocument.document;
              const after = result.document;
              // The runtime keeps its compiled computation and validation
              // indexes when the edit leaves their source ranges intact.
              if (before.computations === after.computations && before.validations === after.validations) {
                inheritPresentationRevision(before, after);
              } else {
                markPresentationRevision(after, false);
              }
            }
            documentResult = { supported: true, result, work: {
              scope: 'document', semantics: 'reused', reparsedFrom: start, reparsedTo: end,
              scannedCodeUnits: end - start, parsedSpans: 1, reusedSpans: result.document.nodes.length - 1,
            } };
            return shared ? documentResult : { ...documentResult, result: plainCompiledData(result) };
          }
        }
      }
      return run(previous, edit, before, controls, nested, profile);
    },
  };
}
