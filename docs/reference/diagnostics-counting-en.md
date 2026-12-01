# Diagnostics and counting rules

**English** · [中文](diagnostics-counting-ch.md)

This page defines the diagnostics contract, text-length units and resource-budget scopes.

## Diagnostics contract

The machine fields of `Diagnostic` are `code`, `severity`, `range`, `line` and `column`. Its `message` contains default English display text. Hosts call `formatLocalDiagnostic(diagnostic, 'zh')` or `'en'` for localized messages; the editor and CLI use the same function. Optional template identifiers and parameters support localization. Unknown host diagnostics use their original `message`, subject to the display-length limit.

```ts
import { compileLocal, formatLocalDiagnostic } from 'reactive-md';

const result = compileLocal(source);
for (const diagnostic of result.diagnostics) {
  console.log(diagnostic.code, formatLocalDiagnostic(diagnostic, 'zh'));
}
```

Changing language preserves codes, severity and source locations. Existing diagnostic codes keep their meaning within one `0.x` minor series. New codes may be added; an existing code must not be reused for a different error category. Removing, renaming or changing a code's meaning requires a new minor version and migration notes. Display wording may improve; machine consumers should use codes and structured fields.

Ranges are zero-based UTF-16 indexes with half-open intervals `[start, end)`. Lines and columns are one-based; columns count UTF-16 code units. LF advances the line, and CRLF occupies two source code units. Positions always refer to the original, unnormalized source.

Macro diagnostics can include definitions and call sites in `relatedRanges`. Each related range uses the same source indexes and carries a `definition` or `use` role. The primary diagnostic and its related ranges count as one diagnostic.

When the diagnostic limit is reached, new warnings may be omitted; a new error takes priority over an existing warning. Compile errors make `ok` false. Rejected runtime writes preserve committed state and revision.

### Safe native HTML fallback

| Outcome | Machine contract | Host action |
| --- | --- | --- |
| Native HTML converted to inert source | `code: 'local.html.fallback'`, `severity: 'warning'` | The affected HTML is already literal text; this warning can be allowed explicitly |
| Unknown ReactiveMD component, such as `<slidr />` | `code: 'local.component.unknown'` | Report or reject according to the host's component policy |
| Fatal compilation failure | `result.ok === false`, with an `error` diagnostic | Reject the compilation; rendering source text does not change this outcome |

The fallback code covers unsupported native tags, attributes, malformed fragments and native tables in both compilation routes. It does not mean the entire document has no other problems. Capability stripping, such as removing disabled scripts from native HTML, retains `local.html.capability`; it is not source fallback. Existing codes remain registered, but hosts should use the dedicated code for this allowance:

```ts
const result = compileLocal(source);
if (!result.ok) throw new Error('Compilation failed');
const unhandled = result.diagnostics.filter(d => d.code !== 'local.html.fallback');
if (unhandled.length) throw new Error('Document needs review');
// result.document is ready for rendering under the host's HTML policy.
```

Messages and template keys describe the cause and may differ across fallback cases. Use `code` and `severity` for classification. See [HTML source fallback](html-compatibility-en.md#source-fallback) for rendering behavior.

### Array transform diagnostics

| Code | Trigger |
| --- | --- |
| `local.transform.source` | The source argument is not a string or numeric array |
| `local.transform.predicate` | A filter condition does not produce a boolean |
| `local.transform.projection` | A projection result is invalid or mixes strings and numbers |
| `local.transform.key` | A sort key is invalid or mixes strings and numbers |
| `local.transform.order` | The direction is not the literal `'asc'` or `'desc'` |
| `local.transform.depth` | Transforms nest deeper than three levels |
| `local.budget.transform` | Iterations, work or temporary sort keys exceed a limit |

Compile-time errors point at the original argument. Runtime errors keep the call and argument source and appear through the failing computed value, interpolation, row source or cell. When a shared stage budget is exhausted, later transforms in that stage report `local.budget.transform` and completed results follow their component's error rules.

## Text length

| Purpose | Unit |
| --- | --- |
| Source offsets, diagnostic columns, source and string resource budgets | UTF-16 code units, equivalent to JavaScript `string.length` |
| String `len()`, text-control `min-length` / `max-length` | Unicode code points |
| Array `len()` and array limits | Elements |

`😀` occupies two UTF-16 code units and one code point. An `e` followed by a combining accent has two code points. `👩‍💻` occupies five UTF-16 code units and three code points. Length validation does not combine grapheme clusters or normalize Unicode. An unpaired UTF-16 surrogate counts as one string-iteration item.

Compiler initial-value checks, runtime writes and the reference renderer share these rules. Independent string resource budgets are checked in UTF-16 first; the email limit of 254 also uses UTF-16. `countLocalCodePoints(value)` uses the same unit as text constraints.

The document budget counts original source. Attribute values are counted after supported HTML entities are decoded. Concatenation and interpolation also check output length. For example, `&amp;` in an attribute occupies five source code units and one decoded code unit. Line endings inside a quoted attribute still count toward its value length.

## Resource budgets

Length limits include the boundary value; larger inputs are rejected. Independent compilation or evaluation starts a fresh corresponding budget. Cache hits still require the operation's input and state validation.

| Resource | Limit and unit | Scope |
| --- | --- | --- |
| Document source | 1,000,000 UTF-16 code units | Original source for one compilation |
| Syntax nodes | Default 10,000 nodes | All constructions during one parse, including intermediate nodes; configurable per call |
| Interactive macro definitions and signatures | 50 definitions per document, 20 parameters and 20 outputs per definition | Documents with `macros` enabled |
| Interactive macro expansion | 200 instances per document, 8 levels per call chain | Includes nested calls. Syntax node and text budgets also apply to the expanded result |
| Component nesting | 100 levels | Current component parse call chain |
| Tag, attribute and binding names | 128 UTF-16 code units | Each name |
| Theme name | 64 UTF-16 code units | Each theme name |
| String values, attributes and templates | 100,000 UTF-16 code units | Each value or template, including concatenated output |
| Array | 10,000 items | Each array |
| Sum of array member strings | 100,000 UTF-16 code units | All string members of one array |
| Temporary sort keys | 100,000 UTF-16 code units | The keys of one `sortBy`, sharing the string-array content limit |
| Array transform iterations | 50,000 iterations | All `filter`, `map` and `sortBy` calls in one expression |
| Array transform nesting | 3 levels | Transform calls that enclose one position; source and callback arguments both count |
| Array transform work | 1,000,000 work units | All transforms in one expression; AST visits, array elements and string code units are charged |
| Transform stage work | 5,000,000 work units | Each compilation evaluation, runtime transaction or document render; renders of one document revision share it, and a standalone table build uses the same limit |
| Email | 254 UTF-16 code units | Each nonempty email value |
| Compile diagnostics | 100 entries | One compilation, shared by parser and compiler |
| Diagnostic message | 2,000 UTF-16 code units | Each displayed message; excess text is truncated |
| Diagnostic template parameters | At most 16; string values at most 256 UTF-16 units each, total value text at most 2,000 | Serializable parameters of one diagnostic; excess values are truncated or omitted |
| Expression source | 4,000 UTF-16 code units | Each expression |
| Expression AST | 2,000 nodes | Cumulative constructions for one expression |
| Expression parse / AST depth | 100 / 200 levels | Parser call depth / final AST depth |
| Expression evaluation | 10,000 node visits, depth 250 | Each evaluation; short-circuited branches count only when visited |
| LaTeX source | 50,000 UTF-16 code units | Each formula |
| LaTeX tokens / AST | 20,000 tokens / 5,000 nodes | Parsing one formula; tokens include EOF |
| LaTeX parse / evaluation depth | 120 / 1,000 levels | Corresponding call chains |
| Standalone LaTeX evaluation | Default 20,000 node visits | Each `evaluate`; an explicit shared budget accumulates across calls |
| Plot curves | 16 curves | Each `<plot>` |
| Samples per curve | 2 to 2,000 points | Each sampling request, including endpoints |
| Document sample points | 20,000 points | Sum of curve counts times requested samples, including hidden regions |
| Validation rules | 100 rules per document | Includes rules in hidden regions |
| Generated rows per `<data-table>` | 1,000 maximum, 100 default | Declared `max-rows` for one table |
| Columns per `<data-table>` | 20 columns | One table |
| Document generated rows | 2,000 rows | Sum of declared `max-rows` over every `data-table`, including hidden tables |
| Document generated cells | 10,000 cells | Sum of declared rows times columns over every `data-table` |
| Generated table text | 100,000 UTF-16 code units | Header, cell, empty/error text and encoded row keys for one table |
| Per-curve computation | `max(1,000,000, samples × 1024)` node visits | One `samplePlot`, including extra discontinuity checks |
| Document plot computation | 2,000,000 node visits | All plot sampling in one runtime revision; a new revision resets it |

Evaluation steps count AST node visits, not milliseconds. A transform callback evaluation restarts the 10,000 node-visit counter for each condition, projection or key while the outer expression keeps its own counter. Standalone `samplePlot` callers pass a shared budget to accumulate across curves. The reference renderer maintains a document budget and sampling cache.

Expression compilation caches hold at most 500 entries; formula compilation caches hold 512; each runtime's expression cache holds 200. These entry limits manage memory without changing input validity. A full formula cache is cleared before the next insertion. Caching never bypasses evaluation budgets.

## Validation

Regression cases cover Unicode lengths, UTF-16 locations, CRLF, budget boundaries, equivalent machine fields across languages, and error retention after warnings fill the diagnostic limit. Editor and CLI checks use real diagnostic objects. Business logic does not depend on complete message text. See [Versions and compatibility](../compatibility/compatibility-en.md) and [Author tools](../integration/author-tools-en.md).
