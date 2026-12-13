import { sha256Utf16 } from '../contracts/sha256-utf16';
import { isLocalVersion, localVersionSatisfies, LOCAL_SDK_VERSION } from './version';
import { readExpressionFields, readExpressionList, readExpressionName, sortedExpressionNames } from './expression-extensions';

export const LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL = 'reactive-md-document-expressions/v1' as const;

type NumericInput = { readonly name: string; readonly kind: 'number' };

/** The first document protocol deliberately permits only one numeric argument. */
export interface LocalDocumentExpressionFunction {
  readonly name: string;
  readonly version: string;
  readonly parameter: NumericInput;
  readonly dependencies: readonly NumericInput[];
  readonly result: 'number';
  readonly body: string;
}

export interface LocalDocumentExpressionOffer {
  readonly target: 'document';
  readonly protocols: readonly string[];
  readonly sdkRange: string;
  readonly functions: readonly LocalDocumentExpressionFunction[];
}

export interface LocalDocumentExpressionIdentity {
  readonly protocol: typeof LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL;
  readonly key: string;
}

export interface LocalDocumentExpressionContract extends LocalDocumentExpressionIdentity {
  readonly target: 'document';
  readonly sdkVersion: string;
  readonly functions: readonly LocalDocumentExpressionFunction[];
}

function invalid(reason: string): never {
  throw new TypeError('Document expressions: ' + reason);
}

function numeric(input: unknown): NumericInput {
  const fields = readExpressionFields(input, ['name', 'kind']);
  if (fields.kind !== 'number') invalid('expected a numeric input');
  return Object.freeze({ name: readExpressionName(fields.name), kind: 'number' });
}

function readFunction(input: unknown): LocalDocumentExpressionFunction {
  const fn = readExpressionFields(input, ['name', 'version', 'parameter', 'dependencies', 'result', 'body']);
  const name = readExpressionName(fn.name);
  const parameter = numeric(fn.parameter);
  const dependencies = sortedExpressionNames(readExpressionList(fn.dependencies, 8).map(numeric));
  if (dependencies.some(dep => dep.name === parameter.name)) invalid('parameter shadows a dependency');
  if (typeof fn.version !== 'string' || fn.version.length > 64 || !isLocalVersion(fn.version)) invalid('invalid version');
  if (fn.result !== 'number') invalid('expected a numeric result');
  if (typeof fn.body !== 'string' || fn.body.length > 256 || !fn.body.trim()
    || !/^[\t a-zA-Z0-9_()+*/%,.-]+$/.test(fn.body)) invalid('invalid numeric body');
  return Object.freeze({ name, version: fn.version, parameter, dependencies, result: 'number', body: fn.body.trim() });
}

function canonical(input: unknown): LocalDocumentExpressionContract {
  const functions = sortedExpressionNames(readExpressionList(input, 8).map(readFunction));
  if (!functions.length) invalid('no declarations');
  const value = {
    target: 'document', protocol: LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL, sdkVersion: LOCAL_SDK_VERSION, functions,
  } as const;
  return Object.freeze({ ...value, key: sha256Utf16(JSON.stringify(value)) });
}

/**
 * Negotiate and validate the data envelope. The compiler, not the SDK, owns
 * grammar, lexical scope and callable validation, including for unused bodies.
 */
export function negotiateLocalDocumentExpressions(offer: LocalDocumentExpressionOffer): LocalDocumentExpressionContract {
  const fields = readExpressionFields(offer, ['target', 'protocols', 'sdkRange', 'functions']);
  if (fields.target !== 'document') invalid('incompatible target');
  const protocols = readExpressionList(fields.protocols, 8);
  if (protocols.some(p => typeof p !== 'string' || !p.length || p.length > 128)
    || !protocols.includes(LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL)) invalid('no common protocol');
  if (typeof fields.sdkRange !== 'string' || fields.sdkRange.length > 128
    || !localVersionSatisfies(LOCAL_SDK_VERSION, fields.sdkRange)) invalid('incompatible SDK range');
  return canonical(fields.functions);
}

/** Never trust a key supplied by the host or the result of structured cloning. */
export function readDocumentExpressionOption(options: object): LocalDocumentExpressionContract | undefined {
  const entry = Object.getOwnPropertyDescriptor(options, 'documentExpressions');
  if (!entry) return undefined;
  if (!entry.enumerable || !('value' in entry)) invalid('expected a data property');
  if (entry.value === undefined) return undefined;
  const fields = readExpressionFields(entry.value, ['target', 'protocol', 'sdkVersion', 'functions', 'key']);
  if (fields.target !== 'document' || fields.protocol !== LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL
    || fields.sdkVersion !== LOCAL_SDK_VERSION) invalid('incompatible contract');
  const contract = canonical(fields.functions);
  if (contract.key !== fields.key) invalid('contract key mismatch');
  return contract;
}
