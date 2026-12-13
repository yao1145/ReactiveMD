# Cross-repository candidate checks

Run from a trusted ReactiveMD checkout. Install Node.js 22.12+, npm, Git, tar, Rust with the `wasm32-unknown-unknown` target, Playwright Chromium/Firefox/WebKit and a browser for the PDF tests. With cached dependencies you can set `npm_config_offline=true`.

```sh
node scripts/verify-release-matrix.mjs --prepare . ../ReactiveMD-Editor ../ReactiveMD-Demo
node scripts/verify-release-matrix.mjs . ../ReactiveMD-Editor ../ReactiveMD-Demo
```

Transfer and commit the candidate files **between these two commands**. Both commands pin the three HEADs and Git trees and build only in the printed temporary directory. Neither includes uncommitted edits, publishes a package or deploys the site.

1. **Prepare.** Update the required versions, protocols and tests in the three repositories. `--prepare` builds the engine, builds Editor and private examples against its tarball, and regenerates the Demo lock in isolated snapshots. Review `pins.json` and transfer the new Editor and Demo `vendor/` files, `package.json`, `package-lock.json` and updated notices. Update the Demo inventory and the versions and full digests in the engine's `docs/compatibility/compatibility-manifest.json`. The manifest is excluded from the package; other changes to published files require a fresh preparation. Commit before verifying. A `staged-only` run is not acceptance.
2. **Verify.** Run without the flag. Each checkout must pass `npm ci --strict-peer-deps` and `npm ls --all` without re-locking. All five rebuilt packages must match the committed archives byte for byte, including the corresponding lock and install records. The checks cover engine, Editor and Demo builds and tests, Rust and public API differential checks, default and explicit Workers, no Worker, unavailable Wasm, precompiled recovery, browser interactions, SSR hydration, script-free static output, CLI, PDF and offline export. Browser coverage does not imply physical-device or native Safari testing.

`inputs.json` records commits, trees and tool versions. Inspect the step logs, `consumer-gate.json` and `result.json`. Only the default run can produce `verified`. Use the same platform and toolchain to reproduce package bytes. Investigate any differences rather than replacing lockfiles during acceptance or disabling peer enforcement.

## React 19 and the private fixtures

Mafs 0.21 imports a default hook from `use-resize-observer@^9`; 9.1.0 declares React peers through 18. Upstream 10.0.0 supports React 19 but uses a named export. `scripts/mafs-resize` is a private build-only adapter. Recheck and remove it when upgrading Mafs. The engine bundles the plot code. A separate production install with `--omit=dev` verifies one React instance, no installed adapter and real pointer tracking across width changes.

2048, Tetris and the sci-fi theme come from the engine commit's `examples/`. They declare only the exact tested engine version. No historical archive is patched. Both games must also pass interactive, static, SSR and offline tests.

## Checking an existing install

```sh
node scripts/verify-consumer-candidates.mjs engine.tgz editor.tgz ../ReactiveMD-Editor ../ReactiveMD-Demo
```

Build the engine and install both consumers first. This read-only command checks names, versions, filenames, SHA-256, npm SHA-512, locks, duplicate instances, public entries and fixture resources. Exit 0 means success, 1 means a package or dependency mismatch, 2 means incompatible engine peers remain.
