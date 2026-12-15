# ReactiveMD 0.11.2

**中文** · [English](release-0.11.2-en.md)

这是 0.11.1 的补丁，减少了两段链路中的开销：编辑文档到预览，以及大型交互文档从收到预览数据到完成布局。

- Wasm 前端保留 Rust 块解析记录，把边界可确认的复杂区域交给共享解析器。解析边界不明确时，仍使用完整解析路径。
- 普通文本等字面量编辑可复用宏展开前的语法结果。向 `LocalCompileScheduler` 提供 `onPreview` 回调的宿主与兼容 Worker 可先显示文档，再接收同一修订的作者分析。
- 长文预览复用未受影响的渲染区间，并可推迟合适的屏外交互组件布局。图表和图库通过尺寸通知读取容器大小，减少强制同步测量。

如果使用内置作者分析 Worker，请搭配对应的引擎和编辑器：

```sh
npm install reactive-md@0.11.2 reactive-md-editor@0.4.1 react@^19.0.0 react-dom@^19.0.0
```

页面与 Worker 资源应一起部署。升级引擎后，重新生成预编译文档与独立 HTML。语法修订仍是 `local-draft-4`。从 0.11.0 升级时，也请参阅 [0.11.1 迁移说明](release-0.11.1-ch.md)。

收益因文档与交互而异。大型文档的布局对照有改善，跨块编辑与立即按键的延迟仍没有达到验收目标。具体路径见[编译器与 Worker 接入](../integration/compiler-ch.md)和[渐进式渲染](../integration/progressive-precompiled-ch.md)。
