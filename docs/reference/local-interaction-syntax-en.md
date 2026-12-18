# Reactive MD local interaction syntax specification

**English** · [中文](local-interaction-syntax-ch.md)

Syntax identifier: `local-draft-4`, 2026-11-30. If this is your first time with the syntax, read the [beginner guide](../guides/local-guide-en.md) first; this document is the complete specification. Hosts select local interaction mode through `compileLocal` and `LocalReactiveDocument`, see [integration notes](../integration/local-integration-en.md). See [Versions and compatibility](../compatibility/compatibility-en.md) for package version relationships, 0.x compatibility rules and migration, and [Source revisions and migration](../compatibility/source-versioning-en.md) for the optional revision directive and `reactive-md migrate`. Complete examples are in the [example index](../../examples/local/README.md).

## 1. Positioning and scope

The default document path accepts the [P0 HTML](html-compatibility-en.md#p0-html-in-the-default-mode) subset; see [Partial HTML compatibility](html-compatibility-en.md) for the author CSS, JavaScript and extended HTML switches. When any author capability is enabled, the temporary routing policy sends the entire source to the native HTML path and stops Markdown and ReactiveMD interpretation.

Named values, formatting and date functions, cross-field validation, conditional tones, arrays, bounded table-row generation, generated chart rows, column display formats and dynamic selector options are part of this revision: [5.4 Named values](#54-named-values), [5.5 Formatting, strings and dates](#55-formatting-strings-and-dates), [5.6 Arrays and aggregates](#56-arrays-and-aggregates), [4.4 Cross-field validation](#44-cross-field-validation), [6 Inputs and parameter panels](#6-inputs-and-parameter-panels) for dynamic options, [7.2 Conditional tones](#72-conditional-tones), [9.3 Charts](#93-charts) and [9.5 Generated tables](#95-generated-tables).

`local-draft-4` adds sibling `<else>` branches, keyed Markdown datasets, conversion, collection, rounding and date helpers, and the bounded array transforms `filter`, `map` and `sortBy`. Sources that explicitly declared `local-draft-3` must migrate before this engine accepts them; the new helper and transform names may still be used as binding and declaration names.

See [Diagnostics and counting rules](diagnostics-counting-en.md) for source positions, text lengths and resource units. String `len()` and text-control length constraints count Unicode code points.

Reactive MD is for local interactive documents: authors write Markdown and place input controls; when readers adjust parameters, related text, formulas, charts and diagrams update immediately.

The base language requires only two connection rules: `bind` names an input, and `{{ expression }}` reads it elsewhere. Components handle their own selection, expansion, search, sorting, timing and reset.

This revision does not include external service calls, form submission, asynchronous resources, named actions, event handlers, programmable collection edits, general loop templates or arbitrary scripts. Legacy `state/data/computed/actions` configuration blocks are not part of this syntax. Expressions can produce string or numeric arrays; checklist and multi-select components produce string arrays. Tables can use prose Markdown or bounded local row generation through `data-table`; charts accept the same generated rows through `<column>` children.

By default a document only keeps in-memory state for the current instance. Reopening starts from initial values; persistence is not part of the author syntax. No language version declaration, component import or YAML is required. A document may optionally declare its revision with one `<!-- reactive-md: local-draft-4 -->` line in the prologue, before the theme and body; unversioned documents use the current revision. See [Source revisions and migration](../compatibility/source-versioning-en.md). Hosts should explicitly select draft parsing mode and must not guess by mixing old and new syntax.

Documents may select a theme with `<theme name="default">` before the body; omission uses `default`. This is static metadata, not a component. Custom themes must be registered by the host and support both color schemes; see the [theme protocol](theme-protocol-en.md).

## 2. Your first document

```markdown
# Cost estimate

<panel title="Adjust the plan">
<slider bind="people" label="People" initial="2" min="1" max="20">
<toggle bind="annual" label="Annual billing">
</panel>

Monthly cost: **{{ people * (annual ? 80 : 100) }} USD**.
```

Slider declares the number `people` with initial value 2; toggle declares the boolean `annual`, off by default. The panel provides restore-defaults by default, restoring its internal parameters at once.

When no cross-component linkage is needed, omit `bind`, for example `<counter label="People" initial="2">`. The component remains interactive; it just has no public variable.

## 3. Markdown and tags

### 3.1 Document structure

Headings, paragraphs, emphasis, links, images, quotes, lists, plain tables, inline code and code fences continue to use Markdown. Component tags may sit in a paragraph or a standalone block, depending on component type. Container contents continue to parse as Markdown; authors do not need to add a `markdown` attribute.

Code fences highlight common programming languages plus `latex` / `tex`, `cattca`, `mermaid`, `jinja` / `jinja2`, `dockerfile` / `docker` and `vue`. Vue single-file components highlight templates, JavaScript / TypeScript and CSS / SCSS separately; Cattca highlights Markdown narrative and command blocks. Mermaid fences display highlighted source. Unlabeled code is detected within a bounded set of common languages, with the detected language shown in the toolbar. Blocks without sufficient detection evidence stay plain. Use `text`, `txt`, `plaintext` or `nohighlight` to request plain text explicitly. Unknown languages and blocks longer than 20,000 characters preserve the original text. Highlighting and copying retain source whitespace.

Block component start and end tags each occupy a line. Attributes in a start tag may span multiple lines. A `>` inside a tag ends the tag only when it is outside quotes. Indentation is only for readability: container content is dedented by the common indentation and then parsed as Markdown; indentation inside code fences is preserved.

The inline components `badge`, `tooltip`, `jump` and `text` can be embedded in sentences. Other components are block components; `option`, `tab`, `disclosure`, `node`, `edge` and `step` are child components restricted to specific parent containers.

### 3.2 Two tag shapes

| Type | Form | Rules |
| --- | --- | --- |
| Void component | `<slider bind="a" label="Amplitude">` | No end tag; a trailing `/>` is also accepted |
| Container with content | `<card title="Notes">` and `</card>` | Must be explicitly closed; nesting is allowed |

Void components are fixed to `input`, `textarea`, `number`, `slider`, `range-slider`, `coordinate`, `toggle`, `checkbox`, `date`, `counter`, `timer`, `progress`, `anchor` and `edge`. The declaration tags `external`, `computed`, `const` and `validation`, and the structural `column`, also have no body. Every other component listed in this revision uses paired tags. `textarea` text is set through `initial`, so it is a void component.

For example:

```markdown
<card title="Plan notes">
Price updates with **People**.

<slider bind="people" label="People" initial="2" min="1" max="20">

Total cost: {{ people * 100 }} USD.
</card>
```

Tag names and attribute names use lowercase kebab-case; an end tag must match the most recently unclosed container. Automatic closing and correction of mismatched tags are not allowed. Legacy directives such as `:::card` are not interpreted as components.

### 3.3 Attributes

Regular attribute values are enclosed in single or double quotes; boolean attributes may omit their value. Attribute order has no semantics, and duplicate attributes are errors.

| Form | Meaning |
| --- | --- |
| `label="People"` | String |
| `max="20"` | Parsed as a number according to the component attribute definition |
| `required` | Boolean true |
| `required="false"` | Boolean false |
| `disabled="{{ people >= 20 }}"` | Dynamic boolean |
| `max="{{ rooms * 4 }}"` | Dynamic number constraint (`number`, `slider`) |
| `min="{{ departure }}"` | Dynamic date bound (`date`) |
| `required="{{ business }}"` | Dynamic required (`input`, `textarea`, `date`) |
| `label="Current people: {{ people }}"` | Text interpolation |
| `options="{{ plans }}"` | Dynamic string-array option list (`select`, `choices`, `radio-group`, `multi-select`) |
| `bind="people"` | Static variable name |

Omitted boolean attributes use the component default rather than always assuming false; for example `panel.reset` defaults to true.

`&quot;`, `&apos;`, `&amp;`, `&lt;` and `&gt;` in attribute values decode to the corresponding characters; backslashes are not used to escape attribute quotes. Dynamic values for numeric and boolean attributes must be one complete interpolation and keep the original type; text attributes may contain multiple interpolations.

`bind`, `initial`, `name`, `id`, `value` (option identifier), `to`, `from`, `answer`, `kind`, field mappings, column formatting and generated-table alignment are static attributes. `min`, `max` and `required` are dynamic on `number`, `slider`, `date`, `input` and `textarea`: use one complete interpolation whose result is a number, a `YYYY-MM-DD` string (or empty string) or a boolean respectively. `options` on `select`, `choices`, `radio-group` and `multi-select` is dynamic: one complete interpolation that evaluates to a string array. `data-table`'s `row-align` is dynamic: one complete interpolation, evaluated per body row with `item` and `index`, that produces `left`, `center` or `right`. `column` formatting attributes `format`, `digits`, `currency` and `locale` are static. `step`, length limits, static option children and the range-slider/coordinate bounds remain static. Plot `min/max` may be dynamic to adjust the observed range. The `rows` attribute of `textarea` is a static row count, while `data-table.rows` is a required expression and `chart.rows` is optional; do not confuse them.

Dynamic constraints are checked when a value is written and when the control is displayed. Writes use the constraints in effect at that moment and still commit atomically. If another parameter narrows a range so that an existing value becomes invalid, the stored value is kept and the field shows the constraint error; it is never clamped, reset or snapped to a nearby legal value. Reducing the field to satisfy the new range, or restoring the dependency, clears the error. Dynamic `required` switching to true while the field is empty shows a hint and does not fill the field. A dynamic bound that cannot be evaluated, a dynamic `min` greater than `max`, or an invalid dynamic date bound rejects the related write and leaves state and revision unchanged. `runtime.validate()` keeps its cross-field meaning; dynamic constraint failures are enforced on writes and displayed on the field. Shared bindings must declare the same static range and step and, when a bound is dynamic, the same expression. `step` and text-length limits remain static.

Unknown components, unknown attributes, wrong positions or wrong attribute types all produce source diagnostics. Registered tags are not executed as arbitrary HTML; authors cannot use `script`, `style`, `onclick` or other script entry points.

### 3.4 Code, math and escaping

Prose such as `Array<T>`, `Map<string, number>`, `x<y` and currency `$5` or `$10` stays text. Complete formulas still use `$...$` or `$$...$$`; an unmatched single dollar sign stays literal.

The default path accepts the [P0 HTML subset](html-compatibility-en.md#p0-html-in-the-default-mode): text formatting, headings, containers, disclosures, quotations, code, lists, links and images. It produces controlled nodes and reuses the current theme and renderer. Ordinary single newlines remain Markdown soft breaks. Under the temporary routing policy, enabling author CSS, JavaScript or extended HTML sends the entire source to native HTML and stops Markdown and ReactiveMD interpretation.

Reference a footnote with `[^note]` and define it with `[^note]: Note text`. Continuation paragraphs, lists and code blocks use Markdown indentation. Definitions support Markdown and the basic HTML above. Notes appear at the end in first-reference order; repeated references share a number and each has a return link. Identifiers are case-insensitive and the first duplicate definition wins. Undefined references stay literal; unused definitions stay hidden. Controls and interpolations inside notes remain text and create no bindings or executable expressions.

Tags, interpolations and formula markers inside inline code and code fences are displayed verbatim. The source revision directive in the prologue is the recognized version comment; other Markdown comments `<!-- ... -->` produce no components or variables.

Use `\{{` in prose to display a literal `{{`, and `\<slider>` or inline code to show a tag example. These backslash escapes belong only to the Markdown context and do not apply to LaTeX sources.

The parser identifies code, math regions and tag boundaries first, then interprets interpolations; syntax cannot be implemented by string replacement over the whole document. Markdown inside tags, nested containers, multi-line attributes and original line/column positions must be preserved.

## 4. Parameters, bindings and initial values

### 4.1 Naming and types

`bind` uses `[A-Za-z_][A-Za-z0-9_]*` and is case-sensitive. Variable types are determined by the component, not guessed from text content. `x`, `y`, `pi`, `e`, `true`, `false`, `null` and the pre-draft-4 expression function names are reserved. The draft-4 helpers `number`, `string`, `range`, `join`, `split`, `dateAdd`, `formatDate` and `ifBlank`, and the transforms `filter`, `map` and `sortBy`, may also be bindings or declarations; a following `(` selects the call form.

| Component | Public value | Default initial value |
| --- | --- | --- |
| input, textarea | String | Empty string |
| date | Date string or empty string | Empty string |
| number | Number | The valid step value within range closest to 0 |
| slider | Number | min, with a default range of 0 to 100 |
| counter | Number | The valid step value within range closest to 0 |
| toggle, checkbox | Boolean | false |
| select, choices, radio-group | Option string | value of the first option |
| multi-select | String array of selected option values | Empty array |
| range-slider | Two numbers, `start` / `end` slots | start=min; end=the largest valid step not exceeding max |
| coordinate | Two numbers, `x` / `y` slots | The valid step value on each axis closest to 0 |
| table, chart with `key` | Stable row key string | Empty string (unselected) |
| data-table | Stable row key string | Empty string (unselected) |
| tabs | Page string | value of the first tab |
| steps | Step string | value of the first step |
| diagram | Node ID string | id of the first node |
| checklist | String array of selected item IDs | Determined by the task list check marks |
| timer | Remaining seconds | duration, default 60 |

Scalar components use `initial` to override the default. `range-slider` and `coordinate` use `initial-start`/`initial-end` and `initial-x`/`initial-y` for their slots; `multi-select` accepts a comma-separated `initial` list of static option values. `timer` uses `duration` and `checklist` uses the check marks in its body; neither accepts `initial`. A `table` or `chart` selection accepts `initial` only together with `key`; `data-table` requires `key`, so its `initial` applies directly. A single-choice selector (`select`, `choices`, `radio-group`) that reads dynamic `options` has no compile-time option list: without an explicit `initial`, its public value starts as an empty string and moves to the first option once a nonempty list is available. Dates use real, valid `YYYY-MM-DD`; an empty string means not yet selected.

`bind` may be omitted. Unnamed components have independent internal state and do not derive a variable name from the tag. A control's `label` is required and may use dynamic text; it is also the control's accessible name.

### 4.2 Same-name controls and declaration order

The compiler collects bindings across the whole document before rendering, including bindings in conditional regions. Prose can reference parameters that appear later. Declarations and initial values do not change with condition truth, mount count or scroll position.

Number, text or boolean inputs of the same kind may bind the same variable and stay in sync; types must match, and numeric ranges and steps must be identical. When `select/choices/radio-group` share a variable, the value set and order must also be identical; components using dynamic `options` share a binding only with the same expression. Label text may differ.

A variable may have at most one explicit `initial`. Without an explicit initial value, the default of the first control in the source is used, and all associated constraints are validated. Later controls omitting `initial` share the existing initial value. The public state of `timer/checklist/tabs/diagram/multi-select/steps` is owned by exactly one component and does not accept a second same-name owner or writes from other controls. Each numeric slot of `range-slider` and `coordinate` is exclusive too. A `table` and a `chart` may share a selection binding only when their ordered `key` sets are identical.

Referencing an undeclared variable is an immediate error and does not silently create an empty value. Component initial values are document initialization data; showing a hidden control again does not initialize it again.

### 4.3 Updates, input drafts and reset

Valid input commits immediately and updates everything that depends on it. Composition input with a Chinese IME commits when composition ends; intermediate states such as an empty string or a minus sign in a number field remain only as an editing draft. If the value is still invalid on blur, an error is shown while other content keeps reading the last valid value.

Numeric constraints use finite numbers, `step > 0`, `min <= max`. Steps are based on min, or on 0 when min is absent, with an implementation-defined floating-point tolerance. An explicit initial outside the range or off the step is an error, not silently corrected. Default initial values are generated from constraints; when two valid values are equidistant from 0, the smaller one is used, and an error occurs when no step value is available.

Disabled controls do not accept reader input. A panel reset commits all parameters and component internal state inside it at once, triggers one consistent view update, and clears editing drafts. Displays of shared variables outside the panel change accordingly.

When a conditional region is hidden, existing state, tab selection and checklist checks are preserved. Timers in hidden regions pause and stay paused when shown again until the reader starts them. Disposing a document releases timers, subscriptions and component state.

### 4.4 Cross-field validation

```markdown
<number bind="people" label="Participants" initial="4" min="1" max="20">
<number bind="capacity" label="Room capacity" initial="3" min="1" max="20">
<validation when="{{ people <= capacity }}" message="Choose a room for at least {{ people }} people." fields="people capacity">
```

`validation` is a void block component with required `when`, `message` and `fields`. `when` contains one complete boolean expression. `message` is text with optional ordinary interpolations. `fields` lists distinct public writable binding names separated by whitespace; names from multi-slot controls are accepted. A rule can read controls and computed values, including values declared later in the source. Fields identify the controls associated with the rule's hint, and read-only declarations cannot be fields.

Constraints report the current consistency of a document, so readers can still edit an inconsistent plan, including one whose initial values fail a cross-field rule. Changing the participant count from four to six can temporarily exceed room capacity; changing the room then clears the hint. Individual control rules such as numeric bounds and invalid calendar dates keep their write-rejection behavior.

`runtime.validate()` returns diagnostics for all current failed rules in source order. It reports `local.validation.failed` when `when` is false and `local.validation.expression` when an expression cannot be evaluated; an expression error counts as a failure. One failed rule does not stop independent rules. The result is cached for the current runtime revision and returned as defensive copies. Edits, atomic slot updates and resets refresh calculations and validation together.

The renderer displays failed-rule hints and associates them with the corresponding controls or their accessible groups through `aria-describedby` and `aria-invalid`. Hint IDs belong to the mounted document instance, and success removes the error text. Rules in hidden content remain active, as do their bindings; hidden hints do not announce themselves. A document supports at most 100 validation rules, including hidden regions, and diagnostic messages retain the existing 2,000-character bound.

`LocalDocument.validations` contains serializable `LocalValidation` metadata. Hosts can call `runtime.validate()` at any time without changing state, and the compiled document remains transferable to a Worker with `structuredClone`.

### 4.5 Interaction macros

Enable macro syntax in the source prologue with `<!-- reactive-md: local-draft-4 + macros -->`. Write definitions at document level. Calls can appear before their definitions.

```markdown
<!-- reactive-md: local-draft-4 + macros -->

<use macro="count-card" title="West room" start="{{ 2 }}" bind-count="west">
<use macro="count-card" title="East room" start="{{ 1 }}">

<macro name="count-card" params="title, start" outputs="count">
<panel title="{{ title }}">
<number bind="count" label="Seats" initial="{{ start }}" min="0">
</panel>
</macro>

West room has **{{ west }}** reserved seats.
```

Each required parameter receives plain string text or one complete expression. Pass a literal of the appropriate type for static attributes such as `initial`. Macro expressions can read their own parameters, local bindings and declarations, and built-in expression functions. A nested call reads its arguments in the parent scope. Table columns can read both their own `item` and `index` and parameters resolved at the call site.

Each instance owns its bindings. An output listed in `outputs` can be shared with the caller through `bind-<output>`. Mapped controls use the existing shared binding constraints. Panel Reset restores the bindings in its subtree and updates other controls sharing those bindings.

A document can define 50 macros, declare up to 20 parameters and 20 outputs per macro, and expand up to 200 instances across eight nesting levels. The ordinary budgets for expanded nodes, controls, expressions and generated cells also apply. Macro diagnostics can carry related definition and call ranges.

## 5. Text interpolation and expressions

```markdown
People: {{ people }}.
Total: {{ people * 100 }} USD.
Billing: {{ annual ? 'annual' : 'monthly' }}.
```

Interpolation can appear in paragraphs, headings, emphasis, lists, plain table cells and attributes that allow dynamic values. Strings, finite numbers and booleans display directly; null displays as empty; arrays must first be converted with functions such as `len` and are not implicitly output as JSON. Output is treated as text.

### 5.1 Expression set

| Category | Supported |
| --- | --- |
| Literals | Numbers, single- or double-quoted strings, true, false, null |
| Parameters | bind names declared in the document |
| Arithmetic | `+ - * / %`, unary plus/minus, parentheses |
| Comparison | `== != < <= > >=` |
| Logic | `!`, `&&`, `\|\|` |
| Nullish coalescing | `a ?? b`; the right side is used only when the left side is null |
| Conditional | `condition ? trueValue : falseValue` |
| Conversion | number, string |
| Math functions | abs, sqrt, floor, ceil, round (optional digits), min, max, pow, sin, cos, tan, asin, acos, atan, exp, log |
| Common functions | len, contains, clamp |
| Formatting | formatNumber, formatPercent, formatScientific, formatCurrency |
| Strings | trim, lower, upper, startsWith, endsWith, replace, slice, ifBlank |
| Arrays | join, split, range, filter, map, sortBy, sum, average, minOf, maxOf |
| Dates | dateCompare, dateDiff, dateAdd, formatDate |
| Constants | pi, e |

Precedence runs from function calls/parentheses, unary operators, multiplication/division/remainder, addition/subtraction, relational comparison, equality comparison, logical AND, logical OR, nullish coalescing, to conditional expressions; conditional expressions are right-associative, and other binary operators, including nullish coalescing, are left-associative. Nullish coalescing takes its right side only when the left side is null; `0`, `false` and the empty string pass through. Logic, nullish coalescing and conditional expressions short-circuit.

`+` accepts two numbers or two strings. Comparisons do not implicitly convert between strings and numbers; relational comparison accepts only two numbers or two strings; logical operations and if conditions must be booleans. Expression string escapes use `\\`, `\'`, `\"`, `\n`, `\t`.

`??` is nullish coalescing: when the left side is not null it returns that value and the right side is not evaluated. For example, `{{ pickedTopic ?? 'No topic selected yet' }}` supplies a prompt until a topic is chosen. A failing left side keeps the [5.2](#52-calculation-errors) display rules and shows "Unable to compute"; evaluation does not fall through to the right side. `??` mixes with `||` and `&&` without parentheses, and precedence decides the grouping; logical operators require booleans, so a mixed expression has one reading.

min/max accept one or more numbers; pow takes a base and an exponent; clamp takes a value, lower bound and upper bound. Other math functions take one number, trigonometric functions use radians, and log is the natural logarithm. round rounds half values toward positive infinity; its optional second argument selects 0–20 decimal places with the same tie rule. len computes the number of Unicode code points in a string or the length of an array; contains checks a substring or array membership.

`number(text)` parses trimmed decimal or scientific text; empty text, grouping separators, hexadecimal, Infinity and NaN are domain errors. `string(value)` converts a string, number, boolean or null to text; null becomes an empty string, and arrays are rejected. `join(array, separator?)` joins a string or numeric array and defaults to a comma; `split(text, separator)` splits by a literal separator, and an empty separator splits into Unicode code points. `range(start, end, step?)` returns a start-inclusive, end-exclusive numeric array; step defaults to 1 and may be negative. Ranges are limited to 10,000 items, and all results keep the existing string and array budgets. `filter(values, condition)`, `map(values, projection)` and `sortBy(values, key, direction?)` derive new arrays; see [5.6](#56-arrays-and-aggregates). `dateAdd` and `formatDate` are described with the other date helpers in [5.5](#55-formatting-strings-and-dates).

Multiplication in prose expressions must be written `*`; use `pow` for exponents. LaTeX math regions follow their own mathematical writing rules. Expressions have no assignment, method calls, property access, custom functions or imports, and do not provide legacy runtime contexts such as `event` or `resources`.

Pipes in GFM tables must be written `\|`, for example logical OR as `\|\|`. Table parsing handles Markdown pipe escapes first, then sends cell expressions to the evaluator.

### 5.2 Calculation errors

Division by zero, domain errors, non-finite results and type errors are shown near the corresponding content. When the parameter itself is valid, the user's new input is kept, and other independent content keeps updating; the error result shows "Unable to compute" instead of reusing an old number as a new result.

### 5.3 Host-provided external data

A document may declare read-only values supplied by the host:

```markdown
<external name="exchangeRate" type="number">
<external name="inventory" type="number">
<computed name="priceCny" value="{{ priceUsd * exchangeRate }}">

Price: {{ priceCny }} CNY
```

`name` follows the same identifier and reserved-name rules as bindings. `type` is one of `string`, `number`, `boolean`, `string-array` or `number-array`. Declarations must be standalone tags at the document top level, cannot repeat a control parameter or another external name, and do not appear in the rendered document or in a state file. Text interpolation, conditions, charts and computations may read them; `setParameter()` cannot write them.

The host supplies values through `externalValues` on `LocalReactiveDocument` or `runtime.setExternalValues()`. Values are validated against the declared type and the usual size budgets. When a value is missing, only expressions that read that name fail locally; independent content keeps working, and the dependent content recalculates when the value arrives. A missing value is never converted to `0`, `false` or an empty string. Static export and SSR behave the same way: pass the values into the host integration; an export does not fetch or embed them.

In interactive documents, a host can also use a named channel's `mapExternalValues` to write one subscription message into several declared external variables. Prose interpolation, computed expressions and conditional blocks can read those values directly. Batch external updates preserve reader input. [Host configuration for named channels](../integration/network-host-en.md)

Top-level `computed` and `const` declarations provide named read-only values; see [5.4 Named values](#54-named-values). Short calculations can still be written in place; use declarations for intermediate results shared by prose, conditions, formulas and charts.

### 5.4 Named values

```markdown
<const name="unitPrice" value="{{ 12.5 }}">
<computed name="total" value="{{ quantity * unitPrice }}">
<computed name="invoice" value="{{ formatCurrency(total) }}">

<number bind="quantity" label="Quantity" initial="2" min="0" max="100">

Invoice: **{{ invoice }}**.

<if when="{{ total >= 100 }}">
Eligible for bulk delivery.
</if>
```

`computed` and `const` are invisible, void declarations. Write each on its own line at document top level; `/>` is accepted too. Both require `name` and a complete `value="{{ expression }}"`. Their values use the expression types: number, string, boolean, null, string array or numeric array. The compiler infers the type; there is no type annotation or implicit conversion.

Names follow the same identifier and reserved-name rules as `bind`. Controls, multi-slot bindings and declarations share one namespace. A declaration cannot replace another declaration or a control. Declarations inside containers are compile errors. Code fences, inline code and comments remain literal or inert.

Declarations are visible throughout the document, including before their source position. A `computed` value may read controls, constants and other computations. A `const` may read other constants and built-in constants such as `pi`; it stays independent of controls and computations. Constants have no editing or reset control.

The compiler extracts dependencies from the expression AST, including all conditional branches, and orders declarations by dependency before inferring types. Unknown names, duplicate names, self references and indirect cycles produce source-positioned errors. A cycle in an unused branch is still a compile error. Type checking uses the same operator and function rules as ordinary expressions; runtime domain errors remain possible, for example division by a control that becomes zero. Names declared by top-level `<external>` tags are valid read-only dependencies for `computed` values, text and conditions; a `const` cannot depend on external data, and external names never become writable parameters.

Use a named value anywhere an expression is accepted: prose, dynamic attributes, conditions and numeric table cells used by charts. Computable LaTeX formulas read multi-letter numeric names as `\mathrm{total}`, for example `y = \mathrm{total} x`. Formatted strings belong in labels or prose; numeric chart cells and plot parameters need the underlying number.

Each runtime owns its calculation cache. Computations are reused within a revision and refreshed after a successful control edit, atomic multi-slot edit or panel reset. Constants are evaluated at compilation and copied into each runtime. Hiding a section keeps its inputs and calculations; reset follows the existing control subtree rules.

A failed calculation propagates its expression error when a consumer reads it. The runtime never substitutes zero, null or a previous successful value. Independent consumers continue to work, and a valid input edit lets failed consumers recover. Runtime logical and conditional operators and `??` keep their short-circuit behavior, so an unvisited branch does not read its failed value. A constant with an invalid static value is a compile error.

`document.bindings` and `document.initialState` describe writable controls. `document.computations` contains serializable declaration metadata, and `document.externals` contains the read-only external declarations. `runtime.snapshot().state` also contains successful named results for the current revision; failed results are absent. Use `runtime.evaluate(name)` to read a result with its error semantics. Declarations cannot be changed through `set` or `setMany`. Returned arrays remain protected from external mutation.

Declaration diagnostics use `local.computation.*`: `placement`, `name`, `reserved`, `duplicate`, `value`, `unknown`, `cycle`, `const`, `expression` and `budget`. Expression type errors keep the existing `local.expression.*` codes, and diagnostics include source ranges, lines and columns. The graph uses an iterative dependency order, so long chains do not require recursive evaluation. Existing source, syntax-node, expression and value budgets still apply, and cycle reports are capped by the diagnostic budget.

The older expression function names are reserved identifiers. A binding or declaration cannot use `sum`, `formatNumber`, `dateDiff` or any other pre-draft-4 function listed in [5.1](#51-expression-set); the compiler reports the conflict with a reserved-name diagnostic. The draft-4 helpers `number`, `string`, `range`, `join`, `split`, `dateAdd`, `formatDate` and `ifBlank`, and the transforms `filter`, `map` and `sortBy`, are not reserved: a name followed by `(` is a function call, and a bare name is a variable reference.

### 5.5 Formatting, strings and dates

All four formatting functions return strings; optional arguments are positional.

| Function | Defaults and example |
| --- | --- |
| `formatNumber(value, digits, locale, grouping)` | `digits=2`, `locale="en-US"`, `grouping=true`; `formatNumber(1234.5)` gives `"1,234.50"` |
| `formatPercent(value, digits, locale)` | `digits=0`, `locale="en-US"`; `formatPercent(0.125, 1)` gives `"12.5%"` |
| `formatScientific(value, digits, locale)` | `digits=2`, `locale="en-US"`; `formatScientific(1234)` gives `"1.23E3"` |
| `formatCurrency(value, currency, digits, locale)` | `currency="USD"`, `digits=2`, `locale="en-US"`; `formatCurrency(12.5)` gives `"$12.50"` |

`digits` is an integer from 0 to 20 and fixes both minimum and maximum fraction digits, including for currencies such as JPY. `grouping` is a boolean. Supported locales are exactly `en-US`, `zh-CN`, `de-DE`, `fr-FR` and `ja-JP`; omission uses `en-US` regardless of the renderer's UI language or device settings, and an unsupported locale is an error. Currency codes are three uppercase ASCII letters accepted by `Intl.NumberFormat`; the check is syntactic and does not consult a registry of circulating currencies.

Formatting uses decimal `halfExpand` rounding: ties round away from zero, so `formatNumber(1.005)` gives `"1.01"` and `formatNumber(-1.005)` gives `"-1.01"`. Zero displays without a negative sign. Arithmetic still uses finite JavaScript numbers; `round(x)` and `round(x, digits)` keep the `Math.round` tie rule toward positive infinity. Like other arithmetic, numeric rounding operates on binary floating-point values; use the formatting functions when decimal display rounding is required. Formatting changes presentation, not the source number.

A null value formats as an empty string. Other argument types remain strict, and strings are not converted into numbers, so guard optional dates or text explicitly before applying their functions. Locale-specific punctuation, currency symbols and spacing follow the host's `Intl` data; hosts that need byte-identical text across platforms pin their runtime and locale data.

| String function | Behavior |
| --- | --- |
| `trim(text)` | Remove leading and trailing JavaScript Unicode whitespace |
| `ifBlank(text, fallback)` | Trim leading and trailing whitespace; return the fallback verbatim when the result is empty, otherwise return the trimmed text; both arguments must be strings, and null is a type error |
| `lower(text)`, `upper(text)` | Default Unicode case conversion, independent of locale |
| `startsWith(text, search)`, `endsWith(text, search)` | Case-sensitive literal checks; empty search matches |
| `replace(text, search, replacement)` | Replace every non-overlapping literal match; empty search is an error; replacement text such as `$&` stays literal |
| `slice(text, start, end)` | Unicode code point indices; end is exclusive and defaults to the length; negative indices count from the end; indices are integers and clamp to bounds |

These functions require strings, including when the value is null. No regular expressions or property access are available. Code points are distinct from grapheme clusters: a combined emoji or an accented letter can contain several code points. All results keep the existing string budget of 100,000 UTF-16 code units, and replacement expansion is checked before constructing an oversized result.

`dateCompare(a, b)` returns `-1`, `0` or `1`. `dateDiff(a, b, unit)` returns the signed difference **a minus b**; the default unit is `"days"`, and other units are `"hours"`, `"minutes"`, `"seconds"` and `"milliseconds"`.

Both arguments must be valid `YYYY-MM-DD` strings in years `0001` through `9999`, matching date controls. The calendar is Gregorian and leap days are validated. Each date means midnight UTC, so device timezone and daylight saving changes do not change the result: `dateDiff("2026-03-09", "2026-03-08", "hours")` is `24`. Timestamps, timezone suffixes and ambiguous regional date strings are rejected.

`dateAdd(date, amount, unit)` adds a signed finite amount in the same units and returns the resulting UTC calendar date. The default unit is `"days"`, and the result must stay within years `0001`–`9999`; fractional amounts use the UTC instant and then take its calendar date. `formatDate(date, locale)` returns medium-style date text in UTC. Its locale defaults to `"en-US"` and must be one of the supported formatting locales. Neither function accepts an empty or invalid date.

```markdown
<computed name="due" value="{{ dateAdd(startDate, 90) }}">
Due date: {{ formatDate(due) }}.
```

An empty date control contains `""`, which is an absent date rather than epoch zero. Empty or invalid dates produce a domain error, and null produces a type error. Guard optional dates explicitly:

```markdown
<computed name="days" value="{{ startDate == '' || endDate == '' ? null : dateDiff(endDate, startDate) }}">
Days: {{ days == null ? 'Choose both dates' : formatNumber(days, 0) }}
```

### 5.6 Arrays and aggregates

```markdown
<const name="fixedFees" value="{{ [100, 20, 5] }}">
<computed name="fees" value="{{ [people * 80, includeKit ? people * 20 : 0] }}">

First fee: {{ fees[0] }}. Total: {{ sum(fees) }}.
```

Array literals contain only strings or only finite numbers. Expressions inside a literal can read the document's named values. Nested arrays, mixed element types, booleans and null elements are rejected. `[]` is an empty numeric array by default; a direct empty literal in a conditional branch or in a `??` operand adopts the other side's string-array kind, so `show ? subjects : []` and `subjects ?? []` work for string selections. Checklist and multi-select values remain string arrays. The public type `LocalValue` gains `number[]`, and `LocalValueKind` gains `number-array`; the existing `array` kind continues to mean a string array.

Indexing is zero based: `values[0]` reads the first element. The index must be a finite safe integer. An integer outside the collection, including a negative index, returns null; a non-integer index is an error. An out-of-range index therefore yields null, and `{{ values[0] ?? 'default' }}` supplies a fallback. Indexing a string or a scalar is a type error. Arrays cannot be interpolated as text; use an index, `len`, an aggregate or a data table.

`len` counts both kinds of array. `contains` accepts a string member for a string array, a number for a numeric array, and a substring for a string. Every array is bounded by 10,000 elements; array literals also consume the existing expression-length, AST-node and evaluation budgets. The total contents of a string array keep the existing character budget. Returned runtime arrays are copied, and snapshot arrays are frozen.

`range(start, end, step)` returns a start-inclusive, end-exclusive numeric array; `step` defaults to `1` and may be negative. Comparisons use the represented JavaScript numbers. A step of zero or a step too small to advance at the current magnitude is an error, a step pointing away from the end returns an empty array, and results beyond 10,000 items are an error. `join(values, separator)` accepts a string or numeric array and returns a string; the separator defaults to a comma, and numeric members use plain JavaScript number text rather than locale formatting. `split(text, separator)` returns a string array split by a literal separator; an empty separator splits into Unicode code points. `split` and `range` share the 10,000-item array limit, and `join` keeps the 100,000-character string limit.

| Function | Result |
| --- | --- |
| `range(start, end, step)` | Start-inclusive, end-exclusive numeric array; step defaults to 1 |
| `join(values, separator)` | String from a string or numeric array; separator defaults to a comma |
| `split(text, separator)` | String array split by a literal separator, or by code points for an empty separator |
| `sum(values)` | Sum of a numeric array; empty input gives `0` |
| `average(values)` | Arithmetic mean; empty input gives null |
| `minOf(values)` | Smallest numeric member; empty input gives null |
| `maxOf(values)` | Largest numeric member; empty input gives null |

Aggregates accept numeric arrays, with no conversion of numeric-looking strings. Results use finite JavaScript numbers; an overflow in the sum or result is an expression error. `average` divides the sum by the count, so an overflowing intermediate sum is also an error. Null from an empty aggregate follows the existing nullable-expression rules, so guard it before numeric operations when needed. Scalar `min` and `max` keep their existing signatures and behavior.

Three transforms derive a new array from an existing one:

| Function | Result |
| --- | --- |
| `filter(values, condition)` | Items whose boolean condition is true, in source order |
| `map(values, projection)` | One string or finite number per source item, in source order |
| `sortBy(values, key)` | Stable ascending order by key |
| `sortBy(values, key, 'desc')` | Stable descending order by key |

The source expression is evaluated once in the scope of the call. The second argument is evaluated in an iteration scope where `item` is the current source element and `index` is its zero-based source position; other names resolve in the enclosing scope. Nested transforms bind their own `item` and `index` inside their condition, projection or key, while their source expression still reads the outer iteration scope. Dependency collection records only free references, so `item` and `index` never become document dependencies.

The source must be a homogeneous string array or finite-number array. A filter condition must be boolean; a projection or sort key must be a string or a finite number, `map` results must stay one kind, and all sort keys must be one kind. The direction is the string literal `'asc'` or `'desc'` and defaults to `'asc'`. `filter` and `sortBy` keep the element type of the source even when the result is empty; `map` infers its result from the projection. A bare `[]` stays a numeric array. The compiler checks the condition, projection and key against empty sources too. When static information is insufficient, the result is checked during evaluation.

Each transform returns a new frozen array. An empty source returns an empty result without evaluating the condition, projection or key. `sortBy` evaluates every key once in source order and then sorts: strings compare by Unicode code point, numbers numerically, and items with equal keys keep their source order in both directions. A failing condition, projection or key fails the whole call. A failing `rows` source clears the table rows and shows an error; a failing cell shows the cell error. Server and client rendering use the same evaluation rules.

Transform results are arrays and feed every existing array position: `len`, indexing, `join`, `contains`, numeric aggregates, further transforms, `rows` and string-array `options`. Text interpolation still requires a scalar or an explicit conversion such as `join`.

| Limit | Value | Scope |
| --- | --- | --- |
| Elements per array | 10,000 | Each source and result array |
| String-array content | 100,000 UTF-16 code units | Each array; temporary `sortBy` keys share this limit |
| Transform iterations | 50,000 | All transforms in one expression |
| Transform nesting | 3 levels | Transform calls that enclose one position |
| Transform work | 1,000,000 units | All transforms in one expression |
| Stage work | 5,000,000 units | Each compilation evaluation, runtime transaction, server document render, or independent table or chart build |

Work units count AST visits, array elements read or created, and string code units read or created. `MAX_EVAL_STEPS` continues to limit AST visits per outer expression and per condition, projection or key evaluation.

| Diagnostic | Trigger |
| --- | --- |
| `local.transform.source` | The source argument is not a string or numeric array |
| `local.transform.predicate` | A filter condition does not produce a boolean |
| `local.transform.projection` | A projection result is invalid or mixes strings and numbers |
| `local.transform.key` | A sort key is invalid or mixes strings and numbers |
| `local.transform.order` | The direction is not the literal `'asc'` or `'desc'` |
| `local.transform.depth` | Transforms nest deeper than three levels |
| `local.budget.transform` | Iterations, work or temporary sort keys exceed a limit |

Compile-time errors point at the original argument. Runtime errors keep the call and argument source and are shown by the failing computed value, interpolation, row source or cell. See [Diagnostics and counting rules](diagnostics-counting-en.md) for the units and the remaining budgets.

### 5.7 Named datasets

Declare a read-only Markdown table at the document top level with `<dataset>`. Set its `name` and `key` column so prose, named values, and generated columns can share the same data. The declaration is hidden.

```markdown
<dataset name="stations" key="id">
| id | Station | Lead |
| --- | --- | --- |
| bikes | Bikes | Sam |
| electronics | Electronics | Iris |
</dataset>

Lead: {{ lookup(stations, 'bikes', 'Lead') }}.
```

Header names and row keys must be nonempty and unique within their respective groups. Cells contain static text and are read as trimmed plain text.

Use the dataset name as the first argument. Dataset names have their own namespace and support forward references. A numeric selector gives a zero-based position. A string selector matches a row key or column header according to its argument position.

| Call | Result |
| --- | --- |
| `row(stations, 0)` or `row(stations, 'bikes')` | String list in header order, including the key column |
| `column(stations, 2)` or `column(stations, 'Lead')` | String list in source row order |
| `lookup(stations, 0, 2)` or `lookup(stations, 'bikes', 'Lead')` | Cell text, or `null` if the row or column is missing |
| `lookup(stations, 0)` | The row at position 0 |
| `lookup(stations, 'Lead')` | The column with the header `Lead` |

`lookup` takes numeric or string literals as selectors. To use a binding such as `selected`, write `row(stations, selected)[2]` or `column(stations, 'Lead')[selectedIndex]`. A missing row or column returns an empty list when the call selects a whole row or column. An existing empty cell returns an empty string. Datasets share the expression array and character budgets.

## 6. Inputs and parameter panels

All input components support `label`, optional `bind`, optional scalar `initial` and dynamic `disabled`. Additional attributes are listed below; unlisted attributes are not part of this revision.

| Component | Additional attributes and defaults |
| --- | --- |
| input | type=text/email; placeholder; required=false (dynamic); min-length=0; optional max-length |
| textarea | placeholder; rows=4; required=false (dynamic); min-length=0; optional max-length |
| number | optional min/max (dynamic); step=1 |
| slider | min=0; max=100 (both dynamic); step=1 |
| range-slider | bind-start/bind-end and initial-start/initial-end; min=0; max=100; step=1; optional color |
| coordinate | bind-x/bind-y and initial-x/initial-y; x-min/y-min=-5; x-max/y-max=5; step=1; optional color |
| counter | min=0; optional max; step=1 |
| toggle, checkbox | Optional color |
| date | optional min/max dates (dynamic); required=false (dynamic) |
| select, choices, radio-group, multi-select | Body is one or more options or one dynamic `options` expression; multi-select adds max-selected and uses a string-array value |

`range-slider` and `coordinate` are leaves with required `label`, optional `color` and dynamic `disabled`. Bounds and the positive step are static finite numbers. `range-slider` defaults to 0/100/1, with start=min and end=the largest valid step not exceeding max. Crossing is rejected rather than swapping endpoints. `coordinate` defaults to -5…5 on both axes, step 1, and the nearest legal zero per axis. It supports pointer dragging, keyboard control and numeric alternatives.

Each optional `bind-start`/`bind-end` or `bind-x`/`bind-y` names one exclusive numeric slot; an omitted name keeps that slot internal. `x` and `y` remain reserved parameter names. Slots initialize at compile time and reset atomically. Host APIs extend to `runtime.get(node, slot?)`, `runtime.set(node, value, slot?)` and `runtime.setMany(node, values)`. Slots are start/end for ranges and x/y for coordinates. Every write validates canonical registered slots; an invalid batch preserves the entire snapshot and revision, and existing one-value calls remain valid.

`multi-select` requires a `label` and either option children or a dynamic `options` expression; `bind` is optional. Its exclusive string-array binding defaults to empty. `initial` is a comma-separated list of static values; values are nonempty, unique and comma-free. `max-selected` is a nonnegative integer, defaulting to the option count. Writes normalize to source order and obey the existing array budgets. Search and Clear are built in, and selected items remain removable at the limit. `disabled` may be dynamic; reset clears local search and restores the initial selection, while hiding preserves them. `multi-select` also accepts an optional `color`.

Selector example:

```markdown
<choices bind="plan" label="Usage" initial="personal">
<option value="personal">Personal</option>
<option value="team">Team</option>
</choices>
```

option.value is a non-empty, static, unique string; the body is the option's inline text, may contain emphasis, and must not contain another interactive component. select is a dropdown, choices is option cards, and radio-group is a radio button group; binding rules are the same.

`select`, `choices`, `radio-group` and `multi-select` also accept `options="{{ expression }}"` in place of option children. The expression must evaluate to a string array, for example an `<external type="string-array">` value or a constant or computed array; each string is both the value and the label. Option children and the expression are mutually exclusive, and same-name selectors must use the same expression. Dynamic values are deduplicated keeping the first occurrence, and empty strings are ignored.

```markdown
<const name="subjects" value="{{ ['mathematics', 'physics', 'chemistry'] }}">

<select bind="subject" label="Subject" options="{{ subjects }}"></select>
```

The runtime reconciles choices before publishing a snapshot, including for headless hosts and SSR. It keeps the stored selection while the source is unavailable. A resolved empty array clears it. For a nonempty array, an invalid single selection falls back to the first option, and a multi-selection keeps the available values in source order. Host writes must use available values. Option expressions may read other parameters as long as the selection dependencies are acyclic. Write an explicit closing tag even with an empty body.

`required`, length and email format show hints after the first blur and update with input afterwards. Controls allow an empty initial document value; hints do not produce submissions or network operations. New text with an invalid format remains a draft and does not replace the last valid public value. An empty initial value is public as an empty string until the reader fills it in.

`counter` has built-in decrement, increment and restore-initial buttons, and disables the corresponding action at range boundaries. `timer` supports label, optional bind and duration (positive integer seconds, default 60); it has built-in start, pause and reset, stops at zero, updates according to actual elapsed time, and does not accumulate timing error after switching to the background.

`panel` is a container supporting an optional title and reset (default true). It lays out vertically by default and provides restore-defaults. `reset="false"` hides the reset action. Nested panels are allowed: an inner reset affects only the inner panel, while an outer reset covers the whole subtree; child controls not yet shown in a condition are also in scope. Panel reset also restores table queries, sorting, paging, tab selection and diagram selection in the subtree.

## 7. Layout and content exploration

| Container | Attributes | Body and default behavior |
| --- | --- | --- |
| card | optional title | Regular Markdown; a content card |
| grid | columns=2 (integer 1–4, maximum column count) | Direct children are card; fewer columns in narrow containers, including nested grids and embedded documents |
| gallery | label required; item-width=280 (dynamic integer 180–480) | One or more gallery-item in a horizontal strip with snapping and wheel, keyboard and thumb navigation |
| gallery-item | optional label | One Markdown, image or card slide; the label is the caption |
| tabs | optional label, bind, initial | One or more tab, first selected by default |
| tab | label required, optional value | Regular Markdown |
| accordion | optional label | One or more disclosure |
| disclosure | label required; open=false | Click to expand; multiple entries can be open at once |
| if | when required, complete boolean interpolation | Shows Markdown and components when true |
| else | Optional `when`, a full Boolean interpolation | Shows its body when the chain reaches it and its condition is true |
| alert | optional title; tone=info/success/warning/error, default info | Regular Markdown |
| badge | tone=neutral/success/warning, default neutral | Inline text |
| tooltip | text required | Focusable inline explanatory text |

When tab has no value, `tab-1`, `tab-2` and so on are generated in source order; values in the same group must be unique. Without bind, tabs do not name page state; with bind, the current value is exposed publicly. Switching tabs preserves child content state and pauses hidden timers. The initial `open` state inside accordion is restored on reset.

When if's when is false, content is not displayed, but internal parameters are still initialized according to section 4. Unknown variables or type errors in hidden branches are still compile errors.

An `<else>` must follow an `<if>` or a conditional `<else>` in the same container. Blank lines and comments may separate the branches. Conditions are evaluated in source order and the first match is shown. An optional unconditional `<else>` ends the chain. A condition that fails to evaluate stops the chain and displays an error. Hidden branches still initialize and preserve their bindings.

```markdown
<toggle bind="annual" label="Annual billing">

<if when="{{ annual }}">
The 20% annual discount applies.
</if>
<else>
Monthly billing.
</else>
```

```markdown
<if when="{{ people < 5 }}">
Small group activity.
</if>
<else when="{{ people < 15 }}">
Use a standard classroom.
</else>
<else>
Use a large classroom.
</else>
```

### 7.1 Navigation, color and guided reading

| Container or inline tag | Attributes | Body and default behavior |
| --- | --- | --- |
| jump | to required; appearance=link/button, default link; optional color | Inline Markdown; scrolls to a heading slug or explicit anchor |
| anchor | id required and unique | No body; marks an explicit jump target |
| text | color required | Inline Markdown and interpolation; sets foreground color |
| section | color required | Block Markdown; sets inherited foreground color without a border or background |
| quiz | type=choice/number, default choice; label and answer required; optional explanation and tolerance | Choice quizzes contain options; numeric quizzes have an empty body. No public bind |
| steps | optional label, bind and initial; exclusive string binding | One or more step children; first step selected by default |
| step | label required; optional value | Markdown body; omitted values become step-1, step-2 and so on |

`jump.to` is a static heading slug or explicit anchor ID, written without a leading `#`. Explicit IDs match `[A-Za-z_][A-Za-z0-9_-]*`. Duplicate anchors, heading collisions and missing targets are compile errors. DOM IDs are namespaced per rendered document. Jumps scroll and move focus, and a hidden target shows local feedback. Existing Markdown fragment links also resolve explicit anchors.

`text` and `section` require `color`. Other supported components accept an optional `color`: jump, badge, progress, slider, toggle, checkbox, select, choices, radio-group, checklist, multi-select, range-slider and coordinate. Static named colors from the shared table and `#RGB`/`#RRGGBB` are accepted. Expressions, CSS functions, variables and declarations are rejected. Text containers set foreground color, and inner values override inheritance; links and controls keep their own appearance. Other components use color for their accent, selected state or progress fill, while `tone` keeps its semantic meaning. Omitted values use the theme.

`quiz` requires `label` and `answer`. `type` defaults to `choice`, with option children and a matching answer. A numeric quiz has an empty body, a finite `answer` and a nonnegative absolute `tolerance` defaulting to 0. `explanation` is optional and supports text interpolation. Check answer, feedback and Try again are built in. Drafts and feedback stay inside the component; this revision has no `quiz` bind. Hiding preserves them and panel reset clears them. Answers are supplied in source for self-study.

`steps` accepts one or more `step` children, optional `label` and an exclusive string `bind`. `initial` defaults to the first step. Each `step` requires `label`; omitted values become `step-1`, `step-2` and so on, and values are unique within a group. Previous/Next and position are built in. Only active content is visible; all bindings still initialize, state persists between steps, and hidden timers pause. Reset restores the initial step and its subtree.

Base layout uses Markdown; images use `![description](../path)`, links use `[text](../address)`, and horizontal rules use `---`. Images load only after the host explicitly allows them through a URL policy; by default no image requests are made. See [Image and link policy](../integration/local-integration-en.md#image-and-link-policy) for integration. This revision does not provide author tags for row, stack, spacer, icon, image or link-button, and does not expose class/style.

### 7.2 Conditional tones

```markdown
<badge tone="{{ total <= budget ? 'success' : 'warning' }}">{{ formatCurrency(total) }}</badge>
<alert tone="{{ total <= budget ? 'info' : 'warning' }}">Review the estimate before booking.</alert>
```

`badge` accepts dynamic `tone` with `neutral`, `success` and `warning`; `alert` accepts `info`, `success`, `warning` and `error`. Static `tone` values use the same enums. A dynamic expression must have string type, and the renderer checks the returned value against the component's allowed tones. An error or unsupported value uses the default tone and a visible computation hint. CSS classes, author styles and colors remain outside this conditional API.

The enum covers info, warning, success and error emphasis while keeping theme colors and contrast under host control. Broader conditional styling is outside the author syntax.

## 8. Checklists

```markdown
<checklist bind="done" label="Try it out">
- [x] Read the source document
- [ ] Adjust parameters and observe the result
- [ ] Try it at phone width
</checklist>

Completed {{ len(done) }} / 3 items.
<progress label="Completion" value="{{ len(done) / 3 * 100 }}">
```

The checklist body is a non-empty, single-level Markdown task list, checked by the reader by default. Plain Markdown task lists remain static content. Items may contain inline Markdown but must not contain nested task lists or interactive components.

Fixed entries generate internal IDs `item-1`, `item-2` and so on in order; the public value is an array of checked IDs in source order, and `[]` when nothing is selected. Entries are not added, removed or reordered during a document instance; they are regenerated after editing the source and creating a new instance. Reset restores the initial state specified by `[x]` / `[ ]`. Supports label, optional bind and dynamic disabled. Checked item text is struck through and muted, including initial `[x]` items; unchecking restores it, and only the checked item changes.

progress is a void component; label/value are required, max defaults to 100, and value may be dynamic; max must be a positive finite number, value must be between 0 and max, and out-of-range values show a diagnostic instead of being silently clamped.

## 9. Tables and statistical charts

### 9.1 Shared data rules

The ReactiveMD table, chart and timeline components each contain one Markdown table, except a chart that declares `rows` and uses generated columns, see [9.3 Charts](#93-charts). Headers are non-empty and unique, and every row has the same number of columns; cells may contain interpolation. The first column is usually a label, and other columns read types according to the component.

`<table>` also accepts a native HTML table body. Body structure selects the syntax; both share the rendering styles. HTML tables support merged cells and add no table interactions by default. See [HTML table compatibility](html-compatibility-en.md#two-table-syntaxes).

Plain text cells display Markdown; plain decimal or scientific-notation text cells can be read as numbers, and a single complete interpolation keeps its result type. Mixed text such as `{{ price }} USD` is a display string and cannot be used as a numeric chart column. Legend labels take the plain text of headers.

There is no need to declare a YAML array first, and remote URLs, data attributes or API return values are not accepted. Errors such as empty rows, non-numeric values or missing columns are located at the corresponding cell.

### 9.2 Enhanced tables

```markdown
<table label="Component catalog" page-size="3">
| Name | Category | Price |
| --- | --- | ---: |
| Document | Basic | 20 |
| Form | Input | 45 |
| Chart | Visual | 80 |
</table>
```

table supports optional label, searchable=true, sortable=true and page-size=10 (positive integer). It provides a search box, sortable headers and paging by default; paging controls are hidden when there is only one page.

`key` names a column of static, nonempty, unique text identifiers. Selection is enabled only when `key` is present, so `bind` and `initial` require it. The bound value is an empty string when no row is selected by default, and an explicit `initial` must match a row. Mouse or keyboard selection writes row identity. A table and a chart may share a selection binding only with identical ordered keys and at most one explicit initial; for generated rows, the runtime key values must also match, because compilation cannot compare dynamic arrays. Sorting, searching, pagination and hidden chart legends preserve the selection; table filters still affect only that table, and components without `key` gain no implicit binding. Reset restores the initial selection along with the rest of the subtree.

Search is a case-insensitive substring match over the displayed text of all columns, trimming whitespace from the query; sorting uses the full column type, numerically for numeric columns and by Unicode code point order for text otherwise, preserving the original order of equal rows. Clicking a header cycles ascending, descending and source order. Search or sort changes return to the first page, and reactive data changes clamp the current page to the valid range. No matches shows "No matching results". These interactions affect only the table.

### 9.3 Charts

```markdown
<chart kind="bar" title="Cost and budget">
| Item | Actual | Budget |
| --- | ---: | ---: |
| Content | 120 | 150 |
| Visual | 230 | 200 |
</chart>
```

chart.kind defaults to bar and supports bar, line, area, scatter, donut and pie. Supports optional title, x, y, x-label and y-label. x/y are static header names; y may be a comma-separated list of column names, so column names cannot contain commas.

A chart can also generate its rows from a local array. Add `rows="{{ expression }}"` and replace the Markdown table body with one or more `<column>` children:

```markdown
<const name="months" value="{{ range(1, 4) }}">

<chart kind="bar" title="Fee by month" rows="{{ months }}">
<column label="Month" value="{{ item }}">
<column label="Fee" value="{{ item * 40 }}" format="currency" digits="0">
</chart>
```

`rows` must evaluate to a string or numeric array. Columns use the same `item` and `index` scope as `data-table`, see [9.5 Generated tables](#95-generated-tables). Column labels act as headers, so the existing `x`/`y` and `kind` rules below still apply. `max-rows` is a static integer from 1 to 1,000 and defaults to 100; more generated rows show the localized row-budget error; generated charts also count toward the document-wide generated row and cell budgets. `key` may name a generated column to expose selection through `bind`; rows without a key column keep stable internal identities. Generated chart hover readouts use the series column's `format`; category axis labels and axis ticks are not formatted in this version. Without `rows`, the Markdown table body and its behavior are unchanged.

| Type | Default column rules |
| --- | --- |
| bar, line, area | First column is the horizontal axis; other columns are numeric series |
| scatter | First column is the numeric horizontal axis and the rest are numeric vertical axes; x/y may also specify them |
| donut | First column is the label and second is the value; with more than two columns, y must specify the single numeric column |
| pie | Uses the same table rules as donut, with solid slices to show shares |

line/area determine the horizontal axis as numeric or categorical from the full column type and connect in source order. donut/pie values must be non-negative, and a zero total shows "No share to display". Series names become legends automatically; pointer and keyboard readouts are provided by default without event logic.

Interactive default-theme charts provide themed tooltips, legend highlighting and 200ms data transitions. Line and area charts read visible series in the same row; bars read one hovered bar; scatter charts find the nearest point; pie and donut charts show values and shares of the visible total. Static mode keeps the data graphics and removes hover interaction and animation.

Numeric columns update with parameters. Calculation errors display in the corresponding chart and are not replaced with 0. With `key`, a chart exposes selection through `bind` under the same row-key rules as `table`, in either body mode.

### 9.4 Timelines

timeline supports optional title and unit (display text, default "minutes"), and its body is a table with either `Task`, `Start` and `Duration` columns or `事项`, `开始` and `时长` columns, plus optional `Notes` or `说明`. These column names are fixed headers; start and duration are non-negative numbers. Sorting is stable by start time, overlapping intervals are allowed, and notes are viewed with a pointer or keyboard. Table content may use interpolation.

### 9.5 Generated tables

```markdown
<const name="subjects" value="{{ ['mathematics', 'physics', 'chemistry'] }}">

<data-table label="Subject preparation" rows="{{ subjects }}" key="{{ item }}" max-rows="3">
<column label="Subject" value="{{ item }}">
<column label="Position" value="{{ index + 1 }}">
<column label="Preparation" value="{{ item == 'chemistry' ? 'Prepare materials' : 'Prepare examples' }}">
</data-table>
```

`data-table` is a paired block component. It requires an accessible `label`, a complete array expression in `rows`, and a complete string or number expression in `key`. Its only children are 1 to 20 void `column` declarations. A column requires a static `label` and a complete scalar `value` expression. Cells output plain text; null or empty text gives an empty cell, including in formatted columns.

`data-table` accepts `searchable` (default false), `sortable` (default false) and an optional positive-integer `page-size`; without `page-size` every row is shown. Search is opt-in and matches the displayed cell text, ignoring case; sorting is opt-in, compares raw values numerically when every non-empty cell in the column is numeric and otherwise compares display text by Unicode code point order; clicking a header cycles ascending, descending and source order; paging controls appear only with `page-size`. With its required `key`, `bind` exposes the selected row key as a string and `initial` sets the starting selection. Selection is preserved across search, sort and page changes. Static mode keeps the selection marker but removes interactive controls. Cells that fail to compute are omitted from search and numeric detection and sort as empty text. A static `empty` text replaces the default no-rows message for an empty data source; a search that matches no row keeps the no-matching-results message.

`data-table` also takes a static `align` (`left`, `center` or `right`, default `center`) and a dynamic `row-align`. The table alignment applies to header, body and summary cells. `row-align` is one complete interpolation evaluated for each body row with `item` and `index`; it must produce `left`, `center` or `right`, and an invalid or failing result falls back to the column and table alignment. Alignment precedence is the column `align`, then `row-align`, then the table `align`, then `center`. A column's static `align` overrides both the row and table alignment for that column's header, cells and summary cell. `row-align` affects body rows only: header and summary rows keep the column and table alignment, and selection cells stay centered.

```markdown
<const name="months" value="{{ ['Jan', 'Feb', 'Mar'] }}">

<data-table label="Fees" rows="{{ months }}" key="{{ item }}" searchable sortable page-size="2" bind="picked">
<column label="Month" value="{{ item }}" summary="count">
<column label="Fee" value="{{ index * 40 + 40 }}" format="currency" digits="0" summary="sum">
</data-table>
```

Selecting the second row writes the key `"Feb"` to `picked`.

A `column` accepts `format` = `plain` (default), `number`, `percent`, `scientific` or `currency`, plus optional `digits` (0–20), `currency` (three-letter uppercase code, default `USD`) and `locale` (`en-US` default; `en-US`, `zh-CN`, `de-DE`, `fr-FR` or `ja-JP`). In a `data-table`, a column also accepts an optional static `align` (`left`, `center` or `right`) and a static `summary` (`sum`, `average` or `count`, described below).

| `format` | Default digits | Example |
| --- | --- | --- |
| `plain` | — | `12.5` keeps the number's text |
| `number` | 2 | `1234.5` gives `1,234.50` |
| `percent` | 0 | `0.12` gives `12%` |
| `scientific` | 2 | `1234` gives `1.23E3` |
| `currency` | 2 | `12.5` gives `$12.50` |

Formatting changes display text. Sorting, chart values and summaries use the original numbers. `plain` displays the number as written. A numeric format expects a numeric result. A non-numeric cell in a formatted column shows a cell error while other cells remain readable. Column formats apply to generated table cells and generated chart readouts.

Use `summary="sum"` on a numeric column to show its sum with the column's format, `summary="average"` to show the mean of the numeric values among the successfully computed, nonempty cells, or `summary="count"` to show the number of successfully computed, nonempty cells. `sum` and `average` ignore non-numeric cells. `average` formats the mean with the column's `format`, `digits`, `currency` and `locale` and shows no value when no numeric cell remains; `sum` over empty results shows zero. `sum` and `average` require a numeric column at compile time. The footer summarizes all matching rows across pages. A sum or average that exceeds the numeric range shows an error.

Generated tables and charts preserve whitespace in string keys and convert finite numeric keys to strings. A shared selection requires identical ordered keys. When the data changes, the runtime clears a selection whose key is no longer available.

Each row has two local names: `item` is the current string or number, and `index` is its current zero-based position. These names shadow same-named document values inside column expressions. Other references use the normal document environment. The source `rows` expression uses ordinary document scope. A transform inside a `rows` or column expression binds its own `item` and `index` for its condition, projection or key, and those names shadow the row names there.

Keys depend only on `item`, including at least one reference to it. They cannot depend on `index` or other document values. The table checks that every evaluated key is a nonempty string or finite number and is unique. Numeric and string keys have distinct identities; signed numeric zeros have the same identity. React rows retain their identities when their items reorder. For records with repeated display values, use a collection of distinct local IDs as `rows` and derive the display cells from those IDs. Duplicate or invalid keys produce a whole-table error.

`max-rows` is a static integer from 1 to 1,000, defaulting to 100. Across the document, declared row budgets may total at most 2,000 and row budgets multiplied by their column counts may total at most 10,000 cells. Hidden tables count too. Each generated table also has a budget of 100,000 UTF-16 code units for header text, cell text, error and empty placeholders, and encoded row keys. The renderer checks budgets before exposing rows; exceeding them reports an error without truncating the data.

An empty array displays the headers and an empty-state message: the `empty` text when supplied, otherwise the default no-rows message. A search with no matches keeps the dedicated no-matching-results message. Failure of the row source or a key clears the table's rows and displays an error. A cell-expression failure is shown in that cell while independent cells remain readable. The component creates native table rows, not arbitrary repeated document sections or controls. Markdown tables keep their original behavior, and a chart without `rows` keeps its Markdown table input.

## 10. LaTeX math and function plots

### 10.1 Display and plotting

KaTeX typesets formulas with bundled math fonts, producing visual HTML and MathML for assistive technology. Fonts are inlined in the standard stylesheet so previews, printing and exported single-file HTML work offline. Hosts using `reactive-md/react/unstyled` must load `reactive-md/styles.css` or supply KaTeX styles and fonts. Formula display and plot evaluation are handled separately.

Prose accepts `$...$` or `\(...\)` for inline math, and `$$...$$` or `\[...\]` for display formulas. Dollar-delimited inline math pairs on the same line and permits leading or trailing whitespace, as in `$ x $`, `$x $` and `$ x$`. Its content must include a non-whitespace character. Currency text such as `$5 and $10` stays literal; use `\$` for an explicit literal dollar sign. Backslash-delimited formulas may contain whitespace and span lines. For example, write `\(\frac{a}{b}\)` in a sentence or `\[x^2 + 1\]` as a display formula. Unclosed math delimiters are errors; an unmatched single dollar sign stays literal. Code, comments and Markdown destinations keep these delimiters literal; escape the opening backslash or use code to show an example in prose.

Standalone formulas are for layout and create no state or functions. Each `$$...$$` block inside a plot container defines one curve; the math content keeps normal LaTeX syntax and does not need `{{ }}`. Plot accepts only `$$...$$`, not `\(...\)` or `\[...\]`.

Display supports KaTeX math commands and environments, including `cases`, `aligned`, `align`, `align*`, `matrix`, `pmatrix`, `bmatrix` and `vmatrix`. Use `&` for columns and `\\` for rows. Alignment environments alternate right and left column alignment; matrices center their cells and show the corresponding delimiters. Both `align` and `aligned` belong inside math delimiters. Add explicit equation labels to display formulas with `\tag{1}`, or `\tag*{A}` to omit parentheses. Use `\displaystyle`, `\textstyle`, `\limits` and `\nolimits` to control style and limit placement.

| Display content | Example commands |
| --- | --- |
| Alphabets and text | `\mathbb{R}`, `\mathcal{F}`, `\mathscr{L}`, `\mathfrak{g}`, `\textbf{bold text}` |
| Binomials, annotations and boxes | `\binom{n}{k}`, `\underbrace{a+b}_{n}`, `\overrightarrow{AB}`, `\underline{x}`, `\boxed{x}` |
| Above/below labels and labeled arrows | `\stackrel{!}{=}`, `\underset{x}{\lim}`, `\xrightarrow[below]{above}`, `\xrightleftharpoons[k_2]{k_1}` |
| Logic, relations and symbols | `\implies`, `\iff`, `\not\in`, `\cong`, `\mapsto`, `\mid`, `\ll`, `\oplus`, `\varnothing`, `\therefore`, `\because`, `\triangle`, `\circ`, `\dagger`, `\vdots`, `\ddots` |
| Arrows, delimiters and sizes | `\rightleftharpoons`, `\longrightarrow`, `\Longleftrightarrow`, `\downarrow`, `\lfloor`, `\rfloor`, `\lceil`, `\rceil`, `\bigl(`, `\bigr)`, `\Bigg(` |
| Functions and congruences | `\sec`, `\csc`, `\cot`, `\sinh`, `\cosh`, `\lg`, `\pmod{n}` |

`align` numbers its rows automatically; use `align*` or `aligned` to omit automatic numbering. Numbering counters are scoped to each document.

Use mhchem notation for chemistry: `$\ce{H2O}$`, `$\ce{SO4^2-}$`, `$\ce{^{14}_{6}C}$`, `$$\ce{2 H2 + O2 -> 2 H2O}$$` or `$$\ce{A <=>[forward][reverse] B}$$`. KaTeX's mhchem extension typesets molecular subscripts, ionic charges, isotopes, coefficients, physical states, bonds and reaction arrows. Invalid or unsupported formulas produce a `local.math.display` warning and fall back to bounded source text for the whole formula. Input and conversion have resource budgets; author-defined macros, HTML, file and network entry points are disabled. These forms are available for formula display; plotting computation supports the syntax listed below.

```markdown
<slider bind="a" label="Amplitude" initial="1" min="0" max="5">

<plot min="-10" max="10">
$$ y = a \sin x + \frac{x^2}{10} $$
</plot>
```

The plot body may contain only whitespace and one or more display formula blocks. Each block defines one curve in one of four forms:

```markdown
<plot min="-10" max="10">
$$ y = a \sin x + \frac{x^2}{10} $$
$$ \begin{cases} x = t - \sin t \\ y = 1 - \cos t \end{cases} $$
$$ r = a(1 + \cos\theta) $$
$$ (x^2 + y^2)^2 = 2a^2(x^2 - y^2) $$
</plot>
```

The first block is explicit `y = f(x)`. The second is parametric: `x` and `y` are written as functions of `t`, and `t` runs from `min` to `max`; both axes fit the sampled points. Any other equation in `x` and `y` is implicit and is traced as a contour over `min` to `max` on both axes; the axes then fit the traced curve. Use multiple formula blocks for multiple curves; do not use plain line breaks as separators.

The third block is polar, `r = f(\theta)`: `min` and `max` set the angle interval in radians. Directly typed `θ` and `\theta` are equivalent and may be mixed. Both spellings are local to the curve, while other numeric parameters can read document bindings. Samples are projected to `x = r cos(θ)`, `y = r sin(θ)`, and both axes fit the result. Negative radii preserve direction; undefined radii form breaks. This example samples 1000 evenly spaced points over one full turn:

```markdown
<plot min="0" max="{{ 2 * pi }}" points="1000">
$$ r = 1 + \cos\theta $$
</plot>
```

plot supports min=-10, max=10 (dynamic allowed, requiring min < max), points=200 (static integer 2–2000), optional label, x-label="x" and y-label="y". Quote attribute values, as in `points="1000"`. The existing `samples` attribute remains supported; `points` takes precedence when both are supplied, and the default is 200 when both are omitted. Each plot has at most 16 curves. An explicit, parametric or polar curve requests the specified number of sample points, including both endpoints. An implicit curve uses the specified number of grid points per axis, capped at 100 and raised to at least 32, and requests the corresponding grid area. The whole document may request at most 20,000 points across all curves, including hidden regions. Curves share a computation budget, and exceeding it stops computation and reports an error. The vertical axis is determined automatically from finite sample values in the current range; if there are no valid values, an empty state is shown. Constant curves should add visible vertical-axis headroom.

### 10.2 Computable LaTeX

This revision requires plotting computation to support the following math forms. Formula layout and computation capability are validated separately; being able to lay out a formula does not mean it can be evaluated.

| Math content | Syntax |
| --- | --- |
| Numbers, four operations | `2`, `0.5`, `+`, `-`, `/`, `\cdot`, `\times` |
| Implicit multiplication | `2x`, `ax`, `a\sin x`, `(x+1)(x-1)` |
| Exponents | `x^2`, `x^{a+1}`, `e^x` |
| Fractions | `\frac{a}{b}`, `\dfrac{a}{b}`, `\tfrac{a}{b}` |
| Roots | `\sqrt{x}`, `\sqrt[3]{x}` |
| Grouping | `(...)`, `{...}`, `\left(...\right)` |
| Trigonometric functions | `\sin`, `\cos`, `\tan`, `\arcsin`, `\arccos`, `\arctan` |
| Exponential and logarithm | `\exp(x)`, `\ln x`, `\log x`, `\log_{2}x` |
| Absolute value | `\lvert x\rvert`, `\left\lvert x\right\rvert` |
| Other functions | `\min(a,b)`, `\max(a,b)` |
| Constants | `\pi`, `e` |
| Piecewise functions | `\begin{cases} ... \end{cases}` |
| Piecewise conditions | `=`, `\ne`/`\neq`, `<`, `>`, `\le`/`\leq`, `\ge`/`\geq` |

Trigonometric functions use radians; ln is the natural logarithm, log without a base is base 10 by convention, and with a subscript it uses the written base. Roots compute real numbers; odd integer roots allow negative numbers, while negative inputs to even roots are invalid samples. Absolute value accepts both paired vertical bars and `\left|...\right|`; bars must be paired, and missing boundaries are not guessed.

Multiplication must use `*` in expression contexts and may be omitted in LaTeX. LaTeX multiplication and division (including implicit multiplication) share precedence and associate left to right; exponents bind before unary minus, so `-x^2` is `-(x^2)`. `1/2x` is interpreted as `(1/2)x`; use fractions to make the denominator explicit.

A function without parentheses reads the product of the following term and ends at addition/subtraction, comparison, comma or the next function command; for example `\sin 2x` is sin(2x), `\sin x + a` is sin(x)+a, and `\sin x\cos x` is sin(x)cos(x). Use parentheses for complex arguments. `\sin^2 x` is supported and means `(sin x)^2`; inverse trigonometric functions use explicit names such as arcsin, and `\sin^{-1}` is not guessed to mean the inverse function.

`\left`, `\right`, the math spacing commands `\,`, `\;`, `\!`, `\quad` and `%` comments to end of line do not change computation. In piecewise functions, `&` separates values from conditions and `\\` separates branches; the first branch whose condition is true is used. `\text{otherwise}` may serve as the final default branch; if no branch matches, the point is undefined. Conditions support only a single comparison; express complex piecewise behavior with multiple branches.

Matrices, sums, integrals, derivatives and custom macros are not in the computable set. When these structures are encountered, keep displaying the formula and point out the command or structure that cannot be computed; do not guess a plot from another formula. Within a parametric `cases` block, `t` is the parameter and the branches may not read `x`. The math renderer must disable file, network, HTML and macro execution entry points.

### 10.3 Parameter name mapping

A single Latin letter maps to a same-name bind, for example `a` maps to `bind="a"`. Adjacent plain letters mean multiplication: `abx` is a×b×x.

Multi-letter names are written as `\mathrm{amplitude}` and read as `bind="amplitude"` as a whole. This is a Reactive MD naming convention; the command must contain a complete valid bind name, with no spaces or interpolation.

`\alpha`, `\beta`, `\gamma`, `\theta`, `\omega`, `\lambda`, `\mu` and `\sigma` map to same-name English binds. Other Greek parameters use `\mathrm{name}` for explicit references in the first version; `\pi` is fixed as the circle constant.

`x` is the plot variable and `y` is the output marker; neither can be bound to a control. Parameters must be numbers; undeclared parameters and wrong types are diagnosed before plotting.

### 10.4 Breaks, readouts and updates

Curves are recomputed when parameters change. Division by zero, non-real results and overflow points form breaks, and the two sides of a break are not connected directly. The plotting implementation must also subdivide suspected discontinuous intervals to avoid incorrect connections when asymptotes cross finite sample points.

A legend and pointer/keyboard readouts are provided by default. The curve legend uses the respective math formulas; move the pointer to the end of a curve to read that point's value.

## 11. Interactive diagrams

```markdown
<diagram bind="selected" initial="input" label="Reactive state flow" direction="right">
<node id="input" label="Input">
The reader changes parameters through controls.
</node>
<node id="compute" label="Compute">
Recompute formulas and results.
</node>
<node id="view" label="Display">
Update prose and charts.
</node>
<edge from="input" to="compute" label="State change">
<edge from="compute" to="view" label="Update result">
</diagram>
```

diagram supports optional label, bind and initial, with direction=right/down (default right). The body contains only node, edge and whitespace. At least one node is required; node requires id and label, and its body is static Markdown notes that may contain text interpolation but not interactive controls.

node.id is a `[A-Za-z_][A-Za-z0-9_-]*` unique within the current diagram. edge requires from/to and supports an optional label; both ends must exist. Fully duplicate from/to/label combinations are errors, while parallel edges with different labels are allowed. Cycles and self-loops are allowed.

Nodes are laid out automatically from relationships, with source order determining order within a layer; cycles are grouped as a whole before layout. The first version requires no coordinates and provides no author coordinate overrides.

Nodes are clickable and keyboard-selectable by default, and the selected notes appear in the diagram's detail area. With bind, the selected node id is public; without bind, selection stays inside the component. initial must point to an existing node and defaults to the first. The labels of diagram and edge, as well as node.label, support text interpolation. node also supports dynamic tone=neutral/success/warning, default neutral.

## 12. Component reference and syntax scope

| Purpose | Components |
| --- | --- |
| Parameter input | input, textarea, number, slider, range-slider, coordinate, toggle, checkbox, date, select, choices, radio-group, multi-select, option |
| Built-in actions | counter, timer, checklist, progress |
| Content organization | panel, card, grid, gallery, gallery-item, tabs, tab, accordion, disclosure, if, else |
| Navigation and prose | jump, anchor, text, section |
| Assessment and reading | quiz, steps, step |
| Hints | alert, badge, tooltip |
| Declarations and generated data | external, computed, const, dataset, validation, data-table, column |
| Visualization | table, chart, plot, timeline, diagram, node, edge |

53 tag names in total. `option`, `tab`, `gallery-item`, `disclosure`, `node`, `edge`, `step` and `column` are structural children of parent components. `external`, `computed`, `const`, `dataset` and `validation` are document declarations; they are parsed as tags but are not rendered controls. The leading `<theme>` declaration is metadata and is not counted here. Most articles only need Markdown and two or three input/display components. Plain amounts can be written directly as `{{ total }} USD`; currency formatting and statistic cards are not entry-level requirements.

This revision does not accept legacy tags such as form, submit, button, each, list, spinner, stat or value, nor set/reset action attributes or on-* event attributes. The panel reset is a fixed boolean option, not a programmable action.

## 13. Diagnostics and acceptance rules

Diagnostics include severity, category, a short explanation, source line/column and a fix suggestion. A structurally complete unknown tag region is displayed from escaped original source with a `local.component.unknown` warning; its controls and interpolations are not executed. Normal footnotes produce no unsupported-syntax warning. Other prose and interactions keep working. Component tag structures that cannot be reliably recovered, attribute or expression errors on known components, binding errors and resource budget problems still block compilation. Runtime local computation errors are isolated as described in section 5.

| Category | Example | What it should explain |
| --- | --- | --- |
| Tag structure | card unclosed, wrong nesting | The required end tag and start position |
| Unknown tag warning | slidr | Unknown name, spelling suggestion and local source fallback |
| Invalid syntax | on-click, actions configuration block | Attribute or legacy syntax not in the current mode |
| Binding | references seats but only seat is declared | The missing parameter and candidate names |
| Initial value | initial written twice for a same-name parameter | Both conflict positions |
| Type | using a string as an if condition | Actual type and expected boolean type |
| Constraint | slider initial value exceeds max | Valid range and current value |
| Table | numeric column contains "20 USD" | Column name, row number and that a number is required |
| Diagram | edge points to a nonexistent node | The missing node ID |
| Declaration | computed inside a container or a duplicate name | Top-level placement, the conflicting name or control |
| Data table | data-table without a column, or a duplicated key | Required column and unique stable key |
| Validation | fields names a read-only declaration | Writable public binding names |
| Math | integral or missing parameter in a plot | The math fragment and supported scope |

Implementation acceptance must cover:

1. Every regular example compiles according to this specification; the diagnostics example reports the expected errors it lists.
2. Headings, tables, lists and code inside Markdown containers parse normally; tags and interpolations inside code and comments are inactive.
3. Components without bind work independently; bindings across components stay in sync, and an explicit initial value is applied only once.
4. Forward references, conditional hiding, tab switching and panel reset follow the same state rules.
5. Parameter panels, checklists, local catalog search and timing operations require no scripts, configuration blocks or service calls.
6. Chart values preserve types, and empty data, error values and zero proportions have explicit displays.
7. Regular LaTeX fractions, implicit multiplication, functions, parameters and piecewise functions are computable; unsupported structures are diagnosed clearly; discontinuities are not connected incorrectly.
8. Diagram auto-layout, detail display and bound selection work; missing edge endpoints are errors.
9. Chinese IME input, keyboard operation, accessible names and 375px narrow screens work.
10. Document instances are independent, disposal cleans up, and no unintended network actions occur; complex or excessive math input can be halted by the execution budget.

These rules cover compiler, runtime and browser acceptance. See the [example index](../../examples/local/README.md) for example mappings and expected observations, and the [language conformance data](../../examples/conformance/README.md) for the machine-readable minimum acceptance set. Actual repository check records stay in the repository and are not part of the package.

## 14. Host components (host extension)

Host components are not part of the portable author tag set. When the host registers a schema through the `hostComponents` compile option, a document may use that tag in one of three forms: `leaf`, `inline` or `container`. Inline and container tags use a closing tag; their body follows the normal Markdown and ReactiveMD rules, and a container renderer can render its children through `ctx.render()`. Without the schema, the same tag is an unknown component and keeps the inert source fallback.

A host schema may declare an optional scalar binding for `string`, `number` or `boolean`. The component then accepts `bind`, `initial` and dynamic `disabled` implicitly and shares the built-in binding families: a `number` binding can pair with `<number>` or `<slider>` when its static `min`, `max` and `step` match. The host renderer receives the current `value`, a validating `setValue`, `disabled`, `resetToken`, resolved `props` and a `report` function. Host schemas remain plain data; the renderer is trusted host code and never enters a worker.

`<external>` read-only declarations and dynamic constraint attributes are part of the current revision; host component forms and bindings are governed by the [host component protocol](../reference/component-protocol-en.md), not by the author syntax revision.

See [Versions and compatibility](../compatibility/compatibility-en.md) for syntax revisions, package versions and migration rules.
