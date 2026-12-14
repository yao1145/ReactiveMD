import { createShareableHtml, type ShareableHtmlOptions } from '../shareable';
import { compatibleDocumentExpressions } from './document-expressions';
import { declaresExpressions, readDocumentExpressionOption } from '../sdk/document-expressions';
import { resolveLocalState } from '../local/runtime/state';
import { readLocalConfig, validateLocalDocumentConfig } from '../assemblies/default-config';
import { localAssemblyIdentity, localAssemblySeal, localConfigKeyMatches } from '../sdk/assembly';
import { localComponentDigest } from '../sdk/manifest';
import { getLocalComponentRegistry } from '../assemblies/default-registry';
import { LOCAL_SDK_VERSION } from '../sdk/version';
import type { LocalStyleResource } from '../sdk/theme';
import type { LocalConfig, LocalExtensionRequirements } from '../sdk/types';
import type { Diagnostic, LocalDocument, LocalValue } from '../local/types';
import { LOCAL_STYLE_LAYER_ORDER } from '../themes/contract';
import { readLocalExportResources } from './resources';
import { createLocalBundleManifest, createLocalRestorationRequirements, localExportContentDigest, localThemeContractDigest, type LocalStandaloneBundleManifest } from './restoration';
export * from './restoration';
export * from './component-state';
export { escapeInlineScript } from '../shareable';
export { readLocalExportResources } from './resources';
export { prepareLocalPrintHtml, waitForLocalPrintImages } from './print-document';
import {
  extensionDiagnostic,
  validateLocalComponentContracts,
  validateLocalExtensionRequirements,
} from './requirements';
import { findUnavailableExtensionMarkup, unavailableExtensionMessage } from './render-markup';

export {
  validateLocalComponentContracts,
  validateLocalExtensionRequirements,
} from './requirements';

export type LocalExportTarget = 'static' | 'ssr' | 'offline';

/** A trusted host build artifact, never reconstructed from function.toString(). */
export interface LocalStandaloneBundle {
  readonly script: string;
  readonly extensions: LocalExtensionRequirements;
  /** Present on bundles sealed by the public build/export API. */
  readonly seal?: LocalStandaloneBundleManifest;
}

export interface LocalExportPlan {
  readonly target: LocalExportTarget;
  readonly extensions: LocalExtensionRequirements;
  readonly resources: readonly LocalStyleResource[];
  readonly css: string;
  readonly diagnostics: readonly Diagnostic[];
  readonly ok: boolean;
}

export interface LocalExportPlanOptions {
  /** The same data-only function declarations used for compilation. */
  readonly compileOptions?: ShareableHtmlOptions['compileOptions'];
  readonly document: LocalDocument;
  readonly config: LocalConfig;
  readonly target: LocalExportTarget;
  readonly resources?: readonly LocalStyleResource[];
  /** Resource identities declared by the host build's component style manifest. */
  readonly requiredResources?: readonly string[];
  readonly bundle?: LocalStandaloneBundle;
}

/** Bind an explicitly built standalone script to the installed manifest set. */
export function defineLocalStandaloneBundle(script: string, config: LocalConfig): LocalStandaloneBundle {
  const installed = readLocalConfig(config);
  if (typeof script !== 'string' || !script.trim() || script.length > 32 * 1024 * 1024) {
    throw new TypeError('A standalone bundle must contain a nonempty script of at most 32 MiB.');
  }
  return Object.freeze({
    script,
    seal: createLocalBundleManifest(script, installed),
    extensions: Object.freeze({
      protocol: 'reactive-md-extensions/v1' as const,
      components: Object.freeze(installed.registry.map(definition => Object.freeze({
        id: definition.id, name: definition.name, version: definition.version, digest: localComponentDigest(definition),
      }))),
    }),
  });
}

/** Preflight a target before state serialization or any output is generated. */
export function createLocalExportPlan(options: LocalExportPlanOptions): LocalExportPlan {
  const config = readLocalConfig(options.config);
  const requirements: LocalExtensionRequirements = options.document.extensions ?? {
    protocol: 'reactive-md-extensions/v1', components: [],
  };
  const diagnostics = validateLocalExtensionRequirements(requirements, config);
  if (((options.document.documentExpressions || options.document.documentExpressionsV2) && options.target !== 'ssr')
    || (options.compileOptions && declaresExpressions(options.compileOptions))) {
    let valid = false;
    try {
      const contract = options.compileOptions && readDocumentExpressionOption(options.compileOptions);
      valid = compatibleDocumentExpressions(options.document, contract, getLocalComponentRegistry(config));
    } catch { /* report invalid envelopes without executing user code */ }
    if (!valid) diagnostics.push(extensionDiagnostic('local.extension.document-expressions',
      'Document expressions require a matching declaration contract and lowering dependencies.'));
  }
  diagnostics.push(...validateLocalDocumentConfig(options.document, config));
  diagnostics.push(...validateLocalComponentContracts({
    document: options.document,
    installed: getLocalComponentRegistry(config),
    externalNames: new Set(config.components.map(definition => definition.name)),
  }));
  const requiredResources = new Set(options.requiredResources ?? []);
  const target = options.target;
  if (!['static', 'ssr', 'offline'].includes(target)) throw new TypeError('Unknown export target.');
  for (const requirement of requirements.components) {
    const component = config.registry.find(item => item.id === requirement.id);
    if (!component) continue;
    for (const id of component.styles ?? []) requiredResources.add(id);
    const needed = target === 'offline' ? ['static', 'interactive', 'offline'] as const : [target] as const;
    for (const capability of needed) {
      if (!component.capabilities[capability]) diagnostics.push(extensionDiagnostic(
        'local.extension.export-capability', `${component.id}@${component.version} does not support ${capability} for ${target} export.`,
      ));
    }
  }
  if (target === 'offline') {
    if (!options.bundle?.script?.trim()) {
      diagnostics.push(extensionDiagnostic('local.extension.bundle-missing', 'Offline output requires an explicitly built standalone bundle.'));
    } else {
      diagnostics.push(...validateLocalExtensionRequirements(options.bundle.extensions, config));
      const manifest = options.bundle.seal;
      if (manifest && (manifest.protocol !== 'reactive-md-bundle/v1' || manifest.sdkVersion !== LOCAL_SDK_VERSION
        || !localConfigKeyMatches(config, manifest.configKey)
        || manifest.scriptDigest !== localExportContentDigest(options.bundle.script))) diagnostics.push(extensionDiagnostic(
        'local.extension.bundle-integrity', 'The bundle script or installed configuration differs from its sealed build manifest.',
      ));
      if (manifest?.assembly !== undefined) {
        const expected = localAssemblyIdentity(config);
        if (JSON.stringify(manifest.assembly) !== JSON.stringify(expected)
          || (manifest.seal !== undefined && manifest.seal !== localAssemblySeal(config))) diagnostics.push(extensionDiagnostic(
          'local.extension.bundle-assembly', 'The bundle assembly identity differs from the installed assembly.',
        ));
      }
      for (const entry of requirements.components) {
        if (!options.bundle.extensions.components.some(item => item.id === entry.id && item.digest === entry.digest)) {
          diagnostics.push(extensionDiagnostic('local.extension.bundle-mismatch', `The standalone bundle does not include ${entry.id}@${entry.version}.`));
        }
      }
    }
  }
  const themeName = options.document.theme ?? 'default';
  const theme = config.themes.find(item => item.name === themeName);
  if (target === 'offline' && theme && options.bundle?.seal) {
    const sealedThemes = options.bundle.seal.themes;
    if (!Array.isArray(sealedThemes) || !sealedThemes.some(item => item.id === theme.id && item.name === theme.name
      && item.version === theme.version && item.digest === localThemeContractDigest(theme))) diagnostics.push(extensionDiagnostic(
      'local.extension.bundle-theme', `Bundle theme ${theme.id}@${theme.version} differs from the selected export theme. Rebuild the bundle.`,
    ));
  }
  if (themeName !== 'default' && !theme) diagnostics.push(extensionDiagnostic(
    'local.extension.theme-missing', `Theme ${themeName} is not installed for export.`,
  ));
  const checked = readLocalExportResources([...(options.resources ?? []), ...(theme?.css ?? [])]);
  diagnostics.push(...checked.diagnostics);
  const resources = new Map(checked.resources.map(resource => [resource.id, resource]));
  for (const id of requiredResources) {
    if (!resources.has(id)) diagnostics.push(extensionDiagnostic('local.extension.resource-missing', `Required style resource ${id} is missing.`));
  }
  // Component defaults precede theme enhancements; each list retains its order.
  const collected = Object.freeze([...resources.values()]);
  return Object.freeze({
    target, extensions: requirements, resources: collected,
    css: `${LOCAL_STYLE_LAYER_ORDER}\n${collected.map(item => item.css).join('\n')}`, diagnostics: Object.freeze(diagnostics), ok: diagnostics.length === 0,
  });
}

export interface LocalExtensionShareableOptions extends Omit<ShareableHtmlOptions, 'runtimeScript' | 'extensions'> {
  readonly document: LocalDocument;
  readonly config: LocalConfig;
  /** Host data used to validate state for static markup rendered with the same values. */
  readonly externalValues?: Readonly<Record<string, LocalValue>>;
  readonly bundle?: LocalStandaloneBundle;
  readonly resources?: readonly LocalStyleResource[];
  readonly requiredResources?: readonly string[];
}

/** First-phase export: the host supplies its prebuilt implementation bundle. */
export function createLocalShareableHtml(options: LocalExtensionShareableOptions): string {
  if (options.document.source !== options.source) throw new TypeError('The compiled document does not belong to this source.');
  const staticOutput = options.mode === 'static';
  const state = resolveLocalState(options.document, options.state, staticOutput
    ? { externalValues: options.externalValues }
    : { macroState: options.macroState });
  if (!state.ok) throw new TypeError(state.diagnostics.map(item => `[${item.code}] ${item.message}`).join('\n'));
  const config = readLocalConfig(options.config);
  if (options.compileOptions?.hostComponents !== undefined
    || (options.compileOptions?.config && readLocalConfig(options.compileOptions.config).key !== config.key)) {
    throw new TypeError('Conflicting export component configuration.');
  }
  const plan = createLocalExportPlan({ ...options, target: staticOutput ? 'static' : 'offline' });
  if (!plan.ok) throw new TypeError(plan.diagnostics.map(item => `[${item.code}] ${item.message}`).join('\n'));
  const unavailable = findUnavailableExtensionMarkup(options.staticMarkup);
  if (unavailable) {
    throw new TypeError(unavailableExtensionMessage(unavailable));
  }
  const html = createShareableHtml({
    ...options,
    state: state.file,
    compileOptions: { ...options.compileOptions, config },
    extensions: plan.extensions,
    restoration: createLocalRestorationRequirements(options.document, config, plan.target, plan.resources),
    resources: plan.resources,
    runtimeScript: options.bundle?.script,
    css: `${options.css}\n${plan.css}`,
  });
  return html;
}
