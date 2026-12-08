import { readLocalCompileOptionsWithCapabilities } from '../../assemblies/default-option-check';
import { getLocalComponentDefinition } from '../../assemblies/default-registry';
import { DEFAULT_MAX_LOCAL_PARSE_WORK, MAX_LOCAL_DOCUMENT_LENGTH } from '../../contracts/limits';
import { inheritControlRevision, markControlRevision } from '../compilation/control-revision';
import { markStaticBlock } from '../compilation/static-block-identity';
import { inheritPresentationRevision, markPresentationRevision } from '../compilation/presentation-revision';
import { editControlLabel } from '../compilation/session/control-label-edit';
import { compileLocalWithParser } from '../compilation/compiler-pipeline';
import { compilerComponentConfigKey } from '../configuration/options-core';
import { NO_PARSER_CAPABILITIES } from '../parsing/parser-capabilities';
import { LocalSemanticCache } from '../compilation/session/semantic-cache';
import { compilePlotFormula, implicitGridSize, plotFormulaKind } from '../evaluation/math/latex';
import { sourceChange } from '../source/source-change';
import { plainLocalComponentManifest } from '../../sdk/manifest';
import { plainCompiledData } from '../transport/compiled-data';
import type { LocalCompileOptions, LocalCompileResult, LocalDocument } from '../types';
import { UnsupportedSyntax, type BlockOptions } from './block-parser';
import { parseRevision, unchangedWork, type SourceEdit, type SyntaxRevision, type SyntaxWork } from './revision';
import { isFlatControlSnapshot, publishFlatControls } from './control-label';
import { editNestedControlLabel, nestedNumericControls } from './nested-control-label';
import { SourceText } from './source-text';
import { lowerSyntax } from './syntax';
import { StaticMarkdownPublisher } from './static-markdown';
import { proseSnapshot, publishReusedProse, reuseAfterProseEdit, type ProseSnapshot } from './semantic-reuse';

function publishCompiled(result: LocalCompileResult): LocalCompileResult {
  if (!result.ok || !result.document.componentDefinitions?.length) return plainCompiledData(result);
  const { componentDefinitions } = result.document;
  const published = plainCompiledData({ ...result, document: { ...result.document, componentDefinitions: undefined } });
  const document: LocalDocument = published.document;
  document.componentDefinitions = Object.freeze(componentDefinitions.map(plainLocalComponentManifest));
  return published;
}

export type CompilerV2Result =
  | { readonly supported: true; readonly result: LocalCompileResult; readonly work: SyntaxWork & {
      readonly semantics: 'static' | 'evaluated' | 'reused';
    } }
  | { readonly supported: false; readonly offset: number; readonly reason: string };

export interface CompilerV2Session {
  compile(): CompilerV2Result;
  edit(from: number, to: number, insert: string): CompilerV2Result;
}

const unsupported = (offset: number, reason: string): CompilerV2Result => ({ supported: false, offset, reason });
let defaultOptions: ReturnType<typeof readLocalCompileOptionsWithCapabilities> | undefined;

/** Experimental source entry. A successful parse always comes from the V2 syntax tree. */
export function compileV2(source: string, options?: LocalCompileOptions): CompilerV2Result {
  return createSession(source, options, false).compile();
}

export function createCompilerV2Session(source: string, options?: LocalCompileOptions): CompilerV2Session {
  return createSession(source, options, true);
}

/** Internal rendering session. The consumer treats every publication as immutable. */
export function createCompilerV2SharedSession(source: string, options?: LocalCompileOptions): CompilerV2Session {
  return createSession(source, options, true, true);
}

function createSession(initial: string, input: LocalCompileOptions | undefined, retain: boolean, shared = false): CompilerV2Session {
  const checked = input === undefined
    ? defaultOptions ??= readLocalCompileOptionsWithCapabilities(undefined, NO_PARSER_CAPABILITIES)
    : readLocalCompileOptionsWithCapabilities(input, NO_PARSER_CAPABILITIES);
  const options = input ? Object.freeze({ ...input }) : undefined;
  const blockOptions: BlockOptions | undefined = !checked.ok ? undefined : {
    markdownBreaks: checked.markdownBreaks,
    gfm: true,
    maxMarkdownDepth: checked.maxMarkdownDepth,
    components: checked.schemaByName,
    externalNames: checked.externalComponentNames,
  };
  const staticPublisher = checked.ok && options?.embedding === undefined
    ? new StaticMarkdownPublisher(checked.config || !options?.hostComponents ? compilerComponentConfigKey(checked) : undefined)
    : undefined;
  let source = SourceText.from(initial);
  let revision: SyntaxRevision | undefined;
  let retainedSemantics: LocalSemanticCache | undefined;
  let retainedProse: ProseSnapshot | undefined;
  let retainedControls: Extract<LocalCompileResult, { ok: true }> | undefined;
  let retainedNested: typeof retainedControls;
  const canReuseControls = retain && checked.ok && options?.observer === undefined && options?.embedding === undefined
    && checked.componentByName.get('slider') === getLocalComponentDefinition('slider')
    && checked.componentByName.get('number') === getLocalComponentDefinition('number');

  function publishControls(result: NonNullable<typeof retainedControls>, work: SyntaxWork, semantics: 'evaluated' | 'reused'): CompilerV2Result {
    retainedControls = result;
    return { supported: true, result: shared ? result : publishFlatControls(result), work: { ...work, semantics } };
  }

  function run(
    previous?: SyntaxRevision, edit?: SourceEdit, before?: ProseSnapshot, controls?: typeof retainedControls,
    nested?: typeof retainedNested,
  ): CompilerV2Result {
    if (!checked.ok || !blockOptions) return unsupported(0, 'Compile options');
    if (checked.sourcePhase === 'streaming') return unsupported(0, 'Streaming source phase');
    if (checked.maxParseWork !== DEFAULT_MAX_LOCAL_PARSE_WORK) return unsupported(0, 'Custom parser work budget');
    if (source.length > MAX_LOCAL_DOCUMENT_LENGTH) return unsupported(0, 'Maximum document length');
    let work: SyntaxWork;
    try {
      if (revision) work = unchangedWork(revision);
      else {
        revision = parseRevision(source, blockOptions, previous, edit);
        work = revision.work;
      }
    } catch (error) {
      if (error instanceof UnsupportedSyntax) return unsupported(error.offset, error.reason);
      throw error;
    }
    const tree = revision.tree;
    const syntaxNodes = revision.syntaxNodes;
    if (syntaxNodes > checked.maxSyntaxNodes) return unsupported(0, 'Syntax node budget');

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
      return { supported: true, result: staticPublisher.compile(text, revision, shared, previous), work: { ...work, semantics: 'static' } };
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
    const semantic = retain ? retainedSemantics ??= new LocalSemanticCache() : new LocalSemanticCache();
    semantic.begin(checked.componentConfigKey);
    const hasLexical = revision.lexicalSpans !== 0;
    const hasAuthorOrDeclarations = revision.authorSpans !== 0;
    const parse = () => ({ nodes: lowerSyntax(tree, hasLexical), diagnostics: [], syntaxNodes, hasAuthorOrDeclarations });
    const compiled = compileLocalWithParser(text, options, checked, parse, {
      semantic,
      display: (value, block) => semantic.display(value, block),
      plotMath: { kind: plotFormulaKind, gridSize: implicitGridSize, compile: compilePlotFormula },
    });
    const published = publishCompiled(compiled);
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
    compile: () => run(),
    edit(from, to, insert) {
      const updated = source.replace(from, to, insert);
      if (updated === source) return run();
      const change = sourceChange(source.slice(from, to), insert);
      if (change.oldTo === change.from && change.newTo === change.from) return run();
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
      revision = undefined;
      retainedProse = undefined;
      retainedControls = undefined;
      retainedNested = undefined;
      return run(previous, edit, before, controls, nested);
    },
  };
}
