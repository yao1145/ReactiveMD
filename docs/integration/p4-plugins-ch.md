# 用折扣选择器验证有状态插件

**中文** · [English](p4-plugins-en.md)

先运行[折扣选择器](../../examples/p4-discount-selector/README-ch.md)。单价 200、折扣 15% 时总价为 170。点 20% 后总价变成 160，点「对比 · 15%」后回到 170。把示例带到自己的项目时，用同版候选引擎和本地插件包。插件没有发布到 npm。已发布的 0.11.0 能渲染打包后的选择器，但没有下文新增的类型推导、迁移和生命周期观察能力。版本号相同时请核对归档摘要。

## 编译器和宿主各管什么

- [组件声明](../../examples/p4-discount-selector/src/definition.ts)使用 `reactive-md/sdk`。用 `as const satisfies LocalComponentDefinition['props']` 声明属性，再调用 `defineLocalComponent<typeof props>(...)`。这样 `defineReactComponent` 可以推导属性名、标量和枚举值；动态求值失败仍可能返回空值。普通声明可以继续用原来的宽类型。
- 包根导出语义预设。Worker 接收组装后的纯数据 `host.config`。React 宿主导入 `/react` 预设，用 `createReactHost({ presets: ['default', preset] })` 生成 `reactConfig`。服务、回调和 React 代码留在宿主。SSR 与客户端注册相同预设，静态导出显示当前比例；交互式离线导出必须在构建时包含插件实现。
- 数值绑定保存当前百分比（0～100 整数）。组件只保存上次百分比和修改次数。每份文档使用独立 `documentId`，每个组件使用唯一而稳定的 `state-key`，重排时开启 `stableComponentKeys`。不要把节点位置当作身份。重复键不读取共享历史；删除后原回调不能再写。

## 迁移和观察

`useComponentState` 先核对组件身份，再比较状态版本。版本是非负整数。示例把旧版整数迁移为 `{ previous, changes: 1 }`。只允许升级，迁移后还要通过 `validate`。返回 `undefined`、抛错、未来版本或损坏数据都会重新初始化。渲染和 SSR 都不回写；只有显式 `save` 或启用 `autoSave` 后的更新才保存。

给 `createDiscountSelector` 传入观察函数即可接收 `initialized`、`restored`、`migrated`、`retained` 和 `released` 事件。事件只说明原因和版本，不含源码、键或存档。开发环境 StrictMode 会重放挂载和清理，所以 `released` 表示一次 effect 清理，不等于用户删除。组件卸载或切换版本后，旧保存函数返回 `local.runtime.state.stale-handle`。宿主注入的服务由宿主释放。

## 从本地源码复测

在已安装依赖和 Playwright 浏览器的引擎目录运行。已有 `artifacts/` 时跳过建目录。

```sh
mkdir artifacts
npm run build
npm pack --ignore-scripts --pack-destination artifacts
cd examples/p4-discount-selector
npm install --no-save --package-lock=false --strict-peer-deps --ignore-scripts ../../artifacts/reactive-md-0.11.0.tgz react@19.3.1 react-dom@19.3.1
npm run check
npm pack --ignore-scripts --pack-destination ../../artifacts
cd ../..
node scripts/verify-p4-plugins.mjs artifacts/reactive-md-0.11.0.tgz artifacts/reactive-md-discount-selector-0.1.0.tgz
```

脚本在独立目录严格安装两份归档，比较 JS、Wasm 和真实 Worker 的文档、诊断和作者分析，并检查无脚本内容、接管、重排、重复键、删除恢复、跨文档切换与 StrictMode。结果见 `artifacts/p4-plugins/report.json`。

要追加长会话测试，把下方示例路径改为已经严格安装同一引擎归档且保留锁文件的消费项目。长文使用有限的重命名、错误和恢复输入，与各自独立的 JS 结果逐次比较。浏览器的 10,000 次版本切换单列，不算作源码编辑。汇总只分析第 5,000～10,000 次操作间主动 GC 后的堆内存，不能代替真人使用或设备测试。

```powershell
$env:RMD_SELECTOR_EDITS = '10000'
node --expose-gc scripts/verify-p4-plugins.mjs artifacts/reactive-md-0.11.0.tgz artifacts/reactive-md-discount-selector-0.1.0.tgz
$env:RMD_V3_CONSUMER = (Resolve-Path ../installed-consumer).Path
node scripts/verify-compiler-stability.mjs artifacts/p4-soak lifecycle churn distinct repeat browser shift long
node scripts/summarize-p4-soak.mjs artifacts/p4-soak artifacts/p4-plugins/report.json artifacts/reactive-md-0.11.0.tgz
```
