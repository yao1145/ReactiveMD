# P4 compiler experiments: revisions through presentation

[简体中文](README-ch.md)

Keep the current default paths. These Rust binaries are isolated research builds, not npm package contents. See the [compact evidence](evidence-2026-12-14.json).

## Reproduction

Use an isolated engine checkout, Node 22.12+, Rust with the `wasm32-unknown-unknown` target and the three Playwright browsers. The diagnostic Worker sends an extra `__rmdP4Trace` object. Install its package in a separate measurement Demo only. Rebuild normally before running a scored test.

```sh
npm ci --strict-peer-deps
node scripts/p4/build-diagnostics.mjs
node scripts/p4/verify-revisions.mjs
npm pack --ignore-scripts --pack-destination artifacts/p4-rust
npm run build:lib
node scripts/p4/verify-revisions.mjs --production
RMD_VERIFY_DISPATCH=1 npm run test:compiler-v3
npm run test:compiler-v3:browser
node scripts/benchmark-compiler-v3-edits.mjs 21 --references
```

In PowerShell, use `$env:RMD_VERIFY_DISPATCH='1'` before the compiler test. The browser check defaults to Chromium; repeat with `PLAYWRIGHT_ENGINE` set to `firefox` and `webkit`. Set `$env:RMD_V3_RAW='1'` and redirect the last command to `artifacts/p4-rust/references.json` for raw samples. Run `node scripts/p4/summarize-revisions.mjs <directory>` with a directory containing Demo's four `p4-{baseline,probe}-{steady,continuous}.json` reports. The script writes `r0.json` after checking the source, document, request, revision, trace ID and clock alignment. Use matching source, versions and hardware throughout.

The candidate bundle inserts dispatch only into test modules. Unsupported grammar, budget failures and ABI mismatches retry the same input in JS. None of the experiment binaries, dispatch hooks or record types are public.

```sh
node scripts/p4/build-experiments.mjs
node scripts/p4/verify-experiments.mjs
node scripts/p4/verify-sessions.mjs
node --expose-gc scripts/p4/benchmark-shift.mjs --retention
node scripts/p4/benchmark-experiments.mjs 21
node scripts/p4/benchmark-shift.mjs
node scripts/p4/benchmark-batch.mjs
```

Repeat the last three commands in three fresh processes each, in an exclusive slot. After each pass copy `comparison.json`, `shift.json` and `batch.json` from `artifacts/p4-rust/` into `trial-1`, then `trial-2`, then `trial-3` under the same directory. To check reach on the actual Demo source, call `fixture(original, 'complex')` from Demo's `scripts/preview-fixtures.mjs` with the LF-normalized contents of `content/examples/capabilities/sci-fi-theme/en.reactive.md`. Save the result as `artifacts/p4-rust/complex.md`. The check requires the original 51,045 UTF-16 units and matching UTF-8 SHA-256.

```sh
node scripts/p4/benchmark-demo-source.mjs
node scripts/p4/summarize-experiments.mjs artifacts/p4-rust/trial-1 artifacts/p4-rust/trial-2 artifacts/p4-rust/trial-3
```

The summary combines raw samples by nearest rank. Each arm has three processes × three alternating blocks × 21 samples = 189 observations. Stage clocks and whole-operation timing run separately. All times below are milliseconds.

## R0 · Baseline and attribution

2026-12-14, Windows 11 build 26200, Core Ultra 5 125H, Node 22.19.0, rustc 1.100.1, Edge 135.0.3179.66 at 1440 × 920. The Demo at `1e353e9` used reactive-md 0.11.0 (`338716b2661ade9f…`), reactive-md-editor 0.4.0 (`6a25ef77fb6f6a93…`), and a separate instrumented engine (`966f1ebd07805501…`). Diagnostic timings are not release scores. If available, include `official-package-lock.json` in the Demo report directory to check registry integrity, versions and the Editor digest.

| Source | Published P50 / P95 to presentation | Diagnostic route |
|---|---:|---|
| Ordinary | 46.28 / 70.70 | 40 presentation |
| Complex, 51,045 units | 75.86 / 94.90 | 40 presentation |
| Semantic | 73.77 / 89.34 | 40 shared-edit |
| Structure | 108.16 / 132.58 | 40 shared-edit |
| 800 rows | 54.86 / 74.52 | 40 shared-edit |
| Ordinary, 125 ms interval | 42.44 / 53.48 (38 frames) | 39 presentation, one merge before send and another before DOM |
| Complex, 125 ms interval | 94.34 / 113.31 (40 frames) | 40 presentation |

The diagnostic run saw 280 keys and 279 preview requests: 159 presentation, 120 shared edits, all with zero additional UTF-16 units sent to Wasm. Separately, 90 Node Worker requests exercised rust-blocks (9), rust-index (24), shared-edit (20), presentation (4), cached (5), precompiled (1) and JS (27). Production and diagnostic builds agreed on routes and results.

**A long frame.** On `example:sci-fi-theme:en` preview revision 40, trace `3b92ee7e-719b-4828-bc96-04dfc539cde7`, the measured 126.11 included 9.10 before send, 0.30 inbound, 7.80 inside the Worker (compile 1.40, analysis about 5), 21.40 outbound, 30.10 from receipt to correct DOM, 35.59 to Paint and 21.83 to presentation. The patch and analysis used about 20,174 and 211,651 JSON bytes. The session reused 326 blocks and scanned 53 units. Linear memory was 1,572,864 B. CDP scene-start/end JS heaps were 11,855,820 / 19,662,016 B in the Worker and 50,822,704 / 100,680,940 B on the page without forced GC. Prioritize transfer and commit costs over scanning.

**References.** Uninstrumented JS → V3 P50/P95: URL 1.60/4.47 → 0.17/0.25, invalidation 23.29/35.63 → 3.27/6.56, first duplicate invalidation 27.69/42.47 → 3.76/7.80. Repair regressed from 1.91/3.28 to 2.50/3.57. A separate invalidation sample scanned 15,225 units, reused 104 blocks and 52 semantic tasks and re-evaluated none: parsing 2.26, semantics 0.68, publication 1.04. The transfer counter stayed at 15,218 (zero delta). A cold, fully instrumented Worker did not have the same costs. In another 6,401-unit document, inline scanning took 3.19 of 4.87 parse time, motivating R2. Fine-grained probes inflate frequent small calls.

## R1 and R2 · Expressions and Markdown

The test bundle at `b43b778` keeps the same invalidation rules and plugin manifest. R1 substitutes numeric lexing and call slots. R2 substitutes supported inline and tag scans. Four-word records index half-open spans in the original UTF-16 source. JS still resolves names, types, budgets and diagnostics. The arithmetic postfix output only checks precedence; no unchecked syntax tree bypasses shared validation.

Checks covered captured single-argument and two-argument functions, nested calls, missing/extra/invalid arguments, unresolved names, backspace and undo, CRLF, CJK, emoji and nested `discount-selector`. Cold and resident V3 results matched fresh JS including diagnostics, author analysis and runtime values, with an independent 170 → 160 oracle. Controls, candidates and mismatched ABI yielded 3,888 comparisons with no differences: 1,572 expected policy refusals (document functions require strict final input with standard embedding) and 2,316 other results. R1 handled 3,806 calls and R2 handled 923.

- Compared tokens, postfix order and dependencies on 516 expressions, 512 seeded. Call spans reuse `tests/fixtures/p4-document-expressions.json`.
- With GFM both on and off, hits/attempts were escape 10/16, code 6/8, interpolation 8/12, links 4/12, math 6/16, context 4/16 and combined 76/1,200. All hits matched. Of 1,166 declines, 1,032 needed more context, 130 were multiline or partial ranges and four were incomplete. Tags hit 15/28. Balanced, open, crossed and repaired pairs respectively accepted, declined, declined and accepted.

| Source and candidate | Stage open JS → Rust | Stage edit | Full open | Full edit | Open + edit |
|---|---:|---:|---:|---:|---:|
| R1, 3,897 units, 80 added calls | 0.2019 → 0.4229 | 0.0103 → 0.0227 | 3.7834 → 3.7246 | 2.4945 → 2.4807 | 5.3016 → 5.0870 |
| R2, 8,073 units, 96 inline sections | 0.4457 → 0.1996 | 0.0224 → 0.0226 | 4.6971 → 5.1682 | 3.5699 → 3.2705 | 6.9417 → 6.9948 |

R1 hit 30,996 times on open and 399 on edit but the two boundary crossings increased scan cost. R2 hit 18,144 and 189 times with 189 subrange declines. Its 55.2% scan improvement did not survive consistently in whole-document measurements. Per-process open + edit P95 control/candidate pairs were 6.631/10.093, 7.196/6.037 and 6.111/5.818. Session setup P95 for R2 was 0.1753/0.2032 (control/candidate, including an additional Wasm instance on the candidate). Keep JS for both, and consider batching only where real documents show enough work.

On the exact Demo source (`cc2fa5224cd4265b…`) with its local theme and font aliases, both lanes replayed open, insert ‘a’ and undo for control, candidate and mismatched ABI. All 18 results and author analyses matched. During compilation, R1 never hit and R2 only hit three times at open (one inline and two tags, eight context declines). Both edits followed presentation. Separate author analysis still invoked the lexer 180 times per revision, 121 supported and 59 declined. This measures reach, not browser speed.


## R3 to R6 · Decisions

**R3: retain the shared graph.** Real semantic and structure edits reused 984 tasks with one and zero evaluations, respectively. Both had a fact-sync P95 of 0.2. Neither triggered the independent invalidation hook; missing samples do not establish a zero duration. If propagation becomes material, compare compact forward/reverse indexes on chains, fan-out, cycles, deletion/recovery and 10,000-edit sessions.

**R4: retain current handling.** Source splicing P95 was at most 0.1 and edits transferred no new source to Wasm, so a segmented source buffer was not justified. A structure edit reached 2,583 recursive shift probes with self-time P95 of 4.1, motivating an uninstrumented translation comparison. These cases verify an unchanged suffix with no ID renumbering. Every strategy must deliver a materialized public JS tree.

| Fixture | Ranges | Initial packed upload | Translate P95: current / deferred JS / Rust | Including structuredClone |
|---|---:|---:|---:|---:|
| Short shift | 199 | 1,592 B | 0.0879 / 0.0348 / 0.0427 | 0.5320 / 0.5338 / 0.5378 |
| Long, 50,000 units | 1,221 | 9,768 B | 0.4248 / 0.1616 / 0.2205 | 3.5669 / 2.9786 / 3.0580 |

The packed Rust kernel improved the long case by about 14.3% including clone, did not improve the short case, and lost to specialized JS. For both sources and all three strategies, 10,000 translations checked the final node each time and the full suffix with GC at each 1,000-operation checkpoint. Retained JS heap from checkpoint 5 to 10 grew by 320 to 4,704 B. The largest sampled post-GC heap was 18,710,984 B, with fixed Wasm memory of 1,179,648 B. This is not a full-engine soak result.

**R5: retain JS.** Only the pure numeric discount formula `price * (1 - rate / 100)` was specialized, with one fixed rate or two columns of row-wise inputs. Copy in, compute and return to JS arrays were all timed. The 56 correctness checks included negative zero, non-finite input, overflow, error order and resource boundaries. None of the ten array and six table sizes started a run of at least three sizes meeting the 30% advantage over specialized JS in every block through the largest size. P95 generic interpreter / specialized JS / Rust: 10,000 entries 2.8503 / 0.0468 / 0.0738; 1,000 rows 0.27997 / 0.00437 / 0.00773. The gain comes from specialization. Scalar interactions, host callbacks and generic budgets stay in JS.

**R6: no native port.** The actual consumers can all use the TS SDK. A separate CLI, language service or batch environment that cannot run JS would justify comparing cold startup, throughput, peak memory and diagnostic parity on the same corpus. A native implementation would need to match shared semantics, plugin manifests, authored spans, dynamic state and export. There are no native CLI results.

## Cost and compatibility

The test-only R1/R2 binary was 28,956 B (11,270 gzip), R4 15,644 B (6,288 gzip), and R5 17,244 B (7,122 gzip). The unminified UTF-8 LF adapter source was 7,594 B (2,519 gzip). The measured linear memory for R1/R2 and R5 was 1,179,648 and 1,310,720 B respectively. These are separate artifacts, not shipped-size changes.

The normal library build passed 5,742 Wasm record checks, 5,896 V3 differentials and 5,586 default synchronous vs explicit JS comparisons (2,647 rust-blocks, 2,704 rust-index, 235 JS). These validate the production paths only: none of these experimental kernels qualified for dispatch in the shipped compiler.

Playwright Chromium, Firefox and WebKit each passed 14 Worker cases, including default selection, disabled Wasm, ABI mismatch, traps, external resources, bad MIME, missing or corrupt assets and races. Playwright WebKit is not native Safari. The 1,006-file `npm pack --ignore-scripts --dry-run --json` inventory excluded the experiment directories. This is not a publication, deployment or physical-device sign-off.

The evidence contains SHA-256 digests for 22 inputs in `files` and `diagnostics.inputHashes`. Replay the two summary commands over the original JSON files and compare the UTF-8 LF bytes of `artifacts/p4-rust/evidence.json` to the checked-in digest.
