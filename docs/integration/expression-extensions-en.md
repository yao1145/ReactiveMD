# Standalone expression extensions

**English** · [中文](expression-extensions-ch.md)

This feature is available in source-built candidates. Negotiate signatures through `reactive-md/sdk` and create an isolated expression host through `reactive-md`. The function below explicitly reads `rate`, so a host can invalidate the result when the rate changes even though the call text stays the same.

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

## Verification

```sh
npm test -- tests/expression-extensions.test.ts
npm run build:lib
node scripts/verify-expression-extensions.mjs
```

The final command uses public package entries and a separate Node Worker. It checks structured cloning, missing handlers, rejection by ordinary compilers and absence of extensions in normal precompiled output.
