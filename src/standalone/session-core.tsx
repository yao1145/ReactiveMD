import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import type { ComponentType } from 'react';
import type { LocalDocumentViewProps, LocalImageResolver, LocalUrlPolicy } from '../react/rendering/document/LocalDocumentViewCore';
import type { LocalLocale } from '../local/types';
import { createLocalRuntime, restoreLocalRuntimeValues } from '../local/runtime/runtime';
import {
  captureLocalMacroState,
  exportLocalState,
  type LocalMacroStateFile,
  type LocalStateFile,
  type LocalStateGenerator,
} from '../local/runtime/state';
import type { LocalColorScheme, LocalThemeDefinition } from '../themes/document-theme';
import type { Diagnostic, LocalCompileOptions, LocalRuntime } from '../local/types';
import { diagnosticsFromError, errorText, ReactiveMDMountError, standaloneDiagnostic } from './diagnostics';
import { REACTIVE_MD_DIAGNOSTICS_EVENT } from './events';
import { parseMountPayload } from './payload';
import { prepareStandaloneDocument } from './prepare';
import { REACTIVE_MD_STANDALONE_GENERATOR } from './version';
import type { LocalReactConfig } from '../react/sdk';
import type { LocalExtensionRequirements } from '../sdk/types';
import { readLocalConfig } from '../assemblies/default-config';
import { validateLocalExtensionRequirements } from '../export/requirements';
import { validateLocalRestorationRequirements, type LocalRestorationRequirements } from '../export/restoration';
import type { LocalStyleResource } from '../sdk/theme';
import { LOCAL_STYLE_LAYER_ORDER } from '../themes/contract';
import { readLocalExportResources } from '../export/resources';

export interface ReactiveMDMountOptions {
  source: string;
  /** Versioned, shareable state; validated against the compiled source. */
  state?: LocalStateFile | string;
  /** Private macro values restored before the first render. */
  macroState?: LocalMacroStateFile | string;
  locale?: LocalLocale;
  colorScheme?: LocalColorScheme;
  themes?: readonly LocalThemeDefinition[];
  urlPolicy?: LocalUrlPolicy;
  imageResolver?: LocalImageResolver;
  /** Verified relative image URL -> inline raster data URL for shareable exports. */
  images?: Readonly<Record<string, string>>;
  /** True when hydrating server-rendered static-first markup. */
  hydrate?: boolean;
  generator?: LocalStateGenerator;
  /**
   * Capability flags and limits used by the export.
   */
  compileOptions?: LocalCompileOptions;
  /** Trusted implementations explicitly installed by the standalone host. */
  reactConfig?: LocalReactConfig;
  /** Companion contracts checked before state restoration. */
  extensions?: LocalExtensionRequirements;
  restoration?: LocalRestorationRequirements;
  resources?: readonly LocalStyleResource[];
  /** Stable document identity used to scope component state. */
  documentId?: string;
  /** Document-level seed for component randomness. */
  randomSeed?: number;
  /** Validated component-state sidecar restored before the first render. */
  componentState?: unknown;
}

export interface ReactiveMDHandle {
  element: HTMLElement;
  getState(): LocalStateFile;
  getMacroState(): LocalMacroStateFile | undefined;
  unmount(): void;
}

/** Internal hooks used by the Web Component; not part of the public mount API. */
export interface StandaloneHostHooks {
  /** Version 1 and 2 payloads created before sourceSemantics was introduced. */
  legacyPayload?: boolean;
  offlineIr?: string;
  /** Host-only theme override, applied to an immutable document clone. */
  theme?: string;
  onDiagnostics?: (diagnostics: Diagnostic[]) => void;
  onStateChange?: (state: LocalStateFile) => void;
}

export const REACTIVE_MD_MOUNTED_ATTRIBUTE = 'data-reactive-md-mounted';
const AUTO_MOUNT_SELECTOR = 'script[type="application/reactive-md+json"][data-reactive-md-auto]';
const DATA_IMAGE = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_IMAGES = 64;

function imageCallbacks(images: Readonly<Record<string, string>> | undefined): {
  urlPolicy?: LocalUrlPolicy;
  imageResolver?: LocalImageResolver;
} {
  if (!images) return {};
  const verified = new Map<string, string>();
  for (const [url, data] of Object.entries(images).slice(0, MAX_IMAGES)) {
    if (typeof url === 'string' && url.length > 0 && typeof data === 'string' && DATA_IMAGE.test(data)) {
      verified.set(url, data);
    }
  }
  if (verified.size === 0) return {};
  return {
    urlPolicy: (url, kind) => kind === 'link' || verified.has(url),
    imageResolver: (url) => verified.get(url) ?? null,
  };
}

/** Targets mounted by this module; the attribute also covers other bundles/copies. */
const mountedElements = new WeakSet<HTMLElement>();

export function isReactiveMDMounted(element: HTMLElement): boolean {
  return mountedElements.has(element) || element.hasAttribute(REACTIVE_MD_MOUNTED_ATTRIBUTE);
}

function captureState(
  runtime: LocalRuntime,
  generator: LocalStateGenerator,
): LocalStateFile {
  return exportLocalState(runtime, generator);
}

function safeInvoke(callback: (() => void) | undefined): void {
  if (!callback) return;
  try {
    callback();
  } catch {
    /* Host callbacks never break the runtime. */
  }
}

/**
 * Collect a bounded set of static-first fallback markers after hydration. The
 * coordinator's `staticFirst` effect restores interactive markup; these markers
 * only exist as CSS safety nets, so removing them a frame later cannot change
 * document content or state.
 */
function clearStaticFirstMarkers(element: HTMLElement): () => void {
  const clean = (): void => {
    const article = element.querySelector('article.local-document');
    if (article) {
      article.classList.remove('local-static-first', 'reactive-md-static-first', 'reactive-md-hydrating');
      article.removeAttribute('data-static-first');
      article.removeAttribute('data-reactive-md-static-first');
    }
    element.classList.remove('local-static-first', 'reactive-md-static-first');
    element.removeAttribute('data-static-first');
  };

  if (typeof requestAnimationFrame !== 'function') {
    clean();
    return () => {};
  }

  let first = 0;
  let second = 0;
  first = requestAnimationFrame(() => {
    clean();
    second = requestAnimationFrame(clean);
  });
  return () => {
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(first);
      if (second) cancelAnimationFrame(second);
    }
  };
}

/**
 * Mount a compiled document and wrap the live runtime in a disposable handle.
 * Used by the public API and by `<reactive-md-doc>`, which supplies host hooks.
 */
export function createStandaloneMountWithView(
  element: HTMLElement,
  options: ReactiveMDMountOptions,
  DocumentView: ComponentType<LocalDocumentViewProps>,
  hooks: StandaloneHostHooks = {},
): ReactiveMDHandle {
  if (!element || typeof element !== 'object' || !('nodeType' in element) || !element.hasAttribute) {
    throw new ReactiveMDMountError(
      'Cannot mount a Reactive MD document: element must be an HTMLElement.',
      [standaloneDiagnostic('standalone.element', 'element must be an HTMLElement.')],
    );
  }
  if (isReactiveMDMounted(element)) {
    throw new ReactiveMDMountError(
      'Cannot mount a Reactive MD document: this element is already mounted.',
      [standaloneDiagnostic('standalone.mount', 'The target element already hosts a Reactive MD document.')],
    );
  }
  if (!options || typeof options !== 'object') {
    throw new ReactiveMDMountError(
      'Cannot mount a Reactive MD document: options are required.',
      [standaloneDiagnostic('standalone.options', 'mount requires an options object with a source string.')],
    );
  }

  let compileOptions = options.compileOptions;
  if (options.reactConfig) {
    if (compileOptions?.hostComponents !== undefined || options.themes !== undefined) {
      throw new ReactiveMDMountError('Conflicting extension registration.', [standaloneDiagnostic('local.extension.config', 'reactConfig cannot be combined with hostComponents or themes.')]);
    }
    if (compileOptions?.config && readLocalConfig(compileOptions.config).key !== options.reactConfig.config.key) {
      throw new ReactiveMDMountError('The export configuration differs from the installed bundle.', [standaloneDiagnostic('local.extension.config', 'Compile configuration does not match installed implementations.')]);
    }
    compileOptions = { ...compileOptions, config: options.reactConfig.config };
  }
  const requirementErrors = validateLocalExtensionRequirements(options.extensions, options.reactConfig?.config);
  if (requirementErrors.length) throw new ReactiveMDMountError('Extension requirements are not satisfied.', requirementErrors);
  const restorationErrors = validateLocalRestorationRequirements(options.restoration, {
    config: options.reactConfig?.config ?? compileOptions?.config,
    source: options.source, resources: options.resources,
  });
  if (restorationErrors.length) throw new ReactiveMDMountError('Restoration requirements are not satisfied.', restorationErrors);
  const styleResources = readLocalExportResources(options.resources ?? []);
  if (styleResources.diagnostics.length) throw new ReactiveMDMountError('Style resources are invalid.', styleResources.diagnostics);
  const prepared = prepareStandaloneDocument(
    options.source,
    options.state,
    hooks.theme,
    compileOptions,
    document => {
      const errors = validateLocalExtensionRequirements(document.extensions, options.reactConfig?.config);
      errors.push(...validateLocalRestorationRequirements(options.restoration, {
        config: options.reactConfig?.config ?? compileOptions?.config, source: options.source,
        resources: options.resources, document,
      }));
      if (errors.length) throw new ReactiveMDMountError('Installed contracts must match before state recovery.', errors);
    },
    hooks.legacyPayload,
    options.macroState,
    hooks.offlineIr,
  );
  const compiledRequirements = validateLocalExtensionRequirements(prepared.document.extensions, options.reactConfig?.config);
  if (compiledRequirements.length) throw new ReactiveMDMountError('Installed extension implementations are required.', compiledRequirements);

  const mountedConfig = compileOptions?.config;
  const runtimeConfigKey = mountedConfig?.key ?? prepared.document.componentConfigKey;
  const legacyConfigKeys = mountedConfig?.legacyKeys.map((entry) => entry.key) ?? [];

  let runtime: LocalRuntime;
  try {
    runtime = createLocalRuntime(prepared.document, {
      documentId: options.documentId,
      randomSeed: options.randomSeed,
      componentState: options.componentState,
      ...(runtimeConfigKey === undefined ? {} : { configKey: runtimeConfigKey }),
      ...(legacyConfigKeys.length === 0 ? {} : { legacyConfigKeys }),
    });
  } catch (error) {
    throw new ReactiveMDMountError(
      'Cannot mount a Reactive MD document: the interactive runtime could not be created.',
      [standaloneDiagnostic('standalone.runtime', errorText(error))],
    );
  }
  if (prepared.restoredValues) {
    const errors = restoreLocalRuntimeValues(runtime, prepared.restoredValues);
    if (errors.length) {
      runtime.dispose();
      throw new ReactiveMDMountError('Cannot mount a Reactive MD document: macro state restoration failed.', errors);
    }
  }

  const generator = options.generator ?? REACTIVE_MD_STANDALONE_GENERATOR;
  const embeddedImages = imageCallbacks(options.images);
  const urlPolicy = options.urlPolicy ?? embeddedImages.urlPolicy;
  const imageResolver = options.imageResolver ?? embeddedImages.imageResolver;

  const capture = (): LocalStateFile => captureState(runtime, generator);

  let initialState: LocalStateFile;
  try {
    initialState = capture();
  } catch (error) {
    try {
      runtime.dispose();
    } catch {
      /* best effort */
    }
    throw new ReactiveMDMountError(
      'Cannot mount a Reactive MD document: the initial state could not be captured.',
      [standaloneDiagnostic('standalone.state', errorText(error))],
    );
  }

  let disposed = false;
  const handleDiagnostics = (diagnostics: Diagnostic[]): void => {
    if (disposed) return;
    safeInvoke(hooks.onDiagnostics ? () => hooks.onDiagnostics!(diagnostics) : undefined);
  };
  /** Restore/persistence problems reported by the component-state registry. */
  const serviceDiagnostics = (() => {
    try {
      return runtime.services?.state.diagnostics() ?? [];
    } catch {
      return [];
    }
  })();

  const hydrating = options.hydrate === true && element.hasChildNodes();
  const view = (
    <DocumentView
      document={prepared.document}
      capabilityGrants={compileOptions}
      runtime={runtime}
      onDiagnostics={handleDiagnostics}
      urlPolicy={urlPolicy}
      locale={options.locale ?? 'en'}
      themes={options.themes}
      reactConfig={options.reactConfig}
      colorScheme={options.colorScheme ?? 'auto'}
      mode="interactive"
      staticFirst={hydrating}
      imageResolver={imageResolver}
    />
  );

  if (!hydrating) {
    // createRoot is about to own the container; remove any previous fallback or
    // stale markup only after compilation and state validation succeeded.
    while (element.firstChild) element.removeChild(element.firstChild);
  }

  let root: Root | null = null;
  const installedStyles: HTMLStyleElement[] = [];
  try {
    for (const [index, resource] of styleResources.resources.entries()) {
      const style = element.ownerDocument.createElement('style');
      style.setAttribute('data-reactive-md-resource', resource.id);
      // Resources may be mounted before the host's public stylesheet, so the
      // first one carries the layer order that the cascade depends on.
      style.textContent = index === 0 ? `${LOCAL_STYLE_LAYER_ORDER}\n${resource.css}` : resource.css;
      (element.ownerDocument.head ?? element.ownerDocument.documentElement).appendChild(style);
      installedStyles.push(style);
    }
    root = hydrating ? hydrateRoot(element, view) : createRoot(element);
    if (!hydrating) root.render(view);
  } catch (error) {
    installedStyles.forEach(style => style.remove());
    try {
      root?.unmount();
    } catch {
      /* best effort */
    }
    try {
      runtime.dispose();
    } catch {
      /* best effort */
    }
    throw new ReactiveMDMountError(
      'Cannot mount a Reactive MD document: React could not render the document.',
      diagnosticsFromError(error, 'standalone.render'),
    );
  }

  mountedElements.add(element);
  element.setAttribute(REACTIVE_MD_MOUNTED_ATTRIBUTE, '');
  element.setAttribute('data-reactive-md-compile', prepared.precompiled ? 'precompiled' : 'source');

  const emitState = (): void => {
    if (disposed) return;
    let file: LocalStateFile;
    try {
      file = capture();
    } catch {
      return;
    }
    safeInvoke(hooks.onStateChange ? () => hooks.onStateChange!(file) : undefined);
  };
  const unsubscribe = hooks.onStateChange ? runtime.subscribe(emitState) : () => {};
  safeInvoke(hooks.onStateChange ? () => hooks.onStateChange!(initialState) : undefined);
  if (prepared.diagnostics.length > 0) handleDiagnostics(prepared.diagnostics);
  if (serviceDiagnostics.length > 0) handleDiagnostics([...serviceDiagnostics]);

  const cleanupStaticFirst = hydrating ? clearStaticFirstMarkers(element) : () => {};

  const unmount = (): void => {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    cleanupStaticFirst();
    installedStyles.forEach(style => style.remove());
    try {
      root?.unmount();
    } catch {
      /* React may already have unmounted the container. */
    }
    try {
      runtime.dispose();
    } catch {
      /* Disposal is best effort during unmount. */
    }
    mountedElements.delete(element);
    if (element.getAttribute(REACTIVE_MD_MOUNTED_ATTRIBUTE) === '') {
      element.removeAttribute(REACTIVE_MD_MOUNTED_ATTRIBUTE);
      element.removeAttribute('data-reactive-md-compile');
    }
  };

  return {
    element,
    getState(): LocalStateFile {
      if (disposed) throw new Error('This Reactive MD document has been unmounted.');
      return capture();
    },
    getMacroState(): LocalMacroStateFile | undefined {
      if (disposed) throw new Error('This Reactive MD document has been unmounted.');
      return runtime.document.macroConfigKey ? captureLocalMacroState(runtime) : undefined;
    },
    unmount,
  };
}

function reportAutoDiagnostics(doc: Document, target: EventTarget, diagnostics: Diagnostic[]): void {
  if (typeof console !== 'undefined' && typeof console.error === 'function') {
    try {
      console.error(`Reactive MD: ${diagnostics.map((item) => `[${item.code}] ${item.message}`).join(' ')}`);
    } catch {
      /* logging is best effort */
    }
  }
  const CustomEventCtor = doc.defaultView?.CustomEvent;
  if (typeof CustomEventCtor !== 'function') return;
  try {
    target.dispatchEvent(new CustomEventCtor(REACTIVE_MD_DIAGNOSTICS_EVENT, {
      detail: diagnostics,
      bubbles: true,
      composed: true,
    }));
  } catch {
    /* event dispatch is best effort */
  }
}

function isHtmlElement(target: Element, doc: Document): target is HTMLElement {
  const HtmlElementCtor = doc.defaultView?.HTMLElement;
  if (HtmlElementCtor) return target instanceof HtmlElementCtor;
  return target.namespaceURI === 'http://www.w3.org/1999/xhtml';
}

/**
 * Scan the document once for `application/reactive-md+json` auto-mount payloads.
 * Targets are resolved by id only, state is validated by `mount`, and failures
 * are isolated per payload. No MutationObserver is installed.
 */
export function mountAllWithView(
  DocumentView: ComponentType<LocalDocumentViewProps>,
  root?: ParentNode,
  host: Pick<ReactiveMDMountOptions, 'reactConfig'> = {},
): ReactiveMDHandle[] {
  if (typeof document === 'undefined') return [];
  const scope = root ?? document;
  const scopeNode = scope as Node;
  const doc = scopeNode.nodeType === 9 ? (scope as Document) : scopeNode.ownerDocument ?? document;
  const handles: ReactiveMDHandle[] = [];

  let scripts: HTMLScriptElement[];
  try {
    scripts = Array.from(scope.querySelectorAll<HTMLScriptElement>(AUTO_MOUNT_SELECTOR));
  } catch {
    return handles;
  }

  for (const script of scripts) {
    let parsed: ReturnType<typeof parseMountPayload>;
    try {
      parsed = parseMountPayload(JSON.parse(script.textContent ?? ''));
    } catch (error) {
      reportAutoDiagnostics(doc, script, [standaloneDiagnostic(
        'standalone.payload.json',
        `The reactive-md payload is not valid JSON: ${errorText(error)}`,
      )]);
      continue;
    }

    if (!parsed.ok) {
      reportAutoDiagnostics(doc, script, parsed.diagnostics);
      continue;
    }

    const payload = parsed.payload;
    // DocumentFragment (including ShadowRoot) exposes getElementById; fall back
    // to the document for element roots. Never build a selector from the payload.
    const fragment = scope as Partial<DocumentFragment>;
    const target = (typeof fragment.getElementById === 'function'
      ? fragment.getElementById(payload.target)
      : null) ?? doc.getElementById(payload.target);
    if (!target) {
      reportAutoDiagnostics(doc, script, [standaloneDiagnostic(
        'standalone.target.missing',
        `The reactive-md payload target "#${payload.target}" was not found.`,
      )]);
      continue;
    }
    if (scopeNode !== doc && !scopeNode.contains(target)) {
      reportAutoDiagnostics(doc, script, [standaloneDiagnostic(
        'standalone.target.scope',
        'The reactive-md payload target is outside the scanned root.',
      )]);
      continue;
    }
    if (!isHtmlElement(target, doc)) {
      reportAutoDiagnostics(doc, script, [standaloneDiagnostic(
        'standalone.target.type',
        'The reactive-md payload target must be an HTML element.',
      )]);
      continue;
    }
    if (isReactiveMDMounted(target)) continue;

    try {
      handles.push(createStandaloneMountWithView(target, {
        source: payload.source,
        state: payload.state,
        macroState: payload.macroState,
        locale: payload.locale,
        colorScheme: payload.colorScheme,
        hydrate: payload.hydrate,
        images: payload.images,
        compileOptions: payload.compileOptions,
        extensions: payload.extensions,
        restoration: payload.restoration,
        resources: payload.resources,
        documentId: payload.documentId,
        randomSeed: payload.randomSeed,
        componentState: payload.componentState,
        reactConfig: host.reactConfig,
      }, DocumentView, {
        legacyPayload: payload.sourceSemantics === undefined,
        offlineIr: payload.precompiled,
        onDiagnostics: (diagnostics) => reportAutoDiagnostics(doc, target, diagnostics),
      }));
    } catch (error) {
      reportAutoDiagnostics(doc, target, diagnosticsFromError(error));
    }
  }

  return handles;
}
