# 独立表达式扩展

**中文** · [English](expression-extensions-en.md)

v2 协议需要 0.11.1。此功能随 `reactive-md@0.11.0` 及之后版本提供。宿主用 `reactive-md/sdk` 协商签名，用 `reactive-md` 创建独立表达式求值器。下面的函数显式声明它读取的 `rate`，因此修改汇率时，即使函数调用文本没变，宿主也能根据依赖表重新求值。

```ts
import { createLocalExpressionHost } from 'reactive-md';
import {
  LOCAL_EXPRESSION_EXTENSIONS_PROTOCOL,
  negotiateLocalExpressionExtensions,
} from 'reactive-md/sdk';

const contract = negotiateLocalExpressionExtensions({
  target: 'expression',
  protocols: [LOCAL_EXPRESSION_EXTENSIONS_PROTOCOL],
  sdkRange: '^0.7.0',
  functions: [{
    name: 'subtotal',
    version: '1.0.0',
    parameters: ['number'],
    result: 'number',
    dependencies: [{ name: 'rate', kind: 'number' }],
  }],
});

const host = createLocalExpressionHost(contract, {
  subtotal: ([price], { rate }) => Number(price) * Number(rate),
});
const expression = host.compile('subtotal(price) + 1');
expression.dependencies; // ['price', 'rate']
expression.inferType({ price: 'number', rate: 'number' }); // 'number'
expression.evaluate({ price: 4, rate: 2 }); // 9
```

## 传输与执行边界

`reactive-md-expression-extensions/v1` 只接受 `target: 'expression'`。协议没有交集、SDK 范围不兼容、函数名冲突、参数或依赖类型错误时会拒绝请求。函数及依赖按名称规范排序，参数保留位置顺序。契约的 SHA-256 标识语义，不能用作对实现代码的授权。改变实现语义时应升级函数版本。

契约是冻结的纯数据，可经结构化克隆交给另一端。接收方可调用 `createLocalExpressionHost(contract)` 进行依赖与类型分析；求值遇到未安装的函数时会报错。只为已经核对的契约安装本地、可信、同步的处理函数。参数和依赖中的数组以冻结副本传入，返回值必须满足声明类型、有限数和原有表达式预算。宿主回调运行于宿主自己的 JavaScript 环境；表达式预算不能中断回调中的无限循环。

普通 `compileExpression`、文档编译器、编译 Worker、预编译文档及离线导出均未注册这些函数。不要将处理函数放入配置、Worker 消息或 IR。需要在文档中展示结果时，宿主先求值，再把值作为已声明的外部数据传入。

## 文档中的声明式数值函数

若要在文档中写 `{{ subtotal(price + 1) }}`，请使用单独的 `reactive-md-document-expressions/v1` 协议。它只传递数值表达式，不接受 JavaScript 处理函数。示例的首个结果是 15；把价格改成 6 后是 21，再把费率改成 4 后是 28。

```ts
import { compileLocal } from 'reactive-md';
import {
  LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL,
  negotiateLocalDocumentExpressions,
} from 'reactive-md/sdk';

const documentExpressions = negotiateLocalDocumentExpressions({
  target: 'document',
  protocols: [LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL],
  sdkRange: '^0.7.0',
  functions: [{
    name: 'subtotal',
    version: '1.0.0',
    parameter: { name: 'amount', kind: 'number' },
    dependencies: [{ name: 'rate', kind: 'number' }],
    result: 'number',
    body: 'amount * rate',
  }],
});
const source = [
  '<number bind="price" label="Price" initial="4">',
  '<number bind="rate" label="Rate" initial="3">',
  '',
  'Total: {{ subtotal(price + 1) }}',
].join('\n');
const result = compileLocal(source, { documentExpressions });
if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
```

SDK 负责核对数据结构、版本和摘要。编译器会验证所有函数体，包括未调用的函数。V2 和 V3 共享这一检查。编译器在语法树中将调用降为 `(price + 1) * rate`，保留原文和范围。发布的文档携带协议和摘要，不携带处理函数或声明表。Runtime、SSR 和 React 都读取降级后的内建表达式。依赖表中既有 `price` 也有 `rate`；编辑器的源码引用仅指向原文真实出现的名称。

### 多参数折扣函数

单参数协议 v1 沿用 `parameter` 和完整行内插值。需要多个参数或声明中的调用时，选择 `reactive-md-document-expressions/v2`，用有序的 `parameters` 数组替换 `parameter`。同一份契约内所有函数使用同一种签名。旧 SDK 不会把 v2 降为 v1。

以下示例将折扣率按百分数输入。单价为 200，折扣率从 15 改成 20 后，行内调用和派生值从 170 一起变成 160。

```ts
import { compileLocal, createLocalRuntime, readLocalPrecompiled, serializeLocalPrecompiled } from 'reactive-md';
import { LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2, negotiateLocalDocumentExpressions } from 'reactive-md/sdk';

const documentExpressions = negotiateLocalDocumentExpressions({
  target: 'document',
  protocols: [LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2],
  sdkRange: '^0.7.0',
  functions: [{
    name: 'discount', version: '1.0.0',
    parameters: [{ name: 'price', kind: 'number' }, { name: 'rate', kind: 'number' }],
    dependencies: [], result: 'number', body: 'price * (1 - rate / 100)',
  }],
});
// v1 使用 documentExpressions。两者互斥。
const options = { documentExpressionsV2: documentExpressions };
const source = [
  '<number bind="price" label="Price" initial="200">',
  '<slider bind="rate" label="Rate" min="0" max="100" step="1" initial="15">',
  '<computed name="total" value="{{ discount(price, rate) }}">',
  '',
  'Quote: {{ discount(price, rate) }} / {{ total }}',
].join('\n');
const result = compileLocal(source, options);
if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
const ir = await serializeLocalPrecompiled(result, options);
const restored = await readLocalPrecompiled(ir, source, options);
const runtime = createLocalRuntime(restored.ok ? restored.result.document : result.document);
try {
  console.log(runtime.evaluate('total')); // 170
  runtime.setParameter('rate', 20);
  console.log(runtime.evaluate('total')); // 160
} finally { runtime.dispose(); }
```

使用 `documentExpressionsV2` 显式选择多参数调用。编译结果在同名字段上携带 v2 身份，原 `documentExpressions` 只用于 v1。独立 Worker 的 `patch-v1` 只协商增量传输，不代表函数支持。页面和 Worker 请用内容哈希同时更新。旧 Worker 未确认声明时，调度器将返回 `local.worker.compile` 并提示刷新，不会按 v1 猜算。

### 求值与诊断

两个协议都要求严格、终态文档和默认嵌入策略。v2 每个函数接受 1～8 个数字形参。所有实参按声明顺序各求值一次，先于任何可能失败的计算。编译器据此验证函数体：`price * (1 - rate / 100)` 合法，`rate - price`（顺序颠倒）、`price * price`（重复读取）、`sqrt(price) + rate`（提前调用）不合法。形参只在函数体内遮蔽同名文档变量，实参仍在调用处解析。函数体的其他变量须逐个列在 `dependencies` 中，且不能与形参同名。

允许数字、变量、四则运算、取模和白名单数学函数（如 `round`、`min`、`abs`）。函数调用须占满一个行内插值，或 v2 的 `computed`、`const` 值插值。常量可读取其他常量，不能依赖控件、外部数据或派生值。函数间调用、递归、条件、短路、数组和普通属性中的调用均拒绝。每份契约最多 8 个函数，每个函数最多 8 个额外依赖和 256 字符的函数体；每篇文档最多 4,096 次调用，展开净增量累计不超过 256 Ki 个 UTF-16 码元。原始与展开后的表达式分别执行解析预算检查。

重复形参在协商时被拒绝。源码诊断使用原始 UTF-16 半开区间。缺参和多参都报告 `local.expression.expression-arity`，分别标出右括号与首个多余实参；类型错误标出出错实参。捕获变量没有对应的源码令牌，错误指向函数名。常量依赖动态值和派生值循环分别报告 `local.computation.const` 与 `local.computation.cycle`。

### 连续编辑与导出

相同源码只在契约键相同时复用完整结果。普通编辑沿用语法检查点和依赖图。只改函数声明时，Worker 接收完整契约及源码，在其余编译选项不变时复用原始语法和不受影响的语义任务。常规补丁必须匹配文档、基线修订及完整选项键，回复也须确认契约键。错误版本返回完整诊断；修复后重新建立成功基线，下一次编辑再用补丁。

预编译文件只保存降级后的内建表达式、协议及声明摘要。读取时传入原始契约，校验调用投影、依赖和常量约束。只加载可信构建产物，校验和不能验证发布者身份。读取未命中时以源码重新编译；Worker 的 `loadPrecompiled` 会自动执行这一回退。静态页面只保留渲染结果。离线页面携带可序列化的声明和固定摘要的 IR，缺失或损坏的 IR 回退到源码；无效的声明契约直接报错。独立宿主函数及其回调不参与这些流程。

把上例的 `source` 保存为 `quote.reactive.md`，将 `JSON.stringify(documentExpressions)` 保存为 UTF-8 的 `contract.json`（上限 64 KiB）：

```sh
reactive-md lint --document-expressions contract.json quote.reactive.md
reactive-md build quote.reactive.md --document-expressions contract.json --mode static -o static.html
reactive-md build quote.reactive.md --document-expressions contract.json --mode interactive -o offline.html
```

在引擎仓库构建后，运行 `node scripts/verify-document-expressions.mjs --browser` 核对 CLI、真实 Worker、SSR 接管与断网交互。运行 `node --expose-gc scripts/verify-p4-document-expressions.mjs 10000 artifacts/p4/expressions-soak.json` 逐版比较 Worker 与独立 JS 冷编译的完整结果、诊断和作者分析。

## 验收

```sh
npm test -- tests/expression-extensions.test.ts
npm run build:lib
node scripts/verify-expression-extensions.mjs
```

最后一个命令使用实际公开入口与独立 Node Worker，核对结构化克隆、缺失处理函数、默认编译器拒绝未知函数，以及普通预编译产物不携带扩展。
