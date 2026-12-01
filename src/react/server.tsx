import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { LocalDocumentView, type LocalDocumentViewProps } from './rendering/document/LocalDocumentView';
import { createLocalExportPlan } from '../export';
import {
  extensionDiagnostic,
  validateLocalComponentContracts,
  validateLocalExtensionRequirements,
} from '../export/requirements';
import { findUnavailableExtensionMarkup, unavailableExtensionMessage } from '../export/render-markup';
import { getLocalComponentRegistry } from '../assemblies/default-registry';
import type { Diagnostic } from '../local/types';
import { createTransformStage, withTransformStage } from '../local/evaluation/expression/transform-budget';
import type { LocalStyleResource } from '../sdk/theme';
import { validateLocalDocumentConfig } from '../assemblies/default-config';
import { validateLocalReactExtensions } from './sdk';
import type { LocalStaticRenderResult } from './static-server';
export { renderLocalStaticMarkup, type LocalStaticRenderResult } from './static-server';

/** Strict server execution: preflight capabilities, then return markup or diagnostics. */
export function renderLocalStaticDocument(
  options: Omit<LocalDocumentViewProps, 'mode' | 'staticFirst'> & { readonly resources?: readonly LocalStyleResource[] },
): LocalStaticRenderResult {
  const diagnostics: Diagnostic[] = validateLocalDocumentConfig(options.document, options.reactConfig?.config);
  diagnostics.push(...(options.reactConfig
    ? validateLocalReactExtensions(options.reactConfig, options.document.extensions)
    : validateLocalExtensionRequirements(options.document.extensions, undefined)));
  diagnostics.push(...validateLocalComponentContracts({
    document: options.document,
    installed: getLocalComponentRegistry(options.reactConfig?.config),
    externalNames: new Set(
      options.reactConfig?.config.components.map(definition => definition.name) ?? [],
    ),
  }));
  if (diagnostics.length) return { ok: false, diagnostics };
  if (options.reactConfig) {
    const plan = createLocalExportPlan({ document: options.document, config: options.reactConfig.config, target: 'ssr', resources: options.resources });
    diagnostics.push(...plan.diagnostics);
    if (!plan.ok) return { ok: false, diagnostics };
  }
  try {
    // Retain React's text boundaries for static-first standalone hydration.
    // The controls still render in read-only static mode.
    const markup = withTransformStage(createTransformStage(), () => renderToString(createElement(LocalDocumentView, {
      ...options, mode: 'static', staticFirst: false,
      onDiagnostics(items) { diagnostics.push(...items); options.onDiagnostics?.(items); },
    })));
    const unavailable = findUnavailableExtensionMarkup(markup);
    if (unavailable) {
      diagnostics.push(extensionDiagnostic('local.extension.ssr-render', unavailableExtensionMessage(unavailable)));
    }
    if (diagnostics.some(item => item.severity === 'error')) return { ok: false, diagnostics };
    return { ok: true, markup, diagnostics };
  } catch (error) {
    const ids = options.document.extensions?.components.map(item => item.id).join(', ');
    diagnostics.push(extensionDiagnostic('local.extension.ssr-render',
      `Server rendering failed${ids ? ` (document extensions: ${ids})` : ''}: ${error instanceof Error ? error.message : String(error)}`));
    return { ok: false, diagnostics };
  }
}
