import { readOfflineIr } from '../precompiled';
import { compileLocal } from '../local/compilation/compiler';
import { createLocalStateFile, parseLocalState, type LocalStateFile } from '../local/runtime/state';
import type { Diagnostic, LocalCompileOptions, LocalDocument, LocalValue } from '../local/types';
import { resolveLocalStateBaseline } from '../shareable';
import { ReactiveMDMountError, standaloneDiagnostic } from './diagnostics';
import { readLocalCompileOptions } from '../assemblies/default-options';
import { LOCAL_SYNTAX_VERSION } from '../local/types';
import { compileLegacyHtmlLocal } from '../compiler/core/semantics/compiler-core';
import { sanitizeLocalHtmlDocument } from '../local/html/html';

export interface PreparedStandaloneDocument {
  document: LocalDocument;
  precompiled?: true;
  /** Joint state to apply before first render, with private Reset defaults intact. */
  restoredValues?: Readonly<Record<string, LocalValue>>;
  /** Compiler diagnostics, including errors retained for native source fallback. */
  diagnostics: Diagnostic[];
}

/**
 * Compile the source once and, when an exported state is supplied, rebase it
 * through `resolveLocalStateBaseline` so first render and Reset both start from
 * the shared values. Native HTML compile failures become literal source views;
 * invalid ReactiveMD source, host options or state still throw before mounting.
 *
 * `theme` is an optional host-only override (used by `<reactive-md-doc theme>`):
 * it replaces the document-level theme on a shallow, immutable clone so the
 * source, nodes, bindings, digest and validated state stay intact.
 *
 * `compileOptions` replays the capability flags and limits an export was
 * created with; omitting them keeps the default ReactiveMD route.
 */
export function prepareStandaloneDocument(
  source: string,
  state?: LocalStateFile | string,
  theme?: string,
  compileOptions?: LocalCompileOptions,
  beforeState?: (document: LocalDocument) => void,
  legacyPayload = false,
  macroState?: unknown,
  offlineIr?: string,
): PreparedStandaloneDocument {
  if (typeof source !== 'string') {
    throw new ReactiveMDMountError(
      'Cannot mount a Reactive MD document: source must be a string.',
      [standaloneDiagnostic('standalone.source', 'source must be a string.')],
    );
  }

  const effectiveOptions = legacyPayload && compileOptions?.enableCss === undefined
    ? { ...compileOptions, enableCss: false }
    : compileOptions;
  const options = readLocalCompileOptions(effectiveOptions);
  const legacyHtml = legacyPayload && options.ok
    && (options.html.enableCss || options.html.enableJavaScript || options.html.enableExtendedHtml);
  const restored = !legacyPayload && options.ok ? readOfflineIr(offlineIr, source, effectiveOptions) : undefined;
  const compiled = legacyHtml
    ? compileLegacyHtmlLocal(source, options, sanitizeLocalHtmlDocument)
    : restored ?? compileLocal(source, effectiveOptions);
  let document: LocalDocument;
  if (!compiled.ok) {
    if (!legacyHtml) {
      throw new ReactiveMDMountError(
        'Cannot mount a Reactive MD document: the source contains syntax errors.',
        compiled.diagnostics,
      );
    }
    // A literal document carries no bindings or executable markup. Keep the
    // failed compile's diagnostics while allowing standalone mounts to show it.
    document = {
      syntax: 'local', syntaxVersion: LOCAL_SYNTAX_VERSION, source,
      html: options.html, initialState: {}, bindings: {},
      nodes: [{type: 'fallback', id: 'local-0', range: {start: 0, end: source.length}, value: source}],
    };
  } else {
    document = compiled.document;
  }

  beforeState?.(document);
  let restoredValues: PreparedStandaloneDocument['restoredValues'];
  if (state !== undefined || macroState !== undefined) {
    const parsed = parseLocalState(state ?? createLocalStateFile(document, document.initialState));
    if (!parsed.ok) {
      throw new ReactiveMDMountError(
        'Cannot mount a Reactive MD document: the state payload is invalid.',
        parsed.diagnostics,
      );
    }
    const baseline = resolveLocalStateBaseline(document, parsed.file, macroState);
    if (!baseline.ok) {
      throw new ReactiveMDMountError(
        'Cannot mount a Reactive MD document: the state does not match this source.',
        baseline.diagnostics,
      );
    }
    document = baseline.baseline.document;
    if (macroState !== undefined) restoredValues = baseline.baseline.state;
  }

  if (typeof theme === 'string' && theme.trim().length > 0) {
    // Shallow clone: all content stays shared and immutable; only the theme
    // name changes for this host.
    document = { ...document, theme: theme.trim(), themeRange: undefined };
  }

  return { document, ...(restored ? { precompiled: true } : {}), ...(restoredValues ? { restoredValues } : {}), diagnostics: compiled.diagnostics.slice() };
}
