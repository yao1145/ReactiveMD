# Reactive MD 新用户指南

**中文** · [English](local-guide-en.md)

在 Markdown 中加入控件，正文、计算结果和图表就会随读者的操作更新。打开[在线 Playground](https://yaozi.raricy.com/)，把示例粘贴到编辑器，在预览中直接试用。

本文对应当前工作区，语法修订为 `local-draft-4`。每一节先给一份可运行的示例，再解释其中的写法；文末汇总全部组块。

## 1. 第一份交互文档

```markdown
# 费用估算

<panel title="调整方案">
<slider bind="people" label="人数" initial="2" min="1" max="20">
<toggle bind="annual" label="按年付费">
</panel>

人数：**{{ people }}**。

每月费用：**{{ people * (annual ? 80 : 100) }} 元**。
```

把整段粘贴到 Playground。拖动滑块或开启按年付费，正文中的数值会立即更新。面板的“恢复默认”会把控件恢复到初始值。

这份文档只有两条连接规则：

- `bind="people"` 给控件命名，`initial="2"` 设置初值。
- `{{ people }}` 读取这个名称，`people * 100` 这样的表达式用它计算。

`annual ? 80 : 100` 是条件表达式：开关打开时取 80，否则取 100。`<toggle>` 省略 `initial` 时默认关闭。

试着改三处：

1. 把 `initial="2"` 改成 `initial="6"`，预览的初值随之改变。
2. 把 `max="20"` 改成 `max="50"`，滑块可以拖到更远。
3. 把 `label="人数"` 改成 `label="参与人数"`，只改显示文字，绑定名称不变。

## 2. 标签与参数

组件用类似 HTML 的标签写在 Markdown 中。标签名和属性名使用小写，属性值加引号，属性顺序不影响结果。

```markdown
<panel title="报名">
<slider bind="people" label="人数" initial="2" min="1" max="20">
<number bind="people" label="精确人数" min="1" max="20" step="1">
</panel>

当前人数：{{ people }}。
```

上面的滑块和数字框共享同一个参数 `people`。拖动滑块时数字框同步变化，修改数字框时滑块也会移动。

标签有两种形态：

| 形态 | 例子 | 规则 |
| --- | --- | --- |
| 无正文组件 | `<slider bind="people" label="人数">` | 不写结束标签 |
| 有正文容器 | `<panel title="报名">...</panel>` | 必须写结束标签，可以嵌套 |

输入控件都需要 `label`。需要读取控件的值时加 `bind`；控件不需要被正文或其他组件读取时，可以省略 `bind`，例如 `<timer label="专注计时" duration="60">` 仍然可以独立使用。

参数名由英文字母、数字和下划线组成，以字母或下划线开头，区分大小写。`x`、`y`、`pi`、`e` 和较早的内置函数名是保留名称。draft-4 的辅助函数名（`number`、`string`、`range`、`join`、`split`、`dateAdd`、`formatDate`、`ifBlank`）和变换名（`filter`、`map`、`sortBy`）也可以作为参数名；`name(` 表示调用函数，裸名称读取参数。中文显示文字放在 `label` 中。

多个控件共享参数时，类型必须相同。数字控件的 `min`、`max` 和 `step` 要一致，同一个参数只写一次显式 `initial`。

## 3. 常量、变量与数组

文档中的数据有三种来源：

- **变量**：由控件的 `bind` 产生，读者可以修改。
- **常量**：用 `<const>` 声明固定值，读者不能修改。
- **计算值**：用 `<computed>` 声明，由变量、常量和公式计算得到。

变量的类型由控件决定：文本控件产生字符串，数字控件产生数字，开关产生布尔值，多选产生数组。

```markdown
<const name="unitPrice" value="{{ 80 }}">
<computed name="total" value="{{ people * unitPrice }}">

<slider bind="people" label="人数" initial="3" min="1" max="20">

人数：**{{ people }}**，合计：**{{ total }}** 元。
```

`const` 和 `computed` 都是不可见声明，各占文档顶层的一行，不需要结束标签。两者都必须写 `name` 和完整的 `value="{{ 表达式 }}"`。

- `const` 适合固定单价、活动日期、阈值等不随读者变化的值。它只能读取其他常量和 `pi` 等内置常量。
- `computed` 适合保存中间结果。它可以读取控件、常量和其他计算值，正文、图表和条件都能复用。
- 声明可以先引用后声明，名称不能与控件或其他声明重复。

数组用来保存一组值。多选控件和清单控件会产生字符串数组，也可以用数组字面量声明数字数组。

```markdown
<const name="fees" value="{{ [100, 20, 5] }}">
<multi-select bind="topics" label="主题">
<option value="math">数学</option>
<option value="physics">物理</option>
<option value="chemistry">化学</option>
</multi-select>

第一项费用：{{ fees[0] }}
费用合计：{{ sum(fees) }}
已选主题：{{ len(topics) }} 项
```

数组的索引从 0 开始，`fees[0]` 是第一项。负索引和超出范围的整数返回 `null`。`len` 返回数组长度或字符串长度，`sum`、`average`、`minOf`、`maxOf` 用于数字数组，`contains` 检查数组是否包含某个值。

数组不能直接写进 `{{ }}` 显示，需要用 `len`、索引或聚合函数转换。数组中只能放同一种类型的值：全部是数字，或全部是字符串。

### 筛选、投影与排序数组

`filter`、`map` 和 `sortBy` 从现有数组派生新数组。

```markdown
<const name="routes" value="{{ ['滨河绿道', '丘陵环线', '林间土路'] }}">
<const name="distances" value="{{ [35.5, 48, 26] }}">

<computed name="open" value="{{ filter(routes, item != '林间土路') }}">
<computed name="ranked" value="{{ sortBy(map(distances, round(item * 1.2, 1)), item, 'desc') }}">

<select bind="route" label="路线" options="{{ open }}"></select>

可选路线 {{ len(open) }} 条，最远距离 {{ ranked[0] }}。
```

`filter` 保留条件为真的元素，`map` 用投影替换每个元素，`sortBy` 按键排序，默认升序，写 `'desc'` 改为降序。第二个实参在迭代作用域求值，`item` 是当前元素，`index` 是从零开始的位置；`round` 等其他名字照常读取外层作用域。变换中的条件、投影或键再嵌套变换时，内层有自己的 `item` 和 `index`。

源必须是字符串数组或数字数组。条件必须是布尔值；投影或排序键必须是字符串或数字，且所有投影或键同属一类。`filter` 和 `sortBy` 保留源元素类型，`map` 取投影类型。结果可用于任何数组位置：`options`、`rows`、`len`、索引、`join`、聚合和其他变换。正文插值需要标量，先用 `len`、`join` 或索引转换。

文档预算为变换设定上限：每个数组最多 10,000 项，一次表达式最多 50,000 次条件、投影或键求值，最多三层嵌套；字符串数组内容（含临时排序键）共享 100,000 个 UTF-16 代码单元。

## 4. 计算表达式

`{{ }}` 中可以写表达式。这门表达式语言只做本地计算，不执行 JavaScript，也不发起网络请求。

```markdown
<slider bind="people" label="人数" initial="2" min="1" max="20">
<toggle bind="annual" label="按年付费">

每人每月：**{{ annual ? 80 : 100 }} 元**
每月合计：**{{ people * (annual ? 80 : 100) }} 元**
全年合计：**{{ people * (annual ? 80 : 100) * 12 }} 元**
```

常用的表达式写法：

| 类别 | 写法 | 例子 |
| --- | --- | --- |
| 数字和字符串 | 数字、单引号或双引号字符串 | `2`、`0.5`、`'基础版'` |
| 算术 | `+ - * / %` | `people * 100` |
| 比较 | `== != < <= > >=` | `people >= 5` |
| 逻辑 | `! && \|\|` | `people > 0 && people < 10` |
| 空值合并 | `a ?? b` | `picked ?? '还没有选择'` |
| 条件 | `条件 ? 成立时的值 : 否则的值` | `annual ? 80 : 100` |
| 函数 | 数学、字符串、日期和格式化函数 | `round(2.6)`、`len(topics)` |

几条规则：

- 乘法必须写 `*`，`2x` 不会被当成乘法。
- 条件必须是布尔值。不要写 `0 < people < 10`，要写 `people > 0 && people < 10`。
- `+` 只能同时加两个数字或连接两个字符串，不会自动转换类型。
- 比较不会把字符串和数字互相转换。

常用函数可以直接在正文中使用：

```markdown
四舍五入：{{ round(2.6) }}
较小值：{{ min(3, 8) }}
格式化金额：{{ formatCurrency(1234.5, 'CNY', 2, 'zh-CN') }}
```

`formatCurrency` 的参数依次是数值、货币代码、小数位和地区。`formatNumber`、`formatPercent`、`formatScientific` 的写法类似。

转换、文本数组和日期也已内置：

```markdown
解析数字：{{ number('12.5') * 2 }}
转回文本：{{ string(3) }}
保留两位：{{ round(1.2345, 2) }}
月份：{{ join(range(1, 4), '、') }}
第二段：{{ split('a,b,c', ',')[1] }}
截止：{{ dateAdd('2026-01-30', 3) }}
可读日期：{{ formatDate('2026-02-02') }}
```

`number(text)` 接受十进制或科学计数文本，`string(value)` 把标量转回文本。`join` 拼接字符串或数字数组，`split` 生成字符串数组，`range(start, end)` 生成不含终点的数字数组。`round(value, digits)` 按小数位做数值舍入，`dateAdd` 增加天数或其他支持的时间单位，`formatDate` 使用受支持的地区格式。`ifBlank(text, fallback)` 去除首尾空白后为空时返回 fallback；`??` 只在左侧为 null 时取右侧，`0`、`false` 和空字符串照常保留。

除零、类型错误或结果不是有限数字时，对应位置显示“无法计算”，其他内容继续更新。在 Markdown 表格中写逻辑或 `||` 时，要转义为 `\|\|`。

## 5. 输入控件

按读者要输入的数据类型选择控件：

| 需要 | 控件 | 参数值 |
| --- | --- | --- |
| 短文本或多行文本 | `input`、`textarea` | 字符串 |
| 精确数字、滑动调节或加减 | `number`、`slider`、`counter` | 数字 |
| 开关或勾选 | `toggle`、`checkbox` | 布尔值 |
| 日期 | `date` | `YYYY-MM-DD` 字符串，或空字符串 |
| 单选 | `select`、`choices`、`radio-group` | 已选选项的字符串值 |
| 多选 | `multi-select` | 已选值组成的数组 |

```markdown
<input bind="name" label="姓名" placeholder="怎么称呼你？">
<textarea bind="notes" label="备注" initial="带上相机" rows="3">
<date bind="day" label="活动日期" initial="2026-10-26">
<number bind="quantity" label="数量" initial="3" min="1" max="20">
<toggle bind="gift" label="需要礼盒">
<choices bind="plan" label="方案">
<option value="basic">基础版</option>
<option value="pro">专业版</option>
</choices>

你好，{{ name == '' ? '访客' : name }}。
你选择的是 {{ plan == 'basic' ? '基础版' : '专业版' }} 方案，共 {{ quantity }} 件，日期 {{ day }}。
```

省略 `initial` 时，各组件的默认值不同：

- `input`、`textarea` 为空字符串，`date` 为空字符串表示尚未选择。
- `number`、`counter` 使用范围内最接近 0 的合法值；`slider` 默认取 `min`。
- `toggle`、`checkbox` 为 `false`。
- `select`、`choices`、`radio-group` 默认选中第一项。

`number` 和 `slider` 用 `min`、`max`、`step` 限制范围和步长。`counter` 自带减、加和恢复初值按钮。`textarea` 的文字写在 `initial` 中，没有标签正文。

`option` 的 `value` 是公开给表达式的值，标签文字只负责显示。可以用 `initial` 指定默认选项的 `value`。

选择器也可以用 `options="{{ 表达式 }}"` 从字符串数组取选项，代替 `<option>` 子项。每个字符串同时作为 value 和标签，两种写法不能混用；第 6 节有示例。

`multi-select` 的 `label` 必填，`max-selected` 限制最多选择几项。`checklist` 用 `[ ]` 和 `[x]` 标记初始状态，公开值是已勾选条目的数组。

需要区间时用 `range-slider`，需要二维坐标时用 `coordinate`。它们分别用 `bind-start`/`bind-end` 和 `bind-x`/`bind-y` 公开两个数字。

## 6. 图表与函数

### 图表

图表读取 Markdown 表格。第一列写标签，数值单元格写纯数字或完整的 `{{ 表达式 }}`。

```markdown
<slider bind="people" label="人数" initial="2" min="1" max="20">

<chart kind="bar" title="每月费用" y-label="元">
| 方案 | 费用 |
| --- | ---: |
| 基础版 | {{ people * 20 }} |
| 专业版 | {{ people * 35 }} |
</chart>
```

`kind` 默认为 `bar`，还支持 `line`、`area`、`scatter` 和 `donut`。单位放在 `y-label` 或表头中，单元格只写数字。

图表会自动更新。需要搜索、排序和分页时，把同样的 Markdown 表格放进 `<table label="目录">...</table>`。

### 生成行、格式与选项

生成数据来自数组，而不是 Markdown 表格单元格。`data-table` 生成表格，`chart` 加上 `rows` 后也按同样方式生成。两种组件都为每行提供 `item`（当前值）和 `index`（位置）。

```markdown
<const name="months" value="{{ ['一月', '二月', '三月'] }}">

<select bind="month" label="关注月份" options="{{ months }}"></select>

<data-table label="费用方案" rows="{{ months }}" key="{{ item }}" bind="picked" searchable sortable page-size="2">
<column label="月份" value="{{ item }}">
<column label="费用" value="{{ index * 100 + 100 }}" format="currency" currency="CNY" locale="zh-CN" digits="0" align="right">
<column label="占比" value="{{ (index + 1) / 3 }}" format="percent" summary="average">
</data-table>

<chart kind="bar" title="按月费用" rows="{{ months }}">
<column label="月份" value="{{ item }}">
<column label="费用" value="{{ index * 100 + 100 }}" format="currency" currency="CNY" locale="zh-CN" digits="0">
</chart>
```

`data-table` 用 `searchable` 开启搜索、`sortable` 开启排序、`page-size` 开启分页。静态 `empty` 替换数据为空时的默认占位文字；搜索没有匹配行时仍显示“没有匹配结果”。`key` 指定稳定的行值，选中一行会把它写入 `picked`。带 `rows` 的 `chart` 读取 `<column>` 子项，而不是 Markdown 表格。列的 `format` 只改变显示文字，排序、图表取值和计算仍使用原始数字。`align` 为整张表或某一列设置固定对齐（`left`、`center`、`right`），表格默认 `center`；`row-align` 用完整 `{{ }}` 插值按正文行选择对齐，作用域内有 `item` 和 `index`。优先级为列 `align` 高于 `row-align`，`row-align` 高于表格 `align`；选择列单元格始终居中。数值列加 `summary="sum"` 或 `summary="average"` 会在表尾按列格式显示合计或平均值，没有数值单元格时平均值不显示。`options` 用字符串数组填充选择器：每个字符串同时作为 value 和标签，不能与 `<option>` 子项混用；单选组件在列表可用后默认选中第一项。

首版格式化生成的列和图表读数；静态 Markdown 表格单元格与图表坐标轴保持原有显示。

### 函数曲线

绘图使用 LaTeX。每个 `$$...$$` 公式块定义一条曲线，可以是显式 `y = f(x)`、参数方程 `cases` 块，或关于 `x` 和 `y` 的隐式方程。

```markdown
<slider bind="a" label="振幅" initial="1" min="0" max="3" step="0.5">

<plot min="-6" max="6" label="正弦曲线">
$$ y = a \sin x $$
</plot>
```

公式中的参数直接使用数学名称，不写 `{{ }}`。单个字母对应同名 `bind`，例如 `a` 对应 `bind="a"`。多字母参数写成 `\mathrm{amplitude}`，对应 `bind="amplitude"`。

`x` 是绘图自变量，`y` 是输出标记，两者不能绑定到控件。参数方程写在 `cases` 块中，用 `t` 作参数：

```markdown
<plot min="0" max="12.566" label="摆线">
$$ \begin{cases} x = t - \sin t \\ y = 1 - \cos t \end{cases} $$
</plot>
```

隐式方程把两个变量写进同一个方程。`min` 和 `max` 同时决定追踪用的方形区域：

```markdown
<plot min="-2" max="2" label="双纽线">
$$ (x^2 + y^2)^2 = 2a^2(x^2 - y^2) $$
</plot>
```

`plot` 的 `min` 和 `max` 对显式曲线是横轴范围，对参数方程是 `t` 的范围，对隐式方程决定方形追踪区域。

## 7. 模块化布局

内容变多时，用容器分区。容器只负责组织内容，绑定和表达式规则不变。

### tabs 与 tab

```markdown
<tabs label="查看说明">
<tab label="怎么用">
拖动滑块，结果会立即更新。
</tab>
<tab label="计费规则">
按年付费时每人每月 80 元，否则 100 元。
</tab>
</tabs>
```

`tabs` 把内容分成多个页面，默认显示第一项。`tabs` 的 `label` 可选；需要读取当前页面时加 `bind`。`tab` 的 `label` 必填，`value` 可省略；省略时按顺序生成 `tab-1`、`tab-2`。切换页面会保留各页内部的状态。

### grid 与 card

```markdown
<slider bind="people" label="人数" initial="4" min="1" max="12">

<grid columns="2">
<card title="每月费用">
**{{ people * 100 }} 元**
</card>
<card title="全年费用">
**{{ people * 100 * 12 }} 元**
</card>
</grid>
```

`grid` 把卡片排成网格，`columns` 是最大列数，取 1 到 4，容器变窄时会自动减少列数。`grid` 的直接子项必须是 `card`。

`card` 是一块内容卡片，`title` 可选，正文继续使用 Markdown。

### panel

```markdown
<panel title="费用参数">
<slider bind="people" label="人数" initial="2" min="1" max="20">
<toggle bind="annual" label="按年付费">
</panel>

每月费用：**{{ people * (annual ? 80 : 100) }} 元**。
```

`panel` 把相关控件放在一起，并提供“恢复默认”按钮。重置只作用于面板内部；嵌套面板时，内层重置只影响内层，外层重置包含整个子树。设置 `reset="false"` 可以隐藏重置按钮。

### div 与 align

```markdown
<div align="center">

**周末摄影工作坊**

<badge tone="success">报名中</badge>

</div>
```

`<div align="center">` 把内部内容居中。`align` 还接受 `left`、`right` 和 `justify`，大小写不敏感，并忽略首尾空白。`div` 内部的 Markdown、插值和控件继续生效，嵌套元素可以设置自己的对齐。

`p` 和 `h1` 至 `h6` 也支持同样的静态 `align` 属性：

```markdown
<p align="right">右对齐的 **Markdown** 段落。</p>
```

这些对齐在默认模式下直接可用，不需要开启 CSS 或扩展 HTML。对齐使用 `align` 属性；`style` 和事件属性不会执行。

## 8. 高级功能

### if 与 else

```markdown
<number bind="people" label="人数" initial="3" min="1" max="30">

<if when="{{ people >= 5 }}">
人数达到 5 人，可以申请团体价格。
</if>
<else>
少于 5 人按标准价格计算。
</else>
```

`if` 的 `when` 必须是完整的布尔插值，写成 `when="{{ people >= 5 }}"`。条件为真时显示内部内容，为假时隐藏。

`else` 是 else 分支，必须紧跟在同一个容器中的 `<if>` 之后；注释和空行可以隔开，其他内容不行。一个 `<if>` 最多配一个 `<else>`，需要更多分支时在分支内部再嵌套 `<if>`。

### accordion 与 disclosure

```markdown
<accordion label="常见问题">
<disclosure label="可以退款吗？" open>
活动开始前 7 天可免费取消。
</disclosure>
<disclosure label="需要带什么？">
带上笔记本电脑和充电器。
</disclosure>
</accordion>
```

`accordion` 是一组可以展开的条目，适合常见问题和补充说明。它包含一个或多个 `disclosure`，`label` 可选。

`disclosure` 的 `label` 必填。默认收起，加上 `open` 后初始展开。多个条目可以同时打开，条目内部可以继续写 Markdown 和组件。

### anchor 与 jump

```markdown
<jump to="details" appearance="button">查看细节</jump>

<anchor id="details">

## 细节

这里是跳转目标。
```

`jump` 创建行内跳转，`to` 写目标名称，不带前导 `#`。`appearance` 可取 `link` 或 `button`，默认 `link`。

`anchor` 标记一个显式跳转目标，`id` 必填，在文档内唯一。`jump` 也可以指向标题自动生成的锚点，例如 `## 细节` 对应 `to="细节"`；标题重复时会自动加后缀，显式 `anchor` 的名称更容易控制。目标不存在或 ID 重复会产生编译错误。

### 用宏复用一组控件

在文首写 `<!-- reactive-md: local-draft-4 + macros -->`，用 `<macro name="room" params="title" outputs="count">` 定义一组控件，再用 `<use macro="room" title="西教室" bind-count="west">` 创建实例。每次调用有自己的控件状态。将内部的 `count` 映射到 `west` 后，正文可用 `{{ west }}` 读取它。编辑器可补全宏名、必填参数和输出映射，也可折叠定义区。完整示例见[交互宏语法](../reference/local-interaction-syntax-ch.md#45-交互宏)。

## 9. 其它功能

### color

```markdown
<slider bind="people" label="人数" initial="4" min="1" max="10" color="#2563eb">

<section color="#45536f">
当前 **{{ people }}** 人，<text color="#a2273a">**请确认场地容量**</text>。
</section>
```

`color` 可以给 `slider`、`toggle`、`checkbox`、`select`、`choices`、`radio-group`、`checklist` 等交互控件设置强调色，`jump`、`badge` 和 `progress` 也接受 `color`。`section` 设置整段文字颜色，`text` 设置行内文字颜色，内层颜色会覆盖外层。

颜色写静态颜色名或 `#RGB`、`#RRGGBB`。它不接受表达式、CSS 函数或变量。

`<text>` 至少填写 `color`、`size`、`font` 中的一项。省略的样式由上下文继承。`size` 接受主题字号 `sm`、`md`、`lg`、`xl` 或以像素为单位的正数，`size="20"` 表示 20px。`font` 接受 `sans`、`serif`、`mono`。

```markdown
<text size="20">报名截止</text> · 工单 <text font="mono">REF-24</text>
```

### badge

```markdown
<slider bind="people" label="人数" initial="4" min="1" max="10">

当前 <badge>{{ people }} 人</badge>，<badge tone="{{ people >= 8 ? 'warning' : 'success' }}">{{ people >= 8 ? '需要更大场地' : '场地合适' }}</badge>。
```

`badge` 是行内标签，适合状态和简短标记。`tone` 可取 `neutral`、`success` 或 `warning`，默认 `neutral`。`tone` 可以是静态值，也可以根据条件动态设置。

### tooltip

```markdown
<slider bind="people" label="人数" initial="4" min="1" max="10">

人数达到 <tooltip text="8 人以上会提示场地容量。">8 人</tooltip> 时，请确认场地。
```

`tooltip` 是行内说明，`text` 必填。读者用指针悬停或键盘聚焦时可以看到说明，适合补充一个短语或名称。

### alert

```markdown
<alert tone="success" title="团体优惠">
人数达到 5 人，可以申请团体价格。
</alert>
```

`alert` 是一块提示，`tone` 可取 `info`、`success`、`warning` 或 `error`，默认 `info`；`error` 使用红色危险色调。`title` 可选，正文继续使用 Markdown。

## 常见错误

| 现象 | 原因与修改 |
| --- | --- |
| 引用了未声明参数 | 检查表达式与 `bind`、`const`、`computed` 名称的拼写和大小写。 |
| 同名参数写了两次 `initial` | 同一共享参数只保留一个显式初值。 |
| 数字初值无效 | 确认初值在 `min` / `max` 内，并符合 `step`。 |
| `if` 条件不生效 | 写成 `when="{{ people >= 5 }}"` 这样的完整布尔插值。 |
| 图表数值列报错 | 单元格写纯数字或完整插值，单位移到 `y-label` 或表头。 |
| 数组显示为空白或报错 | 不要直接写 `{{ topics }}`，改用 `len`、索引或 `sum` 等聚合函数。 |
| 变换报错 | 检查源是否为字符串或数字数组、条件是否为布尔值，以及投影或排序键是否为同类的字符串或数字。 |
| 容器内容跑到外面 | 检查结束标签和嵌套顺序，容器必须显式闭合。 |
| 标签或插值显示为原文 | 检查是否写在代码中或被转义；未知标签会产生降级警告。 |
| 表格中的逻辑或破坏了分列 | 在 Markdown 表格单元格内将竖线转义为 `\|\|`。 |
| 绘图拒绝公式 | 检查 LaTeX 是否在可计算范围内，多字母参数写成 `\mathrm{name}`。 |
| 计算结果显示“无法计算” | 检查除零、类型不匹配或非有限结果；其他内容仍会正常更新。 |
| 声明没有生效 | 把 `const`、`computed` 放到文档顶层，并确认名称没有与控件重复。 |

先修复第一条诊断，再看后续问题。编译错误会阻止预览；未知标签的警告会保留相关源码；运行时计算出错只影响对应内容。

展示标签与表达式原文时，使用行内代码或代码围栏。正文中需要字面插值时写 `\{{ people }}`。

## 组块全集

下面按用途列出 `local-draft-4` 的全部 52 个标签。“形态”一列说明写法：无正文组件不写结束标签，容器必须显式闭合，行内组件可以放进句子，子项只能出现在指定父容器内，声明不渲染为界面。

多数交互控件都支持 `label`、可选 `bind`、可选 `initial` 和动态 `disabled`。表中只列出常用的关键属性。

### 输入与选择

| 标签 | 形态 | 主要属性 | 用途 |
| --- | --- | --- | --- |
| `input` | 无正文 | `label`、`bind`、`initial`、`type=text/email`、`placeholder`、`required`、`min-length`、`max-length` | 单行文本；值为字符串 |
| `textarea` | 无正文 | `label`、`bind`、`initial`、`placeholder`、`rows=4`、`required`、`min-length`、`max-length` | 多行文本；正文写在 `initial` |
| `number` | 无正文 | `label`、`bind`、`initial`、`min`、`max`、`step=1` | 数字输入；默认取范围内最接近 0 的合法值 |
| `slider` | 无正文 | `label`、`bind`、`initial`、`min=0`、`max=100`、`step=1`、`color` | 滑动数字；默认取 `min` |
| `range-slider` | 无正文 | `label`、`bind-start`、`bind-end`、`initial-start`、`initial-end`、`min`、`max`、`step`、`color` | 两个数字组成区间 |
| `coordinate` | 无正文 | `label`、`bind-x`、`bind-y`、`initial-x`、`initial-y`、`x-min`、`x-max`、`y-min`、`y-max`、`step`、`color` | 二维坐标 |
| `toggle` | 无正文 | `label`、`bind`、`initial`、`color` | 开关；布尔值，默认 `false` |
| `checkbox` | 无正文 | `label`、`bind`、`initial`、`color` | 勾选框；布尔值，默认 `false` |
| `date` | 无正文 | `label`、`bind`、`initial`、`min`、`max`、`required`（三者均可动态） | 日期；值为 `YYYY-MM-DD` 或空字符串 |
| `counter` | 无正文 | `label`、`bind`、`initial`、`min=0`、`max`、`step=1` | 数字加减；自带减、加、恢复 |
| `select` | 容器 | `label`、`bind`、`initial`、`options`、`color`；子项 `option` | 下拉单选；默认第一项 |
| `choices` | 容器 | `label`、`bind`、`initial`、`options`、`color`；子项 `option` | 选项卡片单选 |
| `radio-group` | 容器 | `label`、`bind`、`initial`、`options`、`color`；子项 `option` | 单选按钮组 |
| `multi-select` | 容器 | `label`、`bind`、`initial`、`options`、`max-selected`、`color`；子项 `option` | 多选；值为字符串数组 |
| `option` | 子项 | `value` 必填；正文为显示文字 | 用于 `select`、`choices`、`radio-group`、`multi-select` 和 `quiz` |

### 自带操作与进度

| 标签 | 形态 | 主要属性 | 用途 |
| --- | --- | --- | --- |
| `checklist` | 容器 | `label`、`bind`、`color`；正文为 Markdown 任务列表 | 勾选清单；值为已勾选条目 ID 数组 |
| `timer` | 无正文 | `label`、`bind`、`duration=60` | 倒计时；自带开始、暂停、重置；值为剩余秒数 |
| `progress` | 无正文 | `label`、`value` 必填、`max=100`、`color` | 进度条；`value` 可使用表达式 |

### 内容组织

| 标签 | 形态 | 主要属性 | 用途 |
| --- | --- | --- | --- |
| `panel` | 容器 | `title`、`reset=true` | 控件分组；重置内部状态 |
| `card` | 容器 | `title` | 内容卡片；正文继续使用 Markdown |
| `grid` | 容器 | `columns=2`（1–4） | 卡片网格；直接子项必须是 `card` |
| `gallery` | 容器 | `label` 必填、`item-width=280`（180–480）；子项 `gallery-item` | 横向条带，支持吸附、滚轮、键盘与缩略图导航 |
| `gallery-item` | 子项 | `label` 可选 | 一项 Markdown、图片或卡片内容 |
| `tabs` | 容器 | `label`、`bind`、`initial`；子项 `tab` | 标签页；默认第一项 |
| `tab` | 子项 | `label` 必填、`value` 可选 | 标签页子项；省略 `value` 时按顺序生成 |
| `accordion` | 容器 | `label`；子项 `disclosure` | 折叠条目组 |
| `disclosure` | 子项 | `label` 必填、`open=false` | 可展开条目；多个可同时打开 |
| `if` | 容器 | `when` 必填，完整布尔插值 | 条件显示；条件为假时隐藏 |
| `else` | 容器 | 无 | 否则分支；必须紧跟在同一容器内的 `if` 之后 |

### 跳转与文字样式

| 标签 | 形态 | 主要属性 | 用途 |
| --- | --- | --- | --- |
| `jump` | 行内 | `to` 必填、`appearance=link/button`、`color` | 跳转到标题锚点或显式 `anchor` |
| `anchor` | 无正文 | `id` 必填且文档内唯一 | 显式跳转目标 |
| `text` | 行内 | `color`、`size`、`font` 至少填一项 | 行内颜色、字号和字体 |
| `section` | 容器 | `color` 必填 | 整段文字颜色；内部继续解析 Markdown |

### 练习与分步

| 标签 | 形态 | 主要属性 | 用途 |
| --- | --- | --- | --- |
| `quiz` | 容器 | `type=choice/number`、`label`、`answer`、`explanation`、`tolerance`；choice 子项 `option` | 练习题；不公开 `bind` |
| `steps` | 容器 | `label`、`bind`、`initial`；子项 `step` | 分步阅读；默认第一步 |
| `step` | 子项 | `label` 必填、`value` 可选 | 步骤子项；省略 `value` 时按顺序生成 |

### 提示

| 标签 | 形态 | 主要属性 | 用途 |
| --- | --- | --- | --- |
| `alert` | 容器 | `title`、`tone=info/success/warning/error` | 提示块 |
| `badge` | 行内 | `tone=neutral/success/warning`、`color` | 状态标签；`tone` 可静态或动态 |
| `tooltip` | 行内 | `text` 必填 | 行内说明；悬停或键盘聚焦时显示 |

### 声明与本地数据

| 标签 | 形态 | 主要属性 | 用途 |
| --- | --- | --- | --- |
| `external` | 声明 | `name`、`type=string/number/boolean/string-array/number-array` 必填 | 顶层只读宿主数据；可被表达式和计算读取，阅读器不能写入 |
| `computed` | 声明 | `name`、`value` 必填 | 顶层计算值；可读控件、常量和其他计算值；不渲染 |
| `const` | 声明 | `name`、`value` 必填 | 顶层常量；只能读常量和内置常量；不渲染 |
| `validation` | 声明 | `when`、`message`、`fields` 必填 | 跨字段校验；失败时显示提示 |
| `data-table` | 容器 | `label`、`rows`、`key`、`searchable=false`、`sortable=false`、`page-size`、`max-rows=100`、`align=center`、`row-align`、`empty`、`bind`、`initial`；子项 `column` | 从本地数组生成表格行；行内可用 `item`、`index`；`row-align` 设置正文行对齐；`empty` 替换数据为空时的默认占位文字 |
| `column` | 子项 | `label`、`value` 必填；`format=plain`、`digits`、`currency`、`locale`、`summary`、`align` | 生成 `data-table` 或 `chart` 的列；单元格只输出文本；`summary=sum/average/count` 与 `align` 作用于生成表格 |

### 可视化

| 标签 | 形态 | 主要属性 | 用途 |
| --- | --- | --- | --- |
| `table` | 容器 | `label`、`searchable=true`、`sortable=true`、`page-size=10`、`key`、`bind`、`initial` | 增强表格；正文为 Markdown 表格 |
| `chart` | 容器 | `kind=bar`、`title`、`rows`、`max-rows=100`、`x`、`y`、`x-label`、`y-label`、`key`、`bind`、`initial` | 图表；正文为 Markdown 表格，写了 `rows` 时为 `column` 子项 |
| `plot` | 容器 | `min=-10`、`max=10`、`samples=200`、`label`、`x-label`、`y-label` | 函数曲线；正文为一个或多个 `$$...$$` 公式块 |
| `timeline` | 容器 | `title`、`unit="分钟"` | 时间轴；正文表格使用 `事项`、`开始`、`时长`，可选 `说明` |
| `diagram` | 容器 | `label`、`bind`、`initial`、`direction=right/down`；子项 `node`、`edge` | 交互图解 |
| `node` | 子项 | `id` 必填且唯一、`label` 必填、`tone` 可动态 | 图解节点 |
| `edge` | 子项 | `from`、`to` 必填、`label` | 图解连线 |

以上共 52 个标签。`option`、`tab`、`gallery-item`、`disclosure`、`node`、`edge`、`step`、`column` 是结构子项，只能放在对应父容器内，不能单独使用。

`table` 和 `chart` 的 `bind`、`initial` 需要同时提供 `key`，用于公开选中行的稳定标识。`data-table` 必须提供 `key`，`bind` 公开选中行的键。带 `rows` 的 `chart` 用一至多个 `column` 子项代替 Markdown 表格。`plot` 的每个 `$$...$$` 块定义一条显式、参数或隐式曲线，每个 `plot` 最多 16 条曲线。

另有 `<theme name="default">`，写在正文之前，用于选择整份文档的主题。它是文档级元数据，不计入 52 个标签。

默认模式还支持 P0 HTML 的 `div`、`span`、`p`、`h1` 至 `h6` 等元素。其中 `div`、`p` 和 `h1` 至 `h6` 接受静态 `align`（`left`、`center`、`right`、`justify`）。这些是 HTML 元素，不计入上面的 52 个标签。
