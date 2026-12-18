# One-shot compilation

**English** · [中文](compiler-ch.md)

ReactiveMD provides minimal and standard one-shot compiler entries. They return plain data for a host to run or render.

```ts
import { createCompiler } from 'reactive-md/compiler';
import { createStandardCompiler } from 'reactive-md/compiler/standard';

const compiler = createCompiler();
const result = compiler.compile('# Notes\n\nOrdinary Markdown.');

const standard = createStandardCompiler();
const interactive = standard.compile('<number bind="count" label="Count" initial="2">\n\n{{ count * 3 }}');

if (interactive.ok) {
  console.log(interactive.document.initialState.count);
}
```

`createCompiler` registers no components by default. `createStandardCompiler` installs the default component preset and the existing KaTeX display checks. Both enforce source, expression, structure and resource limits and preserve original UTF-16 source ranges. Compilation creates no editing session, Worker or runtime and loads no React, theme implementation or CSS. Theme declarations retain a name and source range; the host loads theme resources.

Use standard with the existing React/SSR hosts. The minimal entry reads `config.components`; `config.presets` does not implicitly install the default preset. Extensions that depend on default components need standard. A minimal result has its own `componentConfigKey`, so passing it to the existing renderer with its default configuration reports `local.extension.config-mismatch`.

Factories accept `LocalCompileOptions`, validate them at creation and retain a snapshot of the effective configuration. Invalid configuration throws `CompilerConfigurationError`. Results use `status: 'valid' | 'recovered' | 'failed'` and retain the task-one `ok/document/diagnostics` read path. Success also includes an independently frozen `program`, recovery records and optional-check coverage. Failure contains no program. Each call compiles its own source without reusing a previous call's bindings, diagnostics or nodes.

In loose mode, each finalized recovery produces at most one warning at `causeRange` with the same stable `code`, explaining the literal fallback or HTML repair. Warnings use the existing diagnostics budget; when it is full, a warning may be omitted while the record remains in `recoveries`. `valid` has no recovery warning; a `recovered` success includes the program and those warnings. Unrecoverable semantic, type, binding, option, version and budget errors remain errors: invalid factory configuration throws `CompilerConfigurationError`, and compile-time errors return `failed`. A failed result may include warnings from completed recoveries alongside the error that caused failure. Strict mode remains the default with its existing diagnostic shape. Recovery fields and public result types are unchanged, and the recovery strategy identity version is 2.

```ts
import { createCompiler, CompilerConfigurationError } from 'reactive-md/compiler';

try {
  const compiler = createCompiler({ limits: { maxSyntaxNodes: 1000 } });
  const result = compiler.compile('{{ missing }}');
  console.log(result.ok, result.diagnostics);
} catch (error) {
  if (error instanceof CompilerConfigurationError) console.error(error.message);
  else throw error;
}
```

The root `compileLocal(source, options)` entry, editing sessions and Workers keep strict semantics by default and retain their existing result types. Results include `recoveries` and their warnings when present. Pass `strict: false` to enable [local recovery](local-integration-en.md#strict-parsing-and-local-recovery).

One-shot entries always compile a final document: `compileLocal`, `createCompiler().compile` and `createStandardCompiler().compile` do not own a streaming lifecycle, never return `status: 'partial'` or transient diagnostics, and the `sourcePhase` option does not turn them into streaming entries. Submit source that is still being generated through `createLocalCompileSession()`, `LocalCompileScheduler`, a Worker or `LocalReactiveDocument`; see [Streaming source compilation](local-integration-en.md#streaming-source-compilation).

The minimal entry keeps CommonMark, RMD structure, expressions, bindings and budgets. Author capability switches are independent of RMD parsing and bindings. Use the standard or compatibility entry for native HTML fragment parsing and sanitization, GFM, Lezer block planning, KaTeX and plot formula semantics. The minimal runtime and declaration graphs exclude `parse5`, `@lezer/markdown`, `remark-gfm`, KaTeX, the default preset and its authoring copy.

## Incremental sessions and source scanning

With `includeAuthorAnalysis` enabled, pass `onPreview` to `LocalCompileScheduler` to receive a successful final document before a compatible Worker sends its author analysis. Use the preview only for the current revision. The scheduler delivers the complete outcome once through `onResult`. Streaming, older Workers and main-thread fallback deliver the complete outcome directly.

Two narrow subpaths serve chat-style hosts that keep one document open and draw their own markers. `reactive-md/compiler` and `reactive-md/compiler/standard` keep their one-shot contracts unchanged.

### `reactive-md/compiler/session`

Exports `createLocalCompileSession`, `LocalCompileSession`, `LocalIncrementalStats`, `localCompileCacheKey` and `localCompileOptionsKey`. Keep one session per document, compile each snapshot, and dispose the session when the document closes. Unchanged Markdown blocks are reused between updates.

```ts
import { createLocalCompileSession, localCompileCacheKey } from 'reactive-md/compiler/session';

const session = createLocalCompileSession();
const source = '<number bind="count" label="Count" initial="1">\n\nTotal: {{ count }}';
const options = { strict: false } as const;
const cacheKey = localCompileCacheKey(source, options, { sourcePhase: 'final' });
const first = session.compile(source, options, 'final');
const next = session.compile(source + '\n\nMore details.', options, 'final');
const cache = new Map([[cacheKey, first]]);
console.log(cache.get(cacheKey)?.status, next.status, session.stats.mode);
session.dispose();
```

`localCompileCacheKey(source, options, identity?)` combines the exact source, compile options, effective phase, component configuration, compiler release and strategy versions. The default `entry: 'session'` covers sessions and their Worker transport. Pass the same explicit phase you submit to the session or pool. Omitting the phase identifies the historical session result without a status field. Use `entry: 'local'` for `compileLocal`, or `'minimal'` and `'standard'` for the single-pass compilers. Set `policyVersion` to invalidate entries when the host policy changes. The function accepts valid compile options and returns an opaque string that contains the source. Scope caches to the document or session when consumers rely on node IDs from incremental history. The root `reactive-md` entry also exports the helper.

The session loads the parser and standard compile assembly. Its graph excludes React, CSS, DOM globals, Worker scheduling and authoring services. Preset metadata can include localized titles, keywords and insertion text.

### `reactive-md/compiler/v3` (bundled Wasm)

The npm entry embeds the Rust compiler's Wasm binary. The first session compiles the module synchronously and each document gets an independent instance. Editors can initialize it inside a module Worker and use the existing scheduler, precompiled loader and patch protocol.

```ts
// compile-worker.ts
import { startCompilerV3Worker } from 'reactive-md/compiler/v3';
startCompilerV3Worker();
```

Create the Worker with `new Worker(new URL('./compile-worker.ts', import.meta.url), { type: 'module' })`. Pass the usual SDK configuration and keep React implementations on the main thread. For synchronous use, create a session directly.

```ts
import { createCompilerV3Session } from 'reactive-md/compiler/v3';
const session = createCompilerV3Session();
const result = session.compile('# Title', { strict: true }, 'final');
console.log(result.ok, session.stats.backend, session.stats.fallbackReason);
session.dispose();
```

`compile` returns an independent snapshot. Treat `compileShared` results as read-only. If CSP blocks Wasm, initialization fails or the instance traps, the session recompiles the current source with V2. Check `stats.backend` or the scheduler outcome's `metrics.worker.backend` for the selected backend. Using the shared grammar for a revision does not switch the backend.

On a successful hybrid revision (`route: 'rust-hybrid'`), Wasm supplies the unaffected blocks and the shared grammar handles bounded source regions, including isolated native HTML. `fallbackCodeUnits` counts UTF-16 code units parsed in these regions; session stats also provide their ranges in `wasm.fallbackRegions`. If the shared grammar supplies all syntax blocks, the route is `js` even if Wasm found their boundaries. A declined Wasm candidate can report `syntaxFallback` with its reason and UTF-16 offset, even when the V3 session remains active. This is separate from `fallbackReason`, which indicates a backend switch.

The default session and `startLocalCompileWorker` prefer the bundled Rust/Wasm backend (V3). To pin JavaScript (V2), set `backend: 'v2'` in session options or use `startCompilerV2Worker` from `reactive-md/compiler/v2`.

### `reactive-md/compiler/v3-external` (experimental)

To cache Wasm independently, use this Vite Worker instead of the embedded entry. Vite resolves the asset under the configured `base`; the host can also supply a trusted CDN URL. The Worker accepts messages immediately and shares one download and module compilation across documents.

```ts
import { startExternalCompilerV3Worker } from 'reactive-md/compiler/v3-external';
import wasmUrl from 'reactive-md/compiler/v3.wasm?url';
startExternalCompilerV3Worker(wasmUrl);
```

Keep the generated filename and serve `application/wasm` for streaming compilation. Other MIME types use the byte buffer. Cross-origin hosts must allow CORS. The loader verifies the package's SHA-256 integrity value. A timeout (3 s), bad digest or CSP blocking Wasm selects V2. Use only host-selected URLs. Cache the Worker and Wasm before going offline, or use the embedded entry. To prewarm a synchronous session, pass the result of `await loadCompilerV3Module(url, signal)` to `createCompilerV3SessionWithModule(module)`; a null module selects V2.

### `reactive-md/scan`

Exports `analyzeLocalSource` with the read-only `AuthorToken`, `AuthorBinding` and `AuthorAnalysis` types. Ranges are UTF-16 offsets into the submitted source, so a host can place markers beside the same text the compiler reads.

```ts
import { analyzeLocalSource } from 'reactive-md/scan';

const source = '<number bind="count" label="Count" initial="2">\n\nTotal: {{ count }}';
const analysis = analyzeLocalSource(source);
for (const marker of analysis.tokens) console.log(marker.kind, marker.range.start, marker.range.end);
for (const binding of analysis.bindings) console.log(binding.name, binding.declarations, binding.references);
```

The entry returns data only. Completion, rename, formatting, insertion templates, catalog and toolbar commands remain in `reactive-md/authoring`. `analyzeLocalSource(source, options, { diagnostics: false })` skips the compiler diagnostic pass when the host already reports them. The scan graph may include the pure parser, source ranges, compile options, diagnostics and preset authoring data; it excludes the catalog and command services, React, CSS and the incremental session.

After building, run `npm run test:compiler-entry` to check direct ESM imports, production chunks, declaration dependencies and browser consumption. Run `npm test -- tests/compiler-entry.test.ts` for source behavior checks.
