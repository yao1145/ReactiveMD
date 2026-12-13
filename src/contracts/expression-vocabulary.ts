import type { LocalValueKind } from './runtime-types';

/** Plain signature data. An implementation is supplied separately by the host. */
export interface LocalExpressionFunction {
  readonly name: string;
  readonly version: string;
  readonly parameters: readonly LocalValueKind[];
  readonly result: LocalValueKind;
  readonly dependencies: readonly { readonly name: string; readonly kind: LocalValueKind }[];
}

const BUILTIN_FUNCTIONS = [
  'abs', 'sqrt', 'floor', 'ceil', 'round', 'min', 'max', 'pow',
  'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'exp', 'log',
  'len', 'contains', 'clamp', 'number', 'string',
  'sum', 'average', 'minOf', 'maxOf', 'range', 'join', 'split',
  'formatNumber', 'formatPercent', 'formatScientific', 'formatCurrency',
  'trim', 'lower', 'upper', 'startsWith', 'endsWith', 'replace', 'slice', 'ifBlank',
  'dateCompare', 'dateDiff', 'dateAdd', 'formatDate',
  'filter', 'map', 'sortBy', 'lookup', 'row', 'column',
] as const;

export type BuiltinName = (typeof BUILTIN_FUNCTIONS)[number];

export type DatasetFunctionName = 'lookup' | 'row' | 'column';

export function isDatasetFunction(name: string): name is DatasetFunctionName {
  return name === 'lookup' || name === 'row' || name === 'column';
}

export const BUILTIN_SET: ReadonlySet<string> = new Set(BUILTIN_FUNCTIONS);

export const CONSTANTS: ReadonlyMap<string, number> = new Map([
  ['pi', Math.PI],
  ['e', Math.E],
]);

export const FORBIDDEN_NAMES: ReadonlySet<string> = new Set(['__proto__', 'prototype', 'constructor']);

export const VALID_KINDS: ReadonlySet<string> = new Set(['string', 'number', 'boolean', 'null', 'array', 'number-array']);

/**
 * Built-in functions whose names are also legal binding and declaration names.
 * A bare identifier reads the variable; `name(` calls the function. The older
 * functions stay reserved and must always be called.
 */
const VARIABLE_FUNCTION_NAMES: ReadonlySet<string> = new Set([
  'number', 'string', 'range', 'join', 'split', 'dateAdd', 'formatDate', 'ifBlank',
  'filter', 'map', 'sortBy', 'lookup', 'row', 'column',
]);

/** Names that cannot be used as a document binding. */
export const RESERVED_NAMES = new Set<string>([
  ...BUILTIN_FUNCTIONS.filter((name) => !VARIABLE_FUNCTION_NAMES.has(name)),
  'x', 'y', 'pi', 'e', 'true', 'false', 'null',
  ...FORBIDDEN_NAMES,
]);
