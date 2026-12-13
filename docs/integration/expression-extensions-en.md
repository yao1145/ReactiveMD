# Standalone expression extensions

**English** · [中文](expression-extensions-ch.md)

This feature is available in `reactive-md@0.11.0` and later. Negotiate signatures through `reactive-md/sdk` and create an isolated expression host through `reactive-md`. The function below explicitly reads `rate`, so a host can invalidate the result when the rate changes even though the call text stays the same.

```ts
import { createLocalExpressionHost } from 'reactive-md';
import {
  LOCAL_EXPRESSION_EXTENSIONS_PROTOCOL,
  negotiateLocalExpressionExtensions,
} from 'reactive-md/sdk';

const contract = negotiateLocalExpressionExtensions({
  target: 'expression',
  protocols: [LOCAL_EXPRESSION_EXTENSIONS_PROTOCOL],
  sdkRange: '^0.7.0',
  functions: [{
    name: 'subtotal',
    version: '1.0.0',
    parameters: ['number'],
    result: 'number',
    dependencies: [{ name: 'rate', kind: 'number' }],
  }],
});

const host = createLocalExpressionHost(contract, {
  subtotal: ([price], { rate }) => Number(price) * Number(rate),
});
const expression = host.compile('subtotal(price) + 1');
expression.dependencies; // ['price', 'rate']
expression.inferType({ price: 'number', rate: 'number' }); // 'number'
expression.evaluate({ price: 4, rate: 2 }); // 9
```

## Transport and execution

`reactive-md-expression-extensions/v1` only accepts `target: 'expression'`. Incompatible protocols or SDK ranges, conflicting names, and invalid parameter or dependency types fail explicitly. Functions and dependencies are sorted by name; parameter order is significant. The contract's SHA-256 identifies semantics, not permission to run code. Bump a function's version when its behavior changes.

The frozen contract contains only structured-cloneable data. A receiver can call `createLocalExpressionHost(contract)` for dependency and type analysis. Evaluating a call without an installed handler fails. Only install trusted synchronous local handlers for contracts you have checked. Arrays in arguments and dependencies are frozen copies. Results must respect declared types, finite numbers and the existing expression budgets. Handlers run in the host's JavaScript environment; expression limits cannot interrupt an infinite loop inside a handler.

Ordinary `compileExpression`, document compilers, the compilation Worker, precompiled documents and offline exports do not register host functions. Keep callbacks out of configuration, Worker messages and IR. To display a result in a document, evaluate it in the host and pass the value through a declared external.

## Declarative numeric functions in documents

Use the separate `reactive-md-document-expressions/v1` protocol for `{{ subtotal(price + 1) }}` in a document. It accepts numeric expressions, never JavaScript handlers. The example renders 15, then 21 after setting the price to 6, then 28 after setting the rate to 4.

```ts
import { compileLocal } from 'reactive-md';
import {
  LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL,
  negotiateLocalDocumentExpressions,
} from 'reactive-md/sdk';

const documentExpressions = negotiateLocalDocumentExpressions({
  target: 'document',
  protocols: [LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL],
  sdkRange: '^0.7.0',
  functions: [{
    name: 'subtotal',
    version: '1.0.0',
    parameter: { name: 'amount', kind: 'number' },
    dependencies: [{ name: 'rate', kind: 'number' }],
    result: 'number',
    body: 'amount * rate',
  }],
});
const source = [
  '<number bind="price" label="Price" initial="4">',
  '<number bind="rate" label="Rate" initial="3">',
  '',
  'Total: {{ subtotal(price + 1) }}',
].join('\n');
const result = compileLocal(source, { documentExpressions });
if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
```

The SDK checks the shape, version and fingerprint. The shared V2/V3 compiler validates every body, even if unused. It lowers this call to `(price + 1) * rate` on a copy of the syntax tree and preserves the source and ranges. The published document carries the protocol and key, not handlers or a declaration table. Runtime, SSR and React use ordinary built-in expressions. Both `price` and `rate` are reactive dependencies; editor references point only at names actually present in the source.

Only complete inline interpolations in strict, final documents are supported. Each function has one numeric parameter, evaluated exactly once before any fallible operation. Bodies and arguments support numbers, variables, arithmetic, remainder and a small list of math calls such as `round`, `min` and `abs`. Declare every other variable as a numeric dependency. Recursion, cross-calls, conditionals, short-circuit operators, arrays, attribute calls, and calls in `const` or `computed` are unsupported. Limits: 8 functions per contract, 8 extra dependencies and 256 body characters per function, 4,096 calls per document and 256 Ki UTF-16 code units of cumulative expansion growth.

An exact source hit also requires the same contract key. Edited documents recompile; Workers exchange full documents and confirm the key. Unconfirmed replies from older Workers are rejected. Streaming, custom embedding policies, precompiled restoration, static and offline exports are unsupported. Standalone handlers cannot register through this protocol.

CLI support is lint-only: write `JSON.stringify(documentExpressions)` to a UTF-8 file (at most 64 KiB) and run `reactive-md lint --document-expressions contract.json article.md`. Run `node scripts/verify-document-expressions.mjs --browser` for the CLI, real Workers, SSR hydration and three browser engines.

## Verification

```sh
npm test -- tests/expression-extensions.test.ts
npm run build:lib
node scripts/verify-expression-extensions.mjs
```

The final command uses public package entries and a separate Node Worker. It checks structured cloning, missing handlers, rejection by ordinary compilers and absence of extensions in normal precompiled output.
