# 版本与兼容性

**中文** · [English](compatibility-en.md)

Reactive MD 目前是 0.x 预览版。本页说明包版本、语法版本、可持久化的内容、诊断契约和当前平台范围。显式修订声明、迁移 API 与 `reactive-md migrate` 见[源码修订与迁移](source-versioning-ch.md)，公开 API 与样式接入见[本地模式集成](../integration/local-integration-ch.md)，最近一次发布见[0.11.1 发布说明](../releases/release-0.11.1-ch.md)，上一版本见[0.11.0 发布说明](../releases/release-0.11.0-ch.md)，更早版本见[0.10.0 发布说明](../releases/release-0.10.0-ch.md)、[0.9.3 发布说明](../releases/release-0.9.3-ch.md)、[0.9.2 发布说明](../releases/release-0.9.2-ch.md)、[0.9.1 发布说明](../releases/release-0.9.1-ch.md)和[0.9.0 发布说明](../releases/release-0.9.0-ch.md)，该 minor 系列见[0.4.0 发布与迁移](../releases/release-0.4.0-ch.md)。

0.11.1 包含 P4。即使 SDK 版本号没有变化，函数声明的重载返回类型也可能需要收窄。页面和 Worker 必须一起更新，并重建预编译缓存。使用 `^0.11.0` 的项目请先读[迁移步骤](../releases/release-0.11.1-ch.md)，暂不升级时精确锁定 `0.11.0`。

## 版本对应

配对清单里的安装命令供发布后使用。当前验收请使用[三仓候选包](../development/release-matrix-ch.md)。

| 项目 | 当前值 | 说明 |
| --- | --- | --- |
| 包版本 | `0.11.1` | 稳定版本，latest 渠道 |
| 分发标签 | `latest`：`0.11.1` | `next` 独立维护；使用该渠道前请查询 npm |
| SDK 契约 | `0.7.0` | `LOCAL_SDK_VERSION`；与包版本独立，`0.11.1` 不改变它 |
| 语法版本 | `local-draft-4` | `LOCAL_SYNTAX_VERSION`；工作区只接受这一修订。`0.10.0` 发布该修订，`0.11.1` 保持；`0.9.3` 仍使用 `local-draft-3` |
| 源码修订指令 | 可选 `<!-- reactive-md: local-draft-4 -->` | 文档前导区中的一行；无指令源码继续按当前修订解析 |
| 组块协议 | `component-protocol-3` | 贡献与验收契约，见[组块协议](../development/component-protocol-ch.md)；不是运行时版本选择参数 |
| 主题协议 | `reactive-md-theme-1` | 文档主题与宿主 CSS 接入 |
| 作者工具入口 | `reactive-md/authoring` | schema、目录与编辑辅助函数，不加载 React 或 CSS |
| 无样式 React 入口 | `reactive-md/react/unstyled` | 不依赖样式表的 React 渲染器 |
| 核心入口 | `reactive-md` | 编译、表达式与运行时，不加载 React |
| React 入口 | `reactive-md/react` | `LocalReactiveDocument`、`LocalDocumentView` |
| 编辑器入口 | `reactive-md-editor` | 独立 `0.4.0` 包中的 `ReactiveMarkdownEditor` 及其类型，面向 `^0.11.0` 引擎系列；需要 React 19。引擎 0.8 及之后的版本不再导出 `reactive-md/editor` |
| 渲染器样式入口 | `reactive-md/styles.css` | 文档与组块样式，由宿主显式引入 |
| 屏幕样式入口 | `reactive-md/screen.css` | `reactive-md/styles.css` 的别名 |
| 打印样式入口 | `reactive-md/print.css` | 可选的文档打印布局与页边距 |
| 编辑器样式入口 | `reactive-md-editor/styles.css` | 独立编辑器样式，作用域限定在编辑器根节点 |
| 机器可读清单 | [compatibility-manifest.json](https://github.com/yao1145/ReactiveMD/blob/v0.11.1/docs/compatibility/compatibility-manifest.json) | 跨包版本、协议、Demo 候选包、运行时版本与推荐安装组合。格式见 [compatibility-manifest.schema.json](compatibility-manifest.schema.json)，可以用 `npm run compatibility:verify` 校验。 |

当引擎源码版本与编辑器、Demo 使用的引擎版本不同时，清单用 `engine.checkoutVersion` 记录源码版本，用 `engine.version` 记录配对版本。校验脚本对照引擎常量检查源码版本，并对照编辑器、Demo 候选包和锁文件检查配对。

| 编辑器 | 引擎 peer | 配对引擎 |
| --- | --- | --- |
| `0.4.0` | `^0.11.0` | `0.11.0`, `0.11.1` |
| `0.4.0`（仅本地验收重打） | `^0.11.1` | `0.11.1` |
| `0.3.2` | `^0.10.2` | `0.10.2` （候选，未发布） |
| `0.3.1` | `^0.10.0` | `0.10.1` |
| `0.3.0` | `^0.10.0` | `0.10.0` |
| `0.2.1` | `^0.9.2` | `0.9.3` |

成对发布前，从引擎仓库运行 `npm run compatibility:verify`。按清单中的产物先发布引擎，再比对 npm 上的引擎完整性值和编辑器锁定的候选包，随后发布编辑器。

一个包版本只对应一个语法修订。升级包之前，记录应用使用的 `LOCAL_SYNTAX_VERSION`。如果文档源码来自另一个语法修订，保留旧包版本渲染，或按下面的迁移说明改写。`compileLocal(source, options?)` 不提供语法版本参数；宿主可以通过 `options.limits.maxSyntaxNodes` 调整单次编译的语法节点预算，见[本地模式集成](../integration/local-integration-ch.md)。

## 显式源码修订

源码可以在前导区用一行 `<!-- reactive-md: local-draft-4 -->` 声明修订。无指令源码按当前修订读取，不新增警告。显式旧修订（例如 `local-draft-1`、`local-draft-2`、`local-draft-3`）或未知修订会以 `local.version.*` 诊断拒绝，不创建运行时；声明旧修订不会选择旧解析器。格式错误、重复和位置错误的指令同样被拒绝。

在这一指令出现之前构建的读者（包括 `0.3.1`）会把它当作普通注释，不执行这项检查。依赖检查前请先迁移旧文档。`inspectLocalSourceVersion`、`checkLocalUpgrade` 和 `migrateLocalSource` 在编译器之外读取声明，`reactive-md migrate` 对单份源码执行元数据迁移。见[源码修订与迁移](source-versioning-ch.md)。

## 0.x 的兼容规则

- 0.x 次版本可以按弃用政策引入破坏性变更。补丁版本保留已有稳定契约，可以加入兼容的能力和修复。
- [稳定公共 API](api-stability-ch.md) 定义两包的入口、类型和协议范围。
- [弃用与迁移政策](deprecation-ch.md) 定义公告、保留期、移除版本和迁移记录。
- 应用应固定包版本，保留原始 `.reactive.md` 源码，并在升级后用自己的文档和示例重新运行编译与渲染检查。

## 核心语义兼容范围

同一语法修订内，兼容的包更新保留已接受源码的含义：

- 控件的公开值类型、初值规则、同名绑定约束和校验规则保持一致。隐藏控件仍会初始化，再次显示不会自动重置其值。
- 表达式保持严格操作数类型、运算符优先级、短路求值和有限数值规则。局部计算失败不替换有效输入，也不阻止无关内容更新。
- 非法参数写入保留上一次有效状态；多值写入原子提交。面板重置自己的控件与组件状态，依赖这些值的内容同步更新。
- 正文、公式和可视化读取相同的参数值；代码与惰性降级区域保持原文。源码位置仍从 1 开始，按 UTF-16 单元和半开区间定位。
- 渲染内容、控件标签和交互行为属于语义输出；生成的节点/DOM ID、内部 `@` 键、AST 布局、缓存、像素排版和诊断措辞不属于稳定的源码契约。

从 `local-draft-1` 升级到 `local-draft-2` 时，这一承诺适用于通过升级检查的共同语言子集。新增保留名和新激活标签需要人工修改源码；文本长度计数是必须显式接受的兼容例外，清单完成样式属于视觉例外。超出这些已记录例外的语义变化需要新的语法修订与迁移说明。

[历史语料](../../examples/conformance/history/v0.3.1/provenance.json) 保留实际 `v0.3.1` 源码、来源提交和 SHA256。回归测试检查原一致性预期、公开值、非法写入拒绝、初始化、重置和迁移渲染；比较中明确排除内部 ID。

## 破坏性变更与迁移

`0.5.0` 新增 `reactive-md/editor` 入口及其独立样式表；`0.5.1` 新增编辑器视图、主题配色和 HTML 兼容。`local-draft-2`、`component-protocol-1` 和 `reactive-md-theme-1` 保持不变。现有 `reactive-md`、`reactive-md/react` 和 `reactive-md/styles.css` 导入继续有效，为 0.4.x 编写的文档无需迁移。编辑器需要 React 19；历史与渲染边界见[编辑器指南](../integration/editor-ch.md)。

`0.6.1` 将公式展示改为 KaTeX，随包提供 WOFF2 数学字体和用于辅助技术的 MathML。绘图求值与协议修订保持不变。无效公式给出警告，并回退为有界原文。`align` 现在自动按行编号；使用 `align*` 或 `aligned` 可省略自动编号。见[0.6.1 发布说明](../releases/release-0.6.1-ch.md)。

`0.8.0` 将源码编辑器移出引擎包。把 `reactive-md/editor` 替换为 `reactive-md-editor`，`reactive-md/editor/codemirror` 替换为 `reactive-md-editor/codemirror`，并替换对应的 `styles.css` 导入。`reactive-md-editor@0.1.0` 需要单独安装，要求 React 19，并在引擎之后发布。语法 `local-draft-3`、`component-protocol-3`、`reactive-md-theme-1`、`reactive-md-state/v1` 和 `0.7.0` SDK 契约保持不变，文档源码和状态文件无需迁移。新增的编译入口、运行时服务和 Vite 目录发现均为增量能力。见[0.8.0 发布说明](../releases/release-0.8.0-ch.md)。

`0.7.0` 建立 `local-draft-3`，并把组块协议提升为 `component-protocol-3`。`local-draft-3` 新增 `<external>` 只读声明和动态 `min`/`max`/`required` 约束；`component-protocol-3` 新增宿主 inline/container 形态与标量绑定。显式声明 `local-draft-1` 或 `local-draft-2` 的文档会被拒绝，升级前请使用 `reactive-md migrate`；从 `local-draft-2` 迁移时，新激活的 `<external>` 标签会被阻止。编辑器只使用 CM6，移除 `textareaRef` / `getTextarea`，`reactive-md/editor/codemirror` 保留为别名。公开扩展 SDK 随本版本发布。见[0.7.0 发布说明](../releases/release-0.7.0-ch.md)。

`0.6.0` 新增原生 HTML 表格、`align` 与链接 `target`/`rel`、更多数学环境与命令、mhchem 化学式和扩展代码高亮，并把图解改为分层布局。无法解析的原生 HTML 改为按原文回退。`compileLocal` 的返回值只包含普通对象和数组，编辑器新增 `insertText`。语法、组块和主题修订均保持不变，现有导入继续有效。见[0.6.0 发布说明](../releases/release-0.6.0-ch.md)。

`0.5.3` 新增宿主作者工具、统一编译选项、数学降级诊断，以及独立的屏幕与打印样式。现有入口继续有效；需要文档打印布局时显式引入 `reactive-md/print.css`。语法、组块和主题修订均保持不变。见[0.5.3 发布说明](../releases/release-0.5.3-ch.md)。

`0.5.2` 新增可选的宿主组件扩展轴，并把组块协议提升到 `component-protocol-2`。语法修订和主题协议保持不变，现有导入继续有效，为 0.5.x 编写的文档无需迁移。见[0.5.2 发布说明](../releases/release-0.5.2-ch.md)。

`0.4.0` 新增[跨字段校验、数组与生成表格](../reference/local-interaction-syntax-ch.md)：`LocalRuntime.validate()`、可序列化的 `LocalValidation` 规则、数字数组及生成表格。自行实现运行时适配器的宿主需补充 `validate()`，值类型穷举需加入 `number-array`；与 `sum`、`average`、`minOf`、`maxOf` 同名的旧绑定应重命名。

`0.4.0` 新增[命名计算与格式化函数](../reference/local-interaction-syntax-ch.md)。`computed`/`const` 使用现有本地标签形式；新函数名成为保留字，使用本版本前需重命名冲突的输入绑定并同步修改引用。`document.bindings` 和 `initialState` 继续只包含可写控件，快照同时提供成功求值的计算结果。

`0.4.0` 建立 `local-draft-2`。使用受支持 `local-draft-1` 写法的无指令源码继续有效；显式 `local-draft-1` 声明在迁移前会被拒绝。构建新增识别 15 个标签名：十个 `local-draft-2` 组块，以及 `computed`、`const`、`validation`、`data-table`、`column`。以前作为未知标签或普通文字显示的内容现在会解析为组块或声明；字面示例应移入行内代码或代码围栏。开头的 `<theme>` 声明是文档元数据，不计入组块。完整的重命名与升级清单见[0.4.0 发布与迁移](../releases/release-0.4.0-ch.md)。

作者可见的语法变化会建立新的语法修订，例如 `local-draft-4`，并提升次版本、更新 `LOCAL_SYNTAX_VERSION`。核心或 React API 的变化也会记录在变更记录中。项目不自动改写文档正文。`reactive-md migrate` 迁移单份源码的元数据声明，并阻止正文级冲突；升级后由作者或宿主按记录完成其余源码修改。

旧版配置语法不属于 `local-draft-4`。常见替换如下：

| 旧写法 | `local-draft-4` 中的做法 |
| --- | --- |
| `:::card`、`:::row` 等 directive | `<card>`、`<grid>` 等标签 |
| YAML `state:` 声明参数 | 控件上的 `bind` 与 `initial` |
| YAML `computed:` | 正文中的 `{{ 表达式 }}` |
| `actions:`、按钮动作、`on-*` 事件 | 没有等价入口；使用组件自带的交互和面板重置 |
| `data:` 或外部接口数据 | 直接写在正文的 Markdown 表格；参数由控件声明 |
| 持久化运行状态 | 宿主保存原始源码；公开参数还可以导出为经过校验的 `reactive-md-state/v1` 文件。该文件绑定源码摘要、语法修订和完整公开参数集合，不是文档格式。 |

## 持久化什么

持久化原始 `.reactive.md` 源码。`reactive-md-state/v1` 文件可以为同一源码和语法修订保存公开参数值；摘要、修订或参数集合不一致时会拒绝整个文件。迁移会改变源码摘要，迁移后应重新导出状态文件；迁移不会改写状态文件。不要持久化 `LocalDocument`、`LocalNode`、`node.id`、`initialState`、`LocalSnapshot` 或内部 `@` 运行时键：它们属于当前运行时对象，跨版本不保证结构，也不保证字段含义。`node.id` 在源码变化后会重新生成。诊断中的行号、列号和偏移量用于定位当前源码，不是稳定的持久化标识。

## 诊断契约

`Diagnostic` 包含 `code`、`message`、`severity`、`range`、`line` 和 `column`。诊断可附带 `phase`、`recoverable` 和结构化 `details`。宿主可以用 `recoverable` 判断当前操作能否继续。

- `line` 和 `column` 从 1 开始；列和 `range` 均按原始源码的 UTF-16 代码单元计数，范围为半开区间。
- `line`、`column` 和 `range` 可以用于程序定位和编辑器跳转。
- `code` 是字符串标识，例如 `local.type`、`expression-type`、`latex-plot-range`。同一 0.x minor 系列内，现有诊断码的含义保持稳定；可以新增码，删除、改名或改变含义须在新 minor 版本中说明迁移。
- `message` 是默认英文显示文本，使用 `formatLocalDiagnostic(diagnostic, 'zh')` 可取得中文。文案可以改进；不要解析 message 或按完整文本做业务判断。语言切换保留机器字段。
- `severity` 为 `warning` 或 `error`。结构完整的未知标签保留源码并给出降级警告，编译仍可成功；脚注正常排版。编译错误会让 `result.ok` 为 `false` 并停用预览。运行时局部错误只影响对应内容。

完整规则和资源单位见[诊断与计数规则](../reference/diagnostics-counting-ch.md)。

## 平台与运行环境

[支持矩阵](support-matrix-ch.md)是这些环境的权威状态与验证页面。

| 环境 | 当前状态 |
| --- | --- |
| Node.js 22.x | 开发和 Node 端消费的最低版本为 22.12.0；已在本地 22.17.0 验证 |
| Node.js 24.x | 声明支持；发布前在 Node 24 环境运行版本检查 |
| ESM | 唯一模块格式；不提供 CommonJS 入口 |
| React 19 | `reactive-md/react` 和独立的 `reactive-md-editor` 包的要求；核心入口不依赖 React |
| Vite 8 | `reactive-md` 的可选 peer，仅在使用的 `reactive-md/vite` 时需要 |
| Playwright Chromium | 内置浏览器检查可用；不在当前已验证集合内 |
| Google Chrome | 引擎浏览器 fixture 已通过本机 Chrome 渠道在本地验证 |
| Microsoft Edge（Chromium 内核） | 引擎浏览器 fixture 已通过本机 Edge 渠道在本地验证 |
| Playwright Firefox、WebKit | 引擎浏览器 fixture 可在本地运行，不在当前已验证集合内 |
| Apple 设备上的 Safari | 实机测试与 Playwright WebKit 引擎验证分开进行 |
| 可分享状态格式 | `reactive-md-state/v1`：公开参数、语法版本与源码摘要；见[可分享文档](../integration/shareable-export-ch.md) |
| 单文件 HTML 格式 | `reactive-md-html/v1`：交互或静态导出；仅交互模式内嵌独立运行时 |
| SSR 静态渲染 | `react-dom/server` 静态渲染由 packed 检查覆盖。编辑器入口没有顶层 DOM 访问，可在服务端导入和渲染；编辑交互在客户端运行 |
| 交互式单文件 HTML 启动 | 导出的 `reactive-md-html/v1` 文件可离线启动内联运行时并响应交互；Demo 冒烟检查已在 Microsoft Edge 中验证。通用宿主水合不在支持范围内 |
| 引擎 Worker | `LocalCompileScheduler` 与 `LocalCompileWorker` 由引擎 Worker 单元测试套件覆盖 |
| 编辑器分析 Worker | 打包消费者检查产出的分析 Worker 资源及导入；浏览器行为见上方浏览器各行 |

Node 端消费指在 Node 中导入 `reactive-md`、调用 `compileLocal` 和 `createLocalRuntime`，不需要 DOM。React 渲染要求浏览器环境或宿主自行处理服务端输出。

语言范围见[语法规范](../reference/local-interaction-syntax-ch.md)，安全边界与宿主责任见[安全策略](../../SECURITY-ch.md)。


当前语法修订的完整规则见[本地交互语法规范](../reference/local-interaction-syntax-ch.md)，升级清单见[0.4.0 发布与迁移](../releases/release-0.4.0-ch.md)。`0.11.1` 使用 `latest` 渠道。
