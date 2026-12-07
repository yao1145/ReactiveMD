# 统一增量编译器 V2

V1 参考提交为 `b87d44afbeac1b5bac7631c07c4f69ea7d24c4cc`，包含两项 Markdown 快路径优化。V2 工作树的实验入口为 `src/local/compiler-v2/compiler.ts`。`compileV2` 编译完整文档，`createCompilerV2Session` 接收同一文档的 UTF-16 替换编辑。两者返回编译结果和解析工作量，遇到待迁移语法时返回位置与原因。

## 文本、语法与输出

`SourceText` 用持久化分块树保存源文本。块解析器沿分块游标逐行处理正文，直接将行内标记、表达式、数学和组件语法生成 Green Node。行内解析器在扫描中跳过普通字符段，遇到格式标记后启动对应的分派。块、组件和部分原生 HTML 共用当前源文本与行游标。

Green Block 以带字符宽度的平衡序列保存，节点位置相对于所属块。编辑从受影响块的前一个安全检查点开始。解析到达映射后的旧块边界时，如果容器栈已回到根级且剩余源码由编辑契约保证相同，就复用旧后缀。检查点查找与树拼接的成本为 `O(log b)`，向前对齐旧边界和重解析的工作随改动范围增加。矩形 GFM 表格的数据行各自持有检查点。同一行内的列数不变时只重解析该行，表头和其余行继续共享。

IR 发布时再投影绝对范围和 V1 的节点 ID。纯 Markdown 的语法事实足以确定空依赖记录，可以直接发布。带组件、表达式等语义节点的文档通过共享语义管线。依赖收集复用已编译的表达式和数学式，编辑会话也复用属性和绑定检查。块级语法事实标明何时需要处理作者样式和移除声明，语义管线可以跳过无关的整树遍历。只改孤立段落或标题时，如果没有导航或带源码范围的语义元数据受影响，就保留上一版语义结果。当前公共 IR 仍是平坦的序列化对象，发布绝对坐标的成本随节点数增加。全局反向依赖图和按受影响依赖重跑语义是下一阶段的工作。

## 验收和剖析

`tests/compiler-v2-differential.test.ts` 对比完整编译结果，包括诊断、恢复记录、节点 ID、依赖和源范围。`tests/compiler-v2-incremental.test.ts` 对比同一修订的全文与增量输出，并检查长文档局部编辑的重扫范围。V2 覆盖到的语法必须通过精确差分。复杂 Markdown 容器、引用和脚注、原生 HTML、版本声明、流式与容错场景逐项迁移。

冷、热基准从指定 V1 checkout 和当前 V2 checkout 分别构建 Node 入口。冷样本分开记录新进程的导入与首次编译。热样本在会话中反复回放相同编辑，发布结果计入用时。扩展集包括 600 节混合文档和 1,000 行交互表格。

```powershell
npm test -- tests/compiler-v2-differential.test.ts tests/compiler-v2-incremental.test.ts
node scripts/benchmark-compiler-v2.mjs --stress '--baseline-root=D:/path/to/v1-checkout'
```

## 默认 React 视图的全链路基准

实验入口 `LocalReactiveDocumentV2` 将共享 V2 会话接入既有的文档视图和运行时。平铺数值控件和普通面板内的独立数值控件支持标签快路径，保留已验证的绑定元数据，只通知包含变更的根块更新。孤立标题编辑也可沿用运行时状态。默认滑块、数字输入和面板随入口加载，其余默认组件在浏览器中按需加载。V2 暂未迁移的语法由同一视图的兼容会话处理。

浏览器基准使用生产构建，分别记录入口模块加载、从源码到目标 DOM 提交、从源码到提交后的第二个动画帧。用例核对控件数量、可访问标签、键盘交互和编辑后的状态保留。`--mode=direct` 还分别记录编译、运行时接入和 React 提交。这组测量与纯编译基准的数字分别解读。

```powershell
node scripts/benchmark-compiler-render-v2.mjs '--baseline-root=D:/path/to/v1-checkout' --samples=5 --edits=7
node scripts/benchmark-compiler-render-v2.mjs '--baseline-root=D:/path/to/v1-checkout' --cases=nested-controls-1000
```

比较两版 V2 的渲染时，使用 `--baseline-version=v2 --mode=post-compile`。这个模式预先编译每个修订，单独计时运行时接入、React 提交及浏览器样式与布局。报告分别列出首屏和完整 DOM 的就绪时间。长文档中的默认滑块保留完整 DOM，浏览器可以跳过屏外滑轨的布局。用 `--layout=complete` 可在两版中关闭这项浏览器优化。

转正前按同一语料验证 V2 与 V1 的 IR、渲染输出和交互等价。性能目标以具体场景的端到端时间验收。
