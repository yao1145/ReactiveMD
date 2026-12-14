// Private differential-test entry only. The production API is unchanged.
export { createLocalCompileSession } from '../../src/local/compilation/dispatch';
export { createLocalRuntime } from '../../src/local/runtime/runtime';
export { analyzeResult } from '../../src/compiler/transport/worker-job';
export { createLocalConfig } from '../../src/assemblies/default-config';
export { negotiateLocalDocumentExpressions } from '../../src/sdk/document-expressions';
export { scanDocumentCall } from '../../src/local/evaluation/expression/document-call';
export { Parser, p4Lex } from '../../src/local/evaluation/expression/syntax';
export { parseInline } from '../../src/compiler/core/syntax/inline-parser';
export { componentTag } from '../../src/compiler/core/syntax/component-tags';
export { lab } from './lab.mjs';
export { discountSelector } from '../../examples/p4-discount-selector/src/preset';
export { compileExpression } from '../../src/local/evaluation/expression/compile';
export { MAX_LOCAL_ARRAY_LENGTH, MAX_LOCAL_DATA_TABLE_ROWS } from '../../src/contracts/limits';
export { p4Shift } from '../../src/compiler/core/incremental/document-edit';
