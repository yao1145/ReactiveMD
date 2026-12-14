# ReactiveMD Rust compiler V3: design and benchmarks

**English** · [中文](rust-compiler-v3-ch.md)

**Status.** V3 is now the default. See [Compiler dispatch and end-to-end acceptance](./compiler-v3-architecture-en.md) for current behavior and verification. V3 designates an implementation, not a new RMD syntax revision, component protocol or public IR. The first releases were separate experimental builds; V2 was the default entry point at the time.

The rounds below retain the implementations and results as measured. Use [the dispatch report](./compiler-v3-architecture-en.md) for the current baseline.

## Goals and baseline

Reduce the cost of opening unknown source without losing V2's continuous-edit performance. The initial baseline used five independent Node processes per local sample. Each process read the source, imported `reactive-md/compiler/session`, then called `compileShared` with phase timing enabled. Values are independent column medians, in ms.

| Sample | UTF-16 code units | Import | Parse | Semantics | Publication | Import to return |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Long Markdown | 175118 | 98.3 | 264.8 | 6.7 | 15.8 | 403.1 |
| Mixed components | 51304 | 102.2 | 170.6 | 65.2 | 6.9 | 353.7 |

The long-term target was a median of 50 ms or less for cold import plus first compilation on both samples. Replacing the parser alone would still leave about 100 ms of import time. The next steps were to slim down the synchronous entry point, split optional capabilities and limit the cost of projecting Wasm data into JS. In browsers, measure Wasm download, instantiation, first commit and paint separately.

## Phase 1: connecting Rust to the existing session

```mermaid
flowchart LR
  Source[Original UTF-16] --> Rust[Rust block parsing and inline scanning]
  Rust --> Arena[Contiguous record arena]
  Arena --> Adapter[TypeScript validation and projection]
  Adapter --> Green[GreenBlock sequence]
  Green --> Pipeline[Semantic graph or static publication]
  Rust -->|Unsupported construct| V2[V2 compatibility parser]
  Adapter -->|Insufficient context| V2
  V2 --> Pipeline
  Pipeline --> IR[LocalCompileResult]
```

The first version committed whole documents. Rust recognized whitespace, ATX headings, paragraphs, closed fenced code blocks and candidate components occupying their own line. Plain text referred directly to source ranges. The shared inline parser handled complex markup. The current registry determined component attributes and forms. Experiments reported Rust hits, compatibility fallback and incremental reuse separately so a fallback would not count as a Rust parsing result.

The first compile produced an immutable sequence of blocks that V2 could consume. Initial compilation and subsequent edits shared ID allocation, budgets, the semantic graph, static publication, snapshot copying and error recovery. Later edits reused V2 block checkpoints. Strict mode still returned complete diagnostics for invalid input. Tolerant and streaming modes preserved their existing recovery boundaries. Explicit budgets, embedding policies, observers and custom assemblies initially used the compatibility path.

### Data contract and ownership

- JS writes the original UTF-16 code units once, preserving CR, LF, CRLF, surrogate pairs and unpaired surrogates. Ranges are half-open. Block widths include line endings; node ranges exclude the final line terminator.
- Rust represents blocks and content spans with contiguous, fixed-width integer records. Strings remain in the input. JS reads the arena once and constructs block-relative ranges. The number of cross-language calls does not depend on the number of nodes.
- Each session owns its Wasm instance. Document length is checked before writing; Rust also limits input size and record count. A call can grow linear memory, so the caller reacquires its views afterwards. Published snapshots contain only JS data and outlive subsequent compiles, resets and instance disposal.
- The adapter checks the version, record size, contiguous coverage, ranges and reserved fields. Unknown syntax causes it to discard the candidate tree and reparse the original source. During the experiment, load failures, ABI mismatches and traps were reported directly to callers to help isolate implementation defects.
- Canonical node IDs retain the two-pass allocation rule. Reserve lexical nodes such as components and interpolations first, then assign Markdown nodes in postorder. Diagnostics, bindings, table projections and navigation use those same IDs.

### Determining block boundaries

A paragraph can absorb subsequent plain lines. Indentation, Setext headings, lists, tables, blockquotes, unclosed fences, cross-block reference definitions and tags requiring nesting state are eligible for Rust parsing only when it can establish their boundaries. Within fences, tags and interpolations are literal. The registry defines component names, forms and attribute rules. The Rust kernel does not duplicate the default component list.

## Architecture roadmap at the time

1. **Complete block syntax.** Use fallback frequencies to prioritize multiline blockquotes, lists, GFM tables, nested containers and macros. Track container indentation, fence lengths and tag forms on a stack. Record definitions and dependencies. Remove the first fallback on real long documents and mixed content, then narrow the remaining compatibility work.
2. **Unify inline and block scanning.** Move state machines for escapes, emphasis, links, code spans, interpolation and math to Rust. Record raw ranges and decoded values where necessary. Match V2's budgets for nesting, delimiter searches and table widths. Resolve references at document scope where local resolution is impossible.
3. **Retain the arena across a session.** Store node kinds, block-relative ranges, first-child and next-sibling links and payload indices in segmented arrays. Send replacement ranges and inserted UTF-16 text. Resume at the nearest safe checkpoint and continue until both text and parser state align with the old suffix. Separate stable internal handles from ordered public IDs. Project objects only on demand instead of retaining two complete trees.
4. **Reduce dependencies.** Measure base syntax, component assembly, math, HTML and diagnostic recovery separately. Prepare required capabilities in an asynchronous factory and retain a synchronous compile interface after initialization. Measure cold loads separately from new sessions on an already loaded module.
5. **Schedule semantic work by dependency.** Complete global declarations, version checks, component constraints, budgets and full diagnostics first. Use the existing semantic graph to defer eligible data projections and expression preparation. The public full compiler must still return an independently usable, copyable result.

## Acceptance and rollout criteria

- Compare V2 and V3 nodes, IDs, source ranges, bindings, diagnostics and recovery records field by field on identical inputs. Hit cases need evidence that Rust actually ran. Fallback cases must verify diagnostic locations, budgets and option isolation.
- Replay typing, undo, paragraph splits and joins, table header changes, temporary errors and repairs. Cover old snapshots, concurrent sessions, repeated resets, disposal and alternating source lengths. Track both parse and semantic reuse.
- Alternate both versions in separate processes. Record import, instantiation, copying, parsing, projection, semantics, publication, total time and peak memory. Report hits and fallbacks. For real documents, take at least 20 samples each and report P50, P95 and artifact sizes.
- Before making V3 the default, require zero corpus differences, Rust hits on both real samples, improved cold P50 and P95 and no more than a 5% regression in continuous-edit P95. If initialization or object projection offsets parser gains, keep the experimental entry point and use the phase timings to revise the design.

## Phase 1 implementation and reproduction

Run the following in the engine repository root. Building requires Node 22.12 or later, the project dependencies, stable Rust and the `wasm32-unknown-unknown` standard library. The Rust kernel uses the standard library and builds against `compiler-v3/Cargo.lock`. Normal V2 builds and tests are independent.

```sh
rustup target add wasm32-unknown-unknown
npm run test:compiler-v3
node scripts/benchmark-compiler-v3.mjs 20
```

`npm run build:compiler-v3` emits two experimental entry points, shared JS modules and Wasm under `artifacts/compiler-v3/`. The verification command builds first, then runs differential checks. Both scripts accept additional local documents. The verifier accepts arbitrary source; the benchmark requires a successful compile.

```sh
npm run test:compiler-v3 -- path/to/long.md path/to/components.md
node scripts/benchmark-compiler-v3.mjs 20 path/to/long.md path/to/components.md
```

From a Node ESM module in the repository root, create an experimental session directly. Hosts can reuse a `WebAssembly.Module` across documents; each document owns a separate session.

```js
import { readFileSync } from 'node:fs';
import { createCompilerV3Session } from './artifacts/compiler-v3/compiler-v3.js';

const wasm = new WebAssembly.Module(readFileSync('./artifacts/compiler-v3/compiler-v3.wasm'));
const session = createCompilerV3Session(wasm);
try {
  const first = session.compileShared('# Heading\n\nFirst\n\nSecond\n\nThird');
  const edited = session.compileShared('# Heading\n\nFirst\n\nSecond!\n\nThird');
  console.log(first.ok, edited.ok, session.backendStats, session.stats);
} finally {
  session.dispose();
}
```

`backendStats` accumulates initial parse decisions per session. `accepted` means that the adapter used Rust block records; complex inline syntax can still use the shared parser. Fallback counters distinguish `context` (more document context needed), `fence` (unsupported boundary or info string), `capacity` (record or node budget exceeded), and `projection` (unconfirmed inline or component structure). Recovery, streaming and special configurations may bypass the experimental path entirely. Inspect `session.stats` for cache hits and edits that reuse checkpoints.

### First measurements (2026-12-12)

Node 22.19.0, Rust 1.100.1, 24,473-byte Wasm artifact. Both entries came from the same Vite build. The benchmark alternated fresh Node processes, 20 per version per row. Timing began at import and ended when `compileShared` returned, including reading, compiling and instantiating Wasm. Source was read first. Values are in ms. The earlier historical baseline used the published package; compare only within each row here.

| Document | V3 route | Parse P50, V2 → V3 | Total P50, V2 → V3 | Total P95, V2 → V3 |
| --- | --- | ---: | ---: | ---: |
| Synthetic headings and prose, 165688 code units | Hit | 13.85 → 9.61 | 95.67 → 94.90 | 101.24 → 99.07 |
| Long Markdown | context fallback | 262.24 → 264.69 | 368.50 → 372.20 | 451.98 → 408.80 |
| Mixed components | context fallback | 163.91 → 167.52 | 305.29 → 310.55 | 360.26 → 372.92 |

On synthetic prose, median parsing time fell by 4.24 ms. Cold import still took 65.90 ms and session initialization 2.17 ms. Median total time on the two real inputs increased by 3.70 and 5.26 ms. The next priorities were blockquotes, GFM tables and lists, recording the first unsupported construct and reducing synchronous entry dependencies. Input copying, Rust scanning and JS projection were still combined in the parse timing and needed separate measurements.

The 247 differential comparisons included two local documents, seeded combinations and continuous edits. Coverage included source ranges, complete results, error repair, isolation between sessions, memory growth, older snapshots and budget fallback. Real-document hits and the continuous-edit acceptance criteria above were still outstanding.

## Round 2: reference scope and the cold entry point (2026-12-12)

The experimental session and one-shot entry point shared ABI 3. Rebuild JS and Wasm together when upgrading. Use `createCompilerV3Session` for continuous edits. For first compilation, asynchronously import `compileColdV3` from `artifacts/compiler-v3/compiler-v3-cold.js`. The default release entry point was still V2. The ABI 3, 5 and 6 measurements below are historical experiments, not results for the current published default.

- Rust recorded standalone definitions, indented code, nested blockquotes of equal depth, whole-cell interpolations and display math delimited by `\[...\]`. The adapter checked the block, label and title of each definition and handled full, collapsed and shortcut links and reference images. Footnotes, definitions inside containers or lists, and other uncertain scopes returned to the full grammar. Definition edits rechecked document-level dependencies.
- The cold entry generated postorder IDs directly for ordinary headings and prose. Reactive tables did not need the row index used for subsequent edits. The default assembly used semantic keys generated by the same build. Nodes proven to be exclusive to this compile became plain objects after semantic validation. Results involving declarations, macros, diagnostics or node replacements retained general publication. Identical formulas that passed display checks reused validation results only for that compile.
- With five additional long inputs, `npm run test:compiler-v3` performed 1,087 differential and editing checks covering source ranges, diagnostics, previous snapshots, strict and tolerant modes. Of 74 repository examples, the number accepting Rust block records rose from 59 to 64. The other 10 used shared syntax, including external components, unknown-tag diagnostics, HTML compatibility and theme fixtures. The verifier lists these files. A hit means block records were used; inline parsing and semantic validation remain shared.

### Cold compilation comparison

Windows, Node 22.19.0, Rust 1.100.1. Each cell reports P50 / P95 in ms, with 21 fresh Node processes per input per version in alternating order. The source was read first. Timing included first import, Wasm loading and instantiation, dynamic assembly and full IR publication, but not rendering. After timing, the benchmark compared digests of each complete result, including diagnostics. Main was local commit `38449a3`. Workspace V2 included existing uncommitted optimizations. Original V3 was the saved experimental build from before these changes. A guard for definitions inside lists was added after the 21 rounds. Three further runs per version and input on the final build confirmed matching digests and routes.

| Document (UTF-16 code units) | Main | Workspace V2 | Original V3 | This V3 build |
| --- | ---: | ---: | ---: | ---: |
| 19 component types with cross-section references (45,222) | 193.49 / 266.11 | 214.89 / 299.80 | 224.13 / 315.24 | 162.63 / 208.54 |
| Local full component set (51,304) | 434.44 / 528.17 | 425.06 / 537.08 | 169.46 / 214.63 | 172.84 / 225.23 |
| Mixed, no references (18,142) | 127.56 / 194.15 | 136.47 / 204.94 | 105.46 / 164.99 | 99.39 / 159.15 |
| 1,000-row reactive table (28,910) | 146.02 / 206.47 | 157.98 / 256.47 | 119.64 / 179.38 | 93.90 / 129.88 |
| Local long Markdown (175,118) | 479.96 / 755.51 | 480.89 / 718.76 | 40.64 / 61.91 | 45.25 / 75.53 |
| Generated headings and prose (165,688) | 145.01 / 179.28 | 153.55 / 196.06 | 26.87 / 32.43 | 28.22 / 37.37 |

`compileMs` excludes first import and initialization but includes dynamic assembly performed during the call. V2 did more work at import, so this metric alone omits part of its cost.

| Document (UTF-16 code units) | Main | Workspace V2 | Original V3 | This V3 build |
| --- | ---: | ---: | ---: | ---: |
| 19 component types with cross-section references (45,222) | 97.86 / 125.01 | 113.55 / 162.60 | 216.60 / 308.53 | 149.01 / 196.11 |
| Local full component set (51,304) | 350.52 / 420.86 | 335.87 / 428.61 | 164.16 / 207.06 | 164.14 / 206.72 |
| Mixed, no references (18,142) | 54.56 / 88.58 | 61.19 / 96.50 | 100.25 / 154.36 | 90.67 / 145.68 |
| 1,000-row reactive table (28,910) | 64.71 / 84.33 | 72.62 / 121.72 | 114.03 / 171.18 | 83.29 / 112.74 |
| Local long Markdown (175,118) | 403.30 / 642.42 | 392.90 / 610.11 | 35.04 / 54.02 | 34.27 / 61.57 |
| Generated headings and prose (165,688) | 46.50 / 59.62 | 44.55 / 66.87 | 20.61 / 24.84 | 16.56 / 22.80 |

On long Markdown, P50 including loading improved by 10.61× over main, but original V3 had already reached that level and total time actually rose in this round. The cross-section reference case was only 1.19× faster than main and 1.38× faster than original V3. Median dynamic assembly, semantics, parsing and publication were 62.23, 57.65, 25.37 and 3.14 ms. A 10× gain would require a median of about 19.35 ms overall. The next priorities were splitting the default assembly and math dependencies and combining semantic traversals. Do not add phase percentiles.

### Reproduction

Optionally set `RMD_V3_BASELINE_DIR` to the saved experimental build and `RMD_V2_MAIN_DIR` to a main build with matching flags. Set `RMD_V3_JSON=1` to emit per-document percentile JSON. The following commands reproduce the mixed and reactive-table fixtures generated in the repository. Supply the two local documents separately.

```sh
npm run build:compiler-v3
node scripts/benchmark-mixed-v2-cold.mjs --cases=interactive-with-references-26 --fixture-out=artifacts/mixed-refs.md
node scripts/benchmark-mixed-v2-cold.mjs --cases=reactive-table-1000 --fixture-out=artifacts/table-1000.md
node scripts/benchmark-mixed-v2-cold.mjs --cases=interactive-mixed --fixture-out=artifacts/mixed.md
node scripts/benchmark-compiler-v3.mjs 21 artifacts/mixed-refs.md artifacts/table-1000.md artifacts/mixed.md
```

## Round 3: cold compilation of long interactive documents (2026-12-12, ABI 5)

Rebuild both Wasm and JS. Rust recorded tag names, attributes, quoted interpolations and bodies between tags on the same line in one UTF-16 input. The adapter validated record ranges, duplicate keys, context and component shape. Attributes containing entities and complex bodies still used the existing parser. The cold path emitted final nodes and postorder IDs per block without retaining editing checkpoints.

The build generated a registry, binding rules, reserved names and dependency metadata from the default assembly and verified a JSON round trip. Required definitions were recursively frozen only at publication or when entering general semantics. Simple math passed display checks when provable within a bounded grammar and budget. Otherwise the original validator ran. Rewritten macros were checked again.

Distinguish the syntax field `route` from `semanticRoute`. An `accepted` syntax route only means Rust block records were used, not that Rust ran the entire pipeline:
- `direct`: TypeScript produced bindings, dependencies, table shapes, validation and the full IR within a restricted grammar under the default configuration. Uncertain attributes, scope, budgets or configuration discarded this candidate and let general semantics produce diagnostics.
- `shared`: general semantics, including macros, declarations and special components. `session` used the compatibility session; `static` represented documents without interactive semantics.

Including five long documents, 1,907 differential and edit checks covered quotes, entities, interpolation and CRLF boundaries. Rust block records were accepted on 64 of 74 examples. The other 10 still needed shared syntax, so this was not independent full coverage.

### Fresh processes in the same round

Same machine and method as round 2. Each cell reports P50 / P95 (ms), 21 samples per input and version. Main was `38449a3` and previous V3 was `c4a6a73`. The new build excluded unrelated workspace changes. For each sample on both inputs, SHA-256 digests of the full IR and diagnostics matched. Timing includes compilation and publication only, not rendering.

| Input and interval | Main | Previous V3 | This V3 build | Relative to main |
| --- | ---: | ---: | ---: | ---: |
| Cross-section references, 45,222, including loading, direct | 154.77 / 178.16 | 118.10 / 139.51 | 27.34 / 31.56 | 5.66× / 5.65× |
| Cross-section references, 45,222, compile only | 80.55 / 91.70 | 112.77 / 131.75 | 21.00 / 25.01 | 3.84× / 3.67× |
| Full component set, 51,304, including loading, shared | 377.32 / 491.55 | 164.04 / 175.82 | 90.50 / 109.78 | 4.17× / 4.48× |
| Full component set, 51,304, compile only | 301.62 / 388.92 | 157.82 / 171.00 | 85.19 / 100.68 | 3.54× / 3.86× |

**Neither long input reached 10×.** On the cross-section input the median projection and semantic times were 8.55 and 7.78 ms. Setting either one to zero in the same samples still gave medians including loading of 18.77 or 19.52 ms, above the 15.48 ms target. The full component set spent a median of 49.72 ms on semantics and 16.72 ms on assembly. Even zero semantic cost would leave an overall median of 39.90 ms, above the 37.73 ms target. This arithmetic assumes all other work stays constant; these are not measured compilation times.

Reuse the previous fixtures and baseline directories. Set `RMD_V3_TARGETS_ONLY=1` and run `node scripts/benchmark-compiler-v3.mjs 21 artifacts/mixed-refs.md <local-full-component-document>`. Use `RMD_V3_CURRENT_DIR` to point to a complete candidate build. The second input is not a repository fixture. Substituting another document does not give a directly comparable result.

## Round 4: planning component subtrees (2026-12-12, ABI 6)

Rebuild JS and Wasm. On large documents the adapter marked component forms using the actual default registry. Within the same record arena Rust planned subtrees that it could prove closed. It emitted lexical-first postorder IDs, descendant boundaries and source ranges as fixed-size numeric records rather than JSON. Top-level Markdown and references retained their original scope. The host allocated final objects directly, avoiding a copy of the intermediate editing representation. If planning failed it read the original block records, reacquiring views after memory growth. A parent with one child and no dependencies of its own reused the child's frozen dependency array.

These P50 / P95 values (ms) come from 21 fresh processes per group in a new paired round using the previous method and baselines. Compare within the round only. For the cross-section input, `planned=1` and `semanticRoute=direct` mean Rust planning and direct TypeScript publication. Macros and complex semantics in the full component set still used `shared` and were not counted as planned or direct. All 1,921 differential and editing checks passed. A further 1,280 long-input variants, including 506 planned direct cases and 565 shared semantic cases, matched on complete results.

| Input and interval | Main | Previous V3 | This V3 build | Relative to main |
| --- | ---: | ---: | ---: | ---: |
| Cross-section references, 45,222, including loading | 141.62 / 175.07 | 107.18 / 130.78 | 23.13 / 27.24 | 6.12× / 6.43× |
| Cross-section references, 45,222, compile only | 71.11 / 86.88 | 102.18 / 124.39 | 17.66 / 20.35 | 4.03× / 4.27× |
| Full component set, 51,304, including loading | 316.98 / 410.51 | 131.40 / 181.44 | 74.88 / 105.95 | 4.23× / 3.87× |
| Full component set, 51,304, compile only | 251.75 / 327.71 | 126.61 / 175.36 | 70.14 / 100.15 | 3.59× / 3.27× |

To reach 10× including loading, these documents would need 14.16 / 17.51 ms and 31.70 / 41.05 ms respectively. Even with semantic time set to zero, the current P50 values including loading would be 17.67 and 34.15 ms. Compilation-only targets are tighter: 7.11 / 8.69 and 25.18 / 32.77 ms. Entry assembly, projection and semantics all need improvement. Do not mix edit timings, cache hits or rendering into these metrics.

## Reading and precompilation

See [Progressive first-screen rendering and precompiled documents](./progressive-precompiled-en.md). Both features are independent of the Rust cold compiler and are excluded from the speedups above.

- [x] Progressive first-screen rendering. Build a global declaration index, then prepare visible blocks and their dependency closure first. Handle scroll targets, interaction activation, printing and complete export afterwards.
- [x] Precompiled document format. Define persisted IR, version negotiation, source and configuration digests, registry validation, damage detection and rebuilding on invalidation. The internal Wasm record arena lives for a single parse.
