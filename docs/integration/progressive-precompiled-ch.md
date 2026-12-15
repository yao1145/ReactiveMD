# 首屏渐进渲染与预编译文档

**中文** · [English](progressive-precompiled-en.md)

两项功能可以分开用。前者改变浏览器挂载 React 根块的顺序，后者让受信任的构建产物跳过同一快照的编译。两者都使用现有公开 IR，不改变 RMD 语法，也不把 Wasm 记录区、会话检查点或用户的运行时状态写进文件。

## 在预览中启用首屏优先

```tsx
<LocalDocumentView document={document} runtime={runtime} progressive />
<LocalReactiveDocument source={source} progressive />
```

默认关闭。交互式客户端首次打开超过 48 个根块的文档时，先用完整 IR 的绑定和计算声明建立索引。按视口高度、组件和容器子项数估算首屏，并补齐所读控件的跨页依赖。遇到无法判定的读取，直接挂载全文。单个超大容器内部不拆分。首次打开未知源码仍要先编译整个文档。

空白区域暂按每块 52 px 留位。首屏有机会绘制后，React 在可中断的后台更新中一次挂载剩余内容。若空白区域进入视口，IntersectionObserver 会触发立即展开。已挂载的控件保持原键和运行时。文内锚点、Tab、打印前以及源文档编辑会展开全文。宿主目录定位应先执行 `article.dispatchEvent(new Event('rmd:reveal'))`，然后重新查找目标、测量位置。静态、SSR、接管和 staticFirst 保持完整输出。离线导出从完整文档生成，不能截取尚未补齐的预览 DOM。

## 生成与读取 .rmdc

```ts
import { compileLocal, readLocalPrecompiled, serializeLocalPrecompiled } from 'reactive-md';

const result = compileLocal(source, options);
if (result.ok) {
  const file = await serializeLocalPrecompiled(result, options);
  const read = await readLocalPrecompiled(file, source, options);
  const ready = read.ok ? read.result : compileLocal(source, options);
}
```

文件为 UTF-8，第一行是 JSON 头，换行后是成功的最终编译结果，包括源码、节点、绑定、诊断和恢复信息。格式 `reactive-md-ir/v1` 要求引擎版本与语法版本完全相同。源码（按 JSON 字符串编码，保留孤立代理）、编译选项、组件注册表和正文分别校验 SHA-256。读取时再检查组件契约与能力上限。文件上限为 32 Mi 个 UTF-16 码元，头部上限为 2048 个码元。需要 Web Crypto。校验和不能证明来源，只读自己构建或通过独立完整性校验的文件，勿把用户上传的 IR 当作受信任代码。

`startLocalCompileWorker(undefined, { loadPrecompiled })` 的回调接收文档 ID、源码和 AbortSignal，返回受信任的文件文本或 undefined。每个文档上下文仅在首次完整请求且省略阶段或显式指定 `sourcePhase: 'final'` 时尝试读取。流式请求不会恢复预编译文件。文件缺失、超时、损坏、版本或配置不匹配时，从源码编译；重新构建站点时生成新文件。命中后仍可进行作者分析和增量编辑。命中的 `metrics.precompiledMs` 单独计时，`compileMs = 0`，不能计入冷编译速度。
