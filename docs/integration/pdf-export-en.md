# PDF export (preview)

**English** · [中文](pdf-export-ch.md)

**Preview.** PDF export ships as a preview feature. Layout, pagination and print diagnostics still have gaps, and their behavior may change between releases.

Static PDF (`--format pdf`) prints the static HTML through Chromium. It uses the same React renderer as the HTML exports and evaluates conditional content, interpolations, tables, formulas and charts against the selected state.

## Requirements

PDF export loads `reactive-md/pdf` on demand. Install the optional print engine in the project that runs the build:

```sh
npm install playwright
npx playwright install chromium
```

HTML builds, `lint` and `migrate` do not need Playwright.

## CLI

```sh
reactive-md build doc.reactive.md -o doc.pdf --format pdf
reactive-md build doc.reactive.md -o doc.pdf --format pdf --pdf-margin 12mm
reactive-md build doc.reactive.md -o doc.pdf --format pdf --pdf-paper Letter --pdf-landscape --pdf-background off
```

PDF builds use static mode. `--pdf-paper`, `--pdf-landscape`, `--pdf-margin` and `--pdf-background` control the page. `--state-file`, `--assets`, `--asset-root`, `--locale`, `--color-scheme`, `--title`, `--strict` and `--project-root` apply as in HTML builds. [Shareable documents and static export](shareable-export-en.md) covers the shared options and exit codes.

`--pdf-margin` overrides the margins in the print stylesheet. The CLI warns when Chromium cannot decode an image; `--strict` stops the export. The warning code is `local.pdf.image-decode`.

## Node API

`renderLocalPdf(html, options)` from `reactive-md/pdf` returns PDF bytes for prepared static HTML. Options cover `format`, `landscape`, `margin`, `printBackground`, `strict` and `onDiagnostic`. The entry is listed in the [public API reference](../reference/public-api-en.md#reactive-mdpdf).

Prepare the HTML with `renderLocalStaticDocument` and `createShareableHtml`. [Shareable documents and static export](shareable-export-en.md) documents that pipeline.

## Preview scope

- Page layout and pagination follow Chromium's print engine, including its CSS print limitations.
- Print diagnostics cover image decoding (`local.pdf.image-decode`). Layout problems print without a diagnostic.
- PDF uses static rendering. Document scripts do not run, and extensions that fail the static capability check are rejected.
