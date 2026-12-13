import { sha256Utf16 } from '../contracts/sha256-utf16';
import type { LocalValueKind } from '../contracts/runtime-types';
import {
  BUILTIN_SET, RESERVED_NAMES, VALID_KINDS, type LocalExpressionFunction,
} from '../contracts/expression-vocabulary';
import { isLocalVersion, localVersionSatisfies, LOCAL_SDK_VERSION } from './version';

export type { LocalExpressionFunction };
export const LOCAL_EXPRESSION_EXTENSIONS_PROTOCOL = 'reactive-md-expression-extensions/v1' as const;

export interface LocalExpressionExtensionOffer {
  readonly target: 'expression';
  readonly protocols: readonly string[];
  readonly sdkRange: string;
  readonly functions: readonly LocalExpressionFunction[];
}

export interface LocalExpressionExtensionContract {
  readonly target: 'expression';
  readonly protocol: typeof LOCAL_EXPRESSION_EXTENSIONS_PROTOCOL;
  readonly sdkVersion: string;
  readonly functions: readonly LocalExpressionFunction[];
  /** A semantic fingerprint, not a signature or execution permission. */
  readonly key: string;
}

function invalid(reason: string): never {
  throw new TypeError('Expression extensions: ' + reason);
}

// Validate own data descriptors before reading any field. In particular,
// rejecting an executable or accessor must not run it, even through toJSON.
function ownData(input: object, key: string): unknown {
  const field = Object.getOwnPropertyDescriptor(input, key);
  if (!field?.enumerable || !('value' in field)) invalid('expected enumerable data: ' + key);
  return field.value;
}

export function readExpressionFields(input: unknown, keys: readonly string[], optional = false): Record<string, unknown> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) invalid('expected a record');
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== null && prototype !== Object.prototype) invalid('unexpected record prototype');
  const fields = Reflect.ownKeys(input);
  if (!optional && keys.length !== fields.length) invalid('missing or unexpected field');
  const result: Record<string, unknown> = Object.create(null);
  for (const key of fields) {
    if (typeof key !== 'string' || !keys.includes(key)) invalid('unexpected field');
    result[key] = ownData(input, key);
  }
  return result;
}

function list(input: unknown, max: number): unknown[] {
  if (!Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype || input.length > max
    || Reflect.ownKeys(input).length !== input.length + 1) invalid('invalid list or list budget exceeded');
  return Array.from({ length: input.length }, (_, i) => ownData(input, String(i)));
}

function nameOf(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(value)
    || RESERVED_NAMES.has(value) || BUILTIN_SET.has(value) || value === 'item' || value === 'index'
    || Object.hasOwn(Object.prototype, value)) invalid('invalid or reserved name');
  return value;
}

function kindOf(value: unknown): LocalValueKind {
  if (typeof value !== 'string' || !VALID_KINDS.has(value)) invalid('unsupported value kind');
  return value as LocalValueKind;
}

function byName<T extends { readonly name: string }>(items: T[]): readonly T[] {
  items.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  for (let i = 1; i < items.length; i++) {
    if (items[i - 1].name === items[i].name) invalid('duplicate name: ' + items[i].name);
  }
  return Object.freeze(items);
}

// Internal validators shared by the separately negotiated document target.
export { list as readExpressionList, nameOf as readExpressionName, byName as sortedExpressionNames };

function readFunction(input: unknown): LocalExpressionFunction {
  const fn = readExpressionFields(input, ['name', 'version', 'parameters', 'result', 'dependencies']);
  if (typeof fn.version !== 'string' || fn.version.length > 64 || !isLocalVersion(fn.version)) invalid('bad function version');
  const dependencies = byName(list(fn.dependencies, 16).map(dep => {
    const item = readExpressionFields(dep, ['name', 'kind']);
    return Object.freeze({ name: nameOf(item.name), kind: kindOf(item.kind) });
  }));
  return Object.freeze({
    name: nameOf(fn.name), version: fn.version, parameters: Object.freeze(list(fn.parameters, 16).map(kindOf)),
    result: kindOf(fn.result), dependencies,
  });
}

function canonical(functions: unknown): LocalExpressionExtensionContract {
  const normalized = {
    target: 'expression',
    protocol: LOCAL_EXPRESSION_EXTENSIONS_PROTOCOL,
    sdkVersion: LOCAL_SDK_VERSION,
    functions: byName(list(functions, 64).map(readFunction)),
  } as const;
  const text = JSON.stringify(normalized);
  // The grammar above admits ASCII only.
  if (text.length > 64 * 1024) invalid('contract exceeds 64 KiB');
  return Object.freeze({ ...normalized, key: sha256Utf16(text) });
}

/** Select a supported protocol and SDK version, without installing code. */
export function negotiateLocalExpressionExtensions(offer: LocalExpressionExtensionOffer): LocalExpressionExtensionContract {
  const fields = readExpressionFields(offer, ['target', 'protocols', 'sdkRange', 'functions']);
  if (fields.target !== 'expression') invalid('only standalone expressions are supported');
  const protocols = list(fields.protocols, 8);
  if (protocols.some(p => typeof p !== 'string' || !p.length || p.length > 128)
    || !protocols.includes(LOCAL_EXPRESSION_EXTENSIONS_PROTOCOL)) invalid('no common protocol');
  if (typeof fields.sdkRange !== 'string' || fields.sdkRange.length > 128
    || !localVersionSatisfies(LOCAL_SDK_VERSION, fields.sdkRange)) invalid('incompatible SDK range');
  return canonical(fields.functions);
}

/** Revalidate a structured clone; a matching key is not sufficient. */
export function readLocalExpressionContract(input: unknown): LocalExpressionExtensionContract {
  const fields = readExpressionFields(input, ['target', 'protocol', 'sdkVersion', 'key', 'functions']);
  if (fields.target !== 'expression' || fields.protocol !== LOCAL_EXPRESSION_EXTENSIONS_PROTOCOL
    || fields.sdkVersion !== LOCAL_SDK_VERSION) {
    invalid('incompatible contract');
  }
  const contract = canonical(fields.functions);
  if (contract.key !== fields.key) invalid('contract key mismatch');
  return contract;
}
