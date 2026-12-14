# 一份报价，四种接入方式

[English](p4-consumers-en.md) · [示例源码](../../examples/p4-consumers/)

单价 200，优惠 15% 时，行内表达式和派生值 `total` 都显示 **170**。把优惠调到 20%，两处应同时变成 **160**。无脚本页面保留导出时的结果。

独立示例保留 0.11.0 锁文件作为升级基线。复现后可执行 `npm install --save-exact --strict-peer-deps reactive-md@0.11.1`，提交更新后的锁文件。私有选择器需要本地构建。

## 从空目录运行

把 [examples/p4-consumers](../../examples/p4-consumers/) 的内容复制到仓库外的空目录。用 Node.js 22.12 以上版本和 npm 执行：

```sh
npm ci --strict-peer-deps
npm ls --all
npm run build
npx playwright install chromium firefox webkit
npm test
npm run preview
```

打开终端给出的 `/guides/quote/` 地址。只检查一个浏览器可用 `npm test -- chromium`。构建使用公开包入口和安装到本项目的 CLI。测试直接读取生产文件，浏览器版本、Worker 和 Wasm 请求路径、订阅与卸载计数写入 `dist/consumer-check.json`。

锁文件固定 `reactive-md@0.11.0`、`reactive-md-editor@0.4.0`、React 与 React DOM 19.3.1、Vite 8.3.5 和 Playwright Test 1.64.1。Editor 要求 `reactive-md@^0.11.0`，React 与 React DOM 的兼容范围均为 `^19.0.0`。引擎将 Vite 声明为可选 peer（`^8.0.0`），本例用它构建。遇到 Hook 报错或类型不一致，先运行 `npm ls reactive-md react react-dom`，按兼容范围消除重复实例。

## 四条路径如何验收

| 打开 | 实现与验收 |
| --- | --- |
| [浏览器 ESM](../../examples/p4-consumers/browser/main.js) | `LocalCompileScheduler` 启动[模块 Worker](../../examples/p4-consumers/browser/worker.js)。Vite 按部署前缀输出 `reactive-md/compiler/v3.wasm?url`，服务器应返回 `application/wasm`。页面显示运行位置和后端。CSP 禁用 Wasm、资源缺失或摘要不符时，Worker 改用 JS。禁用 Worker 时主线程编译，同时禁用 Wasm 时主线程改用 JS。每种情况都要得到 170 → 160。 |
| [React 与 Editor](../../examples/p4-consumers/editor/main.jsx) | 在 A 快速输入，拖动滑块后保存，再打开 B。两份文档独立保存源码和公开参数。切回 A 或刷新页面应恢复保存的值。关闭时卸载 CodeMirror 和预览，私有 Worker 数量归零。 |
| [SSR 与接管](../../examples/p4-consumers/ssr/view.mjs) | [服务端](../../examples/p4-consumers/build.mjs)为每次渲染创建运行时，输出后释放。[客户端](../../examples/p4-consumers/ssr/hydrate.js)使用相同的源码和 ID 前缀。测试对照无脚本首屏文字，检查 React 保留原有文章节点，运行时只注册一次订阅，关闭后归零。 |
| [静态站点与离线 HTML](../../examples/p4-consumers/package.json) | `npm run export` 用 CLI 两次读取 `dist/quote.reactive.md`。`static.html` 不含脚本。`offline.html` 可直接双击：无脚本时能读首屏，启用脚本后从预编译文档恢复交互。测试用两个全新离线上下文分别打开文件并操作滑块，要求 HTTP(S) 请求数为零。 |

改部署目录时，同步修改 `build.mjs` 的 base、预览命令和测试路径前缀。Worker 返回 404 时，检查服务器的子目录映射、带散列的资源文件和响应类型。

## 核验 npm 发布包和本地候选

装好 Playwright 浏览器后，在引擎仓库执行：

```sh
node scripts/verify-p4-consumers.mjs
node scripts/verify-p4-consumers.mjs --engine path/engine.tgz --editor path/editor.tgz
node scripts/verify-p4-consumers.mjs --engine path/engine.tgz --editor path/editor.tgz --functions --selector path/selector.tgz
```

最后一条命令需要 P4 引擎和用该引擎构建的[折扣选择器](../../examples/p4-discount-selector/)。`--functions` 在项目副本中切换到[双参数折扣函数](../../examples/p4-consumers/extras/functions.mjs)。各宿主分别协商声明，CLI 通过 `--document-expressions` 读取已序列化的协商结果 `dist/declarations.json`。协议不受支持时构建失败，避免悄悄换回普通公式。

`--selector` 在预览首页增加[插件编辑页](../../examples/p4-consumers/extras/selector/main.jsx)。编辑报价，选择 **20%**，再对比上次优惠。点击 **Save source** 下载草稿。该文件只保存源码，不含读者的临时操作。把它放到脚本输出项目的 `dist/selector.reactive.md`，运行 `npm run export:selector`。CLI 从 `selector/plugin/` 发现预设，生成 `dist/selector-static.html` 和 `dist/selector-interactive.html`。缺少预设时，编译器会报告标签未注册。测试为每种浏览器输入独立标记，重新下载和导出，断网核对编辑内容与计算值。

离线文件中的插件和主题诊断使用相对项目根目录的路径，保留子目录并统一用 `/` 分隔。应用、热更新、模块加载和文件监听仍使用实际路径。验收会把同一份草稿和插件放到另一个含中文和空格的目录重新导出，逐字节比较两份静态和交互 HTML，检查其中没有打包机的项目路径，再断网验证新目录中的报价。

[验收脚本](../../scripts/verify-p4-consumers.mjs)会输出新建项目的目录。发布版核对 npm 包的 SHA-256，并原样使用已提交的锁文件。候选版将两个包复制为带内容摘要的文件，在新项目生成独立锁文件，再严格安装。两条路径都检查锁文件、安装树完整性、实例唯一性和公开入口的字节。查看目录中的 `consumer-result.json` 和各步日志。`--install-only` 和 `--browser chromium` 分别只检查安装或单个浏览器。Playwright WebKit 与真机 Safari 单独记录。
