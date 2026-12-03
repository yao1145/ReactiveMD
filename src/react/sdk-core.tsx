import {
  Component,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { Diagnostic, LocalNode, LocalRuntime, SourceRange } from '../local/types';
import { localDiagnosticTemplate } from '../local/configuration/diagnostics';
import { LocalComponentLoader, type LocalReactComponentResolver, type LocalReactSynchronousComponentResolver, type LocalReactTraceContext } from './component-loader';
import { RenderLifecycle } from './render-lifecycle';
import { LocalRenderIssue, LocalRenderIssueScope } from './rendering/document/render-issue';
export type { LocalReactComponentResolver, LocalReactSynchronousComponentResolver, LocalReactTraceContext } from './component-loader';
import type {
  LocalHostComponentContext,
  LocalHostRenderer,
  LocalRenderMode,
} from './rendering/render-types';
import type { LocalUrlPolicy } from './rendering/document/LocalDocumentView';
import type { LocalLocale } from './localization';
import type { LocalThemePackage } from '../sdk/theme';
import type { LocalRuntimeServices } from '../runtime-services/runtime';
import type { ComponentNetwork } from '../runtime-services/network';
import { readLocalConfig } from '../assemblies/default-config';
import { localComponentDigest } from '../sdk/manifest';
import type {
  LocalComponentDefinition,
  LocalConfig,
  LocalExtensionRequirements,
} from '../sdk/types';
import { validateLocalExtensionRequirements } from '../export/requirements';
import {
  createLocalComponentContext,
  type LenientPropRead,
  type LocalComponentAdapterEnvironment,
  type LocalComponentContext,
  type LocalReactComponent,
  type LocalReactPreset,
} from './component-api';
export type { LocalComponentRender } from './component-api';

export {
  defineReactComponent,
  type LocalComponentBindingHandle,
  type LocalComponentContext,
  type LocalComponentInstance,
  type LocalComponentPropValue,
  type LocalComponentSetResult,
  type LocalComponentValue,
  type LocalReactComponent,
  type LocalReactComponentImplementation,
  type LocalReactPreset,
} from './component-api';

/* ------------------------------------------------------------------ types */

/** Everything a renderer needs from the document view. */
export interface LocalReactRenderEnvironment {
  runtime: LocalRuntime;
  /** Precomputed condition for an official conditional branch. */
  branchCondition?: LenientPropRead;
  trace?: LocalReactTraceContext;
  authorStyle?: LocalComponentAdapterEnvironment['authorStyle'];
  authorStyleText?: LocalComponentAdapterEnvironment['authorStyleText'];
  dispatchAuthorAction?: LocalComponentAdapterEnvironment['dispatchAuthorAction'];
  network?: ComponentNetwork;
  /** Runtime-scoped services; omitted only by hand-built render environments. */
  services?: LocalRuntimeServices;
  mode: LocalRenderMode;
  visible: boolean;
  disabled: boolean;
  disabledInvalid: boolean;
  resetToken: number;
  /** UI locale for built-in labels and diagnostics inside components. */
  locale: LocalLocale;
  /** Render this component's children at the inherited visibility. */
  renderChildren(nodes: LocalNode[] | undefined, visible: boolean): ReactNode;
  /** Render projected children as inline content. */
  renderInline(nodes: LocalNode[] | undefined, visible: boolean): ReactNode;
  /** Plain text projection of nodes. */
  renderToText(nodes: LocalNode[] | undefined): string;
  report(diagnostics: Diagnostic[]): void;
  positionOf?(offset: number): { line: number; column: number };
  definitionFor(name: string): LocalComponentDefinition | undefined;
  validationField(node: LocalNode): { describedBy?: string; invalid: boolean };
  validationHint(node: LocalNode): {
    id: string;
    failed: boolean;
    error: boolean;
    message: string;
  } | null;
  sourceAttributes(node: LocalNode, componentName?: string): Record<string, string>;
  targetId(to: string): string | undefined;
  anchorId(node: LocalNode): string | undefined;
  jumpAllowed(to: string): boolean;
  jumpTo(target: string): 'ok' | 'missing' | 'hidden';
  urlPolicy?: LocalUrlPolicy;
  imageResolver?: (url: string) => string | null;
}

export type LocalReactExtensionRenderer = (
  node: LocalNode,
  environment: LocalReactRenderEnvironment,
) => ReactNode;

export interface CreateLocalReactConfigOptions {
  /** One implementation per external component declared by the config. */
  components: readonly LocalReactComponent[];
  /**
   * Additional installed component implementations grouped into presets.
   * The default preset is always installed; duplicate names are rejected.
   */
  presets?: readonly LocalReactPreset[];
}

export interface CreateDeferredLocalReactConfigOptions extends CreateLocalReactConfigOptions {
  readonly resolver: LocalReactComponentResolver;
  /** Return an installed implementation synchronously on both server and client. */
  readonly resolveSync?: LocalReactSynchronousComponentResolver;
}

/**
 * Host implementation map for one immutable `LocalConfig`. The serializable
 * config is available as `.config`; React functions stay on this object and
 * never enter it.
 */
export interface LocalReactConfig {
  readonly config: LocalConfig;
  /** Selected implementations that are not supplied by the default React preset. */
  readonly components: readonly LocalReactComponent[];
  /** Every implementation selected for the active registry, in registry order. */
  readonly implementations: readonly LocalReactComponent[];
  /** Derived from `config.themes`; pass straight to the document view. */
  readonly themes: readonly LocalThemePackage[];
  /** Compatibility bridge for the legacy `hostRenderer` prop. */
  readonly hostRenderer: LocalHostRenderer;
}

/* ------------------------------------------------------------ definitions */

function requireDefinition(definition: unknown): LocalComponentDefinition {
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
    throw new TypeError('defineReactComponent requires a component definition object.');
  }
  return definition as LocalComponentDefinition;
}

/* --------------------------------------------------------------- registry */

interface LocalReactIndex {
  readonly byName: ReadonlyMap<string, LocalReactComponent>;
  readonly byId: ReadonlyMap<string, LocalReactComponent>;
}

const reactIndexes = new WeakMap<LocalReactConfig, LocalReactIndex>();
const deferredIndexes = new WeakMap<LocalReactConfig, {
  loader: LocalComponentLoader;
  definitions: ReadonlyMap<string, LocalComponentDefinition>;
}>();

function indexOf(config: LocalReactConfig): LocalReactIndex {
  const cached = reactIndexes.get(config);
  if (cached) return cached;
  const byName = new Map<string, LocalReactComponent>();
  const byId = new Map<string, LocalReactComponent>();
  for (const component of config.components) {
    byName.set(component.definition.name, component);
    byId.set(component.definition.id, component);
  }
  const index = Object.freeze({ byName, byId });
  reactIndexes.set(config, index);
  return index;
}

function readReactComponent(value: unknown): LocalReactComponent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('createReactConfig components must be LocalReactComponent values.');
  }
  const candidate = value as Partial<LocalReactComponent>;
  if (!candidate.definition || typeof candidate.definition !== 'object') {
    throw new TypeError('A React component is missing its manifest definition.');
  }
  if (typeof candidate.render !== 'function') {
    throw new TypeError('A React component is missing its render implementation.');
  }
  if (candidate.renderStatic !== undefined && typeof candidate.renderStatic !== 'function') {
    throw new TypeError('A React component renderStatic must be a function.');
  }
  return candidate as LocalReactComponent;
}

/**
 * Validate implementations against an immutable config and expose the bridge
 * used by the document views. Implementations are selected by manifest
 * identity (id, name, version and semantic digest), not by preset identity.
 * Candidates that are not active in the registry are ignored, so packs and
 * replacements can ship a superset without duplicating implementations.
 */
export function createReactConfigWithDefaults(
  input: LocalConfig,
  options: CreateLocalReactConfigOptions,
  defaults: readonly LocalReactComponent[],
  deferred?: Pick<CreateDeferredLocalReactConfigOptions, 'resolver' | 'resolveSync'>,
): LocalReactConfig {
  const config = readLocalConfig(input);
  const supplied = options?.components;
  if (!Array.isArray(supplied)) {
    throw new TypeError('createReactConfig requires a components array.');
  }
  const presets = options?.presets ?? [];
  if (!Array.isArray(presets)) {
    throw new TypeError('createReactConfig presets must be an array.');
  }

  const candidates: LocalReactComponent[] = [];
  const explicitCandidates: LocalReactComponent[] = [];
  const builtinImplementations = new Set<LocalReactComponent>();
  const addCandidate = (value: unknown, source: string): LocalReactComponent => {
    const implementation = readReactComponent(value);
    const manifest = requireDefinition(implementation.definition);
    const digest = localComponentDigest(manifest);
    if (implementation.digest !== digest) {
      throw new TypeError(
        `React component "${manifest.id}" from ${source} has a stale digest; create it with defineReactComponent.`,
      );
    }
    candidates.push(implementation);
    return implementation;
  };

  for (const value of defaults) {
    const implementation = addCandidate(value, 'the default React preset');
    builtinImplementations.add(implementation);
  }
  for (const preset of presets) {
    if (!preset || typeof preset !== 'object' || !Array.isArray(preset.components)) {
      throw new TypeError('createReactConfig preset must expose a components array.');
    }
    for (const value of preset.components) explicitCandidates.push(addCandidate(value, `preset "${preset.id ?? ''}"`));
  }
  for (const value of supplied) explicitCandidates.push(addCandidate(value, 'components'));

  const selected: LocalReactComponent[] = [];
  const missing: string[] = [];
  const deferredDefinitions = new Map<string, LocalComponentDefinition>();
  for (const definition of config.registry) {
    const digest = localComponentDigest(definition);
    const matches = candidates.filter((candidate) => candidate.definition.id === definition.id
      && candidate.definition.name === definition.name
      && candidate.definition.version === definition.version
      && candidate.digest === digest);
    if (matches.length === 0) {
      if (candidates.some((candidate) => candidate.definition.id === definition.id)) {
        throw new TypeError(
          `React component "${definition.id}@${definition.version}" does not match the installed manifest contract.`,
        );
      }
      if (deferred) deferredDefinitions.set(definition.name, definition);
      else missing.push(`${definition.id}@${definition.version}`);
      continue;
    }
    const sharedColumn = definition.id === 'reactive-md/column' && matches.every(candidate =>
      candidate.render === matches[0].render && candidate.renderStatic === matches[0].renderStatic);
    if (matches.length > 1 && !sharedColumn) {
      throw new TypeError(`Component id "${definition.id}" has more than one matching React implementation.`);
    }
    selected.push(matches[0]);
  }
  if (missing.length > 0) {
    const declaredIds = new Set(config.registry.map((definition) => definition.id));
    const unused = [...new Set(explicitCandidates
      .filter((candidate) => !declaredIds.has(candidate.definition.id))
      .map((candidate) => `${candidate.definition.id}@${candidate.definition.version}`))];
    throw new TypeError(
      `createReactConfig is missing implementations for: ${missing.join(', ')}.`
      + (unused.length === 0
        ? ''
        : ` Supplied implementation(s) ${unused.join(', ')} are not declared by this local config.`),
    );
  }

  const implementationsById = new Map(selected.map((implementation) => [implementation.definition.id, implementation]));
  const names = new Map(selected.map((implementation) => [implementation.definition.name, implementation]));
  const external = selected.filter((implementation) => !builtinImplementations.has(implementation));
  const themes = Object.freeze(config.themes.slice()) as readonly LocalThemePackage[];
  const index: LocalReactIndex = Object.freeze({
    byName: new Map(names),
    byId: new Map(implementationsById),
  });
  const result: LocalReactConfig = Object.freeze({
    config,
    components: Object.freeze(external),
    implementations: Object.freeze(selected),
    themes,
    hostRenderer: createHostRenderer(index),
  });
  reactIndexes.set(result, index);
  if (deferred) deferredIndexes.set(result, { loader: new LocalComponentLoader(deferred.resolver, deferred.resolveSync), definitions: deferredDefinitions });
  return result;
}

export function createDeferredReactConfigWithDefaults(
  config: LocalConfig, options: CreateDeferredLocalReactConfigOptions, defaults: readonly LocalReactComponent[],
): LocalReactConfig {
  if (typeof options?.resolver !== 'function') throw new TypeError('A deferred React config requires a resolver.');
  if (options.resolveSync !== undefined && typeof options.resolveSync !== 'function') throw new TypeError('resolveSync must be a function.');
  return createReactConfigWithDefaults(config, options, defaults, options);
}

/* -------------------------------------------------------------- rendering */

export class LocalReactExtensionMissingError extends Error {
  readonly componentName: string;

  constructor(name: string) {
    super(`No React implementation is registered for <${name}>.`);
    this.name = 'LocalReactExtensionMissingError';
    this.componentName = name;
  }
}

function revisionOf(runtime: LocalRuntime): number {
  try {
    return runtime.snapshot().revision;
  } catch {
    return 0;
  }
}

function positionOf(source: string | undefined, start: number): { line: number; column: number } {
  if (typeof source !== 'string' || source.length === 0) return { line: 1, column: 1 };
  const limit = Math.max(0, Math.min(start, source.length));
  let line = 1;
  let lineStart = 0;
  for (let index = 0; index < limit; index += 1) {
    if (source[index] === '\n') {
      line += 1;
      lineStart = index + 1;
    }
  }
  return { line, column: limit - lineStart + 1 };
}

function componentDiagnostic(
  code: string,
  name: string,
  range: SourceRange,
  source: string | undefined,
  error: unknown,
): Diagnostic {
  const { line, column } = positionOf(source, range.start);
  return {
    code,
    message: `Component <${name}> failed: ${error instanceof Error ? error.message : String(error)}`,
    severity: 'error',
    range: { start: range.start, end: range.end },
    line,
    column,
  };
}

interface LocalReactBoundaryProps {
  name: string;
  nodeId: string;
  revision: number;
  range: SourceRange;
  source: string | undefined;
  report(diagnostics: Diagnostic[]): void;
  children?: ReactNode;
}

/**
 * Descendant React errors (including errors raised by host child content) are
 * isolated to this component instance. The placeholder is retried whenever
 * the runtime revision changes.
 */
class LocalReactBoundary extends Component<LocalReactBoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    try {
      this.props.report([
        componentDiagnostic(
          'local.extension.render',
          this.props.name,
          this.props.range,
          this.props.source,
          error,
        ),
      ]);
    } catch {
      /* Reporting must never break the surrounding document. */
    }
  }

  componentDidUpdate(previous: Readonly<LocalReactBoundaryProps>): void {
    if (this.state.failed && previous.revision !== this.props.revision) {
      this.setState({ failed: false });
    }
  }

  render(): ReactNode {
    if (this.state.failed) {
      const message = `Component <${this.props.name}> is unavailable here.`;
      return <LocalRenderIssue message={message}>{createElement(
        'span',
        {
          className: 'local-host-component local-host-unavailable local-sdk-unavailable',
          'data-local-host-component': this.props.name,
          'data-local-host-reason': 'error',
          'data-rmd-source-start': String(this.props.range.start),
          'data-rmd-source-end': String(this.props.range.end),
          'data-rmd-source-node': this.props.nodeId,
          'data-rmd-source-type': 'hostComponent',
          'data-rmd-source-component': this.props.name,
          role: 'note',
        },
        message,
      )}</LocalRenderIssue>;
    }
    return this.props.children;
  }
}

function LocalExtensionView({
  implementation,
  node,
  environment,
}: {
  implementation: LocalReactComponent;
  node: LocalNode;
  environment: LocalReactRenderEnvironment;
}) {
  const recoverRenderErrors = useContext(LocalRenderIssueScope) !== null;
  const builtin = implementation.definition.id.startsWith('reactive-md/');
  const capability = environment.mode === 'static' ? 'static' : 'interactive';
  // A static-only component is still renderable inside an interactive
  // document (it simply emits no interactive markup). External components
  // keep the phase-one capability gate.
  if (!builtin && !implementation.definition.capabilities[capability]) {
    throw new Error(`Component ${implementation.definition.id} does not support ${capability} rendering.`);
  }
  const adapter: LocalComponentAdapterEnvironment = {
    runtime: environment.runtime,
    authorStyle: environment.authorStyle,
    authorStyleText: environment.authorStyleText,
    dispatchAuthorAction: environment.dispatchAuthorAction,
    network: environment.network,
    services: environment.services ?? environment.runtime.services,
    mode: environment.mode,
    locale: environment.locale,
    visible: environment.visible,
    disabled: environment.disabled,
    disabledInvalid: environment.disabledInvalid,
    resetToken: environment.resetToken,
    definitionFor: environment.definitionFor,
    validationFieldFor: environment.validationField,
    validationHintFor: environment.validationHint,
    sourceAttributes: environment.sourceAttributes,
    renderChildren: (nodes, visible) => environment.renderChildren(nodes, visible),
    renderInline: (nodes, visible) => environment.renderInline(nodes, visible),
    renderToText: (nodes) => environment.renderToText(nodes),
    positionOf: environment.positionOf,
    report: environment.report,
    targetId: environment.targetId,
    anchorId: environment.anchorId,
    jumpAllowed: environment.jumpAllowed,
    jumpTo: environment.jumpTo,
    urlPolicy: environment.urlPolicy,
    imageResolver: environment.imageResolver,
  };
  const failures: Diagnostic[] = [];
  const context: LocalComponentContext = createLocalComponentContext(node, adapter, environment.branchCondition,
    recoverRenderErrors ? diagnostic => failures.push(diagnostic) : undefined);
  if (failures.length) return <LocalRenderIssue message={failures[0].message} diagnostics={failures} />;
  const ComponentImpl = environment.mode === 'static' && implementation.renderStatic
    ? implementation.renderStatic
    : implementation.render;
  // The context is the component's props, matching ComponentType<LocalComponentContext>.
  const rendered = createElement(ComponentImpl, context);
  if (!environment.trace?.observer?.onTrace) return rendered;
  return <>{rendered}<RenderLifecycle trace={environment.trace} component={implementation.definition} /></>;
}

function renderExtensionNode(
  index: LocalReactIndex,
  node: LocalNode,
  environment: LocalReactRenderEnvironment,
  resolved?: LocalReactComponent,
): ReactNode {
  const name = node.name ?? '';
  const implementation = resolved ?? index.byName.get(name);
  if (!implementation) throw new LocalReactExtensionMissingError(name);
  let source: string | undefined;
  try {
    source = environment.runtime.document.source;
  } catch {
    source = undefined;
  }
  const view = createElement(LocalExtensionView, { implementation, node, environment });
  // Builtin views keep the document's historical error surface (the outer
  // LocalErrorBoundary renders the same `local-error` span as before). SDK
  // extension components keep their own isolated placeholder.
  if (implementation.definition.id.startsWith('reactive-md/')) return view;
  return createElement(
    LocalReactBoundary,
    {
      name,
      nodeId: node.id,
      revision: revisionOf(environment.runtime),
      range: node.range,
      source,
      report: environment.report,
    },
    view,
  );
}

const loadDiagnostics = new WeakMap<object, Set<string>>();

function LocalDeferredComponent({ loader, index, definition, node, environment }: {
  loader: LocalComponentLoader; index: LocalReactIndex; definition: LocalComponentDefinition;
  node: LocalNode; environment: LocalReactRenderEnvironment;
}) {
  const trace = environment.trace;
  const subscribe = useCallback((notify: () => void) => loader.subscribe(definition, notify, trace), [loader, definition, trace]);
  const getSnapshot = useCallback(() => loader.snapshot(definition), [loader, definition]);
  const state = useSyncExternalStore(subscribe, getSnapshot, loader.serverSnapshot);
  const document = environment.runtime.document;
  const loading = state.status === 'loading';
  const code = loading ? 'local.extension.load' : 'local.extension.load-failed';
  const message = localDiagnosticTemplate(code, environment.locale) ?? code;
  useEffect(() => {
    if (state.status === 'ready') return;
    let seen = loadDiagnostics.get(document);
    if (!seen) { seen = new Set(); loadDiagnostics.set(document, seen); }
    const identity = `${trace?.sourceRevision ?? ''}:${definition.id}:${definition.version}:${code}`;
    if (seen.size >= 64 || seen.has(identity)) return;
    seen.add(identity);
    environment.report([{ code, message, messageKey: code, severity: 'warning', range: node.range,
      ...positionOf(document.source, node.range.start), phase: 'host', recoverable: true }]);
  }, [document, definition, code, message, state.status, trace?.sourceRevision, environment, node]);
  if (state.status === 'ready') return renderExtensionNode(index, node, environment, state.component);
  const retry = environment.locale === 'zh' ? '重试' : 'Retry';
  const placeholder = <span className="local-component-loading" data-rmd-component-load={state.status} role="status">
    {message}{!loading && <button type="button" onClick={() => loader.retry(definition, trace)}>{retry}</button>}
  </span>;
  return loading ? placeholder : <LocalRenderIssue message={message}>{placeholder}</LocalRenderIssue>;
}

/**
 * Renderer for `hostComponent` nodes produced from an SDK config. Unlike the
 * legacy host bridge it does not require host data, so a stateless leaf can
 * render on its own.
 */
export function localReactExtensionRenderer(
  config: LocalReactConfig,
): LocalReactExtensionRenderer {
  const index = indexOf(config);
  const deferred = deferredIndexes.get(config);
  return (node, environment) => {
    const name = node.name ?? '';
    const definition = deferred?.definitions.get(name);
    if (!deferred || !definition) return renderExtensionNode(index, node, environment);
    const declared = environment.runtime.document.componentDefinitions?.find(item => item.name === name);
    if (!declared || declared.id !== definition.id || declared.version !== definition.version
      || localComponentDigest(declared) !== localComponentDigest(definition)) throw new LocalReactExtensionMissingError(name);
    const mounted = deferred.loader.synchronousImplementation(definition);
    if (mounted) return renderExtensionNode(index, node, environment, mounted);
    return <LocalDeferredComponent loader={deferred.loader} index={index} definition={definition} node={node} environment={environment} />;
  };
}

function plainNodeText(nodes: LocalNode[] | undefined): string {
  let text = '';
  for (const node of nodes ?? []) {
    if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code' || node.type === 'rawBody') {
      text += node.value ?? '';
    } else if (node.type === 'math' || node.type === 'inlineMath' || node.type === 'image') {
      text += node.value ?? node.alt ?? '';
    } else {
      text += plainNodeText(node.children);
    }
  }
  return text;
}

function createHostRenderer(index: LocalReactIndex): LocalHostRenderer {
  return (node: LocalNode, _data: unknown, ctx: LocalHostComponentContext): ReactNode =>
    renderExtensionNode(index, node, {
      runtime: ctx.runtime,
      mode: ctx.mode,
      visible: ctx.visible,
      disabled: ctx.disabled,
      disabledInvalid: false,
      resetToken: ctx.resetToken,
      locale: 'en',
      renderChildren: (nodes, visible) => ctx.render(nodes, visible),
      renderInline: (nodes, visible) => ctx.render(nodes, visible),
      renderToText: (nodes) => plainNodeText(nodes),
      report: (diagnostics) => ctx.report(diagnostics),
      definitionFor: (name) => index.byName.get(name)?.definition,
      validationField: () => ({ invalid: false }),
      validationHint: () => null,
      sourceAttributes: () => ({}),
      targetId: () => undefined,
      anchorId: () => undefined,
      jumpAllowed: () => false,
      jumpTo: () => 'missing',
    });
}

/**
 * Validate a compiled document against the React config before rendering.
 * Missing or mismatched components are reported instead of executed.
 */
export function validateLocalReactExtensions(
  config: LocalReactConfig,
  requirements: unknown,
): Diagnostic[] {
  const diagnostics = validateLocalExtensionRequirements(requirements, config.config);
  if (diagnostics.length || !requirements || typeof requirements !== 'object') return diagnostics;
  const components = (requirements as LocalExtensionRequirements).components;
  if (!Array.isArray(components)) return diagnostics;
  const installed = indexOf(config);
  const deferred = deferredIndexes.get(config);
  for (const requirement of components) {
    if (!installed.byId.has(requirement.id) && deferred?.definitions.get(requirement.name)?.id !== requirement.id) diagnostics.push({
      code: 'local.extension.renderer-missing', severity: 'error',
      message: new LocalReactExtensionMissingError(requirement.name).message,
      range: { start: 0, end: 0 }, line: 1, column: 1,
    });
  }
  return diagnostics;
}

/* ---------------------------------------------------------------- helpers */

/**
 * Safely report an error raised outside React's render phase (an event handler
 * or an effect). The component itself stays mounted and the diagnostic points
 * at its source range.
 */
export function reportLocalComponentError(
  context: Pick<LocalComponentContext, 'report' | 'instance'>,
  error: unknown,
  source?: string,
): void {
  try {
    context.report([
      componentDiagnostic(
        'local.extension.event',
        context.instance.componentId,
        context.instance.range,
        source,
        error,
      ),
    ]);
  } catch {
    /* Reporting must never throw from an event handler. */
  }
}

/** Wrap an event handler so an exception is reported instead of escaping. */
export function safeLocalComponentEvent<T extends unknown[]>(
  context: Pick<LocalComponentContext, 'report' | 'instance'>,
  handler: (...args: T) => void,
  source?: string,
): (...args: T) => void {
  return (...args: T): void => {
    try {
      handler(...args);
    } catch (error) {
      reportLocalComponentError(context, error, source);
    }
  };
}
