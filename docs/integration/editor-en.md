# React source editor

**English** · [中文](editor-ch.md)

`reactive-md-editor@0.4.0` requires the `reactive-md@^0.11.0` engine peer. The editor has been a separate package since `reactive-md@0.8.0` / editor `0.1.0`. The CM6 transaction, shared analysis and source-coordinate contract is described below.

`reactive-md-editor` is a controlled React 19 editor for Reactive MD source. It comes from the Playground editor and provides source highlighting, a formatting and insertion toolbar, completion, binding navigation, rename and format commands, undo and redo, line numbers and scroll synchronization. Its built-in status bar provides a character count and Edit, Split and Preview views. The host keeps the source text and supplies preview content, persistence and export.

The editor has its own stylesheet at `reactive-md-editor/styles.css`. It is separate from `reactive-md/styles.css`, so a page that only edits source does not load document rendering styles.

Replace the old `reactive-md/editor` subpaths and styles with the independent package entries; see [repository migration](../releases/release-0.8.0-en.md#repository-split-and-import-migration). Document rendering continues to use `reactive-md/react` and `reactive-md/styles.css`.

The npm editor 0.4.0 has not been republished. The local acceptance build has the same version but requires engine `^0.11.1`. Its P4 authoring UI is not part of the published editor.

## Install

```sh
npm install reactive-md@0.11.1 reactive-md-editor@0.4.0
npm install react@19 react-dom@19
```

The published `reactive-md-editor@0.4.0` declares `reactive-md@^0.11.0` and works with engines 0.11.0 and 0.11.1. Editor 0.3.1 targets the 0.10.x engine line. Check both packages when upgrading across minor versions. Tooling and server rendering require Node.js 22.12 or later. Both packages ship ESM only.

## Minimal controlled editor

```tsx
import { useState } from 'react';
import { ReactiveMarkdownEditor } from 'reactive-md-editor';
import 'reactive-md-editor/styles.css';

const initialSource = `# Cost estimate

<slider bind="people" label="People" initial="2" min="1" max="20">

Monthly cost: **{{ people * 100 }} USD**.`;

export function SourceEditor() {
  const [source, setSource] = useState(initialSource);

  return (
    <ReactiveMarkdownEditor
      value={source}
      onChange={setSource}
      ariaLabel="Document source"
    />
  );
}
```

`value` and `onChange` are required. CM6 renders source lines around the viewport and provides native undo history. The complete source text stays in your state. Built-in labels default to English.

## Entries

| Entry | Contents | Dependency |
| --- | --- | --- |
| `reactive-md-editor` | `ReactiveMarkdownEditor` and its types | React 19 |
| `reactive-md-editor/styles.css` | Editor styles, scoped to the editor root | Imported explicitly by the host |

Import the stylesheet once in the application or in the component module that renders the editor. A bundler or framework that handles CSS imports can place it with the editor module.

## Ref handle

```tsx
import { useRef, useState } from 'react';
import {
  ReactiveMarkdownEditor,
  type ReactiveMarkdownEditorHandle,
} from 'reactive-md-editor';

export function SourceEditor() {
  const [source, setSource] = useState('');
  const editor = useRef<ReactiveMarkdownEditorHandle>(null);

  return (
    <>
      <button type="button" onClick={() => editor.current?.focus()}>Focus</button>
      <button type="button" onClick={() => editor.current?.undo()}>Undo</button>
      <button type="button" onClick={() => editor.current?.selectRange({ start: 0, end: 5 })}>
        Select heading
      </button>
      <ReactiveMarkdownEditor ref={editor} value={source} onChange={setSource} />
    </>
  );
}
```

| Method | Behavior |
| --- | --- |
| `focus(selection?)` | Focuses the source editor. Applies the optional selection. |
| `selectRange(range)` | Selects a source range. Ranges use the same UTF-16 half-open offsets as compile diagnostics. |
| `insertText(text)` | Replaces the current selection with text as one undoable edit, then places the caret after it. Read-only and disabled editors ignore the call. |
| `getSelection()` | Returns the current selection. |
| `getSource()` | Returns the complete original source, including offscreen text. |
| `getEditorElement()` | Returns the editable DOM element, or `null` before mount. |
| `getVisibleRanges()` | Returns the visible source ranges. |
| `undo()` / `redo()` | Moves through this instance's history and emits the resulting value through `onChange`. Both are no-ops at the ends of the history and while `readOnly` or `disabled` is set. |

The entry also exports `ReactiveMarkdownEditorProps`, `ReactiveMarkdownEditorHandle`, `EditorLocale`, `EditorTheme` and `EditorSelection` types.

## Props

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `value` | `string` | required | Controlled source text. |
| `onChange` | `(value: string) => void` | required | Receives the next source for typing, toolbar commands and undo or redo. |
| `locale` | `'en' \| 'zh'` | `'en'` | Built-in labels for this instance. Source text is unchanged. |
| `theme` | `'light' \| 'dark' \| 'auto'` | `'auto'` | Sets `data-editor-theme` on the editor root. `auto` follows the system preference. |
| `preview` | `ReactNode` | none | Preview content rendered inside the editor. Enables the three view buttons. |
| `viewMode` | `EditorViewMode` | none | Controlled view: `'edit'`, `'split'` or `'preview'`. |
| `defaultViewMode` | `EditorViewMode` | `'edit'` | Initial mode for an uncontrolled instance. |
| `onViewModeChange` | `(mode: EditorViewMode) => void` | none | Called when a view button is clicked. |
| `id` | `string` | generated | Id of the editable source element. |
| `className` | `string` | none | Added to the `.reactive-md-editor` root. |
| `style` | `CSSProperties` | none | Inline styles for the root. |
| `height` | `number \| string` | `560` | A number is pixels. A string accepts any CSS length. |
| `minHeight` | `number \| string` | `280` | Minimum editor height, in the same units as `height`. |
| `placeholder` | `string` | none | Placeholder for an empty source. |
| `ariaLabel` | `string` | localized label | Accessible name for the source editor. |
| `readOnly` | `boolean` | `false` | Keeps text selectable and copyable while blocking changes. |
| `disabled` | `boolean` | `false` | Blocks focus and editing. |
| `documentKey` | `string \| number` | none | Change it when the editor switches to an independent source document. The change resets undo history and selection. |
| `diagnostics` | `readonly Diagnostic[]` | none | Marks diagnostic lines in the gutter. It does not block typing or replace host validation. |
| `document` | `LocalDocument \| null` | `null` | Compiled document used to show binding value types in the authoring tools. The editor does not compile it. |
| `toolbar` | `boolean` | `true` | Shows the formatting and insertion toolbar, including its export action. |
| `authoring` | `boolean` | `true` | Enables completion, binding navigation, rename and format tools. |
| `onExport` | `() => void` | none | Called by the toolbar export action. Use it to open your export dialog or write the file yourself. |
| `analysis` | `EditorAuthorAnalysis \| null` | none | Omit to use a private analysis Worker; pass `null` while awaiting host analysis. |
| `onTransaction` | `(transaction: EditorTransaction) => void` | none | Receives edits in original source coordinates. |
| `createAnalysisWorker` | `() => Worker` | none | Supplies a CSP-compatible analysis Worker factory. |

## Transactions, shared analysis and source coordinates

`onTransaction` reports each edit in original source coordinates. A transaction carries `previousSource`, `source`, revisions, `changes`, the selection and composition state. All change ranges address `previousSource`, so a host can merge them into one replacement and pass `{ baseSource, edit }` as the third argument to `LocalCompileScheduler.schedule`. The scheduler checks the hint against its baseline; an invalid hint or a different baseline uses the existing diff and full-request recovery.

A host that already runs a shared preview Worker can reuse its analysis. Enable author analysis on the scheduler and pass the result to the editor:

```tsx
import { LocalCompileScheduler, localCompileOptionsKey } from 'reactive-md';

const scheduler = new LocalCompileScheduler({
  createWorker: () => new Worker(new URL('./compile.worker.ts', import.meta.url), { type: 'module' }),
  includeAuthorAnalysis: true,
  onResult: setOutcome,
});

<ReactiveMarkdownEditor
  value={source}
  onChange={setSource}
  analysis={
    outcome?.analysis
      ? {
          source: outcome.source,
          optionsKey: localCompileOptionsKey(outcome.options),
          analysis: outcome.analysis,
        }
      : null
  }
/>;
```

The source and options signatures must match the current source. Analysis reuses the successful compiled document and declaration metadata. Temporary semantic errors recover syntax on the Worker under the same limits. Budget or options failures return empty analysis, and diagnostics still arrive through `diagnostics`. Older Workers keep compiling, but authoring waits for analysis-capable results. Pass `analysis={null}` while waiting for host analysis to turn off the private analysis Worker; omitting `analysis` enables it.

`createAnalysisWorker` supplies a CSP-compatible Worker factory. If the default Worker cannot start, the scheduler uses its main-thread fallback. Analysis time is reported as `metrics.worker.analysisMs`.

Only visible syntax ranges receive decorations, and binding and reference lists show 50 items per page. Host-supplied preview DOM stays mounted across view changes.

Ranges are UTF-16 half-open offsets into the original source. Untouched CRLF, LF and CR breaks, a leading BOM and emoji stay as written. Native input uses the first line-break style for new breaks, and a position inside a CRLF pair maps to its beginning. Up to 120 unacknowledged edits are tracked with inverse edits; older echoes become external replacements.

## Built-in editor views

The status bar sits inside the editor frame, directly below its editing area. It shows the Unicode character count and view buttons. Pass `preview` to enable Edit, Split and Preview. Containers up to 600px wide offer only Edit and Preview. Split temporarily displays Edit at that width and returns to Split when the container widens.

```tsx
<ReactiveMarkdownEditor
  value={source}
  onChange={setSource}
  preview={<LocalDocumentView document={compiledDocument} />}
  defaultViewMode="split"
/>
```

Switching views preserves the source selection, undo history and preview component state. Pass both `viewMode` and `onViewModeChange` to control the mode from the host. Source-only instances retain the count and keyboard hint. Press Esc, then Tab in the source to focus the toolbar.

## Preview to source navigation

`LocalDocumentView` and `LocalReactiveDocument` accept `onSourceNavigate`. When present, rendered paragraphs, headings, interpolations, formulas, control labels and visual frames carry source metadata, and a plain click reports the target:

```tsx
<LocalDocumentView
  document={document}
  runtime={runtime}
  onSourceNavigate={(target) => {
    editor.current?.selectRange(target.range);
    editor.current?.focus();
  }}
/>
```

`target` contains `range` (UTF-16 half-open offsets), `nodeId`, `nodeType` and, for components, `componentName`. Interactive descendants such as inputs, buttons, links and table controls are ignored, so dragging a slider or sorting a table keeps its behavior; click a control's label to jump to its tag. No extra tab stops are added, hidden content is not rendered, and native HTML iframe content has no reliable mapping.

Omit the callback to keep the exact previous DOM and static export. In a 600px-or-narrower container the editor may show only Edit and Preview; switch to Split before selecting a preview target so the selection is visible. `selectRange` focuses the source and does not create an edit or undo step.

## Controlled value and history

Every edit calls `onChange` with the next source: typing, toolbar formatting, insertion templates, rename, format and undo or redo. Pass that value back into `value`. The editor treats the edits it emits as part of the current session, so a normal controlled round trip keeps undo steps.

An external change to `value` updates the displayed text. When the host replaces the text with an independent document, update `documentKey` in the same render. A key change clears undo and redo, resets the selection and adopts the new value.

```tsx
const [documentKey, setDocumentKey] = useState('estimate');
const [source, setSource] = useState(loadSource('estimate'));

function openDocument(key: string, text: string) {
  setDocumentKey(key);
  setSource(text);
}

<ReactiveMarkdownEditor
  value={source}
  onChange={setSource}
  documentKey={documentKey}
/>
```

Undo history belongs to the mounted instance. It is not saved, not shared between instances and not derived from the whole `value` prop. Use `documentKey` for document switches rather than remounting on every keystroke.

## Locale and theme

Each instance applies its own locale and theme. The editor does not change the document `data-theme` attribute, does not write browser storage and does not read the Playground language setting.

```tsx
<ReactiveMarkdownEditor
  value={source}
  onChange={setSource}
  locale="zh"
  theme="dark"
/>
```

`theme="auto"` follows the system color preference, including preference changes. Two editors on one page can use different values. The theme is set through the local `data-editor-theme` attribute on the `.reactive-md-editor` root.

## Read-only and disabled

`readOnly` keeps the source visible, focusable and selectable. Typing, the toolbar, completion, rename, format and the ref `undo` and `redo` methods cannot change the value.

`disabled` also blocks focus and pointer interaction. Both modes disable the toolbar export action. Neither mode changes the value or the history on its own. Use them when a host is not allowed to edit source, for example while a read-only preview is shown.

Replacing `value` externally or changing `documentKey` resets history, selection and the editor's scroll position. Echoing a value received through `onChange` preserves them. The export button is hidden until `onExport` is provided.

## Diagnostics and compiled document

The optional authoring tools analyze source locally, including syntax checks. The host manages compilation for its preview and can pass that result when it wants line markers or binding value types:

```tsx
import { compileLocal } from 'reactive-md';

const result = compileLocal(source);

<ReactiveMarkdownEditor
  value={source}
  onChange={setSource}
  diagnostics={result.diagnostics}
  document={result.ok ? result.document : null}
/>
```

`diagnostics` marks the reported lines in the gutter. Incomplete source remains editable through compile errors. `document` supplies binding value types for the authoring inspection panel. Both props are optional.

## Sizing and layout

The editor fills the width of its container. `height` defaults to `560px` and `minHeight` to `280px`; numbers are pixels and strings can use `vh`, `rem` or other CSS lengths. The gutter follows line count, and soft-wrapped lines keep their line number and highlighting aligned during scrolling.

Use `className` or `style` for margins and placement in a host layout. Internal element class names are implementation details.

## Toolbar and authoring tools

`toolbar={false}` removes the formatting and insertion toolbar, including its export action. `authoring={false}` keeps CM6 and its toolbar while disabling author analysis, binding navigation, rename and format. Basic Markdown highlighting remains available. Both default to enabled.

The toolbar formats Markdown, inserts lists, tables, links, images and the built-in component templates, and exposes undo and redo. Formatting commands use the current selection and return the next source through `onChange`.

## Host responsibilities

The editor edits source. The host handles the rest:

- Preview: compile `value` and render it with `reactive-md/react` or your own runtime.
- Persistence: store the source. The editor does not auto-save, write local storage or send the source anywhere.
- Export: pass `onExport` to connect the toolbar action to your HTML export, download dialog or file service. The editor does not build a shareable HTML file.

Compilation scheduling and debouncing also stay in the host. See [Local mode integration](local-integration-en.md) and [Shareable documents and static export](shareable-export-en.md). A complete editor, preview and document-switching example is in [react-editor.tsx](../../examples/integration/react-editor.tsx).

## Server rendering

The editor entry has no top-level `window` or `document` access. Server rendering produces the editor frame; the CM6 editing view mounts on the client. Focus, selection, completion, layout measurement and toolbar menus require a browser.

## Styles and scope

`reactive-md-editor/styles.css` contains the editor's own tokens and rules. All selectors are scoped to `.reactive-md-editor` or its descendants, so the stylesheet does not restyle host buttons, inputs or the page body. The theme comes from the instance attribute described above.

If the same page also renders a document preview, import `reactive-md/styles.css` as well. The two stylesheets are independent and can be loaded in either order.

## Compatibility

To migrate from the textarea editor, remove `textareaRef`. Use the ref's `getSource()`, `getSelection()` and `selectRange()` for source and selection, and `getEditorElement()` for DOM access. `reactive-md-editor/codemirror` remains a compatibility alias for the same component, stylesheet and runtime. Document `<textarea>` form controls remain supported.

0.5.3 adds compile-option-aware authoring and explicit screen/print styles. See [0.5.3 host integration](../releases/release-0.5.3-en.md). 0.6.0 adds `insertText` to the ref handle; see the [0.6.0 release notes](../releases/release-0.6.0-en.md).
