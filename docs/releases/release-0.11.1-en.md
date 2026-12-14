# ReactiveMD 0.11.1

**English** · [中文](release-0.11.1-ch.md)

0.11.1 is a patch release for 0.11.0 that also delivers P4 features. **Review public API and Worker compatibility before upgrading.** This is not an internal-fixes-only release. The npm and pnpm range `^0.11.0` permits 0.11.1 when resolving dependencies. A frozen lock does not update itself. If you cannot migrate yet, pin the direct dependency to exactly `0.11.0` and keep its matching lockfile.

```sh
npm install --save-exact reactive-md@0.11.1
npm ls reactive-md
```

## Changes

- Protocol v2 adds declarative numeric calls with 1–8 ordered arguments. Inline expressions, `computed` and `const` share the same call semantics. See [expression extensions](../integration/expression-extensions-en.md).
- Authoring services expose signatures, call ranges and verifiable fixes. Plugins gain more precise prop inference, state migrations and lifecycle observation. See [author tools](../integration/author-tools-en.md) and [stateful plugins](../integration/p4-plugins-en.md).
- Explicit `sourcePhase: 'final'` now works consistently for one-shot `.rmdc` serialization, interactive HTML exported from sessions and trusted Worker precompiled loading. Streaming and partial results remain ineligible. A cache hit is not a cold compile.
- The public `applyLocalResultPatch` also checks and decodes compact paragraph updates from the bundled scheduler. The hint and encoding are internal details, not a public protocol for custom Workers. Offline exports label plugins and themes with project-relative paths without changing discovery paths on the development server.

## Migration

1. **Types and declarations.** The existing `documentExpressions` field remains v1-only, with singular `parameter`. Use `documentExpressionsV2` and `parameters` for multiple arguments. Do not set both fields. TypeScript code from the P4 preview that placed v2 in the old field needs to rename it. Direct calls infer a type from the offer. With the new overloads, `ReturnType<typeof negotiateLocalDocumentExpressions>` is a v1/v2 union. Narrow on `protocol` before reading parameters, or use `LocalDocumentExpressionContract` explicitly in v1-only wrappers.
2. **Completions.** The default retains the original four kinds. Opt into function suggestions using the fourth argument, then handle the `function` case in `AuthorCompletionWithFunctions`. Do not index a four-kind dictionary with the extended result.
3. **Deployment and caches.** Build the page and Worker with the same engine and deploy their content-hashed assets together. `patch-v1` negotiates incremental transport, not v2 function support. If an older Worker does not confirm the declaration, the scheduler reports `local.worker.compile`. Refresh both sides rather than guessing at older semantics. Rebuild `.rmdc` files and offline HTML. On a version miss, compile from source. Syntax stays at `local-draft-4`; existing document source does not need rewriting.
4. **Companion packages.** Only the engine is released. Published `reactive-md-editor@0.4.0` declares peer `^0.11.0` and supports ordinary editing. Updating the engine alone does not change the published editor's UI or replace its bundled Worker. The local Editor build used for acceptance requires `^0.11.1`; four private fixtures pin `0.11.1`. These are not new npm releases. The independent project keeps its 0.11.0 baseline lock and installs the P4 archives separately. See [standalone consumer checks](../integration/p4-consumers-en.md).

```ts
import { compileLocal } from 'reactive-md';
import { completeLocalSource } from 'reactive-md/authoring';
import {
  LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2,
  negotiateLocalDocumentExpressions,
} from 'reactive-md/sdk';

const contract = negotiateLocalDocumentExpressions({
  target: 'document',
  protocols: [LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2],
  sdkRange: '^0.7.0',
  functions: [{
    name: 'discount', version: '1.0.0',
    parameters: [{ name: 'price', kind: 'number' }, { name: 'rate', kind: 'number' }],
    dependencies: [], result: 'number', body: 'price * (1 - rate / 100)',
  }],
});
const options = { documentExpressionsV2: contract };
const result = compileLocal('Total: {{ discount(200, 15) }}', options);
if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
const prefix = 'Total: {{ dis';
const choices = completeLocalSource(prefix, prefix.length, options, { includeFunctions: true });
const calls = choices.filter(item => item.kind === 'function');
```

The quote evaluates to 170. Use v2 calls only in strict, final documents. The function protocol is independent of the V2 and V3 compiler backends. See [versions and compatibility](../compatibility/compatibility-en.md) and the [0.11.0 release notes](release-0.11.0-en.md).
