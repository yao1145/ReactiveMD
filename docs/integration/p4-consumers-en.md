# One quote in four hosts

[简体中文](p4-consumers-ch.md) · [Source](../../examples/p4-consumers/)

The unit price is 200. At 15% off both the inline expression and the named `total` show **170**. Move the rate to 20% and both show **160**. The no-script file keeps the exported result.

The independent example keeps its 0.11.0 lock as an upgrade baseline. After reproducing it, run `npm install --save-exact --strict-peer-deps reactive-md@0.11.1` and commit the updated lock. The private selector requires a local build.

## Run from an empty directory

Copy the contents of [examples/p4-consumers](../../examples/p4-consumers/) into an empty folder outside the checkout. With Node.js 22.12+ and npm, run:

```sh
npm ci --strict-peer-deps
npm ls --all
npm run build
npx playwright install chromium firefox webkit
npm test
npm run preview
```

Open the printed URL under `/guides/quote/`. For a quick check, `npm test -- chromium` runs one browser. The build uses public package exports and the installed CLI. The tests open the production files, not the Vite development server. They write browser versions, requested Worker and Wasm paths, and lifecycle counts to `dist/consumer-check.json`.

The lock installs `reactive-md@0.11.0`, `reactive-md-editor@0.4.0`, React and React DOM 19.3.1, Vite 8.3.5 and Playwright Test 1.64.1. The editor declares `reactive-md@^0.11.0`; React and React DOM must satisfy `^19.0.0`. Vite is an optional engine peer (`^8.0.0`) used by this host. Run `npm ls reactive-md react react-dom` if hooks fail or types disagree. Resolve incompatible ranges rather than bypassing the peer check.

## Four paths, one source

| Open | Implementation and acceptance |
| --- | --- |
| [Browser ESM](../../examples/p4-consumers/browser/main.js) | `LocalCompileScheduler` starts a [module Worker](../../examples/p4-consumers/browser/worker.js). Vite emits `reactive-md/compiler/v3.wasm?url` under the same base. Serve it as `application/wasm`. The page shows the execution mode and backend. A CSP that blocks Wasm, a missing file or a bad digest selects JS in the Worker. Without a Worker, compilation runs on the main thread; blocking Wasm as well selects JS there. Each case must still compute 170 → 160. |
| [React and Editor](../../examples/p4-consumers/editor/main.jsx) | Type in A, move the slider, save, then open B. Each document owns its source and public parameters. Return to A or reload to restore the saved values. Closing the editor unmounts CodeMirror and the preview and retires the private Workers. |
| [SSR and hydration](../../examples/p4-consumers/ssr/view.mjs) | The [build](../../examples/p4-consumers/build.mjs) renders one request-scoped runtime and disposes it. The [client](../../examples/p4-consumers/ssr/hydrate.js) uses the same source and identifier prefix. Tests compare the visible text with JavaScript disabled, verify that React kept the original article, then count one runtime subscription and zero after close. |
| [Static site and offline HTML](../../examples/p4-consumers/package.json) | `npm run export` runs the CLI twice against `dist/quote.reactive.md`. `static.html` contains no scripts. Open `offline.html` directly from disk. Its first screen works without scripts; with scripts it restores the precompiled document and updates the price. Tests open the file in two fresh offline contexts and reject HTTP(S) requests. |

For a different deployment path, update the base in both `build.mjs` and the preview command, and adjust the test prefix. A 404 for the Worker usually means the host served the wrong base or omitted its hashed asset. Inspect the requested URL and response type before debugging the compiler.

## Verify registry and candidate bytes

From the engine checkout, after installing the Playwright browsers:

```sh
node scripts/verify-p4-consumers.mjs
node scripts/verify-p4-consumers.mjs --engine path/engine.tgz --editor path/editor.tgz
node scripts/verify-p4-consumers.mjs --engine path/engine.tgz --editor path/editor.tgz --functions --selector path/selector.tgz
```

The last command needs the P4 engine and the [discount selector](../../examples/p4-discount-selector/), built against the same engine. `--functions` installs the [two-argument quote](../../examples/p4-consumers/extras/functions.mjs) in that copy of the project. The offer is negotiated once in each host. The CLI reads its serializable result from `dist/declarations.json` via `--document-expressions`. An unsupported protocol stops the build instead of silently switching to arithmetic.

`--selector` adds a [plugin editor](../../examples/p4-consumers/extras/selector/main.jsx) to the preview index. Edit the quote, click **20%** and compare the previous rate. **Save source** downloads the draft, not the reader's ephemeral state. Put it at `dist/selector.reactive.md` in the printed project and run `npm run export:selector`. The CLI discovers the preset in `selector/plugin/` and generates `dist/selector-static.html` and `dist/selector-interactive.html`. Omitting the preset leaves the tag unregistered. Browser tests repeat the download and export with a unique marker per browser, then check the edited text and price offline.

Offline bundles label plugins and themes with project-relative paths, keeping nested names and using `/` separators. Regular apps, hot updates, imports and file watchers still use the actual paths. The test exports the same draft and plugin again in a second directory with spaces and Chinese characters. Both the static and interactive outputs must be byte-identical across directories, contain neither project root, and the relocated copy must still work offline.

The [runner](../../scripts/verify-p4-consumers.mjs) prints a new project directory. The registry path checks the released archives against their SHA-256 digests and uses the committed lock unchanged. The candidate path copies both archives to content-addressed filenames and resolves a separate lock before running the same strict install. The gate checks lock and installed-tree integrity, one copy of each runtime, and the resolved exports against the archives. Read `consumer-result.json` and the step logs there. `--install-only` and `--browser chromium` report partial coverage. Playwright WebKit does not certify native Safari.
