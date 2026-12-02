# ReactiveMD 0.10.0

**English** · [中文](release-0.10.0-ch.md)

Install `reactive-md@0.10.0` from npm:

```sh
npm install reactive-md@0.10.0
```

Release notes for the 0.10.0 feature release (2026-12-01).

## Highlights

### Local-draft-4 and migration

The engine now accepts `local-draft-4` sources. Native Markdown datasets, `<else>` branches, the new expression helpers and the array transforms belong to this revision. Sources that declare `local-draft-3` must migrate with `reactive-md migrate` before this engine accepts them; the migration reports each newly active `<else>` and `<dataset>` tag at its source position. Draft-4 helper and transform names remain valid binding and declaration names, and a name followed by `(` selects the call form.

### Conditional else branches

A sibling `<else>` pairs with an `<if>` in the same container. It must directly follow the `<if>`; comments and blank lines may separate them, and an `<if>` accepts at most one `<else>`. Interactive and static output render both branches, and a branch pair keeps shared bindings and state consistent.

### Expression helpers and bounded transforms

`??` returns its right side only when the left side is null, so `0`, `false` and the empty string pass through. New helpers cover number and string conversion, collection (`join`, `range`, `split`), dates (`dateAdd`, `formatDate`) and blank text (`ifBlank`); `round` accepts an optional digit count. `filter`, `map` and `sortBy` derive arrays with `item` and `index` in their expressions. Each expression is bounded at 10,000 elements, 50,000 condition, projection or key evaluations, three nested transform levels and a 100,000 UTF-16-unit string budget.

### Generated data views and dynamic choices

`chart` reads `<column>` children from an array through `rows`, the same way `data-table` generates rows. Generated cells and chart readouts honor column `format`, `digits`, `currency` and `locale`; static Markdown table cells and chart axes keep their plain display. `data-table` adds `searchable`, `sortable`, `page-size`, `bind` and `initial`. Selectors accept `options="{{ expression }}"` for a string array; the array replaces `<option>` children and supplies both values and labels.

### Data-table summaries and alignment

Numeric columns accept `summary="sum"` or `summary="average"` and format the footer with the column format. `align` sets table or column alignment, `row-align` chooses alignment per body row from `item` and `index`, and a static `empty` replaces the default empty-table message.

### Interaction macros

Documents declare `<!-- reactive-md: local-draft-4 + macros -->` and define reusable control groups with `<macro name="…" params="…" outputs="…">`. `<use macro="…">` calls may appear before the definition. Parameters accept static text or one complete expression, outputs map to caller bindings with `bind-<output>`, and nested calls read their arguments in the parent scope. Each instance owns its bindings; Panel Reset restores that subtree. Limits cover 50 macros, 20 parameters and outputs per macro, 200 instances and eight nesting levels.

### Inline typography and scoped fonts

`<text>` accepts `size` in theme steps or pixels and `font` from the theme tokens or a registered alias. Hosts register aliases with `defineLocalFont` and `createReactHost({ fonts })`; themes add aliases through `defineLocalTheme` or `theme.json`, and the directory loader inlines relative font files. A same-name theme alias takes precedence over a host alias.

## Compatibility

This release publishes `local-draft-4` and is a breaking syntax change. Migrate draft-3 sources and re-export state files after migration so the source digest is current; the state protocol remains `reactive-md-state/v1`. The SDK contract `0.7.0`, `component-protocol-3` and `reactive-md-theme-1` are unchanged. This release pairs with `reactive-md-editor@0.3.0`, which declares `reactive-md@^0.10.0`; publish the two together. `reactive-md-editor@0.2.1` stays on the `0.9.x` engine series, since its `^0.9.2` peer does not accept `0.10.0`. PDF export remains a preview feature; layout, pagination and print diagnostics may change. The Demo candidate follows its own repository workflow.
