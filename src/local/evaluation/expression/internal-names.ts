/** Internal symbols are emitted by the macro compiler and consumed as one token. */
export const MACRO_SYMBOL_PREFIX = '@macro:';
export const MACRO_NODE_PREFIX = 'macro:';
export const MACRO_SYMBOL_PATTERN = /^@macro:m[1-9][0-9]*(?:\.[1-9][0-9]*)*:(?:arg:)?[A-Za-z_][A-Za-z0-9_]*/;

export function isMacroSymbol(name: string): boolean {
  return MACRO_SYMBOL_PATTERN.exec(name)?.[0] === name;
}

export function isMacroArgument(name: string): boolean {
  return name.startsWith(MACRO_SYMBOL_PREFIX) && name.includes(':arg:');
}

const DATASET_PREFIX = '@dataset:';

export function datasetSymbol(name: string): string {
  return DATASET_PREFIX + name;
}

export function datasetName(symbol: string): string | undefined {
  return symbol.startsWith(DATASET_PREFIX) ? symbol.slice(DATASET_PREFIX.length) : undefined;
}
