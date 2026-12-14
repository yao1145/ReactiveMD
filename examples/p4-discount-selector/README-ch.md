# 折扣选择器

[English](README.md)

在 React 19 项目中安装两个匹配的本地包。这个私有示例未发布到 npm。

```sh
npm install --strict-peer-deps react@19 react-dom@19 ./reactive-md-0.11.0.tgz ./reactive-md-discount-selector-0.1.0.tgz
```

```tsx
import { createReactHost, LocalReactiveDocument } from 'reactive-md/react';
import discountPreset from 'reactive-md-discount-selector/react';
import 'reactive-md/styles.css';

const host = createReactHost({ presets: ['default', discountPreset] });
const source = [
  '<number bind="price" label="Price" initial="200">',
  '<discount-selector bind="rate" label="Rate" state-key="quote" initial="15">',
  '<computed name="total" value="{{ price * (1 - rate / 100) }}">',
  'Total: {{ total }}',
].join('\n\n');

export function Quote() {
  return <LocalReactiveDocument source={source} reactConfig={host.reactConfig}
    stableComponentKeys />;
}
```

选择 **20%**，总价从 170 变为 160。再选 **对比 · 15%**，恢复到 170。当前折扣由数值绑定管理，独立状态只记录上一次折扣和修改次数。每个选择器都要有稳定、唯一的 `state-key`；切换文档时提供不同的 `documentId`。

默认导出的预设和具名导出的 `discountSelector` 只包含数据。向 Worker 传递组装好的配置，只有宿主导入 `/react`。SSR、浏览器接管和离线构建要注册同一预设。静态页面显示折扣值，离线交互页需要包含该预设的宿主包，默认通用包无法执行自定义渲染器。

本例从 `reactive-md init preset` 脚手架改写。在本目录安装 P4 候选引擎包和 React 依赖，再运行 `npm run check`、`npm pack`。P4 的状态钩子能把版本 1 的整数折扣迁移为版本 2 的历史记录，保存时才写回。原版 0.11.0 能运行打好的包，但会跳过旧状态，也不提供生命周期观察接口。版本不兼容或数据损坏时，对比记录从空白开始。
