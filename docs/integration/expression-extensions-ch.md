# 独立表达式扩展

**中文** · [English](expression-extensions-en.md)

此功能随 `reactive-md@0.11.0` 及之后版本提供。宿主用 `reactive-md/sdk` 协商签名，用 `reactive-md` 创建独立表达式求值器。下面的函数显式声明它读取的 `rate`，因此修改汇率时，即使函数调用文本没变，宿主也能根据依赖表重新求值。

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

只接受严格、终态文档中的完整行内插值。每个函数有一个数字形参，形参必须且只能求值一次，并先于可能出错的运算。函数体和实参限数字、变量、四则运算、取模及白名单数学函数（如 `round`、`min`、`abs`）。形参以外的变量必须逐个声明为数字依赖。递归、函数间调用、条件与短路、数组、属性调用和 `const` / `computed` 调用均不支持。每份契约最多 8 个函数，每个函数最多 8 个额外依赖和 256 字符的函数体；每篇文档最多 4,096 次调用，展开净增量累计上限为 256 Ki 个 UTF-16 码元。

相同源码只在契约键也相同时复用结果。编辑后重新编译；Worker 发送完整文档并核对返回的契约键，不接受旧 Worker 的未确认回复。现阶段不支持流式编译、自定义嵌入策略、预编译恢复和静态或离线导出。独立表达式处理函数不能用这条路径注册。

CLI 仅支持检查：将 `JSON.stringify(documentExpressions)` 写入 UTF-8 文件（不超过 64 KiB），执行 `reactive-md lint --document-expressions contract.json article.md`。用 `node scripts/verify-document-expressions.mjs --browser` 验证 CLI、真实 Worker、SSR 接管和三种浏览器引擎。

## 验收

```sh
npm test -- tests/expression-extensions.test.ts
npm run build:lib
node scripts/verify-expression-extensions.mjs
```

最后一个命令使用实际公开入口与独立 Node Worker，核对结构化克隆、缺失处理函数、默认编译器拒绝未知函数，以及普通预编译产物不携带扩展。
