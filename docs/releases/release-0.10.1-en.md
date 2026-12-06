# ReactiveMD 0.10.1

**English** · [中文](release-0.10.1-ch.md)

Install `reactive-md@0.10.1` from npm:

```sh
npm install reactive-md@0.10.1
```

Release notes for the 0.10.1 patch release (2026-12-07).

## Highlights

### Ordered dataset queries

`row(stations, 0)` and `row(stations, 'bikes')` return a row as a string list in header order, including the key column. `column(stations, 2)` and `column(stations, 'Lead')` return a column in source row order. A numeric selector is a zero-based position, and a string selector matches a row key or column header. `lookup` accepts the same selectors: `lookup(stations, 'bikes', 'Lead')` returns a cell, `lookup(stations, 0)` returns a whole row, and `lookup(stations, 'Lead')` returns a whole column. A missing whole row or column returns an empty list, a missing cell returns `null`, and an existing empty cell returns an empty string. Datasets keep the authored row and column order. The `row` and `column` selectors accept expressions, `lookup` selectors use numeric or string literals, and a bound value can index the returned list, as in `row(stations, selected)[2]`.

### Interpolation quotes in attribute values

A quote inside `{{ ... }}` belongs to the expression, including a quote that reuses the attribute quote style. `value="{{["yaozi"]}}"` parses as one attribute value, and following attributes keep parsing. The component tag end uses the same interpolation-aware scan. The editor highlighting and completion scanners read the closing attribute quote through the compiler's interpolation scanner, so authoring tools agree with compilation.

### Source fallback for tolerant previews

Streaming previews and `strict: false` final previews show the original text for regions that fail to compile or render, and their diagnostics remain in the final diagnostics. A complete invalid syntax declaration still shows the document error panel. If compilation cannot produce a usable document, such as a budget failure, the preview shows the source as text. Hosts that render a precompiled document with `LocalDocumentView` can set `recoverRenderErrors` for the same fallback and diagnostic callback.

### Faster compilation and editing

Compile jobs are scoped per document and previews update per binding: a Worker job applies only to its scheduled document, and a view re-renders the nodes whose bindings changed. Repeated default compilations reuse a compiler-owned snapshot, and an isolated prose-line edit patches the previous result without rebuilding document metadata.

Block controls are projected directly. A single-binding write is validated against private state, a frozen snapshot is materialized on the first read of each revision, and views reuse cached subtree reset tokens across value writes.

An edit that changes only a plain-text label on a standalone numeric control keeps the validated binding and is patched without recompiling the document. React notifies only the controls whose labels changed, and source-navigation markers refresh after the commit.

## Compatibility

`local-draft-4` remains current. The SDK contract `0.7.0`, `component-protocol-3`, `reactive-md-theme-1` and `reactive-md-state/v1` are unchanged; existing document sources and state files need no migration. This release pairs with `reactive-md-editor@0.3.1`, which declares `reactive-md@^0.10.0`; publish the two together. The Demo candidate follows its own repository workflow.
