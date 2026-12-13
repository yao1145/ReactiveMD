# 独立表达式扩展

**中文** · [English](expression-extensions-en.md)

此功能随源码候选包提供。宿主用 `reactive-md/sdk` 协商签名，用 `reactive-md` 创建独立表达式求值器。下面的函数显式声明它读取的 `rate`，因此修改汇率时，即使函数调用文本没变，宿主也能根据依赖表重新求值。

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

## 验收

```sh
npm test -- tests/expression-extensions.test.ts
npm run build:lib
node scripts/verify-expression-extensions.mjs
```

最后一个命令使用实际公开入口与独立 Node Worker，核对结构化克隆、缺失处理函数、默认编译器拒绝未知函数，以及普通预编译产物不携带扩展。
