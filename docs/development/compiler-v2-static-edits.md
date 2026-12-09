# V2 static Markdown edits: source to rendered document

Baseline: `5fae155` on `feat/compiler-v2`. Candidate source: `5ee2b23`. Both are V2; these ratios do not use V1 or the working copy. The measured unit is one edit to an already mounted document unless a row says initial mount.

## Where the time went

An edit already reparsed only the affected syntax spans. The static publisher nevertheless lowered every block, allocating new output nodes even when IDs, offsets and text were unchanged. The runtime rebuilt its index and the view revisited the whole article to produce the same HTML.

The read-only V2 view session now reuses roots outside the edited window. A shifted suffix with the same postorder IDs keeps its syntax identity but receives new absolute ranges; a changed node count invalidates suffix IDs. The runtime skips untouched roots. The React view caches plain native elements by block identity and the assigned heading slug, keeping the root DOM boundary in both live and cached modes. Navigation, tracing, task controls, code blocks and nested headings still use the general renderer. Standalone/public compiler results remain independently mutable.

## Integrated browser entry

Windows; Intel Core Ultra 5 125H; Node 22.19.0; headless Edge 135.0.3179.66. Each checkout ran five fresh pages in alternating order, with two warmup edits and seven measured edits per page (35 edits per case). Times below are milliseconds, baseline → candidate. The static article contains 600 sections with a heading, formatted paragraph and list each (1,800 root blocks). The first heading changes in the viewport. The variable-width case alternates shorter/longer labels; the overwrite keeps the width fixed.

| Document / edit | Source → DOM commit, median (p95) | Commit speedup | Source → frame proxy, median | Initial frame proxy, median |
| --- | --- | ---: | --- | --- |
| Static, equal-width overwrite | 20.9 → 2.9 (32.5 → 4.7) | 7.21× | 42.9 → 18.4 | 165.2 → 161.4 |
| Static, variable width | 24.0 → 5.2 (36.5 → 7.8) | 4.62× | 46.8 → 19.0 | 192.1 → 190.1 |
| Mixed reactive article, 600 sections | 21.9 → 20.4 (36.4 → 31.2) | 1.07× | 42.3 → 43.9 | 259.6 → 255.0 |
| 1,000 sliders, label edit | 1.9 → 1.8 (3.2 → 3.1) | 1.06× | 10.4 → 13.6 | 283.3 → 283.3 |

Commit requires the new visible text; the harness also checks the expected full DOM and retains the edited element. The frame proxy waits for two animation-frame callbacks after commit. It includes scheduling and is not a measurement of physical pixel presentation. In the control case, the median frame proxy worsened by 3.2 ms despite a similar commit time. Neither control nor mixed-document input took the new static projection path.

## Separate compile / runtime / React timing

The direct host uses the same shared compiler, then explicitly adopts its result and flushes the React document view. Medians below are from a separate five-page run, not additive components of the integrated timings.

| Static edit | Compile | Runtime adoption | React commit |
| --- | --- | --- | --- |
| Equal-width overwrite | 2.5 → 0.2 | 2.9 → 0.1 | 12.5 → 2.5 |
| Variable width | 2.4 → 1.6 | 2.9 → 0.8 | 12.7 → 2.2 |

Equal-width compile was 12.5× faster; variable-width editing still has to publish valid absolute ranges for the suffix. On a fresh page, candidate browser style + layout alone took 76.0–76.3 ms (DevTools metrics), above the roughly 33–38 ms budget for a fivefold reduction in the initial integrated frame. These data support the fivefold goal for some hot paths, not for cold loading, mixed documents, or the final visible-frame proxy. Changing how much is mounted initially is a different tradeoff; selection, fragment navigation, printing and accessibility would need their own checks.

## Reproduce

Start with independent candidate and baseline checkouts and the same lockfile dependencies installed. Run in the candidate checkout (replace the baseline path as needed):

```sh
node scripts/benchmark-compiler-render-v2.mjs --baseline-root=../compiler-v2-dot-baseline --baseline-version=v2 --cases=static-article-600,static-article-600-overwrite,article-600,controls-1000 --mode=integrated --samples=5 --warmups=2 --edits=7 --output=integrated.json
node scripts/benchmark-compiler-render-v2.mjs --baseline-root=../compiler-v2-dot-baseline --baseline-version=v2 --cases=static-article-600,static-article-600-overwrite --mode=direct --samples=5 --warmups=2 --edits=7 --output=direct.json
```

The [sample data](../../benchmarks/compiler-v2-static-edits.json) retain the two runs' metric samples, medians and p95 (ms, rounded to three decimals). The integrated path additionally exercises colliding heading slugs, current navigation ranges, task markers and transition into a reactive document. No editor or demo build, live deployment or mobile browser was timed.
