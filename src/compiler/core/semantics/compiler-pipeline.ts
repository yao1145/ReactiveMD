import type { ParsedLocal } from '../syntax/document-parser';
import { lowerDocumentExpressions } from './document-expressions';
import type { CheckpointNodeFacts } from '../syntax/syntax';
import {
  LOCAL_SYNTAX_VERSION,
  type Diagnostic,
  type LocalCompileOptions,
  type LocalCompileResult,
  type LocalDocument,
  type LocalNode,
  type LocalRecovery,
  type LocalValue,
  type SourceRange,
} from '../../../local/types';
import type { NormalizedComponent } from '../../../contracts/component-kernel';
import { activeLocalFontAliases, LOCAL_TEXT_COMPONENT_ID, localTextFontChoices } from '../../../contracts/font-aliases';
import type { LocalComponentDefinition } from '../../../sdk/types';
import { readEmbedding } from '../../../local/configuration/embedding';
import { compilerComponentConfigKey, type LocalOptionCheck } from '../../../local/configuration/options-core';
import {
  reportWarning,
  type CompileState,
  type LocalCompilerCoreServices,
} from './compiler-services';
import {
  MAX_LOCAL_DIAGNOSTIC_LENGTH,
  MAX_LOCAL_DIAGNOSTICS,
} from '../../../contracts/limits';
import {
  diagnosticEnglish,
  localDiagnosticDetails,
  type LocalDiagnosticDetails,
} from '../../../local/configuration/diagnostics';
import { localCodeUnitPrefix, SourceContext } from '../../../local/source/source-context';
import {
  collectEntries,
  collectLegacyFences,
  compileKernelMetadata,
  componentDefinitionsFor,
  extensionRequirements,
  reportUnmatchedHostComponents,
  validateComponentStructure,
  validateConditionalBranches,
  type ReportDiagnostic,
} from './compiler-structure';
import { attachTableShapes, computeSelections, validateTables } from './compiler-tables';
import { bindingKinds, resolveBindings } from './compiler-bindings';
import {
  collectDynamicConstraints,
  resolveComputations,
  resolveExternals,
  resolveSlotBindings,
  slotMap,
  stripDeclarationNodes,
} from './compiler-declarations';
import { validateExpressions, validateNavigation } from './compiler-expressions';
import {
  validateDataTables,
  validateDynamicOptions,
  validateGeneratedCharts,
  validatePlots,
  validateValidations,
} from '../diagnostics/compiler-validation';
import { cloneValue } from './compiler-values';
import { attachNodeDependencies } from '../../../local/compilation/dependencies';
import { compileDocumentCapabilities } from './compiler-capabilities';
import { applyEmbedding, collectEmbeddingRejections, compileEmbeddingAttributes, embeddingFallback, replaceEmbeddingNodes, type EmbeddingRejection } from './compiler-embedding';
import { localDocumentRequiresRuntime } from '../../../local/compilation/runtime-requirement';
import { collectChoiceConstraints } from './compiler-choices';
import { collectUsedComponents } from './component-usage';
import { expandLocalMacros, type LocalMacroExpansion } from './compiler-macros';
import { MACRO_NODE_PREFIX } from '../../../local/evaluation/expression/internal-names';
import { sha256Utf16 } from '../../../contracts/sha256-utf16';

/**
 * Attach parser recovery records to a result. An empty list or a strict pass
 * that recovered nothing leaves the result shape untouched, preserving the
 * historical snapshots. Recoveries never turn a failure into a success: the
 * caller decides `ok` from the remaining diagnostics alone.
 */
function withRecoveries(
  result: LocalCompileResult,
  recoveries: readonly LocalRecovery[] | undefined,
): LocalCompileResult {
  if (!recoveries || recoveries.length === 0) return result;
  return { ...result, recoveries: [...recoveries] };
}

/** Fields the unified options/registry layer exposes in phase two. */
interface UnifiedRegistryCheck {
  schemaByName?: ReadonlyMap<string, NormalizedComponent>;
  componentByName?: ReadonlyMap<string, LocalComponentDefinition>;
  legacyHostNames?: ReadonlySet<string>;
}

function registrySchemaMap(check: LocalOptionCheck & UnifiedRegistryCheck): ReadonlyMap<string, NormalizedComponent> {
  // The unified registry is authoritative; there is no second schema table.
  return check.schemaByName ?? new Map();
}

function registryDefinitionMap(check: LocalOptionCheck & UnifiedRegistryCheck): ReadonlyMap<string, LocalComponentDefinition> {
  return check.componentByName ?? new Map();
}

function documentSchemas(check: Extract<LocalOptionCheck, { ok: true }>, theme: string | undefined) {
  const registry = registrySchemaMap(check);
  const text = registry.get('text');
  const font = text?.props.font;
  if (!text || font?.kind !== 'enum' || check.componentByName.get('text')?.id !== LOCAL_TEXT_COMPONENT_ID) return registry;
  const aliases = activeLocalFontAliases(check.config, theme);
  if (!Object.keys(aliases).length) return registry;
  return new Map(registry).set('text', {
    ...text,
    props: { ...text.props, font: { ...font, values: localTextFontChoices(aliases, font.values) } },
  });
}

type PipelineSyntax = ParsedLocal & {
  readonly hasAuthorOrDeclarations?: boolean;
  /** Proven by lowering before any author/embedding rewrites. */
  readonly checkpointFacts?: Readonly<CheckpointNodeFacts>;
};

type ParseSource = (
  source: string,
  context: SourceContext,
  literalRanges?: readonly SourceRange[],
) => PipelineSyntax;

const MAX_EMBEDDING_REPLAYS = 16;

interface ParsedCompile {
  source: string;
  options: LocalCompileOptions | undefined;
  optionCheck: Extract<LocalOptionCheck, { ok: true }>;
  services?: LocalCompilerCoreServices;
  parsed: PipelineSyntax;
  sourceContext: SourceContext;
  diagnostics: Diagnostic[];
  report: ReportDiagnostic;
  recoveries?: readonly LocalRecovery[];
  mark?: (name: string) => void;
}

/**
 * Run the shared semantic pipeline with a parser supplied by the caller. Source
 * shape and options must already be validated. The
 * validated `optionCheck` is the option snapshot this pass reads, so later
 * mutation of the caller's options object cannot change compilation semantics.
 *
 * Services supply optional reusable semantic products and checks.
 */
export function compileLocalWithParser(
  source: string,
  options: LocalCompileOptions | undefined,
  optionCheck: Extract<LocalOptionCheck, { ok: true }>,
  parse: ParseSource,
  services?: LocalCompilerCoreServices,
  capture?: (tree: ParsedLocal) => void,
  mark?: (name: string) => void,
  literalRanges?: readonly SourceRange[],
): LocalCompileResult {
  const diagnostics: Diagnostic[] = [];
  const sourceContext = new SourceContext(source, services?.sourceIndex?.(source));
  let macroExpansion: LocalMacroExpansion | undefined;
  const report: ReportDiagnostic = (
    code: string,
    message: string | LocalDiagnosticDetails,
    start: number,
    end = start + 1,
    details?: LocalDiagnosticDetails,
    relatedRanges?: Diagnostic['relatedRanges'],
    bindingNodeId?: string,
  ) => {
    // Key-first calls derive the English text from the registered template,
    // so the same diagnostic id cannot drift between message and translation.
    const resolved = typeof message === 'string' ? details : message;
    const text = typeof message === 'string' ? message : diagnosticEnglish(message);
    const bindingKey = resolved?.params?.key;
    if (macroExpansion && typeof bindingKey === 'string'
      && (code.startsWith('local.binding.') || code === 'local.initial.duplicate')) {
      const mappings = macroExpansion.mappings.get(bindingKey) ?? [];
      const path = bindingNodeId?.startsWith(MACRO_NODE_PREFIX) ? bindingNodeId.split(':')[1] : undefined;
      const mapping = mappings.find(item => item.path === path)
        ?? (mappings.length === 1 ? mappings[0] : undefined);
      if (mapping) {
        code = 'local.macro.output';
        start = mapping.range.start;
        end = mapping.range.end;
        relatedRanges = mapping.related;
      }
    }
    if (diagnostics.length >= MAX_LOCAL_DIAGNOSTICS) {
      // Parser warnings can fill the budget first; a real error still needs to
      // be visible, so replace the newest disposable warning.
      let index = diagnostics.length - 1;
      while (index >= 0 && diagnostics[index].severity !== 'warning') index -= 1;
      if (index < 0) return;
      diagnostics.splice(index, 1);
    }
    const safeStart = Math.max(0, Math.min(source.length, start));
    const safeEnd = Math.max(safeStart, Math.min(source.length, Math.max(safeStart, end)));
    const lineIndex = sourceContext.lineIndexAt(safeStart);
    const bounded = localDiagnosticDetails(resolved?.key ?? code, resolved?.params);
    let related: Map<string, NonNullable<Diagnostic['relatedRanges']>[number]> | undefined;
    const addRelated = (ranges: NonNullable<Diagnostic['relatedRanges']>) => {
      related ??= new Map();
      for (const item of ranges) {
        if (related.size === 16) break;
        if (item.range.start !== safeStart || item.range.end !== safeEnd) {
          related.set(item.role + ':' + item.range.start + ':' + item.range.end, item);
        }
      }
    };
    if (relatedRanges?.length) addRelated(relatedRanges);
    else if (macroExpansion) {
      // The same definition location may be checked under multiple calls.
      // Prefer the narrowest authored site and include each matching use.
      let width = Infinity;
      for (const origin of macroExpansion.origins) {
        if (origin.range.start > safeStart || origin.range.end <= safeStart) continue;
        const candidate = origin.range.end - origin.range.start;
        if (candidate > width) continue;
        if (candidate < width) {
          width = candidate;
          related?.clear();
        }
        addRelated(origin.related);
      }
    }
    diagnostics.push({
      code,
      message: text.length > MAX_LOCAL_DIAGNOSTIC_LENGTH
        ? `${localCodeUnitPrefix(text, MAX_LOCAL_DIAGNOSTIC_LENGTH - 1)}…`
        : text,
      severity: 'error',
      range: { start: safeStart, end: safeEnd },
      ...(related?.size ? { relatedRanges: [...related.values()] } : {}),
      line: lineIndex + 1,
      column: safeStart - sourceContext.lineStarts[lineIndex] + 1,
      messageKey: bounded.key,
      phase: code.includes('budget') ? 'resource' : code === 'local.parse' ? 'parse' : 'semantic',
      recoverable: false,
      ...(bounded.params ? { params: bounded.params } : {}),
    });
  };

  let parsed: PipelineSyntax;
  try {
    mark?.('parse-start');
    parsed = parse(source, sourceContext, literalRanges);
    capture?.(parsed);
    mark?.('parseMs');
  } catch (error) {
    report('local.parse', `Cannot parse document: ${error instanceof Error ? error.message : String(error)}`, 0, undefined, {
      key: 'local.parse.document',
      params: { detail: error instanceof Error ? error.message : String(error) },
    });
    return { ok: false, diagnostics };
  }
  diagnostics.push(...parsed.diagnostics);
  const recoveries = parsed.recoveries;
  // Never evaluate const declarations or construct an executable document
  // after an explicit syntax-version mismatch or malformed version header.
  if (diagnostics.some(item => item.severity === 'error' && item.code.startsWith('local.version.'))) {
    // Parsing may have completed a loose-mode recovery before the version
    // gate. Retain only its matching warnings alongside the fatal version
    // diagnostics; semantic evaluation still does not run.
    const recoveredWarnings = new Set((recoveries ?? []).map(recovery =>
      `${recovery.code}:${recovery.causeRange.start}:${recovery.causeRange.end}`));
    return withRecoveries(
      { ok: false, diagnostics: diagnostics.filter(item => item.code.startsWith('local.version.')
        || (item.severity === 'warning' && recoveredWarnings.has(`${item.code}:${item.range.start}:${item.range.end}`))) },
      recoveries,
    );
  }

  const revision = parsed.versionDeclaration;
  if (revision?.features?.includes('macros')) {
    const conflict = ['macro', 'use'].find(name => optionCheck.schemaByName.has(name));
    if (conflict) {
      report('local.macro.conflict', { key: 'local.macro.conflict', params: { name: conflict } }, revision.range.start, revision.range.end);
      return withRecoveries({ ok: false, diagnostics }, recoveries);
    }
    const expanded = expandLocalMacros(parsed.nodes, source, optionCheck.schemaByName,
      parsed.syntaxNodes ?? 0, optionCheck.maxSyntaxNodes, report);
    if (!expanded) return withRecoveries({ ok: false, diagnostics }, recoveries);
    macroExpansion = expanded;
    parsed = { ...parsed, nodes: expanded.nodes, hasAuthorOrDeclarations: true, hasAuthorContent: undefined, checkpointFacts: undefined };
  }

  // A fenced `reactive-md` block keeps the legacy configuration language name
  // (state/actions/data/computed). Ordinary markdown/text code fences stay
  // literal and are not diagnosed.
  for (const code of parsed.checkpointFacts?.hasLegacyFence === false ? [] : collectLegacyFences(parsed.nodes)) {
    report(
      'local.legacy',
      'Legacy reactive-md configuration fences (state/data/computed/actions, etc.) are not part of the local interaction syntax; select legacy mode explicitly in the host.',
      code.range.start,
      code.range.end,
      { key: 'local.legacy' },
    );
  }

  const graph = optionCheck.embedding === readEmbedding(undefined) ? services?.graph : undefined;
  graph?.configure(JSON.stringify([parsed.theme ?? 'default', !!macroExpansion]));
  const context: ParsedCompile = { source, options, optionCheck, services: services && { ...services, graph }, parsed, sourceContext, diagnostics, report, recoveries, mark };
  if (optionCheck.embedding.onUnsupported !== 'fallback') return compileParsedLocal(context)!;

  const baseDiagnostics = diagnostics.slice();
  const fallbacks = new Map<string, EmbeddingRejection>();
  const rejected = new Map<string, EmbeddingRejection>();
  for (let passes = 0; ; passes++) {
    const result = compileParsedLocal(context, fallbacks, rejected);
    if (result) return result;
    if (passes >= MAX_EMBEDDING_REPLAYS) {
      report('local.budget.embedding', { key: 'local.budget.embedding', params: { limit: MAX_EMBEDDING_REPLAYS } }, 0);
      diagnostics.sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end);
      return withRecoveries({ ok: false, diagnostics }, recoveries);
    }
    // Rebuild from the original parse with the rejected subtrees replaced.
    // Discard the old pass, including any derived bindings and diagnostics.
    for (const [id, reason] of rejected) fallbacks.set(id, reason);
    rejected.clear();
    diagnostics.length = 0;
    diagnostics.push(...baseDiagnostics);
  }
}

/** Return undefined when this pass found nodes to replace before compiling again. */
function compileParsedLocal(
  { source, options, optionCheck, services, parsed, sourceContext, diagnostics, report, recoveries, mark }: ParsedCompile,
  fallbacks?: ReadonlyMap<string, EmbeddingRejection>,
  rejected?: Map<string, EmbeddingRejection>,
): LocalCompileResult | undefined {
  const state: CompileState = {
    semantic: services?.semantic,
    graph: services?.graph,
    macroExpansion: parsed.versionDeclaration?.features?.includes('macros'),
    display: services?.display,
    htmlFragment: services?.htmlFragment,
    plotMath: services?.plotMath,
    source,
    get lineStarts() { return sourceContext.lineStarts; },
    nodes: parsed.nodes,
    diagnostics,
    schemaByName: documentSchemas(optionCheck, parsed.theme),
    definitionsByName: registryDefinitionMap(optionCheck),
    report,
    entries: [],
    attrs: new Map(),
    options: new Map(),
    tabs: new Map(),
    steps: new Map(),
    selections: new Map(),
    diagramNodes: new Map(),
    checklists: new Map(),
    tables: new Map(),
    tableShapes: new Map(),
    bindingSlots: Object.create(null),
    bindingKinds: {},
    computationKinds: {},
    computations: {},
    externals: {},
    externalKinds: {},
    dynamicConstraints: {},
    expressionKinds: new Map(),
  };

  const reportForNode = rejected && collectEmbeddingRejections(report, rejected);
  const rejectAttribute = reportForNode && ((node: LocalNode) =>
    reportForNode(node)('local.embedding.attribute', { key: 'local.embedding.attribute' }, node.range.start, node.range.end));

  if (parsed.checkpointFacts?.hasElse !== false) validateConditionalBranches(state);
  if (fallbacks?.size) state.nodes = replaceEmbeddingNodes(state.nodes, node => {
    const reason = fallbacks.get(node.id);
    return reason && embeddingFallback(state, node, optionCheck.embedding, reason.code, reason.message, reason.details);
  });
  applyEmbedding(state, optionCheck.embedding);
  const checkCalls = optionCheck.documentExpressions && lowerDocumentExpressions(state, optionCheck.documentExpressions);
  if (optionCheck.documentExpressions && !checkCalls) return withRecoveries({ ok: false, diagnostics }, recoveries);
  const processAuthorNodes = parsed.hasAuthorOrDeclarations !== false;
  const capabilities = processAuthorNodes && parsed.hasAuthorContent !== false
    ? compileDocumentCapabilities(state, optionCheck.html, optionCheck.maxSyntaxNodes, optionCheck.embedding)
    : undefined;
  if (rejected && diagnostics.some(item => item.severity === 'error'
    && (item.code.startsWith('local.budget') || item.code === 'local.parse'))) {
    return withRecoveries({ ok: false, diagnostics }, recoveries);
  }
  // No publication index spans an embedding replay or a declaration strip.
  const publication = services?.ownedCheckpointNodes && !processAuthorNodes && !rejected
    && optionCheck.embedding === readEmbedding(undefined) ? { postorder: [] as LocalNode[] } : undefined;
  const { interpolations, hostNodes, usedComponentNames } =
    collectEntries(state.nodes, null, state.entries, state, publication);
  compileEmbeddingAttributes(state, rejectAttribute);
  mark?.('attributesMs');
  if (rejected?.size) return;

  for (const entry of state.entries) {
    validateComponentStructure(entry, reportForNode ? { ...state, report: reportForNode(entry.node) } : state);
  }
  if (rejected?.size) return;
  computeSelections(state, reportForNode);
  mark?.('structureMs');
  if (rejected?.size) return;

  const bindings = resolveBindings(state);
  resolveSlotBindings(state, bindings);
  state.bindingKinds = bindingKinds(bindings);
  mark?.('bindingsMs');

  resolveExternals(state);
  resolveComputations(state, reportForNode, checkCalls);
  if (rejected?.size) return;
  mark?.('computationsMs');
  collectDynamicConstraints(state);
  if (state.graph) {
    const kinds = { ...state.bindingKinds, ...state.externalKinds, ...state.computationKinds };
    state.graph.sync('kind', new Map(Object.entries(kinds)));
    state.graph.sync('writable', new Map(Object.entries(state.bindingKinds)));
    state.graph.sync('option-alias', new Map(Object.entries(state.computations).map(([name, computation]) =>
      [name, JSON.stringify([computation.source, Array.isArray(computation.value) && computation.value.length === 0])])));
    state.symbolKinds = kinds;
    state.bindingKinds = state.graph.watch('writable', state.bindingKinds);
  }

  if (checkCalls) {
    checkCalls.check();
    if (diagnostics.some(item => item.severity === 'error')) {
      diagnostics.sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end);
      return withRecoveries({ ok: false, diagnostics }, recoveries);
    }
  }
  validateExpressions(state, rejectAttribute, reportForNode, interpolations);
  state.graph?.sync('interpolation', state.expressionKinds);
  mark?.('expressionsMs');
  validateDynamicOptions(state, rejectAttribute);
  validateGeneratedCharts(state, rejectAttribute);
  validateDataTables(state, rejectAttribute);
  const choiceConstraints = collectChoiceConstraints(state, bindings, rejectAttribute);
  mark?.('dataTablesMs');
  const validations = validateValidations(state, rejectAttribute);
  mark?.('validationsMs');
  if (rejected?.size) return;
  validatePlots(state, reportForNode);
  mark?.('plotsMs');
  const tables = validateTables(state, reportForNode);
  mark?.('tablesMs');
  if (rejected?.size) return;

  const initialState: Record<string, LocalValue> = {};
  for (const [key, binding] of Object.entries(bindings)) initialState[key] = cloneValue(binding.initial);
  validateNavigation(state, bindings, initialState, reportForNode);
  if (rejected?.size) return;
  reportUnmatchedHostComponents(state.nodes, state, hostNodes);
  mark?.('hostAndNavigationMs');
  const displayNodes = state.display && parsed.checkpointFacts?.hasDisplayMath !== false
    ? [...state.nodes] : [];
  while (displayNodes.length && diagnostics.length < MAX_LOCAL_DIAGNOSTICS) {
    const node = displayNodes.pop()!;
    if (node.type === 'math' || node.type === 'inlineMath') {
      const delimiterLength = source.startsWith('\\\\[', node.range.start) ? 3
        : node.type === 'math' || source.startsWith('\\(', node.range.start) ? 2 : 1;
      const base = node.range.start + delimiterLength;
      if (state.display) {
        for (const issue of state.display(node.value ?? '', node.type === 'math')) {
          reportWarning(state, issue.code, issue.message, base + issue.start, base + issue.end, {
            key: issue.messageKey, params: issue.params,
          });
        }
      }
    } else if (node.children) displayNodes.push(...node.children);
  }
  mark?.('mathDisplayMs');

  diagnostics.sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end);
  const hasError = diagnostics.some((diagnostic) => diagnostic.severity === 'error');
  if (hasError) return withRecoveries({ ok: false, diagnostics }, recoveries);

  const bindingSlots = slotMap(state);
  const computationNames = Object.keys(state.computations);
  const externalNames = Object.keys(state.externals);
  const dynamicConstraints = Object.keys(state.dynamicConstraints).length
    ? state.dynamicConstraints
    : undefined;
  const extensions = extensionRequirements(state.nodes, optionCheck.sdkByName, hostNodes);
  const kernelMetadata = compileKernelMetadata(state, bindings);
  const usedDefinitions = componentDefinitionsFor(state);
  const nodes = processAuthorNodes ? stripDeclarationNodes(state.nodes) : state.nodes;
  const macroConfigKey = parsed.versionDeclaration?.features?.includes('macros') ? sha256Utf16(JSON.stringify({
    registry: compilerComponentConfigKey(optionCheck),
    host: optionCheck.hostComponents,
    html: optionCheck.html,
    embedding: optionCheck.embedding,
    markdownBreaks: optionCheck.markdownBreaks,
    parser: services?.parserCapabilities ?? Object.keys(optionCheck.capabilities).sort(),
  })) : undefined;
  const document: LocalDocument = {
    syntax: 'local',
    source,
    ...((optionCheck.config || !options?.hostComponents)
      ? { componentConfigKey: compilerComponentConfigKey(optionCheck) } : {}),
    syntaxVersion: LOCAL_SYNTAX_VERSION,
    ...(macroConfigKey ? { macroConfigKey } : {}),
    ...(optionCheck.documentExpressions ? { documentExpressions: {
      protocol: optionCheck.documentExpressions.protocol, key: optionCheck.documentExpressions.key,
    } } : {}),
    ...(parsed.versionDeclaration ? { versionDeclaration: parsed.versionDeclaration } : {}),
    nodes,
    usedComponents: usedComponentNames ? Object.freeze([...usedComponentNames]) : collectUsedComponents(nodes),
    ...(capabilities ? { capabilities } : {}),
    initialState,
    bindings,
    // The compiler uses only the registered font names and never loads CSS.
    theme: parsed.theme ?? 'default',
    ...(parsed.themeRange ? { themeRange: parsed.themeRange } : {}),
    ...(bindingSlots ? { bindingSlots } : {}),
    ...(computationNames.length ? { computations: state.computations } : {}),
    ...(externalNames.length ? { externals: state.externals } : {}),
    ...(dynamicConstraints ? { dynamicConstraints } : {}),
    ...(choiceConstraints.length ? { choiceConstraints } : {}),
    ...(validations.length ? { validations } : {}),
    ...(extensions ? { extensions } : {}),
    kernel: kernelMetadata,
    ...(usedDefinitions.length ? { componentDefinitions: Object.freeze(usedDefinitions) } : {}),
  };
  attachNodeDependencies(document, optionCheck.registry, state.semantic, publication?.postorder, services?.publishDependencies);
  attachTableShapes(document, tables);
  document.requiresRuntime = localDocumentRequiresRuntime(document);
  mark?.('publicationMs');
  return withRecoveries({ ok: true, document, diagnostics }, recoveries);
}
