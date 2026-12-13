import { parseDocumentSyntax, type ParsedLocal } from '../syntax/document-parser';
import {
  LOCAL_SYNTAX_VERSION,
  type LocalCompileOptions,
  type LocalCompileResult,
  type LocalDocument,
  type SourceRange,
} from '../../../local/types';
import type { LocalOptionCheck } from '../../../local/configuration/options-core';
import { MAX_LOCAL_DOCUMENT_LENGTH } from '../../../contracts/limits';
import type { SourceContext } from '../../../local/source/source-context';
import type { LocalCompilerCoreServices, LocalHtmlDocumentSanitizer } from './compiler-services';
import { compileLocalWithParser } from './compiler-pipeline';

/**
 * Older parser services ignore the optional literal ranges argument.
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

export function invalidOptionsResult(optionCheck: Extract<LocalOptionCheck, { ok: false }>): LocalCompileResult {
  return {
    ok: false,
    diagnostics: [{
      code: 'local.options.invalid',
      message: optionCheck.message,
      severity: 'error',
      phase: 'host',
      recoverable: false,
      range: { start: 0, end: 0 },
      line: 1,
      column: 1,
      messageKey: optionCheck.key,
      ...(optionCheck.detail === undefined ? {} : { params: { detail: optionCheck.detail } }),
    }],
  };
}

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
    // Keep source-shape diagnostics consistent with direct syntax queries.
    const shape = parseDocumentSyntax(source, optionCheck);
    return {
      ok: false,
      diagnostics: shape.diagnostics,
      ...(shape.recoveries?.length ? { recoveries: [...shape.recoveries] } : {}),
    };
  }

  return compileLocalWithParser(
    source,
    options,
    optionCheck,
    (input, context, ranges) => services?.parser
      ? (services.parser as LiteralRangeParser).parse(input, options, context, services.rowPlans, ranges)
      : parseDocumentSyntax(input, optionCheck, context, undefined, undefined, ranges),
    services,
    capture,
    mark,
    literalRanges,
  );
}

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
