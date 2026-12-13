# ReactiveMD 0.11.0

**中文** · [English](release-0.11.0-en.md)

从 npm 安装 `reactive-md@0.11.0`：

```sh
npm install reactive-md@0.11.0
```

0.11.0 次版本发布说明（2026-12-13），使用 `latest` 渠道。

## 重点

### 编译器 V3 成为默认前端

SDK、编译会话和 Worker 默认优先使用 Rust/Wasm 编译器 V3。同步 JavaScript 前端继续保留，两条路径共用同一修订、语义和发布核心，返回相同的公开文档、诊断与恢复记录。`compileLocal` 保持同步；宿主可用 `backend: 'v2'`、`compilerBackend="v2"`、`reactive-md/compiler/v2` 或 Demo 的 `?compiler=v2` 显式保留 JavaScript 路径。

V3 的实时编辑在完整重新解析时回到 Rust，展示性编辑只重排展示结果而不重复文档语义，并保留插件感知编辑、Markdown 列表上下文，隔离文末 Markdown 追加。

### 封存离线 IR 与渐进加载

`serializeLocalPrecompiled` 写出 `reactive-md-ir/v1` 文件，固定引擎与语法版本，并校验源码、选项、注册表与正文摘要。`readLocalPrecompiled` 校验后恢复受信文件，`startLocalCompileWorker(undefined, { loadPrecompiled })` 在首次完整请求时尝试读取，未命中时编译源码。命中时单独报告 `metrics.precompiledMs`，不计入冷编译。`LocalDocumentView` 与 `LocalReactiveDocument` 的可选 `progressive` 根块先准备可见区及其依赖闭包，其余内容随后在可中断的更新中挂载；文内锚点、Tab、打印和源码编辑会先展开全文。

### 增量与保留架构

编译复用发布快照；引用编辑保留已验证的编辑检查点、主题前导和标题查找。已翻译的 Worker 子树与编译会话在未失效的编辑间保留，包括可恢复错误之后。未变化的内置根块与原生表格行保持同一对象，Worker 补丁有界，合并后的 ESM 分块只初始化一次默认预设。

候选构建在各自夹具上的已记录测量：5,000 个独立控件首次编译 1,069.0 → 449.4 ms（2.38 倍）；1,000 个控件单次写入 0.0328 → 0.0027 ms（12.3 倍）；5,000 个控件单次写入 9.5108 → 0.0033 ms，同一写入并读取快照 17.3104 → 2.3304 ms；100 节文章的浏览器编译至首次布局 347.7 → 290.1 ms（1.20 倍）。Demo sci-fi 示例中，源码草稿编译 P50 由 56.0 降至 22.0 ms，持续输入至下一帧的中位数/P95 在 JavaScript 路径为 18.6/25.6 ms，默认路径为 18.2/21.1 ms，预编译恢复读取的中位数为 5.0 ms（JavaScript）和 6.0 ms（默认）。以上数据来自 `docs/development/performance-overview-ch.md` 与 `docs/development/compiler-v3-architecture-ch.md` 的候选构建，对应列出的夹具，不构成保证的加速比。

### 表达式扩展

`negotiateLocalExpressionExtensions` 与 `createLocalExpressionHost` 在宿主中运行经过校验的数值签名和声明的依赖。`negotiateLocalDocumentExpressions` 向共享 V2/V3 编译器注册数值函数，例如正文中的 `{{ subtotal(price + 1) }}`；编译器在语法树副本上展开调用，发布协议与契约键而不是处理函数。

## 兼容性

`local-draft-4` 保持为当前语法修订。SDK 契约 `0.7.0`、`component-protocol-3`、`reactive-md-theme-1` 与 `reactive-md-state/v1` 不变，文档源码和状态文件无需迁移。V2 编译器仍可通过 `backend: 'v2'`、`compilerBackend="v2"` 或 Demo 的 `?compiler=v2` 显式使用。本版本与 `reactive-md-editor@0.4.0` 配对，该版本声明 `reactive-md@^0.11.0`，请一起发布。Demo 候选按其仓库流程更新。
