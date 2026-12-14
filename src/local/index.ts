export { LOCAL_PRECOMPILED_FORMAT, serializeLocalPrecompiled, readLocalPrecompiled, type LocalPrecompiledRead } from '../precompiled';
export { analyzeLocalSource, completeLocalSource, renameLocalBinding, formatLocalSource } from './source/authoring';
export type { AuthorToken, AuthorBinding, AuthorAnalysis, AuthorCompletion, AuthorCompletionKind, AuthorCompletionWithFunctions, AuthorMacroDefinition, AuthorRename } from './source/authoring';
export { compileLocal } from './compilation/compiler';
export { createLocalCompileSession, LocalCompileSession } from './compilation/dispatch';
export type { CompilerBackend, CompilerSelection, CompilerInvocation, CompilerReport } from './compilation/backend';
export type { LocalIncrementalStats } from '../compiler/core/session/worker-session';
/** Public re-export of the default-assembly option key; see src/local/README.md. */
export { localCompileOptionsKey } from '../assemblies/default-options';
export { localCompileCacheKey, type LocalCompileCacheKeyOptions } from '../assemblies/compile-cache-key';
export {
  formatLocalDiagnostic,
  LOCAL_DIAGNOSTIC_CODES,
  isLocalDiagnosticCode,
  localDiagnosticTemplate,
  localDiagnosticTemplateKeys,
} from './configuration/diagnostics';
export type { LocalDiagnosticDetails } from './configuration/diagnostics';
export { countLocalCodePoints } from './source/source-context';
export { createLocalRuntime,updateLocalRuntime,notifyLocalRuntime } from './runtime/runtime';
export { createLocalRuntimePool } from './runtime/runtime-pool';
export type { LocalRuntimeLease, LocalRuntimePool, LocalRuntimePoolOptions } from './runtime/runtime-pool';
export type { LocalEmbeddingOptions, LocalFallbackInfo } from './types';
export type {LocalRuntimeUpdateOptions,LocalRuntimeDocumentUpdate} from './runtime/runtime';
export { compileExpression, LocalExpressionError } from './evaluation/expression/compile';
export { createLocalExpressionHost, type LocalExpressionHandler, type LocalExpressionHost } from './evaluation/expression/host';
export { compileLatex, compilePlotFormula, implicitGridSize, plotFormulaKind } from './evaluation/math/latex';
export { sampleImplicit, sampleParametric, samplePlot, samplePolar } from './evaluation/math/sample';
export type { CompiledPlotFormula, PlotFormulaKind, PlotPoint, PlotSample } from './evaluation/math/latex';
export { LOCAL_SYNTAX_VERSION } from './types';
export { inspectLocalSourceVersion, checkLocalUpgrade, migrateLocalSource } from './source/source-migration';
export type { LocalSourceVersion, LocalUpgradeOptions, LocalUpgradeReport, LocalMigrationResult } from './source/source-migration';
export type { LocalVersionDeclaration } from './types';
export type { LocalDiagnosticRelatedRange } from './types';
export type { LocalSubmissionFieldCheck, LocalSubmissionFieldProblem, LocalSubmissionFieldsResult } from './types';
export type { LocalLocale } from './types';
export { LOCAL_THEME_PROTOCOL, DEFAULT_LOCAL_THEME, resolveLocalTheme, isLocalThemeName } from '../themes/document-theme';
export type { LocalColorScheme, LocalThemeDefinition, LocalThemeResolution } from '../themes/document-theme';
export type { Diagnostic, LocalDiagnosticParam, LocalDiagnosticParams, SourceRange, LocalRecovery, LocalValue, LocalValueKind, LocalNode, LocalBinding, LocalComputation, LocalExternal, LocalDynamicConstraint, LocalDynamicConstraints, LocalValidation, LocalDocument, LocalHtmlOptions, LocalHtmlPolicy, LocalCompileLimits, LocalCompileOptions, LocalCompileResult, LocalSourcePhase, LocalCompileStatus, LocalRuntime, LocalRuntimeOptions, LocalSnapshot, LocalHostPropKind, LocalHostPropSchema, LocalHostComponentForm, LocalHostBindingSchema, LocalHostComponentSchema } from './types';
export {
  LOCAL_STATE_FORMAT,
  LOCAL_MACRO_STATE_FORMAT,
  captureLocalMacroState,
  createLocalMacroStateFile,
  parseLocalMacroState,
  localSourceDigest,
  createLocalStateFile,
  parseLocalState,
  resolveLocalState,
  applyLocalState,
  exportLocalState,
  importLocalState,
  serializeLocalState,
} from './runtime/state';
export type {
  LocalStateGenerator,
  LocalStateFile,
  LocalStateParseResult,
  LocalStateResolution,
  LocalStateResolutionOptions,
  LocalMacroStateFile,
  LocalMacroStateParseResult,
} from './runtime/state';
export { planLocalStateRetention, applyLocalStateRetention } from './runtime/retention';
export type {
  LocalStateRetentionReason,
  LocalStateRetentionDrop,
  LocalStateRetentionInput,
  LocalRetainedState,
  LocalStateRetentionResult,
} from './runtime/retention';
export {
  LOCAL_COMPILE_DELAY_MS,
  LOCAL_COMPILE_PREPARATION_DELAY_MS,
  localWorkerOptionsKey,
  LocalCompileScheduler,
  compileFailureDiagnostic,
  startLocalCompileWorker,
} from '../compiler/transport/worker';
export type {
  LocalCompileRequest,
  LocalCompileEditHint,
  LocalCompileResponse,
  LocalCompileWorker,
  LocalCompileMode,
  LocalCompileOutcome,
  LocalCompileScheduleOptions,
  LocalCompileSchedulerOptions,
  LocalCompileWorkerScope,
  LocalCompilePatchRequest,LocalCompileWorkerRequest,LocalCompilePatchResponse,
  LocalCompileWorkerResponse,LocalCompileFlatResponse,LocalCompileWorkerMetrics,LocalCompileMetrics,
  LocalCompileWorkerControl,LocalCompileWorkerControlMessage,LocalCompileWorkerOptions,LocalWorkerCompileSession,
} from '../compiler/transport/worker';
export {LOCAL_RESULT_PATCH_PROTOCOL,diffSourceEdit,applySourceEdit,encodeLocalResultPatch,applyLocalResultPatch} from '../compiler/transport/compile-patch';
export type {LocalSourceEdit,LocalResultPatch,LocalNodePatch,LocalDocumentPatch,LocalRecordPatch} from '../compiler/transport/compile-patch';
export { createDiagnosticReport, createLocalObservabilityDiagnostic } from './observability';
export { createLocalTraceId, emitLocalDiagnostic, emitLocalTrace } from './observability-core';
export type { LocalDiagnosticReport, DiagnosticReportOptions } from './observability';
export type { LocalObserver, LocalTraceEvent } from './observability-core';
export { LOCAL_OBSERVABILITY_MESSAGES, formatObservabilityMessage } from './observability-messages';
export type { LocalObservabilityMessageKey } from './observability-messages';
