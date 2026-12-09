# V2 release candidate

`LocalReactiveDocumentV2` compiles through V2 and renders stock components synchronously for SSR, no-JavaScript output and hydration. Use the same entry and props on server and browser, including the same React identifier prefix if one is configured. The existing `LocalReactiveDocument` default is unchanged. `LocalReactiveDocumentV2Lazy` is an opt-in client-only alternative: stock component modules are fetched on demand, so this entry is not intended to generate server markup. Either API still loads ELK only when a diagram requests async layout. The synchronous diagram layout can be rendered without it.

Run `npm run build` and `PLAYWRIGHT_ENGINE=chromium npm run test:v2-hydration:browser` (or `firefox` / `webkit`) to check the built package. The test serves actual server output, deliberately disables JavaScript, then verifies browser hydration on a separate page with DOM identity and a live control. The macOS CI job uses Playwright WebKit; it is not a substitute for testing installed Safari.

The PR performance job runs the compiler and integrated SSR-safe view against the same runner's checked-out PR base (`main` for a normal release PR). The summary and artifact record P50 and P95 for cold import, compile, edit, DOM commit and frame proxy. A warning requires at least 25% and 5 ms regression for the corresponding percentile. Timing warnings do not fail hosted-runner jobs; correctness assertions still fail. Compare artifacts before changing defaults.

There is no default switch in this candidate. The optional V2 Worker still requires a host-provided `createCompilerV2CompileSession`; the normal engine fallback remains supported.
