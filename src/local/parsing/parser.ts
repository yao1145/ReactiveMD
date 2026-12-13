import type { LocalCompileOptions, SourceRange } from '../types';
import { MAX_LOCAL_DOCUMENT_LENGTH } from '../../contracts/limits';
import type { LocalOptionCheck } from '../configuration/options-core';
import { readLocalCompileOptions } from '../../assemblies/default-options';
import { parseDocumentSyntax, type ParsedLocal } from '../../compiler/core/syntax/document-parser';
import type { SourceContext } from '../source/source-context';
import type { ParseSessionCache } from './parse-budget';
import type { InlinePlanLookup } from './fast-markdown';

export type { ParsedLocal, ParserWork } from '../../compiler/core/syntax/document-parser';

/**
 * Compatibility facade for the pure kernel. Host options are read and
 * validated here; the kernel itself never imports options, SDK config, the
 * schema registry or theme implementations.
 *
 * Source validation still precedes option validation: the kernel checks the
 * source first and returns `local.parse`/`local.budget` for it. The
 * placeholder option check below is therefore never inspected.
 */
export function parseLocal(
  source: string,
  options?: LocalCompileOptions,
  context?: SourceContext,
  cache?: ParseSessionCache,
  rowPlans?: InlinePlanLookup,
  literalRanges?: readonly SourceRange[],
): ParsedLocal {
  if (typeof source !== 'string' || source.length > MAX_LOCAL_DOCUMENT_LENGTH) {
    return parseDocumentSyntax(source, undefined as unknown as LocalOptionCheck, context, cache, rowPlans, literalRanges);
  }
  return parseDocumentSyntax(source, readLocalCompileOptions(options), context, cache, rowPlans, literalRanges);
}
