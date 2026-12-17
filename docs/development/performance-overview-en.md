# Performance optimization and current measurement overview

**English** · [中文](performance-overview-ch.md)

Re-tested 2026-12-17 on ReactiveMD 0.11.2 at `5fb5cbd` (current `main`). The compiler, block, parser, session, row, Worker, memory, protocol and runtime-stage results below come from that full matrix and are compared with the 2026-12-06 full matrix on 0.10.0 (`e50fb09`). [Continuous control-label edits](#continuous-control-label-edits), the [cold-start and runtime follow-up](#cold-start-and-runtime-follow-up) and the [targeted e50fb09 A/B](#targeted-ab-for-e50fb09-same-source-cache-and-render-path) remain the 2026-12-06 records. The 2026-10-29 records cover the full CM6 editor and production React profiling in the editor and demo repositories.

## 1. Direction and outcome of each optimization round

The records below are as of each optimization. Cold compilation, steady-state editing and input-to-frame opportunity use different bases, so these numbers cannot be chained into a single speedup ratio. The current full matrix and the targeted re-measurements are in parts two and three.


| Commit | Direction | Optimization outcome at the time and basis |
| --- | --- | --- |
| ea80662 | Ordinary paragraphs produce a LocalNode directly; Markdown without replacements reuses the first-pass AST, avoiding duplicate parsing and per-character mapping | Relative to df59896, first compilation of 5000 ordinary paragraphs 517.4 → 87.0 ms; 100k paragraphs rejected under the default budget 16339.7 → 29.9 ms, peak RSS 1003.8 → 69.4 MiB; after raising the budget to 250k nodes, successful compilation 19918.7 → 2297.8 ms. All are first calls in an independent Node process. |
| 6ac6916 | Added a block-level incremental session that locates changes with Lezer TreeFragment and keeps unmodified blocks; wired into the Worker, fallback compilation and React component | Full and incremental measured as pairs in the same build, 3 warmups and 15 measurements. A 600-section article 1030.09 → 30.65 ms, compiling only 1 block and reusing 1799; 5000 ordinary paragraphs 60.20 → 15.99 ms. Establishing a session for the first time has additional cost. |
| fb05509 | Deferred block-cache rebuilds during consecutive component-context changes; fast scanning for simple lists and tables; fewer copies of private results | Compared against the production package saved before the change. 100-item list session edit 15.08 → 5.70 ms, 200×4 table 30.78 → 10.82 ms (21 measurements); of 200 consecutive context changes the last 199 build no index, and restoring the body builds one. |
| 658a3b6 | Contiguous range mapping and shared row index; per-block fast/general dispatch; direct node production and upfront budgets; parse and semantic caches; shared results, bidirectional Worker patches, runtime reuse and cancellable idle preparation | Relative to fb05509, inside a container a 256k-indented long line 9846.93 → 25.09 ms, 80 mixed blocks 82.21 → 39.61 ms. Browser component-context Worker 80 → 60 ms, body 29 → 11 ms. The dynamic list preview regressed once from 394.3 to 503.5 ms; patches for huge lists and tables are still close to full results. |
| 047b547 | 20 ms Demo debounce; retained preview and runtime, stable highlighting and reference keys; later top-level paragraphs use content-visibility:auto | Relative to the production package and Demo snapshot saved before that round's change, the old full editor's input-to-frame opportunity: 800 dynamic paragraphs 705.5 → 182.5 ms; 2400 paragraphs 2401.9 → 644.6 ms; 1000-row dynamic table 837.1 → 446.3 ms (median, 15 samples). The baseline already includes earlier optimizations and is not the original fb05509. |
| f7a7ab8 | Introduced CM6 and made it the Demo default; source creates DOM per viewport; shared Worker author analysis; fixed const/computed and HTML syntax highlighting, restored the old color scheme | Two editors on the same prototype package: 800 paragraphs input-to-frame opportunity 93.7 → 15.0 ms, source DOM 4015 → 294; 2400 paragraphs 301.7 → 24.0 ms, DOM 12015 → 294; 1000-row dynamic table 223.8 → 16.5 ms. These are prototype records; this round re-measured through the single CM6 entry point. |
| 4a8f1ea | The previous-block row plan avoids the 512-entry LRU order scan on eviction; keeps unmodified row IDs and objects, updating ranges on shifts; sends a full success result instead of an unprofitable patch; copies short strings in caches; removed the old textarea source editor | A/B, real preview DOM, cache memory and the CM6 full matrix are below. /editor and /editor/codemirror share components, styles and runtime; the old textareaRef/getTextarea are removed, and the document form textarea remains supported. |
| 2026-10-29 round (based on 4a8f1ea) | Simple dynamic rows reuse the validated placeholder plan, and the first-pass masking scan also skips Markdown inside expressions; deep node traversal, snapshot publishing, dependency summaries, runtime and view indexing use explicit stacks; negotiated flat result transfer; deep single-child container chains use fewer React memo wrappers | Compilation and preview comparisons for dynamic lists and tables are in the targeted re-measurement. Real Edge passed compilation and transfer of 1000-level references, lists and mixed nesting, and deep preview edits preserve parameter 13; 1001-level Markdown is rejected by budget. |
| e50fb09 | Default `compileLocal` reuses a same-source snapshot for the default assembly while each call still receives independent plain data; isolated prose edits take a fast path; render nodes and patch transport reduce allocation | Compared with the pre-change build on the same machine: same-source article-600 413.5 → 25.0 ms, controls-1000 282.5 → 10.6 ms; fresh-revision article-600 402.8 → 323.9 ms, table-1000 99.9 → 78.8 ms. In the browser fixture, 20000-row table pagination to DOM commit 42.4 → 6.7 ms and 100-section article binding updates 45.2 → 15.4 ms. |
| 0.11.x line (through `5fb5cbd`) | Checkpoint compiler replaces the JavaScript compiler; the Rust/Wasm V3 front end becomes the default; publication snapshots and verified edit checkpoints are reused; translated Worker subtrees and the compiled session survive unrelated edits; chart and gallery layout is deferred | Re-measured by the 2026-12-17 full matrix against the 2026-12-06 `e50fb09` matrix: full compilation of a 600-section article 12.42 → 5.36 ms and of a raised 2000-section article 1061.32 → 50.14 ms; incremental article-600 edit 49.08 → 14.82 ms; table-500 shift Worker 91.46 → 3.29 ms; `render:final` 15.1 → 5.9 ms. Over-budget paragraph rejection and Markdown nesting past 1500 levels got slower; see the limits below. |


The 2026-10-29 round also confirmed a cache retention problem: short row strings could indirectly reference the old full text. Before the fix, for the same 1000-item list, the post-GC heap grew from 23.52 to 27.54 MiB between edits 100 and 200; after copying cache keys and inline token text, an independent re-measurement gave 20.26 → 20.34 MiB. A formal 500-edit long-row measurement follows below.

The historical implementation basis includes Lezer's incremental fragments, GFM container rules and CM6 viewport management; these approaches fall back conservatively according to current semantics. Reference definitions, footnotes, HTML, BOM, declaration or container context changes and code delimiter changes can still trigger a full compilation. The 2026-10-29 round brought simple dynamic interpolation rows into the fast path; links, escapes, nesting and complex inline formatting continue to fall back per block.

## 2. Compiler V3 default (2026-12-13)

Compiler V3 is the default in the 0.11.0 line. Dispatch tries the Rust/Wasm front end first and falls back to the JavaScript front end; both return the same `LocalCompileResult` and share the TypeScript semantics, diagnostics and reactive runtime. Backend selection remains a host policy and stays out of syntax, IR, component fingerprints and author configuration. A session reports the actual route (`rust-blocks`, `rust-index`, `shared-edit`, `cached` or `js`), so the selected backend and a Rust parse are separate facts.

These pre-release candidate measurements were recorded on 2026-12-13:

| Measurement | JavaScript | V3 default | Basis |
| --- | ---: | ---: | --- |
| Source-draft compile, P50 | 56.0 ms | 22.0 ms | Demo production preview, Chromium, `sci-fi-theme`, 21 samples per cell |
| Sustained edit to DOM, P95 | 23.3 ms | 17.9 ms | Same run, 20 subsequent title edits |
| Precompiled artifact restore, P50 | 5.0 ms | 6.0 ms | Same run, `.rmdc` hit; both paths restore without parsing |

Precompiled restore stays at 5–6 ms and is not a speedup item. The Node cold-start record from 2026-12-06 (`e50fb09` baseline, default assembly, 5,000 independent controls) adds the runtime side: first compile 1,069.0 → 449.4 ms and a single write 9.5108 → 0.0033 ms.

The dispatch rules, Rust/Wasm design and acceptance record are in [Compiler V3: architecture, dispatch and acceptance](compiler-v3-en.md). The 2026-12-17 full matrix in part three re-measures the default line on 0.11.2. The numbers in this section come from pre-release candidates and keep the bases stated above; they do not form a single end-to-end speedup ratio.

## 3. Current compilation and rendering performance overview

### Measurement conditions and coverage

Node v22.19.0, Intel(R) Core(TM) Ultra 5 125H, Windows x64. Node stress scenarios use independent processes with a 1 GiB old-generation cap; the browser fixture is Chromium 135.0.3179.66 through Playwright's Edge channel in headless mode at a 1440×1000 viewport. Daily development processes remain running on the machine; power policy and CPU frequency were not pinned. Performance scripts run serially. This round was re-run on 2026-12-17 on the same machine as the 2026-12-06 round; one full matrix was run and the tables use that pass. The build is package version 0.11.2 at commit `5fb5cbd`. Stages that depend on the demo or editor repositories (`render`, `cm6`) or need a saved baseline package (`rows-before`, `editing`, `editing-dynamic`) were not included.

Since `e50fb09`, the default `compileLocal(source)` path keeps the last successful default-assembly result and returns an independent plain-data copy when the source repeats. Compiler steady-state medians therefore measure that cached repeat path, while the first column is a cold call in a new process. The targeted A/B below records fresh-revision costs separately.

Typically 3 warmups and 15 measurements; the long-line and dedicated over-budget cases use 5/3, and the independent browser Worker uses 2 warmups and 5 measurements; the summary data is authoritative. P95 uses the nearest rank, which equals the maximum sample at 15 samples and is used only to observe the tail. First calls, public snapshot copies, shared Worker results and main-thread rendering are recorded separately.

RSS is the process high-water mark and includes Node, modules, input and temporary objects; the post-GC heap is the retained amount, and the two are not interchangeable. JSON UTF-8 message size is an estimate; structured-clone cost is measured separately. Input-to-preview ends at the second requestAnimationFrame frame opportunity after commit; CDP Paint is a paint-phase event, and neither indicates GPU display completion. React phases overlap and cannot be summed.

### Cold-start and runtime follow-up

*Recorded on 2026-12-06 against the `e50fb09` baseline; not re-run in the 2026-12-17 matrix.*

The first compile of 5,000 independent controls took 449.4 ms, down from 1,069.0 ms (2.38×). A write in that fixture took about 3.3 µs, 2,923.7× faster than before. Writing and reading a full snapshot took 2.33 ms (7.4×). The 100-section browser view went from 347.7 to 290.1 ms through first layout (1.20×). The [benchmark results](../../benchmarks/performance-cold-runtime-2026-12-06.json) contain all cases and percentiles.

Both builds use the default assembly. The parser emits standalone block components directly when Markdown would only unwrap their placeholders. The runtime validates a single binding write before updating private state and builds a frozen snapshot on the first read of each revision. React reuses subtree reset tokens across value writes, including in views that subscribe to the whole document because they contain footnotes or validation.

#### Node cold start and writes

Each first compile starts in a new process after importing the production package. The 15 samples per build and fixture alternate build order. Import, the first `compileLocal()` call and `createLocalRuntime()` have separate timers.

| Fixture | Import median (ms) | First compile median (ms) | Runtime creation median (ms) |
| --- | ---: | ---: | ---: |
| 10,000 characters of plain text | 203.7 → 183.9 | 19.9 → 20.5 | 4.5 → 3.5 |
| 100-section article | 207.0 → 181.2 | 130.8 → 130.1 | 5.4 → 4.7 |
| 600-section article | 215.9 → 193.6 | 430.4 → 419.0 | 10.7 → 7.7 |
| 1,000 independent controls | 206.7 → 194.1 | 316.3 → 148.5 | 7.5 → 6.3 |
| 5,000 independent controls | 224.7 → 196.6 | 1069.0 → 449.4 | 31.2 → 31.3 |
| 1,000-row interpolated table | 262.3 → 229.3 | 201.5 → 198.0 | 7.9 → 6.6 |

The write tests change one slider 100 times per sample with a no-op subscriber. The write-plus-snapshot case reads the new state after each write and has its own warmup.

| Fixture | Operation | Median / P95 per operation (ms) | Median speedup |
| --- | --- | ---: | ---: |
| 1,000 independent controls | Write | 0.0328 / 0.0620 → 0.0027 / 0.0058 | 12.3× |
| 1,000 independent controls | Write and read snapshot | 0.0249 / 0.0393 → 0.0052 / 0.0312 | 4.8× |
| 5,000 independent controls | Write | 9.5108 / 18.8098 → 0.0033 / 0.0067 | 2923.7× |
| 5,000 independent controls | Write and read snapshot | 17.3104 / 22.4965 → 2.3304 / 3.1185 | 7.4× |

#### Browser startup and rendering

The Vite fixture loads the built libraries in headless Edge. Startup measures the first compile, runtime creation, React mount through DOM commit and forced layout of a 100-section article on 15 new pages per build. Timing starts after module loading and ends before paint. The two builds run serially, so startup differences include variation in machine load.

| First-view phase | Baseline median / P95 (ms) | Candidate median / P95 (ms) |
| --- | ---: | ---: |
| First compile | 124.7 / 139.9 | 105.4 / 129.9 |
| Runtime creation | 4.8 / 5.9 | 3.9 / 5.8 |
| React mount through DOM commit | 164.7 / 195.0 | 135.5 / 163.7 |
| Forced layout | 55.8 / 82.6 | 44.1 / 96.0 |
| Compile through layout | 347.7 / 388.4 | 290.1 / 351.0 |

Mounted updates use five warmups and 25 measurements per pass. The combined time sums React commit and forced layout per sample. The runtime write has a separate timer.

| Mounted update | Runtime write median (ms) | DOM commit median (ms) | Layout median (ms) | Commit + layout median / P95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| Article binding update | 0.2 → 0.2 | 7.8 → 7.6 | 1.1 → 1.0 | 8.8 / 10.2 → 8.6 / 10.7 |
| Article binding update with plot | 0.2 → 0.2 | 16.0 → 17.5 | 1.9 → 1.8 | 18.1 / 38.5 → 19.3 / 24.5 |
| Independent write beside a 3,000-item list with footnotes | 0.1 → 0.1 | 11.8 → 4.9 | 1.1 → 1.0 | 12.9 / 13.6 → 5.9 / 7.1 |
| Write reaching 10 interpolated tables | 0.1 → 0.1 | 38.5 → 38.6 | 2.4 → 2.4 | 42.1 / 55.3 → 41.3 / 49.8 |
| Write reaching four charts | 0.1 → 0.1 | 38.1 → 27.7 | 1.1 → 0.9 | 39.4 / 43.0 → 28.6 / 33.5 |

DOM commit for the static list update went from 11.8 to 4.9 ms. The article update with a plot took 19.3 ms through layout, up from 18.1 ms, while its P95 fell from 38.5 to 24.5 ms. React mount and browser layout account for most of the measured first-view time.

#### Reproducing the follow-up

To reproduce, save the baseline's `dist-library` before building the candidate. Run these commands serially from the repository root.

```powershell
node scripts/benchmark-cold-runtime.mjs --baseline artifacts/perf-cold-runtime/baseline/reactive-md.js --output artifacts/perf-cold-runtime/node-ab.json
node scripts/benchmark-stages.mjs --library artifacts/perf-cold-runtime/baseline --startup-samples 15 --iterations 25 --output artifacts/perf-cold-runtime/browser-before.json
node scripts/benchmark-stages.mjs --library dist-library --startup-samples 15 --iterations 25 --output artifacts/perf-cold-runtime/browser-after.json
```

### Continuous control-label edits

*Recorded on 2026-12-06 against `99c2b82`; not re-run in the 2026-12-17 matrix.*

A clean document of standalone, independently bound sliders and number controls can reuse its validated bindings when an edit changes only a plain-text label. The compiler keeps node IDs and updates affected source ranges. The runtime retains control values, and React updates only the labels that changed. Source navigation remains available by updating the DOM location markers for shifted controls. Structural edits and edits to bindings, limits or initial values use the regular compiler and runtime update paths.

The production browser fixture edits the label at the midpoint of a mounted document. Equal-length edits replace a three-digit suffix. Growing edits insert one character per revision, shifting all later ranges. Each build uses five warmups and 15 measured edits per case. The Worker case includes transport and patch application in its total. The fixture checks the new label, control count, retained value, focus and DOM identity after each revision. With source navigation enabled, it also checks the range of the last control and the click-to-source target.

| Fixture | Compile median (ms) | React through DOM commit median (ms) | Source through layout median (ms) | Source through layout speedup |
| --- | ---: | ---: | ---: | ---: |
| 1,000 sliders, equal-length label | 62.9 → 0.1 | 10.1 → 1.6 | 84.2 → 2.8 | 30.1× |
| 1,000 sliders, growing label | 79.1 → 0.1 | 177.7 → 1.3 | 270.4 → 2.3 | 117.6× |
| 5,000 sliders, equal-length label | 312.6 → 0.3 | 38.9 → 4.3 | 414.3 → 14.5 | 28.6× |
| 5,000 sliders, growing label | 364.8 → 0.7 | 866.8 → 4.4 | 1317.3 → 14.9 | 88.4× |
| 5,000 sliders, growing label with navigation | 331.3 → 0.7 | 797.3 → 22.9 | 1210.0 → 32.4 | 37.3× |
| 5,000 sliders, growing label with navigation via Worker | 349.0 → 1.0 | 904.1 → 20.6 | 1336.8 → 103.0 | 13.0× |

For growing labels, compilation fell to 0.1–1.0 ms and DOM commit to 1.3–22.9 ms across the five fixtures, including source navigation and the Worker path. Equal-length replacements improved DOM commit speed by 6.3× at 1,000 controls and 9.0× at 5,000 controls. The Worker completed all 15 measured edits using patches: compile time fell to 1 ms and DOM commit time to 20.6 ms, while dispatch through patch application took 72.0 ms, 13.0× over the full path. The [benchmark summary](../../benchmarks/performance-control-edits-2026-12-06.json) includes P95, runtime adoption and layout.

```powershell
node scripts/benchmark-control-edits.mjs --baseline artifacts/perf-control-edits/baseline
```

The baseline directory is a saved `dist-library` built at `99c2b82`. Build the candidate to `dist-library` before running the comparison. Timing starts with the ready-to-compile source and ends after forced layout. Editor input, debounce and paint are outside this interval.

### Targeted A/B for e50fb09: same-source cache and render path

*Recorded on 2026-12-06; not re-run in the 2026-12-17 matrix.*

The baseline is the production build saved before `e50fb09`; both builds ran on the same machine. Node cases use 3 warmups and 15 measurements. Same-source compiles the identical fixture repeatedly; fresh-revision appends a new revision marker to every source. Browser cases use the Vite fixture described under runtime updates. Raw results are in `artifacts/perf-20x/`; condensed values are in `benchmarks/performance-overview-2026-12-06.json` under `targetedAB`.

| Scenario | Same-source median / P95 ms: before → after | Fresh-revision median / P95 ms: before → after |
| --- | --- | --- |
| article-100 | 31.17 / 57.39 → 1.97 / 3.87 | 65.09 / 71.27 → 54.03 / 61.44 |
| article-600 | 413.49 / 552.03 → 24.95 / 39.87 | 402.85 / 578.76 → 323.87 / 421.92 |
| controls-1000 | 282.45 / 370.64 → 10.62 / 15.18 | 290.08 / 434.90 → 281.24 / 403.52 |
| formatted-paragraphs-1000 | 291.08 / 430.92 → 17.07 / 24.65 | 301.73 / 455.98 → 271.04 / 398.86 |
| table-1000 | 105.09 / 185.50 → 14.51 / 22.06 | 99.88 / 182.39 → 78.80 / 126.10 |

| Browser case | Median / P95 ms: before → after |
| --- | --- |
| table-1000 pagination including layout | 8.7 / 17.7 → 4.8 / 6.4 |
| table-1000 pagination to DOM commit | 6.7 / 13.5 → 3.6 / 4.9 |
| table-1500 pagination including layout | 7.3 / 16.0 → 5.0 / 6.4 |
| table-1500 pagination to DOM commit | 5.9 / 12.4 → 3.7 / 5.1 |
| table-20000 pagination including layout | 46.2 / 51.0 → 9.8 / 13.1 |
| table-20000 pagination to DOM commit | 42.4 / 46.8 → 6.7 / 9.2 |
| article binding updates including layout | 48.6 / 61.9 → 19.5 / 21.3 |
| article binding updates to DOM commit | 45.2 / 58.6 → 15.4 / 17.2 |

### Targeted re-measurement from 2026-10-29: dynamic rows and deep nesting (historical, not re-run)

The baseline is the `4a8f1ea` production package saved at the start of that round, and post-change data comes from that round's final build; code hashes and condensed results are in `benchmarks/dynamic-depth-2026-10-29.json`. That round re-measured dynamic lists, dynamic tables, deep containers, protocol recovery and sustained-edit memory. The original record is kept here; current measurements are in the tables below.

Each browser group uses 3 warmups and 15 measurements. Before-change samples are retained from that round's first paired measurement, and after-change samples were re-measured on the final build. The table shows median/P95 in ms. Input is driven by an independent textarea fixture to compare the Worker-to-React preview path; CM6 and deep preview get separate real-browser functional verification.

| Dynamic scenario | Worker compile, before → after | Input to preview frame opportunity, before → after | Median response size, before → after |
| --- | --- | --- | --- |
| 1000-item dynamic list | 268/342 → 175/253 | 339.6/408.9 → 280.6/396.7 | 15444 → 15453 B |
| 500-row dynamic table | 213/310 → 66/89 | 286/373.1 → 134.4/159.1 | 8688 → 8693 B |

Node in-process Worker-handler comparisons also use 3 warmups and 15 measurements; the table below lists only the compilation phase and excludes patch encoding, cloning or React.

| Scenario | Compile median/P95, before → after ms |
| --- | --- |
| 1000-item dynamic list, equal-length edit | 148/212 → 104/129 |
| 1000-item dynamic list, shift edit | 195/291 → 266/368 |
| 500-row dynamic table, equal-length edit | 111/202 → 86/106 |
| 500-row dynamic table, shift edit | 115/230 → 110/185 |

This batch's Node shift list regressed; a separate new-process comparison gave 324/508 → 124/255 ms. Both batches show clear jitter, so all raw results are kept and that round computes no unified speedup ratio. The browser table uses final-build measurements.

Deep Node comparisons use independent processes, 1 warmup and 3 measurements, through the public `compileLocal()` path. The component limit remains 100 levels and the Markdown limit 1000 levels; over-limit rows record rejection time.

| Scenario and result | Compile median, before → after ms | First-call peak RSS, before → after MiB |
| --- | --- | --- |
| containers-50, success | 37.38 → 16.87 | 71.28 → 67.26 |
| containers-100, success | 109.42 → 32.91 | 81.17 → 70.29 |
| containers-101, local.budget.nesting | 107.89 → 11.14 | 79.43 → 67.12 |
| containers-1000, local.budget.nesting | 4587.18 → 88.83 | 138.18 → 97.64 |
| markdown-depth-500, success | 10.25 → 12.37 | 67.17 → 67.19 |
| markdown-depth-1000, success | 22.29 → 20.08 | 77.91 → 76.86 |
| markdown-depth-1500, local.budget.markdown-depth | 3.19 → 2.8 | 64.17 → 64.04 |

500-level blockquotes are slightly slower in this batch of Node measurements; the main gain of the deep work is fewer duplicate parses of component bodies, earlier termination of over-limit input, and removal of browser call-stack and result-transfer failures. A 1000-level list still takes hundreds of milliseconds, and general container parsing still has room for improvement.

The real Edge module Worker passed 100/500/1000-level blockquotes, 1000-level lists and 500 groups of mixed reference/list nesting, and leaf expressions were correct after deep edits. A corrupted flat frame recovers with exactly one full request, after which a 1001-level budget rejection and an ordinary document return to normal. CM6 and the React preview passed 500/1000-level references, 1000-level unordered/ordered lists and mixed nesting; the original DOM depth is preserved, the expression edited from `n * 2` to `n * 3` displays 39, the parameter stays 13, only one Worker is created, and page and console errors are empty.

The implementation includes three constraints: the fast plan validates placeholder positions and types produced by the current parse every time, and the first-pass expression masking plan only supplies Markdown facts and must not generate body nodes; deep results negotiate `flatResults: "flat-v1"` into flat records plus references, while ordinary documents keep the existing patches; single-child Markdown container chains above 32 levels build native wrappers iteratively, reducing React memo component layers while preserving native DOM structure. Copying, sharing, flat encoding/decoding, runtime indexing and view projection of 6000-level data have separate unit verification.

A 1000-item dynamic list edited 500 times consecutively: post-GC heap growth over edits 50–500 is 0.463 MiB, retained heap 18.146 MiB, and 13.095 MiB after releasing the session; the parse cache ends at 524 entries, still within the 672-entry cap.

The implementation references [Lezer's context and incremental reuse constraints](https://lezer.codemirror.net/docs/guide/) and [V8's iterative traversal approach](https://v8.dev/blog/json-stringify). Flat records reference [the object index table of @ungap/structured-clone](https://github.com/ungap/structured-clone/blob/main/esm/serialize.js); that implementation's visitor is still recursive, whereas this round implements iterative traversal for the compiler's ordinary data with no new dependency.

That round's gates: 116 core test files with 1534 tests and 16 Demo files with 254 tests pass; type checking, production/standalone/declaration builds, Demo builds, public package checks and offline packed consumption pass; documentation links and `git diff --check` pass. The deep stress unit tests set a separate 30-second timeout, and performance statistics come from production-package scripts.

Reproduce the targeted tests (the commands below belong to that round; the CM6 fixture used by `--preview` moved to the editor repository):

```powershell
npm run build
node scripts/benchmark-row-reuse.mjs --case=dynamic --out=artifacts/dynamic-depth/rows-after-final.json
node scripts/verify-deep-worker-browser.mjs --preview
$env:EDITING_BEFORE="artifacts/dynamic-depth/before-library"
$env:EDITING_DYNAMIC_ROWS="1"
$env:EDITING_CASES="list,table"
node scripts/benchmark-editing-comparison.mjs
$env:EDITING_MEMORY_CASES="longRows"
$env:EDITING_MEMORY_REPORT="artifacts/dynamic-depth/dynamic-memory.json"
node scripts/benchmark-editing-memory.mjs
```

Per-sample results and failure reproductions are kept in `artifacts/dynamic-depth/`. The old-package snapshot is a local artifact; re-running the comparison requires saving an identical baseline production package first.

### Full compilation and extreme input (0.11.2, 45 scenarios)

Calls the public `compileLocal()`. The first column is a cold call in a new process. Scenarios with default options repeat the identical source through the same-source snapshot path and publish an independent plain-data copy each time; raised scenarios pass explicit limits and recompile on every call, and rejected inputs are not cached. Timing includes final result construction and excludes input generation, checking and GC. The node budget defaults to 10000; scenarios marked raised use 250000. Character counts are UTF-16 code units. Budget rejections are listed separately as expected outcomes, and all scenarios should exit normally. Fresh-revision costs are measured in the targeted A/B above.

| Scenario ID | Characters | Result / nodes | First ms | Steady-state median / P95 ms | First-call peak RSS MiB |
| --- | --- | --- | --- | --- | --- |
| plain-10000 | 10000 | success / 2 | 8.53 | 0.01 / 0.02 | 50.66 |
| plain-100000 | 100000 | success / 2 | 8.69 | 0.01 / 0.03 | 50.57 |
| plain-500000 | 500000 | success / 2 | 11.03 | 0.01 / 0.02 | 53.59 |
| plain-1000000 | 1000000 | success / 2 | 14.61 | 0.01 / 0.02 | 57.64 |
| plain-1000001 | 1000001 | local.budget.document | 6.80 | 0.08 / 0.34 | 51.48 |
| article-10 | 1598 | success / 161 | 22.41 | 0.18 / 0.27 | 50.10 |
| article-100 | 15550 | success / 1601 | 31.80 | 0.97 / 1.28 | 53.10 |
| article-600 | 94050 | success / 9601 | 60.28 | 5.36 / 8.39 | 66.25 |
| article-2000 | 315852 | local.budget.nodes | 502.31 | 251.77 / 297.91 | 155.46 |
| article-2000-raised | 315852 | success / 32001 | 123.44 | 50.14 / 62.35 | 89.87 |
| controls-1000 | 68779 | success / 1000 | 24.70 | 2.06 / 3.07 | 55.45 |
| controls-5000 | 352779 | success / 5000 | 216.93 | 14.21 / 18.25 | 104.37 |
| controls-10000 | 707779 | success / 10000 | 389.77 | 33.56 / 42.53 | 130.53 |
| controls-10001 | 707852 | local.budget.nodes | 225.30 | 154.89 / 166.89 | 114.96 |
| controls-12000 | 853779 | local.budget.nodes | 246.28 | 182.33 / 198.77 | 117.38 |
| controls-10000-raised | 707779 | success / 10000 | 356.74 | 198.97 / 214.64 | 119.51 |
| controls-12000-raised | 853779 | success / 12000 | 394.94 | 254.27 / 265.94 | 135.40 |
| shared-controls-5000 | 270000 | success / 5000 | 139.04 | 6.20 / 8.13 | 96.10 |
| conflicting-controls-5000 | 329999 | local.initial.duplicate-peers | 120.25 | 46.29 / 53.99 | 94.21 |
| expressions-1000 | 21960 | success / 4001 | 22.42 | 2.50 / 3.37 | 55.17 |
| expressions-5000 | 113960 | local.budget.nodes | 330.77 | 146.74 / 176.16 | 126.73 |
| expressions-5000-raised | 113960 | success / 20001 | 118.48 | 42.37 / 55.35 | 85.93 |
| paragraphs-1000 | 6000 | success / 2000 | 13.04 | 1.30 / 1.84 | 54.72 |
| paragraphs-5000 | 30000 | success / 10000 | 26.45 | 5.08 / 8.22 | 59.45 |
| paragraphs-10000 | 60000 | local.budget.nodes | 46.58 | 8.53 / 16.41 | 70.74 |
| paragraphs-20000 | 120000 | local.budget.nodes | 70.39 | 28.01 / 41.55 | 79.74 |
| paragraphs-100000 | 600000 | local.budget.nodes | 202.46 | 136.64 / 145.90 | 164.00 |
| paragraphs-100000-raised | 600000 | success / 200000 | 327.45 | 282.32 / 393.87 | 216.71 |
| formatted-paragraphs-5000 | 285000 | local.budget.nodes | 603.73 | 488.23 / 620.18 | 182.20 |
| formatted-paragraphs-5000-raised | 285000 | success / 40000 | 72.23 | 30.07 / 49.65 | 79.62 |
| containers-50 | 956 | success / 52 | 18.21 | 0.16 / 0.20 | 50.48 |
| containers-100 | 1906 | success / 102 | 20.15 | 0.23 / 0.43 | 51.00 |
| containers-101 | 1925 | local.budget.nesting | 53.10 | 12.97 / 21.79 | 56.93 |
| containers-1000 | 19006 | local.budget.nesting | 188.27 | 103.53 / 125.24 | 87.29 |
| unclosed-1000 | 9004 | local.budget.nesting | 125.01 | 55.18 / 69.12 | 66.82 |
| markdown-depth-100 | 204 | success / 102 | 26.62 | 0.15 / 0.21 | 50.49 |
| markdown-depth-500 | 1004 | success / 502 | 35.58 | 0.31 / 0.69 | 55.97 |
| markdown-depth-1000 | 2004 | success / 1002 | 55.66 | 0.74 / 1.29 | 66.10 |
| markdown-depth-1500 | 3004 | local.budget.markdown-depth | 32.27 | 2.82 / 4.93 | 56.07 |
| markdown-depth-2000 | 4004 | local.budget.markdown-depth | 38.38 | 3.70 / 4.50 | 57.60 |
| markdown-depth-5000 | 10004 | local.budget.markdown-depth | 57.33 | 7.59 / 9.18 | 73.61 |
| math-1000 | 16000 | success / 2000 | 30.15 | 1.27 / 1.95 | 54.73 |
| table-1000 | 28910 | success / 5008 | 45.36 | 3.06 / 4.22 | 65.00 |
| computed-chain-1000 | 45839 | success / 3 | 70.31 | 1.32 / 2.09 | 64.16 |
| computed-chain-5000 | 237839 | success / 3 | 157.06 | 4.30 / 5.90 | 100.03 |

Against the 2026-12-06 `e50fb09` matrix, 32 scenarios are at least 10% faster and 7 at least 10% slower; the rest changed less. Successful large inputs improved most: article-2000-raised 1061.32 → 50.14 ms, formatted-paragraphs-5000-raised 1129.53 → 30.07 ms, controls-10000-raised 2381.89 → 198.97 ms, conflicting-controls-5000 1016.14 → 46.29 ms, paragraphs-100000-raised 1781.09 → 282.32 ms, article-600 12.42 → 5.36 ms and table-1000 7.43 → 3.06 ms. Over-budget paragraph rejection became slower: paragraphs-10000 2.93 → 8.53 ms, paragraphs-20000 3.22 → 28.01 ms and paragraphs-100000 10.21 → 136.64 ms (first calls 29.44/25.56/36.32 → 46.58/70.39/202.46 ms). Markdown nesting over the 1000-level budget also slowed: markdown-depth-1500 2.27 → 2.82 ms, -2000 2.86 → 3.70 ms and -5000 4.34 → 7.59 ms, while accepted markdown-depth-1000 improved 0.99 → 0.74 ms. The over-budget article-2000 rejection improved 724.70 → 251.77 ms.

### Long-document editing across block types (24 scenarios)

The same target block sits among 1000 ordinary paragraphs; version numbers have fixed width, and the fenced-delimiter scenario actively changes the boundary. Independent process per scenario, alternating full compilation and session compilation order. The table includes the cost of publishing an independent public snapshot; syntax highlighting, plot sampling and DOM layout are outside this table.

| Target block | Single-block full ms | Long-document full ms | Session median / P95 ms | Final mode | Reused blocks |
| --- | --- | --- | --- | --- | --- |
| Ordinary paragraph, about 512 characters | 0.15 | 2.08 | 1.35 / 2.47 | incremental | 1998 |
| Ordinary paragraph, about 8 Ki characters | 0.16 | 2.14 | 1.39 / 2.77 | incremental | 1998 |
| Formatted paragraph, about 512 characters | 0.45 | 2.40 | 4.38 / 6.39 | incremental | 1998 |
| Level-2 heading, about 80 characters | 0.12 | 2.15 | 1.28 / 2.15 | incremental | 2000 |
| Unordered list, 20 items | 0.41 | 2.51 | 1.84 / 3.17 | incremental | 1998 |
| Unordered list, 100 items | 1.10 | 2.95 | 2.47 / 5.33 | incremental | 1998 |
| Ordered list, 20 items | 0.51 | 2.67 | 1.75 / 3.63 | incremental | 1998 |
| Markdown table, 20×4 | 0.59 | 2.84 | 4.77 / 9.23 | incremental | 2000 |
| Markdown table, 100×4 | 1.48 | 2.84 | 4.78 / 11.14 | incremental | 2000 |
| Markdown table, 200×4 | 2.31 | 5.50 | 4.53 / 7.44 | incremental | 2000 |
| Blockquote, 10 paragraphs | 1.53 | 3.88 | 3.39 / 6.58 | incremental | 1000 |
| Fenced code, 60 lines | 0.16 | 2.70 | 1.69 / 2.15 | incremental | 1998 |
| Fenced code, 300 lines | 0.18 | 2.27 | 1.59 / 3.10 | incremental | 1998 |
| Indented code, 60 lines | 0.14 | 2.76 | 4.85 / 11.90 | full | 0 |
| Display formula, 20 items | 2.30 | 4.01 | 4.20 / 7.28 | incremental | 1998 |
| Display formula, 80 items | 5.21 | 6.89 | 6.94 / 9.06 | incremental | 1998 |
| Expression paragraph, 20 interpolations | 1.04 | 3.58 | 4.07 / 8.62 | incremental | 2000 |
| Slider initial value change | 0.17 | 2.78 | 4.51 / 7.70 | incremental | 1998 |
| Panel interior, 50 paragraphs | 0.92 | 3.58 | 1.34 / 2.79 | incremental | 2000 |
| ReactiveMD table, 20×4 | 1.01 | 4.25 | 1.57 / 3.08 | incremental | 2000 |
| Bar chart data, 20 rows | 0.77 | 4.49 | 3.93 / 11.23 | incremental | 2000 |
| Plot formula, 1 curve | 0.86 | 4.45 | 5.04 / 9.17 | incremental | 2000 |
| Diagram node body, 20 nodes | 0.59 | 2.96 | 4.56 / 8.02 | incremental | 1998 |
| Fenced delimiter change, 60 lines of code | 0.13 | 2.32 | 1.52 / 5.33 | incremental | 1998 |

Against 2026-12-06, all 24 isolated-block and all 24 edit-session medians are lower. Isolated parses fell 31–94% (fenced-300 3.08 → 0.18 ms, diagram-20 9.67 → 0.59 ms) and session edits fell 28–98% (component-table-20 62.77 → 1.57 ms, panel-50 42.37 → 1.34 ms, control-1 51.82 → 4.51 ms, chart-20 50.04 → 3.93 ms). Indented code, 60 lines is now the only case that ends in full mode (it was incremental before); the seven component and boundary cases that previously rebuilt the whole document now finish incrementally.

### Fast/general mixed parsing and long lines

Covers simple blocks interleaved with links and escapes, native and component tables, dynamic cells, 5000 controls, very long indented lines inside containers, and large over-budget lists.

| Scenario | Median / P95 ms | Process peak RSS MiB |
| --- | --- | --- |
| ordinary-1000 | 1.11 / 1.76 | 66.67 |
| mixed-80 | 2.84 / 4.47 | 87.77 |
| table-1000 | 6.34 / 13.08 | 95.28 |
| component-table-500 | 2.68 / 4.05 | 82.79 |
| component-dynamic-table-500 | 1.61 / 3.00 | 68.10 |
| controls-5000 | 15.58 / 17.75 | 164.31 |
| indented-line-16000 | 0.01 / 0.02 | 53.74 |
| indented-line-64000 | 0.01 / 0.02 | 54.13 |
| indented-line-256000 | 0.01 / 0.01 | 56.70 |
| over-budget-list-50000 | 107.59 / 109.97 | 210.35 |

Against 2026-12-06, 9 of 10 parser scenarios are at least 10% faster (mixed-80 6.03 → 2.84 ms, controls-5000 25.08 → 15.58 ms, table-1000 9.68 → 6.34 ms); over-budget-list-50000 rose 80.17 → 107.59 ms.

Cache recovery of an independent body after 200 consecutive component-context changes:

| Context edit median / P95 ms | Max recompiled blocks during consecutive changes | Restore body ms | Recompiled blocks during restore |
| --- | --- | --- | --- |
| 2.65 / 5.14 | 1 | 2.70 | 1 |

The 0.11 checkpoint session has no deferred cache counter: every consecutive context edit stays incremental and recompiles one block, and the recovery edit recompiles one prose block on the presentation route with 2002 reused blocks. Compared with the 2026-12-06 record, context edits fell 56.84 → 2.65 ms and the body restore 94.45 → 2.70 ms.

Full compilation scale for pure blocks:

| Scenario | Median / P95 ms | Peak RSS MiB |
| --- | --- | --- |
| bullet-100 | 1.13 / 2.55 | 66.13 |
| bullet-500 | 3.34 / 6.01 | 96.78 |
| bullet-1500 | 10.56 / 15.43 | 119.96 |
| table-100 | 1.28 / 2.90 | 67.74 |
| table-500 | 4.35 / 7.60 | 106.49 |
| table-1000 | 8.85 / 13.97 | 117.76 |
| component-table-100 | 1.80 / 3.30 | 68.91 |
| component-table-500 | 5.65 / 11.75 | 106.02 |

All eight pure-block cases are 57–73% faster than 2026-12-06 (table-1000 33.21 → 8.85 ms, bullet-1500 29.98 → 10.56 ms).

Full compilation versus session editing in the same build, including full snapshot publishing:

| Document | Full median ms | Session median ms | First session ms | Compiled / reused blocks |
| --- | --- | --- | --- | --- |
| paragraphs-5000 | 8.69 | 5.72 | 45.39 | 1 / 9998 |
| formatted-paragraphs-1000 | 9.69 | 4.73 | 25.94 | 3 / 1996 |
| article-600 | 16.49 | 14.82 | 55.87 | 3 / 3598 |
| article-2000 | 49.43 | 54.63 | 97.45 | 3 / 11998 |

The full column improved 73–95% (article-2000 913.00 → 49.43 ms) and session medians improved 55–70% (paragraphs-5000 12.79 → 5.72 ms, article-600 49.08 → 14.82 ms). Plain paragraphs take the 1-span presentation route (1 / 9998); formatted paragraphs and both article sizes take the shared-edit route and re-parse a 3-span window, so article-2000's incremental edit (54.63 ms) is now slightly slower than a fresh full compile (49.43 ms), a 0.90× ratio.

### Row reuse and patch cost (0.11.2)

The current production package runs the production Worker handler inside Node, one session per scenario, 3 warmups and 15 measurements; responses are applied only after structuredClone. Worker timing excludes cross-thread transfer; the clone column is local copy time. Compile time is measured at the actual session call before Worker metric rounding. equal is a fixed-length middle edit, shift alternately adds and removes characters and shifts later ranges, and rewrite changes every row.

| Scenario | Worker median ms | Compile median ms | Encode median ms | Clone median ms | Patch apply ms | Response B | Shared nodes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| list-equal | 5.52 | 2.00 | 3.00 | 0.06 | 0.72 | 901 | 6001 |
| list-shift | 5.18 | 3.00 | 1.00 | 0.34 | 0.88 | 24180 | 3005 |
| table-equal | 4.30 | 2.00 | 2.00 | 0.05 | 0.36 | 886 | 3508 |
| table-shift | 3.29 | 2.00 | 1.00 | 0.19 | 0.46 | 12689 | 1761 |
| dynamic-list-equal | 14.96 | 9.00 | 5.00 | 0.06 | 0.79 | 950 | 8002 |
| dynamic-list-shift | 13.81 | 10.00 | 4.00 | 0.34 | 1.05 | 24276 | 4007 |
| dynamic-table-equal | 5.00 | 3.00 | 2.00 | 0.05 | 0.36 | 946 | 3509 |
| dynamic-table-shift | 5.00 | 3.00 | 2.00 | 0.20 | 0.47 | 12754 | 1762 |
| paragraphs-equal | 0.21 | 0.00 | 0.00 | 0.03 | 0.19 | 883 | 1602 |
| paragraphs-shift | 0.65 | 0.00 | 0.00 | 0.25 | 0.29 | 19265 | 802 |
| list-rewrite | 17.04 | 3.00 | 14.00 | 2.46 | 3.71 | 203338 | 3004 |

Against 2026-12-06, Worker medians fell 89–96% for lists, tables and dynamic rows (table-shift 91.46 → 3.29 ms, dynamic-list-shift 227.01 → 13.81 ms) and patch application fell 89–93% (list-equal 7.06 → 0.72 ms). Response sizes also fell (list-shift 38076 → 24180 B, table-shift 20232 → 12689 B). Paragraph prose edits remain on the isolated-prose fast path: worker 0.21 ms (was 0.36 ms), response 883 B (was 1070 B), patch application 0.19 ms (was 0.38 ms). list-rewrite now returns a 203338 B patch with 3004 shared nodes instead of a 906204 B full result; Worker time fell 149.05 → 17.04 ms and encoding 34.00 → 14.00 ms, while patch application is 3.71 ms where it previously applied 0.00 ms. Shift edits update later ranges and clone objects. Real-browser end-to-end latency is in the next section; Node handler data cannot replace it.

The 2026-10-29 round ran the same comparison against a saved f7a7ab8 production package. That baseline is not retained in this repository, so it was not re-run this round; its results remain in `benchmarks/performance-overview-2026-10-29.json`.

### 2026-10-29 row reuse and patch cost A/B (historical, not re-run)

The baseline is that round's saved f7a7ab8 production package. One session per scenario, 3 warmups and 15 measurements. The production Worker handler runs inside Node; responses are applied only after structuredClone. Worker timing excludes cross-thread transfer; the clone column is local copy time. equal is a fixed-length middle edit, shift alternately adds and removes characters and shifts later ranges, and rewrite changes every row.

| Scenario | Worker median ms: before → after | Clone median ms: before → after | Patch apply ms: before → after | Response B: before → after | Shared nodes: before → after |
| --- | --- | --- | --- | --- | --- |
| list-equal | 64.51 → 58.51 | 17.78 → 0.12 | 29.29 → 3.73 | 1046617 → 14900 | 4 → 5998 |
| list-shift | 63.60 → 82.15 | 19.81 → 0.46 | 28.21 → 4.71 | 1046667 → 38000 | 2 → 3002 |
| table-equal | 38.87 → 31.14 | 13.18 → 0.10 | 16.88 → 2.14 | 591190 → 8565 | 4 → 3504 |
| table-shift | 40.58 → 48.02 | 11.49 → 0.28 | 18.03 → 2.83 | 591237 → 20156 | 2 → 1759 |
| dynamic-list-equal | 199.45 → 174.49 | 30.99 → 0.22 | 42.75 → 6.10 | 1396442 → 15432 | 5 → 7997 |
| dynamic-list-shift | 196.83 → 201.79 | 27.69 → 0.51 | 44.03 → 9.47 | 1396492 → 38532 | 3 → 4003 |
| dynamic-table-equal | 91.72 → 70.99 | 14.12 → 0.16 | 22.20 → 2.15 | 603521 → 8674 | 5 → 3505 |
| dynamic-table-shift | 84.61 → 83.23 | 12.44 → 0.30 | 19.61 → 2.43 | 603570 → 20267 | 3 → 1760 |
| paragraphs-equal | 7.98 → 8.36 | 0.10 → 0.10 | 1.23 → 1.14 | 11145 → 11184 | 1602 → 1602 |
| list-rewrite | 73.39 → 97.10 | 18.77 → 21.86 | 28.70 → 0.00 | 1090461 → 905965 | 4 → 0 |


In that round, equal-length single-row edits mainly reduced transfer, main-thread patch application and React node replacement. Shift edits must update later ranges and still clone objects; a whole-block rewrite encodes first and then decides to send a full result, so Worker encoding cost may rise. The real-browser measurements in the previous section cannot be replaced by Node handler data for end-to-end latency.

### Real Worker and end-to-end preview

An independent module Worker per input, 2 warmups and 5 measurements. The table isolates React; round-trip includes source and result copying, scheduling and main-thread receipt.

| Scenario | Worker median / P95 ms | Round-trip median / P95 ms | Result |
| --- | --- | --- | --- |
| article-100 | 1.00 / 1.60 | 3.10 / 3.90 | success |
| article-600 | 5.00 / 6.40 | 17.60 / 18.90 | success |
| controls-1000 | 2.10 / 2.90 | 5.70 / 6.60 | success |
| controls-5000 | 10.90 / 13.50 | 31.30 / 37.00 | success |
| controls-10000 | 21.80 / 21.90 | 62.80 / 73.90 | success |
| paragraphs-5000 | 4.60 / 8.20 | 15.00 / 18.90 | success |
| plain-1000000 | 0.20 / 0.30 | 3.10 / 4.00 | success |
| markdown-depth-500 | no successful samples | no successful samples | RangeError |
| markdown-depth-1000 | no successful samples | no successful samples | RangeError |
| markdown-depth-2000 | 2.80 / 3.80 | 3.00 / 4.00 | local.budget.markdown-depth |

Compared with 2026-12-06, every successful Worker median is lower: article-600 10.10 → 5.00 ms, controls-10000 60.30 → 21.80 ms, paragraphs-5000 19.40 → 4.60 ms, plain-1000000 0.40 → 0.20 ms; round-trip medians fell 21–69% (paragraphs-5000 48.20 → 15.00 ms, controls-10000 174.00 → 62.80 ms). Deep Markdown still has separate limits in the browser: the 500-level and 1000-level cases overflow the call stack while transferring the compiled result through native postMessage (RangeError), and 2000 levels is rejected by the depth budget and returns normally (2.80 ms Worker, 3.00 ms round-trip). A subsequent ordinary request on the same Worker recovers. A successful Node compilation does not mean the result graph can be cloned and rendered directly in the browser; the public scheduler negotiates `flat-v1` flat results.

**2026-10-29 historical record:** the following comparison uses the same controlled input fixture, a real module Worker and the production React profiling preview, comparing f7a7ab8 with that round's build. 3 warmups and 15 measurements per scenario, with version order alternating for regular scenarios; the dynamic table was re-measured after a pause in before/after order, so time-of-day drift exists. It requires the saved baseline package and was not re-run this round. The fixture isolates compilation and preview; real CM6 typing is measured separately in the next section.

| Scenario | Worker median / P95 ms: before → after | Input-to-frame opportunity ms: before → after | Response median B: before → after |
| --- | --- | --- | --- |
| context | 37.00 / 68.00 → 34.00 / 48.00 | 93.80 / 118.40 → 88.60 / 103.00 | 1428 → 1435 |
| body | 13.00 / 25.00 → 10.00 / 27.00 | 59.70 / 74.70 → 58.40 / 74.40 | 1356 → 1414 |
| paragraphs | 21.00 / 51.00 → 25.00 / 48.00 | 96.00 / 124.80 → 100.30 / 122.90 | 12929 → 12968 |
| list | 80.00 / 113.00 → 71.00 / 109.00 | 238.00 / 271.30 → 136.40 / 187.00 | 1057284 → 14913 |
| table | 46.00 / 65.00 → 31.00 / 52.00 | 134.80 / 173.30 → 89.20 / 115.50 | 599741 → 8584 |
| Dynamic list | 262.00 / 336.00 → 259.00 / 421.00 | 469.30 / 573.80 → 326.60 / 507.60 | 1404760 → 15445 |
| Dynamic table | 124.00 / 220.00 → 115.00 / 377.00 | 233.40 / 398.40 → 170.70 / 450.50 | 608116 → 8685 |


### 2026-10-29 CM6 full editor and rendering phases (historical, not re-run)

That round used the then-current single CM6 editor, the shared author-analysis Worker, the real LocalPreview, a stateful session and native input in the middle. The CM6 editor and its benchmark fixtures have moved to the ReactiveMD-Editor repository. React phases are instrumented only in the benchmark build; the production library does not contain these hooks. Later positions shift as editing grows.

| Scenario | Input-to-frame opportunity median / P95 ms | Input-to-dispatch ms | Worker round-trip ms | Receive and apply ms | Editor render ms | Preview render ms |
| --- | --- | --- | --- | --- | --- | --- |
| paragraphs800 | 107.60 / 191.50 | 23.00 | 51.80 | 6.00 | 8.60 | 6.40 |
| paragraphs2400 | 464.50 / 575.90 | 28.40 | 293.50 | 27.80 | 45.70 | 40.70 |
| table1000 | 429.20 / 510.50 | 23.50 | 331.10 | 4.00 | 17.00 | 14.20 |
| controls1000 | 118.50 / 290.30 | 23.70 | 48.50 | 1.00 | 6.90 | 4.70 |
| controls5000 | 760.50 / 962.20 | 52.40 | 418.70 | 7.20 | 60.40 | 50.20 |


| Scenario | commitRoot ms | DOM mutation ms | Layout Effects ms | Styles ms | Layout ms | Paint ms | Preview article replacements |
| --- | --- | --- | --- | --- | --- | --- | --- |
| paragraphs800 | 17.80 | 1.30 | 2.30 | 4.08 | 6.84 | 4.10 | 0 |
| paragraphs2400 | 78.50 | 4.50 | 12.20 | 17.14 | 17.38 | 8.30 | 0 |
| table1000 | 36.40 | 4.40 | 3.20 | 3.22 | 26.81 | 5.87 | 0 |
| controls1000 | 34.10 | 2.30 | 4.30 | 3.24 | 20.28 | 9.12 | 0 |
| controls5000 | 177.70 | 18.50 | 47.40 | 33.13 | 66.03 | 36.71 | 0 |


Each rendering scenario also checks body/control DOM and focus retention, parameter 13 preserved, author initial values reset, the final commit of fast edits and new-session reset. Long paragraphs additionally check that offscreen text is still findable natively and that printing restores the full layout.

Real CM6 continuous typing, 3 warmups and 15 measurements; source DOM includes the toolbar and author panel.

| Scenario | Characters | Input-to-frame opportunity median / P95 ms | Source DOM | Mounted lines / total lines | Cumulative Layout ms | Long tasks |
| --- | --- | --- | --- | --- | --- | --- |
| paragraphs800 | 101529 | 15.30 / 20.10 | 294 | 47 / 1601 | 230.48 | 0 |
| paragraphs2400 | 306129 | 27.60 / 39.80 | 294 | 47 / 4801 | 423.58 | 16 |
| table1000 | 17949 | 16.80 / 21.10 | 228 | 71 / 1004 | 366.18 | 0 |


CM6 source row DOM grows with the viewport. The preview keeps the document DOM, and later ordinary paragraphs use content-visibility:auto; this is not whole-area virtualization of the preview. Huge lists, tables and complex visualizations can still bear whole-block DOM, layout and paint costs.

### Runtime, formula and visualization updates

This group is a Vite development fixture, 5 warmups and 15 measurements; it separates runtime.set, three-curve sampling, React updates, forced layout and local dependency scope, and cannot be compared directly with the production React profiling numbers above.

| Phase | Median ms | P95 ms |
| --- | --- | --- |
| compile:interactive-article | 0.7000 | 1.3000 |
| update:runtime-set | 0.0003 | 0.0008 |
| plot:3-curves-200-samples | 0.2600 | 0.3700 |
| render:final | 5.9000 | 7.2000 |
| interaction:update-plot-render | 8.8000 | 12.4000 |
| render:footnote-list | 2.0000 | 2.6000 |
| locality:100-sections | 6.5000 | 8.2000 |
| locality:1-section | 3.5000 | 4.4000 |
| locality:unreferenced | 3.6000 | 4.5000 |
| visuals:10-tables | 15.1000 | 17.3000 |
| visuals:1-table | 4.8000 | 6.7000 |
| visuals:unreferenced | 2.9000 | 3.9000 |
| charts:4-charts | 12.1000 | 15.8000 |
| charts:1-chart | 5.1000 | 6.4000 |
| charts:unreferenced | 2.3000 | 3.0000 |

Against the 2026-12-06 record, every stage in this group is lower: compile:interactive-article 1.6000 → 0.7000 ms, plot:3-curves-200-samples 0.4600 → 0.2600 ms, render:final 15.1000 → 5.9000 ms, interaction:update-plot-render 29.8000 → 8.8000 ms, visuals:10-tables 36.6000 → 15.1000 ms, charts:4-charts 28.2000 → 12.1000 ms, locality:100-sections 13.5000 → 6.5000 ms. Plot sampling at 0.26 ms is now below the 0.285 ms recorded for 0.8.0. This table now also lists render:footnote-list at 2.0000 / 2.6000 ms.

### Sustained-edit memory, budgets and protocol recovery

Node uses independent child processes and performs an explicit GC before each snapshot. The previous version's preview stays alive until the replacement result completes; the heap is measured after results and sessions are released.

| Scenario | Count / scale | Retained heap after GC MiB | After releasing session MiB | Steady-state heap growth MiB |
| --- | --- | --- | --- | --- |
| longEdit | 500 | 16.561 | 13.942 | -0.828 |
| longRows | 500 | 14.727 | 12.534 | -0.917 |
| cacheEviction | 260 | 23.139 | 13.798 | n/a |
| rapidDocumentReset | 120 | 15.564 | 14.458 | n/a |
| longText | 1000000 | 14.747 | 14.721 | n/a |
| manyComponents | 5000 controls / 352779 characters | 30.277 | 14.157 | n/a |
| deepContainers | 1000/1001 levels | n/a | 13.887 | n/a |

Against 2026-12-06, retained heaps fell for the edit, row and eviction scenarios (longEdit 26.243 → 16.561 MiB, longRows 25.107 → 14.727 MiB, cacheEviction 24.546 → 23.139 MiB) and stayed close to the earlier record elsewhere (longText 14.747 vs 14.527 MiB retained; deepContainers 13.887 vs 13.521 MiB after disposal). Sustained-edit wall time fell from 149.6 s to 3.77 s for longEdit and from 46.5 s to 1.43 s for cacheEviction; post-GC heap after 500 edits changed by -0.828 MiB for longEdit and -0.917 MiB for longRows, so steady-state growth stayed below zero. The 120-iteration reset scenario is now reported as rapidDocumentReset (previously rapidCancel): 15.564 MiB retained and 14.458 MiB after releasing the session.

**2026-10-29 historical record:** CM6 main-thread heap, with the probe array cleared and GC through CDP while host compilation state stays mounted; Worker heap not measured. This data depends on the split editor repository and was not re-measured this round:

| Checkpoint | Heap after GC MiB | Source DOM |
| --- | --- | --- |
| edit-50 | 13.14 | 74 |
| edit-2000 | 14.47 | 74 |
| editor-unmounted-host-retained | 13.31 | 0 |


The protocol re-measurement passed the old Worker, out-of-order responses, a stale baseline, corrupted patches, option switching, cancelled preparation and consecutive concurrent commits; page errors were empty. The stale baseline and corrupted patch each recover with one full request; cost selection returns a full success result directly rather than retrying after a failure. The public LocalReactiveDocument commits the correct document after a pausable, interruptible React transition and preserves input values; both the interrupted and final commits kept the value 13. The 2026-10-29 round additionally edited one row in huge static and dynamic lists and tables in a real browser; the preview DOM of unchanged rows kept the same object and the input value stayed 13.

### Current boundaries

- For 5000 ordinary short paragraphs, a session edit takes 5.72 ms against a fresh full compile at 8.69 ms; the first session costs 45.39 ms. The same-source snapshot keeps repeat compilation near zero for the default assembly; the public snapshot path and the first session publish the whole tree.
- Plain paragraph appends use the 1-span presentation route; formatted paragraphs and the article fixtures use the shared-edit route, re-parse a 3-span window and transfer the full source for the edit. For article-2000 the incremental edit (54.63 ms) is slightly slower than a fresh full compile (49.43 ms).
- Row costs are small across all block kinds: table-shift 3.29 ms Worker, list-shift 5.18 ms, dynamic-list-shift 13.81 ms, with patch application 0.36–1.05 ms except list-rewrite at 3.71 ms. Shift edits relocate later ranges and clone objects; the whole-block rewrite path encodes and applies a patch.
- Rejecting the 50000-item over-budget list takes 107.59 ms (80.17 ms in 0.10.0). Over-budget paragraph rejection also takes longer than in 0.10.0: paragraphs-100000 takes 136.64 ms steady and 202.46 ms cold (from 10.21/36.32 ms). Raised-budget successes improved sharply: article-2000-raised 1061.32 → 50.14 ms, paragraphs-100000-raised 1781.09 → 282.32 ms.
- Markdown nesting past the 1000-level budget takes 2.82/3.70/7.59 ms at 1500/2000/5000 levels (from 2.27/2.86/4.34 ms); accepted nesting up to 1000 levels takes 0.74 ms.
- Runtime stages improved over 2026-12-06: render:final 5.9 ms, interaction:update-plot-render 8.8 ms, visuals:10-tables 15.1 ms, charts:4-charts 12.1 ms, plot sampling 0.26 ms. The 0.8.0 baseline from the 2026-12-06 record was not re-run this round.
- Simple dynamic interpolation rows use the fast path; dynamic list and table edits compile in 13.8–15.0 ms. Dynamic blocks containing links, escapes or complex inline formatting can fall back to the shared parser.
- The source editor synchronizes with the host through a full source string, and author analysis produces a whole result; long single lines, very long strings and large dependency graphs involve linear work.
- The preview keeps the document DOM; later ordinary paragraphs use content-visibility:auto, offscreen text stays findable natively, and printing restores the full layout.
- Default depth budgets are Markdown 1000 levels and components 100 levels. Deep results transfer after negotiating `flat-v1` through the public scheduler; custom Workers that hand deep `compileLocal()` results directly to native `postMessage()` are limited by the browser call stack. Each deep revision sends a complete flat snapshot. Automated coverage excludes physical Chinese IME, mobile keyboards and assistive technology.

### Reproduce and verify

Full serial matrix (stages runnable in this repository):

```powershell
npm run build
node scripts/benchmark-performance-overview.mjs --skip=render,cm6
# Write per-sample output to a named directory (the flag uses the equals form):
node scripts/benchmark-performance-overview.mjs --skip=render,cm6 --output=artifacts/performance-overview-2026-12-17
# Add a comparison when a saved old production package exists:
node scripts/benchmark-performance-overview.mjs --skip=render,cm6 --baseline=artifacts/next-editing/before-library
# Re-measure by phase; do not run other performance processes at the same time:
node scripts/benchmark-performance-overview.mjs --only=compiler,blocks,parser,fast,incremental,memory,rows,worker,protocol,stages
```

This round covers compilation stress, 24 block types, mixed parsing, context recovery, snapshot copying, row reuse, Node and browser memory, Worker transfer, protocol recovery, runtime stages, table/chart dependency locality and plot sampling. Native CM6 input, React rendering phases and the saved-package baseline comparison depend on the split demo/editor repositories or a package that was not retained, so they were not included.

The `fast` and `incremental` benchmark assertions were updated to the 0.11 checkpoint session: the removed `cacheBuilds` counter is replaced by incremental-mode and `compiledBlocks` checks, and the shared-edit re-parse window bound is 3 spans. Those two stages can be completed alone with `--only=fast,incremental --output=<same directory>`, which keeps the existing manifest entries for the other stages.

Functional gates passed by the 2026-10-29 `4a8f1ea` matrix: production build, type checking, standalone and declaration generation, public package boundaries and offline packed consumption; 1504 tests in 112 core test files and 254 tests in 16 Demo files; 8 browser checks of the unified editor, plus CM6, real workbench, author tools, images, diagnostics, document save/export and long-document preview regressions.

The 2026-10-29 rendering semantic diff completed 350 steps of state, selection, reset, language and Tab operations with an identical final state; the optimized and baseline normalized markup are both 45806 characters and byte-identical, and page and console errors are empty. This round ran `npm run build` (type checking, production/standalone/declaration builds) successfully but did not re-run the full test gates.

This round's per-sample JSON is in the named, locally ignored directory `artifacts/performance-overview-2026-12-17/`; the comparison against 2026-12-06 is in `artifacts/performance-overview-2026-12-17/compare-vs-2026-12-06.json`. The condensed summary is `benchmarks/performance-overview-2026-12-17.json`, which retains the measurement basis, code provenance and package hashes. Earlier summaries remain in `benchmarks/`: `performance-overview-2026-12-06.json`, `performance-overview-2026-11-20.json`, `performance-overview-2026-10-29.json` and `dynamic-depth-2026-10-29.json`. The original historical reports can be read from the corresponding Git commits.
