# Compiler V3 P3.3：长会话验收

在引擎仓库根目录运行。依赖使用项目锁文件，浏览器部分需 Playwright Chromium。默认取本仓打包输出，不直接导入 src。可指定**已经安装目标 tarball 的独立消费者目录**（同现有 V3 浏览器验收的 `RMD_V3_CONSUMER`），此时解析其 `node_modules/reactive-md/package.json` 的公开 import / Wasm 导出；指定后找不到导出会失败，不回退本地包。

```powershell
npm.cmd run build:lib
node scripts/verify-compiler-stability.mjs artifacts/compiler-soak/local

# 已安装的候选包，另一份报告；不必为此重建或改写本仓 dist。
$env:RMD_V3_CONSUMER = 'D:\path\to\isolated-consumer'
node scripts/verify-compiler-stability.mjs artifacts/compiler-soak/packed
```

运行器逐项启动独立进程，写入各项 JSON 和 `summary.json`，记录入口与 Wasm 文件的 SHA-256。浏览器记录 Vite 实际产出的页面和 Worker 代码摘要。入口摘要不是 npm tarball 摘要；发布验收另存 tarball 本身的 SHA-256。只复测部分场景时，输出目录后可加一个或多个任务名，例如 `... artifacts/compiler-soak/recheck distinct browser`。为避免覆盖上一次报告，请使用不同目录。

| 任务 | 内容 | 硬性检查 |
|---|---|---|
| `lifecycle` | 同一持久化目标切换运行时；12 轮含 legacy / named 的 Worker 处理器销毁与重建；1 万次保存且隔次模拟写入失败 | 旧句柄不能写回；新值仍可用；历史保留最近 100 条并包含最新告警 |
| `churn` | 一个独立 V3 会话，每版 3 个新表达式，持续 1 万次；淘汰后重访及 clear | 对新建 V2 会话 10,003 次完整结果比较，语义缓存后半程固定为 16,384；被淘汰项重编译 |
| `distinct` | 一个真实 Node Worker 线程和同一文档，每轮 20 次不同操作，500 轮使用不同序号、标签、表达式、链接 | 打开加 1 万次编辑，完整结果和分析逐版相等；500 次预期语义错误；9,501 次有效运行时状态检查 |
| `repeat` | 同上，但 4 轮序号循环，控制有限词汇的缓存预热 | 上述检查及后半程解析与语义缓存条目不再增长 |
| `browser` | 一个 Chromium 页面、一条专用 V3 Worker、生产 React 根和组件包样例；500 轮，重排 / 删除 / 撤销 / 临时错误 / 修复 | 10,001 次完整结果比较，1,000 次预期错误；逐次检查绑定、组件身份、定时器与订阅；跨文档隔离、返回原文恢复、卸载清零 |

## 差分口径

Node 样本含滑块、状态插件、中文与 emoji、标题、引用链、列表、表格、表达式以及跨块增删。使用真实调度器、`shareResults: true` 和作者分析。逐版以独立新建的显式 JS/V2 会话冷编译同一源码和配置，用 `deepStrictEqual` 比较完整公开结果（含源码、IR、诊断、状态）及作者分析，失败版也比较，不剔除范围或节点 ID。V2 与 V3 仍共享核心，因此这是冷会话与增量链路的差分，不是独立语义规范证明。

浏览器使用 `tests/browser/compiler-v3-fixture.mjs`、默认 Worker 和公开 `applyLocalResultPatch`，逐版递归比较公开结果全部可枚举字段与原始值，确认输入确实变化；不做作者分析。点击真实评分和插件按钮一次，然后通过 Worker 协议编辑文档，成功版本交由 React 同步提交，失败版本继续显示上一份有效预览。两端均不对比对象引用、性能计时、请求号、缓存统计等传输元数据，另行检查实际后端和响应数。

## 内存口径与边界

- 每 500 次编辑取一次样，保留全部点。后半程为第 5,000 至 10,000 次（含端点的 11 个样本）；报告首末差和极差，单位字节。冷启动、首轮预热、测试耗时不是性能指标。
- Node 两个隔离环境分别跨事件循环执行两次显式 GC 后读 `heapUsed`；宿主包含冷会话对照、运行时和测试器。RSS 为进程级，不能把两个数相加。弱引用观测 V3 Wasm 线性内存与销毁后可达性，宿主刻意保留已销毁控制器；弱引用清理并非单次 GC 必然发生，不以单次存活判泄漏。
- 浏览器分别连接页面、Worker 两个 CDP target，分别执行 `HeapProfiler.collectGarbage`、`Runtime.getHeapUsage`。使用 `usedSize`，另记录 backing storage、DOM 和监听器；backing storage 不是 Wasm 独占内存。未计 GPU/系统占用，不叠加页面和 Worker 的 RSS。
- 稳定性判定需结合重复语料、持续新词、缓存淘汰和释放观察。原始堆数值受 JIT 和 GC 影响，不以单次增减自动判定泄漏。此门禁不是 5 万字符压力、Demo 键盘到绘制、真实移动设备、多标签、真实网络、跨小时驻留或跨浏览器的证明。
- `state.diagnostics()` 仅保留最近 100 条，按时间从旧到新；`restore()` 的本次明细完整返回。重复键告警按近期至多 100 个冲突键去重。每次恢复按净增字节检查 256 KiB 总预算；不接受的项保留原值且不占后续项的额度。

## 可选：连续位移与弱身份

在已安装集成包的消费者上运行 `node scripts/verify-compiler-stability.mjs artifacts/compiler-soak/translated shift`。它不延长默认的五项验收。开头固定单段，切换四种不同 UTF-16 长度的首行（含中文与非 BMP 字符）；其余标题、表格、控件、插件等保持不变。每次编辑必须实际收到含非零 `shift`、`subtree: true` 的 Worker 补丁，每版完整结果及作者分析仍需与新建 JS 会话相等。这一用例专门覆盖纯后缀平移，跨行结构改变允许回传完整结果，不能等同于纯位移。

每批第 1 次编辑保留旧文档、首标题和标题子节点的弱引用，在本批第 500 次及之后各检查点记录 `oldSamples` 和 `liveOld`。若反复出现随编辑数增长的历史存活数，应检查是否存在向上一版的强引用；在非确定性垃圾回收下，这些数据不是单次 GC 的硬断言，也不代表 React 宿主的全部内存。

## 可选：5 万字符文档

`node scripts/verify-compiler-stability.mjs artifacts/compiler-soak/long long` 单独验证同一本地 V3 会话。初始 50,000 个 UTF-16 码元，32 组滑块、表达式、表格、列表和跨块引用。每轮依次局部改变首段、标签、语义、表格、列表、标题及链接，再反向撤销；总计 10,000 次编辑。每个不同输入预先用独立的新建 JS 会话冷编译一次，保留八份完整结果逐次对照；不是每版都重编译参考，也不包含 Worker、React 或键盘。堆统计包括这八份结果。
