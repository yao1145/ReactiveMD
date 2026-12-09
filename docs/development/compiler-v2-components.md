# V2 component compile and first-render performance

Baseline: `45c56b0` (the previous V2 optimization), not V1. The changes are `ed799b3` (shared component contracts and compiler projections) and `9a62a68` (view module isolation). The original in-progress checkout and Demo vendor package were not edited.

## Changes

The compiler was creating a fresh copy of every component manifest before handing the document off to React. The lazy React adapter then normalized and hashed that copy for each instance. V2 now shares each manifest's deeply frozen, serializable form without bypassing validation for arbitrary host data. Single-line leaf components also skip general tree materialization; cached binding records copy only their mutable arrays. The in-progress configuration cache was completed so that the compile and React view configs agree.

Chart, plot, diagram, calendar, and boolean controls load independently. The plot does not load ELK; the chart does not load plot or diagram code; switches and checkboxes do not load the calendar. The full preset and plugin entry points retain their published exports.

## Measurement

Windows / Intel Core Ultra 5 125H / Node 22.19.0 / headless Edge 135.0.3179.66. The full matrix has 47 fixtures; structure-only children (for example columns, tabs, and edges) are measured with their parents. V2 supports all 47 directly and their full compiler output matches the V1 reference. Cold compiler numbers use 31 fresh compiler sessions per build after process warmup. Browser numbers use fresh pages, Vite production builds and alternating A/B order, with three pages per build in the whole matrix and five in the final targeted reread.

DOM commit measures from the first source render until expected markup and labels exist. The frame proxy adds two animation-frame callbacks. Script bytes are decoded JS first fetched after the render starts, not compressed transfer bytes, the full bundle, or a render speed ratio. The harness verifies element counts and exercises select keyboard entry, date open/close, and switch/checkbox behavior in the relevant final cases. It does not time eventual ELK completion or compare actual screen refreshes.

### Final build: five-page rerun

| Fixture | Source → DOM, ms | Frame proxy, ms | Deferred JS, bytes |
| --- | --- | --- | --- |
| select-1 | 51.9 → 52.7 | 65.4 → 60.1 | 97,505 → 97,592 |
| input-500 | 143.3 → 130.9 | 174.5 → 164.2 | 3,149 → 3,149 |
| toggle-500 | 134.4 → 110.8 | 172.4 → 148.1 | 139,749 → 1,872 |
| checkbox-500 | 161.9 → 142.1 | 208.7 → 190.9 | 139,749 → 1,872 |
| date-300 | 276.0 → 249.7 | 389.7 → 373.9 | 139,749 → 23,094 |
| chart-30 | 206.7 → 140.9 | 224.7 → 160.1 | 1,583,828 → 53,402 |
| plot-30 | 194.8 → 138.2 | 236.8 → 183.8 | 1,583,828 → 79,563 |
| diagram-30 | 196.0 → 184.6 | 327.8 → 314.4 | 1,583,828 → 1,456,160 |
| choices-30 | 96.2 → 85.8 | 109.8 → 99.5 | 139,749 → 140,469 |
| timer-30 | 80.6 → 74.9 | 101.8 → 95.1 | 139,749 → 140,469 |

### Whole matrix: three-page browser sweep

The browser sweep included compiler and visual module changes and ran before the separate boolean/calendar chunks were added. For affected groups, prefer the final five-page rows above where available. The two render sweeps are separate; do not combine sample counts. All fixture results are retained, including neutral and slower measurements.

| Fixture | Compile, ms | Source → DOM, ms | Frame proxy, ms |
| --- | --- | --- | --- |
| markdown-1000 | 8.43 → 8.80 | 57.0 → 60.2 | 98.5 → 91.8 |
| input-1 | 0.19 → 0.18 | 50.5 → 41.9 | 67.7 → 59.8 |
| card-1 | 0.14 → 0.13 | 41.8 → 44.9 | 62.8 → 58.5 |
| select-1 | 0.26 → 0.27 | 63.3 → 67.3 | 68.5 → 85.6 |
| slider-250 | 7.79 → 7.28 | 95.9 → 96.1 | 133.3 → 137.8 |
| slider-1000 | 25.90 → 25.99 | 227.3 → 212.3 | 308.2 → 285.3 |
| select-100 | 5.53 → 5.25 | 143.7 → 141.6 | 164.5 → 177.0 |
| select-300 | 14.48 → 14.41 | 272.3 → 264.9 | 329.5 → 320.3 |
| card-150 | 2.40 → 2.16 | 81.0 → 80.1 | 99.9 → 96.1 |
| card-600 | 8.52 → 8.59 | 140.2 → 126.6 | 183.6 → 170.2 |
| table-250 | 3.10 → 2.97 | 67.8 → 63.3 | 94.1 → 87.7 |
| table-1000 | 12.28 → 12.91 | 103.5 → 96.3 | 185.5 → 180.4 |
| number-500 | 16.80 → 16.09 | 128.0 → 120.9 | 199.6 → 192.9 |
| input-500 | 10.99 → 10.29 | 167.9 → 133.0 | 209.7 → 175.9 |
| toggle-500 | 10.26 → 10.28 | 145.3 → 130.9 | 184.7 → 171.5 |
| checkbox-500 | 9.54 → 8.98 | 138.1 → 124.0 | 181.6 → 165.3 |
| date-300 | 6.82 → 5.57 | 242.1 → 224.0 | 343.9 → 326.3 |
| range-slider-300 | 10.30 → 10.16 | 162.2 → 141.9 | 312.6 → 284.8 |
| panel-300 | 5.63 → 5.81 | 65.4 → 70.4 | 113.3 → 115.1 |
| tabs-200 | 11.51 → 11.06 | 120.5 → 114.5 | 174.4 → 174.4 |
| badge-500 | 7.66 → 7.09 | 124.5 → 110.6 | 132.5 → 118.3 |
| alert-300 | 3.84 → 4.73 | 104.1 → 96.2 | 128.5 → 120.4 |
| steps-150 | 8.55 → 8.21 | 104.4 → 106.1 | 161.9 → 165.4 |
| accordion-200 | 6.81 → 7.75 | 114.8 → 95.6 | 216.1 → 197.4 |
| timeline-300 | 5.15 → 6.05 | 75.7 → 76.2 | 121.5 → 121.6 |
| chart-30 | 2.00 → 1.97 | 167.1 → 115.5 | 185.9 → 131.1 |
| plot-30 | 1.44 → 1.36 | 181.0 → 120.0 | 219.1 → 156.2 |
| diagram-30 | 2.07 → 2.05 | 153.1 → 165.3 | 281.2 → 290.7 |
| coordinate-30 | 0.89 → 0.87 | 86.9 → 84.6 | 114.4 → 115.9 |
| gallery-20 | 1.05 → 0.91 | 82.3 → 83.7 | 87.3 → 88.4 |
| textarea-30 | 1.23 → 1.18 | 62.0 → 57.0 | 69.6 → 78.5 |
| choices-30 | 2.00 → 1.89 | 74.4 → 73.0 | 84.3 → 84.4 |
| radio-group-30 | 1.33 → 1.30 | 71.3 → 73.8 | 86.0 → 87.0 |
| multi-select-30 | 1.73 → 1.49 | 82.5 → 75.3 | 101.0 → 88.8 |
| quiz-30 | 1.20 → 1.16 | 71.8 → 79.1 | 89.3 → 94.6 |
| timer-30 | 0.68 → 0.65 | 65.1 → 61.9 | 85.4 → 80.5 |
| counter-30 | 0.80 → 0.74 | 67.9 → 63.2 | 85.9 → 85.5 |
| progress-30 | 0.43 → 0.40 | 62.7 → 63.4 | 82.5 → 76.8 |
| checklist-30 | 1.92 → 1.90 | 69.8 → 72.4 | 82.0 → 88.8 |
| anchor-jump-30 | 0.76 → 0.74 | 65.8 → 64.2 | 74.3 → 74.2 |
| text-30 | 0.47 → 0.46 | 54.9 → 41.9 | 79.1 → 59.8 |
| tooltip-30 | 0.52 → 0.50 | 62.4 → 54.2 | 75.7 → 69.0 |
| section-30 | 0.73 → 0.74 | 56.2 → 57.2 | 76.0 → 80.8 |
| grid-30 | 0.72 → 0.77 | 63.2 → 50.7 | 72.7 → 66.9 |
| if-else-30 | 1.57 → 1.53 | 70.9 → 67.9 | 82.1 → 84.6 |
| validation-30 | 0.72 → 0.71 | 60.1 → 55.9 | 71.9 → 80.8 |
| data-table-30 | 2.72 → 2.66 | 64.4 → 62.6 | 84.2 → 79.5 |

Cold compiler improvements are modest: the median per-fixture speed ratio is about 1.03×. Dense range-slider, select and table fixtures still spend most of their time in semantic/DOM work after the shared improvements. Diagram needs ELK even in isolation; its modest script reduction does not imply an equivalent latency gain. The fivefold target was not reached on this per-component cold benchmark. Choices and timer still load the full controls namespace, so their next improvement is narrowing that dynamic import; their final deferred JS did not decrease. These tests used the experimental engine React entry, not the shipped Demo or Editor bundle.

## Reproduce

From a candidate checkout with the same lockfile dependencies installed alongside a clean baseline checkout:

```sh
node scripts/benchmark-render-components.mjs --validate --all-builtins
node scripts/benchmark-render-components.mjs --baseline-root=../compiler-v2-dot-perf --baseline-version=v2 --compile --all-builtins --samples=31 --output=compile.json
node scripts/benchmark-render-components.mjs --baseline-root=../compiler-v2-dot-perf --baseline-version=v2 --all-builtins --samples=3 --output=render.json
node scripts/benchmark-render-components.mjs --baseline-root=../compiler-v2-dot-perf --baseline-version=v2 --samples=5 --cases=select-1,input-500,toggle-500,checkbox-500,date-300,chart-30,plot-30,diagram-30,choices-30,timer-30 --output=targeted.json
```

[Machine-readable evidence](../../benchmarks/compiler-v2-components.json) contains the samples and medians without workstation paths.
