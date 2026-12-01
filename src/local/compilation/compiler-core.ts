import { parseLocalCore, type ParsedLocal } from '../parsing/parser-core';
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
} from '../types';
import type { NormalizedComponent } from '../../contracts/component-kernel';
import { activeLocalFontAliases, LOCAL_TEXT_COMPONENT_ID, localTextFontChoices } from '../../contracts/font-aliases';
import type { LocalComponentDefinition } from '../../sdk/types';
import { compilerComponentConfigKey, type LocalOptionCheck } from '../configuration/options-core';
import {
  reportWarning,
  type CompileState,
  type LocalCompilerCoreServices,
  type LocalHtmlDocumentSanitizer,
} from './compiler-services';
import {
  MAX_LOCAL_DIAGNOSTIC_LENGTH,
  MAX_LOCAL_DIAGNOSTICS,
  MAX_LOCAL_DOCUMENT_LENGTH,
} from '../../contracts/limits';
import {
  diagnosticEnglish,
  localDiagnosticDetails,
  type LocalDiagnosticDetails,
} from '../configuration/diagnostics';
import { localCodeUnitPrefix, SourceContext } from '../source/source-context';
import {
  collectEntries,
  collectLegacyFences,
  compileKernelMetadata,
  componentDefinitionsFor,
  extensionRequirements,
  reportUnmatchedHostComponents,
  validateChildren,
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
} from './compiler-validation';
import { cloneValue } from './compiler-values';
import { attachNodeDependencies } from './dependencies';
import { compileDocumentCapabilities } from './compiler-capabilities';
import { applyEmbedding, collectEmbeddingRejections, compileEmbeddingAttributes, embeddingFallback, replaceEmbeddingNodes, type EmbeddingRejection } from './compiler-embedding';
import { localDocumentRequiresRuntime } from './runtime-requirement';
import { collectChoiceConstraints } from './compiler-choices';
import { collectUsedComponents } from './component-usage';
import { expandLocalMacros, type LocalMacroExpansion } from './compiler-macros';
import { MACRO_NODE_PREFIX } from '../evaluation/expression/internal-names';
import { sha256Utf16 } from '../../contracts/sha256-utf16';

/**
 * The parser owns recovery detection. Until its optional field is part of the
 * shared `ParsedLocal` shape, read it structurally so the compiler works with
 * both halves of the migration.
 */
type ParsedLocalWithRecoveries = ParsedLocal & { recoveries?: LocalRecovery[] };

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

/**
 * Parser services may accept forced literal spans as an optional final
 * argument. The shared service contract stays at four arguments so custom
 * parsers keep working; a parser that predates the parameter simply ignores it.
 */
type LiteralRangeParser = {
  parse(
    source: string,
    options?: LocalCompileOptions,
    context?: SourceContext,
    rowPlans?: LocalCompilerCoreServices['rowPlans'],
    literalRanges?: readonly SourceRange[],
  ): ParsedLocal;
};

/**
 * Whole-document native HTML branch. The Markdown parser, components,
 * expressions, computations and bindings are all bypassed; the source only
 * becomes grammar-aware sanitized HTML for an isolated `srcdoc` iframe.
 */
export function compileLegacyHtmlLocal(
  source: string,
  check: Extract<LocalOptionCheck, { ok: true }>,
  sanitize: LocalHtmlDocumentSanitizer,
): LocalCompileResult {
  if (typeof source !== 'string' || source.length > MAX_LOCAL_DOCUMENT_LENGTH) {
    return {
      ok: false,
      diagnostics: [{
        code: typeof source === 'string' ? 'local.budget' : 'local.parse',
        message: typeof source === 'string'
          ? `Document exceeds the ${MAX_LOCAL_DOCUMENT_LENGTH}-character limit.`
          : 'Document source must be a string.',
        severity: 'error',
        range: { start: 0, end: typeof source === 'string' && source.length ? 1 : 0 },
        line: 1,
        column: 1,
        messageKey: typeof source === 'string' ? 'local.budget.document' : 'local.parse.source',
        phase: typeof source === 'string' ? 'resource' : 'source',
        recoverable: false,
        ...(typeof source === 'string' ? { details: { budget: 'maxDocumentLength', limit: MAX_LOCAL_DOCUMENT_LENGTH, actual: source.length, unit: 'codeUnits' } } : {}),
        ...(typeof source === 'string' ? { params: { limit: MAX_LOCAL_DOCUMENT_LENGTH } } : {}),
      }],
    };
  }

  const sanitized = sanitize(source, check.html, check.maxSyntaxNodes);
  if (sanitized.diagnostics.some((item) => item.severity === 'error')) {
    return { ok: false, diagnostics: sanitized.diagnostics };
  }

  const document: LocalDocument = {
    syntax: 'local',
    source,
    requiresRuntime: true,
    usedComponents: Object.freeze([]),
    syntaxVersion: LOCAL_SYNTAX_VERSION,
    html: check.html,
    nodes: [{
      type: 'htmlDocument',
      id: 'local-0',
      range: { start: 0, end: source.length },
      // Complete sanitized document, including the trusted head and CSP.
      value: sanitized.markup,
    }],
    initialState: {},
    bindings: {},
  };
  return { ok: true, document, diagnostics: sanitized.diagnostics };
}

const MAX_EMBEDDING_REPLAYS = 16;

interface ParsedCompile {
  source: string;
  options: LocalCompileOptions | undefined;
  optionCheck: Extract<LocalOptionCheck, { ok: true }>;
  services?: LocalCompilerCoreServices;
  parsed: ParsedLocal;
  lineStarts: number[];
  diagnostics: Diagnostic[];
  report: ReportDiagnostic;
  recoveries?: readonly LocalRecovery[];
  mark?: (name: string) => void;
}

/**
 * The reference compiler. Options must already be validated; the
 * validated `optionCheck` is the option snapshot this pass reads, so later
 * mutation of the caller's options object cannot change compilation semantics.
 *
 * `services` carries optional execution goods (session parser, semantic
 * products, row plans, KaTeX display inspector). Omitting them keeps the same
 * semantic flow, only without cross-revision reuse and optional checks.
 */
export function compileLocalCore(
  source: string,
  options: LocalCompileOptions | undefined,
  optionCheck: Extract<LocalOptionCheck, { ok: true }>,
  services?: LocalCompilerCoreServices,
  capture?: (tree: ParsedLocal) => void,
  mark?: (name: string) => void,
  literalRanges?: readonly SourceRange[],
): LocalCompileResult {
  if (typeof source !== 'string' || source.length > MAX_LOCAL_DOCUMENT_LENGTH) {
    // Source-shape diagnostics come from the kernel parser; a session parser
    // is never asked to compile a non-string or oversized revision.
    const shape = parseLocalCore(source, optionCheck) as ParsedLocalWithRecoveries;
    return withRecoveries({ ok: false, diagnostics: shape.diagnostics }, shape.recoveries);
  }
  const diagnostics: Diagnostic[] = [];
  const sourceContext = new SourceContext(source);
  const {lineStarts} = sourceContext;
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
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (lineStarts[middle] <= safeStart) low = middle;
      else high = middle - 1;
    }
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
      line: low + 1,
      column: safeStart - lineStarts[low] + 1,
      messageKey: bounded.key,
      phase: code.includes('budget') ? 'resource' : code === 'local.parse' ? 'parse' : 'semantic',
      recoverable: false,
      ...(bounded.params ? { params: bounded.params } : {}),
    });
  };

  let parsed: ParsedLocal;
  try {
    mark?.('parse-start');
    parsed = services?.parser
      ? (services.parser as LiteralRangeParser).parse(source, options, sourceContext, services.rowPlans, literalRanges)
      : parseLocalCore(source, optionCheck, sourceContext, undefined, undefined, literalRanges);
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
  const recoveries = (parsed as ParsedLocalWithRecoveries).recoveries;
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
    parsed = { ...parsed, nodes: expanded.nodes };
  }

  // A fenced `reactive-md` block keeps the legacy configuration language name
  // (state/actions/data/computed). Ordinary markdown/text code fences stay
  // literal and are not diagnosed.
  for (const code of collectLegacyFences(parsed.nodes)) {
    report(
      'local.legacy',
      'Legacy reactive-md configuration fences (state/data/computed/actions, etc.) are not part of the local interaction syntax; select legacy mode explicitly in the host.',
      code.range.start,
      code.range.end,
      { key: 'local.legacy' },
    );
  }

  const context: ParsedCompile = { source, options, optionCheck, services, parsed, lineStarts, diagnostics, report, recoveries, mark };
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
  { source, options, optionCheck, services, parsed, lineStarts, diagnostics, report, recoveries, mark }: ParsedCompile,
  fallbacks?: ReadonlyMap<string, EmbeddingRejection>,
  rejected?: Map<string, EmbeddingRejection>,
): LocalCompileResult | undefined {
  const state: CompileState = {
    semantic: services?.semantic,
    display: services?.display,
    htmlFragment: services?.htmlFragment,
    plotMath: services?.plotMath,
    source,
    lineStarts,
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

  validateConditionalBranches(state);
  if (fallbacks?.size) state.nodes = replaceEmbeddingNodes(state.nodes, node => {
    const reason = fallbacks.get(node.id);
    return reason && embeddingFallback(state, node, optionCheck.embedding, reason.code, reason.message, reason.details);
  });
  applyEmbedding(state, optionCheck.embedding);
  const capabilities = compileDocumentCapabilities(state, optionCheck.html, optionCheck.maxSyntaxNodes, optionCheck.embedding);
  if (rejected && diagnostics.some(item => item.severity === 'error'
    && (item.code.startsWith('local.budget') || item.code === 'local.parse'))) {
    return withRecoveries({ ok: false, diagnostics }, recoveries);
  }
  collectEntries(state.nodes, null, state.entries, state);
  compileEmbeddingAttributes(state, rejectAttribute);
  mark?.('attributesMs');
  if (rejected?.size) return;

  for (const entry of state.entries) {
    validateChildren(entry, reportForNode ? { ...state, report: reportForNode(entry.node) } : state);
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
  resolveComputations(state, reportForNode);
  if (rejected?.size) return;
  mark?.('computationsMs');
  collectDynamicConstraints(state);

  validateExpressions(state, rejectAttribute, reportForNode);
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
  validateTables(state, reportForNode);
  mark?.('tablesMs');
  if (rejected?.size) return;

  const initialState: Record<string, LocalValue> = {};
  for (const [key, binding] of Object.entries(bindings)) initialState[key] = cloneValue(binding.initial);
  validateNavigation(state, bindings, initialState, reportForNode);
  if (rejected?.size) return;
  reportUnmatchedHostComponents(state.nodes, state);
  mark?.('hostAndNavigationMs');
  const displayNodes = [...state.nodes];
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
  const extensions = extensionRequirements(state.nodes, optionCheck.sdkByName);
  const kernelMetadata = compileKernelMetadata(state, bindings);
  const usedDefinitions = componentDefinitionsFor(state);
  const nodes = stripDeclarationNodes(state.nodes);
  const macroConfigKey = parsed.versionDeclaration?.features?.includes('macros') ? sha256Utf16(JSON.stringify({
    registry: compilerComponentConfigKey(optionCheck),
    host: optionCheck.hostComponents,
    html: optionCheck.html,
    embedding: optionCheck.embedding,
    markdownBreaks: optionCheck.markdownBreaks,
    parser: Object.keys(optionCheck.capabilities).sort(),
  })) : undefined;
  const document: LocalDocument = {
    syntax: 'local',
    source,
    ...((optionCheck.config || !options?.hostComponents)
      ? { componentConfigKey: compilerComponentConfigKey(optionCheck) } : {}),
    syntaxVersion: LOCAL_SYNTAX_VERSION,
    ...(macroConfigKey ? { macroConfigKey } : {}),
    ...(parsed.versionDeclaration ? { versionDeclaration: parsed.versionDeclaration } : {}),
    nodes,
    usedComponents: collectUsedComponents(nodes),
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
  attachNodeDependencies(document, optionCheck.registry);
  attachTableShapes(document, state.tableShapes);
  document.requiresRuntime = localDocumentRequiresRuntime(document);
  mark?.('publicationMs');
  return withRecoveries({ ok: true, document, diagnostics }, recoveries);
}
