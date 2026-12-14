# P4 编译器专项：从输入修订到帧呈现

[English](README.md)

本轮保留现有默认路径。新增 Rust 二进制只用于试验，不进入 npm 包。详见[复核摘要](evidence-2026-12-14.json)。

## 如何复跑

在引擎仓库的独立工作树中安装锁定依赖。需要 Node 22.12+、Rust、`wasm32-unknown-unknown` 和 Playwright 的三种浏览器。诊断构建里的 Worker 会额外返回 `__rmdP4Trace`；只把这个包放进测量用的独立 Demo，完成采集后恢复正常构建。

```sh
npm ci --strict-peer-deps
node scripts/p4/build-diagnostics.mjs
node scripts/p4/verify-revisions.mjs
npm pack --ignore-scripts --pack-destination artifacts/p4-rust
npm run build:lib
node scripts/p4/verify-revisions.mjs --production
RMD_VERIFY_DISPATCH=1 npm run test:compiler-v3
npm run test:compiler-v3:browser
node scripts/benchmark-compiler-v3-edits.mjs 21 --references
```

PowerShell 中先执行 `$env:RMD_VERIFY_DISPATCH='1'`，再运行 `npm run test:compiler-v3`。浏览器验证默认使用 Chromium，分别设置 `PLAYWRIGHT_ENGINE=firefox` 和 `PLAYWRIGHT_ENGINE=webkit` 后重跑浏览器命令。导出引用计时的全部样本时，在 PowerShell 设置 `$env:RMD_V3_RAW='1'`，把最后一条命令的标准输出重定向到 `artifacts/p4-rust/references.json`。在 Demo 完成发布包与诊断包的稳态、连续测量后，将含有四份 `p4-{baseline,probe}-{steady,continuous}.json` 的目录传给 `node scripts/p4/summarize-revisions.mjs <目录>`。脚本按文档、请求、修订和 trace ID 核对时钟与路由，生成 `r0.json`。两次测量的发布版本、源码摘要和设备必须一致。同目录有 `official-package-lock.json` 时，额外校验官方包的完整性记录、版本和 Editor 包摘要。

下列命令编译单独的实验二进制。Vite 仅对实验入口插入可切换的分派，生产构建不导入实验代码。每个版本重新读取同一份源码；语法不在子集内、预算超过上限或 ABI 不匹配时，原始 JS 实现接管。

```sh
node scripts/p4/build-experiments.mjs
node scripts/p4/verify-experiments.mjs
node scripts/p4/verify-sessions.mjs
node --expose-gc scripts/p4/benchmark-shift.mjs --retention
node scripts/p4/benchmark-experiments.mjs 21
node scripts/p4/benchmark-shift.mjs
node scripts/p4/benchmark-batch.mjs
```

最后三项在同机独占时段依次运行。原始样本写到 `artifacts/p4-rust/`，包括 `comparison.json`、`shift.json`、`batch.json`。总耗时与阶段探针分轮采集；各轮交替顺序，先预热，再取三组各 21 对样本，合并原始样本用最近秩计算 P95。所有时间单位均为毫秒。

每轮在新进程中执行上述三项，再把这三个 JSON 复制到 `artifacts/p4-rust/trial-1`，后两轮依次使用 `trial-2` 和 `trial-3`。另从 Demo 仓库的 `scripts/preview-fixtures.mjs` 调用 `fixture(original, 'complex')`，其中 `original` 为 `content/examples/capabilities/sci-fi-theme/en.reactive.md` 转为 LF 的文本，结果保存至 `artifacts/p4-rust/complex.md`。用下列命令验证同一正文的候选触达率并汇总。

```sh
node scripts/p4/benchmark-demo-source.mjs
node scripts/p4/summarize-experiments.mjs artifacts/p4-rust/trial-1 artifacts/p4-rust/trial-2 artifacts/p4-rust/trial-3
```

## R0 · 首轮证据

2026-12-14，Windows 11 10.0.26200，Core Ultra 5 125H，Node 22.19.0，rustc 1.100.1，Edge 135.0.3179.66，1440 × 920。发布包为 reactive-md 0.11.0（SHA-256 前缀 338716b2661ade9f）和 reactive-md-editor 0.4.0（6a25ef77fb6f6a93）。Demo 基于 `1e353e9`，诊断包 SHA-256 前缀为 `966f1ebd07805501`。诊断轮与计分轮分开，不能把诊断轮耗时当作达标结果。

| 场景 | 发布包呈现 P50 / P95 | 诊断轮实际路径 |
|---|---:|---|
| 普通文档 | 46.28 / 70.70 | 40 次 presentation |
| 51,045 码元长文 | 75.86 / 94.90 | 40 次 presentation |
| 修改语义 | 73.77 / 89.34 | 40 次 shared-edit |
| 跨段结构 | 108.16 / 132.58 | 40 次 shared-edit |
| 800 行表格 | 54.86 / 74.52 | 40 次 shared-edit |
| 连续普通输入 | 42.44 / 53.48（38 帧） | 39 次 presentation，发包前合并 1 次，DOM 前合并 1 次 |
| 连续长文输入 | 94.34 / 113.31（40 帧） | 40 次 presentation |

诊断轮 280 键、279 个预览 Worker 请求中，传入 Wasm 的新增 UTF-16 码元均为 0。共有 159 次展示更新、120 次共享增量。实际 Node Worker 用另一组 90 个修订覆盖其他路径：rust-blocks 9，rust-index 24，shared-edit 20，presentation 4，cached 5，precompiled 1，js 27。正常和诊断构建的路由、源码摘要和结果一致。浏览器与 Node 的样本分开计数。

**长文慢帧。** `example:sci-fi-theme:en`，preview，第 40 版，trace ID `3b92ee7e-719b-4828-bc96-04dfc539cde7`。逐键关联得到 126.11：发包前 9.10，进 Worker 0.30，Worker 内 7.80（含编译 1.40、作者分析约 5），发回主线程 21.40，接收至正确 DOM 30.10，DOM 至 Paint 35.59，Paint 至呈现 21.83。补丁约 20,174 B，分析数据约 211,651 B，均为 JSON 编码大小。重用 326 块，仅扫描 53 码元。Wasm 线性内存为 1,572,864 B；同场次首尾 CDP 采样的 Worker JS 堆为 11,855,820 / 19,662,016 B，页面堆为 50,822,704 / 100,680,940 B，未主动 GC。应优先降低回包和提交成本。

**引用失效。** 无探针独占对照 JS → V3：URL 变更 1.60/4.47 → 0.17/0.25；定义失效 23.29/35.63 → 3.27/6.56；首个同名定义失效 27.69/42.47 → 3.76/7.80；修复略慢，1.91/3.28 → 2.50/3.57。脚本额外采集的一次失效样本扫描 15,225 码元，复用 104 块、52 个语义任务，重算 0；解析 2.26、语义 0.68、发布 1.04。传输计数累计 15,218 码元，相邻修订增量为 0。另一次含冷 Worker 和详细探针的 `references/true` 第 3 版往返 57.87、编译 39.90、解析 33.16，口径不同。

R1 首批目标选取数值算术、词法和调用点。R2 选择混合行内文本：6,401 码元首编中，行内扫描自耗时 3.19，解析总计 4.87。探针会放大高频短调用的开销，这些数字仅用于选题。

## R1、R2 · 词法、调用和投影

控制变量：按 `b43b778` 的同一套函数失效规则和插件声明，R1 只替换可接受的数值词法与调用参数槽扫描，R2 只替换可接受的行内和标签扫描。Rust 的四字记录用原始 UTF-16 半开区间。静态标识符先作为候选，名称解析、类型、预算、诊断和运行时仍由共享层执行。Rust 算术后序记录另作优先级对照；实验不会用未经校验的 AST 绕开共享解析器。

对照覆盖单参数捕获、双参数折扣、嵌套调用、缺参、多参、错误类型、未定义变量、逐键退格和撤销、CRLF、中文与 emoji，以及 `discount-selector` 的嵌套标签。冷 V3 和常驻 V3 均对照新建的显式 JS 会话，比较完整结果、诊断范围、作者分析和运行时数值；另用独立的 170 → 160 期望值。控制、候选和 ABI 故障各执行一轮。文档函数要求严格、终态、默认嵌入环境；宽松模式拒绝的修订单列。总计 3,888 次差分为零，其中预期策略拒绝 1,572 次，另 2,316 次覆盖正常输入和临时错误。候选实际命中 R1 3,806 次、R2 923 次。

- 516 个表达式按分词、后序和依赖顺序对照，其中 512 个由固定种子生成。调用槽复用 P4.1 的 `tests/fixtures/p4-document-expressions.json`。
- R2 单类样本按 GFM 开/关各跑一次。命中/尝试：转义 10/16，代码 6/8，插值 8/12，链接 4/12，公式 6/16，上下文 4/16，组合 76/1,200。每个命中投影都与 JS 全等。1,166 次行内回退中，上下文 1,032、非整行或换行 130、不完整 4。标签单例命中 15/28；配对按宿主提供的容器清单检查，完整、未闭合、交错、修复依次为通过、回退、回退、通过。
- 每个实验独立启动三个进程，各自运行三组 21 对。下表是每种策略 189 个原始样本的合并 P95。命中次数为探针轮扫描调用次数，非文档数。

| 任务与语料 | 阶段首编 JS → Rust | 阶段编辑 | 整篇首编 | 整篇编辑 | 首编加编辑 |
|---|---:|---:|---:|---:|---:|
| R1，3,897 码元、80 个追加调用 | 0.2019 → 0.4229 | 0.0103 → 0.0227 | 3.7834 → 3.7246 | 2.4945 → 2.4807 | 5.3016 → 5.0870 |
| R2，8,073 码元、96 段混合行内 | 0.4457 → 0.1996 | 0.0224 → 0.0226 | 4.6971 → 5.1682 | 3.5699 → 3.2705 | 6.9417 → 6.9948 |

R1 首编/编辑分别命中 30,996/399 次。分词与参数槽分别过边界，扫描成本上升，保留 JS。R2 首编/编辑命中 18,144/189 次，189 个子区间回到 JS。首编扫描减少 55.2%，但首编加编辑的三次进程 P95 为 6.631/10.093、7.196/6.037、6.111/5.818（对照/候选），整篇收益不稳定。这一组的会话初始化 P95 为 0.1753/0.2032（对照/候选，候选包含单独创建 Wasm 实例）。保留 JS，后续应只在真实文档有明确命中机会时评估批量扫描。

**长文复核。** 使用与 Demo 的 51,045 码元压力文档相同的 UTF-8 摘要 `cc2fa5224cd4265b…`，注册本地主题与字体。显式 JS、默认 V3、候选及 ABI 不兼容都对照公开结果和作者分析。两条候选分别按对照、候选、ABI 不兼容回放首编、首段插入 a、撤销，共 18 次一致。首编时编译阶段 R1 命中 0，R2 命中 3（1 行内、2 标签，另有 8 个上下文回退）。编辑与撤销均走 presentation，编译阶段两个候选都没有命中。单独调用作者分析时，每个修订仍需 180 次分词，121 次可被 R1 处理、59 次回退。这项检查说明了重复工作的位置，不代表浏览器实际帧耗时。

## R3～R6 · 实验边界和结论

**R3 保留共享图。** 真实语义修订的典型工作是重算 1、复用 984；结构修订重算 0、复用 984。两类 `factSync` 自耗时 P95 均为 0.2，两类轨迹都未触发单独的 `invalidate` 探针，不能把缺样本记作零耗时。若依赖传播在实际任务中成为持续瓶颈，再用长链、扇出、环路、删除恢复和万次会话验证紧凑双向索引。

**R4 保留当前路径。** 源拼接 P95 至多 0.1，编辑向 Wasm 传入 0 码元；分段缓冲区缺少收益信号。跨块编辑每次可触发 2,583 个递归范围探针，累计自耗时 P95 达 4.1，故另测不含递归探针的范围移动。只选择已证明整段未改、无需改 ID 的后缀；以共享检查点、延迟偏移到发布时物化、Rust 常驻坐标三种策略比较。每一版都需交付可复制的普通 JS 节点。

| 语料 | 范围数 | 首次上传坐标 | 平移 P95（现有/延迟/紧凑） | 含完整 structuredClone |
|---|---:|---:|---:|---:|
| shift 类短文 | 199 | 1,592 B | 0.0879 / 0.0348 / 0.0427 | 0.5320 / 0.5338 / 0.5378 |
| long 类 50,000 码元 | 1,221 | 9,768 B | 0.4248 / 0.1616 / 0.2205 | 3.5669 / 2.9786 / 3.0580 |

Rust 平移快于现有通用处理，慢于同等条件的专用 JS。含复制的长文 P95 改善约 14.3%，短文无收益。两种语料 × 三个策略各做 10,000 次重映射，逐次核对末节点，每 1,000 次核对全部后缀并强制 GC；第 5,000 至 10,000 次的 JS 堆增量为 320 至 4,704 B。常驻线性内存 1,179,648 B，采样期最高 GC 后 JS 堆 18,710,984 B。这是范围子任务，不替代引擎全量编辑耐久性验收。

**R5 保留 JS。** 批量候选仅覆盖纯数值折扣 `price * (1 - rate / 100)`。一列价格配固定折扣，或两列逐行计算。输入复制、Wasm 计算、输出回到 JS 数组一起计时。56 个结果与错误顺序对照含负零、非有限值、溢出、上限和超限。数组 10 个规模、表格 6 个规模均无连续三个以上规模稳定领先同等专用 JS 至少 30% 的阈值。10,000 项数组 P95（通用解释器/专用 JS/Rust）2.8503/0.0468/0.0738，1,000 行表格 0.27997/0.00437/0.00773。主要收益来自专用公式；标量交互、动态宿主回调和通用预算处理保留现状。

**R6 暂不立项。** 本轮实际宿主均可直接消费 TS SDK，尚无要求摆脱 JS 运行环境的 CLI、语言服务或批处理目标。原生实现还需对齐语义、插件清单、诊断范围、动态状态和导出。若出现独立宿主需求，再用同一语料比较冷启动、吞吐量、峰值内存与诊断。当前没有原生 CLI 数据。

## 体积和兼容性

独立实验二进制大小（原始 / gzip）：R1、R2 共 28,956 / 11,270 B，R4 为 15,644 / 6,288 B，R5 为 17,244 / 7,122 B。未压缩、未混淆的 JS 适配器源码按 UTF-8、LF 计 7,594 B，gzip 2,519 B。测试样本中 R1、R2 和 R5 的线性内存分别为 1,179,648 和 1,310,720 B。以上均为独立实验产物，不是正式包的增量。

恢复常规构建后，5,742 次 Wasm 记录检查、5,896 次 V3 差分和 5,586 次默认同步入口对照均通过。默认入口的路径为 rust-blocks 2,647 次、rust-index 2,704 次、JS 235 次。这些检查对应正式构建，未将实验内核加入默认编译器。

Playwright Chromium、Firefox 和 WebKit 各通过 14 个 Worker 场景，包含默认选择、禁用 Wasm、ABI 错误、陷阱、外部资源、格式错误、缺失、损坏和竞态。WebKit 不等同于原生 Safari。另用 `npm pack --ignore-scripts --dry-run --json` 检查了 1,006 个文件的打包清单，没有实验目录。这里不判定发布、部署或真机验收。

复核摘要的 `files` 与 `diagnostics.inputHashes` 给出 22 份输入的 SHA-256。保留原始 JSON 后，可以在相同路径执行两条汇总命令，核对 `artifacts/p4-rust/evidence.json` 与仓库摘要的 UTF-8、LF 字节。
