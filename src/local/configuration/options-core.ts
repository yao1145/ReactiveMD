import {
  DEFAULT_MAX_LOCAL_MARKDOWN_DEPTH,
  DEFAULT_MAX_LOCAL_PARSE_WORK,
  DEFAULT_MAX_LOCAL_RAW_BODY_CHARS,
  DEFAULT_MAX_LOCAL_SYNTAX_NODES,
  MAX_LOCAL_HOST_COMPONENTS,
  MAX_LOCAL_HOST_ENUM_VALUES,
  MAX_LOCAL_HOST_NAME_LENGTH,
  MAX_LOCAL_HOST_PATTERN_LENGTH,
  MAX_LOCAL_RAW_BODY_CHARS,
} from '../../contracts/limits';
import { LOCAL_KERNEL_DECLARATIONS, type LocalComponentSchema } from '../../contracts/schema-core';
import { LOCAL_HTML_NAMES } from '../../contracts/html-names';
import { MAX_LOCAL_SDK_PATTERN_LENGTH } from '../../sdk/manifest';
import { isSafeLocalPattern } from '../../sdk/pattern';
import { localComponentHostBinding } from '../../sdk/props';
import { normalizedComponentFromDefinition } from '../../sdk/registry-core';
import {
  normalizeComponent,
  type KernelStructure,
  type NormalizedComponent,
} from '../../contracts/component-kernel';
import { NO_PARSER_CAPABILITIES, type LocalParserCapabilities } from '../parsing/parser-capabilities';
import { MINIMAL_PRESET_ID } from '../../presets/identity';
import { unmountedOfficialLeafTags } from './official-leaf-syntax';
import { DEFAULT_COMPILER_PRESET, compilerDefaultConfigKey, readCompilerConfig } from '../../sdk/compiler-config';
import { DEFAULT_CAPABILITY_POLICY } from './capability-policy';
import type { LocalComponentDefinition, LocalComponentProp, LocalConfig } from '../../sdk/types';
import type {
  LocalCompileOptions,
  LocalHostBindingSchema,
  LocalHostComponentForm,
  LocalHostComponentSchema,
  LocalHostPropKind,
  LocalHostPropSchema,
  LocalHtmlPolicy,
  LocalSourcePhase,
} from '../types';

/** Independent grants for author content. */
export const LOCAL_HTML_FLAGS = ['enableCss', 'enableJavaScript', 'enableExtendedHtml'] as const;

export type LocalHtmlFlag = (typeof LOCAL_HTML_FLAGS)[number];

/**
 * Identity of the tolerance strategy. It participates in the canonical option
 * key only when `strict` is false, so changing recovery ranges invalidates
 * caches without perturbing strict identities.
 */
export const LOCAL_RECOVERY_STRATEGY_VERSION = '2';

import { readEmbedding } from './embedding';
import { declaresExpressions, readDocumentExpressionOption, type AnyLocalDocumentExpressionContract } from '../../sdk/document-expressions';

export type LocalOptionCheck =
  | {
      ok: true;
      /** Validated syntax-node budget for this compilation. */
      maxSyntaxNodes: number;
      /** Validated deterministic parser work budget, in abstract units. */
      maxParseWork: number;
      /** Validated nested Markdown container depth budget. */
      maxMarkdownDepth: number;
      /** Validated raw container body budget, in UTF-16 code units. */
      maxRawBodyChars: number;
      /** Effective source phase; omitted keeps final-compilation semantics. */
      sourcePhase?: LocalSourcePhase;
      /** Effective HTML policy; every flag is false by default. */
      html: LocalHtmlPolicy;
      /** True when at least one capability flag is enabled. */
      /** Render ordinary Markdown soft line breaks as `break` nodes. */
      markdownBreaks: boolean;
      embedding: NonNullable<ReturnType<typeof readEmbedding>>;
      /**
       * Effective structural mode. Defaults to `true`; `false` enables the
       * parser's isolated recovery strategy.
       */
      strict: boolean;
      documentExpressions?: AnyLocalDocumentExpressionContract;
      /** Validated host component schemas; empty when the option is absent. */
      hostComponents: readonly LocalHostComponentSchema[];
      /** Host tag name lookup; names are already lowercase kebab-case. */
      hostByName: ReadonlyMap<string, LocalHostComponentSchema>;
      /** Validated instance configuration, when one was supplied. */
      config?: LocalConfig;
      /**
       * SDK manifests by tag name, retained for typed prop defaults, ranges
       * and binding constraints that the host schema cannot express.
       */
      sdkByName: ReadonlyMap<string, LocalComponentDefinition>;
      /** Full validated snapshot: assembled defaults followed by external manifests. */
      registry: readonly LocalComponentDefinition[];
      /** Unified definition lookup (defaults + external manifests). */
      componentByName: ReadonlyMap<string, LocalComponentDefinition>;
      /** Unified schema lookup (defaults + external + kernel grammar declarations). */
      schemaByName: ReadonlyMap<string, NormalizedComponent>;
      /** Names contributed by the assembled defaults. */
      defaultComponentNames: ReadonlySet<string>;
      /** Known official leaf syntax that remains literal in a custom config. */
      unmountedLeafNames: ReadonlySet<string>;
      /** Names contributed by external manifests. */
      externalComponentNames: ReadonlySet<string>;
      /** Legacy `hostComponents` input adapter names. */
      legacyHostNames: ReadonlySet<string>;
      /**
       * Semantic component-configuration key. Matches
       * `localComponentConfigKey` for the same presets and external manifests;
       * themes never contribute.
       */
      componentConfigKey: string;
      /** Preset actually honored by this compilation, when one is assembled. */
      preset?: { readonly id: string; readonly version: string };
      /** Optional parser abilities installed by this assembly. */
      capabilities: LocalParserCapabilities;
    }
  | { ok: false; message: string; key: string; detail?: string };

/**
 * Assembly services injected by the caller.
 *
 * The validation rules are shared; only the assembled built-in defaults, the
 * preset identity, the configuration reader (full or semantic) and the config
 * key source differ between the compatibility entry and single compilation.
 */
export interface LocalOptionSources {
  /** Built-in definitions for this assembly; empty for the minimal compiler. */
  readonly defaults: readonly LocalComponentDefinition[];
  /** Preset honored by this assembly, if any. */
  readonly preset?: { readonly id: string; readonly version: string };
  /** Key for a configuration-free assembly. */
  readonly defaultConfigKey: string;
  /** Read and validate instance configuration. */
  readonly readConfig: (value: unknown, defaults: readonly LocalComponentDefinition[]) => LocalConfig;
  /** Semantic key of a validated configuration. */
  readonly configKey: (config: LocalConfig) => string;
  /** Optional parser abilities; omitted means core Markdown only. */
  readonly capabilities?: LocalParserCapabilities;
}

/** Preset identity used by the standard assembly, kept as protocol data. */
const STANDARD_PRESET = DEFAULT_COMPILER_PRESET;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const HOST_COMPONENTS_KEY = 'local.options.invalid.host-components';
const HOST_BODY_KEY = 'local.options.invalid.host-body';
const HOST_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const HOST_PROP_KINDS: ReadonlySet<string> = new Set(['string', 'number', 'boolean', 'enum']);
const HOST_FORMS: ReadonlySet<string> = new Set(['leaf', 'inline', 'container']);
const HOST_BINDING_KINDS: ReadonlySet<string> = new Set(['string', 'number', 'boolean']);
/** Attributes a host binding owns implicitly; host props may not redeclare them. */
const HOST_BINDING_ATTRIBUTES = new Set(['bind', 'initial', 'disabled']);

/** Limit keys accepted under `options.limits`; anything else is a typo. */
const LIMIT_KEYS: ReadonlySet<string> = new Set([
  'maxSyntaxNodes', 'maxParseWork', 'maxMarkdownDepth', 'maxRawBodyChars',
]);

type LimitRead =
  | { ok: true; value: number }
  | { ok: false; message: string; key: string };

/**
 * Read one positive-safe-integer limit. An explicit `undefined` means the
 * default, matching every other optional compile option. `maximum` bounds
 * limits that have a documented hard cap.
 */
function readLimit(
  limits: Record<string, unknown>,
  name: string,
  fallback: number,
  maximum?: number,
): LimitRead {
  if (!Object.hasOwn(limits, name)) return { ok: true, value: fallback };
  const value = limits[name];
  if (value === undefined) return { ok: true, value: fallback };
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1
    || (maximum !== undefined && value > maximum)) {
    const suffix = name === 'maxSyntaxNodes'
      ? 'max-syntax-nodes'
      : name === 'maxParseWork'
        ? 'max-parse-work'
        : name === 'maxRawBodyChars'
          ? 'max-raw-body-chars'
          : 'max-markdown-depth';
    const message = name === 'maxRawBodyChars'
      ? `Compile option limits.maxRawBodyChars must be a positive safe integer no greater than ${maximum}.`
      : `Compile option limits.${name} must be a positive safe integer.`;
    return {
      ok: false,
      message,
      key: `local.options.invalid.${suffix}`,
    };
  }
  return { ok: true, value };
}

type HostComponentCheck =
  | {
      ok: true;
      hostComponents: readonly LocalHostComponentSchema[];
      hostByName: ReadonlyMap<string, LocalHostComponentSchema>;
    }
  | { ok: false; message: string; key: string; detail: string };

function invalidHost(
  detail: string,
  key: string = HOST_COMPONENTS_KEY,
): { ok: false; message: string; key: string; detail: string } {
  return {
    ok: false,
    message: `Compile option hostComponents is invalid: ${detail}`,
    key,
    detail,
  };
}

/** Validate and rebuild one optional host binding declaration. */
function readHostBinding(
  raw: unknown,
  lead: string,
): { ok: true; binding: LocalHostBindingSchema | undefined } | { ok: false; message: string; key: string; detail: string } {
  if (raw === undefined) return { ok: true, binding: undefined };
  if (!isRecord(raw)) return invalidHost(`${lead} "binding" must be an object.`);
  for (const key of Object.keys(raw)) {
    if (!['kind', 'initialRule', 'min', 'max', 'step', 'options', 'exclusive'].includes(key)) {
      return invalidHost(`${lead} "binding" has unknown field "${key}".`);
    }
  }
  const kind = raw.kind;
  if (typeof kind !== 'string' || !HOST_BINDING_KINDS.has(kind)) {
    const shown = typeof kind === 'string' ? `"${kind}"` : String(kind);
    return invalidHost(`${lead} "binding.kind" has unsupported kind ${shown}.`);
  }
  const binding: {
    kind: 'string' | 'number' | 'boolean';
    initialRule?: 'empty' | 'false' | 'nearest-zero' | 'min' | 'first-option';
    min?: number;
    max?: number;
    step?: number;
    options?: readonly string[];
    exclusive?: boolean;
  } = { kind: kind as 'string' | 'number' | 'boolean' };
  if (Object.hasOwn(raw, 'exclusive') && raw.exclusive !== undefined) {
    if (typeof raw.exclusive !== 'boolean') return invalidHost(`${lead} "binding.exclusive" must be a boolean.`);
    binding.exclusive = raw.exclusive;
  }
  if (Object.hasOwn(raw, 'initialRule') && raw.initialRule !== undefined) {
    const rule = raw.initialRule;
    if (typeof rule !== 'string' || !['empty', 'false', 'nearest-zero', 'min', 'first-option'].includes(rule)) {
      return invalidHost(`${lead} "binding.initialRule" is not supported.`);
    }
    binding.initialRule = rule as NonNullable<LocalHostBindingSchema['initialRule']>;
  }
  const numeric = ['min', 'max', 'step'] as const;
  for (const field of numeric) {
    if (!Object.hasOwn(raw, field) || raw[field] === undefined) continue;
    if (binding.kind !== 'number') {
      return invalidHost(`${lead} "binding.${field}" is only valid for number bindings.`);
    }
    const value = raw[field];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return invalidHost(`${lead} "binding.${field}" must be a finite number.`);
    }
    binding[field] = value;
  }
  if (binding.kind === 'number') {
    if (binding.step !== undefined && !(binding.step > 0)) {
      return invalidHost(`${lead} "binding.step" must be greater than 0.`);
    }
    if (binding.min !== undefined && binding.max !== undefined && binding.min > binding.max) {
      return invalidHost(`${lead} "binding.min" cannot exceed "binding.max".`);
    }
    if (binding.initialRule !== undefined && !['min', 'nearest-zero'].includes(binding.initialRule)) {
      return invalidHost(`${lead} "binding.initialRule" must be "min" or "nearest-zero" for number bindings.`);
    }
    binding.initialRule ??= 'nearest-zero';
  }
  const hasOptions = Object.hasOwn(raw, 'options') && raw.options !== undefined;
  if (hasOptions) {
    if (binding.kind !== 'string') {
      return invalidHost(`${lead} "binding.options" is only valid for string bindings.`);
    }
    const values = raw.options;
    if (!Array.isArray(values) || values.length === 0) {
      return invalidHost(`${lead} "binding.options" must be a non-empty string array.`);
    }
    if (values.length > MAX_LOCAL_HOST_ENUM_VALUES) {
      return invalidHost(`${lead} "binding.options" accepts at most ${MAX_LOCAL_HOST_ENUM_VALUES} values.`);
    }
    const seen = new Set<string>();
    const options: string[] = [];
    for (const item of values) {
      if (typeof item !== 'string' || item === '') {
        return invalidHost(`${lead} "binding.options" must be a non-empty string array.`);
      }
      if (item.length > MAX_LOCAL_HOST_NAME_LENGTH) {
        return invalidHost(`${lead} "binding.options" value exceeds the ${MAX_LOCAL_HOST_NAME_LENGTH}-character limit.`);
      }
      if (seen.has(item)) {
        return invalidHost(`${lead} "binding.options" value "${item}" is declared more than once.`);
      }
      seen.add(item);
      options.push(item);
    }
    binding.options = options;
    binding.initialRule ??= 'first-option';
  }
  if (binding.kind === 'string') {
    const rule = hasOptions ? 'first-option' : 'empty';
    if (binding.initialRule !== undefined && binding.initialRule !== rule) {
      return invalidHost(`${lead} "binding.initialRule" must be "${rule}" for ${hasOptions ? 'choice' : 'string'} bindings.`);
    }
    binding.initialRule ??= rule;
  }
  if (binding.kind === 'boolean') {
    if (binding.initialRule !== undefined && binding.initialRule !== 'false') {
      return invalidHost(`${lead} "binding.initialRule" must be "false" for boolean bindings.`);
    }
    binding.initialRule ??= 'false';
  }
  return { ok: true, binding };
}

/**
 * Validate and normalize host component schemas. Each accepted component is
 * rebuilt from known fields so the result stays plain, cloneable data and the
 * caller's objects are never mutated.
 *
 * Reserved names depend on the assembled defaults: the minimal compiler has no
 * preset tags to protect, while the standard assembly protects its own.
 */
function readLocalHostComponents(
  value: unknown,
  defaults: readonly LocalComponentDefinition[],
): HostComponentCheck {
  const hostComponents: LocalHostComponentSchema[] = [];
  const hostByName = new Map<string, LocalHostComponentSchema>();
  if (value === undefined) return { ok: true, hostComponents, hostByName };
  if (!Array.isArray(value)) return invalidHost('must be an array.');
  if (value.length > MAX_LOCAL_HOST_COMPONENTS) {
    return invalidHost(`accepts at most ${MAX_LOCAL_HOST_COMPONENTS} components.`);
  }
  // Host names share the tag namespace with built-in components, P0 HTML tags
  // and the theme declaration.
  const reserved = new Set<string>();
  for (const definition of defaults) reserved.add(definition.name.toLowerCase());
  for (const declaration of LOCAL_KERNEL_DECLARATIONS) reserved.add(declaration.name.toLowerCase());
  for (const name of LOCAL_HTML_NAMES) reserved.add(name.toLowerCase());
  reserved.add('theme');
  for (let index = 0; index < value.length; index += 1) {
    const entry: unknown = value[index];
    const lead = `hostComponents[${index}]`;
    if (!isRecord(entry)) return invalidHost(`${lead} must be an object.`);
    const name = entry.name;
    if (typeof name !== 'string') return invalidHost(`${lead} "name" must be a string.`);
    if (name.length > MAX_LOCAL_HOST_NAME_LENGTH) {
      return invalidHost(`${lead} "name" exceeds the ${MAX_LOCAL_HOST_NAME_LENGTH}-character limit.`);
    }
    if (!HOST_NAME.test(name)) return invalidHost(`${lead} "name" ${name} must use lowercase kebab-case.`);
    if (reserved.has(name.toLowerCase())) {
      return invalidHost(`${lead} "name" ${name} conflicts with a built-in component, HTML tag or theme.`);
    }
    if (hostByName.has(name.toLowerCase())) {
      return invalidHost(`${lead} "name" ${name} is declared more than once.`);
    }
    if (typeof entry.form !== 'string' || !HOST_FORMS.has(entry.form)) {
      return invalidHost(`${lead} "form" must be "leaf", "inline" or "container".`);
    }
    const form = entry.form as LocalHostComponentForm;
    let body: 'markdown' | 'raw' | undefined;
    if (Object.hasOwn(entry, 'body') && entry.body !== undefined) {
      if (entry.body !== 'markdown' && entry.body !== 'raw') {
        return invalidHost(`${lead} "body" must be "markdown" or "raw".`, HOST_BODY_KEY);
      }
      if (form !== 'container') {
        return invalidHost(`${lead} "body" is only valid for a container component.`, HOST_BODY_KEY);
      }
      body = entry.body;
    }
    const bindingCheck = readHostBinding(entry.binding, lead);
    if (!bindingCheck.ok) return bindingCheck;
    const hostBinding = bindingCheck.binding;
    const rawProps = entry.props;
    if (!isRecord(rawProps)) return invalidHost(`${lead} "props" must be an object.`);
    const props: Record<string, LocalHostPropSchema> = {};
    for (const propName of Object.keys(rawProps)) {
      if (!HOST_NAME.test(propName)) {
        return invalidHost(`${lead} property "${propName}" must use lowercase kebab-case.`);
      }
      if (hostBinding && HOST_BINDING_ATTRIBUTES.has(propName)) {
        return invalidHost(`${lead} property "${propName}" is reserved by the host binding.`);
      }
      const raw: unknown = rawProps[propName];
      if (!isRecord(raw)) return invalidHost(`${lead} property "${propName}" must be an object.`);
      const kind = raw.kind;
      if (typeof kind !== 'string' || !HOST_PROP_KINDS.has(kind)) {
        const shown = typeof kind === 'string' ? `"${kind}"` : String(kind);
        return invalidHost(`property "${propName}" has unsupported kind ${shown}.`);
      }
      const prop: {
        kind: LocalHostPropKind;
        required?: boolean;
        static?: boolean;
        enum?: readonly string[];
        pattern?: string;
      } = { kind: kind as LocalHostPropKind };
      for (const flag of ['required', 'static'] as const) {
        // An explicit `undefined` is the same as omitting the optional field.
        if (!Object.hasOwn(raw, flag) || raw[flag] === undefined) continue;
        if (typeof raw[flag] !== 'boolean') {
          return invalidHost(`${lead} property "${propName}" "${flag}" must be a boolean.`);
        }
        prop[flag] = raw[flag];
      }
      const hasEnum = Object.hasOwn(raw, 'enum') && raw.enum !== undefined;
      if (kind !== 'enum') {
        if (hasEnum) {
          return invalidHost(`${lead} property "${propName}" has "enum" but kind is "${kind}".`);
        }
      } else {
        const values = raw.enum;
        if (!Array.isArray(values) || values.length === 0) {
          return invalidHost(`${lead} property "${propName}" "enum" must be a non-empty string array.`);
        }
        if (values.length > MAX_LOCAL_HOST_ENUM_VALUES) {
          return invalidHost(
            `${lead} property "${propName}" "enum" accepts at most ${MAX_LOCAL_HOST_ENUM_VALUES} values.`,
          );
        }
        const seen = new Set<string>();
        for (const item of values) {
          if (typeof item !== 'string') {
            return invalidHost(`${lead} property "${propName}" "enum" must be a non-empty string array.`);
          }
          if (item.length > MAX_LOCAL_HOST_NAME_LENGTH) {
            return invalidHost(
              `${lead} property "${propName}" enum value exceeds the ${MAX_LOCAL_HOST_NAME_LENGTH}-character limit.`,
            );
          }
          if (seen.has(item)) {
            return invalidHost(`${lead} property "${propName}" enum value "${item}" is declared more than once.`);
          }
          seen.add(item);
        }
        prop.enum = [...values] as string[];
      }
      const hasPattern = Object.hasOwn(raw, 'pattern') && raw.pattern !== undefined;
      if (kind !== 'string') {
        if (hasPattern) {
          return invalidHost(`${lead} property "${propName}" has "pattern" but kind is "${kind}".`);
        }
      } else if (hasPattern) {
        const pattern = raw.pattern;
        if (typeof pattern !== 'string') {
          return invalidHost(`${lead} property "${propName}" "pattern" must be a string.`);
        }
        if (pattern.length > MAX_LOCAL_HOST_PATTERN_LENGTH) {
          return invalidHost(
            `${lead} property "${propName}" "pattern" exceeds the ${MAX_LOCAL_HOST_PATTERN_LENGTH}-character limit.`,
          );
        }
        try {
          new RegExp(pattern);
        } catch {
          return invalidHost(`${lead} property "${propName}" "pattern" is not a valid regular expression.`);
        }
        if (!isSafeLocalPattern(pattern)) {
          return invalidHost(
            `${lead} property "${propName}" "pattern" uses unsupported regex syntax; nested quantifiers, quantified alternation, backreferences and lookarounds are rejected.`,
          );
        }
        prop.pattern = pattern;
      }
      props[propName] = prop;
    }
    const component: LocalHostComponentSchema = {
      name,
      form,
      props,
      ...(hostBinding ? { binding: hostBinding } : {}),
      ...(body ? { body } : {}),
    };
    hostComponents.push(component);
    hostByName.set(name, component);
  }
  return { ok: true, hostComponents, hostByName };
}

/** Escape one literal for embedding in a linear-time-safe alternation. */
function escapeSdkEnumValue(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Lower one SDK prop to the internal host schema shape. */
function lowerSdkProp(prop: LocalComponentProp): LocalHostPropSchema {
  const isStatic = prop.static === true || prop.dynamic === false;
  if (prop.kind === 'enum' && prop.allowPositiveNumber) {
    // The legacy string projection cannot express the union. The kernel
    // schema still validates both branches of the enum.
    return {
      kind: 'string',
      ...(prop.required === true && prop.default === undefined ? { required: true } : {}),
      ...(isStatic ? { static: true } : {}),
    };
  }
  if (prop.kind === 'enum') {
    // Representing the enum as a string pattern keeps typed interpolation
    // available; the runtime still checks the declared value set.
    const pattern = `^(?:${(prop.enum ?? []).map(escapeSdkEnumValue).join('|')})$`;
    if (pattern.length <= MAX_LOCAL_SDK_PATTERN_LENGTH) {
      return {
        kind: 'string',
        ...(prop.required === true ? { required: true } : {}),
        ...(isStatic ? { static: true } : {}),
        pattern,
      };
    }
  }
  const lowered: {
    kind: LocalHostPropKind;
    required?: boolean;
    static?: boolean;
    enum?: readonly string[];
    pattern?: string;
  } = { kind: prop.kind };
  if (prop.required === true && prop.default === undefined) lowered.required = true;
  // `dynamic: false` means the same as `static` for interpolation purposes.
  if (isStatic) lowered.static = true;
  if (prop.enum) lowered.enum = [...prop.enum];
  if (prop.pattern !== undefined) lowered.pattern = prop.pattern;
  return lowered;
}

interface LoweredConfigComponents {
  hostComponents: readonly LocalHostComponentSchema[];
  hostByName: ReadonlyMap<string, LocalHostComponentSchema>;
  sdkByName: ReadonlyMap<string, LocalComponentDefinition>;
}

/** Internal structure a host schema's `body` declaration lowers to. */
function hostKernelStructure(schema: LocalHostComponentSchema): KernelStructure | undefined {
  if (schema.form !== 'container' || schema.body !== 'raw') return undefined;
  return { rule: 'raw-body', label: 'none' };
}

/**
 * Adapt external SDK manifests to the phase-one parser/compiler host view.
 * The unified registry is authoritative; this view only keeps legacy call
 * sites (authoring, old host diagnostics) working.
 */
function lowerConfigComponents(config: LocalConfig): LoweredConfigComponents {
  const hostComponents: LocalHostComponentSchema[] = [];
  const hostByName = new Map<string, LocalHostComponentSchema>();
  const sdkByName = new Map<string, LocalComponentDefinition>();
  for (const definition of config.components) {
    const props: Record<string, LocalHostPropSchema> = {};
    for (const name of Object.keys(definition.props)) props[name] = lowerSdkProp(definition.props[name]);
    const binding = localComponentHostBinding(definition);
    const schema: LocalHostComponentSchema = {
      name: definition.name,
      form: definition.form,
      props,
      ...(binding ? { binding } : {}),
      ...(definition.form === 'container' && definition.structure?.rule === 'raw-body'
        ? { body: 'raw' as const }
        : {}),
    };
    hostComponents.push(schema);
    hostByName.set(definition.name, schema);
    sdkByName.set(definition.name, definition);
  }
  return { hostComponents, hostByName, sdkByName };
}

/** Build the unified definition/schema lookups from a resolved registry. */
function unifiedRegistry(
  registry: readonly LocalComponentDefinition[],
  schemas: ReadonlyMap<string, NormalizedComponent>,
): {
  componentByName: ReadonlyMap<string, LocalComponentDefinition>;
  schemaByName: ReadonlyMap<string, NormalizedComponent>;
} {
  const componentByName = new Map<string, LocalComponentDefinition>();
  for (const definition of registry) componentByName.set(definition.name, definition);
  const schemaByName = new Map<string, NormalizedComponent>();
  for (const schema of schemas.values()) schemaByName.set(schema.name, schema);
  for (const schema of LOCAL_KERNEL_DECLARATIONS) {
    if (!schemaByName.has(schema.name)) schemaByName.set(schema.name, normalizeComponent(schema));
  }
  return { componentByName, schemaByName };
}

function baseModels(registry: readonly LocalComponentDefinition[]): Map<string, NormalizedComponent> {
  const map = new Map<string, NormalizedComponent>();
  for (const definition of registry) map.set(definition.name, normalizedComponentFromDefinition(definition));
  return map;
}

/**
 * Shared option validation used by both the compatibility entry and single
 * compilation. Only the assembled defaults, preset identity and configuration
 * reader differ between callers.
 */
export function readOptionCheck(
  options: LocalCompileOptions | undefined,
  sources: LocalOptionSources,
): LocalOptionCheck {
  const defaults = sources.defaults;
  const defaultNames = new Set(defaults.map((definition) => definition.name));
  if (options !== undefined && !isRecord(options)) {
    return { ok: false, message: 'Compile options must be an object.', key: 'local.options.invalid.object' };
  }
  const record = (options ?? {}) as unknown as Record<string, unknown>;
  const embedding = readEmbedding(Object.hasOwn(record, 'embedding') ? record.embedding : undefined);
  if (!embedding) return { ok: false, key: 'local.options.invalid.embedding', message: 'Invalid embedding compile options.' };

  const html = { ...DEFAULT_CAPABILITY_POLICY };
  for (const flag of LOCAL_HTML_FLAGS) {
    if (!Object.hasOwn(record, flag)) continue;
    const value = record[flag];
    // An explicit `undefined` is the same as omitting the optional flag.
    if (value === undefined) continue;
    if (typeof value !== 'boolean') {
      return {
        ok: false,
        message: `Compile option ${flag} must be a boolean.`,
        key: 'local.options.invalid.html-flag',
      };
    }
    html[flag] = value;
  }

  let markdownBreaks = false;
  if (Object.hasOwn(record, 'markdownBreaks')) {
    const value = record.markdownBreaks;
    // An explicit `undefined` is the same as omitting the optional flag.
    if (value !== undefined) {
      if (typeof value !== 'boolean') {
        return {
          ok: false,
          message: 'Compile option markdownBreaks must be a boolean.',
          key: 'local.options.invalid.markdown-breaks',
        };
      }
      markdownBreaks = value;
    }
  }

  let strict = true;
  if (Object.hasOwn(record, 'strict')) {
    const value = record.strict;
    // An explicit `undefined` is the same as omitting the optional flag.
    if (value !== undefined) {
      if (typeof value !== 'boolean') {
        return {
          ok: false,
          message: 'Compile option strict must be a boolean.',
          key: 'local.options.invalid.strict',
        };
      }
      strict = value;
    }
  }

  // The phase selects preview semantics; it never joins the compile identity
  // or changes strict recovery. Unknown values are rejected like other flags.
  let sourcePhase: LocalSourcePhase | undefined;
  if (Object.hasOwn(record, 'sourcePhase')) {
    const value = record.sourcePhase;
    if (value !== undefined && value !== 'streaming' && value !== 'final') {
      return {
        ok: false,
        message: 'Compile option sourcePhase must be "streaming" or "final".',
        key: 'local.options.invalid.source-phase',
      };
    }
    if (value === 'streaming' || value === 'final') sourcePhase = value;
  }

  let documentExpressions: AnyLocalDocumentExpressionContract | undefined;
  if (declaresExpressions(record)) {
    try {
      documentExpressions = readDocumentExpressionOption(record);
      if (documentExpressions && (!strict || sourcePhase === 'streaming' || embedding !== readEmbedding(undefined))) {
        throw new TypeError('Expected a strict, final document without a custom embedding profile.');
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Invalid contract';
      return { ok: false, key: 'local.options.invalid.document-expressions', message: 'Invalid document expressions: ' + detail, detail };
    }
  }
  const limits = record.limits;
  let maxSyntaxNodes = DEFAULT_MAX_LOCAL_SYNTAX_NODES;
  let maxParseWork = DEFAULT_MAX_LOCAL_PARSE_WORK;
  let maxMarkdownDepth = DEFAULT_MAX_LOCAL_MARKDOWN_DEPTH;
  let maxRawBodyChars = DEFAULT_MAX_LOCAL_RAW_BODY_CHARS;
  if (limits !== undefined) {
    if (!isRecord(limits)) {
      return { ok: false, message: 'Compile option limits must be an object.', key: 'local.options.invalid.limits' };
    }
    // Unknown limit keys are rejected instead of silently ignored: a typo must
    // never look like a raised budget.
    for (const key of Object.keys(limits)) {
      if (LIMIT_KEYS.has(key)) continue;
      if (limits[key] === undefined) continue;
      return {
        ok: false,
        message: `Compile option limits.${key} is not supported.`,
        key: 'local.options.invalid.limits-unknown',
        detail: key,
      };
    }
    const syntaxNodes = readLimit(limits, 'maxSyntaxNodes', maxSyntaxNodes);
    if (!syntaxNodes.ok) return syntaxNodes;
    maxSyntaxNodes = syntaxNodes.value;
    const parseWork = readLimit(limits, 'maxParseWork', maxParseWork);
    if (!parseWork.ok) return parseWork;
    maxParseWork = parseWork.value;
    const markdownDepth = readLimit(limits, 'maxMarkdownDepth', maxMarkdownDepth);
    if (!markdownDepth.ok) return markdownDepth;
    maxMarkdownDepth = markdownDepth.value;
    const rawBodyChars = readLimit(
      limits, 'maxRawBodyChars', maxRawBodyChars, MAX_LOCAL_RAW_BODY_CHARS,
    );
    if (!rawBodyChars.ok) return rawBodyChars;
    maxRawBodyChars = rawBodyChars.value;
  }

  const hasConfig = Object.hasOwn(record, 'config') && record.config !== undefined;
  const hasHostComponents = Object.hasOwn(record, 'hostComponents') && record.hostComponents !== undefined;
  if (hasConfig && hasHostComponents) {
    return {
      ok: false,
      message: 'Compile option config cannot be combined with hostComponents.',
      key: 'local.options.invalid.config-conflict',
    };
  }

  let config: LocalConfig | undefined;
  let hostComponents: readonly LocalHostComponentSchema[];
  let hostByName: ReadonlyMap<string, LocalHostComponentSchema>;
  let sdkByName: ReadonlyMap<string, LocalComponentDefinition>;
  let registry: readonly LocalComponentDefinition[];
  let schemaByName: ReadonlyMap<string, NormalizedComponent>;
  let componentByName: ReadonlyMap<string, LocalComponentDefinition>;
  let externalComponentNames: ReadonlySet<string>;
  let legacyHostNames: ReadonlySet<string>;
  if (hasConfig) {
    try {
      config = sources.readConfig(record.config, defaults);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        message: `Compile option config is invalid: ${detail}`,
        key: 'local.options.invalid.config',
        detail,
      };
    }
    const lowered = lowerConfigComponents(config);
    hostComponents = lowered.hostComponents;
    hostByName = lowered.hostByName;
    sdkByName = lowered.sdkByName;
    registry = config.registry;
    const unified = unifiedRegistry(registry, baseModels(registry));
    schemaByName = unified.schemaByName;
    componentByName = unified.componentByName;
    externalComponentNames = new Set(config.components.map((definition) => definition.name));
    legacyHostNames = new Set();
  } else if (hasHostComponents) {
    const hosts = readLocalHostComponents(record.hostComponents, defaults);
    if (!hosts.ok) return hosts;
    hostComponents = hosts.hostComponents;
    hostByName = hosts.hostByName;
    sdkByName = new Map();
    registry = defaults;
    const schemas = baseModels(defaults);
    for (const [name, schema] of hosts.hostByName) {
      const structure = hostKernelStructure(schema);
      schemas.set(name, normalizeComponent(
        { ...(schema as unknown as LocalComponentSchema), legacyHost: true },
        structure ? { structure } : undefined,
      ));
    }
    const unified = unifiedRegistry(defaults, schemas);
    schemaByName = unified.schemaByName;
    componentByName = unified.componentByName;
    externalComponentNames = new Set(hosts.hostByName.keys());
    legacyHostNames = new Set(hosts.hostByName.keys());
  } else {
    hostComponents = [];
    hostByName = new Map();
    sdkByName = new Map();
    registry = defaults;
    const unified = unifiedRegistry(defaults, baseModels(defaults));
    schemaByName = unified.schemaByName;
    componentByName = unified.componentByName;
    externalComponentNames = new Set();
    legacyHostNames = new Set();
  }

  return {
    ok: true,
    maxSyntaxNodes,
    maxParseWork,
    maxMarkdownDepth,
    maxRawBodyChars,
    ...(sourcePhase ? { sourcePhase } : {}),
    html,
    markdownBreaks,
    embedding,
    strict,
    ...(documentExpressions ? { documentExpressions } : {}),
    hostComponents,
    hostByName,
    ...(config ? { config } : {}),
    sdkByName,
    registry,
    componentByName,
    schemaByName,
    defaultComponentNames: defaultNames,
    // A minimal preset leaves official leaf tags unmounted. Both assemblies
    // share the lightweight list so the same config keeps the same literal
    // fallback; only an explicitly selected minimal preset asks for it.
    unmountedLeafNames: config?.presets.some((preset) => preset.id === MINIMAL_PRESET_ID)
      ? unmountedOfficialLeafTags((name) => schemaByName.has(name))
      : new Set<string>(),
    externalComponentNames,
    legacyHostNames,
    componentConfigKey: config ? sources.configKey(config) : sources.defaultConfigKey,
    capabilities: sources.capabilities ?? NO_PARSER_CAPABILITIES,
    ...(sources.preset ? { preset: sources.preset } : {}),
  };
}

/**
 * Read semantic compile options for one compilation.
 *
 * Without `defaults` the returned registry is empty: the minimal compiler
 * installs no components and only kernel grammar declarations. A standard
 * factory passes the assembled default manifests explicitly.
 */
export function readCompilerOptions(
  options?: LocalCompileOptions,
  defaults: readonly LocalComponentDefinition[] = [],
  capabilities?: LocalParserCapabilities,
): LocalOptionCheck {
  const preset = defaults.length > 0 ? STANDARD_PRESET : undefined;
  return readOptionCheck(options, {
    defaults,
    ...(preset ? { preset: preset } : {}),
    defaultConfigKey: compilerDefaultConfigKey(defaults),
    readConfig: readCompilerConfig,
    configKey: (config) => config.key,
    ...(capabilities ? { capabilities } : {}),
  });
}

/**
 * Semantic component-configuration key of a validated check. Equal to the
 * legacy `localComponentConfigKey` for the same presets and external manifests;
 * themes and display-only configuration never change it.
 */
export function compilerComponentConfigKey(check: Extract<LocalOptionCheck, { ok: true }>): string {
  return check.componentConfigKey;
}
