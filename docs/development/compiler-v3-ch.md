# Compiler V3：架构、调度与验收

**中文** · [English](compiler-v3-en.md)

Compiler V3 是 0.11 线 SDK、编译会话与 Worker 的默认前端。它在 Rust/Wasm 前端与同步 JavaScript 前端之上提供同一个公开 `LocalCompileResult`，共享 TypeScript 语义、诊断层和响应式运行时。V3 指编译器实现，语法版本、组件协议和公开 IR 保持不变。

## 后端选择

```ts
import { compileLocal, createLocalCompileSession } from 'reactive-md';

const auto = compileLocal(source); // 同步，不引入 Promise
const js = compileLocal(source, undefined, { backend: 'v2' });
const result = compileLocal(source, options, {
  backend: 'auto',
  onBackend: ({ backend, route, fallbackReason }) => console.log(backend, route, fallbackReason),
});

const session = createLocalCompileSession(); // 单文档独占解析状态
try {
  session.compile(source, options);
  session.compile(editedSource, options);
  console.log(session.stats.backend, session.stats.route);
} finally {
  session.dispose();
}
```

`backend` 是宿主策略，不写入语法、IR、组件指纹或作者配置。省略、`auto` 和 `v3` 优先尝试 Rust/Wasm，失败后改用 JavaScript；`v2` 从一开始就走 JavaScript。需要包里不含 Wasm 字节时，使用 `reactive-md/compiler/v2` 的 `createCompilerV2CompileSession` 或 `startCompilerV2Worker`；仅给默认入口传 `v2` 可以避免实例化，但不移除包内字节。

共享编译核心见 [src/compiler/README.md](../../src/compiler/README.md)。[JavaScript 前端](../../src/compiler/frontends/javascript/compiler.ts)和 [Wasm 前端](../../src/compiler/frontends/wasm/index.ts)分别提供文档解析器；Wasm 先投影语法记录，遇到不支持的结构时在同一会话转交共享语法。两条路径复用增量编辑、语义和快照发布。

| 入口 | 正常路径 | 兼容与限制 |
| --- | --- | --- |
| 根 SDK、Node、CLI | [一次性编译](../../src/local/compilation/compiler.ts)保持同步调用、诊断和可独立修改的返回值。同源默认调用可复用快照。 | 新进程冷测不使用同源缓存。CLI 编译一次，向 HTML 与 PDF 导出器提供同一文档。 |
| `compiler/session`、React、SSR | [会话调度](../../src/local/compilation/dispatch.ts)按文档选择实现；`LocalReactiveDocument` 接受 `compilerBackend="v2"`。 | 服务端无 Worker 也能同步渲染。只接收现成文档的视图不再选择后端。 |
| `compiler`、`compiler/standard` | [单遍入口](../../src/compiler/single-pass.ts)只用 Rust 词法索引，第二参数接受选择策略。 | 不引入检查点、传输、React 或样式依赖。`scan` 是 JavaScript 语法扫描，不单独生成最终文档。 |
| Worker、无 Worker | 默认 `startLocalCompileWorker`、线程池和主线程共用分发器。Worker 自身选择后端；主线程策略不能替换调用方提供的 Worker 脚本。 | 显式 JavaScript Worker 与外置 Wasm 分别打包。脚本失败与 Wasm 失败分开报告。没有 Worker 不代表没有 Wasm。 |
| Editor、Demo | 预览和私有分析 Worker 使用同一版引擎，默认选择 V3。 | Editor 接受 `analysisBackend="v2"`。Demo 接受 `?compiler=v2`，并可在开发者面板切换，同时保留草稿与兼容状态。 |

[内嵌 Wasm 模块](../../src/local/compilation/backend.ts)按需编译，使用 ABI 9。模块可复用；线性内存和编辑基线不跨文档共享。默认不从网络获取 Wasm，外置入口独立校验资产摘要。加载、初始化和会话异常分别报告 `wasm-load`、`wasm-init`、`wasm-session`；会话失败时[销毁出错实例](../../src/compiler/dispatch/wasm-session.ts)，在 JavaScript 中重放本次完整源码。文档产生的语法诊断不是后端异常。

### 区分调度与实际工作

`backend` 只是选择结果；`route` 报告本次修订实际执行了什么。一次性入口读取 `onBackend`，会话读取 `stats`，Worker 响应在 `metrics` 中报告。`backend: 'v3'` 的次数不代表 Rust 块记录命中次数。

- `rust-blocks`：Rust 输出 UTF-16 块记录，[TypeScript 投影](../../src/compiler/frontends/wasm/index.ts)按注册表构造节点，复用语义、预算、诊断和 IR 发布。
- `rust-hybrid`：保留 Rust 记录，把边界明确的列表、引用、表格、缩进段落或行内语法交给共享解析器；紧凑嵌套列表由 Rust 直接处理。`stats.wasm.fallbackRegions` 列出本次修订局部解析的 UTF-16 半开区间和原因，`fallbackCodeUnits` 是区间总长度。跨区引用或边界不明确时使用完整文档语法。
- `rust-index`：只采用 Rust 索引，块解析使用共享语法。混合原生 HTML、上下文相关语法、超出容量或无法安全投影的输入走此路径。
- `presentation`、`shared-edit`、`cached`：分别报告展示性变更、共享增量编辑和缓存复用。编辑耗时不能当作冷编译速度。
- `js`：没有采用 Rust 解析结果，例如显式 JavaScript、故障回退或提前返回的诊断。`precompiled` 是受信产物恢复，不计作新的 Rust 编译。

## Rust/Wasm 设计

```mermaid
flowchart LR
  Source[原始 UTF-16] --> Rust[Rust 块解析与行内扫描]
  Rust --> Arena[连续记录区]
  Arena --> Adapter[TypeScript 校验与投影]
  Adapter --> Green[GreenBlock 序列]
  Green --> Pipeline[语义图或静态发布]
  Rust -->|超出覆盖范围| Shared[共享兼容解析器]
  Adapter -->|上下文不满足| Shared
  Shared --> Pipeline
  Pipeline --> IR[LocalCompileResult]
```

### 数据契约和所有权

- JavaScript 按原始 UTF-16 码元写入一次，保留 CR、LF、CRLF、代理对和孤立代理。所有范围为左闭右开；块宽包含行尾，节点范围排除末尾行结束符。
- Rust 用连续的定宽整数记录表达块及其内容区间，字符串保留在输入中。JavaScript 一次读取记录区并构造块内相对范围；跨语言调用次数与节点数量无关。
- 每个会话独占 Wasm 实例。写入前检查文档长度，Rust 同时限制输入和记录数量。调用可能扩展线性内存，调用后重新取得视图。已发布的快照只持有 JavaScript 数据，之后的编译、清空和实例释放都不影响它。
- 适配器检查版本、记录大小、覆盖、范围与保留字段。遇到未知语法时丢弃候选树，用原始源码重新解析。
- 规范节点 ID 采用两阶段分配：先预留组件、插值等词法节点，再按后序分配 Markdown 节点。诊断、绑定、表格投影和导航使用同一组 ID。

### 边界判定

段落可吸收后续普通行。缩进、Setext 标题、列表、表格、引用、未闭合围栏、跨块引用定义以及需要嵌套状态的标签，只在 Rust 能确定边界时走 Rust 路径。围栏内的标签和插值按字面量处理。注册表定义组件名、形态和属性规则，Rust 内核不复制默认组件清单。

## 文档如何抵达消费端

公开契约仍是 `LocalCompileResult`，包含文档和诊断。Rust ABI 描述内部记录，不是公开 IR 的新版本。运行时继续处理绑定、表达式、事件、状态约束和组件生命周期；后端选择不会给作者增加脚本、网络或组件权限。

1. **React、DOM 与 SSR。** 默认、显式 JavaScript 和 V3 都验证静态 HTML、禁用 JavaScript 时的可读内容、水合和后续交互。浏览器预览还覆盖真实 Worker、主线程、脚本加载失败和禁用 Wasm。
2. **受信构建产物。** [预编译读写](../../src/precompiled.ts)核对格式、引擎、语法、源码、选项、组件配置、结果完整性和已安装契约，拒绝损坏、超限或不匹配的文件。Demo 使用构建清单指定的 `.rmdc`，未命中时编译源码。校验和不验证作者身份；任意上传的 IR 不是可信构建。
3. **离线 HTML 与 PDF。** [HTML 导出器](../../src/shareable.ts)在兼容的交互包中保留源码和用无损编码保存的完整结果，把对应 SHA-256 固定在受信脚本中，而不是从 JSON 载荷读取。[离线挂载](../../src/standalone/prepare.ts)校验失败时先重新编译源码，再处理状态；仅修改 JSON 和自带摘要无法伪造命中。整个 HTML 文件连同可执行脚本都可被替换时，这不构成签名保护。静态 HTML 无需可执行脚本；PDF 使用静态渲染，不依赖客户端再编译。
4. **第三方组件。** 注册表传递契约；Worker 内不运行任意组件 UI。测试覆盖评分控件、嵌套正文、约束变化、注册表切换、Tetris 与 2048 状态、交互及离线资源。组件实现和权限仍由宿主提供。

## 验收记录（2026-12-13）

记录于 Windows x64、Node 22.19.0，使用本地源码与独立安装的 npm 包：Engine `21b9169`、Editor `4e6613f`、Demo `029b0e4`。

| 范围 | 本次结果 |
| --- | --- |
| 引擎、编辑器、Demo | 2,992 项（195 个文件）、103 项（15 个文件）、233 项（32 个文件）通过；各自的本地工作目录已重建。 |
| npm 边界 | 实际 tarball 安装在独立目录。检查 ESM、NodeNext 声明、无 WebAssembly、轻入口依赖图、纯 JavaScript Worker 以及 Editor 私有 Worker。 |
| 解析和语义 | 5,900 项 V3 差分；5,592 次同步公开调用与显式 JavaScript 一致（2,652 次块记录、2,705 次索引、235 次 JavaScript）。两组有交集，不能相加当覆盖率。 |
| Wasm | 5,742 次记录检查；连续三个 1,000 次编辑区间末尾的线性内存均为 1,179,648 字节，这不是整个进程的内存。 |
| Demo | 26 个双语 Worker 示例比对完整 IR、诊断与作者分析：18 个块记录路由、8 个索引路由。24 个产物可恢复，2 个产生预期诊断。开发模式与生产模式分别验证。 |
| 浏览器 | Chromium、Firefox、Playwright WebKit 都通过默认、JavaScript 与外置入口检查、CSP、ABI、Wasm 异常、错误 MIME、资源损坏、编辑竞态、SSR 水合与 CLI 交互 HTML 的恢复和篡改回退。Windows 上的 WebKit 不等同于原生 Safari。 |
| 导出 | CLI 离线与静态 HTML、A4、Letter、分页、边距和损坏图片；Demo 另验当前状态、宏、图片、插件与无网络导出。未做云端部署或真机移动浏览器测试。 |

## 测量

下表使用新构建的包在同一台机器上测得，按样本 P50 / P95 报告，单位 ms。分位数分别取整，不能相加。

### 同步公共入口

独立消费者从根入口执行 `compileLocal(source)`。JavaScript 组在导入前移除 WebAssembly，默认组使用内嵌前端。每份输入每组 21 个新进程，共 252 个；不计进程创建和读文件。总耗时从导入开始；首次调用区间从导入完成到首次返回，包含初始化和发布。逐份比较完整结果、诊断、`undefined` 和负零；摘要与路由在计时外核对。两组都加载 SDK，JavaScript 组不是单独裁剪的包。

| 样本（UTF-16 码元） | 默认实际路由 | JavaScript 首次调用 | 默认首次调用 | JavaScript 含导入 | 默认含导入 |
| --- | --- | ---: | ---: | ---: | ---: |
| 长篇 Markdown（175,118） | `rust-blocks` | 381.24 / 405.27 | 88.05 / 96.18 | 517.23 / 547.42 | 225.39 / 239.98 |
| 全组件（51,304） | `rust-blocks` | 282.04 / 293.68 | 108.81 / 117.03 | 417.78 / 436.76 | 244.41 / 257.42 |
| 跨段引用（45,222） | `rust-blocks` | 97.28 / 106.14 | 86.19 / 95.73 | 232.15 / 248.15 | 221.59 / 231.18 |
| Demo 文本（26,109） | `rust-blocks` | 79.62 / 87.67 | 72.15 / 79.55 | 210.38 / 225.29 | 205.48 / 215.73 |
| 表格（28,910） | `rust-blocks` | 89.90 / 94.76 | 71.05 / 77.83 | 221.24 / 233.56 | 201.48 / 216.94 |
| HTML 兼容（909） | `rust-index` | 83.46 / 88.69 | 88.80 / 97.10 | 214.05 / 224.23 | 214.00 / 235.53 |

长篇 Markdown 首次调用中位数快 4.33 倍（含导入 2.29 倍）；全组件快 2.59 倍（含导入 1.71 倍）。全组件默认组导入中位数为 135.45 ms，高于调用本身。

**兼容路径反例。** 909 码元的原生 HTML 与 ReactiveMD 混合文档无法使用 Rust 块记录。每组 61 个新进程中，JavaScript 首次调用 77.92 / 83.10，默认 83.67 / 87.69；含导入 198.57 / 205.86 → 203.18 / 210.58。短文只借用索引，收益不足以抵消初始化开销。需要稳定短 HTML 冷启动的宿主可显式选择 JavaScript；没有针对该样本的字符串特判。

### 增量会话

同一进程内每轮新建会话，预热两轮后每组交替 21 轮。两组均加载 `rating` 和 `note`，开启严格模式、Markdown 换行和 CSS，禁用作者脚本和扩展 HTML。`compileShared` 模拟 Worker 内部发布，不计跨线程、React 与绘制；参考值为每个修订重新清空的 JavaScript 会话。每轮分别有 18、19、18 次内容变更编辑，同源命中单列。

| 操作（JavaScript → 默认） | 全组件 | 跨段引用 | Demo 文本 |
| --- | ---: | ---: | ---: |
| 打开 | 70.56 / 103.46 → 16.51 / 32.75 | 20.46 / 25.15 → 19.50 / 22.71 | 13.24 / 16.03 → 12.28 / 14.76 |
| 首次修改 | 34.73 / 49.87 → 1.00 / 2.42 | 11.42 / 13.88 → 0.79 / 1.22 | 9.16 / 11.57 → 0.59 / 1.10 |
| 打开加首改 | 111.09 / 143.22 → 17.79 / 34.91 | 31.60 / 37.95 → 20.37 / 23.93 | 22.32 / 30.19 → 13.08 / 15.37 |
| 正文 | 30.51 / 48.88 → 0.76 / 1.85 | 11.54 / 15.78 → 0.53 / 0.91 | 8.40 / 12.54 → 0.37 / 0.78 |
| 属性 | 42.20 / 80.44 → 0.59 / 1.88 | 11.36 / 15.35 → 0.55 / 0.92 | 8.27 / 10.92 → 0.38 / 0.94 |
| 语义 | 38.25 / 54.85 → 10.06 / 17.11 | 11.56 / 13.28 → 9.32 / 12.04 | 8.26 / 11.31 → 8.85 / 12.96 |
| 引入错误 | 33.96 / 49.49 → 7.76 / 12.12 | 8.65 / 11.33 → 6.81 / 8.51 | 4.03 / 6.28 → 4.03 / 6.46 |
| 修复 | 34.85 / 50.65 → 7.41 / 14.53 | 11.74 / 14.22 → 8.30 / 10.28 | 8.15 / 10.31 → 7.05 / 9.69 |
| 结构及引用 | 48.38 / 85.70 → 6.43 / 10.93 | 83.09 / 132.86 → 13.05 / 88.16 | 8.32 / 11.41 → 8.24 / 11.77 |
| 同源缓存 | 0.1103 / 0.1821 → 0.1062 / 0.2174 | 0.0986 / 0.1089 → 0.0997 / 0.1383 | 0.0800 / 0.1285 → 0.0857 / 0.1193 |

跨段引用的结构编辑保持长尾：默认中位数 13.05 ms，P95 88.16 ms，路由为 `shared-edit`。21 轮中 Demo 文本语义编辑的 P95 比 JavaScript 高 14.6%；相同配置另做 101 轮，语义编辑为 8.03 / 10.35 → 8.01 / 10.25，结构编辑为 8.16 / 11.04 → 7.36 / 9.94，差异未复现。同源缓存在全组件与跨段引用上的 P95 增加不足 0.04 ms。

### Demo 与浏览器宿主

本机 Vite preview、Chromium、`sci-fi-theme` 示例；每个后端的源码草稿与预编译原文各 21 次，合计 84 个新页面。

| 场景 | JavaScript | 默认 |
| --- | ---: | ---: |
| 源码草稿：Worker 编译 | 56.0 / 66.0 | 22.0 / 26.0 |
| 源码草稿：导航到文档 DOM | 368.8 / 399.2 | 330.7 / 370.4 |
| 源码草稿：导航到下一帧 | 379.6 / 449.3 | 341.8 / 379.0 |
| 预编译原文：读取产物 | 5.0 / 8.0 | 6.0 / 8.0 |
| 预编译原文：导航到文档 DOM | 328.6 / 363.7 | 327.6 / 357.7 |
| 命中后首次修改到 DOM | 42.3 / 52.1 | 44.0 / 53.7 |
| 后续输入到 DOM | 15.9 / 23.3 | 13.1 / 17.9 |
| 后续输入到下一帧 | 18.6 / 25.6 | 18.2 / 21.1 |

编译变快不会让页面导航按同样比例缩短：首次修改仍需建立编辑会话，`requestAnimationFrame` 只是下一帧的近似。预编译命中与草稿未命中使用不同文本，两者的耗时不作速度倍数比较。

独立消费者对同一文件分别使用内嵌与外置 Wasm 打包，每种方式在回环地址上打开 21 个新 Chromium 页面。内嵌 Worker 的 gzip 大小为 433,890 字节；外置 Worker 为 403,529 字节，另需 21,755 字节的压缩 Wasm。外置路径还包含完整性检查和启动排队。各时间区间有重叠，不能相加。

| 指标 | 内嵌 | 外置 |
| --- | ---: | ---: |
| Worker 脚本请求（含排队） | 41.68 / 45.76 | 42.05 / 45.78 |
| 独立 Wasm 资源 | 无独立请求 | 1.40 / 1.90 |
| Wasm 模块准备 | 0.50 / 0.80 | 0.70 / 1.00 |
| 实例化 | 0.00 / 0.30 | 0.10 / 0.30 |
| 发出请求至 Worker 收到 | 51.90 / 56.10 | 76.90 / 82.90 |
| Worker 编译 | 14.00 / 15.00 | 14.00 / 15.00 |
| 消息返回 | 0.40 / 0.50 | 0.40 / 0.50 |
| 收到结果至 DOM | 16.20 / 17.10 | 16.10 / 16.80 |
| 创建 Worker 至 DOM | 102.10 / 106.50 | 126.00 / 131.70 |
| 导航到 DOM | 358.10 / 365.80 | 380.40 / 396.60 |
| 导航到下一帧 | 359.50 / 367.80 | 381.80 / 398.10 |
| 导航到首次交互 | 375.00 / 383.80 | 397.50 / 413.90 |

## 复测方法

在引擎仓库安装 Node 依赖、Rust 的 `wasm32-unknown-unknown` 目标和 Playwright 浏览器。浏览器、PDF 与差分脚本单独运行，并不都在 `check` 中。将 `npm run check` 输出的 `Consumer directory:` 填入 `RMD_V3_CONSUMER`。

```powershell
npm ci
npm run check
$env:RMD_V3_CONSUMER = '<Consumer directory>'
npm run test:compiler-v3 -- examples/local/html-compat.reactive.md
npm run test:pdf
npm run test:streaming:browser
npm run test:static-embed:browser
npm run test:capabilities:browser
foreach ($browser in 'chromium','firefox','webkit') {
  $env:PLAYWRIGHT_ENGINE = $browser
  npm run test:compiler-v3:browser
  npm run test:v2-hydration:browser
  npm run test:offline-ir
}
$env:PLAYWRIGHT_ENGINE = 'chromium'
$env:RMD_V3_RAW = '1'
$env:RMD_V3_BROWSER_ROUNDS = '21'
npm run test:compiler-v3:browser
node scripts/benchmark-dispatch.mjs 21 examples/local/html-compat.reactive.md
```

`benchmark-dispatch.mjs` 也接受多份自选文档。编辑回放要求标题、控件标签、公式与引用位置匹配；持有下表夹具时，按实际路径执行 `node scripts/benchmark-compiler-v3-edits.mjs 21 macro.md mixed.md demo.md`。本地长文与原始输出不在仓库中。

| 输入 | 源文件 SHA-256 | 结果规范化 SHA-256 前 16 位 |
| --- | --- | --- |
| `long-doc.repaired.md` | `f09ace421484d1e1d6df5582e07693348225612c5bb97217b011c6a4184e75f6` | `e9c0590a513bc4cd` |
| `macro.md` | `743c26824865a70867febb089d6c0c0ef0616dce1f0e2b86fa84a4b71c6c4592` | `4cc9321bfc850cf7` |
| `mixed.md` | `7072d91f151d98a90f12ab24af3f7bdcecaddb69b9601c8e069b8a798656b9bd` | `e5875c05ae88fc87` |
| `demo.md` | `a2a4b9ca9ca35ff85aa2c264bccf2972a174c41b6d29211ac719a48e9f65a80d` | `9d1e577f6d0f093f` |
| `table.md` | `075b16ef486db9708a39e1efbaf42c7471f0d7780b8d5adc91fc05b7e43f9924` | `fc141267167450c4` |
| `html-compat.reactive.md` | `3b202dbfbeb4018ca5fe620357a43c633e0d37817ea5f5bfb7f56069ea0df61d` | `a8a15fca77e6df40` |

引擎包 SHA-256：`e051f43cc5173ca1f3b1caf1116d08b7fc4ba98bbb30b7bbe15f92ebf3cb9481`。编辑器包 SHA-256：`5262a856ba0bb12a2abec6d120ffb3f57ebd9d3fa13cd7c0d1b0228d8a6786f7`。摘要对应上述提交的打包快照。
