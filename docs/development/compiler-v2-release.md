# Default compiler and deployment verification

The checkpoint compiler is the only local editing engine. The default `compileLocal`,
`LocalReactiveDocument`, Worker handler, and synchronous scheduler and pool all use it.
`reactive-md/compiler/session` exports `LocalCompileSession` and `createLocalCompileSession`
for a host that manages its own document session. A Worker that cannot start or
that stops responding can still be replaced by synchronous compilation using
the same engine. This is a transport fallback, not an engine selector.

Document-wide Markdown parsing and deterministic recovery remain necessary for
syntax that needs context across checkpoints. Minimal and standard compiler
assemblies continue using the shared document grammar with their respective
capabilities. SDK, saved-state and wire protocol version labels identify data
formats; they do not select a compiler.

The default React entry renders stock components synchronously for SSR and
hydration. Use the same entry and props on server and browser, including the same
React identifier prefix if one is configured. The explicit deferred-view
alternative only changes how views load; it does not select a different compiler.
ELK still loads only when a diagram requests asynchronous layout.

Run `npm run build` and `PLAYWRIGHT_ENGINE=chromium npm run test:v2-hydration:browser`
(or `firefox` / `webkit`) to check the built package's default entry. The test
checks script-free output, server rendering and hydration with a retained live
control. The macOS CI job uses Playwright WebKit; it is not a substitute for
testing installed Safari.

The performance job compares with an external checkout of the PR base or
`main`, recording P50 and P95 for cold import, compile, edit, DOM commit and
frame proxy. The baseline checkout determines which engine it supplies; no
retired engine is built from the candidate. Timing alerts require both a 25%
and 5 ms regression at the same percentile. Correctness assertions fail CI.
