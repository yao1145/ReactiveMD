# ReactiveMD 0.10.0

**中文** · [English](release-0.10.0-en.md)

从 npm 安装 `reactive-md@0.10.0`：

```sh
npm install reactive-md@0.10.0
```

0.10.0 功能版本发布说明（2026-12-01）。

## 重点

### local-draft-4 与迁移

引擎现在接受 `local-draft-4` 源码。原生 Markdown 数据集、`<else>` 分支、新的表达式辅助函数与数组变换都属于这一修订。声明 `local-draft-3` 的源码必须先运行 `reactive-md migrate`，该引擎才接受；迁移会在源码位置报告每个新激活的 `<else>` 与 `<dataset>` 标签。draft-4 的辅助函数与变换名称仍可作为绑定和声明名使用，名称后接 `(` 表示调用形式。

### 条件 else 分支

同一容器内的 `<else>` 与 `<if>` 成对。它必须直接跟在 `<if>` 之后；注释和空行可以隔开，一个 `<if>` 最多配一个 `<else>`。交互与静态输出都会渲染两个分支，分支对保持共享绑定与状态一致。

### 表达式辅助函数与有界变换

`??` 只在左侧为 null 时返回右侧，因此 `0`、`false` 与空字符串会直接通过。新增辅助函数覆盖数字与字符串转换、集合（`join`、`range`、`split`）、日期（`dateAdd`、`formatDate`）与空文本（`ifBlank`）；`round` 接受可选小数位。`filter`、`map` 与 `sortBy` 派生数组，表达式内可使用 `item` 与 `index`。每个表达式受以下限制：数组 10,000 项，条件、投影或键求值 50,000 次，嵌套三层变换，字符串数组预算 100,000 个 UTF-16 单元。

### 生成数据视图与动态选项

`chart` 通过 `rows` 从数组读取 `<column>` 子节点，与 `data-table` 生成行的方式一致。生成单元格与图表读数使用列的 `format`、`digits`、`currency` 和 `locale`；静态 Markdown 表格单元格与图表坐标轴保持纯文本显示。`data-table` 新增 `searchable`、`sortable`、`page-size`、`bind` 与 `initial`。选择控件接受 `options="{{ expression }}"` 传入字符串数组；数组替代 `<option>` 子节点，同时提供值与标签。

### data-table 汇总与对齐

数值列接受 `summary="sum"` 或 `summary="average"`，表尾按列格式显示。`align` 设置表格或列对齐，`row-align` 用 `item` 与 `index` 为每个正文行选择对齐，静态 `empty` 替换默认空表提示。

### 交互宏

文档声明 `<!-- reactive-md: local-draft-4 + macros -->`，用 `<macro name="…" params="…" outputs="…">` 定义可复用的控件组。`<use macro="…">` 调用可以出现在定义之前。参数接受静态文本或一个完整表达式，输出通过 `bind-<output>` 映射到调用方绑定，嵌套调用在父作用域读取参数。每个实例拥有自己的绑定；Panel 重置恢复该子树。上限为 50 个宏、每个宏 20 个参数与 20 个输出、200 个实例和八层嵌套。

### 行内排版与作用域字体

`<text>` 接受主题档位或像素的 `size`，以及主题令牌或已注册别名的 `font`。宿主用 `defineLocalFont` 与 `createReactHost({ fonts })` 注册别名；主题通过 `defineLocalTheme` 或 `theme.json` 添加别名，目录加载器会内联相对字体文件。同名时主题别名优先于宿主别名。

## 兼容性

本版本发布 `local-draft-4`，属于破坏性语法变更。请迁移 draft-3 源码，并在迁移后重新导出状态文件，以更新源码摘要；状态协议仍为 `reactive-md-state/v1`。SDK 契约 `0.7.0`、`component-protocol-3` 与 `reactive-md-theme-1` 不变。本版本与 `reactive-md-editor@0.3.0` 配对，该版本声明 `reactive-md@^0.10.0`，请一起发布。`reactive-md-editor@0.2.1` 的 `^0.9.2` peer 不接受 `0.10.0`，仍留在 `0.9.x` 引擎系列。PDF 导出仍为预览功能，版式、分页与打印诊断可能调整。Demo 候选按其仓库流程更新。
