# Compiler V3: architecture, dispatch and acceptance

**English** · [中文](compiler-v3-ch.md)

Compiler V3 is the default front end of the 0.11 line for the SDK, compile sessions and Workers. It combines a Rust/Wasm front end with the synchronous JavaScript front end behind one public `LocalCompileResult`, one TypeScript semantic and diagnostic layer, and one reactive runtime. V3 is an implementation: the syntax revision, component protocol and public IR stay unchanged.

## Backend selection

```ts
import { compileLocal, createLocalCompileSession } from 'reactive-md';

const auto = compileLocal(source); // Synchronous; no Promise.
const js = compileLocal(source, undefined, { backend: 'v2' });
const result = compileLocal(source, options, {
  backend: 'auto',
  onBackend: ({ backend, route, fallbackReason }) => console.log(backend, route, fallbackReason),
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

`backend` is a host policy. It stays out of syntax, the IR, component fingerprints and author configuration. An omitted value, `auto` and `v3` try Rust/Wasm first and fall back to JavaScript; `v2` starts with JavaScript. To keep Wasm bytes out of a bundle, use `createCompilerV2CompileSession` or `startCompilerV2Worker` from `reactive-md/compiler/v2`. Passing `v2` to the default entry avoids instantiation but leaves the bytes in that bundle.

The shared compiler core lives in [src/compiler/README.md](../../src/compiler/README.md). The [JavaScript front end](../../src/compiler/frontends/javascript/compiler.ts) and the [Wasm front end](../../src/compiler/frontends/wasm/index.ts) provide separate document parsers; Wasm projects syntax records first and delegates unsupported constructs to the shared grammar in the same session. Both paths reuse incremental editing, semantics and snapshot publication.

| Entry | Normal route | Compatibility and limits |
| --- | --- | --- |
| Root SDK, Node, CLI | [One-shot compilation](../../src/local/compilation/compiler.ts) stays synchronous, preserves diagnostics and returns independently mutable results. Default calls with identical source can reuse snapshots. | Cold tests in fresh processes do not use that cache. The CLI compiles once and gives the same document to the HTML and PDF exporters. |
| `compiler/session`, React, SSR | [Session dispatch](../../src/local/compilation/dispatch.ts) selects an implementation per document. `LocalReactiveDocument` accepts `compilerBackend="v2"`. | Server rendering runs synchronously without a Worker. Views that take an existing document do not select a backend again. |
| `compiler`, `compiler/standard` | The [single-pass entry](../../src/compiler/single-pass.ts) uses only the Rust lexical index; its second argument accepts the selection policy. | No checkpoints, transport, React or style dependencies. `scan` is a JavaScript syntax scan and does not produce a final document on its own. |
| With and without Workers | The default `startLocalCompileWorker`, the thread pool and the main thread share the dispatcher. Workers choose their own backend; a main-thread policy cannot replace a caller's Worker script. | Explicit JavaScript Workers and external Wasm use separate bundles. Script failures and Wasm failures are reported separately. No Worker does not mean no Wasm. |
| Editor, Demo | The preview and the private analysis Worker use one engine version and default to V3. | Editor accepts `analysisBackend="v2"`. Demo accepts `?compiler=v2` and switches in the developer panel while retaining drafts and compatible state. |

The [embedded Wasm module](../../src/local/compilation/backend.ts) compiles on demand and uses ABI 9. The module can be reused; linear memory and edit baselines are private to each document. The default never fetches Wasm over the network. The external entry checks the asset digest separately. Loading, initialization and session failures report `wasm-load`, `wasm-init` and `wasm-session`; on a session failure the dispatcher [disposes the failed instance](../../src/compiler/dispatch/wasm-session.ts) and replays the current source in JavaScript. Syntax diagnostics produced by the document are not backend exceptions.

### Selection versus work performed

`backend` reports the choice; `route` reports what ran for a revision. Read `onBackend` for one-shot calls, `stats` on a session or `metrics` in a Worker response. Counting `backend: 'v3'` does not tell how often Rust block records were used.

- `rust-blocks`: Rust emits UTF-16 block records and the [TypeScript projection](../../src/compiler/frontends/wasm/index.ts) builds nodes from the registry, reusing semantics, budgets, diagnostics and IR publication.
- `rust-hybrid` keeps Rust records and delegates isolated lists, quotes, tables, indented paragraphs or inline syntax to the shared parser. Tight nested lists are handled directly by Rust. `stats.wasm.fallbackRegions` lists the half-open UTF-16 ranges and reasons for the revision; `fallbackCodeUnits` sums their lengths. Cross-region references or ambiguous boundaries use the full document grammar.
- `rust-index` uses only the Rust index; blocks are parsed by the shared grammar. Mixed native HTML, context-sensitive syntax, capacity limits and inputs that cannot be projected safely take this route.
- `presentation`, `shared-edit` and `cached` report presentation-only changes, shared incremental edits and cache reuse. Edit timings are not cold-compile measurements.
- `js`: no Rust parse result was used, for example after explicit JS selection, a failure or an early diagnostic. `precompiled` restores a trusted artifact and does not count as a fresh Rust compile.

## Rust/Wasm design

```mermaid
flowchart LR
  Source[Original UTF-16] --> Rust[Rust block parsing and inline scanning]
  Rust --> Arena[Contiguous record arena]
  Arena --> Adapter[TypeScript validation and projection]
  Adapter --> Green[GreenBlock sequence]
  Green --> Pipeline[Semantic graph or static publication]
  Rust -->|Unsupported construct| Shared[Shared compatibility parser]
  Adapter -->|Insufficient context| Shared
  Shared --> Pipeline
  Pipeline --> IR[LocalCompileResult]
```

### Data contract and ownership

- JavaScript writes the original UTF-16 code units once, preserving CR, LF, CRLF, surrogate pairs and unpaired surrogates. Ranges are half-open. Block widths include line endings; node ranges exclude the final line terminator.
- Rust represents blocks and content spans as contiguous fixed-width integer records; strings stay in the input. JavaScript reads the arena once and builds block-relative ranges. The number of cross-language calls does not depend on the number of nodes.
- Each session owns its Wasm instance. Document length is checked before writing; Rust also limits input size and record count. A call can grow linear memory, so the caller reacquires its views afterwards. Published snapshots hold only JavaScript data and outlive later compiles, resets and instance disposal.
- The adapter checks the version, record size, coverage, ranges and reserved fields. Unknown syntax discards the candidate tree and reparses the original source.
- Canonical node IDs use two-pass allocation: lexical nodes such as components and interpolations are reserved first, then Markdown nodes are assigned in postorder. Diagnostics, bindings, table projections and navigation use the same IDs.

### Block boundaries

A paragraph can absorb subsequent plain lines. Indentation, Setext headings, lists, tables, blockquotes, unclosed fences, cross-block reference definitions and tags that require nesting state use the Rust path only when Rust can establish their boundaries. Tags and interpolations inside fences are literal. The registry defines component names, forms and attribute rules; the Rust kernel does not duplicate the default component list.

## How documents reach consumers

The public contract stays `LocalCompileResult`, including the document and diagnostics. The Rust ABI describes internal records, not a new public IR. The runtime handles bindings, expressions, events, state constraints and component lifecycles. Backend selection grants authors no additional script, network or component permissions.

1. **React, DOM and SSR.** Default, explicit JS and V3 are checked for static HTML, readability with JavaScript disabled, hydration and later interaction. Browser previews also cover a real Worker, the main thread, script load failure and disabled Wasm.
2. **Trusted build artifacts.** [Precompiled I/O](../../src/precompiled.ts) checks format, engine, syntax, source, options, component configuration, result integrity and installed contracts, and rejects damaged, oversized or mismatched files. Demo uses the `.rmdc` named in its build manifest and compiles source on a miss. A checksum does not authenticate an author; arbitrary uploaded IR is not a trusted build.
3. **Offline HTML and PDF.** The [HTML exporter](../../src/shareable.ts) keeps the source and a lossless encoding of the complete result in compatible interactive bundles, with the SHA-256 digest pinned in trusted script rather than read from the JSON payload. On verification failure, [offline mounting](../../src/standalone/prepare.ts) recompiles the source before handling state; replacing only the JSON and its own digest cannot force a hit. This is not a signature when the whole HTML file, including its executable script, can be replaced. Static HTML needs no executable script; PDF uses static rendering without client recompilation.
4. **Third-party components.** Registries carry contracts; arbitrary UI code does not run inside the Worker. Tests cover rating controls, nested content, changed constraints, registry switches, Tetris and 2048 state, interactions and offline resources. Hosts supply implementations and permissions.

## Acceptance record (2026-12-13)

Recorded on Windows x64, Node 22.19.0, with local sources and independently installed npm packages: Engine `21b9169`, Editor `4e6613f`, Demo `029b0e4`.

| Area | Result of this run |
| --- | --- |
| Engine, Editor, Demo | 2,992 tests (195 files), 103 tests (15 files) and 233 tests (32 files) passed. Each local working directory was rebuilt. |
| npm boundaries | Actual tarballs installed in independent directories. Checks covered ESM, NodeNext declarations, absent WebAssembly, the lightweight entry graph, JS-only Workers and Editor's private Worker. |
| Parsing and semantics | 5,900 V3 differential checks; 5,592 synchronous public calls matched explicit JS (2,652 block records, 2,705 index, 235 JS). The suites overlap and are not additive coverage. |
| Wasm | 5,742 record checks. Linear memory was 1,179,648 bytes after each of three successive 1,000-edit intervals; this is not process-wide memory. |
| Demo | Full IR, diagnostics and author analysis compared for 26 bilingual Worker examples: 18 block routes and 8 index routes. 24 artifacts restored; 2 produced the expected diagnostics. Development and production modes were checked separately. |
| Browsers | Chromium, Firefox and Playwright WebKit passed default, JS and external entry checks, CSP, ABI, Wasm exceptions, wrong MIME, damaged assets, edit races, SSR hydration and CLI interactive HTML restoration and tamper fallback. WebKit on Windows is not native Safari. |
| Export | CLI offline and static HTML, A4, Letter, pagination, margins and broken images; Demo current state, macros, images, plugins and offline export. No cloud deployment or physical mobile browser tests. |

## Measurements

The tables below record P50 / P95 in ms from newly built packages on one machine, not earlier prototype timings. Percentiles were rounded independently and cannot be added.

### Synchronous public entry

An independent consumer called `compileLocal(source)` from the root entry. The JS group removed WebAssembly before importing; the default group used the bundled front end. Each input ran in 21 fresh processes per group, 252 processes in total. Timing excluded process creation and file reads. The total began at import; the first-call interval ran from import completion to first return and included initialization and publication. Full results, diagnostics, `undefined` and negative zero were compared, and digests and routes were checked outside timing. Both groups loaded the SDK; the JS group did not use a separate stripped-down package.

| Sample (UTF-16 code units) | Actual default route | JS first call | Default first call | JS incl. import | Default incl. import |
| --- | --- | ---: | ---: | ---: | ---: |
| Long Markdown (175,118) | `rust-blocks` | 381.24 / 405.27 | 88.05 / 96.18 | 517.23 / 547.42 | 225.39 / 239.98 |
| Full component set (51,304) | `rust-blocks` | 282.04 / 293.68 | 108.81 / 117.03 | 417.78 / 436.76 | 244.41 / 257.42 |
| Cross-section references (45,222) | `rust-blocks` | 97.28 / 106.14 | 86.19 / 95.73 | 232.15 / 248.15 | 221.59 / 231.18 |
| Demo text (26,109) | `rust-blocks` | 79.62 / 87.67 | 72.15 / 79.55 | 210.38 / 225.29 | 205.48 / 215.73 |
| Table (28,910) | `rust-blocks` | 89.90 / 94.76 | 71.05 / 77.83 | 221.24 / 233.56 | 201.48 / 216.94 |
| HTML compatibility (909) | `rust-index` | 83.46 / 88.69 | 88.80 / 97.10 | 214.05 / 224.23 | 214.00 / 235.53 |

On long Markdown the first-call median improved 4.33× (2.29× including import); the full component set improved 2.59× (1.71× including import). Its default median import time was 135.45 ms, longer than the call itself.

**Compatibility-path counterexample.** A 909-unit mixed HTML and ReactiveMD document cannot use Rust block records. In 61 fresh processes per group, first calls were 77.92 / 83.10 for JS and 83.67 / 87.69 for the default; including import, 198.57 / 205.86 → 203.18 / 210.58. On this short document the index alone does not offset initialization. Hosts that need stable short-HTML cold starts can select JS explicitly; there is no string-specific special case for this sample.

### Incremental sessions

Within one process, each round starts a fresh session. After two warm-up rounds, 21 rounds alternate per group. Both groups load `rating` and `note`, enable strict mode, Markdown line breaks and CSS, and disable author scripts and extended HTML. `compileShared` models internal Worker publication, excluding thread transport, React and paint; a JS session reset on every revision is the reference. Each round has 18, 19 and 18 content-changing edits; same-source hits are separate.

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

Structural edits with cross-section references keep a long tail: default median 13.05 ms, P95 88.16 ms, on the `shared-edit` route. Demo text semantic edits measured 14.6% higher P95 than JS in the 21-round run; a follow-up 101 rounds gave 8.03 / 10.35 → 8.01 / 10.25 for semantics and 8.16 / 11.04 → 7.36 / 9.94 for structure without repeating the difference. Same-source cache P95 rose by less than 0.04 ms on the full component set and cross-section references.

### Demo and browser host

Local Vite preview, Chromium, `sci-fi-theme` example; 21 runs per backend for the source draft and 21 for the precompiled text, 84 fresh pages in total.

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

Faster compilation does not shift page navigation by the same factor: the first edit still creates the editing session, and `requestAnimationFrame` approximates the next frame. The precompiled hit and the draft miss use different text, so their timings are not a speedup comparison.

The independent consumer bundled the same file with embedded and external Wasm; each mode opened 21 new Chromium pages over loopback. The embedded Worker is 433,890 bytes gzipped; the external Worker is 403,529 bytes plus a 21,755-byte compressed Wasm asset. Integrity checks and startup queuing remain part of the external path. Timed intervals overlap and cannot be summed.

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

Install the engine's Node dependencies, Rust's `wasm32-unknown-unknown` target and the Playwright browsers. The browser, PDF and differential scripts run separately; `check` does not include all of them. Set `RMD_V3_CONSUMER` to the `Consumer directory:` path printed by `npm run check`.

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

`benchmark-dispatch.mjs` accepts multiple custom documents. The edit replay expects matching headings, control labels, formulas and reference locations; with the fixtures below, run `node scripts/benchmark-compiler-v3-edits.mjs 21 macro.md mixed.md demo.md` using their paths. The local long documents and raw output are not part of the repository.

| Input | Source SHA-256 | First 16 digits of normalized result SHA-256 |
| --- | --- | --- |
| `long-doc.repaired.md` | `f09ace421484d1e1d6df5582e07693348225612c5bb97217b011c6a4184e75f6` | `e9c0590a513bc4cd` |
| `macro.md` | `743c26824865a70867febb089d6c0c0ef0616dce1f0e2b86fa84a4b71c6c4592` | `4cc9321bfc850cf7` |
| `mixed.md` | `7072d91f151d98a90f12ab24af3f7bdcecaddb69b9601c8e069b8a798656b9bd` | `e5875c05ae88fc87` |
| `demo.md` | `a2a4b9ca9ca35ff85aa2c264bccf2972a174c41b6d29211ac719a48e9f65a80d` | `9d1e577f6d0f093f` |
| `table.md` | `075b16ef486db9708a39e1efbaf42c7471f0d7780b8d5adc91fc05b7e43f9924` | `fc141267167450c4` |
| `html-compat.reactive.md` | `3b202dbfbeb4018ca5fe620357a43c633e0d37817ea5f5bfb7f56069ea0df61d` | `a8a15fca77e6df40` |

Engine package SHA-256: `e051f43cc5173ca1f3b1caf1116d08b7fc4ba98bbb30b7bbe15f92ebf3cb9481`. Editor package SHA-256: `5262a856ba0bb12a2abec6d120ffb3f57ebd9d3fa13cd7c0d1b0228d8a6786f7`. These digests identify the packaged snapshots at the commits above.
