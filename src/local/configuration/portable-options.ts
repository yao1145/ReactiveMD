import { declarationOptions } from '../../sdk/document-expressions';
import { readLocalCompileOptions } from '../../assemblies/default-options';
import type { LocalCompileOptions } from '../types';
import { readLocalConfig } from '../../assemblies/default-config';

/** Copy only validated, serializable compile semantics into a portable payload. */
export function portableCompileOptions(input?: LocalCompileOptions): LocalCompileOptions | undefined {
  if (input === undefined) return undefined;
  const check = readLocalCompileOptions(input);
  if (!check.ok) throw new TypeError(`Invalid portable compile options: ${check.message}`);
  const output: LocalCompileOptions = {
    ...declarationOptions(check.documentExpressions),
    ...(check.sourcePhase === 'final' && { sourcePhase: 'final' as const }),
    enableCss: check.html.enableCss,
    enableJavaScript: check.html.enableJavaScript,
    enableExtendedHtml: check.html.enableExtendedHtml,
    ...(Object.hasOwn(input, 'strict') && input.strict !== undefined ? { strict: check.strict } : {}),
    ...(input.markdownBreaks === undefined ? {} : { markdownBreaks: check.markdownBreaks }),
    ...(input.config === undefined
      ? check.hostComponents.length ? { hostComponents: check.hostComponents } : {}
      : { config: readLocalConfig(input.config) }),
    ...(input.limits === undefined ? {} : {
      limits: {
        ...(input.limits.maxSyntaxNodes === undefined ? {} : { maxSyntaxNodes: check.maxSyntaxNodes }),
        ...(input.limits.maxParseWork === undefined ? {} : { maxParseWork: check.maxParseWork }),
        ...(input.limits.maxMarkdownDepth === undefined ? {} : { maxMarkdownDepth: check.maxMarkdownDepth }),
        ...(input.limits.maxRawBodyChars === undefined ? {} : { maxRawBodyChars: check.maxRawBodyChars }),
      },
    }),
  };
  return output;
}
