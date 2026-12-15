# 编译器调度与全链路验收

**中文** · [English](compiler-v3-architecture-en.md)

2026-12-13 · Windows x64 · Node 22.19.0 · 本地源码与独立安装的 npm 包。引擎 `21b9169`、Editor `4e6613f`、Demo `029b0e4`。没有发布 npm 包或更新线上 Demo。文中“默认”指这些构建，不指同版本号的线上包。

**从 SDK 到四类消费端已跑通。** 默认在可用时使用 Rust/Wasm 前端，保留同步 JavaScript 路径。两条路径产生相同的公开文档和诊断，后续共享 TypeScript 响应式运行时。这个结论不表示全部语法都在 Rust 内执行，也不表示每个场景都更快。

## 如何选择后端

```ts
import { compileLocal, createLocalCompileSession } from 'reactive-md';

const auto = compileLocal(source); // 同步，不引入 Promise
const js = compileLocal(source, undefined, { backend: 'v2' });
const result = compileLocal(source, options, {
  backend: 'auto',
  onBackend: ({ backend, route, fallbackReason }) =>
    console.log(backend, route, fallbackReason),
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

P2.0 将[共享编译核心](../../src/compiler/README.md)从原 V2 目录提取出来。[JavaScript 前端](../../src/compiler/frontends/javascript/compiler.ts)和 [Wasm 前端](../../src/compiler/frontends/wasm/index.ts)分别提供文档解析器。Wasm 还可以先投影语法记录；遇到不支持的结构时，同一会话转交共享语法。两条路径复用增量编辑、语义和快照发布。

`backend` 是宿主策略，不写入语法、IR、组件指纹或作者配置。省略、`auto` 和 `v3` 都允许失败后改用 JS；`v2` 从一开始就走 JS。需要包里也没有 Wasm 时，使用 `reactive-md/compiler/v2` 的 `createCompilerV2CompileSession` 或 `startCompilerV2Worker`。仅给默认入口传 `v2` 可以避免实例化，但不等于从包里移除了字节。

| 入口 | 正常路径 | 兼容/限制 |
| --- | --- | --- |
| 根 SDK、Node、CLI | [一次性编译](../../src/local/compilation/compiler.ts)保留同步调用、诊断和可独立修改的返回值。同源默认调用可复用快照 | 新进程冷测不使用同源缓存。CLI 先编译，再向 HTML/PDF 提供同一文档 |
| `compiler/session`、React、SSR | [会话调度](../../src/local/compilation/dispatch.ts)在每份文档上选择实现，`LocalReactiveDocument` 支持 `compilerBackend="v2"` | 服务端无 Worker 也能同步出内容。只接收现成文档的视图无须再选后端 |
| `compiler`、`compiler/standard` | [单遍入口](../../src/compiler/single-pass.ts)只用 Rust 词法索引，第二参数可传选择策略 | 不引入检查点、传输、React 或样式依赖；`scan` 是 JS 语法扫描，不单独生成最终文档 |
| Worker、无 Worker | 默认 `startLocalCompileWorker`、线程池和主线程使用同一调度。Worker 自身负责选择，主线程的策略不能替换用户提供的 Worker 脚本 | 显式 JS Worker 与外置 Wasm 入口分别打包；Worker 脚本失败与 Wasm 失败分开处理。没有 Worker 不代表没有 Wasm |
| Editor、Demo | 预览和私有分析 Worker 使用同一版引擎；默认选择 V3 | Editor 可设 `analysisBackend="v2"`；Demo 支持 `?compiler=v2` 和开发者面板切换，保留草稿和兼容状态 |

[内嵌模块](../../src/local/compilation/backend.ts)按需编译，ABI 8，模块可复用，线性内存和编辑基线不跨文档共享。默认不从网络取 Wasm。外置入口独立校验资产摘要。载入、实例化和会话异常分别报告 `wasm-load`、`wasm-init`、`wasm-session`。会话失败时[销毁出错实例](../../src/compiler/dispatch/wasm-session.ts)，在 JS 中重放本次完整源码；文档本身产生的语法诊断不是后端异常。

### 区分调度与实际工作

`backend` 只是选择结果；查看 `route` 才知道这次修订执行了什么。一次性入口可用 `onBackend`，会话可读 `stats`，Worker 响应在 `metrics` 中报告。不要把 `backend: 'v3'` 的次数算成 Rust 块记录命中次数。

- `rust-blocks`：Rust 输出 UTF-16 块记录，[TypeScript 投影](../../src/compiler/frontends/wasm/index.ts)按注册表构造节点，复用语义、预算、诊断和 IR 发布逻辑。
- `rust-hybrid` 保留 Rust 块记录，只把边界明确的复杂列表、引用、表格、缩进段落或行内语法交给共享解析器。紧凑嵌套列表由 Rust 直接处理。会话的 `stats.wasm.fallbackRegions` 列出本轮局部解析的 UTF-16 半开区间和原因，`fallbackCodeUnits` 是这些区间的总长度。跨区引用或边界不明确时，编译器使用完整文档语法。
- `rust-index`：只采用 Rust 索引，块解析使用共享语法。混合原生 HTML、部分上下文相关语法、超出容量或无法安全投影的输入可能走此路径。
- `presentation`、`shared-edit`、`cached`：分别是展示性变更、共享增量路径和缓存复用。不能把编辑吞吐率当冷编译速度。
- `js`：本轮没有采用 Rust 解析结果，例如显式 JS、故障回退或提前返回的诊断。`precompiled` 是受信产物恢复，不能计作一次新的 Rust 编译。

## 文档如何抵达消费端

公开契约仍是 `LocalCompileResult`，包含文档和诊断。Rust ABI 只描述内部记录，不是公开 IR 的新版本。运行时继续处理绑定、表达式、事件、状态约束和组件生命周期；后端选择不会给作者增加脚本、网络或组件权限。

1. **React / DOM 和 SSR。** 默认、显式 JS 与 V3 分别验证静态 HTML、禁用 JS 时的可读内容、客户端接管和后续交互。浏览器预览另外覆盖真实 Worker、主线程、脚本加载失败和禁 Wasm。
2. **受信构建产物。** [预编译读写](../../src/precompiled.ts)核对格式、引擎、语法、源码、选项、组件配置、结果完整性和已安装契约，拒绝损坏、超限或不匹配的文件。Demo 用构建清单指定的 `.rmdc`；未命中时走源码。校验和不验证作者身份，不能把任意上传的 IR 当成可信构建。
3. **离线 HTML 和 PDF。** [HTML 导出器](../../src/shareable.ts)在兼容的交互包中保留源码和用无损编码保存的完整编译结果，把对应 SHA-256 固定在受信脚本中，而不从 JSON 读取信任依据。[离线挂载](../../src/standalone/prepare.ts)校验失败时重新编译源码，再处理状态；仅改 JSON 和自带摘要不能伪造命中。如果整个 HTML 连同可执行脚本都可被替换，则不构成签名保护。静态 HTML 无需可执行脚本，PDF 使用静态渲染结果，不依赖客户端再编译。
4. **第三方组件。** 通过注册表传递契约，不在 Worker 中执行任意组件 UI。已检验评分控件、嵌套正文、约束变化、注册表切换、Tetris/2048 的状态、交互及离线资源。组件实现和权限仍由宿主提供。

## 验收范围

| 范围 | 本次结果 |
| --- | --- |
| 引擎、编辑器、Demo | 2,992 项（195 个文件）、103 项（15 个文件）、233 项（32 个文件）通过；各自的本地工作目录也已重建 |
| npm 边界 | 实际 tarball 在独立目录安装。检查 ESM、NodeNext 声明、无 WebAssembly、轻入口依赖图、纯 JS Worker，以及 Editor 私有 Worker |
| 解析和语义差分 | 5,900 项 V3 差分。另检验 5,592 次同步公开入口与显式 JS 一致，其中 2,652 次块记录、2,705 次索引、235 次 JS；两组有交集，不能相加当覆盖率 |
| Wasm | 5,742 次记录检查；连续三个 1,000 次编辑区间末尾的线性内存均为 1,179,648 字节。此数不是整个进程的内存 |
| 真实 Demo | 26 个双语示例在生产 Worker 中比对完整 IR、诊断与作者分析：18 个块记录、8 个索引。24 个成功产物可恢复，另 2 个预期产生诊断。开发模式与生产模式分别验证 |
| 浏览器 | Chromium、Firefox、Playwright WebKit 都通过默认/JS/外置入口、CSP、ABI、Wasm 异常、错误 MIME、资源损坏和编辑竞态，及 SSR 接管与 CLI 交互 HTML 的恢复/篡改回退。Windows 上的 WebKit 不等同于原生 Safari |
| 导出 | CLI 离线/静态 HTML，A4、Letter、分页、边距和损坏图片处理；真实 Demo 另验当前状态、宏、图片、插件以及无网络导出。未做云端部署或真机移动浏览器测试 |

## 从干净进程到持续输入

以下均在同一台机器交替运行，按实际样本的 P50 / P95 报告，单位 ms。使用新打出的包，不与历史内部 `compileColdV3` 或原型测量混算。分位数分别取整，不能直接相加。

### 同步公共入口

用独立消费者的根入口执行 `compileLocal(source)`。JS 组在导入前去掉 WebAssembly，默认组使用内嵌前端。每份文档每组 21 个新进程，共 252 个；不计进程创建和读文件。计时从模块导入开始，另记导入结束到首次返回的时间，后者含初始化和发布。逐份检查所有属性、诊断、`undefined` 和负零；摘要与路由核对在计时外完成。两组都加载 SDK，JS 组不是单独裁剪的纯 JS 包。

| 样本（UTF-16 码元） | 默认实际路径 | JS 首次调用 | 默认首次调用 | JS 含导入 | 默认含导入 |
| --- | --- | ---: | ---: | ---: | ---: |
| 长篇 Markdown（175,118） | `rust-blocks` | 381.24 / 405.27 | 88.05 / 96.18 | 517.23 / 547.42 | 225.39 / 239.98 |
| 全组件（51,304） | `rust-blocks` | 282.04 / 293.68 | 108.81 / 117.03 | 417.78 / 436.76 | 244.41 / 257.42 |
| 跨段引用（45,222） | `rust-blocks` | 97.28 / 106.14 | 86.19 / 95.73 | 232.15 / 248.15 | 221.59 / 231.18 |
| Demo 文本（26,109） | `rust-blocks` | 79.62 / 87.67 | 72.15 / 79.55 | 210.38 / 225.29 | 205.48 / 215.73 |
| 表格（28,910） | `rust-blocks` | 89.90 / 94.76 | 71.05 / 77.83 | 221.24 / 233.56 | 201.48 / 216.94 |
| HTML 兼容（909） | `rust-index` | 83.46 / 88.69 | 88.80 / 97.10 | 214.05 / 224.23 | 214.00 / 235.53 |

长篇 Markdown 首次调用中位数快 4.33 倍，计入导入后为 2.29 倍；全组件分别为 2.59 倍和 1.71 倍。全组件默认组的导入中位数为 135.45 ms，已经高于本次调用本身。这里不是“全链路快 10 倍”。

**兼容路径反例。** 909 码元的原生 HTML 与 ReactiveMD 混合文档不能使用 Rust 块记录。另做每组 61 个新进程的独立复核，JS 首次调用 77.92 / 83.10，默认 83.67 / 87.69；含导入 198.57 / 205.86 → 203.18 / 210.58。短文只借用索引，收益不足以抵消初始化开销。需要稳定压低短 HTML 冷启动成本的宿主可以显式选择 JS；没有针对这份样本加字符串特判。

### 增量会话

同一进程、每轮新会话，预热两轮后交替各 21 轮。两组均装载 `rating` 和 `note`，开启严格模式、Markdown 换行和 CSS，禁用作者脚本和扩展 HTML。用 `compileShared` 模拟 Worker 内部发布，不计跨线程、React 与绘制。参考结果来自每个修订重新清空的 JS 会话，核对修订和诊断后再计时。每轮分别有 18、19、18 次不同内容的编辑；同源命中另列。

| 项目（JS → 默认） | 全组件 | 跨段引用 | Demo 文本 |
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

跨段引用的结构修改仍有长尾，默认中位数 13.05 ms，P95 为 88.16 ms。含错误、依赖和引用时不能只看展示路径的成绩。21 轮中，Demo 文本的语义修改 P95 比 JS 高 14.6%，超过原计划的 5% 限制。该组实际为 `shared-edit`。用相同配置另做 101 轮，语义编辑为 8.03 / 10.35 → 8.01 / 10.25，结构编辑为 8.16 / 11.04 → 7.36 / 9.94。没有复现持续变慢，仍保留首轮结果。同源命中在全组件和跨段引用上的 P95 略有增加，绝对差均小于 0.04 ms。

### 生产 Demo 和独立浏览器宿主

本机 Vite preview、Chromium，`sci-fi-theme` 示例，JS 与默认各 21 次，每个后端分别验证源码草稿和预编译原文，合计 84 个新页面。完整数据、输入摘要和运行指令见 Demo 仓库的 `docs/compiler-v3-default.md`。

| 场景 | JS | 默认 |
| --- | ---: | ---: |
| 源码草稿：Worker 编译 | 56.0 / 66.0 | 22.0 / 26.0 |
| 源码草稿：导航至文档 DOM | 368.8 / 399.2 | 330.7 / 370.4 |
| 源码草稿：导航至下一帧 | 379.6 / 449.3 | 341.8 / 379.0 |
| 预编译原文：读取产物 | 5.0 / 8.0 | 6.0 / 8.0 |
| 预编译原文：导航至文档 DOM | 328.6 / 363.7 | 327.6 / 357.7 |
| 命中后首次修改至 DOM | 42.3 / 52.1 | 44.0 / 53.7 |
| 后续输入至 DOM | 15.9 / 23.3 | 13.1 / 17.9 |
| 后续输入至下一帧 | 18.6 / 25.6 | 18.2 / 21.1 |

源码编译缩短不等于页面按同样比例提速。首改还需要建立编辑会话；`requestAnimationFrame` 只是下一帧的近似。预编译命中与草稿未命中使用不同文本，不互相作速度倍数比较。

独立消费者使用同一文件的内嵌和外置 Wasm 两种打包方式。Chromium、本地回环网络、每种 21 个新页面。这里比较资源加载策略，不是 JS 对照。内嵌 Worker 的 gzip 大小为 433,890 字节，外置 Worker 为 403,529 字节，另需 21,755 字节的压缩 Wasm。外置资源的完整性检查和启动排队仍有代价。各行的时间区间有重叠，不能相加。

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
| 导航至 DOM | 358.10 / 365.80 | 380.40 / 396.60 |
| 导航至下一帧 | 359.50 / 367.80 | 381.80 / 398.10 |
| 导航至首次交互 | 375.00 / 383.80 | 397.50 / 413.90 |

## 复测方法

在引擎仓库安装 Node 依赖，准备 Rust 的 `wasm32-unknown-unknown` 目标与 Playwright 浏览器。以下是 PowerShell 示例。将 `npm run check` 输出的 `Consumer directory:` 路径填写到下方变量。浏览器、PDF 和差分脚本单独运行，并不都包含在 `check` 中。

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

`benchmark-dispatch.mjs` 也可接收多份自选文档。编辑回放脚本依赖匹配的标题、控件标签、公式和引用位置，不是任意 Markdown 的生成器。持有下表夹具时可执行 `node scripts/benchmark-compiler-v3-edits.mjs 21 macro.md mixed.md demo.md`，按实际路径调整。未把本地长文或原始输出内容加入仓库。

| 输入 | 源文件 SHA-256 | 结果规范化 SHA-256 前 16 位 |
| --- | --- | --- |
| `long-doc.repaired.md` | `f09ace421484d1e1d6df5582e07693348225612c5bb97217b011c6a4184e75f6` | `e9c0590a513bc4cd` |
| `macro.md` | `743c26824865a70867febb089d6c0c0ef0616dce1f0e2b86fa84a4b71c6c4592` | `4cc9321bfc850cf7` |
| `mixed.md` | `7072d91f151d98a90f12ab24af3f7bdcecaddb69b9601c8e069b8a798656b9bd` | `e5875c05ae88fc87` |
| `demo.md` | `a2a4b9ca9ca35ff85aa2c264bccf2972a174c41b6d29211ac719a48e9f65a80d` | `9d1e577f6d0f093f` |
| `table.md` | `075b16ef486db9708a39e1efbaf42c7471f0d7780b8d5adc91fc05b7e43f9924` | `fc141267167450c4` |
| `html-compat.reactive.md` | `3b202dbfbeb4018ca5fe620357a43c633e0d37817ea5f5bfb7f56069ea0df61d` | `a8a15fca77e6df40` |

引擎包 SHA-256：`e051f43cc5173ca1f3b1caf1116d08b7fc4ba98bbb30b7bbe15f92ebf3cb9481`。编辑器包 SHA-256：`5262a856ba0bb12a2abec6d120ffb3f57ebd9d3fa13cd7c0d1b0228d8a6786f7`。摘要对应上述代码提交的打包快照，不包含此后单独提交的验收说明。
