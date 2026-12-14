import { sha256Utf16 } from '../contracts/sha256-utf16';
import { isLocalVersion, localVersionSatisfies, LOCAL_SDK_VERSION } from './version';
import { readExpressionFields, readExpressionList, readExpressionName, sortedExpressionNames } from './expression-extensions';

export const LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL = 'reactive-md-document-expressions/v1' as const;
export const LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2 = 'reactive-md-document-expressions/v2' as const;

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

/** Ordered, fixed-arity numeric parameters. The v1 wire shape remains unchanged. */
export interface LocalDocumentExpressionFunctionV2 extends Omit<LocalDocumentExpressionFunction, 'parameter'> {
  readonly parameters: readonly NumericInput[];
}

export interface LocalDocumentExpressionOfferV2 extends Omit<LocalDocumentExpressionOffer, 'functions'> {
  readonly functions: readonly LocalDocumentExpressionFunctionV2[];
}

export interface LocalDocumentExpressionContractV2 extends Omit<LocalDocumentExpressionContract, 'functions' | 'protocol'> {
  readonly protocol: typeof LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2;
  readonly functions: readonly LocalDocumentExpressionFunctionV2[];
}

export type AnyLocalDocumentExpressionContract = LocalDocumentExpressionContract | LocalDocumentExpressionContractV2;
export type LocalDocumentExpressionIdentityV2 = Pick<LocalDocumentExpressionContractV2, 'protocol' | 'key'>;
export type AnyLocalDocumentExpressionIdentity = LocalDocumentExpressionIdentity | LocalDocumentExpressionIdentityV2;

/** Keep the original closed v1 fields readable by 0.11.0 consumers. */
export function declarationOptions(contract?: AnyLocalDocumentExpressionContract) {
  if (!contract) return {};
  return contract.protocol === LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2
    ? { documentExpressionsV2: contract } : { documentExpressions: contract };
}

export function declarationIdentity(contract?: AnyLocalDocumentExpressionContract) {
  if (!contract) return {};
  const { protocol, key } = contract;
  return protocol === LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2
    ? { documentExpressionsV2: { protocol, key } } : { documentExpressions: { protocol, key } };
}

/** Keep identities in the negotiated slot; accepting a matching key in
 * the wrong slot would violate the public read contract after transport. */
export function matchesDeclarationIdentity(
  value: { documentExpressions?: LocalDocumentExpressionIdentity; documentExpressionsV2?: LocalDocumentExpressionIdentityV2 },
  expected?: AnyLocalDocumentExpressionIdentity,
): boolean {
  const v2 = expected?.protocol === LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2;
  if ((v2 ? value.documentExpressions : value.documentExpressionsV2) !== undefined) return false;
  const identity = v2 ? value.documentExpressionsV2 : value.documentExpressions;
  return expected === undefined ? identity === undefined
    : !!expected && identity?.key === expected.key && identity.protocol === expected.protocol;
}

export function declaresExpressions(value: object) {
  return Object.hasOwn(value, 'documentExpressions') || Object.hasOwn(value, 'documentExpressionsV2');
}

function invalid(reason: string): never {
  throw new TypeError('Document expressions: ' + reason);
}

function numeric(input: unknown): NumericInput {
  const fields = readExpressionFields(input, ['name', 'kind']);
  if (fields.kind !== 'number') invalid('expected a numeric input');
  return Object.freeze({ name: readExpressionName(fields.name), kind: 'number' });
}

function readFunction(input: unknown, multi: boolean) {
  const fn = readExpressionFields(input, ['name', 'version', multi ? 'parameters' : 'parameter', 'dependencies', 'result', 'body']);
  const name = readExpressionName(fn.name);
  const parameters = multi ? readExpressionList(fn.parameters, 8).map(numeric) : [numeric(fn.parameter)];
  if (!parameters.length) invalid('expected at least one parameter');
  const names = new Set(parameters.map(p => p.name));
  if (names.size !== parameters.length) invalid('duplicate parameter in ' + name);
  const dependencies = sortedExpressionNames(readExpressionList(fn.dependencies, 8).map(numeric));
  if (dependencies.some(dep => names.has(dep.name))) invalid('parameter shadows a dependency');
  if (typeof fn.version !== 'string' || fn.version.length > 64 || !isLocalVersion(fn.version)) invalid('invalid version');
  if (fn.result !== 'number') invalid('expected a numeric result');
  if (typeof fn.body !== 'string' || fn.body.length > 256 || !fn.body.trim()
    || !/^[\t a-zA-Z0-9_()+*/%,.-]+$/.test(fn.body)) invalid('invalid numeric body');
  const signature = multi ? { parameters: Object.freeze(parameters) } : { parameter: parameters[0] };
  return Object.freeze({ name, version: fn.version, ...signature, dependencies, result: 'number' as const, body: fn.body.trim() });
}

// Only these exact, deeply frozen objects were canonicalized in this process.
// Structured clones and caller-provided keys always go through the full check.
const canonicalContracts = new WeakSet<object>();

function canonical(input: unknown, protocols: readonly unknown[]): AnyLocalDocumentExpressionContract {
  const list = readExpressionList(input, 8);
  if (!list.length) invalid('no declarations');
  const multi = !!list[0] && typeof list[0] === 'object' && Object.hasOwn(list[0], 'parameters');
  const protocol = multi ? LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2 : LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL;
  if (!protocols.includes(protocol)) invalid('no common protocol for declaration shape');
  const functions = sortedExpressionNames(list.map(item => readFunction(item, multi)));
  const value = { target: 'document', protocol, sdkVersion: LOCAL_SDK_VERSION, functions } as const;
  // readFunction enforces the same parameter shape across the entire contract.
  const contract = Object.freeze({ ...value, key: sha256Utf16(JSON.stringify(value)) }) as AnyLocalDocumentExpressionContract;
  canonicalContracts.add(contract);
  return contract;
}

/**
 * Negotiate and validate the data envelope. The compiler, not the SDK, owns
 * grammar, lexical scope and callable validation, including for unused bodies.
 */
export function negotiateLocalDocumentExpressions(offer: LocalDocumentExpressionOffer): LocalDocumentExpressionContract;
export function negotiateLocalDocumentExpressions(offer: LocalDocumentExpressionOfferV2): LocalDocumentExpressionContractV2;
export function negotiateLocalDocumentExpressions(offer: LocalDocumentExpressionOffer | LocalDocumentExpressionOfferV2): AnyLocalDocumentExpressionContract;
export function negotiateLocalDocumentExpressions(offer: LocalDocumentExpressionOffer | LocalDocumentExpressionOfferV2): AnyLocalDocumentExpressionContract {
  const fields = readExpressionFields(offer, ['target', 'protocols', 'sdkRange', 'functions']);
  if (fields.target !== 'document') invalid('incompatible target');
  const protocols = readExpressionList(fields.protocols, 8);
  if (protocols.some(p => typeof p !== 'string' || !p.length || p.length > 128)) invalid('invalid protocol');
  if (typeof fields.sdkRange !== 'string' || fields.sdkRange.length > 128
    || !localVersionSatisfies(LOCAL_SDK_VERSION, fields.sdkRange)) invalid('incompatible SDK range');
  return canonical(fields.functions, protocols);
}

/** Never trust a key supplied by the host or the result of structured cloning. */
export function readDocumentExpressionOption(options: object): AnyLocalDocumentExpressionContract | undefined {
  const first = Object.getOwnPropertyDescriptor(options, 'documentExpressions');
  const second = Object.getOwnPropertyDescriptor(options, 'documentExpressionsV2');
  for (const item of [first, second]) {
    if (item && (!item.enumerable || !('value' in item))) invalid('expected a data property');
  }
  if (first?.value !== undefined && second?.value !== undefined) invalid('use a single document expression protocol');
  // A pre-release JS host may still send a v2 envelope in the original slot.
  // Accept only a fully negotiated object; canonical output uses the v2 slot.
  const entry = second?.value !== undefined ? second : first;
  if (entry?.value === undefined) return undefined;
  if (entry === second && Object.getOwnPropertyDescriptor(entry.value ?? {}, 'protocol')?.value
    !== LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2) invalid('expected the v2 protocol');
  if (canonicalContracts.has(entry.value)) return entry.value;
  const fields = readExpressionFields(entry.value, ['target', 'protocol', 'sdkVersion', 'functions', 'key']);
  if (fields.target !== 'document' || fields.sdkVersion !== LOCAL_SDK_VERSION) invalid('incompatible contract');
  const contract = canonical(fields.functions, [fields.protocol]);
  if (contract.key !== fields.key) invalid('contract key mismatch');
  return contract;
}
