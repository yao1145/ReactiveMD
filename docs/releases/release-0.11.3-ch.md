# ReactiveMD 0.11.3

**中文** · [English](release-0.11.3-en.md)

本补丁基于 0.11.2，修复局部语法回退时的 Wasm 混合解析，并减少首次渲染与图解显示的开销。

- Wasm 混合修订把独立区间交给共享语法时，保留其余块的 Rust 记录；独立原生 HTML 同样适用。Wasm ABI 为 9，内嵌模块与外置资产随引擎包一起更新。会话统计提供 `wasm.fallbackRegions` 与 `fallbackCodeUnits`；被拒绝的 Wasm 候选可报告 `syntaxFallback`。
- 有序图解使用内置有序布局，不加载 ELK；分层图解按需加载 ELK 分块。
- 首次渲染单遍投影锚点与脚注，跳过未使用的锚点元数据。长文档对标题、列表、正文与交互块更早启用屏外收纳，同时保留原生查找、焦点和打印。
- 围栏代码高亮可通过新增的 `reactive-md/react/code-highlights` 入口在 Worker 中预先准备（`prepareLocalCodeHighlights` 与 `acceptLocalCodeHighlights`）。未收到提示的视图继续走同步路径。
- 配套编辑器为 0.4.2，声明引擎 peer `^0.11.3`，使用 0.11.3 构建分析 Worker，并减少初始挂载的同步工作与源码坐标查找。

使用捆绑作者分析 Worker 时，请安装匹配的引擎和编辑器：

```sh
npm install reactive-md@0.11.3 reactive-md-editor@0.4.2 react@^19.0.0 react-dom@^19.0.0
```

页面与 Worker 资源需一起部署。用不同引擎包构建过的预编译文档与 standalone HTML 需要重建。语法修订仍为 `local-draft-4`，SDK 契约仍为 `0.7.0`，组块与主题协议不变。上一版本说明见 [0.11.2 发布说明](release-0.11.2-ch.md)。适用路径见[编译器与 Worker 接入](../integration/compiler-ch.md)、[首屏渐进渲染与预编译文档](../integration/progressive-precompiled-ch.md)和[公开接口参考](../reference/public-api-ch.md)。
