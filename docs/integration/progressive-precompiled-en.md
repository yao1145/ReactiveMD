# Progressive rendering and precompiled documents

**English** · [中文](progressive-precompiled-ch.md)

Use the features independently. Progressive rendering controls when React mounts root blocks. A trusted precompiled file can skip compilation of a matching snapshot. Both use published IR; neither persists Wasm memory, session checkpoints or live user state.

## Prioritize the first viewport

```tsx
<LocalDocumentView document={document} runtime={runtime} progressive />
<LocalReactiveDocument source={source} progressive />
```

This is opt-in for the first interactive client mount with more than 48 roots. The renderer indexes global bindings and computations, estimates viewport coverage from the window height, controls and nested content, and follows reads to their owning controls, even across pages. Unknown dependencies trigger full rendering. A large single container stays intact. Unknown source still requires a complete compile.

Deferred pages reserve an estimated 52 px per root. After a frame for the first viewport, React renders the rest in one interruptible transition. An IntersectionObserver triggers an immediate reveal if a gap enters view. Mounted controls keep their keys and runtime. Anchor navigation, Tab, printing and source edits reveal the full document. For a host outline, call `article.dispatchEvent(new Event('rmd:reveal'))` before querying and measuring the destination. Static output, SSR, hydration and staticFirst keep the complete tree. Export from the document, never from a partially mounted preview.

## Write and read .rmdc

```ts
import { compileLocal, readLocalPrecompiled, serializeLocalPrecompiled } from 'reactive-md';

const result = compileLocal(source, options);
if (result.ok) {
  const file = await serializeLocalPrecompiled(result, options);
  const read = await readLocalPrecompiled(file, source, options);
  const ready = read.ok ? read.result : compileLocal(source, options);
}
```

Store the text as UTF-8. A single JSON header line precedes a newline and the successful final compilation result, including source, nodes, bindings, diagnostics and recoveries. Format `reactive-md-ir/v1` requires matching engine and syntax versions. SHA-256 covers the JSON-quoted source (including isolated surrogates), options, registry and payload separately. The reader rechecks component contracts and permissions. Limits: 32 Mi UTF-16 code units per file and 2,048 per header. Web Crypto is required. A checksum cannot authenticate a publisher. Use trusted builds or independently verified artifacts only; never accept arbitrary IR uploads.

The `loadPrecompiled` callback in `startLocalCompileWorker(undefined, { loadPrecompiled })` receives a document ID, source and AbortSignal. Return trusted file text or undefined. Each document context tries its first complete request when the phase is omitted or explicitly set to `sourcePhase: 'final'`. Streaming requests bypass the loader. Missing, corrupt, unsupported and mismatched files fall back to source compilation. Bound network time in the loader; regenerate files on the next build. Analysis and subsequent edits remain available. Hits report `metrics.precompiledMs` separately with `compileMs = 0`; exclude them from cold compilation benchmarks.
