# Check a stateful plugin with the discount selector

**English** · [中文](p4-plugins-ch.md)

Start with the [discount selector](../../examples/p4-discount-selector/README.md). At a price of 200 and a discount of 15%, the total is 170. Click 20% to change it to 160, then **Compare · 15%** to return to 170. Use matching local engine and plugin archives. The plugin is private. The published 0.11.0 host can render the packed selector, but lacks the new type inference, migration and lifecycle options below. Check archive digests when version numbers match.

## Compiler and host responsibilities

- The [component declaration](../../examples/p4-discount-selector/src/definition.ts) uses `reactive-md/sdk`. Declare props with `as const satisfies LocalComponentDefinition['props']`, then call `defineLocalComponent<typeof props>(...)`. This lets `defineReactComponent` infer prop names, scalars and enums. Dynamic evaluation can still return null. Ordinary declarations can retain the wider types.
- The package root exports a semantic preset. Send the assembled plain data in `host.config` to the Worker. The React host imports the `/react` preset and calls `createReactHost({ presets: ['default', preset] })` for its `reactConfig`. Services, callbacks and React code stay on the host. Register the same preset on the server and client. Static export shows the current rate. Interactive offline export needs the plugin implementation in its bundle.
- The numeric binding owns the current percentage (an integer from 0 to 100). Only the previous percentage and change count belong to component state. Give each document a distinct `documentId`, use stable and unique `state-key` values and enable `stableComponentKeys` for reorders. Source positions are not identities. Duplicate keys cannot read shared history. Removed components cannot write through retired callbacks.

## Migrations and debugging

`useComponentState` checks component identity before comparing nonnegative integer schema versions. The example upgrades a saved integer to `{ previous, changes: 1 }`. A migration only upgrades older records and the resulting data must pass `validate`. Declining with `undefined`, throwing, a newer schema or a damaged record causes a fresh initialization. Rendering and SSR never rewrite records. Save explicitly or enable `autoSave` for updates.

Pass an observer to `createDiscountSelector` to receive `initialized`, `restored`, `migrated`, `retained` and `released` events. They carry reasons and versions, not source text, keys or saved data. Development StrictMode replays setup and cleanup. A release therefore records effect cleanup, not necessarily deletion. A save through an old hook after unmount or schema replacement returns `local.runtime.state.stale-handle`. The host disposes services it injects.

## Reproduce from a checkout

From the engine root with dependencies and Playwright browsers installed, skip the first line if `artifacts/` exists.

```sh
mkdir artifacts
npm run build
npm pack --ignore-scripts --pack-destination artifacts
cd examples/p4-discount-selector
npm install --no-save --package-lock=false --strict-peer-deps --ignore-scripts ../../artifacts/reactive-md-0.11.0.tgz react@19.3.1 react-dom@19.3.1
npm run check
npm pack --ignore-scripts --pack-destination ../../artifacts
cd ../..
node scripts/verify-p4-plugins.mjs artifacts/reactive-md-0.11.0.tgz artifacts/reactive-md-discount-selector-0.1.0.tgz
```

The script installs both archives in an independent directory with strict peers. It compares JS, Wasm and real Worker documents, diagnostics and author analysis. It checks no-script content, takeover, reorders, duplicates, deletion and restoration, document isolation and StrictMode. See `artifacts/p4-plugins/report.json`.

For prolonged checks replace the path below with a consumer that has strictly installed the identical engine archive and retained its lockfile. The long document cycles through a finite set of renames, errors and repairs; every result is compared with the corresponding fresh JS oracle. The 10,000 schema transitions in the browser are separate from source edits. The post-GC heap summary describes operations 5,000 through 10,000; it cannot substitute for human sessions or physical device checks.

```powershell
$env:RMD_SELECTOR_EDITS = '10000'
node --expose-gc scripts/verify-p4-plugins.mjs artifacts/reactive-md-0.11.0.tgz artifacts/reactive-md-discount-selector-0.1.0.tgz
$env:RMD_V3_CONSUMER = (Resolve-Path ../installed-consumer).Path
node scripts/verify-compiler-stability.mjs artifacts/p4-soak lifecycle churn distinct repeat browser shift long
node scripts/summarize-p4-soak.mjs artifacts/p4-soak artifacts/p4-plugins/report.json artifacts/reactive-md-0.11.0.tgz
```
