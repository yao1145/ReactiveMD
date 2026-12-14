# Standalone expression extensions

**English** · [中文](expression-extensions-ch.md)

The v2 protocol requires 0.11.1. The original v1 feature is available in `reactive-md@0.11.0` and later. Negotiate signatures through `reactive-md/sdk` and create an isolated expression host through `reactive-md`. The function below explicitly reads `rate`, so a host can invalidate the result when the rate changes even though the call text stays the same.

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

### A discount function with two arguments

Protocol v1 keeps its single `parameter` and whole inline interpolations. For multiple parameters or calls in declarations, select `reactive-md-document-expressions/v2` and replace `parameter` with an ordered `parameters` array. All declarations in one contract use the same shape. An older SDK cannot silently downgrade v2 to v1.

The example takes a percentage, not a fraction. At a unit price of 200, moving the slider from 15 to 20 updates both the inline quote and the derived total from 170 to 160.

```ts
import { compileLocal, createLocalRuntime, readLocalPrecompiled, serializeLocalPrecompiled } from 'reactive-md';
import { LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2, negotiateLocalDocumentExpressions } from 'reactive-md/sdk';

const documentExpressions = negotiateLocalDocumentExpressions({
  target: 'document',
  protocols: [LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2],
  sdkRange: '^0.7.0',
  functions: [{
    name: 'discount', version: '1.0.0',
    parameters: [{ name: 'price', kind: 'number' }, { name: 'rate', kind: 'number' }],
    dependencies: [], result: 'number', body: 'price * (1 - rate / 100)',
  }],
});
// v1 uses documentExpressions. Do not set both fields.
const options = { documentExpressionsV2: documentExpressions };
const source = [
  '<number bind="price" label="Price" initial="200">',
  '<slider bind="rate" label="Rate" min="0" max="100" step="1" initial="15">',
  '<computed name="total" value="{{ discount(price, rate) }}">',
  '',
  'Quote: {{ discount(price, rate) }} / {{ total }}',
].join('\n');
const result = compileLocal(source, options);
if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
const ir = await serializeLocalPrecompiled(result, options);
const restored = await readLocalPrecompiled(ir, source, options);
const runtime = createLocalRuntime(restored.ok ? restored.result.document : result.document);
try {
  console.log(runtime.evaluate('total')); // 170
  runtime.setParameter('rate', 20);
  console.log(runtime.evaluate('total')); // 160
} finally { runtime.dispose(); }
```

Opt into multiple arguments with `documentExpressionsV2`. Results carry the v2 identity in that field; `documentExpressions` stays v1-only. A separate Worker advertising `patch-v1` only negotiates transport, not functions. Deploy content-hashed page and Worker assets together. If the peer does not confirm the declaration, the scheduler reports `local.worker.compile` with refresh guidance rather than guessing v1 semantics.

### Evaluation and diagnostics

Both protocols require strict, final documents and the default embedding policy. A v2 function takes 1–8 numeric parameters. Arguments evaluate once each, left to right, before any fallible operation. The compiler enforces this in the body: `price * (1 - rate / 100)` is valid; `rate - price` changes order, `price * price` repeats a read and `sqrt(price) + rate` can fail before the second argument. Parameters shadow document variables only inside the body. Arguments resolve at the call site. List all other variables in `dependencies`; captures cannot share a name with a parameter.

Use numbers, variables, arithmetic, remainder and the math allowlist (including `round`, `min` and `abs`). The call must occupy an entire inline interpolation or, for v2, the entire value interpolation of `computed` or `const`. Constants may depend on other constants but not controls, external data or computed values. Cross-calls, recursion, conditionals, short-circuit operators, arrays and calls in ordinary attributes are rejected. Limits: 8 functions per contract, 8 captures and 256 body characters per function, 4,096 calls per document and 256 Ki UTF-16 code units of cumulative expansion growth. Both the original and expanded expressions must fit the parser budgets.

Negotiation rejects duplicate parameters. Diagnostics use half-open UTF-16 offsets in the authored source. `local.expression.expression-arity` highlights the closing parenthesis for missing arguments or the first excess argument. Type errors point at the offending argument. Captures have no authored token at the call site, so their errors point at the function name. A dynamic dependency of a constant reports `local.computation.const`; a computation cycle reports `local.computation.cycle`.

### Editing and exporting

A complete result is reusable only when both source and contract identity match. Ordinary edits reuse syntax checkpoints and the dependency graph. A declaration-only edit sends a complete source and contract to the Worker. If other options are unchanged, the session can replay authored syntax and unaffected semantic tasks. Patches require the same document, baseline revision and full options key; the reply must also confirm the contract key. An invalid edit returns full diagnostics. Repair establishes a fresh successful baseline, and the next edit can use patches again.

Precompiled files store lowered built-in expressions, the protocol and the declaration digest. Pass the original contract when reading. The reader checks call projections, dependencies and constant constraints. Load only trusted build artifacts: checksums cannot authenticate a publisher. Recompile from source on a miss; Worker `loadPrecompiled` does this automatically. Static HTML preserves the rendered values. Offline HTML includes serializable declarations and pinned IR. Missing or damaged IR falls back to the source, while malformed declarations report an error. Host callbacks remain local to the registering process.

Save the example's `source` as `quote.reactive.md` and `JSON.stringify(documentExpressions)` as UTF-8 `contract.json` (up to 64 KiB):

```sh
reactive-md lint --document-expressions contract.json quote.reactive.md
reactive-md build quote.reactive.md --document-expressions contract.json --mode static -o static.html
reactive-md build quote.reactive.md --document-expressions contract.json --mode interactive -o offline.html
```

After building the engine, run `node scripts/verify-document-expressions.mjs --browser` to check the CLI, real Workers, SSR hydration and disconnected interaction. Run `node --expose-gc scripts/verify-p4-document-expressions.mjs 10000 artifacts/p4/expressions-soak.json` to compare every Worker revision with a fresh JS session, including the full result, diagnostics and author analysis.

## Verification

```sh
npm test -- tests/expression-extensions.test.ts
npm run build:lib
node scripts/verify-expression-extensions.mjs
```

The final command uses public package entries and a separate Node Worker. It checks structured cloning, missing handlers, rejection by ordinary compilers and absence of extensions in normal precompiled output.
