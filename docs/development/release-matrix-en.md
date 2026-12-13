# Cross-repository candidate checks

Run from the ReactiveMD root with Node.js 22.12+, npm, Git, tar and the Playwright Chromium / Edge installations required by the Demo. Use trusted local checkouts: this command executes their build and test scripts.

```sh
node scripts/verify-release-matrix.mjs . ../ReactiveMD-Editor ../ReactiveMD-Demo
```

The runner pins each HEAD and Git tree, excluding uncommitted edits. It installs, re-locks, packs and tests only in the printed temporary directory. It never publishes packages or deploys the site. With a populated npm cache, set `npm_config_offline=true` first. Keep the evidence or remove the isolated copies after inspection.

## Interpreting the two tracks

- **Original compatibility.** Build the Editor against the exact engine candidate, then use both tarballs in the Demo. Keep the three original private fixtures and the Tetris peer assertion intact. Confirm that strict installation fails for the known peer ranges before using the Demo CI flag `--legacy-peer-deps` for the original tests, production Worker matrix, editor, browser and offline checks.
- **Exact-version trial.** Verify the full SHA-256 of each allowlisted fixture. In the temporary copy only, replace `peerDependencies["reactive-md"]` with the tested version `0.10.1`. Verify all other manifest fields, the file inventory and every payload digest. Install with `npm ci --strict-peer-deps`; confirm the old peer assertion fails for the expected reason before adapting just that line. Rerun tests, build, Worker parity and plugin checks.

Passing both tracks preserves historical compatibility coverage and validates a narrowly scoped peer trial. **The original Demo still has a strict-install blocker.** Do not publish trial archives, copy them back into vendor or treat them as an upstream compatibility declaration. Review the allowlist and expectations before changing the engine version, fixtures or assertion.

`inputs.json` records commits, trees and tool versions. `result.json` contains candidate digests and both outcomes. Inspect the step logs, `peer-trial.json` and both `*-gate.json` reports for details. These are local browser checks, not production, physical-device or native Safari validation.

## Checking existing installations

After building the engine SDK, pass both archives and consumer directories **already installed from those archives**:

```sh
node scripts/verify-consumer-candidates.mjs engine.tgz editor.tgz ../ReactiveMD-Editor ../ReactiveMD-Demo
```

This read-only check compares versions, content-addressed names, SHA-256, npm SHA-512, root and installed locks, duplicate instances and installed bytes of the compiler, Wasm, SDK and Editor public entries. Exit code 0 means the check passed; 1 indicates a package, entry or dependency mismatch; 2 means the bytes match but incompatible engine peers remain.
