# ReactiveMD 0.11.0

**English** · [中文](release-0.11.0-ch.md)

Install `reactive-md@0.11.0` from npm:

```sh
npm install reactive-md@0.11.0
```

Release notes for the 0.11.0 minor release (2026-12-13), on the `latest` channel.

## Highlights

### Compiler V3 is the default front end

The SDK, compile sessions and Workers prefer the Rust/Wasm compiler V3. The synchronous JavaScript front end remains, and both paths return the same public document, diagnostics and recovery records from one revision, semantics and publication core. `compileLocal` stays synchronous, and a host can pin the JavaScript path with `backend: 'v2'`, `compilerBackend="v2"`, `reactive-md/compiler/v2` or the Demo's `?compiler=v2`.

V3 live editing re-enters Rust on full reparses, rebases presentation-only edits without repeating document semantics, keeps plugin-aware editing and Markdown list context, and isolates terminal Markdown appends.

### Sealed offline IR and progressive loading

`serializeLocalPrecompiled` writes a `reactive-md-ir/v1` file that pins the engine and syntax versions and checks the source, options, registry and body digests. `readLocalPrecompiled` restores a trusted file after verification, and `startLocalCompileWorker(undefined, { loadPrecompiled })` tries the file on the first full request while a miss compiles the source. A verified hit reports `metrics.precompiledMs` separately and does not count as a cold compile. The opt-in `progressive` root of `LocalDocumentView` and `LocalReactiveDocument` prepares the visible blocks and their dependency closure first, then mounts the remainder in an interruptible update; anchors, Tab, printing and source edits expand the full document first.

### Incremental and retention architecture

Compilations reuse publication snapshots, and reference edits keep verified edit checkpoints, theme prologues and heading lookup. Translated Worker subtrees and the compiled session survive edits they do not invalidate, including recoverable errors. Unchanged built-in roots and native table rows keep their identity, Worker patches stay bounded, and consolidated ESM chunks bootstrap the default preset once.

The documented candidate measurements on their named fixtures: first compile of 5,000 independent controls 1,069.0 → 449.4 ms (2.38×); a 1,000-control write 0.0328 → 0.0027 ms (12.3×); a 5,000-control write 9.5108 → 0.0033 ms, and the same write with a snapshot read 17.3104 → 2.3304 ms; browser compile through first layout of a 100-section article 347.7 → 290.1 ms (1.20×). On the Demo sci-fi sample, source-draft compile P50 fell from 56.0 to 22.0 ms, sustained input to the next frame measured 18.6/25.6 ms median/P95 on the JavaScript path and 18.2/21.1 ms on the default path, and a precompiled restore read 5.0 ms (JavaScript) and 6.0 ms (default) at the median. The figures come from `docs/development/performance-overview-en.md` and `docs/development/compiler-v3-architecture-en.md` on pre-release candidates; they describe the listed fixtures and are not a guaranteed ratio.

### Expression extensions

`negotiateLocalExpressionExtensions` and `createLocalExpressionHost` run a checked numeric signature with declared dependencies in the host. `negotiateLocalDocumentExpressions` registers numeric functions such as `{{ subtotal(price + 1) }}` in the shared V2/V3 compiler, which lowers each call on a copy of the syntax tree and publishes the protocol and contract key instead of handlers.

## Compatibility

`local-draft-4` remains current. The SDK contract `0.7.0`, `component-protocol-3`, `reactive-md-theme-1` and `reactive-md-state/v1` are unchanged; document sources and state files need no migration. The V2 compiler stays available explicitly through `backend: 'v2'`, `compilerBackend="v2"` or the Demo's `?compiler=v2`. This release pairs with `reactive-md-editor@0.4.0`, which declares `reactive-md@^0.11.0`; publish the two together. The Demo candidate follows its own repository workflow.
