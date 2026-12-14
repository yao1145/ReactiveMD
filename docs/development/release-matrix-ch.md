# 三仓候选包验收

**中文** · [English](release-matrix-en.md)

在可信的 ReactiveMD 仓库中执行。需要 Node.js 22.12+、npm、Git、tar、带 `wasm32-unknown-unknown` 目标的 Rust 工具链，以及 Playwright Chromium、Firefox、WebKit 和 PDF 测试的浏览器。依赖均已缓存时可设置 `npm_config_offline=true`。

```sh
node scripts/verify-release-matrix.mjs --prepare . ../ReactiveMD-Editor ../ReactiveMD-Demo
node scripts/verify-release-matrix.mjs . ../ReactiveMD-Editor ../ReactiveMD-Demo
```

两次运行之间须先移交候选文件。脚本锁定每个仓库的 HEAD 和 Git 树，只在输出的临时目录内构建，不含未提交文件，不发布或部署。

1. **准备。** 先更新三个仓库中的版本、协议及测试要求。`--prepare` 在快照中构建引擎，用其打包文件构建 Editor 与私有示例，再生成 Demo 的锁文件。对照 `pins.json` 审查、复制 Editor 和 Demo 的新 `vendor/` 文件、`package.json`、`package-lock.json`、更新的许可清单。更新 Demo 清单文档和引擎 `docs/compatibility/compatibility-manifest.json` 的版本与完整散列。该清单不进入 npm 包；其他打包内容变动后须重新准备。提交后再验收。`staged-only` 不代表发布通过。
2. **验收。** 不带参数开关重跑。三仓均执行 `npm ci --strict-peer-deps` 和 `npm ls --all`，不得先重锁。重建的六个包应逐字节匹配已提交的候选，锁文件与安装树须一致。验收覆盖引擎、Editor、Demo 的检查与构建，Rust 和公开 API 差分，默认与显式 Worker、无 Worker、Wasm 不可用、预编译恢复、浏览器交互、SSR 接管、无脚本静态输出、CLI、PDF 及离线导出。浏览器测试不等于真机或原生 Safari 验证。

完整验收还会生成 `release-package/`，内含实测的引擎压缩包、`package-verification.json`（必需检查、提交、树与散列）和 `release-manifest.json`。仅将这三份文件附到对应版本的 GitHub Release。发布工作流从同一版本标签运行，检出参数指向相同提交。缺少检查项、归档字节变化或同名版本与注册表不一致时，工作流拒绝继续。发布时不再打包。

`inputs.json` 记录提交、Git 树和工具版本。检查各步骤日志、`consumer-gate.json` 和 `result.json`；只有默认模式全部通过才会产生 `verified`。用相同系统环境和工具链复验 npm 包字节。若两次构建不同，先检查差异，不要通过替换正式锁文件或关闭 peer 检查来掩盖。

## React 19 与私有示例

Mafs 0.21 的默认导入要求 `use-resize-observer@^9`，其中 9.1.0 的 React peer 只到 18。官方 10.0.0 支持 React 19，但改为具名导出。`scripts/mafs-resize` 是仅供构建使用的私有导入适配器。升级 Mafs 后应重新核查并移除它。引擎将图表实现打进产物；独立的生产安装使用 `--omit=dev`，检查 React 实例唯一、不安装桥接包，并实际测试宽窄切换与指针跟踪。

2048、Tetris、科幻主题和折扣选择器来自本次引擎提交的 `examples/`。新版私有包只声明本次受测的引擎版本，旧包不改写。游戏还须通过交互、静态、SSR 与离线测试。

## P4 独立消费项目

矩阵在快照旁创建两个[报价项目](../integration/p4-consumers-ch.md)，都严格安装候选包。`p4-arithmetic` 使用原始公式；`p4-functions-selector` 使用协商后的双参数函数，另安装折扣选择器预设。每个浏览器分别下载实际编辑过的源码，安装到项目的 CLI 用该文件生成静态与交互版，再断网打开验收。各项目保留 `consumer-result.json`、`dist/consumer-check.json` 和 `package-lock.json`。运行 `node scripts/verify-p4-consumers.mjs` 可单独核对 npm 已发布版，候选矩阵本身可使用预热的 npm 缓存。

复测 P3 冷启动时，两个独立项目的锁文件分别指向对应的 tarball。将已核验的 npm 包传回验收脚本，使用 `--engine`、`--editor` 和 `--install-only` 生成本地包基线。对照项目使用候选的 `p4-arithmetic`。在空闲机器上运行：

```sh
node scripts/benchmark-sdk-cold.mjs baseline p4-arithmetic cold.json 21 --p4-notebook
```

50,416 字符的实验笔记使用固定源码摘要。每种模式交替执行 21 对样本。默认 `total` 从导入计到首次返回结果，预热后单列 `compile`。报告保留 P25/P50/P75/P95 和原始样本。组内对照完整结果，跨入口对照整份 IR、诊断和恢复记录。

## 核对已安装的候选

```sh
node scripts/verify-consumer-candidates.mjs engine.tgz editor.tgz ../ReactiveMD-Editor ../ReactiveMD-Demo
```

先构建引擎并安装两个消费端。此只读命令检查包名、版本、文件名、SHA-256、npm SHA-512、锁文件、重复实例、公开入口及夹具资源。退出码 0 为通过，1 为产物或依赖不一致，2 为仍有不兼容的引擎 peer。
