# V2 mixed-document edit latency

Baseline `10ca9da`; candidate `24d21c0`. Both use Compiler V2. The fixture has 600 sections, each with a heading, a formatted paragraph containing an interpolation, and a list. One slider feeds all 600 expressions. The two workloads replace text of variable length in the first heading or in the first paragraph beside an unchanged expression.

## Bottlenecks and changes

A title edit already reused compiler semantics: 1.2 ms compile versus 18.6 ms React in the direct host. The edit changed source positions for the remaining roots, so React revisited the whole article. An edit beside an interpolation did more work still: the compiler reevaluated the document solely because the edited paragraph contained an expression.

V2 now retains the syntax identity of shifted, unchanged roots while publishing their current UTF-16 offsets. Plain markup and paragraphs or headings with a direct, subscribed interpolation can reuse their React elements. The interpolation retains the live binding subscription without capturing an old document or heading map. A structural or expression change still goes through the general compiler. Code, task items, nested headings, source navigation and tracing still use their original render paths.

## Windows / Edge measurements

Five alternating pages per checkout, two warmup edits and seven measured edits per page (35 edits per workload and mode). Intel Core Ultra 5 125H; Node 22.19.0; headless Edge 135.0.3179.66. All times are milliseconds, baseline → candidate.

| Edit through the V2 React entry | DOM commit median (p95) | Commit speedup | Visible frame proxy median | Cold initial frame proxy median |
| --- | --- | ---: | --- | --- |
| Heading text | 19.5 → 5.5 (30.7 → 6.5) | 3.55× | 41.9 → 18.8 | 198.5 → 192.6 |
| Prose beside an interpolation | 43.5 → 5.8 (55.0 → 7.8) | 7.50× | 52.1 → 18.3 | 197.6 → 200.4 |

The harness checks the updated content, complete DOM and DOM identity at the edited target. Independent checks on the first page in each run press the slider's right arrow, confirm the first and last expressions update, edit again while the slider value is non-default, and confirm the expressions still respond to the left arrow. Frame time includes two animation-frame callbacks after the DOM commit and is a proxy, not measured physical presentation.

| Edit in separate direct timing run | Compile median | Runtime adoption median | React commit median |
| --- | --- | --- | --- |
| Heading text | 1.2 → 1.8 (0.6 ms slower) | 0.8 → 0.8 | 18.6 → 2.8 (6.64×) |
| Prose beside an interpolation | 18.1 → 1.8 (10.06×) | 3.6 → 0.8 | 21.9 → 2.7 (8.11×) |

The heading edit still has to refresh absolute offsets; keeping block identities adds a compile-time bookkeeping cost. The cold frame did not improve consistently, and browser style plus layout still used about 76–82 ms on the candidate. The fivefold target holds for DOM commit when editing text beside an interpolation, not for the headline scenario end to end, the cold mount, or either frame proxy. The Editor and Demo vendor packages and deployed app were not changed or timed.

## Reproduce

With the two checkouts and the same lockfile dependencies, run from the candidate:

```sh
node scripts/benchmark-compiler-render-v2.mjs --baseline-root=../compiler-v2-dot-mixed-base --baseline-version=v2 --cases=article-600,article-600-prose --mode=integrated --samples=5 --warmups=2 --edits=7 --output=mixed-integrated.json
node scripts/benchmark-compiler-render-v2.mjs --baseline-root=../compiler-v2-dot-mixed-base --baseline-version=v2 --cases=article-600,article-600-prose --mode=direct --samples=5 --warmups=2 --edits=7 --output=mixed-direct.json
```

The [measurement samples](../../benchmarks/compiler-v2-mixed-edits.json) omit workstation paths and retain medians, p95, and individual wall-clock samples for the main metrics.
