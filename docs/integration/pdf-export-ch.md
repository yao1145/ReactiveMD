# PDF 导出（预览）

**中文** · [English](pdf-export-en.md)

**预览。** PDF 导出目前是预览功能。版式、分页与打印诊断仍有缺陷，行为可能随版本调整。

静态 PDF（`--format pdf`）使用 Chromium 将静态 HTML 排版为分页文档。它与 HTML 导出共用 React 渲染，使用所选状态计算条件内容、插值、表格、公式和图表。

## 环境要求

PDF 导出按需加载 `reactive-md/pdf`。在执行构建的项目中安装可选打印引擎：

```sh
npm install playwright
npx playwright install chromium
```

HTML 构建、`lint` 和 `migrate` 不需要 Playwright。

## CLI

```sh
reactive-md build doc.reactive.md -o doc.pdf --format pdf
reactive-md build doc.reactive.md -o doc.pdf --format pdf --pdf-margin 12mm
reactive-md build doc.reactive.md -o doc.pdf --format pdf --pdf-paper Letter --pdf-landscape --pdf-background off
```

PDF 构建使用静态模式。`--pdf-paper`、`--pdf-landscape`、`--pdf-margin` 和 `--pdf-background` 控制页面。`--state-file`、`--assets`、`--asset-root`、`--locale`、`--color-scheme`、`--title`、`--strict` 和 `--project-root` 与 HTML 构建一致。公共选项与退出码见[分享与静态导出](shareable-export-ch.md)。

`--pdf-margin` 覆盖打印样式表中的页边距。Chromium 无法解码图片时，CLI 会发出警告；加上 `--strict` 会终止导出。警告代码为 `local.pdf.image-decode`。

## Node API

`reactive-md/pdf` 的 `renderLocalPdf(html, options)` 接收准备好的静态 HTML，返回 PDF 字节。选项包括 `format`、`landscape`、`margin`、`printBackground`、`strict` 和 `onDiagnostic`。入口见[公开接口参考](../reference/public-api-ch.md#reactive-mdpdf)。

HTML 由 `renderLocalStaticDocument` 与 `createShareableHtml` 生成，流程见[分享与静态导出](shareable-export-ch.md)。

## 预览范围

- 版式与分页遵循 Chromium 打印引擎，包括其 CSS 打印限制。
- 打印诊断目前覆盖图片解码（`local.pdf.image-decode`）。版式问题不会产生诊断，直接输出。
- PDF 使用静态渲染。文档脚本不执行；未通过静态能力检查的扩展会被拒绝。
