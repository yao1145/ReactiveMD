# 变更记录

**中文** · [English](CHANGELOG.md)

## 0.11.3

在局部语法回退时保留 Rust 块记录，有序图解不再加载 ELK，并减少 React 首次渲染与文档投影工作。配套编辑器为 0.4.2。详见[发布说明](docs/releases/release-0.11.3-ch.md)。

## 0.11.2

保留可复用的 Wasm 块解析与宏语法结果，让预览可先于作者分析显示；减少长文渲染、图表和图库的同步布局开销。配套编辑器为 0.4.1。详见[升级与性能范围](docs/releases/release-0.11.2-ch.md)。

## 0.11.1（2026-12-14，含 P4 的 0.11.0 补丁）

新增多参数文档函数、作者工具和插件状态迁移。修复显式 final 结果的预编译与导出、紧凑增量补丁解码和离线包路径。

这是延续 0.11.0 的补丁发行，包含 P4。重新解析依赖时，`^0.11.0` 可安装 0.11.1。升级前请核对函数声明、Worker 和缓存的[迁移说明](docs/releases/release-0.11.1-ch.md)。如需保留旧接口，请精确锁定 `0.11.0`。

## 0.11.0（2026-12-13，latest 渠道）

Rust/Wasm 编译器 V3 成为 SDK、编译会话和 Worker 的默认前端。同步 JavaScript 前端继续可用，两条路径共用同一修订、语义和发布核心，返回相同的公开文档与诊断。本版本同时发布封存离线 IR 恢复、首屏渐进渲染、表达式扩展，以及运行时与状态修复。

### 新增

- 默认优先使用编译器 V3。`compileLocal`、`createLocalCompileSession`、`startLocalCompileWorker`、线程池与 `LocalReactiveDocument` 在可用时选择 Rust/Wasm 前端，否则保留同步 JavaScript 路径；两条路径返回相同的 `LocalCompileResult`，节点、范围、诊断与恢复记录一致。`backend: 'v2'`、`compilerBackend="v2"`、`reactive-md/compiler/v2`（`createCompilerV2CompileSession`、`startCompilerV2Worker`）以及 Demo 的 `?compiler=v2` 可显式保留 JavaScript 路径。V3 的实时编辑在完整重新解析时回到 Rust，展示性编辑只重排展示结果而不重复文档语义，并保留插件感知编辑、Markdown 列表上下文，隔离文末 Markdown 追加。
- 恢复封存离线 IR。`serializeLocalPrecompiled` 写出 `reactive-md-ir/v1` 文件，头部固定引擎与语法版本，源码、选项、注册表与正文各有 SHA-256 摘要；`readLocalPrecompiled` 校验后恢复，`startLocalCompileWorker(undefined, { loadPrecompiled })` 在首次完整请求时读取受信文件，未命中时编译源码。命中时单独报告 `metrics.precompiledMs`，`compileMs` 为 0。交互式 HTML 导出把编译结果及其摘要封存在受信脚本中，校验失败时重新编译源码。
- 首屏渐进渲染。`LocalDocumentView` 与 `LocalReactiveDocument` 的可选 `progressive` 根块先准备可见区及其依赖闭包，其余内容在可中断的后台更新中挂载；文内锚点、Tab、打印和源码编辑会先展开全文。
- 新增表达式扩展。`negotiateLocalExpressionExtensions` 与 `createLocalExpressionHost` 在宿主中运行经过校验的数值签名和声明的依赖；`negotiateLocalDocumentExpressions` 向共享 V2/V3 编译器注册数值函数，例如正文中的 `{{ subtotal(price + 1) }}`，编译器在语法树副本上展开调用，发布协议与契约键而不是处理函数。函数体与实参限制在数值表达式和固定预算内，`reactive-md lint --document-expressions` 可在使用前检查契约。

### 变更

- 以检查点编译器替换 JavaScript 编译器。会话、Worker、静态与 SSR 路径共用检查点解析器、语义索引、静态语法投影和不可变组件契约，默认组件视图按需加载。
- 支持严格 React 19 安装。提要与坐标组件通过 React 19 构建的尺寸监听模块解析尺寸监听，打包消费者以 `--strict-peer-deps` 安装，兼容性替代项保留在包构建内部。
- 重构增量与保留策略。编译复用发布快照；引用编辑保留已验证的编辑检查点、主题前导和标题查找；已翻译的 Worker 子树与编译会话在未失效的编辑间保留，包括可恢复错误之后。未变化的内置根块与原生表格行保持同一对象，Worker 补丁有界，合并后的 ESM 分块只初始化一次默认预设。

### 修复

- 限制保留的组件状态诊断，且不截断恢复结果。聚合 sidecar 上限在重复恢复之间累计生效，长时间会话不会保留超过单次恢复允许的状态。
- 处置后停用陈旧状态写入，并释放 Worker 基线。处置后的组件状态写入被拒绝且不再更新视图，销毁会话、运行时或 Worker 会释放其保留基线。
- 修订之间保留键控组件状态。实时编辑保留键未变化的组件状态，而不是重新挂载组件。

候选构建的已记录测量：5,000 个独立控件首次编译由 1,069.0 降至 449.4 ms（2.38 倍）；1,000 个控件单次写入 0.0328 → 0.0027 ms（12.3 倍）；5,000 个控件单次写入 9.5108 → 0.0033 ms，同一写入并读取快照 17.3104 → 2.3304 ms；100 节文章的浏览器编译至首次布局由 347.7 降至 290.1 ms（1.20 倍）。Demo sci-fi 示例中，源码草稿编译 P50 由 56.0 降至 22.0 ms，持续输入至下一帧的中位数/P95 在 JavaScript 路径为 18.6/25.6 ms，默认路径为 18.2/21.1 ms，预编译恢复读取的中位数为 5.0 ms（JavaScript）和 6.0 ms（默认）。以上数据来自对应的预发布候选构建，对应列出的夹具，不构成保证的加速比。

## 0.10.1（2026-12-07，latest 渠道）

新增有序数据集的行与列查询、插值感知的属性值解析、宽松预览的错误原文回退，以及更快的编译与编辑。

### 新增

- 新增有序数据集查询。`row(dataset, selector)` 按表头顺序返回一行字符串列表，`column(dataset, selector)` 按正文行顺序返回一列；`lookup` 接受同一组数字或字符串选择器，两参数形式返回整行或整列。数字选择器表示从 0 开始的位置，字符串选择器按参数所在位置匹配行键或表头。整行或整列不存在时返回空列表，单元格所在行或列不存在时返回 `null`。数据集值保持作者书写的行列顺序。`row` 与 `column` 的选择器可以是表达式，`lookup` 的选择器使用数字或字符串字面量；绑定值可以索引返回的列表，例如 `row(stations, selected)[2]`。

### 变更

- 按文档限定编译任务，按绑定更新预览。Worker 编译任务只作用于调度时的文档，视图只重新渲染读取值发生变化的节点。默认编译重复执行时复用编译器持有的快照；编辑孤立段落中的单行时直接修补上一次结果，不重建文档元数据。
- 直接投影块控件并延迟运行时快照。单绑定写入针对私有状态校验，快照在修订首次读取时冻结；视图在值写入之间复用已缓存的子树重置令牌。
- 仅修改标签的编辑无需重新编译。编辑只改动纯文本标签时，独立数字控件保留已校验的绑定；会话更新范围并标记控件修订，React 只通知标签发生变化的控件。

### 修复

- 属性值内 `{{ ... }}` 插值区段中的引号不再提前结束属性。查找结束引号时跳过插值区段，`value="{{["yaozi"]}}"` 之类的表达式留在属性内，后续属性继续解析；标签结束查找同样识别插值。作者工具的高亮与补全扫描器通过编译器的插值扫描读取结束引号。
- 流式预览和 `strict: false` 最终预览将出错区域按原文显示。编译或渲染失败的区段显示原始文本，诊断保留在最终诊断中；渲染已编译文档的宿主可设置 `recoverRenderErrors` 使用同样的回退。完整的无效语法声明仍显示文档错误面板，无法产出可用文档的预览显示原文。

## 0.10.0（2026-12-01，latest 渠道）

启用 local-draft-4 并强制迁移、`<else>` 分支、键控 Markdown 数据集、表达式辅助函数与有界数组变换、数组驱动的表格与图表及动态选项、data-table 平均值汇总与对齐、交互宏，以及行内排版与作用域字体注册。

### 新增

- 发布 `local-draft-4`。源码在文首声明修订，`reactive-md migrate` 迁移 draft-3 源码并报告新激活的 `<else>` 与 `<dataset>` 标签。draft-4 的辅助函数与变换名称仍可作为绑定和声明名使用。
- 新增 `<if>` 的同级 `<else>` 分支，包含配对校验、交互与静态渲染及迁移检查。
- 新增顶层键控 Markdown `<dataset>` 声明与 `lookup(dataset, rowKey, columnName)`，供正文、命名值和生成列共享表格行。
- 新增 `??` 空值合并；`ifBlank`、`number`、`string`、`join`、`split`、`range`、`dateAdd` 与 `formatDate` 辅助函数；`round` 的可选小数位；以及有界的 `filter`、`map` 与 `sortBy` 变换：数组上限 10,000 项，单表达式条件、投影或键求值上限 50,000 次，嵌套三层，字符串数组预算 100,000 个 UTF-16 单元。
- 新增数组驱动的 `chart` 行、生成单元格与图表读数中的列格式化、`data-table` 的搜索、排序、分页与选择，以及单选和多选控件的 `options` 数组。
- 新增 `data-table` 的 `summary="average"`、表格与列 `align`、动态 `row-align` 和静态 `empty` 状态。
- 新增交互宏：文档级 `<macro>` 定义参数与输出，支持前置 `<use>` 调用、嵌套调用、实例私有状态与有界展开。
- 新增 `<text>` 的 `size` 与 `font` 属性、通过 `createReactHost({ fonts })` 与 `defineLocalFont` 注册宿主字体别名，以及主题作用域字体注册。
- 从根入口与导出入口暴露 `escapeInlineScript`。

### 变更

- 强制 `local-draft-4`（破坏性变更）。声明 `local-draft-3` 的源码必须先运行 `reactive-md migrate`，该引擎才接受。
- 生成的 `data-table` 列与 `chart` 读数使用列格式化。静态 Markdown 表格单元格和图表坐标轴保持纯文本显示。

### 修复

- 加固 `escapeInlineScript`：`</script`、`<!--` 和 `<script` 在字符串、模板字面量和 `u`/`v` 正则中保持字面值，HTML 分词器无法关闭脚本元素。
- 独立宿主构建以 `local.build.host-browser` 拒绝 Node 内置模块导入，并指出模块名与导入方。
- 作者服务反映必填的源码属性。
- 通过 npm override 去除重复的 KaTeX 核心，并移除重复的许可声明。
- 修复 draft-4 复核问题：辅助函数名与保留名称、range 的 represented-value 上限、亚毫秒 `dateAdd` 输入、`<else>` 插入成对输出，以及按配对 else 节点选择分支。
- 无运行时文档的 `<text>` 应用宿主与主题字体别名，`reactive-md/react/static` 与 `reactive-md/react/static/server` 的输出与交互视图一致。
- 交互式导出的重置保持有序宏槽位一致：与私有宏绑定相关的槽位（如区间滑块的另一端点）随其一起恢复到源码默认值，公开绑定仍恢复导出值。
- 生成的 `data-table` 单元格与 `chart` 行解析 `lookup()` 数据集，不再作为未知依赖报告。
- 未知数据集诊断在属性、插值与命名值中指向作者书写的名称。
- 宏输出绑定冲突的诊断定位到冲突的 `<use>` 调用，不再指向宏定义。

## 0.9.3（2026-11-27，latest 渠道）

受限嵌入与降级编译、无运行时的静态 React 与 SSR（含旧式宿主组件）、编译缓存身份与组件清单、精简的会话与扫描入口、支持暂停/恢复的多文档 Worker 池、性能报告，以及按需组件装载。

### 新增

- 新增 `embedding` 编译档位。`expressions: 'literal'` 把插值定界符保留为文本；`onUnsupported: 'fallback'` 将受限节点以及属性、结构、绘图、表格、导航等节点级错误替换为转义原文，同时保留有效兄弟节点。`node.fallback` 记录诊断码与 UTF-16 范围；依赖和运行时元数据按存留节点重建，资源预算超限仍使编译失败。成功编译会报告 `document.requiresRuntime`。
- 新增无运行时渲染：`reactive-md/react/static`（`LocalStaticDocumentView`）与 `reactive-md/react/static/server`（`renderLocalStaticMarkup`）；新增 `createLocalRuntimePool` 与 `LocalPooledDocumentView`，按兼容选项复用运行时租约。静态组件由宿主 pack 实现直接渲染；宿主槽位支持同步渲染函数或浏览器中的延迟 resolver，单个槽位渲染失败不影响同级节点。属性为字面值的旧式 `hostComponents` 可通过 `hostData`/`hostRenderer` 渲染，缺失的键控数据由 `resolveHostData` 在水合后解析。
- 新增 `reactive-md/compiler/session`（`createLocalCompileSession`、`LocalCompileSession`、`localCompileOptionsKey`、`localCompileCacheKey`）与 `reactive-md/scan`（`analyzeLocalSource`）。`localCompileCacheKey` 组合精确源码、已验证选项、组件配置、有效阶段、编译器入口和策略版本。两个精简依赖图均不引入 React、CSS、DOM、Worker 调度或作者服务。
- 新增 `document.usedComponents`：按首次出现顺序去重列出内置、SDK 和已声明的旧式宿主组件，单次编译入口的 `program` 也提供该字段，用于预加载实现和选择 CSS。
- 新增 `reactive-md/worker-pool`。`createLocalCompilePool` 在有界 Worker 队列上按文档调度 revision，支持 `latest` 与 `all` 交付、优先级老化、`backpressure`、`release(documentId)`、预热、空闲回收，以及暂停文档派发、重试和回退的 `hold()`/`resume()`。超过文档长度上限的源码在入队或复制前以 `source-too-large` 拒绝。
- 新增 `createLocalPerformanceReport`，schema 为 `reactive-md-performance/v1`，覆盖池就绪、Worker 启动与预热、编译阶段、组件装载等待，以及文档与组件的挂载、存活和卸载耗时。
- 新增按需组件装载。`reactive-md/react/packed` 提供 `createReactHost`、`deriveLocalReactPreset` 与 `createDeferredReactConfig`；`reactive-md/presets/default/packs/react/component/*` 的逐组件入口把未选视图排除在 bundle 之外；`packStyleManifest` 与 pack CSS 入口提供组件到样式的映射。异步 resolver 按定义共享请求，最后一个订阅者离开时中止；同步 `resolveSync` 服务 SSR 与水合。
- 新增 raw-body 容器语义。manifest 的 `structure: { rule: 'raw-body' }` 或宿主 schema 的 `body: 'raw'` 交付一个惰性、不解析的 `rawBody` 子节点，受 `limits.maxRawBodyChars` 约束，并在交互、SSR 与静态输出中转义为文本。
- 发布 `reactive-md/contracts`，提供 SDK、语言核心与组件包共用的纯跨阶段类型和辅助函数。

### 变更

- 将 contracts 与 assemblies 从 `src/local` 拆出，把 React 文档视图移到 `src/react/rendering/`，并把架构边界检查加入 `npm run check`。
- 将 `column` 归入 data pack，`layoutPack` 与 `dataPack` 因而可以同时安装；`visualsPack` 声明依赖 `dataPack`。

### 修复

- 宽松流式编译中，未闭合的 raw body 交付到快照末尾，并保留该路径的 raw 长度预算。
- 扩展 HTML 片段预算超限改为全局错误，不再作为 warning。
- 通过有界重放恢复无效嵌入节点及其绑定，同时不丢失资源预算。
- Worker 池在入队前拒绝超长源码；释放文档时清除 revision 链与基线；重新计算补丁后的 Worker 状态；接受不带可选 revision 的文档级 Worker 请求。
- 仅启用外部槽位时，解析器的降级 warning 不再被视为致命错误；性能结果按请求去重并合并挂载存活时间。
- 编译缓存版本改用显式引擎版本常量，不再导入 `package.json`，精简编译器入口因此不再携带包元数据。

## 0.9.2（2026-11-23，latest 渠道）

修复回退编译的交付顺序、诊断的可恢复性标记和 Worker 失败原因格式，并加入导出取消的事件契约。

### 修复

- 保留最新的回退编译结果：观察者在回退编译的 compile-start、compile-end 或诊断回调中调度新的源码后，旧结果、诊断和终态 trace 不再交付。每个调度代次携带当前性令牌，并在每次观察回调后重新校验。
- 通过有界的 `detail` 参数在中英文格式化诊断中保留 Worker 编译异常的原因；诊断报告仍不包含自由文本。
- 构建 preflight 与导出计划的资源及预算诊断标记为 `recoverable: false`，与在诊断处停止的调用方一致。

### 新增

- 新增 `export-cancel` trace 类型，诊断报告接受 `cancelled` 与 `printed` 状态。

## 0.9.1（2026-11-22，latest 渠道）

优化流式源码编译、文档内跳转滚动，以及更严格的源码阶段校验。

### 变更

- 优化流式源码编译。编译会话、`LocalCompileScheduler`、Worker 和 `LocalReactiveDocument` 现在接受显式的 `streaming` 或 `final` 源码阶段；未完成区域以原文呈现，可修复问题进入 `transientDiagnostics`，确定性错误与最终严格/恢复语义保持不变。编辑器侧的对应快照处理随单独的编辑器版本发布。

### 修复

- 将 `<jump>` 跳转限制在渲染文档外层最近的主机滚动容器内；嵌入预览只滚动自身视口，不再带动外层页面。
- 拒绝运行时不受支持的 `sourcePhase` 值，不再回退到可交互的最终渲染。

## 0.9.0（2026-11-20，latest 渠道）

主题层叠与控件、18 个组件的精简预设、静态 PDF 导出、具名宿主网络通道，以及解析器、状态恢复和增量编辑修复。

### 新增

- 新增由宿主管理的具名网络通道，支持经过校验的提交与订阅、有界 JSON 负载、取消、幂等键、共享通道生命周期、外部变量映射，以及 HTTP、SSE、WebSocket 和 WebRTC 适配器。
- 通过 `reactive-md/pdf` 和 CLI 新增静态 PDF 导出，使用 Chromium 将静态 HTML 排版为 PDF。
- `<alert tone="error">` 使用红色危险色调并带有 `role="alert"`；动态 tone 表达式也接受 `error`。
- 新增 `reactive-md/presets/minimal` 与 `reactive-md/react/minimal`，提供包含 18 个组件的精简预设。可通过扩展 SDK 按需增加组件。
- 新增语义主题 token 和层叠层，使宿主与扩展样式可和默认主题组合，并增加 h5、h6 标题级别。
- `<plot>` 新增极坐标方程和可配置采样点数，并提供有界采样与公式诊断。
- 新增精简扩展作者教程和 `reactive-md/export-assets`，用于稳定定位 HTML 导出所需文件。

### 修复

- 快路径 Markdown 表格与 remark 路径一样还原 `\|`，表格单元格内的 `{{ a \|\| b }}` 可以正常编译。
- 词法屏蔽与 Markdown 解析保持一致：info string 含反引号的行不再开启代码围栏；容器内的缩进代码不再扫描插值、标签或被重命名改写；图片 alt 保留原文，不再残留私有区标记；空行后位于列表标记列的文本会关闭该层级。
- 基本 HTML 属性按属性值规则解码：不带 `;` 的旧式命名引用在 `=` 或字母数字前保持字面（`href="?a=1&copy=2"`），重复属性取首个且仍参与校验，NUL 在所有路径统一为 U+FFFD。
- 状态导入按完整参数集合一次原子写入，读取其他参数的约束不再依赖声明顺序；逐个回退路径重复执行，直到不再接受新值。
- 动态约束收窄导致越界的值，在预览中遇到无关的文档编辑时保留；约束定义或值规则变化时仍重新校验并回退到新初值。
- 零的符号由取整结果决定，接近零的值不再输出 `-0.0000`。
- 常量静态求值失败时，读取它的常量不再额外报出误导性的“变量未声明”；未知引用与 const 违规诊断定位到标识符本身，而不是可能落在字符串字面量里的首次文本匹配。
- 诊断、状态采样、图表标签与 CLI 文本截断时不再留下落单的高代理项。

### 变更

- 调整默认主题的文档排版和分层组件样式，包括控件与表格表面。
- 更新当前源码布局和运行时的性能测量。
- 增量编辑会话用本地解析器校验重编译块相邻的边界，不一致时退回全量编译，会话结果与 `compileLocal` 始终一致；含孤立 `\r`、或上下文块紧跟 Markdown 的源码始终走全量路径。
- 分块规划把歧义输入留在通用解析器上：裸 `1.` / `2)`、快路径列表之后的惰性续行、被遮罩段落之后的打断、Lezer 提前结束的列表、跨遮罩行连接的松散列表、缩进代码，以及以空项结束的列表。这些边界输入如今与 remark 一致。
- 可能包含缩进代码的容器会多做一次 body 的 Markdown 解析，普通容器不受影响。

### 兼容性

- 本版本沿用 `local-draft-3`、`component-protocol-3`、`reactive-md-theme-1`、`reactive-md-state/v1` 和 `0.7.0` SDK 契约。

## 0.8.0（2026-11-12，latest 渠道）

编辑器拆为 `reactive-md-editor`，Demo 独立维护；旧 `reactive-md/editor` 导入迁移至 `reactive-md-editor`，这是 0.8 的包 API 破坏性变更。新增单次编译入口、严格模式与局部恢复、HTML details 映射；包、语法和数据协议分别管理版本。

### 新增

- 新增 `reactive-md/compiler` 与 `reactive-md/compiler/standard`。最小入口默认不注册组件；标准入口安装默认预设与 KaTeX 展示检查。两者只返回普通数据，执行源码、表达式、结构和预算限制，结果使用 `status: 'valid' | 'recovered' | 'failed'`，并保留原有 `ok`、`document` 读取方式。
- 编译工厂、`compileLocal`、编辑会话和 Worker 新增 `strict` 与局部恢复。严格模式仍是默认值。设置 `strict: false` 后，损坏区域保留为原始文本，每个最终恢复产生一条稳定 warning，编译在下一个可靠边界继续。两种模式都把无空行的 `<details>` / `<summary>` 片段映射为单个 disclosure。
- 当 `reactiveMd()` 未传入 `extensions` 模块时，Vite 适配器扫描 Vite 根目录下的 `theme/<folder>/theme.css`（可选 `theme.json`）和 `plugin/<folder>/index.*`（可选 `component.css`）。发现的本地 CSS 与资源通过有界构建资源收集器解析并内联。
- 默认图表为每个柱子提供独立的悬浮与聚焦目标，在环形图图例中显示每个可见扇区的占比，并允许图例开关系列或扇区。柱、线、点和弧的几何变化带有动画，并遵循减少动态效果偏好。
- 默认主题 UI 修订：函数图按各轴范围适配并保持屏幕网格正方形；tooltip 浮层避开嵌套容器裁剪；修复主按钮文字对比度，统一 Jump 按钮样式，并为可交互选项增加短促的选中反馈。
- 默认预设新增 `<gallery>` 与 `<gallery-item>`，支持图片、卡片和 Markdown 混排、原生强制停靠、滚轮/键盘/拖动浏览、h3 切片标题及完整静态输出，布局包与编辑器插入目录同步支持。
- 默认主题图解改为悬浮或聚焦节点时显示说明浮层，增加缩放与适应宽度、关联路径高亮、整框状态配色和长标题适配；静态输出保留全部节点说明。
- 新增 `reactive-md/runtime`：文档与组件身份、可序列化种子随机、注入式时钟/调度器、组件状态协议与预算。
- 新增 `reactive-md/react/runtime`：`useTicker`、`useFrame`、`useSwipe`、`useKeys`、`useComponentState`。
- 新增 `reactive-md/runtime/browser`：基于 Web Storage 的持久化后端；组件状态注册表接受任意 `LocalComponentStateStorage`，并在保存或清除后写入。传入 `componentStateWriteDelayMs` 可合并高频保存；`state.flush()` 立即写入待处理的 sidecar，`flushComponentStateOnPageHide` 在 `pagehide` 和 `visibilitychange` 时补写。运行时销毁时也会补写；后端写入失败时最新状态保持待写，下一次保存、flush 或销毁会重试。
- `reactive-md build` 新增 `--component-state-file`、`--document-id` 与 `--random-seed`。交互式导出把经过校验的组件状态 sidecar 写入自动挂载载荷；静态导出拒绝该选项。
- `LocalRuntimeOptions` 支持 `documentId`、`randomSeed`、`componentState` 与注入的 `services`；`LocalReactiveDocument` 对应新增同名属性和 `onComponentStateChange`。
- 组件上下文新增 `services.random`、`services.clock`、`services.scheduler` 和 `services.state`。随机状态保持可保存、可重放；调度器处理页面可见性。
- Tetris 示例改用 `useTicker`，2048 示例改用 `useSwipe`。
- 新增 `examples/sci-fi-theme`：硬科幻主题包，包含三层 tokens、亮暗模式、面板/表格/表单/导航/图表容器组件样式、现场示例、设计规范与截图验证。
- 默认主题的交互式 `<coordinate>` 与 `<plot>` 改用 Mafs：坐标点拖拽与吸附、平移缩放、点击曲线聚焦并淡化其余曲线、聚焦曲线上的鼠标跟随点。服务端渲染、静态导出与打印仍保留原有 SVG 输出。

### 移除

- 移除 `reactive-md/editor`、`reactive-md/editor/codemirror` 及其样式表导出。安装 `reactive-md-editor@0.1.0`，改用 `reactive-md-editor`、`reactive-md-editor/codemirror` 和对应样式表。已发布的 0.7 包仍保留旧入口。见[仓库拆分与导入迁移](docs/releases/release-0.8.0-ch.md#仓库拆分与导入迁移)。

### 兼容性

- 引擎与编辑器分别发布：先发布 `reactive-md@0.8.0`，再发布 `reactive-md-editor@0.1.0`。
- `0.8.0` 保持语法 `local-draft-3`、`component-protocol-3`、`reactive-md-theme-1`、`reactive-md-state/v1` 以及 `0.7.0` SDK 契约。文档源码和状态文件无需因本次包升级而迁移。
- 新服务为增量字段，旧组件可忽略。组件状态使用独立的 `reactive-md-component-state/v1` sidecar，不改变 `reactive-md-state/v1`。
- 跨编辑恢复需要显式 `state-key`；没有该属性时只保证同一源码和同一会话内可恢复。

## 0.7.0（2026-10-31，latest 与 next 渠道）

参见 [0.7.0 发布说明](docs/releases/release-0.7.0-ch.md)。语法修订升级为 `local-draft-3`，组块协议升级为 `component-protocol-3`；主题协议 `reactive-md-theme-1` 保持不变。

### 新增

- 新增 `<external>` 只读声明。宿主通过 `LocalReactiveDocument` 的 `externalValues` 或 `runtime.setExternalValues()` 提供值；缺失值只让依赖它的表达式失败，不会被转换为 `0`、`false` 或空字符串。
- `number`、`slider`、`date`、`input` 和 `textarea` 支持动态 `min`、`max` 与 `required`。约束在写入和显示时检查；已存值失效时报告错误，不会静默截断。
- 正式发布扩展 SDK 入口：`reactive-md/sdk`、`/vite`、`/build`、`/testing`、`/testing/react`、`/testing/browser`、`/authoring`、`/export`、`/standalone` 与 `/react/server`。
- 新增 `defineLocalComponent`、`defineReactComponentPackage`、`createLocalConfig`、`createReactConfig`、`createReactHost`、`defineLocalTheme`、`composeLocalTheme` 以及 `reactiveMd({ extensions })` Vite 适配器。
- 新增从 manifest 派生的作者目录、组件与主题包、离线构建与恢复、合规工具和配置不匹配诊断。
- 新增 `<tetris>` 与 `<game-2048>` 组件包示例，并以随仓库提交的 npm tarball 安装到 Demo。

### 调整

- `reactive-md/editor` 统一使用 CM6，`/editor/codemirror` 保留为共用运行时和样式的别名。删除 `textareaRef`、`getTextarea`，通过编辑器 ref 访问源码、选区和 DOM；文档中的 textarea 表单组件继续受支持。新增预览到源码的定位。
- 46 个默认组件迁移到公开扩展契约；外部组件与默认组件共用同一校验器、编译器和渲染器。
- `component-protocol-3` 新增宿主 inline/container 形态与标量绑定。旧版 `hostComponents`、`hostRenderer` 和 `hostData` 仍可用于迁移。
- 连续编辑时复用扁平列表、表格的行解析计划及未修改行的节点身份，支持整篇只有一个巨大列表或表格；正确更新移位后的 UTF-16 范围，并分别统计计划和节点复用。
- Worker 在结果补丁成本过高时直接返回同一修订的完整成功结果，继续后续补丁链；为行内缓存复制短字符串，避免保留旧版全文。

### 兼容性

- 显式声明 `local-draft-1` 或 `local-draft-2` 的文档会被拒绝。使用 `reactive-md migrate` 迁移，或继续用旧包版本渲染。
- 从 `local-draft-2` 迁移时，新激活的 `<external>` 标签会被阻止；先把字面示例移入代码块。
- `LOCAL_SDK_VERSION` 改变配置键。携带旧 `componentConfigKey` 的文档会报告 `local.extension.config-mismatch`，需要重新编译。
- 编辑器 textarea ref 字段已移除，请改用 `getSource()`、`getSelection()`、`selectRange()` 和 `getEditorElement()`。
- 迁移会改变源码摘要；迁移后应重新导出 `reactive-md-state/v1` 文件。

## 0.6.1（2026-10-27，latest 与 next 渠道）

- 公式展示改用 KaTeX，输出可视 HTML、用于辅助技术的 MathML 和原始 LaTeX 注释，保留 mhchem 化学式支持。
- 内嵌 WOFF2 数学字体，支持离线预览、打印及静态或交互 HTML 导出；调整行内基线与换行，为超宽独立公式的编号预留间距。
- 编译诊断与展示共用 KaTeX 语法范围，支持更多环境和排版指令；无效公式给出源码范围警告，并回退为有界原文。
- 绘图求值与协议修订保持不变。`align` 现在自动编号；使用 `align*` 或 `aligned` 可省略自动编号。

安装与兼容性说明见 [0.6.1 发布说明](docs/releases/release-0.6.1-ch.md)。

## 0.6.0（2026-10-27，latest 与 next 渠道）

参见 [0.6.0 发布说明](docs/releases/release-0.6.0-ch.md)。语法修订 `local-draft-2`、组块协议 `component-protocol-2` 和主题协议 `reactive-md-theme-1` 保持不变。

### 新增

- 默认 P0 HTML 路径新增原生表格，支持 `caption`、`colgroup`、`colspan`、`rowspan`、`scope`、`headers` 和共享表格样式，无需开启扩展 HTML。
- `div`、`p` 和标题支持静态 `align`；链接支持 `target`/`rel`，并对 `_blank` 合并安全关系词。
- 新增 `\(...\)` 和 `\[...\]` 公式定界符，`aligned`、`align`、`align*`、`pmatrix`、`bmatrix`、`vmatrix` 环境与 `\tag`，以及更多字体、箭头、定界符尺寸、函数命令和 mhchem `\ce{...}`。
- 代码围栏新增 `cattca`、`mermaid` 和 `vue` 高亮。
- node/edge 图解改用 ELK 分层布局，同时保留确定性的同步首屏。
- 编辑器 ref 句柄新增 `insertText(text)`。

### 调整

- `compileLocal` 只返回普通对象和数组，可安全跨 React Server Components 边界传递。
- tooltip 限制在视口内，并在滚动、缩放和内容变化时重新定位，配色跟随文档主题。
- 必填控件改用 `aria-required` 和本地校验，不再用原生 `required` 阻止宿主表单提交。
- 无法解析的原生 HTML 回退为惰性源码，不再导致整篇文档失败；新增 `local.html.fallback` 和 `local.html.fallbackAttribute` 警告。
- 新增两个随包构建的依赖 `elkjs` 与 `mhchemparser`，更新 `THIRD_PARTY_NOTICES.md`。

## 0.5.3（2026-10-26，next 渠道）

参见 [0.5.3 发布说明](docs/releases/release-0.5.3-ch.md)。语法与协议修订保持不变。

- 新增可选 `markdownBreaks`，贯通编译、渲染、worker 和缓存键，保留源码范围。
- 拆出无样式 React 入口、屏幕 CSS 和可选打印 CSS，屏幕样式移除全局 `@page`。
- 导出 `localCompileOptionsKey`、`LocalRenderContext`，新增无需 React 的 `reactive-md/authoring` 入口。
- 分析、补全、重命名和格式化接受与预览一致的编译配置。
- 数学显示因不支持的命令、环境或预算降级时，报告带源码范围的诊断。


本文件记录用户可见变更。项目处于 0.x 预览阶段，版本与迁移规则见[版本与兼容性](docs/compatibility/compatibility-ch.md)。

## 0.5.2（2026-10-26，next 渠道）

兼容 0.5.1。语法仍为 `local-draft-2`，组块协议为 `component-protocol-2`，主题协议为 `reactive-md-theme-1`。见[0.5.2 发布说明](docs/releases/release-0.5.2-ch.md)。

### 新增

- 新增可选的宿主组件扩展轴：`compileLocal(source, { hostComponents })` 为单次编译登记叶子标签 Schema。登记的标签生成 `hostComponent` 节点；非法 Schema 返回 `local.options.invalid`，非法属性返回 `local.host.attribute`。合法宿主节点计为一个语法节点。
- `LocalDocumentView` 和 `LocalReactiveDocument` 新增 `hostData` 与 `hostRenderer`。宿主数据按 `${kind}:${ref}` 索引；缺少 renderer、缺少数据或 renderer 抛错时显示可见占位。`mode="static"` 走同一分派。
- 导出 `LocalHostComponentSchema`、`LocalHostPropSchema` 和 `LocalHostPropKind`；Schema 随编译请求进入 worker，renderer 和宿主数据不进入。

### 安全

- 将宿主 `pattern` 限制在线性时间安全子集，宿主属性执行共享字符串长度预算，调度前限制超大 Schema 数组，拒绝 P0 HTML 标签名作为宿主名称，并保证带 BigInt 或循环元数据的选项签名不碰撞。

### 变更

- 组块协议提升到 `component-protocol-2`。语法修订和 48 个作者组块不变；冻结的 `component-protocol-1.json` 验收基线仍适用于作者组块。

## 0.5.1（2026-10-25，next 渠道）

兼容 0.5.0。语法仍为 `local-draft-2`，组块协议为 `component-protocol-1`，主题协议为 `reactive-md-theme-1`。见[0.5.1 发布说明](docs/releases/release-0.5.1-ch.md)。

### 新增

- 默认 ReactiveMD 渲染路径新增 P0 HTML 兼容，包含富文本折叠、容器、标题、代码、列表、链接和图片。
- 新增宿主选项 `enableCss`、`enableJavaScript` 和 `enableExtendedHtml`，默认全部关闭。任意开启一个，整篇文档分流到隔离的原生 HTML 路径；该路径停止解析 Markdown 和 ReactiveMD。见 [HTML 部分兼容与暂时性分流政策](docs/reference/html-compatibility-ch.md)。
- Demo 新增中英文能力开关，导出保留 HTML 模式；静态导出禁用作者 JavaScript。
- 编辑器内置底栏，显示 Unicode 字数、键盘提示，并提供编辑、并排和预览三种视图。预览内容由宿主提供。切换视图会保留源码选区、撤销记录和预览状态。
- 窄屏只提供编辑和预览；仅编辑源码时保留字数与键盘提示。

### 调整

- 编辑区、行号、语法高亮、工具栏和菜单跟随编辑器的浅色、深色或自动主题，不再固定为深色底。

## 0.5.0（2026-10-25，next 渠道）

兼容 0.4.1。语法仍为 `local-draft-2`，组块协议为 `component-protocol-1`，主题协议为 `reactive-md-theme-1`。现有 `reactive-md`、`reactive-md/react` 和 `reactive-md/styles.css` 导入保持不变，渲染器入口 API 不变。见[0.5.0 发布说明](docs/releases/release-0.5.0-ch.md)。

### 新增

- 新增 `reactive-md/editor`，这是从 Playground 抽出的受控 React 19 源码编辑器，并提供独立样式入口 `reactive-md/editor/styles.css`。它包含高亮、格式与插入工具、补全、绑定导航、重命名、格式化、撤销重做、行号和滚动同步。语言与主题按实例设置；`diagnostics` 和 `document` 用于行号标记与绑定值类型。预览、持久化和导出由宿主负责。
- 支持无属性的 `<b>`、`<i>`、`<u>`、`<s>`、`<mark>` 和 `<br>` 基础格式。
- 脚注支持 Markdown 正文排版、编号、重复引用及返回链接。
- 代码围栏支持常见语言高亮和原文复制，并提供中英文结果反馈。获准加载的图片可点击放大，支持键盘操作与关闭后焦点恢复。

### 修复

- 泛型、比较式和货币按普通正文显示，避免误识别为组件标签或公式。

## 0.4.1（2026-10-25）

兼容 0.4.0；语法仍为 `local-draft-2`，组块协议为 `component-protocol-1`，主题协议为 `reactive-md-theme-1`。见[0.4.1 发布说明](docs/releases/release-0.4.1-ch.md)。

### 调整

- 改进深浅色文档底色、视觉层级、低饱和图表配色和控件切换动效。
- 输入框与按钮采用气泡圆角，滑块与圆形选择控件采用统一样式；滑块 `color` 可设置轨道背景色。
- 表格占满容器并均衡分配列宽，用三角形表示排序方向，增大环形图。
- 坐标控件增加网格、箭头轴、虚线投影和可拖动的坐标标注点，保留键盘与数字输入操作。
- quiz 输入框适应容器宽度，题目与操作区整体垂直居中。

### 修复

- LaTeX 使用正文字号和黑白文字颜色，分段函数的表达式与条件不再重叠。
- 工具栏插入内容后保留源码编辑器滚动位置，日期输入框适应窄屏。

## 0.4.0（2026-10-24，next 渠道）

`0.4.0` 是同时提供于 `latest` 和 `next` 渠道的 0.x 预览版，语法修订为 `local-draft-2`，从 `0.3.1` / `local-draft-1` 升级；包版本、语法修订、`component-protocol-1` 组块协议和 `reactive-md-theme-1` 主题协议是彼此独立的版本轴。完整升级清单见[0.4.0 发布与迁移](docs/releases/release-0.4.0-ch.md)。

### 修复

- 紧凑桌面布局使用较宽系统字体时，Playground 工具栏保持单行。
- 首次打开源码时同步高亮层与编辑器的滚动位置，并增加源码区的可用高度。

### 新增

- 新增源码高亮、补全、绑定导航、重命名和格式化 API，以及对应的 Playground 作者工具。
- 新增按依赖更新的渲染优化，浏览器等价检查覆盖参数更新、重置、可视化选择和语言切换。
- 新增 `npm run verify:release` 与对应 CI 分片，覆盖组合文档和仓库外的真实 tarball 消费；保留经过验证的安装包、SHA256 与 npm integrity 记录。
- 新增跨字段 `<validation>` 规则、关联的可访问提示及 `runtime.validate()`；`alert` 和 `badge` 支持按条件选择现有 `tone` 枚举。
- 新增同类型字符串/数字数组字面量、数组索引、`sum`、`average`、`minOf`、`maxOf`，以及带稳定行键和数量预算的 `<data-table>`/`<column>`。见[本地交互语法规范](docs/reference/local-interaction-syntax-ch.md)。`LocalValueKind` 增加 `number-array`，新增聚合函数名成为保留字。

- 新增不可见、只读的 `<computed>` 与 `<const>` 声明，支持依赖排序、类型推断、循环检测和各运行时独立的计算缓存。正文、条件、公式与图表可共享中间结果。
- 新增数字、百分比、科学计数法与货币格式化，常用字符串函数及 UTC 日期比较、日期差。默认值、舍入、空值和地区规则见[本地交互语法规范](docs/reference/local-interaction-syntax-ch.md)。新函数名成为保留字；升级到本版本前需重命名同名旧绑定。

- 新增可选的 `<!-- reactive-md: local-draft-2 -->` 源码修订指令。显式旧修订、未知、格式错误、重复或位置错误的声明会以 `local.version.*` 诊断拒绝，不创建运行时；无指令源码保持当前修订行为。早于该指令的读者会忽略它。见[源码修订与迁移](docs/compatibility/source-versioning-ch.md)。
- 新增 `inspectLocalSourceVersion`、`checkLocalUpgrade`、`migrateLocalSource`，以及带 `--from`、`--check`、`--json`、`-o/--output`、`--accept-semantic-changes` 和 `--locale` 的 `reactive-md migrate`。迁移只改指令，保留正文原始字节、BOM 和 CRLF，幂等；阻止保留绑定、新增可识别标签、编译错误和文本长度语义变化，且从不改写状态文件。

- 增加统一的中英文诊断模板，同一 minor 系列内保持现有诊断码含义稳定。Playground、React 渲染器与 `lint --locale en|zh` 按语言显示诊断，保留机器字段。
- 文本控件长度约束改为按 Unicode 码点计数，与字符串 `len()` 一致；源码定位和资源预算继续使用 UTF-16。原先因 emoji 占用两个代码单元而被拒绝的值，现在可满足对应码点上限。详见[诊断与计数规则](docs/reference/diagnostics-counting-ch.md)。

- 增加文档开头的 `<theme name="…">` 声明、宿主主题登记和 `reactive-md-theme-1` 主题协议。两个 React 组件支持独立深浅模式和系统偏好；现有外观保留为 `default`。见[主题协议](docs/reference/theme-protocol-ch.md)。
- 新增可分享单文件 HTML 导出：`reactive-md build`/`lint` CLI、交互与静态模式、静态首屏水合、可打印的当前值、版本化 `reactive-md-state/v1` 状态文件、经过校验的本地位图内联、standalone `ReactiveMD.mount`/`mountAll` IIFE 和 `<reactive-md-doc>`。见[可分享文档与静态导出](docs/integration/shareable-export-ch.md)。
- 新增宿主状态 API：`LocalRuntime` 可按名称访问公开参数（`parameterNames`、`getParameter`、`getParameters`、`setParameter`、`setParameters`），并提供 `exportLocalState`/`importLocalState` 读写 `reactive-md-state/v1` 状态文件。写入先统一校验再一次性提交，失败时不改变状态。
- 新增源码变更时的参数保留工具：`planLocalStateRetention` 和 `applyLocalStateRetention` 仅保留类型与初始定义未变、绑定可安全保留的公开参数；匿名 `@` 绑定、计时器和位置清单会被丢弃，被拒绝的值会记录原因。
- 新增可选的后台编译适配器：`LocalCompileScheduler` 提供 150 ms 防抖、一个进行中任务加最新源码、永久回退到主线程 `compileLocal`，并新增 `startLocalCompileWorker`；回退失败使用 `local.worker.compile` 诊断码。

### local-draft-2 组块

- 新增文档跳转与锚点、正文颜色、多选、区间与二维坐标输入、练习题及分步阅读。
- 清单勾选后划线，新增组件主色及表格/图表稳定标识的共享选择。
- runtime.get/set 支持可选槽位，新增原子 setMany；新增槽位绑定为独占。
- 新增双语功能馆及编辑器插入模板。见[本地交互语法规范](docs/reference/local-interaction-syntax-ch.md)。预览版发布在 `next` 渠道。

- Playground 新增中英文切换，界面、示例、指南和内置控件文案会同步切换，选择保存在浏览器中。
- `LocalDocumentView` 和 `LocalReactiveDocument` 支持 `locale: 'en' | 'zh'`（默认 `'en'`），用于内置 UI 文案。显示用编译与运行时诊断通过中英文共享目录本地化，回调仍收到带稳定机器字段的结构化诊断。
- `timeline` 同时接受英文列 `Task`、`Start`、`Duration`（可选 `Notes`）和中文列 `事项`、`开始`、`时长`（可选 `说明`）。

## 0.3.1（2026-10-23）

兼容更新，继续采用 `local-draft-1` 语法，无需迁移现有文档。

- Playground 新增 Markdown 编辑工具栏和 25 个原生组件插入模板，支持格式状态、撤销/重做、搜索、键盘导航及手机紧凑布局。
- 大文档采用后台编译、输入合并和延迟存储；支持通过 `limits.maxSyntaxNodes` 配置语法节点预算。
- 统一文档主题、组块标题与正文层级，改进图解长标签换行、连线说明和回退样式。
- 增加 `component-protocol-1` 组块贡献协议、开发提案模板、JSON Schema 和代表性验收用例，提供 `npm run test:components`；本次协议不改变 `local-draft-1` 语法或运行时 API。
- Markdown 标题生成实例独立的锚点，文档内目录链接支持中文、格式化标题和重复标题；交互更新后锚点保持稳定。
- Playground 默认保留当前编辑会话中兼容的具名参数，支持关闭保留；临时编译错误修复后恢复试算值，重新运行、恢复示例、切换示例和导入文档时重置。
- 结构完整的未知标签保留为源码并给出警告，其他正文和交互继续工作；降级区域内的标签与插值不执行。
- 脚注引用与定义保留原文，并给出尚未支持脚注排版的诊断。

## 0.3.0（2026-10-22）

首个公开预览版，语法修订为 `local-draft-1`。安装：`npm install reactive-md@0.3.0`。集成步骤见 [README](README-ch.md)。

### 新增

- `local-draft-1` 本地交互语法：Markdown 正文、33 个组件名、`bind` 参数和 `{{ 表达式 }}` 插值。
- 参数控件、面板重置、条件内容、标签页、折叠、提示、清单、进度和计时器。
- 增强表格、五类统计图、LaTeX 函数曲线、时间轴和交互图解。
- 核心入口 `reactive-md`：`compileLocal`、`createLocalRuntime`、`compileExpression`、`compileLatex`、`samplePlot` 和 `LOCAL_SYNTAX_VERSION`。
- React 入口 `reactive-md/react`：`LocalReactiveDocument`、`LocalDocumentView`，支持宿主 URL 策略。
- 全局样式入口 `reactive-md/styles.css`，包含浅色与 `data-theme="dark"` 主题变量。
- 中文新用户指南、完整语法规范、集成说明、版本与兼容性说明，以及 12 份本地示例（其中 1 份是故意报错的诊断示例）。
- 文档、示例、打包入口、浏览器交互和资源上限的检查；仓库外离线安装、纯核心与 React 的严格类型检查、静态 SSR 验证。
- 可复制的独立 Node/React 接入示例、机器可读的语言验收数据、性能基准和第三方许可证清单。
- Node 22.12/24 与 Chromium 的 CI 检查通过；私密漏洞报告已启用。

### 兼容性

- 首次预览，没有已发布的 npm 版本可供升级。
- 旧版 directive、YAML `state`/`data`/`computed`/`actions` 和事件属性不属于 `local-draft-1`；迁移方式见[版本与兼容性](docs/compatibility/compatibility-ch.md)。
- 持久化原始 `.reactive.md` 源码，不持久化 `LocalDocument`、节点 ID 或运行时状态。
- 诊断的 `line`、`column` 和 `range` 可用于程序定位；`code` 在 0.x 中不承诺跨版本稳定；`message` 是显示文本，不保证稳定。

### 已知限制

- 只提供 ESM；React 入口要求 React 19；核心入口不依赖 React。
- Node.js 22.12+ 是开发和 Node 端消费的最低版本。
- Microsoft Edge（Chromium 内核）已完成本地浏览器验证；Firefox、Safari/WebKit 和 SSR 水合未验证。
- 不提供状态持久化、插件系统、任意 HTML、网络服务、Vue 支持、React 18 支持或 CommonJS 入口。

### 安全

- 表达式和 LaTeX 使用封闭求值器，不执行脚本或任意 HTML。
- 图片默认不加载；链接和图片先经过协议检查，宿主可用 `urlPolicy` 收紧或放行。
- 文档、值、诊断和绘图计算都有资源上限。安全边界与宿主责任见[安全策略](SECURITY-ch.md)。
