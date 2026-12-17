# ReactiveMD 0.11.3

**English** · [中文](release-0.11.3-ch.md)

This patch for 0.11.2 fixes hybrid Wasm parsing across local syntax fallbacks and reduces work on first render and diagram display.

- Hybrid Wasm revisions keep the Rust block records for unaffected blocks when isolated regions are delegated to the shared grammar, including isolated native HTML. The Wasm ABI is 9; the embedded module and the external asset move with the engine package. Session stats report `wasm.fallbackRegions` and `fallbackCodeUnits`, and a declined Wasm candidate can report `syntaxFallback`.
- Ordered diagrams use the built-in ordered layout without loading ELK. Layered diagrams load the ELK chunk on demand.
- First render projects anchors and footnotes in one pass and skips unused anchor metadata. Long documents apply earlier offscreen containment to headings, lists, prose and interactive blocks while keeping native search, focus and printing.
- Fenced code highlighting can be prepared in a Worker through the new `reactive-md/react/code-highlights` entry (`prepareLocalCodeHighlights` and `acceptLocalCodeHighlights`). Views that do not receive hints keep the synchronous path.
- The companion editor is 0.4.2. It declares engine peer `^0.11.3`, builds its analysis Worker against 0.11.3, and reduces synchronous initial mount work and source-coordinate lookups.

Install the matching engine and editor when using a bundled author-analysis Worker:

```sh
npm install reactive-md@0.11.3 reactive-md-editor@0.4.2 react@^19.0.0 react-dom@^19.0.0
```

Deploy the page and Worker assets together. Rebuild precompiled documents and standalone HTML if they were built with a different engine package. The syntax revision remains `local-draft-4`, the SDK contract remains `0.7.0`, and the component and theme protocols are unchanged. For the previous release, read the [0.11.2 release notes](release-0.11.2-en.md). See [compiler and Worker integration](../integration/compiler-en.md), [progressive rendering](../integration/progressive-precompiled-en.md) and the [public API reference](../reference/public-api-en.md) for the applicable paths.
