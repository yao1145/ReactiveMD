# Compiler dispatch and end-to-end acceptance

**English** · [中文](compiler-v3-architecture-ch.md)

2026-12-13 · Windows x64 · Node 22.19.0 · Local sources and independently installed npm packages. Engine `21b9169`, Editor `4e6613f` and Demo `029b0e4`. This run did not publish an npm package or update the live Demo. “Default” here refers to these builds, not a registry package with the same version number.

**The SDK worked across four consumer paths.** The default selects the Rust/Wasm front end when available and retains synchronous JavaScript fallback. Both paths produce the same public document and diagnostics and share the TypeScript reactive runtime. This does not mean Rust handles all syntax or that every workload is faster.

## Choosing a backend

```ts
import { compileLocal, createLocalCompileSession } from 'reactive-md';

const auto = compileLocal(source); // Synchronous: no Promise.
const js = compileLocal(source, undefined, { backend: 'v2' });
const result = compileLocal(source, options, {
  backend: 'auto',
  onBackend: ({ backend, route, fallbackReason }) =>
    console.log(backend, route, fallbackReason),
});

const session = createLocalCompileSession(); // One document owns this parse state.
try {
  session.compile(source, options);
  session.compile(editedSource, options);
  console.log(session.stats.backend, session.stats.route);
} finally {
  session.dispose();
}
```

P2.0 moved the [shared compiler core](../../src/compiler/README.md) out of the old V2 directory. The [JavaScript front end](../../src/compiler/frontends/javascript/compiler.ts) and [Wasm front end](../../src/compiler/frontends/wasm/index.ts) provide separate document parsers. Wasm can project syntax records first and delegate unsupported constructs to the shared grammar in the same session. Both paths reuse incremental editing, semantics and snapshot publication.

`backend` is a host policy. It does not enter syntax, the IR, component fingerprints or author configuration. An omitted value, `auto` and `v3` all allow fallback to JS. `v2` starts with JS. To exclude Wasm bytes from the bundle, use `createCompilerV2CompileSession` or `startCompilerV2Worker` from `reactive-md/compiler/v2`. Passing `v2` to the default entry avoids instantiation but does not remove bytes from that bundle.

| Entry | Normal route | Compatibility and limits |
| --- | --- | --- |
| Root SDK, Node, CLI | [One-shot compilation](../../src/local/compilation/compiler.ts) remains synchronous, preserves diagnostics and returns independently mutable results. Default calls with identical source can reuse snapshots. | Cold tests in fresh processes do not reuse that cache. The CLI compiles first and gives the same document to HTML and PDF exporters. |
| `compiler/session`, React, SSR | [Session dispatch](../../src/local/compilation/dispatch.ts) selects an implementation per document. `LocalReactiveDocument` supports `compilerBackend="v2"`. | Server rendering works synchronously without a Worker. Views that take an existing document need not select a backend again. |
| `compiler`, `compiler/standard` | The [single-pass entry](../../src/compiler/single-pass.ts) uses only the Rust lexical index. Its second argument accepts the selection policy. | No checkpoints, transport, React or style dependencies. `scan` is a JS syntax scan; it does not produce a final document independently. |
| With and without Workers | The default `startLocalCompileWorker`, thread pool and main thread share the dispatcher. Workers choose their own backend; a main-thread policy cannot replace a caller's Worker script. | Explicit JS Workers and external Wasm use separate bundles. Script failures and Wasm failures are distinct. No Worker does not mean no Wasm. |
| Editor, Demo | The preview and private analysis Worker use one engine version and default to V3. | Set `analysisBackend="v2"` in Editor. Demo accepts `?compiler=v2` and supports switching in the developer panel while retaining drafts and compatible state. |

The [embedded module](../../src/local/compilation/backend.ts) compiles on demand and uses ABI 8. The module can be reused, but linear memory and edit baselines are private to each document. The default never fetches Wasm over the network. The external entry checks the asset digest separately. Loading, initialization and session failures report `wasm-load`, `wasm-init` and `wasm-session` respectively. If a session fails, the dispatcher [disposes the failed instance](../../src/compiler/dispatch/wasm-session.ts) and replays the full current source in JS. Syntax diagnostics are not backend exceptions.

### Selection versus work actually performed

`backend` reports the choice. `route` reports what ran for a particular revision. Inspect `onBackend` for one-shot calls, `stats` on a session or `metrics` in a Worker response. Counting `backend: 'v3'` does not tell you how often the compiler used Rust block records.

- `rust-blocks`: Rust emits UTF-16 block records. [TypeScript projection](../../src/compiler/frontends/wasm/index.ts) builds nodes from the registry and reuses semantics, budgets, diagnostics and IR publication.
- `rust-hybrid` retains Rust records and uses the shared parser for isolated lists, quotes, tables, indented paragraphs or inline syntax. Rust handles tight nested lists directly. Session `stats.wasm.fallbackRegions` lists the half-open UTF-16 ranges and reasons for this revision. `fallbackCodeUnits` sums their lengths. Cross-region references or ambiguous boundaries can require the full document grammar.
- `rust-index`: only the Rust index is used. The shared grammar parses blocks. Examples include mixed native HTML, context-sensitive syntax, capacity limits and inputs that cannot be projected safely.
- `presentation`, `shared-edit` and `cached`: presentation-only changes, shared incremental edits and cache reuse respectively. Editing throughput is not a cold compile measurement.
- `js`: no Rust parse result was used, for example after an explicit JS selection, a failure or an early diagnostic. `precompiled` restores a trusted artifact and must not count as a fresh Rust compile.

## How documents reach consumers

The public contract remains `LocalCompileResult`, including the document and diagnostics. The Rust ABI describes internal records, not a new version of the public IR. The runtime handles bindings, expressions, events, state constraints and component lifecycles. Choosing a backend grants authors no additional script, network or component permissions.

1. **React, DOM and SSR.** For default, explicit JS and V3, verify static HTML, readability with JS disabled, hydration and subsequent interaction. Browser previews also cover a real Worker, the main thread, script load failure and disabled Wasm.
2. **Trusted build artifacts.** [Precompiled I/O](../../src/precompiled.ts) checks the format, engine, syntax, source, options, component configuration, result integrity and installed contracts. It rejects damaged, oversized and mismatched files. Demo uses the `.rmdc` named in its build manifest and compiles source on a miss. A checksum does not authenticate an author. Arbitrary uploaded IR is not a trusted build.
3. **Offline HTML and PDF.** The [HTML exporter](../../src/shareable.ts) keeps the source and a lossless encoding of the complete result in compatible interactive bundles. It pins the SHA-256 digest in trusted script, not the JSON payload. On verification failure, [offline mounting](../../src/standalone/prepare.ts) recompiles source before handling state. Replacing only the JSON and its own digest cannot force a hit. This is not a signature if an attacker can replace the whole HTML file, including its executable script. Static HTML needs no executable script. PDF uses static rendering without recompilation in the client.
4. **Third-party components.** Registries carry contracts. Arbitrary UI code does not run inside the Worker. Tests cover rating controls, nested content, changed constraints, registry switches, Tetris and 2048 state, interactions and offline resources. Hosts still supply implementations and permissions.

## Acceptance scope

| Area | Result of this run |
| --- | --- |
| Engine, Editor, Demo | 2,992 tests (195 files), 103 tests (15 files) and 233 tests (32 files) passed. Each local working directory was also rebuilt. |
| npm boundaries | Actual tarballs installed in independent directories. Checks covered ESM, NodeNext declarations, absent WebAssembly, the lightweight entry graph, JS-only Workers and Editor's private Worker. |
| Parsing and semantics | 5,900 V3 differential checks. Another 5,592 synchronous public calls matched explicit JS: 2,652 block records, 2,705 index and 235 JS cases. These suites overlap. Do not add them as distinct coverage. |
| Wasm | 5,742 record checks. Linear memory was 1,179,648 bytes after each of three successive 1,000-edit intervals. That is not process-wide memory. |
| Demo | Full IR, diagnostics and author analysis compared for 26 bilingual production Worker examples: 18 block routes, 8 index routes. 24 successful artifacts restored and 2 cases produced expected diagnostics. Development and production modes were checked separately. |
| Browsers | Chromium, Firefox and Playwright WebKit passed default, JS and external entry checks, CSP, ABI, Wasm exceptions, wrong MIME, damaged assets, edit races, SSR hydration and CLI interactive HTML restoration and fallback after tampering. WebKit on Windows is not native Safari. |
| Export | CLI offline and static HTML, A4, Letter, pagination, margins and broken images. Demo also covered current state, macros, images, plugins and export without network access. No cloud deployment or physical mobile browser tests. |

## From fresh processes to continuous input

Runs alternated on one machine. Values report sample P50 / P95 in ms. These measurements used newly built packages, not historical internal `compileColdV3` results or prototype timings. Percentiles were rounded independently and cannot be added.

### Synchronous public entry

An independent consumer called `compileLocal(source)` from the root entry. The JS group removed WebAssembly before importing; the default group used the bundled front end. Each input ran in 21 fresh processes per group, 252 processes in total. Timing excluded process creation and file reads. The total began at import; the separate first-call interval ran from import completion to first return and included initialization and publication. Comparisons covered all properties, diagnostics, `undefined` and negative zero. Digests and routes were checked outside timing. Both groups loaded the SDK. The JS group did not use a separate stripped-down JS package.

| Sample (UTF-16 code units) | Actual default route | JS first call | Default first call | JS incl. import | Default incl. import |
| --- | --- | ---: | ---: | ---: | ---: |
| Long Markdown (175,118) | `rust-blocks` | 381.24 / 405.27 | 88.05 / 96.18 | 517.23 / 547.42 | 225.39 / 239.98 |
| Full component set (51,304) | `rust-blocks` | 282.04 / 293.68 | 108.81 / 117.03 | 417.78 / 436.76 | 244.41 / 257.42 |
| Cross-section references (45,222) | `rust-blocks` | 97.28 / 106.14 | 86.19 / 95.73 | 232.15 / 248.15 | 221.59 / 231.18 |
| Demo text (26,109) | `rust-blocks` | 79.62 / 87.67 | 72.15 / 79.55 | 210.38 / 225.29 | 205.48 / 215.73 |
| Table (28,910) | `rust-blocks` | 89.90 / 94.76 | 71.05 / 77.83 | 221.24 / 233.56 | 201.48 / 216.94 |
| HTML compatibility (909) | `rust-index` | 83.46 / 88.69 | 88.80 / 97.10 | 214.05 / 224.23 | 214.00 / 235.53 |

On long Markdown the first-call median improved by 4.33×, or 2.29× including import. The corresponding ratios for the full component set were 2.59× and 1.71×. Its default median import time was 135.45 ms, already longer than the call itself. This was not a 10× end-to-end speedup.

**Counterexample on the compatibility path.** The 909-unit mixed HTML and ReactiveMD document could not use Rust block records. A separate check with 61 fresh processes per group measured first calls of 77.92 / 83.10 for JS and 83.67 / 87.69 for the default. Including import: 198.57 / 205.86 → 203.18 / 210.58. On this short document the index alone did not offset initialization cost. Hosts concerned with short HTML cold starts can select JS explicitly. There is no string-specific special case for this sample.

### Incremental sessions

Within one process, start a fresh session per round. After two warm-up rounds, alternate 21 rounds per group. Both groups loaded `rating` and `note`, enabled strict mode, Markdown line breaks and CSS, and disabled author scripts and extended HTML. `compileShared` modeled internal Worker publication, excluding thread transport, React and paint. A JS session reset on every revision provided the reference. Check revisions and diagnostics before timing. Each round contained 18, 19 and 18 content-changing edits respectively; same-source hits are separate.

| Operation (JS → default) | Full component set | Cross-section references | Demo text |
| --- | ---: | ---: | ---: |
| Open | 70.56 / 103.46 → 16.51 / 32.75 | 20.46 / 25.15 → 19.50 / 22.71 | 13.24 / 16.03 → 12.28 / 14.76 |
| First edit | 34.73 / 49.87 → 1.00 / 2.42 | 11.42 / 13.88 → 0.79 / 1.22 | 9.16 / 11.57 → 0.59 / 1.10 |
| Open plus first edit | 111.09 / 143.22 → 17.79 / 34.91 | 31.60 / 37.95 → 20.37 / 23.93 | 22.32 / 30.19 → 13.08 / 15.37 |
| Prose | 30.51 / 48.88 → 0.76 / 1.85 | 11.54 / 15.78 → 0.53 / 0.91 | 8.40 / 12.54 → 0.37 / 0.78 |
| Attributes | 42.20 / 80.44 → 0.59 / 1.88 | 11.36 / 15.35 → 0.55 / 0.92 | 8.27 / 10.92 → 0.38 / 0.94 |
| Semantics | 38.25 / 54.85 → 10.06 / 17.11 | 11.56 / 13.28 → 9.32 / 12.04 | 8.26 / 11.31 → 8.85 / 12.96 |
| Introduce error | 33.96 / 49.49 → 7.76 / 12.12 | 8.65 / 11.33 → 6.81 / 8.51 | 4.03 / 6.28 → 4.03 / 6.46 |
| Repair | 34.85 / 50.65 → 7.41 / 14.53 | 11.74 / 14.22 → 8.30 / 10.28 | 8.15 / 10.31 → 7.05 / 9.69 |
| Structure and references | 48.38 / 85.70 → 6.43 / 10.93 | 83.09 / 132.86 → 13.05 / 88.16 | 8.32 / 11.41 → 8.24 / 11.77 |
| Same-source cache | 0.1103 / 0.1821 → 0.1062 / 0.2174 | 0.0986 / 0.1089 → 0.0997 / 0.1383 | 0.0800 / 0.1285 → 0.0857 / 0.1193 |

Structural changes with cross-section references still had a long tail: default median 13.05 ms, P95 88.16 ms. Presentation-only timings do not cover errors, dependencies and references. In the 21-round run, Demo text semantic edits had 14.6% higher P95 than JS, exceeding the original 5% limit. The actual route was `shared-edit`. Another 101 rounds under the same configuration gave 8.03 / 10.35 → 8.01 / 10.25 for semantics and 8.16 / 11.04 → 7.36 / 9.94 for structure. The slowdown did not persist, but the first result is retained. Same-source cache P95 rose slightly on the full component set and cross-section references, by less than 0.04 ms in both cases.

### Production Demo and independent browser host

Local Vite preview, Chromium, `sci-fi-theme` example. Each backend ran 21 times for a source draft and 21 for the original precompiled text: 84 fresh pages in total. For complete data, input digests and commands, see `docs/compiler-v3-default.md` in the Demo repository.

| Scenario | JS | Default |
| --- | ---: | ---: |
| Draft: Worker compilation | 56.0 / 66.0 | 22.0 / 26.0 |
| Draft: navigation to document DOM | 368.8 / 399.2 | 330.7 / 370.4 |
| Draft: navigation to next frame | 379.6 / 449.3 | 341.8 / 379.0 |
| Precompiled original: read artifact | 5.0 / 8.0 | 6.0 / 8.0 |
| Precompiled original: navigation to document DOM | 328.6 / 363.7 | 327.6 / 357.7 |
| First edit after a hit to DOM | 42.3 / 52.1 | 44.0 / 53.7 |
| Subsequent input to DOM | 15.9 / 23.3 | 13.1 / 17.9 |
| Subsequent input to next frame | 18.6 / 25.6 | 18.2 / 21.1 |

Faster compilation does not imply a proportional page speedup. The first edit still creates the editing session. `requestAnimationFrame` only approximates the next frame. The precompiled hit and draft miss used different text. Their timings are not a speedup comparison.

The independent consumer bundled the same file with embedded and external Wasm. Each mode opened 21 new Chromium pages over loopback. This compares loading strategies, not JS performance. The embedded Worker was 433,890 bytes gzipped. The external Worker was 403,529 bytes plus a 21,755-byte compressed Wasm asset. Integrity checks and startup queuing still have a cost. Timed intervals overlap, so do not sum them.

| Metric | Embedded | External |
| --- | ---: | ---: |
| Worker script request, including queue | 41.68 / 45.76 | 42.05 / 45.78 |
| Standalone Wasm asset | No separate request | 1.40 / 1.90 |
| Wasm module preparation | 0.50 / 0.80 | 0.70 / 1.00 |
| Instantiation | 0.00 / 0.30 | 0.10 / 0.30 |
| Request sent to Worker receipt | 51.90 / 56.10 | 76.90 / 82.90 |
| Worker compilation | 14.00 / 15.00 | 14.00 / 15.00 |
| Message return | 0.40 / 0.50 | 0.40 / 0.50 |
| Result received to DOM | 16.20 / 17.10 | 16.10 / 16.80 |
| Worker creation to DOM | 102.10 / 106.50 | 126.00 / 131.70 |
| Navigation to DOM | 358.10 / 365.80 | 380.40 / 396.60 |
| Navigation to next frame | 359.50 / 367.80 | 381.80 / 398.10 |
| Navigation to first interaction | 375.00 / 383.80 | 397.50 / 413.90 |

## Reproducing the measurements

Install the engine's Node dependencies, Rust's `wasm32-unknown-unknown` target and the Playwright browsers. In this PowerShell example, set the variable to the `Consumer directory:` path from `npm run check`. The browser, PDF and differential scripts run separately; `check` does not include all of them.

```powershell
npm ci
npm run check
$env:RMD_V3_CONSUMER = '<Consumer directory>'
npm run test:compiler-v3 -- examples/local/html-compat.reactive.md
npm run test:pdf
npm run test:streaming:browser
npm run test:static-embed:browser
npm run test:capabilities:browser
foreach ($browser in 'chromium','firefox','webkit') {
  $env:PLAYWRIGHT_ENGINE = $browser
  npm run test:compiler-v3:browser
  npm run test:v2-hydration:browser
  npm run test:offline-ir
}
$env:PLAYWRIGHT_ENGINE = 'chromium'
$env:RMD_V3_RAW = '1'
$env:RMD_V3_BROWSER_ROUNDS = '21'
npm run test:compiler-v3:browser
node scripts/benchmark-dispatch.mjs 21 examples/local/html-compat.reactive.md
```

`benchmark-dispatch.mjs` can also take multiple custom documents. The edit replay expects matching headings, control labels, formulas and reference locations. It is not a generator for arbitrary Markdown. If you have the fixtures below, run `node scripts/benchmark-compiler-v3-edits.mjs 21 macro.md mixed.md demo.md` with the appropriate paths. Local long documents and raw output were not added to the repository.

| Input | Source SHA-256 | First 16 digits of normalized result SHA-256 |
| --- | --- | --- |
| `long-doc.repaired.md` | `f09ace421484d1e1d6df5582e07693348225612c5bb97217b011c6a4184e75f6` | `e9c0590a513bc4cd` |
| `macro.md` | `743c26824865a70867febb089d6c0c0ef0616dce1f0e2b86fa84a4b71c6c4592` | `4cc9321bfc850cf7` |
| `mixed.md` | `7072d91f151d98a90f12ab24af3f7bdcecaddb69b9601c8e069b8a798656b9bd` | `e5875c05ae88fc87` |
| `demo.md` | `a2a4b9ca9ca35ff85aa2c264bccf2972a174c41b6d29211ac719a48e9f65a80d` | `9d1e577f6d0f093f` |
| `table.md` | `075b16ef486db9708a39e1efbaf42c7471f0d7780b8d5adc91fc05b7e43f9924` | `fc141267167450c4` |
| `html-compat.reactive.md` | `3b202dbfbeb4018ca5fe620357a43c633e0d37817ea5f5bfb7f56069ea0df61d` | `a8a15fca77e6df40` |

Engine package SHA-256: `e051f43cc5173ca1f3b1caf1116d08b7fc4ba98bbb30b7bbe15f92ebf3cb9481`. Editor package SHA-256: `5262a856ba0bb12a2abec6d120ffb3f57ebd9d3fa13cd7c0d1b0228d8a6786f7`. These digests identify the packaged snapshots at the commits above. They exclude the acceptance notes committed later.
