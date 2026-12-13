import type {
  Diagnostic,
  LocalCompileOptions,
  LocalComputation,
  LocalDynamicConstraints,
  LocalExternal,
  LocalHtmlPolicy,
  LocalMathDisplayIssue,
  LocalNode,
  LocalValueKind,
} from '../../../local/types';
import { localCodeUnitPrefix, type SourceContext } from '../../../local/source/source-context';
import type { InlinePlanLookup } from '../../../local/parsing/fast-markdown';
import type { ParsedLocal } from '../syntax/document-parser';
import type { LocalExpression } from '../../../local/evaluation/expression/compile';
import type { CompiledPlotFormula, LatexExpression, PlotFormulaKind } from '../../../local/evaluation/math/latex';
import type { Entry, ReportDiagnostic, StructureState } from './compiler-structure';
import type { LocalComponentDefinition } from '../../../sdk/types';
import type { TableShape } from './compiler-tables';
import type { SemanticGraph } from './semantic-graph';
import { MACRO_NODE_PREFIX } from '../../../local/evaluation/expression/internal-names';
import {
  diagnosticEnglish,
  localDiagnosticDetails,
  type LocalDiagnosticDetails,
} from '../../../local/configuration/diagnostics';
import { MAX_LOCAL_DIAGNOSTIC_LENGTH, MAX_LOCAL_DIAGNOSTICS } from '../../../contracts/limits';

/** Parser entry used by tracked compiles; the session owns the cache. */
export interface LocalCompilerParserService {
  parse(
    source: string,
    options?: LocalCompileOptions,
    context?: SourceContext,
    rowPlans?: InlinePlanLookup,
  ): ParsedLocal;
}

/**
 * Successful semantic products from previous revisions. Every method must be
 * a pure lookup or store keyed by source text or validated attributes; errors
 * are still reported against the current source, never replayed.
 */
export interface LocalCompilerSemanticService {
  expression(source: string): LocalExpression;
  infer(expression: LocalExpression, environment: Record<string, LocalValueKind>): LocalValueKind;
  attributes<T>(key: string): { value: T; origin: number } | undefined;
  rememberAttributes(key: string, origin: number, value: unknown): void;
  binding<T>(key: string): T | undefined;
  rememberBinding(key: string, value: unknown): void;
  latex(source: string): LatexExpression;
}

/** Optional KaTeX display precheck; compat and standard keep the full check. */
export type LocalMathDisplayInspector = (
  source: string,
  block: boolean,
) => readonly LocalMathDisplayIssue[];

export interface SemanticCacheStats {
  expressionsCompiled:number; expressionsReused:number;
  typesInferred:number; typesReused:number;
  attributesValidated:number; attributesReused:number;
  bindingsResolved:number;bindingsReused:number;
  formulasCompiled:number; formulasReused:number;
  displaysInspected:number; displaysReused:number;
  entries:number;
}

/** Session cache operations used by the tracked compile entry. */
export interface LocalTrackedSemanticService extends LocalCompilerSemanticService {
  begin(key: string): void;
  display: LocalMathDisplayInspector;
  readonly stats: SemanticCacheStats;
}

/** Optional whole-document HTML sanitizer for the native HTML branch. */
export type LocalHtmlDocumentSanitizer = (
  source: string,
  policy: LocalHtmlPolicy,
  maxSyntaxNodes: number,
) => { markup: string; diagnostics: Diagnostic[] };

export type LocalHtmlFragmentSanitizer = (
  source: string,
  policy: LocalHtmlPolicy,
  maxSyntaxNodes: number,
) => { markup?: string; diagnostics: Diagnostic[] };

/** Optional plot-formula compiler; omitted assemblies reject plot formulas. */
export interface LocalCompilerPlotMath {
  kind(source: string): PlotFormulaKind | null;
  gridSize(samples: number): number;
  compile(source: string): CompiledPlotFormula;
}

/** Optional execution goods for one compile; all fields are independent. */
export interface LocalCompilerCoreServices {
  /** Optional per-call lexical index. A missing index uses the JS grammar. */
  sourceIndex?: (source: string) => SourceContext['lexical'];
  /** Build-time identity of a lazy parser assembly for the macro compatibility key. */
  parserCapabilities?: readonly string[];
  parser?: LocalCompilerParserService;
  /** The checkpoint parser owns a new, uniquely numbered node graph. */
  ownedCheckpointNodes?: boolean;
  /** The consumer can publish a completed, deeply immutable dependency index as-is. */
  publishDependencies?: boolean;
  semantic?: LocalCompilerSemanticService;
  graph?: SemanticGraph;
  /**
   * Per-row inline plans from the previous revision. Checked before the
   * session LRU so large sequential row blocks cannot thrash it.
   */
  rowPlans?: InlinePlanLookup;
  display?: LocalMathDisplayInspector;
  /** Extended HTML fragment service; absent in the minimal assembly. */
  htmlFragment?: LocalHtmlFragmentSanitizer;
  /** Plot formula semantics; absent in the minimal assembly. */
  plotMath?: LocalCompilerPlotMath;
}

export interface CompileState extends StructureState {
  semantic?: LocalCompilerSemanticService;
  graph?: SemanticGraph;
  macroExpansion?: boolean;
  symbolKinds?: Record<string, LocalValueKind>;
  /** Optional KaTeX display precheck; absent in the minimal core entry. */
  display?: LocalMathDisplayInspector;
  /** Extended HTML fragment service; absent in the minimal assembly. */
  htmlFragment?: LocalHtmlFragmentSanitizer;
  /** Optional plot formula semantics; absent in the minimal core entry. */
  plotMath?: LocalCompilerPlotMath;
  source: string;
  lineStarts: number[];
  nodes: LocalNode[];
  diagnostics: Diagnostic[];
  definitionsByName: ReadonlyMap<string, LocalComponentDefinition>;
  entries: Entry[];
  tableShapes: Map<string, TableShape | null>;
  bindingSlots: Record<string, Record<string, string>>;
  bindingKinds: Record<string, LocalValueKind>;
  computationKinds: Record<string, LocalValueKind>;
  computations: Record<string, LocalComputation>;
  externals: Record<string, LocalExternal>;
  externalKinds: Record<string, LocalValueKind>;
  dynamicConstraints: Record<string, LocalDynamicConstraints>;
  expressionKinds: Map<string, LocalValueKind | null>;
}

/** Replay a semantic product for unchanged authored input and symbol reads. */
export function semanticTask<T>(
  state: Pick<CompileState, 'graph' | 'source' | 'report'>,
  stage: string, node: LocalNode, evaluate: (report: ReportDiagnostic) => T,
  inputs: readonly unknown[] = [],
  relocatable = true,
): T {
  if (!state.graph) return evaluate(state.report);
  const expanded = node.id.startsWith(MACRO_NODE_PREFIX);
  const key = relocatable && !expanded ? state.graph.location(stage, node.range) : stage + ':' + node.id;
  return state.graph.run(key,
    [state.source.slice(node.range.start, node.range.end),
      ...(expanded ? [JSON.stringify([node.attrs, node.value, node.macroLiteralAttrs, node.macroMathScope])] : []),
      ...inputs], state.report, evaluate);
}

/** Global Markdown definitions can change a reference-bearing subtree's shape. */
export function semanticBodyKey(state: Pick<CompileState, 'source' | 'macroExpansion'>, node: LocalNode): string | undefined {
  const text = state.source.slice(node.range.start, node.range.end);
  if (!text.includes('[') && !(state.macroExpansion
    && (node.id.startsWith(MACRO_NODE_PREFIX) || /<use(?:[\s/>])/i.test(text)))) return;
  return JSON.stringify(node, (key, value) => key === 'range' ? undefined : value);
}

/** Host schemas are validated before parsing; an unmatched node only warns. */
export function reportWarning(
  state: CompileState,
  code: string,
  message: string | LocalDiagnosticDetails,
  start: number,
  end = start + 1,
  details?: LocalDiagnosticDetails,
): void {
  const resolved = typeof message === 'string' ? details : message;
  const text = typeof message === 'string' ? message : diagnosticEnglish(message);
  if (state.diagnostics.length >= MAX_LOCAL_DIAGNOSTICS) return;
  const safeStart = Math.max(0, Math.min(state.source.length, start));
  const safeEnd = Math.max(safeStart, Math.min(state.source.length, Math.max(safeStart, end)));
  let low = 0;
  let high = state.lineStarts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (state.lineStarts[middle] <= safeStart) low = middle;
    else high = middle - 1;
  }
  const bounded = localDiagnosticDetails(resolved?.key ?? code, resolved?.params);
  state.diagnostics.push({
    code,
    message: text.length > MAX_LOCAL_DIAGNOSTIC_LENGTH
      ? `${localCodeUnitPrefix(text, MAX_LOCAL_DIAGNOSTIC_LENGTH - 1)}…`
      : text,
    severity: 'warning',
    range: { start: safeStart, end: safeEnd },
    line: low + 1,
    column: safeStart - state.lineStarts[low] + 1,
    messageKey: bounded.key,
    phase: code.includes('budget') ? 'resource' : 'semantic',
    recoverable: true,
    ...(bounded.params ? { params: bounded.params } : {}),
  });
}
