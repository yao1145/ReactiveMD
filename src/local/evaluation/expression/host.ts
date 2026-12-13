import { compileWithFunctions, type LocalExpression } from './compile';
import type { InstalledExpressionFunction, LocalExpressionHandler } from './extensions';
import {
  readExpressionFields, readLocalExpressionContract, type LocalExpressionExtensionContract,
} from '../../../sdk/expression-extensions';

export type { LocalExpressionHandler };

export interface LocalExpressionHost {
  readonly contract: LocalExpressionExtensionContract;
  compile(source: string): LocalExpression;
}

/**
 * No host callbacks are accepted inside a contract. Omitting trusted handlers
 * gives an analysis-only host; missing calls fail explicitly during evaluation.
 */
export function createLocalExpressionHost(
  input: LocalExpressionExtensionContract,
  handlers: Readonly<Record<string, LocalExpressionHandler>> = {},
): LocalExpressionHost {
  const contract = readLocalExpressionContract(input);
  const implementations = readExpressionFields(handlers, contract.functions.map(fn => fn.name), true);
  const installed = new Map<string, InstalledExpressionFunction>();
  for (const signature of contract.functions) {
    const handler = implementations[signature.name];
    if (Object.hasOwn(implementations, signature.name) && typeof handler !== 'function') throw new TypeError('Expected a host function.');
    installed.set(signature.name, { signature, handler: handler as LocalExpressionHandler | undefined });
  }
  return Object.freeze({
    contract,
    compile(source: string) { return compileWithFunctions(source, installed); },
  });
}
