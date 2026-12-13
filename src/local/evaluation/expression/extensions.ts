import type { LocalValue } from '../../types';
import type { LocalExpressionFunction } from '../../../contracts/expression-vocabulary';

export type LocalExpressionHandler = (
  args: readonly LocalValue[],
  dependencies: Readonly<Record<string, LocalValue>>,
) => LocalValue;

/** Never included in a document, manifest, transferable AST or shared cache. */
export interface InstalledExpressionFunction {
  readonly signature: LocalExpressionFunction;
  readonly handler?: LocalExpressionHandler;
}
