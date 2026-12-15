# ReactiveMD 0.11.2

**English** · [中文](release-0.11.2-ch.md)

This patch for 0.11.1 reduces work on two paths: from editing a document to getting a preview, and from receiving a large interactive document to laying it out.

- The Wasm front end retains Rust block records when it can delegate isolated regions to the shared parser. Ambiguous parsing boundaries still take the full parser path.
- Literal edits can reuse macro-aware syntax for author analysis. Compatible Workers and hosts that pass an `onPreview` callback to `LocalCompileScheduler` can display the document before the author analysis arrives for the same revision.
- Long previews reuse unaffected rendering ranges and can defer offscreen layout for eligible interactive nodes. Charts and galleries use observed container sizes rather than forcing the initial measurement.

Install the matching engine and editor when using a bundled author-analysis Worker:

```sh
npm install reactive-md@0.11.2 reactive-md-editor@0.4.1 react@^19.0.0 react-dom@^19.0.0
```

Deploy the page and Worker assets together. Rebuild precompiled documents and standalone HTML if they were built with a different engine package. The syntax revision remains `local-draft-4`. When upgrading from 0.11.0, also read the [0.11.1 migration guide](release-0.11.1-en.md).

Gains depend on the document and the interaction. The large-document layout comparison improved, but the cross-block editing target and the immediate-keystroke latency target were not established. See [compiler and Worker integration](../integration/compiler-en.md) and [progressive rendering](../integration/progressive-precompiled-en.md) for the applicable paths.
